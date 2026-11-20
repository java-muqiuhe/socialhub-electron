import {
  PARTITIONS,
  PLATFORM_META,
  PLATFORMS,
  type Platform
} from "@shared/constants";
import type {
  CollectorBounds,
  CollectorPlatformState,
  CollectorSnapshot,
  CookieUploadItem,
  ServerAccount
} from "@shared/contracts";
import { AppError } from "@shared/errors";
import {
  filterRequiredCookies,
  platformLabel,
  toCookieString
} from "@shared/platform";
import { randomUUID } from "node:crypto";
import {
  BrowserWindow,
  WebContentsView,
  session,
  type Session,
  type WebContents
} from "electron";
import {
  clearSessionPartition,
  configureBrowserSession,
  executeJavaScriptWithTimeout,
  isAllowedPlatformUrl,
  openExternalIfHttp,
  readPlatformCookies,
  readPlatformProfile
} from "./session-utils";

interface ViewRuntime {
  platform: Platform;
  view: WebContentsView;
  state: CollectorPlatformState;
  destroyed: boolean;
}

interface SlotRuntime {
  slot: number;
  label: string;
  partition: string;
  session: Session;
  views: Map<Platform, ViewRuntime>;
}

export interface ReadyCookiePayload {
  slot: number;
  label: string;
  platform: Platform;
  nickname?: string;
  uid?: string;
  cookieString: string;
}

export class CollectorManager {
  private collectorId?: string;
  private slots: SlotRuntime[] = [];
  private bounds: CollectorBounds = { x: 0, y: 0, width: 0, height: 0 };
  private activeSlot?: number;
  private activePlatform?: Platform;
  private switchSeq = 0;
  private inspecting = false;
  private lastSnapshot: CollectorSnapshot = emptySnapshot();

  constructor(
    private readonly getMainWindow: () => BrowserWindow | null,
    private readonly onChanged: (snapshot: CollectorSnapshot) => void
  ) {}

  isOpen(): boolean {
    return this.slots.length > 0;
  }

  async open(input: {
    slots: number;
    platforms?: Platform[];
  }): Promise<CollectorSnapshot> {
    const slotCount = Number(input.slots);
    if (!Number.isInteger(slotCount) || slotCount < 1 || slotCount > 5) {
      throw new AppError("VALIDATION_FAILED", "账号窗口数量必须在 1～5 之间");
    }
    const platforms = uniquePlatforms(input.platforms?.length ? input.platforms : [...PLATFORMS]);
    await this.close();
    const mainWindow = this.getMainWindow();
    if (!mainWindow || mainWindow.isDestroyed()) {
      throw new AppError("BROWSER_CLOSED", "主窗口不可用，无法打开账号授权浏览器");
    }

    this.collectorId = randomUUID();
    this.switchSeq = 0;
    this.activeSlot = 1;
    this.activePlatform = platforms[0];
    for (let slot = 1; slot <= slotCount; slot += 1) {
      const partition = `${PARTITIONS.collector(this.collectorId)}-${slot}`;
      const slotSession = session.fromPartition(partition);
      configureBrowserSession(slotSession);
      const runtime: SlotRuntime = {
        slot,
        label: `账号${slot}`,
        partition,
        session: slotSession,
        views: new Map()
      };
      this.slots.push(runtime);
      for (const platform of platforms) {
        this.createView(runtime, platform, mainWindow);
      }
    }
    this.syncVisibility();
    this.publishSnapshot();
    return this.lastSnapshot;
  }

  async switchTo(slot: number, platform: Platform): Promise<CollectorSnapshot> {
    const runtime = this.slots.find((item) => item.slot === slot);
    if (!runtime || !runtime.views.has(platform)) {
      throw new AppError("VALIDATION_FAILED", "指定的账号窗口或平台尚未打开");
    }
    const seq = ++this.switchSeq;
    if (seq !== this.switchSeq) {
      return this.lastSnapshot;
    }
    this.activeSlot = slot;
    this.activePlatform = platform;
    this.syncVisibility();
    this.publishSnapshot();
    return this.lastSnapshot;
  }

  setBounds(bounds: CollectorBounds): void {
    this.bounds = {
      x: Math.max(0, Math.round(bounds.x || 0)),
      y: Math.max(0, Math.round(bounds.y || 0)),
      width: Math.max(0, Math.round(bounds.width || 0)),
      height: Math.max(0, Math.round(bounds.height || 0))
    };
    for (const runtime of this.slots) {
      for (const item of runtime.views.values()) {
        if (!item.destroyed && !item.view.webContents.isDestroyed()) {
          item.view.setBounds(this.bounds);
        }
      }
    }
    this.syncVisibility();
  }

  async openPlatformLogin(platform: Platform, _expectedAccount?: ServerAccount): Promise<void> {
    if (!this.isOpen()) {
      await this.open({ slots: 1, platforms: [platform] });
    }
    const runtime = this.slots[0];
    if (!runtime) {
      throw new AppError("BROWSER_CLOSED", `${platformLabel(platform)}登录视图已关闭`);
    }
    const mainWindow = this.getMainWindow();
    if (!mainWindow || mainWindow.isDestroyed()) {
      throw new AppError("BROWSER_CLOSED", "主窗口不可用，无法打开平台登录页");
    }
    let view = runtime.views.get(platform);
    if (!view || view.destroyed || view.view.webContents.isDestroyed()) {
      runtime.views.delete(platform);
      this.createView(runtime, platform, mainWindow, false);
      view = runtime.views.get(platform);
    }
    if (!view) {
      throw new AppError("BROWSER_CLOSED", `${platformLabel(platform)}登录视图创建失败`);
    }
    await this.switchTo(runtime.slot, platform);
    view.state = {
      ...view.state,
      status: "waiting",
      ready: false,
      missing: [...PLATFORM_META[platform].requiredCookies],
      foundKeys: [],
      nickname: undefined,
      uid: undefined,
      message: "请完成平台登录"
    };
    await this.navigate(view, PLATFORM_META[platform].loginUrl);
    this.publishSnapshot();
  }

  async inspect(refresh = false): Promise<CollectorSnapshot> {
    if (!this.isOpen()) {
      this.publishSnapshot();
      return this.lastSnapshot;
    }
    if (this.inspecting) {
      return this.lastSnapshot;
    }
    this.inspecting = true;
    try {
      for (const runtime of this.slots) {
        for (const item of runtime.views.values()) {
          await this.inspectView(runtime, item, refresh);
        }
      }
      this.publishSnapshot();
      return this.lastSnapshot;
    } finally {
      this.inspecting = false;
    }
  }

  async getUploadCandidates(): Promise<ReadyCookiePayload[]> {
    const result: ReadyCookiePayload[] = [];
    for (const runtime of this.slots) {
      for (const item of runtime.views.values()) {
        if (item.state.status !== "ready" || !item.state.ready) {
          continue;
        }
        const cookies = await readPlatformCookies(runtime.session, item.platform);
        const cookieString = filterRequiredCookies(cookies, item.platform);
        if (!cookieString) {
          continue;
        }
        result.push({
          slot: runtime.slot,
          label: runtime.label,
          platform: item.platform,
          nickname: item.state.nickname,
          uid: item.state.uid,
          cookieString
        });
      }
    }
    return result;
  }

  markUploaded(slot: number, platform: Platform): void {
    const runtime = this.slots.find((item) => item.slot === slot);
    const item = runtime?.views.get(platform);
    if (!runtime || !item) {
      return;
    }
    item.state = {
      ...item.state,
      status: "uploaded",
      ready: false,
      missing: [],
      message: "Cookie 已上传至服务器"
    };
    this.destroyView(item);
    this.publishSnapshot();
  }

  buildUploadFailure(
    slot: number,
    label: string,
    platform: Platform,
    message: string
  ): CookieUploadItem {
    return {
      slot,
      label,
      platform,
      success: false,
      message
    };
  }

  snapshot(): CollectorSnapshot {
    return this.lastSnapshot;
  }

  async close(): Promise<void> {
    const runtimes = this.slots;
    this.slots = [];
    this.activeSlot = undefined;
    this.activePlatform = undefined;
    this.collectorId = undefined;
    for (const runtime of runtimes) {
      for (const item of runtime.views.values()) {
        this.destroyView(item);
      }
      await clearSessionPartition(runtime.session);
    }
    this.lastSnapshot = emptySnapshot();
    this.onChanged(this.lastSnapshot);
  }

  private createView(
    runtime: SlotRuntime,
    platform: Platform,
    mainWindow: BrowserWindow,
    loadLogin = true
  ): void {
    const view = new WebContentsView({
      webPreferences: {
        partition: runtime.partition,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webviewTag: false,
        devTools: true
      }
    });
    view.setBackgroundColor("#ffffff");
    view.setBounds(this.bounds);
    mainWindow.contentView.addChildView(view);
    view.setVisible(false);
    const item: ViewRuntime = {
      platform,
      view,
      destroyed: false,
      state: {
        platform,
        label: platformLabel(platform),
        status: "waiting",
        ready: false,
        missing: [...PLATFORM_META[platform].requiredCookies],
        foundKeys: [],
        message: "正在打开登录页…"
      }
    };
    runtime.views.set(platform, item);
    this.bindViewEvents(item, platform);
    if (loadLogin) {
      void this.navigate(item, PLATFORM_META[platform].loginUrl);
    }
  }

  private bindViewEvents(item: ViewRuntime, platform: Platform): void {
    const webContents = item.view.webContents;
    webContents.setWindowOpenHandler(({ url }) => {
      if (isAllowedPlatformUrl(platform, url)) {
        void webContents.loadURL(url);
      } else {
        void openExternalIfHttp(url);
      }
      return { action: "deny" };
    });
    webContents.on("will-navigate", (event, url) => {
      if (!isAllowedPlatformUrl(platform, url)) {
        event.preventDefault();
        void openExternalIfHttp(url);
      }
    });
    const syncUrl = (_event?: Electron.Event, url?: string) => {
      item.state = {
        ...item.state,
        url: url || webContents.getURL()
      };
    };
    webContents.on("did-navigate", (_event, url) => {
      syncUrl(undefined, url);
      item.state = { ...item.state, message: "页面已加载，正在检测登录状态" };
    });
    webContents.on("did-navigate-in-page", (_event, url) => {
      syncUrl(undefined, url);
    });
    webContents.on("did-finish-load", () => {
      item.state = {
        ...item.state,
        url: webContents.getURL(),
        message: item.state.status === "ready" ? item.state.message : "已加载页面"
      };
    });
    webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedUrl) => {
      if (errorCode === -3) {
        return;
      }
      item.state = {
        ...item.state,
        status: "waiting",
        ready: false,
        url: validatedUrl,
        message: `页面加载失败：${errorDescription}`
      };
      this.publishSnapshot();
    });
    webContents.on("render-process-gone", (_event, details) => {
      item.state = {
        ...item.state,
        status: "closed",
        ready: false,
        message: `浏览器进程已退出：${details.reason}`
      };
      this.publishSnapshot();
    });
    webContents.on("destroyed", () => {
      item.destroyed = true;
      item.state = {
        ...item.state,
        status: "session_destroyed",
        ready: false,
        message: "浏览器会话已销毁"
      };
      this.publishSnapshot();
    });
  }

  private async navigate(item: ViewRuntime, url: string): Promise<void> {
    if (item.destroyed || item.view.webContents.isDestroyed()) {
      return;
    }
    try {
      await item.view.webContents.loadURL(url);
    } catch (error) {
      if (item.view.webContents.isDestroyed()) {
        return;
      }
      item.state = {
        ...item.state,
        status: "waiting",
        ready: false,
        message: error instanceof Error ? error.message : "页面加载失败，请重试"
      };
      this.publishSnapshot();
    }
  }

  private async inspectView(
    runtime: SlotRuntime,
    item: ViewRuntime,
    refresh: boolean
  ): Promise<void> {
    if (item.destroyed || item.view.webContents.isDestroyed()) {
      if (item.state.status === "uploaded") {
        return;
      }
      item.state = {
        ...item.state,
        status: "session_destroyed",
        ready: false,
        message: "浏览器会话已销毁"
      };
      return;
    }
    try {
      let cookies = await readPlatformCookies(runtime.session, item.platform);
      const meta = PLATFORM_META[item.platform];
      let missing = meta.requiredCookies.filter((name) => !(name in cookies));
      if (refresh && missing.length && meta.sessionCookie in cookies) {
        await this.navigate(item, meta.homeUrl);
        await wait(1_200);
        cookies = await readPlatformCookies(runtime.session, item.platform);
        missing = meta.requiredCookies.filter((name) => !(name in cookies));
      }
      const foundKeys = meta.requiredCookies.filter((name) => name in cookies);
      let profile: { nickname?: string; uid?: string } = {};
      if (!missing.length) {
        if (item.platform === "weibo" && !item.view.webContents.getURL().includes("weibo.com")) {
          await this.navigate(item, meta.homeUrl);
          await wait(800);
        }
        if (
          item.platform === "xiaohongshu" &&
          !item.view.webContents.getURL().includes("www.xiaohongshu.com/explore")
        ) {
          await this.navigate(item, "https://www.xiaohongshu.com/explore");
          await wait(800);
        }
        profile = await readPlatformProfile(item.view.webContents, item.platform);
      }
      const ready =
        missing.length === 0 &&
        (item.platform !== "xiaohongshu" || Boolean(profile.nickname && profile.uid));
      const status =
        ready
          ? "ready"
          : missing.length === foundKeys.length
            ? "waiting"
            : "partial";
      item.state = {
        ...item.state,
        status,
        ready,
        missing,
        foundKeys,
        nickname: profile.nickname,
        uid: profile.uid,
        url: item.view.webContents.getURL(),
        message: ready
          ? `${profile.nickname || platformLabel(item.platform)} 已就绪`
          : item.platform === "xiaohongshu" && !missing.length
            ? "缺少昵称或 UID，请刷新状态或重新登录"
            : missing.length
              ? `缺少 Cookie：${missing.join("、")}`
              : "请完成登录"
      };
    } catch (error) {
      item.state = {
        ...item.state,
        ready: false,
        status: "waiting",
        message: error instanceof Error ? error.message : "读取 Cookie 失败"
      };
    }
  }

  private syncVisibility(): void {
    const visible = this.bounds.width > 0 && this.bounds.height > 0;
    for (const runtime of this.slots) {
      for (const item of runtime.views.values()) {
        if (item.destroyed || item.view.webContents.isDestroyed()) {
          continue;
        }
        item.view.setBounds(this.bounds);
        const shouldShow =
          visible &&
          runtime.slot === this.activeSlot &&
          item.platform === this.activePlatform &&
          item.state.status !== "uploaded";
        item.view.setVisible(shouldShow);
        if (shouldShow) {
          item.view.webContents.focus();
        }
      }
    }
  }

  private destroyView(item: ViewRuntime): void {
    if (item.destroyed) {
      return;
    }
    item.destroyed = true;
    try {
      this.getMainWindow()?.contentView.removeChildView(item.view);
    } catch {
      // 主窗口关闭时视图可能已被系统移除。
    }
    if (!item.view.webContents.isDestroyed()) {
      item.view.webContents.close();
    }
  }

  private publishSnapshot(): void {
    const slots = this.slots.map((runtime) => ({
      slot: runtime.slot,
      label: runtime.label,
      platforms: [...runtime.views.values()].map((item) => ({ ...item.state }))
    }));
    this.lastSnapshot = {
      open: this.isOpen(),
      collectorId: this.collectorId,
      activeSlot: this.activeSlot,
      activePlatform: this.activePlatform,
      slots,
      updatedAt: new Date().toISOString()
    };
    this.onChanged(this.lastSnapshot);
  }
}

function emptySnapshot(): CollectorSnapshot {
  return {
    open: false,
    slots: [],
    updatedAt: new Date().toISOString()
  };
}

function uniquePlatforms(values: Platform[]): Platform[] {
  return [...new Set(values)].filter((value) => PLATFORMS.includes(value));
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

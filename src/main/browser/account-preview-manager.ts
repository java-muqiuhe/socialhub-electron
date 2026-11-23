import { PARTITIONS, PLATFORM_META, type Platform } from "@shared/constants";
import type {
  AccountPreviewBounds,
  AccountPreviewMode,
  AccountPreviewPhase,
  AccountPreviewScrollInput,
  AccountPreviewScrollState,
  AccountPreviewTab,
  AccountPreviewWorkspace,
  AccountPreviewZoomInput,
  AccountPreviewZoomMode,
  ServerAccount
} from "@shared/contracts";
import { AppError } from "@shared/errors";
import { filterRequiredCookies, platformLabel } from "@shared/platform";
import { randomUUID } from "node:crypto";
import {
  BrowserWindow,
  session,
  WebContentsView,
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
  readPlatformProfile,
  writePlatformCookies
} from "./session-utils";

export interface PreviewCookieCandidate {
  tabId: string;
  sessionId: string;
  platform: Platform;
  nickname?: string;
  uid?: string;
  cookieString: string;
}

export interface PreviewInspection {
  tab: AccountPreviewTab;
  workspace: AccountPreviewWorkspace;
  candidate?: PreviewCookieCandidate;
}

type PreviewScrollMetrics = Pick<
  AccountPreviewScrollState,
  "scrollLeft" | "scrollWidth" | "clientWidth"
>;

interface PreviewTabRuntime {
  tabId: string;
  sessionId: string;
  session: Session;
  view: WebContentsView;
  platform: Platform;
  accountId?: string;
  nickname?: string;
  uid?: string;
  mode: AccountPreviewMode;
  phase: AccountPreviewPhase;
  url?: string;
  message?: string;
  updatedAt: string;
  disposed: boolean;
  zoomMode: AccountPreviewZoomMode;
  zoomFactor: number;
}

export class AccountPreviewManager {
  private bounds: AccountPreviewBounds = { x: 0, y: 0, width: 0, height: 0 };
  private readonly tabs = new Map<string, PreviewTabRuntime>();
  private tabOrder: string[] = [];
  private activeTabId?: string;
  private readonly inspecting = new Set<string>();

  constructor(
    private readonly getMainWindow: () => BrowserWindow | null,
    private readonly onChanged: (workspace: AccountPreviewWorkspace) => void
  ) {}

  isOpen(tabId = this.activeTabId): boolean {
    const runtime = tabId ? this.tabs.get(tabId) : undefined;
    return Boolean(
      runtime &&
        !runtime.disposed &&
        !runtime.view.webContents.isDestroyed()
    );
  }

  tabIds(): string[] {
    return this.tabOrder.filter((tabId) => Boolean(this.tabs.get(tabId)));
  }

  workspace(): AccountPreviewWorkspace {
    return {
      activeTabId: this.activeTabId,
      tabs: this.tabOrder
        .map((tabId) => this.tabs.get(tabId))
        .filter((runtime): runtime is PreviewTabRuntime => Boolean(runtime))
        .map((runtime) => this.publicTab(runtime)),
      updatedAt: new Date().toISOString()
    };
  }

  async openAccount(
    account: ServerAccount,
    cookieString: string
  ): Promise<AccountPreviewWorkspace> {
    const existing = this.tabOrder
      .map((tabId) => this.tabs.get(tabId))
      .find((runtime) => runtime?.accountId === account.id);
    if (existing) {
      return this.activate(existing.tabId);
    }

    const runtime = this.createRuntime(account.platform);
    Object.assign(runtime, {
      accountId: account.id,
      nickname: account.nickname,
      uid: account.uid,
      mode: "profile",
      phase: "loading",
      message: "正在打开平台个人中心…",
      updatedAt: new Date().toISOString()
    } satisfies Partial<PreviewTabRuntime>);
    try {
      await writePlatformCookies(
        runtime.session,
        account.platform,
        cookieString
      );
      this.attachRuntime(runtime);
      this.activeTabId = runtime.tabId;
      this.applyVisibility();
      this.publishSnapshot();
      void this.navigate(
        runtime,
        accountCenterUrl(account.platform, account.uid),
        false
      );
      return this.workspace();
    } catch (error) {
      await this.disposeRuntime(runtime);
      throw error;
    }
  }

  async openLogin(input: {
    platform: Platform;
    account?: ServerAccount;
  }): Promise<AccountPreviewWorkspace> {
    const existing = this.tabOrder
      .map((tabId) => this.tabs.get(tabId))
      .find((runtime) => {
        if (!runtime || runtime.mode !== "login") {
          return false;
        }
        return input.account
          ? runtime.accountId === input.account.id
          : runtime.platform === input.platform && !runtime.accountId;
      });
    if (existing) {
      return this.activate(existing.tabId);
    }

    const runtime = this.createRuntime(input.platform);
    Object.assign(runtime, {
      accountId: input.account?.id,
      nickname: input.account?.nickname,
      uid: input.account?.uid,
      mode: "login",
      phase: "loading",
      message: input.account
        ? `Cookie 已失效，请重新登录${platformLabel(input.platform)}账号；登录成功后会自动刷新`
        : `请登录新的${platformLabel(input.platform)}账号；登录成功后会自动保存`,
      updatedAt: new Date().toISOString()
    } satisfies Partial<PreviewTabRuntime>);
    this.attachRuntime(runtime);
    this.activeTabId = runtime.tabId;
    this.applyVisibility();
    this.publishSnapshot();
    void this.navigate(runtime, PLATFORM_META[input.platform].loginUrl, true);
    return this.workspace();
  }

  activate(tabId: string): AccountPreviewWorkspace {
    const runtime = this.tabs.get(tabId);
    if (!runtime) {
      return this.workspace();
    }
    this.activeTabId = tabId;
    this.applyVisibility();
    this.publishSnapshot();
    return this.workspace();
  }

  reorderTabs(tabIds: string[]): AccountPreviewWorkspace {
    const current = this.tabIds();
    const requested = [...new Set(tabIds.filter((tabId) => this.tabs.has(tabId)))];
    if (
      requested.length !== current.length ||
      requested.some((tabId) => !current.includes(tabId))
    ) {
      return this.workspace();
    }
    if (requested.every((tabId, index) => tabId === current[index])) {
      return this.workspace();
    }
    this.tabOrder = requested;
    this.publishSnapshot();
    return this.workspace();
  }

  setBounds(bounds: AccountPreviewBounds): void {
    this.bounds = {
      x: Math.max(0, Math.round(bounds.x || 0)),
      y: Math.max(0, Math.round(bounds.y || 0)),
      width: Math.max(0, Math.round(bounds.width || 0)),
      height: Math.max(0, Math.round(bounds.height || 0))
    };
    for (const runtime of this.tabs.values()) {
      if (runtime.zoomMode === "fit") {
        this.applyRuntimeZoom(runtime);
      }
    }
    this.applyVisibility();
  }

  async getScrollState(tabId = this.activeTabId): Promise<AccountPreviewScrollState> {
    const runtime = tabId ? this.tabs.get(tabId) : undefined;
    if (
      !runtime ||
      runtime.tabId !== this.activeTabId ||
      runtime.disposed ||
      runtime.view.webContents.isDestroyed()
    ) {
      return emptyScrollState();
    }
    const state = await executeJavaScriptWithTimeout<PreviewScrollMetrics>(
      runtime.view.webContents,
      previewScrollScript(),
      3_000
    );
    return this.toScrollState(runtime, state);
  }

  async setScrollLeft(
    input: AccountPreviewScrollInput
  ): Promise<AccountPreviewScrollState> {
    const runtime = input.tabId
      ? this.tabs.get(input.tabId)
      : this.activeTabId
        ? this.tabs.get(this.activeTabId)
        : undefined;
    if (
      !runtime ||
      runtime.tabId !== this.activeTabId ||
      runtime.disposed ||
      runtime.view.webContents.isDestroyed()
    ) {
      return emptyScrollState();
    }
    const requested = Number.isFinite(input.scrollLeft)
      ? Math.max(0, Math.round(input.scrollLeft))
      : 0;
    const state = await executeJavaScriptWithTimeout<PreviewScrollMetrics>(
      runtime.view.webContents,
      previewScrollScript(requested),
      3_000
    );
    return this.toScrollState(runtime, state);
  }

  async setZoom(input: AccountPreviewZoomInput): Promise<AccountPreviewScrollState> {
    const runtime = input.tabId
      ? this.tabs.get(input.tabId)
      : this.activeTabId
        ? this.tabs.get(this.activeTabId)
        : undefined;
    if (
      !runtime ||
      runtime.tabId !== this.activeTabId ||
      runtime.disposed ||
      runtime.view.webContents.isDestroyed()
    ) {
      return emptyScrollState();
    }
    if (input.mode === "fit") {
      runtime.zoomMode = "fit";
      this.applyRuntimeZoom(runtime);
    } else {
      const zoomFactor = Math.min(
        1.4,
        Math.max(0.6, Number(input.zoomFactor) || runtime.zoomFactor || 1)
      );
      runtime.zoomMode = "manual";
      runtime.zoomFactor = Math.round(zoomFactor * 100) / 100;
      runtime.view.webContents.setZoomFactor(runtime.zoomFactor);
    }
    await wait(120);
    return this.getScrollState(runtime.tabId);
  }

  private fitZoomFactor(): number {
    if (this.bounds.width <= 0) {
      return 1;
    }
    const factor = this.bounds.width / PREVIEW_FIT_WIDTH;
    return Math.min(1, Math.max(0.65, Math.round(factor * 100) / 100));
  }

  private applyRuntimeZoom(runtime: PreviewTabRuntime): void {
    if (runtime.disposed || runtime.view.webContents.isDestroyed()) {
      return;
    }
    const zoomFactor =
      runtime.zoomMode === "fit" ? this.fitZoomFactor() : runtime.zoomFactor;
    if (!Number.isFinite(zoomFactor) || zoomFactor <= 0) {
      return;
    }
    runtime.zoomFactor = zoomFactor;
    const current = runtime.view.webContents.getZoomFactor();
    if (Math.abs(current - zoomFactor) > 0.005) {
      runtime.view.webContents.setZoomFactor(zoomFactor);
    }
  }

  private toScrollState(
    runtime: PreviewTabRuntime,
    state?: PreviewScrollMetrics
  ): AccountPreviewScrollState {
    return {
      ...normalizeScrollState(state),
      zoomFactor: Math.round(runtime.view.webContents.getZoomFactor() * 100) / 100,
      zoomMode: runtime.zoomMode
    };
  }

  reload(tabId = this.activeTabId): Promise<AccountPreviewWorkspace> {
    const runtime = tabId ? this.tabs.get(tabId) : undefined;
    if (!runtime || runtime.disposed || runtime.view.webContents.isDestroyed()) {
      throw new AppError("BROWSER_CLOSED", "账号标签页已关闭，请重新选择账号");
    }
    this.updateRuntime(runtime, {
      phase: "loading",
      message: "正在重新加载平台页面…"
    });
    runtime.view.webContents.reload();
    return Promise.resolve(this.workspace());
  }

  async inspect(tabId = this.activeTabId): Promise<PreviewInspection> {
    const runtime = tabId ? this.tabs.get(tabId) : undefined;
    if (
      !runtime ||
      runtime.disposed ||
      runtime.view.webContents.isDestroyed() ||
      this.inspecting.has(runtime.tabId)
    ) {
      return {
        tab: runtime ? this.publicTab(runtime) : idleTab(tabId),
        workspace: this.workspace()
      };
    }
    this.inspecting.add(runtime.tabId);
    try {
      const webContents = runtime.view.webContents;
      const currentUrl = webContents.getURL();
      if (runtime.mode === "profile") {
        this.updateRuntime(runtime, {
          url: currentUrl || runtime.url,
          ...(isLoginUrl(runtime.platform, currentUrl)
            ? {
                mode: "login" as const,
                phase: "login_required" as const,
                message: "本地 Cookie 已失效，请在当前标签页重新登录；登录成功后会自动刷新"
              }
            : {})
        });
        return {
          tab: this.publicTab(runtime),
          workspace: this.workspace()
        };
      }

      if (runtime.phase === "syncing" || runtime.phase === "error") {
        return {
          tab: this.publicTab(runtime),
          workspace: this.workspace()
        };
      }

      const cookies = await readPlatformCookies(runtime.session, runtime.platform);
      const missing = PLATFORM_META[runtime.platform].requiredCookies.filter(
        (name) => !(name in cookies)
      );
      if (missing.length) {
        this.updateRuntime(runtime, {
          phase: "login_required",
          message: "请在上方登录；登录成功后会自动保存账号"
        });
        return {
          tab: this.publicTab(runtime),
          workspace: this.workspace()
        };
      }

      const profile = await this.readLoginProfile(runtime, webContents);
      if (
        runtime.platform === "xiaohongshu" &&
        (!profile.nickname || !profile.uid)
      ) {
        this.updateRuntime(runtime, {
          phase: "login_required",
          message: "已检测到登录凭据，正在等待小红书昵称与 UID"
        });
        return {
          tab: this.publicTab(runtime),
          workspace: this.workspace()
        };
      }

      const cookieString = filterRequiredCookies(cookies, runtime.platform);
      if (!cookieString) {
        this.updateRuntime(runtime, {
          phase: "login_required",
          message: "登录凭据不完整，请重新登录"
        });
        return {
          tab: this.publicTab(runtime),
          workspace: this.workspace()
        };
      }

      this.updateRuntime(runtime, {
        phase: "ready",
        nickname: profile.nickname || runtime.nickname,
        uid: profile.uid || runtime.uid,
        url: webContents.getURL(),
        message: "登录成功，正在同步账号信息…"
      });
      return {
        tab: this.publicTab(runtime),
        workspace: this.workspace(),
        candidate: {
          tabId: runtime.tabId,
          sessionId: runtime.sessionId,
          platform: runtime.platform,
          nickname: profile.nickname || runtime.nickname,
          uid: profile.uid || runtime.uid,
          cookieString
        }
      };
    } finally {
      this.inspecting.delete(runtime.tabId);
    }
  }

  markSyncing(tabId: string): void {
    const runtime = this.tabs.get(tabId);
    if (!runtime) {
      return;
    }
    this.updateRuntime(runtime, {
      phase: "syncing",
      message: "已登录，正在保存账号信息并同步 Cookie…"
    });
  }

  async markSynced(
    tabId: string,
    account: ServerAccount
  ): Promise<AccountPreviewWorkspace> {
    const runtime = this.tabs.get(tabId);
    if (!runtime) {
      return this.workspace();
    }
    this.updateRuntime(runtime, {
      accountId: account.id,
      platform: account.platform,
      nickname: account.nickname,
      uid: account.uid,
      mode: "profile",
      phase: "loading",
      message: "账号已保存，正在自动打开平台个人中心…"
    });
    void this.navigate(
      runtime,
      accountCenterUrl(account.platform, account.uid),
      false
    );
    return this.workspace();
  }

  markSyncFailed(tabId: string, message: string): void {
    const runtime = this.tabs.get(tabId);
    if (!runtime) {
      return;
    }
    this.updateRuntime(runtime, {
      mode: "login",
      phase: "login_required",
      message
    });
  }

  async closeTab(tabId: string): Promise<AccountPreviewWorkspace> {
    const runtime = this.tabs.get(tabId);
    if (!runtime) {
      return this.workspace();
    }
    const index = this.tabOrder.indexOf(tabId);
    this.tabs.delete(tabId);
    this.tabOrder = this.tabOrder.filter((item) => item !== tabId);

    if (this.activeTabId === tabId) {
      this.activeTabId =
        this.tabOrder[index] || this.tabOrder[index - 1] || undefined;
    }

    await this.disposeRuntime(runtime);
    this.applyVisibility();
    this.publishSnapshot();
    return this.workspace();
  }

  async close(): Promise<AccountPreviewWorkspace> {
    const runtimes = [...this.tabs.values()];
    this.tabs.clear();
    this.tabOrder = [];
    this.activeTabId = undefined;
    await Promise.all(runtimes.map((runtime) => this.disposeRuntime(runtime)));
    this.publishSnapshot();
    return this.workspace();
  }

  private createRuntime(platform: Platform): PreviewTabRuntime {
    const mainWindow = this.getMainWindow();
    if (!mainWindow || mainWindow.isDestroyed()) {
      throw new AppError("BROWSER_CLOSED", "主窗口不可用，无法打开平台账号页面");
    }
    const tabId = randomUUID();
    const sessionId = randomUUID();
    const partition = PARTITIONS.preview(sessionId);
    const targetSession = session.fromPartition(partition);
    configureBrowserSession(targetSession);
    const view = new WebContentsView({
      webPreferences: {
        partition,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webviewTag: false,
        devTools: true
      }
    });
    view.setBackgroundColor("#ffffff");
    view.setBounds(this.bounds);
    view.setVisible(false);
    mainWindow.contentView.addChildView(view);
    const runtime: PreviewTabRuntime = {
      tabId,
      sessionId,
      session: targetSession,
      view,
      platform,
      mode: "profile",
      phase: "loading",
      updatedAt: new Date().toISOString(),
      disposed: false,
      zoomMode: "fit",
      zoomFactor: 1
    };
    this.applyRuntimeZoom(runtime);
    this.bindViewEvents(runtime);
    return runtime;
  }

  private attachRuntime(runtime: PreviewTabRuntime): void {
    this.tabs.set(runtime.tabId, runtime);
    this.tabOrder.push(runtime.tabId);
  }

  private applyVisibility(): void {
    const hasBounds = this.bounds.width > 0 && this.bounds.height > 0;
    for (const runtime of this.tabs.values()) {
      const active = runtime.tabId === this.activeTabId && hasBounds;
      runtime.view.setVisible(active);
      if (active) {
        runtime.view.setBounds(this.bounds);
      }
    }
    const activeRuntime = this.activeTabId
      ? this.tabs.get(this.activeTabId)
      : undefined;
    if (activeRuntime && hasBounds && !activeRuntime.view.webContents.isDestroyed()) {
      activeRuntime.view.webContents.focus();
    }
  }

  private bindViewEvents(runtime: PreviewTabRuntime): void {
    const webContents = runtime.view.webContents;
    webContents.setWindowOpenHandler(({ url }) => {
      if (isAllowedPlatformUrl(runtime.platform, url)) {
        void webContents.loadURL(url);
      } else {
        void openExternalIfHttp(url);
      }
      return { action: "deny" };
    });
    webContents.on("will-navigate", (event, url) => {
      if (!isAllowedPlatformUrl(runtime.platform, url)) {
        event.preventDefault();
        void openExternalIfHttp(url);
      }
    });
    webContents.on("did-navigate", (_event, url) => {
      this.handleNavigation(runtime, url);
    });
    webContents.on("did-navigate-in-page", (_event, url) => {
      this.handleNavigation(runtime, url);
    });
    webContents.on("did-finish-load", () => {
      if (runtime.disposed || webContents.isDestroyed()) {
        return;
      }
      if (runtime.zoomMode === "fit") {
        this.applyRuntimeZoom(runtime);
      }
      const url = webContents.getURL();
      if (runtime.mode === "profile" && !isLoginUrl(runtime.platform, url)) {
        this.updateRuntime(runtime, {
          phase: "ready",
          message: "平台页面已加载",
          url
        });
      } else if (runtime.mode === "login" && runtime.phase === "loading") {
        this.updateRuntime(runtime, {
          phase: "login_required",
          message: "请在当前标签页完成平台登录",
          url
        });
      }
    });
    webContents.on(
      "did-fail-load",
      (_event, errorCode, errorDescription, validatedUrl) => {
        if (errorCode === -3 || runtime.disposed) {
          return;
        }
        this.updateRuntime(runtime, {
          phase: "error",
          message: `平台页面加载失败：${errorDescription}`,
          url: validatedUrl
        });
      }
    );
    webContents.on("render-process-gone", (_event, details) => {
      if (runtime.disposed) {
        return;
      }
      this.updateRuntime(runtime, {
        phase: "error",
        message: `平台浏览器进程已退出：${details.reason}`
      });
    });
    webContents.on("destroyed", () => {
      if (runtime.disposed) {
        return;
      }
      this.updateRuntime(runtime, {
        phase: "error",
        message: "平台浏览器会话已关闭"
      });
    });
  }

  private handleNavigation(runtime: PreviewTabRuntime, url: string): void {
    if (runtime.mode === "profile" && isLoginUrl(runtime.platform, url)) {
      this.updateRuntime(runtime, {
        mode: "login",
        phase: "login_required",
        url,
        message: "本地 Cookie 已失效，请在当前标签页重新登录；登录成功后会自动刷新"
      });
      return;
    }
    this.updateRuntime(runtime, { url });
  }

  private async navigate(
    runtime: PreviewTabRuntime,
    url: string,
    loginMode: boolean
  ): Promise<void> {
    if (runtime.disposed || runtime.view.webContents.isDestroyed()) {
      return;
    }
    try {
      await runtime.view.webContents.loadURL(url);
    } catch (error) {
      if (runtime.disposed || runtime.view.webContents.isDestroyed()) {
        return;
      }
      this.updateRuntime(runtime, {
        phase: loginMode ? "login_required" : "error",
        message: error instanceof Error ? error.message : "平台页面加载失败，请重试"
      });
    }
  }

  private async readLoginProfile(
    runtime: PreviewTabRuntime,
    webContents: WebContents
  ): Promise<{ nickname?: string; uid?: string }> {
    const currentUrl = webContents.getURL();
    if (runtime.platform === "zhihu" && !currentUrl.includes("www.zhihu.com")) {
      await this.navigate(runtime, PLATFORM_META.zhihu.homeUrl, true);
      await wait(800);
    } else if (
      runtime.platform === "weibo" &&
      !currentUrl.includes("weibo.com")
    ) {
      await this.navigate(runtime, PLATFORM_META.weibo.homeUrl, true);
      await wait(800);
    } else if (
      runtime.platform === "xiaohongshu" &&
      !currentUrl.includes("www.xiaohongshu.com/explore")
    ) {
      await this.navigate(runtime, "https://www.xiaohongshu.com/explore", true);
      await wait(1_000);
    }
    return readPlatformProfile(webContents, runtime.platform);
  }

  private async disposeRuntime(runtime: PreviewTabRuntime): Promise<void> {
    if (runtime.disposed) {
      return;
    }
    runtime.disposed = true;
    const mainWindow = this.getMainWindow();
    try {
      mainWindow?.contentView.removeChildView(runtime.view);
    } catch {
      // 主窗口关闭时视图可能已被系统移除。
    }
    if (!runtime.view.webContents.isDestroyed()) {
      runtime.view.webContents.close();
    }
    await clearSessionPartition(runtime.session);
  }

  private publicTab(runtime: PreviewTabRuntime): AccountPreviewTab {
    return {
      tabId: runtime.tabId,
      sessionId: runtime.sessionId,
      accountId: runtime.accountId,
      platform: runtime.platform,
      nickname: runtime.nickname,
      uid: runtime.uid,
      mode: runtime.mode,
      phase: runtime.phase,
      url: runtime.url,
      message: runtime.message,
      updatedAt: runtime.updatedAt
    };
  }

  private updateRuntime(
    runtime: PreviewTabRuntime,
    patch: Partial<PreviewTabRuntime>
  ): boolean {
    const keys = Object.keys(patch) as Array<keyof PreviewTabRuntime>;
    const changed = keys.some((key) => runtime[key] !== patch[key]);
    if (!changed) {
      return false;
    }
    Object.assign(runtime, patch, { updatedAt: new Date().toISOString() });
    this.publishSnapshot();
    return true;
  }

  private publishSnapshot(): void {
    this.onChanged(this.workspace());
  }
}

export function accountCenterUrl(platform: Platform, uid?: string): string {
  if (uid) {
    if (platform === "zhihu") {
      return `https://www.zhihu.com/people/${encodeURIComponent(uid)}`;
    }
    if (platform === "weibo") {
      return `https://weibo.com/u/${encodeURIComponent(uid)}`;
    }
    return `https://www.xiaohongshu.com/user/profile/${encodeURIComponent(uid)}`;
  }
  return PLATFORM_META[platform].homeUrl;
}

export function emptyWorkspace(): AccountPreviewWorkspace {
  return {
    tabs: [],
    updatedAt: new Date().toISOString()
  };
}

const PREVIEW_FIT_WIDTH = 1_280;

function previewScrollScript(scrollLeft?: number): string {
  const setter =
    scrollLeft === undefined
      ? ""
      : `
  const requested = Math.max(0, ${Math.round(scrollLeft)});
  const useBody = Boolean(body && bodyOverflow > rootOverflow + 2);
  const target = useBody ? body : root;
  if (target) {
    const targetMax = Math.max(0, target.scrollWidth - target.clientWidth);
    target.scrollLeft = Math.min(requested, targetMax);
    if (!useBody && Math.abs(target.scrollLeft - Math.min(requested, maxScrollLeft)) > 1) {
      window.scrollTo({ left: Math.min(requested, maxScrollLeft), top: window.scrollY });
    }
  }
`;

  return `
(() => {
  const root = document.scrollingElement || document.documentElement;
  const body = document.body;
  const rootScrollWidth = root ? root.scrollWidth : 0;
  const bodyScrollWidth = body ? body.scrollWidth : 0;
  const clientWidth = Math.max(1, root ? root.clientWidth : window.innerWidth);
  const scrollWidth = Math.max(clientWidth, rootScrollWidth, bodyScrollWidth);
  const rootOverflow = Math.max(0, rootScrollWidth - clientWidth);
  const bodyOverflow = body
    ? Math.max(0, bodyScrollWidth - clientWidth)
    : 0;
  const maxScrollLeft = Math.max(0, scrollWidth - clientWidth);
${setter}
  const rootScrollLeft = root ? root.scrollLeft : 0;
  const bodyScrollLeft = body ? body.scrollLeft : 0;
  const scrollLeft = Math.min(
    maxScrollLeft,
    Math.max(0, rootScrollLeft, bodyScrollLeft, window.scrollX || 0)
  );
  return { scrollLeft, scrollWidth, clientWidth };
})()
`;
}

function emptyScrollState(): AccountPreviewScrollState {
  return {
    scrollLeft: 0,
    scrollWidth: 0,
    clientWidth: 0,
    zoomFactor: 1,
    zoomMode: "fit"
  };
}

function normalizeScrollState(
  state?: PreviewScrollMetrics
): PreviewScrollMetrics {
  const clientWidth = Math.max(1, Math.round(Number(state?.clientWidth) || 0));
  const scrollWidth = Math.max(
    clientWidth,
    Math.round(Number(state?.scrollWidth) || 0)
  );
  const maxScrollLeft = Math.max(0, scrollWidth - clientWidth);
  const scrollLeft = Math.min(
    maxScrollLeft,
    Math.max(0, Math.round(Number(state?.scrollLeft) || 0))
  );
  return {
    scrollLeft,
    scrollWidth,
    clientWidth
  };
}

function idleTab(tabId?: string): AccountPreviewTab {
  return {
    tabId: tabId || "closed",
    phase: "idle",
    updatedAt: new Date().toISOString()
  };
}

function isLoginUrl(platform: Platform, rawUrl: string): boolean {
  if (!rawUrl) {
    return false;
  }
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname.toLowerCase();
    if (platform === "zhihu") {
      return (
        host === "passport.zhihu.com" ||
        path.includes("/signin") ||
        path.includes("/login")
      );
    }
    if (platform === "weibo") {
      return (
        host.includes("passport.weibo.com") ||
        path.includes("/signin") ||
        path.includes("/login")
      );
    }
    return (
      host.includes("xiaohongshu.com") &&
      (path.includes("/login") || path.includes("/signin"))
    );
  } catch {
    return false;
  }
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

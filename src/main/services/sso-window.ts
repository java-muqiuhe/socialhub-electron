import { PARTITIONS, SSO_REDIRECTS } from "@shared/constants";
import { AppError } from "@shared/errors";
import { BrowserWindow, session, shell } from "electron";
import { configureBrowserSession } from "../browser/session-utils";

const LOGIN_TIMEOUT_MS = 180_000;

export interface SsoWindowOptions {
  authUrl: string;
  callbackUrl: string;
  timeoutMs?: number;
}

export function resolveSsoRedirectUrl(serverUrl: string): string {
  const host = new URL(serverUrl).hostname.toLowerCase();
  if (["localhost", "127.0.0.1", "0.0.0.0", "::1"].includes(host)) {
    return SSO_REDIRECTS.development;
  }
  if (host === "test-admin.tmallalipayuc.com") {
    return SSO_REDIRECTS.test;
  }
  return SSO_REDIRECTS.production;
}

export function extractTicket(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    const ticket = parsed.searchParams.get("ticket");
    if (ticket) {
      return ticket;
    }
    const hashQuery = parsed.hash.includes("?") ? parsed.hash.slice(parsed.hash.indexOf("?")) : "";
    return hashQuery ? new URLSearchParams(hashQuery).get("ticket") || undefined : undefined;
  } catch {
    return undefined;
  }
}

export class SsoLoginWindow {
  private activeWindow: BrowserWindow | null = null;

  async open(options: SsoWindowOptions): Promise<string> {
    if (this.activeWindow && !this.activeWindow.isDestroyed()) {
      throw new AppError("VALIDATION_FAILED", "统一登录窗口已打开，请先完成当前登录");
    }
    const timeoutMs = options.timeoutMs || LOGIN_TIMEOUT_MS;
    const callbackHost = new URL(options.callbackUrl).hostname.toLowerCase();
    const authSession = session.fromPartition(PARTITIONS.auth);
    configureBrowserSession(authSession);
    const window = new BrowserWindow({
      width: 1080,
      height: 760,
      minWidth: 880,
      minHeight: 620,
      title: "玑珐AI发布中心 - 统一登录",
      autoHideMenuBar: true,
      backgroundColor: "#f5f7fb",
      webPreferences: {
        partition: PARTITIONS.auth,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webviewTag: false
      }
    });
    this.activeWindow = window;
    window.webContents.setWindowOpenHandler(({ url }) => {
      void this.navigateOrOpenExternal(window, url);
      return { action: "deny" };
    });
    authSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
      callback(false);
    });

    return new Promise<string>((resolve, reject) => {
      let settled = false;
      let timer: NodeJS.Timeout | undefined;

      const cleanup = () => {
        if (timer) {
          clearTimeout(timer);
        }
        authSession.webRequest.onBeforeRequest(null);
        if (!window.isDestroyed()) {
          window.removeAllListeners();
          window.webContents.removeAllListeners("will-redirect");
          window.webContents.removeAllListeners("will-navigate");
          window.webContents.removeAllListeners("did-start-navigation");
        }
        if (this.activeWindow === window) {
          this.activeWindow = null;
        }
      };

      const finish = (ticket?: string, error?: Error) => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        if (!window.isDestroyed()) {
          // Chromium 在 did-start-navigation / did-redirect-navigation 等事件同步派发
          // 期间将 NavigationRequest 标记为不可析构（is_safe_to_delete_，见
          // NavigationRequest::~NavigationRequest 的 CHECK）。若在事件回调里同步
          // close()，窗口关闭会取消正在派发的导航并在析构中触发 CHECK，进程以
          // int3（退出码 0x80000003 / -2147483645）直接崩溃。推迟到派发结束后关闭。
          setImmediate(() => {
            if (!window.isDestroyed()) {
              window.close();
            }
          });
        }
        if (ticket) {
          resolve(ticket);
          return;
        }
        reject(
          error ||
            new AppError("AUTH_REQUIRED", "等待统一登录超时，请在内置浏览器中完成登录后重试", {
              retryable: true
            })
        );
      };

      const inspectUrl = (url: string, event?: Electron.Event): boolean => {
        const ticket = extractTicket(url);
        if (ticket) {
          event?.preventDefault();
          finish(ticket);
          return true;
        }
        try {
          const host = new URL(url).hostname.toLowerCase();
          if (host === callbackHost) {
            event?.preventDefault();
          }
        } catch {
          // 非法导航交给 Chromium 自行处理。
        }
        return false;
      };

      authSession.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (details, callback) => {
        if (settled) {
          callback({ cancel: false });
          return;
        }
        const ticket = extractTicket(details.url);
        if (ticket) {
          finish(ticket);
          callback({ cancel: true });
          return;
        }
        const callbackNavigation =
          details.resourceType === "mainFrame" && sameHost(details.url, callbackHost);
        callback({ cancel: callbackNavigation });
      });

      window.webContents.on("will-redirect", (event, url) => {
        inspectUrl(url, event);
      });
      window.webContents.on("will-navigate", (event, url) => {
        inspectUrl(url, event);
      });
      window.webContents.on("did-start-navigation", (_event, url, inPlace, isMainFrame) => {
        if (isMainFrame && !inPlace) {
          inspectUrl(url);
        }
      });

      window.on("closed", () => {
        finish(undefined, new AppError("BROWSER_CLOSED", "登录窗口已关闭，请重新登录"));
      });

      timer = setTimeout(() => {
        finish(
          undefined,
          new AppError("AUTH_REQUIRED", "等待统一登录超时，请在内置浏览器中完成登录后重试", {
            retryable: true
          })
        );
      }, timeoutMs);

      window.loadURL(options.authUrl).catch((error: Error) => {
        finish(undefined, new AppError("SERVER_UNREACHABLE", `无法打开统一登录页：${error.message}`, {
          retryable: true
        }));
      });
    });
  }

  close(): void {
    if (this.activeWindow && !this.activeWindow.isDestroyed()) {
      this.activeWindow.close();
    }
    this.activeWindow = null;
  }

  private async navigateOrOpenExternal(window: BrowserWindow, url: string): Promise<void> {
    try {
      const host = new URL(url).hostname.toLowerCase();
      if (
        host === "salger.cn" ||
        host.endsWith(".salger.cn") ||
        host === "tmallalipayuc.com" ||
        host.endsWith(".tmallalipayuc.com") ||
        host === "localhost"
      ) {
        await window.loadURL(url);
        return;
      }
    } catch {
      // 非法地址不加载。
    }
    if (/^https?:\/\//i.test(url)) {
      await shell.openExternal(url);
    }
  }
}

function sameHost(url: string, expectedHost: string): boolean {
  try {
    return new URL(url).hostname.toLowerCase() === expectedHost;
  } catch {
    return false;
  }
}

import { PLATFORM_META, type Platform } from "@shared/constants";
import { parseCookieString, platformLabel } from "@shared/platform";
import type { Session, WebContents } from "electron";
import { shell } from "electron";

export function buildBrowserUserAgent(): string {
  const chromeVersion = String(process.versions.chrome || "131").split(".")[0];
  return (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) " +
    "AppleWebKit/537.36 (KHTML, like Gecko) " +
    `Chrome/${chromeVersion}.0.0.0 Safari/537.36`
  );
}

type ConfiguredSession = Session & { __shHeadersConfigured?: boolean };

export function configureBrowserSession(targetSession: Session): void {
  const configuredSession = targetSession as ConfiguredSession;
  if (configuredSession.__shHeadersConfigured) {
    return;
  }
  configuredSession.__shHeadersConfigured = true;
  targetSession.setUserAgent(buildBrowserUserAgent(), "zh-CN,zh;q=0.9");
  targetSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false);
  });
  targetSession.webRequest.onBeforeSendHeaders((details, callback) => {
    callback({
      requestHeaders: {
        ...details.requestHeaders,
        "Accept-Language": "zh-CN,zh;q=0.9"
      }
    });
  });
}

export async function writePlatformCookies(
  targetSession: Session,
  platform: Platform,
  cookieString: string
): Promise<void> {
  const cookies = parseCookieString(cookieString);
  if (!Object.keys(cookies).length) {
    throw new Error("Cookie 为空，请重新授权账号");
  }
  const meta = PLATFORM_META[platform];
  for (const [name, value] of Object.entries(cookies)) {
    for (const domain of meta.cookieDomains) {
      await targetSession.cookies.set({
        url: `https://${domain.replace(/^\./, "")}/`,
        domain,
        path: "/",
        name,
        value,
        secure: true,
        sameSite: "no_restriction"
      });
    }
  }
}

export async function readPlatformCookies(
  targetSession: Session,
  platform: Platform
): Promise<Record<string, string>> {
  const meta = PLATFORM_META[platform];
  const cookies: Record<string, string> = {};
  for (const url of meta.cookieUrls) {
    const entries = await targetSession.cookies.get({ url });
    for (const cookie of entries) {
      if (!cookie.name || cookie.value === undefined || cookie.name in cookies) {
        continue;
      }
      cookies[cookie.name] = cookie.value;
    }
  }
  return cookies;
}

export async function clearSessionPartition(targetSession: Session): Promise<void> {
  await Promise.all([
    targetSession.clearStorageData().catch(() => undefined),
    targetSession.clearCache().catch(() => undefined)
  ]);
}

export async function executeJavaScriptWithTimeout<T>(
  webContents: WebContents,
  script: string,
  timeoutMs = 8_000
): Promise<T | undefined> {
  if (webContents.isDestroyed()) {
    return undefined;
  }
  try {
    return await Promise.race([
      webContents.executeJavaScript(script, true) as Promise<T>,
      new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), timeoutMs))
    ]);
  } catch {
    return undefined;
  }
}

export async function readPlatformProfile(
  webContents: WebContents,
  platform: Platform
): Promise<{ nickname?: string; uid?: string }> {
  const script =
    platform === "zhihu"
      ? ZHIHU_PROFILE_SCRIPT
      : platform === "weibo"
        ? WEIBO_PROFILE_SCRIPT
        : XIAOHONGSHU_PROFILE_SCRIPT;
  const result = await executeJavaScriptWithTimeout<{ nickname?: string; uid?: string }>(
    webContents,
    script,
    12_000
  );
  if (!result) {
    return {};
  }
  const nickname = String(result.nickname || "").trim().slice(0, 64) || undefined;
  const uid = String(result.uid || "").trim() || undefined;
  return { nickname, uid };
}

export function isAllowedPlatformUrl(platform: Platform, rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    const allowed =
      platform === "zhihu"
        ? ["zhihu.com", "www.zhihu.com", "zhuanlan.zhihu.com", "passport.zhihu.com"]
        : platform === "weibo"
          ? ["weibo.com", "www.weibo.com", "passport.weibo.com", "login.sina.com.cn"]
          : [
              "xiaohongshu.com",
              "www.xiaohongshu.com",
              "creator.xiaohongshu.com"
            ];
    return allowed.some((domain) => host === domain || host.endsWith(`.${domain}`));
  } catch {
    return false;
  }
}

export async function openExternalIfHttp(url: string): Promise<void> {
  if (/^https?:\/\//i.test(url)) {
    await shell.openExternal(url);
  }
}

export function platformLogLabel(platform: Platform): string {
  return platformLabel(platform);
}

export const ZHIHU_PROFILE_SCRIPT = `
(async () => {
  try {
    const resp = await fetch("https://www.zhihu.com/api/v4/me", { credentials: "include" });
    if (!resp.ok) return null;
    const data = await resp.json();
    const nickname = (data.name || "").trim();
    const uid = data.id != null ? String(data.id).trim() : "";
    return nickname && uid ? { nickname, uid } : null;
  } catch (error) {
    return null;
  }
})()
`;

export const WEIBO_PROFILE_SCRIPT = `
(async () => {
  const read = () => {
    const cfg = window.$CONFIG || {};
    const user = cfg.user || {};
    const uid = user.id != null ? String(user.id).trim() : "";
    const nickname = String(user.watermark?.nick || user.screen_name || user.name || "").trim();
    return nickname && uid ? { nickname, uid } : null;
  };
  const initial = read();
  if (initial) return initial;
  for (let i = 0; i < 10; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    const current = read();
    if (current) return current;
  }
  return null;
})()
`;

export const XIAOHONGSHU_PROFILE_SCRIPT = `
(async () => {
  const read = () => {
    const state = window.__INITIAL_STATE__;
    const stateUser = state?.user?.userInfo;
    const user = stateUser?.value ?? stateUser?._value ?? stateUser;
    if (!user) return null;
    const nickname = String(user.nickname || "").trim();
    const uid = user.userId != null ? String(user.userId).trim() : "";
    return nickname && uid ? { nickname, uid } : null;
  };
  const initial = read();
  if (initial) return initial;
  for (let i = 0; i < 12; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    const current = read();
    if (current) return current;
  }
  return null;
})()
`;

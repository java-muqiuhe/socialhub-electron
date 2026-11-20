import { PLATFORM_META, PLATFORMS, type Platform } from "./constants";

export function isPlatform(value: unknown): value is Platform {
  return typeof value === "string" && (PLATFORMS as readonly string[]).includes(value);
}

export function toPlatform(value: unknown): Platform {
  const normalized = String(value || "").trim().toLowerCase();
  if (isPlatform(normalized)) {
    return normalized;
  }
  throw new Error(`不支持的平台: ${String(value)}`);
}

export function platformLabel(platform: string): string {
  return isPlatform(platform) ? PLATFORM_META[platform].label : platform;
}

export function parseCookieString(value: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const part of String(value || "").split(";")) {
    const text = part.trim();
    if (!text) {
      continue;
    }
    const index = text.indexOf("=");
    if (index <= 0) {
      continue;
    }
    const key = text.slice(0, index).trim();
    const cookieValue = text.slice(index + 1).trim();
    if (key && !(key in result)) {
      result[key] = cookieValue;
    }
  }
  return result;
}

export function toCookieString(cookies: Record<string, string>): string {
  return Object.entries(cookies)
    .map(([key, value]) => `${key}=${value}`)
    .join("; ");
}

export function filterRequiredCookies(
  cookies: Record<string, string>,
  platform: Platform
): string {
  const meta = PLATFORM_META[platform];
  if (meta.preserveAllCookies) {
    return toCookieString(cookies);
  }
  return toCookieString(
    Object.fromEntries(
      meta.requiredCookies.filter((key) => key in cookies).map((key) => [key, cookies[key]])
    )
  );
}

export function normalizeDisplayName(value: string | null | undefined): string | undefined {
  const text = String(value || "").trim();
  return text ? text.slice(0, 64) : undefined;
}

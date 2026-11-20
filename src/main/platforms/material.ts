import { AppError } from "@shared/errors";
import type { Session } from "electron";
import { mkdir, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { app } from "electron";

export function resolveMaterialUrl(url: string, apiBaseUrl?: string): string {
  const text = String(url || "").trim();
  if (!text) {
    return "";
  }
  if (/^https?:\/\//i.test(text)) {
    return text;
  }
  if (!apiBaseUrl) {
    return text;
  }
  const base = apiBaseUrl.replace(/\/+$/, "");
  if (text.startsWith("/")) {
    return `${base}${text}`;
  }
  if (text.startsWith("sys/common/static/")) {
    return `${base}/${text}`;
  }
  return `${base}/sys/common/static/${text}`;
}

export function needsBackendAuth(url: string, apiBaseUrl?: string): boolean {
  if (!apiBaseUrl) {
    return false;
  }
  const text = String(url || "").trim();
  if (!text) {
    return false;
  }
  if (/^https?:\/\//i.test(text)) {
    return text.startsWith(apiBaseUrl.replace(/\/+$/, ""));
  }
  return true;
}

export async function downloadMaterial(
  targetSession: Session,
  url: string,
  input: { apiBaseUrl?: string; apiToken?: string; timeoutMs?: number } = {}
): Promise<Buffer> {
  const resolved = resolveMaterialUrl(url, input.apiBaseUrl);
  if (!/^https?:\/\//i.test(resolved)) {
    throw new AppError("VALIDATION_FAILED", `素材地址无效：${url}`);
  }
  const headers: Record<string, string> = {};
  if (input.apiToken && needsBackendAuth(url, input.apiBaseUrl)) {
    headers["X-Access-Token"] = input.apiToken;
  }
  const response = await targetSession.fetch(resolved, {
    headers,
    signal: AbortSignal.timeout(input.timeoutMs || 120_000)
  });
  if (!response.ok) {
    throw new AppError("INTERNAL_ERROR", `下载素材失败：HTTP ${response.status}`, {
      retryable: response.status >= 500
    });
  }
  return Buffer.from(await response.arrayBuffer());
}

export async function downloadMaterialToTemp(
  targetSession: Session,
  url: string,
  index: number,
  input: { apiBaseUrl?: string; apiToken?: string; fallbackName?: string } = {}
): Promise<string> {
  const data = await downloadMaterial(targetSession, url, input);
  const directory = join(app.getPath("temp"), "socialhub-electron", "materials");
  await mkdir(directory, { recursive: true });
  const fromUrl = safeFileNameFromUrl(url);
  const fallback = input.fallbackName || `material-${index}`;
  const name = fromUrl || fallback;
  const extension = extname(name);
  const finalName = extension ? name : `${name}.jpg`;
  const path = join(directory, `${Date.now()}-${index}-${finalName}`);
  await writeFile(path, data);
  return path;
}

export function safeFileNameFromUrl(url: string): string {
  try {
    return basename(new URL(url).pathname).replace(/[<>:"/\\|?*\x00-\x1f]/g, "") || "";
  } catch {
    return "";
  }
}

export function mimeTypeForFile(path: string): string {
  const extension = extname(path).toLowerCase();
  if (extension === ".png") {
    return "image/png";
  }
  if (extension === ".gif") {
    return "image/gif";
  }
  if (extension === ".webp") {
    return "image/webp";
  }
  if (extension === ".mp4") {
    return "video/mp4";
  }
  if (extension === ".mov") {
    return "video/quicktime";
  }
  return "image/jpeg";
}

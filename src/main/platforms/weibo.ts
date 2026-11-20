import { PLATFORM_META } from "@shared/constants";
import { AppError } from "@shared/errors";
import { createHash } from "node:crypto";
import type { Session } from "electron";
import type { RawPublishQueueItem } from "../services/api-client";
import { readPlatformCookies } from "../browser/session-utils";
import { PlatformHttp } from "./http";
import { downloadMaterial } from "./material";
import {
  appendWeiboTopic,
  buildWeiboApiContent,
  collectWeiboImageUrls,
  weiboTopics
} from "./weibo-content";

const WEIBO_BASE = "https://weibo.com";
const WEIBO_UPDATE_API = `${WEIBO_BASE}/ajax/statuses/update`;
const WEIBO_MYMBLOG_API = `${WEIBO_BASE}/ajax/statuses/mymblog`;
const WEIBO_UPLOAD_API = "https://picupload.weibo.com/interface/upload.php";
const WEIBO_APP_ID = "339644097";

export interface WeiboPublishResult {
  contentUrl?: string;
  platformPostId?: string;
}

export async function publishWeibo(input: {
  session: Session;
  item: RawPublishQueueItem;
  apiBaseUrl?: string;
  apiToken?: string;
  onProgress?: (message: string) => void;
}): Promise<WeiboPublishResult> {
  const cookies = await readPlatformCookies(input.session, "weibo");
  const missing = PLATFORM_META.weibo.requiredCookies.filter((name) => !(name in cookies));
  if (missing.length) {
    throw new AppError("COOKIE_MISSING", `微博 Cookie 缺少必要字段：${missing.join("、")}`);
  }
  const noteType = String(input.item.noteType || input.item.note.noteType || "image_text").toLowerCase();
  if (noteType === "video") {
    throw new AppError("VALIDATION_FAILED", "微博视频任务需使用 DOM 发布模式");
  }
  const xsrf = cookies["XSRF-TOKEN"] || "";
  const http = new PlatformHttp(input.session, {
    "User-Agent": buildUserAgent(),
    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
    "client-version": "v2.47.25",
    "server-version": "v2025.01.23.1",
    "x-requested-with": "XMLHttpRequest",
    Referer: `${WEIBO_BASE}/`,
    ...(xsrf ? { "x-xsrf-token": xsrf } : {})
  });
  input.onProgress?.("正在校验微博登录状态…");
  const { uid, nickname } = await getSelfInfo(http);
  const content = appendWeiboTopic(buildWeiboApiContent(input.item), weiboTopics(input.item));
  if (!content.trim()) {
    throw new AppError("VALIDATION_FAILED", "微博正文为空，无法发布");
  }
  const pids: string[] = [];
  const imageUrls = collectWeiboImageUrls(input.item.note);
  for (let index = 0; index < imageUrls.length; index += 1) {
    input.onProgress?.(`正在上传微博图片 ${index + 1}/${imageUrls.length}…`);
    const data = await downloadMaterial(input.session, imageUrls[index], {
      apiBaseUrl: input.apiBaseUrl,
      apiToken: input.apiToken
    });
    pids.push(await uploadImage(http, uid, nickname, data));
  }
  input.onProgress?.("正在提交微博…");
  const result = await postStatus(http, content, pids, xsrf);
  const outcome = await resolveOutcome(http, result, uid);
  if (!outcome.contentUrl && !outcome.platformPostId) {
    throw new AppError("WRITE_BACK_FAILED", "微博发布成功但未解析到内容链接或帖子 ID");
  }
  return outcome;
}

async function getSelfInfo(http: PlatformHttp): Promise<{ uid: string; nickname: string }> {
  const response = await http.request(`${WEIBO_BASE}/`, {
    headers: {
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
    }
  });
  if (response.status === 401 || response.status === 403) {
    throw new AppError("PLATFORM_AUTH_REQUIRED", "微博 Cookie 已失效，请重新授权账号");
  }
  const html = await response.text();
  const match = /try\{window\.\$CONFIG = ([\s\S]*?);\}catch\(e\)\{window\.\$CONFIG/.exec(html);
  if (!match) {
    throw new AppError("PLATFORM_AUTH_REQUIRED", "无法解析微博用户信息，Cookie 可能已失效");
  }
  try {
    const config = JSON.parse(match[1]) as {
      user?: { id?: unknown; screen_name?: string; name?: string; watermark?: { nick?: string } };
    };
    const uid = String(config.user?.id || "").trim();
    const nickname = String(
      config.user?.watermark?.nick || config.user?.screen_name || config.user?.name || ""
    ).trim();
    if (!uid) {
      throw new Error("missing uid");
    }
    return { uid, nickname };
  } catch {
    throw new AppError("PLATFORM_AUTH_REQUIRED", "微博账号未登录或 Cookie 无效");
  }
}

async function uploadImage(
  http: PlatformHttp,
  uid: string,
  nickname: string,
  data: Buffer
): Promise<string> {
  if (!data.length) {
    throw new AppError("VALIDATION_FAILED", "微博图片数据为空");
  }
  const query = new URLSearchParams({
    file_source: "1",
    cs: String(crc32(data)),
    ent: "miniblog",
    appid: WEIBO_APP_ID,
    uid,
    raw_md5: createHash("md5").update(data).digest("hex"),
    ori: "1",
    mpos: "1",
    nick: nickname || "",
    pri: "0",
    request_id: String(Date.now()),
    file_size: String(data.length)
  });
  const response = await http.request(`${WEIBO_UPLOAD_API}?${query.toString()}`, {
    method: "POST",
    headers: {
      Accept: "application/json, text/plain, */*",
      "Content-Type": "application/octet-stream",
      Origin: WEIBO_BASE,
      Referer: `${WEIBO_BASE}/`
    },
    body: new Uint8Array(data),
    timeoutMs: 120_000
  });
  if (!response.ok) {
    throw new AppError("INTERNAL_ERROR", `微博图片上传失败：HTTP ${response.status}`);
  }
  const payload = (await response.json()) as Record<string, unknown>;
  const pid = findPicPid(payload);
  if (!pid) {
    throw new AppError("INTERNAL_ERROR", `微博图片上传失败：${JSON.stringify(payload).slice(0, 200)}`);
  }
  return pid;
}

async function postStatus(
  http: PlatformHttp,
  content: string,
  pids: string[],
  xsrf: string
): Promise<Record<string, unknown>> {
  const picEntries = pids.map((pid) => ({ type: "image/jpeg", pid }));
  const form = new URLSearchParams({
    content,
    visible: "0",
    vote: "",
    media: "",
    pic_id: JSON.stringify(picEntries)
  });
  const response = await http.request(WEIBO_UPDATE_API, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Origin: WEIBO_BASE,
      Referer: `${WEIBO_BASE}/`,
      ...(xsrf ? { "x-xsrf-token": xsrf } : {})
    },
    body: form.toString()
  });
  const text = await response.text();
  if (response.status === 401 || response.status === 403) {
    throw new AppError("PLATFORM_AUTH_REQUIRED", "微博 Cookie 已失效，请重新授权账号");
  }
  if (!response.ok) {
    throw new AppError("INTERNAL_ERROR", `微博发布失败：HTTP ${response.status} ${text.slice(0, 200)}`);
  }
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new AppError("INTERNAL_ERROR", "微博发布响应不是有效 JSON");
  }
  if (payload.ok !== 1 && payload.ok !== "1") {
    throw new AppError("INTERNAL_ERROR", `微博发布失败：${String(payload.msg || payload.message || text.slice(0, 200))}`);
  }
  return payload;
}

export async function resolveOutcome(
  http: PlatformHttp,
  result: Record<string, unknown>,
  uid: string
): Promise<WeiboPublishResult> {
  const direct = parseMblogOutcome(result, uid);
  if (direct.contentUrl) {
    return direct;
  }
  const data = result.data as Record<string, unknown> | undefined;
  const nested = data?.status || data?.mblog || data?.weibo;
  if (nested && typeof nested === "object") {
    const outcome = parseMblogOutcome(nested as Record<string, unknown>, uid);
    if (outcome.contentUrl) {
      return outcome;
    }
  }
  if (data) {
    const outcome = parseMblogOutcome(data, uid);
    if (outcome.contentUrl) {
      return outcome;
    }
  }
  const expectedMid = String(
    (data?.mid as unknown) || data?.id || result.mid || result.id || direct.platformPostId || ""
  ).trim();
  const fallback = expectedMid
    ? { ...direct, platformPostId: expectedMid }
    : direct;
  if (!expectedMid || !uid) {
    return fallback;
  }
  try {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const query = new URLSearchParams({ uid, page: "1", feature: "0" });
      const payload = await http.json<Record<string, unknown>>(
        `${WEIBO_MYMBLOG_API}?${query.toString()}`
      );
      const posts = Array.isArray((payload.data as Record<string, unknown> | undefined)?.list)
        ? ((payload.data as Record<string, unknown>).list as Array<Record<string, unknown>>)
        : [];
      const matched = posts.find(
        (post) => String(post.mid || post.id || "").trim() === expectedMid
      );
      if (matched) {
        return parseMblogOutcome(matched, uid);
      }
      await wait(2_000);
    }
  } catch {
    // 回查失败时保留帖子 ID，避免把已发布内容误报为失败。
  }
  return fallback;
}

export function parseMblogOutcome(
  post: Record<string, unknown>,
  uid?: string
): WeiboPublishResult {
  const postId = String(post.mid || post.id || "").trim() || undefined;
  const mblogid = String(post.mblogid || post.bid || "").trim();
  const userId = String(uid || (post.user as Record<string, unknown> | undefined)?.id || "").trim();
  if (userId && mblogid) {
    return {
      contentUrl: `${WEIBO_BASE}/${userId}/${mblogid}`,
      platformPostId: postId || mblogid
    };
  }
  for (const key of ["url", "scheme", "share_url", "content_url", "link"]) {
    const url = normalizeWeiboUrl(String(post[key] || "").trim());
    if (url && url.includes("weibo.com")) {
      return {
        contentUrl: url,
        platformPostId: postId || extractPostIdFromUrl(url)
      };
    }
  }
  return postId ? { platformPostId: postId } : {};
}

function findPicPid(payload: Record<string, unknown>): string | undefined {
  const direct = payload.pid || (payload.pic as Record<string, unknown> | undefined)?.pid;
  if (direct) {
    return String(direct);
  }
  const data = payload.data as Record<string, unknown> | undefined;
  const nested = data?.pic as Record<string, unknown> | undefined;
  return nested?.pid ? String(nested.pid) : undefined;
}

function normalizeWeiboUrl(url: string): string {
  if (!url) {
    return "";
  }
  return url.startsWith("http://") ? `https://${url.slice(7)}` : url.startsWith("//") ? `https:${url}` : url;
}

function extractPostIdFromUrl(url: string): string | undefined {
  const match = /weibo\.com\/\d+\/([^/?#]+)/.exec(url);
  return match?.[1];
}

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

const CRC_TABLE = createCrcTable();

function createCrcTable(): Uint32Array {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
}

function buildUserAgent(): string {
  const chromeVersion = String(process.versions.chrome || "131").split(".")[0];
  return (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) " +
    "AppleWebKit/537.36 (KHTML, like Gecko) " +
    `Chrome/${chromeVersion}.0.0.0 Safari/537.36`
  );
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

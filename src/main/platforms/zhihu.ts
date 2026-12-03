import { AppError } from "@shared/errors";
import { randomUUID } from "node:crypto";
import type { Session } from "electron";
import type { RawPublishQueueItem } from "../services/api-client";
import { PlatformHttp } from "./http";
import { resolveMaterialUrl } from "./material";
import { buildZhihuHtml, plainTextLength } from "./zhihu-content";
import { readPlatformCookies } from "../browser/session-utils";
import { PLATFORM_META } from "@shared/constants";
import { redact } from "../services/logger";

const ZHIHU_BASE = "https://www.zhihu.com";
const ZHIHU_API_V4 = `${ZHIHU_BASE}/api/v4`;
const ZHIHU_CONTENT_PUBLISH = `${ZHIHU_API_V4}/content/publish`;
const ZHIHU_CONTENT_DRAFTS = `${ZHIHU_API_V4}/content/drafts`;
const ZHIHU_UPLOADED_IMAGES = "https://zhuanlan.zhihu.com/api/uploaded_images";
const ZHIHU_LINK_CARD_INFOS = `${ZHIHU_API_V4}/editor/link_card_infos`;

const ZHIHU_AUTH_FAILURE_PATTERN =
  /(?:未登录|登录已过期|登录过期|登录失效|请先登录|重新登录|cookie.{0,12}(?:过期|失效)|session.{0,12}(?:expired|invalid)|login.{0,12}(?:expired|required)|unauthorized|token expired)/i;

function assertZhihuRequestAccepted(status: number, text: string): void {
  if (status !== 401 && status !== 403) {
    return;
  }
  const bodyPreview = redact(text.slice(0, 300));
  if (status === 403) {
    console.warn(
      `[zhihu][warning] platform=zhihu status=${status} body=${bodyPreview}`
    );
  }
  if (status === 401 || ZHIHU_AUTH_FAILURE_PATTERN.test(text)) {
    throw new AppError("PLATFORM_AUTH_REQUIRED", "知乎 Cookie 已失效，请重新授权账号");
  }
  throw new AppError(
    "VALIDATION_FAILED",
    "知乎请求被拒绝（403），可能是风控或 CSRF 校验，请稍后重试或重新授权",
    {
      context: {
        platform: "zhihu",
        status,
        bodyPreview
      }
    }
  );
}

export interface ZhihuPublishResult {
  contentUrl?: string;
  platformPostId?: string;
}

export async function publishZhihu(input: {
  session: Session;
  item: RawPublishQueueItem;
  apiBaseUrl?: string;
  apiToken?: string;
  onProgress?: (message: string) => void;
}): Promise<ZhihuPublishResult> {
  const cookies = await readPlatformCookies(input.session, "zhihu");
  const missing = PLATFORM_META.zhihu.requiredCookies.filter((name) => !(name in cookies));
  if (missing.length) {
    throw new AppError("COOKIE_MISSING", `知乎 Cookie 缺少必要字段：${missing.join("、")}`);
  }
  const xsrfToken = cookies._xsrf?.trim();
  const http = new PlatformHttp(input.session, {
    "User-Agent": buildUserAgent(),
    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
    Referer: `${ZHIHU_BASE}/`,
    Origin: ZHIHU_BASE,
    "x-requested-with": "fetch",
    ...(xsrfToken ? { "x-xsrftoken": xsrfToken } : {})
  });
  input.onProgress?.("正在组装知乎正文内容…");
  const html = await buildZhihuHtml(
    input.item,
    async (url, source) => {
      input.onProgress?.("正在上传知乎配图…");
      return uploadImageByUrl(http, url, source, input.apiBaseUrl);
    },
    async (url, title) => resolveLinkCard(http, url, title)
  );
  const textLength = plainTextLength(html);
  const releaseSection = (
    input.item.releaseSection ||
    input.item.note.releaseSection ||
    "article"
  ).toLowerCase();
  if (releaseSection === "answer") {
    const questionId = String(input.item.questionId || input.item.note.questionId || "").trim();
    if (!questionId) {
      throw new AppError("VALIDATION_FAILED", "知乎写回答缺少 questionId");
    }
    input.onProgress?.("正在提交知乎回答…");
    const payload = buildAnswerPayload(questionId, html, textLength);
    const response = await publishContent(http, payload, xsrfToken);
    const outcome = resolveOutcome(response, "answer", questionId);
    if (!outcome.platformPostId) {
      throw new AppError("WRITE_BACK_FAILED", "知乎发布成功但未解析到回答 ID");
    }
    return outcome;
  }

  input.onProgress?.("正在创建知乎文章草稿…");
  const draftId = await createDraft(http);
  const title = (input.item.note.title || input.item.taskTitle || "无标题").trim().slice(0, 100);
  input.onProgress?.("正在提交知乎文章…");
  try {
    const response = await publishContent(
      http,
      buildArticlePayload(title, draftId, html, textLength),
      xsrfToken
    );
    return resolveOutcome(response, "article", undefined, draftId);
  } catch (error) {
    await deleteDraft(http, draftId).catch(() => undefined);
    throw error;
  }
}

async function publishContent(
  http: PlatformHttp,
  payload: Record<string, unknown>,
  xsrfToken?: string
): Promise<Record<string, unknown>> {
  const response = await http.request(ZHIHU_CONTENT_PUBLISH, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://zhuanlan.zhihu.com",
      Referer: "https://zhuanlan.zhihu.com/",
      ...(xsrfToken ? { "x-xsrftoken": xsrfToken } : {})
    },
    body: JSON.stringify(payload)
  });
  const text = await response.text();
  assertZhihuRequestAccepted(response.status, text);
  if (!response.ok) {
    throw new AppError("INTERNAL_ERROR", `知乎发布失败：HTTP ${response.status} ${text.slice(0, 200)}`);
  }
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new AppError("INTERNAL_ERROR", "知乎发布响应不是有效 JSON");
  }
  const code = Number(data.code);
  if (Number.isFinite(code) && code !== 0) {
    throw new AppError(
      "INTERNAL_ERROR",
      `知乎发布失败：${String(data.message || data.toast_message || "未知错误")}`
    );
  }
  return unwrapPublishResult(data);
}

function buildAnswerPayload(
  questionId: string,
  html: string,
  textLength: number
): Record<string, unknown> {
  const traceId = `${Date.now()},${randomUUID()}`;
  const business = {
    reshipment_settings: "allowed",
    comment_permission: "all",
    reward_setting: { can_reward: false },
    disclaimer_status: "close",
    disclaimer_type: "none",
    commercial_report_info: { is_report: false },
    is_report: false,
    table_of_contents_enabled: false,
    thank_inviter_status: "close",
    thank_inviter: "",
    content: html
  };
  return {
    action: "answer",
    data: {
      publish: { traceId },
      hybridInfo: {},
      draft: { isPublished: false, disabled: 1 },
      extra_info: {
        question_id: String(questionId),
        publisher: "pc",
        pc_business_params: JSON.stringify(business)
      },
      hybrid: { html, textLength },
      reprint: { reshipment_settings: "allowed" },
      commentsPermission: { comment_permission: "all" },
      appreciate: { can_reward: false },
      publishSwitch: { draft_type: "normal" },
      creationStatement: { disclaimer_status: "close", disclaimer_type: "none" },
      commercialReportInfo: { isReport: 0 },
      toFollower: {},
      contentsTables: { table_of_contents_enabled: false },
      thanksInvitation: { thank_inviter_status: "close", thank_inviter: "" }
    }
  };
}

function buildArticlePayload(
  title: string,
  draftId: string,
  html: string,
  textLength: number
): Record<string, unknown> {
  const traceId = `${Date.now()},${randomUUID()}`;
  const business = {
    commentPermission: "anyone",
    disclaimer_type: "none",
    disclaimer_status: "close",
    table_of_contents_enabled: false,
    content: html,
    title,
    commercial_report_info: { commercial_types: [] },
    commercial_zhitask_bind_info: null,
    canReward: false
  };
  return {
    action: "article",
    data: {
      publish: { traceId },
      extra_info: {
        publisher: "pc",
        pc_business_params: JSON.stringify(business)
      },
      draft: { disabled: 1, id: draftId, isPublished: false },
      commentsPermission: { comment_permission: "anyone" },
      creationStatement: { disclaimer_type: "none", disclaimer_status: "close" },
      contentsTables: { table_of_contents_enabled: false },
      commercialReportInfo: { isReport: 0 },
      appreciate: { can_reward: false },
      hybridInfo: {},
      hybrid: { html, textLength },
      title: { title }
    }
  };
}

async function createDraft(http: PlatformHttp): Promise<string> {
  const data = await http.json<Record<string, unknown>>(ZHIHU_CONTENT_DRAFTS, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "article" })
  });
  const draftId = String(
    (data.data as Record<string, unknown> | undefined)?.content_id || data.content_id || ""
  ).trim();
  if (!draftId) {
    throw new AppError("WRITE_BACK_FAILED", "创建知乎草稿失败");
  }
  return draftId;
}

async function deleteDraft(http: PlatformHttp, draftId: string): Promise<void> {
  await http.request(`${ZHIHU_CONTENT_DRAFTS}/${encodeURIComponent(draftId)}`, {
    method: "DELETE"
  });
}

export async function uploadImageByUrl(
  http: PlatformHttp,
  imageUrl: string,
  source: string,
  apiBaseUrl?: string
): Promise<{ src: string }> {
  const resolved = resolveMaterialUrl(imageUrl, apiBaseUrl);
  if (!/^https?:\/\//i.test(resolved)) {
    throw new AppError("VALIDATION_FAILED", `知乎图片地址无效：${imageUrl}`);
  }
  if (/zhimg\.com|zhihu\.com/i.test(resolved)) {
    return { src: resolved };
  }
  const form = new URLSearchParams({ url: resolved, source: source || "article" });
  const response = await http.request(ZHIHU_UPLOADED_IMAGES, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Origin: "https://zhuanlan.zhihu.com",
      Referer: "https://zhuanlan.zhihu.com/"
    },
    body: form.toString()
  });
  const text = await response.text();
  assertZhihuRequestAccepted(response.status, text);
  if (response.ok) {
    try {
      const data = JSON.parse(text) as Record<string, unknown>;
      const src = String(data.src || data.original_src || "").trim();
      if (src) {
        return { src };
      }
    } catch {
      // 图片仍可回退为原始素材地址，避免因单张图片阻断整篇发布。
    }
  }
  return { src: resolved };
}

export async function resolveLinkCard(
  http: PlatformHttp,
  url: string,
  fallbackTitle: string
): Promise<{ url: string; title: string }> {
  try {
    const query = new URLSearchParams({ scene: "editor", urls: url });
    const response = await http.json<Record<string, unknown>>(
      `${ZHIHU_LINK_CARD_INFOS}?${query.toString()}`,
      {
        headers: {
          Origin: "https://zhuanlan.zhihu.com",
          Referer: "https://zhuanlan.zhihu.com/"
        }
      }
    );
    const data = Array.isArray(response.data) ? response.data[0] : undefined;
    if (data && typeof data === "object") {
      const item = data as Record<string, unknown>;
      return {
        url: String(item.url || url),
        title: String(item.title || fallbackTitle || url)
      };
    }
  } catch {
    // 外链卡片解析失败时保留普通链接。
  }
  return { url, title: fallbackTitle || url };
}

function unwrapPublishResult(data: Record<string, unknown>): Record<string, unknown> {
  const inner = data.data;
  if (inner && typeof inner === "object" && !Array.isArray(inner)) {
    const record = inner as Record<string, unknown>;
    const result = record.result;
    if (typeof result === "string" && result.trim()) {
      try {
        const parsed = JSON.parse(result) as unknown;
        return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : { result };
      } catch {
        return { result };
      }
    }
    if (result && typeof result === "object") {
      return result as Record<string, unknown>;
    }
    if (Object.keys(record).length) {
      return record;
    }
  }
  return data;
}

export function resolveOutcome(
  result: Record<string, unknown>,
  section: "article" | "answer",
  questionId?: string,
  draftId?: string
): ZhihuPublishResult {
  const payload = unwrapPublishResult(result);
  const published = isRecord(payload.published) ? payload.published : undefined;
  const publish = isRecord(payload.publish) ? payload.publish : undefined;
  const directUrl = firstText(
    payload.url,
    payload._content_url,
    payload.full_url,
    payload.share_url,
    payload.content_url,
    payload.link,
    published?.url,
    publish?.url
  );
  if (isZhihuContentUrl(directUrl)) {
    const postId =
      extractIdFromUrl(directUrl) ||
      firstText(
        payload.answer_id,
        payload.article_id,
        payload.content_id,
        payload.post_id,
        publish?.id,
        published?.id,
        payload.id,
        draftId
      ) ||
      undefined;
    return { contentUrl: normalizeAnswerUrl(directUrl, questionId), platformPostId: postId };
  }

  const postId = firstText(
    payload.answer_id,
    payload.article_id,
    payload.content_id,
    payload.post_id,
    published?.id,
    publish?.id,
    payload.id,
    draftId
  );
  if (!postId) {
    return {};
  }
  if (section === "answer" && questionId) {
    return {
      platformPostId: postId,
      contentUrl: `${ZHIHU_BASE}/question/${questionId}/answer/${postId}`
    };
  }
  return {
    platformPostId: postId,
    contentUrl: `https://zhuanlan.zhihu.com/p/${postId}`
  };
}

function normalizeAnswerUrl(url: string, questionId?: string): string {
  const match = /\/api\/v4\/answers\/([^/?#]+)/.exec(url);
  return match && questionId ? `${ZHIHU_BASE}/question/${questionId}/answer/${match[1]}` : url;
}

function extractIdFromUrl(url: string): string | undefined {
  const match = /\/(?:p|answer|answers)\/([^/?#]+)/.exec(url);
  return match?.[1];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isZhihuContentUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }
    return parsed.hostname === "zhihu.com" || parsed.hostname.endsWith(".zhihu.com");
  } catch {
    return false;
  }
}

function firstText(...values: unknown[]): string {
  for (const value of values) {
    const text = String(value ?? "").trim();
    if (text) {
      return text;
    }
  }
  return "";
}

function buildUserAgent(): string {
  const chromeVersion = String(process.versions.chrome || "131").split(".")[0];
  return (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) " +
    "AppleWebKit/537.36 (KHTML, like Gecko) " +
    `Chrome/${chromeVersion}.0.0.0 Safari/537.36`
  );
}

import { PUBLISH_PERMISSION, PUBLISH_PERMISSION_MESSAGE, type Platform } from "@shared/constants";
import type {
  AccountValidation,
  PublishedArticle,
  PublishedArticlePage,
  ServerAccount
} from "@shared/contracts";
import { AppError } from "@shared/errors";
import { toPlatform } from "@shared/platform";

export interface RawPublishNote {
  id: string;
  title: string;
  body: string;
  noteType?: string;
  releaseSection?: string;
  questionId?: string;
  questionTitle?: string;
  topicTags: string[];
  blocks: Array<Record<string, unknown>>;
  coverMaterials: Array<Record<string, unknown>>;
  coverCreativeId?: string;
  declare?: string;
}

export interface RawPublishQueueItem {
  id: string;
  taskId: string;
  accountId: string;
  platform: Platform;
  cookies: string;
  note: RawPublishNote;
  taskTitle?: string;
  releaseSection?: string;
  questionId?: string;
  accountNickname?: string;
  planPublishAt?: string;
  noteType?: string;
  listingUrl?: string;
  listingTitle?: string;
}

export interface RawMetricItem {
  itemId: string;
  platformPostId?: string;
  contentUrl?: string;
  actualPublishAt?: string;
}

export interface RawMetricTask {
  accountId: string;
  platform: Platform;
  accountNickname?: string;
  accountUid?: string;
  cookies: string;
  items: RawMetricItem[];
}

export interface ApiClientOptions {
  baseUrl: string;
  token?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  onUnauthorized?: () => void;
}

type HttpMethod = "GET" | "POST" | "PUT" | "DELETE";

interface RequestOptions {
  body?: unknown;
  form?: Record<string, string>;
  params?: Record<string, string | number | undefined | null>;
  timeoutMs?: number;
  authRequired?: boolean;
  allowRedirect?: boolean;
}

export class ApiClient {
  readonly baseUrl: string;
  private token: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly onUnauthorized?: () => void;

  constructor(options: ApiClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.token = options.token || "";
    this.timeoutMs = options.timeoutMs || 30_000;
    this.fetchImpl = options.fetchImpl || globalThis.fetch.bind(globalThis);
    this.onUnauthorized = options.onUnauthorized;
  }

  setToken(token: string): void {
    this.token = token;
  }

  hasToken(): boolean {
    return Boolean(this.token);
  }

  async healthCheck(): Promise<void> {
    await this.request("GET", "/api/v1/worker/health");
  }

  async listAccounts(platform?: Platform): Promise<ServerAccount[]> {
    const result = await this.request<unknown>("GET", "/api/v1/accounts", {
      params: { platform: platform ? platform.toUpperCase() : undefined }
    });
    return asArray(result).map((item) => ({
      id: text(item.id),
      platform: toPlatform(item.platform),
      nickname: text(item.nickname),
      uid: optionalText(item.uid),
      active: item.active !== false
    }));
  }

  async validateAccounts(accountIds?: string[]): Promise<AccountValidation[]> {
    const result = await this.request<unknown>("POST", "/api/v1/accounts/validate", {
      body: accountIds?.length ? { accountIds } : {},
      timeoutMs: 120_000
    });
    return asArray(result).map((item) => ({
      id: text(item.id),
      platform: toPlatform(item.platform),
      nickname: text(item.nickname),
      uid: optionalText(item.uid),
      valid: Boolean(item.valid),
      message: text(item.message)
    }));
  }

  async uploadCookie(input: {
    platform: Platform;
    cookies: string;
    accountId?: string;
    nickname?: string;
    uid?: string;
  }): Promise<ServerAccount> {
    const body: Record<string, unknown> = {
      platform: input.platform,
      cookies: input.cookies
    };
    if (input.accountId) {
      body.accountId = input.accountId;
    }
    if (input.nickname) {
      body.nickname = input.nickname;
    }
    if (input.uid) {
      body.uid = input.uid;
    }
    const result = await this.request<Record<string, unknown>>("POST", "/api/v1/accounts/sync", {
      body
    });
    return {
      id: text(result.id),
      platform: toPlatform(result.platform || input.platform),
      nickname: text(result.nickname || input.nickname),
      uid: optionalText(result.uid || input.uid),
      active: result.active !== false
    };
  }

  async listPublishQueue(): Promise<RawPublishQueueItem[]> {
    const result = await this.request<unknown>("GET", "/api/v1/publish/queue");
    return asArray(result).map(parseQueueItem);
  }

  async getPublishPayload(itemId: string, allowEarly = false): Promise<RawPublishQueueItem> {
    const result = await this.request<Record<string, unknown>>(
      "GET",
      `/api/v1/publish/items/${encodeURIComponent(itemId)}`,
      { params: allowEarly ? { allowEarly: "true" } : undefined }
    );
    return parseQueueItem(result);
  }

  async startPublishItem(itemId: string, allowEarly = false): Promise<void> {
    await this.request("POST", `/api/v1/publish/items/${encodeURIComponent(itemId)}/start`, {
      params: allowEarly ? { allowEarly: "true" } : undefined
    });
  }

  async completePublishItem(
    itemId: string,
    contentUrl?: string,
    platformPostId?: string
  ): Promise<void> {
    if (!contentUrl && !platformPostId) {
      throw new AppError("WRITE_BACK_FAILED", "发布成功回传缺少 contentUrl 与 platformPostId");
    }
    await this.request("POST", `/api/v1/publish/items/${encodeURIComponent(itemId)}/complete`, {
      body: {
        ...(contentUrl ? { contentUrl } : {}),
        ...(platformPostId ? { platformPostId } : {})
      }
    });
  }

  async failPublishItem(itemId: string, reason: string): Promise<void> {
    await this.request("POST", `/api/v1/publish/items/${encodeURIComponent(itemId)}/fail`, {
      body: { failReason: reason.slice(0, 500) }
    });
  }

  async listMetricQueue(force = false): Promise<RawMetricTask[]> {
    const result = await this.request<unknown>("GET", "/api/v1/metrics/queue", {
      params: force ? { force: "true" } : undefined
    });
    return asArray(result)
      .map<RawMetricTask | null>((raw) => {
        const items = asArray(raw.items)
          .map((item) => ({
            itemId: text(item.itemId),
            platformPostId: optionalText(item.platformPostId),
            contentUrl: optionalText(item.contentUrl),
            actualPublishAt: optionalText(item.actualPublishAt)
          }))
          .filter((item) => item.itemId);
        if (!items.length) {
          return null;
        }
        return {
          accountId: text(raw.accountId),
          platform: toPlatform(raw.platform),
          accountNickname: optionalText(raw.accountNickname),
          accountUid: optionalText(raw.accountUid),
          cookies: text(raw.cookies),
          items
        };
      })
      .filter((item): item is RawMetricTask => Boolean(item?.accountId && item.cookies));
  }

  async reportMetricResults(
    accountId: string,
    platform: Platform,
    results: Array<{ itemId: string; readCount: number | null }>
  ): Promise<number> {
    if (!results.length) {
      return 0;
    }
    const result = await this.request<unknown>("POST", "/api/v1/metrics/results", {
      body: {
        accountId,
        platform,
        items: results.map((item) => ({
          itemId: item.itemId,
          readCount: item.readCount
        }))
      },
      timeoutMs: 120_000
    });
    return Number(result || 0);
  }

  async listPublishedArticles(input: {
    pageNo: number;
    pageSize: number;
    platform?: Platform;
    keyword?: string;
  }): Promise<PublishedArticlePage> {
    const result = await this.request<Record<string, unknown>>(
      "GET",
      "/api/v1/published-articles/page",
      {
        params: {
          pageNo: input.pageNo,
          pageSize: input.pageSize,
          platform: input.platform,
          keyword: input.keyword?.trim() || undefined
        }
      }
    );
    const records = asArray(result.records).map((raw) => ({
      id: text(raw.id),
      title: text(raw.title),
      platform: toPlatform(raw.platform),
      contentUrl: optionalText(raw.contentUrl),
      readCount: asNumber(raw.readCount) ?? undefined,
      actualPublishAt: formatDateTime(raw.actualPublishAt)
    }));
    const total = asNumber(result.total);
    return {
      total: total ?? records.length,
      records
    };
  }

  async postRoot<T>(
    path: string,
    body: unknown,
    options: { timeoutMs?: number; headers?: Record<string, string> } = {}
  ): Promise<T> {
    const url = `${this.baseUrl}${path.startsWith("/") ? path : `/${path}`}`;
    const response = await this.fetchWithTimeout(
      url,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(options.headers || {})
        },
        body: JSON.stringify(body)
      },
      options.timeoutMs
    );
    const payload = await readJson(response);
    return parseEnvelope<T>(payload, false);
  }

  async request<T>(
    method: HttpMethod,
    path: string,
    options: RequestOptions = {}
  ): Promise<T> {
    const url = `${this.baseUrl}${path.startsWith("/") ? path : `/${path}`}${toQuery(
      options.params
    )}`;
    const headers: Record<string, string> = {
      Accept: "application/json"
    };
    if (options.authRequired !== false && this.token) {
      headers["X-Access-Token"] = this.token;
    }
    let body: BodyInit | undefined;
    if (options.form) {
      headers["Content-Type"] = "application/x-www-form-urlencoded";
      body = new URLSearchParams(options.form).toString();
    } else if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(options.body);
    }
    const response = await this.fetchWithTimeout(
      url,
      {
        method,
        headers,
        body,
        redirect: options.allowRedirect === false ? "manual" : "follow"
      },
      options.timeoutMs
    );
    if (response.status === 401) {
      this.onUnauthorized?.();
      throw new AppError("SESSION_EXPIRED", "登录凭证已过期或无效，请重新登录", {
        context: { status: 401 }
      });
    }
    if (response.status === 403) {
      throw new AppError("PERMISSION_DENIED", PUBLISH_PERMISSION_MESSAGE, {
        context: { status: 403 }
      });
    }
    if (!response.ok) {
      throw new AppError(
        "INTERNAL_ERROR",
        `后端请求失败：HTTP ${response.status}`,
        { retryable: response.status >= 500, context: { status: response.status, path } }
      );
    }
    const payload = await readJson(response);
    try {
      return parseEnvelope<T>(payload, true);
    } catch (error) {
      if (error instanceof AppError && error.code === "SESSION_EXPIRED") {
        this.onUnauthorized?.();
      }
      throw error;
    }
  }

  private async fetchWithTimeout(
    url: string,
    init: RequestInit,
    timeoutMs = this.timeoutMs
  ): Promise<Response> {
    try {
      return await this.fetchImpl(url, {
        ...init,
        signal: AbortSignal.timeout(timeoutMs)
      });
    } catch (error) {
      if (error instanceof AppError) {
        throw error;
      }
      throw new AppError("SERVER_UNREACHABLE", "无法连接后端服务器，请检查网络或服务器地址", {
        retryable: true,
        cause: error,
        context: { url }
      });
    }
  }
}

export function parseEnvelope<T>(payload: unknown, requireEnvelope: boolean): T {
  if (!isRecord(payload)) {
    throw new AppError("INTERNAL_ERROR", "后端响应格式不正确");
  }
  let success: boolean;
  let code: unknown;
  let message: string;
  let result: unknown;

  if ("success" in payload) {
    success = Boolean(payload.success);
    code = payload.code;
    message = text(payload.message || payload.msg);
    result = payload.result;
  } else if ("code" in payload) {
    code = payload.code;
    const numericCode = Number(code);
    success = numericCode === 0 || numericCode === 200;
    message = text(payload.msg || payload.message);
    result = payload.data;
  } else if (!requireEnvelope) {
    return payload as T;
  } else {
    throw new AppError("INTERNAL_ERROR", "后端响应格式不正确");
  }

  if (success) {
    return result as T;
  }
  throw mapPayloadError(message, code);
}

export function mapPayloadError(message: string, code: unknown): AppError {
  const normalized = String(message || "").trim();
  const numericCode = Number(code);
  const lowered = normalized.toLowerCase();
  if (
    numericCode === 401 ||
    (lowered.includes("token") && (lowered.includes("invalid") || lowered.includes("expired"))) ||
    normalized.includes("登录凭证") ||
    lowered.includes("token失效")
  ) {
    return new AppError("SESSION_EXPIRED", "登录凭证已过期或无效，请重新登录", {
      context: { code }
    });
  }
  if (
    numericCode === 403 ||
    lowered.includes("does not have permission") ||
    normalized.includes("没有权限") ||
    normalized.includes("缺少权限")
  ) {
    return new AppError(
      "PERMISSION_DENIED",
      normalized.includes(PUBLISH_PERMISSION) ? PUBLISH_PERMISSION_MESSAGE : normalized || PUBLISH_PERMISSION_MESSAGE,
      { context: { code } }
    );
  }
  return new AppError("INTERNAL_ERROR", normalized || "后端操作失败", {
    retryable: false,
    context: { code }
  });
}

function parseQueueItem(raw: Record<string, unknown>): RawPublishQueueItem {
  const noteRaw = isRecord(raw.note) ? raw.note : {};
  const releaseSection = optionalText(raw.releaseSection || noteRaw.releaseSection);
  const questionId = optionalText(raw.questionId || noteRaw.questionId);
  return {
    id: text(raw.id),
    taskId: text(raw.taskId),
    accountId: text(raw.accountId),
    platform: toPlatform(raw.platform),
    cookies: text(raw.cookies),
    note: {
      id: text(noteRaw.id || raw.noteId),
      title: text(noteRaw.title),
      body: text(noteRaw.body),
      noteType: optionalText(noteRaw.noteType),
      releaseSection,
      questionId,
      questionTitle: optionalText(noteRaw.questionTitle),
      topicTags: asArray(noteRaw.topicTags).map(String),
      blocks: asArray(noteRaw.blocks).filter(isRecord),
      coverMaterials: asArray(noteRaw.coverMaterials).filter(isRecord),
      coverCreativeId: optionalText(noteRaw.coverCreativeId),
      declare: optionalText(noteRaw.declare)
    },
    taskTitle: optionalText(raw.taskTitle),
    releaseSection,
    questionId,
    accountNickname: optionalText(raw.accountNickname),
    planPublishAt: formatDateTime(raw.planPublishAt),
    noteType: optionalText(raw.noteType || noteRaw.noteType),
    listingUrl: optionalText(raw.listingUrl),
    listingTitle: optionalText(raw.listingTitle)
  };
}

async function readJson(response: Response): Promise<unknown> {
  const textBody = await response.text();
  if (!textBody.trim()) {
    return {};
  }
  try {
    return JSON.parse(textBody);
  } catch {
    throw new AppError("INTERNAL_ERROR", "后端响应不是有效 JSON", {
      retryable: response.ok,
      context: { status: response.status }
    });
  }
}

function toQuery(params?: Record<string, string | number | undefined | null>): string {
  if (!params) {
    return "";
  }
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") {
      continue;
    }
    search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function asArray(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function text(value: unknown): string {
  return String(value ?? "").trim();
}

function optionalText(value: unknown): string | undefined {
  const normalized = text(value);
  return normalized || undefined;
}

function asNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function formatDateTime(value: unknown): string | undefined {
  const normalized = text(value).replace("T", " ");
  return normalized ? normalized.slice(0, 19) : undefined;
}

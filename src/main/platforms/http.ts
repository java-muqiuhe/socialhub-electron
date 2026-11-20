import { AppError } from "@shared/errors";
import type { Session } from "electron";

export interface PlatformHttpOptions {
  timeoutMs?: number;
}

export class PlatformHttp {
  constructor(
    private readonly session: Session,
    private readonly defaultHeaders: Record<string, string> = {}
  ) {}

  async request(
    url: string,
    init: RequestInit & { timeoutMs?: number } = {}
  ): Promise<Response> {
    const timeoutMs = init.timeoutMs || 90_000;
    try {
      return await this.session.fetch(url, {
        ...init,
        headers: {
          ...this.defaultHeaders,
          ...(init.headers || {})
        },
        signal: AbortSignal.timeout(timeoutMs)
      });
    } catch (error) {
      throw new AppError("SERVER_UNREACHABLE", `平台请求失败：${url}`, {
        retryable: true,
        cause: error
      });
    }
  }

  async json<T>(url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<T> {
    let response: Response;
    try {
      response = await this.request(url, init);
    } catch (error) {
      throw error;
    }
    const text = await response.text();
    if (!response.ok) {
      throw new AppError("INTERNAL_ERROR", `平台接口返回 HTTP ${response.status}: ${text.slice(0, 200)}`, {
        retryable: response.status >= 500,
        context: { status: response.status, url }
      });
    }
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new AppError("INTERNAL_ERROR", "平台接口返回内容不是有效 JSON", {
        context: { url }
      });
    }
  }

  async formText(url: string, form: Record<string, string>, timeoutMs = 90_000): Promise<Response> {
    return this.request(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: new URLSearchParams(form).toString(),
      timeoutMs
    });
  }
}

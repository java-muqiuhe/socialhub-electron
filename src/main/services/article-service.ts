import type {
  ArticlePageInput,
  PublishedArticlePage
} from "@shared/contracts";
import { AppError } from "@shared/errors";
import { shell } from "electron";
import type { AuthService } from "./auth-service";

export class ArticleService {
  constructor(private readonly auth: AuthService) {}

  async page(input: ArticlePageInput): Promise<PublishedArticlePage> {
    this.auth.requireToken();
    const pageNo = Math.max(1, Math.round(Number(input.pageNo) || 1));
    const pageSize = Math.min(100, Math.max(1, Math.round(Number(input.pageSize) || 20)));
    return this.auth.createClient().listPublishedArticles({
      pageNo,
      pageSize,
      platform: input.platform,
      keyword: String(input.keyword || "").trim() || undefined
    });
  }

  async open(url: string): Promise<void> {
    const normalized = String(url || "").trim();
    let parsed: URL;
    try {
      parsed = new URL(normalized);
    } catch {
      throw new AppError("VALIDATION_FAILED", "文章地址无效");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new AppError("VALIDATION_FAILED", "只允许打开 HTTP 或 HTTPS 文章地址");
    }
    await shell.openExternal(parsed.toString());
  }
}

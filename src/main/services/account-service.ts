import type {
  AccountValidation,
  CollectorBounds,
  CollectorSnapshot,
  CollectorSwitchInput,
  CookieUploadItem,
  CookieUploadSummary,
  ServerAccount
} from "@shared/contracts";
import type { Platform } from "@shared/constants";
import { AppError } from "@shared/errors";
import { platformLabel } from "@shared/platform";
import { EventEmitter } from "node:events";
import type { CollectorManager } from "../browser/collector-manager";
import type { AuthService } from "./auth-service";
import type { LogService } from "./logger";

export class AccountService {
  private readonly events = new EventEmitter();
  private pollTimer?: NodeJS.Timeout;
  private polling = false;
  private uploading = false;
  private lastValidation: AccountValidation[] = [];

  constructor(
    private readonly auth: AuthService,
    private readonly collector: CollectorManager,
    private readonly logger: LogService
  ) {}

  list(platform?: Platform): Promise<ServerAccount[]> {
    return this.auth.createClient().listAccounts(platform);
  }

  async validate(accountIds?: string[]): Promise<AccountValidation[]> {
    const results = await this.auth.createClient().validateAccounts(accountIds);
    this.lastValidation = results;
    const invalid = results.filter((item) => !item.valid).length;
    this.logger.info(
      "accounts",
      `Cookie 有效性检测完成：${results.length} 个账号，失效 ${invalid} 个`
    );
    this.events.emit("validation", results);
    return results;
  }

  lastValidationResults(): AccountValidation[] {
    return [...this.lastValidation];
  }

  openCollector(input: {
    slots: number;
    platforms?: Platform[];
  }): Promise<CollectorSnapshot> {
    this.auth.requireToken();
    return this.collector.open(input).then((snapshot) => {
      this.startPolling();
      this.logger.info("accounts", `已打开 ${snapshot.slots.length} 个账号授权窗口`);
      return snapshot;
    });
  }

  async openPlatformLogin(platform: Platform, expectedAccount?: ServerAccount): Promise<void> {
    this.auth.requireToken();
    await this.collector.openPlatformLogin(platform, expectedAccount);
    this.startPolling();
    this.logger.info(
      "accounts",
      `已打开${platformLabel(platform)}登录页${expectedAccount ? `，目标账号：${expectedAccount.nickname}` : ""}`
    );
  }

  inspect(refresh = false): Promise<CollectorSnapshot> {
    return this.collector.inspect(refresh);
  }

  setCollectorBounds(bounds: CollectorBounds): void {
    this.collector.setBounds(bounds);
  }

  switchCollector(input: CollectorSwitchInput): Promise<CollectorSnapshot> {
    return this.collector.switchTo(input.slot, input.platform);
  }

  async uploadReadyCookies(): Promise<CookieUploadSummary> {
    if (this.uploading) {
      throw new AppError("VALIDATION_FAILED", "Cookie 正在上传，请稍候");
    }
    this.uploading = true;
    try {
      const client = this.auth.createClient();
      const candidates = await this.collector.getUploadCandidates();
      const items: CookieUploadItem[] = [];
      if (!candidates.length) {
        const snapshot = await this.collector.inspect(true);
        for (const slot of snapshot.slots) {
          for (const state of slot.platforms) {
            if (state.ready) {
              continue;
            }
            if (state.status === "uploaded") {
              continue;
            }
            items.push(
              this.collector.buildUploadFailure(
                slot.slot,
                slot.label,
                state.platform,
                state.message || "Cookie 尚未就绪"
              )
            );
          }
        }
        return {
          total: items.length,
          successCount: 0,
          failedCount: items.length,
          items,
          accounts: [],
          message: items.length
            ? "没有可上传的完整 Cookie，请完成平台登录并刷新状态"
            : "没有可上传的 Cookie，请先打开账号授权"
        };
      }

      for (const candidate of candidates) {
        try {
          const account = await client.uploadCookie({
            platform: candidate.platform,
            cookies: candidate.cookieString,
            nickname: candidate.nickname,
            uid: candidate.uid
          });
          this.collector.markUploaded(candidate.slot, candidate.platform);
          items.push({
            slot: candidate.slot,
            label: candidate.label,
            platform: candidate.platform,
            success: true,
            nickname: account.nickname || candidate.nickname,
            uid: account.uid || candidate.uid,
            accountId: account.id,
            message: "上传成功"
          });
        } catch (error) {
          items.push({
            slot: candidate.slot,
            label: candidate.label,
            platform: candidate.platform,
            success: false,
            nickname: candidate.nickname,
            uid: candidate.uid,
            message: error instanceof Error ? error.message : "上传失败"
          });
        }
      }
      const successCount = items.filter((item) => item.success).length;
      const accounts = await client.listAccounts().catch(() => []);
      if (successCount > 0) {
        this.events.emit("accounts-changed", accounts);
      }
      const failedCount = items.length - successCount;
      const message = `上传完成：${successCount}/${items.length} 个平台授权成功`;
      successCount > 0
        ? this.logger.success("accounts", message)
        : this.logger.warning("accounts", message);
      if (failedCount > 0) {
        for (const item of items.filter((entry) => !entry.success)) {
          this.logger.warning(
            "accounts",
            `${item.label} · ${platformLabel(item.platform)}上传失败：${item.message}`
          );
        }
      }
      return {
        total: items.length,
        successCount,
        failedCount,
        items,
        accounts,
        message
      };
    } finally {
      this.uploading = false;
    }
  }

  async closeCollector(): Promise<void> {
    this.stopPolling();
    await this.collector.close();
    this.logger.info("accounts", "已关闭账号授权浏览器");
  }

  onCollectorChanged(handler: (snapshot: CollectorSnapshot) => void): () => void {
    this.events.on("collector", handler);
    return () => this.events.off("collector", handler);
  }

  onAccountsChanged(handler: (accounts: ServerAccount[]) => void): () => void {
    this.events.on("accounts-changed", handler);
    return () => this.events.off("accounts-changed", handler);
  }

  onValidationChanged(handler: (results: AccountValidation[]) => void): () => void {
    this.events.on("validation", handler);
    return () => this.events.off("validation", handler);
  }

  emitCollector(snapshot: CollectorSnapshot): void {
    this.events.emit("collector", snapshot);
  }

  stop(): void {
    this.stopPolling();
  }

  private startPolling(): void {
    this.stopPolling();
    this.pollTimer = setInterval(() => {
      if (this.polling || !this.collector.isOpen()) {
        return;
      }
      this.polling = true;
      this.collector
        .inspect(false)
        .catch(() => undefined)
        .finally(() => {
          this.polling = false;
        });
    }, 2_000);
  }

  private stopPolling(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = undefined;
    }
    this.polling = false;
  }
}

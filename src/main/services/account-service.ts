import type {
  AccountCookieUploadItem,
  AccountCookieUploadSummary,
  AccountPreviewBounds,
  AccountPreviewLoginInput,
  AccountPreviewOpenInput,
  AccountPreviewReloadInput,
  AccountPreviewReorderInput,
  AccountPreviewScrollInput,
  AccountPreviewScrollState,
  AccountPreviewTabInput,
  AccountPreviewWorkspace,
  AccountPreviewZoomInput,
  AccountValidation,
  ServerAccount
} from "@shared/contracts";
import type { Platform } from "@shared/constants";
import { AppError } from "@shared/errors";
import { platformLabel } from "@shared/platform";
import { EventEmitter } from "node:events";
import type {
  AccountPreviewManager,
  PreviewCookieCandidate,
  PreviewInspection
} from "../browser/account-preview-manager";
import type { AccountCookieStore } from "./account-cookie-store";
import type { AuthService } from "./auth-service";
import type { LogService } from "./logger";

export class AccountService {
  private readonly events = new EventEmitter();
  private pollTimer?: NodeJS.Timeout;
  private polling = false;
  private readonly syncAttempts = new Map<string, LoginSyncAttempt>();
  private readonly cacheInvalidatedSessions = new Set<string>();
  private lastValidation: AccountValidation[] = [];
  private uploading = false;

  constructor(
    private readonly auth: AuthService,
    private readonly preview: AccountPreviewManager,
    private readonly cookieStore: AccountCookieStore,
    private readonly logger: LogService
  ) {}

  list(platform?: Platform): Promise<ServerAccount[]> {
    return this.auth.createClient().listAccounts(platform);
  }

  async validate(accountIds?: string[]): Promise<AccountValidation[]> {
    const results = await this.auth.createClient().validateAccounts(accountIds);
    this.mergeValidation(results);
    const invalid = results.filter((item) => !item.valid).length;
    this.logger.info(
      "accounts",
      `Cookie 有效性检测完成：${results.length} 个账号，失效 ${invalid} 个`
    );
    return results;
  }

  lastValidationResults(): AccountValidation[] {
    return [...this.lastValidation];
  }

  async uploadCachedCookies(): Promise<AccountCookieUploadSummary> {
    this.auth.requireToken();
    if (this.uploading) {
      throw new AppError("VALIDATION_FAILED", "Cookie 正在上传，请稍候");
    }
    const serverUrl = this.auth.getServerUrl();
    const cached = await this.cookieStore.list(serverUrl);
    if (!cached.length) {
      return {
        total: 0,
        successCount: 0,
        failedCount: 0,
        items: [],
        message: "本机暂无可上传的平台 Cookie"
      };
    }

    this.uploading = true;
    try {
      const client = this.auth.createClient();
      const accounts = await client.listAccounts().catch(() => []);
      const accountMap = new Map(accounts.map((account) => [account.id, account]));
      const items: AccountCookieUploadItem[] = [];

      for (const entry of cached) {
        const known = accountMap.get(entry.accountId);
        const nickname = known?.nickname || entry.nickname;
        const uid = known?.uid || entry.uid;
        try {
          const account = await client.uploadCookie({
            platform: entry.platform,
            cookies: entry.cookies,
            accountId: entry.accountId,
            nickname,
            uid
          });
          let cacheUpdated = true;
          await this.cookieStore
            .set({
              serverUrl,
              accountId: account.id,
              platform: account.platform,
              nickname: account.nickname,
              uid: account.uid,
              cookies: entry.cookies
            })
            .catch((error) => {
              cacheUpdated = false;
              this.logger.warning(
                "accounts",
                `${platformLabel(account.platform)}账号“${account.nickname}”Cookie 本地缓存更新失败：${
                  error instanceof Error ? error.message : "未知错误"
                }`
              );
            });
          if (cacheUpdated && account.id !== entry.accountId) {
            await this.cookieStore
              .remove(serverUrl, entry.accountId)
              .catch(() => undefined);
          }
          accountMap.set(account.id, account);
          this.events.emit("account-saved", account);
          items.push({
            accountId: account.id,
            platform: account.platform,
            nickname: account.nickname,
            success: true,
            message: "上传成功"
          });
        } catch (error) {
          items.push({
            accountId: entry.accountId,
            platform: entry.platform,
            nickname: known?.nickname || entry.nickname,
            success: false,
            message: error instanceof Error ? error.message : "上传失败"
          });
        }
      }

      const successCount = items.filter((item) => item.success).length;
      const failedCount = items.length - successCount;
      const message = `Cookie 上传完成：${successCount}/${items.length} 个账号成功`;
      if (failedCount) {
        for (const item of items.filter((entry) => !entry.success)) {
          this.logger.warning(
            "accounts",
            `${item.nickname || item.accountId || "本地账号"} · ${platformLabel(item.platform)}Cookie 上传失败：${item.message}`
          );
        }
        this.logger.warning("accounts", message);
      } else {
        this.logger.success("accounts", message);
      }
      return {
        total: items.length,
        successCount,
        failedCount,
        items,
        message
      };
    } finally {
      this.uploading = false;
    }
  }

  async previewAccount(input: AccountPreviewOpenInput): Promise<AccountPreviewWorkspace> {
    this.auth.requireToken();
    const account = input.account;
    const serverUrl = this.auth.getServerUrl();

    const cached = await this.cookieStore
      .get(serverUrl, account.id)
      .catch(() => null);
    if (cached?.platform === account.platform) {
      try {
        const workspace = await this.preview.openAccount(account, cached.cookies);
        this.startPolling();
        this.logger.info(
          "accounts",
          `已从本地加密缓存打开${platformLabel(account.platform)}账号“${account.nickname}”个人中心`
        );
        return workspace;
      } catch (error) {
        this.logger.warning(
          "accounts",
          `${platformLabel(account.platform)}账号“${account.nickname}”本地 Cookie 缓存不可用，将打开重新登录页：${
            error instanceof Error ? error.message : "未知错误"
          }`
        );
        await this.cookieStore.remove(serverUrl, account.id).catch(() => undefined);
      }
    }

    if (cached && cached.platform !== account.platform) {
      await this.cookieStore.remove(serverUrl, account.id).catch(() => undefined);
    }

    const workspace = await this.preview.openLogin({
      platform: account.platform,
      account
    });
    this.startPolling();
    this.logger.info(
      "accounts",
      `${platformLabel(account.platform)}账号“${account.nickname}”本机无可用 Cookie，已打开重新登录页`
    );
    return workspace;
  }

  async previewLogin(input: AccountPreviewLoginInput): Promise<AccountPreviewWorkspace> {
    this.auth.requireToken();
    const workspace = await this.preview.openLogin(input);
    this.startPolling();
    this.logger.info(
      "accounts",
      input.account
        ? `已打开${platformLabel(input.platform)}账号“${input.account.nickname}”重新登录页`
        : `已打开${platformLabel(input.platform)}新增账号登录页`
    );
    return workspace;
  }

  activatePreviewTab(input: AccountPreviewTabInput): Promise<AccountPreviewWorkspace> {
    return Promise.resolve(this.preview.activate(input.tabId));
  }

  reorderPreviewTabs(
    input: AccountPreviewReorderInput
  ): Promise<AccountPreviewWorkspace> {
    return Promise.resolve(this.preview.reorderTabs(input.tabIds));
  }

  reloadPreview(input?: AccountPreviewReloadInput): Promise<AccountPreviewWorkspace> {
    const tab = this.preview
      .workspace()
      .tabs.find((item) => item.tabId === input?.tabId);
    if (tab?.sessionId) {
      this.syncAttempts.delete(tab.sessionId);
    }
    return this.preview.reload(input?.tabId);
  }

  async closePreviewTab(input: AccountPreviewTabInput): Promise<AccountPreviewWorkspace> {
    const tab = this.preview
      .workspace()
      .tabs.find((item) => item.tabId === input.tabId);
    if (tab?.sessionId) {
      this.syncAttempts.delete(tab.sessionId);
      this.cacheInvalidatedSessions.delete(tab.sessionId);
    }
    const workspace = await this.preview.closeTab(input.tabId);
    if (!workspace.tabs.length) {
      this.stopPolling();
    }
    return workspace;
  }

  setPreviewBounds(bounds: AccountPreviewBounds): void {
    this.preview.setBounds(bounds);
  }

  getPreviewScroll(tabId?: string): Promise<AccountPreviewScrollState> {
    return this.preview.getScrollState(tabId);
  }

  scrollPreview(input: AccountPreviewScrollInput): Promise<AccountPreviewScrollState> {
    return this.preview.setScrollLeft(input);
  }

  setPreviewZoom(input: AccountPreviewZoomInput): Promise<AccountPreviewScrollState> {
    return this.preview.setZoom(input);
  }

  async clearCachedCookies(): Promise<void> {
    await this.cookieStore.clear().catch((error) => {
      this.logger.warning(
        "accounts",
        `清理本地 Cookie 缓存失败：${
          error instanceof Error ? error.message : "未知错误"
        }`
      );
    });
  }

  async closePreview(): Promise<AccountPreviewWorkspace> {
    this.stopPolling();
    this.syncAttempts.clear();
    this.cacheInvalidatedSessions.clear();
    return this.preview.close();
  }

  onPreviewChanged(
    handler: (workspace: AccountPreviewWorkspace) => void
  ): () => void {
    this.events.on("preview", handler);
    return () => this.events.off("preview", handler);
  }

  onAccountSaved(handler: (account: ServerAccount) => void): () => void {
    this.events.on("account-saved", handler);
    return () => this.events.off("account-saved", handler);
  }

  onValidationChanged(handler: (results: AccountValidation[]) => void): () => void {
    this.events.on("validation", handler);
    return () => this.events.off("validation", handler);
  }

  stop(): void {
    this.stopPolling();
  }

  private mergeValidation(results: AccountValidation[]): void {
    const merged = new Map(this.lastValidation.map((item) => [item.id, item]));
    for (const item of results) {
      merged.set(item.id, item);
    }
    this.lastValidation = [...merged.values()];
    this.events.emit("validation", [...this.lastValidation]);
  }

  private startPolling(): void {
    if (this.pollTimer) {
      return;
    }
    this.pollTimer = setInterval(() => {
      if (this.polling || !this.preview.tabIds().length) {
        return;
      }
      this.polling = true;
      this.inspectAndSync()
        .catch(() => undefined)
        .finally(() => {
          this.polling = false;
        });
    }, 2_000);
  }

  private async inspectAndSync(): Promise<void> {
    for (const tabId of this.preview.tabIds()) {
      if (!this.preview.isOpen(tabId)) {
        continue;
      }
      const inspection = await this.preview.inspect(tabId).catch(() => undefined);
      if (inspection) {
        await this.handleInspection(inspection);
      }
    }
  }

  private async handleInspection(inspection: PreviewInspection): Promise<void> {
    const tab = inspection.tab;
    if (
      tab.mode === "login" &&
      tab.accountId &&
      tab.sessionId &&
      !this.cacheInvalidatedSessions.has(tab.sessionId)
    ) {
      this.cacheInvalidatedSessions.add(tab.sessionId);
      await this.cookieStore
        .remove(this.auth.getServerUrl(), tab.accountId)
        .catch(() => undefined);
    }
    if (
      !inspection.candidate ||
      tab.mode !== "login" ||
      tab.phase === "syncing" ||
      tab.phase === "error"
    ) {
      return;
    }
    const sessionId = inspection.candidate.sessionId;
    const candidate = inspection.candidate;
    const current = this.syncAttempts.get(sessionId);
    if (!current || current.cookieString !== candidate.cookieString) {
      this.syncAttempts.set(sessionId, {
        cookieString: candidate.cookieString,
        attempts: 0,
        nextAttemptAt: Date.now() + SYNC_SETTLE_MS
      });
      return;
    }
    if (
      current.attempts >= MAX_SYNC_ATTEMPTS ||
      Date.now() < current.nextAttemptAt
    ) {
      return;
    }
    current.attempts += 1;
    current.nextAttemptAt = Date.now() + SYNC_RETRY_MS;
    await this.syncCandidate(candidate, tab.accountId);
  }

  private async syncCandidate(
    candidate: PreviewCookieCandidate,
    accountId?: string
  ): Promise<void> {
    this.preview.markSyncing(candidate.tabId);
    try {
      const client = this.auth.createClient();
      const account = await client.uploadCookie({
        platform: candidate.platform,
        cookies: candidate.cookieString,
        accountId,
        nickname: candidate.nickname,
        uid: candidate.uid
      });
      let cacheUpdated = true;
      await this.cookieStore
        .set({
          serverUrl: this.auth.getServerUrl(),
          accountId: account.id,
          platform: account.platform,
          nickname: account.nickname,
          uid: account.uid,
          cookies: candidate.cookieString
        })
        .catch((error) => {
          cacheUpdated = false;
          this.logger.warning(
            "accounts",
            `${platformLabel(account.platform)}账号“${account.nickname}”Cookie 本地缓存写入失败：${
              error instanceof Error ? error.message : "未知错误"
            }`
          );
        });
      if (cacheUpdated && accountId && account.id !== accountId) {
        await this.cookieStore
          .remove(this.auth.getServerUrl(), accountId)
          .catch(() => undefined);
      }
      const syncTask = this.preview.markSynced(candidate.tabId, account);
      this.events.emit("account-saved", account);
      await syncTask;
      this.syncAttempts.delete(candidate.sessionId);
      this.logger.success(
        "accounts",
        `已保存${platformLabel(account.platform)}账号“${account.nickname}”并更新 Cookie`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "账号保存失败";
      const attempts = this.syncAttempts.get(candidate.sessionId)?.attempts ?? 1;
      const retryHint =
        attempts >= MAX_SYNC_ATTEMPTS
          ? "已暂停自动重试，请在平台页面重新登录"
          : "登录态更新后将自动重试";
      this.preview.markSyncFailed(
        candidate.tabId,
        `账号保存失败：${message}。${retryHint}`
      );
      this.logger.warning(
        "accounts",
        `${platformLabel(candidate.platform)}账号保存失败：${message}`
      );
    }
  }

  private stopPolling(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = undefined;
    }
    this.polling = false;
  }
}

interface LoginSyncAttempt {
  cookieString: string;
  attempts: number;
  nextAttemptAt: number;
}

const SYNC_SETTLE_MS = 1_500;
const SYNC_RETRY_MS = 8_000;
const MAX_SYNC_ATTEMPTS = 3;

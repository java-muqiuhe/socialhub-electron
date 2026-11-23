import type {
  AccountPreviewBounds,
  AccountPreviewLoginInput,
  AccountPreviewOpenInput,
  AccountPreviewReloadInput,
  AccountPreviewReorderInput,
  AccountPreviewScrollInput,
  AccountPreviewScrollState,
  AccountPreviewTab,
  AccountPreviewTabInput,
  AccountPreviewWorkspace,
  AccountPreviewZoomInput,
  AccountValidation,
  AccountCookieUploadSummary,
  ConnectionResult,
  LogEvent,
  PublishEngine,
  PublishExecutionSummary,
  PublishProgressEvent,
  PublishQueueItem,
  ServerAccount,
  Settings,
  SettingsUpdateInput,
  PublishedArticlePage
} from "@shared/contracts";
import type { Platform } from "@shared/constants";
import { defineStore } from "pinia";

function emptyPreview(): AccountPreviewWorkspace {
  return {
    tabs: [],
    updatedAt: new Date().toISOString()
  };
}

function accountPayload(account: ServerAccount): ServerAccount {
  return {
    id: account.id,
    platform: account.platform,
    nickname: account.nickname,
    uid: account.uid,
    active: account.active
  };
}

interface AppState {
  ready: boolean;
  busy: boolean;
  accountsLoaded: boolean;
  publishRunning: boolean;
  settings: Settings | null;
  auth: Awaited<ReturnType<typeof window.socialhub.auth.getStatus>> | null;
  connection: ConnectionResult | null;
  accounts: ServerAccount[];
  validations: Record<string, AccountValidation>;
  preview: AccountPreviewWorkspace;
  previewLoading: boolean;
  previewHidden: boolean;
  logs: LogEvent[];
  recentLogKeys: string[];
  queue: PublishQueueItem[];
  articles: PublishedArticlePage;
}

export const useAppStore = defineStore("app", {
  state: (): AppState => ({
    ready: false,
    busy: false,
  publishRunning: false,
    accountsLoaded: false,
    settings: null,
    auth: null,
    connection: null,
    accounts: [],
    validations: {},
    preview: emptyPreview(),
    previewLoading: false,
    previewHidden: false,
    logs: [],
    recentLogKeys: [],
    queue: [],
    articles: { total: 0, records: [] }
  }),
  getters: {
    authenticated: (state) => Boolean(state.auth?.authenticated),
    activePreviewTab: (state): AccountPreviewTab | undefined =>
      state.preview.tabs.find((tab) => tab.tabId === state.preview.activeTabId),
    validationsList: (state) => Object.values(state.validations),
    invalidAccounts: (state) =>
      state.accounts.filter((account) => state.validations[account.id]?.valid === false),
    connectedLabel: (state) => {
      if (state.connection) {
        return state.connection.message;
      }
      if (state.auth?.authenticated) {
        return state.auth.displayName ? `已登录 · ${state.auth.displayName}` : "已登录管理后台";
      }
      return "未登录管理后台";
    }
  },
  actions: {
    async bootstrap() {
      this.installEventListeners();
      const [settings, auth] = await Promise.all([
        window.socialhub.settings.get(),
        window.socialhub.auth.getStatus()
      ]);
      this.settings = settings;
      this.auth = auth;
      try {
        if (auth.authenticated) {
          await Promise.all([
            this.refreshAccounts().catch(() => {
              this.accountsLoaded = true;
            }),
            this.refreshQueue().catch(() => undefined)
          ]);
        } else {
          this.accountsLoaded = true;
        }
      } finally {
        this.ready = true;
      }
    },

    installEventListeners() {
      window.socialhub.auth.onAuthChanged((auth) => {
        const wasAuthenticated = this.auth?.authenticated;
        this.auth = auth;
        if (auth.authenticated && !wasAuthenticated) {
          void this.refreshAccounts().catch(() => undefined);
          void this.refreshQueue().catch(() => undefined);
        }
        if (!auth.authenticated) {
          void this.closePreview().catch(() => undefined);
        }
      });
      window.socialhub.accounts.onPreviewChanged((snapshot) => {
        this.preview = snapshot;
      });
      window.socialhub.accounts.onAccountSaved((account) => {
        const index = this.accounts.findIndex((item) => item.id === account.id);
        if (index >= 0) {
          this.accounts[index] = account;
        } else {
          this.accounts.unshift(account);
        }
        this.validations[account.id] = {
          id: account.id,
          platform: account.platform,
          nickname: account.nickname,
          uid: account.uid,
          valid: true,
          message: "Cookie 已同步"
        };
      });
      window.socialhub.accounts.onValidationChanged((results) => {
        this.validations = Object.fromEntries(results.map((item) => [item.id, item]));
      });
      window.socialhub.publish.onProgress((event) => {
        this.updatePublishRunning(event.message);
        this.pushPublishProgress(event);
      });
      window.socialhub.metrics.onProgress((event) => {
        this.pushLog({
          id: `${event.occurredAt}-${Math.random()}`,
          traceId: event.traceId,
          scope: "metrics",
          level: event.level,
          message: event.message,
          occurredAt: event.occurredAt
        });
      });
      window.socialhub.logs.onEvent((event) => this.pushLog(event));
    },

    async login(serverUrl: string) {
      this.busy = true;
      try {
        const result = await window.socialhub.auth.login({ serverUrl });
        this.auth = result.status;
        this.settings = await window.socialhub.settings.get();
        await this.refreshAccounts();
        await this.refreshQueue().catch(() => undefined);
      } finally {
        this.busy = false;
      }
    },

    async testConnection(serverUrl: string) {
      this.connection = await window.socialhub.auth.testConnection({ serverUrl });
      return this.connection;
    },

    async logout() {
      await this.closePreview().catch(() => undefined);
      await window.socialhub.auth.logout();
      this.auth = await window.socialhub.auth.getStatus();
      this.accounts = [];
      this.validations = {};
      this.queue = [];
      this.accountsLoaded = true;
    },

    async refreshAccounts(platform?: Platform) {
      try {
        this.accounts = await window.socialhub.accounts.list({ platform });
        return this.accounts;
      } finally {
        this.accountsLoaded = true;
      }
    },

    async validateAccounts(accountIds?: string[]) {
      const results = await window.socialhub.accounts.validate({ accountIds });
      for (const item of results) {
        this.validations[item.id] = item;
      }
      return results;
    },

    async uploadCachedCookies(): Promise<AccountCookieUploadSummary> {
      this.busy = true;
      try {
        return await window.socialhub.accounts.uploadCachedCookies();
      } finally {
        this.busy = false;
      }
    },

    async previewAccount(input: AccountPreviewOpenInput) {
      this.previewLoading = true;
      try {
        this.preview = await window.socialhub.accounts.previewAccount({
          account: accountPayload(input.account)
        });
        return this.preview;
      } finally {
        this.previewLoading = false;
      }
    },

    async previewLogin(input: AccountPreviewLoginInput) {
      this.previewLoading = true;
      try {
        this.preview = await window.socialhub.accounts.previewLogin({
          platform: input.platform,
          ...(input.account ? { account: accountPayload(input.account) } : {})
        });
        return this.preview;
      } finally {
        this.previewLoading = false;
      }
    },

    async activatePreviewTab(input: AccountPreviewTabInput) {
      this.preview = await window.socialhub.accounts.activatePreviewTab(input);
      return this.preview;
    },

    async reorderPreviewTabs(input: AccountPreviewReorderInput) {
      this.preview = await window.socialhub.accounts.reorderPreviewTabs(input);
      return this.preview;
    },

    async reloadPreview(input?: AccountPreviewReloadInput) {
      this.preview = await window.socialhub.accounts.reloadPreview(input);
      return this.preview;
    },

    async closePreviewTab(input: AccountPreviewTabInput) {
      this.preview = await window.socialhub.accounts.closePreviewTab(input);
      return this.preview;
    },

    async setPreviewBounds(bounds: AccountPreviewBounds) {
      await window.socialhub.accounts.setPreviewBounds(bounds);
    },

    getPreviewScroll(tabId?: string): Promise<AccountPreviewScrollState> {
      return window.socialhub.accounts.getPreviewScroll(
        tabId ? { tabId } : undefined
      );
    },

    scrollPreview(input: AccountPreviewScrollInput): Promise<AccountPreviewScrollState> {
      return window.socialhub.accounts.scrollPreview(input);
    },

    setPreviewZoom(input: AccountPreviewZoomInput): Promise<AccountPreviewScrollState> {
      return window.socialhub.accounts.setPreviewZoom(input);
    },

    setPreviewHidden(hidden: boolean) {
      this.previewHidden = hidden;
    },

    async closePreview() {
      if (!this.preview.tabs.length) {
        return;
      }
      this.preview = await window.socialhub.accounts.closePreview();
    },

    async refreshQueue() {
      this.queue = await window.socialhub.publish.listQueue();
      return this.queue;
    },

    async runSelected(itemIds: string[], allowEarly: boolean): Promise<PublishExecutionSummary> {
      this.busy = true;
      try {
        const summary = await window.socialhub.publish.runSelected({ itemIds, allowEarly });
        await this.refreshQueue().catch(() => undefined);
        return summary;
      } finally {
        this.busy = false;
      }
    },

    async runDue(): Promise<PublishExecutionSummary> {
      this.busy = true;
      try {
        const summary = await window.socialhub.publish.runDue();
        await this.refreshQueue().catch(() => undefined);
        return summary;
      } finally {
        this.busy = false;
      }
    },

    async setPublishEngine(engine: PublishEngine) {
      this.settings = await window.socialhub.publish.setEngine({ engine });
      return this.settings;
    },

    async collectMetrics(force = true) {
      this.busy = true;
      try {
        return await window.socialhub.metrics.collect({ force });
      } finally {
        this.busy = false;
      }
    },

    async fetchArticles(input: {
      pageNo: number;
      pageSize: number;
      platform?: Platform;
      keyword?: string;
    }) {
      this.articles = await window.socialhub.articles.page(input);
      return this.articles;
    },

    async openArticle(url: string) {
      await window.socialhub.articles.open({ url });
    },

    async updateSettings(input: SettingsUpdateInput) {
      this.settings = await window.socialhub.settings.update(input);
      return this.settings;
    },

    async openDataDirectory(key: Parameters<typeof window.socialhub.settings.openDataDirectory>[0]["key"]) {
      await window.socialhub.settings.openDataDirectory({ key });
    },

    async clearAuth() {
      await this.closePreview().catch(() => undefined);
      await window.socialhub.settings.clearAuth();
      this.auth = await window.socialhub.auth.getStatus();
    },

    pushPublishProgress(event: PublishProgressEvent) {
      this.pushLog({
        id: `${event.occurredAt}-${Math.random()}`,
        traceId: event.traceId,
        scope: "publish",
        level: event.level,
        message: event.message,
        occurredAt: event.occurredAt
      });
    },

    updatePublishRunning(message: string): void {
      const text = String(message || "");
      if (text.startsWith("开始发布：")) {
        this.publishRunning = true;
      } else if (text.startsWith("批量发布完成：")) {
        this.publishRunning = false;
      }
    },

    pushLog(event: LogEvent) {
      const key = `${event.traceId || ""}|${event.scope}|${event.message}`;
      if (this.recentLogKeys.includes(key)) {
        return;
      }
      this.recentLogKeys.push(key);
      if (this.recentLogKeys.length > 400) {
        this.recentLogKeys.splice(0, this.recentLogKeys.length - 400);
      }
      this.logs.push(event);
      if (this.logs.length > 300) {
        this.logs.splice(0, this.logs.length - 300);
      }
    }
  }
});

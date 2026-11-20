import type {
  AccountValidation,
  CollectorBounds,
  CollectorOpenInput,
  CollectorSnapshot,
  CollectorSwitchInput,
  ConnectionResult,
  CookieUploadSummary,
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

interface AppState {
  ready: boolean;
  busy: boolean;
  settings: Settings | null;
  auth: Awaited<ReturnType<typeof window.socialhub.auth.getStatus>> | null;
  connection: ConnectionResult | null;
  accounts: ServerAccount[];
  validations: Record<string, AccountValidation>;
  collector: CollectorSnapshot;
  logs: LogEvent[];
  recentLogKeys: string[];
  queue: PublishQueueItem[];
  articles: PublishedArticlePage;
  lastUpload: CookieUploadSummary | null;
}

export const useAppStore = defineStore("app", {
  state: (): AppState => ({
    ready: false,
    busy: false,
    settings: null,
    auth: null,
    connection: null,
    accounts: [],
    validations: {},
    collector: {
      open: false,
      slots: [],
      updatedAt: new Date().toISOString()
    },
    logs: [],
    recentLogKeys: [],
    queue: [],
    articles: { total: 0, records: [] },
    lastUpload: null
  }),
  getters: {
    authenticated: (state) => Boolean(state.auth?.authenticated),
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
      this.ready = true;
      if (auth.authenticated) {
        await Promise.all([
          this.refreshAccounts().catch(() => undefined),
          this.refreshQueue().catch(() => undefined)
        ]);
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
      });
      window.socialhub.accounts.onCollectorChanged((snapshot) => {
        this.collector = snapshot;
      });
      window.socialhub.accounts.onValidationChanged((results) => {
        this.validations = Object.fromEntries(results.map((item) => [item.id, item]));
      });
      window.socialhub.publish.onProgress((event) => {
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
        await Promise.all([this.refreshAccounts(), this.refreshQueue().catch(() => undefined)]);
      } finally {
        this.busy = false;
      }
    },

    async testConnection(serverUrl: string) {
      this.connection = await window.socialhub.auth.testConnection({ serverUrl });
      return this.connection;
    },

    async logout() {
      await window.socialhub.auth.logout();
      this.auth = await window.socialhub.auth.getStatus();
      this.accounts = [];
      this.validations = {};
      this.queue = [];
    },

    async refreshAccounts(platform?: Platform) {
      this.accounts = await window.socialhub.accounts.list({ platform });
      return this.accounts;
    },

    async validateAccounts(accountIds?: string[]) {
      const results = await window.socialhub.accounts.validate({ accountIds });
      this.validations = Object.fromEntries(results.map((item) => [item.id, item]));
      return results;
    },

    async openCollector(input: CollectorOpenInput) {
      this.collector = await window.socialhub.accounts.openCollector(input);
      return this.collector;
    },

    async openPlatformLogin(platform: Platform, expectedAccount?: ServerAccount) {
      await window.socialhub.accounts.openPlatformLogin({ platform, expectedAccount });
    },

    async inspectCollector(refresh = false) {
      this.collector = await window.socialhub.accounts.inspectCollector({ refresh });
      return this.collector;
    },

    async uploadCookies() {
      this.lastUpload = await window.socialhub.accounts.uploadReadyCookies();
      await this.refreshAccounts();
      return this.lastUpload;
    },

    async closeCollector() {
      await window.socialhub.accounts.closeCollector();
      this.collector = await window.socialhub.accounts.inspectCollector();
    },

    async switchCollector(input: CollectorSwitchInput) {
      this.collector = await window.socialhub.accounts.switchCollector(input);
    },

    async setCollectorBounds(bounds: CollectorBounds) {
      await window.socialhub.accounts.setCollectorBounds(bounds);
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

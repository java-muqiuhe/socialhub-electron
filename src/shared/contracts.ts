import type { AppErrorShape } from "./errors";
import type { Platform } from "./constants";

export type PublishEngine = "api" | "dom";
export type DataDirectoryKey =
  | "data"
  | "secure"
  | "settings"
  | "logs"
  | "screenshots"
  | "cache";

export interface AuthStatus {
  serverUrl: string;
  authenticated: boolean;
  serverReachable?: boolean;
  permissionDenied?: boolean;
  tokenAvailable: boolean;
  displayName?: string;
  message?: string;
}

export interface AuthResult {
  status: AuthStatus;
  reusedSavedToken: boolean;
}

export interface ConnectionResult {
  reachable: boolean;
  tokenValid: boolean;
  permissionDenied: boolean;
  message: string;
}

export interface ServerAccount {
  id: string;
  platform: Platform;
  nickname: string;
  uid?: string;
  active: boolean;
}

export interface AccountValidation {
  id: string;
  platform: Platform;
  nickname: string;
  uid?: string;
  valid: boolean;
  message: string;
}

export type AccountPreviewMode = "profile" | "login";

export type AccountPreviewPhase =
  | "idle"
  | "loading"
  | "ready"
  | "login_required"
  | "syncing"
  | "error";

export interface AccountPreviewTab {
  tabId: string;
  sessionId?: string;
  accountId?: string;
  platform?: Platform;
  nickname?: string;
  uid?: string;
  mode?: AccountPreviewMode;
  phase: AccountPreviewPhase;
  url?: string;
  message?: string;
  updatedAt: string;
}

export interface AccountPreviewWorkspace {
  activeTabId?: string;
  tabs: AccountPreviewTab[];
  updatedAt: string;
}

export interface AccountPreviewBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AccountPreviewScrollState {
  scrollLeft: number;
  scrollWidth: number;
  clientWidth: number;
  zoomFactor: number;
  zoomMode: AccountPreviewZoomMode;
}

export interface AccountPreviewScrollInput {
  tabId?: string;
  scrollLeft: number;
}

export type AccountPreviewZoomMode = "fit" | "manual";

export interface AccountPreviewZoomInput {
  tabId?: string;
  mode: AccountPreviewZoomMode;
  zoomFactor?: number;
}

export interface AccountPreviewOpenInput {
  account: ServerAccount;
}

export interface AccountPreviewLoginInput {
  platform: Platform;
  account?: ServerAccount;
}

export interface AccountPreviewTabInput {
  tabId: string;
}

export interface AccountPreviewReorderInput {
  tabIds: string[];
}

export interface AccountPreviewReloadInput {
  tabId?: string;
}

export interface AccountCookieUploadItem {
  accountId?: string;
  platform: Platform;
  nickname?: string;
  success: boolean;
  message: string;
}

export interface AccountCookieUploadSummary {
  total: number;
  successCount: number;
  failedCount: number;
  items: AccountCookieUploadItem[];
  message: string;
}

export interface PublishNote {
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

export interface PublishQueueItem {
  id: string;
  taskId: string;
  accountId: string;
  platform: Platform;
  note: PublishNote;
  taskTitle?: string;
  releaseSection?: string;
  questionId?: string;
  accountNickname?: string;
  planPublishAt?: string;
  noteType?: string;
  listingUrl?: string;
  listingTitle?: string;
  materialsReady: boolean;
}

export interface PublishRunInput {
  itemIds: string[];
  allowEarly: boolean;
}

export interface PublishItemResult {
  itemId: string;
  success: boolean;
  contentUrl?: string;
  platformPostId?: string;
  error?: string;
  screenshotPath?: string;
  outcomeUnknown?: boolean;
}

export interface PublishExecutionSummary {
  total: number;
  successCount: number;
  failedCount: number;
  results: PublishItemResult[];
  errors: string[];
}

export interface PublishProgressEvent {
  traceId: string;
  itemId?: string;
  level: "info" | "success" | "warning" | "error";
  message: string;
  occurredAt: string;
}

export interface PublishedArticle {
  id: string;
  title: string;
  platform: Platform;
  contentUrl?: string;
  readCount?: number;
  actualPublishAt?: string;
}

export interface PublishedArticlePage {
  total: number;
  records: PublishedArticle[];
}

export interface ArticlePageInput {
  pageNo: number;
  pageSize: number;
  platform?: Platform;
  keyword?: string;
}

export interface MetricCollectionSummary {
  accountTotal: number;
  successCount: number;
  failedCount: number;
  itemCount: number;
  errors: string[];
}

export interface MetricProgressEvent {
  traceId: string;
  level: "info" | "success" | "warning" | "error";
  message: string;
  occurredAt: string;
}

export interface Settings {
  serverUrl: string;
  publishEngine: PublishEngine;
  defaultSlots: number;
  accountValidateIntervalMinutes: number;
  metricHour: number;
  dataDirectory: string;
  version: string;
}

export interface SettingsUpdateInput {
  serverUrl?: string;
  publishEngine?: PublishEngine;
  defaultSlots?: number;
  accountValidateIntervalMinutes?: number;
  metricHour?: number;
}

export interface LogEvent {
  id: string;
  traceId?: string;
  scope: string;
  level: "info" | "success" | "warning" | "error";
  message: string;
  occurredAt: string;
}

export type Unsubscribe = () => void;

export interface SocialHubApi {
  auth: {
    getStatus(): Promise<AuthStatus>;
    login(input: { serverUrl: string }): Promise<AuthResult>;
    testConnection(input: { serverUrl: string }): Promise<ConnectionResult>;
    logout(): Promise<void>;
    onAuthChanged(handler: (status: AuthStatus) => void): Unsubscribe;
  };
  accounts: {
    list(input?: { platform?: Platform }): Promise<ServerAccount[]>;
    validate(input?: { accountIds?: string[] }): Promise<AccountValidation[]>;
    uploadCachedCookies(): Promise<AccountCookieUploadSummary>;
    previewAccount(input: AccountPreviewOpenInput): Promise<AccountPreviewWorkspace>;
    previewLogin(input: AccountPreviewLoginInput): Promise<AccountPreviewWorkspace>;
    activatePreviewTab(input: AccountPreviewTabInput): Promise<AccountPreviewWorkspace>;
    reorderPreviewTabs(input: AccountPreviewReorderInput): Promise<AccountPreviewWorkspace>;
    reloadPreview(input?: AccountPreviewReloadInput): Promise<AccountPreviewWorkspace>;
    closePreviewTab(input: AccountPreviewTabInput): Promise<AccountPreviewWorkspace>;
    setPreviewBounds(bounds: AccountPreviewBounds): Promise<void>;
    getPreviewScroll(input?: AccountPreviewTabInput): Promise<AccountPreviewScrollState>;
    scrollPreview(input: AccountPreviewScrollInput): Promise<AccountPreviewScrollState>;
    setPreviewZoom(input: AccountPreviewZoomInput): Promise<AccountPreviewScrollState>;
    closePreview(): Promise<AccountPreviewWorkspace>;
    onPreviewChanged(handler: (workspace: AccountPreviewWorkspace) => void): Unsubscribe;
    onAccountSaved(handler: (account: ServerAccount) => void): Unsubscribe;
    onValidationChanged(handler: (results: AccountValidation[]) => void): Unsubscribe;
  };
  publish: {
    listQueue(): Promise<PublishQueueItem[]>;
    runSelected(input: PublishRunInput): Promise<PublishExecutionSummary>;
    runDue(): Promise<PublishExecutionSummary>;
    setEngine(input: { engine: PublishEngine }): Promise<Settings>;
    onProgress(handler: (event: PublishProgressEvent) => void): Unsubscribe;
  };
  metrics: {
    collect(input: { force: boolean }): Promise<MetricCollectionSummary>;
    onProgress(handler: (event: MetricProgressEvent) => void): Unsubscribe;
  };
  articles: {
    page(input: ArticlePageInput): Promise<PublishedArticlePage>;
    open(input: { url: string }): Promise<void>;
  };
  settings: {
    get(): Promise<Settings>;
    update(input: SettingsUpdateInput): Promise<Settings>;
    openDataDirectory(input: { key: DataDirectoryKey }): Promise<void>;
    clearAuth(): Promise<void>;
  };
  logs: {
    onEvent(handler: (event: LogEvent) => void): Unsubscribe;
  };
}

export interface IpcErrorEnvelope {
  __socialhubError: true;
  error: AppErrorShape;
}

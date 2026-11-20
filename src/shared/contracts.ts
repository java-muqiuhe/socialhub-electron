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

export type CollectorPlatformStatus =
  | "waiting"
  | "partial"
  | "ready"
  | "uploading"
  | "uploaded"
  | "session_destroyed"
  | "closed";

export interface CollectorPlatformState {
  platform: Platform;
  label: string;
  status: CollectorPlatformStatus;
  ready: boolean;
  missing: string[];
  foundKeys: string[];
  nickname?: string;
  uid?: string;
  url?: string;
  message?: string;
}

export interface CollectorSlot {
  slot: number;
  label: string;
  platforms: CollectorPlatformState[];
}

export interface CollectorSnapshot {
  open: boolean;
  collectorId?: string;
  activeSlot?: number;
  activePlatform?: Platform;
  slots: CollectorSlot[];
  updatedAt: string;
}

export interface CollectorOpenInput {
  slots: number;
  platforms?: Platform[];
}

export interface CollectorSwitchInput {
  slot: number;
  platform: Platform;
}

export interface CollectorBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CookieUploadItem {
  slot: number;
  label: string;
  platform: Platform;
  success: boolean;
  message: string;
  nickname?: string;
  uid?: string;
  accountId?: string;
}

export interface CookieUploadSummary {
  total: number;
  successCount: number;
  failedCount: number;
  items: CookieUploadItem[];
  accounts: ServerAccount[];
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
    openCollector(input: CollectorOpenInput): Promise<CollectorSnapshot>;
    openPlatformLogin(input: {
      platform: Platform;
      expectedAccount?: ServerAccount;
    }): Promise<void>;
    inspectCollector(input?: { refresh?: boolean }): Promise<CollectorSnapshot>;
    uploadReadyCookies(): Promise<CookieUploadSummary>;
    closeCollector(): Promise<void>;
    setCollectorBounds(bounds: CollectorBounds): Promise<void>;
    switchCollector(input: CollectorSwitchInput): Promise<CollectorSnapshot>;
    onCollectorChanged(handler: (snapshot: CollectorSnapshot) => void): Unsubscribe;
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

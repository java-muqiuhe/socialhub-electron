import { IPC } from "@shared/constants";
import type {
  SocialHubApi,
  IpcErrorEnvelope,
  Unsubscribe
} from "@shared/contracts";
import { contextBridge, ipcRenderer } from "electron";

type IpcResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: IpcErrorEnvelope["error"] };

async function invoke<T>(channel: string, payload?: unknown): Promise<T> {
  const result = (await ipcRenderer.invoke(channel, payload)) as IpcResult<T>;
  if (result.ok) {
    return result.value;
  }
  const error = new Error(result.error.message) as Error & {
    code?: string;
    retryable?: boolean;
    context?: Record<string, unknown>;
  };
  error.name = "AppError";
  error.code = result.error.code;
  error.retryable = result.error.retryable;
  error.context = result.error.context;
  throw error;
}

function subscribe<T>(channel: string, handler: (payload: T) => void): Unsubscribe {
  const listener = (_event: Electron.IpcRendererEvent, payload: T) => handler(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const api: SocialHubApi = {
  auth: {
    getStatus: () => invoke(IPC.auth.status),
    login: (input) => invoke(IPC.auth.login, input),
    testConnection: (input) => invoke(IPC.auth.testConnection, input),
    logout: () => invoke(IPC.auth.logout),
    onAuthChanged: (handler) => subscribe(IPC.auth.changed, handler)
  },
  accounts: {
    list: (input) => invoke(IPC.accounts.list, input),
    validate: (input) => invoke(IPC.accounts.validate, input),
    uploadCachedCookies: () => invoke(IPC.accounts.uploadCachedCookies),
    previewAccount: (input) => invoke(IPC.accounts.previewAccount, input),
    previewLogin: (input) => invoke(IPC.accounts.previewLogin, input),
    activatePreviewTab: (input) => invoke(IPC.accounts.activatePreviewTab, input),
    reorderPreviewTabs: (input) => invoke(IPC.accounts.reorderPreviewTabs, input),
    reloadPreview: (input) => invoke(IPC.accounts.reloadPreview, input),
    closePreviewTab: (input) => invoke(IPC.accounts.closePreviewTab, input),
    setPreviewBounds: (bounds) => invoke(IPC.accounts.setPreviewBounds, bounds),
    getPreviewScroll: (input) => invoke(IPC.accounts.getPreviewScroll, input),
    scrollPreview: (input) => invoke(IPC.accounts.scrollPreview, input),
    setPreviewZoom: (input) => invoke(IPC.accounts.setPreviewZoom, input),
    closePreview: () => invoke(IPC.accounts.closePreview),
    onPreviewChanged: (handler) => subscribe(IPC.accounts.previewChanged, handler),
    onAccountSaved: (handler) => subscribe(IPC.accounts.accountSaved, handler),
    onValidationChanged: (handler) => subscribe(IPC.accounts.validationChanged, handler)
  },
  publish: {
    listQueue: () => invoke(IPC.publish.listQueue),
    runSelected: (input) => invoke(IPC.publish.runSelected, input),
    runDue: () => invoke(IPC.publish.runDue),
    setEngine: (input) => invoke(IPC.publish.setEngine, input),
    onProgress: (handler) => subscribe(IPC.publish.progress, handler)
  },
  metrics: {
    collect: (input) => invoke(IPC.metrics.collect, input),
    onProgress: (handler) => subscribe(IPC.metrics.progress, handler)
  },
  articles: {
    page: (input) => invoke(IPC.articles.page, input),
    open: (input) => invoke(IPC.articles.open, input)
  },
  settings: {
    get: () => invoke(IPC.settings.get),
    update: (input) => invoke(IPC.settings.update, input),
    openDataDirectory: (input) => invoke(IPC.settings.openDataDirectory, input),
    clearAuth: () => invoke(IPC.settings.clearAuth)
  },
  logs: {
    onEvent: (handler) => subscribe(IPC.logs.event, handler)
  }
};

contextBridge.exposeInMainWorld("socialhub", api);

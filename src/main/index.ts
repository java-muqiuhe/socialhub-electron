import { APP_NAME, IPC, PARTITIONS } from "@shared/constants";
import { app, BrowserWindow, crashReporter, net, safeStorage, session, shell } from "electron";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { AccountPreviewManager } from "./browser/account-preview-manager";
import { registerIpc } from "./app/ipc";
import { ensureAppPaths, resolveAppPaths } from "./app/paths";
import { AccountCookieStore } from "./services/account-cookie-store";
import { AccountService } from "./services/account-service";
import { ApiClient } from "./services/api-client";
import { ArticleService } from "./services/article-service";
import { AuthService } from "./services/auth-service";
import { LogService } from "./services/logger";
import { MetricService } from "./services/metric-service";
import { MigrationService } from "./services/migration-service";
import { PublishService } from "./services/publish-service";
import { SchedulerService } from "./services/scheduler-service";
import { SessionStore, type SecretCodec } from "./services/session-store";
import { SettingsService } from "./services/settings-service";
import { SsoLoginWindow } from "./services/sso-window";

process.env.TZ = "Asia/Shanghai";

let mainWindow: BrowserWindow | null = null;
let cleanupInProgress = false;
let quitFallbackTimer: NodeJS.Timeout | undefined;

const CLEANUP_TIMEOUT_MS = 3_000;
const QUIT_WATCHDOG_MS = 5_000;

app.setName("SocialHubElectron");
const userDataPath =
  process.env.SOCIALHUB_USER_DATA || join(app.getPath("appData"), "SocialHubElectron");
mkdirSync(userDataPath, { recursive: true });
app.setPath("userData", userDataPath);

// 必须显式启动 crashpad：未连接时主进程致命错误只会以 0xFFFF7003（-36861）退出，
// 只打印 "not connected"，拿不到崩溃转储，无法定位真实原因。
crashReporter.start({
  uploadToServer: false,
  submitURL: "",
  compress: true
});

const singleInstanceLock = app.requestSingleInstanceLock();
if (!singleInstanceLock) {
  app.quit();
}

app.commandLine.appendSwitch("lang", "zh-CN");
app.setAppUserModelId("cn.salger.socialhub.electron");

if (singleInstanceLock) {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(bootstrap).catch((error) => {
    console.error("应用启动失败", error);
    app.quit();
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      app.quit();
    }
  });
}

async function bootstrap(): Promise<void> {
  const paths = resolveAppPaths();
  await ensureAppPaths(paths);
  const logger = new LogService(paths.logs);
  await logger.initialize();

  const settings = new SettingsService(paths.data);
  await settings.load();
  const codec = createSecretCodec();
  const sessionStore = new SessionStore(paths.session, codec);
  const accountCookieStore = new AccountCookieStore(paths.accountCookies, codec);
  const migration = new MigrationService(settings, sessionStore, logger);
  await migration.run();
  await settings.load();

  const preview = new AccountPreviewManager(() => mainWindow, (snapshot) => {
    send(IPC.accounts.previewChanged, snapshot);
  });
  const auth = new AuthService(
    sessionStore,
    settings,
    new SsoLoginWindow(),
    logger,
    ({ serverUrl, token, onUnauthorized }) =>
      new ApiClient({
        baseUrl: serverUrl,
        token,
        fetchImpl: (input, init) =>
          net.fetch(input instanceof URL ? input.toString() : input, init),
        onUnauthorized
      })
  );
  const accounts = new AccountService(auth, preview, accountCookieStore, logger);
  const publish = new PublishService(auth, settings, logger, {
    screenshots: paths.screenshots,
    dataDirectory: paths.data
  });
  const metrics = new MetricService(auth, logger);
  const articles = new ArticleService(auth);

  registerIpc({ auth, accounts, publish, metrics, articles, settings });
  auth.onChanged((status) => send(IPC.auth.changed, status));
  accounts.onAccountSaved((account) =>
    send(IPC.accounts.accountSaved, account)
  );
  accounts.onValidationChanged((results) =>
    send(IPC.accounts.validationChanged, results)
  );
  publish.onProgress((event) => send(IPC.publish.progress, event));
  metrics.onProgress((event) => send(IPC.metrics.progress, event));
  logger.setEventSink((event) => send(IPC.logs.event, event));

  applySessionPolicy();
  mainWindow = createMainWindow();
  mainWindow.on("closed", () => {
    void accounts.closePreview().catch(() => undefined);
    mainWindow = null;
  });

  const scheduler = new SchedulerService(auth, accounts, settings, logger, {
    runDue: (snapshot) => publish.runDue(snapshot),
    collectMetrics: (force) => metrics.collect({ force }),
    listQueue: () => publish.listQueue(),
    isInFlight: (itemId) => publish.isInFlight(itemId)
  });
  await auth.initialize();
  scheduler.restart();

  app.on("before-quit", (event) => {
    if (cleanupInProgress) {
      return;
    }
    event.preventDefault();
    scheduler.stop();
    accounts.stop();
    if (!quitFallbackTimer) {
      quitFallbackTimer = setTimeout(() => app.exit(0), QUIT_WATCHDOG_MS);
    }
    void gracefulCleanup(accounts, scheduler, logger).finally(() => {
      if (quitFallbackTimer) {
        clearTimeout(quitFallbackTimer);
        quitFallbackTimer = undefined;
      }
      app.exit(0);
    });
  });
}

function createMainWindow(): BrowserWindow {
  const iconPath = app.isPackaged
    ? join(process.resourcesPath, "resources", "icons", "app.ico")
    : join(__dirname, "../../resources/icons/app.ico");
  const window = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 1120,
    minHeight: 720,
    show: false,
    title: APP_NAME,
    backgroundColor: "#f4f6fa",
    autoHideMenuBar: true,
    icon: iconPath,
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webviewTag: false,
      spellcheck: false
    }
  });

  window.once("ready-to-show", () => window.show());
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, url) => {
    const devUrl = process.env.ELECTRON_RENDERER_URL;
    if (devUrl && url.startsWith(devUrl)) {
      return;
    }
    if (url.startsWith("file://")) {
      return;
    }
    event.preventDefault();
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url);
    }
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    void window.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void window.loadFile(join(__dirname, "../renderer/index.html"));
  }
  return window;
}

function applySessionPolicy(): void {
  const defaultSession = session.defaultSession;
  defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false);
  });
  defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const headers = details.responseHeaders || {};
    delete headers["Content-Security-Policy"];
    headers["Content-Security-Policy"] = [
      "default-src 'self'; " +
        "img-src 'self' data: https:; " +
        "style-src 'self' 'unsafe-inline'; " +
        "font-src 'self' data:; " +
        "script-src 'self'; " +
        "connect-src 'self' ws://localhost:* http://localhost:*"
    ];
    callback({ responseHeaders: headers });
  });
}

function createSecretCodec(): SecretCodec {
  return {
    isAvailable: () => safeStorage.isEncryptionAvailable(),
    encrypt: (value) => safeStorage.encryptString(value),
    decrypt: (value) => safeStorage.decryptString(value)
  };
}

function send(channel: string, payload: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

async function gracefulCleanup(
  accounts: AccountService,
  scheduler: SchedulerService,
  logger: LogService
): Promise<void> {
  if (cleanupInProgress) {
    return;
  }
  cleanupInProgress = true;
  scheduler.stop();
  accounts.stop();
  await Promise.race([
    (async () => {
      await accounts.closePreview().catch(() => undefined);
      try {
        await session.fromPartition(PARTITIONS.auth).clearCache();
      } catch {
        // 清理缓存失败不影响退出。
      }
      await logger.flush();
    })(),
    new Promise<void>((resolve) => setTimeout(resolve, CLEANUP_TIMEOUT_MS))
  ]);
}


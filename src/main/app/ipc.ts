import { IPC } from "@shared/constants";
import type {
  CollectorBounds,
  CollectorOpenInput,
  CollectorSwitchInput,
  IpcErrorEnvelope,
  PublishEngine
} from "@shared/contracts";
import type { Platform } from "@shared/constants";
import { serializeError } from "@shared/errors";
import { ipcMain, shell } from "electron";
import type { AccountService } from "../services/account-service";
import type { ArticleService } from "../services/article-service";
import type { AuthService } from "../services/auth-service";
import type { MetricService } from "../services/metric-service";
import type { PublishService } from "../services/publish-service";
import type { SettingsService } from "../services/settings-service";
import { AppError } from "@shared/errors";

interface Services {
  auth: AuthService;
  accounts: AccountService;
  publish: PublishService;
  metrics: MetricService;
  articles: ArticleService;
  settings: SettingsService;
}

type IpcResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: IpcErrorEnvelope["error"] };

function handle<TInput, TOutput>(
  channel: string,
  handler: (input: TInput) => Promise<TOutput> | TOutput
): void {
  ipcMain.handle(channel, async (_event, input: TInput): Promise<IpcResult<TOutput>> => {
    try {
      return { ok: true, value: await handler(input) };
    } catch (error) {
      return { ok: false, error: serializeError(error) };
    }
  });
}

export function registerIpc(services: Services): void {
  handle<void, unknown>(IPC.auth.status, () => services.auth.getStatus());
  handle<{ serverUrl: string }, unknown>(IPC.auth.login, (input) =>
    services.auth.login(input)
  );
  handle<{ serverUrl: string }, unknown>(IPC.auth.testConnection, (input) =>
    services.auth.testConnection(input)
  );
  handle<void, void>(IPC.auth.logout, () => services.auth.logout());

  handle<{ platform?: "zhihu" | "weibo" | "xiaohongshu" } | undefined, unknown>(
    IPC.accounts.list,
    (input) => services.accounts.list(input?.platform)
  );
  handle<{ accountIds?: string[] } | undefined, unknown>(
    IPC.accounts.validate,
    (input) => services.accounts.validate(input?.accountIds)
  );
  handle<CollectorOpenInput, unknown>(IPC.accounts.openCollector, (input) =>
    services.accounts.openCollector(input)
  );
  handle<{ platform: Platform; expectedAccount?: unknown }, void>(
    IPC.accounts.openPlatformLogin,
    async (input) => {
      if (services.publish.isRunning()) {
        throw new AppError(
          "VALIDATION_FAILED",
          "发布任务执行中，暂不能重新登录平台账号，请等待任务完成"
        );
      }
      await services.accounts.openPlatformLogin(
        input.platform,
        input.expectedAccount as Parameters<AccountService["openPlatformLogin"]>[1]
      );
    }
  );
  handle<{ refresh?: boolean } | undefined, unknown>(
    IPC.accounts.inspectCollector,
    (input) => services.accounts.inspect(Boolean(input?.refresh))
  );
  handle<void, unknown>(IPC.accounts.uploadReadyCookies, () =>
    services.accounts.uploadReadyCookies()
  );
  handle<void, void>(IPC.accounts.closeCollector, () => services.accounts.closeCollector());
  handle<CollectorBounds, void>(IPC.accounts.setCollectorBounds, (bounds) => {
    services.accounts.setCollectorBounds(bounds);
  });
  handle<CollectorSwitchInput, unknown>(IPC.accounts.switchCollector, (input) =>
    services.accounts.switchCollector(input)
  );

  handle<void, unknown>(IPC.publish.listQueue, () => services.publish.listQueue());
  handle(IPC.publish.runSelected, (input: Parameters<PublishService["runSelected"]>[0]) =>
    services.publish.runSelected(input)
  );
  handle<void, unknown>(IPC.publish.runDue, () => services.publish.runDue());
  handle<{ engine: PublishEngine }, unknown>(IPC.publish.setEngine, (input) =>
    services.publish.setEngine(input.engine)
  );

  handle<{ force: boolean }, unknown>(IPC.metrics.collect, (input) =>
    services.metrics.collect(input)
  );
  handle(IPC.articles.page, (input: Parameters<ArticleService["page"]>[0]) =>
    services.articles.page(input)
  );
  handle<{ url: string }, void>(IPC.articles.open, (input) =>
    services.articles.open(input.url)
  );

  handle<void, unknown>(IPC.settings.get, () => services.settings.get());
  handle(IPC.settings.update, (input: Parameters<SettingsService["update"]>[0]) =>
    services.settings.update(input)
  );
  handle<{ key: string }, void>(IPC.settings.openDataDirectory, async (input) => {
    const path = services.settings.resolveDataDirectoryPath(input.key);
    const error = await shell.openPath(path);
    if (error) {
      throw new Error(error);
    }
  });
  handle<void, void>(IPC.settings.clearAuth, () => services.auth.logout());
}

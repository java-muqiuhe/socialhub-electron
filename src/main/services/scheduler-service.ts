import type { PublishQueueItem } from "@shared/contracts";
import { isDue } from "@shared/schedule";
import type { AuthService } from "./auth-service";
import type { AccountService } from "./account-service";
import type { LogService } from "./logger";
import type { SettingsService } from "./settings-service";

export class SchedulerService {
  private validateTimer?: NodeJS.Timeout;
  private publishTimer?: NodeJS.Timeout;
  private metricTimer?: NodeJS.Timeout;
  private lastMetricDay?: string;

  constructor(
    private readonly auth: AuthService,
    private readonly accounts: AccountService,
    private readonly settings: SettingsService,
    private readonly logger: LogService,
    private readonly handlers: {
      runDue: (snapshot: PublishQueueItem[]) => Promise<{ total: number }>;
      collectMetrics: (force: boolean) => Promise<unknown>;
      listQueue: () => Promise<PublishQueueItem[]>;
      isInFlight: (itemId: string) => boolean;
    }
  ) {
    this.auth.onChanged(() => this.restart());
  }

  restart(): void {
    this.stop();
    if (!this.auth.getStatus().authenticated) {
      return;
    }
    const settings = this.settings.get();
    const now = new Date();
    // 应用启动或重新登录时不补采当天已错过的 12:00 任务。
    this.lastMetricDay = now.getHours() >= settings.metricHour ? localDay(now) : undefined;
    this.validateTimer = setInterval(
      () => {
        this.accounts
          .validate()
          .catch((error) =>
            this.logger.warning(
              "accounts",
              `自动检测 Cookie 有效性失败：${error instanceof Error ? error.message : String(error)}`
            )
          );
      },
      Math.max(1, settings.accountValidateIntervalMinutes) * 60_000
    );
    this.publishTimer = setInterval(() => {
      void this.tickPublish();
    }, 30_000);
    this.metricTimer = setInterval(() => {
      void this.tickMetric();
    }, 60_000);
  }

  stop(): void {
    for (const timer of [this.validateTimer, this.publishTimer, this.metricTimer]) {
      if (timer) {
        clearInterval(timer);
      }
    }
    this.validateTimer = undefined;
    this.publishTimer = undefined;
    this.metricTimer = undefined;
  }

  private async tickPublish(): Promise<void> {
    if (!this.auth.getStatus().authenticated) {
      return;
    }
    try {
      const queue = await this.handlers.listQueue();
      // 只领取尚未被当前发布批次占用的到期任务，新批次可与其他批次并行。
      const claimable = queue.filter(
        (item) => isDue(item.planPublishAt) && !this.handlers.isInFlight(item.id)
      );
      if (!claimable.length) {
        return;
      }
      const summary = await this.handlers.runDue(claimable);
      if (summary.total > 0) {
        this.logger.info("publish", `自动执行到期任务 ${summary.total} 条`);
      }
    } catch (error) {
      this.logger.warning(
        "publish",
        `自动检查发布队列失败：${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  private async tickMetric(): Promise<void> {
    if (!this.auth.getStatus().authenticated) {
      return;
    }
    const now = new Date();
    const today = localDay(now);
    if (this.lastMetricDay === today) {
      return;
    }
    if (now.getHours() < this.settings.get().metricHour) {
      return;
    }
    this.lastMetricDay = today;
    try {
      await this.handlers.collectMetrics(false);
    } catch (error) {
      this.logger.warning(
        "metrics",
        `[阅读量] 定时采集失败：${error instanceof Error ? error.message : String(error)}`
      );
    }
  }
}

function localDay(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
    date.getDate()
  ).padStart(2, "0")}`;
}

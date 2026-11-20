import type {
  MetricCollectionSummary,
  MetricProgressEvent
} from "@shared/contracts";
import { EventEmitter } from "node:events";
import { MetricRunner } from "../browser/metric-runner";
import type { AuthService } from "./auth-service";
import type { LogService } from "./logger";
import type { RawMetricTask } from "./api-client";

export class MetricService {
  private readonly events = new EventEmitter();
  private collecting = false;

  constructor(
    private readonly auth: AuthService,
    private readonly logger: LogService
  ) {}

  async collect(input: { force: boolean }): Promise<MetricCollectionSummary> {
    if (this.collecting) {
      throw new Error("阅读量采集进行中，请稍候");
    }
    this.collecting = true;
    const traceId = this.logger.createTraceId();
    try {
      const client = this.auth.createClient();
      const tasks = await client.listMetricQueue(input.force);
      if (!tasks.length) {
        this.progress(traceId, "info", "当前没有待采集的已发布文章");
        return {
          accountTotal: 0,
          successCount: 0,
          failedCount: 0,
          itemCount: 0,
          errors: []
        };
      }
      const summary: MetricCollectionSummary = {
        accountTotal: tasks.length,
        successCount: 0,
        failedCount: 0,
        itemCount: 0,
        errors: []
      };
      for (let index = 0; index < tasks.length; index += 1) {
        const task = tasks[index];
        const label = `${platformName(task.platform)} · ${
          task.accountNickname || task.accountId
        }`;
        this.progress(
          traceId,
          "info",
          `[${index + 1}/${tasks.length}] 开始采集 ${label}`
        );
        const results = await this.collectTask(task, traceId);
        if (!results) {
          summary.failedCount += 1;
          summary.errors.push(`${label}: 阅读量采集失败，可等待每日调度或手动重试`);
          continue;
        }
        try {
          await client.reportMetricResults(task.accountId, task.platform, results);
        } catch (error) {
          summary.failedCount += 1;
          const message = `${label}: 回传失败 ${errorMessage(error)}`;
          summary.errors.push(message);
          this.progress(traceId, "error", message);
          continue;
        }
        summary.successCount += 1;
        summary.itemCount += results.length;
        const matched = results.filter((item) => item.readCount !== null).length;
        this.progress(
          traceId,
          "success",
          `${label} 完成：匹配 ${matched}/${results.length} 篇文章`
        );
      }
      this.progress(
        traceId,
        summary.failedCount ? "warning" : "success",
        `采集完成：账号成功 ${summary.successCount}/${summary.accountTotal}，处理 ${summary.itemCount} 篇文章`
      );
      return summary;
    } finally {
      this.collecting = false;
    }
  }

  onProgress(handler: (event: MetricProgressEvent) => void): () => void {
    this.events.on("progress", handler);
    return () => this.events.off("progress", handler);
  }

  private async collectTask(
    task: RawMetricTask,
    traceId: string
  ): Promise<Array<{ itemId: string; readCount: number | null }> | null> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return await new MetricRunner().collect(task, (message) =>
          this.progress(traceId, "info", message)
        );
      } catch (error) {
        lastError = error;
        if (attempt === 0) {
          this.progress(
            traceId,
            "warning",
            `${platformName(task.platform)} 采集失败，重试一次：${errorMessage(error)}`
          );
        }
      }
    }
    this.progress(
      traceId,
      "error",
      `${platformName(task.platform)} 最终失败：${errorMessage(lastError)}`
    );
    return null;
  }

  private progress(
    traceId: string,
    level: MetricProgressEvent["level"],
    message: string
  ): void {
    const text = message.startsWith("[阅读量]") ? message : `[阅读量] ${message}`;
    this.events.emit("progress", {
      traceId,
      level,
      message: text,
      occurredAt: new Date().toISOString()
    } satisfies MetricProgressEvent);
    if (level === "error") {
      this.logger.error("metrics", text, traceId);
    } else if (level === "warning") {
      this.logger.warning("metrics", text, traceId);
    } else if (level === "success") {
      this.logger.success("metrics", text, traceId);
    } else {
      this.logger.info("metrics", text, traceId);
    }
  }
}

function platformName(platform: string): string {
  return platform === "zhihu" ? "知乎" : platform === "weibo" ? "微博" : "小红书";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

import type {
  PublishEngine,
  PublishExecutionSummary,
  PublishItemResult,
  PublishProgressEvent,
  PublishQueueItem,
  PublishRunInput
} from "@shared/contracts";
import { AppError } from "@shared/errors";
import { isDue } from "@shared/schedule";
import { EventEmitter } from "node:events";
import { PublishRunner, type PublishRunOutcome } from "../browser/publish-runner";
import type { AuthService } from "./auth-service";
import type { RawPublishQueueItem } from "./api-client";
import type { LogService } from "./logger";
import type { SettingsService } from "./settings-service";

const MAX_CONCURRENT_PUBLISH = 3;

export class PublishService {
  private readonly events = new EventEmitter();
  private readonly inFlight = new Set<string>();

  constructor(
    private readonly auth: AuthService,
    private readonly settings: SettingsService,
    private readonly logger: LogService,
    private readonly options: {
      screenshots: string;
      dataDirectory: string;
    }
  ) {}

  async listQueue(): Promise<PublishQueueItem[]> {
    this.auth.requireToken();
    const items = await this.auth.createClient().listPublishQueue();
    return items.map(sanitizeQueueItem);
  }

  async runSelected(input: PublishRunInput): Promise<PublishExecutionSummary> {
    this.auth.requireToken();
    const uniqueIds = [...new Set(input.itemIds.map(String).filter(Boolean))];
    if (!uniqueIds.length) {
      throw new AppError("VALIDATION_FAILED", "请选择要执行的发布任务");
    }
    const queue = await this.auth.createClient().listPublishQueue();
    const selected = uniqueIds.map((id) => {
      const item = queue.find((entry) => entry.id === id);
      if (!item) {
        throw new AppError("VALIDATION_FAILED", `发布任务 ${id} 已不在当前队列中`);
      }
      return item;
    });
    if (!input.allowEarly && selected.some((item) => !isDue(item.planPublishAt))) {
      throw new AppError("VALIDATION_FAILED", "所选任务包含未到期任务，请确认是否提前发布");
    }
    return this.execute(selected, input.allowEarly);
  }

  async runDue(snapshot?: PublishQueueItem[]): Promise<PublishExecutionSummary> {
    this.auth.requireToken();
    const queue = snapshot ?? (await this.auth.createClient().listPublishQueue());
    const due = queue.filter(
      (item) => isDue(item.planPublishAt) && !this.inFlight.has(item.id)
    );
    if (!due.length) {
      return emptySummary();
    }
    return this.execute(due, false);
  }

  async setEngine(engine: PublishEngine): Promise<ReturnType<SettingsService["get"]>> {
    if (this.isRunning()) {
      throw new AppError("VALIDATION_FAILED", "发布任务执行中，暂不能切换发布方式");
    }
    this.logger.info("publish", `发布方式已切换为 ${engine === "api" ? "平台接口" : "DOM 点击"}`);
    return this.settings.update({ publishEngine: engine });
  }

  onProgress(handler: (event: PublishProgressEvent) => void): () => void {
    this.events.on("progress", handler);
    return () => this.events.off("progress", handler);
  }

  isRunning(): boolean {
    return this.inFlight.size > 0;
  }

  isInFlight(itemId: string): boolean {
    return this.inFlight.has(itemId);
  }

  private async execute(
    items: Array<PublishQueueItem | RawPublishQueueItem>,
    allowEarly: boolean
  ): Promise<PublishExecutionSummary> {
    const rawItems: RawPublishQueueItem[] = items.map((item) =>
      "cookies" in item ? item : { ...item, cookies: "" }
    );
    const engine = this.settings.get().publishEngine;
    // 检查与领取必须在任何 await 之前同步完成，inFlight 是唯一的去重机制。
    const conflict = rawItems.find((item) => this.inFlight.has(item.id));
    if (conflict) {
      throw new AppError("VALIDATION_FAILED", `任务 ${conflict.id} 正在执行，请勿重复提交`);
    }
    for (const item of rawItems) {
      this.inFlight.add(item.id);
    }
    const summary: PublishExecutionSummary = {
      total: rawItems.length,
      successCount: 0,
      failedCount: 0,
      results: [],
      errors: []
    };
    const batchTraceId = this.logger.createTraceId();
    let nextIndex = 0;
    const worker = async (): Promise<void> => {
      while (true) {
        const index = nextIndex;
        nextIndex += 1;
        if (index >= rawItems.length) {
          return;
        }
        const item = rawItems[index];
        const traceId = this.logger.createTraceId();
        const label = `[${index + 1}/${rawItems.length}] ${platformName(item.platform)} · ${
          item.accountNickname || item.accountId
        } · ${item.note.title || item.taskTitle || item.id}`;
        try {
          this.progress(traceId, item.id, "info", `开始发布：${label}`);
          const result = await this.executeItem(item, allowEarly, traceId, engine);
          this.recordResult(summary, result);
        } catch (error) {
          const message = `发布任务执行异常：${errorMessage(error)}`;
          this.progress(traceId, item.id, "error", message);
          this.recordResult(summary, { itemId: item.id, success: false, error: message });
        } finally {
          this.inFlight.delete(item.id);
        }
      }
    };
    const workerCount = Math.min(MAX_CONCURRENT_PUBLISH, rawItems.length);
    await Promise.allSettled(Array.from({ length: workerCount }, () => worker()));
    this.progress(
      batchTraceId,
      undefined,
      summary.failedCount ? "warning" : "success",
      `批量发布完成（并发上限 ${MAX_CONCURRENT_PUBLISH}，任务进度可能交错）：成功 ${summary.successCount}/${summary.total}`
    );
    return summary;
  }

  private recordResult(summary: PublishExecutionSummary, result: PublishItemResult): void {
    summary.results.push(result);
    if (result.success) {
      summary.successCount += 1;
    } else {
      summary.failedCount += 1;
      if (result.error) {
        summary.errors.push(result.error);
      }
    }
  }

  private async executeItem(
    item: RawPublishQueueItem,
    allowEarly: boolean,
    traceId: string,
    engine: PublishEngine
  ): Promise<PublishItemResult> {
    const client = this.auth.createClient();
    try {
      await client.startPublishItem(item.id, allowEarly);
    } catch (error) {
      const message = `标记发布中失败：${errorMessage(error)}`;
      this.progress(traceId, item.id, "error", message);
      return { itemId: item.id, success: false, error: message };
    }

    let payload: RawPublishQueueItem;
    try {
      payload =
        item.cookies || item.platform === "xiaohongshu"
          ? item
          : await client.getPublishPayload(item.id, allowEarly);
      if (!payload.cookies) {
        payload = await client.getPublishPayload(item.id, allowEarly);
      }
    } catch (error) {
      const message = `获取发布载荷失败：${errorMessage(error)}`;
      await client.failPublishItem(item.id, message).catch(() => undefined);
      this.progress(traceId, item.id, "error", message);
      return { itemId: item.id, success: false, error: message };
    }

    const runner = new PublishRunner(
      this.options.screenshots,
      this.auth.getServerUrl(),
      this.auth.getToken() || "",
      engine
    );
    let outcome: PublishRunOutcome;
    try {
      outcome = await runner.run(payload, (message) =>
        this.progress(traceId, item.id, "info", message)
      );
    } catch (error) {
      const reason = `浏览器发布异常：${errorMessage(error)}`.slice(0, 500);
      try {
        await client.failPublishItem(item.id, reason);
      } catch (writeBackError) {
        this.progress(
          traceId,
          item.id,
          "warning",
          `发布异常且回传失败：${errorMessage(writeBackError)}`
        );
      }
      this.progress(traceId, item.id, "error", `发布失败：${reason}`);
      return { itemId: item.id, success: false, error: reason };
    }
    if (!outcome.success) {
      let reason = outcome.error || "浏览器发布失败";
      if (outcome.screenshotPath) {
        reason = `${reason}（截图：${outcome.screenshotPath}）`;
      }
      try {
        await client.failPublishItem(item.id, reason);
      } catch (error) {
        reason = `${reason}；回传失败原因也失败：${errorMessage(error)}`;
      }
      this.progress(
        traceId,
        item.id,
        outcome.outcomeUnknown ? "warning" : "error",
        `发布失败：${reason}`
      );
      return {
        itemId: item.id,
        success: false,
        error: reason,
        screenshotPath: outcome.screenshotPath,
        outcomeUnknown: outcome.outcomeUnknown
      };
    }

    try {
      await client.completePublishItem(item.id, outcome.contentUrl, outcome.platformPostId);
    } catch (error) {
      const contentHint = outcome.contentUrl || outcome.platformPostId || "平台未返回内容链接";
      const message = `平台已发布，但回传成功结果失败：${errorMessage(error)}；内容：${contentHint}，请先到平台核对`;
      this.progress(traceId, item.id, "error", message);
      return {
        itemId: item.id,
        success: false,
        contentUrl: outcome.contentUrl,
        platformPostId: outcome.platformPostId,
        error: message
      };
    }
    this.progress(traceId, item.id, "success", "发布成功");
    return {
      itemId: item.id,
      success: true,
      contentUrl: outcome.contentUrl,
      platformPostId: outcome.platformPostId
    };
  }

  private progress(
    traceId: string,
    itemId: string | undefined,
    level: PublishProgressEvent["level"],
    message: string
  ): void {
    const event: PublishProgressEvent = {
      traceId,
      itemId,
      level,
      message,
      occurredAt: new Date().toISOString()
    };
    this.events.emit("progress", event);
    if (level === "error") {
      this.logger.error("publish", message, traceId);
    } else if (level === "warning") {
      this.logger.warning("publish", message, traceId);
    } else if (level === "success") {
      this.logger.success("publish", message, traceId);
    } else {
      this.logger.info("publish", message, traceId);
    }
  }
}

function sanitizeQueueItem(item: RawPublishQueueItem): PublishQueueItem {
  return {
    id: item.id,
    taskId: item.taskId,
    accountId: item.accountId,
    platform: item.platform,
    note: item.note,
    taskTitle: item.taskTitle,
    releaseSection: item.releaseSection,
    questionId: item.questionId,
    accountNickname: item.accountNickname,
    planPublishAt: item.planPublishAt,
    noteType: item.noteType,
    listingUrl: item.listingUrl,
    listingTitle: item.listingTitle,
    materialsReady: Boolean(item.cookies)
  };
}

function platformName(platform: string): string {
  return platform === "zhihu" ? "知乎" : platform === "weibo" ? "微博" : "小红书";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function emptySummary(): PublishExecutionSummary {
  return {
    total: 0,
    successCount: 0,
    failedCount: 0,
    results: [],
    errors: []
  };
}

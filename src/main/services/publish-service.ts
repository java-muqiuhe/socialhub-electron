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

export class PublishService {
  private readonly events = new EventEmitter();
  private readonly inFlight = new Set<string>();
  private executionActive = false;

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

  async runDue(): Promise<PublishExecutionSummary> {
    this.auth.requireToken();
    const queue = await this.auth.createClient().listPublishQueue();
    const due = queue.filter((item) => isDue(item.planPublishAt));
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
    return this.executionActive || this.inFlight.size > 0;
  }

  private async execute(
    items: RawPublishQueueItem[],
    allowEarly: boolean
  ): Promise<PublishExecutionSummary> {
    if (this.executionActive) {
      throw new AppError("VALIDATION_FAILED", "发布任务正在执行，请等待当前批次完成");
    }
    const conflict = items.find((item) => this.inFlight.has(item.id));
    if (conflict) {
      throw new AppError("VALIDATION_FAILED", `任务 ${conflict.id} 正在执行，请勿重复提交`);
    }
    this.executionActive = true;
    const engine = this.settings.get().publishEngine;
    for (const item of items) {
      this.inFlight.add(item.id);
    }
    const summary: PublishExecutionSummary = {
      total: items.length,
      successCount: 0,
      failedCount: 0,
      results: [],
      errors: []
    };
    const traceId = this.logger.createTraceId();
    try {
      for (let index = 0; index < items.length; index += 1) {
        const item = items[index];
        const label = `[${index + 1}/${items.length}] ${platformName(item.platform)} · ${
          item.accountNickname || item.accountId
        } · ${item.note.title || item.taskTitle || item.id}`;
        this.progress(traceId, item.id, "info", `开始发布：${label}`);
        const result = await this.executeItem(item, allowEarly, traceId, engine);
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
      this.progress(
        traceId,
        undefined,
        summary.failedCount ? "warning" : "success",
        `批量发布完成：成功 ${summary.successCount}/${summary.total}`
      );
      return summary;
    } finally {
      this.executionActive = false;
      for (const item of items) {
        this.inFlight.delete(item.id);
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

import { PARTITIONS } from "@shared/constants";
import { AppError } from "@shared/errors";
import type { PublishEngine } from "@shared/contracts";
import { session } from "electron";
import type { RawPublishQueueItem } from "../services/api-client";
import { publishWithDom, type DomPublishResult } from "../platforms/dom";
import { publishWeibo } from "../platforms/weibo";
import { publishZhihu } from "../platforms/zhihu";
import {
  clearSessionPartition,
  configureBrowserSession,
  writePlatformCookies
} from "./session-utils";
import { TaskWindow, newTaskPartition } from "./task-window";

export interface PublishRunOutcome {
  success: boolean;
  contentUrl?: string;
  platformPostId?: string;
  error?: string;
  screenshotPath?: string;
  outcomeUnknown?: boolean;
}

export class PublishRunner {
  constructor(
    private readonly screenshotDirectory: string,
    private readonly apiBaseUrl: string,
    private readonly apiToken: string,
    private readonly engine: PublishEngine
  ) {}

  async run(
    item: RawPublishQueueItem,
    onProgress?: (message: string) => void
  ): Promise<PublishRunOutcome> {
    const partition = newTaskPartition(PARTITIONS.publish(item.id));
    const noteType = String(item.noteType || item.note.noteType || "image_text").toLowerCase();
    let useDom =
      this.engine === "dom" ||
      item.platform === "xiaohongshu" ||
      (item.platform === "weibo" && noteType === "video");
    const weiboDeclare =
      item.platform === "weibo" ? String(item.note.declare ?? "").trim() : "";
    if (weiboDeclare && weiboDeclare.toLowerCase() !== "none") {
      onProgress?.("微博带内容声明，切换为 DOM 模式");
      useDom = true;
    }
    if (!useDom) {
      return this.runApi(item, partition, onProgress);
    }
    return this.runDom(item, partition, onProgress);
  }

  private async runApi(
    item: RawPublishQueueItem,
    partition: string,
    onProgress?: (message: string) => void
  ): Promise<PublishRunOutcome> {
    const targetSession = session.fromPartition(partition);
    configureBrowserSession(targetSession);
    try {
      await writePlatformCookies(targetSession, item.platform, item.cookies);
      if (item.platform === "zhihu") {
        const result = await publishZhihu({
          session: targetSession,
          item,
          apiBaseUrl: this.apiBaseUrl,
          apiToken: this.apiToken,
          onProgress
        });
        return { success: true, ...result };
      }
      if (item.platform === "weibo") {
        const result = await publishWeibo({
          session: targetSession,
          item,
          apiBaseUrl: this.apiBaseUrl,
          apiToken: this.apiToken,
          onProgress
        });
        return { success: true, ...result };
      }
      throw new AppError("VALIDATION_FAILED", "小红书固定使用 DOM 发布");
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
        outcomeUnknown: error instanceof AppError && error.code === "PUBLISH_OUTCOME_UNKNOWN"
      };
    } finally {
      await clearSessionPartition(targetSession);
    }
  }

  private async runDom(
    item: RawPublishQueueItem,
    partition: string,
    onProgress?: (message: string) => void
  ): Promise<PublishRunOutcome> {
    const taskWindow = await TaskWindow.create({
      partition,
      visible: false,
      width: 1280,
      height: 900,
      title: `玑珐AI发布中心 - ${
        item.platform === "xiaohongshu"
          ? "小红书"
          : item.platform === "zhihu"
            ? "知乎"
            : "微博"
      }发布`
    });
    try {
      await taskWindow.initialize();
      await writePlatformCookies(taskWindow.session, item.platform, item.cookies);
      const result = await publishWithDom({
        taskWindow,
        item,
        session: taskWindow.session,
        apiBaseUrl: this.apiBaseUrl,
        apiToken: this.apiToken,
        onProgress
      });
      return finishDomResult(result);
    } catch (error) {
      const screenshot = await taskWindow.captureScreenshot(
        this.screenshotDirectory,
        `${item.id}_${item.platform}`
      );
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
        screenshotPath: screenshot,
        outcomeUnknown: error instanceof AppError && error.code === "PUBLISH_OUTCOME_UNKNOWN"
      };
    } finally {
      await taskWindow.close();
      await clearSessionPartition(taskWindow.session);
    }
  }
}

function finishDomResult(result: DomPublishResult): PublishRunOutcome {
  return {
    success: true,
    contentUrl: result.contentUrl,
    platformPostId: result.platformPostId,
    outcomeUnknown: result.outcomeUnknown
  };
}


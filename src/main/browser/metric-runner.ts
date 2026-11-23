import { PLATFORM_META } from "@shared/constants";
import type { RawMetricTask } from "../services/api-client";
import { PARTITIONS } from "@shared/constants";
import { PlatformHttp } from "../platforms/http";
import {
  clearSessionPartition,
  configureBrowserSession,
  readPlatformCookies,
  writePlatformCookies
} from "./session-utils";
import { TaskWindow, newTaskPartition } from "./task-window";
import { withTimeout } from "./async-utils";
import { session } from "electron";
import { randomUUID } from "node:crypto";

const MAX_PAGES = 100;

export class MetricRunner {
  async collect(
    task: RawMetricTask,
    onProgress?: (message: string) => void
  ): Promise<Array<{ itemId: string; readCount: number | null }>> {
    if (task.platform === "weibo") {
      return this.collectWeibo(task, onProgress);
    }
    const label = task.platform === "zhihu" ? "知乎" : "小红书";
    onProgress?.(`${label}：正在准备采集浏览器…`);
    const partition = newTaskPartition(PARTITIONS.metric(task.accountId, randomUUID()));
    const taskWindow = await TaskWindow.create({
      partition,
      visible: false,
      title: "玑珐AI发布中心 - 阅读量采集"
    });
    try {
      await taskWindow.initialize();
      await withTimeout(
        writePlatformCookies(taskWindow.session, task.platform, task.cookies),
        15_000,
        `${label}：注入登录 Cookie 超时`
      );
      onProgress?.(`${label}：登录态已注入，开始读取阅读量…`);
      if (task.platform === "zhihu") {
        return await this.collectZhihu(taskWindow, task, onProgress);
      }
      return await this.collectXiaohongshu(taskWindow, task, onProgress);
    } finally {
      await taskWindow.close();
    }
  }

  private async collectZhihu(
    taskWindow: TaskWindow,
    task: RawMetricTask,
    onProgress?: (message: string) => void
  ): Promise<Array<{ itemId: string; readCount: number | null }>> {
    const records: MetricRecord[] = [];
    onProgress?.("知乎：正在加载创作者中心…");
    let expectedOffset = 0;
    const predicate = (url: string) => {
      try {
        const parsed = new URL(url);
        if (parsed.hostname !== "www.zhihu.com" || parsed.pathname !== "/api/v4/creators/creations/v2/all") {
          return false;
        }
        const offset = Number(parsed.searchParams.get("offset") || "0");
        const matched = offset === expectedOffset;
        if (matched) {
          expectedOffset += Number(parsed.searchParams.get("limit") || "20");
        }
        return matched;
      } catch {
        return false;
      }
    };
    let response = await taskWindow.waitForResponse(
      predicate,
      () =>
        taskWindow.navigate(
          "https://www.zhihu.com/creator/manage/creation/all",
          "zhihu"
        ),
      90_000
    );
    for (let page = 0; page < MAX_PAGES; page += 1) {
      onProgress?.(`知乎：正在读取第 ${page + 1} 页阅读量…`);
      const pageRecords = zhihuRecords(response.json);
      records.push(...pageRecords);
      const paging = isRecord(response.json) ? response.json.paging : undefined;
      if (isRecord(paging) && paging.is_end) {
        break;
      }
      if (!pageRecords.length) {
        break;
      }
      try {
        response = await taskWindow.waitForResponse(
          predicate,
          async () => {
            const clicked = await taskWindow.clickButtonByText(["下一页"], 5_000);
            if (!clicked) {
              throw new Error("未找到知乎下一页按钮");
            }
          },
          90_000
        );
      } catch {
        break;
      }
    }
    return applyRecords(records, task);
  }

  private async collectXiaohongshu(
    taskWindow: TaskWindow,
    task: RawMetricTask,
    onProgress?: (message: string) => void
  ): Promise<Array<{ itemId: string; readCount: number | null }>> {
    const records: MetricRecord[] = [];
    const total = task.items.length;
    for (let index = 0; index < task.items.length; index += 1) {
      const item = task.items[index];
      const noteId = metricIdCandidates(item).find((value) => /^[0-9a-f]{16,32}$/i.test(value));
      if (!noteId) {
        continue;
      }
      onProgress?.(`小红书：正在采集第 ${index + 1}/${total} 篇文章阅读量…`);
      const url = `https://creator.xiaohongshu.com/statistics/note-detail?noteId=${encodeURIComponent(
        noteId
      )}`;
      try {
        const response = await taskWindow.waitForResponse(
          (candidate) => {
            try {
              const parsed = new URL(candidate);
              return (
                parsed.hostname === "creator.xiaohongshu.com" &&
                parsed.pathname === "/api/galaxy/creator/datacenter/note/analyze/list"
              );
            } catch {
              return false;
            }
          },
          () => taskWindow.navigate(url, "xiaohongshu"),
          60_000
        );
        records.push(...xiaohongshuRecords(response.json));
      } catch (error) {
        onProgress?.(
          `小红书：第 ${index + 1}/${total} 篇读取失败，已跳过：${errorMessage(error)}`
        );
        continue;
      }
    }
    return applyRecords(records, task);
  }

  private async collectWeibo(
    task: RawMetricTask,
    onProgress?: (message: string) => void
  ): Promise<Array<{ itemId: string; readCount: number | null }>> {
    if (!task.accountUid) {
      throw new Error("微博阅读量采集缺少账号 UID");
    }
    const partition = newTaskPartition(PARTITIONS.metric(task.accountId, randomUUID()));
    const targetSession = session.fromPartition(partition);
    configureBrowserSession(targetSession);
    try {
      await writePlatformCookies(targetSession, "weibo", task.cookies);
      const cookies = await readPlatformCookies(targetSession, "weibo");
      const xsrf = cookies["XSRF-TOKEN"] || "";
      if (!xsrf) {
        throw new Error("微博阅读量采集缺少 XSRF Token");
      }
      const http = new PlatformHttp(targetSession, {
        Accept: "application/json, text/plain, */*",
        Referer: `https://weibo.com/u/${task.accountUid}`,
        "X-XSRF-TOKEN": xsrf
      });
      const records: MetricRecord[] = [];
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        onProgress?.(`微博：正在读取第 ${page} 页阅读量…`);
        const query = new URLSearchParams({
          uid: task.accountUid,
          page: String(page),
          feature: "0",
          appids: "",
          k: "",
          dpc: "1",
          expand: "0"
        });
        const payload = await http.json<Record<string, unknown>>(
          `https://weibo.com/ajax/statuses/mymblog?${query.toString()}`
        );
        const pageRecords = weiboRecords(payload);
        records.push(...pageRecords);
        const data = isRecord(payload.data) ? payload.data : undefined;
        if (!pageRecords.length || !Array.isArray(data?.list) || !data.list.length) {
          break;
        }
      }
      return applyRecords(records, task);
    } finally {
      await clearSessionPartition(targetSession);
    }
  }
}

interface MetricRecord {
  ids: string[];
  readCount: number | null;
}

function zhihuRecords(payload: unknown): MetricRecord[] {
  if (!isRecord(payload) || !Array.isArray(payload.data)) {
    return [];
  }
  return payload.data
    .filter(isRecord)
    .map((entry) => {
      const data = isRecord(entry.data) ? entry.data : {};
      const reaction = isRecord(entry.reaction) ? entry.reaction : {};
      const id = String(data.id || "").trim();
      return id
        ? { ids: [id], readCount: asNumber(reaction.read_count) }
        : null;
    })
    .filter((item): item is MetricRecord => Boolean(item));
}

function xiaohongshuRecords(payload: unknown): MetricRecord[] {
  if (!isRecord(payload) || !isRecord(payload.data)) {
    return [];
  }
  const entries = Array.isArray(payload.data.note_infos) ? payload.data.note_infos : [];
  return entries
    .filter(isRecord)
    .map((entry) => {
      const id = String(entry.id || "").trim();
      return id ? { ids: [id], readCount: asNumber(entry.read_count) } : null;
    })
    .filter((item): item is MetricRecord => Boolean(item));
}

function weiboRecords(payload: unknown): MetricRecord[] {
  if (!isRecord(payload) || !isRecord(payload.data)) {
    return [];
  }
  const entries = Array.isArray(payload.data.list) ? payload.data.list : [];
  return entries
    .filter(isRecord)
    .map((entry) => {
      const ids = [
        String(entry.mid || entry.idstr || entry.id || "").trim(),
        extractWeiboId(String(entry.url || "")),
        extractWeiboId(String(entry.scheme || ""))
      ].filter(Boolean);
      return ids.length
        ? { ids: [...new Set(ids)], readCount: asNumber(entry.reads_count) }
        : null;
    })
    .filter((item): item is MetricRecord => Boolean(item));
}

function applyRecords(
  records: MetricRecord[],
  task: RawMetricTask
): Array<{ itemId: string; readCount: number | null }> {
  return task.items.map((item) => {
    const candidates = metricIdCandidates(item);
    const matched = records.find((record) =>
      candidates.some((candidate) => record.ids.includes(candidate))
    );
    return {
      itemId: item.itemId,
      readCount: matched?.readCount ?? null
    };
  });
}

function metricIdCandidates(item: RawMetricTask["items"][number]): string[] {
  const candidates: string[] = [];
  const postId = String(item.platformPostId || "").trim();
  if (postId) {
    candidates.push(postId);
  }
  const url = String(item.contentUrl || "").trim();
  if (url) {
    const extracted =
      /\/(?:explore|discovery\/item)\/([0-9a-zA-Z]+)/.exec(url)?.[1] ||
      /weibo\.com\/\d+\/([^/?#]+)/.exec(url)?.[1] ||
      /\/(?:p|answer|answers)\/([^/?#]+)/.exec(url)?.[1];
    if (extracted && !candidates.includes(extracted)) {
      candidates.push(extracted);
    }
  }
  return candidates;
}

function extractWeiboId(url: string): string {
  return /weibo\.com\/\d+\/([^/?#]+)/.exec(url)?.[1] || "";
}

function asNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

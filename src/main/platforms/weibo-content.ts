import type { RawPublishNote, RawPublishQueueItem } from "../services/api-client";
import { collectWeiboTopicNames, toPlainText } from "@shared/content";

export function escapeHtml(value: string): string {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function buildWeiboApiContent(item: RawPublishQueueItem): string {
  const note = item.note;
  const parts: string[] = [];
  const title = toPlainText(note.title || item.taskTitle || "");
  if (title) {
    parts.push(title);
  }
  const bodySource = note.body?.trim() || collectTextBlocks(note.blocks);
  const body = toPlainText(bodySource);
  if (body) {
    parts.push(body);
  }
  const declare = resolveDeclare(note.declare);
  if (declare) {
    parts.push(declare);
  }
  let content = parts.join("\n\n");
  for (const url of collectWeiboProductUrls(item)) {
    if (!content.includes(url)) {
      content = content ? `${content}\n\n${url}` : url;
    }
  }
  return content;
}

export function collectWeiboImageUrls(note: RawPublishNote, max = 15): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  const add = (value: unknown) => {
    const url = String(value || "").trim();
    if (url && !seen.has(url) && urls.length < max) {
      seen.add(url);
      urls.push(url);
    }
  };
  const covers = note.coverMaterials || [];
  const selected = covers.find(
    (item) => String(item.creativeId || "") === String(note.coverCreativeId || "")
  );
  if (selected && String(selected.creativeType || "").toLowerCase() !== "video") {
    add(selected.creativeUrl);
  }
  for (const material of covers) {
    if (String(material.creativeType || "").toLowerCase() !== "video") {
      add(material.creativeUrl);
    }
  }
  for (const block of note.blocks || []) {
    if (String(block.type || "").toLowerCase() !== "media") {
      continue;
    }
    if (String(block.creativeType || "image").toLowerCase() === "video") {
      continue;
    }
    add(block.creativeUrl);
  }
  return urls;
}

export function collectWeiboVideoUrl(note: RawPublishNote): string | undefined {
  if (String(note.noteType || "image_text").toLowerCase() !== "video") {
    return undefined;
  }
  const covers = note.coverMaterials || [];
  const selected = covers.find(
    (item) => String(item.creativeId || "") === String(note.coverCreativeId || "")
  );
  for (const item of [selected, ...covers]) {
    if (item && String(item.creativeType || "").toLowerCase() === "video") {
      const url = String(item.creativeUrl || "").trim();
      if (url) {
        return url;
      }
    }
  }
  for (const block of note.blocks || []) {
    if (
      String(block.type || "").toLowerCase() === "media" &&
      String(block.creativeType || "").toLowerCase() === "video"
    ) {
      const url = String(block.creativeUrl || "").trim();
      if (url) {
        return url;
      }
    }
  }
  return undefined;
}

export function collectWeiboProductUrls(item: RawPublishQueueItem): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  const add = (value: unknown) => {
    const url = String(value || "").trim();
    if (url && !seen.has(url)) {
      seen.add(url);
      urls.push(url);
    }
  };
  for (const block of item.note.blocks || []) {
    if (String(block.type || "").toLowerCase() === "product") {
      add(block.productUrl);
    }
  }
  if (!urls.length) {
    add(item.listingUrl);
  }
  return urls;
}

export function appendWeiboTopic(content: string, topics: string[]): string {
  let text = String(content || "").trim();
  for (const topic of topics) {
    const normalized = String(topic || "").trim().replace(/^#/, "");
    if (normalized) {
      text += ` #${normalized}# `;
    }
  }
  return text.trim();
}

export function weiboTopics(item: RawPublishQueueItem): string[] {
  return collectWeiboTopicNames(item.note).slice(0, 3);
}

export function resolveDeclare(value?: string): string | undefined {
  const labels: Record<string, string> = {
    original: "内容为自主创作",
    repost: "内容为转载",
    ai: "内容由 AI 生成",
    fiction: "内容为虚构演绎",
    spoiler: "包含剧透",
    medical: "包含医疗建议",
    finance: "包含理财内容",
    ai_assisted: "包含 AI 辅助创作，作者对内容负责"
  };
  const normalized = String(value || "").trim().toLowerCase();
  return normalized && normalized !== "none" ? labels[normalized] : undefined;
}

function collectTextBlocks(blocks?: Array<Record<string, unknown>>): string {
  return (blocks || [])
    .filter((block) => String(block.type || "").toLowerCase() === "text")
    .map((block) => String(block.content || "").trim())
    .filter(Boolean)
    .join("\n\n");
}

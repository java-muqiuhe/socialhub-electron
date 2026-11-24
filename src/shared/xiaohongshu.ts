import { collectTextBlocks, declarationText, normalizeTopics, toPlainText } from "./content";

export const XHS_LIMITS = {
  titleMax: 20,
  bodyMin: 9,
  bodyMax: 1000,
  imageMax: 18,
  topicMax: 12
} as const;

export interface XiaohongshuNoteLike {
  title?: string;
  body?: string;
  noteType?: string;
  blocks?: Array<Record<string, unknown>>;
  topicTags?: string[];
  coverMaterials?: Array<Record<string, unknown>>;
  coverCreativeId?: string;
  declare?: string;
}

export interface XiaohongshuContent {
  title: string;
  body: string;
  bodyText: string;
  imageUrls: string[];
  topics: string[];
}

export function collectXiaohongshuTopics(note: XiaohongshuNoteLike): string[] {
  if (note.topicTags?.length) {
    return normalizeTopics(note.topicTags);
  }
  const raw: string[] = [];
  for (const block of note.blocks || []) {
    if (String(block.type || "").toLowerCase() !== "topics") {
      continue;
    }
    const text = String(block.content || "").trim();
    if (!text) {
      continue;
    }
    try {
      const parsed = JSON.parse(text) as unknown;
      if (Array.isArray(parsed)) {
        raw.push(...parsed.map(String));
      } else {
        raw.push(text);
      }
    } catch {
      const matches = text.match(/#([^#\s]+)#?/g);
      raw.push(...(matches || text.split(/\s+/)));
    }
  }
  return normalizeTopics(raw);
}

export function buildXiaohongshuBody(
  body: string,
  topics: string[] = [],
  declare?: string
): string {
  const parts: string[] = [];
  const plain = toPlainText(body);
  if (plain) {
    parts.push(plain);
  }
  const declareLabel = declarationText(declare);
  if (declareLabel) {
    parts.push(declareLabel);
  }
  if (topics.length) {
    parts.push(topics.map((topic) => `#${topic}[${topic}]#`).join(" "));
  }
  return parts.join("\n\n").trim();
}

export function collectXiaohongshuImageUrls(note: XiaohongshuNoteLike): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  const add = (value: unknown) => {
    const url = String(value || "").trim();
    if (url && !seen.has(url)) {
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

export function buildXiaohongshuContent(
  note: XiaohongshuNoteLike,
  taskTitle = ""
): XiaohongshuContent {
  const noteType = String(note.noteType || "image_text").toLowerCase();
  if (noteType === "video") {
    throw new Error("小红书仅支持图文笔记，不支持视频");
  }
  const title = toPlainText(note.title || taskTitle).trim();
  if (!title) {
    throw new Error("小红书标题不能为空");
  }
  if ([...title].length > XHS_LIMITS.titleMax) {
    throw new Error(`小红书标题不能超过 ${XHS_LIMITS.titleMax} 个字`);
  }
  const topics = collectXiaohongshuTopics(note);
  if (topics.length > XHS_LIMITS.topicMax) {
    throw new Error(`小红书话题最多支持 ${XHS_LIMITS.topicMax} 个`);
  }
  const bodySource = note.body?.trim() || collectTextBlocks(note.blocks);
  const bodyText = buildXiaohongshuBody(bodySource, [], note.declare);
  const body = buildXiaohongshuBody(bodySource, topics, note.declare);
  if ([...body.trim()].length < XHS_LIMITS.bodyMin) {
    throw new Error(`小红书最终正文少于 ${XHS_LIMITS.bodyMin} 个字`);
  }
  if ([...body.trim()].length > XHS_LIMITS.bodyMax) {
    throw new Error(`小红书最终正文超过 ${XHS_LIMITS.bodyMax} 个字，请精简正文或话题`);
  }
  const imageUrls = collectXiaohongshuImageUrls(note);
  if (!imageUrls.length) {
    throw new Error("小红书图文笔记至少需要 1 张图片");
  }
  if (imageUrls.length > XHS_LIMITS.imageMax) {
    throw new Error(
      `小红书图文笔记最多支持 ${XHS_LIMITS.imageMax} 张图片，当前 ${imageUrls.length} 张`
    );
  }
  return { title, body, bodyText, imageUrls, topics };
}

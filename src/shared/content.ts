const DECLARE_LABELS: Record<string, string> = {
  original: "内容为自主创作",
  repost: "内容为转载",
  ai: "内容由 AI 生成",
  fiction: "内容为虚构演绎",
  spoiler: "包含剧透",
  medical: "包含医疗建议",
  finance: "包含理财内容",
  ai_assisted: "包含 AI 辅助创作，作者对内容负责"
};

const TOPIC_LINE = /^\s*#[^#\s]+#(?:\s+#[^#\s]+#)*\s*$/;
const HEADING = /^\s{0,3}(?:#{1,6}\s+|#{2,6}(?=[^\s#]))/;
const HORIZONTAL_RULE = /^\s{0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})\s*$/;
const BLOCKQUOTE = /^\s{0,3}>\s?/;
const BULLET = /^(\s*)[-*+]\s+/;
const ORDERED = /^(\s*)(\d+)\.\s+/;
const IMAGE = /!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
const LINK = /\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
const STRONG = /(\*\*|__)(.+?)\1/g;
const EMPHASIS = /(?<![\w*])([*_])([^*_\n]+?)\1(?![\w*])/g;
const STRIKE = /~~(.+?)~~/g;
const CODE = /`([^`\n]*)`/g;
const HTML_BREAK = /<br\s*\/?>/gi;
const HTML_TAG = /<\/?[A-Za-z][^>]*>/g;

export function toPlainText(markdown: string): string {
  let text = String(markdown || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!text.trim()) {
    return "";
  }
  text = text.replace(IMAGE, (_match, alt: string) => alt.trim());
  text = text.replace(LINK, (_match, label: string, url: string) => {
    const cleanLabel = String(label || "").trim();
    const cleanUrl = String(url || "").trim();
    if (!cleanUrl || cleanUrl.includes(cleanLabel)) {
      return cleanLabel;
    }
    return `${cleanLabel} ${cleanUrl}`;
  });
  text = text.replace(STRIKE, "$1").replace(STRONG, "$2").replace(EMPHASIS, "$2");
  text = text.replace(CODE, "$1").replace(/\*\*/g, "").replace(/__/g, "").replace(/`/g, "");
  text = text.replace(HTML_BREAK, "\n").replace(HTML_TAG, "");
  text = text
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");

  const lines: string[] = [];
  for (const rawLine of text.split("\n")) {
    let line = rawLine.trim();
    const stripped = line.replace(/^\s+/, "");
    if (stripped.startsWith("```") || stripped.startsWith("~~~")) {
      continue;
    }
    if (HORIZONTAL_RULE.test(line)) {
      lines.push("");
      continue;
    }
    if (TOPIC_LINE.test(line)) {
      lines.push(line);
      continue;
    }
    if (stripped.startsWith("#") && !stripped.startsWith("##") && stripped.split("#").length === 2) {
      line = line.replace(/^\s{0,3}#\s*/, "");
    } else {
      line = line.replace(HEADING, "");
    }
    line = line.replace(BLOCKQUOTE, "").replace(BULLET, "$1• ").replace(ORDERED, "$1$2. ");
    lines.push(line.trim());
  }
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function declarationText(value?: string | null): string | undefined {
  const normalized = String(value || "").trim().toLowerCase();
  if (!normalized || normalized === "none") {
    return undefined;
  }
  return DECLARE_LABELS[normalized];
}

export function normalizeTopics(raw: unknown): string[] {
  let values: unknown[] = [];
  if (typeof raw === "string") {
    const text = raw.trim();
    if (!text) {
      return [];
    }
    try {
      const parsed = JSON.parse(text) as unknown;
      values = Array.isArray(parsed) ? parsed : [text];
    } catch {
      values = [text];
    }
  } else if (Array.isArray(raw)) {
    values = raw;
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of values) {
    let value = String(item || "").trim();
    while (value.startsWith("#")) {
      value = value.slice(1).trim();
    }
    while (value.endsWith("#")) {
      value = value.slice(0, -1).trim();
    }
    if (!value || seen.has(value)) {
      continue;
    }
    seen.add(value);
    result.push(value);
  }
  return result;
}

export interface WeiboNoteLike {
  title?: string;
  body?: string;
  blocks?: Array<Record<string, unknown>>;
  topicTags?: string[];
  declare?: string;
  coverMaterials?: Array<Record<string, unknown>>;
  coverCreativeId?: string;
}

export function buildWeiboContent(note: WeiboNoteLike, taskTitle = ""): string {
  const parts: string[] = [];
  const title = toPlainText(note.title || taskTitle);
  if (title) {
    parts.push(title);
  }
  const source = note.body?.trim() || collectTextBlocks(note.blocks);
  const body = toPlainText(source);
  if (body) {
    parts.push(body);
  }
  const declare = declarationText(note.declare);
  if (declare) {
    parts.push(declare);
  }
  return parts.filter(Boolean).join("\n\n");
}

export function collectTextBlocks(blocks?: Array<Record<string, unknown>>): string {
  return (blocks || [])
    .filter((block) => String(block.type || "").toLowerCase() === "text")
    .map((block) => String(block.content || "").trim())
    .filter(Boolean)
    .join("\n\n");
}

export function collectWeiboTopicNames(note: WeiboNoteLike): string[] {
  if (note.topicTags?.length) {
    return note.topicTags
      .map((value) => String(value || "").trim().replace(/^#/, ""))
      .filter(Boolean)
      .slice(0, 3);
  }
  const fromBlocks: string[] = [];
  for (const block of note.blocks || []) {
    if (String(block.type || "").toLowerCase() !== "topics") {
      continue;
    }
    fromBlocks.push(...String(block.content || "").split(/\s+/));
  }
  return normalizeTopics(fromBlocks).slice(0, 3);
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

export function collectProductUrls(note: WeiboNoteLike, listingUrl?: string): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  const add = (value: unknown) => {
    const url = String(value || "").trim();
    if (url && !seen.has(url)) {
      seen.add(url);
      urls.push(url);
    }
  };
  for (const block of note.blocks || []) {
    if (String(block.type || "").toLowerCase() === "product") {
      add(block.productUrl);
    }
  }
  if (!urls.length) {
    add(listingUrl);
  }
  return urls;
}

export function collectImageUrls(note: WeiboNoteLike, max = 18): string[] {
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
  return urls.slice(0, max);
}

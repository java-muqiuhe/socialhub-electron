import type { RawPublishNote, RawPublishQueueItem } from "../services/api-client";
import { collectProductUrls } from "@shared/content";
import { escapeHtml } from "./weibo-content";

export type ImageResolver = (url: string, source: string) => Promise<{ src: string }>;
export type LinkCardResolver = (url: string, title: string) => Promise<{ url: string; title: string }>;

export async function buildZhihuHtml(
  item: RawPublishQueueItem,
  resolveImage: ImageResolver,
  resolveLinkCard: LinkCardResolver
): Promise<string> {
  const note = item.note;
  const source = (item.releaseSection || note.releaseSection || "article").toLowerCase();
  const blocks = note.blocks || [];
  if (blocks.length) {
    const chunks: string[] = [];
    for (const block of blocks) {
      const type = String(block.type || "").toLowerCase();
      if (type === "heading") {
        const content = String(block.content || "").trim();
        if (content) {
          chunks.push(`<h2>${escapeHtml(content)}</h2>`);
        }
      } else if (type === "text") {
        chunks.push(markdownToHtml(String(block.content || "")));
      } else if (type === "list_item") {
        const label = String(block.label || "").trim();
        const content = String(block.content || "").trim();
        chunks.push(
          `<p>• ${label ? `<strong>${escapeHtml(label)}</strong>` : ""}${
            label && content ? "：" : ""
          }${escapeHtml(content)}</p>`
        );
      } else if (type === "media") {
        if (String(block.creativeType || "image").toLowerCase() === "video") {
          chunks.push(`<p>${escapeHtml(String(block.label || block.creativeName || "视频素材"))}</p>`);
          continue;
        }
        const url = String(block.creativeUrl || "").trim();
        if (!url) {
          throw new Error("知乎图片块缺少素材地址");
        }
        const image = await resolveImage(url, source === "answer" ? "answer" : "article");
        chunks.push(`<img src="${escapeHtml(image.src)}">`);
      } else if (type === "product") {
        const url = String(block.productUrl || "").trim();
        if (!url) {
          continue;
        }
        const title = String(block.productName || block.label || url).trim();
        const card = await resolveLinkCard(url, title);
        chunks.push(
          `<p><a href="${escapeHtml(card.url)}">${escapeHtml(card.title)}</a></p>`
        );
      } else if (type === "topics") {
        const names = String(block.content || "")
          .split(/\s+/)
          .map((name) => name.replace(/^#/, "").trim())
          .filter(Boolean);
        if (names.length) {
          chunks.push(topicsToHtml(names));
        }
      } else if (type === "declaration") {
        const content = String(block.content || "").trim();
        if (content) {
          chunks.push(`<p><em>${escapeHtml(content)}</em></p>`);
        }
      }
    }
    if (note.topicTags?.length) {
      chunks.push(topicsToHtml(note.topicTags));
    }
    return chunks.join("") || "<p></p>";
  }

  const parts: string[] = [];
  if (note.title && source !== "answer") {
    parts.push(note.title.trim());
  }
  if (note.body) {
    parts.push(note.body.trim());
  }
  const html = markdownToHtml(parts.join("\n\n")) || "<p></p>";
  return html + topicsToHtml(note.topicTags || []);
}

export function markdownToHtml(markdown: string): string {
  const lines = String(markdown || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const output: string[] = [];
  let paragraph: string[] = [];
  let inCode = false;
  let codeLanguage = "";
  let codeLines: string[] = [];
  let listItems: string[] = [];

  const flushParagraph = () => {
    if (paragraph.length) {
      output.push(`<p>${renderInline(paragraph.join(" ").trim())}</p>`);
      paragraph = [];
    }
  };
  const flushList = () => {
    if (listItems.length) {
      output.push(`<ul>${listItems.map((item) => `<li>${renderInline(item)}</li>`).join("")}</ul>`);
      listItems = [];
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    const fence = /^\s{0,3}(```+|~~~+)\s*([\w.+-]*)\s*$/.exec(line);
    if (fence) {
      if (inCode) {
        output.push(
          `<pre><code${codeLanguage ? ` class="language-${escapeHtml(codeLanguage)}"` : ""}>${escapeHtml(
            codeLines.join("\n")
          )}</code></pre>`
        );
        inCode = false;
        codeLanguage = "";
        codeLines = [];
      } else {
        flushParagraph();
        flushList();
        inCode = true;
        codeLanguage = fence[2] || "";
      }
      continue;
    }
    if (inCode) {
      codeLines.push(rawLine);
      continue;
    }
    if (!line.trim()) {
      flushParagraph();
      flushList();
      continue;
    }
    const heading = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      flushParagraph();
      flushList();
      const level = Math.min(6, Math.max(2, heading[1].length));
      output.push(`<h${level}>${renderInline(heading[2].trim())}</h${level}>`);
      continue;
    }
    if (/^\s{0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})\s*$/.test(line)) {
      flushParagraph();
      flushList();
      output.push("<hr>");
      continue;
    }
    const bullet = /^\s*[-+*]\s+(.+)$/.exec(line);
    if (bullet) {
      flushParagraph();
      listItems.push(bullet[1]);
      continue;
    }
    const ordered = /^\s*\d+[.)]\s+(.+)$/.exec(line);
    if (ordered) {
      flushParagraph();
      listItems.push(ordered[1]);
      continue;
    }
    if (line.startsWith(">")) {
      flushParagraph();
      flushList();
      output.push(`<blockquote>${renderInline(line.replace(/^\s{0,3}>\s?/, ""))}</blockquote>`);
      continue;
    }
    paragraph.push(line.trim());
  }
  if (inCode) {
    output.push(`<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
  }
  flushParagraph();
  flushList();
  return output.join("");
}

export function plainTextLength(html: string): number {
  const text = String(html || "")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
  return text.replace(/\s+/g, "").length;
}

function topicsToHtml(topics: string[]): string {
  const links = topics
    .map((topic) => String(topic || "").trim().replace(/^#/, ""))
    .filter(Boolean)
    .map(
      (topic) =>
        `<a href="https://www.zhihu.com/search?type=topic&q=${encodeURIComponent(topic)}">#${escapeHtml(
          topic
        )}</a>`
    );
  return links.length ? `<p>${links.join(" ")}</p>` : "";
}

function renderInline(value: string): string {
  let text = escapeHtml(value);
  text = text.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, "$1");
  text = text.replace(
    /\[([^\]]+)\]\(([^)\s]+)\)/g,
    (_match, label: string, url: string) =>
      `<a href="${escapeHtml(url)}">${escapeHtml(label)}</a>`
  );
  text = text.replace(/`([^`\n]+)`/g, "<code>$1</code>");
  text = text.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/__(.+?)__/g, "<strong>$1</strong>");
  text = text.replace(/~~(.+?)~~/g, "<s>$1</s>");
  text = text.replace(/(?<![\w*])\*([^*\n]+)\*(?![\w*])/g, "<em>$1</em>");
  return text;
}

export function collectZhihuImageUrls(note: RawPublishNote): string[] {
  return (note.blocks || [])
    .filter(
      (block) =>
        String(block.type || "").toLowerCase() === "media" &&
        String(block.creativeType || "image").toLowerCase() !== "video"
    )
    .map((block) => String(block.creativeUrl || "").trim())
    .filter(Boolean);
}

export function collectZhihuProductUrls(note: RawPublishNote): string[] {
  return collectProductUrls(note);
}

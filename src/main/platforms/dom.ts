import type { RawPublishQueueItem } from "../services/api-client";
import type { TaskWindow } from "../browser/task-window";
import { downloadMaterialToTemp } from "./material";
import { PlatformHttp } from "./http";
import { buildZhihuHtml } from "./zhihu-content";
import { resolveLinkCard, resolveOutcome as resolveZhihuOutcome, uploadImageByUrl } from "./zhihu";
import {
  appendWeiboTopic,
  buildWeiboApiContent,
  collectWeiboImageUrls,
  collectWeiboVideoUrl,
  weiboTopics
} from "./weibo-content";
import { parseMblogOutcome, resolveOutcome as resolveWeiboOutcome } from "./weibo";
import { buildXiaohongshuContent } from "@shared/xiaohongshu";
import { AppError } from "@shared/errors";
import type { Session } from "electron";
import { executeJavaScriptWithTimeout } from "../browser/session-utils";

export interface DomPublishInput {
  taskWindow: TaskWindow;
  item: RawPublishQueueItem;
  session: Session;
  apiBaseUrl?: string;
  apiToken?: string;
  onProgress?: (message: string) => void;
}

export interface DomPublishResult {
  contentUrl?: string;
  platformPostId?: string;
  outcomeUnknown?: boolean;
}

const ZHIHU_TITLE_SELECTORS = [
  'textarea[placeholder="请输入标题（最多 100 个字）"]',
  'textarea[placeholder*="请输入标题"]'
];
const ZHIHU_EDITOR_SELECTORS = ['div[contenteditable="true"]', '[contenteditable="true"]'];
const WEIBO_EDITOR_SELECTORS = [
  'textarea[placeholder="有什么新鲜事想分享给大家？"]',
  'textarea[placeholder*="新鲜事"]'
];
const XHS_TITLE_SELECTORS = [
  'input[placeholder="输入标题"]',
  'input[placeholder*="标题"]',
  'input[type="text"]'
];
const XHS_EDITOR_SELECTORS = [
  '[role="textbox"][contenteditable="true"]',
  'div[contenteditable="true"]',
  '[contenteditable="true"]'
];
const XHS_FILE_SELECTORS = [
  'input[type="file"][multiple][accept*="image"]',
  'input[type="file"][accept*="image"]',
  'input[type="file"][multiple]'
];
const XHS_NOTE_MANAGER_URL = "https://creator.xiaohongshu.com/new/note-manager";

interface XhsNoteItem {
  id: string;
  hrefs: string[];
  text: string;
}

export const XHS_OPEN_SHADOW_SCRIPT = `
(() => {
  try {
    if (window.__socialhubOpenShadowPatched) return;
    const original = Element.prototype.attachShadow;
    if (typeof original !== "function") return;
    Element.prototype.attachShadow = function (option) {
      return original.call(this, Object.assign({}, option || {}, { mode: "open" }));
    };
    window.__socialhubOpenShadowPatched = true;
  } catch (error) {
    console.warn("open shadow patch failed", error);
  }
})();
`;

export async function publishWithDom(input: DomPublishInput): Promise<DomPublishResult> {
  if (input.item.platform === "zhihu") {
    return publishZhihuDom(input);
  }
  if (input.item.platform === "weibo") {
    return publishWeiboDom(input);
  }
  return publishXiaohongshuDom(input);
}

async function publishZhihuDom(input: DomPublishInput): Promise<DomPublishResult> {
  const section = (input.item.releaseSection || input.item.note.releaseSection || "article").toLowerCase();
  const isAnswer = section === "answer";
  const questionId = String(input.item.questionId || input.item.note.questionId || "").trim();
  if (isAnswer && !questionId) {
    throw new AppError("VALIDATION_FAILED", "知乎回答缺少问题 ID");
  }
  const http = new PlatformHttp(input.session, {
    Referer: "https://zhuanlan.zhihu.com/",
    Origin: "https://zhuanlan.zhihu.com",
    "x-requested-with": "fetch"
  });
  input.onProgress?.("正在准备知乎文章内容…");
  const html = await buildZhihuHtml(
    input.item,
    async (url, source) => {
      input.onProgress?.("正在上传知乎配图…");
      return uploadImageByUrl(http, url, source, input.apiBaseUrl);
    },
    async (url, title) => resolveLinkCard(http, url, title)
  );
  const title = (input.item.note.title || input.item.taskTitle || "无标题").trim().slice(0, 100);
  input.onProgress?.("正在打开知乎文章编辑器…");
  await input.taskWindow.navigate("https://zhuanlan.zhihu.com/write", "zhihu");
  const titleSelector = await input.taskWindow.waitForSelector(ZHIHU_TITLE_SELECTORS);
  await input.taskWindow.insertText(titleSelector, title);
  const editorSelector = await input.taskWindow.waitForSelector(ZHIHU_EDITOR_SELECTORS);
  await input.taskWindow.insertHtml(editorSelector, html);
  await wait(800);
  await uploadZhihuCover(input);
  if (isAnswer) {
    await selectZhihuQuestion(input, questionId);
    await wait(800);
    const editorText = await executeJavaScriptWithTimeout<string>(
      input.taskWindow.webContents,
      `(() => {
        const element = document.querySelector(${JSON.stringify(editorSelector)});
        return element ? String(element.innerText || "") : "";
      })()`,
      5_000
    );
    if (!String(editorText || "").replace(/\s+/g, "")) {
      throw new Error("知乎正文在选择投稿问题后被清空，请重试");
    }
  }

  input.onProgress?.("正在提交知乎文章…");
  let responsePayload: Record<string, unknown> | undefined;
  try {
    const response = await input.taskWindow.waitForResponse(
      (url) => url.includes("/api/v4/content/publish") || url.includes("/api/v4/answers"),
      async () => {
        const clicked = await input.taskWindow.clickButtonByText(["发布"], 20_000);
        if (!clicked) {
          throw new Error("未找到知乎文章发布按钮");
        }
        await wait(800);
        await input.taskWindow.clickButtonByText(["确认发布"], 2_000);
      },
      90_000
    );
    responsePayload =
      response.json && typeof response.json === "object"
        ? (response.json as Record<string, unknown>)
        : undefined;
  } catch (error) {
    const currentUrl = input.taskWindow.webContents.getURL();
    if (/\/(?:p|answer)\//.test(currentUrl)) {
      return resolveZhihuOutcome(
        { url: currentUrl },
        isAnswer ? "answer" : "article",
        questionId || undefined
      );
    }
    throw error;
  }
  const outcome = resolveZhihuOutcome(
    responsePayload || {},
    isAnswer ? "answer" : "article",
    questionId || undefined
  );
  if (!outcome.contentUrl) {
    const currentUrl = input.taskWindow.webContents.getURL();
    if (/\/(?:p|answer)\//.test(currentUrl)) {
      return resolveZhihuOutcome(
        { url: currentUrl },
        isAnswer ? "answer" : "article",
        questionId || undefined
      );
    }
    throw new AppError(
      "WRITE_BACK_FAILED",
      "知乎发布已提交，但未获取到文章链接，请到创作中心核对"
    );
  }
  return outcome;
}

async function selectZhihuQuestion(input: DomPublishInput, questionId: string): Promise<void> {
  const questionTitle = String(input.item.note.questionTitle || "").trim();
  if (!questionTitle && !questionId) {
    throw new AppError("VALIDATION_FAILED", "知乎回答缺少问题信息");
  }
  input.onProgress?.("正在选择知乎投稿问题…");
  await openZhihuQuestionPicker(input.taskWindow);
  const searchSelector = await input.taskWindow
    .waitForSelector(
      [
        'input[placeholder*="搜索问题"]',
        'input[placeholder*="搜索"]',
        'input[placeholder*="问题"]',
        'input[type="search"]'
      ],
      { timeoutMs: 8_000 }
    )
    .catch(() => undefined);
  const keywords = uniqueKeywords(questionTitle);
  if (!keywords.length && questionId) {
    keywords.push(questionId);
  }
  for (const keyword of keywords) {
    if (searchSelector) {
      await input.taskWindow.insertText(searchSelector, keyword);
      await wait(800);
      const searched = await submitZhihuQuestionSearch(input.taskWindow);
      if (!searched) {
        await input.taskWindow.pressEnter();
      }
      await wait(1_200);
    }
    if (await clickZhihuQuestionOption(input.taskWindow, keyword)) {
      if (await waitZhihuQuestionSelected(input.taskWindow)) {
        await input.taskWindow.clickButtonByText(["确定", "完成"], 3_000);
        return;
      }
    }
    await input.taskWindow.clickButtonByText(["我知道了", "知道了"], 800);
  }
  throw new AppError(
    "VALIDATION_FAILED",
    `未在“投稿至问题”列表中找到问题：${questionTitle || questionId}`
  );
}

async function submitZhihuQuestionSearch(taskWindow: TaskWindow): Promise<boolean> {
  const clicked = await executeJavaScriptWithTimeout<boolean>(
    taskWindow.webContents,
    `
(() => {
  const normalize = (value) => String(value || "").replace(/\\s+/g, "").trim();
  const visible = (element) => {
    if (!element) return false;
    const rect = element.getBoundingClientRect();
    const style = window.getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
  };
  const roots = [];
  const visit = (root) => {
    roots.push(root);
    if (!root.querySelectorAll) return;
    for (const element of root.querySelectorAll("*")) {
      if (element.shadowRoot) visit(element.shadowRoot);
    }
  };
  visit(document);
  const inputs = roots.flatMap((root) =>
    Array.from(root.querySelectorAll?.("input, textarea, [role='searchbox']") || [])
  );
  const input = inputs.find((element) => {
    if (!visible(element)) return false;
    const placeholder = normalize(element.getAttribute("placeholder"));
    const type = String(element.getAttribute("type") || "").toLowerCase();
    return type === "search" || placeholder.includes("搜索") || placeholder.includes("问题");
  });
  if (!input) return false;
  const clickSearchButton = (root) => {
    const candidates = Array.from(root.querySelectorAll?.('button,[role="button"],span,div') || []);
    for (const element of candidates) {
      if (!visible(element)) continue;
      if (element.disabled || element.getAttribute("aria-disabled") === "true") continue;
      if (normalize(element.innerText || element.textContent) !== "搜索") continue;
      element.click();
      return true;
    }
    return false;
  };
  let container = input.parentElement;
  for (let depth = 0; depth < 6 && container; depth += 1, container = container.parentElement) {
    if (clickSearchButton(container)) return true;
  }
  return clickSearchButton(document);
})()
`,
    5_000
  );
  return Boolean(clicked);
}

async function openZhihuQuestionPicker(taskWindow: TaskWindow): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await taskWindow.clickButtonByText(["我知道了", "知道了"], 800);
    const alreadyOpen = await executeJavaScriptWithTimeout<boolean>(
      taskWindow.webContents,
      `Boolean(document.querySelector('input[placeholder*="搜索问题"], input[placeholder*="搜索"], input[placeholder*="问题"]'))`,
      3_000
    );
    if (alreadyOpen) {
      return;
    }
    const opened = await executeJavaScriptWithTimeout<boolean>(
      taskWindow.webContents,
      `
(() => {
  const normalize = (value) => String(value || "").replace(/\\s+/g, "").trim();
  const visible = (element) => {
    if (!element) return false;
    const rect = element.getBoundingClientRect();
    const style = window.getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
  };
  const labels = Array.from(document.querySelectorAll("span,div,label,p"))
    .filter((element) => visible(element) && normalize(element.innerText || element.textContent) === "投稿至问题");
  for (const label of labels) {
    let row = label;
    for (let depth = 0; depth < 5 && row; depth += 1, row = row.parentElement) {
      const control = row.querySelector('[role="combobox"], input, .Select, .ant-select');
      if (control && visible(control)) {
        control.click();
        return true;
      }
    }
    label.click();
    return true;
  }
  return false;
})()
`,
      5_000
    );
    if (opened) {
      await wait(1_000);
      await taskWindow.clickButtonByText(["我知道了", "知道了"], 800);
      const searchInput = await executeJavaScriptWithTimeout<boolean>(
        taskWindow.webContents,
        `Boolean(document.querySelector('input[placeholder*="搜索问题"], input[placeholder*="搜索"], input[placeholder*="问题"]'))`,
        3_000
      );
      if (searchInput) {
        return;
      }
    }
  }
  throw new AppError("VALIDATION_FAILED", "无法打开知乎“投稿至问题”选择框");
}

async function clickZhihuQuestionOption(
  taskWindow: TaskWindow,
  keyword: string
): Promise<boolean> {
  const result = await executeJavaScriptWithTimeout<boolean>(
    taskWindow.webContents,
    `
(() => {
  const normalize = (value) => String(value || "")
    .replace(/\\s+/g, "")
    .replace(/[？?！!。.,，:：]+/g, "");
  const expected = normalize(${JSON.stringify(keyword)});
  if (!expected) return false;
  const visible = (element) => {
    if (!element) return false;
    const rect = element.getBoundingClientRect();
    const style = window.getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
  };
  const candidates = Array.from(document.querySelectorAll('button,[role="button"],span,a,div'))
    .filter((element) => visible(element) && normalize(element.innerText || element.textContent) === "选择");
  for (const button of candidates) {
    if (button.disabled || button.getAttribute("aria-disabled") === "true") continue;
    let row = button;
    for (let depth = 0; depth < 8 && row; depth += 1, row = row.parentElement) {
      if (normalize(row.innerText || row.textContent).includes(expected)) {
        button.click();
        return true;
      }
    }
  }
  return false;
})()
`,
    5_000
  );
  return Boolean(result);
}

async function waitZhihuQuestionSelected(taskWindow: TaskWindow): Promise<boolean> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const selected = await executeJavaScriptWithTimeout<boolean>(
      taskWindow.webContents,
      `
(() => {
  const text = String(document.body ? document.body.innerText : "");
  const match = /已选择\\s*(\\d+)\\s*个/.exec(text);
  return Boolean(match && Number(match[1]) > 0);
})()
`,
      3_000
    );
    if (selected) {
      return true;
    }
    await wait(300);
  }
  return false;
}

function uniqueKeywords(title: string): string[] {
  const values = [title.trim(), title.trim().replace(/[？?！!。.!]+$/g, "")];
  return [...new Set(values.filter(Boolean))];
}

async function uploadZhihuCover(input: DomPublishInput): Promise<void> {
  const materials = input.item.note.coverMaterials || [];
  const selected =
    materials.find(
      (item) => String(item.creativeId || "") === String(input.item.note.coverCreativeId || "")
    ) ||
    materials.find((item) => String(item.creativeType || "image").toLowerCase() !== "video");
  const url = selected ? String(selected.creativeUrl || "").trim() : "";
  if (!url) {
    return;
  }
  try {
    input.onProgress?.("正在上传知乎封面…");
    const file = await downloadMaterialToTemp(input.session, url, 1, {
      apiBaseUrl: input.apiBaseUrl,
      apiToken: input.apiToken,
      fallbackName: "cover.jpg"
    });
    const uploaded = await input.taskWindow.setFileInputFiles(
      ['input.UploadPicture-input[type="file"]', 'input[type="file"]'],
      [file]
    );
    if (uploaded) {
      await wait(2_000);
    }
  } catch {
    // 封面上传失败不阻断正文发布，知乎允许无封面文章。
  }
}

async function publishWeiboDom(input: DomPublishInput): Promise<DomPublishResult> {
  input.onProgress?.("正在打开微博发布页…");
  await input.taskWindow.navigate("https://weibo.com/", "weibo");
  const editorSelector = await input.taskWindow.waitForSelector(WEIBO_EDITOR_SELECTORS, {
    timeoutMs: 45_000
  });
  const content = appendWeiboTopic(buildWeiboApiContent(input.item), weiboTopics(input.item));
  await input.taskWindow.insertText(editorSelector, content);
  const files: string[] = [];
  const noteType = String(input.item.noteType || input.item.note.noteType || "image_text").toLowerCase();
  if (noteType === "video") {
    const videoUrl = collectWeiboVideoUrl(input.item.note);
    if (!videoUrl) {
      throw new AppError("VALIDATION_FAILED", "微博视频任务缺少视频素材");
    }
    input.onProgress?.("正在下载微博视频素材…");
    files.push(
      await downloadMaterialToTemp(input.session, videoUrl, 1, {
        apiBaseUrl: input.apiBaseUrl,
        apiToken: input.apiToken,
        fallbackName: "video.mp4"
      })
    );
  } else {
    const images = collectWeiboImageUrls(input.item.note);
    for (let index = 0; index < images.length; index += 1) {
      input.onProgress?.(`正在下载微博配图 ${index + 1}/${images.length}…`);
      files.push(
        await downloadMaterialToTemp(input.session, images[index], index + 1, {
          apiBaseUrl: input.apiBaseUrl,
          apiToken: input.apiToken,
          fallbackName: `image-${index + 1}.jpg`
        })
      );
    }
  }
  if (files.length) {
    const uploaded = await input.taskWindow.setFileInputFiles(['input[type="file"]'], files);
    if (!uploaded) {
      throw new Error("未找到微博文件上传控件");
    }
    await wait(noteType === "video" ? 5_000 : 2_000);
  }
  input.onProgress?.("正在提交微博动态…");
  let payload: Record<string, unknown> | undefined;
  try {
    const response = await input.taskWindow.waitForResponse(
      (url) => url.includes("/ajax/statuses/update") || url.includes("/ajax/statuses/longtext"),
      async () => {
        const clicked = await input.taskWindow.clickButtonByText(["发送", "发布"], 20_000);
        if (!clicked) {
          throw new Error("未找到微博发送按钮");
        }
      },
      90_000
    );
    payload =
      response.json && typeof response.json === "object"
        ? (response.json as Record<string, unknown>)
        : undefined;
  } catch (error) {
    const currentUrl = input.taskWindow.webContents.getURL();
    if (/weibo\.com\/\d+\/[A-Za-z0-9]+/.test(currentUrl)) {
      return { contentUrl: currentUrl.split("?")[0] };
    }
    throw error;
  }
  const http = new PlatformHttp(input.session);
  const uid = await readWeiboUid(input.taskWindow);
  const currentUrl = input.taskWindow.webContents.getURL();
  if (payload) {
    try {
      return await resolveWeiboOutcome(http, payload, uid);
    } catch {
      const direct = parseMblogOutcome(payload, uid);
      if (direct.contentUrl || direct.platformPostId) {
        return direct;
      }
    }
  }
  if (/weibo\.com\/\d+\/[A-Za-z0-9]+/.test(currentUrl)) {
    return { contentUrl: currentUrl.split("?")[0] };
  }
  throw new AppError("WRITE_BACK_FAILED", "微博发布已提交，但未捕获到发布结果");
}

async function readWeiboUid(taskWindow: TaskWindow): Promise<string> {
  const value = await executeJavaScriptWithTimeout<unknown>(
    taskWindow.webContents,
    `(() => {
      const user = window.$CONFIG && window.$CONFIG.user;
      return user && user.id != null ? String(user.id) : "";
    })()`,
    5_000
  );
  return String(value || "").trim();
}

async function publishXiaohongshuDom(input: DomPublishInput): Promise<DomPublishResult> {
  const content = buildXiaohongshuContent(input.item.note, input.item.taskTitle);
  const baselineIds = await readXhsBaselineIds(input.taskWindow);
  input.onProgress?.("正在打开小红书发布页…");
  await input.taskWindow.installInitScript(XHS_OPEN_SHADOW_SCRIPT);
  await input.taskWindow.navigate("https://creator.xiaohongshu.com/publish/publish?from=menu", "xiaohongshu");
  await wait(1_500);
  if (input.taskWindow.webContents.getURL().toLowerCase().includes("/login")) {
    throw new AppError("PLATFORM_AUTH_REQUIRED", "小红书登录态已失效，请重新授权账号");
  }
  input.onProgress?.("正在选择“上传图文”…");
  await input.taskWindow.clickButtonByText(["上传图文"], 2_000);
  await input.taskWindow.waitForSelector(XHS_FILE_SELECTORS, { attached: true, timeoutMs: 20_000 });
  const files: string[] = [];
  for (let index = 0; index < content.imageUrls.length; index += 1) {
    input.onProgress?.(`正在下载小红书配图 ${index + 1}/${content.imageUrls.length}…`);
    files.push(
      await downloadMaterialToTemp(input.session, content.imageUrls[index], index + 1, {
        apiBaseUrl: input.apiBaseUrl,
        apiToken: input.apiToken,
        fallbackName: `image-${index + 1}.jpg`
      })
    );
  }
  input.onProgress?.(`正在上传 ${files.length} 张小红书配图…`);
  const uploaded = await input.taskWindow.setFileInputFiles(XHS_FILE_SELECTORS, files);
  if (!uploaded) {
    throw new Error("未找到小红书图片上传控件");
  }
  await wait(4_000);
  const titleSelector = await input.taskWindow.waitForSelector(XHS_TITLE_SELECTORS, {
    timeoutMs: 30_000
  });
  await input.taskWindow.insertText(titleSelector, content.title);
  const editorSelector = await input.taskWindow.waitForSelector(XHS_EDITOR_SELECTORS, {
    timeoutMs: 30_000
  });
  await input.taskWindow.insertText(editorSelector, content.body);
  await wait(1_000);

  input.onProgress?.("正在点击小红书发布按钮…");
  let submitStarted = false;
  try {
    const response = await input.taskWindow.waitForResponse(
      (url) =>
        url.includes("xiaohongshu.com") &&
        url.includes("/note") &&
        (url.includes("/api/sns/") || url.includes("/web_api/") || url.includes("/publish/")),
      async () => {
        const clicked = await input.taskWindow.clickButtonByText(["发布"], 120_000);
        if (!clicked) {
          throw new Error("未找到小红书发布按钮");
        }
        submitStarted = true;
      },
      90_000
    );
    const payload = response.json && typeof response.json === "object" ? response.json : undefined;
    return await finalizeXhsOutcome(input, content, baselineIds, payload);
  } catch (error) {
    if (!submitStarted) {
      throw error;
    }
    try {
      return await finalizeXhsOutcome(input, content, baselineIds);
    } catch {
      throw new AppError("PUBLISH_OUTCOME_UNKNOWN", "小红书可能已发布，请人工确认", {
        retryable: false,
        cause: error
      });
    }
  }
}

async function finalizeXhsOutcome(
  input: DomPublishInput,
  content: ReturnType<typeof buildXiaohongshuContent>,
  baselineIds: Set<string> | null,
  payload?: unknown
): Promise<DomPublishResult> {
  const fromPayload = extractXhsOutcome(payload);
  let noteId = fromPayload.noteId;
  let contentUrl = fromPayload.contentUrl;
  try {
    const pageOutcome = xhsPageOutcome(input.taskWindow.webContents.getURL());
    noteId = noteId || pageOutcome.platformPostId;
    contentUrl = contentUrl || pageOutcome.contentUrl;
  } catch {
    // 仍停留在发布页时不能从页面地址确认结果。
  }
  if (!noteId) {
    const recovered = await recoverXhsNote(input, content, baselineIds);
    noteId = recovered?.id;
    contentUrl = contentUrl || recovered?.contentUrl;
  }
  if (noteId && !contentUrl) {
    contentUrl = await findXhsShareUrl(input.taskWindow, noteId);
  }
  if (noteId) {
    return {
      platformPostId: noteId,
      ...(contentUrl ? { contentUrl } : {})
    };
  }
  if (contentUrl) {
    const match = /\/(?:explore|discovery\/item)\/([0-9a-zA-Z]+)/.exec(contentUrl);
    return {
      platformPostId: match?.[1],
      contentUrl
    };
  }
  throw new AppError("PUBLISH_OUTCOME_UNKNOWN", "小红书可能已发布，请人工确认", {
    retryable: false
  });
}

async function readXhsBaselineIds(taskWindow: TaskWindow): Promise<Set<string> | null> {
  try {
    await taskWindow.navigate(XHS_NOTE_MANAGER_URL, "xiaohongshu");
    await wait(1_500);
    return new Set((await readXhsNoteManagerItems(taskWindow)).map((item) => item.id));
  } catch {
    return null;
  }
}

async function recoverXhsNote(
  input: DomPublishInput,
  content: ReturnType<typeof buildXiaohongshuContent>,
  baselineIds: Set<string> | null
): Promise<{ id: string; contentUrl?: string } | undefined> {
  if (!baselineIds) {
    input.onProgress?.("小红书笔记基线不可用，跳过发布结果回查");
    return undefined;
  }
  input.onProgress?.("未捕获小红书笔记 ID，正在回查笔记管理页…");
  try {
    await input.taskWindow.navigate(XHS_NOTE_MANAGER_URL, "xiaohongshu");
  } catch {
    return undefined;
  }
  const titleFingerprint = compactMatchText(content.title);
  const bodyFingerprint = compactMatchText(content.body.split("\n\n")[0] || "").slice(0, 30);
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const items = await readXhsNoteManagerItems(input.taskWindow);
    const matched = items.find((item) => {
      if (!item.id || baselineIds.has(item.id)) {
        return false;
      }
      const text = compactMatchText(item.text);
      return (
        (titleFingerprint && text.includes(titleFingerprint)) ||
        (bodyFingerprint && text.includes(bodyFingerprint))
      );
    });
    if (matched) {
      return { id: matched.id, contentUrl: pickXhsShareUrl(matched.hrefs) };
    }
    await wait(2_000);
  }
  return undefined;
}

async function findXhsShareUrl(
  taskWindow: TaskWindow,
  noteId: string
): Promise<string | undefined> {
  try {
    if (!taskWindow.webContents.getURL().startsWith(XHS_NOTE_MANAGER_URL)) {
      await taskWindow.navigate(XHS_NOTE_MANAGER_URL, "xiaohongshu");
      await wait(1_500);
    }
  } catch {
    return undefined;
  }
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const items = await readXhsNoteManagerItems(taskWindow);
    const matched = items.find((item) => item.id === noteId);
    const shareUrl = matched ? pickXhsShareUrl(matched.hrefs) : undefined;
    if (shareUrl) {
      return shareUrl;
    }
    await wait(1_000);
  }
  return undefined;
}

async function readXhsNoteManagerItems(taskWindow: TaskWindow): Promise<XhsNoteItem[]> {
  const result = await executeJavaScriptWithTimeout<XhsNoteItem[]>(
    taskWindow.webContents,
    `
(() => {
  const results = new Map();
  const roots = [];
  const visit = (root) => {
    roots.push(root);
    if (!root.querySelectorAll) return;
    for (const element of root.querySelectorAll("*")) {
      if (element.shadowRoot) visit(element.shadowRoot);
    }
  };
  visit(document);
  const idFromHref = (value) => {
    try {
      const url = new URL(value, document.baseURI);
      if (!url.hostname.endsWith("xiaohongshu.com")) return "";
      const matched = url.pathname.match(/\/(?:explore|note-manager|discovery\\/item|notes?)\/([0-9a-zA-Z]+)\\/?$/);
      return matched ? matched[1] : "";
    } catch {
      return "";
    }
  };
  const take = (noteId, href, element) => {
    if (!noteId) return;
    let container = element;
    let best = element;
    for (let level = 0; level < 6 && container.parentElement; level += 1) {
      container = container.parentElement;
      const currentText = String(container.innerText || "").trim();
      if (currentText.length > 600) break;
      if (currentText) best = container;
    }
    const text = String(best.innerText || element.innerText || element.textContent || "")
      .trim()
      .slice(0, 500);
    const current = results.get(noteId) || { id: noteId, hrefs: [], text: "" };
    if (href && !current.hrefs.includes(href)) current.hrefs.push(href);
    if (text.length > current.text.length) current.text = text;
    results.set(noteId, current);
  };
  for (const root of roots) {
    for (const anchor of root.querySelectorAll("a[href]")) {
      take(idFromHref(anchor.href || ""), anchor.href || "", anchor);
    }
    for (const element of root.querySelectorAll("[data-note-id],[data-id]")) {
      const noteId = String(element.getAttribute("data-note-id") || element.getAttribute("data-id") || "").trim();
      if (/^[0-9a-zA-Z]{8,}$/.test(noteId)) take(noteId, "", element);
    }
  }
  return Array.from(results.values());
})()
`,
    8_000
  );
  return Array.isArray(result) ? result.filter((item) => item && item.id) : [];
}

function pickXhsShareUrl(hrefs: string[]): string | undefined {
  const candidates = hrefs
    .map((href) => {
      try {
        return new URL(href).toString();
      } catch {
        return "";
      }
    })
    .filter((url) => /xiaohongshu\.com/.test(url) && /\/(?:explore|discovery\/item)\//.test(url));
  return candidates.find((url) => /[?&]xsec_token=/.test(url));
}

function compactMatchText(value: string): string {
  return String(value || "")
    .replace(/\s+/g, "")
    .replace(/[？?！!。.,，:：]+/g, "");
}

function xhsPageOutcome(url: string): DomPublishResult {
  try {
    const parsed = new URL(url);
    const match = /\/(?:explore|discovery\/item)\/([0-9a-zA-Z]+)/.exec(parsed.pathname);
    if (!match || !parsed.hostname.endsWith("xiaohongshu.com")) {
      throw new Error("页面未跳转到小红书笔记详情");
    }
    return {
      platformPostId: match[1],
      contentUrl: parsed.toString()
    };
  } catch {
    throw new Error("页面未跳转到小红书笔记详情");
  }
}

function extractXhsOutcome(payload: unknown): {
  noteId?: string;
  contentUrl?: string;
} {
  let noteId: string | undefined;
  let contentUrl: string | undefined;
  let xsecToken: string | undefined;
  let xsecSource: string | undefined;
  const walk = (value: unknown, depth = 0) => {
    if (depth > 30 || value === null || value === undefined) {
      return;
    }
    if (typeof value === "string") {
      const noteMatch = /\/(?:explore|discovery\/item)\/([0-9a-zA-Z]+)/.exec(value);
      if (noteMatch && value.startsWith("http")) {
        noteId = noteId || noteMatch[1];
        contentUrl = contentUrl || value;
      }
      const tokenMatch = /[?&]xsec_token=([^&]+)/.exec(value);
      if (tokenMatch) {
        xsecToken = xsecToken || decodeURIComponent(tokenMatch[1]);
      }
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        walk(item, depth + 1);
      }
      return;
    }
    if (typeof value === "object") {
      for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
        if (!noteId && ["note_id", "noteId", "note_id_str", "id"].includes(key)) {
          const candidate = String(child || "").trim();
          if (/^[0-9a-zA-Z]{10,40}$/.test(candidate)) {
            noteId = candidate;
          }
        }
        if (!xsecToken && key === "xsec_token") {
          xsecToken = String(child || "").trim() || undefined;
        }
        if (!xsecSource && (key === "xsec_source" || key === "xsecSource")) {
          xsecSource = String(child || "").trim() || undefined;
        }
        walk(child, depth + 1);
      }
    }
  };
  walk(payload);
  if (noteId && xsecToken) {
    contentUrl = mergeXhsAccessParams(contentUrl, noteId, xsecToken, xsecSource);
  }
  return { noteId, contentUrl };
}

function mergeXhsAccessParams(
  rawUrl: string | undefined,
  noteId: string,
  xsecToken: string,
  xsecSource?: string
): string {
  const source = xsecSource || "pc_creatormng";
  if (!rawUrl) {
    return `https://www.xiaohongshu.com/explore/${noteId}?xsec_token=${encodeURIComponent(
      xsecToken
    )}&xsec_source=${encodeURIComponent(source)}`;
  }
  try {
    const url = new URL(rawUrl);
    if (!/[?&]xsec_token=/.test(url.search)) {
      url.searchParams.set("xsec_token", xsecToken);
    }
    if (!url.searchParams.has("xsec_source")) {
      url.searchParams.set("xsec_source", source);
    }
    return url.toString();
  } catch {
    return rawUrl;
  }
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

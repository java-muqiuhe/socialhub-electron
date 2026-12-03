import type { RawPublishQueueItem } from "../services/api-client";
import type { NetworkResponse, TaskWindow } from "../browser/task-window";
import { downloadMaterialToTemp } from "./material";
import { selectPlatformDeclaration } from "./declaration";
import { PlatformHttp } from "./http";
import { buildZhihuHtml, plainTextLength } from "./zhihu-content";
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
  'input[type="file"][multiple]',
  'input[type="file"]'
];
const XHS_NOTE_MANAGER_URL = "https://creator.xiaohongshu.com/new/note-manager";

interface XhsPostedNote {
  id: string;
  title: string;
  xsecToken?: string;
  xsecSource?: string;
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
  const expectedLength = plainTextLength(html);
  if (isAnswer) {
    input.onProgress?.("正在打开知乎问题页…");
    await input.taskWindow.navigate(
      `https://www.zhihu.com/question/${encodeURIComponent(questionId)}`,
      "zhihu"
    );
    const editorSelector = await openZhihuAnswerEditor(input.taskWindow);
    await input.taskWindow.insertHtml(editorSelector, html);
    await assertZhihuEditorContent(input.taskWindow, editorSelector, expectedLength, "写入回答后", html);
    await selectPlatformDeclaration(
      input.taskWindow,
      "zhihu",
      input.item.note.declare,
      input.onProgress
    );
    return submitZhihu(input, {
      isAnswer: true,
      questionId,
      publishButtons: ["发布回答"],
      confirmButtons: ["确认发布", "确定", "发布"]
    });
  }

  const title = (input.item.note.title || input.item.taskTitle || "无标题").trim().slice(0, 100);
  input.onProgress?.("正在打开知乎文章编辑器…");
  await input.taskWindow.navigate("https://zhuanlan.zhihu.com/write", "zhihu");
  await input.taskWindow.humanizePage();
  const titleSelector = await input.taskWindow.waitForSelector(ZHIHU_TITLE_SELECTORS);
  await input.taskWindow.humanTypeText(titleSelector, title);
  const editorSelector = await input.taskWindow.waitForSelector(ZHIHU_EDITOR_SELECTORS);
  await input.taskWindow.insertHtml(editorSelector, html);
  await assertZhihuEditorContent(input.taskWindow, editorSelector, expectedLength, "写入正文后", html);
  await uploadZhihuCover(input);
  await assertZhihuEditorContent(input.taskWindow, editorSelector, expectedLength, "上传封面后", html);
  await selectPlatformDeclaration(
    input.taskWindow,
    "zhihu",
    input.item.note.declare,
    input.onProgress
  );
  return submitZhihu(input, {
    isAnswer: false,
    questionId,
    publishButtons: ["发布"],
    confirmButtons: ["确认发布"]
  });
}

async function openZhihuAnswerEditor(taskWindow: TaskWindow): Promise<string> {
  const editorSelectors = ['div.public-DraftEditor-content[contenteditable="true"]'];
  const alreadyOpen = await executeJavaScriptWithTimeout<boolean>(
    taskWindow.webContents,
    `
(() => {
  const visible = (element) => {
    if (!element) return false;
    const rect = element.getBoundingClientRect();
    const style = window.getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
  };
  const editorReady = Array.from(
    document.querySelectorAll('div.public-DraftEditor-content[contenteditable="true"]')
  ).some(visible);
  const publishReady = Array.from(document.querySelectorAll("button")).some(
    (element) =>
      visible(element) &&
      String(element.innerText || element.textContent || "")
        .replace(/[\\u200b-\\u200d\\ufeff]/g, "")
        .replace(/\\s+/g, "") === "发布回答"
  );
  return editorReady && publishReady;
})()
`,
    3_000
  );
  if (!alreadyOpen) {
    const clicked = await taskWindow.humanClickButtonByText(["写回答", "编辑回答", "继续回答"], 10_000);
    if (!clicked) {
      const fallback = await executeJavaScriptWithTimeout<boolean>(
        taskWindow.webContents,
        `
(() => {
  const button = document.querySelector("button.WriteAnswerButton");
  if (!button) return false;
  button.click();
  return true;
})()
`,
        3_000
      );
      if (!fallback) {
        throw new AppError("VALIDATION_FAILED", "未找到知乎“写回答”按钮");
      }
    }
    await wait(1_000);
  }
  return taskWindow.waitForSelector(editorSelectors, { timeoutMs: 20_000 });
}

async function assertZhihuEditorContent(
  taskWindow: TaskWindow,
  editorSelector: string,
  expectedLength: number,
  stage: string,
  html?: string
): Promise<void> {
  if (await waitZhihuEditorContent(taskWindow, editorSelector, expectedLength)) {
    return;
  }
  if (html) {
    // 知乎编辑器使用 Draft.js，DOM 写入可能只显示在页面上但未进入编辑器状态，重新走可信粘贴。
    await taskWindow.insertHtml(editorSelector, html);
    if (await waitZhihuEditorContent(taskWindow, editorSelector, expectedLength)) {
      return;
    }
  }
  const state = await readZhihuEditorState(taskWindow, editorSelector);
  throw new AppError(
    "VALIDATION_FAILED",
    `知乎正文在${stage}未被编辑器识别（字数：${state.wordCount}，可见文本：${state.preview || "空"}），请重试`
  );
}

async function waitZhihuEditorContent(
  taskWindow: TaskWindow,
  editorSelector: string,
  expectedLength: number
): Promise<boolean> {
  const required = Math.min(Math.max(expectedLength, 1), 20);
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const state = await readZhihuEditorState(taskWindow, editorSelector);
    if (state.textLength >= required && state.wordCount >= required) {
      return true;
    }
    await wait(300);
  }
  return false;
}

async function readZhihuEditorState(
  taskWindow: TaskWindow,
  editorSelector: string
): Promise<{ textLength: number; wordCount: number; preview: string }> {
  const state = await executeJavaScriptWithTimeout<{
    textLength?: number;
    wordCount?: number;
    preview?: string;
  }>(
    taskWindow.webContents,
    `
(() => {
  const element = document.querySelector(${JSON.stringify(editorSelector)});
  const text = element ? String(element.innerText || "") : "";
  const bodyText = String(document.body ? document.body.innerText : "");
  const match = /字数[：:]\\s*(\\d+)/.exec(bodyText);
  return {
    textLength: text.replace(/\\s+/g, "").length,
    wordCount: match ? Number(match[1]) : 0,
    preview: text.trim().slice(0, 40)
  };
})()
`,
    5_000
  );
  return {
    textLength: Number(state?.textLength) || 0,
    wordCount: Number(state?.wordCount) || 0,
    preview: String(state?.preview || "")
  };
}

async function submitZhihu(
  input: DomPublishInput,
  options: {
    isAnswer: boolean;
    questionId: string;
    publishButtons: string[];
    confirmButtons: string[];
  }
): Promise<DomPublishResult> {
  const { isAnswer, questionId } = options;
  input.onProgress?.(isAnswer ? "正在提交知乎回答…" : "正在提交知乎文章…");
  let responsePayload: Record<string, unknown> | undefined;
  try {
    const response = await input.taskWindow.waitForResponse(
      (url) => url.includes("/api/v4/content/publish") || url.includes("/api/v4/answers"),
      async () => {
        const clicked = await input.taskWindow.humanClickButtonByText(options.publishButtons, 30_000);
        if (!clicked) {
          throw new Error(isAnswer ? "未找到知乎回答发布按钮" : "未找到知乎文章发布按钮");
        }
        await wait(800);
        if (options.confirmButtons.length) {
          await input.taskWindow.humanClickButtonByText(options.confirmButtons, 2_000);
        }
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
      isAnswer
        ? "知乎回答已提交，但未获取到回答链接，请到创作中心核对"
        : "知乎发布已提交，但未获取到文章链接，请到创作中心核对"
    );
  }
  return outcome;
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
  // 微博首页先渲染骨架，React 完成水合后可能覆盖过早写入的输入值。
  await wait(1_200);
  await input.taskWindow.humanizePage();
  const content = appendWeiboTopic(buildWeiboApiContent(input.item), weiboTopics(input.item));
  await input.taskWindow.humanTypeText(editorSelector, content);
  await wait(800);
  if (!(await input.taskWindow.readEditableText(editorSelector)).trim()) {
    await input.taskWindow.insertText(editorSelector, content);
  }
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
    const uploaded = await input.taskWindow.setFileInputFiles(
      ['input[type="file"]'],
      files,
      20_000
    );
    if (!uploaded) {
      throw new Error("未找到微博文件上传控件");
    }
    await wait(noteType === "video" ? 8_000 : 5_000);
    if (!(await input.taskWindow.readEditableText(editorSelector)).trim()) {
      input.onProgress?.("微博正文被页面清空，正在重新写入…");
      await input.taskWindow.insertText(editorSelector, content);
      await wait(800);
    }
  }
  if (!(await input.taskWindow.readEditableText(editorSelector)).trim()) {
    throw new AppError("VALIDATION_FAILED", "微博正文未写入编辑器，请重试");
  }
  await selectPlatformDeclaration(
    input.taskWindow,
    "weibo",
    input.item.note.declare,
    input.onProgress
  );
  input.onProgress?.("正在提交微博动态…");
  let payload: Record<string, unknown> | undefined;
  try {
    const response = await input.taskWindow.waitForResponse(
      (url) => url.includes("/ajax/statuses/update") || url.includes("/ajax/statuses/longtext"),
      async () => {
        const clicked = await input.taskWindow.humanClickButtonByText(
          ["发送", "发布"],
          noteType === "video" ? 90_000 : 60_000
        );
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
  await input.taskWindow.humanizePage();
  if (input.taskWindow.webContents.getURL().toLowerCase().includes("/login")) {
    throw new AppError("PLATFORM_AUTH_REQUIRED", "小红书登录态已失效，请重新授权账号");
  }
  input.onProgress?.("正在选择“上传图文”…");
  let clicked = await input.taskWindow.humanClickButtonByText(["上传图文"], 2_000);
  if (!clicked) {
    clicked = await input.taskWindow.clickButtonByText(["上传图文"], 8_000);
  }
  if (!clicked) {
    throw new AppError("VALIDATION_FAILED", "未找到小红书“上传图文”入口");
  }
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
  await input.taskWindow.humanTypeText(titleSelector, content.title);
  const editorSelector = await input.taskWindow.waitForSelector(XHS_EDITOR_SELECTORS, {
    timeoutMs: 30_000
  });
  await input.taskWindow.humanTypeText(editorSelector, content.bodyText);
  if (content.topics.length) {
    await input.taskWindow.focusEditableAtEnd(editorSelector);
    await input.taskWindow.insertTextAtCursor("\n\n");
    for (let index = 0; index < content.topics.length; index += 1) {
      input.onProgress?.(
        `正在添加小红书话题 ${index + 1}/${content.topics.length}：#${content.topics[index]}…`
      );
      await addXhsTopic(input.taskWindow, editorSelector, content.topics[index]);
    }
  }
  await wait(1_000);
  await selectPlatformDeclaration(
    input.taskWindow,
    "xiaohongshu",
    input.item.note.declare,
    input.onProgress
  );

  input.onProgress?.("正在点击小红书发布按钮…");
  let submitStarted = false;
  let response: NetworkResponse;
  try {
    response = await input.taskWindow.waitForResponse(
      (url) =>
        url.includes("xiaohongshu.com") &&
        url.includes("/note") &&
        (url.includes("/api/sns/") || url.includes("/web_api/") || url.includes("/publish/")),
      async () => {
        const clicked = await input.taskWindow.humanClickButtonByText(["发布"], 120_000);
        if (!clicked) {
          throw new Error("未找到小红书发布按钮");
        }
        submitStarted = true;
      },
      90_000
    );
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
  const payload = response.json && typeof response.json === "object" ? response.json : undefined;
  return await finalizeXhsOutcome(input, content, baselineIds, payload);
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
    return new Set((await readXhsPostedNotes(taskWindow)).map((item) => item.id));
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
  const titleFingerprint = compactMatchText(content.title);
  const deadline = Date.now() + 75_000;
  while (Date.now() < deadline) {
    let notes: XhsPostedNote[] = [];
    try {
      notes = await readXhsPostedNotes(input.taskWindow);
    } catch {
      // 页面刷新期间接口偶尔不可用，继续下一轮。
    }
    const matched = notes.find(
      (item) =>
        !baselineIds.has(item.id) &&
        (!titleFingerprint || compactMatchText(item.title).includes(titleFingerprint))
    );
    if (matched) {
      return {
        id: matched.id,
        contentUrl: xhsNoteUrl(matched.id, matched.xsecToken, matched.xsecSource)
      };
    }
    await wait(2_000);
  }
  return undefined;
}

async function findXhsShareUrl(
  taskWindow: TaskWindow,
  noteId: string
): Promise<string | undefined> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    let matched: XhsPostedNote | undefined;
    try {
      matched = (await readXhsPostedNotes(taskWindow)).find((item) => item.id === noteId);
    } catch {
      matched = undefined;
    }
    const shareUrl = matched
      ? xhsNoteUrl(matched.id, matched.xsecToken, matched.xsecSource)
      : undefined;
    if (shareUrl) {
      return shareUrl;
    }
    await wait(1_000);
  }
  return undefined;
}

async function readXhsPostedNotes(taskWindow: TaskWindow): Promise<XhsPostedNote[]> {
  const response = await taskWindow.waitForResponse(
    (candidate) => {
      try {
        const parsed = new URL(candidate);
        return (
          parsed.hostname === "creator.xiaohongshu.com" &&
          parsed.pathname === "/api/galaxy/v2/creator/note/user/posted"
        );
      } catch {
        return false;
      }
    },
    () => taskWindow.navigate(XHS_NOTE_MANAGER_URL, "xiaohongshu"),
    20_000
  );
  const payload = response.json;
  if (!isRecord(payload) || !isRecord(payload.data) || !Array.isArray(payload.data.notes)) {
    return [];
  }
  const notes: XhsPostedNote[] = [];
  for (const value of payload.data.notes) {
    if (!isRecord(value)) {
      continue;
    }
    const id = String(value.id || "").trim();
    if (!/^[0-9a-zA-Z]{8,}$/.test(id)) {
      continue;
    }
    const xsecToken = String(value.xsec_token || "").trim();
    const xsecSource = String(value.xsec_source || "").trim();
    notes.push({
      id,
      title: String(value.display_title || value.title || "").trim(),
      ...(xsecToken ? { xsecToken } : {}),
      ...(xsecSource ? { xsecSource } : {})
    });
  }
  return notes;
}

function xhsNoteUrl(noteId: string, xsecToken?: string, xsecSource?: string): string | undefined {
  if (!xsecToken) {
    return undefined;
  }
  return mergeXhsAccessParams(undefined, noteId, xsecToken, xsecSource);
}

async function addXhsTopic(
  taskWindow: TaskWindow,
  editorSelector: string,
  topic: string
): Promise<void> {
  const name = normalizeXhsTopicName(topic);
  if (!name) {
    return;
  }
  const before = await countXhsTopicAnchors(taskWindow);
  if (!(await taskWindow.focusEditableAtEnd(editorSelector))) {
    throw new Error("未找到小红书正文编辑器");
  }
  await taskWindow.insertTextAtCursor("#");
  await wait(300);
  await taskWindow.typeText(name);
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    const clicked = await clickXhsTopicSuggestion(taskWindow, name);
    if (clicked) {
      await wait(400);
      if ((await countXhsTopicAnchors(taskWindow)) > before) {
        return;
      }
    }
    await wait(300);
  }
  throw new Error(`小红书未找到话题：#${name}`);
}

function normalizeXhsTopicName(value: string): string {
  return String(value || "")
    .replace(/^#+/, "")
    .replace(/\[[^\]]*\]$/, "")
    .trim();
}

async function clickXhsTopicSuggestion(taskWindow: TaskWindow, topic: string): Promise<boolean> {
  const clicked = await executeJavaScriptWithTimeout<boolean>(
    taskWindow.webContents,
    `
(() => {
  const normalize = (value) =>
    String(value || "")
      .replace(/^#+/, "")
      .replace(/\\s+/g, "")
      .toLowerCase();
  const target = normalize(${JSON.stringify(topic)});
  const container = document.querySelector("#creator-editor-topic-container");
  if (!container || !target) return false;
  const items = Array.from(container.querySelectorAll(".item"));
  const matched = items.find((item) => {
    const name = item.querySelector(".name");
    return name && normalize(name.textContent || name.innerText || "") === target;
  });
  if (!matched) return false;
  const rect = matched.getBoundingClientRect();
  if (!(rect.width > 0 && rect.height > 0)) return false;
  const clickable = matched.querySelector(".name") || matched;
  clickable.click();
  return true;
})()
`,
    3_000
  );
  return clicked === true;
}

async function countXhsTopicAnchors(taskWindow: TaskWindow): Promise<number> {
  const count = await executeJavaScriptWithTimeout<number>(
    taskWindow.webContents,
    `document.querySelectorAll("a.tiptap-topic[data-topic]").length`,
    3_000
  );
  return Number(count) || 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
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

import { randomUUID } from "node:crypto";
import { HumanInteractor } from "./human-interaction";
import {
  BrowserWindow,
  clipboard,
  ClipboardItem,
  session,
  type Session,
  type WebContents
} from "electron";
import {
  configureBrowserSession,
  isAllowedPlatformUrl,
  openExternalIfHttp
} from "./session-utils";
import { withTimeout } from "./async-utils";
import type { Platform } from "@shared/constants";

// 系统剪贴板是进程全局资源：并发发布时多个窗口同时写/读会互相覆盖，
// 导致正文粘错。把「写剪贴板 → 粘贴 → 还原」整段串成一条 Promise 链。
let clipboardChain: Promise<void> = Promise.resolve();

function withClipboardLock<T>(task: () => Promise<T>): Promise<T> {
  const result = clipboardChain.then(task, task);
  clipboardChain = result.then(
    () => undefined,
    () => undefined
  );
  return result;
}

export interface TaskWindowOptions {
  partition: string;
  visible?: boolean;
  width?: number;
  height?: number;
  title?: string;
}

export interface NetworkResponse {
  url: string;
  status: number;
  json?: unknown;
  text?: string;
}

export class TaskWindow {
  readonly window: BrowserWindow;
  readonly session: Session;
  private debuggerAttached = false;
  private readonly human: HumanInteractor;
  private lastMouseX = 0;
  private lastMouseY = 0;

  private constructor(
    window: BrowserWindow,
    targetSession: Session
  ) {
    this.window = window;
    this.session = targetSession;
    this.human = new HumanInteractor(this);
  }

  static async create(options: TaskWindowOptions): Promise<TaskWindow> {
    const targetSession = session.fromPartition(options.partition);
    configureBrowserSession(targetSession);
    const window = new BrowserWindow({
      show: options.visible ?? false,
      width: options.width || 1280,
      height: options.height || 900,
      title: options.title || "玑珐AI发布中心 - 平台任务",
      backgroundColor: "#ffffff",
      autoHideMenuBar: true,
      webPreferences: {
        partition: options.partition,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webviewTag: false
      }
    });
    if (options.visible) {
      window.show();
    }
    window.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) {
        void openExternalIfHttp(url);
      }
      return { action: "deny" };
    });
    await window.loadURL("about:blank");
    return new TaskWindow(window, targetSession);
  }

  get webContents(): WebContents {
    return this.window.webContents;
  }

  async initialize(): Promise<void> {
    await withTimeout(
      this.initializeDebugger(),
      20_000,
      "初始化平台浏览器超时"
    );
  }

  async executeJavaScript<T>(script: string): Promise<T> {
    return (await this.webContents.executeJavaScript(script, true)) as T;
  }

  async humanizePage(): Promise<void> {
    await this.human.scrollPage();
  }

  async humanHover(selector: string): Promise<boolean> {
    return this.human.hoverElement(selector);
  }

  async humanClickButtonByText(names: string[], timeoutMs = 20_000): Promise<boolean> {
    return this.human.clickButtonByText(names, timeoutMs);
  }

  async humanTypeText(selector: string, text: string): Promise<void> {
    if (!(await this.focusEditable(selector))) {
      throw new Error(`未找到可输入元素：${selector}`);
    }
    await this.clearFocusedEditable();
    await this.human.typeText(selector, text);
    const actual = await this.readEditableText(selector);
    const expected = normalizeEditableText(text).slice(0, 16);
    if (expected && !normalizeEditableText(actual).includes(expected)) {
      await this.insertText(selector, text);
    }
  }

  async mouseMove(x: number, y: number): Promise<void> {
    await this.ensureDebugger();
    this.lastMouseX = Math.max(0, Math.round(x));
    this.lastMouseY = Math.max(0, Math.round(y));
    await this.webContents.debugger.sendCommand("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: this.lastMouseX,
      y: this.lastMouseY,
      button: "none",
      buttons: 0,
      pointerType: "mouse"
    });
  }

  async mouseDown(): Promise<void> {
    await this.ensureDebugger();
    await this.webContents.debugger.sendCommand("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: this.lastMouseX,
      y: this.lastMouseY,
      button: "left",
      buttons: 1,
      clickCount: 1,
      pointerType: "mouse"
    });
  }

  async mouseUp(): Promise<void> {
    await this.ensureDebugger();
    await this.webContents.debugger.sendCommand("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: this.lastMouseX,
      y: this.lastMouseY,
      button: "left",
      buttons: 0,
      clickCount: 1,
      pointerType: "mouse"
    });
  }

  private async initializeDebugger(): Promise<void> {
    await this.ensureDebugger();
    await this.webContents.debugger.sendCommand("Page.enable");
    await this.webContents.debugger.sendCommand("Emulation.setTimezoneOverride", {
      timezoneId: "Asia/Shanghai"
    });
  }

  async installInitScript(script: string): Promise<void> {
    await this.ensureDebugger();
    await this.webContents.debugger.sendCommand("Page.addScriptToEvaluateOnNewDocument", {
      source: script
    });
  }

  async navigate(url: string, platform: Platform): Promise<void> {
    if (!isAllowedPlatformUrl(platform, url)) {
      throw new Error(`拒绝加载非平台白名单地址：${url}`);
    }
    await this.window.webContents.loadURL(url);
  }

  async waitForResponse(
    predicate: (url: string) => boolean,
    action: () => Promise<void>,
    timeoutMs = 90_000
  ): Promise<NetworkResponse> {
    await withTimeout(
      this.ensureDebugger(),
      15_000,
      "连接平台浏览器调试协议超时"
    );
    const pending = new Map<string, { url: string; status: number }>();
    let cleanup = () => undefined;
    const waiter = new Promise<NetworkResponse>((resolve, reject) => {
      const timeout = setTimeout(() => {
        cleanup();
        reject(new Error("等待平台响应超时"));
      }, timeoutMs);
      const messageHandler = (
        _event: Electron.Event,
        method: string,
        params: Record<string, unknown>
      ) => {
        if (method === "Network.responseReceived") {
          const response = params.response as
            | { url?: string; status?: number; mimeType?: string }
            | undefined;
          const requestId = String(params.requestId || "");
          const url = String(response?.url || "");
          if (requestId && url && predicate(url)) {
            pending.set(requestId, {
              url,
              status: Number(response?.status) || 0
            });
          }
          return;
        }
        if (method === "Network.loadingFinished") {
          const requestId = String(params.requestId || "");
          if (!pending.has(requestId)) {
            return;
          }
          const entry = pending.get(requestId);
          pending.delete(requestId);
          if (!entry) {
            return;
          }
          void this.readResponseBody(requestId)
            .then((result) => {
              cleanup();
              resolve({
                url: entry.url,
                status: entry.status || result.status,
                ...(result.json !== undefined ? { json: result.json } : {}),
                ...(result.text !== undefined ? { text: result.text } : {})
              });
            })
            .catch((error) => {
              cleanup();
              reject(error);
            });
          return;
        }
        if (method === "Network.loadingFailed") {
          pending.delete(String(params.requestId || ""));
        }
      };
      cleanup = () => {
        clearTimeout(timeout);
        this.webContents.debugger.removeListener("message", messageHandler);
      };
      this.webContents.debugger.on("message", messageHandler);
    });
    const actionPromise = Promise.resolve().then(action);
    try {
      return await Promise.race([
        waiter,
        actionPromise.then(
          () => new Promise<never>(() => undefined),
          (error) => {
            cleanup();
            throw error;
          }
        )
      ]);
    } catch (error) {
      cleanup();
      throw error;
    } finally {
      void actionPromise.catch(() => undefined);
    }
  }

  async captureScreenshot(directory: string, prefix: string): Promise<string | undefined> {
    try {
      const image = await this.webContents.capturePage();
      const path = `${directory}\\${prefix}_${Date.now()}.png`;
      const { writeFile } = await import("node:fs/promises");
      await writeFile(path, image.toPNG());
      return path;
    } catch {
      return undefined;
    }
  }

  async setFileInputFiles(
    selectors: string[],
    files: string[],
    timeoutMs = 0
  ): Promise<boolean> {
    await this.ensureDebugger();
    await this.webContents.debugger.sendCommand("DOM.enable");
    const deadline = Date.now() + Math.max(0, timeoutMs);
    while (true) {
      const evaluated = (await this.webContents.debugger.sendCommand("Runtime.evaluate", {
        expression: `
(() => {
  const selectors = ${JSON.stringify(selectors)};
  const visit = (root, predicate) => {
    for (const selector of selectors) {
      const found = root.querySelector?.(selector);
      if (found) return found;
    }
    if (!root.querySelectorAll) return null;
    for (const element of root.querySelectorAll("*")) {
      if (element.shadowRoot) {
        const found = visit(element.shadowRoot, predicate);
        if (found) return found;
      }
    }
    return null;
  };
  return visit(document);
})()
`,
        objectGroup: "socialhub-upload",
        includeCommandLineAPI: false,
        silent: true,
        returnByValue: false
      })) as { result?: { objectId?: string } };
      const objectId = evaluated.result?.objectId;
      if (objectId) {
        try {
          const described = (await this.webContents.debugger.sendCommand("DOM.describeNode", {
            objectId
          })) as { node?: { backendNodeId?: number } };
          const backendNodeId = described.node?.backendNodeId;
          if (backendNodeId) {
            await this.webContents.debugger.sendCommand("DOM.setFileInputFiles", {
              files,
              backendNodeId
            });
            await this.webContents.debugger
              .sendCommand("Runtime.releaseObjectGroup", { objectGroup: "socialhub-upload" })
              .catch(() => undefined);
            return true;
          }
        } catch {
          // 页面重渲染后节点可能已失效，继续轮询新的文件控件。
        }
      }
      if (Date.now() >= deadline) {
        return false;
      }
      await wait(400);
    }
  }

  async waitForSelector(
    selectors: string[],
    options: { attached?: boolean; timeoutMs?: number } = {}
  ): Promise<string> {
    const timeoutMs = options.timeoutMs || 45_000;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const found = await this.webContents.executeJavaScript(
        `
(() => {
  const selectors = ${JSON.stringify(selectors)};
  const attachedOnly = ${JSON.stringify(Boolean(options.attached))};
  const visit = (root) => {
    for (const selector of selectors) {
      const element = root.querySelector?.(selector);
      if (!element) continue;
      if (attachedOnly) return selector;
      const rect = element.getBoundingClientRect();
      const style = window.getComputedStyle(element);
      if (rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none") {
        return selector;
      }
    }
    if (root.querySelectorAll) {
      for (const element of root.querySelectorAll("*")) {
        if (!element.shadowRoot) continue;
        const found = visit(element.shadowRoot);
        if (found) return found;
      }
    }
    return null;
  };
  return visit(document);
})()
`,
        true
      );
      if (found) {
        return String(found);
      }
      await wait(350);
    }
    throw new Error(`未找到页面元素：${selectors.join(", ")}`);
  }

  async insertText(selector: string, text: string): Promise<void> {
    const expected = normalizeEditableText(text).slice(0, 16);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const focused = await this.focusEditable(selector);
      if (!focused) {
        throw new Error(`未找到可输入元素：${selector}`);
      }
      await this.ensureDebugger();
      await this.webContents.debugger.sendCommand("Input.insertText", { text });
      await wait(350);
      const actual = await this.readEditableText(selector);
      if (!expected || normalizeEditableText(actual).includes(expected)) {
        return;
      }
    }
    const fallbackScript = `
(() => {
  const deepQuery = (targetSelector) => {
    const visit = (root) => {
      const found = root.querySelector?.(targetSelector);
      if (found) return found;
      if (!root.querySelectorAll) return null;
      for (const element of root.querySelectorAll("*")) {
        if (!element.shadowRoot) continue;
        const nested = visit(element.shadowRoot);
        if (nested) return nested;
      }
      return null;
    };
    return visit(document);
  };
  const element = deepQuery(${JSON.stringify(selector)});
  if (!element) return false;
  element.focus();
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    const setter = Object.getOwnPropertyDescriptor(
      element instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype,
      "value"
    )?.set;
    setter?.call(element, ${JSON.stringify(text)});
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }
  if (element.isContentEditable) {
    element.focus();
    document.execCommand("selectAll", false);
    document.execCommand("insertText", false, ${JSON.stringify(text)});
    if (!(element.innerText || "").trim()) {
      element.textContent = ${JSON.stringify(text)};
    }
    element.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
    return true;
  }
  return false;
})()
`;
    const result = await this.webContents.executeJavaScript(fallbackScript, true);
    if (!result) {
      throw new Error(`未找到可输入元素：${selector}`);
    }
    await wait(300);
    const actual = await this.readEditableText(selector);
    if (expected && !normalizeEditableText(actual).includes(expected)) {
      throw new Error(`输入内容未生效：${selector}`);
    }
  }

  async focusEditableAtEnd(selector: string): Promise<boolean> {
    const focused = await this.webContents.executeJavaScript(
      `
(() => {
  const deepQuery = (targetSelector) => {
    const visit = (root) => {
      const found = root.querySelector?.(targetSelector);
      if (found) return found;
      if (!root.querySelectorAll) return null;
      for (const element of root.querySelectorAll("*")) {
        if (!element.shadowRoot) continue;
        const nested = visit(element.shadowRoot);
        if (nested) return nested;
      }
      return null;
    };
    return visit(document);
  };
  const element = deepQuery(${JSON.stringify(selector)});
  if (!element) return false;
  element.focus();
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    const end = element.value.length;
    element.setSelectionRange(end, end);
    return true;
  }
  if (element.isContentEditable) {
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(false);
    selection?.removeAllRanges();
    selection?.addRange(range);
    return true;
  }
  return false;
})()
`,
      true
    );
    return Boolean(focused);
  }

  async insertTextAtCursor(text: string): Promise<void> {
    await this.ensureDebugger();
    await this.webContents.debugger.sendCommand("Input.insertText", { text });
    await wait(100);
  }

  async typeText(text: string, delayMs = 80): Promise<void> {
    if (!text) {
      return;
    }
    await this.ensureDebugger();
    for (const char of text) {
      await this.webContents.debugger.sendCommand("Input.dispatchKeyEvent", {
        type: "keyDown",
        key: char
      });
      await this.webContents.debugger.sendCommand("Input.dispatchKeyEvent", {
        type: "char",
        key: char,
        text: char,
        unmodifiedText: char
      });
      await this.webContents.debugger.sendCommand("Input.dispatchKeyEvent", {
        type: "keyUp",
        key: char
      });
      await wait(delayMs);
    }
  }

  async insertHtml(selector: string, html: string): Promise<void> {
    await withClipboardLock(async () => {
      if (!(await this.focusEditable(selector))) {
        throw new Error(`未找到富文本编辑器：${selector}`);
      }
      await this.clearFocusedEditable();
      const plainText = htmlToPlainText(html);
      const previous = await clipboard.read().catch(() => []);
      await clipboard.write([
        new ClipboardItem({
          "text/plain": new Blob([plainText], { type: "text/plain" }),
          "text/html": new Blob([html], { type: "text/html" })
        })
      ]);
      try {
        for (let attempt = 0; attempt < 2; attempt += 1) {
          await this.sendPasteShortcut();
          await wait(attempt === 0 ? 800 : 1200);
          if ((await this.readEditableText(selector)).trim()) {
            return;
          }
        }
        throw new Error(`富文本粘贴未生效：${selector}`);
      } finally {
        if (previous.length) {
          await clipboard.write(previous).catch(() => undefined);
        } else {
          clipboard.clear();
        }
      }
    });
  }

  async readEditableText(selector: string): Promise<string> {
    return String(
      (await this.webContents.executeJavaScript(
        `
(() => {
  const deepQuery = (targetSelector) => {
    const visit = (root) => {
      const found = root.querySelector?.(targetSelector);
      if (found) return found;
      if (!root.querySelectorAll) return null;
      for (const element of root.querySelectorAll("*")) {
        if (!element.shadowRoot) continue;
        const nested = visit(element.shadowRoot);
        if (nested) return nested;
      }
      return null;
    };
    return visit(document);
  };
  const element = deepQuery(${JSON.stringify(selector)});
  if (!element) return "";
  return String(element.value ?? element.innerText ?? element.textContent ?? "");
})()
`,
        true
      )) ?? ""
    );
  }

  async focusEditable(selector: string): Promise<boolean> {
    const focused = await this.webContents.executeJavaScript(
      `
(() => {
  const deepQuery = (targetSelector) => {
    const visit = (root) => {
      const found = root.querySelector?.(targetSelector);
      if (found) return found;
      if (!root.querySelectorAll) return null;
      for (const element of root.querySelectorAll("*")) {
        if (!element.shadowRoot) continue;
        const nested = visit(element.shadowRoot);
        if (nested) return nested;
      }
      return null;
    };
    return visit(document);
  };
  const element = deepQuery(${JSON.stringify(selector)});
  if (!element) return false;
  element.focus();
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    element.select();
    return true;
  }
  if (element.isContentEditable) {
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(element);
    selection?.removeAllRanges();
    selection?.addRange(range);
    return true;
  }
  return false;
})()
`,
      true
    );
    return Boolean(focused);
  }

  async clearFocusedEditable(): Promise<void> {
    await this.ensureDebugger();
    await this.dispatchShortcut("a", "KeyA", 65);
    await this.dispatchKey("Backspace", "Backspace", 8);
    await wait(200);
  }

  private async sendPasteShortcut(): Promise<void> {
    await this.ensureDebugger();
    await this.dispatchShortcut("v", "KeyV", 86);
  }

  private async dispatchShortcut(key: string, code: string, virtualKeyCode: number): Promise<void> {
    await this.webContents.debugger.sendCommand("Input.dispatchKeyEvent", {
      type: "rawKeyDown",
      key,
      code,
      windowsVirtualKeyCode: virtualKeyCode,
      nativeVirtualKeyCode: virtualKeyCode,
      modifiers: 2
    });
    await this.webContents.debugger.sendCommand("Input.dispatchKeyEvent", {
      type: "keyUp",
      key,
      code,
      windowsVirtualKeyCode: virtualKeyCode,
      nativeVirtualKeyCode: virtualKeyCode,
      modifiers: 2
    });
  }

  private async dispatchKey(key: string, code: string, virtualKeyCode: number): Promise<void> {
    await this.webContents.debugger.sendCommand("Input.dispatchKeyEvent", {
      type: "rawKeyDown",
      key,
      code,
      windowsVirtualKeyCode: virtualKeyCode,
      nativeVirtualKeyCode: virtualKeyCode
    });
    await this.webContents.debugger.sendCommand("Input.dispatchKeyEvent", {
      type: "keyUp",
      key,
      code,
      windowsVirtualKeyCode: virtualKeyCode,
      nativeVirtualKeyCode: virtualKeyCode
    });
  }

  async clickButtonByText(names: string[], timeoutMs = 20_000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const clicked = await this.webContents.executeJavaScript(
        `
(() => {
  const names = ${JSON.stringify(names)};
  const roots = [];
  const visit = (root) => {
    roots.push(root);
    if (!root.querySelectorAll) return;
    for (const element of root.querySelectorAll("*")) {
      if (element.shadowRoot) visit(element.shadowRoot);
    }
  };
  visit(document);
  const candidates = roots.flatMap((root) =>
    Array.from(root.querySelectorAll?.('button,[role="button"],span') || [])
  );
  for (const name of names) {
    const target = candidates.find((element) => {
      const text = (element.innerText || element.textContent || "")
        .replace(/[\\u200b-\\u200d\\ufeff]/g, "")
        .replace(/\\s+/g, " ")
        .trim();
      const disabled = element.disabled || element.getAttribute("aria-disabled") === "true";
      if (text !== name || disabled) return false;
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    });
    if (target) {
      target.click();
      return true;
    }
  }
  return false;
})()
`,
        true
      );
      if (clicked) {
        return true;
      }
      await wait(400);
    }
    return false;
  }

  async close(): Promise<void> {
    await withTimeout(
      this.closeInternal(),
      15_000,
      "关闭平台浏览器超时"
    ).catch(() => undefined);
  }

  private async closeInternal(): Promise<void> {
    if (this.debuggerAttached && !this.webContents.isDestroyed()) {
      try {
        await this.webContents.debugger.sendCommand("Network.disable");
        this.webContents.debugger.detach();
      } catch {
        // 页面销毁时调试器可能已自动断开。
      }
      this.debuggerAttached = false;
    }
    if (!this.window.isDestroyed()) {
      this.window.close();
    }
  }

  private async ensureDebugger(): Promise<void> {
    if (this.debuggerAttached || this.webContents.isDestroyed()) {
      return;
    }
    try {
      this.webContents.debugger.attach("1.3");
      await this.webContents.debugger.sendCommand("Network.enable");
      this.debuggerAttached = true;
    } catch (error) {
      throw new Error(
        `无法连接浏览器调试协议：${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  private async readResponseBody(
    requestId: string
  ): Promise<{ status: number; json?: unknown; text?: string }> {
    try {
      const body = (await this.webContents.debugger.sendCommand("Network.getResponseBody", {
        requestId
      })) as { body?: string; base64Encoded?: boolean };
      const text = body.base64Encoded
        ? Buffer.from(body.body || "", "base64").toString("utf8")
        : body.body || "";
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        json = undefined;
      }
      return {
        status: 200,
        ...(json !== undefined ? { json } : {}),
        text
      };
    } catch {
      return { status: 200, text: "" };
    }
  }
}

export function newTaskPartition(prefix: string): string {
  return `${prefix}-${randomUUID()}`;
}

function normalizeEditableText(value: string): string {
  return String(value || "")
    .replace(/[\u200b-\u200d\ufeff]/g, "")
    .replace(/\s+/g, "")
    .trim();
}

function htmlToPlainText(html: string): string {
  return String(html || "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|h[1-6]|li|blockquote)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

import { randomUUID } from "node:crypto";
import { BrowserWindow, session, type Session, type WebContents } from "electron";
import {
  clearSessionPartition,
  configureBrowserSession,
  isAllowedPlatformUrl,
  openExternalIfHttp
} from "./session-utils";
import type { Platform } from "@shared/constants";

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

  private constructor(
    window: BrowserWindow,
    targetSession: Session
  ) {
    this.window = window;
    this.session = targetSession;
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
    return new TaskWindow(window, targetSession);
  }

  get webContents(): WebContents {
    return this.window.webContents;
  }

  async initialize(): Promise<void> {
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
    await this.ensureDebugger();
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
    try {
      await action();
    } catch (error) {
      cleanup();
      waiter.catch(() => undefined);
      throw error;
    }
    return waiter;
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

  async setFileInputFiles(selectors: string[], files: string[]): Promise<boolean> {
    await this.ensureDebugger();
    await this.webContents.debugger.sendCommand("DOM.enable");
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
    if (!objectId) {
      return false;
    }
    const node = (await this.webContents.debugger.sendCommand("DOM.requestNode", {
      objectId
    })) as { nodeId?: number };
    if (!node.nodeId) {
      return false;
    }
    await this.webContents.debugger.sendCommand("DOM.setFileInputFiles", {
      files,
      nodeId: node.nodeId
    });
    return true;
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
    const script = `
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
    const result = await this.webContents.executeJavaScript(script, true);
    if (!result) {
      throw new Error(`未找到可输入元素：${selector}`);
    }
  }

  async insertHtml(selector: string, html: string): Promise<void> {
    const script = `
(() => {
  const deepQuery = (selector) => {
    const visit = (root) => {
      const found = root.querySelector?.(selector);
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
  if (!element || !element.isContentEditable) return false;
  element.focus();
  const selection = window.getSelection();
  const range = document.createRange();
  range.selectNodeContents(element);
  range.deleteContents();
  selection?.removeAllRanges();
  selection?.addRange(range);
  let inserted = false;
  try {
    inserted = document.execCommand("insertHTML", false, ${JSON.stringify(html)});
  } catch {
    inserted = false;
  }
  if (!inserted || !(element.innerText || "").trim()) {
    element.innerHTML = ${JSON.stringify(html)};
  }
  element.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertFromPaste" }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
  return true;
})()
`;
    const result = await this.webContents.executeJavaScript(script, true);
    if (!result) {
      throw new Error(`未找到富文本编辑器：${selector}`);
    }
  }

  async pressEnter(): Promise<void> {
    await this.ensureDebugger();
    await this.webContents.debugger.sendCommand("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13
    });
    await this.webContents.debugger.sendCommand("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13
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
      const text = (element.innerText || element.textContent || "").replace(/\\s+/g, " ").trim();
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
    if (this.debuggerAttached && !this.webContents.isDestroyed()) {
      try {
        await this.webContents.debugger.sendCommand("Network.disable");
        this.webContents.debugger.detach();
      } catch {
        // 页面销毁时调试器可能已自动断开。
      }
      this.debuggerAttached = false;
    }
    await clearSessionPartition(this.session);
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

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

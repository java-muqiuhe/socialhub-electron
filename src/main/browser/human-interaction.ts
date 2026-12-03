import type { TaskWindow } from "./task-window";

export class HumanInteractor {
  constructor(private readonly taskWindow: TaskWindow) {}

  private async humanDelay(minMs = 120, maxMs = 360): Promise<void> {
    const delay = Math.floor(minMs + Math.random() * (maxMs - minMs));
    await new Promise((resolve) => setTimeout(resolve, delay));
  }

  private easeInOut(progress: number): number {
    return progress < 0.5
      ? 2 * progress * progress
      : 1 - Math.pow(-2 * progress + 2, 2) / 2;
  }

  async scrollPage(ratio = 0.32): Promise<void> {
    const dimensions = await this.taskWindow.executeJavaScript<{
      maxScrollTop: number;
      viewportHeight: number;
    }>(
      `(() => ({
        maxScrollTop: Math.max(document.documentElement.scrollHeight - window.innerHeight, 0),
        viewportHeight: window.innerHeight
      }))()`
    );
    const maxScrollTop = Number(dimensions?.maxScrollTop || 0);
    const target = Math.min(maxScrollTop, maxScrollTop * ratio + Math.random() * 40);
    if (target <= 2) {
      return;
    }
    const steps = 7 + Math.floor(Math.random() * 5);
    for (let index = 1; index <= steps; index += 1) {
      const eased = this.easeInOut(index / steps);
      await this.taskWindow.executeJavaScript(
        `window.scrollTo({ top: ${Math.round(target * eased)}, behavior: "auto" })`
      );
      await this.humanDelay(50, 140);
    }
    await this.humanDelay(320, 820);
    await this.taskWindow.executeJavaScript(`window.scrollTo({ top: ${Math.round(target / 2)}, behavior: "auto" })`);
    await this.humanDelay(180, 480);
  }

  async hoverElement(selector: string): Promise<boolean> {
    const location = await this.taskWindow.executeJavaScript<{
      x: number;
      y: number;
    } | null>(elementCenterScript(selector, false));
    if (!location) {
      return false;
    }
    await this.moveMouseTo(location.x, location.y);
    await this.humanDelay(120, 420);
    return true;
  }

  async typeText(selector: string, text: string): Promise<void> {
    const location = await this.taskWindow.executeJavaScript<{
      x: number;
      y: number;
    } | null>(elementCenterScript(selector));
    if (location) {
      await this.moveMouseTo(location.x, location.y);
      await this.taskWindow.mouseDown();
      await this.humanDelay(35, 105);
      await this.taskWindow.mouseUp();
      await this.humanDelay(100, 300);
    } else {
      await this.hoverElement(selector);
    }
    for (const char of text) {
      await this.taskWindow.typeText(char, 45 + Math.random() * 85);
      if (Math.random() < 0.04) {
        await this.humanDelay(280, 720);
      }
    }
  }

  async clickButtonByText(
    names: string[],
    timeoutMs = 20_000
  ): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const location = await this.taskWindow.executeJavaScript<{
        x: number;
        y: number;
      } | null>(elementCenterScript(names, false));
      if (location) {
        await this.moveMouseTo(location.x, location.y);
        await this.humanDelay(90, 260);
        await this.taskWindow.mouseDown();
        await this.humanDelay(45, 125);
        await this.taskWindow.mouseUp();
        await this.humanDelay(220, 580);
        return true;
      }
      await this.humanDelay(320, 640);
    }
    return false;
  }

  private async moveMouseTo(targetX: number, targetY: number): Promise<void> {
    const from = await this.taskWindow.executeJavaScript<{
      width: number;
      height: number;
    }>(
      `(() => ({
        width: window.innerWidth,
        height: window.innerHeight
      }))()`
    );
    const originX = Math.max(
      0,
      Math.round(Math.random() * Math.min(targetX, Number(from?.width || targetX)))
    );
    const originY = Math.max(
      0,
      Math.round(Math.random() * Math.min(targetY, Number(from?.height || targetY)))
    );
    const steps = 12 + Math.floor(Math.random() * 8);
    for (let index = 1; index <= steps; index += 1) {
      const progress = index / steps;
      const x = Math.round(originX + (targetX - originX) * this.easeInOut(progress));
      const y = Math.round(originY + (targetY - originY) * this.easeInOut(progress));
      await this.taskWindow.mouseMove(x, y);
      await this.humanDelay(12, 42);
    }
  }
}

function elementCenterScript(
  selectorsOrNames: string | string[],
  bySelector = true
): string {
  return `
(() => {
  const input = ${JSON.stringify(selectorsOrNames)};
  const bySelector = ${JSON.stringify(bySelector)};
  const roots = [document];
  const visit = (root) => {
    roots.push(root);
    for (const element of root.querySelectorAll("*")) {
      if (element.shadowRoot) visit(element.shadowRoot);
    }
  };
  visit(document);
  const visible = (element) => {
    const rect = element.getBoundingClientRect();
    const style = window.getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
  };
  for (const root of roots) {
    if (!root.querySelectorAll) continue;
    const candidates = bySelector
      ? Array.from(root.querySelectorAll(String(input)))
      : Array.from(
          root.querySelectorAll(
            'button,[role="button"],span,a,[role="tab"],li,div[class*="tab"]'
          )
        );
    const target = candidates.find((element) => {
      if (!visible(element)) return false;
      if (bySelector) return true;
      const text = String(element.innerText || element.textContent || "")
        .replace(/[\\u200b-\\u200d\\ufeff]/g, "")
        .replace(/\\s+/g, " ")
        .trim();
      if (!input.some((name) => String(name).trim() === text)) return false;
      return !(element.disabled || element.getAttribute("aria-disabled") === "true");
    });
    if (target) {
      target.scrollIntoView({ block: "center", inline: "nearest" });
      const child = target.querySelector("span") || target;
      const rect = child.getBoundingClientRect();
      if (
        rect.top < 0 ||
        rect.bottom > window.innerHeight ||
        rect.left < 0 ||
        rect.right > window.innerWidth
      ) {
        return null;
      }
      return {
        x: Math.round(rect.left + rect.width / 2 + (Math.random() * 6 - 3)),
        y: Math.round(rect.top + rect.height / 2 + (Math.random() * 4 - 2))
      };
    }
  }
  return null;
})()
`;
}

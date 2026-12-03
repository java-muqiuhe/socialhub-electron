import type { TaskWindow } from "../browser/task-window";

type DeclarationPlatform = "zhihu" | "weibo" | "xiaohongshu";

/**
 * 触发器文案（实测 2026-12-03 chrome relay）：
 * - 微博：span.woo-pop-ctrl > div._text_xxx，文本「内容声明」
 * - 小红书：div.declaration-control > .d-select-placeholder，文本「添加内容类型声明」（aria-label="内容类型声明"）
 * - 知乎：回答页「创作声明」（文章页未发现该控件，点选会跳过）
 */
const PLATFORM_TRIGGER_TEXT: Record<DeclarationPlatform, string> = {
  zhihu: "创作声明",
  weibo: "内容声明",
  xiaohongshu: "添加内容类型声明"
};

/**
 * 内部编码 → 平台页面选项文案候选。
 *
 * 候选同时收录「平台页面实际文案」（来自截图）与「发布计划页选项文案」（前端定义），
 * 因为同一声明在两处的措辞并不一致（如微博 ai：页面「内容包含AI生成」/ 前端「内容由 AI 生成」）。
 * 匹配时归一化后做包含判断，容忍标点、空格、AI/Ai 等差异。
 */
const PLATFORM_DECLARATIONS: Record<DeclarationPlatform, Record<string, string[]>> = {
  zhihu: {
    spoiler: ["包含剧透"],
    medical: ["包含医疗建议"],
    fiction: ["虚构创作", "虚构演绎"],
    finance: ["包含理财内容", "理财"],
    ai_assisted: ["包含AI辅助创作", "AI辅助创作", "作者对内容负责"],
    ai: ["包含AI辅助创作", "AI辅助创作", "AI生成"]
  },
  weibo: {
    // 实测（2026-12-03 chrome relay）：无 / 内容为自主创作 / 内容为转载 / 内容由AI生成 / 内容为虚构演绎
    original: ["内容为自主创作", "内容为自媒体创作"],
    repost: ["内容为转载"],
    ai: ["内容由AI生成", "内容包含AI生成", "AI生成"],
    ai_assisted: ["内容由AI生成", "内容包含AI生成", "AI生成"],
    fiction: ["内容为虚构演绎", "虚构演绎"]
  },
  xiaohongshu: {
    // 实测（2026-12-03 chrome relay，用户确认）：仅支持虚构演绎/AI 合成/营销广告三项，
    // 「内容来源声明」按用户口径不做映射。
    fiction: ["虚构演绎，仅供娱乐", "虚构演绎仅供娱乐"],
    ai: ["笔记含AI合成内容", "笔记含AI合成", "AI合成内容"],
    ai_assisted: ["笔记含AI合成内容", "笔记含AI合成", "AI合成内容"],
    marketing: ["内容包含营销广告", "营销广告"]
  }
};

export function resolvePlatformDeclare(
  platform: DeclarationPlatform,
  declare?: string
): string[] | undefined {
  const key = String(declare ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  if (!key || key === "none") return undefined;
  return PLATFORM_DECLARATIONS[platform][key];
}

function declarationScanScript(
  triggerText: string,
  optionTexts: string[] | undefined,
  phase: "trigger" | "option"
): string {
  return `(() => {
  try {
    const normalize = (value) =>
      String(value == null ? "" : value)
        .replace(/[\\u200b-\\u200d\\ufeff]/g, "")
        .replace(/[，,、：:·\\-—]/g, "")
        .replace(/\\s+/g, "")
        .toLowerCase()
        .trim();
    const collectRoots = (root, collected) => {
      collected.push(root);
      if (!root.querySelectorAll) return collected;
      for (const element of Array.from(root.querySelectorAll("*"))) {
        if (element.shadowRoot) collectRoots(element.shadowRoot, collected);
      }
      return collected;
    };
    const roots = collectRoots(document, []);
    const visible = (element) => {
      if (!element || typeof element.getBoundingClientRect !== "function") return false;
      const rect = element.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const style = window.getComputedStyle(element);
      return style.visibility !== "hidden" && style.display !== "none";
    };
    const disabled = (element) =>
      element.disabled === true || element.getAttribute("aria-disabled") === "true";
    const phase = ${JSON.stringify(phase)};
    const candidates = roots.flatMap((root) =>
      Array.from(root.querySelectorAll ? root.querySelectorAll("*") : []).filter((element) => {
        if (!visible(element) || disabled(element)) return false;
        const tag = element.tagName ? element.tagName.toLowerCase() : "";
        const role = element.getAttribute("role") || "";
        const className = typeof element.className === "string" ? element.className : "";
        if (phase === "option") {
          return (
            role === "option" ||
            tag === "li" ||
            tag === "span" ||
            tag === "div" ||
            tag === "a" ||
            tag === "button" ||
            className.indexOf("option") >= 0
          );
        }
        return (
          tag === "button" ||
          tag === "span" ||
          tag === "div" ||
          tag === "a" ||
          tag === "li" ||
          tag === "label" ||
          role === "button" ||
          role === "menuitem"
        );
      })
    );
    const textOf = (element) => normalize(element.innerText || element.textContent);
    const optionTexts = (${JSON.stringify(optionTexts || [])}).map((value) => normalize(value)).filter(Boolean);
    const matches = candidates
      .filter((element) => {
        const text = textOf(element);
        if (phase === "option") {
          // 包含匹配：容忍选项文案前后带有说明文字（如「包含 AI 辅助创作，作者对内容负责」），
          // 任一候选命中即可。
          return optionTexts.some((candidate) => candidate && text.indexOf(candidate) >= 0);
        }
        return text.indexOf(normalize(${JSON.stringify(triggerText)})) >= 0;
      })
      // 优先选文本最短的候选，避免命中包含该文案的外层容器而非真正的选项节点。
      .sort((left, right) => textOf(left).length - textOf(right).length);
    if (!matches.length) return false;
    if (phase === "trigger") {
      // 知乎等页面是「label 文本 + 相邻 combobox 控件」分离结构：点 label 本身无效。
      // 在命中元素自身/父级两层/兄弟里找 combobox 或带 aria-haspopup 的控件优先点击。
      const target = matches[0];
      const isControl = (element) =>
        element &&
        (element.getAttribute("role") === "combobox" ||
          element.getAttribute("aria-haspopup") === "true");
      if (!isControl(target)) {
        // 控件可能不在 target 自身，而在其子树（label/行容器包裹 combobox，如知乎）
        // 或父级行容器子树里。先查自身子树，再逐层向上查「包含触发文本」的祖先子树，
        // 保证控件与触发文本属于同一设置行，避免误点相邻行的 combobox。
        let node = target;
        let control = null;
        for (let level = 0; node && level < 5 && !control; level += 1) {
          control =
            Array.from(node.querySelectorAll("[role=combobox],[aria-haspopup=true]")).find(
              (candidate) => visible(candidate) && candidate !== target
            ) || null;
          if (!control) {
            node = node.parentElement;
            if (node && !node.contains(target)) break;
          }
        }
        if (control) {
          control.click();
          return true;
        }
      }
    }
    matches[0].click();
    return true;
  } catch (error) {
    return false;
  }
})()`;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function selectPlatformDeclaration(
  taskWindow: TaskWindow,
  platform: DeclarationPlatform,
  declare?: string,
  onProgress?: (msg: string) => void
): Promise<void> {
  const optionTexts = resolvePlatformDeclare(platform, declare);
  const triggerText = PLATFORM_TRIGGER_TEXT[platform];
  if (!optionTexts || !optionTexts.length) {
    onProgress?.(`跳过内容声明点选（${platform} 无对应选项：${declare ?? "无"}）`);
    return;
  }
  const optionLabel = optionTexts[0];
  try {
    let triggerClicked = await taskWindow.executeJavaScript<boolean>(
      declarationScanScript(triggerText, optionTexts, "trigger")
    );
    if (!triggerClicked) {
      triggerClicked = await taskWindow.humanClickButtonByText([triggerText], 3_000);
    }
    if (!triggerClicked) {
      triggerClicked = await taskWindow.clickButtonByText([triggerText], 3_000);
    }
    if (!triggerClicked) {
      onProgress?.(`未找到内容声明触发器「${triggerText}」，跳过点选（不影响发布）`);
      return;
    }
    // 选项面板是异步渲染的（微博实测展开到可点有延迟），轮询等待选项出现。
    let optionClicked = false;
    for (let attempt = 0; attempt < 6 && !optionClicked; attempt += 1) {
      await wait(300);
      optionClicked = await taskWindow.executeJavaScript<boolean>(
        declarationScanScript(triggerText, optionTexts, "option")
      );
    }
    if (!optionClicked) {
      onProgress?.(`未找到内容声明选项「${optionLabel}」，跳过点选（不影响发布）`);
      return;
    }
    onProgress?.(`已选择内容声明：${optionLabel}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    onProgress?.(`内容声明点选未成功（不影响发布）：${message}`);
  }
}

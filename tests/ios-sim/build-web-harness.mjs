import esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");
const outDir = path.join(__dirname, "TaskChuteSimHost", "WebAssets");

fs.mkdirSync(outDir, { recursive: true });

// Minimal browser shim for `obsidian` APIs imported by TaskNameAutocomplete.ts and NameModal.ts.
// Both TaskNameAutocomplete and createNameModal are bundled unmodified from src/.
const obsidianShimSource = `
export class Notice {
  constructor(message) {
    window.__tcLastNotice = String(message ?? "");
  }
}

export class TAbstractFile {
  constructor(path, name) {
    this.path = path;
    this.name = name;
  }
}

export class TFile extends TAbstractFile {
  constructor(path, basename, mtime) {
    super(path, basename + ".md");
    this.basename = basename;
    this.extension = "md";
    this.stat = { mtime, ctime: mtime, size: 64 };
  }
}

export class TFolder extends TAbstractFile {
  constructor(path, name, children = []) {
    super(path, name);
    this.children = children;
  }
}

export class Modal {
  constructor(app) {
    this.app = app;
    const doc = window.activeDocument || document;
    this.containerEl = doc.createElement("div");
    this.containerEl.className = "modal-container";
    this.modalEl = doc.createElement("div");
    this.modalEl.className = "modal";
    const closeBtn = doc.createElement("div");
    closeBtn.className = "modal-close-button";
    closeBtn.setAttribute("aria-label", "Close");
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", () => this.close());
    this.headerEl = doc.createElement("div");
    this.headerEl.className = "modal-header";
    this.titleEl = doc.createElement("div");
    this.titleEl.className = "modal-title";
    this.headerEl.appendChild(this.titleEl);
    this.contentEl = doc.createElement("div");
    this.contentEl.className = "modal-content";
    this.modalEl.appendChild(closeBtn);
    this.modalEl.appendChild(this.headerEl);
    this.modalEl.appendChild(this.contentEl);
    this.containerEl.appendChild(this.modalEl);
  }

  setTitle(title) {
    this.titleEl.textContent = title;
    return this;
  }

  open() {
    const doc = window.activeDocument || document;
    doc.body.appendChild(this.containerEl);
    if (typeof this.onOpen === "function") this.onOpen();
  }

  close() {
    this.containerEl.remove();
    if (typeof this.onClose === "function") this.onClose();
  }

  onOpen() {}
  onClose() {}
}

export function setIcon() {}

export function getLanguage() {
  return "ja";
}

export const Platform = {
  isMobile: true,
  isMobileApp: true,
  isIosApp: true,
  isDesktop: false,
  isDesktopApp: false,
  isPhone: false,
  isTablet: false,
};
`;

const harnessEntrySource = `
import { TFile, TFolder } from "obsidian";
import { createNameModal } from "${path.join(repoRoot, "src/ui/components/NameModal.ts").replace(/\\/g, "/")}";
import { TaskNameAutocomplete } from "${path.join(repoRoot, "src/ui/components/TaskNameAutocomplete.ts").replace(/\\/g, "/")}";

// Obsidian attaches DOM convenience helpers on Window/Document/HTMLElement.
function installObsidianDomHelpers(win, doc) {
  win.activeDocument = doc;
  win.activeWindow = win;
  if (!doc.win) {
    Object.defineProperty(doc, "win", { value: win, configurable: true });
  }
  const applyOptions = (el, options) => {
    if (typeof options === "string") {
      el.className = options;
    } else if (options && typeof options === "object") {
      if (options.cls) {
        if (Array.isArray(options.cls)) el.classList.add(...options.cls);
        else el.className = options.cls;
      }
      if (options.text !== undefined) el.textContent = options.text;
      if (options.type !== undefined) el.type = options.type;
      if (options.attr) {
        for (const [k, v] of Object.entries(options.attr)) {
          el.setAttribute(k, String(v));
        }
      }
    }
    return el;
  };
  const makeEl = (tag, options) => applyOptions(doc.createElement(tag), options);
  win.createEl = makeEl;
  win.createDiv = (options) => makeEl("div", options);
  win.createSpan = (options) => makeEl("span", options);
  if (!HTMLElement.prototype.createEl) {
    HTMLElement.prototype.createEl = function (tag, options) {
      const child = makeEl(tag, options);
      this.appendChild(child);
      return child;
    };
  }
  if (!HTMLElement.prototype.createDiv) {
    HTMLElement.prototype.createDiv = function (options) {
      return this.createEl("div", options);
    };
  }
  if (!HTMLElement.prototype.createSpan) {
    HTMLElement.prototype.createSpan = function (options) {
      return this.createEl("span", options);
    };
  }
  if (!HTMLElement.prototype.addClass) {
    HTMLElement.prototype.addClass = function (...classes) {
      this.classList.add(...classes);
    };
  }
  if (!HTMLElement.prototype.removeClass) {
    HTMLElement.prototype.removeClass = function (...classes) {
      this.classList.remove(...classes);
    };
  }
  if (!HTMLElement.prototype.empty) {
    HTMLElement.prototype.empty = function () {
      this.textContent = "";
    };
  }
}

installObsidianDomHelpers(window, document);

const TASK_FOLDER = "TaskChute/Task";
const baseTime = 1700000000000;
const taskFiles = Array.from({ length: 20 }, (_, i) => {
  const num = String(i + 1).padStart(2, "0");
  // Descending modified time gives deterministic order: Task 20 (1st) .. Task 06 (15th).
  return new TFile(
    TASK_FOLDER + "/Task " + num + " 検証.md",
    "Task " + num + " 検証",
    baseTime + (i + 1) * 1000,
  );
});
const taskFolder = new TFolder(TASK_FOLDER, "Task", taskFiles);

const pluginStub = {
  app: {
    vault: {
      getAbstractFileByPath(p) {
        if (p === TASK_FOLDER) return taskFolder;
        return null;
      },
      on() {
        return { off() {} };
      },
      offref() {},
    },
    metadataCache: {
      getFileCache() {
        return { frontmatter: { tags: ["task"], target_date: "2020-01-01" } };
      },
    },
  },
  pathManager: {
    getTaskFolderPath() {
      return TASK_FOLDER;
    },
    getProjectFolderPath() {
      return null;
    },
  },
};

function rectToObj(el) {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return {
    top: Math.round(r.top * 100) / 100,
    bottom: Math.round(r.bottom * 100) / 100,
    left: Math.round(r.left * 100) / 100,
    right: Math.round(r.right * 100) / 100,
    width: Math.round(r.width * 100) / 100,
    height: Math.round(r.height * 100) / 100,
  };
}

let autocompleteInstance = null;
let ready = false;

// The header's top padding is env(safe-area-inset-top).
function safeAreaTop() {
  const header = document.querySelector(".obsidian-app-header");
  return header ? Number.parseFloat(getComputedStyle(header).paddingTop) || 0 : 0;
}

function collectMetrics() {
  const input = document.getElementById("task-name-input");
  const modal = document.querySelector(".taskchute-name-modal");
  const list = document.querySelector(".taskchute-autocomplete-suggestions");
  const items = list ? list.querySelectorAll(".suggestion-item") : [];
  const lastItem = items.length > 0 ? items[items.length - 1] : null;
  const firstItem = items.length > 0 ? items[0] : null;
  const vv = window.visualViewport;
  const bodyStyle = getComputedStyle(document.body);
  const rootStyle = getComputedStyle(document.documentElement);
  return {
    ready,
    bodyClasses: Array.from(document.body.classList),
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    clientHeight: document.documentElement.clientHeight,
    scrollX: window.scrollX,
    scrollY: window.scrollY,
    visualViewport: vv
      ? {
          width: Math.round(vv.width * 100) / 100,
          height: Math.round(vv.height * 100) / 100,
          offsetTop: Math.round(vv.offsetTop * 100) / 100,
          offsetLeft: Math.round(vv.offsetLeft * 100) / 100,
          pageTop: Math.round(vv.pageTop * 100) / 100,
          scale: Math.round(vv.scale * 100) / 100,
        }
      : null,
    keyboardHeightBody: bodyStyle.getPropertyValue("--keyboard-height").trim(),
    keyboardHeightRoot: rootStyle.getPropertyValue("--keyboard-height").trim(),
    tcTaskNameSpace: list ? list.style.getPropertyValue("--tc-task-name-space").trim() : "",
    listPositionCss: list ? getComputedStyle(list).position : "",
    modalRect: rectToObj(modal),
    inputRect: rectToObj(input),
    safeAreaTopCss: safeAreaTop(),
    listRect: rectToObj(list),
    firstItemRect: rectToObj(firstItem),
    lastItemRect: rectToObj(lastItem),
    lastItemText: lastItem ? (lastItem.textContent || "").trim() : "",
    itemCount: items.length,
    listScrollTop: list ? Math.round(list.scrollTop * 100) / 100 : 0,
    listScrollHeight: list ? Math.round(list.scrollHeight * 100) / 100 : 0,
    listClientHeight: list ? Math.round(list.clientHeight * 100) / 100 : 0,
    isVisible: Boolean(autocompleteInstance && autocompleteInstance.isSuggestionsVisible()),
    inputValue: input ? input.value : "",
    isInputFocused: document.activeElement === input,
  };
}

function postMetrics() {
  const payload = collectMetrics();
  window.__tcLastMetrics = payload;
  try {
    window.webkit?.messageHandlers?.tcMetrics?.postMessage(payload);
  } catch {
    // Ignore when opened outside WKWebView
  }
}

window.__tcSimGetMetrics = collectMetrics;
window.__tcSimSetLayout = (layoutClass) => {
  document.body.classList.remove("is-phone", "is-tablet");
  document.body.classList.add("is-mobile", "is-ios", layoutClass === "tablet" ? "is-tablet" : "is-phone");
  const toolbar = document.getElementById("obsidian-mobile-toolbar");
  if (toolbar) {
    toolbar.style.display = layoutClass === "tablet" ? "flex" : "none";
  }
  // Wait two frames after layout class + safe-area-inset-top apply before marking ready
  // so XCUITest always reads the settled input coordinates.
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      ready = true;
      postMetrics();
    });
  });
};
window.__tcSimSetKeyboardHeight = (px) => {
  const value = Math.max(0, Math.round(px)) + "px";
  document.body.style.setProperty("--keyboard-height", value);
  postMetrics();
};

function boot() {
  // Build the real NameModal DOM using the production createNameModal() component.
  const modalHandle = createNameModal({
    app: pluginStub.app,
    title: "新しいタスクを追加",
    label: "タスク名:",
    placeholder: "タスク名を入力",
    submitText: "保存",
    cancelText: "キャンセル",
    closeLabel: "閉じる",
  });
  modalHandle.form.addEventListener("submit", (event) => event.preventDefault());

  const input = modalHandle.input;
  input.id = "task-name-input";
  input.setAttribute("autocomplete", "off");
  input.setAttribute("autocorrect", "off");
  input.setAttribute("autocapitalize", "off");
  input.setAttribute("spellcheck", "false");
  input.blur();

  const advancedToggle = document.createElement("div");
  advancedToggle.className = "advanced-toggle";
  advancedToggle.textContent = "▶ 詳細設定";
  const buttonGroup = modalHandle.form.querySelector(".modal-button-container");
  modalHandle.form.insertBefore(advancedToggle, buttonGroup);

  autocompleteInstance = new TaskNameAutocomplete(
    pluginStub,
    input,
    modalHandle.inputGroup,
    { doc: document, win: window },
  );
  autocompleteInstance.initialize();

  // Leave ready = false until native webView(_:didFinish:) invokes __tcSimSetLayout
  // so safe-area-inset-top and phone/tablet classes have settled before XCUITest taps.
  postMetrics();

  let scheduled = 0;
  const scheduleMetrics = (delay = 50) => {
    if (scheduled) clearTimeout(scheduled);
    scheduled = setTimeout(() => {
      scheduled = 0;
      postMetrics();
    }, delay);
  };

  input.addEventListener("input", () => scheduleMetrics(150));
  input.addEventListener("focus", () => scheduleMetrics(120));
  input.addEventListener("blur", () => scheduleMetrics(250));
  input.addEventListener("autocomplete-selected", () => postMetrics());
  window.addEventListener("resize", () => scheduleMetrics(60));
  window.addEventListener("scroll", () => scheduleMetrics(60), true);
  window.visualViewport?.addEventListener("resize", () => scheduleMetrics(60));
  window.visualViewport?.addEventListener("scroll", () => scheduleMetrics(60));

  // A late safe-area-inset-top moves the input without any event or DOM change.
  let lastSafeAreaTop = safeAreaTop();
  setInterval(() => {
    const top = safeAreaTop();
    if (top === lastSafeAreaTop) return;
    lastSafeAreaTop = top;
    postMetrics();
  }, 100);

  const mo = new MutationObserver(() => scheduleMetrics(60));
  mo.observe(document.body, { childList: true, attributes: true, attributeFilter: ["style", "class"] });
}

function start() {
  try {
    boot();
  } catch (error) {
    // The page of a file is not told more than "Script error." of it.
    window.__tcPageLog?.("boot failed: " + error + " " + String(error?.stack ?? "").replace(/file:\\S*\\//g, ""));
    throw error;
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", start);
} else {
  start();
}
`;

const virtualPlugins = [
  {
    name: "obsidian-shim",
    setup(build) {
      build.onResolve({ filter: /^obsidian$/ }, () => ({
        path: "obsidian",
        namespace: "obsidian-shim",
      }));
      build.onLoad({ filter: /.*/, namespace: "obsidian-shim" }, () => ({
        contents: obsidianShimSource,
        loader: "js",
      }));
    },
  },
];

await esbuild.build({
  stdin: {
    contents: harnessEntrySource,
    resolveDir: repoRoot,
    loader: "ts",
    sourcefile: "ios-sim-harness-entry.ts",
  },
  bundle: true,
  format: "iife",
  target: "safari16",
  tsconfig: path.join(repoRoot, "tsconfig.json"),
  outfile: path.join(outDir, "harness-bundle.js"),
  plugins: virtualPlugins,
});

// Copy the real styles.css unmodified from repo root
fs.copyFileSync(
  path.join(repoRoot, "styles.css"),
  path.join(outDir, "styles.css"),
);

// Tells PageLog.swift what goes wrong in the page, from before anything else is loaded.
const pageLogSource = `
    window.__tcPageLog = (what) => {
      try {
        window.webkit?.messageHandlers?.tcPageLog?.postMessage(String(what).slice(0, 500));
      } catch {
        // Ignore when opened outside WKWebView
      }
    };
    window.__tcPageLog("started, " + document.visibilityState);
    document.addEventListener("readystatechange", () => window.__tcPageLog(document.readyState));
    window.addEventListener("error", (event) => {
      const { target } = event;
      window.__tcPageLog(target instanceof Element
        ? "could not load " + (target.getAttribute("src") || target.getAttribute("href") || target.tagName)
        : "error: " + event.message + " at " + event.lineno + ":" + event.colno);
    }, true);
    window.addEventListener("unhandledrejection", (event) => window.__tcPageLog("unhandled rejection: " + event.reason));
`;

const indexHtml = `<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="utf-8" />
  <script>${pageLogSource}  </script>
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover" />
  <title>TaskChute iOS WKWebView Harness</title>
  <style>
    /* Minimal Obsidian Mobile baseline tokens and modal layout matching Obsidian 1.15.1 */
    :root {
      --safe-area-inset-top: env(safe-area-inset-top, 0px);
      --safe-area-inset-bottom: env(safe-area-inset-bottom, 0px);
    }

    * {
      box-sizing: border-box;
    }

    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      overflow: hidden;
      background-color: #1e2228;
      color: #e6eaf0;
      font-family: -apple-system, BlinkMacSystemFont, "Hiragino Sans", sans-serif;
      -webkit-text-size-adjust: 100%;
    }

    body {
      --background-primary: #1e2228;
      --background-secondary: #262b33;
      --background-modifier-border: #3a414d;
      --background-modifier-hover: #323945;
      --background-modifier-form-field: #191d22;
      --interactive-accent: #5b82d6;
      --interactive-accent-hover: #6d92e2;
      --text-normal: #e6eaf0;
      --text-muted: #9aa3b2;
      --text-on-accent: #ffffff;
      --size-2-2: 4px;
      --size-4-2: 8px;
      --size-4-3: 12px;
      --size-4-4: 16px;
      --icon-m: 18px;
      --touch-size-m: 44px;
      --keyboard-height: 0px;
    }

    .obsidian-app-header {
      position: fixed;
      top: 0;
      left: 0;
      right: 0;
      height: calc(env(safe-area-inset-top, 0px) + 44px);
      padding-top: env(safe-area-inset-top, 0px);
      display: flex;
      align-items: center;
      justify-content: center;
      background: #1a1e24;
      border-bottom: 1px solid var(--background-modifier-border);
      font-size: 16px;
      font-weight: 600;
      z-index: 10;
    }

    /* Obsidian core modal-container: centered on desktop and .is-tablet */
    .modal-container {
      position: fixed;
      inset: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 16px;
      background: rgba(0, 0, 0, 0.45);
      z-index: 50;
    }

    /* Obsidian core .is-phone positions modals near the top below header/safe-area */
    body.is-phone .modal-container {
      align-items: flex-start;
      padding: calc(env(safe-area-inset-top, 0px) + 52px) 12px 12px;
    }

    .modal {
      position: relative;
      width: min(560px, 100%);
      max-height: calc(100vh - 32px);
      overflow-y: auto;
      background: var(--background-secondary);
      border: 1px solid var(--background-modifier-border);
      border-radius: 12px;
      padding: var(--size-4-4);
      box-shadow: 0 8px 30px rgba(0, 0, 0, 0.45);
    }

    .modal-title {
      font-size: 18px;
      font-weight: 600;
      margin: 0 0 14px;
      text-align: center;
    }

    .modal-close-button {
      position: absolute;
      width: 32px;
      height: 32px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.08);
      border: none;
      color: var(--text-normal);
    }

    .form-group {
      display: flex;
      flex-direction: column;
      gap: 6px;
      margin-bottom: 12px;
    }

    .form-label {
      font-size: 14px;
      color: var(--text-normal);
    }

    .form-input {
      width: 100%;
      font-size: 16px;
      padding: 10px 12px;
      border-radius: 8px;
      border: 1px solid var(--background-modifier-border);
      background: var(--background-modifier-form-field);
      color: var(--text-normal);
      outline: none;
    }

    .form-input:focus {
      border-color: var(--interactive-accent);
    }

    .advanced-toggle {
      font-size: 14px;
      color: var(--text-muted);
      margin: 8px 0 14px;
    }

    .modal-button-container {
      display: flex;
      flex-direction: column-reverse;
      gap: 10px;
      margin-top: 8px;
    }

    .modal-button-container button {
      width: 100%;
      padding: 12px;
      border-radius: 8px;
      border: none;
      font-size: 15px;
      font-weight: 600;
    }

    .modal-button-container button.create {
      background: var(--interactive-accent);
      color: var(--text-on-accent);
    }

    .modal-button-container button.cancel {
      background: #3a414d;
      color: var(--text-normal);
    }

    /* Obsidian mobile/tablet floating bottom toolbar pill */
    #obsidian-mobile-toolbar {
      position: fixed;
      left: 50%;
      transform: translateX(-50%);
      bottom: calc(env(safe-area-inset-bottom, 0px) + 12px);
      height: 44px;
      padding: 0 18px;
      border-radius: 22px;
      background: rgba(38, 43, 51, 0.92);
      border: 1px solid var(--background-modifier-border);
      display: none;
      align-items: center;
      gap: 20px;
      font-size: 15px;
      color: var(--text-muted);
      z-index: 40;
      pointer-events: none;
    }
  </style>
  <link rel="stylesheet" href="./styles.css" />
</head>
<body class="is-mobile is-phone is-ios">
  <div class="obsidian-app-header">TaskChute</div>
  <div id="obsidian-mobile-toolbar" aria-hidden="true">
    <span>‹</span><span>›</span><span>🔍</span><span>＋</span><span>[1]</span><span>≡</span>
  </div>
  <script src="./harness-bundle.js"></script>
</body>
</html>
`;

fs.writeFileSync(path.join(outDir, "index.html"), indexHtml, "utf8");
console.log("Built iOS Simulator web harness into", outDir);

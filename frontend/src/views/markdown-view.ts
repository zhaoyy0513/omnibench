// ============================================================================
// Typora-Inspired Markdown Studio (Live Split/Read/Edit + TOC + Right-Click Menu)
// ============================================================================

import { Events } from "@wailsio/runtime";
import { SettingsService, TranslateService } from "../../bindings/omnibench/services";
import { Data as SettingsData } from "../../bindings/omnibench/internal/settings/models";
import { SettingsUpdated } from "../../bindings/events";
import {
    MarkdownHistoryEntry,
    type MarkdownFileEntry,
} from "../../bindings/omnibench/services/models";
import { applyTheme, type ThemeMode } from "../state";
import { byId, copyText, describeError, escapeHtml } from "../utils";
import { openConfirm, showToast } from "../ui/toast-confirm";
import { isTourCompleted, maybeStartOnboarding } from "../ui/onboarding";
import { launchConfetti } from "../ui/confetti";
import { pickAIModel } from "../react/mount";
import {
    getCachedParagraph,
    getDocTransState,
    putCachedParagraph,
    saveDocTransState,
    type PinnedVirtualTrans,
} from "../lib/md-trans-db";
import {
    buildEmbeddedImageMarkdown,
    buildStandaloneHtml,
    cleanExportedBodyHtml,
    deriveExportFilename,
    generateImageAltText,
    isImageMime,
} from "../lib/md-export";

const DRAFT_KEY = "omnibench:md-draft-v1";
const SESSION_KEY = "omnibench:md-session-v1";
const FONT_SCALE_KEY = "omnibench:md-font-scale-v1";
const UNSAVED_DRAFTS_KEY = "omnibench:md-unsaved-drafts-v1";

type MarkdownLayoutMode = "split" | "edit" | "read";

interface FileScrollPos {
    editorScrollTop: number;
    previewScrollTop: number;
    cursorPos: number;
    lastLine: number;
    layoutMode?: MarkdownLayoutMode;
    immersive?: boolean;
}

interface MarkdownSession {
    filePath: string;
    folderPath?: string;
    editorScrollTop: number;
    previewScrollTop: number;
    cursorPos: number;
    lastLine: number;
    layoutMode?: MarkdownLayoutMode;
    tocVisible?: boolean;
    sideTab?: "files" | "history" | "toc";
    filePositions?: Record<string, FileScrollPos>;
}

const WELCOME_MD = `# Poly Deploy · Markdown 笔记

欢迎使用内置的 **Typora 风格 Markdown 查看与编辑器**。你可以随时在这里编写运维手册、发布清单或查看本地 \`.md\` 文档。

> 💡 **右键快捷排版**：在左侧编辑区任意位置 **点击鼠标右键**，即可一键插入 **标题 (H1~H4)**、**字体样式 (加粗 / 斜体 / 字号)**、**<span style="color:#ef4444;">多</span><span style="color:#f59e0b;">彩</span><span style="color:#3b82f6;">文</span><span style="color:#10b981;">字</span><span style="color:#8b5cf6;">颜</span><span style="color:#ec4899;">色</span>**、<mark>荧光高亮</mark>、表格与代码块！

## 快速上手

- [x] 支持顶部切换 **分栏编辑 / 纯编辑 / Typora 阅读** 三种模式
- [x] 支持 **打开本地 .md 文件**、**Ctrl+S 一键保存** 以及直接拖入 \`.md\` 文件
- [ ] 在预览区直接勾选任务列表复选框，会自动同步修改源码

### 常用发布检查表

| 检查项 | 说明 | 状态 |
| :--- | :--- | :--- |
| Maven 打包 | \`mvn package -Dmaven.test.skip=true\` | 已配置 |
| Swarm 滚动更新 | \`docker service update --force --image\` | 生效中 |
| 端口与日志 | 在底部工作台实时跟踪日志 | 就绪 |

\`\`\`bash
# 查看当前 Swarm 服务运行状态
docker service ls
\`\`\`
`;

let currentFilePath = "";
let currentFolderPath = "";
let folderFiles: MarkdownFileEntry[] = [];
let historyEntries: MarkdownHistoryEntry[] = [];
let fileFilterQuery = "";
let isDirty = false;
let tocVisible = true;
let sideTab: "files" | "history" | "toc" = "toc";
let layoutMode: MarkdownLayoutMode = "split";
let immersiveActive = false;
let immersiveMinimized = false;
let onMinimizeImmersiveCb: (() => void) | null = null;
let onRestoreImmersiveCb: (() => void) | null = null;
let sessionSaveTimer: ReturnType<typeof setTimeout> | undefined;

export function setMarkdownCallbacks(cb: {
    onMinimizeImmersive: () => void;
    onRestoreImmersive: () => void;
}) {
    onMinimizeImmersiveCb = cb.onMinimizeImmersive;
    onRestoreImmersiveCb = cb.onRestoreImmersive;
}
let mermaidTimer: ReturnType<typeof setTimeout> | undefined;
let mermaidRenderSeq = 0;
let lbZoom = 1;
let lbPanX = 0;
let lbPanY = 0;

function applyMermaidLightboxTransform() {
    byId("mermaid-lb-stage").style.transform = `translate(${lbPanX}px, ${lbPanY}px) scale(${lbZoom.toFixed(3)})`;
    byId("mmd-lb-zoom-val").textContent = `${Math.round(lbZoom * 100)}%`;
}

function openMermaidLightbox(svgEl: SVGSVGElement) {
    const stage = byId("mermaid-lb-stage");
    stage.innerHTML = "";
    const clone = svgEl.cloneNode(true) as SVGSVGElement;
    // Remove restrictive inline max-width so vector SVG renders sharp at large zoom
    clone.style.maxWidth = "none";
    const vb = clone.viewBox?.baseVal;
    if (vb && vb.width > 0 && vb.height > 0) {
        clone.setAttribute("width", String(Math.round(vb.width)));
        clone.setAttribute("height", String(Math.round(vb.height)));
    }
    stage.appendChild(clone);

    const overlay = byId("mermaid-lightbox");
    overlay.classList.remove("hidden");

    // Auto-compute a comfortable initial zoom that fills up to 84% of viewport
    requestAnimationFrame(() => {
        const vp = byId("mermaid-lb-viewport");
        const sw = stage.offsetWidth || 600;
        const sh = stage.offsetHeight || 400;
        const fitScale = Math.min((vp.clientWidth * 0.86) / sw, (vp.clientHeight * 0.86) / sh);
        lbZoom = Math.min(2.2, Math.max(0.5, Number.isFinite(fitScale) ? fitScale : 1));
        lbPanX = 0;
        lbPanY = 0;
        applyMermaidLightboxTransform();
    });
}

export function closeMermaidLightbox(): boolean {
    const overlay = byId("mermaid-lightbox");
    if (overlay.classList.contains("hidden")) return false;
    overlay.classList.add("hidden");
    byId("mermaid-lb-stage").innerHTML = "";
    return true;
}
let pendingRestoreSession: FileScrollPos | null = null;
let restoringScroll = false;
let restoreScrollTimer: ReturnType<typeof setTimeout> | null = null;
let historySaveSeq = 0;
let livePosRaf = 0;
let lastInteractionSource: "editor-cursor" | "editor-scroll" | "preview-scroll" = "editor-cursor";
let aiOptimizeRunning = false;
const filePositions: Record<string, FileScrollPos> = {};
const unsavedDrafts: Record<string, string> = {};

function loadUnsavedDrafts() {
    try {
        const raw = localStorage.getItem(UNSAVED_DRAFTS_KEY);
        if (!raw) return;
        const parsed = JSON.parse(raw) as Record<string, string>;
        if (!parsed || typeof parsed !== "object") return;
        for (const [k, v] of Object.entries(parsed)) {
            if (typeof v === "string") {
                unsavedDrafts[normalizeFileKey(k)] = v;
            }
        }
    } catch {
        // Ignore corrupted draft store
    }
}

function persistUnsavedDrafts() {
    try {
        localStorage.setItem(UNSAVED_DRAFTS_KEY, JSON.stringify(unsavedDrafts));
    } catch {
        // Ignore storage quota errors (in-memory unsavedDrafts still protects switches!)
    }
}

function stashCurrentUnsavedDraft() {
    if (!currentFilePath || !isDirty) return;
    const ta = document.getElementById("md-textarea") as HTMLTextAreaElement | null;
    if (!ta) return;
    unsavedDrafts[normalizeFileKey(currentFilePath)] = ta.value;
    persistUnsavedDrafts();
}

function clearUnsavedDraft(filePath: string) {
    if (!filePath) return;
    const key = normalizeFileKey(filePath);
    if (key in unsavedDrafts) {
        delete unsavedDrafts[key];
        persistUnsavedDrafts();
    }
}

function hasUnsavedDraft(filePath: string): boolean {
    if (!filePath) return false;
    return normalizeFileKey(filePath) in unsavedDrafts;
}

function migrateUnsavedDraft(oldPath: string, newPath: string) {
    if (!oldPath || !newPath) return;
    const oldKey = normalizeFileKey(oldPath);
    if (oldKey in unsavedDrafts) {
        unsavedDrafts[normalizeFileKey(newPath)] = unsavedDrafts[oldKey];
        delete unsavedDrafts[oldKey];
        persistUnsavedDrafts();
    }
}

function applyContentWithDraftCheck(filePath: string, diskContent: string, ta: HTMLTextAreaElement) {
    const key = normalizeFileKey(filePath);
    const cached = unsavedDrafts[key];
    if (typeof cached === "string" && cached !== diskContent) {
        ta.value = cached;
        isDirty = true;
    } else {
        if (key in unsavedDrafts) {
            clearUnsavedDraft(filePath);
        }
        ta.value = diskContent;
        isDirty = false;
    }
}

function normalizeLayoutMode(mode?: string | null): MarkdownLayoutMode | undefined {
    if (mode === "split" || mode === "edit" || mode === "read") return mode;
    return undefined;
}

function normalizeFileKey(filePath: string): string {
    return filePath.trim().replace(/\//g, "\\").toLowerCase();
}

function getFileState(filePath: string): FileScrollPos | undefined {
    if (!filePath) return undefined;
    const key = normalizeFileKey(filePath);
    const direct = filePositions[key] || filePositions[filePath];
    if (direct) return direct;
    const hist = historyEntries.find((h) => normalizeFileKey(h.path) === key);
    if (!hist) return undefined;
    return {
        editorScrollTop: hist.editorScrollTop || 0,
        previewScrollTop: hist.previewScrollTop || 0,
        cursorPos: hist.cursorPos || 0,
        lastLine: hist.lastLine || 1,
        layoutMode: normalizeLayoutMode(hist.layoutMode),
        immersive: Boolean(hist.immersive),
    };
}

function setFileState(filePath: string, pos: FileScrollPos) {
    if (!filePath) return;
    const key = normalizeFileKey(filePath);
    if (filePath !== key && filePath in filePositions) {
        delete filePositions[filePath];
    }
    filePositions[key] = {
        editorScrollTop: pos.editorScrollTop || 0,
        previewScrollTop: pos.previewScrollTop || 0,
        cursorPos: pos.cursorPos || 0,
        lastLine: pos.lastLine || 1,
        layoutMode: normalizeLayoutMode(pos.layoutMode),
        immersive: typeof pos.immersive === "boolean" ? pos.immersive : undefined,
    };
}

function deleteFileState(filePath: string) {
    if (!filePath) return;
    const key = normalizeFileKey(filePath);
    delete filePositions[key];
    delete filePositions[filePath];
}

function migrateFileState(oldPath: string, newPath: string) {
    if (!oldPath || !newPath) return;
    const prev = getFileState(oldPath);
    deleteFileState(oldPath);
    if (prev) {
        setFileState(newPath, prev);
    }
    const oldKey = normalizeFileKey(oldPath);
    const newName = newPath.split(/[\\/]/).pop() || newPath;
    for (const h of historyEntries) {
        if (normalizeFileKey(h.path) === oldKey) {
            h.path = newPath;
            h.name = newName;
        }
    }
}

function formatLayoutModeBadge(mode?: MarkdownLayoutMode, immersive?: boolean): string {
    if (immersive) {
        const sub = mode === "read" ? "阅读" : mode === "edit" ? "编辑" : mode === "split" ? "分栏" : "";
        return `<span class="md-file-mode-badge is-immersive">${sub ? `沉浸·${sub}` : "沉浸"}</span>`;
    }
    if (mode === "read") return `<span class="md-file-mode-badge mode-read">阅读</span>`;
    if (mode === "edit") return `<span class="md-file-mode-badge mode-edit">编辑</span>`;
    if (mode === "split") return `<span class="md-file-mode-badge mode-split">分栏</span>`;
    return "";
}

function formatLayoutModeLabel(mode?: MarkdownLayoutMode, immersive?: boolean): string {
    const base = mode === "read" ? "阅读模式" : mode === "edit" ? "纯编辑模式" : mode === "split" ? "分栏模式" : "";
    if (immersive) return base ? `沉浸式 · ${base}` : "沉浸式";
    return base;
}

function readSavedSession(): MarkdownSession | null {
    try {
        const raw = localStorage.getItem(SESSION_KEY);
        if (!raw) return null;
        return JSON.parse(raw) as MarkdownSession;
    } catch {
        return null;
    }
}

function computePreviewTopLine(): number {
    const prev = document.getElementById("md-preview-scroll");
    const paper = document.getElementById("md-preview-paper");
    if (!prev || !paper) return 1;
    if (prev.scrollTop <= 2) return 1;
    const prevRect = prev.getBoundingClientRect();
    const nodes = paper.querySelectorAll<HTMLElement>("[data-src-line]");
    let bestLine = 1;
    for (const el of nodes) {
        const rect = el.getBoundingClientRect();
        const lineNum = Number(el.dataset.srcLine) || 1;
        if (rect.bottom - prevRect.top >= 12) {
            bestLine = lineNum;
            break;
        }
        bestLine = lineNum;
    }
    return bestLine;
}

function computeEditorTopLine(ta: HTMLTextAreaElement): number {
    const totalLines = Math.max(1, ta.value.split("\n").length);
    if (ta.scrollTop <= 2) return 1;
    const maxScroll = Math.max(1, ta.scrollHeight - ta.clientHeight);
    if (ta.scrollTop >= maxScroll - 2) return totalLines;
    const style = getComputedStyle(ta);
    const lineHeight = parseFloat(style.lineHeight) || 24;
    const padTop = parseFloat(style.paddingTop) || 0;
    const approx = Math.floor(Math.max(0, ta.scrollTop - padTop) / lineHeight) + 1;
    return Math.min(totalLines, Math.max(1, approx));
}

function computeCurrentLine(ta: HTMLTextAreaElement | null): number {
    if (layoutMode === "read") {
        return computePreviewTopLine();
    }
    if (layoutMode === "split" && lastInteractionSource === "preview-scroll") {
        return computePreviewTopLine();
    }
    if (!ta) return 1;
    if (lastInteractionSource === "editor-scroll") {
        return computeEditorTopLine(ta);
    }
    const cursorPos = ta.selectionStart || 0;
    return ta.value.slice(0, cursorPos).split("\n").length;
}

function captureCurrentScrollPos(): FileScrollPos {
    const ta = document.getElementById("md-textarea") as HTMLTextAreaElement | null;
    const prev = document.getElementById("md-preview-scroll");
    const prevSaved = currentFilePath ? getFileState(currentFilePath) : undefined;

    const editorHidden = layoutMode === "read";
    const previewHidden = layoutMode === "edit";

    const editorScrollTop = editorHidden
        ? (prevSaved?.editorScrollTop || 0)
        : Math.round(ta?.scrollTop || 0);
    const previewScrollTop = previewHidden
        ? (prevSaved?.previewScrollTop || 0)
        : Math.round(prev?.scrollTop || 0);
    const cursorPos = editorHidden
        ? (prevSaved?.cursorPos || 0)
        : (ta?.selectionStart || 0);
    const lastLine = computeCurrentLine(ta);

    return {
        editorScrollTop,
        previewScrollTop,
        cursorPos,
        lastLine,
        layoutMode,
        immersive: immersiveActive,
    };
}

function updateActiveHistorySubInDom(filePath: string, pos: FileScrollPos) {
    const key = normalizeFileKey(filePath);
    const btn = document.querySelector<HTMLButtonElement>(
        `#md-history-list .md-file-item[data-history-key="${CSS.escape(key)}"]`,
    );
    if (!btn) return;
    const sub = btn.querySelector<HTMLElement>(".md-file-item-sub");
    const lineText = pos.lastLine > 1 ? `第 ${pos.lastLine} 行` : "第 1 行";
    if (sub) {
        sub.textContent = `上次停在${lineText}`;
    }
    const modeLabel = formatLayoutModeLabel(pos.layoutMode, pos.immersive);
    btn.title = `${filePath}${modeLabel ? ` · ${modeLabel}` : ""} · 上次停在${lineText}`;
}

function scheduleLiveHistoryPos() {
    if (restoringScroll || !currentFilePath) return;
    if (livePosRaf) return;
    livePosRaf = requestAnimationFrame(() => {
        livePosRaf = 0;
        if (restoringScroll || !currentFilePath) return;
        const pos = captureCurrentScrollPos();
        setFileState(currentFilePath, pos);
        const key = normalizeFileKey(currentFilePath);
        for (const h of historyEntries) {
            if (normalizeFileKey(h.path) === key) {
                h.editorScrollTop = pos.editorScrollTop;
                h.previewScrollTop = pos.previewScrollTop;
                h.cursorPos = pos.cursorPos;
                h.lastLine = pos.lastLine;
                h.layoutMode = pos.layoutMode;
                h.immersive = Boolean(pos.immersive);
                break;
            }
        }
        updateActiveHistorySubInDom(currentFilePath, pos);
    });
}

function saveSessionNow(overridePos?: FileScrollPos) {
    if (sessionSaveTimer) {
        clearTimeout(sessionSaveTimer);
        sessionSaveTimer = undefined;
    }
    const pos = overridePos
        ? {
              editorScrollTop: overridePos.editorScrollTop || 0,
              previewScrollTop: overridePos.previewScrollTop || 0,
              cursorPos: overridePos.cursorPos || 0,
              lastLine: overridePos.lastLine || 1,
              layoutMode: normalizeLayoutMode(overridePos.layoutMode) || layoutMode,
              immersive: typeof overridePos.immersive === "boolean" ? overridePos.immersive : immersiveActive,
          }
        : captureCurrentScrollPos();

    if (currentFilePath) {
        setFileState(currentFilePath, pos);
        const name = currentFilePath.split(/[\\/]/).pop() || currentFilePath;
        const entry = new MarkdownHistoryEntry({
            path: currentFilePath,
            name,
            editorScrollTop: pos.editorScrollTop,
            previewScrollTop: pos.previewScrollTop,
            cursorPos: pos.cursorPos,
            lastLine: pos.lastLine,
            layoutMode: pos.layoutMode,
            immersive: Boolean(pos.immersive),
            openedAt: Date.now(),
        });
        const curKey = normalizeFileKey(currentFilePath);
        historyEntries = [
            entry,
            ...historyEntries.filter((h) => normalizeFileKey(h.path) !== curKey),
        ].slice(0, 10);
        renderHistoryList();

        const seq = ++historySaveSeq;
        void SettingsService.SaveMarkdownHistory(entry)
            .then((list) => {
                if (seq !== historySaveSeq) return;
                historyEntries = Array.isArray(list) ? list : [];
                renderHistoryList();
            })
            .catch(() => {});
    }
    const session: MarkdownSession = {
        filePath: currentFilePath,
        folderPath: currentFolderPath,
        editorScrollTop: pos.editorScrollTop,
        previewScrollTop: pos.previewScrollTop,
        cursorPos: pos.cursorPos,
        lastLine: pos.lastLine,
        layoutMode,
        tocVisible,
        sideTab,
        filePositions,
    };
    try {
        localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    } catch {
        // Ignore storage errors
    }
}

function scheduleSaveSession() {
    if (restoringScroll) return;
    if (sessionSaveTimer) clearTimeout(sessionSaveTimer);
    sessionSaveTimer = setTimeout(() => saveSessionNow(), 180);
}

function applyScrollRestore(pos: FileScrollPos | null) {
    if (!pos) {
        restoringScroll = false;
        return;
    }
    const ta = byId<HTMLTextAreaElement>("md-textarea");
    const prev = byId("md-preview-scroll");
    const applyOnce = () => {
        if (layoutMode !== "edit") {
            prev.scrollTop = pos.previewScrollTop || 0;
        }
        if (layoutMode !== "read") {
            ta.scrollTop = pos.editorScrollTop || 0;
            if (pos.cursorPos > 0 && pos.cursorPos <= ta.value.length) {
                ta.setSelectionRange(pos.cursorPos, pos.cursorPos);
            }
        }
    };

    restoringScroll = true;
    if (restoreScrollTimer) {
        clearTimeout(restoreScrollTimer);
        restoreScrollTimer = null;
    }
    // Apply immediately so scrollTop is accurate right away
    applyOnce();
    // Re-apply after layout/paint settles (handles font/image/DOM reflow)
    requestAnimationFrame(() => {
        applyOnce();
        requestAnimationFrame(() => {
            applyOnce();
            restoreScrollTimer = setTimeout(() => {
                restoringScroll = false;
                restoreScrollTimer = null;
            }, 60);
        });
    });
}

export function onEnterMarkdownView() {
    if (immersiveMinimized) {
        immersiveMinimized = false;
    }
    syncMarkdownImmersiveBody(true);
    if (pendingRestoreSession) {
        const snap = pendingRestoreSession;
        pendingRestoreSession = null;
        applyScrollRestore(snap);
    }
}

export function exitMarkdownImmersive(): boolean {
    if (!immersiveActive || immersiveMinimized) return false;
    setImmersiveMode(false);
    return true;
}

function syncDockThemeButton() {
    const isLight = document.documentElement.getAttribute("data-theme") === "light";
    byId("md-dock-theme-lbl").textContent = isLight ? "切换深色" : "切换浅色";
}

export function syncMarkdownImmersiveBody(inMarkdownView: boolean) {
    const fullscreenOn = inMarkdownView && immersiveActive && !immersiveMinimized;
    document.body.classList.toggle("md-immersive-active", fullscreenOn);
    byId("md-immersive-dock").classList.toggle("hidden", !fullscreenOn);
    if (fullscreenOn) syncDockThemeButton();

    const showPill = !inMarkdownView && immersiveActive && immersiveMinimized;
    const pill = byId("md-immersive-pill");
    pill.classList.toggle("hidden", !showPill);
    if (showPill) {
        const name = currentFilePath
            ? currentFilePath.split(/[\\/]/).pop() || currentFilePath
            : "未命名笔记.md";
        byId("md-pill-name").textContent = name;
    }
}

interface TocEntry {
    level: number;
    text: string;
    id: string;
}

// ============================================================================
// Clean, Safe GFM Markdown Renderer (with safe inline color/font/mark support)
// ============================================================================

function formatInlineEmphasis(text: string): string {
    return text
        .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
        .replace(/(?<![a-zA-Z0-9_])__([^_\n]+)__(?![a-zA-Z0-9_])/g, "<strong>$1</strong>")
        .replace(/~~([^~]+)~~/g, "<del>$1</del>")
        .replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, "<em>$1</em>");
}

function decodeFileUrlForDisplay(rawHref: string): string {
    let s = rawHref.replace(/^file:\/+/i, "");
    try {
        s = decodeURIComponent(s);
    } catch {
        // Ignore malformed URI escapes
    }
    return s;
}

function sanitizeInlineHtml(raw: string): string {
    // Allow only safe formatting tags (<span style="color/font-size">, <mark>, <u>, <sub>, <sup>, <br>)
    const placeholders: string[] = [];
    const stash = (html: string) => {
        const idx = placeholders.length;
        placeholders.push(html);
        return `@@HTML_STASH_${idx}@@`;
    };

    // Linear-time safe inline style validator (zero regex backtracking!)
    let s = raw
        .replace(/<span\s+style="([^"]{1,160})">/gi, (full, styleBody: string) => {
            const parts = styleBody
                .split(";")
                .map((p) => p.trim())
                .filter(Boolean);
            const safe =
                parts.length > 0 &&
                parts.every((p) => /^(color|font-size|background-color)\s*:\s*[#a-zA-Z0-9(),.\s%-]+$/i.test(p));
            return safe ? stash(full) : full;
        })
        .replace(/<\/span>/gi, () => stash("</span>"))
        .replace(/<(mark|u|sub|sup)>/gi, (m) => stash(m.toLowerCase()))
        .replace(/<\/(mark|u|sub|sup)>/gi, (m) => stash(m.toLowerCase()))
        .replace(/<br\s*\/?>/gi, () => stash("<br/>"));

    s = escapeHtml(s);

    // 1. Stash inline code spans FIRST so *, _, [], () inside code are never touched
    s = s.replace(/``([^`]+?)``/g, (_, code: string) => stash(`<code>${code.trim()}</code>`));
    s = s.replace(/`([^`\n]+)`/g, (_, code: string) => stash(`<code>${code}</code>`));

    // 2. Images (http/https/data:image)
    s = s.replace(/!\[([^\]]*)\]\((https?:\/\/[^\s)]+|data:image\/[^\s)]+)\)/g, (_, alt: string, url: string) =>
        stash(`<img src="${url}" alt="${alt}"/>`),
    );

    // 3. Links: http(s), mailto, file:///, #anchor, and relative paths (stashed so URLs with _ or * are untouched)
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+(?:\([^)\s]*\)[^)\s]*)*)\)/g, (full, label: string, href: string) => {
        const trimmedHref = href.trim();
        const lower = trimmedHref.toLowerCase();
        if (lower.startsWith("javascript:") || lower.startsWith("vbscript:") || lower.startsWith("data:")) {
            return full;
        }
        const renderedLabel = formatInlineEmphasis(label);
        if (lower.startsWith("http://") || lower.startsWith("https://") || lower.startsWith("mailto:")) {
            return stash(`<a href="${trimmedHref}" data-ext-url="${trimmedHref}" title="${trimmedHref}">${renderedLabel}</a>`);
        }
        if (lower.startsWith("file://")) {
            const displayPath = escapeHtml(decodeFileUrlForDisplay(trimmedHref));
            return stash(`<a href="#" data-file-url="${trimmedHref}" title="${displayPath}">${renderedLabel}</a>`);
        }
        if (trimmedHref.startsWith("#")) {
            return stash(`<a href="${trimmedHref}" data-anchor="${trimmedHref.slice(1)}">${renderedLabel}</a>`);
        }
        return stash(`<a href="#" data-rel-link="${trimmedHref}" title="${trimmedHref}">${renderedLabel}</a>`);
    });

    // 4. Bold, italic, strikethrough
    s = formatInlineEmphasis(s);

    // 5. Restore stashed placeholders (multi-pass so link labels containing inline code restore cleanly)
    for (let pass = 0; pass < 4 && s.includes("@@HTML_STASH_"); pass++) {
        s = s.replace(/@@HTML_STASH_(\d+)@@/g, (_, idx) => placeholders[Number(idx)] || "");
    }
    return s;
}

const ALERT_META: Record<string, { cls: string; icon: string; title: string }> = {
    NOTE: { cls: "md-alert-note", icon: "ℹ", title: "说明" },
    TIP: { cls: "md-alert-tip", icon: "💡", title: "提示" },
    IMPORTANT: { cls: "md-alert-important", icon: "📌", title: "重要" },
    WARNING: { cls: "md-alert-warning", icon: "⚠", title: "注意" },
    CAUTION: { cls: "md-alert-caution", icon: "⛔", title: "警示" },
};

function countIndent(line: string): number {
    let n = 0;
    for (let k = 0; k < line.length; k++) {
        if (line[k] === " ") n += 1;
        else if (line[k] === "\t") n += 2;
        else break;
    }
    return n;
}

interface ParsedListMarker {
    indent: number;
    type: "ul" | "ol";
    taskChecked: boolean | null;
    content: string;
}

function matchListMarker(line: string): ParsedListMarker | null {
    const indent = countIndent(line);
    const trimmed = line.slice(line.search(/\S|$/));
    const taskM = trimmed.match(/^[-*+]\s+\[([ xX])\]\s+(.*)$/);
    if (taskM) {
        return {
            indent,
            type: "ul",
            taskChecked: taskM[1].toLowerCase() === "x",
            content: taskM[2],
        };
    }
    const ulM = trimmed.match(/^[-*+]\s+(.*)$/);
    if (ulM) {
        return { indent, type: "ul", taskChecked: null, content: ulM[1] };
    }
    const olM = trimmed.match(/^\d+[.)]\s+(.*)$/);
    if (olM) {
        return { indent, type: "ol", taskChecked: null, content: olM[1] };
    }
    return null;
}

function parseListBlock(
    lines: string[],
    startIdx: number,
    baseLineOffset: number,
    minIndent: number,
    listType: "ul" | "ol",
): { html: string; nextIdx: number } {
    const items: string[] = [];
    let i = startIdx;
    const listSrcLine = baseLineOffset + startIdx + 1;

    while (i < lines.length) {
        if (!lines[i].trim()) {
            // Look ahead past blank lines to see if the same list continues
            let peek = i + 1;
            while (peek < lines.length && !lines[peek].trim()) peek++;
            const nextM = peek < lines.length ? matchListMarker(lines[peek]) : null;
            if (nextM && nextM.indent >= minIndent && (nextM.indent > minIndent || nextM.type === listType)) {
                i = peek;
            } else {
                break;
            }
        }

        const m = matchListMarker(lines[i]);
        if (!m || m.indent < minIndent || (m.indent === minIndent && m.type !== listType)) {
            break;
        }
        if (m.indent > minIndent) {
            // Shouldn't happen at top of loop unless indented oddly; attach to previous item if possible
            const sub = parseListBlock(lines, i, baseLineOffset, m.indent, m.type);
            if (items.length > 0) {
                items[items.length - 1] = items[items.length - 1].replace(/<\/li>$/, `${sub.html}</li>`);
            } else {
                items.push(`<li data-src-line="${baseLineOffset + i + 1}">${sub.html}</li>`);
            }
            i = sub.nextIdx;
            continue;
        }

        const itemLineIdx = baseLineOffset + i;
        const itemSrcLine = itemLineIdx + 1;
        const bodyParts: string[] = [sanitizeInlineHtml(m.content)];
        const nestedBlocks: string[] = [];
        i++;

        // Collect nested sub-lists, indented code fences, or continuation lines belonging to this list item
        while (i < lines.length) {
            if (!lines[i].trim()) {
                let peek = i + 1;
                while (peek < lines.length && !lines[peek].trim()) peek++;
                if (peek >= lines.length) break;
                const peekIndent = countIndent(lines[peek]);
                const peekMarker = matchListMarker(lines[peek]);
                if (peekMarker && peekMarker.indent > m.indent) {
                    i = peek;
                    continue;
                }
                if (!peekMarker && peekIndent >= m.indent + 2) {
                    i = peek;
                    continue;
                }
                break;
            }

            const nextIndent = countIndent(lines[i]);
            const nextM = matchListMarker(lines[i]);
            if (nextM) {
                if (nextM.indent > m.indent) {
                    const sub = parseListBlock(lines, i, baseLineOffset, nextM.indent, nextM.type);
                    nestedBlocks.push(sub.html);
                    i = sub.nextIdx;
                    continue;
                }
                // Sibling or parent list item
                break;
            }

            // Indented fenced code block inside a list item
            const trimmedLine = lines[i].trim();
            if (nextIndent >= m.indent + 2 && /^```([a-zA-Z0-9_+-]*)\s*$/.test(trimmedLine)) {
                const fenceM = trimmedLine.match(/^```([a-zA-Z0-9_+-]*)\s*$/);
                const lang = (fenceM?.[1] || "text").toLowerCase();
                const codeSrcLine = baseLineOffset + i + 1;
                const codeLines: string[] = [];
                i++;
                while (i < lines.length && !lines[i].trim().match(/^```\s*$/)) {
                    codeLines.push(lines[i].replace(new RegExp(`^ {0,${nextIndent}}`), ""));
                    i++;
                }
                if (i < lines.length) i++;
                const codeText = codeLines.join("\n");
                nestedBlocks.push(
                    `<div class="md-code-block" data-src-line="${codeSrcLine}"><div class="md-code-head"><span>${escapeHtml(lang)}</span><button type="button" class="btn btn-ghost btn-xs md-copy-code" data-code="${encodeURIComponent(codeText)}">复制</button></div><pre><code>${escapeHtml(codeText)}</code></pre></div>`,
                );
                continue;
            }

            // Continuation line indented under the list item
            if (nextIndent >= m.indent + 2) {
                bodyParts.push(sanitizeInlineHtml(trimmedLine));
                i++;
                continue;
            }
            break;
        }

        const innerHtml = `${bodyParts.join("<br/>")}${nestedBlocks.join("")}`;
        if (m.taskChecked !== null) {
            items.push(
                `<li class="md-task-item" data-src-line="${itemSrcLine}"><input type="checkbox" data-task-line="${itemLineIdx}" ${m.taskChecked ? "checked" : ""}/><span>${innerHtml}</span></li>`,
            );
        } else {
            items.push(`<li data-src-line="${itemSrcLine}">${innerHtml}</li>`);
        }
    }

    const tag = listType === "ol" ? "ol" : "ul";
    return { html: `<${tag} data-src-line="${listSrcLine}">${items.join("")}</${tag}>`, nextIdx: i };
}

function renderMarkdownBlocks(
    lines: string[],
    baseLineOffset: number,
    toc: TocEntry[] | null,
): string {
    const out: string[] = [];
    let i = 0;

    while (i < lines.length) {
        const line = lines[i];

        // Blank line
        if (!line.trim()) {
            i++;
            continue;
        }

        const prevI = i;
        const srcLine = baseLineOffset + prevI + 1;

        // Fenced code block ```lang (including live Mermaid diagrams!)
        const fence = line.match(/^\s*```([a-zA-Z0-9_+-]*)\s*$/);
        if (fence) {
            const lang = (fence[1] || "text").toLowerCase();
            const codeLines: string[] = [];
            i++;
            while (i < lines.length && !lines[i].match(/^\s*```\s*$/)) {
                codeLines.push(lines[i]);
                i++;
            }
            if (i < lines.length) i++; // skip closing ```
            const codeText = codeLines.join("\n");
            if (lang === "mermaid") {
                out.push(
                    `<div class="md-mermaid-block" data-src-line="${srcLine}"><div class="md-code-head"><span>mermaid · 点击图表可全屏放大</span><div style="display:flex;gap:5px;"><button type="button" class="btn btn-ghost btn-xs md-zoom-mermaid">🔍 放大查看</button><button type="button" class="btn btn-ghost btn-xs md-copy-code" data-code="${encodeURIComponent(codeText)}">复制源码</button></div></div><div class="md-mermaid-render" title="点击全屏放大与拖动查看" data-mermaid="${encodeURIComponent(codeText)}"><span class="status-meta">正在渲染 Mermaid 图表…</span></div></div>`,
                );
            } else {
                out.push(
                    `<div class="md-code-block" data-src-line="${srcLine}"><div class="md-code-head"><span>${escapeHtml(lang)}</span><button type="button" class="btn btn-ghost btn-xs md-copy-code" data-code="${encodeURIComponent(codeText)}">复制</button></div><pre><code>${escapeHtml(codeText)}</code></pre></div>`,
                );
            }
            continue;
        }

        // Headings H1..H6 (supports empty in-progress heading like `# ` without freezing!)
        const heading = line.match(/^(#{1,6})\s+(.*)$/);
        if (heading) {
            const level = heading[1].length;
            const rawText = heading[2].trim();
            const plainText = rawText.replace(/<[^>]+>/g, "").replace(/[*_`~]/g, "");
            const id = toc ? `md-h-${toc.length + 1}` : `md-qh-${srcLine}`;
            if (toc && level <= 4 && plainText) {
                toc.push({ level, text: plainText, id });
            }
            out.push(`<h${level} id="${id}" data-src-line="${srcLine}">${rawText ? sanitizeInlineHtml(rawText) : "&nbsp;"}</h${level}>`);
            i++;
            continue;
        }

        // Horizontal rule
        if (/^(\*\s*\*\s*\*+|-\s*-\s*-+|_\s*_\s*_+)\s*$/.test(line.trim())) {
            out.push(`<hr data-src-line="${srcLine}"/>`);
            i++;
            continue;
        }

        // Blockquote & GitHub Alerts (> [!NOTE] / [!TIP] / [!IMPORTANT] / [!WARNING] / [!CAUTION])
        if (line.trim().startsWith(">")) {
            const bqStart = i;
            const bqLines: string[] = [];
            while (i < lines.length && lines[i].trim().startsWith(">")) {
                bqLines.push(lines[i].replace(/^\s*>\s?/, ""));
                i++;
            }
            const alertM = bqLines[0]?.trim().match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]$/i);
            if (alertM) {
                const meta = ALERT_META[alertM[1].toUpperCase()] || ALERT_META.NOTE;
                const innerHtml = renderMarkdownBlocks(bqLines.slice(1), baseLineOffset + bqStart + 1, null);
                out.push(
                    `<div class="md-alert ${meta.cls}" data-src-line="${srcLine}"><div class="md-alert-title"><span>${meta.icon}</span><span>${meta.title}</span></div><div class="md-alert-body">${innerHtml}</div></div>`,
                );
            } else {
                const innerHtml = renderMarkdownBlocks(bqLines, baseLineOffset + bqStart, null);
                out.push(`<blockquote data-src-line="${srcLine}">${innerHtml}</blockquote>`);
            }
            continue;
        }

        // GFM Table (header + separator)
        if (
            line.includes("|") &&
            i + 1 < lines.length &&
            /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])
        ) {
            const splitRow = (r: string) =>
                r
                    .trim()
                    .replace(/^\|/, "")
                    .replace(/\|$/, "")
                    .split(/(?<!\\)\|/)
                    .map((c) => c.replace(/\\\|/g, "|").trim());
            const headers = splitRow(line);
            i += 2; // skip header + separator
            const bodyRows: string[][] = [];
            while (i < lines.length && lines[i].includes("|") && lines[i].trim() !== "") {
                bodyRows.push(splitRow(lines[i]));
                i++;
            }
            const thead = `<thead><tr>${headers.map((h) => `<th>${sanitizeInlineHtml(h)}</th>`).join("")}</tr></thead>`;
            const tbody = `<tbody>${bodyRows
                .map((row) => `<tr>${headers.map((_, idx) => `<td>${sanitizeInlineHtml(row[idx] || "")}</td>`).join("")}</tr>`)
                .join("")}</tbody>`;
            out.push(`<div class="md-table-wrap" data-src-line="${srcLine}"><table>${thead}${tbody}</table></div>`);
            continue;
        }

        // Nested Unordered / Ordered / Task list
        const listM = matchListMarker(line);
        if (listM) {
            const parsed = parseListBlock(lines, i, baseLineOffset, listM.indent, listM.type);
            out.push(parsed.html);
            i = parsed.nextIdx > i ? parsed.nextIdx : i + 1;
            continue;
        }

        // Paragraph (with guaranteed forward progress so malformed/in-progress syntax can NEVER loop!)
        const pLines: string[] = [];
        while (
            i < lines.length &&
            lines[i].trim() !== "" &&
            !/^(#{1,6}\s|\s*```|\s*>\s?)/.test(lines[i]) &&
            !matchListMarker(lines[i]) &&
            !/^(\*\s*\*\s*\*+|-\s*-\s*-+|_\s*_\s*_+)\s*$/.test(lines[i].trim())
        ) {
            pLines.push(lines[i]);
            i++;
        }
        if (pLines.length === 0 && i === prevI) {
            pLines.push(lines[i]);
            i++;
        }
        out.push(`<p data-src-line="${srcLine}">${pLines.map(sanitizeInlineHtml).join("<br/>")}</p>`);
    }

    return out.join("\n");
}

function renderMarkdownToHtml(md: string): { html: string; toc: TocEntry[] } {
    const lines = md.replace(/\r\n/g, "\n").split("\n");
    const toc: TocEntry[] = [];
    const html = renderMarkdownBlocks(lines, 0, toc);
    return { html, toc };
}

// ============================================================================
// Editor Selection Helpers (for Right-Click Commands & Shortcuts)
// ============================================================================

function wrapSelection(prefix: string, suffix: string, placeholder: string) {
    const ta = byId<HTMLTextAreaElement>("md-textarea");
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const selected = ta.value.slice(start, end) || placeholder;
    const replacement = prefix + selected + suffix;
    ta.setRangeText(replacement, start, end, "select");
    ta.focus();
    // Select inner text if placeholder was used
    if (start === end) {
        ta.setSelectionRange(start + prefix.length, start + prefix.length + selected.length);
    }
    onEditorChanged();
}

function prefixCurrentLines(prefix: string, stripHeading = false) {
    const ta = byId<HTMLTextAreaElement>("md-textarea");
    const val = ta.value;
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const lineStart = val.lastIndexOf("\n", start - 1) + 1;
    let lineEnd = val.indexOf("\n", end);
    if (lineEnd < 0) lineEnd = val.length;

    const block = val.slice(lineStart, lineEnd);
    const updated = block
        .split("\n")
        .map((l) => {
            const cleaned = stripHeading ? l.replace(/^#{1,6}\s+/, "") : l;
            return prefix + cleaned;
        })
        .join("\n");
    ta.setRangeText(updated, lineStart, lineEnd, "end");
    ta.focus();
    onEditorChanged();
}

function insertBlock(snippet: string) {
    const ta = byId<HTMLTextAreaElement>("md-textarea");
    const pos = ta.selectionEnd;
    const needLead = pos > 0 && ta.value[pos - 1] !== "\n" ? "\n\n" : "";
    ta.setRangeText(needLead + snippet + "\n", pos, pos, "end");
    ta.focus();
    onEditorChanged();
}

// ============================================================================
// UI State Sync, File Open/Save & Context Menu
// ============================================================================

function updateFileHeaderUI() {
    const name = currentFilePath
        ? currentFilePath.split(/[\\/]/).pop() || currentFilePath
        : "未命名笔记.md";
    byId("md-file-name").textContent = name;
    byId("md-file-pill").title = currentFilePath || "未保存到磁盘（自动暂存草稿）";
    byId("md-dirty-dot").classList.toggle("hidden", !isDirty);
}

async function renderMermaidBlocksNow(paper: HTMLElement) {
    const nodes = Array.from(paper.querySelectorAll<HTMLElement>(".md-mermaid-render"));
    if (nodes.length === 0) return;

    const mySeq = ++mermaidRenderSeq;
    try {
        const mod = await import("mermaid");
        const mermaid = mod.default;
        if (mySeq !== mermaidRenderSeq) return;

        const isDark = document.documentElement.getAttribute("data-theme") !== "light";
        mermaid.initialize({
            startOnLoad: false,
            theme: isDark ? "dark" : "default",
            securityLevel: "loose",
            fontSize: 13,
            fontFamily: "Inter, PingFang SC, Microsoft YaHei, sans-serif",
            flowchart: {
                htmlLabels: true,
                useMaxWidth: true,
                padding: 14,
            },
        });

        for (let idx = 0; idx < nodes.length; idx++) {
            if (mySeq !== mermaidRenderSeq) return;
            const host = nodes[idx];
            const src = decodeURIComponent(host.dataset.mermaid || "").trim();
            if (!src) continue;
            try {
                const uid = `mmd_${mySeq}_${idx}_${Date.now()}`;
                const { svg } = await mermaid.render(uid, src);
                if (mySeq !== mermaidRenderSeq) return;
                host.innerHTML = svg;
            } catch (err) {
                host.innerHTML = `<div class="md-mermaid-err">Mermaid 语法渲染失败：${escapeHtml(describeError(err))}</div>`;
            }
        }
    } catch (err) {
        for (const host of nodes) {
            host.innerHTML = `<div class="md-mermaid-err">加载 Mermaid 渲染引擎失败：${escapeHtml(describeError(err))}</div>`;
        }
    }
}

function scheduleMermaidRender(paper: HTMLElement, immediate = false) {
    if (mermaidTimer) clearTimeout(mermaidTimer);
    if (!paper.querySelector(".md-mermaid-render")) return;
    if (immediate) {
        void renderMermaidBlocksNow(paper);
    } else {
        mermaidTimer = setTimeout(() => void renderMermaidBlocksNow(paper), 220);
    }
}

function renderMarkdownPreview(immediateMermaid = false, skipVirtualRestore = false) {
    // Cancel any in-flight virtual document translation when content changes/switches
    docTranslateSeq++;
    docTranslateActive = false;
    docTranslateUseAI = isDocAIEnabled();
    syncDocTranslateButtons();
    const ta = byId<HTMLTextAreaElement>("md-textarea");
    const text = ta.value;
    const { html, toc } = renderMarkdownToHtml(text);

    const paper = byId("md-preview-paper");
    paper.innerHTML =
        html || `<p style="color:var(--text-faint);text-align:center;margin-top:60px;">左侧输入 Markdown 或拖入 .md 文件，实时呈现纯净阅读排版…</p>`;
    scheduleMermaidRender(paper, immediateMermaid);

    // Update word / line stats
    const chars = text.replace(/\s/g, "").length;
    const lines = text ? text.split("\n").length : 0;
    byId("md-stats-pill").textContent = `${chars} 字 · ${lines} 行`;

    // Render Outline TOC
    const tocList = byId("md-toc-list");
    tocList.innerHTML = "";
    activeTocId = "";
    if (toc.length === 0) {
        tocList.innerHTML = `<div class="status-meta" style="padding:10px 8px;font-size:11.5px;">暂无标题大纲</div>`;
    } else {
        for (const item of toc) {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = `md-toc-item lvl-${item.level}`;
            btn.dataset.tocId = item.id;
            btn.textContent = item.text;
            btn.title = item.text;
            btn.addEventListener("click", () => {
                tocClickLockUntil = Date.now() + 480;
                setActiveTocHeading(item.id, false);
                const target = document.getElementById(item.id);
                if (target) {
                    const scroller = byId("md-preview-scroll");
                    const top =
                        target.getBoundingClientRect().top -
                        scroller.getBoundingClientRect().top +
                        scroller.scrollTop -
                        16;
                    scroller.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
                }
            });
            tocList.appendChild(btn);
        }
        requestAnimationFrame(() => syncTocFromPreviewScroll());
    }

    // Restore persisted virtual translations for this document (skipped during rapid typing for 60fps smoothness)
    const myDocKey = currentDocTransKey();
    const myRestoreSeq = docTranslateSeq;
    if (!skipVirtualRestore && text.trim() && myDocKey) {
        void restoreVirtualTranslationsForDoc(myDocKey, myRestoreSeq);
    }
}

let activeTocId = "";
let tocClickLockUntil = 0;
let tocSpyRaf = 0;

function setActiveTocHeading(id: string, scrollTocIntoView: boolean) {
    if (!id || id === activeTocId) return;
    activeTocId = id;
    const tocList = document.getElementById("md-toc-list");
    if (!tocList) return;

    let activeBtn: HTMLElement | null = null;
    tocList.querySelectorAll<HTMLElement>(".md-toc-item").forEach((el) => {
        const isMatch = el.dataset.tocId === id;
        el.classList.toggle("active", isMatch);
        if (isMatch) activeBtn = el;
    });

    if (scrollTocIntoView && activeBtn) {
        const btn = activeBtn as HTMLElement;
        const listRect = tocList.getBoundingClientRect();
        if (listRect.height <= 0) return; // TOC tab currently hidden; will sync when visible
        const btnRect = btn.getBoundingClientRect();
        const pad = 28;
        if (btnRect.top < listRect.top + pad || btnRect.bottom > listRect.bottom - pad) {
            const targetTop =
                btn.offsetTop - tocList.offsetTop - tocList.clientHeight / 2 + btn.offsetHeight / 2;
            tocList.scrollTo({ top: Math.max(0, targetTop), behavior: "smooth" });
        }
    }
}

function syncTocFromPreviewScroll() {
    if (Date.now() < tocClickLockUntil) return;
    const scroller = document.getElementById("md-preview-scroll");
    const paper = document.getElementById("md-preview-paper");
    if (!scroller || !paper) return;

    const headings = Array.from(paper.querySelectorAll<HTMLElement>("h1[id], h2[id], h3[id], h4[id]"));
    if (headings.length === 0) return;

    const scrollerRect = scroller.getBoundingClientRect();
    // If scrolled right to the bottom, activate the last heading
    if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 12) {
        setActiveTocHeading(headings[headings.length - 1].id, true);
        return;
    }

    const threshold = scrollerRect.top + 88;
    let current = headings[0].id;
    for (const h of headings) {
        if (h.getBoundingClientRect().top <= threshold) {
            current = h.id;
        } else {
            break;
        }
    }
    setActiveTocHeading(current, true);
}

function scheduleTocScrollSpy() {
    if (tocSpyRaf) return;
    tocSpyRaf = requestAnimationFrame(() => {
        tocSpyRaf = 0;
        syncTocFromPreviewScroll();
    });
}

let editorRenderTimer: ReturnType<typeof setTimeout> | null = null;

function onEditorChanged() {
    const wasDirty = isDirty;
    isDirty = true;
    const val = byId<HTMLTextAreaElement>("md-textarea").value;
    if (currentFilePath) {
        unsavedDrafts[normalizeFileKey(currentFilePath)] = val;
        persistUnsavedDrafts();
    }
    updateFileHeaderUI();
    if (!wasDirty && currentFilePath) {
        renderFolderFilesList();
        renderHistoryList();
    }
    if (editorRenderTimer) clearTimeout(editorRenderTimer);
    editorRenderTimer = setTimeout(() => {
        editorRenderTimer = null;
        renderMarkdownPreview(false, true);
    }, 50);
    try {
        localStorage.setItem(DRAFT_KEY, val);
    } catch {
        // Ignore storage quota
    }
}

function setLayoutMode(mode: MarkdownLayoutMode, persist = true) {
    layoutMode = mode;
    const panes = byId("md-panes");
    panes.classList.toggle("mode-edit", mode === "edit");
    panes.classList.toggle("mode-read", mode === "read");
    for (const m of ["split", "edit", "read"] as const) {
        byId(`md-mode-${m}`).classList.toggle("active", !immersiveActive && m === mode);
        byId(`md-dock-${m}`).classList.toggle("active", m === mode);
    }
    if (persist) {
        if (currentFilePath) {
            const existing = getFileState(currentFilePath) || captureCurrentScrollPos();
            setFileState(currentFilePath, { ...existing, layoutMode: mode });
            const key = normalizeFileKey(currentFilePath);
            for (const h of historyEntries) {
                if (normalizeFileKey(h.path) === key) {
                    h.layoutMode = mode;
                    break;
                }
            }
            renderFolderFilesList();
            renderHistoryList();
        }
        scheduleSaveSession();
    }
}

function syncSidebarTabsUI() {
    byId("md-toc-panel").classList.toggle("hidden", !tocVisible);
    byId("md-btn-toc").classList.toggle("active", tocVisible);

    byId("md-side-tab-files").classList.toggle("active", sideTab === "files");
    byId("md-side-tab-history").classList.toggle("active", sideTab === "history");
    byId("md-side-tab-toc").classList.toggle("active", sideTab === "toc");
    byId("md-files-pane").classList.toggle("hidden", sideTab !== "files");
    byId("md-history-pane").classList.toggle("hidden", sideTab !== "history");
    byId("md-toc-pane").classList.toggle("hidden", sideTab !== "toc");

    const dockToggleSide = document.getElementById("md-dock-toggle-side");
    const dockSideLbl = document.getElementById("md-dock-side-lbl");
    if (dockToggleSide) dockToggleSide.classList.toggle("active", tocVisible);
    if (dockSideLbl) dockSideLbl.textContent = tocVisible ? "隐藏侧栏" : "显示侧栏";
}

function setSideTab(tab: "files" | "history" | "toc", ensureVisible = true) {
    sideTab = tab;
    if (ensureVisible) tocVisible = true;
    syncSidebarTabsUI();
    if (tab === "toc") {
        activeTocId = "";
        requestAnimationFrame(() => syncTocFromPreviewScroll());
    }
    scheduleSaveSession();
}

function renderHistoryList() {
    const listEl = byId("md-history-list");
    byId("md-history-count").textContent = String(historyEntries.length);
    listEl.innerHTML = "";

    if (historyEntries.length === 0) {
        listEl.innerHTML = `<div class="status-meta" style="padding:18px 10px;text-align:center;line-height:1.6;">暂无历史阅读记录<br/>打开任意本地 .md 后会自动记录在此</div>`;
        return;
    }

    for (const item of historyEntries) {
        const row = document.createElement("div");
        row.className = "md-history-row";

        const btn = document.createElement("button");
        btn.type = "button";
        const isActive =
            currentFilePath !== "" &&
            currentFilePath.toLowerCase() === item.path.toLowerCase();
        const itemMode =
            normalizeLayoutMode(item.layoutMode) ||
            normalizeLayoutMode(getFileState(item.path)?.layoutMode);
        const itemImmersive =
            typeof item.immersive === "boolean"
                ? item.immersive
                : Boolean(getFileState(item.path)?.immersive);
        const modeLabel = formatLayoutModeLabel(itemMode, itemImmersive);
        const lineNum = item.lastLine > 0 ? item.lastLine : 1;
        const dirtyDot = hasUnsavedDraft(item.path)
            ? `<span class="md-file-dirty-dot" title="有未保存的编辑"></span>`
            : "";
        btn.className = `md-file-item ${isActive ? "active" : ""}`;
        btn.dataset.historyKey = normalizeFileKey(item.path);
        btn.title = `${item.path}${modeLabel ? ` · ${modeLabel}` : ""} · 上次停在第 ${lineNum} 行${dirtyDot ? " · 未保存" : ""}`;
        btn.innerHTML = `
            <div class="md-file-item-head">
                ${dirtyDot}
                <span class="md-file-item-name">${escapeHtml(item.name)}</span>
                ${formatLayoutModeBadge(itemMode, itemImmersive)}
            </div>
            <span class="md-file-item-sub">上次停在第 ${lineNum} 行</span>
        `;
        btn.addEventListener("click", () => {
            void openMarkdownPath(item.path);
        });
        btn.addEventListener("contextmenu", (e) => {
            e.preventDefault();
            openFileContextMenu(item.path, item.name, e.clientX, e.clientY);
        });

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "md-history-del";
        delBtn.title = "从历史记录移除";
        delBtn.textContent = "×";
        delBtn.addEventListener("click", async (e) => {
            e.stopPropagation();
            try {
                historyEntries = await SettingsService.RemoveMarkdownHistory(item.path);
                renderHistoryList();
            } catch {
                // Ignore
            }
        });

        row.append(btn, delBtn);
        listEl.appendChild(row);
    }
}

function setTocVisible(show: boolean) {
    tocVisible = show;
    syncSidebarTabsUI();
    scheduleSaveSession();
}

let selectedDirPath = "";

function formatShortModTime(ms?: number): string {
    if (!ms || ms <= 0) return "";
    const d = new Date(ms);
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    if (
        d.getFullYear() === now.getFullYear() &&
        d.getMonth() === now.getMonth() &&
        d.getDate() === now.getDate()
    ) {
        return `今天 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }
    const yest = new Date(now);
    yest.setDate(now.getDate() - 1);
    if (
        d.getFullYear() === yest.getFullYear() &&
        d.getMonth() === yest.getMonth() &&
        d.getDate() === yest.getDate()
    ) {
        return `昨天 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }
    if (d.getFullYear() === now.getFullYear()) {
        return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function buildPathBreadcrumbs(folderPath: string): Array<{ label: string; path: string }> {
    const clean = folderPath.trim().replace(/[\\/]+$/, "");
    if (!clean) return [];
    const sep = clean.includes("\\") ? "\\" : "/";
    const parts = clean.split(/[\\/]+/).filter(Boolean);
    const out: Array<{ label: string; path: string }> = [];
    let acc = "";
    for (let idx = 0; idx < parts.length; idx++) {
        const seg = parts[idx];
        if (idx === 0 && /^[a-zA-Z]:$/.test(seg)) {
            acc = `${seg}\\`;
            out.push({ label: seg, path: acc });
        } else if (idx === 0 && folderPath.startsWith("/")) {
            acc = `/${seg}`;
            out.push({ label: seg, path: acc });
        } else {
            acc = acc.endsWith(sep) ? `${acc}${seg}` : `${acc}${sep}${seg}`;
            out.push({ label: seg, path: acc });
        }
    }
    return out;
}

function renderPathBreadcrumbs() {
    const crumbsEl = byId("md-path-crumbs");
    const upBtn = byId<HTMLButtonElement>("md-btn-parent-folder");
    const barEl = byId("md-path-bar");

    if (!currentFolderPath) {
        crumbsEl.innerHTML = `<span class="md-path-empty">未打开文件夹</span>`;
        upBtn.disabled = true;
        barEl.title = "点击「打开文件夹」或点击右侧编辑图标输入路径";
        return;
    }

    const parent = parentDirOf(currentFolderPath);
    upBtn.disabled = !parent;
    upBtn.title = parent ? `返回上一级：${parent}` : "已在根目录";
    barEl.title = `${currentFolderPath}（点击上级路径跳转，双击或点编辑可手动修改）`;

    const segs = buildPathBreadcrumbs(currentFolderPath);
    crumbsEl.innerHTML = "";
    segs.forEach((seg, idx) => {
        if (idx > 0) {
            const sep = document.createElement("span");
            sep.className = "md-path-sep";
            sep.textContent = "›";
            crumbsEl.appendChild(sep);
        }
        const btn = document.createElement("button");
        btn.type = "button";
        const isLast = idx === segs.length - 1;
        btn.className = `md-path-seg ${isLast ? "is-current" : ""}`;
        btn.textContent = seg.label;
        btn.title = isLast ? seg.path : `跳转到 ${seg.path}`;
        btn.addEventListener("click", (e) => {
            e.stopPropagation();
            if (!isLast) {
                void navigateToFolder(seg.path);
            }
        });
        crumbsEl.appendChild(btn);
    });
    // Auto-scroll right so the current folder & its parent are always visible
    requestAnimationFrame(() => {
        crumbsEl.scrollLeft = crumbsEl.scrollWidth;
    });
}

async function navigateToFolder(targetDir: string) {
    const trimmed = targetDir.trim();
    if (!trimmed) return;
    fileFilterQuery = "";
    const filterEl = document.getElementById("md-file-filter") as HTMLInputElement | null;
    if (filterEl) filterEl.value = "";
    selectedDirPath = "";
    await loadFolderIntoSidebar(trimmed, false, true);
}

function renderFolderFilesList() {
    const listEl = byId("md-files-list");
    const countEl = byId("md-files-count");

    renderPathBreadcrumbs();
    countEl.textContent = String(folderFiles.length);
    if (!currentFolderPath) {
        listEl.innerHTML = `<div class="status-meta" style="padding:18px 10px;text-align:center;line-height:1.6;">尚未打开文件夹<br/>点击「打开文件夹」即可浏览目录与 .md 文档</div>`;
        return;
    }

    const q = fileFilterQuery.trim().toLowerCase();
    const visible = q
        ? folderFiles.filter(
              (f) => f.name.toLowerCase().includes(q) || f.relPath.toLowerCase().includes(q),
          )
        : folderFiles;

    listEl.innerHTML = "";
    if (visible.length === 0) {
        listEl.innerHTML = `<div class="status-meta" style="padding:16px 10px;text-align:center;">${
            folderFiles.length === 0 ? "当前目录下没有子文件夹或 .md 文件" : "无匹配项"
        }</div>`;
        return;
    }

    for (const entry of visible) {
        const btn = document.createElement("button");
        btn.type = "button";
        const timeText = formatShortModTime(entry.modTime);

        if (entry.isDir) {
            const isSelected =
                selectedDirPath !== "" &&
                normalizeFileKey(selectedDirPath) === normalizeFileKey(entry.path);
            btn.className = `md-file-item is-dir ${isSelected ? "selected" : ""}`;
            btn.title = `${entry.path}（双击进入文件夹）`;
            btn.innerHTML = `
                <div class="md-file-item-head">
                    <svg class="md-dir-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M10 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-8l-2-2z"/></svg>
                    <span class="md-file-item-name">${escapeHtml(entry.name)}</span>
                    <span class="md-dir-enter" title="进入文件夹">›</span>
                </div>
                ${timeText ? `<span class="md-file-item-sub">${escapeHtml(timeText)}</span>` : ""}
            `;
            btn.addEventListener("click", (e) => {
                if ((e.target as HTMLElement).closest(".md-dir-enter")) {
                    void navigateToFolder(entry.path);
                    return;
                }
                selectedDirPath = entry.path;
                renderFolderFilesList();
            });
            btn.addEventListener("dblclick", () => {
                void navigateToFolder(entry.path);
            });
            btn.addEventListener("contextmenu", (e) => {
                e.preventDefault();
                openFileContextMenu(entry.path, entry.name, e.clientX, e.clientY, true);
            });
            listEl.appendChild(btn);
            continue;
        }

        const isActive =
            currentFilePath !== "" &&
            currentFilePath.toLowerCase() === entry.path.toLowerCase();
        const dirtyDot = hasUnsavedDraft(entry.path)
            ? `<span class="md-file-dirty-dot" title="有未保存的编辑"></span>`
            : "";
        btn.className = `md-file-item ${isActive ? "active" : ""}`;
        btn.title = `${entry.path}${dirtyDot ? " · 未保存" : ""}`;

        btn.innerHTML = `
            <div class="md-file-item-head">
                ${dirtyDot}
                <span class="md-file-item-name">${escapeHtml(entry.name)}</span>
            </div>
            ${timeText ? `<span class="md-file-item-sub">${escapeHtml(timeText)}</span>` : ""}
        `;
        btn.addEventListener("click", () => {
            void openMarkdownPath(entry.path);
        });
        btn.addEventListener("contextmenu", (e) => {
            e.preventDefault();
            openFileContextMenu(entry.path, entry.name, e.clientX, e.clientY, false);
        });
        listEl.appendChild(btn);
    }
}

function parentDirOf(filePath: string): string {
    const clean = filePath.replace(/[\\/]+$/, "");
    if (!clean || /^[a-zA-Z]:$/.test(clean)) return "";
    const idx = Math.max(clean.lastIndexOf("\\"), clean.lastIndexOf("/"));
    if (idx < 0) return "";
    if (idx === 0) return "/";
    const parent = clean.slice(0, idx);
    return /^[a-zA-Z]:$/.test(parent) ? `${parent}\\` : parent;
}

function isFileInsideFolder(filePath: string, folderPath: string): boolean {
    if (!filePath || !folderPath) return false;
    const normFile = filePath.replace(/\//g, "\\").toLowerCase();
    const normDir = folderPath.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase() + "\\";
    return normFile.startsWith(normDir);
}

async function syncFolderToFile(filePath: string) {
    const dir = parentDirOf(filePath);
    if (!dir) return;
    if (!currentFolderPath || normalizeFileKey(dir) !== normalizeFileKey(currentFolderPath)) {
        await loadFolderIntoSidebar(dir, false, false);
    }
}

async function openMarkdownPath(filePath: string) {
    // Preserve any unsaved edits & exact mode/scroll position of outgoing file!
    stashCurrentUnsavedDraft();
    if (currentFilePath && !restoringScroll) {
        saveSessionNow();
    }
    try {
        const res = await SettingsService.ReadMarkdownFile(filePath);
        if (!res.path) return;

        // Snapshot target file's remembered state BEFORE touching DOM or currentFilePath
        const existing = getFileState(res.path);
        const remembered: FileScrollPos = existing
            ? { ...existing }
            : {
                  editorScrollTop: 0,
                  previewScrollTop: 0,
                  cursorPos: 0,
                  lastLine: 1,
                  layoutMode,
                  immersive: immersiveActive,
              };

        restoringScroll = true;
        if (sessionSaveTimer) {
            clearTimeout(sessionSaveTimer);
            sessionSaveTimer = undefined;
        }

        const ta = byId<HTMLTextAreaElement>("md-textarea");
        currentFilePath = res.path;
        applyContentWithDraftCheck(res.path, res.content, ta);

        const rememberedMode = normalizeLayoutMode(remembered.layoutMode);
        if (rememberedMode) {
            setLayoutMode(rememberedMode, false);
        }
        if (typeof remembered.immersive === "boolean") {
            setImmersiveMode(remembered.immersive, false);
        }

        updateFileHeaderUI();
        renderMarkdownPreview(true);
        await syncFolderToFile(res.path);
        renderFolderFilesList();
        renderHistoryList();

        applyScrollRestore(remembered);
        saveSessionNow({
            ...remembered,
            layoutMode,
            immersive: immersiveActive,
        });
    } catch (err) {
        restoringScroll = false;
        showToast(describeError(err), "error");
    }
}

async function pickAndOpenSingleMarkdownFile() {
    try {
        const dir = currentFilePath
            ? parentDirOf(currentFilePath)
            : currentFolderPath;
        const res = await SettingsService.OpenMarkdownFile(dir);
        if (!res.path) return;
        stashCurrentUnsavedDraft();
        if (currentFilePath && !restoringScroll) {
            saveSessionNow();
        }

        const existing = getFileState(res.path);
        const remembered: FileScrollPos = existing
            ? { ...existing }
            : {
                  editorScrollTop: 0,
                  previewScrollTop: 0,
                  cursorPos: 0,
                  lastLine: 1,
                  layoutMode,
                  immersive: immersiveActive,
              };

        restoringScroll = true;
        if (sessionSaveTimer) {
            clearTimeout(sessionSaveTimer);
            sessionSaveTimer = undefined;
        }

        const ta = byId<HTMLTextAreaElement>("md-textarea");
        currentFilePath = res.path;
        applyContentWithDraftCheck(res.path, res.content, ta);

        const rememberedMode = normalizeLayoutMode(remembered.layoutMode);
        if (rememberedMode) {
            setLayoutMode(rememberedMode, false);
        }
        if (typeof remembered.immersive === "boolean") {
            setImmersiveMode(remembered.immersive, false);
        }

        updateFileHeaderUI();
        renderMarkdownPreview(true);
        // Automatically sync the Files sidebar to the newly opened file's folder!
        await syncFolderToFile(res.path);
        renderFolderFilesList();
        renderHistoryList();
        applyScrollRestore(remembered);
        saveSessionNow({
            ...remembered,
            layoutMode,
            immersive: immersiveActive,
        });
        showToast(`已打开：${res.path.split(/[\\/]/).pop()}`, "success");
    } catch (err) {
        restoringScroll = false;
        showToast(describeError(err), "error");
    }
}

async function loadFolderIntoSidebar(folder: string, autoOpenFirst = false, persist = true) {
    try {
        const res = await SettingsService.ScanMarkdownFolder(folder);
        currentFolderPath = res.folder;
        folderFiles = Array.isArray(res.files) ? res.files : [];
        renderFolderFilesList();
        if (autoOpenFirst && folderFiles.length > 0) {
            const firstDoc = folderFiles.find((f) => !f.isDir);
            const alreadyInFolder = folderFiles.some(
                (f) => !f.isDir && f.path.toLowerCase() === currentFilePath.toLowerCase(),
            );
            if (!alreadyInFolder && firstDoc) {
                await openMarkdownPath(firstDoc.path);
            }
        }
        if (persist && !restoringScroll) {
            saveSessionNow();
        }
    } catch (err) {
        showToast(describeError(err), "error");
    }
}

async function pickAndOpenMarkdownFolder() {
    try {
        const res = await SettingsService.OpenMarkdownFolder(currentFolderPath);
        if (!res.folder) return;
        stashCurrentUnsavedDraft();
        saveSessionNow();
        currentFolderPath = res.folder;
        folderFiles = Array.isArray(res.files) ? res.files : [];
        fileFilterQuery = "";
        byId<HTMLInputElement>("md-file-filter").value = "";

        // Clear any previously opened file & outline until the user explicitly picks a file
        const ta = byId<HTMLTextAreaElement>("md-textarea");
        currentFilePath = "";
        ta.value = "";
        isDirty = false;
        updateFileHeaderUI();
        renderMarkdownPreview(true);

        setSideTab("files", true);
        renderFolderFilesList();
        if (folderFiles.length === 0) {
            showToast("所选文件夹中未找到 .md 文件");
        } else {
            showToast(`已载入 ${folderFiles.length} 个 Markdown 文件，请在左侧选择要阅读的文档`, "success");
        }
        saveSessionNow();
    } catch (err) {
        showToast(describeError(err), "error");
    }
}

export function prepareMarkdownTour(tourId: "markdown_sidebar" | "markdown_editor_ai" | "markdown_immersive") {
    if (tourId === "markdown_sidebar") {
        if (immersiveActive) setImmersiveMode(false, false);
        setSideTab("files", true);
    } else if (tourId === "markdown_editor_ai") {
        if (immersiveActive) setImmersiveMode(false, false);
        setLayoutMode("split", false);
    } else if (tourId === "markdown_immersive") {
        setImmersiveMode(true, false);
        const dock = byId("md-immersive-dock");
        dock.classList.add("is-open", "tour-pin-open");
    }
}

function setImmersiveMode(on: boolean, persist = true) {
    immersiveActive = on;
    byId("md-mode-immersive").classList.toggle("active", on);
    // Preserve the user's current reading/editing layout mode when toggling Immersive Mode!
    setLayoutMode(layoutMode, false);
    const inMarkdownView = !document.getElementById("view-markdown")?.classList.contains("hidden");
    syncMarkdownImmersiveBody(inMarkdownView);
    if (persist) {
        if (currentFilePath) {
            const existing = getFileState(currentFilePath) || captureCurrentScrollPos();
            setFileState(currentFilePath, { ...existing, layoutMode, immersive: on });
            const key = normalizeFileKey(currentFilePath);
            for (const h of historyEntries) {
                if (normalizeFileKey(h.path) === key) {
                    h.immersive = on;
                    h.layoutMode = layoutMode;
                    break;
                }
            }
            renderFolderFilesList();
            renderHistoryList();
        }
        scheduleSaveSession();
        if (on && inMarkdownView && !isTourCompleted("markdown_immersive")) {
            byId("md-immersive-dock").classList.add("is-open", "tour-pin-open");
            maybeStartOnboarding("markdown_immersive", { delayMs: 360 });
        }
    }
}

function hideContextMenu() {
    byId("md-ctx-menu").classList.add("hidden");
}

function showContextMenu(x: number, y: number) {
    const menu = byId("md-ctx-menu");
    const ta = byId<HTMLTextAreaElement>("md-textarea");
    const hasSel = ta.selectionStart !== ta.selectionEnd && ta.value.slice(ta.selectionStart, ta.selectionEnd).trim() !== "";
    const aiBtn = byId<HTMLButtonElement>("md-ctx-ai-optimize");
    const aiLbl = byId("md-ctx-ai-optimize-lbl");
    aiBtn.disabled = !hasSel || aiOptimizeRunning;
    aiLbl.textContent = aiOptimizeRunning
        ? "⏳ AI 优化中…"
        : hasSel
          ? "✨ AI 优化选中内容"
          : "✨ AI 优化（请先选中内容）";

    menu.classList.remove("hidden");
    const rect = menu.getBoundingClientRect();
    const maxX = window.innerWidth - rect.width - 10;
    const maxY = window.innerHeight - rect.height - 10;
    menu.style.left = `${Math.max(8, Math.min(x, maxX))}px`;
    menu.style.top = `${Math.max(8, Math.min(y, maxY))}px`;
}

function replaceTextareaRangeUndoable(
    ta: HTMLTextAreaElement,
    start: number,
    end: number,
    replacement: string,
) {
    const prevScroll = ta.scrollTop;
    ta.focus();
    ta.setSelectionRange(start, end);
    let inserted = false;
    try {
        inserted = document.execCommand("insertText", false, replacement);
    } catch {
        inserted = false;
    }
    if (!inserted) {
        ta.setRangeText(replacement, start, end, "end");
    }
    ta.scrollTop = prevScroll;
}

// ============================================================================
// Clipboard Image Paste & Standalone HTML / Print-PDF Export
// ============================================================================

/** Base64-embedded images keep documents self-contained; cap to keep the editor snappy. */
const MD_IMAGE_MAX_BYTES = 8 * 1024 * 1024;

function blobToDataUrl(file: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(reader.error || new Error("读取图片数据失败"));
        reader.readAsDataURL(file);
    });
}

/** Finds the first image among clipboard/drag-transfer items and files. */
function pickImageFile(dt: DataTransfer | null): File | null {
    if (!dt) return null;
    for (const item of Array.from(dt.items || [])) {
        if (item.kind === "file" && isImageMime(item.type)) {
            const f = item.getAsFile();
            if (f) return f;
        }
    }
    for (const f of Array.from(dt.files || [])) {
        if (isImageMime(f.type)) return f;
    }
    return null;
}

async function buildEmbeddedImageSnippet(file: File): Promise<string> {
    if (file.size > MD_IMAGE_MAX_BYTES) {
        throw new Error(
            `图片 ${(file.size / 1024 / 1024).toFixed(1)}MB 超过 8MB 内嵌上限，请先压缩后再粘贴`,
        );
    }
    const dataUrl = await blobToDataUrl(file);
    return buildEmbeddedImageMarkdown(generateImageAltText(), dataUrl);
}

/** Inserts a clipboard/dropped image at the cursor as a self-contained Markdown image. */
async function insertImageFile(file: File) {
    try {
        const snippet = await buildEmbeddedImageSnippet(file);
        const ta = byId<HTMLTextAreaElement>("md-textarea");
        const start = ta.selectionStart ?? ta.value.length;
        const end = ta.selectionEnd ?? start;
        replaceTextareaRangeUndoable(ta, start, end, snippet);
        onEditorChanged();
        showToast("🖼 图片已内嵌进文档（Base64，随文件保存，无需外部图片）", "success");
    } catch (err) {
        showToast(describeError(err), "error");
    }
}

/** Strips interactive markup from the live preview and returns export-ready body HTML. */
function collectExportBodyHtml(): string {
    return cleanExportedBodyHtml(byId("md-preview-paper").innerHTML || "");
}

function currentDocTitle(): string {
    const name = currentFilePath ? currentFilePath.split(/[\\/]/).pop() || "" : "";
    return name.replace(/\.(md|markdown|txt)$/i, "") || "未命名文档";
}

function buildExportDocument(): string {
    return buildStandaloneHtml({
        title: currentDocTitle(),
        bodyHtml: collectExportBodyHtml(),
        sourceName: currentFilePath || undefined,
        generatedAt: new Date(),
    });
}

async function exportMarkdownHtml() {
    if (!collectExportBodyHtml().trim()) {
        showToast("当前文档内容为空，先写点什么再导出吧", "neutral");
        return;
    }
    try {
        const saved = await SettingsService.SaveTextFile(
            "导出为独立 HTML 文件",
            deriveExportFilename(currentFilePath, "html"),
            buildExportDocument(),
        );
        if (saved) {
            showToast(`已导出 HTML：${saved}`, "success");
            await SettingsService.RevealInExplorer(saved).catch(() => {});
        }
    } catch (err) {
        showToast(`导出 HTML 失败：${describeError(err)}`, "error");
    }
}

/**
 * Prints the standalone document through a hidden iframe (Chromium/WebView2
 * native print dialog, which offers "另存为 PDF"). The app UI itself is never printed.
 */
function printOrSaveMarkdownPdf() {
    if (!collectExportBodyHtml().trim()) {
        showToast("当前文档内容为空，先写点什么再导出吧", "neutral");
        return;
    }
    document.getElementById("md-print-frame")?.remove();
    const frame = document.createElement("iframe");
    frame.id = "md-print-frame";
    frame.setAttribute("aria-hidden", "true");
    frame.style.position = "fixed";
    frame.style.right = "0";
    frame.style.bottom = "0";
    frame.style.width = "0";
    frame.style.height = "0";
    frame.style.border = "0";
    frame.srcdoc = buildExportDocument();
    frame.onload = () => {
        try {
            frame.contentWindow?.focus();
            frame.contentWindow?.print();
        } catch (err) {
            showToast(`打开打印对话框失败：${describeError(err)}`, "error");
        } finally {
            window.setTimeout(() => frame.remove(), 60_000);
        }
    };
    document.body.appendChild(frame);
}

let aiOptimizeSeq = 0;

function cancelAIOptimizeMarkdown() {
    if (!aiOptimizeRunning) return;
    aiOptimizeSeq++;
    aiOptimizeRunning = false;
    void TranslateService.CancelOptimize().catch(() => {});
    const aiBtn = byId<HTMLButtonElement>("md-btn-ai-optimize-all");
    aiBtn.disabled = false;
    aiBtn.classList.remove("is-running");
    aiBtn.textContent = "✨ AI 优化";
    aiBtn.title = "使用全局 AI 优化整篇文档的标题、段落、重点加粗与视觉排版";
    showToast("已取消 AI 排版优化");
}

async function runAIOptimizeMarkdown(scope: "full" | "selection") {
    if (aiOptimizeRunning) {
        cancelAIOptimizeMarkdown();
        return;
    }
    const ta = byId<HTMLTextAreaElement>("md-textarea");
    const selStart = scope === "selection" ? ta.selectionStart : 0;
    const selEnd = scope === "selection" ? ta.selectionEnd : ta.value.length;
    const sourceText = scope === "selection" ? ta.value.slice(selStart, selEnd) : ta.value;

    if (!sourceText.trim()) {
        showToast(scope === "selection" ? "请先选中需要优化的内容" : "当前文档内容为空", "error");
        return;
    }

    // Confirm / switch global AI model before launching optimization (same UX as AI bilingual & transpile!)
    const chosenModel = await pickAIModel({
        title: scope === "full" ? "确认全文 AI 排版优化模型" : "确认局部 AI 排版优化模型",
        subtitle:
            scope === "full"
                ? "将使用全局 AI 美化整篇文档的标题层级、段落结构与重点加粗（可 Ctrl+Z 撤销），支持 5 秒连接测试"
                : "将使用全局 AI 优化选中片段的排版与可读性（可 Ctrl+Z 撤销），支持 5 秒连接测试",
        confirmLabel: scope === "full" ? "✨ 开始全文优化" : "✨ 开始局部优化",
    });
    if (!chosenModel) return;

    const targetPath = currentFilePath;
    const snapshotValue = ta.value;
    const aiBtn = byId<HTMLButtonElement>("md-btn-ai-optimize-all");
    const origBtnText = "✨ AI 优化";
    const mySeq = ++aiOptimizeSeq;

    aiOptimizeRunning = true;
    aiBtn.disabled = false;
    aiBtn.classList.add("is-running");
    aiBtn.textContent = scope === "full" ? "■ 停止全文优化" : "■ 停止局部优化";
    aiBtn.title = "点击立即取消正在进行的 AI 排版优化";
    showToast(
        scope === "full"
            ? `✨ 正在使用 ${chosenModel} 美化整篇文档排版（可随时点红色按钮停止）…`
            : `✨ 正在使用 ${chosenModel} 优化选中内容（可随时点红色按钮停止）…`,
    );

    try {
        const res = await TranslateService.OptimizeMarkdown(sourceText, scope);
        if (mySeq !== aiOptimizeSeq) return;
        const optimized = (res.text || "").trim();
        if (!optimized) {
            showToast("AI 未返回有效优化结果", "error");
            return;
        }

        const stillSameFile =
            normalizeFileKey(currentFilePath) === normalizeFileKey(targetPath);

        if (stillSameFile) {
            if (scope === "selection" && ta.value === snapshotValue) {
                replaceTextareaRangeUndoable(ta, selStart, selEnd, optimized);
            } else if (scope === "full") {
                replaceTextareaRangeUndoable(ta, 0, ta.value.length, optimized);
            } else {
                // Document was edited during selection optimization: fall back to safe current replacement
                const idx = ta.value.indexOf(sourceText);
                if (idx >= 0) {
                    replaceTextareaRangeUndoable(ta, idx, idx + sourceText.length, optimized);
                } else {
                    showToast("文档内容已变动，无法定位原选区，请重新选中优化", "error");
                    return;
                }
            }
            onEditorChanged();
            scheduleSaveSession();
            const sec = ((res.latencyMs || 0) / 1000).toFixed(1);
            showToast(
                `✨ ${scope === "full" ? "全文" : "选中内容"} AI 优化完成（${res.engine || chosenModel} · ${sec}s），可 Ctrl+Z 撤销`,
                "success",
            );
        } else if (targetPath) {
            // User switched to another file while AI was running: stash result safely into that file's draft!
            const updatedFull =
                scope === "full"
                    ? optimized
                    : snapshotValue.slice(0, selStart) + optimized + snapshotValue.slice(selEnd);
            unsavedDrafts[normalizeFileKey(targetPath)] = updatedFull;
            persistUnsavedDrafts();
            renderFolderFilesList();
            renderHistoryList();
            const name = targetPath.split(/[\\/]/).pop() || targetPath;
            showToast(`✨ 「${name}」AI 优化已完成并暂存，切回即可查看`, "success");
        }
    } catch (err) {
        if (mySeq !== aiOptimizeSeq) return;
        showToast(`AI 优化失败：${describeError(err)}`, "error");
    } finally {
        if (mySeq === aiOptimizeSeq) {
            aiOptimizeRunning = false;
            aiBtn.disabled = false;
            aiBtn.classList.remove("is-running");
            aiBtn.textContent = origBtnText;
            aiBtn.title = "使用全局 AI 优化整篇文档的标题、段落、重点加粗与视觉排版";
        }
    }
}

function suggestNewMarkdownFilename(content: string): string {
    const m = content.match(/^\s*#\s+(.+?)\s*$/m);
    if (m && m[1]) {
        const clean = m[1]
            .replace(/<[^>]+>/g, "")
            .replace(/[\\/:*?"<>|]/g, "")
            .trim()
            .slice(0, 48);
        if (clean) return clean.toLowerCase().endsWith(".md") ? clean : `${clean}.md`;
    }
    return "notes.md";
}

function openNewSaveModal() {
    const ta = byId<HTMLTextAreaElement>("md-textarea");
    const modal = byId("md-new-save-modal");
    const input = byId<HTMLInputElement>("md-new-save-name");
    const dirEl = byId("md-new-save-dir");
    const curBtn = byId<HTMLButtonElement>("btn-md-new-save-cur");

    input.value = suggestNewMarkdownFilename(ta.value);
    if (currentFolderPath) {
        dirEl.textContent = currentFolderPath;
        dirEl.title = currentFolderPath;
        curBtn.disabled = false;
    } else {
        dirEl.textContent = "未打开文件夹（请选择目录保存）";
        dirEl.title = "";
        curBtn.disabled = true;
    }
    modal.classList.remove("hidden");
    requestAnimationFrame(() => {
        input.focus();
        const dot = input.value.lastIndexOf(".");
        if (dot > 0) input.setSelectionRange(0, dot);
        else input.select();
    });
}

async function finishMarkdownSave(targetPath: string, defaultName: string) {
    const ta = byId<HTMLTextAreaElement>("md-textarea");
    try {
        const saved = await SettingsService.SaveMarkdownFile(targetPath, defaultName, ta.value);
        if (!saved) return;
        currentFilePath = saved;
        isDirty = false;
        clearUnsavedDraft(saved);
        updateFileHeaderUI();
        await syncFolderToFile(saved);
        if (currentFolderPath && isFileInsideFolder(saved, currentFolderPath)) {
            await loadFolderIntoSidebar(currentFolderPath, false, false);
        }
        renderFolderFilesList();
        renderHistoryList();
        saveSessionNow();
        showToast(`已保存：${saved.split(/[\\/]/).pop()}`, "success");
    } catch (err) {
        showToast(describeError(err), "error");
    }
}

async function saveMarkdown(forceSaveAs = false) {
    const ta = byId<HTMLTextAreaElement>("md-textarea");
    if (!forceSaveAs && !currentFilePath && currentFolderPath) {
        openNewSaveModal();
        return;
    }
    const targetPath = forceSaveAs ? "" : currentFilePath;
    const defaultName = currentFilePath
        ? currentFilePath.split(/[\\/]/).pop() || "notes.md"
        : suggestNewMarkdownFilename(ta.value);
    await finishMarkdownSave(targetPath, defaultName);
}

export function initMarkdownView() {
    const ta = byId<HTMLTextAreaElement>("md-textarea");
    const previewScroll = byId("md-preview-scroll");

    // Restore last opened .md file (from disk if available) + unsaved drafts + last scroll/reading position
    loadUnsavedDrafts();
    const savedSession = readSavedSession();
    let initial = WELCOME_MD;
    try {
        const savedDraft = localStorage.getItem(DRAFT_KEY);
        if (savedDraft !== null && savedDraft.trim() !== "") {
            initial = savedDraft;
        }
    } catch {
        // Ignore
    }
    ta.value = initial;
    if (savedSession?.filePositions) {
        for (const [k, v] of Object.entries(savedSession.filePositions)) {
            if (v) setFileState(k, v);
        }
    }
    const initialMode =
        (savedSession?.filePath ? normalizeLayoutMode(getFileState(savedSession.filePath)?.layoutMode) : undefined) ||
        normalizeLayoutMode(savedSession?.layoutMode);
    if (initialMode) setLayoutMode(initialMode, false);
    if (
        savedSession?.sideTab === "files" ||
        savedSession?.sideTab === "history" ||
        savedSession?.sideTab === "toc"
    ) {
        sideTab = savedSession.sideTab;
    }
    if (typeof savedSession?.tocVisible === "boolean") {
        tocVisible = savedSession.tocVisible;
    }
    syncSidebarTabsUI();
    updateFileHeaderUI();
    renderMarkdownPreview(true);
    renderFolderFilesList();
    renderHistoryList();

    // Load persistent Markdown reading history from disk (md_history.json)
    void SettingsService.ListMarkdownHistory()
        .then((list) => {
            historyEntries = Array.isArray(list) ? list : [];
            for (const h of historyEntries) {
                const key = normalizeFileKey(h.path);
                const existing = filePositions[key];
                const histMode = normalizeLayoutMode(h.layoutMode);
                if (!existing) {
                    setFileState(h.path, {
                        editorScrollTop: h.editorScrollTop || 0,
                        previewScrollTop: h.previewScrollTop || 0,
                        cursorPos: h.cursorPos || 0,
                        lastLine: h.lastLine || 1,
                        layoutMode: histMode,
                        immersive: Boolean(h.immersive),
                    });
                } else {
                    if (!existing.layoutMode && histMode) {
                        existing.layoutMode = histMode;
                    }
                    if (typeof existing.immersive !== "boolean" && typeof h.immersive === "boolean") {
                        existing.immersive = h.immersive;
                    }
                }
            }
            if (currentFilePath && !initialMode) {
                const histMode = normalizeLayoutMode(getFileState(currentFilePath)?.layoutMode);
                if (histMode) setLayoutMode(histMode, false);
            }
            renderFolderFilesList();
            renderHistoryList();
        })
        .catch(() => {});

    if (savedSession?.folderPath) {
        currentFolderPath = savedSession.folderPath;
        void SettingsService.ScanMarkdownFolder(savedSession.folderPath)
            .then((res) => {
                currentFolderPath = res.folder;
                folderFiles = Array.isArray(res.files) ? res.files : [];
                renderFolderFilesList();
            })
            .catch(() => {});
    }

    if (savedSession?.filePath) {
        void SettingsService.ReadMarkdownFile(savedSession.filePath)
            .then((res) => {
                if (!res.path) return;
                currentFilePath = res.path;
                applyContentWithDraftCheck(res.path, res.content, ta);
                const remembered = getFileState(res.path);
                const rememberedMode = normalizeLayoutMode(remembered?.layoutMode);
                if (rememberedMode) {
                    setLayoutMode(rememberedMode, false);
                }
                if (typeof remembered?.immersive === "boolean") {
                    setImmersiveMode(remembered.immersive, false);
                }
                updateFileHeaderUI();
                renderMarkdownPreview();
                renderFolderFilesList();
                renderHistoryList();
                const pos: FileScrollPos = remembered || {
                    editorScrollTop: savedSession.editorScrollTop || 0,
                    previewScrollTop: savedSession.previewScrollTop || 0,
                    cursorPos: savedSession.cursorPos || 0,
                    lastLine: savedSession.lastLine || 1,
                };
                pendingRestoreSession = pos;
                applyScrollRestore(pos);
            })
            .catch(() => {
                pendingRestoreSession = savedSession;
            });
    } else if (savedSession) {
        pendingRestoreSession = savedSession;
    }

    ta.addEventListener("input", () => {
        lastInteractionSource = "editor-cursor";
        onEditorChanged();
        scheduleLiveHistoryPos();
        scheduleSaveSession();
    });
    ta.addEventListener("scroll", () => {
        if (restoringScroll) return;
        lastInteractionSource = "editor-scroll";
        scheduleLiveHistoryPos();
        scheduleSaveSession();
    });
    ta.addEventListener("keyup", () => {
        lastInteractionSource = "editor-cursor";
        scheduleLiveHistoryPos();
        scheduleSaveSession();
    });
    ta.addEventListener("mouseup", () => {
        lastInteractionSource = "editor-cursor";
        scheduleLiveHistoryPos();
        scheduleSaveSession();
    });
    previewScroll.addEventListener("scroll", () => {
        if (restoringScroll) return;
        lastInteractionSource = "preview-scroll";
        scheduleLiveHistoryPos();
        scheduleSaveSession();
        scheduleTocScrollSpy();
    });

    // Keyboard shortcuts & smart list continuation inside editor
    ta.addEventListener("keydown", (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
            e.preventDefault();
            void saveMarkdown(e.shiftKey);
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b") {
            e.preventDefault();
            wrapSelection("**", "**", "加粗文字");
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "i") {
            e.preventDefault();
            wrapSelection("*", "*", "斜体文字");
        } else if (e.key === "Tab") {
            e.preventDefault();
            const start = ta.selectionStart;
            ta.setRangeText("  ", start, ta.selectionEnd, "end");
            onEditorChanged();
        } else if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
            const pos = ta.selectionStart;
            if (pos === ta.selectionEnd) {
                const lineStart = ta.value.lastIndexOf("\n", pos - 1) + 1;
                const curLine = ta.value.slice(lineStart, pos);
                const taskM = curLine.match(/^(\s*[-*+]\s+\[[ xX]\]\s+)(.*)$/);
                const ulM = curLine.match(/^(\s*[-*+]\s+)(.*)$/);
                const olM = curLine.match(/^(\s*)(\d+)\.\s+(.*)$/);
                if (taskM) {
                    e.preventDefault();
                    if (!taskM[2].trim()) {
                        ta.setRangeText("\n", lineStart, pos, "end");
                    } else {
                        ta.setRangeText(`\n${taskM[1].replace(/\[[xX]\]/, "[ ]")}`, pos, pos, "end");
                    }
                    onEditorChanged();
                } else if (ulM) {
                    e.preventDefault();
                    if (!ulM[2].trim()) {
                        ta.setRangeText("\n", lineStart, pos, "end");
                    } else {
                        ta.setRangeText(`\n${ulM[1]}`, pos, pos, "end");
                    }
                    onEditorChanged();
                } else if (olM) {
                    e.preventDefault();
                    if (!olM[3].trim()) {
                        ta.setRangeText("\n", lineStart, pos, "end");
                    } else {
                        ta.setRangeText(`\n${olM[1]}${Number(olM[2]) + 1}. `, pos, pos, "end");
                    }
                    onEditorChanged();
                }
            }
        }
    });

    const applyMarkdownCommand = (cmd: string, val = "") => {
        switch (cmd) {
            case "h1": prefixCurrentLines("# ", true); break;
            case "h2": prefixCurrentLines("## ", true); break;
            case "h3": prefixCurrentLines("### ", true); break;
            case "h4": prefixCurrentLines("#### ", true); break;
            case "bold": wrapSelection("**", "**", "加粗文字"); break;
            case "italic": wrapSelection("*", "*", "斜体文字"); break;
            case "strike": wrapSelection("~~", "~~", "删除线文字"); break;
            case "underline": wrapSelection("<u>", "</u>", "下划线文字"); break;
            case "code": wrapSelection("`", "`", "code"); break;
            case "mark": wrapSelection("<mark>", "</mark>", "高亮重点"); break;
            case "fontsize": wrapSelection(`<span style="font-size:${val};">`, "</span>", "调整字号文字"); break;
            case "color": wrapSelection(`<span style="color:${val};">`, "</span>", "彩色文字"); break;
            case "quote": prefixCurrentLines("> "); break;
            case "ul": prefixCurrentLines("- "); break;
            case "task": prefixCurrentLines("- [ ] "); break;
            case "codeblock": insertBlock("```bash\n# 在此输入代码\n```"); break;
            case "table": insertBlock("| 列 1 | 列 2 | 列 3 |\n| :--- | :--- | :--- |\n| 内容 | 内容 | 内容 |\n| 内容 | 内容 | 内容 |"); break;
            case "hr": insertBlock("---"); break;
            case "link": wrapSelection("[", "](https://example.com)", "链接文字"); break;
            case "ai-optimize-sel": void runAIOptimizeMarkdown("selection"); break;
        }
    };

    // Built-in editor formatting toolbar
    byId("md-editor-toolbar").addEventListener("click", (e) => {
        const btn = (e.target as HTMLElement).closest<HTMLElement>("[data-md-cmd]");
        if (!btn) return;
        applyMarkdownCommand(btn.dataset.mdCmd || "", btn.dataset.mdVal || "");
    });
    byId("md-btn-ai-optimize-all").addEventListener("click", () => {
        void runAIOptimizeMarkdown("full");
    });

    // Right-click custom formatting menu on editor
    ta.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        showContextMenu(e.clientX, e.clientY);
    });

    // Paste screenshots / copied image files directly as embedded Markdown images
    ta.addEventListener("paste", (e) => {
        const img = pickImageFile(e.clipboardData);
        if (!img) return; // plain-text paste keeps default behavior
        e.preventDefault();
        void insertImageFile(img);
    });
    byId("md-btn-image-hint").addEventListener("click", () => {
        showToast("🖼 把截图 Ctrl+V 粘贴到编辑区，或把图片文件拖进窗口，即可自动内嵌为文档图片（≤8MB）", "neutral", { durationMs: 5000 });
        ta.focus();
    });
    document.addEventListener("click", (e) => {
        if (!(e.target as HTMLElement).closest("#md-ctx-menu")) {
            hideContextMenu();
        }
    });

    // Wire context menu actions
    byId("md-ctx-menu").addEventListener("click", (e) => {
        const btn = (e.target as HTMLElement).closest<HTMLElement>("[data-md-cmd]");
        if (!btn) return;
        const cmd = btn.dataset.mdCmd || "";
        const val = btn.dataset.mdVal || "";
        hideContextMenu();
        applyMarkdownCommand(cmd, val);
    });

    // Preview interactions: copy code button, external links, interactive task checkboxes!
    byId("md-preview-paper").addEventListener("click", (e) => {
        const target = e.target as HTMLElement;
        const zoomBtn = target.closest<HTMLButtonElement>(".md-zoom-mermaid");
        if (zoomBtn) {
            const svg = zoomBtn.closest(".md-mermaid-block")?.querySelector<SVGSVGElement>(".md-mermaid-render svg");
            if (svg) openMermaidLightbox(svg);
            return;
        }
        const mmdHost = target.closest<HTMLElement>(".md-mermaid-render");
        if (mmdHost) {
            const svg = mmdHost.querySelector<SVGSVGElement>("svg");
            if (svg) openMermaidLightbox(svg);
            return;
        }
        const copyBtn = target.closest<HTMLButtonElement>(".md-copy-code");
        if (copyBtn) {
            const raw = decodeURIComponent(copyBtn.dataset.code || "");
            if (copyText(raw)) {
                copyBtn.textContent = "已复制";
                setTimeout(() => { copyBtn.textContent = "复制"; }, 1200);
            }
            return;
        }
        const link = target.closest<HTMLAnchorElement>("a[data-ext-url]");
        if (link) {
            e.preventDefault();
            void SettingsService.OpenExternalURL(link.dataset.extUrl || "").catch(() => {});
            return;
        }
        const fileLink = target.closest<HTMLAnchorElement>("a[data-file-url]");
        if (fileLink) {
            e.preventDefault();
            const rawUrl = fileLink.dataset.fileUrl || "";
            const [pathPart, hashPart] = rawUrl.split("#");
            let localPath = decodeFileUrlForDisplay(pathPart);
            if (/^[a-zA-Z]:\//.test(localPath)) {
                localPath = localPath.replace(/\//g, "\\");
            }
            if (/\.(md|markdown)$/i.test(localPath)) {
                void openMarkdownPath(localPath);
            } else {
                void SettingsService.RevealInExplorer(localPath).catch((err) => {
                    showToast(describeError(err), "error");
                });
                if (hashPart) {
                    showToast(`已在资源管理器定位文件（${hashPart}）`);
                }
            }
            return;
        }
        const relLink = target.closest<HTMLAnchorElement>("a[data-rel-link]");
        if (relLink) {
            e.preventDefault();
            const rel = (relLink.dataset.relLink || "").split("#")[0].replace(/^\.\//, "");
            const baseDir = parentDirOf(currentFilePath) || currentFolderPath;
            if (baseDir && rel) {
                const sep = baseDir.includes("/") && !baseDir.includes("\\") ? "/" : "\\";
                const resolved = `${baseDir.replace(/[\\/]+$/, "")}${sep}${rel.replace(/[\\/]+/g, sep)}`;
                if (/\.(md|markdown)$/i.test(resolved)) {
                    void openMarkdownPath(resolved);
                } else {
                    void SettingsService.RevealInExplorer(resolved).catch((err) => {
                        showToast(describeError(err), "error");
                    });
                }
            }
            return;
        }
        const anchorLink = target.closest<HTMLAnchorElement>("a[data-anchor]");
        if (anchorLink) {
            e.preventDefault();
            const anchor = (anchorLink.dataset.anchor || "").toLowerCase();
            const headings = byId("md-preview-paper").querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6");
            for (const h of headings) {
                const slug = (h.textContent || "").trim().toLowerCase().replace(/\s+/g, "-");
                if (h.id.toLowerCase() === anchor || slug === anchor || slug.includes(anchor)) {
                    h.scrollIntoView({ behavior: "smooth", block: "start" });
                    break;
                }
            }
            return;
        }
        const chk = target.closest<HTMLInputElement>("input[data-task-line]");
        if (chk) {
            const lineNum = Number(chk.dataset.taskLine);
            const lines = ta.value.replace(/\r\n/g, "\n").split("\n");
            if (lineNum >= 0 && lineNum < lines.length) {
                lines[lineNum] = chk.checked
                    ? lines[lineNum].replace(/\[\s\]/, "[x]")
                    : lines[lineNum].replace(/\[[xX]\]/, "[ ]");
                ta.value = lines.join("\n");
                onEditorChanged();
            }
        }
    });

    // Trim Chromium's native Windows double-click trailing space (e.g. `invokeOnComplete `)
    byId("md-preview-paper").addEventListener("dblclick", () => {
        const sel = window.getSelection();
        if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
        const selected = sel.toString();
        if (!/[ \t\u00a0]+$/.test(selected)) return;

        const range = sel.getRangeAt(0).cloneRange();
        const startEl =
            range.startContainer.nodeType === Node.TEXT_NODE
                ? range.startContainer.parentElement
                : (range.startContainer as Element | null);
        const startCode = startEl?.closest("code");

        // Case 1: Double-clicked a word inside `<code>...</code>` and Chromium spilled
        // the selection across `</code>` into the following whitespace text node.
        if (startCode && !startCode.contains(range.endContainer)) {
            const tailRange = document.createRange();
            tailRange.setStart(startCode, startCode.childNodes.length);
            tailRange.setEnd(range.endContainer, range.endOffset);
            if (/^[ \t\u00a0]*$/.test(tailRange.toString())) {
                range.setEnd(startCode, startCode.childNodes.length);
                sel.removeAllRanges();
                sel.addRange(range);
                return;
            }
        }

        // Case 2: Trailing whitespace inside the end text node itself.
        if (range.endContainer.nodeType === Node.TEXT_NODE) {
            const text = range.endContainer.textContent || "";
            let newEnd = range.endOffset;
            const minEnd = range.startContainer === range.endContainer ? range.startOffset : 0;
            while (newEnd > minEnd && /[ \t\u00a0]/.test(text[newEnd - 1])) {
                newEnd--;
            }
            if (newEnd !== range.endOffset) {
                range.setEnd(range.endContainer, newEnd);
                sel.removeAllRanges();
                sel.addRange(range);
            }
        }
    });

    // Mermaid Lightbox zoom / pan / close controls
    byId("mmd-lb-close").addEventListener("click", () => closeMermaidLightbox());
    byId("mmd-lb-zoom-in").addEventListener("click", () => {
        lbZoom = Math.min(4, lbZoom * 1.25);
        applyMermaidLightboxTransform();
    });
    byId("mmd-lb-zoom-out").addEventListener("click", () => {
        lbZoom = Math.max(0.25, lbZoom / 1.25);
        applyMermaidLightboxTransform();
    });
    byId("mmd-lb-reset").addEventListener("click", () => {
        lbZoom = 1;
        lbPanX = 0;
        lbPanY = 0;
        applyMermaidLightboxTransform();
    });

    const lbViewport = byId("mermaid-lb-viewport");
    lbViewport.addEventListener(
        "wheel",
        (e) => {
            e.preventDefault();
            const factor = e.deltaY < 0 ? 1.14 : 1 / 1.14;
            lbZoom = Math.min(4.5, Math.max(0.25, lbZoom * factor));
            applyMermaidLightboxTransform();
        },
        { passive: false },
    );
    lbViewport.addEventListener("dblclick", () => {
        lbZoom = 1;
        lbPanX = 0;
        lbPanY = 0;
        applyMermaidLightboxTransform();
    });
    lbViewport.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        const startX = e.clientX;
        const startY = e.clientY;
        const baseX = lbPanX;
        const baseY = lbPanY;
        const onMove = (ev: PointerEvent) => {
            lbPanX = baseX + (ev.clientX - startX);
            lbPanY = baseY + (ev.clientY - startY);
            applyMermaidLightboxTransform();
        };
        const onUp = () => {
            window.removeEventListener("pointermove", onMove);
            window.removeEventListener("pointerup", onUp);
            window.removeEventListener("pointercancel", onUp);
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onUp);
    });

    // Drag & drop local .md file directly onto the editor
    const dropHost = byId("view-markdown");
    dropHost.addEventListener("dragover", (e) => {
        e.preventDefault();
    });
    dropHost.addEventListener("drop", async (e) => {
        e.preventDefault();
        const file = e.dataTransfer?.files?.[0];
        if (!file) return;
        // Dropping an image embeds it at the cursor; dropping a document opens it.
        if (isImageMime(file.type)) {
            await insertImageFile(file);
            return;
        }
        const text = await file.text();
        ta.value = text;
        currentFilePath = "";
        isDirty = false;
        byId("md-file-name").textContent = file.name;
        renderMarkdownPreview();
        showToast(`已载入文档：${file.name}`, "success");
    });

    const createNewMarkdownDocument = () => {
        stashCurrentUnsavedDraft();
        saveSessionNow();
        currentFilePath = "";
        ta.value = "# 新建文档\n\n";
        isDirty = false;
        ta.scrollTop = 0;
        previewScroll.scrollTop = 0;
        if (layoutMode === "read") {
            setLayoutMode("split", false);
        }
        updateFileHeaderUI();
        renderMarkdownPreview();
        renderFolderFilesList();
        renderHistoryList();
        saveSessionNow();
        ta.focus();
    };

    // Top toolbar & left sidebar file buttons
    byId("md-btn-new").addEventListener("click", createNewMarkdownDocument);
    byId("md-btn-side-new").addEventListener("click", createNewMarkdownDocument);

    // Save New Document Modal (Current Dir vs Pick Dir)
    const newSaveModal = byId("md-new-save-modal");
    const newSaveInput = byId<HTMLInputElement>("md-new-save-name");
    const saveToCurrentDir = async () => {
        let name = newSaveInput.value.trim();
        if (!name) {
            showToast("请输入有效的文件名", "error");
            newSaveInput.focus();
            return;
        }
        if (/[\\/:*?"<>|]/.test(name) || name === "." || name === "..") {
            showToast("文件名不能包含路径分隔符或非法字符", "error");
            newSaveInput.focus();
            return;
        }
        if (!name.toLowerCase().endsWith(".md") && !name.toLowerCase().endsWith(".txt")) {
            name += ".md";
        }
        if (!currentFolderPath) {
            newSaveModal.classList.add("hidden");
            await finishMarkdownSave("", name);
            return;
        }
        const sep = currentFolderPath.includes("/") && !currentFolderPath.includes("\\") ? "/" : "\\";
        const fullPath = `${currentFolderPath.replace(/[\\/]+$/, "")}${sep}${name}`;
        newSaveModal.classList.add("hidden");
        await finishMarkdownSave(fullPath, name);
    };
    byId("btn-md-new-save-cancel").addEventListener("click", () => {
        newSaveModal.classList.add("hidden");
    });
    byId("btn-md-new-save-cur").addEventListener("click", () => void saveToCurrentDir());
    byId("btn-md-new-save-pick").addEventListener("click", () => {
        let name = newSaveInput.value.trim() || suggestNewMarkdownFilename(ta.value);
        if (!name.toLowerCase().endsWith(".md") && !name.toLowerCase().endsWith(".txt")) {
            name += ".md";
        }
        newSaveModal.classList.add("hidden");
        void finishMarkdownSave("", name);
    });
    newSaveInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
            e.preventDefault();
            void saveToCurrentDir();
        } else if (e.key === "Escape") {
            newSaveModal.classList.add("hidden");
        }
    });
    newSaveModal.addEventListener("click", (e) => {
        if (e.target === newSaveModal) newSaveModal.classList.add("hidden");
    });

    // Global Ctrl+S inside Markdown view (even when focus is outside textarea)
    document.addEventListener("keydown", (e) => {
        if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "s") return;
        const view = document.getElementById("view-markdown");
        if (!view || view.classList.contains("hidden")) return;
        if (document.activeElement === ta) return; // already handled by ta keydown
        e.preventDefault();
        void saveMarkdown(e.shiftKey);
    });

    // Editable breadcrumb path bar (up button, click crumbs, or edit/delete path + Enter)
    const pathBar = byId("md-path-bar");
    const pathCrumbs = byId("md-path-crumbs");
    const pathInput = byId<HTMLInputElement>("md-path-input");
    const enterPathEditMode = () => {
        pathCrumbs.classList.add("hidden");
        pathInput.classList.remove("hidden");
        pathInput.value = currentFolderPath;
        pathInput.focus();
        pathInput.setSelectionRange(pathInput.value.length, pathInput.value.length);
    };
    const exitPathEditMode = () => {
        pathInput.classList.add("hidden");
        pathCrumbs.classList.remove("hidden");
    };
    byId("md-btn-parent-folder").addEventListener("click", (e) => {
        e.stopPropagation();
        const parent = parentDirOf(currentFolderPath);
        if (parent) void navigateToFolder(parent);
    });
    byId("md-btn-edit-path").addEventListener("click", (e) => {
        e.stopPropagation();
        if (pathInput.classList.contains("hidden")) {
            enterPathEditMode();
        } else {
            const next = pathInput.value.trim();
            exitPathEditMode();
            if (next && normalizeFileKey(next) !== normalizeFileKey(currentFolderPath)) {
                void navigateToFolder(next);
            }
        }
    });
    pathBar.addEventListener("dblclick", (e) => {
        if ((e.target as HTMLElement).closest("button")) return;
        enterPathEditMode();
    });
    pathInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
            e.preventDefault();
            const next = pathInput.value.trim();
            exitPathEditMode();
            if (next) {
                void navigateToFolder(next);
            }
        } else if (e.key === "Escape") {
            e.preventDefault();
            exitPathEditMode();
        }
    });
    pathInput.addEventListener("blur", () => {
        setTimeout(() => {
            if (document.activeElement !== pathInput) {
                exitPathEditMode();
            }
        }, 120);
    });

    byId("md-btn-open").addEventListener("click", () => void pickAndOpenSingleMarkdownFile());
    byId("md-btn-side-open-file").addEventListener("click", () => void pickAndOpenSingleMarkdownFile());
    byId("md-btn-open-folder").addEventListener("click", () => void pickAndOpenMarkdownFolder());
    byId("md-btn-change-folder").addEventListener("click", () => void pickAndOpenMarkdownFolder());
    byId("md-btn-refresh-folder").addEventListener("click", () => {
        if (!currentFolderPath) {
            void pickAndOpenMarkdownFolder();
            return;
        }
        void loadFolderIntoSidebar(currentFolderPath, false).then(() =>
            showToast(`已刷新目录（共 ${folderFiles.length} 个 .md）`, "success"),
        );
    });
    byId<HTMLInputElement>("md-file-filter").addEventListener("input", (e) => {
        fileFilterQuery = (e.target as HTMLInputElement).value;
        renderFolderFilesList();
    });
    byId("md-side-tab-files").addEventListener("click", () => setSideTab("files", true));
    byId("md-side-tab-history").addEventListener("click", () => setSideTab("history", true));
    byId("md-side-tab-toc").addEventListener("click", () => setSideTab("toc", true));
    byId("md-btn-clear-history").addEventListener("click", async () => {
        try {
            historyEntries = await SettingsService.RemoveMarkdownHistory("");
            renderHistoryList();
            showToast("已清空 Markdown 历史记录", "success");
        } catch (err) {
            showToast(describeError(err), "error");
        }
    });

    byId("md-btn-save").addEventListener("click", () => void saveMarkdown(false));
    byId("md-btn-save-as").addEventListener("click", () => void saveMarkdown(true));
    byId("md-btn-export-html").addEventListener("click", () => void exportMarkdownHtml());
    byId("md-btn-export-pdf").addEventListener("click", () => printOrSaveMarkdownPdf());

    byId("md-mode-split").addEventListener("click", () => {
        if (immersiveActive) setImmersiveMode(false);
        setLayoutMode("split");
    });
    byId("md-mode-edit").addEventListener("click", () => {
        if (immersiveActive) setImmersiveMode(false);
        setLayoutMode("edit");
    });
    byId("md-mode-read").addEventListener("click", () => {
        if (immersiveActive) setImmersiveMode(false);
        setLayoutMode("read");
    });
    byId("md-mode-immersive").addEventListener("click", () => setImmersiveMode(!immersiveActive));
    byId("md-btn-toc").addEventListener("click", () => setTocVisible(!tocVisible));
    byId("md-btn-find").addEventListener("click", () => openFindBar());
    byId("md-btn-translate-doc").addEventListener("click", () => void toggleDocumentTranslation());
    byId("md-btn-export-trans").addEventListener("click", () => openExportTransModal());

    // Bottom-Right Floating Immersive Utility Menu (Hover-intent + Click toggle)
    const dockZone = byId("md-immersive-dock");
    const fabOrb = byId("md-fab-orb");
    let dockCloseTimer: ReturnType<typeof setTimeout> | null = null;
    const openDockMenu = () => {
        if (dockCloseTimer) {
            clearTimeout(dockCloseTimer);
            dockCloseTimer = null;
        }
        dockZone.classList.add("is-open");
    };
    const scheduleCloseDockMenu = () => {
        if (dockZone.classList.contains("tour-pin-open")) return;
        if (dockCloseTimer) clearTimeout(dockCloseTimer);
        dockCloseTimer = setTimeout(() => {
            if (!dockZone.classList.contains("tour-pin-open")) {
                dockZone.classList.remove("is-open");
            }
            dockCloseTimer = null;
        }, 220);
    };
    dockZone.addEventListener("mouseenter", openDockMenu);
    dockZone.addEventListener("mouseleave", scheduleCloseDockMenu);
    fabOrb.addEventListener("click", (e) => {
        e.stopPropagation();
        if (dockZone.classList.contains("tour-pin-open")) return;
        if (dockZone.classList.contains("is-open")) {
            dockZone.classList.remove("is-open");
        } else {
            openDockMenu();
        }
    });
    document.addEventListener("click", (e) => {
        if (dockZone.classList.contains("tour-pin-open")) return;
        if (!dockZone.contains(e.target as Node)) {
            dockZone.classList.remove("is-open");
        }
    });

    // Reading/Editor font scale (80% - 150%)
    let mdFontScale = 1;
    try {
        const savedScale = Number(localStorage.getItem(FONT_SCALE_KEY));
        if (Number.isFinite(savedScale) && savedScale >= 0.8 && savedScale <= 1.5) {
            mdFontScale = savedScale;
        }
    } catch {
        // Ignore
    }
    const applyMdFontScale = (scale: number, persistScale = true) => {
        mdFontScale = Math.round(Math.min(1.5, Math.max(0.8, scale)) * 10) / 10;
        document.documentElement.style.setProperty("--md-font-scale", String(mdFontScale));
        byId("md-dock-font-reset").textContent = `${Math.round(mdFontScale * 100)}%`;
        if (persistScale) {
            try {
                localStorage.setItem(FONT_SCALE_KEY, String(mdFontScale));
            } catch {
                // Ignore
            }
        }
    };
    applyMdFontScale(mdFontScale, false);
    byId("md-dock-font-dec").addEventListener("click", () => applyMdFontScale(mdFontScale - 0.1));
    byId("md-dock-font-inc").addEventListener("click", () => applyMdFontScale(mdFontScale + 0.1));
    byId("md-dock-font-reset").addEventListener("click", () => applyMdFontScale(1));

    byId("md-dock-split").addEventListener("click", () => setLayoutMode("split"));
    byId("md-dock-edit").addEventListener("click", () => setLayoutMode("edit"));
    byId("md-dock-read").addEventListener("click", () => setLayoutMode("read"));
    byId("md-dock-find").addEventListener("click", () => {
        dockZone.classList.remove("is-open");
        openFindBar();
    });
    byId("md-dock-toggle-side").addEventListener("click", () => setTocVisible(!tocVisible));
    byId("md-dock-scroll-top").addEventListener("click", () => {
        previewScroll.scrollTo({ top: 0, behavior: "smooth" });
        ta.scrollTo({ top: 0, behavior: "smooth" });
    });
    byId("md-dock-copy-md").addEventListener("click", async () => {
        const ok = await copyText(ta.value);
        if (ok) showToast("已复制整篇 Markdown 源码", "success");
    });
    byId("md-dock-translate-google").addEventListener("click", () => void toggleDocumentTranslationForEngine(false));
    byId("md-dock-translate-ai").addEventListener("click", () => void toggleDocumentTranslationForEngine(true));
    byId("md-dock-export-trans").addEventListener("click", () => {
        dockZone.classList.remove("is-open");
        openExportTransModal();
    });
    byId("md-dock-theme").addEventListener("click", async () => {
        const isLight = document.documentElement.getAttribute("data-theme") === "light";
        const next: ThemeMode = isLight ? "dark" : "light";
        applyTheme(next);
        syncDockThemeButton();
        // Re-render Mermaid diagrams in the newly selected theme palette!
        renderMarkdownPreview(true);
        const sel = document.getElementById("setting-theme") as HTMLSelectElement | null;
        if (sel) sel.value = next;
        await SettingsService.SetTheme(next).catch(() => {});
    });
    byId("md-dock-minimize").addEventListener("click", () => {
        dockZone.classList.remove("is-open");
        saveSessionNow();
        immersiveActive = true;
        immersiveMinimized = true;
        syncMarkdownImmersiveBody(false);
        onMinimizeImmersiveCb?.();
    });
    byId("md-dock-exit").addEventListener("click", () => {
        dockZone.classList.remove("is-open");
        immersiveMinimized = false;
        setImmersiveMode(false);
    });
    byId("md-pill-restore").addEventListener("click", () => {
        immersiveMinimized = false;
        immersiveActive = true;
        onRestoreImmersiveCb?.();
    });
    byId("md-pill-close").addEventListener("click", () => {
        immersiveMinimized = false;
        immersiveActive = false;
        syncMarkdownImmersiveBody(false);
    });

    initFindAndTranslationFeatures();
}

// ============================================================================
// In-Document Search (Ctrl+F), Virtual Bilingual Translation & Selection Card
// ============================================================================

let findCaseSensitive = false;
let findHits: HTMLElement[] = [];
let findTextareaRanges: Array<{ start: number; end: number }> = [];
let findCurrentIdx = -1;

let docTranslateActive = false;
let docTranslateUseAI = false;
let docTranslateSeq = 0;
let currentDocPinned: Record<string, PinnedVirtualTrans> = {};
const virtualTransCache = new Map<string, string>();

function currentDocTransKey(): string {
    return currentFilePath ? currentFilePath.toLowerCase() : "__untitled_draft__";
}

async function persistCurrentDocTransState() {
    const docKey = currentDocTransKey();
    if (!docKey) return;
    await saveDocTransState({
        docKey,
        active: docTranslateActive,
        useAI: docTranslateUseAI,
        pinned: { ...currentDocPinned },
        updatedAt: Date.now(),
    });
}

let selTransSeq = 0;
let selTransCurrentText = "";
let selTransCurrentResult = "";
let selTransAnchorBlock: HTMLElement | null = null;
let readCtxSelectedText = "";
let readCtxTargetBlock: HTMLElement | null = null;
let readCtxClientX = 0;
let readCtxClientY = 0;

function detectTargetLang(text: string): string {
    let cjk = 0;
    let total = 0;
    for (const ch of text) {
        const code = ch.codePointAt(0) || 0;
        if (code > 32) {
            total++;
            if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3400 && code <= 0x4dbf)) {
                cjk++;
            }
        }
    }
    return total > 0 && cjk / total > 0.25 ? "en" : "zh-CN";
}

function clearFindHighlights() {
    const paper = document.getElementById("md-preview-paper");
    if (paper) {
        paper.querySelectorAll<HTMLElement>("mark.md-find-hit").forEach((m) => {
            const parent = m.parentNode;
            if (!parent) return;
            parent.replaceChild(document.createTextNode(m.textContent || ""), m);
            parent.normalize();
        });
    }
    findHits = [];
    findTextareaRanges = [];
    findCurrentIdx = -1;
}

function updateFindCountUI(query: string) {
    const countEl = byId("md-find-count");
    const total = layoutMode === "edit" ? findTextareaRanges.length : findHits.length;
    if (!query) {
        countEl.textContent = "0 / 0";
        countEl.classList.remove("no-match");
        return;
    }
    if (total === 0) {
        countEl.textContent = "0 / 0";
        countEl.classList.add("no-match");
    } else {
        countEl.textContent = `${findCurrentIdx + 1} / ${total}`;
        countEl.classList.remove("no-match");
    }
}

function highlightCurrentFindMatch() {
    if (layoutMode === "edit") {
        const ta = byId<HTMLTextAreaElement>("md-textarea");
        const r = findTextareaRanges[findCurrentIdx];
        if (!r) return;
        ta.focus();
        ta.setSelectionRange(r.start, r.end);
        // Approximate scroll to matched line
        const lineIdx = ta.value.slice(0, r.start).split("\n").length - 1;
        ta.scrollTop = Math.max(0, lineIdx * 24 - ta.clientHeight / 3);
        return;
    }
    findHits.forEach((el, idx) => el.classList.toggle("current", idx === findCurrentIdx));
    const cur = findHits[findCurrentIdx];
    if (cur) {
        cur.scrollIntoView({ behavior: "smooth", block: "center" });
    }
}

function runFindSearch() {
    clearFindHighlights();
    const query = byId<HTMLInputElement>("md-find-input").value;
    if (!query) {
        updateFindCountUI("");
        return;
    }

    if (layoutMode === "edit") {
        const src = byId<HTMLTextAreaElement>("md-textarea").value;
        const hay = findCaseSensitive ? src : src.toLowerCase();
        const needle = findCaseSensitive ? query : query.toLowerCase();
        let pos = 0;
        while (needle.length > 0) {
            const idx = hay.indexOf(needle, pos);
            if (idx < 0) break;
            findTextareaRanges.push({ start: idx, end: idx + needle.length });
            pos = idx + needle.length;
            if (findTextareaRanges.length >= 1000) break;
        }
        if (findTextareaRanges.length > 0) {
            findCurrentIdx = 0;
            highlightCurrentFindMatch();
        }
        updateFindCountUI(query);
        return;
    }

    const paper = byId("md-preview-paper");
    const needle = findCaseSensitive ? query : query.toLowerCase();
    const walker = document.createTreeWalker(paper, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
            if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
            const parent = node.parentElement;
            if (!parent) return NodeFilter.FILTER_REJECT;
            if (parent.closest("svg, style, script, .md-mermaid-block, .md-virtual-trans")) {
                return NodeFilter.FILTER_REJECT;
            }
            return NodeFilter.FILTER_ACCEPT;
        },
    });

    const textNodes: Text[] = [];
    let n: Node | null;
    while ((n = walker.nextNode())) {
        textNodes.push(n as Text);
    }

    for (const textNode of textNodes) {
        const raw = textNode.nodeValue || "";
        const cmp = findCaseSensitive ? raw : raw.toLowerCase();
        if (!cmp.includes(needle)) continue;

        const frag = document.createDocumentFragment();
        let last = 0;
        let idx = cmp.indexOf(needle, last);
        while (idx !== -1 && findHits.length < 1000) {
            if (idx > last) {
                frag.appendChild(document.createTextNode(raw.slice(last, idx)));
            }
            const mark = document.createElement("mark");
            mark.className = "md-find-hit";
            mark.textContent = raw.slice(idx, idx + query.length);
            frag.appendChild(mark);
            findHits.push(mark);
            last = idx + query.length;
            idx = cmp.indexOf(needle, last);
        }
        if (last < raw.length) {
            frag.appendChild(document.createTextNode(raw.slice(last)));
        }
        textNode.parentNode?.replaceChild(frag, textNode);
    }

    if (findHits.length > 0) {
        findCurrentIdx = 0;
        highlightCurrentFindMatch();
    }
    updateFindCountUI(query);
}

function jumpFindMatch(delta: number) {
    const total = layoutMode === "edit" ? findTextareaRanges.length : findHits.length;
    if (total === 0) return;
    findCurrentIdx = (findCurrentIdx + delta + total) % total;
    highlightCurrentFindMatch();
    updateFindCountUI(byId<HTMLInputElement>("md-find-input").value);
}

function openFindBar(prefill?: string) {
    const bar = byId("md-find-bar");
    const inp = byId<HTMLInputElement>("md-find-input");
    bar.classList.remove("hidden");
    const selText = (window.getSelection()?.toString() || "").trim();
    if (prefill !== undefined) {
        inp.value = prefill;
    } else if (selText && !selText.includes("\n") && selText.length <= 80) {
        inp.value = selText;
    }
    inp.focus();
    inp.select();
    runFindSearch();
}

function closeFindBar(): boolean {
    const bar = document.getElementById("md-find-bar");
    if (!bar || bar.classList.contains("hidden")) return false;
    bar.classList.add("hidden");
    clearFindHighlights();
    return true;
}

function isDocAIEnabled(): boolean {
    const chk = document.getElementById("md-doc-ai-toggle") as HTMLInputElement | null;
    return Boolean(chk?.checked);
}

function syncDocTranslateButtons() {
    const useAI = docTranslateActive ? docTranslateUseAI : isDocAIEnabled();
    const btn = document.getElementById("md-btn-translate-doc");
    const chip = document.getElementById("md-doc-ai-chip");
    const dockGoogle = document.getElementById("md-dock-translate-google");
    const dockAI = document.getElementById("md-dock-translate-ai");
    chip?.classList.toggle("is-on", isDocAIEnabled());
    btn?.classList.toggle("active", docTranslateActive);
    if (btn) {
        if (docTranslateActive) {
            btn.textContent = useAI ? "✨ 关闭译文 · AI" : "🌐 关闭译文 · Google";
        } else {
            btn.textContent = isDocAIEnabled() ? "✨ 双语译文 · AI" : "🌐 双语译文 · Google";
        }
    }
    dockGoogle?.classList.toggle("active", docTranslateActive && !docTranslateUseAI);
    dockAI?.classList.toggle("active", docTranslateActive && docTranslateUseAI);
}

function clearDocumentVirtualTranslations(persist = true) {
    docTranslateSeq++;
    docTranslateActive = false;
    currentDocPinned = {};
    void TranslateService.CancelBilingual().catch(() => {});
    document.querySelectorAll("#md-preview-paper .md-virtual-trans").forEach((el) => el.remove());
    syncDocTranslateButtons();
    if (persist) {
        void persistCurrentDocTransState();
    }
}

function setVirtualTransBody(node: HTMLElement, text: string) {
    const body = node.querySelector(".md-virtual-trans-text");
    if (!body) return;
    body.innerHTML = sanitizeInlineHtml(text);
}

function createVirtualTransNode(
    initialText: string,
    loading = false,
    engineLabel = "Google",
    isAI = false,
    sourceTextKey?: string,
): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = `md-virtual-trans${loading ? " is-loading" : ""}`;

    const tag = document.createElement("span");
    tag.className = `md-virtual-trans-tag${isAI ? " is-ai" : ""}`;
    tag.textContent = engineLabel;

    const body = document.createElement("span");
    body.className = "md-virtual-trans-text";
    if (loading) {
        body.textContent = initialText;
    } else {
        body.innerHTML = sanitizeInlineHtml(initialText);
    }

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "md-virtual-trans-close";
    closeBtn.title = "隐藏此条虚拟译文";
    closeBtn.textContent = "✕";
    closeBtn.addEventListener("click", () => {
        wrap.remove();
        if (sourceTextKey && currentDocPinned[sourceTextKey]) {
            delete currentDocPinned[sourceTextKey];
            void persistCurrentDocTransState();
        }
    });

    wrap.append(tag, body, closeBtn);
    return wrap;
}

function insertVirtualTransAfter(block: HTMLElement, node: HTMLElement) {
    // Remove any existing virtual translation directly after this block
    const next = block.nextElementSibling;
    if (next && next.classList.contains("md-virtual-trans")) {
        next.remove();
    }
    if (block.tagName === "TD" || block.tagName === "TH" || block.tagName === "LI") {
        block.querySelector(":scope > .md-virtual-trans")?.remove();
        block.appendChild(node);
    } else {
        block.insertAdjacentElement("afterend", node);
    }
}

function extractReadableBlockText(block: HTMLElement): string {
    const clone = block.cloneNode(true) as HTMLElement;
    clone.querySelectorAll(".md-virtual-trans, pre, .md-mermaid-block, ul, ol").forEach((n) => n.remove());
    return (clone.textContent || "").replace(/\s+/g, " ").trim();
}

async function resolveVirtualAIEnabled(): Promise<boolean> {
    try {
        const s = await SettingsService.Get();
        return Boolean(s.translateAiEnabled);
    } catch {
        return false;
    }
}

async function translateSingleBlockVirtually(block: HTMLElement) {
    const text = extractReadableBlockText(block);
    if (!text) {
        showToast("当前段落没有可翻译的文本");
        return;
    }
    const useAI = isDocAIEnabled();
    const targetLang = detectTargetLang(text);
    const cacheKey = `${useAI ? "ai" : "std"}|${targetLang}|${text}`;
    const engLabel = useAI ? "AI" : "Google";

    const node = createVirtualTransNode("正在翻译…", true, engLabel, useAI);
    insertVirtualTransAfter(block, node);

    const cached = virtualTransCache.get(cacheKey) || (await getCachedParagraph(cacheKey));
    if (cached) {
        virtualTransCache.set(cacheKey, cached);
        node.classList.remove("is-loading");
        setVirtualTransBody(node, cached);
        currentDocPinned[text] = { text: cached, engineLabel: engLabel, isAI: useAI };
        void persistCurrentDocTransState();
        return;
    }

    try {
        const res = await TranslateService.Translate(text, "auto", targetLang, useAI);
        virtualTransCache.set(cacheKey, res.text);
        void putCachedParagraph(cacheKey, res.text);
        node.classList.remove("is-loading");
        setVirtualTransBody(node, res.text);
        const finalEng = !useAI && res.engine ? res.engine.replace(/ 翻译$/, "") : engLabel;
        const tag = node.querySelector(".md-virtual-trans-tag");
        if (tag) tag.textContent = finalEng;
        currentDocPinned[text] = { text: res.text, engineLabel: finalEng, isAI: useAI };
        void persistCurrentDocTransState();
    } catch (err) {
        node.classList.remove("is-loading");
        node.classList.add("is-error");
        const body = node.querySelector(".md-virtual-trans-text");
        if (body) body.textContent = `翻译失败：${describeError(err)}`;
    }
}

async function toggleDocumentTranslationForEngine(useAI: boolean) {
    if (docTranslateActive && docTranslateUseAI === useAI) {
        clearDocumentVirtualTranslations(true);
        showToast("已关闭虚拟双语译文（原文档未作任何修改）");
        return;
    }
    if (useAI) {
        const chosen = await pickAIModel({
            title: "选择 AI 双语翻译模型",
            subtitle: "选择用于全文双语对照的 AI 模型，支持 5 秒连接测试",
            confirmLabel: "开始 AI 双语翻译",
        });
        if (!chosen) return;
    }
    if (docTranslateActive) {
        clearDocumentVirtualTranslations(false);
    }
    const aiChk = document.getElementById("md-doc-ai-toggle") as HTMLInputElement | null;
    if (aiChk && aiChk.checked !== useAI) {
        aiChk.checked = useAI;
        try {
            const cur = await SettingsService.Get();
            cur.translateAiEnabled = useAI;
            await SettingsService.SaveOptions(new SettingsData(cur));
        } catch {
            // Ignore
        }
    }
    await runDocumentTranslation(useAI, true);
}

async function toggleDocumentTranslation() {
    if (docTranslateActive) {
        clearDocumentVirtualTranslations(true);
        showToast("已关闭虚拟双语译文（原文档未作任何修改）");
        return;
    }
    const useAI = isDocAIEnabled();
    if (useAI) {
        const chosen = await pickAIModel({
            title: "选择 AI 双语翻译模型",
            subtitle: "选择用于全文双语对照的 AI 模型，支持 5 秒连接测试",
            confirmLabel: "开始 AI 双语翻译",
        });
        if (!chosen) return;
    }
    await runDocumentTranslation(useAI, true);
}

async function restoreVirtualTranslationsForDoc(docKey: string, expectedSeq: number) {
    const saved = await getDocTransState(docKey);
    if (!saved || expectedSeq !== docTranslateSeq) return;
    currentDocPinned = saved.pinned ? { ...saved.pinned } : {};

    if (saved.active) {
        await runDocumentTranslation(Boolean(saved.useAI), false);
        return;
    }
    const pinnedKeys = Object.keys(currentDocPinned);
    if (pinnedKeys.length === 0) return;
    const paper = document.getElementById("md-preview-paper");
    if (!paper) return;
    paper.querySelectorAll<HTMLElement>("h1, h2, h3, h4, p, li, td").forEach((block) => {
        if (block.closest("pre, .md-mermaid-block, .md-virtual-trans")) return;
        const txt = extractReadableBlockText(block);
        const pin = currentDocPinned[txt];
        if (pin) {
            insertVirtualTransAfter(
                block,
                createVirtualTransNode(pin.text, false, pin.engineLabel, pin.isAI, txt),
            );
        }
    });
}

async function runDocumentTranslation(useAI: boolean, announce: boolean) {
    if (layoutMode === "edit") {
        setLayoutMode("split");
    }

    const paper = byId("md-preview-paper");
    const scroller = byId("md-preview-scroll");
    const candidates = Array.from(
        paper.querySelectorAll<HTMLElement>("h1, h2, h3, h4, p, li, td"),
    ).filter((el) => {
        if (el.closest("pre, .md-mermaid-block, .md-virtual-trans")) return false;
        if (el.tagName === "P" && el.parentElement?.tagName === "LI") return false;
        const txt = extractReadableBlockText(el);
        return txt.length >= 2;
    });

    if (candidates.length === 0) {
        if (announce) showToast("当前文档没有可翻译的段落");
        return;
    }

    docTranslateActive = true;
    docTranslateUseAI = useAI;
    const seq = ++docTranslateSeq;
    const engLabel = useAI ? "AI" : "Google";
    syncDocTranslateButtons();
    void persistCurrentDocTransState();

    // Prioritize blocks near the current reading viewport first!
    const viewTop = scroller.getBoundingClientRect().top;
    const ordered = [...candidates].sort((a, b) => {
        const da = Math.abs(a.getBoundingClientRect().top - viewTop);
        const db = Math.abs(b.getBoundingClientRect().top - viewTop);
        return da - db;
    });

    const queue = await Promise.all(
        ordered.map(async (block) => {
            const text = extractReadableBlockText(block);
            const targetLang = detectTargetLang(text);
            const cacheKey = `${useAI ? "ai" : "std"}|${targetLang}|${text}`;
            let cached = virtualTransCache.get(cacheKey);
            if (!cached) {
                cached = await getCachedParagraph(cacheKey);
                if (cached) virtualTransCache.set(cacheKey, cached);
            }
            const node = createVirtualTransNode(cached || "正在翻译…", !cached, engLabel, useAI, text);
            insertVirtualTransAfter(block, node);
            return { text, targetLang, cacheKey, node, cached };
        }),
    );
    if (seq !== docTranslateSeq) return;

    const pending = queue.filter((q) => !q.cached);
    if (announce && pending.length > 0) {
        showToast(
            `正在使用 ${useAI ? "AI 精翻" : "Google 翻译"} 虚拟翻译 ${pending.length} 个段落（自动本地缓存，不修改原文件）…`,
        );
    } else if (announce && pending.length === 0) {
        showToast(`已从本地虚拟缓存秒开 ${queue.length} 段双语译文`, "success");
    }
    if (useAI && pending.length > 1) {
        // Pack up to 6 paragraphs (same targetLang) into one stateless AI batch call (~6x fewer round trips)
        const batches: Array<{ targetLang: string; items: typeof pending }> = [];
        for (const item of pending) {
            const last = batches[batches.length - 1];
            if (last && last.targetLang === item.targetLang && last.items.length < 6) {
                last.items.push(item);
            } else {
                batches.push({ targetLang: item.targetLang, items: [item] });
            }
        }
        let bIdx = 0;
        const batchWorkers = Array.from({ length: Math.min(2, batches.length) }, async () => {
            while (bIdx < batches.length) {
                if (seq !== docTranslateSeq) return;
                const batch = batches[bIdx++];
                try {
                    const results = await TranslateService.TranslateBatch(
                        batch.items.map((x) => x.text),
                        "auto",
                        batch.targetLang,
                        true,
                    );
                    if (seq !== docTranslateSeq) return;
                    batch.items.forEach((item, idx) => {
                        const translated = results[idx] || "";
                        if (translated) {
                            virtualTransCache.set(item.cacheKey, translated);
                            void putCachedParagraph(item.cacheKey, translated);
                        }
                        item.node.classList.remove("is-loading");
                        setVirtualTransBody(item.node, translated || "（无译文）");
                    });
                } catch (err) {
                    if (seq !== docTranslateSeq) return;
                    const errMsg = `翻译失败：${describeError(err)}`;
                    batch.items.forEach((item) => {
                        item.node.classList.remove("is-loading");
                        item.node.classList.add("is-error");
                        const body = item.node.querySelector(".md-virtual-trans-text");
                        if (body) body.textContent = errMsg;
                    });
                }
            }
        });
        await Promise.all(batchWorkers);
        return;
    }

    let cursor = 0;
    const workers = Array.from({ length: Math.min(3, pending.length) }, async () => {
        while (cursor < pending.length) {
            if (seq !== docTranslateSeq) return;
            const item = pending[cursor++];
            try {
                const res = await TranslateService.Translate(item.text, "auto", item.targetLang, useAI);
                if (seq !== docTranslateSeq) return;
                virtualTransCache.set(item.cacheKey, res.text);
                void putCachedParagraph(item.cacheKey, res.text);
                item.node.classList.remove("is-loading");
                setVirtualTransBody(item.node, res.text);
            } catch (err) {
                if (seq !== docTranslateSeq) return;
                item.node.classList.remove("is-loading");
                item.node.classList.add("is-error");
                const body = item.node.querySelector(".md-virtual-trans-text");
                if (body) body.textContent = `翻译失败：${describeError(err)}`;
            }
        }
    });
    await Promise.all(workers);
}

function hideReadContextMenu(): boolean {
    const menu = document.getElementById("md-read-ctx-menu");
    if (!menu || menu.classList.contains("hidden")) return false;
    menu.classList.add("hidden");
    return true;
}

function hideSelectionTransCard(): boolean {
    const card = document.getElementById("md-sel-trans-card");
    if (!card || card.classList.contains("hidden")) return false;
    card.classList.add("hidden");
    selTransSeq++;
    return true;
}

async function openSelectionTransCard(text: string, anchorX: number, anchorY: number, block: HTMLElement | null) {
    selTransCurrentText = text;
    selTransCurrentResult = "";
    selTransAnchorBlock = block;

    const card = byId("md-sel-trans-card");
    const aiChk = byId<HTMLInputElement>("md-sel-trans-ai");
    aiChk.checked = await resolveVirtualAIEnabled();

    byId("md-sel-trans-src").textContent = text;
    byId("md-sel-trans-body").textContent = "正在翻译…";
    byId("md-sel-trans-meta").textContent = "";
    byId("md-sel-trans-pin").classList.toggle("hidden", !block);

    card.classList.remove("hidden");
    const rect = card.getBoundingClientRect();
    const x = Math.max(12, Math.min(anchorX, window.innerWidth - rect.width - 14));
    const y = Math.max(12, Math.min(anchorY + 10, window.innerHeight - Math.max(rect.height, 220) - 14));
    card.style.left = `${x}px`;
    card.style.top = `${y}px`;

    await runSelectionCardTranslation();
}

async function runSelectionCardTranslation() {
    const text = selTransCurrentText.trim();
    if (!text) return;
    const seq = ++selTransSeq;
    const useAI = byId<HTMLInputElement>("md-sel-trans-ai").checked;
    const targetLang = detectTargetLang(text);

    const bodyEl = byId("md-sel-trans-body");
    const metaEl = byId("md-sel-trans-meta");
    const engineEl = byId("md-sel-trans-engine");
    bodyEl.textContent = useAI ? "✨ AI 正在精翻…" : "正在翻译…";
    metaEl.textContent = "";
    engineEl.textContent = useAI ? "AI 精翻" : "Google 翻译";

    try {
        const res = await TranslateService.Translate(text, "auto", targetLang, useAI);
        if (seq !== selTransSeq) return;
        selTransCurrentResult = res.text;
        bodyEl.textContent = res.text;
        engineEl.textContent = res.engine || (useAI ? "AI 精翻" : "Google 翻译");
        metaEl.textContent = `${res.latencyMs} ms`;
    } catch (err) {
        if (seq !== selTransSeq) return;
        bodyEl.textContent = `翻译失败：${describeError(err)}`;
        metaEl.textContent = "";
    }
}

export function closeMarkdownOverlays(): boolean {
    const renameModal = document.getElementById("md-rename-modal");
    if (renameModal && !renameModal.classList.contains("hidden")) {
        renameModal.classList.add("hidden");
        return true;
    }
    const expModal = document.getElementById("md-export-trans-modal");
    if (expModal && !expModal.classList.contains("hidden") && !exportTransRunning) {
        expModal.classList.add("hidden");
        return true;
    }
    if (hideFileContextMenu()) return true;
    if (hideSelectionTransCard()) return true;
    if (hideReadContextMenu()) return true;
    if (closeFindBar()) return true;
    return false;
}

function initFindAndTranslationFeatures() {
    const findInput = byId<HTMLInputElement>("md-find-input");
    findInput.addEventListener("input", () => runFindSearch());
    findInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
            e.preventDefault();
            jumpFindMatch(e.shiftKey ? -1 : 1);
        } else if (e.key === "Escape") {
            e.preventDefault();
            closeFindBar();
        }
    });
    byId("md-find-prev").addEventListener("click", () => jumpFindMatch(-1));
    byId("md-find-next").addEventListener("click", () => jumpFindMatch(1));
    byId("md-find-close").addEventListener("click", () => closeFindBar());
    byId("md-find-case").addEventListener("click", () => {
        findCaseSensitive = !findCaseSensitive;
        byId("md-find-case").classList.toggle("active", findCaseSensitive);
        runFindSearch();
    });

    // Global Ctrl+F / Cmd+F inside Markdown view
    document.addEventListener("keydown", (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
            const mdView = document.getElementById("view-markdown");
            if (!mdView || mdView.classList.contains("hidden")) return;
            e.preventDefault();
            openFindBar();
        }
    });

    // Reading Pane Right-Click Context Menu (Youdao-style Selection Translate + Paragraph Translate)
    byId("md-preview-paper").addEventListener("contextmenu", (e) => {
        const target = e.target as HTMLElement;
        if (target.closest(".md-virtual-trans")) return;
        const selText = (window.getSelection()?.toString() || "").trim();
        const block = target.closest<HTMLElement>("p, h1, h2, h3, h4, li, td");
        if (!selText && !block) return;

        e.preventDefault();
        readCtxSelectedText = selText;
        readCtxTargetBlock = block;
        readCtxClientX = e.clientX;
        readCtxClientY = e.clientY;

        const menu = byId("md-read-ctx-menu");
        byId("md-read-ctx-preview").textContent = selText
            ? `“${selText.slice(0, 26)}${selText.length > 26 ? "…" : ""}”`
            : "当前段落操作";
        byId("md-read-ctx-translate").classList.toggle("hidden", !selText);
        byId("md-read-ctx-copy").classList.toggle("hidden", !selText);
        byId("md-read-ctx-find").classList.toggle("hidden", !selText);
        byId("md-read-ctx-trans-block").classList.toggle("hidden", !block);

        menu.classList.remove("hidden");
        const rect = menu.getBoundingClientRect();
        menu.style.left = `${Math.min(e.clientX, window.innerWidth - rect.width - 10)}px`;
        menu.style.top = `${Math.min(e.clientY, window.innerHeight - rect.height - 10)}px`;
    });

    byId("md-read-ctx-translate").addEventListener("click", () => {
        hideReadContextMenu();
        if (readCtxSelectedText) {
            void openSelectionTransCard(
                readCtxSelectedText,
                readCtxClientX,
                readCtxClientY,
                readCtxTargetBlock,
            );
        }
    });
    byId("md-read-ctx-trans-block").addEventListener("click", () => {
        hideReadContextMenu();
        if (readCtxTargetBlock) {
            void translateSingleBlockVirtually(readCtxTargetBlock);
        }
    });
    byId("md-read-ctx-copy").addEventListener("click", () => {
        hideReadContextMenu();
        if (readCtxSelectedText) {
            showToast(copyText(readCtxSelectedText) ? "已复制到剪贴板" : "复制失败", "success");
        }
    });
    byId("md-read-ctx-find").addEventListener("click", () => {
        hideReadContextMenu();
        if (readCtxSelectedText) {
            openFindBar(readCtxSelectedText);
        }
    });

    // Selection Translation Card controls
    byId("md-sel-trans-close").addEventListener("click", () => hideSelectionTransCard());
    byId<HTMLInputElement>("md-sel-trans-ai").addEventListener("change", () => {
        void runSelectionCardTranslation();
    });
    byId("md-sel-trans-copy").addEventListener("click", () => {
        if (!selTransCurrentResult) return;
        showToast(copyText(selTransCurrentResult) ? "译文已复制到剪贴板" : "复制失败", "success");
    });
    byId("md-sel-trans-pin").addEventListener("click", () => {
        if (!selTransAnchorBlock || !selTransCurrentResult) return;
        const useAI = byId<HTMLInputElement>("md-sel-trans-ai").checked;
        const engLabel = useAI ? "AI" : "Google";
        const blockTxt = extractReadableBlockText(selTransAnchorBlock);
        const node = createVirtualTransNode(selTransCurrentResult, false, engLabel, useAI, blockTxt);
        insertVirtualTransAfter(selTransAnchorBlock, node);
        if (blockTxt) {
            currentDocPinned[blockTxt] = { text: selTransCurrentResult, engineLabel: engLabel, isAI: useAI };
            void persistCurrentDocTransState();
        }
        hideSelectionTransCard();
        showToast("已虚拟追加到段落下方并自动本地缓存（原文件未改动）", "success");
    });

    // Sync inline AI toggle on Markdown toolbar with global settings
    const docAiToggle = byId<HTMLInputElement>("md-doc-ai-toggle");
    const syncDocAIFromSettings = async () => {
        docAiToggle.checked = await resolveVirtualAIEnabled();
        syncDocTranslateButtons();
    };
    void syncDocAIFromSettings();
    Events.On(SettingsUpdated, () => {
        void syncDocAIFromSettings();
    });
    docAiToggle.addEventListener("change", async () => {
        syncDocTranslateButtons();
        try {
            const cur = await SettingsService.Get();
            cur.translateAiEnabled = docAiToggle.checked;
            await SettingsService.SaveOptions(new SettingsData(cur));
        } catch {
            // Ignore
        }
        if (docTranslateActive) {
            clearDocumentVirtualTranslations();
            void toggleDocumentTranslation();
        }
    });

    // Dismiss read menu / file menu / selection card on outside click
    document.addEventListener("mousedown", (e) => {
        const t = e.target as HTMLElement;
        if (!t.closest("#md-read-ctx-menu")) hideReadContextMenu();
        if (!t.closest("#md-file-ctx-menu")) hideFileContextMenu();
        if (!t.closest("#md-sel-trans-card") && !t.closest("#md-read-ctx-menu")) {
            hideSelectionTransCard();
        }
    });

    wireFileContextMenu();
    wireExportTransModal();
}

// ============================================================================
// Sidebar File Right-Click Context Menu (Transpile / Rename / Reveal / Copy / Delete)
// ============================================================================

let fileCtxTargetPath = "";
let fileCtxTargetName = "";

function hideFileContextMenu(): boolean {
    const menu = document.getElementById("md-file-ctx-menu");
    if (!menu || menu.classList.contains("hidden")) return false;
    menu.classList.add("hidden");
    return true;
}

function openFileContextMenu(
    filePath: string,
    fileName: string,
    clientX: number,
    clientY: number,
    isDir = false,
) {
    hideReadContextMenu();
    fileCtxTargetPath = filePath;
    fileCtxTargetName = fileName;

    const menu = byId("md-file-ctx-menu");
    byId("md-file-ctx-title").textContent = fileName;
    byId("md-file-ctx-title").title = filePath;

    byId("md-file-ctx-open-dir").classList.toggle("hidden", !isDir);
    byId("md-file-ctx-transpile").classList.toggle("hidden", isDir);
    byId("md-file-ctx-rename").classList.toggle("hidden", isDir);
    byId("md-file-ctx-del-sep").classList.toggle("hidden", isDir);
    byId("md-file-ctx-delete").classList.toggle("hidden", isDir);

    menu.classList.remove("hidden");
    const rect = menu.getBoundingClientRect();
    menu.style.left = `${Math.min(clientX, window.innerWidth - rect.width - 10)}px`;
    menu.style.top = `${Math.min(clientY, window.innerHeight - rect.height - 10)}px`;
}

function openRenameModal(filePath: string, fileName: string) {
    fileCtxTargetPath = filePath;
    fileCtxTargetName = fileName;
    const inp = byId<HTMLInputElement>("md-rename-input");
    inp.value = fileName;
    byId("md-rename-dir-hint").textContent = `所在目录：${parentDirOf(filePath) || "—"}`;
    byId("md-rename-modal").classList.remove("hidden");
    requestAnimationFrame(() => {
        inp.focus();
        const dot = fileName.lastIndexOf(".");
        inp.setSelectionRange(0, dot > 0 ? dot : fileName.length);
    });
}

function wireFileContextMenu() {
    byId("md-file-ctx-open-dir").addEventListener("click", () => {
        const target = fileCtxTargetPath;
        hideFileContextMenu();
        if (!target) return;
        void navigateToFolder(target);
    });

    byId("md-file-ctx-transpile").addEventListener("click", async () => {
        const target = fileCtxTargetPath;
        hideFileContextMenu();
        if (!target) return;
        if (currentFilePath.toLowerCase() !== target.toLowerCase()) {
            await openMarkdownPath(target);
        }
        openExportTransModal();
    });

    byId("md-file-ctx-rename").addEventListener("click", () => {
        const target = fileCtxTargetPath;
        const name = fileCtxTargetName;
        hideFileContextMenu();
        if (!target) return;
        openRenameModal(target, name);
    });

    byId("md-file-ctx-reveal").addEventListener("click", async () => {
        const target = fileCtxTargetPath;
        hideFileContextMenu();
        if (!target) return;
        try {
            await SettingsService.RevealInExplorer(target);
        } catch (err) {
            showToast(describeError(err), "error");
        }
    });

    byId("md-file-ctx-copypath").addEventListener("click", () => {
        const target = fileCtxTargetPath;
        hideFileContextMenu();
        if (!target) return;
        showToast(copyText(target) ? "文件路径已复制到剪贴板" : "复制失败", "success");
    });

    byId("md-file-ctx-delete").addEventListener("click", () => {
        const target = fileCtxTargetPath;
        const name = fileCtxTargetName;
        hideFileContextMenu();
        if (!target) return;

        openConfirm(
            "确认删除文件",
            `确定要永久删除本地文件「${name}」吗？\n\n路径：${target}\n\n此操作不可撤销。`,
            () => {
                void (async () => {
                    try {
                        await SettingsService.DeleteMarkdownFile(target);
                        deleteFileState(target);
                        clearUnsavedDraft(target);
                        folderFiles = folderFiles.filter(
                            (f) => f.path.toLowerCase() !== target.toLowerCase(),
                        );
                        historyEntries = historyEntries.filter(
                            (h) => h.path.toLowerCase() !== target.toLowerCase(),
                        );

                        if (currentFilePath.toLowerCase() === target.toLowerCase()) {
                            currentFilePath = "";
                            isDirty = false;
                            byId<HTMLTextAreaElement>("md-textarea").value = "";
                            updateFileHeaderUI();
                            renderMarkdownPreview(true);
                        }
                        renderFolderFilesList();
                        renderHistoryList();
                        showToast(`已删除文件：${name}`, "success");
                    } catch (err) {
                        showToast(describeError(err), "error");
                    }
                })();
            },
        );
    });

    // Rename modal handlers
    const renameModal = byId("md-rename-modal");
    const renameInput = byId<HTMLInputElement>("md-rename-input");
    const doRename = async () => {
        const oldPath = fileCtxTargetPath;
        const nextName = renameInput.value.trim();
        if (!oldPath || !nextName) {
            showToast("请输入有效的新文件名", "error");
            return;
        }
        try {
            const newPath = await SettingsService.RenameMarkdownFile(oldPath, nextName);
            renameModal.classList.add("hidden");
            migrateFileState(oldPath, newPath);
            migrateUnsavedDraft(oldPath, newPath);
            if (currentFilePath.toLowerCase() === oldPath.toLowerCase()) {
                currentFilePath = newPath;
                updateFileHeaderUI();
            }
            if (currentFolderPath) {
                await loadFolderIntoSidebar(currentFolderPath, false);
            }
            renderFolderFilesList();
            renderHistoryList();
            saveSessionNow();
            showToast(`已重命名为：${nextName}`, "success");
        } catch (err) {
            showToast(describeError(err), "error");
        }
    };

    byId("btn-md-rename-cancel").addEventListener("click", () => {
        renameModal.classList.add("hidden");
    });
    byId("btn-md-rename-ok").addEventListener("click", () => void doRename());
    renameInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
            e.preventDefault();
            void doRename();
        } else if (e.key === "Escape") {
            e.preventDefault();
            renameModal.classList.add("hidden");
        }
    });
}

// ============================================================================
// Markdown Document Transpilation (Section-Aware Smart Chunking + Background Pill + 🎉)
// ============================================================================

let exportTransRunning = false;
let exportTransMinimized = false;
let exportLastSavedPath = "";

function buildTranslatedFilename(srcPath: string, targetLang: string): string {
    const base = srcPath ? srcPath.split(/[\\/]/).pop() || "document.md" : "document.md";
    const stem = base.replace(/\.(md|markdown|txt)$/i, "");
    const extMatch = base.match(/\.(md|markdown|txt)$/i);
    const ext = extMatch ? extMatch[0] : ".md";
    return `${stem}.${targetLang}${ext}`;
}

async function syncExportAIModelBadge(): Promise<string> {
    const isAI = byId<HTMLSelectElement>("md-exp-engine").value === "ai";
    const row = byId("md-exp-ai-row");
    row.classList.toggle("hidden", !isAI);
    if (!isAI) return "";
    try {
        const s = await SettingsService.Get();
        const model = (s.translateAiModel || s.aiModel || "").trim();
        byId("md-exp-ai-model-name").textContent = model || "未选择（点击右侧选择）";
        byId("md-exp-ai-model-name").title = model || "";
        return model;
    } catch {
        return "";
    }
}

function openExportTransModal() {
    if (exportTransRunning) {
        exportTransMinimized = false;
        byId("md-transpile-pill").classList.add("hidden");
        byId("md-export-trans-modal").classList.remove("hidden");
        return;
    }
    const src = byId<HTMLTextAreaElement>("md-textarea").value;
    if (!src.trim()) {
        showToast("当前文档为空，请先打开或输入 Markdown 内容", "error");
        return;
    }
    const langSel = byId<HTMLSelectElement>("md-exp-lang");
    const engSel = byId<HTMLSelectElement>("md-exp-engine");
    const fileInp = byId<HTMLInputElement>("md-exp-filename");
    const dirHint = byId("md-exp-dir-hint");

    const guessed = detectTargetLang(src);
    langSel.value = guessed;
    engSel.value = isDocAIEnabled() ? "ai" : "google";
    fileInp.value = buildTranslatedFilename(currentFilePath, guessed);
    void syncExportAIModelBadge();

    const dir = currentFilePath ? parentDirOf(currentFilePath) : currentFolderPath;
    dirHint.textContent = dir
        ? `保存目录：${dir}`
        : "当前为未保存草稿，转译完成后将弹出保存位置选择框";

    byId("btn-md-exp-minimize").classList.add("hidden");
    byId("md-exp-progress-box").classList.add("hidden");
    byId("md-exp-progress-bar").style.width = "0%";
    byId("md-exp-progress-pct").textContent = "0%";
    langSel.disabled = false;
    engSel.disabled = false;
    fileInp.disabled = false;
    byId<HTMLButtonElement>("btn-md-exp-pick-ai").disabled = false;
    byId<HTMLButtonElement>("btn-md-exp-cancel").disabled = false;
    const startBtn = byId<HTMLButtonElement>("btn-md-exp-start");
    startBtn.disabled = false;
    startBtn.textContent = "开始转译并生成";
    byId("md-export-trans-modal").classList.remove("hidden");
}

/**
 * Section-Aware Smart Chunking Transpiler:
 * 1. Replaces fenced code blocks (including Mermaid) with immutable [[ET_CODE_N]] tokens
 *    so code/diagrams are NEVER corrupted and waste 0 translation tokens.
 * 2. Splits by heading sections / paragraphs into ~2400-char (AI) or ~1800-char (Google)
 *    coherent semantic chunks — 5x-10x fewer HTTP requests AND much better context flow!
 * 3. Restores [[ET_CODE_N]] verbatim.
 */
async function transpileMarkdownPreservingStyle(
    markdown: string,
    targetLang: string,
    useAI: boolean,
    onProgress: (done: number, total: number) => void,
    isCancelled?: () => boolean,
): Promise<string> {
    const normalized = markdown.replace(/\r\n/g, "\n");

    // Step 1: Protect fenced code blocks (```...``` or ~~~...~~~) verbatim
    const codeBlocks: string[] = [];
    const lines = normalized.split("\n");
    const protectedLines: string[] = [];
    let inFence = false;
    let fenceChar = "";
    let curFence: string[] = [];

    for (const line of lines) {
        const trimmed = line.trim();
        const fm = trimmed.match(/^(`{3,}|~{3,})/);
        if (fm) {
            if (!inFence) {
                inFence = true;
                fenceChar = fm[1][0];
                curFence = [line];
                continue;
            } else if (fm[1][0] === fenceChar && trimmed.replace(new RegExp(fenceChar, "g"), "").trim() === "") {
                curFence.push(line);
                const idx = codeBlocks.length;
                codeBlocks.push(curFence.join("\n"));
                protectedLines.push(`[[ET_CODE_${idx}]]`);
                inFence = false;
                fenceChar = "";
                curFence = [];
                continue;
            }
        }
        if (inFence) {
            curFence.push(line);
        } else {
            protectedLines.push(line);
        }
    }
    if (inFence && curFence.length > 0) {
        const idx = codeBlocks.length;
        codeBlocks.push(curFence.join("\n"));
        protectedLines.push(`[[ET_CODE_${idx}]]`);
    }

    // Step 2: Group into structure-preserving semantic chunks.
    // Never break tables/lists/blockquotes with synthetic blank lines!
    // Each chunk records the exact separator ("\n" vs "\n\n") that originally
    // separated it from the previous chunk.
    const maxChunkChars = useAI ? 3200 : 1800;
    const isTableLine = (l: string) => {
        const t = l.trim();
        return t.startsWith("|") && t.includes("|", 1);
    };

    interface TranspileChunk {
        text: string;
        joinSep: "\n" | "\n\n";
    }
    const chunks: TranspileChunk[] = [];
    let current: string[] = [];
    let currentLen = 0;
    let pendingJoinSep: "\n" | "\n\n" = "\n\n";

    const flush = (nextSep: "\n" | "\n\n") => {
        while (current.length > 0 && !current[0].trim()) current.shift();
        while (current.length > 0 && !current[current.length - 1].trim()) current.pop();
        if (current.length > 0) {
            chunks.push({ text: current.join("\n"), joinSep: pendingJoinSep });
            current = [];
            currentLen = 0;
            pendingJoinSep = nextSep;
        }
    };

    for (let li = 0; li < protectedLines.length; li++) {
        const line = protectedLines[li];
        const trimmed = line.trim();
        const isHeading = /^#{1,6}\s+/.test(trimmed);
        const addLen = line.length + 1;

        // If a table is starting and adding it would exceed maxChunkChars,
        // flush BEFORE the table so the whole table stays intact whenever possible.
        const prevLine = li > 0 ? protectedLines[li - 1] : "";
        const startingTable = isTableLine(line) && !isTableLine(prevLine);
        if (startingTable && current.length > 0) {
            let tableLen = 0;
            let k = li;
            while (k < protectedLines.length && isTableLine(protectedLines[k])) {
                tableLen += protectedLines[k].length + 1;
                k++;
            }
            if (currentLen + tableLen > maxChunkChars && currentLen > 0) {
                const hadBlankBefore = prevLine.trim() === "";
                flush(hadBlankBefore ? "\n\n" : "\n");
            }
        }

        if (isHeading && currentLen >= maxChunkChars * 0.5) {
            const hadBlankBefore = prevLine.trim() === "";
            flush(hadBlankBefore ? "\n\n" : "\n");
        } else if (trimmed === "" && currentLen >= maxChunkChars * 0.78) {
            flush("\n\n");
            continue;
        } else if (currentLen + addLen > maxChunkChars && current.length > 0) {
            // If we must split inside a very large table or list, preserve single "\n"
            // so the table/list remains one unbroken Markdown block after merging!
            const inSameTable = isTableLine(line) && isTableLine(prevLine);
            const hadBlankBefore = prevLine.trim() === "";
            flush(inSameTable ? "\n" : hadBlankBefore ? "\n\n" : "\n");
        }

        current.push(line);
        currentLen += addLen;
    }
    flush("\n\n");

    const total = chunks.length;
    if (total === 0) return markdown;

    const translatedChunks = new Array<string>(total);
    let done = 0;
    onProgress(0, total);

    const mode = useAI ? "md_doc" : "md_doc_google";
    let cursor = 0;
    let aborted = false;
    const concurrency = useAI ? 2 : 3;
    const workers = Array.from({ length: Math.min(concurrency, total) }, async () => {
        while (!aborted && !isCancelled?.() && cursor < total) {
            const idx = cursor++;
            const chunk = chunks[idx].text;
            try {
                if (!chunk.trim() || /^(\[\[ET_CODE_\d+\]\]\s*)+$/.test(chunk.trim())) {
                    translatedChunks[idx] = chunk;
                } else {
                    const res = await TranslateService.TranslateWithMode(chunk, "auto", targetLang, mode);
                    if (aborted || isCancelled?.()) return;
                    let out = (res.text || chunk).trim();
                    if (out.startsWith("```markdown") || out.startsWith("```md")) {
                        const nl = out.indexOf("\n");
                        if (nl > 0) out = out.slice(nl + 1);
                        if (out.endsWith("```")) out = out.slice(0, -3).trimEnd();
                    }
                    translatedChunks[idx] = out;
                }
                if (aborted || isCancelled?.()) return;
                done++;
                onProgress(done, total);
            } catch (err) {
                aborted = true;
                if (isCancelled?.()) return;
                throw err;
            }
        }
    });
    await Promise.all(workers);
    if (isCancelled?.()) {
        throw new Error("CANCELLED");
    }

    // Step 3: Re-join chunks using their exact original separators ("\n" for split tables/lists, "\n\n" between sections)
    let merged = translatedChunks[0] || "";
    for (let ci = 1; ci < translatedChunks.length; ci++) {
        const part = translatedChunks[ci] || "";
        const sep = chunks[ci].joinSep;
        merged += sep + part;
    }
    merged = merged.replace(/\[\[\s*ET_CODE_(\d+)\s*\]\]/g, (_, idxStr: string) => {
        const idx = Number(idxStr);
        return codeBlocks[idx] ?? `[[ET_CODE_${idxStr}]]`;
    });
    return merged;
}

function wireExportTransModal() {
    const langSel = byId<HTMLSelectElement>("md-exp-lang");
    const engSel = byId<HTMLSelectElement>("md-exp-engine");
    const fileInp = byId<HTMLInputElement>("md-exp-filename");
    const pill = byId("md-transpile-pill");

    langSel.addEventListener("change", () => {
        fileInp.value = buildTranslatedFilename(currentFilePath, langSel.value);
    });

    engSel.addEventListener("change", async () => {
        const curModel = await syncExportAIModelBadge();
        if (engSel.value === "ai") {
            const chosen = await pickAIModel({
                title: "选择转译 AI 模型",
                subtitle: "选择用于全文转译的 AI 模型，支持 5 秒连接测试",
                confirmLabel: "确认使用此模型",
            });
            if (chosen) {
                byId("md-exp-ai-model-name").textContent = chosen;
                byId("md-exp-ai-model-name").title = chosen;
            } else if (!curModel) {
                engSel.value = "google";
                void syncExportAIModelBadge();
            }
        }
    });

    byId("btn-md-exp-pick-ai").addEventListener("click", async () => {
        const chosen = await pickAIModel({
            title: "选择转译 AI 模型",
            subtitle: "选择用于全文转译的 AI 模型，支持 5 秒连接测试",
            confirmLabel: "确认使用此模型",
        });
        if (chosen) {
            byId("md-exp-ai-model-name").textContent = chosen;
            byId("md-exp-ai-model-name").title = chosen;
        }
    });

    let exportTransSeq = 0;

    const resetExportTransUI = () => {
        const startBtn = byId<HTMLButtonElement>("btn-md-exp-start");
        const cancelBtn = byId<HTMLButtonElement>("btn-md-exp-cancel");
        const pickAiBtn = byId<HTMLButtonElement>("btn-md-exp-pick-ai");
        startBtn.disabled = false;
        startBtn.textContent = "开始转译并生成";
        cancelBtn.disabled = false;
        cancelBtn.classList.remove("btn-danger");
        cancelBtn.classList.add("btn-ghost");
        cancelBtn.textContent = "取消";
        langSel.disabled = false;
        engSel.disabled = false;
        fileInp.disabled = false;
        pickAiBtn.disabled = false;
        byId("btn-md-exp-minimize").classList.add("hidden");
        byId("md-exp-progress-box").classList.add("hidden");
        byId("md-exp-progress-bar").style.width = "0%";
        byId("md-exp-progress-pct").textContent = "0%";
    };

    const cancelExportTranspile = () => {
        if (!exportTransRunning) return;
        exportTransSeq++;
        exportTransRunning = false;
        exportTransMinimized = false;
        void TranslateService.CancelDocTranspile().catch(() => {});
        pill.classList.add("hidden");
        byId("md-export-trans-modal").classList.add("hidden");
        resetExportTransUI();
        showToast("已停止文档转译");
    };

    byId("btn-md-exp-cancel").addEventListener("click", () => {
        if (exportTransRunning) {
            cancelExportTranspile();
            return;
        }
        byId("md-export-trans-modal").classList.add("hidden");
    });

    byId("md-tp-stop").addEventListener("click", () => {
        cancelExportTranspile();
    });

    byId("btn-md-exp-minimize").addEventListener("click", () => {
        if (!exportTransRunning) return;
        exportTransMinimized = true;
        byId("md-export-trans-modal").classList.add("hidden");
        pill.classList.remove("hidden", "is-done");
        byId("md-tp-stop").classList.remove("hidden");
        byId("md-tp-restore").classList.remove("hidden");
        byId("md-tp-open").classList.add("hidden");
        byId("md-tp-close").classList.add("hidden");
    });

    byId("md-tp-restore").addEventListener("click", () => {
        exportTransMinimized = false;
        pill.classList.add("hidden");
        byId("md-export-trans-modal").classList.remove("hidden");
    });

    byId("md-tp-open").addEventListener("click", async () => {
        pill.classList.add("hidden");
        if (exportLastSavedPath) {
            await openMarkdownPath(exportLastSavedPath);
        }
    });

    byId("md-tp-close").addEventListener("click", () => {
        pill.classList.add("hidden");
    });

    byId("btn-md-exp-start").addEventListener("click", async () => {
        if (exportTransRunning) return;
        const src = byId<HTMLTextAreaElement>("md-textarea").value;
        if (!src.trim()) return;

        const targetLang = langSel.value || "zh-CN";
        const useAI = engSel.value === "ai";
        if (useAI) {
            const activeModel = await syncExportAIModelBadge();
            if (!activeModel) {
                const chosen = await pickAIModel({
                    title: "选择转译 AI 模型",
                    subtitle: "尚未配置 AI 模型，请先选择并测试连接后再开始转译",
                    confirmLabel: "确认并开始转译",
                });
                if (!chosen) return;
                byId("md-exp-ai-model-name").textContent = chosen;
                byId("md-exp-ai-model-name").title = chosen;
            }
        }
        let fileName = fileInp.value.trim() || buildTranslatedFilename(currentFilePath, targetLang);
        if (!/\.(md|markdown|txt)$/i.test(fileName)) {
            fileName += ".md";
        }

        const baseDir = currentFilePath ? parentDirOf(currentFilePath) : currentFolderPath;
        const targetFullPath = baseDir ? `${baseDir.replace(/[\\/]+$/, "")}\\${fileName}` : "";

        const mySeq = ++exportTransSeq;
        exportTransRunning = true;
        exportTransMinimized = false;
        exportLastSavedPath = "";

        const startBtn = byId<HTMLButtonElement>("btn-md-exp-start");
        const cancelBtn = byId<HTMLButtonElement>("btn-md-exp-cancel");
        const pickAiBtn = byId<HTMLButtonElement>("btn-md-exp-pick-ai");
        const minBtn = byId("btn-md-exp-minimize");
        const progBox = byId("md-exp-progress-box");
        const progBar = byId("md-exp-progress-bar");
        const progPct = byId("md-exp-progress-pct");
        const progLbl = byId("md-exp-progress-label");

        startBtn.disabled = true;
        startBtn.textContent = "⏳ 转译中 (0%)…";
        cancelBtn.disabled = false;
        cancelBtn.classList.remove("btn-ghost");
        cancelBtn.classList.add("btn-danger");
        cancelBtn.textContent = "■ 停止转译";
        langSel.disabled = true;
        engSel.disabled = true;
        fileInp.disabled = true;
        pickAiBtn.disabled = true;
        minBtn.classList.remove("hidden");
        progBox.classList.remove("hidden");
        progBar.style.width = "6%";
        progPct.textContent = "0%";
        progLbl.textContent = `正在使用 ${useAI ? "AI 精翻" : "Google 翻译"} 分章节转译…`;

        pill.classList.remove("is-done");
        byId("md-tp-stop").classList.remove("hidden");
        byId("md-tp-icon").textContent = "⏳";
        byId("md-tp-title").textContent = `后台转译：${fileName}`;
        byId("md-tp-sub").textContent = "准备中 0%";
        byId("md-tp-bar").style.width = "6%";

        try {
            const translatedMd = await transpileMarkdownPreservingStyle(
                src,
                targetLang,
                useAI,
                (done, total) => {
                    if (!exportTransRunning || mySeq !== exportTransSeq) return;
                    const pct = Math.min(98, Math.round((done * 100) / Math.max(1, total)));
                    progBar.style.width = `${Math.max(6, pct)}%`;
                    progPct.textContent = `${pct}%`;
                    progLbl.textContent = `正在转译第 ${done} / ${total} 章节块…`;
                    startBtn.textContent = `⏳ 转译中 (${pct}%)…`;
                    byId("md-tp-bar").style.width = `${Math.max(6, pct)}%`;
                    byId("md-tp-sub").textContent = `${pct}% · ${done}/${total} 章节块`;
                },
                () => mySeq !== exportTransSeq,
            );
            if (mySeq !== exportTransSeq) return;

            const savedPath = await SettingsService.SaveMarkdownFile(
                targetFullPath,
                fileName,
                translatedMd,
            );
            if (!savedPath || mySeq !== exportTransSeq) {
                return;
            }

            exportLastSavedPath = savedPath;
            const savedName = savedPath.split(/[\\/]/).pop() || fileName;

            progBar.style.width = "100%";
            progPct.textContent = "100%";
            progLbl.textContent = `🎉 转译完成：${savedName}`;
            startBtn.textContent = "✔ 转译完成";

            const savedDir = parentDirOf(savedPath);
            if (savedDir) {
                await loadFolderIntoSidebar(savedDir, false);
                if (!exportTransMinimized) {
                    setSideTab("files", true);
                }
            }

            if (exportTransMinimized) {
                pill.classList.remove("hidden");
                pill.classList.add("is-done");
                byId("md-tp-icon").textContent = "🎉";
                byId("md-tp-title").textContent = "文档转译完成！";
                byId("md-tp-sub").textContent = savedName;
                byId("md-tp-bar").style.width = "100%";
                byId("md-tp-stop").classList.add("hidden");
                byId("md-tp-restore").classList.add("hidden");
                byId("md-tp-open").classList.remove("hidden");
                byId("md-tp-close").classList.remove("hidden");

                const rect = pill.getBoundingClientRect();
                launchConfetti(rect.left + rect.width * 0.5, rect.top);
            } else {
                launchConfetti(window.innerWidth * 0.5, window.innerHeight * 0.42);
                await openMarkdownPath(savedPath);
                setTimeout(() => {
                    byId("md-export-trans-modal").classList.add("hidden");
                }, 550);
                showToast(`🎉 转译完成并已加载：${savedName}`, "success");
            }
        } catch (err) {
            if (mySeq !== exportTransSeq) return;
            if (exportTransMinimized) {
                pill.classList.add("hidden");
            }
            progBar.style.width = "0%";
            progPct.textContent = "失败";
            progLbl.textContent = "转译失败，请重试";
            showToast(`转译文档失败：${describeError(err)}`, "error");
        } finally {
            if (mySeq === exportTransSeq) {
                exportTransRunning = false;
                exportTransMinimized = false;
                resetExportTransUI();
            }
        }
    });
}

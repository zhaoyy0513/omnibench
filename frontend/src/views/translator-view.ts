// ============================================================================
// Standalone Engineer Translator Window (Google / AI 直译 / AI 排版精翻)
// ============================================================================

import { SettingsService, TranslateService } from "../../bindings/omnibench/services";
import { Data as SettingsData } from "../../bindings/omnibench/internal/settings/models";
import { byId, copyText, describeError, escapeHtml } from "../utils";
import { showToast } from "../ui/toast-confirm";
import { openAISettingsPane, openRandomWallpaperModal } from "./settings-modal";

type TranslateMode = "google" | "ai" | "ai_polish";

interface TranslateHistoryItem {
    src: string;
    dst: string;
    sourceLang: string;
    targetLang: string;
    engine: string;
    mode: TranslateMode;
}

const HISTORY_KEY = "omnibench:translate-history-v1";
const MODE_KEY = "omnibench:translate-mode-v1";
let trHistory: TranslateHistoryItem[] = [];
let translateSeq = 0;
let autoTimer: ReturnType<typeof setTimeout> | null = null;
let lastTranslatedKey = "";
let currentMode: TranslateMode = "google";
let showRawMarkdown = false;

function stripMarkdownToPlainText(md: string): string {
    return md
        .replace(/```[\w-]*\n?([\s\S]*?)```/g, "$1")
        .replace(/`([^`]+)`/g, "$1")
        .replace(/\*\*([^*]+)\*\*/g, "$1")
        .replace(/__([^_]+)__/g, "$1")
        .replace(/\*([^*\n]+)\*/g, "$1")
        .replace(/~~([^~]+)~~/g, "$1")
        .replace(/^#{1,6}\s+/gm, "")
        .replace(/^\s*>\s?/gm, "")
        .trim();
}

function renderSimpleMarkdownHtml(md: string): string {
    const clean = md.trim();
    if (!clean) {
        return `<span class="tr-md-placeholder">译文将显示在这里…</span>`;
    }
    const formatInline = (line: string): string => {
        const codes: string[] = [];
        let s = line.replace(/`([^`]+)`/g, (_, c: string) => {
            codes.push(`<code>${escapeHtml(c)}</code>`);
            return `\u0000C${codes.length - 1}\u0000`;
        });
        s = escapeHtml(s);
        s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
        s = s.replace(/\*([^*\n]+)\*/g, "<em>$1</em>");
        s = s.replace(/\u0000C(\d+)\u0000/g, (_, idx: string) => codes[Number(idx)] || "");
        return s;
    };

    const blocks = clean.replace(/\r\n/g, "\n").split(/\n{2,}/);
    return blocks
        .map((blk) => {
            const lines = blk.split("\n").map((l) => formatInline(l));
            return `<p>${lines.join("<br/>")}</p>`;
        })
        .join("");
}

function loadTranslateHistory() {
    try {
        const raw = localStorage.getItem(HISTORY_KEY);
        if (raw) trHistory = JSON.parse(raw) as TranslateHistoryItem[];
    } catch {
        trHistory = [];
    }
}

function saveTranslateHistory() {
    try {
        localStorage.setItem(HISTORY_KEY, JSON.stringify(trHistory.slice(0, 12)));
    } catch {
        // Ignore
    }
}

function renderOutputSurface() {
    const outTa = byId<HTMLTextAreaElement>("tr-output");
    const outMd = byId("tr-output-md");
    const rawBtn = byId("tr-btn-toggle-raw");
    const mdCopyBtn = byId("tr-btn-copy-md");
    const isPolish = currentMode === "ai_polish";

    rawBtn.classList.toggle("hidden", !isPolish);
    mdCopyBtn.classList.toggle("hidden", !isPolish);
    rawBtn.textContent = showRawMarkdown ? "看排版" : "看源码";

    if (isPolish && !showRawMarkdown) {
        outTa.classList.add("hidden");
        outMd.classList.remove("hidden");
        outMd.innerHTML = renderSimpleMarkdownHtml(outTa.value);
    } else {
        outMd.classList.add("hidden");
        outTa.classList.remove("hidden");
    }
}

function renderTranslateHistory() {
    const bar = byId("tr-history-bar");
    const host = byId("tr-history-chips");
    host.innerHTML = "";
    if (trHistory.length === 0) {
        bar.classList.add("hidden");
        return;
    }
    bar.classList.remove("hidden");
    for (const item of trHistory.slice(0, 10)) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "tr-history-chip";
        btn.title = `${item.src}\n→ ${item.dst}`;
        btn.textContent = item.src.replace(/\s+/g, " ");
        btn.addEventListener("click", () => {
            byId<HTMLTextAreaElement>("tr-input").value = item.src;
            byId<HTMLTextAreaElement>("tr-output").value = item.dst;
            byId<HTMLSelectElement>("tr-src-lang").value = item.sourceLang;
            byId<HTMLSelectElement>("tr-dst-lang").value = item.targetLang;
            lastTranslatedKey = makeTranslationKey(
                item.src.trim(),
                item.sourceLang,
                item.targetLang,
                currentMode,
            );
            updateCharCount();
            renderOutputSurface();
        });
        host.appendChild(btn);
    }
}

function makeTranslationKey(text: string, srcLang: string, dstLang: string, mode: TranslateMode): string {
    return `${mode}|${srcLang}|${dstLang}|${text}`;
}

function updateCharCount() {
    const len = byId<HTMLTextAreaElement>("tr-input").value.length;
    byId("tr-char-count").textContent = `${len} 字符`;
}

function syncModeUI() {
    const useAI = currentMode !== "google";
    byId<HTMLInputElement>("tr-use-ai").checked = useAI;
    document.querySelectorAll<HTMLButtonElement>("[data-tr-mode]").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.trMode === currentMode);
    });
    const pill = byId("tr-engine-pill");
    pill.classList.toggle("is-ai", useAI);
    pill.textContent =
        currentMode === "ai_polish"
            ? "AI 排版精翻"
            : currentMode === "ai"
              ? "AI 直译"
              : "Google 翻译";
    renderOutputSurface();
}

function scheduleAutoTranslate(delayMs = 600) {
    if (autoTimer) {
        clearTimeout(autoTimer);
        autoTimer = null;
    }
    const input = byId<HTMLTextAreaElement>("tr-input").value.trim();
    if (!input) {
        translateSeq++;
        lastTranslatedKey = "";
        byId<HTMLTextAreaElement>("tr-output").value = "";
        byId("tr-latency-meta").textContent = "";
        renderOutputSurface();
        return;
    }
    autoTimer = setTimeout(() => {
        autoTimer = null;
        void runTranslation(false);
    }, delayMs);
}

async function runTranslation(force = true) {
    if (autoTimer) {
        clearTimeout(autoTimer);
        autoTimer = null;
    }
    const input = byId<HTMLTextAreaElement>("tr-input").value.trim();
    if (!input) {
        if (force) showToast("请先输入要翻译的文本");
        return;
    }
    const srcLang = byId<HTMLSelectElement>("tr-src-lang").value || "auto";
    const dstLang = byId<HTMLSelectElement>("tr-dst-lang").value || "zh-CN";
    const mode = currentMode;
    const useAI = mode !== "google";
    const key = makeTranslationKey(input, srcLang, dstLang, mode);
    if (!force && key === lastTranslatedKey) return;

    const seq = ++translateSeq;
    const btn = byId<HTMLButtonElement>("tr-btn-go");
    const outputEl = byId<HTMLTextAreaElement>("tr-output");
    const metaEl = byId("tr-latency-meta");
    const pillEl = byId("tr-engine-pill");

    btn.textContent = mode === "ai_polish" ? "✨ AI 排版中…" : useAI ? "✨ AI 翻译中…" : "翻译中…";
    metaEl.textContent = "正在翻译…";

    try {
        const res = await TranslateService.TranslateWithMode(input, srcLang, dstLang, mode);
        if (seq !== translateSeq) return;
        lastTranslatedKey = key;
        outputEl.value = res.text;
        renderOutputSurface();
        pillEl.textContent =
            mode === "ai_polish"
                ? `${res.engine || "AI"} · 排版`
                : res.engine || (useAI ? "AI 直译" : "Google 翻译");
        pillEl.classList.toggle("is-ai", useAI);
        metaEl.textContent = `${res.latencyMs} ms${res.detectedLang && srcLang === "auto" ? ` · 识别为 ${res.detectedLang}` : ""}`;

        trHistory = [
            { src: input, dst: res.text, sourceLang: srcLang, targetLang: dstLang, engine: res.engine, mode },
            ...trHistory.filter((x) => x.src !== input),
        ].slice(0, 12);
        saveTranslateHistory();
        renderTranslateHistory();
    } catch (err) {
        if (seq !== translateSeq) return;
        const msg = describeError(err);
        metaEl.textContent = "翻译失败";
        showToast(msg, "error");
        if (useAI && msg.includes("API Key")) {
            openAISettingsPane();
        }
    } finally {
        if (seq === translateSeq) {
            btn.textContent = "立即翻译";
        }
    }
}

export async function initTranslatorView() {
    loadTranslateHistory();
    renderTranslateHistory();

    // Restore saved mode
    const storedMode = localStorage.getItem(MODE_KEY) as TranslateMode | null;
    if (storedMode === "google" || storedMode === "ai" || storedMode === "ai_polish") {
        currentMode = storedMode;
    } else {
        try {
            const saved = await SettingsService.Get();
            currentMode = saved.translateAiEnabled ? "ai_polish" : "google";
        } catch {
            currentMode = "google";
        }
    }
    syncModeUI();

    const inp = byId<HTMLTextAreaElement>("tr-input");
    const out = byId<HTMLTextAreaElement>("tr-output");
    byId("tr-btn-go").textContent = "立即翻译";

    inp.addEventListener("input", () => {
        updateCharCount();
        scheduleAutoTranslate(650);
    });
    inp.addEventListener("paste", () => {
        setTimeout(() => {
            updateCharCount();
            scheduleAutoTranslate(120);
        }, 0);
    });
    inp.addEventListener("keydown", (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
            e.preventDefault();
            void runTranslation(true);
        }
    });

    byId("tr-btn-go").addEventListener("click", () => void runTranslation(true));

    byId<HTMLSelectElement>("tr-src-lang").addEventListener("change", () => scheduleAutoTranslate(120));
    byId<HTMLSelectElement>("tr-dst-lang").addEventListener("change", () => scheduleAutoTranslate(120));

    byId("tr-btn-swap").addEventListener("click", () => {
        const srcSel = byId<HTMLSelectElement>("tr-src-lang");
        const dstSel = byId<HTMLSelectElement>("tr-dst-lang");
        const oldSrc = srcSel.value;
        const oldDst = dstSel.value;
        if (oldSrc === "auto") {
            srcSel.value = oldDst;
            dstSel.value = oldDst === "zh-CN" ? "en" : "zh-CN";
        } else {
            srcSel.value = oldDst;
            dstSel.value = oldSrc;
        }
        if (out.value.trim()) {
            const tmp = inp.value;
            inp.value = stripMarkdownToPlainText(out.value);
            out.value = tmp;
            updateCharCount();
            renderOutputSurface();
        }
        scheduleAutoTranslate(150);
    });

    byId("tr-btn-clear").addEventListener("click", () => {
        if (autoTimer) {
            clearTimeout(autoTimer);
            autoTimer = null;
        }
        translateSeq++;
        lastTranslatedKey = "";
        inp.value = "";
        out.value = "";
        byId("tr-latency-meta").textContent = "";
        updateCharCount();
        renderOutputSurface();
        inp.focus();
    });

    byId("tr-btn-paste").addEventListener("click", async () => {
        try {
            const clip = await navigator.clipboard.readText();
            if (clip) {
                inp.value = clip;
                updateCharCount();
                void runTranslation(true);
            }
        } catch {
            showToast("请直接在左侧输入框按 Ctrl+V 粘贴");
        }
    });

    byId("tr-btn-toggle-raw").addEventListener("click", () => {
        showRawMarkdown = !showRawMarkdown;
        renderOutputSurface();
    });

    byId("tr-btn-copy-plain").addEventListener("click", () => {
        const text = stripMarkdownToPlainText(out.value);
        if (!text) return;
        showToast(copyText(text) ? "纯文本译文已复制到剪贴板" : "复制失败", "success");
    });

    byId("tr-btn-copy-md").addEventListener("click", () => {
        const text = out.value.trim();
        if (!text) return;
        showToast(copyText(text) ? "Markdown 译文已复制到剪贴板" : "复制失败", "success");
    });

    // 3-way mode switcher: Google | AI 直译 | AI 排版
    document.querySelectorAll<HTMLButtonElement>("[data-tr-mode]").forEach((btn) => {
        btn.addEventListener("click", async () => {
            const next = btn.dataset.trMode as TranslateMode;
            if (!next || next === currentMode) return;
            currentMode = next;
            showRawMarkdown = false;
            try {
                localStorage.setItem(MODE_KEY, currentMode);
            } catch {
                // Ignore
            }
            syncModeUI();
            try {
                const cur = await SettingsService.Get();
                cur.translateAiEnabled = currentMode !== "google";
                await SettingsService.SaveOptions(new SettingsData(cur));
            } catch {
                // Ignore
            }
            if (inp.value.trim()) {
                void runTranslation(true);
            }
        });
    });

    byId("tr-btn-ai-settings").addEventListener("click", () => openAISettingsPane());
    byId("tr-btn-wallpaper").addEventListener("click", openRandomWallpaperModal);
    byId("tr-btn-clear-history").addEventListener("click", () => {
        trHistory = [];
        saveTranslateHistory();
        renderTranslateHistory();
    });
}

import * as React from "react";
import { AnimatePresence, motion } from "motion/react";
import { Events } from "@wailsio/runtime";
import {
    ArrowLeftRight,
    BookMarked,
    Check,
    ClipboardPaste,
    Code2,
    Copy,
    Dice5,
    Eraser,
    Eye,
    FileCode2,
    Globe,
    History,
    Loader2,
    Plus,
    Settings,
    Sparkles,
    Square,
    Trash2,
    Wand2,
} from "lucide-react";
import { SettingsService, TranslateService } from "../../bindings/omnibench/services";
import {
    Data as SettingsData,
    TranslateGlossaryEntry,
} from "../../bindings/omnibench/internal/settings/models";
import { SettingsUpdated } from "../../bindings/events";
import { copyText, describeError, escapeHtml } from "../utils";
import { openConfirm, showToast } from "../ui/toast-confirm";
import { Button } from "../components/ui/Button";
import { Combobox, type ComboboxOption } from "../components/ui/Combobox";
import { SegmentedControl } from "../components/ui/SegmentedControl";
import { cn } from "../lib/cn";

type TranslateMode = "google" | "ai" | "ai_polish";

interface TranslateHistoryItem {
    src: string;
    dst: string;
    sourceLang: string;
    targetLang: string;
    engine: string;
    mode: TranslateMode;
}

export interface TranslatorAppProps {
    onOpenAISettings: (onClose?: () => void) => void;
    onOpenWallpaper: () => void;
}

const HISTORY_KEY = "omnibench:translate-history-v1";
const MODE_KEY = "omnibench:translate-mode-v1";

const SRC_LANGS: ComboboxOption[] = [
    { value: "auto", label: "自动检测", badge: "AUTO", badgeTone: "slate" },
    { value: "en", label: "English", badge: "EN", badgeTone: "blue" },
    { value: "zh-CN", label: "简体中文", badge: "ZH", badgeTone: "emerald" },
    { value: "ja", label: "日本語", badge: "JA", badgeTone: "violet" },
    { value: "ko", label: "한국어", badge: "KO", badgeTone: "amber" },
    { value: "de", label: "Deutsch", badge: "DE", badgeTone: "slate" },
    { value: "fr", label: "Français", badge: "FR", badgeTone: "slate" },
];

const DST_LANGS: ComboboxOption[] = SRC_LANGS.filter((x) => x.value !== "auto");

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
        .map((blk) => `<p>${blk.split("\n").map(formatInline).join("<br/>")}</p>`)
        .join("");
}

export function TranslatorApp({
    onOpenAISettings,
    onOpenWallpaper,
}: TranslatorAppProps) {
    const [srcLang, setSrcLang] = React.useState("auto");
    const [dstLang, setDstLang] = React.useState("zh-CN");
    const [mode, setMode] = React.useState<TranslateMode>(() => {
        const stored = localStorage.getItem(MODE_KEY);
        if (stored === "google" || stored === "ai" || stored === "ai_polish") return stored;
        return "google";
    });
    const [input, setInput] = React.useState("");
    const [output, setOutput] = React.useState("");
    const [engineLabel, setEngineLabel] = React.useState("Google 翻译");
    const [latencyMeta, setLatencyMeta] = React.useState("");
    const [loading, setLoading] = React.useState(false);
    const [showRaw, setShowRaw] = React.useState(false);
    const [copiedKind, setCopiedKind] = React.useState<"plain" | "md" | null>(null);
    const [swapSpin, setSwapSpin] = React.useState(0);
    // Terminology table (术语表): pinned term -> fixed translation for AI modes.
    const [glossaryOpen, setGlossaryOpen] = React.useState(false);
    const [glossary, setGlossary] = React.useState<TranslateGlossaryEntry[]>([]);
    const [glossaryLoading, setGlossaryLoading] = React.useState(false);
    const [glossarySaving, setGlossarySaving] = React.useState(false);
    const [glossaryDraft, setGlossaryDraft] = React.useState({ term: "", translation: "" });
    const [history, setHistory] = React.useState<TranslateHistoryItem[]>(() => {
        try {
            const raw = localStorage.getItem(HISTORY_KEY);
            return raw ? (JSON.parse(raw) as TranslateHistoryItem[]) : [];
        } catch {
            return [];
        }
    });

    const seqRef = React.useRef(0);
    const lastKeyRef = React.useRef("");
    const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const textareaRef = React.useRef<HTMLTextAreaElement>(null);

    // Refs to avoid stale closures in async settings-modal callbacks
    const loadingRef = React.useRef(loading);
    const inputRef = React.useRef(input);
    const srcLangRef = React.useRef(srcLang);
    const dstLangRef = React.useRef(dstLang);
    const modeRef = React.useRef(mode);
    loadingRef.current = loading;
    inputRef.current = input;
    srcLangRef.current = srcLang;
    dstLangRef.current = dstLang;
    modeRef.current = mode;

    // Scoped AI-settings perception: ONLY active when AI Settings is opened from TranslatorApp
    const aiModalOpenFromTranslatorRef = React.useRef(false);
    const aiSessionSnapshotRef = React.useRef<{ effectiveModel: string; signature: string } | null>(null);

    const readTranslatorAISnapshot = React.useCallback(async () => {
        const s = await SettingsService.Get();
        const effectiveModel = (s.translateAiModel || s.aiModel || "").trim();
        const signature = `${s.aiProtocol || ""}|${(s.aiBaseUrl || "").trim()}|${effectiveModel}`;
        return { effectiveModel, signature };
    }, []);

    const stopTranslate = React.useCallback((silent = false) => {
        if (timerRef.current) {
            clearTimeout(timerRef.current);
            timerRef.current = null;
        }
        seqRef.current++;
        void TranslateService.CancelTranslate().catch(() => {});
        setLoading(false);
        setLatencyMeta("已停止翻译");
        if (!silent) {
            showToast("已停止当前翻译");
        }
    }, []);

    React.useEffect(() => {
        if (!localStorage.getItem(MODE_KEY)) {
            void SettingsService.Get()
                .then((s) => {
                    if (s.translateAiEnabled) setMode("ai_polish");
                })
                .catch(() => {});
        }
    }, []);

    const handleOpenAISettingsRef = React.useRef<() => void>(() => {});

    const runTranslate = React.useCallback(
        async (
            textToRun: string,
            sLang: string,
            dLang: string,
            runMode: TranslateMode,
            force = false,
        ) => {
            if (timerRef.current) {
                clearTimeout(timerRef.current);
                timerRef.current = null;
            }
            const trimmed = textToRun.trim();
            if (!trimmed) {
                if (force) showToast("请先输入要翻译的文本");
                return;
            }
            const key = `${runMode}|${sLang}|${dLang}|${trimmed}`;
            if (!force && key === lastKeyRef.current) return;

            const mySeq = ++seqRef.current;
            setLoading(true);
            setLatencyMeta("正在翻译…");

            try {
                const res = await TranslateService.TranslateWithMode(trimmed, sLang, dLang, runMode);
                if (mySeq !== seqRef.current) return;
                lastKeyRef.current = key;
                setOutput(res.text);
                setEngineLabel(
                    runMode === "ai_polish"
                        ? `${res.engine || "AI"} · 排版`
                        : res.engine || (runMode === "ai" ? "AI 直译" : "Google 翻译"),
                );
                setLatencyMeta(
                    `${res.latencyMs} ms${res.detectedLang && sLang === "auto" ? ` · 识别为 ${res.detectedLang}` : ""}`,
                );
                setHistory((prev) => {
                    const next = [
                        {
                            src: trimmed,
                            dst: res.text,
                            sourceLang: sLang,
                            targetLang: dLang,
                            engine: res.engine,
                            mode: runMode,
                        },
                        ...prev.filter((x) => x.src !== trimmed),
                    ].slice(0, 12);
                    try {
                        localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
                    } catch {
                        // Ignore
                    }
                    return next;
                });
            } catch (err) {
                if (mySeq !== seqRef.current) return;
                const msg = describeError(err);
                setLatencyMeta("翻译失败");
                showToast(msg, "error");
                if (runMode !== "google" && msg.includes("API Key")) {
                    handleOpenAISettingsRef.current();
                }
            } finally {
                if (mySeq === seqRef.current) {
                    setLoading(false);
                }
            }
        },
        [],
    );

    const handleCloseAISettings = React.useCallback(async () => {
        if (!aiModalOpenFromTranslatorRef.current) return;
        aiModalOpenFromTranslatorRef.current = false;
        const prev = aiSessionSnapshotRef.current;
        aiSessionSnapshotRef.current = null;
        if (!prev) return;

        try {
            const next = await readTranslatorAISnapshot();
            if (next.signature === prev.signature) return;

            if (loadingRef.current) {
                stopTranslate(true);
            }
            const curInput = inputRef.current.trim();
            if (!curInput) return;

            const newModelLabel = next.effectiveModel || "未指定";
            const oldHint =
                prev.effectiveModel && prev.effectiveModel !== next.effectiveModel
                    ? `（原模型：${prev.effectiveModel}）`
                    : "";
            openConfirm(
                "检测到 AI 模型已切换",
                `当前翻译 AI 模型已切换为「${newModelLabel}」${oldHint}。\n\n是否使用新模型重新翻译当前内容？`,
                () => {
                    const targetMode: TranslateMode =
                        modeRef.current === "google" ? "ai" : modeRef.current;
                    if (modeRef.current === "google") {
                        setMode("ai");
                        setEngineLabel("AI 直译");
                        try {
                            localStorage.setItem(MODE_KEY, "ai");
                        } catch {
                            // Ignore
                        }
                    }
                    void runTranslate(
                        inputRef.current,
                        srcLangRef.current,
                        dstLangRef.current,
                        targetMode,
                        true,
                    );
                },
            );
        } catch {
            // Ignore
        }
    }, [readTranslatorAISnapshot, runTranslate, stopTranslate]);

    const handleOpenAISettings = React.useCallback(() => {
        void readTranslatorAISnapshot()
            .then((snap) => {
                aiSessionSnapshotRef.current = snap;
            })
            .catch(() => {
                aiSessionSnapshotRef.current = { effectiveModel: "", signature: "" };
            })
            .finally(() => {
                aiModalOpenFromTranslatorRef.current = true;
                onOpenAISettings(() => {
                    void handleCloseAISettings();
                });
            });
    }, [handleCloseAISettings, onOpenAISettings, readTranslatorAISnapshot]);

    handleOpenAISettingsRef.current = handleOpenAISettings;

    // Auto-stop in-flight translation immediately if user switches AI inside Translator's AI Settings
    React.useEffect(() => {
        const off = Events.On(SettingsUpdated, () => {
            if (!aiModalOpenFromTranslatorRef.current) return;
            const prev = aiSessionSnapshotRef.current;
            if (!prev) return;
            void readTranslatorAISnapshot()
                .then((next) => {
                    if (next.signature !== prev.signature && loadingRef.current) {
                        stopTranslate(true);
                        showToast("检测到 AI 配置已切换，已自动停止当前翻译");
                    }
                })
                .catch(() => {});
        });
        return () => {
            if (typeof off === "function") off();
        };
    }, [readTranslatorAISnapshot, stopTranslate]);

    const scheduleTranslate = React.useCallback(
        (text: string, sLang: string, dLang: string, m: TranslateMode, delay = 620) => {
            if (timerRef.current) clearTimeout(timerRef.current);
            if (!text.trim()) {
                seqRef.current++;
                lastKeyRef.current = "";
                setOutput("");
                setLatencyMeta("");
                setLoading(false);
                return;
            }
            timerRef.current = setTimeout(() => {
                void runTranslate(text, sLang, dLang, m, false);
            }, delay);
        },
        [runTranslate],
    );

    const handleModeChange = async (next: TranslateMode) => {
        setMode(next);
        setShowRaw(false);
        setEngineLabel(
            next === "ai_polish" ? "AI 排版精翻" : next === "ai" ? "AI 直译" : "Google 翻译",
        );
        try {
            localStorage.setItem(MODE_KEY, next);
            const cur = await SettingsService.Get();
            cur.translateAiEnabled = next !== "google";
            await SettingsService.SaveOptions(new SettingsData(cur));
        } catch {
            // Ignore
        }
        if (input.trim()) {
            void runTranslate(input, srcLang, dstLang, next, true);
        }
    };

    const handleSwap = () => {
        setSwapSpin((s) => s + 180);
        const nextSrc = srcLang === "auto" ? dstLang : dstLang;
        const nextDst = srcLang === "auto" ? (dstLang === "zh-CN" ? "en" : "zh-CN") : srcLang;
        setSrcLang(nextSrc);
        setDstLang(nextDst);
        let nextInput = input;
        if (output.trim()) {
            nextInput = stripMarkdownToPlainText(output);
            setInput(nextInput);
            setOutput(input);
        }
        scheduleTranslate(nextInput, nextSrc, nextDst, mode, 160);
    };

    const handleCopy = (kind: "plain" | "md") => {
        const text = kind === "plain" ? stripMarkdownToPlainText(output) : output.trim();
        if (!text) return;
        if (copyText(text)) {
            setCopiedKind(kind);
            showToast(kind === "plain" ? "纯文本译文已复制" : "Markdown 译文已复制", "success");
            setTimeout(() => setCopiedKind(null), 1500);
        }
    };

    const isPolish = mode === "ai_polish";
    const isAI = mode !== "google";

    // ==================== Terminology Table (术语表) ====================
    const loadGlossary = React.useCallback(async (announce = false) => {
        setGlossaryLoading(true);
        try {
            const entries = await TranslateService.GetTranslateGlossary();
            setGlossary(entries || []);
            if (announce) showToast(`已加载术语表（${entries?.length || 0} 条）`, "success");
        } catch (err) {
            showToast(`加载术语表失败：${describeError(err)}`, "error");
        } finally {
            setGlossaryLoading(false);
        }
    }, []);

    React.useEffect(() => {
        void loadGlossary();
    }, [loadGlossary]);

    const addGlossaryRow = () => {
        const term = glossaryDraft.term.trim();
        const tr = glossaryDraft.translation.trim();
        if (!term || !tr) {
            showToast("请同时填写原文术语和固定译法", "error");
            return;
        }
        if (glossary.some((e) => e.term.toLowerCase() === term.toLowerCase())) {
            showToast(`术语「${term}」已存在，请直接修改该行后保存`, "error");
            return;
        }
        setGlossary((g) => [...g, new TranslateGlossaryEntry({ term, translation: tr })]);
        setGlossaryDraft({ term: "", translation: "" });
    };

    const saveGlossary = async () => {
        setGlossarySaving(true);
        try {
            const saved = await TranslateService.SaveTranslateGlossary(
                glossary.map((e) => new TranslateGlossaryEntry({ term: e.term, translation: e.translation })),
            );
            setGlossary(saved || []);
            showToast(`术语表已保存（${saved?.length || 0} 条），AI 翻译将自动套用固定译法`, "success");
        } catch (err) {
            showToast(`保存术语表失败：${describeError(err)}`, "error");
        } finally {
            setGlossarySaving(false);
        }
    };

    return (
        <div className="w-screen h-screen flex flex-col p-4 gap-3 overflow-hidden select-none">
            {/* Top Bar */}
            <motion.div
                initial={{ opacity: 0, y: -8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ type: "spring", stiffness: 450, damping: 32 }}
                className="et-glass-card flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-2xl border border-[var(--border)] shadow-sm flex-wrap shrink-0"
            >
                <div data-tour="tr-langs" className="flex items-center gap-2">
                    <div className="w-[134px]">
                        <Combobox
                            value={srcLang}
                            onChange={(v) => {
                                setSrcLang(v);
                                scheduleTranslate(input, v, dstLang, mode, 120);
                            }}
                            options={SRC_LANGS}
                            searchPlaceholder="搜索源语言…"
                        />
                    </div>
                    <motion.button
                        type="button"
                        animate={{ rotate: swapSpin }}
                        whileTap={{ scale: 0.9 }}
                        transition={{ type: "spring", stiffness: 420, damping: 24 }}
                        onClick={handleSwap}
                        title="互换源语言与目标语言"
                        className="w-8 h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface-2)] text-[var(--text-secondary)] hover:text-[var(--text)] hover:border-[var(--accent-border)] flex items-center justify-center cursor-pointer"
                    >
                        <ArrowLeftRight className="w-3.5 h-3.5" />
                    </motion.button>
                    <div className="w-[134px]">
                        <Combobox
                            value={dstLang}
                            onChange={(v) => {
                                setDstLang(v);
                                scheduleTranslate(input, srcLang, v, mode, 120);
                            }}
                            options={DST_LANGS}
                            searchPlaceholder="搜索目标语言…"
                        />
                    </div>
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                    <div data-tour="tr-modes" className="flex items-center">
                        <SegmentedControl<TranslateMode>
                            id="translator-mode"
                            value={mode}
                            onChange={(m) => void handleModeChange(m)}
                            items={[
                                {
                                    value: "google",
                                    label: (
                                        <>
                                            <Globe className="w-3.5 h-3.5 text-blue-500" />
                                            <span>Google</span>
                                        </>
                                    ),
                                    title: "内置 Google 翻译（高速）",
                                },
                                {
                                    value: "ai",
                                    label: (
                                        <>
                                            <Sparkles className="w-3.5 h-3.5 text-violet-500" />
                                            <span>AI 直译</span>
                                        </>
                                    ),
                                    title: "全局 AI 纯文本精准技术翻译",
                                },
                                {
                                    value: "ai_polish",
                                    label: (
                                        <>
                                            <Wand2 className="w-3.5 h-3.5 text-fuchsia-500" />
                                            <span>AI 排版</span>
                                        </>
                                    ),
                                    title: "单次 AI 翻译并自动加粗重点、用反引号包裹代码标识符",
                                },
                            ]}
                        />
                    </div>

                    <Button data-tour="tr-ai-settings" variant="ghost" size="xs" onClick={handleOpenAISettings} title="配置全局 AI 模型、协议与 Key">
                        <Settings className="w-3.5 h-3.5" />
                        <span>AI 设置</span>
                    </Button>
                    <Button
                        data-tour="tr-glossary-btn"
                        variant="ghost"
                        size="xs"
                        onClick={() => setGlossaryOpen(true)}
                        title="术语表：让 AI 翻译强制使用你指定的固定译法"
                    >
                        <BookMarked className="w-3.5 h-3.5" />
                        <span>术语表{glossary.length > 0 ? ` · ${glossary.length}` : ""}</span>
                    </Button>
                    <Button variant="ghost" size="xs" onClick={onOpenWallpaper} title="随机换壁纸">
                        <Dice5 className="w-3.5 h-3.5" />
                    </Button>
                </div>
            </motion.div>

            {/* Dual Panes */}
            <div className="tr-main flex-1 min-h-0 grid grid-cols-1 md:grid-cols-2 gap-3">
                {/* Input Card */}
                <section className="et-glass-card flex flex-col min-w-0 min-h-0 rounded-2xl border border-[var(--border)] shadow-sm overflow-hidden">
                    <div className="flex items-center justify-between px-3.5 py-2 border-b border-[var(--border)] text-[11.5px] font-bold text-[var(--text-faint)] shrink-0">
                        <span>原文输入</span>
                        <div className="flex items-center gap-1">
                            <Button
                                variant="ghost"
                                size="xs"
                                onClick={async () => {
                                    try {
                                        const clip = await navigator.clipboard.readText();
                                        if (clip) {
                                            setInput(clip);
                                            void runTranslate(clip, srcLang, dstLang, mode, true);
                                        }
                                    } catch {
                                        showToast("请直接在左侧按 Ctrl+V 粘贴");
                                    }
                                }}
                            >
                                <ClipboardPaste className="w-3.5 h-3.5" />
                                <span>粘贴并翻译</span>
                            </Button>
                            <Button
                                variant="ghost"
                                size="xs"
                                onClick={() => {
                                    if (timerRef.current) {
                                        clearTimeout(timerRef.current);
                                        timerRef.current = null;
                                    }
                                    seqRef.current++;
                                    void TranslateService.CancelTranslate().catch(() => {});
                                    lastKeyRef.current = "";
                                    setInput("");
                                    setOutput("");
                                    setLatencyMeta("");
                                    setLoading(false);
                                    textareaRef.current?.focus();
                                }}
                            >
                                <Eraser className="w-3.5 h-3.5" />
                                <span>清空</span>
                            </Button>
                        </div>
                    </div>

                    <textarea
                        ref={textareaRef}
                        value={input}
                        onChange={(e) => {
                            const val = e.target.value;
                            setInput(val);
                            scheduleTranslate(val, srcLang, dstLang, mode, 620);
                        }}
                        onPaste={() => {
                            setTimeout(() => {
                                const val = textareaRef.current?.value || "";
                                scheduleTranslate(val, srcLang, dstLang, mode, 120);
                            }, 0);
                        }}
                        onKeyDown={(e) => {
                            if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                                e.preventDefault();
                                void runTranslate(input, srcLang, dstLang, mode, true);
                            }
                        }}
                        placeholder="在此输入或粘贴英文文档、报错日志、Jira RCA 或代码注释，将自动翻译…"
                        className="tr-textarea select-text"
                    />

                    <div data-tour="tr-input-actions" className="flex items-center justify-between px-3.5 py-2 border-t border-[var(--border)] shrink-0">
                        <span className="text-[11px] font-mono text-[var(--text-faint)]">
                            {input.length} 字符
                        </span>
                        {loading ? (
                            <Button
                                variant="danger"
                                size="xs"
                                onClick={() => stopTranslate(false)}
                                title="立即停止正在进行的翻译请求"
                            >
                                <Square className="w-3 h-3 fill-current" />
                                <span>停止翻译</span>
                            </Button>
                        ) : (
                            <Button
                                variant="primary"
                                size="xs"
                                onClick={() => void runTranslate(input, srcLang, dstLang, mode, true)}
                            >
                                <span>立即翻译</span>
                            </Button>
                        )}
                    </div>
                </section>

                {/* Output Card */}
                <section className="et-glass-card flex flex-col min-w-0 min-h-0 rounded-2xl border border-[var(--border)] shadow-sm overflow-hidden">
                    <div className="flex items-center justify-between gap-2 px-3.5 py-2 border-b border-[var(--border)] text-[11.5px] font-bold text-[var(--text-faint)] shrink-0">
                        <div className="flex items-center gap-2 min-w-0">
                            <span className="shrink-0">译文输出</span>
                            <span
                                className={cn(
                                    "px-2 py-0.5 rounded-full text-[10.5px] font-bold truncate",
                                    isAI
                                        ? "bg-violet-500/15 text-violet-500"
                                        : "bg-[var(--accent-soft)] text-[var(--accent)]",
                                )}
                            >
                                {engineLabel}
                            </span>
                        </div>

                        <div data-tour="tr-output-actions" className="flex items-center gap-1 shrink-0">
                            {isPolish && (
                                <Button
                                    variant="ghost"
                                    size="xs"
                                    onClick={() => setShowRaw((v) => !v)}
                                    title="在富文本排版预览与 Markdown 源码之间切换"
                                >
                                    {showRaw ? <Eye className="w-3.5 h-3.5" /> : <Code2 className="w-3.5 h-3.5" />}
                                    <span>{showRaw ? "看排版" : "看源码"}</span>
                                </Button>
                            )}
                            <Button
                                variant={isPolish ? "ghost" : "secondary"}
                                size="xs"
                                onClick={() => handleCopy("plain")}
                                title="去除 Markdown 符号，复制纯文本"
                            >
                                {copiedKind === "plain" ? (
                                    <Check className="w-3.5 h-3.5 text-emerald-500" />
                                ) : (
                                    <Copy className="w-3.5 h-3.5" />
                                )}
                                <span>复制纯文本</span>
                            </Button>
                            {isPolish && (
                                <Button
                                    variant="primary"
                                    size="xs"
                                    onClick={() => handleCopy("md")}
                                    title="保留加粗与代码反引号，直接贴 Jira / GitHub / 飞书"
                                >
                                    {copiedKind === "md" ? (
                                        <Check className="w-3.5 h-3.5" />
                                    ) : (
                                        <FileCode2 className="w-3.5 h-3.5" />
                                    )}
                                    <span>复制 Markdown</span>
                                </Button>
                            )}
                        </div>
                    </div>

                    <div className="relative flex-1 min-h-0 flex flex-col">
                        {isPolish && !showRaw ? (
                            <motion.div
                                key="md-view"
                                initial={{ opacity: 0 }}
                                animate={{ opacity: 1 }}
                                transition={{ duration: 0.16 }}
                                className="tr-md-preview select-text"
                                dangerouslySetInnerHTML={{
                                    __html: renderSimpleMarkdownHtml(output),
                                }}
                            />
                        ) : (
                            <textarea
                                readOnly
                                value={output}
                                placeholder="译文将显示在这里…"
                                className="tr-textarea select-text"
                            />
                        )}

                        <AnimatePresence>
                            {loading && (
                                <motion.div
                                    initial={{ opacity: 0, y: 6 }}
                                    animate={{ opacity: 1, y: 0 }}
                                    exit={{ opacity: 0, y: 6 }}
                                    className="absolute bottom-3 right-3 inline-flex items-center gap-2 px-2.5 py-1 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-strong)] shadow-md text-[11px] font-semibold text-[var(--accent)]"
                                >
                                    <Loader2 className="w-3 h-3 animate-spin" />
                                    <span>{isPolish ? "AI 翻译与排版中…" : "正在翻译…"}</span>
                                    <button
                                        type="button"
                                        onClick={() => stopTranslate(false)}
                                        title="停止翻译"
                                        className="ml-0.5 pl-1.5 border-l border-[var(--border-strong)] text-red-500 hover:text-red-400 cursor-pointer inline-flex items-center gap-1"
                                    >
                                        <Square className="w-2.5 h-2.5 fill-current" />
                                        <span>停止</span>
                                    </button>
                                </motion.div>
                            )}
                        </AnimatePresence>
                    </div>

                    <div data-tour="tr-input-actions" className="flex items-center justify-between px-3.5 py-2 border-t border-[var(--border)] shrink-0">
                        <span className="text-[11px] font-mono text-[var(--text-faint)]">
                            {latencyMeta}
                        </span>
                        <span className="text-[11px] text-[var(--text-faint)]">
                            输入自动翻译 · Ctrl+Enter 立即刷新
                        </span>
                    </div>
                </section>
            </div>

            {/* Recent History Chips */}
            <AnimatePresence>
                {history.length > 0 && (
                    <motion.div
                        initial={{ opacity: 0, height: 0 }}
                        animate={{ opacity: 1, height: "auto" }}
                        exit={{ opacity: 0, height: 0 }}
                        className="et-glass-card tr-history-bar flex items-center gap-2 px-3 py-2 rounded-xl border border-[var(--border)] shrink-0"
                    >
                        <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[var(--text-faint)] shrink-0">
                            <History className="w-3.5 h-3.5" />
                            最近
                        </span>
                        <div className="flex items-center gap-1.5 flex-1 min-w-0 overflow-x-auto">
                            {history.slice(0, 10).map((item) => (
                                <button
                                    key={item.src}
                                    type="button"
                                    title={`${item.src}\n→ ${item.dst}`}
                                    onClick={() => {
                                        setInput(item.src);
                                        setOutput(item.dst);
                                        setSrcLang(item.sourceLang);
                                        setDstLang(item.targetLang);
                                        lastKeyRef.current = `${mode}|${item.sourceLang}|${item.targetLang}|${item.src}`;
                                    }}
                                    className="px-2.5 py-1 rounded-full text-[11.5px] bg-[var(--bg-surface-2)] border border-[var(--border)] text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent)] max-w-[200px] truncate shrink-0 cursor-pointer transition-colors"
                                >
                                    {item.src.replace(/\s+/g, " ")}
                                </button>
                            ))}
                        </div>
                        <Button
                            variant="ghost"
                            size="xs"
                            onClick={() => {
                                setHistory([]);
                                try {
                                    localStorage.removeItem(HISTORY_KEY);
                                } catch {
                                    // Ignore
                                }
                            }}
                        >
                            清空
                        </Button>
                    </motion.div>
                )}
            </AnimatePresence>
            {/* Terminology Table (术语表) Slide-over */}
            <AnimatePresence>
                {glossaryOpen && (
                    <motion.div
                        initial={{ opacity: 0, x: 48 }}
                        animate={{ opacity: 1, x: 0 }}
                        exit={{ opacity: 0, x: 48 }}
                        transition={{ type: "spring", stiffness: 420, damping: 34 }}
                        className="fixed right-4 top-4 bottom-4 w-[400px] z-50 et-solid-card rounded-2xl border border-[var(--border)] shadow-lg flex flex-col overflow-hidden"
                        data-tour="tr-glossary"
                        role="dialog"
                        aria-label="翻译术语表"
                    >
                        <div className="flex items-center justify-between px-3.5 py-2.5 border-b border-[var(--border)] shrink-0">
                            <div className="flex items-center gap-1.5">
                                <BookMarked className="w-4 h-4 text-amber-400" />
                                <span className="text-[13px] font-extrabold text-[var(--text)]">
                                    术语表 ({glossary.length})
                                </span>
                            </div>
                            <div className="flex items-center gap-1">
                                <Button variant="ghost" size="xs" disabled={glossaryLoading} onClick={() => void loadGlossary(true)} title="重新加载已保存的术语表">
                                    <Loader2 className={cn("w-3.5 h-3.5", glossaryLoading && "animate-spin")} />
                                </Button>
                                <button
                                    type="button"
                                    onClick={() => setGlossaryOpen(false)}
                                    className="p-1 rounded text-[var(--text-faint)] hover:text-[var(--text)] cursor-pointer"
                                    title="关闭术语表"
                                >
                                    ✕
                                </button>
                            </div>
                        </div>

                        <div className="px-3.5 py-2.5 border-b border-[var(--border)] flex flex-col gap-1.5 shrink-0">
                            <div className="flex items-center gap-1.5">
                                <input
                                    type="text"
                                    value={glossaryDraft.term}
                                    onChange={(e) => setGlossaryDraft((d) => ({ ...d, term: e.target.value }))}
                                    onKeyDown={(e) => {
                                        if (e.key === "Enter") {
                                            e.preventDefault();
                                            addGlossaryRow();
                                        }
                                    }}
                                    placeholder="原文术语，如 k8s"
                                    className="flex-1 min-w-0 px-2.5 py-1.5 text-[12px] rounded-lg bg-[var(--bg-surface-2)] border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--accent)]"
                                />
                                <input
                                    type="text"
                                    value={glossaryDraft.translation}
                                    onChange={(e) => setGlossaryDraft((d) => ({ ...d, translation: e.target.value }))}
                                    onKeyDown={(e) => {
                                        if (e.key === "Enter") {
                                            e.preventDefault();
                                            addGlossaryRow();
                                        }
                                    }}
                                    placeholder="固定译法，如 Kubernetes"
                                    className="flex-1 min-w-0 px-2.5 py-1.5 text-[12px] rounded-lg bg-[var(--bg-surface-2)] border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--accent)]"
                                />
                                <Button variant="primary" size="xs" onClick={addGlossaryRow} title="添加一行术语">
                                    <Plus className="w-3.5 h-3.5" />
                                </Button>
                            </div>
                            <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
                                AI 直译 / AI 排版 / 文档转译时，凡原文里出现的术语都会被强制翻译成指定译法（按需注入提示词，不会撑爆上下文）。
                                <span className="text-[var(--text-faint)]">Google 引擎不走 AI 提示词，术语表对其不生效。</span>
                                改完记得点下方「保存术语表」。
                            </p>
                        </div>

                        <div className="flex-1 min-h-0 overflow-y-auto">
                            {glossary.length === 0 ? (
                                <div className="h-full flex items-center justify-center px-6 text-center text-[12px] text-[var(--text-faint)] leading-relaxed">
                                    还没有术语。在上方输入「原文 → 固定译法」后点 ＋ 添加，
                                    <br />
                                    例如：k8s → Kubernetes、灰度发布 → Canary Release
                                </div>
                            ) : (
                                glossary.map((e, idx) => (
                                    <div
                                        key={`${e.term}-${idx}`}
                                        className="flex items-center gap-2 px-3.5 py-2 border-b border-[var(--border)] group hover:bg-[var(--bg-surface-2)]"
                                    >
                                        <span
                                            className="flex-1 min-w-0 font-mono text-[12px] font-bold text-[var(--text)] truncate"
                                            title={e.term}
                                        >
                                            {e.term}
                                        </span>
                                        <span className="text-[var(--text-faint)] shrink-0">→</span>
                                        <span
                                            className="flex-1 min-w-0 text-[12px] text-[var(--text-secondary)] truncate"
                                            title={e.translation}
                                        >
                                            {e.translation}
                                        </span>
                                        <button
                                            type="button"
                                            onClick={() => setGlossary((g) => g.filter((_, i) => i !== idx))}
                                            title="删除此条（保存后生效）"
                                            className="p-1 rounded text-[var(--text-faint)] opacity-0 group-hover:opacity-100 hover:text-red-400 cursor-pointer shrink-0 transition-opacity"
                                        >
                                            <Trash2 className="w-3.5 h-3.5" />
                                        </button>
                                    </div>
                                ))
                            )}
                        </div>

                        <div className="px-3.5 py-2.5 border-t border-[var(--border)] flex items-center justify-between shrink-0">
                            <span className="text-[11px] text-[var(--text-faint)]">删除的行在保存后才会真正移除</span>
                            <Button variant="primary" size="xs" disabled={glossarySaving} onClick={() => void saveGlossary()}>
                                {glossarySaving ? "保存中…" : "保存术语表"}
                            </Button>
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
}

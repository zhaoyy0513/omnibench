import * as React from "react";
import { motion } from "motion/react";
import {
    CheckCircle2,
    Eye,
    EyeOff,
    RefreshCw,
    RotateCcw,
    Zap,
} from "lucide-react";
import { Events } from "@wailsio/runtime";
import { SettingsService, TranslateService } from "../../bindings/omnibench/services";
import { Data as SettingsData } from "../../bindings/omnibench/internal/settings/models";
import { SettingsUpdated } from "../../bindings/events";
import { describeError } from "../utils";
import { showToast } from "../ui/toast-confirm";
import { Button } from "../components/ui/Button";
import { Combobox, type ComboboxOption } from "../components/ui/Combobox";
import { SegmentedControl } from "../components/ui/SegmentedControl";

type AIProtocol = "openai" | "responses" | "anthropic";

const DEFAULT_TR_PROMPT =
    "你是一位资深软件工程师兼专业技术翻译。请将用户输入精准翻译为目标语言：保留代码标识符、变量名、命令行、API 路径与常见技术专有名词不乱翻，保持原有段落与格式，只输出译文本身，不要添加额外解释。";

function resolveEndpointPreview(protocol: AIProtocol, rawBase: string): string {
    const base = rawBase.trim().replace(/\/+$/, "");
    if (!base) return "请填写 AI 接口地址 (Base URL)";
    if (protocol === "responses") {
        return base.endsWith("/responses") ? base : `${base}/responses`;
    }
    if (protocol === "anthropic") {
        if (base.endsWith("/messages")) return base;
        return base.endsWith("/v1") ? `${base}/messages` : `${base}/v1/messages`;
    }
    return base.endsWith("/chat/completions") ? base : `${base}/chat/completions`;
}

export function AISettingsPanel() {
    const [protocol, setProtocol] = React.useState<AIProtocol>("openai");
    const [baseUrl, setBaseUrl] = React.useState("https://api.openai.com/v1");
    const [apiKey, setApiKey] = React.useState("");
    const [showKey, setShowKey] = React.useState(false);
    const [model, setModel] = React.useState("gpt-4o-mini");
    const [trModel, setTrModel] = React.useState("");
    const [prompt, setPrompt] = React.useState(DEFAULT_TR_PROMPT);

    const [models, setModels] = React.useState<string[]>([]);
    const [fetching, setFetching] = React.useState(false);
    const [testingGlobal, setTestingGlobal] = React.useState(false);
    const [testingTr, setTestingTr] = React.useState(false);
    const [lastTestInfo, setLastTestInfo] = React.useState<string>("");

    const hydrate = React.useCallback(async () => {
        try {
            const s = await SettingsService.Get();
            const p = s.aiProtocol;
            setProtocol(p === "responses" || p === "anthropic" ? p : "openai");
            setBaseUrl(s.aiBaseUrl || "https://api.openai.com/v1");
            setApiKey(s.aiApiKey || "");
            setModel(s.aiModel || "gpt-4o-mini");
            setTrModel(s.translateAiModel || "");
            setPrompt(s.translateSystemPrompt || DEFAULT_TR_PROMPT);
        } catch {
            // Ignore
        }
    }, []);

    React.useEffect(() => {
        void hydrate();
        const off = Events.On(SettingsUpdated, () => void hydrate());
        return () => {
            if (typeof off === "function") off();
        };
    }, [hydrate]);

    const persistPatch = React.useCallback(
        async (patch: Partial<SettingsData>) => {
            try {
                const cur = await SettingsService.Get();
                await SettingsService.SaveOptions(new SettingsData({ ...cur, ...patch }));
            } catch (err) {
                showToast(describeError(err), "error");
            }
        },
        [],
    );

    const modelOptions: ComboboxOption[] = React.useMemo(() => {
        const list = [...models];
        if (model && !list.includes(model)) list.unshift(model);
        return list.map((m) => ({ value: m, label: m }));
    }, [models, model]);

    const trModelOptions: ComboboxOption[] = React.useMemo(() => {
        const list = [...models];
        if (trModel && !list.includes(trModel)) list.unshift(trModel);
        return list.map((m) => ({ value: m, label: m }));
    }, [models, trModel]);

    const handleFetchModels = async () => {
        if (!baseUrl.trim()) {
            showToast("请先填写 AI 接口地址", "error");
            return;
        }
        setFetching(true);
        try {
            const list = await TranslateService.ListAIModels(protocol, baseUrl.trim(), apiKey.trim());
            setModels(list);
            if (list.length > 0 && (!model.trim() || !list.includes(model.trim()))) {
                setModel(list[0]);
                await persistPatch({ aiModel: list[0] });
                showToast(`已拉取 ${list.length} 个模型，已自动选中 ${list[0]}`, "success");
            } else {
                showToast(`已拉取 ${list.length} 个可用模型，可在下拉框搜索选择`, "success");
            }
        } catch (err) {
            showToast(describeError(err), "error");
        } finally {
            setFetching(false);
        }
    };

    const handleTest = async (target: "global" | "translator") => {
        const chosen = (target === "translator" ? trModel.trim() : "") || model.trim();
        if (!chosen) {
            showToast("请先点击「获取模型」或输入模型名称", "error");
            return;
        }
        if (target === "global") setTestingGlobal(true);
        else setTestingTr(true);
        try {
            const msg = await TranslateService.TestAI(protocol, baseUrl.trim(), apiKey.trim(), chosen);
            const full = `[${chosen}] ${msg}`;
            setLastTestInfo(full);
            showToast(full, "success");
        } catch (err) {
            showToast(describeError(err), "error");
        } finally {
            if (target === "global") setTestingGlobal(false);
            else setTestingTr(false);
        }
    };

    const protoTag =
        protocol === "responses" ? "Responses" : protocol === "anthropic" ? "Anthropic" : "OpenAI";

    return (
        <div className="flex flex-col">
            {/* Row 1: Protocol Segmented Control */}
            <div className="settings-row">
                <div className="min-w-0 flex-1 pr-3">
                    <div className="settings-row-title">接口协议</div>
                    <div className="settings-row-desc">
                        支持 OpenAI Chat Completions / Responses / Anthropic Messages
                    </div>
                </div>
                <SegmentedControl<AIProtocol>
                    id="ai-protocol-seg"
                    value={protocol}
                    onChange={(p) => {
                        setProtocol(p);
                        void persistPatch({ aiProtocol: p });
                    }}
                    items={[
                        { value: "openai", label: "OpenAI" },
                        { value: "responses", label: "Responses" },
                        { value: "anthropic", label: "Anthropic" },
                    ]}
                />
            </div>

            {/* Row 2: Base URL + Live Resolved Endpoint */}
            <div className="settings-row">
                <div className="min-w-0 flex-1 pr-3">
                    <div className="settings-row-title">全局 AI 接口地址 (Base URL)</div>
                    <div className="settings-row-desc font-mono break-all text-[11px] opacity-85">
                        [{protoTag}] POST {resolveEndpointPreview(protocol, baseUrl)}
                    </div>
                </div>
                <input
                    type="text"
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.target.value)}
                    onBlur={() => void persistPatch({ aiBaseUrl: baseUrl.trim() })}
                    placeholder="https://api.openai.com/v1"
                    className="w-[390px] h-8 px-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface-2)] text-[var(--text)] text-[12px] outline-none focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent-soft)] transition-all shrink-0"
                />
            </div>

            {/* Row 3: API Key */}
            <div className="settings-row">
                <div className="min-w-0 flex-1 pr-3">
                    <div className="settings-row-title">全局 AI API Key</div>
                    <div className="settings-row-desc">
                        仅保存在本机 settings.json，供翻译器及后续其他 AI 工具共享（本地 Ollama 可留空）
                    </div>
                </div>
                <div className="relative w-[390px] shrink-0">
                    <input
                        type={showKey ? "text" : "password"}
                        value={apiKey}
                        onChange={(e) => setApiKey(e.target.value)}
                        onBlur={() => void persistPatch({ aiApiKey: apiKey.trim() })}
                        placeholder="sk-..."
                        className="w-full h-8 pl-2.5 pr-8 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface-2)] text-[var(--text)] text-[12px] outline-none focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent-soft)] transition-all"
                    />
                    <button
                        type="button"
                        onClick={() => setShowKey((v) => !v)}
                        title={showKey ? "隐藏 Key" : "显示 Key"}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-faint)] hover:text-[var(--text)] cursor-pointer"
                    >
                        {showKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                </div>
            </div>

            {/* Row 4: Global Default Model (Full-width Searchable Combobox + Action Row) */}
            <div className="settings-row items-start">
                <div className="min-w-0 flex-1 pr-3 pt-1">
                    <div className="settings-row-title">全局默认模型</div>
                    <div className="settings-row-desc">
                        {models.length > 0
                            ? `已拉取 ${models.length} 个模型，点击右侧下拉框支持关键词模糊搜索`
                            : "点「获取模型」拉取可用列表，也可直接点下拉框手动输入模型名（测试限 5 秒）"}
                    </div>
                </div>
                <div className="w-[390px] shrink-0 flex flex-col gap-1.5">
                    <Combobox
                        value={model}
                        onChange={(v) => {
                            setModel(v);
                            void persistPatch({ aiModel: v.trim() });
                        }}
                        options={modelOptions}
                        allowCustom
                        placeholder="选择或输入模型名称…"
                        searchPlaceholder="搜索模型名…"
                        emptyText="暂无已拉取模型，可直接输入后回车"
                    />
                    <div className="flex items-center justify-end gap-1.5">
                        <Button
                            variant="secondary"
                            size="xs"
                            loading={fetching}
                            onClick={() => void handleFetchModels()}
                            title="调用 /models 拉取当前接口可用模型列表"
                        >
                            {!fetching && <RefreshCw className="w-3 h-3" />}
                            <span>获取模型</span>
                        </Button>
                        <Button
                            variant="primary"
                            size="xs"
                            loading={testingGlobal}
                            onClick={() => void handleTest("global")}
                            title="5 秒超时快速探测全局模型是否可用"
                        >
                            {!testingGlobal && <Zap className="w-3 h-3" />}
                            <span>测试连接</span>
                        </Button>
                    </div>
                </div>
            </div>

            {/* Row 5: Translator Override Model (Full-width Searchable Combobox + Test) */}
            <div className="settings-row items-start">
                <div className="min-w-0 flex-1 pr-3 pt-1">
                    <div className="settings-row-title">翻译器专属模型（可选覆盖）</div>
                    <div className="settings-row-desc">
                        留空复用上方全局模型；建议选高速模型并点下方「测试」验证（5 秒超时）
                    </div>
                </div>
                <div className="w-[390px] shrink-0 flex flex-col gap-1.5">
                    <Combobox
                        value={trModel}
                        onChange={(v) => {
                            setTrModel(v);
                            void persistPatch({ translateAiModel: v.trim() });
                        }}
                        options={trModelOptions}
                        allowCustom
                        clearable
                        placeholder="留空复用全局默认模型"
                        searchPlaceholder="搜索或输入专属模型…"
                        emptyText="先点上方「获取模型」，或直接输入模型名回车"
                    />
                    <div className="flex items-center justify-end gap-1.5">
                        <Button
                            variant="secondary"
                            size="xs"
                            loading={testingTr}
                            onClick={() => void handleTest("translator")}
                            title="5 秒超时测试翻译器专属模型（留空则测全局模型）"
                        >
                            {!testingTr && <Zap className="w-3 h-3" />}
                            <span>测试专属模型</span>
                        </Button>
                    </div>
                </div>
            </div>

            {lastTestInfo && (
                <motion.div
                    initial={{ opacity: 0, y: -4 }}
                    animate={{ opacity: 1, y: 0 }}
                    className="my-2 px-3 py-2 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-emerald-500 text-[11.5px] flex items-center gap-2"
                >
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{lastTestInfo}</span>
                </motion.div>
            )}

            {/* Row 6: System Prompt */}
            <div className="settings-row flex-col items-stretch gap-2">
                <div className="flex items-center justify-between gap-2 w-full">
                    <div>
                        <div className="settings-row-title">翻译器系统提示词 / 上下文 (System Prompt)</div>
                        <div className="settings-row-desc">
                            用于「AI 直译」与 Markdown 双语译文；「AI 排版」会自动附加 Markdown 排版规范
                        </div>
                    </div>
                    <Button
                        variant="ghost"
                        size="xs"
                        onClick={() => {
                            setPrompt(DEFAULT_TR_PROMPT);
                            void persistPatch({ translateSystemPrompt: DEFAULT_TR_PROMPT });
                            showToast("已恢复默认技术翻译提示词", "success");
                        }}
                    >
                        <RotateCcw className="w-3 h-3" />
                        <span>恢复默认</span>
                    </Button>
                </div>
                <textarea
                    rows={3}
                    value={prompt}
                    onChange={(e) => setPrompt(e.target.value)}
                    onBlur={() => void persistPatch({ translateSystemPrompt: prompt.trim() })}
                    className="w-full p-2.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface-2)] text-[var(--text)] text-[12px] leading-relaxed outline-none focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent-soft)] transition-all resize-y"
                />
            </div>
        </div>
    );
}

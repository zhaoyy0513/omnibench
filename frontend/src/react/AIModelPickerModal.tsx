import * as React from "react";
import {
    AlertCircle,
    CheckCircle2,
    RefreshCw,
    Settings,
    Sparkles,
    Zap,
} from "lucide-react";
import { SettingsService, TranslateService } from "../../bindings/omnibench/services";
import { Data as SettingsData } from "../../bindings/omnibench/internal/settings/models";
import { describeError } from "../utils";
import { showToast } from "../ui/toast-confirm";
import { openAISettingsPane } from "../views/settings-modal";
import { Dialog } from "../components/ui/Dialog";
import { Button } from "../components/ui/Button";
import { Combobox, type ComboboxOption } from "../components/ui/Combobox";

export interface PickAIModelOptions {
    title?: string;
    subtitle?: string;
    confirmLabel?: string;
}

interface AIModelPickerModalProps {
    open: boolean;
    options: PickAIModelOptions;
    onCancel: () => void;
    onConfirm: (model: string) => void;
}

type TestState =
    | { kind: "idle" }
    | { kind: "ok"; text: string }
    | { kind: "err"; text: string };

// Lightweight session cache so reopening the picker feels instant
const modelListCache = new Map<string, string[]>();

export function AIModelPickerModal({
    open,
    options,
    onCancel,
    onConfirm,
}: AIModelPickerModalProps) {
    const [protocol, setProtocol] = React.useState("openai");
    const [baseUrl, setBaseUrl] = React.useState("");
    const [apiKey, setApiKey] = React.useState("");
    const [selectedModel, setSelectedModel] = React.useState("");
    const [models, setModels] = React.useState<string[]>([]);
    const [fetching, setFetching] = React.useState(false);
    const [testing, setTesting] = React.useState(false);
    const [saving, setSaving] = React.useState(false);
    const [testState, setTestState] = React.useState<TestState>({ kind: "idle" });

    React.useEffect(() => {
        if (!open) return;
        let cancelled = false;
        setTestState({ kind: "idle" });
        setSaving(false);

        (async () => {
            try {
                const s = await SettingsService.Get();
                if (cancelled) return;
                const proto = s.aiProtocol || "openai";
                const base = (s.aiBaseUrl || "").trim();
                const key = (s.aiApiKey || "").trim();
                const activeModel = (s.translateAiModel || s.aiModel || "").trim();

                setProtocol(proto);
                setBaseUrl(base);
                setApiKey(key);
                setSelectedModel(activeModel);

                const cacheKey = `${proto}|${base}`;
                const cached = modelListCache.get(cacheKey);
                if (cached && cached.length > 0) {
                    setModels(cached);
                    return;
                }
                if (!base) {
                    setModels([]);
                    return;
                }
                setFetching(true);
                try {
                    const list = await TranslateService.ListAIModels(proto, base, key);
                    if (cancelled) return;
                    modelListCache.set(cacheKey, list);
                    setModels(list);
                    if (!activeModel && list.length > 0) {
                        setSelectedModel(list[0]);
                    }
                } catch {
                    // Silent on auto-fetch; user can still type model manually or click refresh
                } finally {
                    if (!cancelled) setFetching(false);
                }
            } catch {
                // Ignore
            }
        })();

        return () => {
            cancelled = true;
        };
    }, [open]);

    const comboOptions: ComboboxOption[] = React.useMemo(() => {
        const list = [...models];
        const cur = selectedModel.trim();
        if (cur && !list.includes(cur)) list.unshift(cur);
        return list.map((m) => ({ value: m, label: m }));
    }, [models, selectedModel]);

    const handleFetchModels = async () => {
        if (!baseUrl.trim()) {
            showToast("请先在「AI 设置」中填写接口地址", "error");
            return;
        }
        setFetching(true);
        try {
            const list = await TranslateService.ListAIModels(protocol, baseUrl.trim(), apiKey.trim());
            modelListCache.set(`${protocol}|${baseUrl.trim()}`, list);
            setModels(list);
            if (list.length > 0 && (!selectedModel.trim() || !list.includes(selectedModel.trim()))) {
                setSelectedModel(list[0]);
            }
            showToast(`已拉取 ${list.length} 个可用模型`, "success");
        } catch (err) {
            showToast(describeError(err), "error");
        } finally {
            setFetching(false);
        }
    };

    const handleTest = async () => {
        const chosen = selectedModel.trim();
        if (!baseUrl.trim()) {
            setTestState({ kind: "err", text: "尚未配置 AI 接口地址，请点右上角去 AI 设置" });
            return;
        }
        if (!chosen) {
            setTestState({ kind: "err", text: "请先选择或输入模型名称" });
            return;
        }
        setTesting(true);
        setTestState({ kind: "idle" });
        try {
            const msg = await TranslateService.TestAI(protocol, baseUrl.trim(), apiKey.trim(), chosen);
            setTestState({ kind: "ok", text: `[${chosen}] ${msg}` });
        } catch (err) {
            setTestState({ kind: "err", text: describeError(err) });
        } finally {
            setTesting(false);
        }
    };

    const handleConfirm = async () => {
        const chosen = selectedModel.trim();
        if (!chosen) {
            showToast("请先选择或输入要使用的 AI 模型", "error");
            return;
        }
        setSaving(true);
        try {
            const cur = await SettingsService.Get();
            if (cur.aiModel !== chosen || cur.translateAiModel !== chosen) {
                await SettingsService.SaveOptions(
                    new SettingsData({ ...cur, aiModel: chosen, translateAiModel: chosen }),
                );
            }
            onConfirm(chosen);
        } catch (err) {
            showToast(describeError(err), "error");
        } finally {
            setSaving(false);
        }
    };

    const protoLabel =
        protocol === "responses" ? "Responses" : protocol === "anthropic" ? "Anthropic" : "OpenAI";

    return (
        <Dialog
            open={open}
            onClose={onCancel}
            title={options.title || "选择 AI 模型"}
            subtitle={options.subtitle || "可搜索切换模型并快速测试连接（5 秒超时），确认后自动应用"}
            maxWidthClass="max-w-[460px]"
            footer={
                <>
                    <Button variant="ghost" size="sm" onClick={onCancel}>
                        取消
                    </Button>
                    <Button
                        variant="primary"
                        size="sm"
                        loading={saving}
                        onClick={() => void handleConfirm()}
                    >
                        {!saving && <Sparkles className="w-3.5 h-3.5" />}
                        <span>{options.confirmLabel || "确认使用此模型"}</span>
                    </Button>
                </>
            }
        >
            <div className="flex flex-col gap-3.5">
                {/* Current AI Endpoint Summary */}
                <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[var(--bg-surface-2)] border border-[var(--border)]">
                    <div className="min-w-0 flex items-center gap-2">
                        <span className="shrink-0 px-1.5 py-0.5 rounded-md text-[10.5px] font-semibold bg-[var(--accent-soft)] text-[var(--accent)]">
                            {protoLabel}
                        </span>
                        <span
                            className="text-[11.5px] font-mono text-[var(--text-secondary)] truncate"
                            title={baseUrl || "未配置接口地址"}
                        >
                            {baseUrl || "尚未配置 AI 接口地址"}
                        </span>
                    </div>
                    <button
                        type="button"
                        onClick={() => {
                            onCancel();
                            openAISettingsPane();
                        }}
                        className="shrink-0 inline-flex items-center gap-1 text-[11px] font-medium text-[var(--accent)] hover:underline cursor-pointer"
                    >
                        <Settings className="w-3 h-3" />
                        <span>AI 设置</span>
                    </button>
                </div>

                {/* Model Selector */}
                <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between">
                        <span className="text-[12px] font-semibold text-[var(--text)]">
                            模型名称
                        </span>
                        <span className="text-[11px] text-[var(--text-faint)]">
                            {models.length > 0 ? `已拉取 ${models.length} 个模型` : "支持直接输入"}
                        </span>
                    </div>
                    <Combobox
                        value={selectedModel}
                        onChange={(v) => {
                            setSelectedModel(v);
                            setTestState({ kind: "idle" });
                        }}
                        options={comboOptions}
                        allowCustom
                        placeholder="选择或输入模型名称…"
                        searchPlaceholder="搜索模型名…"
                        emptyText="未拉取到列表，可直接输入模型名回车"
                    />
                    <div className="flex items-center justify-end gap-1.5 pt-0.5">
                        <Button
                            variant="secondary"
                            size="xs"
                            loading={fetching}
                            onClick={() => void handleFetchModels()}
                            title="拉取当前接口可用模型列表"
                        >
                            {!fetching && <RefreshCw className="w-3 h-3" />}
                            <span>获取模型</span>
                        </Button>
                        <Button
                            variant="secondary"
                            size="xs"
                            loading={testing}
                            onClick={() => void handleTest()}
                            title="5 秒超时快速探测该模型是否可用"
                        >
                            {!testing && <Zap className="w-3 h-3 text-[var(--accent)]" />}
                            <span>测试连接</span>
                        </Button>
                    </div>
                </div>

                {/* Inline Test Status Feedback */}
                {testState.kind === "ok" && (
                    <div className="flex items-start gap-2 px-3 py-2 rounded-xl bg-[var(--green-soft)] border border-[var(--green)]/25 text-[12px] text-[var(--green)]">
                        <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                        <span className="break-all leading-relaxed">{testState.text}</span>
                    </div>
                )}
                {testState.kind === "err" && (
                    <div className="flex items-start gap-2 px-3 py-2 rounded-xl bg-[var(--red-soft)] border border-[var(--red)]/25 text-[12px] text-[var(--red)]">
                        <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                        <span className="break-all leading-relaxed">{testState.text}</span>
                    </div>
                )}
            </div>
        </Dialog>
    );
}

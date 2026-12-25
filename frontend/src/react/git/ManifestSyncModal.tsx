import * as React from "react";
import {
    ClipboardList,
    Play,
    Sparkles,
    Square,
    X,
    Zap,
} from "lucide-react";
import { GitService } from "../../../bindings/omnibench/services";
import type {
    BatchOpItem,
    ManifestMatch,
    RepoNode,
} from "../../../bindings/omnibench/internal/gitops/models";
import { describeError } from "../../utils";
import { showToast } from "../../ui/toast-confirm";
import { pickAIModel } from "../mount";
import { Button } from "../../components/ui/Button";

export interface ManifestSyncModalProps {
    open: boolean;
    allRepos: RepoNode[];
    onClose: () => void;
    onSynced: () => void;
}

export function ManifestSyncModal({
    open,
    allRepos,
    onClose,
    onSynced,
}: ManifestSyncModalProps) {
    const [rawText, setRawText] = React.useState("");
    const [rows, setRows] = React.useState<ManifestMatch[]>([]);
    const [parsingLocal, setParsingLocal] = React.useState(false);
    const [parsingAI, setParsingAI] = React.useState(false);
    const [skipDirty, setSkipDirty] = React.useState(true);
    const [executing, setExecuting] = React.useState(false);
    const [results, setResults] = React.useState<BatchOpItem[] | null>(null);

    if (!open) return null;

    const handleParseLocal = async () => {
        if (!rawText.trim()) {
            showToast("请先粘贴远端服务版本清单", "error");
            return;
        }
        setParsingLocal(true);
        setResults(null);
        try {
            const matched = await GitService.ParseManifestLocal(rawText);
            setRows(matched || []);
            if (!matched || matched.length === 0) {
                showToast("未识别到包含 Git Hash 的行，可试试「✨ AI 智能解析」", "error");
            } else {
                const hit = matched.filter((m) => m.repoPath).length;
                showToast(`本地解析完成：识别 ${matched.length} 条，自动匹配 ${hit} 个本地仓库`, "success");
            }
        } catch (err) {
            showToast(describeError(err), "error");
        } finally {
            setParsingLocal(false);
        }
    };

    const handleParseAI = async () => {
        if (!rawText.trim()) {
            showToast("请先粘贴远端服务版本清单", "error");
            return;
        }
        const model = await pickAIModel({
            title: "确认 AI 解析服务版本清单模型",
            subtitle: "AI 将结合本机已扫描的所有仓库与子仓库，智能提取每项服务的 Git Commit Hash 并建立映射",
            confirmLabel: "✨ 开始 AI 智能解析",
        });
        if (!model) return;
        setParsingAI(true);
        setResults(null);
        try {
            const matched = await GitService.ParseManifestAI(rawText);
            setRows(matched || []);
            const hit = (matched || []).filter((m) => m.repoPath).length;
            showToast(`✨ AI 解析完成：识别 ${(matched || []).length} 条，匹配 ${hit} 个本地仓库`, "success");
        } catch (err) {
            const msg = describeError(err);
            if (!msg.toLowerCase().includes("context canceled")) {
                showToast(`AI 解析失败：${msg}`, "error");
            }
        } finally {
            setParsingAI(false);
        }
    };

    const stopAI = () => {
        void GitService.CancelAI().catch(() => {});
        setParsingAI(false);
        showToast("已停止 AI 解析");
    };

    const updateRow = (idx: number, patch: Partial<ManifestMatch>) => {
        setRows((prev) =>
            prev.map((r, i) => {
                if (i !== idx) return r;
                const next = { ...r, ...patch };
                if (patch.repoPath !== undefined) {
                    const found = allRepos.find((x) => x.path === patch.repoPath);
                    next.repoName = found?.name || "";
                    next.currentHash = found?.headShort || "";
                    next.dirtyCount = found?.dirtyCount || 0;
                    next.alreadySynced =
                        Boolean(found?.headShort) &&
                        (next.targetHash.toLowerCase().startsWith((found?.headShort || "").toLowerCase()) ||
                            (found?.headShort || "").toLowerCase().startsWith(next.targetHash.toLowerCase()));
                    next.selected = Boolean(patch.repoPath) && !next.alreadySynced;
                }
                return next;
            }),
        );
    };

    const selectedTargets = rows
        .filter((r) => r.selected && r.repoPath && r.targetHash.trim())
        .map((r) => ({ repoPath: r.repoPath, targetRef: r.targetHash.trim() }));

    const handleExecute = async () => {
        if (selectedTargets.length === 0) {
            showToast("请至少勾选 1 个已匹配本地仓库的目标", "error");
            return;
        }
        setExecuting(true);
        setResults(null);
        try {
            const res = await GitService.BatchCheckoutRefs(selectedTargets, skipDirty);
            setResults(res || []);
            const ok = (res || []).filter((x) => x.status === "ok").length;
            const skipped = (res || []).filter((x) => x.status === "skipped").length;
            const err = (res || []).filter((x) => x.status === "error").length;
            showToast(
                `批量按 Hash 拉取完成：成功 ${ok}，跳过 ${skipped}，失败 ${err}`,
                err > 0 ? "error" : "success",
            );
            onSynced();
        } catch (err) {
            showToast(describeError(err), "error");
        } finally {
            setExecuting(false);
        }
    };

    return (
        <div
            className="modal-overlay"
            style={{ zIndex: 250 }}
            onClick={(e) => {
                if (e.target === e.currentTarget && !executing) onClose();
            }}
        >
            <div className="modal modal-xl" style={{ maxWidth: 960, maxHeight: "88vh", display: "flex", flexDirection: "column" }}>
                <div className="modal-head">
                    <div className="flex items-center gap-2">
                        <ClipboardList className="w-4 h-4 text-[var(--accent)]" />
                        <h2>粘贴服务版本清单 · 批量按 Git Hash 拉取对齐</h2>
                    </div>
                    <button
                        type="button"
                        disabled={executing}
                        onClick={onClose}
                        className="icon-btn icon-btn-sm"
                    >
                        <X className="w-4 h-4" />
                    </button>
                </div>

                <div className="modal-body flex flex-col gap-3 overflow-hidden" style={{ flex: 1, minHeight: 0 }}>
                    <div className="flex flex-col gap-1.5 shrink-0">
                        <div className="text-[12px] text-[var(--text-secondary)]">
                            直接粘贴远端环境的服务版本表格或文本（如 <code className="mono">Task Manager  task-manager  dev-ba4e05d</code>），自动提取末尾 Git Hash 并匹配本机仓库/子仓库：
                        </div>
                        <textarea
                            value={rawText}
                            onChange={(e) => setRawText(e.target.value)}
                            rows={5}
                            disabled={executing}
                            placeholder={"Task Manager\ttask-manager\tdev-ba4e05d\nTraffic Manager\ttraffic\tdev-bfd38b8\nInventory\tinventory\tfeature-deep-charge-8398fb3"}
                            className="w-full p-2.5 rounded-lg text-[11.8px] font-mono bg-[var(--bg-surface-2)] border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--accent)] select-text resize-y"
                        />
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                            <div className="flex items-center gap-2">
                                <Button
                                    variant="secondary"
                                    size="xs"
                                    disabled={parsingLocal || parsingAI || executing}
                                    onClick={() => void handleParseLocal()}
                                >
                                    <Zap className="w-3.5 h-3.5 text-amber-500" />
                                    <span>{parsingLocal ? "解析中…" : "快速本地解析"}</span>
                                </Button>
                                {parsingAI ? (
                                    <Button variant="danger" size="xs" onClick={stopAI}>
                                        <Square className="w-3 h-3 fill-current" />
                                        <span>停止 AI 解析</span>
                                    </Button>
                                ) : (
                                    <Button
                                        variant="primary"
                                        size="xs"
                                        disabled={parsingLocal || executing}
                                        onClick={() => void handleParseAI()}
                                        title="调用全局 AI 理解复杂服务名与仓库目录的对应关系"
                                    >
                                        <Sparkles className="w-3.5 h-3.5" />
                                        <span>AI 智能解析与匹配</span>
                                    </Button>
                                )}
                            </div>
                            <label className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--text-secondary)] cursor-pointer select-none">
                                <input
                                    type="checkbox"
                                    checked={skipDirty}
                                    onChange={(e) => setSkipDirty(e.target.checked)}
                                    className="accent-[var(--accent)]"
                                />
                                <span>自动跳过有未提交改动的仓库（防冲突）</span>
                            </label>
                        </div>
                    </div>

                    {/* Parsed Match Table */}
                    {rows.length > 0 && (
                        <div className="flex-1 min-h-[160px] overflow-auto rounded-xl border border-[var(--border)] bg-[var(--bg-surface)]">
                            <table className="w-full text-left border-collapse text-[11.8px]">
                                <thead className="sticky top-0 bg-[var(--bg-surface-2)] border-b border-[var(--border)] text-[11px] text-[var(--text-faint)]">
                                    <tr>
                                        <th className="py-2 px-2.5 w-8">选</th>
                                        <th className="py-2 px-2.5">远端服务</th>
                                        <th className="py-2 px-2.5">目标 Hash</th>
                                        <th className="py-2 px-2.5">匹配本地仓库（可手动修改）</th>
                                        <th className="py-2 px-2.5">当前状态</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {rows.map((r, idx) => (
                                        <tr key={idx} className="border-b border-[var(--border)] hover:bg-[var(--bg-surface-2)]">
                                            <td className="py-1.5 px-2.5">
                                                <input
                                                    type="checkbox"
                                                    checked={r.selected}
                                                    disabled={!r.repoPath || executing}
                                                    onChange={(e) => updateRow(idx, { selected: e.target.checked })}
                                                    className="accent-[var(--accent)]"
                                                />
                                            </td>
                                            <td className="py-1.5 px-2.5">
                                                <div className="font-semibold text-[var(--text)]">{r.serviceName}</div>
                                                <div className="text-[10.5px] font-mono text-[var(--text-faint)]">{r.rawVersion}</div>
                                            </td>
                                            <td className="py-1.5 px-2.5">
                                                <input
                                                    type="text"
                                                    value={r.targetHash}
                                                    disabled={executing}
                                                    onChange={(e) => updateRow(idx, { targetHash: e.target.value })}
                                                    className="w-[96px] px-1.5 py-0.5 rounded font-mono text-[11.5px] bg-[var(--bg)] border border-[var(--border)] text-[var(--accent)]"
                                                />
                                            </td>
                                            <td className="py-1.5 px-2.5">
                                                <select
                                                    value={r.repoPath}
                                                    disabled={executing}
                                                    onChange={(e) => updateRow(idx, { repoPath: e.target.value })}
                                                    className="w-full max-w-[260px] px-2 py-1 rounded text-[11.5px] bg-[var(--bg)] border border-[var(--border)] text-[var(--text)]"
                                                >
                                                    <option value="">-- 未匹配（点击手动指定）--</option>
                                                    {allRepos.map((repo) => (
                                                        <option key={repo.id} value={repo.path}>
                                                            {repo.name} ({repo.branch || "—"})
                                                        </option>
                                                    ))}
                                                </select>
                                            </td>
                                            <td className="py-1.5 px-2.5 whitespace-nowrap">
                                                {!r.repoPath ? (
                                                    <span className="text-[var(--text-faint)]">未绑定</span>
                                                ) : r.alreadySynced ? (
                                                    <span className="text-emerald-500 font-bold">✓ 已在 {r.currentHash}</span>
                                                ) : r.dirtyCount > 0 ? (
                                                    <span className="text-amber-500 font-bold">● {r.dirtyCount} 脏 ({r.currentHash || "—"})</span>
                                                ) : (
                                                    <span className="text-blue-400 font-mono">
                                                        {r.currentHash || "—"} → {r.targetHash.slice(0, 7)}
                                                    </span>
                                                )}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}

                    {/* Execution Results */}
                    {results && results.length > 0 && (
                        <div className="rounded-xl p-2.5 border border-[var(--border)] bg-[var(--bg-surface-2)] max-h-[120px] overflow-y-auto shrink-0">
                            <div className="text-[11px] font-bold text-[var(--text-secondary)] mb-1">批量按 Hash 拉取结果</div>
                            {results.map((r, i) => (
                                <div key={i} className="flex items-center gap-2 text-[11.5px] py-0.5">
                                    <span
                                        className={
                                            r.status === "ok"
                                                ? "text-emerald-500 font-bold"
                                                : r.status === "skipped"
                                                  ? "text-amber-500 font-bold"
                                                  : "text-red-500 font-bold"
                                        }
                                    >
                                        {r.status === "ok" ? "✔" : r.status === "skipped" ? "⏭" : "✖"}
                                    </span>
                                    <span className="font-semibold text-[var(--text)]">{r.repoName}</span>
                                    <span className="text-[var(--text-faint)] truncate">{r.message}</span>
                                </div>
                            ))}
                        </div>
                    )}
                </div>

                <div className="modal-foot">
                    <span className="text-[11.5px] text-[var(--text-faint)]">
                        已勾选 {selectedTargets.length} 个仓库待 Fetch &amp; Checkout
                    </span>
                    <span className="modal-foot-spacer" />
                    <Button variant="ghost" size="sm" disabled={executing} onClick={onClose}>
                        关闭
                    </Button>
                    <Button
                        variant="primary"
                        size="sm"
                        disabled={executing || selectedTargets.length === 0}
                        onClick={() => void handleExecute()}
                    >
                        <Play className="w-3.5 h-3.5" />
                        <span>{executing ? "正在批量拉取切换…" : `按 Hash 批量拉取 (${selectedTargets.length})`}</span>
                    </Button>
                </div>
            </div>
        </div>
    );
}

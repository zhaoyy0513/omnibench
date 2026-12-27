import * as React from "react";
import {
    ArrowRight,
    Check,
    Copy,
    GitBranchPlus,
    MoreHorizontal,
    Sparkles,
    Square,
    X,
} from "lucide-react";
import { GitService } from "../../../bindings/omnibench/services";
import type { CommitDetail, DiffFile } from "../../../bindings/omnibench/internal/gitops/models";
import { copyText, describeError } from "../../utils";
import { openConfirm, showToast } from "../../ui/toast-confirm";
import { pickAIModel } from "../mount";
import { Button } from "../../components/ui/Button";
import { DiffViewer } from "./DiffViewer";

export interface CommitDetailDrawerProps {
    repoPath: string;
    commitHash: string | null;
    onClose: () => void;
    onBranchCreated: () => void;
    /** Jump to the "文件追溯" panel for a changed file. */
    onOpenFileTrail?: (filePath: string) => void;
    /** Called after a cherry-pick / revert changes the working tree or history. */
    onOpsChanged?: () => void;
}

export function CommitDetailDrawer({
    repoPath,
    commitHash,
    onClose,
    onBranchCreated,
    onOpenFileTrail,
    onOpsChanged,
}: CommitDetailDrawerProps) {
    const [detail, setDetail] = React.useState<CommitDetail | null>(null);
    const [loading, setLoading] = React.useState(false);
    const [selectedFile, setSelectedFile] = React.useState<string | null>(null);
    const [fileDiff, setFileDiff] = React.useState("");
    const [fileDiffLoading, setFileDiffLoading] = React.useState(false);
    const [copiedHash, setCopiedHash] = React.useState(false);

    // Cherry-pick / Revert state
    const [opBusy, setOpBusy] = React.useState(false);
    const [opsMenuOpen, setOpsMenuOpen] = React.useState(false);

    // AI Explain state (cancellable)
    const [aiRunning, setAiRunning] = React.useState(false);
    const [aiResult, setAiResult] = React.useState("");

    // Close the ops menu on outside click.
    React.useEffect(() => {
        if (!opsMenuOpen) return;
        const close = () => setOpsMenuOpen(false);
        window.addEventListener("click", close);
        return () => window.removeEventListener("click", close);
    }, [opsMenuOpen]);

    React.useEffect(() => {
        if (!commitHash || !repoPath) {
            setDetail(null);
            return;
        }
        let cancelled = false;
        setLoading(true);
        setSelectedFile(null);
        setFileDiff("");
        setAiResult("");
        void GitService.GetCommitDetail(repoPath, commitHash)
            .then((res) => {
                if (cancelled) return;
                setDetail(res);
                setFileDiff(res.diff || "");
            })
            .catch((err) => {
                if (!cancelled) showToast(`读取提交详情失败：${describeError(err)}`, "error");
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });
        return () => {
            cancelled = true;
        };
    }, [repoPath, commitHash]);

    const handleSelectFile = async (f: DiffFile) => {
        if (!commitHash) return;
        setSelectedFile(f.path);
        setFileDiffLoading(true);
        try {
            const d = await GitService.GetCommitFileDiff(repoPath, commitHash, f.path);
            setFileDiff(d || "");
        } catch (err) {
            showToast(describeError(err), "error");
        } finally {
            setFileDiffLoading(false);
        }
    };

    const handleAIExplain = async () => {
        if (!commitHash) return;
        const model = await pickAIModel({
            title: "确认 AI 提交解读模型",
            subtitle: "将分析本次提交的元数据与代码 Diff，提炼核心目的、改动要点与影响面",
            confirmLabel: "✨ 开始解读提交",
        });
        if (!model) return;
        setAiRunning(true);
        setAiResult("");
        try {
            const res = await GitService.ExplainCommit(repoPath, commitHash);
            setAiResult(res.text || "");
        } catch (err) {
            const msg = describeError(err);
            if (!msg.toLowerCase().includes("context canceled")) {
                showToast(`AI 解读失败：${msg}`, "error");
            }
        } finally {
            setAiRunning(false);
        }
    };

    const handleCreateBranchHere = async () => {
        if (!detail) return;
        const name = window.prompt(`基于提交 ${detail.shortHash} 创建新分支名：`, `feat/${detail.shortHash}`);
        if (!name || !name.trim()) return;
        try {
            await GitService.CreateBranch(repoPath, name.trim(), detail.hash);
            showToast(`已创建并切换到分支 ${name.trim()}`, "success");
            onBranchCreated();
        } catch (err) {
            showToast(describeError(err), "error");
        }
    };

    const handleCherryPick = () => {
        if (!detail || opBusy) return;
        setOpsMenuOpen(false);
        openConfirm(
            "Cherry-pick 此提交到当前分支？",
            `会把提交 ${detail.shortHash}「${detail.subject}」的改动复制到当前分支（原提交保持不变）。`,
            async () => {
                setOpBusy(true);
                try {
                    await GitService.CherryPick(repoPath, detail.hash, false);
                    showToast(`已 Cherry-pick ${detail.shortHash} 到当前分支`, "success");
                    onOpsChanged?.();
                } catch (err) {
                    showToast(`Cherry-pick 失败：${describeError(err)}`, "error");
                } finally {
                    setOpBusy(false);
                }
            },
        );
    };

    const handleRevert = () => {
        if (!detail || opBusy) return;
        setOpsMenuOpen(false);
        openConfirm(
            "Revert 撤销此提交？",
            `会新建一个反向提交来抵消 ${detail.shortHash}「${detail.subject}」的改动（不会改写历史，适合已推送的提交）。`,
            async () => {
                setOpBusy(true);
                try {
                    await GitService.Revert(repoPath, detail.hash, false);
                    showToast(`已创建反向提交撤销 ${detail.shortHash}`, "success");
                    onOpsChanged?.();
                } catch (err) {
                    showToast(`Revert 失败：${describeError(err)}`, "error");
                } finally {
                    setOpBusy(false);
                }
            },
        );
    };

    if (!commitHash) return null;

    return (
        <aside className="git-detail-drawer">
            <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-[var(--border)] bg-[var(--bg-surface-2)] shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                    <span className="font-mono text-[12px] font-bold text-[var(--accent)]">
                        {detail?.shortHash || commitHash.slice(0, 7)}
                    </span>
                    <button
                        type="button"
                        onClick={() => {
                            if (detail && copyText(detail.hash)) {
                                setCopiedHash(true);
                                showToast("完整 Hash 已复制", "success");
                                setTimeout(() => setCopiedHash(false), 1200);
                            }
                        }}
                        title="复制完整 Commit Hash"
                        className="text-[var(--text-faint)] hover:text-[var(--text)] cursor-pointer"
                    >
                        {copiedHash ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                    </button>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                    {aiRunning ? (
                        <Button
                            variant="danger"
                            size="xs"
                            onClick={() => {
                                void GitService.CancelAI().catch(() => {});
                                setAiRunning(false);
                                showToast("已停止 AI 解读");
                            }}
                        >
                            <Square className="w-3 h-3 fill-current" />
                            <span>停止解读</span>
                        </Button>
                    ) : (
                        <Button variant="ghost" size="xs" onClick={() => void handleAIExplain()}>
                            <Sparkles className="w-3.5 h-3.5 text-violet-400" />
                            <span>AI 解读</span>
                        </Button>
                    )}
                    <Button variant="ghost" size="xs" onClick={() => void handleCreateBranchHere()} title="基于此提交切出新分支">
                        <GitBranchPlus className="w-3.5 h-3.5" />
                        <span>切新分支</span>
                    </Button>
                    <div className="relative" onClick={(e) => e.stopPropagation()}>
                        <Button
                            variant="ghost"
                            size="xs"
                            disabled={opBusy}
                            onClick={() => setOpsMenuOpen((v) => !v)}
                            title="更多操作：Cherry-pick 复制提交 / Revert 撤销提交"
                        >
                            <MoreHorizontal className="w-3.5 h-3.5" />
                            <span>更多</span>
                        </Button>
                        {opsMenuOpen && (
                            <div className="git-ops-menu" role="menu">
                                <button
                                    type="button"
                                    role="menuitem"
                                    className="git-ops-item"
                                    onClick={handleCherryPick}
                                    title="把此提交的改动复制到当前分支"
                                >
                                    <ArrowRight className="w-3.5 h-3.5 text-emerald-500" />
                                    <span>Cherry-pick 到当前分支</span>
                                </button>
                                <button
                                    type="button"
                                    role="menuitem"
                                    className="git-ops-item"
                                    onClick={handleRevert}
                                    title="生成一个反向提交来撤销此提交"
                                >
                                    <ArrowRight className="w-3.5 h-3.5 text-red-400 rotate-180" />
                                    <span>Revert 撤销此提交</span>
                                </button>
                            </div>
                        )}
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        className="p-1 rounded text-[var(--text-faint)] hover:text-[var(--text)] cursor-pointer"
                    >
                        <X className="w-4 h-4" />
                    </button>
                </div>
            </div>

            {loading || !detail ? (
                <div className="flex-1 flex items-center justify-center text-[12px] text-[var(--text-faint)]">
                    正在加载提交详情…
                </div>
            ) : (
                <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
                    {/* Metadata */}
                    <div className="px-3.5 py-2.5 border-b border-[var(--border)] shrink-0 select-text">
                        <div className="text-[13.5px] font-bold text-[var(--text)] leading-snug">
                            {detail.subject}
                        </div>
                        {detail.body && (
                            <pre className="mt-1.5 text-[11.5px] text-[var(--text-secondary)] whitespace-pre-wrap font-sans leading-relaxed max-h-[84px] overflow-y-auto">
                                {detail.body}
                            </pre>
                        )}
                        <div className="flex items-center gap-3 mt-2 text-[11px] text-[var(--text-faint)] flex-wrap">
                            <span>👤 {detail.author}</span>
                            <span>🕒 {detail.relTime}</span>
                            <span className="font-mono">{detail.isoTime.slice(0, 19).replace("T", " ")}</span>
                        </div>
                    </div>

                    {/* Optional AI Explanation Box */}
                    {aiResult && (
                        <div className="px-3.5 py-2.5 border-b border-[var(--accent-border)] bg-[var(--accent-soft)] max-h-[160px] overflow-y-auto shrink-0 select-text">
                            <div className="flex items-center justify-between mb-1">
                                <span className="text-[11px] font-extrabold text-[var(--accent)]">✨ AI 提交解读</span>
                                <button
                                    type="button"
                                    onClick={() => setAiResult("")}
                                    className="text-[10.5px] text-[var(--text-faint)] hover:text-[var(--text)] cursor-pointer"
                                >
                                    收起
                                </button>
                            </div>
                            <pre className="text-[11.8px] text-[var(--text)] whitespace-pre-wrap font-sans leading-relaxed">
                                {aiResult}
                            </pre>
                        </div>
                    )}

                    {/* Changed Files Strip */}
                    <div className="border-b border-[var(--border)] max-h-[160px] overflow-y-auto shrink-0">
                        <div className="flex items-center justify-between px-3 py-1 bg-[var(--bg-surface-2)] text-[11px] font-bold text-[var(--text-faint)] sticky top-0">
                            <span>变动文件 ({detail.files.length})</span>
                            {selectedFile && (
                                <button
                                    type="button"
                                    onClick={() => {
                                        setSelectedFile(null);
                                        setFileDiff(detail.diff || "");
                                    }}
                                    className="text-[var(--accent)] hover:underline cursor-pointer"
                                >
                                    查看全部 Diff
                                </button>
                            )}
                        </div>
                        {detail.files.map((f) => (
                            <div
                                key={`${f.status}-${f.path}`}
                                onClick={() => void handleSelectFile(f)}
                                className={`flex items-center gap-2 px-3 py-1 text-[11.5px] cursor-pointer hover:bg-[var(--bg-surface-2)] ${
                                    selectedFile === f.path ? "bg-[var(--accent-soft)]" : ""
                                }`}
                            >
                                <span className={`git-fstat git-fstat-${f.status}`}>{f.status}</span>
                                <span className="font-mono truncate flex-1 text-[var(--text-secondary)]" title={f.path}>
                                    {f.oldPath ? `${f.oldPath} → ${f.path}` : f.path}
                                </span>
                                {f.isSubmodule && (
                                    <span className="git-kind-badge git-kind-submodule">子仓指针</span>
                                )}
                                {!f.isBinary && (f.additions > 0 || f.deletions > 0) && (
                                    <span className="font-mono text-[10.5px] shrink-0">
                                        {f.additions > 0 && <span className="text-emerald-500 mr-1">+{f.additions}</span>}
                                        {f.deletions > 0 && <span className="text-red-500">-{f.deletions}</span>}
                                    </span>
                                )}
                                {onOpenFileTrail && (
                                    <button
                                        type="button"
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            onOpenFileTrail(f.path);
                                        }}
                                        title="在「文件追溯」中查看此文件的提交历史与逐行 Blame"
                                        className="p-0.5 rounded text-[var(--text-faint)] hover:text-[var(--accent)] cursor-pointer shrink-0"
                                    >
                                        <ArrowRight className="w-3 h-3" />
                                    </button>
                                )}
                            </div>
                        ))}
                    </div>

                    {/* Unified Colored Diff */}
                    <DiffViewer
                        diff={fileDiff}
                        loading={fileDiffLoading}
                        title={selectedFile || `全部改动 (${detail.files.length} 个文件)`}
                        emptyText="本次提交无文本 Diff（可能为空提交或二进制文件）"
                    />
                </div>
            )}
        </aside>
    );
}

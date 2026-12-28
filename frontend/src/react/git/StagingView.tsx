import * as React from "react";
import {
    Archive,
    Check,
    Minus,
    Plus,
    RotateCcw,
    Send,
    Sparkles,
    Square,
    Trash2,
} from "lucide-react";
import { GitService } from "../../../bindings/omnibench/services";
import type { StashEntry, WorkingFile, WorkingStatus } from "../../../bindings/omnibench/internal/gitops/models";
import { describeError } from "../../utils";
import { openConfirm, showToast } from "../../ui/toast-confirm";
import { pickAIModel } from "../mount";
import { Button } from "../../components/ui/Button";
import { DiffViewer } from "./DiffViewer";

export interface StagingViewProps {
    repoPath: string;
    refreshTick: number;
    onRepoChanged: () => void;
}

export function StagingView({
    repoPath,
    refreshTick,
    onRepoChanged,
}: StagingViewProps) {
    const [status, setStatus] = React.useState<WorkingStatus | null>(null);
    const [stashes, setStashes] = React.useState<StashEntry[]>([]);
    const [selectedFile, setSelectedFile] = React.useState<WorkingFile | null>(null);
    const [diff, setDiff] = React.useState("");
    const [diffLoading, setDiffLoading] = React.useState(false);
    const [commitMsg, setCommitMsg] = React.useState("");
    const [committing, setCommitting] = React.useState(false);
    const [aiRunning, setAiRunning] = React.useState(false);
    const [showStash, setShowStash] = React.useState(false);

    const loadAll = React.useCallback(async () => {
        if (!repoPath) return;
        try {
            const [ws, st] = await Promise.all([
                GitService.GetWorkingStatus(repoPath),
                GitService.ListStashes(repoPath),
            ]);
            setStatus(ws);
            setStashes(st || []);
        } catch (err) {
            showToast(`读取工作区状态失败：${describeError(err)}`, "error");
        }
    }, [repoPath]);

    React.useEffect(() => {
        void loadAll();
    }, [loadAll, refreshTick]);

    const openFileDiff = async (f: WorkingFile) => {
        setSelectedFile(f);
        setDiffLoading(true);
        try {
            const d = await GitService.GetWorkingFileDiff(repoPath, f.path, f.staged);
            setDiff(d || "");
        } catch (err) {
            setDiff("");
            showToast(describeError(err), "error");
        } finally {
            setDiffLoading(false);
        }
    };

    const runStageOp = async (fn: () => Promise<void>) => {
        try {
            await fn();
            await loadAll();
            onRepoChanged();
        } catch (err) {
            showToast(describeError(err), "error");
        }
    };

    const handleDiscard = (f: WorkingFile) => {
        openConfirm(
            "确认丢弃文件改动？",
            `即将丢弃「${f.path}」的所有未暂存改动${f.status === "?" ? "（未跟踪文件将被直接删除）" : ""}，此操作不可撤销。`,
            () => {
                void runStageOp(async () => {
                    await GitService.DiscardFile(repoPath, f.path, f.status === "?");
                    if (selectedFile?.path === f.path) {
                        setSelectedFile(null);
                        setDiff("");
                    }
                    showToast(`已丢弃改动：${f.path}`);
                });
            },
        );
    };

    const handleCommit = async (andPush: boolean) => {
        if (!commitMsg.trim()) {
            showToast("请先输入 Commit 提交说明", "error");
            return;
        }
        if (!status || status.staged.length === 0) {
            showToast("请先将需要提交的文件加入「已暂存」区", "error");
            return;
        }
        setCommitting(true);
        try {
            await GitService.Commit(repoPath, commitMsg.trim());
            setCommitMsg("");
            setSelectedFile(null);
            setDiff("");
            if (andPush) {
                await GitService.Push(repoPath);
                showToast("✔ 提交并推送成功！", "success");
            } else {
                showToast("✔ 本地提交成功！", "success");
            }
            await loadAll();
            onRepoChanged();
        } catch (err) {
            showToast(`操作失败：${describeError(err)}`, "error");
        } finally {
            setCommitting(false);
        }
    };

    const handleAIGenCommit = async () => {
        const model = await pickAIModel({
            title: "确认 AI 生成 Commit 模型",
            subtitle: "将读取当前已暂存（或未暂存）的代码 Diff，自动生成规范的 Conventional Commits 说明",
            confirmLabel: "✨ 生成提交说明",
        });
        if (!model) return;
        setAiRunning(true);
        try {
            const res = await GitService.GenerateCommitMessage(repoPath);
            if (res.text) {
                setCommitMsg(res.text);
                showToast(`✨ 已由 ${model} 生成 Commit Message，可按需微调后提交`, "success");
            }
        } catch (err) {
            const msg = describeError(err);
            if (!msg.toLowerCase().includes("context canceled")) {
                showToast(`AI 生成失败：${msg}`, "error");
            }
        } finally {
            setAiRunning(false);
        }
    };

    const handleStashPush = async () => {
        const note = window.prompt("输入 Stash 暂存备注（可留空）：", "");
        if (note === null) return;
        try {
            await GitService.StashPush(repoPath, note);
            showToast("已将当前改动收入 Stash 暂存箱", "success");
            await loadAll();
            onRepoChanged();
        } catch (err) {
            showToast(describeError(err), "error");
        }
    };

    const staged = status?.staged || [];
    const unstaged = status?.unstaged || [];

    return (
        <div className="flex-1 min-h-0 flex overflow-hidden" data-tour="git-staging">
            {/* Left Staging Column */}
            <div className="w-[360px] min-w-[300px] border-r border-[var(--border)] bg-[var(--bg-surface)] flex flex-col min-h-0">
                {/* Staged Section */}
                <div className="flex-1 min-h-0 flex flex-col border-b border-[var(--border)]">
                    <div className="flex items-center justify-between px-3 py-1.5 bg-[var(--bg-surface-2)] text-[11.5px] font-bold text-[var(--text-secondary)] shrink-0">
                        <span>已暂存 Staged ({staged.length})</span>
                        {staged.length > 0 && (
                            <Button
                                variant="ghost"
                                size="xs"
                                onClick={() => void runStageOp(() => GitService.UnstageFiles(repoPath, []))}
                            >
                                <Minus className="w-3 h-3" />
                                <span>全部取消</span>
                            </Button>
                        )}
                    </div>
                    <div className="flex-1 overflow-y-auto">
                        {staged.length === 0 ? (
                            <div className="p-3 text-[11.5px] text-[var(--text-faint)]">
                                暂无已暂存文件
                            </div>
                        ) : (
                            staged.map((f) => (
                                <div
                                    key={`s-${f.path}`}
                                    onClick={() => void openFileDiff(f)}
                                    className={`group flex items-center gap-2 px-3 py-1.5 text-[11.8px] cursor-pointer hover:bg-[var(--bg-surface-2)] ${
                                        selectedFile?.path === f.path && selectedFile.staged ? "bg-[var(--accent-soft)]" : ""
                                    }`}
                                >
                                    <span className={`git-fstat git-fstat-${f.status}`}>{f.status}</span>
                                    <span className="font-mono truncate flex-1 text-[var(--text)]" title={f.path}>
                                        {f.path}
                                    </span>
                                    <button
                                        type="button"
                                        title="移出暂存区"
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            void runStageOp(() => GitService.UnstageFiles(repoPath, [f.path]));
                                        }}
                                        className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-[var(--bg-elevated)] text-[var(--text-secondary)] cursor-pointer"
                                    >
                                        <Minus className="w-3 h-3" />
                                    </button>
                                </div>
                            ))
                        )}
                    </div>
                </div>

                {/* Unstaged Section */}
                <div className="flex-1 min-h-0 flex flex-col border-b border-[var(--border)]">
                    <div className="flex items-center justify-between px-3 py-1.5 bg-[var(--bg-surface-2)] text-[11.5px] font-bold text-[var(--text-secondary)] shrink-0">
                        <span>未暂存 Unstaged ({unstaged.length})</span>
                        <div className="flex items-center gap-1">
                            {unstaged.length > 0 && (
                                <Button
                                    variant="ghost"
                                    size="xs"
                                    onClick={() => void runStageOp(() => GitService.StageFiles(repoPath, []))}
                                >
                                    <Plus className="w-3 h-3" />
                                    <span>全部暂存</span>
                                </Button>
                            )}
                            <Button
                                variant="ghost"
                                size="xs"
                                onClick={() => setShowStash((v) => !v)}
                                title="查看 Stash 暂存箱"
                            >
                                <Archive className="w-3 h-3" />
                                <span>Stash ({stashes.length})</span>
                            </Button>
                        </div>
                    </div>
                    <div className="flex-1 overflow-y-auto">
                        {unstaged.length === 0 ? (
                            <div className="p-3 text-[11.5px] text-[var(--text-faint)]">
                                工作区很干净 ✔
                            </div>
                        ) : (
                            unstaged.map((f) => (
                                <div
                                    key={`u-${f.path}`}
                                    onClick={() => void openFileDiff(f)}
                                    className={`group flex items-center gap-2 px-3 py-1.5 text-[11.8px] cursor-pointer hover:bg-[var(--bg-surface-2)] ${
                                        selectedFile?.path === f.path && !selectedFile.staged ? "bg-[var(--accent-soft)]" : ""
                                    }`}
                                >
                                    <span className={`git-fstat git-fstat-${f.status}`}>{f.status}</span>
                                    <span className="font-mono truncate flex-1 text-[var(--text)]" title={f.path}>
                                        {f.path}
                                    </span>
                                    <button
                                        type="button"
                                        title="加入暂存区 (+)"
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            void runStageOp(() => GitService.StageFiles(repoPath, [f.path]));
                                        }}
                                        className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-[var(--bg-elevated)] text-emerald-500 cursor-pointer"
                                    >
                                        <Plus className="w-3 h-3" />
                                    </button>
                                    <button
                                        type="button"
                                        title="丢弃改动"
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            handleDiscard(f);
                                        }}
                                        className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-[var(--bg-elevated)] text-red-400 cursor-pointer"
                                    >
                                        <RotateCcw className="w-3 h-3" />
                                    </button>
                                </div>
                            ))
                        )}
                    </div>
                </div>

                {/* Stash Drawer (collapsible) */}
                {showStash && (
                    <div className="border-b border-[var(--border)] bg-[var(--bg-elevated)] p-2.5 max-h-[150px] overflow-y-auto shrink-0">
                        <div className="flex items-center justify-between mb-1.5">
                            <span className="text-[11px] font-bold text-[var(--text-secondary)]">Stash 暂存箱</span>
                            <Button variant="ghost" size="xs" onClick={() => void handleStashPush()}>
                                <span>+ 暂存当前改动</span>
                            </Button>
                        </div>
                        {stashes.length === 0 ? (
                            <div className="text-[11px] text-[var(--text-faint)]">暂无 Stash 记录</div>
                        ) : (
                            stashes.map((s) => (
                                <div key={s.ref} className="flex items-center gap-1.5 py-1 text-[11px] border-t border-[var(--border)]">
                                    <span className="font-mono text-[var(--accent)] shrink-0">{s.ref}</span>
                                    <span className="truncate flex-1 text-[var(--text-secondary)]" title={s.message}>
                                        {s.message}
                                    </span>
                                    <button
                                        type="button"
                                        onClick={() =>
                                            void runStageOp(async () => {
                                                await GitService.StashAction(repoPath, "pop", s.ref);
                                                showToast(`已弹出 ${s.ref}`, "success");
                                            })
                                        }
                                        className="text-emerald-500 hover:underline cursor-pointer shrink-0"
                                    >
                                        Pop
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() =>
                                            void runStageOp(async () => {
                                                await GitService.StashAction(repoPath, "drop", s.ref);
                                                showToast(`已删除 ${s.ref}`);
                                            })
                                        }
                                        className="text-red-400 hover:text-red-500 cursor-pointer shrink-0"
                                        title="删除此 Stash"
                                    >
                                        <Trash2 className="w-3 h-3" />
                                    </button>
                                </div>
                            ))
                        )}
                    </div>
                )}

                {/* Commit Box */}
                <div className="p-3 flex flex-col gap-2 shrink-0 bg-[var(--bg-elevated)]">
                    <div className="flex items-center justify-between">
                        <span className="text-[11.5px] font-bold text-[var(--text-secondary)]">提交说明</span>
                        {aiRunning ? (
                            <Button
                                variant="danger"
                                size="xs"
                                onClick={() => {
                                    void GitService.CancelAI().catch(() => {});
                                    setAiRunning(false);
                                    showToast("已停止 AI 生成");
                                }}
                            >
                                <Square className="w-3 h-3 fill-current" />
                                <span>停止生成</span>
                            </Button>
                        ) : (
                            <Button variant="ghost" size="xs" onClick={() => void handleAIGenCommit()}>
                                <Sparkles className="w-3.5 h-3.5 text-violet-400" />
                                <span>AI 生成 Commit</span>
                            </Button>
                        )}
                    </div>
                    <textarea
                        value={commitMsg}
                        onChange={(e) => setCommitMsg(e.target.value)}
                        rows={3}
                        placeholder="输入提交信息，例如 feat: 支持子仓库指针一键同步…"
                        className="w-full p-2 rounded-lg text-[12px] bg-[var(--bg-surface-2)] border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--accent)] resize-none select-text"
                    />
                    <div className="flex items-center gap-1.5">
                        <Button
                            variant="secondary"
                            size="xs"
                            disabled={committing || staged.length === 0}
                            onClick={() => void handleCommit(false)}
                            className="flex-1"
                        >
                            <Check className="w-3.5 h-3.5" />
                            <span>提交 ({staged.length})</span>
                        </Button>
                        <Button
                            variant="primary"
                            size="xs"
                            disabled={committing || staged.length === 0}
                            onClick={() => void handleCommit(true)}
                            className="flex-1"
                        >
                            <Send className="w-3.5 h-3.5" />
                            <span>提交并推送</span>
                        </Button>
                    </div>
                </div>
            </div>

            {/* Right Live Diff */}
            <DiffViewer
                diff={diff}
                loading={diffLoading}
                title={selectedFile ? `${selectedFile.staged ? "[已暂存] " : "[未暂存] "}${selectedFile.path}` : undefined}
                emptyText="点击左侧任意已暂存或未暂存文件，实时预览代码改动 Diff"
            />
        </div>
    );
}

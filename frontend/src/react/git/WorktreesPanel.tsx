import * as React from "react";
import {
    GitBranch,
    Copy,
    FolderOpen,
    Info,
    Lock,
    Plus,
    RefreshCw,
    Trash2,
    Unlock,
} from "lucide-react";
import { GitService, SettingsService } from "../../../bindings/omnibench/services";
import type { WorktreeInfo } from "../../../bindings/omnibench/internal/gitops/models";
import { copyText, describeError } from "../../utils";
import { openConfirm, showToast } from "../../ui/toast-confirm";
import { Button } from "../../components/ui/Button";

export interface WorktreesPanelProps {
    repoPath: string;
    refreshTick: number;
    onRepoChanged: () => void;
}

/**
 * Worktree 管理：一个仓库同时检出多个分支到不同目录，适合并行开发与测试。
 * 支持创建、锁定、解锁、删除，以及查看主工作区与关联工作树。
 */
export function WorktreesPanel({
    repoPath,
    refreshTick,
    onRepoChanged,
}: WorktreesPanelProps) {
    const [worktrees, setWorktrees] = React.useState<WorktreeInfo[]>([]);
    const [loading, setLoading] = React.useState(false);
    const [busy, setBusy] = React.useState(false);

    // Add-worktree form
    const [wtPath, setWtPath] = React.useState("");
    const [newBranch, setNewBranch] = React.useState("");
    const [startPoint, setStartPoint] = React.useState("");

    const loadWorktrees = React.useCallback(async () => {
        if (!repoPath) return;
        setLoading(true);
        try {
            const list = await GitService.ListWorktrees(repoPath);
            setWorktrees(list || []);
        } catch (err) {
            setWorktrees([]);
            showToast(`加载 Worktree 列表失败：${describeError(err)}`, "error");
        } finally {
            setLoading(false);
        }
    }, [repoPath]);

    React.useEffect(() => {
        void loadWorktrees();
    }, [loadWorktrees, refreshTick]);

    const handleAdd = async () => {
        const path = wtPath.trim();
        if (!path) {
            showToast("请先填写 Worktree 目标目录路径");
            return;
        }
        setBusy(true);
        try {
            await GitService.AddWorktree(repoPath, path, newBranch.trim(), startPoint.trim());
            showToast(
                newBranch.trim()
                    ? `已创建 Worktree 并切到新分支 ${newBranch.trim()}`
                    : `已创建 Worktree：${path}`,
                "success",
            );
            setWtPath("");
            setNewBranch("");
            setStartPoint("");
            await loadWorktrees();
            onRepoChanged();
        } catch (err) {
            showToast(`创建 Worktree 失败：${describeError(err)}`, "error");
        } finally {
            setBusy(false);
        }
    };

    const handleRemove = (wt: WorktreeInfo) => {
        openConfirm(
            `删除 Worktree「${wt.path}」？`,
            wt.isLocked
                ? `该工作树已被锁定（${wt.reason || "无理由"}), 强制删除可能丢失未提交改动。`
                : "删除后该工作树及其内的改动将被清理，请确认已提交或不再需要。",
            () => {
                setBusy(true);
                // Remove refuses on dirty trees unless forced; offer force via confirm body above is
                // informational — here we try normal remove first, then fall back to force once.
                void GitService.RemoveWorktree(repoPath, wt.path, false)
                    .then(() => {
                        showToast(`已删除 Worktree：${wt.path}`, "success");
                        return loadWorktrees();
                    })
                    .catch(async (err) => {
                        const msg = describeError(err);
                        openConfirm(
                            "需要强制删除吗？",
                            `普通删除失败：${msg}\n\n点击确认可强制删除（会丢弃该工作树的未提交改动）。`,
                            () => {
                                void GitService.RemoveWorktree(repoPath, wt.path, true)
                                    .then(() => {
                                        showToast(`已强制删除 Worktree：${wt.path}`, "success");
                                        return loadWorktrees();
                                    })
                                    .catch((e2) =>
                                        showToast(`强制删除失败：${describeError(e2)}`, "error"),
                                    )
                                    .finally(() => setBusy(false));
                            },
                        );
                    })
                    .finally(() => setBusy(false));
            },
        );
    };

    const handleLock = async (wt: WorktreeInfo) => {
        const reason = window.prompt("输入锁定理由（可留空）：", "");
        if (reason === null) return;
        setBusy(true);
        try {
            await GitService.LockWorktree(repoPath, wt.path, reason);
            showToast(`已锁定 Worktree：${wt.path}`, "success");
            await loadWorktrees();
        } catch (err) {
            showToast(`锁定失败：${describeError(err)}`, "error");
        } finally {
            setBusy(false);
        }
    };

    const handleUnlock = async (wt: WorktreeInfo) => {
        setBusy(true);
        try {
            await GitService.UnlockWorktree(repoPath, wt.path);
            showToast(`已解锁 Worktree：${wt.path}`, "success");
            await loadWorktrees();
        } catch (err) {
            showToast(`解锁失败：${describeError(err)}`, "error");
        } finally {
            setBusy(false);
        }
    };

    const handleOpenFolder = (p: string) => {
        void SettingsService.OpenFolder(p).catch((e) => showToast(describeError(e), "error"));
    };

    const handleCopy = (p: string) => {
        if (copyText(p)) showToast("Worktree 路径已复制", "success");
    };

    const mainTree = worktrees.find((w) => w.isMain);
    const linked = worktrees.filter((w) => !w.isMain);

    return (
        <div className="git-worktrees-panel" data-tour="git-worktrees">
            <div className="git-panel-head">
                <div className="flex items-center gap-1.5 min-w-0">
                    <GitBranch className="w-3.5 h-3.5 text-purple-400 shrink-0" />
                    <span className="text-[12px] font-extrabold text-[var(--text)] truncate">
                        Worktree 多工作树 ({linked.length} 个关联)
                    </span>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                    <Button
                        variant="ghost"
                        size="xs"
                        disabled={loading}
                        onClick={() => void loadWorktrees()}
                        title="刷新 Worktree 列表"
                    >
                        <RefreshCw className={`w-3.5 h-3.5${loading ? " animate-spin" : ""}`} />
                    </Button>
                </div>
            </div>

            {/* Main working tree */}
            {mainTree && (
                <div className="git-wt-main-row px-3 py-2 border-b border-[var(--border)] shrink-0">
                    <span className="git-wt-label">主工作区</span>
                    <span className="font-mono text-[11px] text-[var(--text-secondary)] truncate flex-1">
                        {mainTree.path}
                    </span>
                    <span className="font-mono text-[10.5px] text-[var(--text-faint)]">
                        {mainTree.branch || "detached"}
                    </span>
                    <div className="flex items-center gap-1">
                        {mainTree.isLocked && <span className="git-wt-badge locked">已锁定</span>}
                        <button
                            type="button"
                            title="在资源管理器中打开"
                            onClick={() => handleOpenFolder(mainTree.path)}
                            className="p-1 rounded text-[var(--text-faint)] hover:text-[var(--text)] cursor-pointer"
                        >
                            <FolderOpen className="w-3 h-3" />
                        </button>
                    </div>
                </div>
            )}

            {/* Add form */}
            <div className="px-3 py-2.5 border-b border-[var(--border)] flex flex-col gap-2 shrink-0">
                <div className="flex items-center gap-1.5">
                    <input
                        type="text"
                        value={wtPath}
                        onChange={(e) => setWtPath(e.target.value)}
                        placeholder="Worktree 目标目录，如 ../myrepo-feature"
                        className="flex-1 min-w-0 px-2.5 py-1.5 text-[12px] rounded-lg bg-[var(--bg-surface-2)] border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--accent)]"
                    />
                    <Button variant="secondary" size="xs" onClick={async () => {
                        const picked = await SettingsService.PickDirectory("选择 Worktree 目标目录", "");
                        if (!picked) return;
                        setWtPath(picked);
                    }}>
                        <FolderOpen className="w-3.5 h-3.5" />
                        <span>浏览</span>
                    </Button>
                    <Button variant="primary" size="xs" disabled={busy || !wtPath.trim()} onClick={() => void handleAdd()}>
                        <Plus className="w-3.5 h-3.5" />
                        <span>创建</span>
                    </Button>
                </div>
                <div className="flex items-center gap-1.5">
                    <input
                        type="text"
                        value={newBranch}
                        onChange={(e) => setNewBranch(e.target.value)}
                        placeholder="新分支名（留空则不新建分支）"
                        className="flex-1 min-w-0 px-2.5 py-1.5 text-[11.5px] font-mono rounded-lg bg-[var(--bg-surface-2)] border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--accent)]"
                    />
                </div>
                <input
                    type="text"
                    value={startPoint}
                    onChange={(e) => setStartPoint(e.target.value)}
                    placeholder="起点（留空=当前 HEAD，可填分支 / Tag / Hash）"
                    className="w-full px-2.5 py-1.5 text-[11.5px] font-mono rounded-lg bg-[var(--bg-surface-2)] border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--accent)]"
                />
                <div className="git-guidance">
                    <Info className="w-3.5 h-3.5 text-[var(--accent)] shrink-0 mt-0.5" />
                    <span>
                        Worktree 让你在<b>同一个仓库</b>里同时检出多个分支到不同文件夹，不必来回切分支也不会污染主工作区。
                        填写「新分支名」会在创建 Worktree 的同时检出该分支；「起点」可指定一个分支、Tag 或 Commit Hash 作为新工作树的基点。
                    </span>
                </div>
            </div>

            {/* Linked worktree list */}
            <div className="git-wt-list">
                {loading && worktrees.length === 0 ? (
                    <div className="p-6 text-center text-[11.8px] text-[var(--text-faint)]">
                        正在加载 Worktree…
                    </div>
                ) : linked.length === 0 ? (
                    <div className="p-6 text-center text-[11.8px] text-[var(--text-faint)] leading-relaxed">
                        暂无关联工作树。在上方创建第一个 Worktree，即可并行开发多个分支。
                    </div>
                ) : (
                    linked.map((wt) => (
                        <div key={wt.path} className="git-wt-row group">
                            <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5 min-w-0">
                                    <span
                                        className={`font-mono text-[11.5px] font-bold truncate ${wt.isLocked ? "text-amber-400" : "text-[var(--text)]"}`}
                                    >
                                        {wt.path}
                                    </span>
                                    {wt.isLocked && <span className="git-wt-badge locked">已锁定</span>}
                                    {wt.isBare && <span className="git-wt-badge">裸仓</span>}
                                </div>
                                <div className="flex items-center gap-2 text-[10.5px] text-[var(--text-secondary)] flex-wrap min-w-0">
                                    <span>{wt.branch || "detached"}</span>
                                    <span className="font-mono">{wt.head?.slice(0, 7)}</span>
                                </div>
                                {wt.isLocked && wt.reason && (
                                    <div className="text-[10px] text-[var(--text-faint)] mt-0.5">锁定理由：{wt.reason}</div>
                                )}
                            </div>
                            <div className="flex items-center gap-0.5 shrink-0">
                                <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => handleCopy(wt.path)}
                                    title="复制路径"
                                    className="p-1 rounded text-[var(--text-faint)] hover:text-[var(--text)] cursor-pointer disabled:opacity-40"
                                >
                                    <Copy className="w-3 h-3" />
                                </button>
                                <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => void handleOpenFolder(wt.path)}
                                    title="在资源管理器中打开"
                                    className="p-1 rounded text-[var(--text-faint)] hover:text-[var(--text)] cursor-pointer disabled:opacity-40"
                                >
                                    <FolderOpen className="w-3 h-3" />
                                </button>
                                {!wt.isLocked ? (
                                    <button
                                        type="button"
                                        disabled={busy}
                                        onClick={() => void handleLock(wt)}
                                        title="锁定，防止误删"
                                        className="p-1 rounded text-[var(--text-faint)] hover:text-amber-400 cursor-pointer disabled:opacity-40"
                                    >
                                        <Lock className="w-3 h-3" />
                                    </button>
                                ) : (
                                    <button
                                        type="button"
                                        disabled={busy}
                                        onClick={() => void handleUnlock(wt)}
                                        title="解锁"
                                        className="p-1 rounded text-[var(--text-faint)] hover:text-emerald-400 cursor-pointer disabled:opacity-40"
                                    >
                                        <Unlock className="w-3 h-3" />
                                    </button>
                                )}
                                <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => void handleRemove(wt)}
                                    title="删除此 Worktree"
                                    className="p-1 rounded text-[var(--text-faint)] hover:text-red-400 cursor-pointer disabled:opacity-40"
                                >
                                    <Trash2 className="w-3 h-3" />
                                </button>
                            </div>
                        </div>
                    ))
                )}
            </div>
        </div>
    );
}

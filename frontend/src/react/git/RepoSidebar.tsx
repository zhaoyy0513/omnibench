import * as React from "react";
import {
    ChevronDown,
    ChevronRight,
    Clock,
    Copy,
    DownloadCloud,
    FolderGit2,
    FolderOpen,
    FolderPlus,
    GitBranch,
    GitFork,
    LayoutGrid,
    Pin,
    RefreshCw,
    Search,
    Terminal,
    Trash2,
    Upload,
    X,
} from "lucide-react";
import type { RepoNode, RepoSource, WorkspaceSnapshot } from "../../../bindings/omnibench/internal/gitops/models";
import { Button } from "../../components/ui/Button";

export interface GitHistoryItem {
    path: string;
    name: string;
    branch: string;
    kind: string;
    sourceName: string;
    visitedAt: number;
}

export interface RepoSidebarProps {
    snapshot: WorkspaceSnapshot | null;
    loading: boolean;
    selectedRepoPath: string | null; // null means Overview Board
    history: GitHistoryItem[];
    onSelectOverview: () => void;
    onSelectRepo: (repo: RepoNode) => void;
    onSelectHistoryPath: (path: string) => void;
    onRemoveHistoryPath: (path: string) => void;
    onClearHistory: () => void;
    onRefresh: () => void;
    onAddWorkspace: () => void;
    onAddSingleRepo: () => void;
    onCloneRepo: () => void;
    onImportFromDeploy: () => void;
    onQuickSwitchBranch: (repo: RepoNode) => void;
    onRefreshSingleRepo: (repoPath: string) => void;
    onTogglePin: (repoPath: string) => void;
    onOpenFolder: (repoPath: string) => void;
    onOpenTerminal: (repoPath: string) => void;
    onCopyPath: (repoPath: string) => void;
    onRemoveSource: (source: RepoSource) => void;
}

function kindBadge(node: RepoNode): React.ReactNode {
    switch (node.kind) {
        case "parent": {
            const totalKids = (node.submoduleCount || 0) + (node.nestedCount || 0);
            return (
                <span className="git-kind-badge git-kind-parent" title="父仓库（自动识别到子仓库）">
                    父{totalKids > 0 ? `·${totalKids}子` : ""}
                </span>
            );
        }
        case "submodule":
            return (
                <span className="git-kind-badge git-kind-submodule" title="Git Submodule 子仓库">
                    SUB
                </span>
            );
        case "nested":
            return (
                <span className="git-kind-badge git-kind-nested" title="嵌套独立 Git 子仓库">
                    嵌套
                </span>
            );
        case "worktree":
            return (
                <span className="git-kind-badge git-kind-worktree" title="Git Worktree 分支工作目录">
                    WT
                </span>
            );
        default:
            return null;
    }
}

export function RepoSidebar({
    snapshot,
    loading,
    selectedRepoPath,
    history,
    onSelectOverview,
    onSelectRepo,
    onSelectHistoryPath,
    onRemoveHistoryPath,
    onClearHistory,
    onRefresh,
    onAddWorkspace,
    onAddSingleRepo,
    onCloneRepo,
    onImportFromDeploy,
    onQuickSwitchBranch,
    onRefreshSingleRepo,
    onTogglePin,
    onOpenFolder,
    onOpenTerminal,
    onCopyPath,
    onRemoveSource,
}: RepoSidebarProps) {
    const [query, setQuery] = React.useState("");
    const [sideTab, setSideTab] = React.useState<"repos" | "history">("repos");
    const [collapsed, setCollapsed] = React.useState<Record<string, boolean>>({});
    const [ctxMenu, setCtxMenu] = React.useState<{ x: number; y: number; repo: RepoNode } | null>(null);

    React.useEffect(() => {
        if (!ctxMenu) return;
        const close = () => setCtxMenu(null);
        window.addEventListener("click", close);
        window.addEventListener("contextmenu", close);
        return () => {
            window.removeEventListener("click", close);
            window.removeEventListener("contextmenu", close);
        };
    }, [ctxMenu]);

    const toggleCollapse = (id: string, e: React.MouseEvent) => {
        e.stopPropagation();
        setCollapsed((prev) => ({ ...prev, [id]: !prev[id] }));
    };

    const q = query.trim().toLowerCase();

    const matchesTree = React.useCallback(
        (node: RepoNode): boolean => {
            if (!q) return true;
            if (
                node.name.toLowerCase().includes(q) ||
                (node.branch || "").toLowerCase().includes(q) ||
                (node.group || "").toLowerCase().includes(q) ||
                (node.sourceName || "").toLowerCase().includes(q)
            ) {
                return true;
            }
            return (node.children || []).some((ch) => ch && matchesTree(ch));
        },
        [q],
    );

    const renderRepoRow = (node: RepoNode, depth = 0, keyPrefix = "tree") => {
        if (!matchesTree(node)) return null;
        const kids = (node.children || []).filter((c): c is RepoNode => Boolean(c));
        const hasKids = kids.length > 0;
        const isCollapsed = Boolean(collapsed[node.id]) && !q;
        const isActive = selectedRepoPath === node.path;

        return (
            <React.Fragment key={`${keyPrefix}-${node.id}`}>
                <div
                    className={`git-repo-row${isActive ? " active" : ""}`}
                    style={{ paddingLeft: `${8 + depth * 14}px` }}
                    onClick={() => onSelectRepo(node)}
                    onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setCtxMenu({
                            x: Math.min(e.clientX, window.innerWidth - 200),
                            y: Math.min(e.clientY, window.innerHeight - 210),
                            repo: node,
                        });
                    }}
                    title={`${node.path}\n右键可置顶、打开终端或资源管理器`}
                >
                    {hasKids ? (
                        <button
                            type="button"
                            onClick={(e) => toggleCollapse(node.id, e)}
                            className="w-4 h-4 flex items-center justify-center text-[var(--text-faint)] hover:text-[var(--text)] shrink-0 cursor-pointer"
                        >
                            {isCollapsed ? <ChevronRight className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                        </button>
                    ) : (
                        <span className="w-4 h-4 flex items-center justify-center text-[var(--text-faint)] shrink-0">
                            {node.kind === "submodule" ? (
                                <GitFork className="w-3 h-3 text-purple-400" />
                            ) : (
                                <FolderGit2 className="w-3.5 h-3.5" />
                            )}
                        </span>
                    )}

                    <div className="git-repo-main">
                        <div className="git-repo-name-row">
                            <span className="git-repo-name">{node.name}</span>
                            {kindBadge(node)}
                            {node.pinned && keyPrefix !== "pin" && (
                                <Pin className="w-2.5 h-2.5 text-amber-400 shrink-0 fill-amber-400" />
                            )}
                        </div>
                        <div className="git-repo-meta-row">
                            <span className="git-branch-pill">
                                <GitBranch className="w-2.5 h-2.5 shrink-0" />
                                <span className="truncate">{node.branch || "—"}</span>
                            </span>
                            {node.dirtyCount > 0 && (
                                <span className="git-stat-dot git-stat-dirty" title={`${node.dirtyCount} 个未提交改动`}>
                                    ●{node.dirtyCount}
                                </span>
                            )}
                            {node.ahead > 0 && (
                                <span className="git-stat-dot git-stat-ahead" title={`领先远端 ${node.ahead} 个提交`}>
                                    ↑{node.ahead}
                                </span>
                            )}
                            {node.behind > 0 && (
                                <span className="git-stat-dot git-stat-behind" title={`落后远端 ${node.behind} 个提交`}>
                                    ↓{node.behind}
                                </span>
                            )}
                            {node.submoduleDrift > 0 && (
                                <span className="git-stat-dot git-stat-drift" title={`${node.submoduleDrift} 个子仓指针偏移或未初始化`}>
                                    ⚠{node.submoduleDrift}子
                                </span>
                            )}
                            {node.kind === "submodule" && node.submoduleStatus === "drifted" && (
                                <span className="git-stat-dot git-stat-drift" title="当前子仓 Commit 与父仓锁定指针不一致">
                                    ⚠偏移
                                </span>
                            )}
                            {node.kind === "submodule" && node.submoduleStatus === "uninitialized" && (
                                <span className="git-stat-dot git-stat-dirty" title="子仓尚未初始化">
                                    未初始化
                                </span>
                            )}
                        </div>
                    </div>
                </div>
                {hasKids && !isCollapsed && kids.map((child) => renderRepoRow(child, depth + 1, keyPrefix))}
            </React.Fragment>
        );
    };

    const pinnedList = (snapshot?.pinned || []).filter((n): n is RepoNode => Boolean(n));
    const roots = (snapshot?.roots || []).filter((n): n is RepoNode => Boolean(n));
    const sources = snapshot?.sources || [];

    // Group roots by sourceId so users can manage/remove sources cleanly
    const rootsBySource = React.useMemo(() => {
        const m = new Map<string, RepoNode[]>();
        for (const r of roots) {
            const arr = m.get(r.sourceId) || [];
            arr.push(r);
            m.set(r.sourceId, arr);
        }
        return m;
    }, [roots]);

    return (
        <aside className="git-sidebar" data-tour="git-sidebar">
            <div className="git-sidebar-head">
                <div className="flex items-center gap-1 flex-wrap" data-tour="git-sidebar-actions">
                    <Button
                        variant="primary"
                        size="xs"
                        disabled={loading}
                        onClick={onCloneRepo}
                        title="从远程 Git URL（HTTPS / SSH）克隆仓库到本地并管理"
                    >
                        <DownloadCloud className="w-3.5 h-3.5" />
                        <span>克隆</span>
                    </Button>
                    <Button
                        variant="secondary"
                        size="xs"
                        disabled={loading}
                        onClick={onAddWorkspace}
                        title="添加本地工作区根目录，自动扫描所有父/子仓库与 Worktree"
                    >
                        {loading ? (
                            <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                            <FolderPlus className="w-3.5 h-3.5" />
                        )}
                        <span>{loading ? "扫描中…" : "扫描目录"}</span>
                    </Button>
                    <Button
                        variant="ghost"
                        size="xs"
                        disabled={loading}
                        onClick={onAddSingleRepo}
                        title="添加本地单个项目文件夹"
                    >
                        <span>+ 单仓</span>
                    </Button>
                    <Button
                        variant="ghost"
                        size="xs"
                        disabled={loading}
                        onClick={onImportFromDeploy}
                        title="从 Deploy 流水线一键导入已有项目目录"
                    >
                        <Upload className="w-3.5 h-3.5" />
                    </Button>
                    <Button
                        variant="ghost"
                        size="xs"
                        onClick={onRefresh}
                        disabled={loading}
                        title="手动全量重新扫描所有仓库的最新 Git 状态"
                        className="ml-auto"
                    >
                        <RefreshCw className={`w-3.5 h-3.5${loading ? " animate-spin" : ""}`} />
                    </Button>
                </div>

                <div className="relative flex items-center">
                    <Search className="w-3.5 h-3.5 text-[var(--text-faint)] absolute left-2.5 pointer-events-none" />
                    <input
                        type="search"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder="筛选仓库、分支或分组…"
                        className="w-full pl-8 pr-2.5 py-1.5 text-[12px] rounded-lg bg-[var(--bg-surface-2)] border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--accent)]"
                    />
                </div>

                <button
                    type="button"
                    onClick={onSelectOverview}
                    className={`git-repo-row${selectedRepoPath === null ? " active" : ""}`}
                >
                    <LayoutGrid className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                    <span className="text-[12.5px] font-bold text-[var(--text)]">多仓总览看板</span>
                    <span className="ml-auto text-[11px] font-mono text-[var(--text-faint)]">
                        {snapshot?.allRepos?.length || 0}
                    </span>
                </button>

                {/* Repos Tree / Visit History Switcher */}
                <div className="grid grid-cols-2 gap-1 p-0.5 rounded-lg bg-[var(--bg-surface-2)] border border-[var(--border)]" data-tour="git-sidebar-tabs">
                    <button
                        type="button"
                        onClick={() => setSideTab("repos")}
                        className={`flex items-center justify-center gap-1 py-1 rounded-md text-[11.5px] font-bold transition-colors cursor-pointer ${
                            sideTab === "repos"
                                ? "bg-[var(--bg-elevated)] text-[var(--accent)] shadow-xs"
                                : "text-[var(--text-muted)] hover:text-[var(--text)]"
                        }`}
                    >
                        <FolderGit2 className="w-3 h-3" />
                        <span>仓库 ({snapshot?.allRepos?.length || 0})</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => setSideTab("history")}
                        className={`flex items-center justify-center gap-1 py-1 rounded-md text-[11.5px] font-bold transition-colors cursor-pointer ${
                            sideTab === "history"
                                ? "bg-[var(--bg-elevated)] text-[var(--accent)] shadow-xs"
                                : "text-[var(--text-muted)] hover:text-[var(--text)]"
                        }`}
                    >
                        <Clock className="w-3 h-3" />
                        <span>历史 ({history.length})</span>
                    </button>
                </div>
            </div>

            <div className="git-sidebar-tree">
                {sideTab === "history" ? (
                    <div className="flex flex-col gap-1">
                        <div className="git-tree-section-head">
                            <span>🕒 最近查看的仓库</span>
                            {history.length > 0 && (
                                <button
                                    type="button"
                                    onClick={onClearHistory}
                                    className="text-[10.5px] text-[var(--text-faint)] hover:text-red-400 cursor-pointer"
                                >
                                    清空
                                </button>
                            )}
                        </div>
                        {history.length === 0 ? (
                            <div className="px-3 py-8 text-center text-[11.8px] text-[var(--text-faint)] leading-relaxed">
                                暂无访问历史。
                                <br />
                                点击任意仓库后会自动记录在这里，方便在多个父/子仓库间一键来回切换！
                            </div>
                        ) : (
                            history
                                .filter((h) => !q || h.name.toLowerCase().includes(q) || h.branch.toLowerCase().includes(q))
                                .map((h) => {
                                    const liveRepo = (snapshot?.allRepos || []).find((r) => r && r.path === h.path);
                                    const isActive = selectedRepoPath === h.path;
                                    const timeLabel = new Date(h.visitedAt).toLocaleTimeString([], {
                                        hour: "2-digit",
                                        minute: "2-digit",
                                    });
                                    return (
                                        <div
                                            key={h.path}
                                            onClick={() => onSelectHistoryPath(h.path)}
                                            className={`group git-repo-row${isActive ? " active" : ""}`}
                                            title={h.path}
                                        >
                                            <Clock className="w-3.5 h-3.5 text-[var(--text-faint)] shrink-0" />
                                            <div className="git-repo-main">
                                                <div className="git-repo-name-row">
                                                    <span className="git-repo-name">{liveRepo?.name || h.name}</span>
                                                    {liveRepo && kindBadge(liveRepo)}
                                                </div>
                                                <div className="git-repo-meta-row">
                                                    <span className="git-branch-pill">
                                                        <GitBranch className="w-2.5 h-2.5 shrink-0" />
                                                        <span className="truncate">{liveRepo?.branch || h.branch || "—"}</span>
                                                    </span>
                                                    <span className="ml-auto text-[10px] opacity-75">{timeLabel}</span>
                                                </div>
                                            </div>
                                            <button
                                                type="button"
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    onRemoveHistoryPath(h.path);
                                                }}
                                                title="从历史移除"
                                                className="opacity-0 group-hover:opacity-100 p-0.5 rounded text-[var(--text-faint)] hover:text-red-400 cursor-pointer shrink-0"
                                            >
                                                <X className="w-3 h-3" />
                                            </button>
                                        </div>
                                    );
                                })
                        )}
                    </div>
                ) : (
                    <>
                        {pinnedList.length > 0 && (
                            <div>
                                <div className="git-tree-section-head">
                                    <span>★ 置顶仓库 (Pinned)</span>
                                    <span>{pinnedList.length}</span>
                                </div>
                                <div className="flex flex-col gap-0.5 mt-1">
                                    {pinnedList.map((repo) => renderRepoRow(repo, 0, "pin"))}
                                </div>
                            </div>
                        )}

                        {sources.length === 0 ? (
                            <div className="px-3 py-8 text-center text-[12px] text-[var(--text-faint)] leading-relaxed">
                                尚未添加任何项目工作区。
                                <br />
                                点击上方「克隆」拉取远程仓库，或「扫描目录」选择本机文件夹，自动识别父仓、Submodule 子仓、嵌套子仓与 Worktree！
                            </div>
                        ) : (
                            sources.map((src) => {
                                const list = rootsBySource.get(src.id) || [];
                                return (
                                    <div key={src.id}>
                                        <div className="git-tree-section-head group">
                                            <span className="truncate" title={src.path}>
                                                📁 {src.name}
                                                {src.group ? ` · ${src.group}` : ""}
                                            </span>
                                            <div className="flex items-center gap-1 shrink-0">
                                                <span>{list.length}</span>
                                                <button
                                                    type="button"
                                                    onClick={() => onRemoveSource(src)}
                                                    title="从总控台移除此工作区（不会删除磁盘文件）"
                                                    className="opacity-0 group-hover:opacity-100 text-[var(--text-faint)] hover:text-red-400 cursor-pointer transition-opacity"
                                                >
                                                    <Trash2 className="w-3 h-3" />
                                                </button>
                                            </div>
                                        </div>
                                        <div className="flex flex-col gap-0.5 mt-1">
                                            {list.length === 0 ? (
                                                <div className="px-3 py-1.5 text-[11px] text-[var(--text-faint)]">
                                                    未在此目录发现 .git 仓库
                                                </div>
                                            ) : (
                                                list.map((repo) => renderRepoRow(repo, 0, src.id))
                                            )}
                                        </div>
                                    </div>
                                );
                            })
                        )}
                    </>
                )}
            </div>

            {ctxMenu && (
                <div
                    className="md-ctx-menu"
                    style={{ position: "fixed", left: ctxMenu.x, top: ctxMenu.y, zIndex: 250, minWidth: 176 }}
                    onClick={(e) => e.stopPropagation()}
                >
                    <div className="md-ctx-label">{ctxMenu.repo.name}</div>
                    <button
                        type="button"
                        className="md-ctx-item"
                        onClick={() => {
                            onQuickSwitchBranch(ctxMenu.repo);
                            setCtxMenu(null);
                        }}
                    >
                        <GitBranch className="w-3.5 h-3.5 text-[var(--accent)]" />
                        <span>快速切分支… (Ctrl+B)</span>
                    </button>
                    <button
                        type="button"
                        className="md-ctx-item"
                        onClick={() => {
                            onRefreshSingleRepo(ctxMenu.repo.path);
                            setCtxMenu(null);
                        }}
                    >
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>仅刷新此仓状态</span>
                    </button>
                    <button
                        type="button"
                        className="md-ctx-item"
                        onClick={() => {
                            onTogglePin(ctxMenu.repo.path);
                            setCtxMenu(null);
                        }}
                    >
                        <Pin className="w-3.5 h-3.5" />
                        <span>{ctxMenu.repo.pinned ? "取消置顶 (Unpin)" : "置顶到顶部 (Pin)"}</span>
                    </button>
                    <button
                        type="button"
                        className="md-ctx-item"
                        onClick={() => {
                            onOpenFolder(ctxMenu.repo.path);
                            setCtxMenu(null);
                        }}
                    >
                        <FolderOpen className="w-3.5 h-3.5" />
                        <span>在资源管理器打开</span>
                    </button>
                    <button
                        type="button"
                        className="md-ctx-item"
                        onClick={() => {
                            onOpenTerminal(ctxMenu.repo.path);
                            setCtxMenu(null);
                        }}
                    >
                        <Terminal className="w-3.5 h-3.5" />
                        <span>在终端中打开</span>
                    </button>
                    <button
                        type="button"
                        className="md-ctx-item"
                        onClick={() => {
                            onCopyPath(ctxMenu.repo.path);
                            setCtxMenu(null);
                        }}
                    >
                        <Copy className="w-3.5 h-3.5" />
                        <span>复制本地路径</span>
                    </button>
                </div>
            )}
        </aside>
    );
}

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
    Plus,
    RefreshCw,
    Search,
    Terminal,
    Trash2,
    Upload,
    X,
} from "lucide-react";
import type { RepoNode, RepoSource, WorkspaceSnapshot } from "../../../bindings/omnibench/internal/gitops/models";
import { RepoKindBadge } from "./RepoKindBadge";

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
    const [expanded, setExpanded] = React.useState<Record<string, boolean>>({});
    const [ctxMenu, setCtxMenu] = React.useState<{
        x: number;
        y: number;
        repo: RepoNode;
        source?: RepoSource;
    } | null>(null);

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

    const toggleExpand = (id: string, e: React.MouseEvent) => {
        e.stopPropagation();
        setExpanded((prev) => ({ ...prev, [id]: !prev[id] }));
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

    const renderRepoRow = (
        node: RepoNode,
        depth = 0,
        keyPrefix = "tree",
        removeSource?: RepoSource,
    ) => {
        if (!matchesTree(node)) return null;
        const kids = (node.children || []).filter((c): c is RepoNode => Boolean(c));
        const hasKids = kids.length > 0;
        const isExpanded = Boolean(expanded[node.id]) || Boolean(q);
        const isActive = selectedRepoPath === node.path;

        return (
            <React.Fragment key={`${keyPrefix}-${node.id}`}>
                <div
                    className={`group git-repo-row${isActive ? " active" : ""}`}
                    style={{ paddingLeft: `${8 + depth * 14}px` }}
                    onClick={() => onSelectRepo(node)}
                    onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setCtxMenu({
                            x: Math.min(e.clientX, window.innerWidth - 200),
                            y: Math.min(e.clientY, window.innerHeight - 230),
                            repo: node,
                            source: removeSource,
                        });
                    }}
                    title={`${node.path}\n右键可置顶、打开终端或资源管理器`}
                >
                    {hasKids ? (
                        <button
                            type="button"
                            onClick={(e) => toggleExpand(node.id, e)}
                            aria-label={isExpanded ? "折叠子模块" : "展开子模块"}
                            className="w-4 h-4 flex items-center justify-center text-[var(--text-faint)] hover:text-[var(--text)] shrink-0 cursor-pointer"
                        >
                            {isExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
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
                            <RepoKindBadge repo={node} />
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
                            {node.submoduleCount > 0 && node.submoduleDrift > 0 && (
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

                    {removeSource && (
                        <button
                            type="button"
                            onClick={(e) => {
                                e.stopPropagation();
                                onRemoveSource(removeSource);
                            }}
                            title="从总控台移除此项目（不会删除磁盘文件）"
                            className="opacity-0 group-hover:opacity-100 p-1 rounded-md text-[var(--text-faint)] hover:text-red-400 hover:bg-[var(--bg-hover)] cursor-pointer transition-opacity shrink-0"
                        >
                            <Trash2 className="w-3 h-3" />
                        </button>
                    )}
                </div>
                {hasKids && isExpanded && kids.map((child) => renderRepoRow(child, depth + 1, keyPrefix))}
            </React.Fragment>
        );
    };

    const pinnedList = (snapshot?.pinned || []).filter((n): n is RepoNode => Boolean(n));
    const roots = (snapshot?.roots || []).filter((n): n is RepoNode => Boolean(n));
    const sources = snapshot?.sources || [];
    const totalRepoCount = snapshot?.allRepos?.length || 0;
    const countTooltip =
        totalRepoCount > roots.length
            ? `${roots.length} 个顶级项目，共 ${totalRepoCount} 个仓库（含子模块）`
            : `共 ${roots.length} 个项目`;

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
                <div className="git-sidebar-toolbar" data-tour="git-sidebar-actions" role="group" aria-label="仓库操作">
                    <button
                        type="button"
                        className="git-tool-btn git-tool-btn-primary"
                        disabled={loading}
                        onClick={onCloneRepo}
                        title="从远程 Git URL（HTTPS / SSH）克隆仓库到本地并管理"
                    >
                        <DownloadCloud className="w-3.5 h-3.5 shrink-0" />
                        <span>克隆</span>
                    </button>
                    <button
                        type="button"
                        className="git-tool-btn"
                        disabled={loading}
                        onClick={onAddWorkspace}
                        title="扫描目录中的 Git 仓库与 Worktree"
                    >
                        {loading ? (
                            <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
                        ) : (
                            <FolderPlus className="w-3.5 h-3.5 shrink-0" />
                        )}
                        <span>{loading ? "扫描中…" : "扫描目录"}</span>
                    </button>
                    <button
                        type="button"
                        className="git-tool-icon-btn"
                        disabled={loading}
                        onClick={onAddSingleRepo}
                        aria-label="添加单仓"
                        title="添加本地单个项目文件夹"
                    >
                        <Plus className="w-3.5 h-3.5" />
                    </button>
                    <button
                        type="button"
                        className="git-tool-icon-btn"
                        disabled={loading}
                        onClick={onImportFromDeploy}
                        aria-label="从 Deploy 导入仓库"
                        title="从 Deploy 流水线一键导入已有项目目录"
                    >
                        <Upload className="w-3.5 h-3.5" />
                    </button>
                    <button
                        type="button"
                        className="git-tool-icon-btn"
                        onClick={onRefresh}
                        disabled={loading}
                        title="手动全量重新扫描所有仓库的最新 Git 状态"
                        aria-label="刷新所有仓库"
                    >
                        <RefreshCw className={`w-3.5 h-3.5${loading ? " animate-spin" : ""}`} />
                    </button>
                </div>

                <div className="git-search-wrap">
                    <Search className="w-3.5 h-3.5 git-search-icon" />
                    <input
                        type="search"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder="筛选仓库、分支或分组…"
                        className="git-search-input"
                    />
                </div>

                <button
                    type="button"
                    onClick={onSelectOverview}
                    title={countTooltip}
                    className={`git-overview-btn${selectedRepoPath === null ? " active" : ""}`}
                >
                    <LayoutGrid className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">多仓总览看板</span>
                    <span className="git-overview-count">{roots.length}</span>
                </button>

                {/* Repos Tree / Visit History Switcher */}
                <div className="git-side-seg" data-tour="git-sidebar-tabs">
                    <button
                        type="button"
                        onClick={() => setSideTab("repos")}
                        title={countTooltip}
                        className={`git-side-seg-btn${sideTab === "repos" ? " active" : ""}`}
                    >
                        <FolderGit2 className="w-3 h-3" />
                        <span>项目 ({roots.length})</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => setSideTab("history")}
                        className={`git-side-seg-btn${sideTab === "history" ? " active" : ""}`}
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
                                点击仓库后会自动记录在这里，方便快速切换。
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
                                                    {liveRepo && <RepoKindBadge repo={liveRepo} />}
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
                                点击上方「克隆」拉取远程仓库，或「扫描目录」选择本机文件夹，自动发现本地 Git 仓库。
                            </div>
                        ) : (
                            sources.map((src) => {
                                const list = rootsBySource.get(src.id) || [];
                                const isSingleSameName =
                                    list.length === 1 && list[0].name.toLowerCase() === src.name.toLowerCase();
                                if (isSingleSameName) {
                                    return (
                                        <div key={src.id} className="flex flex-col gap-0.5">
                                            {renderRepoRow(list[0], 0, src.id, src)}
                                        </div>
                                    );
                                }
                                return (
                                    <div key={src.id}>
                                        <div className="git-tree-section-head group">
                                            <span className="truncate" title={src.path}>
                                                {src.name}
                                                {src.group ? ` · ${src.group}` : ""}
                                            </span>
                                            <div className="flex items-center gap-1 shrink-0">
                                                <span className="tabular-nums">{list.length}</span>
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
                    {ctxMenu.source && (
                        <button
                            type="button"
                            className="md-ctx-item text-red-400"
                            onClick={() => {
                                onRemoveSource(ctxMenu.source!);
                                setCtxMenu(null);
                            }}
                        >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>从总控台移除</span>
                        </button>
                    )}
                </div>
            )}
        </aside>
    );
}

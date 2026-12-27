import * as React from "react";
import {
    ArrowLeft,
    ChevronDown,
    Dice5,
    Download,
    FileDiff,
    FolderOpen,
    GitBranch,
    GitBranchPlus,
    GitCommitHorizontal,
    Link2,
    Pin,
    RefreshCw,
    Settings,
    Tag,
    Terminal,
    Trash2,
    Upload,
} from "lucide-react";
import { GitService, SettingsService } from "../../../bindings/omnibench/services";
import type {
    BranchInfo,
    RepoNode,
    RepoSource,
    WorkspaceSnapshot,
} from "../../../bindings/omnibench/internal/gitops/models";
import { copyText, describeError } from "../../utils";
import { openConfirm, showToast } from "../../ui/toast-confirm";
import { Button } from "../../components/ui/Button";
import { maybeStartOnboarding } from "../../ui/onboarding";
import { RepoSidebar, type GitHistoryItem } from "./RepoSidebar";
import { RepoKindBadge } from "./RepoKindBadge";
import { OverviewBoard } from "./OverviewBoard";
import { CommitTimeline } from "./CommitTimeline";
import { StagingView } from "./StagingView";
import { SubmodulePanel } from "./SubmodulePanel";
import { ManifestSyncModal } from "./ManifestSyncModal";
import { CloneRepoModal } from "./CloneRepoModal";
import { TagsPanel } from "./TagsPanel";
import { WorktreesPanel } from "./WorktreesPanel";
import { AutoFetchControl } from "./AutoFetchControl";

export interface GitAppProps {
    onOpenSettings: () => void;
    onOpenWallpaper: () => void;
}

type RepoTab = "timeline" | "staging" | "submodules" | "tags" | "worktrees";

const GIT_HISTORY_KEY = "omnibench:git-history-v1";

function readGitHistory(): GitHistoryItem[] {
    try {
        const raw = localStorage.getItem(GIT_HISTORY_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? (parsed as GitHistoryItem[]) : [];
    } catch {
        return [];
    }
}

export function GitApp({ onOpenSettings, onOpenWallpaper }: GitAppProps) {
    const [snapshot, setSnapshot] = React.useState<WorkspaceSnapshot | null>(null);
    const [loading, setLoading] = React.useState(false);
    const [selectedRepoPath, setSelectedRepoPath] = React.useState<string | null>(null);
    const selectedRepo = React.useMemo<RepoNode | null>(() => {
        if (!selectedRepoPath || !snapshot?.allRepos) return null;
        return snapshot.allRepos.find((r) => r && r.path === selectedRepoPath) || null;
    }, [selectedRepoPath, snapshot]);

    const hasSubmodules = (selectedRepo?.submoduleCount ?? 0) > 0;
    const [activeTab, setActiveTab] = React.useState<RepoTab>("timeline");
    if (activeTab === "submodules" && !hasSubmodules) setActiveTab("timeline");
    const [refreshTick, setRefreshTick] = React.useState(0);
    const [history, setHistory] = React.useState<GitHistoryItem[]>(() => readGitHistory());
    /** File path to auto-query when jumping from a commit's changed file to 文件追溯. */
    const [trailFile, setTrailFile] = React.useState<string | null>(null);
    /** Commit hash to auto-select when jumping from file history back to the timeline. */
    const [focusCommitHash, setFocusCommitHash] = React.useState<string | null>(null);

    // Branch switcher state
    const [branches, setBranches] = React.useState<BranchInfo[]>([]);
    const [branchMenuOpen, setBranchMenuOpen] = React.useState(false);
    const [branchSearch, setBranchSearch] = React.useState("");
    const [newBranchName, setNewBranchName] = React.useState("");
    const [opBusy, setOpBusy] = React.useState(false);
    const [manifestOpen, setManifestOpen] = React.useState(false);
    const [cloneOpen, setCloneOpen] = React.useState(false);

    // Instant cached load on startup (does NOT trigger slow full git status scan!)
    const loadWorkspaceInstant = React.useCallback(async () => {
        try {
            const snap = await GitService.LoadWorkspace();
            setSnapshot(snap);
        } catch (err) {
            showToast(`加载 Git 仓库列表失败：${describeError(err)}`, "error");
        }
    }, []);

    // Explicit user-triggered full scan + status enrichment
    const fullScanWorkspace = React.useCallback(async (silent = false) => {
        if (!silent) setLoading(true);
        try {
            const snap = await GitService.ScanWorkspace();
            setSnapshot(snap);
            if (!silent) {
                showToast(`扫描完成：共 ${snap.allRepos?.length || 0} 个仓库`, "success");
            }
        } catch (err) {
            showToast(`扫描 Git 工作区失败：${describeError(err)}`, "error");
        } finally {
            if (!silent) setLoading(false);
        }
    }, []);

    // Fast single-repo status refresh (~50ms, updates only 1 repo in-place)
    const refreshSingleRepo = React.useCallback(async (repoPath: string, announce = false) => {
        try {
            const updated = await GitService.RefreshRepo(repoPath);
            if (updated) {
                const snap = await GitService.LoadWorkspace();
                setSnapshot(snap);
            }
            if (announce) showToast(`已刷新 ${updated?.name || "仓库"} 状态`, "success");
        } catch {
            // Ignore transient errors
        }
    }, []);

    React.useEffect(() => {
        void loadWorkspaceInstant();
    }, [loadWorkspaceInstant]);

    const recordHistory = React.useCallback((repo: RepoNode) => {
        setHistory((prev) => {
            const next: GitHistoryItem[] = [
                {
                    path: repo.path,
                    name: repo.name,
                    branch: repo.branch || "",
                    kind: repo.kind || "standalone",
                    sourceName: repo.sourceName || "",
                    visitedAt: Date.now(),
                },
                ...prev.filter((h) => h.path !== repo.path),
            ].slice(0, 15);
            try {
                localStorage.setItem(GIT_HISTORY_KEY, JSON.stringify(next));
            } catch {
                // Ignore
            }
            return next;
        });
    }, []);

    const selectRepoWithHistory = React.useCallback(
        (repo: RepoNode, targetTab?: RepoTab) => {
            setSelectedRepoPath(repo.path);
            recordHistory(repo);
            if (targetTab) {
                setActiveTab(targetTab);
            }
            void refreshSingleRepo(repo.path, false);
        },
        [recordHistory, refreshSingleRepo],
    );

    // Auto-trigger first-run tour when switching into Timeline / Staging / Submodules / Tags / Worktrees
    React.useEffect(() => {
        if (!selectedRepoPath) return;
        if (activeTab === "timeline") {
            maybeStartOnboarding("git_timeline", { delayMs: 420 });
        } else if (activeTab === "staging") {
            maybeStartOnboarding("git_staging", { delayMs: 360 });
        } else if (activeTab === "submodules") {
            maybeStartOnboarding("git_submodules", { delayMs: 360 });
        } else if (activeTab === "tags") {
            maybeStartOnboarding("git_tags", { delayMs: 360 });
        } else if (activeTab === "worktrees") {
            maybeStartOnboarding("git_worktrees", { delayMs: 360 });
        }
    }, [selectedRepoPath, activeTab]);

    // Listen for Preferences -> 新手引导 deep-jump requests into specific Git views/tabs
    React.useEffect(() => {
        const handler = (ev: Event) => {
            const tourId = (ev as CustomEvent<string>).detail;
            const repos = (snapshot?.allRepos || []).filter((r): r is RepoNode => Boolean(r));
            if (tourId === "git_overview") {
                setSelectedRepoPath(null);
                return;
            }
            if (repos.length === 0) return;
            if (tourId === "git_submodules") {
                const parentRepo = repos.find((r) => r.submoduleCount > 0);
                if (!parentRepo) {
                    showToast("当前工作区没有包含 Git 子模块的仓库");
                    return;
                }
                selectRepoWithHistory(parentRepo, "submodules");
            } else if (tourId === "git_staging") {
                const target = repos.find((r) => r.path === selectedRepoPath) || repos[0];
                selectRepoWithHistory(target, "staging");
            } else if (tourId === "git_timeline") {
                const target = repos.find((r) => r.path === selectedRepoPath) || repos[0];
                selectRepoWithHistory(target, "timeline");
            } else if (tourId === "git_tags") {
                const target = repos.find((r) => r.path === selectedRepoPath) || repos[0];
                selectRepoWithHistory(target, "tags");
            } else if (tourId === "git_worktrees") {
                const target = repos.find((r) => r.path === selectedRepoPath) || repos[0];
                selectRepoWithHistory(target, "worktrees");
            }
        };
        window.addEventListener("omnibench:git-tour-nav", handler);
        return () => window.removeEventListener("omnibench:git-tour-nav", handler);
    }, [snapshot, selectedRepoPath, selectRepoWithHistory]);

    // Previous repo in history (for 1-click Back button)
    const prevHistoryRepo = React.useMemo(() => {
        if (!selectedRepoPath) return null;
        return history.find((h) => h.path !== selectedRepoPath) || null;
    }, [history, selectedRepoPath]);

    // Ctrl+B shortcut to immediately pop open the fast branch switcher!
    React.useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b" && selectedRepoPath) {
                const tag = (e.target as HTMLElement | null)?.tagName;
                if (tag === "INPUT" || tag === "TEXTAREA") return;
                e.preventDefault();
                setBranchSearch("");
                setBranchMenuOpen((v) => !v);
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [selectedRepoPath]);

    const loadBranches = React.useCallback(async () => {
        if (!selectedRepoPath) {
            setBranches([]);
            return;
        }
        try {
            const list = await GitService.ListBranches(selectedRepoPath);
            setBranches(list || []);
        } catch {
            setBranches([]);
        }
    }, [selectedRepoPath]);

    React.useEffect(() => {
        void loadBranches();
    }, [loadBranches, refreshTick]);

    // Close branch popover on outside click
    React.useEffect(() => {
        if (!branchMenuOpen) return;
        const close = () => setBranchMenuOpen(false);
        window.addEventListener("click", close);
        return () => window.removeEventListener("click", close);
    }, [branchMenuOpen]);

    const triggerRepoRefresh = React.useCallback(() => {
        setRefreshTick((n) => n + 1);
        if (selectedRepoPath) {
            void refreshSingleRepo(selectedRepoPath, false);
        } else {
            void loadWorkspaceInstant();
        }
    }, [selectedRepoPath, refreshSingleRepo, loadWorkspaceInstant]);

    const handleAddSource = async (kind: "workspace" | "repo") => {
        try {
            const picked = await SettingsService.PickDirectory(
                kind === "workspace" ? "选择要添加的工作区根目录" : "选择单个 Git 项目文件夹",
                "",
            );
            if (!picked) return;
            await GitService.AddSource(picked, kind, "", "");
            showToast(
                kind === "workspace" ? "已快速发现目录中的仓库，点击右上角刷新图标可更新全部状态" : "已添加项目仓库",
                "success",
            );
            await loadWorkspaceInstant();
        } catch (err) {
            showToast(describeError(err), "error");
        }
    };

    const handleImportFromDeploy = async () => {
        try {
            const count = await GitService.ImportFromDeployProjects();
            if (count === 0) {
                showToast("Deploy 流水线中暂无可导入的本机项目目录");
                return;
            }
            showToast(`已从 Deploy 流水线导入 ${count} 个项目目录`, "success");
            await loadWorkspaceInstant();
        } catch (err) {
            showToast(describeError(err), "error");
        }
    };

    const handleRemoveSource = (src: RepoSource) => {
        openConfirm(
            "移除工作区管理？",
            `将从 Git 总控台移除「${src.name}」（${src.path}），不会删除电脑上的任何实际文件。`,
            () => {
                void GitService.RemoveSource(src.id)
                    .then(() => {
                        showToast(`已移除工作区：${src.name}`);
                        if (selectedRepo?.sourceId === src.id) {
                            setSelectedRepoPath(null);
                        }
                        return loadWorkspaceInstant();
                    })
                    .catch((err) => showToast(describeError(err), "error"));
            },
        );
    };

    const handleTogglePin = async (repoPath: string) => {
        try {
            const pinned = await GitService.TogglePin(repoPath);
            showToast(pinned ? "★ 已置顶到左侧顶部" : "已取消置顶", "success");
            await loadWorkspaceInstant();
        } catch (err) {
            showToast(describeError(err), "error");
        }
    };

    const runQuickGitOp = async (label: string, fn: () => Promise<string>) => {
        if (opBusy) {
            showToast("当前仓库正在执行 Git 操作，请稍候…", "neutral");
            return;
        }
        setOpBusy(true);
        try {
            await fn();
            showToast(`✔ ${label}成功`, "success");
            triggerRepoRefresh();
        } catch (err) {
            const msg = describeError(err);
            if (selectedRepoPath && msg.toLowerCase().includes("index.lock")) {
                openConfirm(
                    "检测到残留的 Git 锁文件 (index.lock)",
                    `${label}失败，因为仓库或子仓库存在锁文件：\n${msg}\n\n若确认当前没有其他 Git 进程正在运行，点击确认可一键清理残留的 index.lock 并重试该操作。`,
                    () => {
                        void GitService.CleanStaleLocks(selectedRepoPath)
                            .then((removed) => {
                                showToast(
                                    removed > 0
                                        ? `已清理 ${removed} 个残留 index.lock，正在重试「${label}」…`
                                        : "未发现可清理的 index.lock，请稍后再试",
                                    removed > 0 ? "success" : "error",
                                );
                                if (removed > 0) {
                                    void runQuickGitOp(label, fn);
                                }
                            })
                            .catch((cleanErr) => showToast(`清理锁文件失败：${describeError(cleanErr)}`, "error"));
                    },
                );
                return;
            }
            showToast(`${label}失败：${msg}`, "error");
        } finally {
            setOpBusy(false);
        }
    };

    const handleCreateBranchInline = async () => {
        if (!selectedRepoPath || !newBranchName.trim()) return;
        const name = newBranchName.trim();
        setNewBranchName("");
        setBranchMenuOpen(false);
        await runQuickGitOp(`新建并切换到 ${name}`, () =>
            GitService.CreateBranch(selectedRepoPath, name, ""),
        );
    };

    const handleDeleteBranch = (branchName: string, e: React.MouseEvent) => {
        e.stopPropagation();
        if (!selectedRepoPath) return;
        openConfirm(
            `删除本地分支 ${branchName}？`,
            `将删除本地分支「${branchName}」（若尚未合并会提示保护）。`,
            () => {
                void runQuickGitOp(`删除分支 ${branchName}`, () =>
                    GitService.DeleteBranch(selectedRepoPath, branchName, false),
                );
            },
        );
    };

    const filteredBranches = branches.filter((b) =>
        !branchSearch.trim() ? true : b.name.toLowerCase().includes(branchSearch.trim().toLowerCase()),
    );
    const localBranches = filteredBranches.filter((b) => !b.isRemote);
    const remoteBranches = filteredBranches.filter((b) => b.isRemote);

    return (
        <div className="git-shell">
            {/* Global Top Header */}
            <header className="git-topbar">
                <div className="flex items-center gap-2.5 min-w-0">
                    <span className="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-gradient-to-br from-orange-500 to-rose-500 text-white shadow-sm shrink-0">
                        <GitBranch className="w-4 h-4" />
                    </span>
                    <div className="min-w-0">
                        <div className="flex items-center gap-2">
                            <span className="text-[14.5px] font-extrabold text-[var(--text)]">
                                OmniBench · Git 仓库总控台
                            </span>
                            {snapshot?.gitVersion && (
                                <span className="text-[10.5px] font-mono px-1.5 py-0.5 rounded bg-[var(--bg-surface-2)] text-[var(--text-faint)] border border-[var(--border)]">
                                    {snapshot.gitVersion}
                                </span>
                            )}
                        </div>
                    </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                    <Button variant="ghost" size="xs" onClick={onOpenWallpaper} title="随机换壁纸">
                        <Dice5 className="w-3.5 h-3.5" />
                    </Button>
                    <Button variant="secondary" size="xs" onClick={onOpenSettings} title="偏好设置（AI / 主题 / 新手引导）">
                        <Settings className="w-3.5 h-3.5" />
                        <span>偏好设置</span>
                    </Button>
                </div>
            </header>

            {snapshot && !snapshot.gitAvailable ? (
                <div className="flex-1 flex flex-col items-center justify-center p-8 text-center gap-3">
                    <div className="text-[18px] font-extrabold text-[var(--text)]">未检测到系统 Git 命令</div>
                    <p className="text-[13px] text-[var(--text-muted)] max-w-md">
                        OmniBench Git 总控台直接调用本机 git.exe 以获得 100% 原生 SSH/凭证兼容与 Submodule/Worktree 支持。请先安装 Git 并确保 git 在系统 PATH 中。
                    </p>
                    <Button variant="primary" size="sm" onClick={() => void fullScanWorkspace(false)}>
                        重新检测
                    </Button>
                </div>
            ) : (
                <div className="git-body">
                    <RepoSidebar
                        snapshot={snapshot}
                        loading={loading}
                        selectedRepoPath={selectedRepoPath}
                        history={history}
                        onSelectOverview={() => setSelectedRepoPath(null)}
                        onSelectRepo={(repo) => selectRepoWithHistory(repo)}
                        onSelectHistoryPath={(path) => {
                            const found = (snapshot?.allRepos || []).find((r) => r && r.path === path);
                            if (found) {
                                selectRepoWithHistory(found);
                            } else {
                                showToast("该仓库已从当前工作区移除", "error");
                            }
                        }}
                        onRemoveHistoryPath={(path) => {
                            setHistory((prev) => {
                                const next = prev.filter((h) => h.path !== path);
                                try {
                                    localStorage.setItem(GIT_HISTORY_KEY, JSON.stringify(next));
                                } catch {}
                                return next;
                            });
                        }}
                        onClearHistory={() => {
                            setHistory([]);
                            try {
                                localStorage.removeItem(GIT_HISTORY_KEY);
                            } catch {}
                        }}
                        onRefresh={() => void fullScanWorkspace(false)}
                        onAddWorkspace={() => void handleAddSource("workspace")}
                        onAddSingleRepo={() => void handleAddSource("repo")}
                        onCloneRepo={() => setCloneOpen(true)}
                        onImportFromDeploy={() => void handleImportFromDeploy()}
                        onQuickSwitchBranch={(repo) => {
                            selectRepoWithHistory(repo);
                            setBranchSearch("");
                            setBranchMenuOpen(true);
                        }}
                        onRefreshSingleRepo={(p) => void refreshSingleRepo(p, true)}
                        onTogglePin={(p) => void handleTogglePin(p)}
                        onOpenFolder={(p) => void SettingsService.OpenFolder(p).catch(() => {})}
                        onOpenTerminal={(p) => void GitService.OpenInTerminal(p).catch((e) => showToast(describeError(e), "error"))}
                        onCopyPath={(p) => {
                            if (copyText(p)) showToast("仓库路径已复制", "success");
                        }}
                        onRemoveSource={handleRemoveSource}
                    />

                    <main className="git-center">
                        {!selectedRepo ? (
                            <OverviewBoard
                                snapshot={snapshot}
                                onSelectRepo={(repo) =>
                                    selectRepoWithHistory(repo, repo.dirtyCount > 0 ? "staging" : "timeline")
                                }
                                onTogglePin={(p) => void handleTogglePin(p)}
                                onOpenManifestSync={() => setManifestOpen(true)}
                                onRefresh={() => void fullScanWorkspace(false)}
                            />
                        ) : (
                            <>
                                {/* Single Repo Top Action Bar */}
                                <div className="git-repo-header" data-tour="git-repo-actions">
                                    <div className="flex items-center gap-2 min-w-0 flex-wrap">
                                        {prevHistoryRepo && (
                                            <Button
                                                variant="ghost"
                                                size="xs"
                                                onClick={() => {
                                                    const target = (snapshot?.allRepos || []).find(
                                                        (r) => r && r.path === prevHistoryRepo.path,
                                                    );
                                                    if (target) selectRepoWithHistory(target);
                                                }}
                                                title={`快速切回上一个仓库：${prevHistoryRepo.name}`}
                                            >
                                                <ArrowLeft className="w-3.5 h-3.5" />
                                                <span className="max-w-[96px] truncate">{prevHistoryRepo.name}</span>
                                            </Button>
                                        )}
                                        <span className="text-[14px] font-extrabold text-[var(--text)] truncate">
                                            {selectedRepo.name}
                                        </span>
                                        <RepoKindBadge repo={selectedRepo} />

                                        {/* Fast Branch Switcher Popover (Ctrl+B) */}
                                        <div className="relative" onClick={(e) => e.stopPropagation()}>
                                            <Button
                                                variant="secondary"
                                                size="xs"
                                                onClick={() => {
                                                    setBranchSearch("");
                                                    setBranchMenuOpen((v) => !v);
                                                }}
                                                title="快速切换或新建分支 (快捷键 Ctrl+B)"
                                            >
                                                <GitBranch className="w-3.5 h-3.5 text-[var(--accent)]" />
                                                <span className="font-mono max-w-[180px] truncate">
                                                    {selectedRepo.branch || "加载分支…"}
                                                </span>
                                                <ChevronDown className="w-3 h-3 opacity-70" />
                                            </Button>

                                            {branchMenuOpen && (
                                                <div
                                                    className="md-ctx-menu"
                                                    style={{
                                                        position: "absolute",
                                                        left: 0,
                                                        top: "calc(100% + 6px)",
                                                        width: 340,
                                                        maxHeight: 420,
                                                        zIndex: 220,
                                                        display: "flex",
                                                        flexDirection: "column",
                                                        padding: 10,
                                                        gap: 8,
                                                    }}
                                                >
                                                    <input
                                                        type="search"
                                                        value={branchSearch}
                                                        onChange={(e) => setBranchSearch(e.target.value)}
                                                        placeholder="搜索本地 / 远程分支 (Ctrl+B)…"
                                                        autoFocus
                                                        className="w-full px-2.5 py-1.5 text-[12px] rounded-lg bg-[var(--bg-surface-2)] border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--accent)]"
                                                    />

                                                    {/* Inline quick create branch */}
                                                    <div className="flex items-center gap-1.5">
                                                        <input
                                                            type="text"
                                                            value={newBranchName}
                                                            onChange={(e) => setNewBranchName(e.target.value)}
                                                            onKeyDown={(e) => {
                                                                if (e.key === "Enter") {
                                                                    e.preventDefault();
                                                                    void handleCreateBranchInline();
                                                                }
                                                            }}
                                                            placeholder="输入新分支名按 Enter 快速创建并切换…"
                                                            className="flex-1 px-2 py-1 text-[11.5px] rounded-md bg-[var(--bg)] border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--accent)]"
                                                        />
                                                        <Button
                                                            variant="primary"
                                                            size="xs"
                                                            disabled={!newBranchName.trim() || opBusy}
                                                            onClick={() => void handleCreateBranchInline()}
                                                            title="基于当前分支新建并切换"
                                                        >
                                                            <GitBranchPlus className="w-3.5 h-3.5" />
                                                            <span>新建</span>
                                                        </Button>
                                                    </div>

                                                    <div className="overflow-y-auto flex-1 flex flex-col gap-1 pr-0.5">
                                                        {localBranches.length > 0 && (
                                                            <>
                                                                <div className="text-[10.5px] font-extrabold text-[var(--text-faint)] px-1.5 pt-1">
                                                                    本地分支 ({localBranches.length})
                                                                </div>
                                                                {localBranches.map((b) => (
                                                                    <div
                                                                        key={`l-${b.name}`}
                                                                        onClick={() => {
                                                                            setBranchMenuOpen(false);
                                                                            if (!b.isCurrent) {
                                                                                void runQuickGitOp(`切换到 ${b.name}`, () =>
                                                                                    GitService.SwitchBranch(
                                                                                        selectedRepo.path,
                                                                                        b.name,
                                                                                        false,
                                                                                    ),
                                                                                );
                                                                            }
                                                                        }}
                                                                        className={`group flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg cursor-pointer hover:bg-[var(--bg-surface-2)] ${
                                                                            b.isCurrent ? "bg-[var(--accent-soft)]" : ""
                                                                        }`}
                                                                    >
                                                                        <div className="min-w-0 flex-1">
                                                                            <div className="font-mono text-[11.8px] font-bold text-[var(--text)] truncate">
                                                                                {b.isCurrent ? "✓ " : ""}
                                                                                {b.name}
                                                                            </div>
                                                                            {b.subject && (
                                                                                <div className="text-[10.5px] text-[var(--text-faint)] truncate">
                                                                                    {b.commit} · {b.subject}
                                                                                </div>
                                                                            )}
                                                                        </div>
                                                                        {!b.isCurrent && (
                                                                            <button
                                                                                type="button"
                                                                                onClick={(e) => handleDeleteBranch(b.name, e)}
                                                                                title="删除此本地分支"
                                                                                className="opacity-0 group-hover:opacity-100 p-1 rounded text-[var(--text-faint)] hover:text-red-400 cursor-pointer"
                                                                            >
                                                                                <Trash2 className="w-3 h-3" />
                                                                            </button>
                                                                        )}
                                                                    </div>
                                                                ))}
                                                            </>
                                                        )}

                                                        {remoteBranches.length > 0 && (
                                                            <>
                                                                <div className="text-[10.5px] font-extrabold text-[var(--text-faint)] px-1.5 pt-1.5">
                                                                    远程分支 ({remoteBranches.length}) · 点击自动检出到本地
                                                                </div>
                                                                {remoteBranches.map((b) => (
                                                                    <div
                                                                        key={`r-${b.name}`}
                                                                        onClick={() => {
                                                                            setBranchMenuOpen(false);
                                                                            void runQuickGitOp(`检出远程分支 ${b.name}`, () =>
                                                                                GitService.SwitchBranch(
                                                                                    selectedRepo.path,
                                                                                    b.name,
                                                                                    true,
                                                                                ),
                                                                            );
                                                                        }}
                                                                        className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg cursor-pointer hover:bg-[var(--bg-surface-2)]"
                                                                    >
                                                                        <div className="min-w-0 flex-1">
                                                                            <div className="font-mono text-[11.5px] text-[var(--text-secondary)] truncate">
                                                                                {b.name}
                                                                            </div>
                                                                            {b.subject && (
                                                                                <div className="text-[10.5px] text-[var(--text-faint)] truncate">
                                                                                    {b.commit} · {b.subject}
                                                                                </div>
                                                                            )}
                                                                        </div>
                                                                        <span className="text-[10px] text-blue-400 shrink-0">检出</span>
                                                                    </div>
                                                                ))}
                                                            </>
                                                        )}

                                                        {localBranches.length === 0 && remoteBranches.length === 0 && (
                                                            <div className="py-4 text-center text-[11.5px] text-[var(--text-faint)]">
                                                                没有匹配的分支
                                                            </div>
                                                        )}
                                                    </div>
                                                </div>
                                            )}
                                        </div>

                                        <button
                                            type="button"
                                            onClick={() => void handleTogglePin(selectedRepo.path)}
                                            title={selectedRepo.pinned ? "取消置顶" : "置顶此仓库"}
                                            className={`p-1 rounded hover:bg-[var(--bg-surface-2)] cursor-pointer ${
                                                selectedRepo.pinned ? "text-amber-400" : "text-[var(--text-faint)]"
                                            }`}
                                        >
                                            <Pin className={`w-3.5 h-3.5${selectedRepo.pinned ? " fill-amber-400" : ""}`} />
                                        </button>
                                    </div>

                                    <div className="flex items-center gap-1.5 flex-wrap">
                                        <AutoFetchControl />
                                        <Button
                                            variant="ghost"
                                            size="xs"
                                            disabled={opBusy}
                                            onClick={() =>
                                                void runQuickGitOp("Fetch", () => GitService.Fetch(selectedRepo.path))
                                            }
                                        >
                                            <RefreshCw className={`w-3.5 h-3.5${opBusy ? " animate-spin" : ""}`} />
                                            <span>Fetch</span>
                                        </Button>
                                        <Button
                                            variant="secondary"
                                            size="xs"
                                            disabled={opBusy}
                                            onClick={() =>
                                                void runQuickGitOp("Pull", () => GitService.Pull(selectedRepo.path, false))
                                            }
                                        >
                                            <Download className="w-3.5 h-3.5" />
                                            <span>
                                                Pull{selectedRepo.behind > 0 ? ` ↓${selectedRepo.behind}` : ""}
                                            </span>
                                        </Button>
                                        {hasSubmodules && (
                                            <Button
                                                variant="secondary"
                                                size="xs"
                                                disabled={opBusy}
                                                onClick={() =>
                                                    void runQuickGitOp("父仓 Pull + 递归同步子仓", () =>
                                                        GitService.PullWithSubmodules(selectedRepo.path),
                                                    )
                                                }
                                                title="拉取父仓库最新提交，并递归将全部子仓库同步到父仓记录的最新指针"
                                            >
                                                <Link2 className="w-3.5 h-3.5 text-purple-400" />
                                                <span>Pull + 同步子仓</span>
                                            </Button>
                                        )}
                                        <Button
                                            variant="primary"
                                            size="xs"
                                            disabled={opBusy}
                                            onClick={() =>
                                                void runQuickGitOp("Push", () => GitService.Push(selectedRepo.path))
                                            }
                                        >
                                            <Upload className="w-3.5 h-3.5" />
                                            <span>
                                                Push{selectedRepo.ahead > 0 ? ` ↑${selectedRepo.ahead}` : ""}
                                            </span>
                                        </Button>
                                        <Button
                                            variant="ghost"
                                            size="xs"
                                            onClick={() => void SettingsService.OpenFolder(selectedRepo.path).catch(() => {})}
                                            title="在资源管理器中打开"
                                        >
                                            <FolderOpen className="w-3.5 h-3.5" />
                                        </Button>
                                        <Button
                                            variant="ghost"
                                            size="xs"
                                            onClick={() =>
                                                void GitService.OpenInTerminal(selectedRepo.path).catch((e) =>
                                                    showToast(describeError(e), "error"),
                                                )
                                            }
                                            title="在终端中打开此仓库"
                                        >
                                            <Terminal className="w-3.5 h-3.5" />
                                        </Button>
                                    </div>
                                </div>

                                {/* Sub-Tabs Bar */}
                                <div className="git-tabs-bar">
                                    <button
                                        type="button"
                                        onClick={() => setActiveTab("timeline")}
                                        className={`git-tab-btn${activeTab === "timeline" ? " active" : ""}`}
                                    >
                                        <GitCommitHorizontal className="w-3.5 h-3.5" />
                                        <span>提交时间线</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setActiveTab("staging")}
                                        className={`git-tab-btn${activeTab === "staging" ? " active" : ""}`}
                                    >
                                        <FileDiff className="w-3.5 h-3.5" />
                                        <span>变更与提交</span>
                                        {selectedRepo.dirtyCount > 0 && (
                                            <span className="git-tab-badge text-amber-500 font-bold">
                                                {selectedRepo.dirtyCount}
                                            </span>
                                        )}
                                    </button>
                                    {hasSubmodules && (
                                        <button
                                            type="button"
                                            onClick={() => setActiveTab("submodules")}
                                            className={`git-tab-btn${activeTab === "submodules" ? " active" : ""}`}
                                        >
                                            <Link2 className="w-3.5 h-3.5 text-purple-400" />
                                            <span>子仓库与指针同步</span>
                                            {selectedRepo.submoduleDrift > 0 && (
                                                <span className="git-tab-badge text-purple-400 font-bold">
                                                    ⚠ {selectedRepo.submoduleDrift}
                                                </span>
                                            )}
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        onClick={() => setActiveTab("tags")}
                                        className={`git-tab-btn${activeTab === "tags" ? " active" : ""}`}
                                        title="管理发布日期标签（Tag），并追溯单个文件的提交历史与逐行 Blame"
                                    >
                                        <Tag className="w-3.5 h-3.5 text-amber-400" />
                                        <span>Tag 与文件追溯</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setTrailFile(null);
                                            setActiveTab("worktrees");
                                        }}
                                        className={`git-tab-btn${activeTab === "worktrees" ? " active" : ""}`}
                                        title="在多个目录同时检出不同分支（git worktree）"
                                    >
                                        <GitBranch className="w-3.5 h-3.5 text-purple-400" />
                                        <span>Worktree 工作树</span>
                                    </button>
                                </div>

                                {/* Active Tab Content */}
                                {activeTab === "timeline" && (
                                    <CommitTimeline
                                        key={selectedRepo.path}
                                        repoPath={selectedRepo.path}
                                        refreshTick={refreshTick}
                                        onRepoChanged={triggerRepoRefresh}
                                        onOpenFileTrail={(filePath) => {
                                            setTrailFile(filePath);
                                            setActiveTab("tags");
                                        }}
                                        focusHash={focusCommitHash}
                                        onCommitFocused={() => setFocusCommitHash(null)}
                                    />
                                )}
                                {activeTab === "staging" && (
                                    <StagingView
                                        key={selectedRepo.path}
                                        repoPath={selectedRepo.path}
                                        refreshTick={refreshTick}
                                        onRepoChanged={triggerRepoRefresh}
                                    />
                                )}
                                {activeTab === "submodules" && (
                                    <SubmodulePanel
                                        key={selectedRepo.path}
                                        parentPath={selectedRepo.path}
                                        refreshTick={refreshTick}
                                        onJumpToSubmodule={(absPath) => {
                                            setSelectedRepoPath(absPath);
                                            setActiveTab("timeline");
                                        }}
                                        onOpenManifestSync={() => setManifestOpen(true)}
                                        onRepoChanged={triggerRepoRefresh}
                                    />
                                )}
                                {activeTab === "tags" && (
                                    <TagsPanel
                                        key={selectedRepo.path}
                                        repoPath={selectedRepo.path}
                                        refreshTick={refreshTick}
                                        onRepoChanged={triggerRepoRefresh}
                                        initialFile={trailFile}
                                        onOpenCommit={(hash) => {
                                            setTrailFile(null);
                                            setFocusCommitHash(hash);
                                            setActiveTab("timeline");
                                        }}
                                    />
                                )}
                                {activeTab === "worktrees" && (
                                    <WorktreesPanel
                                        key={selectedRepo.path}
                                        repoPath={selectedRepo.path}
                                        refreshTick={refreshTick}
                                        onRepoChanged={triggerRepoRefresh}
                                    />
                                )}
                            </>
                        )}
                    </main>
                </div>
            )}

            <ManifestSyncModal
                open={manifestOpen}
                allRepos={(snapshot?.allRepos || []).filter((r): r is RepoNode => Boolean(r))}
                onClose={() => setManifestOpen(false)}
                onSynced={triggerRepoRefresh}
            />

            <CloneRepoModal
                open={cloneOpen}
                onClose={() => setCloneOpen(false)}
                onCloned={async (clonedPath) => {
                    setCloneOpen(false);
                    await loadWorkspaceInstant();
                    setSelectedRepoPath(clonedPath);
                    setActiveTab("timeline");
                    void refreshSingleRepo(clonedPath, false);
                }}
            />
        </div>
    );
}

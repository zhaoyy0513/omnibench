import * as React from "react";
import {
    ClipboardList,
    Download,
    GitBranch,
    Pin,
    RefreshCw,
    Sparkles,
    Square,
    Check,
    Copy,
    FileDown,
} from "lucide-react";
import { GitService, SettingsService } from "../../../bindings/omnibench/services";
import type { BatchOpItem, RepoNode, WorkspaceSnapshot } from "../../../bindings/omnibench/internal/gitops/models";
import { copyText, describeError } from "../../utils";
import { showToast } from "../../ui/toast-confirm";
import { pickAIModel } from "../mount";
import { RepoKindBadge } from "./RepoKindBadge";
import { Button } from "../../components/ui/Button";

export interface OverviewBoardProps {
    snapshot: WorkspaceSnapshot | null;
    onSelectRepo: (repo: RepoNode) => void;
    onTogglePin: (repoPath: string) => void;
    onOpenManifestSync: () => void;
    onRefresh: () => void;
}

type FilterKey = "all" | "dirty" | "sync" | "hierarchy" | "drift";

export function OverviewBoard({
    snapshot,
    onSelectRepo,
    onTogglePin,
    onOpenManifestSync,
    onRefresh,
}: OverviewBoardProps) {
    const [filter, setFilter] = React.useState<FilterKey>("all");
    const [batchBusy, setBatchBusy] = React.useState(false);
    const [batchResults, setBatchResults] = React.useState<BatchOpItem[] | null>(null);

    // AI Weekly Report / PR Summary state
    const [summaryOpen, setSummaryOpen] = React.useState(false);
    const [summaryDays, setSummaryDays] = React.useState(7);
    const [summaryKind, setSummaryKind] = React.useState<"weekly" | "pr">("weekly");
    const [summaryRunning, setSummaryRunning] = React.useState(false);
    const [summaryText, setSummaryText] = React.useState("");
    const [copiedSummary, setCopiedSummary] = React.useState(false);

    const allRepos = (snapshot?.allRepos || []).filter((r): r is RepoNode => Boolean(r));
    const related = allRepos.filter((r) => r.kind === "submodule" || r.submoduleCount > 0);
    const hasSubmodules = related.length > 0;
    const groups: Record<FilterKey, RepoNode[]> = {
        all: allRepos,
        dirty: allRepos.filter((r) => r.dirtyCount > 0),
        sync: allRepos.filter((r) => r.ahead > 0 || r.behind > 0),
        hierarchy: related,
        // 父仓的 submoduleDrift 是汇总值，不能和子模块本身重复计数。
        drift: related.filter((r) => r.kind === "submodule" &&
            (r.submoduleStatus === "drifted" || r.submoduleStatus === "uninitialized" || r.submoduleStatus === "conflict")),
    };
    const filters: [FilterKey, string][] = [
        ["all", `全部 (${allRepos.length})`],
        ["dirty", `有改动 (${groups.dirty.length})`],
        ["sync", `待同步 (${groups.sync.length})`],
    ];
    if (hasSubmodules) {
        filters.push(["hierarchy", "父仓与子模块"], ["drift", `子模块异常 (${groups.drift.length})`]);
    } else if (filter === "hierarchy" || filter === "drift") {
        setFilter("all");
    }
    const filtered = groups[filter];

    const runBatch = async (kind: "fetch" | "pull") => {
        const targets = filtered.filter((r) => r.submoduleStatus !== "uninitialized").map((r) => r.path);
        if (targets.length === 0) {
            showToast("当前列表没有可同步的仓库");
            return;
        }
        setBatchBusy(true);
        setBatchResults(null);
        try {
            const res =
                kind === "fetch"
                    ? await GitService.BatchFetch(targets)
                    : await GitService.BatchSafePull(targets);
            setBatchResults(res || []);
            const okCount = (res || []).filter((x) => x.status === "ok").length;
            const skipCount = (res || []).filter((x) => x.status === "skipped").length;
            const errCount = (res || []).filter((x) => x.status === "error").length;
            showToast(
                `${kind === "fetch" ? "批量 Fetch" : "一键安全 Pull"} 完成：成功 ${okCount}，跳过 ${skipCount}，失败 ${errCount}`,
                errCount > 0 ? "error" : "success",
            );
            onRefresh();
        } catch (err) {
            showToast(describeError(err), "error");
        } finally {
            setBatchBusy(false);
        }
    };

    const runAISummary = async () => {
        const targets = filtered.map((r) => r.path);
        if (targets.length === 0) {
            showToast("没有可供汇总的仓库", "error");
            return;
        }
        const model = await pickAIModel({
            title: "确认 AI 汇总模型",
            subtitle: `将读取所选 ${targets.length} 个仓库最近 ${summaryDays} 天的提交记录生成 Markdown 总结`,
            confirmLabel: "✨ 开始生成总结",
        });
        if (!model) return;

        setSummaryRunning(true);
        setSummaryText("");
        try {
            const res = await GitService.GenerateSummary(targets, summaryDays, summaryKind);
            setSummaryText(res.text || "");
            showToast(`✨ AI ${summaryKind === "weekly" ? "周报" : "PR Summary"} 已生成`, "success");
        } catch (err) {
            const msg = describeError(err);
            if (!msg.toLowerCase().includes("context canceled")) {
                showToast(`AI 生成失败：${msg}`, "error");
            }
        } finally {
            setSummaryRunning(false);
        }
    };

    const stopAISummary = () => {
        void GitService.CancelAI().catch(() => {});
        setSummaryRunning(false);
        showToast("已停止 AI 汇总生成");
    };

    const saveSummaryAsMd = async () => {
        if (!summaryText.trim()) return;
        const name = summaryKind === "weekly" ? "git-weekly-report.md" : "git-pr-summary.md";
        try {
            const saved = await SettingsService.SaveMarkdownFile("", name, summaryText);
            if (saved) showToast(`已保存为 Markdown：${saved}`, "success");
        } catch (err) {
            showToast(describeError(err), "error");
        }
    };

    return (
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden p-4 gap-3" data-tour="git-overview">
            {/* KPI Row */}
            <div className={`grid gap-3 shrink-0 ${hasSubmodules ? "grid-cols-2 md:grid-cols-4" : "grid-cols-3"}`}>
                <div className="et-glass-card rounded-xl p-3 border border-[var(--border)]">
                    <div className="text-[11px] font-semibold text-[var(--text-faint)]">受管仓库总数</div>
                    <div className="text-[22px] font-extrabold text-[var(--text)] mt-0.5">{allRepos.length}</div>
                </div>
                <div className="et-glass-card rounded-xl p-3 border border-[var(--border)]">
                    <div className="text-[11px] font-semibold text-[var(--text-faint)]">有未提交改动</div>
                    <div className="text-[22px] font-extrabold text-amber-500 mt-0.5">{groups.dirty.length}</div>
                </div>
                <div className="et-glass-card rounded-xl p-3 border border-[var(--border)]">
                    <div className="text-[11px] font-semibold text-[var(--text-faint)]">待推送 / 待拉取</div>
                    <div className="text-[22px] font-extrabold text-blue-500 mt-0.5">{groups.sync.length}</div>
                </div>
                {hasSubmodules && (
                    <div className="et-glass-card rounded-xl p-3 border border-[var(--border)]">
                        <div className="text-[11px] font-semibold text-[var(--text-faint)]">子模块异常</div>
                        <div className="text-[22px] font-extrabold text-[var(--text)] mt-0.5">{groups.drift.length}</div>
                    </div>
                )}
            </div>

            {/* Filter & Batch Action Bar */}
            <div className="flex items-center justify-between gap-2 flex-wrap shrink-0">
                <div className="flex items-center gap-1 flex-wrap">
                    {filters.map(([k, lbl]) => (
                        <button
                            key={k}
                            type="button"
                            onClick={() => setFilter(k)}
                            className={`git-tab-btn${filter === k ? " active" : ""}`}
                        >
                            {lbl}
                        </button>
                    ))}
                </div>

                <div className="flex items-center gap-1.5 flex-wrap">
                    <Button variant="ghost" size="xs" disabled={batchBusy} onClick={() => void runBatch("fetch")}>
                        <RefreshCw className={`w-3.5 h-3.5${batchBusy ? " animate-spin" : ""}`} />
                        <span>全部 Fetch</span>
                    </Button>
                    <Button
                        variant="secondary"
                        size="xs"
                        disabled={batchBusy}
                        onClick={() => void runBatch("pull")}
                        title="并发拉取全部工作区干净的仓库，有未提交改动的仓库会自动跳过"
                    >
                        <Download className="w-3.5 h-3.5" />
                        <span>一键安全 Pull</span>
                    </Button>
                    <Button
                        variant="secondary"
                        size="xs"
                        disabled={batchBusy}
                        onClick={onOpenManifestSync}
                        title="粘贴远端服务版本清单，本地/AI 解析并按 Git Hash 批量拉取对齐"
                    >
                        <ClipboardList className="w-3.5 h-3.5" />
                        <span>按 Hash 清单拉取</span>
                    </Button>
                    <Button variant="primary" size="xs" onClick={() => setSummaryOpen((v) => !v)}>
                        <Sparkles className="w-3.5 h-3.5" />
                        <span>AI 周报 / PR 总结</span>
                    </Button>
                </div>
            </div>

            {/* Optional AI Summary Panel */}
            {summaryOpen && (
                <div className="et-glass-card rounded-xl p-3 border border-[var(--accent-border)] flex flex-col gap-2 shrink-0">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-2 text-[12px]">
                            <span className="font-bold text-[var(--text)]">✨ AI 多仓提交汇总</span>
                            <select
                                value={summaryKind}
                                onChange={(e) => setSummaryKind(e.target.value as "weekly" | "pr")}
                                className="px-2 py-1 rounded-md text-[11.5px] bg-[var(--bg-surface-2)] border border-[var(--border)] text-[var(--text)]"
                            >
                                <option value="weekly">工作周报</option>
                                <option value="pr">PR Summary</option>
                            </select>
                            <select
                                value={summaryDays}
                                onChange={(e) => setSummaryDays(Number(e.target.value))}
                                className="px-2 py-1 rounded-md text-[11.5px] bg-[var(--bg-surface-2)] border border-[var(--border)] text-[var(--text)]"
                            >
                                <option value={1}>最近 1 天</option>
                                <option value={3}>最近 3 天</option>
                                <option value={7}>最近 7 天</option>
                                <option value={14}>最近 14 天</option>
                                <option value={30}>最近 30 天</option>
                            </select>
                        </div>
                        <div className="flex items-center gap-1.5">
                            {summaryRunning ? (
                                <Button variant="danger" size="xs" onClick={stopAISummary}>
                                    <Square className="w-3 h-3 fill-current" />
                                    <span>停止生成</span>
                                </Button>
                            ) : (
                                <Button variant="primary" size="xs" onClick={() => void runAISummary()}>
                                    <Sparkles className="w-3.5 h-3.5" />
                                    <span>生成 ({filtered.length} 仓)</span>
                                </Button>
                            )}
                            {summaryText && (
                                <>
                                    <Button
                                        variant="ghost"
                                        size="xs"
                                        onClick={() => {
                                            if (copyText(summaryText)) {
                                                setCopiedSummary(true);
                                                showToast("总结已复制", "success");
                                                setTimeout(() => setCopiedSummary(false), 1400);
                                            }
                                        }}
                                    >
                                        {copiedSummary ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                                        <span>复制</span>
                                    </Button>
                                    <Button variant="ghost" size="xs" onClick={() => void saveSummaryAsMd()}>
                                        <FileDown className="w-3.5 h-3.5" />
                                        <span>保存 .md</span>
                                    </Button>
                                </>
                            )}
                        </div>
                    </div>
                    {summaryText && (
                        <textarea
                            readOnly
                            value={summaryText}
                            rows={7}
                            className="w-full p-2.5 rounded-lg text-[12px] font-mono bg-[var(--bg)] border border-[var(--border)] text-[var(--text)] select-text resize-y"
                        />
                    )}
                </div>
            )}

            {/* Batch Operation Results Banner */}
            {batchResults && batchResults.length > 0 && (
                <div className="rounded-xl p-2.5 border border-[var(--border)] bg-[var(--bg-surface)] max-h-[120px] overflow-y-auto shrink-0">
                    <div className="flex items-center justify-between mb-1">
                        <span className="text-[11.5px] font-bold text-[var(--text-secondary)]">最近一次批量同步结果</span>
                        <button
                            type="button"
                            onClick={() => setBatchResults(null)}
                            className="text-[11px] text-[var(--text-faint)] hover:text-[var(--text)] cursor-pointer"
                        >
                            关闭
                        </button>
                    </div>
                    <div className="flex flex-col gap-1 text-[11.5px]">
                        {batchResults.map((r, i) => (
                            <div key={i} className="flex items-center gap-2">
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
                </div>
            )}

            {/* Multi-Repo Table */}
            <div className="flex-1 min-h-0 overflow-auto rounded-xl border border-[var(--border)] bg-[var(--bg-surface)]">
                {filtered.length === 0 ? (
                    <div className="p-10 text-center text-[12.5px] text-[var(--text-faint)]">
                        {allRepos.length === 0
                            ? "还没有添加 Git 仓库，请点击左侧「扫描目录」或「单仓」开始。"
                            : "当前筛选条件下没有匹配的仓库。"}
                    </div>
                ) : (
                    <table className="w-full text-left border-collapse text-[12px]">
                        <thead className="sticky top-0 bg-[var(--bg-surface-2)] border-b border-[var(--border)] text-[11px] text-[var(--text-faint)]">
                            <tr>
                                <th className="py-2 px-3">仓库</th>
                                <th className="py-2 px-3">当前分支</th>
                                <th className="py-2 px-3">工作区状态</th>
                                <th className="py-2 px-3">远端同步</th>
                                <th className="py-2 px-3">最近提交</th>
                                <th className="py-2 px-3 text-right">操作</th>
                            </tr>
                        </thead>
                        <tbody>
                            {filtered.map((repo) => (
                                <tr
                                    key={repo.id}
                                    onClick={() => onSelectRepo(repo)}
                                    className="border-b border-[var(--border)] hover:bg-[var(--bg-surface-2)] cursor-pointer transition-colors"
                                >
                                    <td className="py-2 px-3">
                                        <div className="flex items-center gap-1.5">
                                            <span className="font-bold text-[var(--text)]">{repo.name}</span>
                                            <RepoKindBadge repo={repo} />
                                        </div>
                                        <div className="text-[10.5px] font-mono text-[var(--text-faint)] truncate max-w-[260px]">
                                            {repo.path}
                                        </div>
                                    </td>
                                    <td className="py-2 px-3 font-mono text-[11.5px] text-[var(--text-secondary)]">
                                        <span className="inline-flex items-center gap-1">
                                            <GitBranch className="w-3 h-3 text-[var(--accent)]" />
                                            {repo.branch || "—"}
                                        </span>
                                    </td>
                                    <td className="py-2 px-3">
                                        {repo.kind === "submodule" && repo.submoduleStatus === "uninitialized" ? (
                                            <span className="text-amber-500 font-semibold">未初始化</span>
                                        ) : repo.dirtyCount > 0 ? (
                                            <span className="text-amber-500 font-bold">● {repo.dirtyCount} 项未提交</span>
                                        ) : (
                                            <span className="text-emerald-500 font-semibold">✔ 干净</span>
                                        )}
                                        {repo.kind === "submodule" && (repo.submoduleStatus === "drifted" || repo.submoduleStatus === "conflict") && (
                                            <span className="ml-2 text-amber-500 font-semibold">
                                                {repo.submoduleStatus === "drifted" ? "指针偏移" : "指针冲突"}
                                            </span>
                                        )}
                                        {repo.submoduleCount > 0 && repo.submoduleDrift > 0 && (
                                            <span className="ml-2 text-purple-400 font-bold">
                                                ⚠ {repo.submoduleDrift} 个子模块异常
                                            </span>
                                        )}
                                    </td>
                                    <td className="py-2 px-3 font-mono text-[11.5px]">
                                        {repo.ahead > 0 && <span className="text-emerald-500 mr-2">↑{repo.ahead}</span>}
                                        {repo.behind > 0 && <span className="text-red-500">↓{repo.behind}</span>}
                                        {repo.ahead === 0 && repo.behind === 0 && (
                                            <span className="text-[var(--text-faint)]">
                                                {repo.submoduleStatus === "uninitialized" ? "—" : "已同步"}
                                            </span>
                                        )}
                                    </td>
                                    <td className="py-2 px-3 max-w-[260px]">
                                        <div className="truncate text-[var(--text-secondary)]">
                                            {repo.lastCommitMsg || "—"}
                                        </div>
                                        <div className="text-[10.5px] text-[var(--text-faint)]">
                                            {repo.lastCommitTime || ""}
                                        </div>
                                    </td>
                                    <td className="py-2 px-3 text-right" onClick={(e) => e.stopPropagation()}>
                                        <button
                                            type="button"
                                            onClick={() => onTogglePin(repo.path)}
                                            title={repo.pinned ? "取消置顶" : "置顶"}
                                            className={`p-1 rounded hover:bg-[var(--bg-elevated)] cursor-pointer ${
                                                repo.pinned ? "text-amber-400" : "text-[var(--text-faint)]"
                                            }`}
                                        >
                                            <Pin className={`w-3.5 h-3.5${repo.pinned ? " fill-amber-400" : ""}`} />
                                        </button>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                )}
            </div>
        </div>
    );
}

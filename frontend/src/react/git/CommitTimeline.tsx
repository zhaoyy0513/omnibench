import * as React from "react";
import { GitCommitHorizontal, Link2, Search } from "lucide-react";
import { GitService } from "../../../bindings/omnibench/services";
import type { CommitItem } from "../../../bindings/omnibench/internal/gitops/models";
import { describeError } from "../../utils";
import { showToast } from "../../ui/toast-confirm";
import { Button } from "../../components/ui/Button";
import { CommitDetailDrawer } from "./CommitDetailDrawer";

const LANE_COLORS = [
    "#3b82f6", // blue
    "#10b981", // emerald
    "#a855f7", // purple
    "#f59e0b", // amber
    "#ec4899", // pink
    "#06b6d4", // cyan
    "#ef4444", // red
    "#84cc16", // lime
];

const ROW_H = 36;
const LANE_W = 14;

export interface CommitTimelineProps {
    repoPath: string;
    refreshTick: number;
    onRepoChanged: () => void;
    onOpenFileTrail?: (filePath: string) => void;
    /** Jump straight into a specific commit's detail drawer (from 文件追溯). */
    focusHash?: string | null;
    /** Notifies the parent to clear focusHash after it has been applied. */
    onCommitFocused?: () => void;
}

export function CommitTimeline({
    repoPath,
    refreshTick,
    onRepoChanged,
    onOpenFileTrail,
    focusHash,
    onCommitFocused,
}: CommitTimelineProps) {
    const [allBranches, setAllBranches] = React.useState(false);
    const [query, setQuery] = React.useState("");
    const [commits, setCommits] = React.useState<CommitItem[]>([]);
    const [hasMore, setHasMore] = React.useState(false);
    const [loading, setLoading] = React.useState(false);
    const [selectedHash, setSelectedHash] = React.useState<string | null>(null);

    // Clear stale commit selection immediately on repo change so CommitDetailDrawer
    // never queries an old repo's hash against the new repository.
    React.useEffect(() => {
        setSelectedHash(null);
        setCommits([]);
        setHasMore(false);
    }, [repoPath]);

    // Auto-open the detail drawer when jumping here from 文件追溯 (works even if
    // the commit is not yet in the loaded list — the drawer fetches by hash).
    React.useEffect(() => {
        if (focusHash) {
            setSelectedHash(focusHash);
            onCommitFocused?.();
        }
    }, [focusHash, onCommitFocused]);

    const loadPage = React.useCallback(
        async (skip: number, append: boolean) => {
            if (!repoPath) return;
            setLoading(true);
            try {
                const res = await GitService.ListCommits(repoPath, allBranches, query.trim(), skip, 60);
                const items = res.commits || [];
                setCommits((prev) => (append ? [...prev, ...items] : items));
                setHasMore(Boolean(res.hasMore));
                if (!append && items.length > 0) {
                    setSelectedHash((prev) =>
                        prev && items.some((c) => c.hash === prev) ? prev : items[0].hash,
                    );
                } else if (!append && items.length === 0) {
                    setSelectedHash(null);
                }
            } catch (err) {
                showToast(`加载提交时间线失败：${describeError(err)}`, "error");
            } finally {
                setLoading(false);
            }
        },
        [repoPath, allBranches, query],
    );

    React.useEffect(() => {
        const timer = setTimeout(() => {
            void loadPage(0, false);
        }, 140);
        return () => clearTimeout(timer);
    }, [loadPage, refreshTick]);

    const maxLanes = commits.length > 0 ? Math.min(8, Math.max(1, commits[0].maxLanes || 1)) : 1;
    const svgW = Math.max(26, maxLanes * LANE_W + 12);

    return (
        <div className="git-timeline-split" data-tour="git-timeline">
            <div className="git-timeline-list-wrap">
                {/* Filter bar */}
                <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-[var(--border)] bg-[var(--bg-surface)] shrink-0">
                    <div className="relative flex-1 max-w-[340px]">
                        <Search className="w-3.5 h-3.5 text-[var(--text-faint)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                            type="search"
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                            placeholder="搜索 Commit 提交说明…"
                            className="w-full pl-8 pr-2.5 py-1 text-[12px] rounded-lg bg-[var(--bg-surface-2)] border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--accent)]"
                        />
                    </div>
                    <label className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-secondary)] cursor-pointer select-none">
                        <input
                            type="checkbox"
                            checked={allBranches}
                            onChange={(e) => setAllBranches(e.target.checked)}
                            className="accent-[var(--accent)]"
                        />
                        <span>显示全部分支 (含远程/Tag)</span>
                    </label>
                </div>

                {/* Commit Graph Rows */}
                <div className="git-timeline-rows">
                    {loading && commits.length === 0 ? (
                        <div className="p-8 text-center text-[12px] text-[var(--text-faint)]">
                            正在加载提交时间线…
                        </div>
                    ) : commits.length === 0 ? (
                        <div className="p-8 text-center text-[12px] text-[var(--text-faint)]">
                            暂无匹配的提交记录
                        </div>
                    ) : (
                        <>
                            {commits.map((c) => {
                                const cx = 10 + Math.min(c.lane, maxLanes - 1) * LANE_W;
                                const cy = ROW_H / 2;
                                const dotColor = LANE_COLORS[c.colorIdx % LANE_COLORS.length];
                                const isActive = selectedHash === c.hash;

                                return (
                                    <div
                                        key={c.hash}
                                        onClick={() => setSelectedHash(c.hash)}
                                        className={`git-commit-row${isActive ? " active" : ""}`}
                                    >
                                        {/* SVG Branch Lane Cell */}
                                        <svg
                                            width={svgW}
                                            height={ROW_H}
                                            className="shrink-0 overflow-visible"
                                            aria-hidden="true"
                                        >
                                            {/* Passing active vertical lanes */}
                                            {(c.activeLanes || []).map((l) => {
                                                if (l >= maxLanes) return null;
                                                const x = 10 + l * LANE_W;
                                                return (
                                                    <line
                                                        key={`pass-${l}`}
                                                        x1={x}
                                                        y1={0}
                                                        x2={x}
                                                        y2={l === c.lane ? cy : ROW_H}
                                                        stroke={LANE_COLORS[l % LANE_COLORS.length]}
                                                        strokeWidth={1.75}
                                                        strokeOpacity={0.65}
                                                    />
                                                );
                                            })}
                                            {/* Outgoing edges to parents */}
                                            {(c.edges || []).map((e, ei) => {
                                                const x1 = 10 + Math.min(e.fromLane, maxLanes - 1) * LANE_W;
                                                const x2 = 10 + Math.min(e.toLane, maxLanes - 1) * LANE_W;
                                                const stroke = LANE_COLORS[e.colorIdx % LANE_COLORS.length];
                                                if (x1 === x2) {
                                                    return (
                                                        <line
                                                            key={`edge-${ei}`}
                                                            x1={x1}
                                                            y1={cy}
                                                            x2={x2}
                                                            y2={ROW_H}
                                                            stroke={stroke}
                                                            strokeWidth={1.85}
                                                        />
                                                    );
                                                }
                                                const d = `M ${x1} ${cy} C ${x1} ${ROW_H}, ${x2} ${cy}, ${x2} ${ROW_H}`;
                                                return (
                                                    <path
                                                        key={`edge-${ei}`}
                                                        d={d}
                                                        fill="none"
                                                        stroke={stroke}
                                                        strokeWidth={1.85}
                                                    />
                                                );
                                            })}
                                            {/* Commit Node Circle */}
                                            <circle
                                                cx={cx}
                                                cy={cy}
                                                r={c.parents && c.parents.length > 1 ? 4.5 : 3.8}
                                                fill={dotColor}
                                                stroke="var(--bg)"
                                                strokeWidth={1.6}
                                            />
                                        </svg>

                                        {/* Refs + Subject */}
                                        <div className="flex items-center gap-1.5 min-w-0 flex-1">
                                            {(c.refs || []).map((r, ri) => (
                                                <span
                                                    key={ri}
                                                    className={`git-ref-badge git-ref-${r.kind}`}
                                                >
                                                    {r.kind === "tag" ? "🏷 " : ""}
                                                    {r.name}
                                                </span>
                                            ))}
                                            {c.hasSubmoduleChange && (
                                                <span
                                                    className="git-kind-badge git-kind-submodule gap-0.5"
                                                    title="本次提交更新了子仓库指针"
                                                >
                                                    <Link2 className="w-2.5 h-2.5" />
                                                    子仓指针
                                                </span>
                                            )}
                                            <span className="text-[12.5px] font-medium text-[var(--text)] truncate">
                                                {c.subject}
                                            </span>
                                        </div>

                                        {/* Author + Time + Hash */}
                                        <div className="flex items-center gap-2.5 shrink-0 text-[11px] text-[var(--text-faint)]">
                                            <span className="max-w-[92px] truncate hidden sm:inline">{c.author}</span>
                                            <span className="w-[74px] text-right truncate hidden md:inline">{c.relTime}</span>
                                            <span className="font-mono text-[11px] text-[var(--text-secondary)] w-[56px] text-right">
                                                {c.shortHash}
                                            </span>
                                        </div>
                                    </div>
                                );
                            })}

                            {hasMore && (
                                <div className="p-3 text-center">
                                    <Button
                                        variant="ghost"
                                        size="xs"
                                        disabled={loading}
                                        onClick={() => void loadPage(commits.length, true)}
                                    >
                                        <GitCommitHorizontal className="w-3.5 h-3.5" />
                                        <span>{loading ? "加载中…" : "加载更多历史提交"}</span>
                                    </Button>
                                </div>
                            )}
                        </>
                    )}
                </div>
            </div>

            <CommitDetailDrawer
                repoPath={repoPath}
                commitHash={selectedHash}
                onClose={() => setSelectedHash(null)}
                onBranchCreated={onRepoChanged}
                onOpsChanged={onRepoChanged}
                onOpenFileTrail={onOpenFileTrail}
            />
        </div>
    );
}

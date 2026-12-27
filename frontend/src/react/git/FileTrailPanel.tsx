import * as React from "react";
import { FileClock, Info, Search, User } from "lucide-react";
import { GitService } from "../../../bindings/omnibench/services";
import type {
    BlameLine,
    FileHistoryEntry,
    WorkingStatus,
} from "../../../bindings/omnibench/internal/gitops/models";
import { describeError } from "../../utils";
import { showToast } from "../../ui/toast-confirm";
import { Button } from "../../components/ui/Button";

export interface FileTrailPanelProps {
    repoPath: string;
    refreshTick?: number;
    /** Pre-selected repo-relative file path (jumped here from a commit's changed file). */
    initialFile?: string | null;
    /** Jump to a commit in the timeline when a history row is clicked. */
    onOpenCommit?: (hash: string) => void;
}

/**
 * "文件追溯" — per-file evolution history (`git log --follow`) plus line-by-line
 * authorship (`git blame`) for a single repo-relative file path.
 */
export function FileTrailPanel({
    repoPath,
    refreshTick,
    initialFile,
    onOpenCommit,
}: FileTrailPanelProps) {
    const [filePath, setFilePath] = React.useState(initialFile || "");
    const [quickFiles, setQuickFiles] = React.useState<string[]>([]);
    const [history, setHistory] = React.useState<FileHistoryEntry[]>([]);
    const [blame, setBlame] = React.useState<BlameLine[]>([]);
    const [view, setView] = React.useState<"history" | "blame">("history");
    const [loading, setLoading] = React.useState(false);
    const [queried, setQueried] = React.useState("");
    const [blameError, setBlameError] = React.useState("");

    // Quick-pick list: files currently modified in the working tree.
    React.useEffect(() => {
        if (!repoPath) return;
        let cancelled = false;
        void GitService.GetWorkingStatus(repoPath)
            .then((ws: WorkingStatus) => {
                if (cancelled) return;
                const paths = [
                    ...(ws?.staged || []),
                    ...(ws?.unstaged || []),
                ]
                    .map((f) => f.path)
                    .filter((p, i, arr) => Boolean(p) && arr.indexOf(p) === i);
                setQuickFiles(paths.slice(0, 8));
            })
            .catch(() => {
                if (!cancelled) setQuickFiles([]);
            });
        return () => {
            cancelled = true;
        };
    }, [repoPath, refreshTick]);

    const runQuery = React.useCallback(
        async (rawPath: string) => {
            const path = rawPath.trim();
            if (!path) {
                showToast("请先输入或选择要追溯的文件路径");
                return;
            }
            setLoading(true);
            setBlameError("");
            try {
                const [hist, blameLines] = await Promise.all([
                    GitService.ListFileHistory(repoPath, path, 100),
                    GitService.GetFileBlame(repoPath, path).catch((err) => {
                        setBlameError(describeError(err));
                        return [] as BlameLine[];
                    }),
                ]);
                setHistory(hist || []);
                setBlame(blameLines || []);
                setQueried(path);
            } catch (err) {
                setHistory([]);
                setBlame([]);
                setQueried(path);
                showToast(`读取文件历史失败：${describeError(err)}`, "error");
            } finally {
                setLoading(false);
            }
        },
        [repoPath],
    );

    // When jumped here from a commit's changed file, auto-query it once.
    React.useEffect(() => {
        if (!initialFile) return;
        setFilePath(initialFile);
        setView("history");
        void runQuery(initialFile);
    }, [initialFile, runQuery]);

    // Reset when switching repos.
    React.useEffect(() => {
        setHistory([]);
        setBlame([]);
        setQueried("");
        setBlameError("");
    }, [repoPath]);

    return (
        <div className="git-trail-panel" data-tour="git-file-trail">
            <div className="git-panel-head">
                <div className="flex items-center gap-1.5 min-w-0">
                    <FileClock className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                    <span className="text-[12px] font-extrabold text-[var(--text)] truncate">文件追溯</span>
                    <span className="text-[10.5px] text-[var(--text-faint)] truncate">History · Blame</span>
                </div>
                <div className="flex items-center gap-0.5 shrink-0">
                    <button
                        type="button"
                        onClick={() => setView("history")}
                        className={`git-tab-btn${view === "history" ? " active" : ""}`}
                    >
                        提交历史
                    </button>
                    <button
                        type="button"
                        onClick={() => setView("blame")}
                        className={`git-tab-btn${view === "blame" ? " active" : ""}`}
                    >
                        逐行 Blame
                    </button>
                </div>
            </div>

            <div className="flex items-center gap-1.5 px-3 py-2 border-b border-[var(--border)] shrink-0">
                <div className="relative flex-1 min-w-0">
                    <Search className="w-3.5 h-3.5 text-[var(--text-faint)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                        type="text"
                        value={filePath}
                        onChange={(e) => setFilePath(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === "Enter") {
                                e.preventDefault();
                                void runQuery(filePath);
                            }
                        }}
                        placeholder="输入仓库内相对路径，例如 src/main.ts"
                        className="w-full pl-8 pr-2.5 py-1 text-[12px] rounded-lg bg-[var(--bg-surface-2)] border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--accent)] font-mono"
                    />
                </div>
                <Button
                    variant="primary"
                    size="xs"
                    disabled={loading || !filePath.trim()}
                    onClick={() => void runQuery(filePath)}
                >
                    {loading ? "查询中…" : "追溯"}
                </Button>
            </div>

            {quickFiles.length > 0 && (
                <div className="flex items-center gap-1 flex-wrap px-3 py-1.5 border-b border-[var(--border)] shrink-0">
                    <span className="text-[10.5px] text-[var(--text-faint)]">当前有改动：</span>
                    {quickFiles.map((p) => (
                        <button
                            key={p}
                            type="button"
                            onClick={() => {
                                setFilePath(p);
                                void runQuery(p);
                            }}
                            title={p}
                            className="max-w-[180px] truncate px-1.5 py-0.5 rounded text-[10.5px] font-mono bg-[var(--bg-surface-2)] border border-[var(--border)] text-[var(--text-secondary)] hover:border-[var(--accent-border)] hover:text-[var(--text)] cursor-pointer"
                        >
                            {p}
                        </button>
                    ))}
                </div>
            )}

            <div className="git-trail-body">
                {!queried ? (
                    <div className="p-6 text-center text-[11.8px] text-[var(--text-faint)] leading-relaxed">
                        输入任意文件路径（或点上方「当前有改动」的文件）后点「追溯」，
                        <br />
                        即可查看它被哪些提交改过，以及每一行代码是谁写的。
                    </div>
                ) : view === "history" ? (
                    history.length === 0 ? (
                        <div className="p-6 text-center text-[11.8px] text-[var(--text-faint)]">
                            没有找到「{queried}」的提交历史（文件可能未被 Git 跟踪或路径有误）
                        </div>
                    ) : (
                        history.map((h) => (
                            <div
                                key={h.hash}
                                onClick={() => onOpenCommit?.(h.hash)}
                                className={`git-trail-row${onOpenCommit ? " clickable" : ""}`}
                                title={onOpenCommit ? "点击在提交时间线中查看此提交" : h.hash}
                            >
                                <span className={`git-fstat git-fstat-${h.status || "M"}`}>
                                    {h.status || "M"}
                                </span>
                                <span className="font-mono text-[11px] text-[var(--accent)] shrink-0 w-[58px]">
                                    {h.shortHash}
                                </span>
                                <span className="text-[11.8px] text-[var(--text)] truncate flex-1">
                                    {h.subject}
                                </span>
                                <span className="text-[10.5px] text-[var(--text-faint)] truncate max-w-[92px] hidden sm:inline">
                                    {h.author}
                                </span>
                                <span className="text-[10.5px] text-[var(--text-faint)] shrink-0 w-[62px] text-right">
                                    {h.relTime}
                                </span>
                            </div>
                        ))
                    )
                ) : (
                    <>
                        {blameError && (
                            <div className="px-3 py-2 text-[11px] text-amber-500 break-all">
                                无法读取 Blame：{blameError}
                            </div>
                        )}
                        {blame.length === 0 && !blameError ? (
                            <div className="p-6 text-center text-[11.8px] text-[var(--text-faint)]">
                                暂无 Blame 数据
                            </div>
                        ) : (
                            blame.map((line, i) => (
                                <div key={`${line.hash}-${line.lineNo}-${i}`} className="git-blame-row">
                                    <span className="git-blame-lineno">{line.lineNo}</span>
                                    <span
                                        className="git-blame-meta"
                                        title={`${line.author} · ${line.relTime} · ${line.shortHash || line.hash.slice(0, 8)}`}
                                    >
                                        <User className="w-2.5 h-2.5 inline-block mr-0.5 opacity-70" />
                                        {line.author || "—"}
                                        <span className="git-blame-hash">{line.shortHash || line.hash.slice(0, 8)}</span>
                                    </span>
                                    <span className="git-blame-code">{line.content || " "}</span>
                                </div>
                            ))
                        )}
                    </>
                )}
            </div>

            <div className="git-guidance mx-3 mb-3">
                <Info className="w-3.5 h-3.5 text-[var(--accent)] shrink-0 mt-0.5" />
                <span>
                    <b>提交历史</b>使用 <code>git log --follow</code>，即使文件被重命名也能继续追踪；
                    <b>逐行 Blame</b> 会标出每一行最后一次改动的作者与提交，排查「这行是谁改的」时特别有用。
                </span>
            </div>
        </div>
    );
}

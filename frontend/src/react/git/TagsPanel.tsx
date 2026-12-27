import * as React from "react";
import {
    Check,
    Copy,
    Info,
    RefreshCw,
    Tag,
    Trash2,
    Upload,
} from "lucide-react";
import { GitService } from "../../../bindings/omnibench/services";
import type { TagInfo } from "../../../bindings/omnibench/internal/gitops/models";
import { copyText, describeError } from "../../utils";
import { openConfirm, showToast } from "../../ui/toast-confirm";
import { Button } from "../../components/ui/Button";
import { validateTagName } from "./gitExtras";
import { FileTrailPanel } from "./FileTrailPanel";

export interface TagsPanelProps {
    repoPath: string;
    refreshTick: number;
    onRepoChanged: () => void;
    initialFile?: string | null;
    onOpenCommit?: (hash: string) => void;
}

export function TagsPanel({
    repoPath,
    refreshTick,
    onRepoChanged,
    initialFile,
    onOpenCommit,
}: TagsPanelProps) {
    const [tags, setTags] = React.useState<TagInfo[]>([]);
    const [loading, setLoading] = React.useState(false);
    const [busy, setBusy] = React.useState(false);
    const [filter, setFilter] = React.useState("");

    // Create-tag form
    const [tagName, setTagName] = React.useState("");
    const [startPoint, setStartPoint] = React.useState("");
    const [message, setMessage] = React.useState("");
    const [copiedName, setCopiedName] = React.useState<string | null>(null);

    const loadTags = React.useCallback(async () => {
        if (!repoPath) return;
        setLoading(true);
        try {
            const list = await GitService.ListTags(repoPath);
            setTags(list || []);
        } catch (err) {
            setTags([]);
            showToast(`加载 Tag 列表失败：${describeError(err)}`, "error");
        } finally {
            setLoading(false);
        }
    }, [repoPath]);

    React.useEffect(() => {
        void loadTags();
    }, [loadTags, refreshTick]);

    React.useEffect(() => {
        setTagName("");
        setStartPoint("");
        setMessage("");
    }, [repoPath]);

    const nameError = tagName.trim() ? validateTagName(tagName) : null;
    const canCreate = Boolean(tagName.trim()) && !nameError && !busy;

    const handleCreate = async () => {
        const name = tagName.trim();
        if (!name || validateTagName(name)) return;
        setBusy(true);
        try {
            await GitService.CreateTag(repoPath, name, startPoint.trim(), message.trim());
            showToast(
                message.trim() ? `已创建附注 Tag：${name}` : `已创建轻量 Tag：${name}`,
                "success",
            );
            setTagName("");
            setStartPoint("");
            setMessage("");
            await loadTags();
            onRepoChanged();
        } catch (err) {
            showToast(`创建 Tag 失败：${describeError(err)}`, "error");
        } finally {
            setBusy(false);
        }
    };

    const handleDelete = (tag: TagInfo) => {
        openConfirm(
            `删除本地 Tag「${tag.name}」？`,
            `将删除本地标签「${tag.name}」（不会自动删除远程已推送的同名标签）。`,
            () => {
                setBusy(true);
                void GitService.DeleteTag(repoPath, tag.name)
                    .then(() => {
                        showToast(`已删除 Tag：${tag.name}`, "success");
                        return loadTags();
                    })
                    .catch((err) => showToast(`删除 Tag 失败：${describeError(err)}`, "error"))
                    .finally(() => setBusy(false));
            },
        );
    };

    const handlePush = async (name: string) => {
        setBusy(true);
        try {
            await GitService.PushTag(repoPath, name);
            showToast(name === "--all" ? "已推送全部 Tag 到 origin" : `已推送 Tag ${name} 到 origin`, "success");
            onRepoChanged();
        } catch (err) {
            showToast(`推送 Tag 失败：${describeError(err)}`, "error");
        } finally {
            setBusy(false);
        }
    };

    const handleCopy = (name: string) => {
        if (copyText(name)) {
            setCopiedName(name);
            showToast(`已复制 Tag 名称：${name}`, "success");
            setTimeout(() => setCopiedName(null), 1200);
        }
    };

    const q = filter.trim().toLowerCase();
    const visibleTags = q
        ? tags.filter(
              (t) =>
                  t.name.toLowerCase().includes(q) ||
                  (t.subject || "").toLowerCase().includes(q) ||
                  (t.commit || "").toLowerCase().includes(q),
          )
        : tags;

    return (
        <div className="git-tags-split" data-tour="git-tags">
            {/* Left: Tag management */}
            <div className="git-tags-pane">
                <div className="git-panel-head">
                    <div className="flex items-center gap-1.5 min-w-0">
                        <Tag className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                        <span className="text-[12px] font-extrabold text-[var(--text)] truncate">
                            Tag 标签 ({tags.length})
                        </span>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                        <Button
                            variant="ghost"
                            size="xs"
                            disabled={busy || tags.length === 0}
                            onClick={() => void handlePush("--all")}
                            title="把所有本地 Tag 推送到 origin"
                        >
                            <Upload className="w-3.5 h-3.5" />
                            <span>推送全部</span>
                        </Button>
                        <Button
                            variant="ghost"
                            size="xs"
                            disabled={loading}
                            onClick={() => void loadTags()}
                            title="刷新 Tag 列表"
                        >
                            <RefreshCw className={`w-3.5 h-3.5${loading ? " animate-spin" : ""}`} />
                        </Button>
                    </div>
                </div>

                {/* Create form */}
                <div className="px-3 py-2.5 border-b border-[var(--border)] flex flex-col gap-2 shrink-0">
                    <div className="flex items-center gap-1.5">
                        <input
                            type="text"
                            value={tagName}
                            onChange={(e) => setTagName(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                    e.preventDefault();
                                    void handleCreate();
                                }
                            }}
                            placeholder="新 Tag 名称，如 v1.2.0"
                            className="flex-1 min-w-0 px-2.5 py-1.5 text-[12px] font-mono rounded-lg bg-[var(--bg-surface-2)] border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--accent)]"
                        />
                        <Button variant="primary" size="xs" disabled={!canCreate} onClick={() => void handleCreate()}>
                            <Tag className="w-3.5 h-3.5" />
                            <span>创建</span>
                        </Button>
                    </div>
                    {nameError && (
                        <div className="text-[11px] text-red-400">{nameError}</div>
                    )}
                    <div className="flex items-center gap-1.5">
                        <input
                            type="text"
                            value={startPoint}
                            onChange={(e) => setStartPoint(e.target.value)}
                            placeholder="起点（留空=当前 HEAD，可填分支 / Hash）"
                            className="flex-1 min-w-0 px-2.5 py-1.5 text-[11.5px] font-mono rounded-lg bg-[var(--bg-surface-2)] border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--accent)]"
                        />
                    </div>
                    <input
                        type="text"
                        value={message}
                        onChange={(e) => setMessage(e.target.value)}
                        placeholder="附注说明（留空=轻量 Tag；填写=带说明的附注 Tag）"
                        className="w-full px-2.5 py-1.5 text-[11.5px] rounded-lg bg-[var(--bg-surface-2)] border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--accent)]"
                    />
                    <div className="git-guidance">
                        <Info className="w-3.5 h-3.5 text-[var(--accent)] shrink-0 mt-0.5" />
                        <span>
                            Tag 是给某个提交贴上的「版本书签」，常用于标记发布版本（如 <code>v1.2.0</code>）。
                            轻量 Tag 只是一个指针；填写说明会创建<b>附注 Tag</b>（含作者、时间与说明）。
                            创建后记得点右侧「推送」把 Tag 上传到远程仓库，队友才能看到。
                        </span>
                    </div>
                </div>

                {/* Filter */}
                {tags.length > 0 && (
                    <div className="px-3 py-1.5 border-b border-[var(--border)] shrink-0">
                        <input
                            type="search"
                            value={filter}
                            onChange={(e) => setFilter(e.target.value)}
                            placeholder="筛选 Tag 名称 / 说明…"
                            className="w-full px-2.5 py-1 text-[11.5px] rounded-lg bg-[var(--bg-surface-2)] border border-[var(--border)] text-[var(--text)] outline-none focus:border-[var(--accent)]"
                        />
                    </div>
                )}

                {/* Tag list */}
                <div className="git-tags-list">
                    {loading && tags.length === 0 ? (
                        <div className="p-6 text-center text-[11.8px] text-[var(--text-faint)]">
                            正在加载 Tag…
                        </div>
                    ) : visibleTags.length === 0 ? (
                        <div className="p-6 text-center text-[11.8px] text-[var(--text-faint)] leading-relaxed">
                            {tags.length === 0
                                ? "还没有任何 Tag。在上方输入名称（如 v1.0.0）即可创建第一个版本标签。"
                                : "没有匹配的 Tag"}
                        </div>
                    ) : (
                        visibleTags.map((t) => (
                            <div key={t.name} className="git-tag-row group">
                                <span className="git-tag-icon">🏷</span>
                                <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-1.5 min-w-0">
                                        <span className="font-mono text-[12px] font-bold text-[var(--text)] truncate">
                                            {t.name}
                                        </span>
                                        {t.isAnnotated && (
                                            <span className="git-kind-badge git-kind-parent shrink-0">附注</span>
                                        )}
                                    </div>
                                    <div className="text-[10.5px] text-[var(--text-faint)] truncate">
                                        {t.commit}
                                        {t.subject ? ` · ${t.subject}` : ""}
                                    </div>
                                </div>
                                <div className="flex items-center gap-0.5 shrink-0">
                                    <button
                                        type="button"
                                        onClick={() => handleCopy(t.name)}
                                        title="复制 Tag 名称"
                                        className="p-1 rounded text-[var(--text-faint)] hover:text-[var(--text)] cursor-pointer"
                                    >
                                        {copiedName === t.name ? (
                                            <Check className="w-3 h-3 text-emerald-500" />
                                        ) : (
                                            <Copy className="w-3 h-3" />
                                        )}
                                    </button>
                                    <button
                                        type="button"
                                        disabled={busy}
                                        onClick={() => void handlePush(t.name)}
                                        title="推送此 Tag 到 origin"
                                        className="p-1 rounded text-[var(--text-faint)] hover:text-[var(--accent)] cursor-pointer disabled:opacity-40"
                                    >
                                        <Upload className="w-3 h-3" />
                                    </button>
                                    <button
                                        type="button"
                                        disabled={busy}
                                        onClick={() => handleDelete(t)}
                                        title="删除本地 Tag"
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

            {/* Right: File history + blame */}
            <FileTrailPanel
                repoPath={repoPath}
                refreshTick={refreshTick}
                initialFile={initialFile}
                onOpenCommit={onOpenCommit}
            />
        </div>
    );
}

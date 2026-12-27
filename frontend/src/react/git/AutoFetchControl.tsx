import * as React from "react";
import { CloudDownload, Info, RefreshCw } from "lucide-react";
import { Events } from "@wailsio/runtime";
import { GitAutofetch } from "../../../bindings/events";
import { GitService } from "../../../bindings/omnibench/services";
import type { GitFetchStatus } from "../../../bindings/omnibench/services/models";
import { describeError } from "../../utils";
import { showToast } from "../../ui/toast-confirm";
import { parseBehindEntries, summarizeAutoFetch } from "./gitExtras";

const ENABLED_KEY = "omnibench:git-autofetch-enabled-v1";
const INTERVAL_KEY = "omnibench:git-autofetch-interval-v1";

const INTERVAL_OPTIONS: { label: string; sec: number }[] = [
    { label: "每 5 分钟", sec: 300 },
    { label: "每 10 分钟", sec: 600 },
    { label: "每 30 分钟", sec: 1800 },
    { label: "每 60 分钟", sec: 3600 },
];

function readEnabled(): boolean {
    try {
        return localStorage.getItem(ENABLED_KEY) === "1";
    } catch {
        return false;
    }
}

function readInterval(): number {
    try {
        const raw = Number(localStorage.getItem(INTERVAL_KEY));
        if (INTERVAL_OPTIONS.some((o) => o.sec === raw)) return raw;
    } catch {
        // Ignore
    }
    return 600;
}

function persist(key: string, value: string) {
    try {
        localStorage.setItem(key, value);
    } catch {
        // Ignore quota errors
    }
}

/**
 * Background auto-fetch setting + last-cycle status, shown in the Git top bar.
 * The backend (`StartAutoFetch` / `GetAutoFetchStatus` + `git:autofetch` event)
 * owns the actual periodic fetch; this only toggles and visualizes it.
 */
export function AutoFetchControl() {
    const [enabled, setEnabled] = React.useState<boolean>(readEnabled);
    const [intervalSec, setIntervalSec] = React.useState<number>(readInterval);
    const [status, setStatus] = React.useState<GitFetchStatus | null>(null);
    const [open, setOpen] = React.useState(false);
    const [busy, setBusy] = React.useState(false);
    const [refreshing, setRefreshing] = React.useState(false);

    const refreshStatus = React.useCallback(async (silent = true) => {
        if (!silent) setRefreshing(true);
        try {
            const st = await GitService.GetAutoFetchStatus();
            setStatus(st || null);
        } catch {
            // Transient errors are non-fatal for a background status chip
        } finally {
            if (!silent) setRefreshing(false);
        }
    }, []);

    // Apply persisted config on mount (replaces any previous schedule).
    React.useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                await GitService.StartAutoFetch(enabled ? intervalSec : 0);
            } catch (err) {
                if (!cancelled) showToast(`启动自动拉取失败：${describeError(err)}`, "error");
            }
            if (!cancelled) await refreshStatus(true);
        })();
        return () => {
            cancelled = true;
        };
        // Only run once on mount; toggles re-apply explicitly below.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Poll the last-cycle summary, and react to backend-pushed behind events.
    React.useEffect(() => {
        const timer = window.setInterval(() => void refreshStatus(true), 25_000);
        const off = Events.On(GitAutofetch, (ev: { data?: GitFetchStatus }) => {
            if (ev?.data) {
                setStatus(ev.data);
                const entries = parseBehindEntries(ev.data.behind);
                if (entries.length > 0) {
                    showToast(
                        `自动拉取发现 ${entries.length} 个仓库落后远端，记得 Pull 更新`,
                        "neutral",
                    );
                }
            } else {
                void refreshStatus(true);
            }
        });
        return () => {
            window.clearInterval(timer);
            off?.();
        };
    }, [refreshStatus]);

    // Close popover on outside click.
    React.useEffect(() => {
        if (!open) return;
        const close = () => setOpen(false);
        window.addEventListener("click", close);
        return () => window.removeEventListener("click", close);
    }, [open]);

    const applyAutoFetch = async (nextEnabled: boolean, nextInterval: number) => {
        setBusy(true);
        try {
            await GitService.StartAutoFetch(nextEnabled ? nextInterval : 0);
            setEnabled(nextEnabled);
            persist(ENABLED_KEY, nextEnabled ? "1" : "0");
            persist(INTERVAL_KEY, String(nextInterval));
            showToast(
                nextEnabled
                    ? `已开启后台自动拉取（每 ${Math.round(nextInterval / 60)} 分钟 Fetch 全部仓库）`
                    : "已关闭后台自动拉取",
                "success",
            );
            await refreshStatus(true);
        } catch (err) {
            showToast(`设置自动拉取失败：${describeError(err)}`, "error");
        } finally {
            setBusy(false);
        }
    };

    const behindEntries = parseBehindEntries(status?.behind);
    const headline = status ? summarizeAutoFetch(status) : enabled ? "等待首次自动拉取…" : "自动拉取未开启";

    return (
        <div className="relative" onClick={(e) => e.stopPropagation()} data-tour="git-autofetch">
            <button
                type="button"
                onClick={() => {
                    setOpen((v) => !v);
                    void refreshStatus(true);
                }}
                title="后台定时自动 Fetch 全部仓库并提示落后数量"
                className={`git-autofetch-chip${enabled ? " on" : ""}${behindEntries.length > 0 ? " warn" : ""}`}
            >
                <CloudDownload className="w-3.5 h-3.5" />
                <span>自动拉取{enabled ? " · 开" : " · 关"}</span>
                {behindEntries.length > 0 && (
                    <span className="git-autofetch-badge">{behindEntries.length}</span>
                )}
            </button>

            {open && (
                <div className="git-autofetch-pop" role="dialog" aria-label="自动拉取设置与状态">
                    <div className="flex items-center justify-between gap-2">
                        <span className="text-[12px] font-extrabold text-[var(--text)]">后台自动拉取</span>
                        <label className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-secondary)] cursor-pointer select-none">
                            <input
                                type="checkbox"
                                checked={enabled}
                                disabled={busy}
                                onChange={(e) => void applyAutoFetch(e.target.checked, intervalSec)}
                                className="accent-[var(--accent)]"
                            />
                            <span>{enabled ? "已开启" : "已关闭"}</span>
                        </label>
                    </div>

                    <div className="flex items-center gap-2">
                        <span className="text-[11.5px] text-[var(--text-muted)]">间隔</span>
                        <select
                            value={intervalSec}
                            disabled={busy || !enabled}
                            onChange={(e) => {
                                const next = Number(e.target.value);
                                setIntervalSec(next);
                                if (enabled) void applyAutoFetch(true, next);
                                else persist(INTERVAL_KEY, String(next));
                            }}
                            className="flex-1 px-2 py-1 rounded-md text-[11.5px] bg-[var(--bg-surface-2)] border border-[var(--border)] text-[var(--text)]"
                        >
                            {INTERVAL_OPTIONS.map((o) => (
                                <option key={o.sec} value={o.sec}>
                                    {o.label}
                                </option>
                            ))}
                        </select>
                    </div>

                    <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                            <div className="text-[11.5px] font-semibold text-[var(--text-secondary)]">
                                {headline}
                            </div>
                            {status?.lastRun && (
                                <div className="text-[10.5px] text-[var(--text-faint)] mt-0.5">
                                    上次执行：{status.lastRun}
                                </div>
                            )}
                            {status?.error && (
                                <div className="text-[10.5px] text-red-400 mt-0.5 break-all">
                                    最近错误：{status.error}
                                </div>
                            )}
                        </div>
                        <button
                            type="button"
                            onClick={() => void refreshStatus(false)}
                            title="刷新自动拉取状态"
                            className="p-1 rounded text-[var(--text-faint)] hover:text-[var(--text)] cursor-pointer shrink-0"
                        >
                            <RefreshCw className={`w-3.5 h-3.5${refreshing ? " animate-spin" : ""}`} />
                        </button>
                    </div>

                    {behindEntries.length > 0 && (
                        <div className="git-autofetch-list">
                            {behindEntries.map((entry, i) => (
                                <div key={i} className="flex items-center gap-1.5 text-[11px]">
                                    <span className="text-red-400 font-bold shrink-0">↓</span>
                                    <span className="font-semibold text-[var(--text)] truncate">{entry.repo}</span>
                                    {entry.branch && (
                                        <span className="font-mono text-[10.5px] text-[var(--text-faint)] truncate">
                                            ({entry.branch})
                                        </span>
                                    )}
                                    {entry.count > 0 && (
                                        <span className="text-red-400 shrink-0">落后 {entry.count}</span>
                                    )}
                                </div>
                            ))}
                        </div>
                    )}

                    <div className="git-guidance">
                        <Info className="w-3.5 h-3.5 text-[var(--accent)] shrink-0 mt-0.5" />
                        <span>
                            开启后，OmniBench 会在后台按设定间隔自动对所有仓库执行 <b>git fetch</b>（只更新远端信息、不会改动你的工作区），
                            发现落后提交时会在这里和提示条中提醒你，再由你手动 Pull，安全无副作用。
                        </span>
                    </div>
                </div>
            )}
        </div>
    );
}

import * as React from "react";
import {
    ArrowUpRight,
    ClipboardList,
    Download,
    GitCommitHorizontal,
    Hash,
    Link2,
    Pin,
    RefreshCw,
} from "lucide-react";
import { GitService } from "../../../bindings/omnibench/services";
import type { SubmoduleInfo } from "../../../bindings/omnibench/internal/gitops/models";
import { describeError } from "../../utils";
import { openConfirm, showToast } from "../../ui/toast-confirm";
import { Button } from "../../components/ui/Button";

export interface SubmodulePanelProps {
    parentPath: string;
    refreshTick: number;
    onJumpToSubmodule: (absPath: string) => void;
    onOpenManifestSync: () => void;
    onRepoChanged: () => void;
}

export function SubmodulePanel({
    parentPath,
    refreshTick,
    onJumpToSubmodule,
    onOpenManifestSync,
    onRepoChanged,
}: SubmodulePanelProps) {
    const [subs, setSubs] = React.useState<SubmoduleInfo[]>([]);
    const [loading, setLoading] = React.useState(false);
    const [busy, setBusy] = React.useState(false);

    const loadSubs = React.useCallback(async () => {
        if (!parentPath) return;
        setLoading(true);
        try {
            const list = await GitService.ListSubmodules(parentPath);
            setSubs(list || []);
        } catch (err) {
            showToast(`读取子仓库列表失败：${describeError(err)}`, "error");
        } finally {
            setLoading(false);
        }
    }, [parentPath]);

    React.useEffect(() => {
        void loadSubs();
    }, [loadSubs, refreshTick]);

    const runAction = async (label: string, fn: () => Promise<unknown>) => {
        setBusy(true);
        try {
            await fn();
            showToast(`✔ ${label}完成`, "success");
            await loadSubs();
            onRepoChanged();
        } catch (err) {
            const msg = describeError(err);
            if (msg.toLowerCase().includes("index.lock")) {
                openConfirm(
                    "检测到残留的 Git 锁文件 (index.lock)",
                    `${label}失败，因为父仓或子仓库存在锁文件：\n${msg}\n\n若确认当前没有其他 Git 进程正在运行，点击确认可一键清理残留的 index.lock 并重试该操作。`,
                    () => {
                        void GitService.CleanStaleLocks(parentPath)
                            .then((removed) => {
                                showToast(
                                    removed > 0
                                        ? `已清理 ${removed} 个残留 index.lock，正在重试「${label}」…`
                                        : "未发现可清理的 index.lock，请稍后再试",
                                    removed > 0 ? "success" : "error",
                                );
                                if (removed > 0) {
                                    void runAction(label, fn);
                                }
                            })
                            .catch((cleanErr) => showToast(`清理锁文件失败：${describeError(cleanErr)}`, "error"));
                    },
                );
                return;
            }
            showToast(`${label}失败：${msg}`, "error");
        } finally {
            setBusy(false);
        }
    };

    const handleCheckoutHash = (s: SubmoduleInfo) => {
        const ref = window.prompt(
            `输入子仓库「${s.name}」要拉取并切换的目标 Git Hash、分支或 Tag（例如 ba4e05d 或 dev）：`,
            s.parentCommit || "",
        );
        if (!ref || !ref.trim()) return;
        void runAction(`子仓 ${s.name} 按 ${ref.trim()} 拉取切换`, () =>
            GitService.CheckoutRef(s.absPath, ref.trim()),
        );
    };

    const statusBadge = (s: SubmoduleInfo) => {
        switch (s.status) {
            case "aligned":
                return <span className="git-sub-pill aligned">✓ 已对齐父仓指针</span>;
            case "drifted":
                return <span className="git-sub-pill drifted">⚠ 指针偏移（可 Pin 到父仓或回退对齐）</span>;
            case "uninitialized":
                return <span className="git-sub-pill uninitialized">○ 未初始化</span>;
            case "conflict":
                return <span className="git-sub-pill conflict">✖ 合并冲突</span>;
            default:
                return <span className="git-sub-pill">{s.status}</span>;
        }
    };

    return (
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden p-4 gap-3" data-tour="git-submodules">
            <div className="flex items-center justify-between gap-2 flex-wrap shrink-0">
                <div>
                    <div className="text-[13.5px] font-extrabold text-[var(--text)] flex items-center gap-1.5">
                        <Link2 className="w-4 h-4 text-purple-400" />
                        <span>Submodule 子仓库指针锁定 (Pin) 与一键同步</span>
                    </div>
                    <div className="text-[11.5px] text-[var(--text-faint)] mt-0.5">
                        提示：仅在父仓库执行普通 git pull 不会自动更新子仓库工作目录；点「父仓 Pull + 递归同步」可一步拉取父仓并将所有嵌套子仓切到最新指针
                    </div>
                </div>

                <div className="flex items-center gap-1.5 flex-wrap">
                    <Button
                        variant="primary"
                        size="xs"
                        disabled={busy}
                        onClick={() =>
                            void runAction("父仓拉取并递归同步全部子仓", () =>
                                GitService.PullWithSubmodules(parentPath),
                            )
                        }
                        title="先执行父仓 git pull，再递归执行 git submodule update --init --recursive"
                    >
                        <Download className="w-3.5 h-3.5" />
                        <span>父仓 Pull + 递归同步子仓</span>
                    </Button>
                    <Button
                        variant="secondary"
                        size="xs"
                        disabled={busy}
                        onClick={onOpenManifestSync}
                        title="粘贴远端服务版本清单，本地/AI 解析并按 Git Hash 批量拉取"
                    >
                        <ClipboardList className="w-3.5 h-3.5" />
                        <span>粘贴清单按 Hash 拉取</span>
                    </Button>
                    <Button
                        variant="ghost"
                        size="xs"
                        disabled={busy}
                        onClick={() =>
                            void runAction("初始化并对齐全部子仓", () => GitService.SubmoduleInitUpdate(parentPath))
                        }
                        title="执行 git submodule update --init --recursive"
                    >
                        <span>对齐全部子仓</span>
                    </Button>
                    <Button
                        variant="ghost"
                        size="xs"
                        disabled={busy}
                        onClick={() =>
                            void runAction("批量拉取子仓最新代码", () => GitService.SubmodulePullAll(parentPath))
                        }
                        title="并发安全拉取所有已初始化子仓库的远端最新提交（自动跳过脏仓）"
                    >
                        <RefreshCw className={`w-3.5 h-3.5${busy ? " animate-spin" : ""}`} />
                        <span>批量 Pull 子仓</span>
                    </Button>
                </div>
            </div>

            <div className="flex-1 min-h-0 overflow-auto rounded-xl border border-[var(--border)] bg-[var(--bg-surface)]">
                {loading && subs.length === 0 ? (
                    <div className="p-8 text-center text-[12px] text-[var(--text-faint)]">
                        正在读取子仓库指针状态…
                    </div>
                ) : subs.length === 0 ? (
                    <div className="p-10 text-center text-[12.5px] text-[var(--text-faint)]">
                        当前仓库的 .gitmodules 中未声明任何 Git Submodule 子仓库。
                    </div>
                ) : (
                    <table className="w-full text-left border-collapse text-[12px]">
                        <thead className="sticky top-0 bg-[var(--bg-surface-2)] border-b border-[var(--border)] text-[11px] text-[var(--text-faint)]">
                            <tr>
                                <th className="py-2 px-3">子仓库 / 相对路径</th>
                                <th className="py-2 px-3">当前分支 & Commit</th>
                                <th className="py-2 px-3">父仓锁定指针 (Pin)</th>
                                <th className="py-2 px-3">对齐状态</th>
                                <th className="py-2 px-3 text-right">快捷操作</th>
                            </tr>
                        </thead>
                        <tbody>
                            {subs.map((s) => (
                                <tr key={s.relPath} className="border-b border-[var(--border)] hover:bg-[var(--bg-surface-2)]">
                                    <td className="py-2.5 px-3">
                                        <div className="font-bold text-[var(--text)]">{s.name}</div>
                                        <div className="text-[11px] font-mono text-[var(--text-faint)]">{s.relPath}</div>
                                    </td>
                                    <td className="py-2.5 px-3 font-mono text-[11.5px]">
                                        <div className="text-[var(--text)]">{s.currentBranch || "未初始化"}</div>
                                        <div className="text-[var(--text-faint)] flex items-center gap-1.5">
                                            <GitCommitHorizontal className="w-3 h-3" />
                                            <span>{s.currentCommit || "—"}</span>
                                            {s.dirtyCount > 0 && (
                                                <span className="text-amber-500 font-bold">●{s.dirtyCount} 脏</span>
                                            )}
                                        </div>
                                    </td>
                                    <td className="py-2.5 px-3 font-mono text-[11.5px] text-purple-400 font-bold">
                                        {s.parentCommit || "—"}
                                    </td>
                                    <td className="py-2.5 px-3">{statusBadge(s)}</td>
                                    <td className="py-2.5 px-3 text-right">
                                        <div className="inline-flex items-center gap-1 flex-wrap justify-end">
                                            {s.status === "drifted" && (
                                                <>
                                                    <Button
                                                        variant="primary"
                                                        size="xs"
                                                        disabled={busy}
                                                        onClick={() =>
                                                            void runAction(
                                                                `已将 ${s.name} 新指针暂存到父仓`,
                                                                () => GitService.SubmodulePinToParent(parentPath, s.relPath),
                                                            )
                                                        }
                                                        title="把子仓库当前最新 Commit 锁定(Pin)并暂存到父仓库，随后在父仓提交即可"
                                                    >
                                                        <Pin className="w-3 h-3" />
                                                        <span>Pin 新指针到父仓</span>
                                                    </Button>
                                                    <Button
                                                        variant="ghost"
                                                        size="xs"
                                                        disabled={busy}
                                                        onClick={() => {
                                                            openConfirm(
                                                                "回退对齐到父仓锁定指针？",
                                                                `将把子仓库「${s.name}」的 HEAD 切换回父仓记录的 ${s.parentCommit}。`,
                                                                () =>
                                                                    void runAction(
                                                                        `对齐子仓 ${s.name}`,
                                                                        () => GitService.SubmoduleSyncPin(parentPath, s.relPath),
                                                                    ),
                                                            );
                                                        }}
                                                    >
                                                        <span>对齐父仓</span>
                                                    </Button>
                                                </>
                                            )}
                                            {s.status === "uninitialized" && (
                                                <Button
                                                    variant="secondary"
                                                    size="xs"
                                                    disabled={busy}
                                                    onClick={() =>
                                                        void runAction(
                                                            `初始化子仓 ${s.name}`,
                                                            () => GitService.SubmoduleSyncPin(parentPath, s.relPath),
                                                        )
                                                    }
                                                >
                                                    <span>初始化</span>
                                                </Button>
                                            )}
                                            {s.status !== "uninitialized" && (
                                                <>
                                                    <Button
                                                        variant="ghost"
                                                        size="xs"
                                                        disabled={busy}
                                                        onClick={() => handleCheckoutHash(s)}
                                                        title="输入指定 Commit Hash、分支或 Tag 拉取并切换"
                                                    >
                                                        <Hash className="w-3 h-3" />
                                                        <span>按 Hash 拉取</span>
                                                    </Button>
                                                    <Button
                                                        variant="ghost"
                                                        size="xs"
                                                        onClick={() => onJumpToSubmodule(s.absPath)}
                                                        title="直接进入该子仓库查看时间线与改动"
                                                    >
                                                        <span>进入</span>
                                                        <ArrowUpRight className="w-3 h-3" />
                                                    </Button>
                                                </>
                                            )}
                                        </div>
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

import * as React from "react";
import { DownloadCloud, FolderOpen, GitBranch, X } from "lucide-react";
import { GitService, SettingsService } from "../../../bindings/omnibench/services";
import { describeError } from "../../utils";
import { showToast } from "../../ui/toast-confirm";
import { Button } from "../../components/ui/Button";

export interface CloneRepoModalProps {
    open: boolean;
    onClose: () => void;
    onCloned: (clonedPath: string) => void;
}

function inferFolderFromUrl(url: string): string {
    const clean = url.trim().replace(/[/\\]+$/, "").replace(/\.git$/i, "");
    const idx = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf(":"));
    return idx >= 0 && idx + 1 < clean.length ? clean.slice(idx + 1) : "";
}

export function CloneRepoModal({ open, onClose, onCloned }: CloneRepoModalProps) {
    const [repoUrl, setRepoUrl] = React.useState("");
    const [parentDir, setParentDir] = React.useState("");
    const [folderName, setFolderName] = React.useState("");
    const [branch, setBranch] = React.useState("");
    const [recursive, setRecursive] = React.useState(true);
    const [cloning, setCloning] = React.useState(false);

    if (!open) return null;

    const inferredName = inferFolderFromUrl(repoUrl);
    const finalName = folderName.trim() || inferredName;

    const handlePickDir = async () => {
        try {
            const picked = await SettingsService.PickDirectory("选择克隆仓库的存放目录", parentDir);
            if (picked) setParentDir(picked);
        } catch (err) {
            showToast(describeError(err), "error");
        }
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!repoUrl.trim()) {
            showToast("请输入 Git 仓库地址（HTTPS 或 SSH）", "error");
            return;
        }
        if (!parentDir.trim()) {
            showToast("请选择本地存放目录", "error");
            return;
        }
        setCloning(true);
        try {
            const dest = await GitService.CloneRepo(
                repoUrl.trim(),
                parentDir.trim(),
                folderName.trim(),
                branch.trim(),
                recursive,
            );
            showToast(`✔ 克隆完成：${dest}`, "success");
            setRepoUrl("");
            setFolderName("");
            setBranch("");
            onCloned(dest);
        } catch (err) {
            showToast(`克隆失败：${describeError(err)}`, "error");
        } finally {
            setCloning(false);
        }
    };

    return (
        <div
            className="modal-overlay"
            style={{ zIndex: 250 }}
            onClick={(e) => {
                if (e.target === e.currentTarget && !cloning) onClose();
            }}
        >
            <div className="modal" style={{ maxWidth: 520 }}>
                <div className="modal-head">
                    <div className="flex items-center gap-2">
                        <DownloadCloud className="w-4 h-4 text-[var(--accent)]" />
                        <h2>从 Git 地址克隆仓库</h2>
                    </div>
                    <button
                        type="button"
                        disabled={cloning}
                        onClick={onClose}
                        className="icon-btn icon-btn-sm"
                    >
                        <X className="w-4 h-4" />
                    </button>
                </div>

                <form onSubmit={(e) => void handleSubmit(e)}>
                    <div className="modal-body flex flex-col gap-3">
                        <label className="field">
                            <span>Git 仓库地址（HTTPS 或 SSH）</span>
                            <input
                                type="text"
                                value={repoUrl}
                                disabled={cloning}
                                onChange={(e) => setRepoUrl(e.target.value)}
                                placeholder="例如 https://github.com/org/repo.git 或 git@host:org/repo.git"
                                autoFocus
                                required
                            />
                        </label>

                        <label className="field">
                            <span>本地存放父目录</span>
                            <div className="field-inline">
                                <input
                                    type="text"
                                    value={parentDir}
                                    disabled={cloning}
                                    onChange={(e) => setParentDir(e.target.value)}
                                    placeholder="例如 C:\projects"
                                    required
                                />
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="xs"
                                    disabled={cloning}
                                    onClick={() => void handlePickDir()}
                                >
                                    <FolderOpen className="w-3.5 h-3.5" />
                                    <span>浏览…</span>
                                </Button>
                            </div>
                        </label>

                        <div className="field-row">
                            <label className="field">
                                <span>文件夹名称（留空自动推导）</span>
                                <input
                                    type="text"
                                    value={folderName}
                                    disabled={cloning}
                                    onChange={(e) => setFolderName(e.target.value)}
                                    placeholder={inferredName || "例如 my-service"}
                                />
                            </label>
                            <label className="field">
                                <span>指定分支（可选，留空拉默认分支）</span>
                                <input
                                    type="text"
                                    value={branch}
                                    disabled={cloning}
                                    onChange={(e) => setBranch(e.target.value)}
                                    placeholder="例如 main 或 dev"
                                />
                            </label>
                        </div>

                        <label className="inline-flex items-start gap-2 text-[12px] text-[var(--text-secondary)] cursor-pointer select-none leading-snug">
                            <input
                                type="checkbox"
                                checked={recursive}
                                disabled={cloning}
                                onChange={(e) => setRecursive(e.target.checked)}
                                className="accent-[var(--accent)] mt-0.5"
                            />
                            <span>
                                递归克隆全部子仓库（<code className="mono">--recursive</code>）
                                <span className="block text-[11px] text-[var(--text-faint)] mt-0.5">
                                    若该仓库不包含子仓库，Git 会自动跳过、无任何副作用，放心保持勾选即可
                                </span>
                            </span>
                        </label>

                        {parentDir.trim() && finalName && (
                            <div className="text-[11.5px] font-mono text-[var(--text-faint)] px-2.5 py-1.5 rounded-lg bg-[var(--bg-surface-2)] border border-[var(--border)] truncate">
                                目标路径：{parentDir.replace(/[\\/]+$/, "")}\{finalName}
                            </div>
                        )}
                    </div>

                    <div className="modal-foot">
                        <Button type="button" variant="ghost" size="sm" disabled={cloning} onClick={onClose}>
                            取消
                        </Button>
                        <Button type="submit" variant="primary" size="sm" disabled={cloning}>
                            <GitBranch className="w-3.5 h-3.5" />
                            <span>{cloning ? "正在克隆仓库（请稍候）…" : "开始克隆并打开"}</span>
                        </Button>
                    </div>
                </form>
            </div>
        </div>
    );
}

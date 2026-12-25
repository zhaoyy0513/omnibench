import * as React from "react";
import { Copy, Check } from "lucide-react";
import { copyText } from "../../utils";
import { showToast } from "../../ui/toast-confirm";
import { Button } from "../../components/ui/Button";

export interface DiffViewerProps {
    diff: string;
    loading?: boolean;
    emptyText?: string;
    title?: string;
}

export function DiffViewer({
    diff,
    loading = false,
    emptyText = "点击左侧文件查看具体代码 Diff 改动",
    title,
}: DiffViewerProps) {
    const [copied, setCopied] = React.useState(false);

    const lines = React.useMemo(() => {
        if (!diff) return [];
        return diff.replace(/\r\n/g, "\n").split("\n");
    }, [diff]);

    const handleCopy = () => {
        if (!diff) return;
        if (copyText(diff)) {
            setCopied(true);
            showToast("Diff 内容已复制", "success");
            setTimeout(() => setCopied(false), 1400);
        }
    };

    if (loading) {
        return (
            <div className="flex-1 flex items-center justify-center text-[12px] text-[var(--text-faint)]">
                正在加载 Diff…
            </div>
        );
    }

    if (!diff || !diff.trim()) {
        return (
            <div className="flex-1 flex items-center justify-center text-[12px] text-[var(--text-faint)] p-4 text-center">
                {emptyText}
            </div>
        );
    }

    return (
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            {title && (
                <div className="flex items-center justify-between px-3 py-1.5 border-b border-[var(--border)] bg-[var(--bg-surface-2)] shrink-0">
                    <span className="text-[11.5px] font-mono font-bold text-[var(--text-secondary)] truncate">
                        {title}
                    </span>
                    <Button variant="ghost" size="xs" onClick={handleCopy}>
                        {copied ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
                        <span>复制 Diff</span>
                    </Button>
                </div>
            )}
            <div className="git-diff-box">
                {lines.map((line, i) => {
                    let cls = "git-diff-line";
                    if (line.startsWith("diff --git") || line.startsWith("index ") || line.startsWith("--- ") || line.startsWith("+++ ")) {
                        cls += " meta";
                    } else if (line.startsWith("@@")) {
                        cls += " hunk";
                    } else if (line.startsWith("+")) {
                        cls += " add";
                    } else if (line.startsWith("-")) {
                        cls += " del";
                    }
                    return (
                        <div key={i} className={cls}>
                            {line || " "}
                        </div>
                    );
                })}
            </div>
        </div>
    );
}

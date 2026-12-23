import * as React from "react";
import { AnimatePresence, motion } from "motion/react";
import { X } from "lucide-react";
import { cn } from "../../lib/cn";

export interface DialogProps {
    open: boolean;
    onClose: () => void;
    title: string;
    subtitle?: string;
    maxWidthClass?: string;
    children: React.ReactNode;
    footer?: React.ReactNode;
}

export function Dialog({
    open,
    onClose,
    title,
    subtitle,
    maxWidthClass = "max-w-[440px]",
    children,
    footer,
}: DialogProps) {
    React.useEffect(() => {
        if (!open) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") onClose();
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [open, onClose]);

    return (
        <AnimatePresence>
            {open && (
                <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.16 }}
                    onMouseDown={(e) => {
                        if (e.target === e.currentTarget) onClose();
                    }}
                    className="fixed inset-0 z-[260] flex items-center justify-center p-4 bg-black/50 backdrop-blur-md"
                >
                    <motion.div
                        initial={{ opacity: 0, y: 12, scale: 0.96 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: 8, scale: 0.97 }}
                        transition={{ type: "spring", stiffness: 460, damping: 32 }}
                        className={cn(
                            "w-full rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] shadow-2xl overflow-visible flex flex-col",
                            maxWidthClass,
                        )}
                    >
                        <div className="px-5 py-4 rounded-t-2xl border-b border-[var(--border)] flex items-start justify-between gap-3">
                            <div>
                                <h2 className="text-[15px] font-bold text-[var(--text)] leading-snug">
                                    {title}
                                </h2>
                                {subtitle && (
                                    <p className="text-[12px] text-[var(--text-muted)] mt-0.5">
                                        {subtitle}
                                    </p>
                                )}
                            </div>
                            <button
                                type="button"
                                onClick={onClose}
                                className="p-1 rounded-lg text-[var(--text-faint)] hover:text-[var(--text)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                            >
                                <X className="w-4 h-4" />
                            </button>
                        </div>

                        <div className="p-5">{children}</div>

                        {footer && (
                            <div className="px-5 py-3.5 rounded-b-2xl border-t border-[var(--border)] bg-[var(--bg-surface-2)] flex items-center justify-end gap-2">
                                {footer}
                            </div>
                        )}
                    </motion.div>
                </motion.div>
            )}
        </AnimatePresence>
    );
}

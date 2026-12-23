import * as React from "react";
import { motion } from "motion/react";
import { cn } from "../../lib/cn";

export interface SegmentedItem<T extends string> {
    value: T;
    label: React.ReactNode;
    title?: string;
}

export interface SegmentedControlProps<T extends string> {
    id: string;
    value: T;
    onChange: (value: T) => void;
    items: Array<SegmentedItem<T>>;
    className?: string;
}

export function SegmentedControl<T extends string>({
    id,
    value,
    onChange,
    items,
    className,
}: SegmentedControlProps<T>) {
    return (
        <div
            role="radiogroup"
            className={cn(
                "inline-flex items-center p-0.5 rounded-xl bg-[var(--bg-surface-2)] border border-[var(--border)] select-none",
                className,
            )}
        >
            {items.map((item) => {
                const active = item.value === value;
                return (
                    <button
                        key={item.value}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        title={item.title}
                        onClick={() => onChange(item.value)}
                        className={cn(
                            "relative px-3 h-7 rounded-[9px] text-[12px] font-semibold transition-colors cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap",
                            active
                                ? "text-[var(--text)]"
                                : "text-[var(--text-muted)] hover:text-[var(--text)]",
                        )}
                    >
                        {active && (
                            <motion.span
                                layoutId={`seg-pill-${id}`}
                                transition={{ type: "spring", stiffness: 520, damping: 36 }}
                                className="absolute inset-0 rounded-[9px] bg-[var(--bg-elevated)] border border-[var(--border-strong)] shadow-sm"
                            />
                        )}
                        <span className="relative z-10 inline-flex items-center gap-1.5">
                            {item.label}
                        </span>
                    </button>
                );
            })}
        </div>
    );
}

import * as React from "react";
import { AnimatePresence, motion } from "motion/react";
import { Check, ChevronDown, Search, X } from "lucide-react";
import { cn } from "../../lib/cn";

export interface ComboboxOption {
    value: string;
    label: string;
    badge?: string;
    badgeTone?: "blue" | "violet" | "emerald" | "amber" | "slate";
    description?: string;
}

export interface ComboboxProps {
    value: string;
    onChange: (value: string) => void;
    options: ComboboxOption[];
    placeholder?: string;
    searchPlaceholder?: string;
    emptyText?: string;
    allowCustom?: boolean;
    clearable?: boolean;
    className?: string;
}

const badgeToneClasses: Record<NonNullable<ComboboxOption["badgeTone"]>, string> = {
    blue: "bg-blue-500/15 text-blue-500 border-blue-500/25",
    violet: "bg-violet-500/15 text-violet-500 border-violet-500/25",
    emerald: "bg-emerald-500/15 text-emerald-500 border-emerald-500/25",
    amber: "bg-amber-500/15 text-amber-500 border-amber-500/25",
    slate: "bg-slate-500/15 text-slate-400 border-slate-500/25",
};

export function Combobox({
    value,
    onChange,
    options,
    placeholder = "请选择…",
    searchPlaceholder = "搜索或筛选…",
    emptyText = "无匹配项",
    allowCustom = false,
    clearable = false,
    className,
}: ComboboxProps) {
    const [open, setOpen] = React.useState(false);
    const [query, setQuery] = React.useState("");
    const [activeIdx, setActiveIdx] = React.useState(0);
    const rootRef = React.useRef<HTMLDivElement>(null);
    const inputRef = React.useRef<HTMLInputElement>(null);

    const selected = React.useMemo(
        () => options.find((o) => o.value === value),
        [options, value],
    );

    const filtered = React.useMemo(() => {
        const q = query.trim().toLowerCase();
        if (!q) return options;
        return options.filter(
            (o) =>
                o.label.toLowerCase().includes(q) ||
                o.value.toLowerCase().includes(q) ||
                (o.badge && o.badge.toLowerCase().includes(q)) ||
                (o.description && o.description.toLowerCase().includes(q)),
        );
    }, [options, query]);

    React.useEffect(() => {
        setActiveIdx(0);
    }, [query, open]);

    React.useEffect(() => {
        if (!open) return;
        const onDown = (e: MouseEvent) => {
            if (!rootRef.current?.contains(e.target as Node)) {
                setOpen(false);
            }
        };
        document.addEventListener("mousedown", onDown);
        return () => document.removeEventListener("mousedown", onDown);
    }, [open]);

    React.useEffect(() => {
        if (open) {
            requestAnimationFrame(() => inputRef.current?.focus());
        } else {
            setQuery("");
        }
    }, [open]);

    const commitValue = (next: string) => {
        onChange(next);
        setOpen(false);
    };

    const handleKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === "ArrowDown") {
            e.preventDefault();
            setActiveIdx((i) => Math.min(filtered.length - 1, i + 1));
        } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActiveIdx((i) => Math.max(0, i - 1));
        } else if (e.key === "Enter") {
            e.preventDefault();
            if (filtered[activeIdx]) {
                commitValue(filtered[activeIdx].value);
            } else if (allowCustom && query.trim()) {
                commitValue(query.trim());
            }
        } else if (e.key === "Escape") {
            e.preventDefault();
            setOpen(false);
        }
    };

    return (
        <div ref={rootRef} className={cn("relative w-full min-w-0", className)}>
            <button
                type="button"
                onClick={() => setOpen((v) => !v)}
                className={cn(
                    "w-full h-8 px-2.5 rounded-lg border text-left flex items-center justify-between gap-2 text-[12.5px] transition-all duration-150 cursor-pointer select-none",
                    "bg-[var(--bg-surface-2)] border-[var(--border-strong)] text-[var(--text)]",
                    "hover:border-[var(--accent-border)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]",
                    open && "border-[var(--accent)] ring-2 ring-[var(--accent-soft)]",
                )}
            >
                <span className="flex items-center gap-1.5 min-w-0 flex-1 overflow-hidden">
                    {selected?.badge && (
                        <span
                            className={cn(
                                "px-1.5 py-0.5 rounded text-[10px] font-bold border shrink-0 leading-none",
                                badgeToneClasses[selected.badgeTone || "blue"],
                            )}
                        >
                            {selected.badge}
                        </span>
                    )}
                    <span
                        className={cn(
                            "truncate",
                            !value && "text-[var(--text-faint)]",
                        )}
                    >
                        {selected ? selected.label : value || placeholder}
                    </span>
                </span>
                <span className="flex items-center gap-1 shrink-0">
                    {clearable && value && (
                        <span
                            role="button"
                            tabIndex={-1}
                            title="清空"
                            onClick={(e) => {
                                e.stopPropagation();
                                onChange("");
                            }}
                            className="p-0.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-faint)] hover:text-[var(--text)]"
                        >
                            <X className="w-3 h-3" />
                        </span>
                    )}
                    <ChevronDown
                        className={cn(
                            "w-3.5 h-3.5 text-[var(--text-faint)] transition-transform duration-150",
                            open && "rotate-180 text-[var(--accent)]",
                        )}
                    />
                </span>
            </button>

            <AnimatePresence>
                {open && (
                    <motion.div
                        initial={{ opacity: 0, y: -4, scale: 0.98 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: -4, scale: 0.98 }}
                        transition={{ type: "spring", stiffness: 520, damping: 34 }}
                        className="absolute left-0 right-0 top-[calc(100%+5px)] z-[220] rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] shadow-2xl overflow-hidden backdrop-blur-xl"
                    >
                        <div className="flex items-center gap-2 px-2.5 py-2 border-b border-[var(--border)] bg-[var(--bg-surface-2)]">
                            <Search className="w-3.5 h-3.5 text-[var(--text-faint)] shrink-0" />
                            <input
                                ref={inputRef}
                                type="text"
                                value={query}
                                onChange={(e) => setQuery(e.target.value)}
                                onKeyDown={handleKeyDown}
                                placeholder={allowCustom ? `${searchPlaceholder}（回车使用输入值）` : searchPlaceholder}
                                className="w-full bg-transparent border-none outline-none text-[12px] text-[var(--text)] placeholder:text-[var(--text-faint)]"
                            />
                            {query && (
                                <button
                                    type="button"
                                    onClick={() => setQuery("")}
                                    className="text-[var(--text-faint)] hover:text-[var(--text)] cursor-pointer"
                                >
                                    <X className="w-3 h-3" />
                                </button>
                            )}
                        </div>

                        <div className="max-h-56 overflow-y-auto p-1 flex flex-col gap-0.5">
                            {filtered.map((opt, idx) => {
                                const isSelected = opt.value === value;
                                const isActive = idx === activeIdx;
                                return (
                                    <button
                                        key={opt.value}
                                        type="button"
                                        onMouseEnter={() => setActiveIdx(idx)}
                                        onClick={() => commitValue(opt.value)}
                                        className={cn(
                                            "w-full px-2.5 py-1.5 rounded-lg text-left flex items-center justify-between gap-2 text-[12px] transition-colors cursor-pointer",
                                            isActive
                                                ? "bg-[var(--bg-hover)] text-[var(--text)]"
                                                : "text-[var(--text-secondary)]",
                                            isSelected && "bg-[var(--accent-soft)] text-[var(--accent)] font-semibold",
                                        )}
                                    >
                                        <span className="flex items-center gap-1.5 min-w-0 flex-1">
                                            {opt.badge && (
                                                <span
                                                    className={cn(
                                                        "px-1.5 py-0.5 rounded text-[10px] font-bold border shrink-0 leading-none",
                                                        badgeToneClasses[opt.badgeTone || "blue"],
                                                    )}
                                                >
                                                    {opt.badge}
                                                </span>
                                            )}
                                            <span className="truncate">{opt.label}</span>
                                        </span>
                                        {isSelected && <Check className="w-3.5 h-3.5 shrink-0 text-[var(--accent)]" />}
                                    </button>
                                );
                            })}

                            {allowCustom &&
                                query.trim() &&
                                !options.some((o) => o.value === query.trim()) && (
                                    <button
                                        type="button"
                                        onClick={() => commitValue(query.trim())}
                                        className="w-full px-2.5 py-1.5 rounded-lg text-left text-[12px] text-[var(--accent)] hover:bg-[var(--accent-soft)] font-medium cursor-pointer"
                                    >
                                        使用自定义值：“{query.trim()}”
                                    </button>
                                )}

                            {filtered.length === 0 && (!allowCustom || !query.trim()) && (
                                <div className="px-3 py-4 text-center text-[11.5px] text-[var(--text-faint)]">
                                    {emptyText}
                                </div>
                            )}
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
}

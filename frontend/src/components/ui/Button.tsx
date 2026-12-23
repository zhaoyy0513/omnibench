import * as React from "react";
import { motion, type HTMLMotionProps } from "motion/react";
import { Loader2 } from "lucide-react";
import { cn } from "../../lib/cn";

export interface ButtonProps extends Omit<HTMLMotionProps<"button">, "children"> {
    variant?: "primary" | "secondary" | "ghost" | "outline" | "danger";
    size?: "xs" | "sm" | "md";
    loading?: boolean;
    children?: React.ReactNode;
}

const variantClasses: Record<NonNullable<ButtonProps["variant"]>, string> = {
    primary:
        "bg-[var(--accent)] text-white border border-transparent shadow-sm hover:brightness-110 active:brightness-95",
    secondary:
        "bg-[var(--bg-surface-2)] text-[var(--text)] border border-[var(--border-strong)] hover:bg-[var(--bg-hover)]",
    outline:
        "bg-transparent text-[var(--text)] border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:border-[var(--accent-border)]",
    ghost:
        "bg-transparent text-[var(--text-secondary)] border border-transparent hover:bg-[var(--bg-hover)] hover:text-[var(--text)]",
    danger:
        "bg-red-600 text-white border border-transparent shadow-sm hover:bg-red-500",
};

const sizeClasses: Record<NonNullable<ButtonProps["size"]>, string> = {
    xs: "h-7 px-2.5 text-[11.5px] gap-1.5 rounded-lg",
    sm: "h-8 px-3 text-[12.5px] gap-1.5 rounded-lg",
    md: "h-9 px-4 text-[13px] gap-2 rounded-xl",
};

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
    (
        {
            className,
            variant = "secondary",
            size = "sm",
            loading = false,
            disabled,
            children,
            type = "button",
            ...props
        },
        ref,
    ) => {
        return (
            <motion.button
                ref={ref}
                type={type}
                whileTap={disabled || loading ? undefined : { scale: 0.97 }}
                transition={{ type: "spring", stiffness: 520, damping: 32 }}
                disabled={disabled || loading}
                className={cn(
                    "inline-flex items-center justify-center font-semibold whitespace-nowrap select-none cursor-pointer transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] disabled:opacity-50 disabled:pointer-events-none",
                    variantClasses[variant],
                    sizeClasses[size],
                    className,
                )}
                {...props}
            >
                {loading && <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />}
                {children}
            </motion.button>
        );
    },
);
Button.displayName = "Button";

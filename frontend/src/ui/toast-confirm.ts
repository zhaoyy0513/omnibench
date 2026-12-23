import { byId, copyText } from "../utils";
import { t } from "../i18n";

let toastTimer: ReturnType<typeof setTimeout> | undefined;

export function hideToast() {
    if (toastTimer) {
        clearTimeout(toastTimer);
        toastTimer = undefined;
    }
    byId("toast").classList.remove("is-visible");
}

/**
 * Displays a notification banner:
 * - "neutral" / "success": auto-dismisses after 2.8s (still manually closable).
 * - "error": STAYS VISIBLE until the user explicitly clicks the Close button,
 *   supports text selection and includes a 1-click Copy button!
 */
export interface ToastOptions {
    actionLabel?: string;
    onAction?: () => void;
    durationMs?: number;
}

export function showToast(
    message: string,
    kind: "neutral" | "success" | "error" = "neutral",
    opts?: ToastOptions,
) {
    const toast = byId("toast");
    if (toastTimer) {
        clearTimeout(toastTimer);
        toastTimer = undefined;
    }

    toast.innerHTML = "";
    toast.classList.remove("is-error", "is-success");
    if (kind === "error") toast.classList.add("is-error");
    if (kind === "success") toast.classList.add("is-success");

    const msgSpan = document.createElement("span");
    msgSpan.className = "toast-msg";
    msgSpan.textContent = message;
    toast.appendChild(msgSpan);

    const actions = document.createElement("div");
    actions.className = "toast-actions";

    if (opts?.actionLabel && opts?.onAction) {
        const actBtn = document.createElement("button");
        actBtn.type = "button";
        actBtn.className = "toast-btn";
        actBtn.textContent = opts.actionLabel;
        actBtn.addEventListener("click", () => {
            hideToast();
            opts.onAction?.();
        });
        actions.appendChild(actBtn);
    }

    if (kind === "error") {
        const copyBtn = document.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "toast-btn";
        copyBtn.textContent = "复制";
        copyBtn.title = "复制完整错误信息";
        copyBtn.addEventListener("click", () => {
            if (copyText(message)) {
                copyBtn.textContent = "已复制";
                setTimeout(() => {
                    copyBtn.textContent = "复制";
                }, 1400);
            }
        });
        actions.appendChild(copyBtn);
    }

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "toast-btn toast-close";
    closeBtn.textContent = "✕";
    closeBtn.title = "关闭提示";
    closeBtn.addEventListener("click", hideToast);
    actions.appendChild(closeBtn);

    toast.appendChild(actions);
    toast.classList.add("is-visible");

    if (kind !== "error") {
        toastTimer = setTimeout(hideToast, opts?.durationMs ?? 2800);
    }
}

let confirmCallback: (() => void) | null = null;
let wired = false;

export function initConfirmDialog() {
    if (wired) return;
    wired = true;
    byId("btn-confirm-cancel").addEventListener("click", closeConfirm);
    byId("btn-confirm-ok").addEventListener("click", () => {
        const fn = confirmCallback;
        closeConfirm();
        fn?.();
    });
}

export function openConfirm(title: string, body: string, onConfirm: () => void) {
    byId("confirm-title").textContent = title;
    byId("confirm-body").textContent = body;
    byId("btn-confirm-cancel").textContent = t("confirm.cancel");
    byId("btn-confirm-ok").textContent = t("confirm.ok");
    confirmCallback = onConfirm;
    byId("confirm-modal").classList.remove("hidden");
}

export function closeConfirm() {
    byId("confirm-modal").classList.add("hidden");
    confirmCallback = null;
}

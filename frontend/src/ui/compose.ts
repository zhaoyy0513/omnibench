// ============================================================================
// Docker Compose Lifecycle Panel: up / down / restart / stop / start / pull / logs
// ============================================================================
//
// Beginner-friendly wrapper around `ComposeService.RunCompose`. Every action
// streams its combined output into the deploy workbench as a cancellable task
// tab, so nothing here blocks the UI thread.

import { displayTargetName, sortedTargets, state } from "../state";
import { byId } from "../utils";
import { openConfirm, showToast } from "./toast-confirm";
import { openComposeAction } from "./workbench";

/** Per-action educational copy + whether the `--build` switch is meaningful. */
const COMPOSE_ACTIONS: Record<string, { label: string; hint: string; destructive?: boolean; build?: boolean }> = {
    up: {
        label: "启动编排 (up -d)",
        hint: "按 Compose 文件创建并后台启动所有服务。已存在的服务会被更新，数据卷不会删除。勾选下方「附带 --build」可先重新构建镜像再启动。",
        build: true,
    },
    down: {
        label: "停止并移除 (down)",
        hint: "⚠ 停止并删除本次编排创建的容器与网络。默认保留数据卷，但运行中的容器会被移除，请确认这些容器不再需要。",
        destructive: true,
    },
    restart: {
        label: "重启服务 (restart)",
        hint: "重启服务容器，不重新创建，镜像与配置保持不变。",
    },
    stop: {
        label: "暂停服务 (stop)",
        hint: "停止服务容器但不删除，之后可用「启动已有服务」再次恢复。",
    },
    start: {
        label: "启动已有服务 (start)",
        hint: "启动已停止的服务容器，不会创建新容器。",
    },
    pull: {
        label: "拉取最新镜像 (pull)",
        hint: "拉取 Compose 文件中所有服务的最新镜像，不改动正在运行的容器。",
    },
    logs: {
        label: "查看编排日志 (logs)",
        hint: "查看各服务最近 200 行日志，不做任何改动。适合快速排查编排启动失败的原因。",
    },
};

const COMPOSE_ACTION_ORDER = ["up", "down", "restart", "stop", "start", "pull", "logs"];

function actionSpec(): { label: string; hint: string; destructive?: boolean; build?: boolean } {
    const key = byId<HTMLSelectElement>("compose-action").value;
    return COMPOSE_ACTIONS[key] || { label: `compose ${key}`, hint: "" };
}

function currentPath(): string {
    return byId<HTMLInputElement>("compose-path").value.trim();
}

function currentComposeFile(): string {
    return byId<HTMLInputElement>("compose-file").value.trim();
}

function currentServices(): string {
    return byId<HTMLInputElement>("compose-services").value.trim();
}

function currentBuild(): boolean {
    return byId<HTMLInputElement>("compose-build").checked;
}

/** Live command preview so users can see exactly what will run on the server. */
function renderComposePreview() {
    const action = byId<HTMLSelectElement>("compose-action").value;
    const path = currentPath() || "<项目目录未填写>";
    const file = currentComposeFile();
    const services = currentServices();
    const build = currentBuild();

    let cmd = `docker compose --project-directory ${path}`;
    if (file) cmd += ` -f ${file}`;
    cmd += ` ${action}`;
    if (action === "up" && build) cmd += " --build";
    if (services) cmd += ` ${services}`;

    byId("compose-cmd-preview").textContent = `$ ${cmd}`;
}

/** Keeps the per-action hint text + `--build` visibility in sync with the selector. */
function syncComposeActionUI() {
    const spec = actionSpec();
    const hintEl = byId("compose-action-hint");
    hintEl.textContent = spec.hint;
    hintEl.classList.toggle("is-danger", Boolean(spec.destructive));
    byId("compose-build-row").classList.toggle("hidden", !spec.build);
    renderComposePreview();
}

function populateTargets() {
    const sel = byId<HTMLSelectElement>("compose-target");
    const targets = sortedTargets(state.targets);
    sel.innerHTML = "";

    if (targets.length === 0) {
        const opt = document.createElement("option");
        opt.value = "";
        opt.textContent = "尚未配置服务器节点";
        sel.appendChild(opt);
        return;
    }

    for (const tg of targets) {
        const opt = document.createElement("option");
        opt.value = tg.id;
        const ping = state.pingByTarget.get(tg.id);
        const dot = tg.isLocal || ping?.reachable === true ? "● " : ping?.reachable === false ? "○ " : "";
        opt.textContent = `${dot}${displayTargetName(tg)}`;
        sel.appendChild(opt);
    }

    const preferred = targets.find((tg) => tg.id === state.activeTargetId)?.id || targets[0].id;
    sel.value = preferred;
}

/**
 * Opens the Compose panel, optionally pre-filling the project directory from a
 * pipeline card so users can act on that project's compose file directly.
 */
export function openComposeModal(projectPath = "", projectName = "") {
    populateTargets();
    byId<HTMLSelectElement>("compose-action").value = "up";
    byId<HTMLInputElement>("compose-path").value = projectPath;
    byId<HTMLInputElement>("compose-file").value = "";
    byId<HTMLInputElement>("compose-services").value = "";
    byId<HTMLInputElement>("compose-build").checked = false;
    byId("compose-project-name").textContent = projectName || "";
    syncComposeActionUI();
    byId("compose-modal").classList.remove("hidden");
}

export function closeComposeModal() {
    byId("compose-modal").classList.add("hidden");
}

function runCompose() {
    const targetId = byId<HTMLSelectElement>("compose-target").value;
    const action = byId<HTMLSelectElement>("compose-action").value;
    const spec = actionSpec();

    if (!targetId) {
        showToast("请先选择部署目标服务器", "error");
        return;
    }
    const path = currentPath();
    if (!path) {
        showToast("请填写项目根目录（Compose 文件所在目录）", "error");
        return;
    }

    const payload = {
        targetId,
        action,
        projectPath: path,
        composeFile: currentComposeFile(),
        services: currentServices(),
        build: currentBuild(),
    };

    const launch = () => {
        closeComposeModal();
        void openComposeAction(payload);
    };

    if (spec.destructive) {
        openConfirm(
            "确认停止并移除编排？",
            `${spec.label} 会删除该编排创建的容器与网络。确定要继续吗？`,
            launch,
        );
    } else {
        launch();
    }
}

export function initComposeView() {
    const sel = byId<HTMLSelectElement>("compose-action");
    sel.innerHTML = "";
    for (const key of COMPOSE_ACTION_ORDER) {
        const opt = document.createElement("option");
        opt.value = key;
        opt.textContent = COMPOSE_ACTIONS[key].label;
        sel.appendChild(opt);
    }
    sel.addEventListener("change", syncComposeActionUI);

    for (const id of ["compose-path", "compose-file", "compose-services"] as const) {
        byId<HTMLInputElement>(id).addEventListener("input", renderComposePreview);
    }
    byId<HTMLInputElement>("compose-build").addEventListener("change", renderComposePreview);

    byId("btn-compose-run").addEventListener("click", runCompose);
    byId("btn-compose-cancel").addEventListener("click", closeComposeModal);
    byId("btn-compose-close").addEventListener("click", closeComposeModal);
}

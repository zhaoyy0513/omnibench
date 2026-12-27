// ============================================================================
// Build Pipelines View: Pre-Build Hooks, Multi-Node Batch Build & Auto-Replace
// ============================================================================

import { ProjectService, SettingsService } from "../../bindings/omnibench/services";
import { Kind as ProjectKind, Project } from "../../bindings/omnibench/internal/project/models";
import { displayTargetName, sortedTargets, state } from "../state";
import { t, tFmt } from "../i18n";
import { byId, copyText, describeError, escapeHtml } from "../utils";
import { openConfirm, showToast } from "../ui/toast-confirm";
import {
    getRunningBuildTargetsForProject,
    onWorkbenchActivityChange,
    openMultiProjectBuild,
    openProjectBuild,
} from "../ui/workbench";
import { openComposeModal } from "../ui/compose";
import {
    clearFieldInvalidHighlights,
    hideFunPreBuildAlert,
    pickPlayfulEmojiForBackendError,
    renderFunErrorBanner,
    showFunPreBuildAlert,
    validateProjectDraft,
    type ProjectDraftInput,
} from "../ui/fun-validator";
import { updateNavBadges } from "./sidebar";
import { maybeStartOnboarding } from "../ui/onboarding";

const PROJECT_PLACEHOLDERS: Record<
    string,
    { name: string; path: string; image: string; preBuild: string; buildArgs: string }
> = {
    java: {
        name: "例如 order-service",
        path: "C:\\projects\\order-service",
        image: "order-service:latest",
        preBuild: "mvn clean package -DskipTests",
        buildArgs: "JAR_FILE=order-service-1.0.0.jar",
    },
    python: {
        name: "例如 data-worker",
        path: "C:\\projects\\data-worker",
        image: "my-org/data-worker:latest",
        preBuild: "",
        buildArgs: "PIP_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple",
    },
    node: {
        name: "例如 web-portal",
        path: "C:\\projects\\web-portal",
        image: "web-portal:latest",
        preBuild: "npm run build",
        buildArgs: "NODE_ENV=production",
    },
    generic: {
        name: "例如 my-service",
        path: "C:\\projects\\my-service",
        image: "my-service:latest",
        preBuild: "",
        buildArgs: "",
    },
};

export async function loadProjects() {
    state.projects = await ProjectService.List();
    renderProjects();
    updateNavBadges();
}

function getSelectedTargets(projectId: string): Set<string> {
    let set = state.projectTargets.get(projectId);
    if (!set) {
        // Default to empty selection so the user explicitly chooses target servers
        // without having to uncheck Local Docker every time.
        set = new Set<string>();
        state.projectTargets.set(projectId, set);
    }
    // Prune deleted targets
    for (const id of Array.from(set)) {
        if (!state.targets.some((t) => t.id === id)) set.delete(id);
    }
    return set;
}

function renderKindIconSvg(kind: string): string {
    switch (kind) {
        case "java":
            return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M17 8h1a4 4 0 1 1 0 8h-1"/><path d="M3 8h14v9a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4Z"/><line x1="6" y1="2" x2="6" y2="4"/><line x1="10" y1="2" x2="10" y2="4"/><line x1="14" y1="2" x2="14" y2="4"/></svg>`;
        case "python":
            return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>`;
        case "node":
            return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2 3 7v10l9 5 9-5V7Z"/><path d="M12 22V12"/><path d="m21 7-9 5-9-5"/></svg>`;
        default:
            return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>`;
    }
}

const SVG_COPY = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>`;
const SVG_EDIT = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>`;
const SVG_TRASH = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>`;
const SVG_FOLDER = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>`;
const SVG_TERM = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>`;
const SVG_SYNC = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/></svg>`;
const SVG_CHECK = `<svg class="target-chip-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`;
const SVG_PLAY = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polygon points="6 4 20 12 6 20 6 4"/></svg>`;
const SVG_COMPOSE = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m12 2 9 5-9 5-9-5 9-5Z"/><path d="m3 12 9 5 9-5"/><path d="m3 17 9 5 9-5"/></svg>`;

export function renderProjects() {
    const grid = byId("project-cards");
    const empty = byId("projects-empty");
    grid.innerHTML = "";

    if (state.projects.length === 0) {
        empty.classList.remove("hidden");
        return;
    }
    empty.classList.add("hidden");

    const targets = sortedTargets(state.targets);

    for (const p of state.projects) {
        const card = document.createElement("div");
        card.className = "project-card";

        const kind = (p.kind || "generic").toLowerCase();
        const selected = getSelectedTargets(p.id);
        const runningSet = getRunningBuildTargetsForProject(p.id);

        // 1. Header: Icon Tile + Name + Copyable Image Tag + Edit/Delete Icon Group
        const head = document.createElement("div");
        head.className = "project-head";

        const headLeft = document.createElement("div");
        headLeft.className = "project-head-left";

        const kindTile = document.createElement("div");
        kindTile.className = `project-kind-tile kind-${kind}`;
        kindTile.title = kind.toUpperCase();
        kindTile.innerHTML = renderKindIconSvg(kind);

        const titleWrap = document.createElement("div");
        titleWrap.className = "project-title-stack";

        const nameEl = document.createElement("div");
        nameEl.className = "project-name";
        nameEl.title = p.name;
        nameEl.textContent = p.name;

        const imgChip = document.createElement("button");
        imgChip.type = "button";
        imgChip.className = "project-image-chip";
        imgChip.title = `点击复制镜像标签: ${p.imageTag}`;
        imgChip.innerHTML = `<span>${escapeHtml(p.imageTag)}</span>${SVG_COPY}`;
        imgChip.addEventListener("click", (e) => {
            e.stopPropagation();
            if (copyText(p.imageTag)) {
                showToast(`已复制镜像标签: ${p.imageTag}`, "success");
            }
        });

        titleWrap.append(nameEl, imgChip);
        headLeft.append(kindTile, titleWrap);

        const headActions = document.createElement("div");
        headActions.className = "project-head-actions";

        const composeBtn = document.createElement("button");
        composeBtn.type = "button";
        composeBtn.className = "icon-btn icon-btn-sm";
        composeBtn.title = "Compose 编排：在该项目目录执行 docker compose 生命周期命令";
        composeBtn.innerHTML = SVG_COMPOSE;
        composeBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            openComposeModal(p.path, p.name);
        });

        const editBtn = document.createElement("button");
        editBtn.type = "button";
        editBtn.className = "icon-btn icon-btn-sm";
        editBtn.title = "编辑流水线";
        editBtn.innerHTML = SVG_EDIT;
        editBtn.addEventListener("click", () => openEditProjectModal(p));

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "icon-btn icon-btn-sm danger";
        delBtn.title = t("act.remove");
        delBtn.innerHTML = SVG_TRASH;
        delBtn.addEventListener("click", () => {
            openConfirm(
                t("confirm.removeProjectTitle"),
                tFmt("confirm.removeProjectBody", { name: p.name }),
                async () => {
                    try {
                        await ProjectService.Delete(p.id);
                        await loadProjects();
                        showToast(`流水线「${p.name}」已移除`, "success");
                    } catch (err) {
                        showToast(describeError(err), "error");
                    }
                },
            );
        });

        headActions.append(composeBtn, editBtn, delBtn);
        head.append(headLeft, headActions);

        // 2. Structured Metadata Inset Box (Path + Pre-build Hook + Bind/Auto-replace)
        const metaBox = document.createElement("div");
        metaBox.className = "project-meta-box";

        const pathRow = document.createElement("div");
        pathRow.className = "project-meta-row";
        pathRow.title = p.path;
        pathRow.innerHTML = `${SVG_FOLDER}<span class="project-meta-val">${escapeHtml(p.path)}</span>`;
        metaBox.appendChild(pathRow);

        if (p.preBuildCmd) {
            const hookRow = document.createElement("div");
            hookRow.className = "project-meta-row";
            hookRow.title = `构建前本机钩子: ${p.preBuildCmd}`;
            hookRow.innerHTML = `${SVG_TERM}<span class="project-meta-val">${escapeHtml(p.preBuildCmd)}</span>`;
            metaBox.appendChild(hookRow);
        }

        if (p.bindContainerName) {
            const bindRow = document.createElement("div");
            bindRow.className = `project-meta-row ${p.autoReplace ? "is-auto" : ""}`;
            bindRow.title = p.autoReplace
                ? `构建完成后自动无损替换: ${p.bindContainerName}`
                : `绑定容器 / 服务: ${p.bindContainerName}`;
            bindRow.innerHTML = `${SVG_SYNC}<span class="project-meta-val">${escapeHtml(
                p.autoReplace ? `自动无损替换 → ${p.bindContainerName}` : `绑定目标: ${p.bindContainerName}`,
            )}</span>`;
            metaBox.appendChild(bindRow);
        }

        // 3. Compact Server Selector Grid with Select All / Clear & Status Dots
        const targetPanel = document.createElement("div");
        targetPanel.className = "target-selector-panel";

        const labelRow = document.createElement("div");
        labelRow.className = "target-chips-label";

        const labelLeft = document.createElement("div");
        labelLeft.className = "target-label-left";
        const labelTitle = document.createElement("span");
        labelTitle.textContent = "部署目标";

        const quickOps = document.createElement("div");
        quickOps.className = "target-quick-ops";
        const btnAll = document.createElement("button");
        btnAll.type = "button";
        btnAll.className = "target-micro-btn";
        btnAll.textContent = "全选";
        const btnClear = document.createElement("button");
        btnClear.type = "button";
        btnClear.className = "target-micro-btn";
        btnClear.textContent = "清空";
        quickOps.append(btnAll, btnClear);
        labelLeft.append(labelTitle, quickOps);

        const countSpan = document.createElement("span");
        countSpan.className = "target-count-meta";
        labelRow.append(labelLeft, countSpan);

        const chipsHost = document.createElement("div");
        chipsHost.className = "target-chip-grid";

        const footerStatus = document.createElement("span");
        footerStatus.className = "project-footer-status";

        const buildBtn = document.createElement("button");
        buildBtn.type = "button";
        buildBtn.className = "btn btn-primary btn-xs project-build-btn";

        const syncSelectionUI = () => {
            let runningSelected = 0;
            for (const id of selected) {
                if (runningSet.has(id)) runningSelected++;
            }
            const freshSelected = selected.size - runningSelected;

            countSpan.textContent = `已选 ${selected.size} / ${targets.length}`;
            btnAll.disabled = targets.length === 0 || selected.size === targets.length;
            btnClear.disabled = selected.size === 0;

            if (runningSet.size > 0) {
                footerStatus.className = "project-footer-status is-running";
                footerStatus.innerHTML = `<span class="chip-run-dot"></span><span>${runningSet.size} 台正在构建中</span>`;
            } else if (selected.size > 0) {
                footerStatus.className = "project-footer-status is-ready";
                footerStatus.textContent = `已选 ${selected.size} 台并发目标`;
            } else {
                footerStatus.className = "project-footer-status";
                footerStatus.textContent = "勾选目标节点以启动构建";
            }

            buildBtn.disabled = selected.size === 0;
            if (selected.size === 0) {
                buildBtn.innerHTML = `<span>请先勾选目标</span>`;
            } else if (freshSelected === 0) {
                buildBtn.innerHTML = `<span class="chip-run-dot"></span><span>查看构建中 (${runningSelected})</span>`;
            } else if (runningSelected > 0) {
                buildBtn.innerHTML = `${SVG_PLAY}<span>构建其余 ${freshSelected} 台</span>`;
            } else {
                const label =
                    selected.size > 1
                        ? `并发构建 (${selected.size} 台)`
                        : t("act.build");
                buildBtn.innerHTML = `${SVG_PLAY}<span>${escapeHtml(label)}</span>`;
            }
        };

        const chipEls: Array<{ id: string; el: HTMLButtonElement }> = [];
        for (const tg of targets) {
            const chip = document.createElement("button");
            chip.type = "button";
            const isRunning = runningSet.has(tg.id);
            const isSelected = selected.has(tg.id);
            const ping = state.pingByTarget.get(tg.id);
            const name = displayTargetName(tg);

            chip.className = `target-chip ${isSelected ? "selected" : ""} ${isRunning ? "is-running" : ""}`;
            chip.title = isRunning ? `${name}（正在构建中）` : name;

            let dotHtml = `<span class="chip-status-dot"></span>`;
            if (isRunning) {
                dotHtml = `<span class="chip-run-dot"></span>`;
            } else if (tg.isLocal || ping?.reachable === true) {
                dotHtml = `<span class="chip-status-dot is-online"></span>`;
            } else if (ping?.reachable === false) {
                dotHtml = `<span class="chip-status-dot is-offline"></span>`;
            }

            chip.innerHTML = `${dotHtml}<span class="target-chip-name">${escapeHtml(name)}</span>${SVG_CHECK}`;
            chip.addEventListener("click", () => {
                if (selected.has(tg.id)) selected.delete(tg.id);
                else selected.add(tg.id);
                chip.classList.toggle("selected", selected.has(tg.id));
                syncSelectionUI();
            });
            chipsHost.appendChild(chip);
            chipEls.push({ id: tg.id, el: chip });
        }

        btnAll.addEventListener("click", () => {
            for (const tg of targets) selected.add(tg.id);
            for (const item of chipEls) item.el.classList.add("selected");
            syncSelectionUI();
        });
        btnClear.addEventListener("click", () => {
            selected.clear();
            for (const item of chipEls) item.el.classList.remove("selected");
            syncSelectionUI();
        });

        syncSelectionUI();
        targetPanel.append(labelRow, chipsHost);

        // 4. Clean Footer
        const footer = document.createElement("div");
        footer.className = "project-footer";

        buildBtn.addEventListener("click", () => {
            const draft: ProjectDraftInput = {
                name: p.name,
                kind: p.kind || "generic",
                path: p.path,
                dockerfilePath: p.dockerfilePath || "Dockerfile",
                contextPath: p.contextPath || ".",
                imageTag: p.imageTag,
                jarDir: p.jarDir || "",
                preBuildCmd: p.preBuildCmd || "",
                bindContainerName: p.bindContainerName || "",
                autoReplace: Boolean(p.autoReplace),
                buildArgsText: p.buildArgsText || "",
            };
            const issue = validateProjectDraft(draft);
            if (issue) {
                showFunPreBuildAlert(issue, () => {
                    openEditProjectModal(p);
                    const errBox = byId("project-form-error");
                    renderFunErrorBanner(errBox, issue, applyProjectAutoFix);
                });
                return;
            }
            const ids = Array.from(selected);
            if (ids.length === 1) {
                void openProjectBuild(p, ids[0]);
            } else {
                void openMultiProjectBuild(p, ids);
            }
        });

        footer.append(footerStatus, buildBtn);
        card.append(head, metaBox, targetPanel, footer);
        grid.appendChild(card);
    }
}

// ============================================================================
// Add / Edit Project Modal
// ============================================================================

const DEFAULT_JAVA_PREBUILD =
    "mvn package -Dmaven.test.skip=true -Ddocker.skip=true -Ddockerfile.skip=true -Djib.skip=true -f pom.xml";

let bindAutoSynced = true;

function syncProjectKindUI() {
    const kind = byId<HTMLSelectElement>("p-kind").value;
    byId("java-fields").classList.toggle("hidden", kind !== "java");
    const ph = PROJECT_PLACEHOLDERS[kind] || PROJECT_PLACEHOLDERS.generic;
    byId<HTMLInputElement>("p-name").placeholder = ph.name;
    byId<HTMLInputElement>("p-path").placeholder = ph.path;
    byId<HTMLInputElement>("p-image").placeholder = ph.image;
    byId<HTMLInputElement>("p-prebuild").placeholder =
        kind === "java" ? DEFAULT_JAVA_PREBUILD : ph.preBuild || "例如 npm run build（可留空）";
    byId<HTMLTextAreaElement>("p-buildargs").placeholder = ph.buildArgs;

    const preInp = byId<HTMLInputElement>("p-prebuild");
    if (kind === "java" && !preInp.value.trim()) {
        preInp.value = DEFAULT_JAVA_PREBUILD;
    }
}

function applyProjectAutoFix(fieldId: string, fixedValue: string) {
    const el = document.getElementById(fieldId) as HTMLInputElement | HTMLTextAreaElement | null;
    if (!el) return;
    el.value = fixedValue;
    el.classList.remove("fun-field-invalid");
    if (fieldId === "p-image" && bindAutoSynced) {
        byId<HTMLInputElement>("p-bindcontainer").value = fixedValue;
    }
    byId("project-form-error").classList.add("hidden");
    showToast("🎉 已一键帮你修好，再点「保存流水线」就能起飞啦！", "success");
    el.focus();
}

export function openAddProjectModal(skipAutoTour = false) {
    hideFunPreBuildAlert();
    clearFieldInvalidHighlights();
    byId("project-modal-title").textContent = "新建构建与发布流水线";
    const form = byId<HTMLFormElement>("project-form");
    form.reset();
    form.dataset.editId = "";
    bindAutoSynced = true;
    byId<HTMLSelectElement>("p-kind").value = "java";
    byId<HTMLInputElement>("p-dockerfile").value = "Dockerfile";
    byId<HTMLInputElement>("p-context").value = ".";
    byId<HTMLInputElement>("p-prebuild").value = DEFAULT_JAVA_PREBUILD;
    byId<HTMLInputElement>("p-autoreplace").checked = false;
    syncProjectKindUI();
    byId("project-form-error").classList.add("hidden");
    byId("project-modal").classList.remove("hidden");
    byId<HTMLInputElement>("p-name").focus();
    if (!skipAutoTour) {
        maybeStartOnboarding("deploy_project_modal", { delayMs: 280, allowOverModal: true });
    }
}

function openEditProjectModal(p: Project) {
    hideFunPreBuildAlert();
    clearFieldInvalidHighlights();
    byId("project-modal-title").textContent = `编辑流水线 · ${p.name}`;
    const form = byId<HTMLFormElement>("project-form");
    form.dataset.editId = p.id;
    byId<HTMLInputElement>("p-name").value = p.name;
    byId<HTMLSelectElement>("p-kind").value = p.kind || "generic";
    byId<HTMLInputElement>("p-path").value = p.path;
    byId<HTMLInputElement>("p-dockerfile").value = p.dockerfilePath || "Dockerfile";
    byId<HTMLInputElement>("p-context").value = p.contextPath || ".";
    byId<HTMLInputElement>("p-image").value = p.imageTag;
    byId<HTMLInputElement>("p-jardir").value = p.jarDir || "";
    byId<HTMLInputElement>("p-prebuild").value =
        p.preBuildCmd || (p.kind === "java" ? DEFAULT_JAVA_PREBUILD : "");
    const initialBind = p.bindContainerName || p.imageTag || "";
    byId<HTMLInputElement>("p-bindcontainer").value = initialBind;
    bindAutoSynced = !p.bindContainerName || p.bindContainerName === p.imageTag;
    byId<HTMLInputElement>("p-autoreplace").checked = Boolean(p.autoReplace);
    byId<HTMLTextAreaElement>("p-buildargs").value = p.buildArgsText || "";
    syncProjectKindUI();
    byId("project-form-error").classList.add("hidden");
    byId("project-modal").classList.remove("hidden");
}

export function closeProjectModal() {
    byId("project-modal").classList.add("hidden");
}

export function initProjectsView() {
    onWorkbenchActivityChange(() => renderProjects());
    byId("btn-add-project").addEventListener("click", () => openAddProjectModal());
    byId("btn-cancel-project").addEventListener("click", closeProjectModal);
    byId("p-kind").addEventListener("change", syncProjectKindUI);

    // Auto-sync "匹配目标" from "产出镜像 Tag" unless user manually customized it
    const pImageInp = byId<HTMLInputElement>("p-image");
    const pBindInp = byId<HTMLInputElement>("p-bindcontainer");
    pImageInp.addEventListener("input", () => {
        if (bindAutoSynced) {
            pBindInp.value = pImageInp.value.trim();
        }
    });
    pBindInp.addEventListener("input", () => {
        const cur = pBindInp.value.trim();
        bindAutoSynced = cur === "" || cur === pImageInp.value.trim();
    });

    // Native directory picker!
    byId("btn-pick-project-dir").addEventListener("click", async () => {
        try {
            const current = byId<HTMLInputElement>("p-path").value.trim();
            const picked = await SettingsService.PickDirectory("选择项目根目录", current);
            if (picked) {
                byId<HTMLInputElement>("p-path").value = picked;
                const nameInp = byId<HTMLInputElement>("p-name");
                if (!nameInp.value.trim()) {
                    const folder = picked.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || "";
                    nameInp.value = folder;
                    const imgInp = byId<HTMLInputElement>("p-image");
                    if (!imgInp.value.trim() && folder) {
                        imgInp.value = `${folder.toLowerCase()}:latest`;
                        if (bindAutoSynced) {
                            pBindInp.value = imgInp.value;
                        }
                    }
                }
            }
        } catch (err) {
            showToast(describeError(err), "error");
        }
    });

    // Scan latest *.jar helper
    byId("btn-scan-jar").addEventListener("click", async () => {
        const path = byId<HTMLInputElement>("p-path").value.trim();
        const jarDir = byId<HTMLInputElement>("p-jardir").value.trim();
        try {
            const jarName = await ProjectService.ScanLatestJar(path, jarDir);
            const argsArea = byId<HTMLTextAreaElement>("p-buildargs");
            const lines = argsArea.value
                .split("\n")
                .filter((l) => l.trim() && !l.trim().startsWith("JAR_FILE="));
            lines.push(`JAR_FILE=${jarName}`);
            argsArea.value = lines.join("\n");
            showToast(`已关联最新 Jar: ${jarName}`, "success");
        } catch (err) {
            showToast(describeError(err), "error");
        }
    });

    // Save project
    byId<HTMLFormElement>("project-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        const errBox = byId("project-form-error");
        errBox.classList.add("hidden");
        clearFieldInvalidHighlights();

        const draft: ProjectDraftInput = {
            name: byId<HTMLInputElement>("p-name").value.trim(),
            kind: byId<HTMLSelectElement>("p-kind").value,
            path: byId<HTMLInputElement>("p-path").value.trim(),
            dockerfilePath: byId<HTMLInputElement>("p-dockerfile").value.trim() || "Dockerfile",
            contextPath: byId<HTMLInputElement>("p-context").value.trim() || ".",
            imageTag: byId<HTMLInputElement>("p-image").value.trim(),
            jarDir: byId<HTMLInputElement>("p-jardir").value.trim(),
            preBuildCmd: byId<HTMLInputElement>("p-prebuild").value.trim(),
            bindContainerName: byId<HTMLInputElement>("p-bindcontainer").value.trim(),
            autoReplace: byId<HTMLInputElement>("p-autoreplace").checked,
            buildArgsText: byId<HTMLTextAreaElement>("p-buildargs").value,
        };

        const issue = validateProjectDraft(draft);
        if (issue) {
            renderFunErrorBanner(errBox, issue, applyProjectAutoFix);
            return;
        }

        const submitBtn = (e.currentTarget as HTMLFormElement).querySelector<HTMLButtonElement>(
            'button[type="submit"]',
        );
        if (submitBtn?.disabled) return;
        if (submitBtn) submitBtn.disabled = true;

        try {
            const proj = new Project({
                id: byId<HTMLFormElement>("project-form").dataset.editId || "",
                name: draft.name,
                kind: draft.kind as ProjectKind,
                path: draft.path,
                dockerfilePath: draft.dockerfilePath,
                contextPath: draft.contextPath,
                imageTag: draft.imageTag,
                jarDir: draft.jarDir,
                preBuildCmd: draft.preBuildCmd,
                bindContainerName: draft.bindContainerName,
                autoReplace: draft.autoReplace,
                buildArgsText: draft.buildArgsText,
            });
            await ProjectService.Save(proj);
            closeProjectModal();
            await loadProjects();
            showToast(`流水线「${proj.name}」已保存`, "success");
        } catch (err) {
            const msg = describeError(err);
            const mood = pickPlayfulEmojiForBackendError(msg);
            renderFunErrorBanner(errBox, {
                fieldId: "",
                emoji: mood.emoji,
                title: mood.title,
                detail: msg,
            });
        } finally {
            if (submitBtn) submitBtn.disabled = false;
        }
    });
}

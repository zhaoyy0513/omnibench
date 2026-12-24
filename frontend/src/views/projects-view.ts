// ============================================================================
// Build Pipelines View: Pre-Build Hooks, Multi-Node Batch Build & Auto-Replace
// ============================================================================

import { ProjectService, SettingsService } from "../../bindings/omnibench/services";
import { Kind as ProjectKind, Project } from "../../bindings/omnibench/internal/project/models";
import { displayTargetName, sortedTargets, state } from "../state";
import { t, tFmt } from "../i18n";
import { byId, describeError, escapeAttr, escapeHtml } from "../utils";
import { openConfirm, showToast } from "../ui/toast-confirm";
import { openMultiProjectBuild, openProjectBuild } from "../ui/workbench";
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

        // Header
        const head = document.createElement("div");
        head.className = "project-head";
        head.innerHTML = `
            <div style="min-width:0;flex:1;display:flex;flex-direction:column;gap:5px;">
                <div class="project-title-row">
                    <span class="kind-badge kind-${escapeAttr(kind)}">${escapeHtml(kind)}</span>
                    <span class="project-name" title="${escapeAttr(p.name)}">${escapeHtml(p.name)}</span>
                </div>
                <div>
                    <span class="pill pill-accent" title="${escapeAttr(p.imageTag)}">${escapeHtml(p.imageTag)}</span>
                </div>
            </div>
        `;

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "icon-btn icon-btn-sm danger";
        delBtn.title = t("act.remove");
        delBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>`;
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
        head.appendChild(delBtn);

        // Path
        const pathEl = document.createElement("div");
        pathEl.className = "project-path";
        pathEl.title = p.path;
        pathEl.textContent = p.path;

        // Hook & Auto-replace badges
        const hooksWrap = document.createElement("div");
        hooksWrap.className = "project-hooks";
        if (p.preBuildCmd) {
            const hc = document.createElement("span");
            hc.className = "hook-chip";
            hc.title = `构建前本机钩子: ${p.preBuildCmd}`;
            hc.textContent = `⚡ 预打包: ${p.preBuildCmd}`;
            hooksWrap.appendChild(hc);
        }
        if (p.bindContainerName) {
            const bc = document.createElement("span");
            bc.className = `hook-chip ${p.autoReplace ? "auto-replace" : ""}`;
            bc.textContent = p.autoReplace
                ? `↻ 自动无损替换: ${p.bindContainerName}`
                : `绑定容器: ${p.bindContainerName}`;
            hooksWrap.appendChild(bc);
        }

        // Multi-Target Check-Pills
        const targetSection = document.createElement("div");
        targetSection.className = "target-chips-wrap";

        const labelRow = document.createElement("div");
        labelRow.className = "target-chips-label";
        labelRow.innerHTML = `<span>构建部署目标（支持勾选多台并发发布）</span><span>已选 ${selected.size} 台</span>`;

        const chipsHost = document.createElement("div");
        chipsHost.className = "target-chips";

        const buildBtn = document.createElement("button");
        buildBtn.type = "button";
        buildBtn.className = "btn btn-primary btn-xs";

        const syncBuildBtnLabel = () => {
            labelRow.lastElementChild!.textContent = `已选 ${selected.size} 台`;
            buildBtn.disabled = selected.size === 0;
            buildBtn.textContent =
                selected.size === 0
                    ? "请先勾选服务器"
                    : selected.size > 1
                      ? `${t("act.batchBuild")} (${selected.size} 台)`
                      : t("act.build");
        };
        syncBuildBtnLabel();

        for (const tg of targets) {
            const chip = document.createElement("button");
            chip.type = "button";
            chip.className = `target-chip ${selected.has(tg.id) ? "selected" : ""}`;
            chip.textContent = displayTargetName(tg);
            chip.addEventListener("click", () => {
                if (selected.has(tg.id)) {
                    selected.delete(tg.id);
                } else {
                    selected.add(tg.id);
                }
                chip.classList.toggle("selected", selected.has(tg.id));
                syncBuildBtnLabel();
            });
            chipsHost.appendChild(chip);
        }
        targetSection.append(labelRow, chipsHost);

        // Footer actions
        const footer = document.createElement("div");
        footer.className = "project-footer";

        const editBtn = document.createElement("button");
        editBtn.type = "button";
        editBtn.className = "btn btn-ghost btn-xs";
        editBtn.textContent = t("act.edit");
        editBtn.addEventListener("click", () => openEditProjectModal(p));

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

        footer.append(editBtn, buildBtn);
        card.append(head, pathEl);
        if (hooksWrap.childElementCount > 0) card.appendChild(hooksWrap);
        card.append(targetSection, footer);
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
        }
    });
}

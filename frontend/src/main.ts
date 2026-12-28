// ============================================================================
// OmniBench — Per-Window Lazy Code-Split Entry Point (React + Tailwind + Motion)
// ============================================================================

import "./styles/tailwind.css";
import "./styles/tokens.css";
import "./styles/layout.css";
import "./styles/components.css";
import "./styles/markdown.css";
import "./styles/launcher.css";
import "./styles/translator.css";
import "./styles/git.css";

import { Events } from "@wailsio/runtime";
import { WindowService } from "../bindings/omnibench/services";
import { restoreTargetSnapshot, state, type ViewName } from "./state";
import { byId } from "./utils";
import { closeConfirm, initConfirmDialog, showToast } from "./ui/toast-confirm";
import {
    closeSettingsModal,
    closeWallpaperPreviewModal,
    exitPeekWallpaper,
    initSettingsModal,
    loadSettings,
    openAISettingsPane,
    openRandomWallpaperModal,
    openSettingsAt,
    setSettingsCallbacks,
    togglePeekWallpaper,
} from "./views/settings-modal";
import {
    closeTryItModal,
    initOnboardingWindowBridge,
    initTryItModal,
    isTourCompleted,
    maybeStartOnboarding,
} from "./ui/onboarding";

let pollTimer: ReturnType<typeof setInterval> | undefined;

// Native desktop polish: suppress raw browser right-click menu on empty chrome
// while preserving native copy/paste inside inputs/textareas and custom menus.
function wireNativeDesktopFeel() {
    document.addEventListener("contextmenu", (e) => {
        if (e.defaultPrevented) return;
        const target = e.target as HTMLElement | null;
        if (!target) return;
        const tag = target.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || target.isContentEditable) return;
        if (target.closest(".xterm, #md-preview-paper, .tr-md-preview")) return;
        e.preventDefault();
    });
}

function wireCommonEscape(extraClosers: Array<() => boolean>) {
    document.addEventListener("keydown", (e) => {
        if (e.key !== "Escape") return;
        for (const fn of extraClosers) {
            if (fn()) return;
        }
        if (exitPeekWallpaper()) return;
        const modals: Array<[string, () => void]> = [
            ["confirm-modal", closeConfirm],
            ["tour-tryit-modal", closeTryItModal],
            ["wallpaper-preview-modal", closeWallpaperPreviewModal],
            ["settings-modal", closeSettingsModal],
        ];
        for (const [id, closer] of modals) {
            const el = document.getElementById(id);
            if (el && !el.classList.contains("hidden")) {
                closer();
                return;
            }
        }
    });
}

async function boot() {
    const toolMode = new URLSearchParams(window.location.search).get("tool") || "launcher";
    document.body.dataset.tool = toolMode;

    wireNativeDesktopFeel();
    initConfirmDialog();
    initTryItModal();
    initSettingsModal();

    // 1. Launcher Hub Window (React + Tailwind + Motion — zero xterm / zero mermaid!)
    if (toolMode === "launcher") {
        wireCommonEscape([]);
        const host = byId("launcher-shell");
        host.classList.remove("hidden");
        const { mountLauncherApp } = await import("./react/mount");
        mountLauncherApp(host, {
            onOpenSettings: () => openSettingsAt("general"),
            onOpenWallpaper: openRandomWallpaperModal,
            onTogglePeek: togglePeekWallpaper,
        });
        await loadSettings();
        Events.On("window:launcher-restored", (ev) => {
            const reason = String((ev as { data?: unknown })?.data ?? "");
            host.classList.remove("tray-rise-in");
            void host.offsetWidth;
            host.classList.add("tray-rise-in");
            window.setTimeout(() => host.classList.remove("tray-rise-in"), 420);
            if (reason === "single-instance") {
                showToast("检测到 OmniBench 已在后台运行，已从右下角托盘唤起当前实例", "neutral", {
                    durationMs: 4000,
                });
            }
        });
        const hadPending = initOnboardingWindowBridge("launcher", () => {});
        if (!hadPending) {
            maybeStartOnboarding("launcher", { delayMs: 600 });
        }
        return;
    }

    // 2. Standalone Translator Window (React + Tailwind + Motion — zero xterm / zero mermaid!)
    if (toolMode === "translator") {
        wireCommonEscape([]);
        const host = byId("translator-shell");
        host.classList.remove("hidden");
        const { mountTranslatorApp } = await import("./react/mount");
        mountTranslatorApp(host, {
            onOpenAISettings: openAISettingsPane,
            onOpenWallpaper: openRandomWallpaperModal,
        });
        await loadSettings();
        const hadPending = initOnboardingWindowBridge("translator", () => {});
        if (!hadPending) {
            maybeStartOnboarding("translator", { delayMs: 600 });
        }
        return;
    }

    // 2b. Standalone Git Workbench Window (React + Tailwind + Motion)
    if (toolMode === "git") {
        wireCommonEscape([]);
        const host = byId("git-shell");
        host.classList.remove("hidden");
        const { mountGitApp } = await import("./react/mount");
        mountGitApp(host, {
            onOpenSettings: () => openSettingsAt("general"),
            onOpenWallpaper: openRandomWallpaperModal,
        });
        await loadSettings();
        const hadPending = initOnboardingWindowBridge("git", (tourId) => {
            window.dispatchEvent(new CustomEvent("omnibench:git-tour-nav", { detail: tourId }));
        });
        if (!hadPending) {
            maybeStartOnboarding("git_overview", { delayMs: 600 });
        }
        return;
    }

    // 3. Standalone Markdown Studio Window (Lazy loads only Markdown + Mermaid)
    if (toolMode === "markdown") {
        document.body.classList.add("tool-standalone-markdown");
        const md = await import("./views/markdown-view");
        wireCommonEscape([
            () => md.closeMermaidLightbox(),
            () => md.closeMarkdownOverlays(),
            () => md.exitMarkdownImmersive(),
        ]);

        md.initMarkdownView();
        md.setMarkdownCallbacks({
            onMinimizeImmersive: () => {
                md.exitMarkdownImmersive();
                void WindowService.FocusLauncher();
            },
            onRestoreImmersive: () => {
                state.activeView = "markdown";
                md.onEnterMarkdownView();
            },
        });

        byId("view-containers").classList.add("hidden");
        byId("global-context-bar").classList.add("hidden");
        byId("view-markdown").classList.remove("hidden");
        state.activeView = "markdown";
        md.onEnterMarkdownView();
        byId("app-shell").classList.remove("hidden");
        await loadSettings();
        const hadPending = initOnboardingWindowBridge("markdown", (tourId) => {
            if (
                tourId === "markdown_sidebar" ||
                tourId === "markdown_editor_ai" ||
                tourId === "markdown_immersive"
            ) {
                md.prepareMarkdownTour(tourId);
            }
        });
        if (!hadPending && !isTourCompleted("markdown_sidebar")) {
            md.prepareMarkdownTour("markdown_sidebar");
            maybeStartOnboarding("markdown_sidebar", { delayMs: 550 });
        }
        return;
    }

    // 3b. Standalone Developer Toolbox Window (lazy — only toolbox logic)
    if (toolMode === "toolbox") {
        document.body.classList.add("tool-standalone-toolbox");
        const toolbox = await import("./views/toolbox-view");
        wireCommonEscape([]);
        toolbox.initToolboxView();
        byId("view-containers").classList.add("hidden");
        byId("global-context-bar").classList.add("hidden");
        byId("view-toolbox").classList.remove("hidden");
        state.activeView = "toolbox";
        byId("app-shell").classList.remove("hidden");
        await loadSettings();
        const hadPending = initOnboardingWindowBridge("toolbox", () => {});
        if (!hadPending) {
            maybeStartOnboarding("deploy_toolbox", { delayMs: 550 });
        }
        return;
    }

    // 4. Standalone Deploy Window (Lazy loads xterm + Docker views — zero mermaid!)
    const [
        ,
        workbench,
        sidebar,
        containersView,
        imagesView,
        projectsView,
        sftpView,
        composeUi,
    ] = await Promise.all([
        import("@xterm/xterm/css/xterm.css"),
        import("./ui/workbench"),
        import("./views/sidebar"),
        import("./views/containers-view"),
        import("./views/images-view"),
        import("./views/projects-view"),
        import("./views/sftp-view"),
        import("./ui/compose"),
    ]);

    const resetPollTimer = () => {
        if (pollTimer) {
            clearInterval(pollTimer);
            pollTimer = undefined;
        }
        if (state.pollDisabled || state.pollIntervalSec <= 0) return;
        const ms = Math.max(2000, state.pollIntervalSec * 1000);
        pollTimer = setInterval(() => {
            if (state.activeView === "containers") {
                void containersView.refreshContainers({ silent: true });
            }
        }, ms);
    };

    const switchView = (view: ViewName) => {
        workbench.unmaximizeWorkbench();
        state.activeView = view;
        const views: Array<{ name: ViewName; navId: string; paneId: string }> = [
            { name: "containers", navId: "nav-containers", paneId: "view-containers" },
            { name: "images", navId: "nav-images", paneId: "view-images" },
            { name: "projects", navId: "nav-projects", paneId: "view-projects" },
            { name: "nodes", navId: "nav-nodes", paneId: "view-nodes" },
            { name: "sftp", navId: "nav-sftp", paneId: "view-sftp" },
        ];
        for (const v of views) {
            const active = v.name === view;
            document.getElementById(v.navId)?.classList.toggle("active", active);
            byId(v.paneId).classList.toggle("hidden", !active);
        }
        const isServerScope = view === "containers" || view === "images";
        byId("global-context-bar").classList.remove("hidden");
        document.getElementById("context-bar-server-group")?.classList.toggle("hidden", !isServerScope);
        document.getElementById("context-host-hint")?.classList.toggle("hidden", !isServerScope);
        const modPill = document.getElementById("context-bar-module-pill");
        modPill?.classList.toggle("hidden", isServerScope);
        if (!isServerScope) {
            const nameEl = document.getElementById("context-bar-module-name");
            const subEl = document.getElementById("context-bar-module-sub");
            if (view === "projects") {
                if (nameEl) nameEl.textContent = "构建与发布流水线";
                if (subEl) subEl.textContent = "本机预打包 · 多节点并发构建 · 无损替换";
            } else if (view === "sftp") {
                if (nameEl) nameEl.textContent = "远程文件管理";
                if (subEl) subEl.textContent = "SSH 节点浏览 · 上传下载 · 在线编辑";
            } else {
                if (nameEl) nameEl.textContent = "服务器节点管理";
                if (subEl) subEl.textContent = "SSH / TCP 2375 节点池与批量巡检";
            }
        }

        if (view === "containers") {
            void containersView.refreshContainers({
                silent: state.containers.length > 0,
                usedCache: state.containers.length > 0,
            });
            maybeStartOnboarding("deploy_containers", { delayMs: 360 });
        } else if (view === "images") {
            void imagesView.refreshImages({
                silent: state.images.length > 0,
                usedCache: state.images.length > 0,
            });
            maybeStartOnboarding("deploy_images", { delayMs: 360 });
        } else if (view === "projects") {
            projectsView.renderProjects();
            maybeStartOnboarding("deploy_projects", { delayMs: 360 });
        } else if (view === "nodes") {
            sidebar.renderAllTargetSurfaces();
            maybeStartOnboarding("deploy_nodes", { delayMs: 360 });
        } else if (view === "sftp") {
            void sftpView.refreshSftp();
            maybeStartOnboarding("deploy_sftp", { delayMs: 360 });
        }
    };

    const handleTargetChanged = async (newTargetId: string) => {
        const hadCache = restoreTargetSnapshot(newTargetId);
        containersView.renderContainers();
        imagesView.renderImagesAndStorage();
        projectsView.renderProjects();
        sidebar.renderAllTargetSurfaces();
        if (state.activeView === "sftp") {
            void sftpView.refreshSftp();
        }

        if (state.activeView === "images") {
            await Promise.all([
                imagesView.refreshImages({ usedCache: hadCache }),
                containersView.refreshContainers({ silent: true, usedCache: hadCache }),
            ]);
        } else {
            await containersView.refreshContainers({ usedCache: hadCache });
            void imagesView.refreshImages({ silent: true, usedCache: hadCache });
        }
    };

    wireCommonEscape([
        () => {
            if (!byId("switcher-popover").classList.contains("hidden")) {
                sidebar.closeSwitcherPopover();
                return true;
            }
            const deployModals: Array<[string, () => void]> = [
                ["run-image-modal", imagesView.closeRunImageModal],
                ["transfer-modal", imagesView.closeTransferModal],
                ["quick-pull-modal", imagesView.closeQuickPullModal],
                ["image-search-modal", imagesView.closeImageSearchModal],
                ["detail-modal", containersView.closeDetailModal],
                ["target-modal", sidebar.closeTargetModal],
                ["project-modal", projectsView.closeProjectModal],
                ["compose-modal", composeUi.closeComposeModal],
                ["sftp-edit-modal", sftpView.closeSftpEditor],
            ];
            for (const [id, closer] of deployModals) {
                if (!byId(id).classList.contains("hidden")) {
                    closer();
                    return true;
                }
            }
            return false;
        },
    ]);

    byId("app-shell").classList.remove("hidden");
    workbench.initWorkbench();
    sidebar.initSidebar();
    containersView.initContainersView();
    imagesView.initImagesView();
    projectsView.initProjectsView();
    sftpView.initSftpView();
    composeUi.initComposeView();

    // SFTP guidance: jump straight to node management to add an SSH server.
    byId("btn-sftp-goto-nodes").addEventListener("click", () => switchView("nodes"));

    sidebar.setSidebarCallbacks({
        onTargetChanged: handleTargetChanged,
        onViewSwitched: switchView,
    });

    workbench.setWorkbenchCallbacks({
        onContainersChanged: async () => {
            switchView("containers");
            await containersView.refreshContainers();
        },
    });

    imagesView.setImagesCallbacks({
        onContainerStarted: async () => {
            switchView("containers");
            await containersView.refreshContainers();
        },
    });

    setSettingsCallbacks({
        onLanguageChanged: () => {
            sidebar.renderAllTargetSurfaces();
            containersView.renderContainers();
            imagesView.renderImages();
            projectsView.renderProjects();
        },
        onPollIntervalChanged: resetPollTimer,
        onTermFontSizeChanged: workbench.updateWorkbenchFontSize,
        onStatsChanged: containersView.syncStatsButtonAppearance,
    });

    await loadSettings();
    await Promise.all([sidebar.loadTargets(), projectsView.loadProjects()]);
    projectsView.renderProjects();
    sidebar.renderAllTargetSurfaces();

    await Promise.all([
        containersView.refreshContainers(),
        imagesView.refreshImages({ silent: true }),
    ]);

    resetPollTimer();
    const hadPendingDeployTour = initOnboardingWindowBridge("deploy", (tourId) => {
        projectsView.closeProjectModal();
        sidebar.closeTargetModal();
        if (tourId === "deploy_containers") {
            switchView("containers");
        } else if (tourId === "deploy_images") {
            switchView("images");
        } else if (tourId === "deploy_projects") {
            switchView("projects");
        } else if (tourId === "deploy_nodes") {
            switchView("nodes");
        } else if (tourId === "deploy_project_modal") {
            switchView("projects");
            projectsView.openAddProjectModal(true);
        } else if (tourId === "deploy_target_modal") {
            switchView("nodes");
            sidebar.openAddTargetModal(true);
        } else if (tourId === "deploy_sftp") {
            switchView("sftp");
        } else if (tourId === "deploy_compose") {
            switchView("projects");
            composeUi.openComposeModal("", "");
        }
    });
    if (!hadPendingDeployTour) {
        maybeStartOnboarding("deploy_containers", { delayMs: 650 });
    }
}

window.addEventListener("beforeunload", () => {
    if (pollTimer) clearInterval(pollTimer);
});

void boot();

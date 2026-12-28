// ============================================================================
// Preferences Center: Connection/Polling, Terminal/Logs & Crystal Wallpaper UI
// ============================================================================

import { Events } from "@wailsio/runtime";
import { SettingsService, WindowService } from "../../bindings/omnibench/services";
import { MigrateItem, type MigrateDirSummary, type MigrateProgressEvent } from "../../bindings/omnibench/services/models";
import { Data as SettingsData } from "../../bindings/omnibench/internal/settings/models";
import type { FetchResult as WallpaperFetchResult } from "../../bindings/omnibench/internal/wallpaper/models";
import { SettingsMigrateProgress, SettingsUpdated } from "../../bindings/events";
import {
    applyDockPosition,
    applyTheme,
    applyUiDensity,
    state,
    type DockPosition,
    type ThemeMode,
    type UiDensity,
} from "../state";
import { applyLanguageToDOM, getLangSetting, setLangSetting } from "../i18n";
import { byId, describeError } from "../utils";
import { showToast } from "../ui/toast-confirm";
import {
    inspectExistingWallpaper,
    processWallpaperDataUrl,
    processWallpaperFile,
    removeSmartWallpaper,
    renderSmartWallpaper,
} from "../ui/smart-wallpaper";
import {
    ONBOARDING_TOURS,
    getCompletedTours,
    getCurrentOnboardingWindow,
    launchTourOrJump,
    resetTours,
    type OnboardingTourId,
} from "../ui/onboarding";

let onLanguageChanged: (() => void) | null = null;
let onPollIntervalChanged: (() => void) | null = null;
let onTermFontSizeChanged: ((px: number) => void) | null = null;
let onStatsChanged: (() => void) | null = null;

let cachedAI = {
    aiProtocol: "openai",
    aiBaseUrl: "https://api.openai.com/v1",
    aiApiKey: "",
    aiModel: "gpt-4o-mini",
    translateAiModel: "",
    translateSystemPrompt: "",
    translateAiEnabled: false,
};

let currentBgUrl = "";
let currentBgIsPortrait = false;
let currentBgLuminance = 110;
let currentBgPosX = 50;
let currentBgPosY = 32;
let hasPreviousBg = false;
// Per-module wallpaper scope: the launcher wallpaper is the base; every other
// module may override it with its own independent wallpaper.
let currentModuleOverride: string | null = null; // null = following launcher wallpaper
let modulePrevOverride: string | null = null; // override before the last module apply (session-scoped revert)
let activeSettingsPane: "general" | "terminal" | "appearance" | "paths" | "ai" | "onboarding" | "about" = "general";

const MODULE_WALLPAPER_NAMES: Record<string, string> = {
    launcher: "启动台",
    deploy: "Deploy",
    markdown: "Markdown",
    translator: "翻译器",
    git: "Git 总控台",
    toolbox: "小工具箱",
};

function currentModuleId(): string {
    const raw = (document.body.dataset.tool || "").trim();
    return raw && MODULE_WALLPAPER_NAMES[raw] ? raw : "launcher";
}

function joinWinPath(base: string, ...parts: string[]): string {
    const clean = base.replace(/[\\/]+$/, "");
    return [clean, ...parts].join("\\");
}

function updateDerivedSubpathHints() {
    const nodeRoot = byId<HTMLInputElement>("setting-node-root").value.trim();
    byId("node-subpaths-hint").textContent = nodeRoot
        ? `自动派生：${joinWinPath(nodeRoot, "cache")}（缓存） + ${joinWinPath(nodeRoot, "global")}（全局包/pnpm）`
        : "填一个根目录，构建时自动派生并注入 cache\\（缓存）+ global\\（全局包/pnpm）两个子目录";

    const pyRoot = byId<HTMLInputElement>("setting-python-root").value.trim();
    byId("python-subpaths-hint").textContent = pyRoot
        ? `自动派生：${joinWinPath(pyRoot, "cache")}（pip/uv 缓存） + ${joinWinPath(pyRoot, "packages")}（依赖包）`
        : "填一个根目录，构建时自动派生并注入 cache\\（pip/uv 缓存）+ packages\\（依赖包）两个子目录";
}

function syncBgPreviewThumbnails() {
    const bgCss = currentBgUrl ? `url(${currentBgUrl})` : "";
    byId("bg-preview").style.backgroundImage = bgCss;
    byId("bg-focal-pad").style.backgroundImage = bgCss;
}

function syncFocalPadUI() {
    const dot = byId("bg-focal-dot");
    dot.style.left = `${currentBgPosX}%`;
    dot.style.top = `${currentBgPosY}%`;
    byId("val-bg-focal").textContent = `X ${currentBgPosX}% · Y ${currentBgPosY}%`;
}

function syncRevertButtons() {
    byId("btn-wp-revert").classList.toggle("hidden", !hasPreviousBg);
}

// Multi-select target modules for syncing the applied wallpaper.
const wpSyncTargets = new Set<string>();

function syncWpTriggerLabel() {
    const labelEl = document.getElementById("wp-sync-trigger-label");
    if (!labelEl) return;
    const mod = currentModuleId();
    const available = Object.keys(MODULE_WALLPAPER_NAMES).filter((k) => k !== mod);
    const chosen = available.filter((k) => wpSyncTargets.has(k));
    if (chosen.length === 0) {
        labelEl.textContent = "仅当前模块";
    } else if (chosen.length === available.length) {
        labelEl.textContent = "全部模块";
    } else if (chosen.length <= 2) {
        labelEl.textContent = chosen.map((k) => MODULE_WALLPAPER_NAMES[k]).join("、");
    } else {
        labelEl.textContent = `${MODULE_WALLPAPER_NAMES[chosen[0]]} 等 ${chosen.length} 个模块`;
    }
}

function renderWpSyncPicker() {
    const list = document.getElementById("wp-sync-list");
    if (!list) return;
    const mod = currentModuleId();
    list.innerHTML = "";
    for (const [id, name] of Object.entries(MODULE_WALLPAPER_NAMES)) {
        if (id === mod) continue;
        const lbl = document.createElement("label");
        lbl.className = "wp-sync-item";
        const chk = document.createElement("input");
        chk.type = "checkbox";
        chk.checked = wpSyncTargets.has(id);
        chk.dataset.syncMod = id;
        chk.addEventListener("change", () => {
            if (chk.checked) wpSyncTargets.add(id);
            else wpSyncTargets.delete(id);
            syncWpTriggerLabel();
        });
        const txt = document.createElement("span");
        txt.textContent = id === "launcher" ? "启动台（含跟随模块）" : name;
        lbl.append(chk, txt);
        list.appendChild(lbl);
    }
    syncWpTriggerLabel();
}

// Scope banner + multi-select sync dropdown inside the random-wallpaper preview modal.
function syncWallpaperScopeUI() {
    const mod = currentModuleId();
    const isLauncher = mod === "launcher";
    const followBtn = document.getElementById("btn-wp-follow-launcher");
    followBtn?.classList.toggle("hidden", isLauncher || currentModuleOverride === null);
    const hint = document.getElementById("wp-scope-hint");
    if (hint) {
        hint.textContent = isLauncher
            ? "正在更换「启动台壁纸」：跟随启动台的模块会自动同步，也可勾选下方指定模块覆盖"
            : `正在为「${MODULE_WALLPAPER_NAMES[mod]}」设置独立壁纸${currentModuleOverride ? "" : "（当前跟随启动台）"}`;
    }
    renderWpSyncPicker();
}

// Apply a confirmed wallpaper to the current window's scope plus any extra
// modules checked in the "同步到" multi-select dropdown.
async function applyWallpaperForCurrentScope(dataUrl: string, opacity: number): Promise<string[]> {
    const mod = currentModuleId();
    if (mod === "launcher") {
        await SettingsService.SetBackground(dataUrl, opacity);
        currentModuleOverride = null;
    } else {
        modulePrevOverride = currentModuleOverride;
        await SettingsService.SetModuleWallpaper(mod, dataUrl);
        currentModuleOverride = dataUrl;
    }
    const syncedNames: string[] = [];
    for (const targetMod of wpSyncTargets) {
        if (targetMod === mod || !MODULE_WALLPAPER_NAMES[targetMod]) continue;
        if (targetMod === "launcher") {
            await SettingsService.SetBackground(dataUrl, opacity);
        } else {
            await SettingsService.SetModuleWallpaper(targetMod, dataUrl);
        }
        syncedNames.push(MODULE_WALLPAPER_NAMES[targetMod]);
    }
    return syncedNames;
}

// Session-scoped revert for module overrides (the launcher keeps using the
// persisted PreviousBackgroundImage swap).
async function revertModuleWallpaper() {
    const mod = currentModuleId();
    if (mod === "launcher") return;
    try {
        await SettingsService.SetModuleWallpaper(mod, modulePrevOverride || "");
        currentModuleOverride = modulePrevOverride;
        modulePrevOverride = null;
        hasPreviousBg = false;
        syncRevertButtons();
        await loadSettings();
        refreshWallpaperDOM();
        setWallpaperPreviewMini(false);
        byId("wallpaper-preview-modal").classList.add("hidden");
        showToast("已恢复之前的壁纸", "success");
    } catch (err) {
        showToast(describeError(err), "error");
    }
}

async function revertToPreviousWallpaper() {
    if (currentModuleId() !== "launcher") {
        await revertModuleWallpaper();
        return;
    }
    try {
        const restored = await SettingsService.RevertBackground();
        currentBgUrl = restored;
        hasPreviousBg = true; // swapping keeps the just-replaced image available to toggle back!
        syncRevertButtons();
        byId("bg-preview").style.backgroundImage = restored ? `url(${restored})` : "";
        if (restored) {
            const info = await inspectExistingWallpaper(restored);
            currentBgIsPortrait = info.isPortrait;
            currentBgLuminance = info.luminance;
        }
        setWallpaperPreviewMini(false);
        resetWallpaperDialogPosition();
        byId("wallpaper-preview-modal").classList.add("hidden");
        refreshWallpaperDOM();
        showToast("已恢复到上一张保存的壁纸", "success");
    } catch (err) {
        showToast(describeError(err), "error");
    }
}

// Random wallpaper preview history & request guard
const wpHistory: WallpaperFetchResult[] = [];
let wpHistoryIdx = -1;
let wpFetchSeq = 0;
let wpFetching = false;
let wpDragOffsetX = 0;
let wpDragOffsetY = 0;

function resetWallpaperDialogPosition() {
    wpDragOffsetX = 0;
    wpDragOffsetY = 0;
    byId("wp-preview-dialog").style.transform = "";
}

function applyClampedWallpaperDialogOffset(nextX: number, nextY: number) {
    const dialog = byId("wp-preview-dialog");
    const w = dialog.offsetWidth || 780;
    const h = dialog.offsetHeight || 520;
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    // Dialog's natural centered origin is ((vw - w) / 2, (vh - h) / 2).
    // Keep the top header bar strictly inside the viewport (top >= 8px) and
    // leave at least 140px horizontal / 60px vertical grab margin on all sides.
    const naturalTop = Math.max(0, (vh - h) / 2);
    const minY = 8 - naturalTop;
    const maxY = vh - 64 - naturalTop;

    const naturalLeft = (vw - w) / 2;
    const minX = 140 - w - naturalLeft;
    const maxX = vw - 140 - naturalLeft;

    wpDragOffsetX = Math.round(Math.min(maxX, Math.max(minX, nextX)));
    wpDragOffsetY = Math.round(Math.min(maxY, Math.max(minY, nextY)));
    dialog.style.transform = `translate(${wpDragOffsetX}px, ${wpDragOffsetY}px)`;
}

function setWallpaperPreviewMini(mini: boolean) {
    const overlay = byId("wallpaper-preview-modal");
    overlay.classList.toggle("is-mini", mini);
    byId("btn-wp-mini").textContent = mini ? "⊞ 展开预览" : "⊟ 收起看全屏";
    if (mini) {
        closeSettingsModal();
        const liveChk = byId<HTMLInputElement>("wp-live-preview");
        if (!liveChk.checked) {
            liveChk.checked = true;
            const cur = wpHistoryIdx >= 0 ? wpHistory[wpHistoryIdx] : null;
            if (cur) applyTemporaryLivePreview(cur.dataUrl);
        }
    }
}

export function setSettingsCallbacks(cb: {
    onLanguageChanged: () => void;
    onPollIntervalChanged: () => void;
    onTermFontSizeChanged?: (px: number) => void;
    onStatsChanged?: () => void;
}) {
    onLanguageChanged = cb.onLanguageChanged;
    onPollIntervalChanged = cb.onPollIntervalChanged;
    onTermFontSizeChanged = cb.onTermFontSizeChanged ?? null;
    onStatsChanged = cb.onStatsChanged ?? null;
}

function syncPresetHighlight(trans: number, blur: number) {
    const activeId =
        blur === 0 && trans >= 88
            ? "preset-ultra"
            : blur === 0 && trans >= 72 && trans <= 86
              ? "preset-crystal"
              : blur >= 5 && trans >= 40 && trans <= 65
                ? "preset-frost"
                : "";

    for (const id of ["preset-crystal", "preset-ultra", "preset-frost"]) {
        const btn = byId(id);
        const on = id === activeId;
        btn.classList.toggle("btn-primary", on);
        btn.classList.toggle("btn-ghost", !on);
    }
}

// Higher transparencyPercent (10..96) => lower alpha (0.90..0.04) => MORE see-through!
function applyPanelCrystalState(transparencyPercent: number, blurPx: number) {
    const trans = Math.min(96, Math.max(5, transparencyPercent));
    const alpha = (100 - trans) / 100;
    const blur = Math.min(16, Math.max(0, blurPx));

    document.body.style.setProperty("--panel-alpha", alpha.toFixed(3));
    document.body.style.setProperty("--panel-blur", `${blur}px`);
    document.body.classList.toggle("high-trans", trans >= 55);

    byId("val-panel-trans").textContent = `${trans}%`;
    byId("val-panel-blur").textContent = blur === 0 ? "0px 无磨砂" : `${blur}px 毛玻璃`;
    syncPresetHighlight(trans, blur);
}

function applyBgScope(scope: string) {
    document.body.classList.toggle("bg-scope-right", scope === "right");
}

function refreshWallpaperDOM() {
    const opacity = Number(byId<HTMLInputElement>("setting-bg-opacity").value) || 90;
    const blur = Number(byId<HTMLInputElement>("setting-bg-blur").value) || 0;
    const zoom = Number(byId<HTMLInputElement>("setting-bg-zoom").value) || 100;
    const fit = byId<HTMLSelectElement>("setting-bg-fit").value || "cover";
    const smartContrast = byId<HTMLInputElement>("setting-smart-contrast").checked;
    const trans = Number(byId<HTMLInputElement>("setting-panel-trans").value) || 78;
    const pBlur = Number(byId<HTMLInputElement>("setting-panel-blur").value) || 0;

    byId("val-bg-opacity").textContent = `${opacity}%`;
    byId("val-bg-blur").textContent = `${blur}px`;
    byId("val-bg-zoom").textContent = `${zoom}%`;
    syncFocalPadUI();
    syncBgPreviewThumbnails();
    applyPanelCrystalState(trans, pBlur);

    if (!currentBgUrl) {
        removeSmartWallpaper();
        return;
    }

    renderSmartWallpaper({
        dataUrl: currentBgUrl,
        opacityPercent: opacity,
        blurPx: blur,
        fitMode: fit,
        posXPercent: currentBgPosX,
        posYPercent: currentBgPosY,
        zoomPercent: zoom,
        isPortrait: currentBgIsPortrait,
        luminance: currentBgLuminance,
        smartContrast,
    });
}

function buildOptionsPayload(): SettingsData {
    const pollRaw = Number(byId<HTMLSelectElement>("setting-poll").value);
    return new SettingsData({
        language: byId<HTMLSelectElement>("setting-language").value || "system",
        theme: byId<HTMLSelectElement>("setting-theme").value || "system",
        uiDensity: byId<HTMLSelectElement>("setting-density").value || "standard",
        dockPosition: byId<HTMLSelectElement>("setting-dock").value || "bottom",
        launcherCloseAction: byId<HTMLSelectElement>("setting-launcher-close").value || "ask",
        pollDisabled: pollRaw === 0,
        pollIntervalSec: pollRaw > 0 ? pollRaw : 5,
        connTimeoutSec: Number(byId<HTMLSelectElement>("setting-timeout").value) || 5,
        disableAutoStats: !byId<HTMLInputElement>("setting-autostats").checked,
        termFontSize: Number(byId<HTMLInputElement>("setting-term-fontsize").value) || 13,
        defaultLogTail: byId<HTMLSelectElement>("setting-log-tail").value || "500",
        defaultShell: byId<HTMLSelectElement>("setting-default-shell").value || "auto",
        pinnedTargets: [...state.pinnedTargetIds],
        backgroundOpacity: Number(byId<HTMLInputElement>("setting-bg-opacity").value) || 90,
        backgroundBlur: Number(byId<HTMLInputElement>("setting-bg-blur").value) || 0,
        backgroundFit: byId<HTMLSelectElement>("setting-bg-fit").value || "cover",
        backgroundPosX: currentBgPosX,
        backgroundPosY: currentBgPosY,
        backgroundZoom: Number(byId<HTMLInputElement>("setting-bg-zoom").value) || 100,
        backgroundScope: byId<HTMLSelectElement>("setting-bg-scope").value || "full",
        panelTransparency: Number(byId<HTMLInputElement>("setting-panel-trans").value) || 78,
        panelBlur: Number(byId<HTMLInputElement>("setting-panel-blur").value) || 0,
        disableSmartContrast: !byId<HTMLInputElement>("setting-smart-contrast").checked,
        wallpaperSource: byId<HTMLSelectElement>("setting-wp-source").value || "cn_acg",
        wallpaperLocalDir: byId<HTMLInputElement>("setting-wp-local-dir").value.trim(),
        wallpaperCustomUrl: byId<HTMLInputElement>("setting-wp-custom-url").value.trim(),
        storageRootDir: byId<HTMLInputElement>("setting-storage-root").value.trim(),
        mavenRepoDir: byId<HTMLInputElement>("setting-maven-repo").value.trim(),
        mavenSettingsFile: byId<HTMLInputElement>("setting-maven-settings").value.trim(),
        nodeRootDir: byId<HTMLInputElement>("setting-node-root").value.trim(),
        pythonRootDir: byId<HTMLInputElement>("setting-python-root").value.trim(),
        logExportDir: byId<HTMLInputElement>("setting-log-export-dir").value.trim(),
        aiProtocol: cachedAI.aiProtocol,
        aiBaseUrl: cachedAI.aiBaseUrl,
        aiApiKey: cachedAI.aiApiKey,
        aiModel: cachedAI.aiModel,
        translateAiModel: cachedAI.translateAiModel,
        translateSystemPrompt: cachedAI.translateSystemPrompt,
        translateAiEnabled: cachedAI.translateAiEnabled,
    });
}

function syncWallpaperSourceRows() {
    const src = byId<HTMLSelectElement>("setting-wp-source").value || "cn_acg";
    byId<HTMLSelectElement>("wp-quick-source").value = src;
    const searching = byId<HTMLInputElement>("settings-search").value.trim() !== "";
    if (!searching) {
        byId("row-wp-local-dir").classList.remove("hidden");
        byId("row-wp-custom-url").classList.toggle("hidden", src !== "custom");
    }
}

async function persistOptionsQuietly() {
    try {
        await SettingsService.SaveOptions(buildOptionsPayload());
    } catch (err) {
        showToast(describeError(err), "error");
    }
}

function hydrateUIFromSettings(saved: SettingsData) {
    const lang = saved.language || "system";
    setLangSetting(lang);
    byId<HTMLSelectElement>("setting-language").value = lang;
    applyLanguageToDOM();

    const theme = (saved.theme as ThemeMode) || "system";
    byId<HTMLSelectElement>("setting-theme").value = theme;
    applyTheme(theme);

    const density = (saved.uiDensity as UiDensity) || "standard";
    byId<HTMLSelectElement>("setting-density").value = density;
    applyUiDensity(density);

    const dock = (saved.dockPosition as DockPosition) || "bottom";
    byId<HTMLSelectElement>("setting-dock").value = dock;
    applyDockPosition(dock);

    byId<HTMLSelectElement>("setting-launcher-close").value = saved.launcherCloseAction || "ask";

    state.pollDisabled = Boolean(saved.pollDisabled);
    state.pollIntervalSec = saved.pollIntervalSec || 5;
    byId<HTMLSelectElement>("setting-poll").value = state.pollDisabled
        ? "0"
        : String(state.pollIntervalSec);

    state.connTimeoutSec = saved.connTimeoutSec || 5;
    byId<HTMLSelectElement>("setting-timeout").value = String(state.connTimeoutSec);

    state.statsEnabled = !saved.disableAutoStats;
    byId<HTMLInputElement>("setting-autostats").checked = state.statsEnabled;
    onStatsChanged?.();

    state.termFontSize = saved.termFontSize || 13;
    byId<HTMLInputElement>("setting-term-fontsize").value = String(state.termFontSize);
    byId("term-fontsize-val").textContent = `${state.termFontSize}px`;
    onTermFontSizeChanged?.(state.termFontSize);

    state.defaultLogTail = saved.defaultLogTail || "500";
    byId<HTMLSelectElement>("setting-log-tail").value = state.defaultLogTail;

    state.defaultShell = saved.defaultShell || "auto";
    byId<HTMLSelectElement>("setting-default-shell").value = state.defaultShell;

    state.pinnedTargetIds = Array.isArray(saved.pinnedTargets) ? [...saved.pinnedTargets] : [];

    const scope = saved.backgroundScope === "right" ? "right" : "full";
    byId<HTMLSelectElement>("setting-bg-scope").value = scope;
    applyBgScope(scope);

    const fit = saved.backgroundFit || "cover";
    byId<HTMLSelectElement>("setting-bg-fit").value = fit;

    const rawPosX = saved.backgroundPosX ?? 0;
    currentBgPosX = rawPosX > 0 && rawPosX <= 100 ? rawPosX : 50;

    const rawPosY = saved.backgroundPosY ?? 0;
    currentBgPosY = rawPosY > 0 && rawPosY <= 100 ? rawPosY : 32;
    syncFocalPadUI();

    const rawZoom = saved.backgroundZoom ?? 0;
    const zoom = rawZoom >= 100 && rawZoom <= 180 ? rawZoom : 100;
    byId<HTMLInputElement>("setting-bg-zoom").value = String(zoom);
    byId("val-bg-zoom").textContent = `${zoom}%`;

    const bgOp = saved.backgroundOpacity || 90;
    byId<HTMLInputElement>("setting-bg-opacity").value = String(bgOp);

    const bgBlur = saved.backgroundBlur || 0;
    byId<HTMLInputElement>("setting-bg-blur").value = String(bgBlur);

    const rawTrans = saved.panelTransparency ?? 0;
    const panelTrans = rawTrans > 0 && rawTrans <= 96 ? rawTrans : 78;
    byId<HTMLInputElement>("setting-panel-trans").value = String(panelTrans);

    const rawPBlur = saved.panelBlur ?? 0;
    const panelBlur = rawPBlur >= 0 && rawPBlur <= 16 ? rawPBlur : 0;
    byId<HTMLInputElement>("setting-panel-blur").value = String(panelBlur);

    byId<HTMLInputElement>("setting-smart-contrast").checked = !saved.disableSmartContrast;
    applyPanelCrystalState(panelTrans, panelBlur);

    const wpSrc = saved.wallpaperSource || "cn_acg";
    byId<HTMLSelectElement>("setting-wp-source").value = wpSrc;
    byId<HTMLInputElement>("setting-wp-local-dir").value = saved.wallpaperLocalDir || "";
    byId<HTMLInputElement>("setting-wp-custom-url").value = saved.wallpaperCustomUrl || "";
    byId<HTMLInputElement>("setting-storage-root").value = saved.storageRootDir || "";
    byId<HTMLInputElement>("setting-maven-repo").value = saved.mavenRepoDir || "";
    byId<HTMLInputElement>("setting-maven-settings").value = saved.mavenSettingsFile || "";
    byId<HTMLInputElement>("setting-node-root").value = saved.nodeRootDir || "";
    byId<HTMLInputElement>("setting-python-root").value = saved.pythonRootDir || "";
    byId<HTMLInputElement>("setting-log-export-dir").value = saved.logExportDir || "";
    cachedAI = {
        aiProtocol: saved.aiProtocol || "openai",
        aiBaseUrl: saved.aiBaseUrl || "https://api.openai.com/v1",
        aiApiKey: saved.aiApiKey || "",
        aiModel: saved.aiModel || "gpt-4o-mini",
        translateAiModel: saved.translateAiModel || "",
        translateSystemPrompt: saved.translateSystemPrompt || "",
        translateAiEnabled: Boolean(saved.translateAiEnabled),
    };
    updateDerivedSubpathHints();
    hasPreviousBg = Boolean(saved.previousBackgroundImage);
    syncRevertButtons();
    syncWallpaperSourceRows();
}

let currentAppDataDir = "";
let pendingMigrateItems: MigrateDirSummary[] = [];
let pendingPathApplier: (() => Promise<void>) | null = null;
let migrateRunning = false;

function formatBytesCompact(n: number): string {
    if (!n || n <= 0) return "0 B";
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
    return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function sameWinPath(a: string, b: string): boolean {
    const norm = (s: string) => s.trim().replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
    return norm(a) === norm(b);
}

async function promptMigrationIfNeeded(
    candidates: Array<{ kind: string; label: string; fromDir: string; toDir: string }>,
    applyNewPaths: () => Promise<void>,
) {
    const changed = candidates.filter(
        (c) => c.fromDir.trim() && c.toDir.trim() && !sameWinPath(c.fromDir, c.toDir),
    );
    if (changed.length === 0) {
        await applyNewPaths();
        return;
    }

    let summaries: MigrateDirSummary[] = [];
    try {
        summaries = await SettingsService.InspectMigrationDirs(
            changed.map((c) => new MigrateItem(c)),
        );
    } catch {
        summaries = [];
    }

    const withData = summaries.filter((s) => s.fileCount > 0);
    if (withData.length === 0) {
        // No existing files to move — just relocate AppData pointer if changed & save!
        const appItem = changed.find((c) => c.kind === "appdata");
        if (appItem) {
            currentAppDataDir = await SettingsService.RelocateAppDataDir(appItem.toDir);
        }
        await applyNewPaths();
        return;
    }

    pendingMigrateItems = withData;
    pendingPathApplier = applyNewPaths;

    const listEl = byId("migrate-list");
    listEl.innerHTML = "";
    for (let i = 0; i < withData.length; i++) {
        const s = withData[i];
        // Auto-check lightweight essential data (appdata, wallpapers, logs);
        // large package caches (>200MB) default unchecked so user chooses consciously.
        const defaultChecked =
            s.kind === "appdata" ||
            s.kind === "wallpapers" ||
            s.kind === "logs" ||
            s.totalBytes < 200 * 1024 * 1024;
        const row = document.createElement("label");
        row.style.cssText =
            "display:flex;align-items:flex-start;gap:9px;padding:9px 11px;border-radius:10px;border:1px solid var(--border);background:var(--bg-surface-2);cursor:pointer;";
        row.innerHTML = `
            <input type="checkbox" data-mig-idx="${i}" ${defaultChecked ? "checked" : ""} style="margin-top:3px;accent-color:var(--accent);"/>
            <div style="min-width:0;flex:1;">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                    <span style="font-size:12.5px;font-weight:700;color:var(--text);">${s.label}</span>
                    <span class="mono" style="font-size:11px;color:var(--accent);">${s.fileCount}${s.truncated ? "+" : ""} 文件 · ${formatBytesCompact(s.totalBytes)}</span>
                </div>
                <div class="mono" style="font-size:11px;color:var(--text-faint);margin-top:2px;word-break:break-all;">${s.fromDir} → ${s.toDir}</div>
            </div>
        `;
        listEl.appendChild(row);
    }

    byId("migrate-progress-box").classList.add("hidden");
    byId("migrate-progress-bar").style.width = "0%";
    byId("migrate-progress-pct").textContent = "0%";
    byId<HTMLButtonElement>("btn-migrate-cancel").disabled = false;
    byId<HTMLButtonElement>("btn-migrate-skip").disabled = false;
    byId<HTMLButtonElement>("btn-migrate-start").disabled = false;
    byId("migrate-modal").classList.remove("hidden");
}

export async function loadSettings() {
    try {
        const [saved, cfgDir] = await Promise.all([
            SettingsService.Get(),
            SettingsService.GetConfigDir().catch(() => ""),
        ]);
        currentAppDataDir = cfgDir || "";
        byId<HTMLInputElement>("setting-app-data-dir").value = currentAppDataDir;
        hydrateUIFromSettings(saved);

        // Effective wallpaper for this window: per-module override first,
        // then fall back to the launcher wallpaper.
        const mod = currentModuleId();
        currentModuleOverride = saved.moduleWallpapers?.[mod] || null;
        const effective = currentModuleOverride || saved.backgroundImage || "";
        if (effective) {
            currentBgUrl = effective;
            byId("bg-preview").style.backgroundImage = `url(${effective})`;
            const info = await inspectExistingWallpaper(effective);
            currentBgIsPortrait = info.isPortrait;
            currentBgLuminance = info.luminance;
            refreshWallpaperDOM();
        }
    } catch (err) {
        console.warn("loadSettings failed:", describeError(err));
        applyTheme("system");
    }
}

let pendingSettingsCloseCb: (() => void) | null = null;

export function closeSettingsModal() {
    const modal = byId("settings-modal");
    const wasOpen = !modal.classList.contains("hidden");
    modal.classList.add("hidden");
    if (wasOpen && pendingSettingsCloseCb) {
        const cb = pendingSettingsCloseCb;
        pendingSettingsCloseCb = null;
        cb();
    }
}

export function openSettingsAt(
    pane: "general" | "terminal" | "appearance" | "paths" | "ai" | "onboarding" | "about" = "general",
    onClose?: () => void,
) {
    pendingSettingsCloseCb = onClose || null;
    showSettingsPane(pane);
    byId("settings-modal").classList.remove("hidden");
}

export function openAISettingsPane(onClose?: () => void) {
    openSettingsAt("ai", onClose);
}

function syncOnboardingSelectionMeta() {
    const host = document.getElementById("onboarding-settings-groups");
    if (!host) return;
    const boxes = Array.from(host.querySelectorAll<HTMLInputElement>('input[type="checkbox"][data-tour-id]'));
    const checkedCount = boxes.filter((b) => b.checked).length;
    const selectAll = byId<HTMLInputElement>("onboarding-select-all");
    selectAll.checked = boxes.length > 0 && checkedCount === boxes.length;
    selectAll.indeterminate = checkedCount > 0 && checkedCount < boxes.length;
    byId("onboarding-selected-count").textContent = String(checkedCount);
}

function renderOnboardingSettingsPane() {
    const host = document.getElementById("onboarding-settings-groups");
    if (!host) return;
    const completed = getCompletedTours();
    const curWin = getCurrentOnboardingWindow();
    const doneCount = ONBOARDING_TOURS.filter((t) => completed[t.id]).length;
    byId("onboarding-progress-summary").textContent = `已完成 ${doneCount} / ${ONBOARDING_TOURS.length} 项引导`;

    // Preserve previous checkbox states if already rendered, otherwise default all checked
    const prevChecked = new Map<string, boolean>();
    host.querySelectorAll<HTMLInputElement>('input[type="checkbox"][data-tour-id]').forEach((b) => {
        if (b.dataset.tourId) prevChecked.set(b.dataset.tourId, b.checked);
    });

    host.innerHTML = "";
    const groups = new Map<string, typeof ONBOARDING_TOURS>();
    for (const tour of ONBOARDING_TOURS) {
        const list = groups.get(tour.group) || [];
        list.push(tour);
        groups.set(tour.group, list);
    }

    for (const [groupName, tours] of groups.entries()) {
        const sec = document.createElement("section");
        sec.className = "onboarding-group";

        const head = document.createElement("div");
        head.className = "onboarding-group-title";
        const groupDone = tours.filter((t) => completed[t.id]).length;
        head.innerHTML = `<span>${groupName}</span><span class="mono" style="opacity:0.75;">${groupDone}/${tours.length}</span>`;
        sec.appendChild(head);

        for (const tour of tours) {
            const isDone = Boolean(completed[tour.id]);
            const isSameWin = tour.window === curWin;
            const checked = prevChecked.has(tour.id) ? Boolean(prevChecked.get(tour.id)) : true;

            const card = document.createElement("div");
            card.className = "onboarding-tour-card";

            const chk = document.createElement("input");
            chk.type = "checkbox";
            chk.className = "onboarding-tour-chk";
            chk.dataset.tourId = tour.id;
            chk.checked = checked;
            chk.addEventListener("change", syncOnboardingSelectionMeta);

            const info = document.createElement("div");
            info.className = "onboarding-tour-info";
            info.innerHTML = `
                <div class="onboarding-tour-title-row">
                    <span class="onboarding-tour-title">${tour.title}</span>
                    <span class="reset-tour-badge ${isDone ? "done" : "pending"}">${isDone ? "已完成" : "未引导"}</span>
                    ${tour.hasTryIt ? `<span class="onboarding-tryit-tag">含试一试</span>` : ""}
                </div>
                <div class="onboarding-tour-desc">${tour.desc}</div>
            `;
            info.addEventListener("click", () => {
                chk.checked = !chk.checked;
                syncOnboardingSelectionMeta();
            });

            const playBtn = document.createElement("button");
            playBtn.type = "button";
            playBtn.className = "btn btn-ghost btn-xs onboarding-play-btn";
            playBtn.textContent = isSameWin ? "▶ 立即体验" : "↗ 跳转体验";
            playBtn.title = isSameWin
                ? "直接跳转到对应位置重新开始该引导"
                : "打开对应工具窗口并立即开始该引导";
            playBtn.addEventListener("click", () => {
                closeSettingsModal();
                void launchTourOrJump(tour.id);
            });

            card.append(chk, info, playBtn);
            sec.appendChild(card);
        }

        host.appendChild(sec);
    }

    syncOnboardingSelectionMeta();
}

function showSettingsPane(pane: "general" | "terminal" | "appearance" | "paths" | "ai" | "onboarding" | "about") {
    activeSettingsPane = pane;
    if (pane === "onboarding") {
        renderOnboardingSettingsPane();
    }
    const searchInput = byId<HTMLInputElement>("settings-search");
    if (searchInput.value.trim() !== "") {
        searchInput.value = "";
    }
    applySettingsSearch("");
}

function applySettingsSearch(rawQuery: string) {
    const q = rawQuery.trim().toLowerCase();
    const panes: Array<{ key: "general" | "terminal" | "appearance" | "paths" | "ai" | "onboarding" | "about"; navId: string; paneId: string }> = [
        { key: "general", navId: "settings-nav-general", paneId: "settings-pane-general" },
        { key: "terminal", navId: "settings-nav-terminal", paneId: "settings-pane-terminal" },
        { key: "appearance", navId: "settings-nav-appearance", paneId: "settings-pane-appearance" },
        { key: "paths", navId: "settings-nav-paths", paneId: "settings-pane-paths" },
        { key: "ai", navId: "settings-nav-ai", paneId: "settings-pane-ai" },
        { key: "onboarding", navId: "settings-nav-onboarding", paneId: "settings-pane-onboarding" },
        { key: "about", navId: "settings-nav-about", paneId: "settings-pane-about" },
    ];

    // Remove previous temporary search section headings
    document.querySelectorAll(".settings-search-heading").forEach((el) => el.remove());

    if (!q) {
        byId("settings-search-empty").classList.add("hidden");
        for (const p of panes) {
            const isActive = p.key === activeSettingsPane;
            byId(p.navId).classList.toggle("active", isActive);
            const paneEl = byId(p.paneId);
            paneEl.classList.toggle("hidden", !isActive);
            paneEl.querySelectorAll<HTMLElement>(".settings-row").forEach((row) => {
                row.classList.remove("hidden");
            });
        }
        syncWallpaperSourceRows();
        return;
    }

    let totalMatches = 0;
    const wpSrc = byId<HTMLSelectElement>("setting-wp-source").value || "cn_acg";

    for (const p of panes) {
        byId(p.navId).classList.remove("active");
        const paneEl = byId(p.paneId);
        let paneMatches = 0;
        paneEl.querySelectorAll<HTMLElement>(".settings-row").forEach((row) => {
            if (row.id === "row-wp-custom-url" && wpSrc !== "custom") {
                row.classList.add("hidden");
                return;
            }
            const text = (row.textContent || "").toLowerCase();
            const match = text.includes(q);
            row.classList.toggle("hidden", !match);
            if (match) paneMatches++;
        });
        paneEl.classList.toggle("hidden", paneMatches === 0);
        if (paneMatches > 0) {
            totalMatches += paneMatches;
            const heading = document.createElement("div");
            heading.className = "settings-search-heading";
            heading.textContent = paneEl.dataset.paneLabel || p.key;
            paneEl.insertBefore(heading, paneEl.firstChild);
        }
    }

    byId("settings-search-empty").classList.toggle("hidden", totalMatches > 0);
}

// ============================================================================
// Random Wallpaper Preview & Regret Modal
// ============================================================================

function renderWallpaperPreviewItem(item: WallpaperFetchResult | null) {
    const img = byId<HTMLImageElement>("wp-preview-img");
    const applyBtn = byId<HTMLButtonElement>("btn-wp-apply");
    const saveBtn = byId<HTMLButtonElement>("btn-wp-save");
    const prevBtn = byId<HTMLButtonElement>("btn-wp-prev");
    const srcBadge = byId("wp-preview-source");
    const resMeta = byId("wp-preview-res");

    const isCurrent = Boolean(item && item.dataUrl === currentBgUrl);
    const hasForward = wpHistoryIdx >= 0 && wpHistoryIdx < wpHistory.length - 1;
    const nextBtn = byId<HTMLButtonElement>("btn-wp-next");
    prevBtn.disabled = wpFetching || wpHistoryIdx <= 0;
    nextBtn.disabled = wpFetching;
    nextBtn.textContent = hasForward
        ? `下一张 → (${wpHistoryIdx + 1}/${wpHistory.length})`
        : "🎲 换下一张";
    applyBtn.disabled = wpFetching || !item || isCurrent;
    applyBtn.textContent = isCurrent ? "✓ 当前正在使用" : "✔ 替换为这张";
    saveBtn.disabled = wpFetching || !item;
    saveBtn.textContent = "💾 保存到本地图库";

    if (!item) {
        img.classList.add("hidden");
        img.src = "";
        resMeta.textContent = "";
        return;
    }

    img.onload = () => {
        if (!item.resolution && img.naturalWidth > 0 && img.naturalHeight > 0) {
            const dims = `${img.naturalWidth}×${img.naturalHeight}`;
            item.resolution = dims;
            if (wpHistoryIdx >= 0 && wpHistory[wpHistoryIdx] === item) {
                const shortTitle =
                    item.title && !item.title.startsWith("http") && item.title !== "current-wallpaper"
                        ? item.title
                        : "";
                resMeta.textContent = [dims, shortTitle].filter(Boolean).join(" · ");
            }
        }
    };
    img.src = item.dataUrl;
    img.classList.remove("hidden");
    srcBadge.textContent = isCurrent ? "当前壁纸" : item.source || "随机壁纸";
    const shortTitle =
        item.title && !item.title.startsWith("http") && item.title !== "current-wallpaper"
            ? item.title
            : "";
    resMeta.textContent = [item.resolution, shortTitle].filter(Boolean).join(" · ");

    if (!isCurrent && byId<HTMLInputElement>("wp-live-preview").checked) {
        applyTemporaryLivePreview(item.dataUrl);
    } else if (isCurrent) {
        refreshWallpaperDOM();
    }
}

function applyTemporaryLivePreview(dataUrl: string) {
    const opacity = Number(byId<HTMLInputElement>("setting-bg-opacity").value) || 90;
    const blur = Number(byId<HTMLInputElement>("setting-bg-blur").value) || 0;
    const zoom = Number(byId<HTMLInputElement>("setting-bg-zoom").value) || 100;
    const fit = byId<HTMLSelectElement>("setting-bg-fit").value || "cover";
    const smartContrast = byId<HTMLInputElement>("setting-smart-contrast").checked;
    renderSmartWallpaper({
        dataUrl,
        opacityPercent: opacity,
        blurPx: blur,
        fitMode: fit,
        posXPercent: currentBgPosX,
        posYPercent: currentBgPosY,
        zoomPercent: zoom,
        isPortrait: false,
        luminance: 110,
        smartContrast,
    });
}

export function closeWallpaperPreviewModal() {
    wpFetchSeq++; // invalidate any in-flight request
    wpFetching = false;
    setWallpaperPreviewMini(false);
    resetWallpaperDialogPosition();
    byId("wallpaper-preview-modal").classList.add("hidden");
    byId("wp-preview-loader").classList.add("hidden");
    // Always restore the actual saved wallpaper when user cancels / keeps current!
    refreshWallpaperDOM();
}

async function fetchNextRandomWallpaper() {
    const seq = ++wpFetchSeq;
    wpFetching = true;
    const errEl = byId("wp-preview-error");
    const loader = byId("wp-preview-loader");
    const nextBtn = byId<HTMLButtonElement>("btn-wp-next");
    const prevBtn = byId<HTMLButtonElement>("btn-wp-prev");
    const applyBtn = byId<HTMLButtonElement>("btn-wp-apply");
    const saveBtn = byId<HTMLButtonElement>("btn-wp-save");

    errEl.classList.add("hidden");
    loader.classList.remove("hidden");
    nextBtn.disabled = true;
    prevBtn.disabled = true;
    applyBtn.disabled = true;
    saveBtn.disabled = true;

    const source = byId<HTMLSelectElement>("wp-quick-source").value || "cn_acg";
    const sourceLabels: Record<string, string> = {
        cn_acg: "国内高速二次元",
        wallhaven: "Wallhaven 动漫 (SFW)",
        local_dir: "本地壁纸图库",
        custom: "自定义随机源",
    };
    const label = sourceLabels[source] || source;
    byId("wp-preview-source").textContent = label;
    byId("wp-preview-res").textContent = "";
    byId("wp-preview-loader-text").textContent = `正在从 ${label} 获取壁纸…`;

    const localDir = byId<HTMLInputElement>("setting-wp-local-dir").value.trim();
    const customUrl = byId<HTMLInputElement>("setting-wp-custom-url").value.trim();
    const lastRef = wpHistoryIdx >= 0 ? wpHistory[wpHistoryIdx]?.ref || "" : "";

    try {
        const res = await SettingsService.FetchRandomWallpaper(source, localDir, customUrl, lastRef);
        if (seq !== wpFetchSeq) return;
        // Truncate forward redo branch if user went back and clicked next
        if (wpHistoryIdx < wpHistory.length - 1) {
            wpHistory.splice(wpHistoryIdx + 1);
        }
        wpHistory.push(res);
        // Keep history capped at 15 images to save memory
        if (wpHistory.length > 15) {
            wpHistory.shift();
        }
        wpHistoryIdx = wpHistory.length - 1;
        wpFetching = false;
        loader.classList.add("hidden");
        nextBtn.disabled = false;
        renderWallpaperPreviewItem(res);
    } catch (err) {
        if (seq !== wpFetchSeq) return;
        wpFetching = false;
        loader.classList.add("hidden");
        nextBtn.disabled = false;
        errEl.textContent = describeError(err);
        errEl.classList.remove("hidden");
        renderWallpaperPreviewItem(wpHistoryIdx >= 0 ? wpHistory[wpHistoryIdx] : null);
    }
}

export function openRandomWallpaperModal() {
    closeSettingsModal();
    setWallpaperPreviewMini(false);
    resetWallpaperDialogPosition();
    byId<HTMLSelectElement>("wp-quick-source").value =
        byId<HTMLSelectElement>("setting-wp-source").value || "cn_acg";
    byId("wp-preview-error").classList.add("hidden");
    byId("wp-preview-loader").classList.add("hidden");
    wpSyncTargets.clear();
    document.getElementById("wp-sync-popover")?.classList.add("hidden");
    syncWallpaperScopeUI();
    byId("wallpaper-preview-modal").classList.remove("hidden");

    // Show the currently active wallpaper first so the user can inspect or save
    // it to their local library at any time, then click "换下一张" to roll!
    if (currentBgUrl) {
        wpFetchSeq++;
        wpFetching = false;
        byId<HTMLButtonElement>("btn-wp-next").disabled = false;
        wpHistory.length = 0;
        wpHistory.push({
            dataUrl: currentBgUrl,
            source: "当前壁纸",
            resolution: "",
            title: "current-wallpaper",
            ref: "__current__",
        });
        wpHistoryIdx = 0;
        renderWallpaperPreviewItem(wpHistory[0]);
    } else {
        wpHistory.length = 0;
        wpHistoryIdx = -1;
        void fetchNextRandomWallpaper();
    }
}

export function focusLauncherHub() {
    void WindowService.FocusLauncher();
}

export async function toggleQuickLanguage() {
    const cur = getLangSetting();
    const next = cur === "zh" ? "en" : "zh";
    setLangSetting(next);
    applyLanguageToDOM();
    const sel = document.getElementById("setting-language") as HTMLSelectElement | null;
    if (sel) sel.value = next;
    onLanguageChanged?.();
    await SettingsService.SetLanguage(next).catch(() => {});
    showToast(next === "zh" ? "已切换为中文" : "Switched to English");
}

function setPeekButtonsState(on: boolean) {
    document.querySelectorAll<HTMLElement>(".peek-wallpaper-btn").forEach((b) => {
        if (!b.dataset.origHtml) {
            b.dataset.origHtml = b.innerHTML;
        }
        if (on) {
            b.innerHTML = `<span>✕ 恢复 (ESC)</span>`;
        } else {
            b.innerHTML = b.dataset.origHtml;
        }
    });
}

export function exitPeekWallpaper(): boolean {
    if (!document.body.classList.contains("peek-wallpaper")) return false;
    document.body.classList.remove("peek-wallpaper");
    setPeekButtonsState(false);
    return true;
}

export function togglePeekWallpaper() {
    if (!currentBgUrl) {
        showToast("当前尚未设置壁纸，可点击「换壁纸」选一张");
        return;
    }
    const on = document.body.classList.toggle("peek-wallpaper");
    setPeekButtonsState(on);
}

export function initSettingsModal() {
    // Cross-window live sync: when ANY window changes wallpaper/theme/language/AI settings,
    // every other open OmniBench window immediately reloads and applies them!
    Events.On(SettingsUpdated, () => {
        void loadSettings();
    });

    window.matchMedia("(prefers-color-scheme: light)").addEventListener("change", () => {
        if (byId<HTMLSelectElement>("setting-theme").value === "system") {
            applyTheme("system");
            refreshWallpaperDOM();
        }
    });

    // Unified [data-omni-action] delegate for HTML top-right utility bars
    document.addEventListener("click", (e) => {
        const target = e.target as HTMLElement | null;
        if (!target) return;

        // Close multi-select wallpaper sync popover when clicking outside
        const syncPopover = document.getElementById("wp-sync-popover");
        if (syncPopover && !syncPopover.classList.contains("hidden") && !target.closest(".wp-sync-wrap")) {
            syncPopover.classList.add("hidden");
        }

        const btn = target.closest<HTMLElement>("[data-omni-action]");
        if (!btn) return;
        const action = btn.dataset.omniAction;
        if (action === "launcher") focusLauncherHub();
        else if (action === "lang") void toggleQuickLanguage();
        else if (action === "wallpaper") openRandomWallpaperModal();
        else if (action === "peek") togglePeekWallpaper();
        else if (action === "settings") openSettingsAt("general");
        else if (action === "ai-settings") openAISettingsPane();
    });

    // Multi-select wallpaper sync popover controls
    document.getElementById("wp-sync-trigger")?.addEventListener("click", (e) => {
        e.stopPropagation();
        document.getElementById("wp-sync-popover")?.classList.toggle("hidden");
    });
    document.getElementById("wp-sync-all")?.addEventListener("click", () => {
        const mod = currentModuleId();
        for (const id of Object.keys(MODULE_WALLPAPER_NAMES)) {
            if (id !== mod) wpSyncTargets.add(id);
        }
        renderWpSyncPicker();
    });
    document.getElementById("wp-sync-clear")?.addEventListener("click", () => {
        wpSyncTargets.clear();
        renderWpSyncPicker();
    });

    // 1-Click Peek Wallpaper on top-left brand avatar!
    byId("brand-avatar-btn").addEventListener("click", () => {
        if (currentBgUrl) {
            togglePeekWallpaper();
        } else {
            showSettingsPane("appearance");
            byId("settings-modal").classList.remove("hidden");
        }
    });

    document.getElementById("btn-open-settings")?.addEventListener("click", () => {
        showSettingsPane("general");
        byId("settings-modal").classList.remove("hidden");
    });
    byId("settings-nav-onboarding").addEventListener("click", () => showSettingsPane("onboarding"));
    byId<HTMLInputElement>("onboarding-select-all").addEventListener("change", (e) => {
        const checked = (e.target as HTMLInputElement).checked;
        byId("onboarding-settings-groups")
            .querySelectorAll<HTMLInputElement>('input[type="checkbox"][data-tour-id]')
            .forEach((box) => {
                box.checked = checked;
            });
        syncOnboardingSelectionMeta();
    });
    byId("btn-onboarding-reset-selected").addEventListener("click", () => {
        const selected = Array.from(
            byId("onboarding-settings-groups").querySelectorAll<HTMLInputElement>('input[type="checkbox"][data-tour-id]:checked'),
        ).map((b) => b.dataset.tourId as OnboardingTourId);

        if (selected.length === 0) {
            showToast("请至少勾选一项需要重置的引导", "error");
            return;
        }

        resetTours(selected);
        renderOnboardingSettingsPane();
        showToast(`已重置 ${selected.length} 项新手引导！下次进入对应页面会自动展示，也可直接点「▶ 立即体验」`, "success");
    });
    byId("btn-close-settings").addEventListener("click", closeSettingsModal);
    byId("settings-nav-general").addEventListener("click", () => showSettingsPane("general"));
    byId("settings-nav-terminal").addEventListener("click", () => showSettingsPane("terminal"));
    byId("settings-nav-appearance").addEventListener("click", () => showSettingsPane("appearance"));
    byId("settings-nav-paths").addEventListener("click", () => showSettingsPane("paths"));
    byId("settings-nav-ai").addEventListener("click", () => showSettingsPane("ai"));
    byId("settings-nav-about").addEventListener("click", () => showSettingsPane("about"));

    // Hydrate About pane with compiled Release + Dev version metadata
    let aboutRepoUrl = "https://github.com/zhaoyy0513/omnibench";
    let aboutReleasesUrl = "https://github.com/zhaoyy0513/omnibench/releases";
    let aboutCopySummary = "OmniBench";
    void SettingsService.GetAppInfo()
        .then((info) => {
            byId("about-app-name").textContent = info.appName || "OmniBench";
            byId("about-tagline").textContent = info.tagline || "All-in-One Productivity Workspace";
            byId("about-full-ver").textContent = info.fullVersion || info.releaseVersion;
            const badge = byId("about-channel-badge");
            badge.textContent = info.isDevBuild ? "DEV" : "RELEASE";
            badge.classList.toggle("is-dev", Boolean(info.isDevBuild));
            byId("about-release-ver").textContent = info.releaseVersion;
            byId("about-dev-ver").textContent = info.devVersion;
            byId("about-build-date").textContent = info.buildDate || "—";
            byId("about-runtime").textContent = `${info.goVersion} · ${info.platform}`;
            if (info.repoUrl) {
                aboutRepoUrl = info.repoUrl;
                byId("about-repo-url").textContent = info.repoUrl;
            }
            if (info.releasesUrl) {
                aboutReleasesUrl = info.releasesUrl;
            }
            byId("about-license").textContent = `${info.license || "MIT License"} · 遵循语义化大版本 + 本地开发小版本规范`;
            aboutCopySummary = `${info.appName} ${info.fullVersion} (Release: ${info.releaseVersion}, Dev: ${info.devVersion}, Build: ${info.buildDate}, Runtime: ${info.goVersion} ${info.platform})\n${aboutRepoUrl}`;
        })
        .catch(() => {});

    byId("btn-about-open-repo").addEventListener("click", () => {
        void SettingsService.OpenExternalURL(aboutRepoUrl).catch((err) => showToast(describeError(err), "error"));
    });
    byId("btn-about-open-releases").addEventListener("click", () => {
        void SettingsService.OpenExternalURL(aboutReleasesUrl).catch((err) => showToast(describeError(err), "error"));
    });
    byId("btn-about-copy-info").addEventListener("click", () => {
        void navigator.clipboard
            .writeText(aboutCopySummary)
            .then(() => showToast("已复制版本信息到剪贴板", "success"))
            .catch(() => showToast("复制失败", "error"));
    });

    // Mount React + shadcn/ui Combobox AI Settings panel lazily on demand
    let aiPanelMounted = false;
    const ensureAIPanelMounted = () => {
        if (aiPanelMounted) return;
        aiPanelMounted = true;
        void import("../react/mount").then((m) => {
            m.mountAISettingsPanel(byId("settings-pane-ai"));
        });
    };
    byId("settings-nav-ai").addEventListener("click", ensureAIPanelMounted);
    // Also mount immediately if user opens directly to AI pane
    const origNavAiObserver = new MutationObserver(() => {
        if (!byId("settings-pane-ai").classList.contains("hidden")) {
            ensureAIPanelMounted();
        }
    });
    origNavAiObserver.observe(byId("settings-pane-ai"), { attributes: true, attributeFilter: ["class"] });

    // Path Settings Tab Helpers
    const wireDirField = (inputId: string, pickBtnId: string, openBtnId: string, title: string) => {
        const inp = byId<HTMLInputElement>(inputId);
        byId(pickBtnId).addEventListener("click", async () => {
            try {
                const picked = await SettingsService.PickDirectory(title, inp.value.trim());
                if (!picked) return;
                inp.value = picked;
                updateDerivedSubpathHints();
                await persistOptionsQuietly();
                showToast(`已更新${title}：${picked}`, "success");
            } catch (err) {
                showToast(describeError(err), "error");
            }
        });
        byId(openBtnId).addEventListener("click", async () => {
            try {
                await SettingsService.OpenFolder(inp.value.trim());
            } catch (err) {
                showToast(describeError(err), "error");
            }
        });
        inp.addEventListener("change", () => {
            updateDerivedSubpathHints();
            void persistOptionsQuietly();
        });
    };

    wireDirField("setting-storage-root", "btn-pick-storage-root", "btn-open-storage-root", "统一数据根目录");
    wireDirField("setting-maven-repo", "btn-pick-maven-repo", "btn-open-maven-repo", "Maven 本地仓库");
    wireDirField("setting-node-root", "btn-pick-node-root", "btn-open-node-root", "Node / npm 根目录");
    wireDirField("setting-python-root", "btn-pick-python-root", "btn-open-python-root", "Python / pip 根目录");
    wireDirField("setting-log-export-dir", "btn-pick-log-export-dir", "btn-open-log-export-dir", "日志导出目录");

    byId("btn-pick-maven-settings").addEventListener("click", async () => {
        try {
            const inp = byId<HTMLInputElement>("setting-maven-settings");
            const cur = inp.value.trim();
            const dir = cur ? cur.replace(/[\\/][^\\/]+$/, "") : "";
            const picked = await SettingsService.PickFile("选择 Maven settings.xml", dir);
            if (!picked) return;
            inp.value = picked;
            await persistOptionsQuietly();
            showToast(`已设置 Maven settings.xml：${picked}`, "success");
        } catch (err) {
            showToast(describeError(err), "error");
        }
    });
    byId<HTMLInputElement>("setting-maven-settings").addEventListener("change", () => void persistOptionsQuietly());

    byId("btn-apply-storage-root").addEventListener("click", async () => {
        const root = byId<HTMLInputElement>("setting-storage-root").value.trim();
        if (!root) {
            showToast("请先选择或输入一个统一根目录（如 D:\\omnibench-data）", "error");
            return;
        }
        const nextMaven = joinWinPath(root, "maven", "repository");
        const nextNode = joinWinPath(root, "node");
        const nextPython = joinWinPath(root, "python");
        const nextWp = joinWinPath(root, "wallpapers");
        const nextLogs = joinWinPath(root, "logs");
        const nextData = joinWinPath(root, "data");

        const candidates = [
            { kind: "appdata", label: "应用数据与配置（含翻译缓存）", fromDir: currentAppDataDir, toDir: nextData },
            { kind: "wallpapers", label: "本地壁纸图库", fromDir: byId<HTMLInputElement>("setting-wp-local-dir").value.trim(), toDir: nextWp },
            { kind: "logs", label: "日志导出目录", fromDir: byId<HTMLInputElement>("setting-log-export-dir").value.trim(), toDir: nextLogs },
            { kind: "maven", label: "Maven 本地仓库", fromDir: byId<HTMLInputElement>("setting-maven-repo").value.trim(), toDir: nextMaven },
            { kind: "node", label: "Node / npm 根目录", fromDir: byId<HTMLInputElement>("setting-node-root").value.trim(), toDir: nextNode },
            { kind: "python", label: "Python / pip 根目录", fromDir: byId<HTMLInputElement>("setting-python-root").value.trim(), toDir: nextPython },
        ];

        await promptMigrationIfNeeded(candidates, async () => {
            byId<HTMLInputElement>("setting-maven-repo").value = nextMaven;
            byId<HTMLInputElement>("setting-node-root").value = nextNode;
            byId<HTMLInputElement>("setting-python-root").value = nextPython;
            byId<HTMLInputElement>("setting-wp-local-dir").value = nextWp;
            byId<HTMLInputElement>("setting-log-export-dir").value = nextLogs;
            byId<HTMLInputElement>("setting-app-data-dir").value = nextData;
            currentAppDataDir = nextData;
            updateDerivedSubpathHints();
            await persistOptionsQuietly();
            showToast(`已按根目录 ${root} 生成全部 6 项子目录路径`, "success");
        });
    });

    // Editable Application Data Directory (with migration detection!)
    const handleAppDataDirChange = async (nextDir: string) => {
        const clean = nextDir.trim();
        if (!clean || sameWinPath(clean, currentAppDataDir)) return;
        await promptMigrationIfNeeded(
            [{ kind: "appdata", label: "应用数据与配置（含翻译缓存）", fromDir: currentAppDataDir, toDir: clean }],
            async () => {
                byId<HTMLInputElement>("setting-app-data-dir").value = clean;
                currentAppDataDir = clean;
                await persistOptionsQuietly();
                showToast(`已切换应用数据目录至：${clean}`, "success");
            },
        );
    };
    byId("btn-pick-config-dir").addEventListener("click", async () => {
        try {
            const picked = await SettingsService.PickDirectory("选择应用数据与配置存储目录", currentAppDataDir);
            if (!picked) return;
            await handleAppDataDirChange(picked);
        } catch (err) {
            showToast(describeError(err), "error");
        }
    });
    byId<HTMLInputElement>("setting-app-data-dir").addEventListener("change", (e) => {
        void handleAppDataDirChange((e.target as HTMLInputElement).value);
    });

    // Migration Modal progress & actions
    Events.On(SettingsMigrateProgress, (ev: { data?: MigrateProgressEvent }) => {
        const p = ev?.data;
        if (!p) return;
        byId("migrate-progress-box").classList.remove("hidden");
        byId("migrate-progress-label").textContent = p.error
            ? `迁移出错：${p.error}`
            : p.done
              ? "✔ 迁移完成"
              : `正在迁移：${p.label}`;
        byId("migrate-progress-pct").textContent = `${p.percent}%`;
        byId("migrate-progress-bar").style.width = `${p.percent}%`;
        byId("migrate-progress-detail").textContent = p.done
            ? `共完成 ${p.doneFiles} 个文件 (${formatBytesCompact(p.doneBytes)})`
            : `${p.currentFile || ""} · ${p.doneFiles}/${p.totalFiles} 文件 (${formatBytesCompact(p.doneBytes)} / ${formatBytesCompact(p.totalBytes)})`;
    });

    byId("btn-migrate-cancel").addEventListener("click", () => {
        if (migrateRunning) return;
        byId("migrate-modal").classList.add("hidden");
        byId<HTMLInputElement>("setting-app-data-dir").value = currentAppDataDir;
        pendingPathApplier = null;
    });

    byId("btn-migrate-skip").addEventListener("click", async () => {
        if (migrateRunning) return;
        byId("migrate-modal").classList.add("hidden");
        const appItem = pendingMigrateItems.find((x) => x.kind === "appdata");
        if (appItem) {
            try {
                currentAppDataDir = await SettingsService.RelocateAppDataDir(appItem.toDir);
            } catch (err) {
                showToast(describeError(err), "error");
                return;
            }
        }
        const fn = pendingPathApplier;
        pendingPathApplier = null;
        if (fn) await fn();
    });

    byId("btn-migrate-start").addEventListener("click", async () => {
        if (migrateRunning) return;
        const selected: MigrateItem[] = [];
        byId("migrate-list")
            .querySelectorAll<HTMLInputElement>("input[data-mig-idx]")
            .forEach((chk) => {
                if (chk.checked) {
                    const item = pendingMigrateItems[Number(chk.dataset.migIdx)];
                    if (item) {
                        selected.push(
                            new MigrateItem({
                                kind: item.kind,
                                label: item.label,
                                fromDir: item.fromDir,
                                toDir: item.toDir,
                            }),
                        );
                    }
                }
            });

        migrateRunning = true;
        byId<HTMLButtonElement>("btn-migrate-cancel").disabled = true;
        byId<HTMLButtonElement>("btn-migrate-skip").disabled = true;
        byId<HTMLButtonElement>("btn-migrate-start").disabled = true;
        byId("migrate-progress-box").classList.remove("hidden");

        try {
            if (selected.length > 0) {
                await SettingsService.ExecuteMigration(selected);
            }
            const appItem = pendingMigrateItems.find((x) => x.kind === "appdata");
            if (appItem && !selected.some((x) => x.kind === "appdata")) {
                currentAppDataDir = await SettingsService.RelocateAppDataDir(appItem.toDir);
            }
            const fn = pendingPathApplier;
            pendingPathApplier = null;
            if (fn) await fn();
            setTimeout(() => {
                byId("migrate-modal").classList.add("hidden");
            }, 450);
            showToast("数据已安全迁移至新目录（原目录文件已保留作为备份）", "success");
        } catch (err) {
            showToast(describeError(err), "error");
            byId<HTMLButtonElement>("btn-migrate-cancel").disabled = false;
            byId<HTMLButtonElement>("btn-migrate-skip").disabled = false;
            byId<HTMLButtonElement>("btn-migrate-start").disabled = false;
        } finally {
            migrateRunning = false;
        }
    });

    byId<HTMLInputElement>("settings-search").addEventListener("input", (e) => {
        applySettingsSearch((e.target as HTMLInputElement).value);
    });

    // Random Wallpaper trigger inside Appearance settings
    byId("btn-settings-random-bg").addEventListener("click", openRandomWallpaperModal);

    byId<HTMLSelectElement>("setting-wp-source").addEventListener("change", async () => {
        syncWallpaperSourceRows();
        await persistOptionsQuietly();
    });
    byId("btn-pick-wp-dir").addEventListener("click", async () => {
        try {
            const cur = byId<HTMLInputElement>("setting-wp-local-dir").value.trim();
            const picked = await SettingsService.PickDirectory("选择本地壁纸文件夹", cur);
            if (!picked) return;
            byId<HTMLInputElement>("setting-wp-local-dir").value = picked;
            await persistOptionsQuietly();
            showToast(`已设置本地壁纸图库：${picked}`, "success");
        } catch (err) {
            showToast(describeError(err), "error");
        }
    });
    byId("btn-open-wp-dir").addEventListener("click", async () => {
        try {
            const cur = byId<HTMLInputElement>("setting-wp-local-dir").value.trim();
            await SettingsService.OpenWallpaperDir(cur);
        } catch (err) {
            showToast(describeError(err), "error");
        }
    });
    byId<HTMLInputElement>("setting-wp-local-dir").addEventListener("change", () => void persistOptionsQuietly());
    byId<HTMLInputElement>("setting-wp-custom-url").addEventListener("change", () => void persistOptionsQuietly());

    // Wallpaper Preview & Regret Modal controls
    byId("btn-wp-revert").addEventListener("click", () => void revertToPreviousWallpaper());
    byId("btn-wp-clear").addEventListener("click", async () => {
        const mod = currentModuleId();
        const hadPrev = Boolean(currentBgUrl);
        const prevOverride = currentModuleOverride;
        currentBgUrl = "";
        currentModuleOverride = null;
        document.body.classList.remove("peek-wallpaper");
        removeSmartWallpaper();
        byId("bg-preview").style.backgroundImage = "";
        const op = Number(byId<HTMLInputElement>("setting-bg-opacity").value) || 90;
        if (mod === "launcher") {
            await SettingsService.SetBackground("", op).catch(() => {});
        } else {
            await SettingsService.SetModuleWallpaper(mod, "").catch(() => {});
            await loadSettings().catch(() => {});
        }
        hasPreviousBg = true;
        modulePrevOverride = prevOverride;
        syncRevertButtons();
        closeWallpaperPreviewModal();
        showToast(
            mod === "launcher"
                ? "已清除启动台壁纸，恢复纯净背景"
                : `「${MODULE_WALLPAPER_NAMES[mod]}」已恢复跟随启动台壁纸`,
            "success",
            hadPrev
                ? {
                      actionLabel: "↩ 撤回恢复",
                      onAction: () => void revertToPreviousWallpaper(),
                      durationMs: 7000,
                  }
                : undefined,
        );
    });
    byId("btn-wp-follow-launcher").addEventListener("click", async () => {
        const mod = currentModuleId();
        if (mod === "launcher") return;
        try {
            await SettingsService.SetModuleWallpaper(mod, "");
            currentModuleOverride = null;
            modulePrevOverride = null;
            await loadSettings();
            refreshWallpaperDOM();
            closeWallpaperPreviewModal();
            showToast("已恢复跟随启动台壁纸", "success");
        } catch (err) {
            showToast(describeError(err), "error");
        }
    });
    byId("btn-close-wp-preview").addEventListener("click", closeWallpaperPreviewModal);
    byId("btn-wp-mini").addEventListener("click", () => {
        const isMini = byId("wallpaper-preview-modal").classList.contains("is-mini");
        setWallpaperPreviewMini(!isMini);
    });

    // Drag modal by header with strict viewport clamping so the header can NEVER escape off-screen
    const wpHead = byId("wp-preview-head");
    wpHead.addEventListener("dblclick", (e) => {
        if ((e.target as HTMLElement).closest("button")) return;
        resetWallpaperDialogPosition();
    });
    wpHead.addEventListener("pointerdown", (e) => {
        if ((e.target as HTMLElement).closest("button")) return;
        if (byId("wallpaper-preview-modal").classList.contains("is-mini")) return;
        const startX = e.clientX;
        const startY = e.clientY;
        const baseX = wpDragOffsetX;
        const baseY = wpDragOffsetY;
        const onMove = (ev: PointerEvent) => {
            applyClampedWallpaperDialogOffset(
                baseX + (ev.clientX - startX),
                baseY + (ev.clientY - startY),
            );
        };
        const onUp = () => {
            window.removeEventListener("pointermove", onMove);
            window.removeEventListener("pointerup", onUp);
            window.removeEventListener("pointercancel", onUp);
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onUp);
    });
    window.addEventListener("resize", () => {
        if (!byId("wallpaper-preview-modal").classList.contains("hidden") &&
            !byId("wallpaper-preview-modal").classList.contains("is-mini") &&
            (wpDragOffsetX !== 0 || wpDragOffsetY !== 0)) {
            applyClampedWallpaperDialogOffset(wpDragOffsetX, wpDragOffsetY);
        }
    });
    byId("btn-wp-save").addEventListener("click", async () => {
        const cur = wpHistoryIdx >= 0 ? wpHistory[wpHistoryIdx] : null;
        if (!cur || wpFetching) return;
        const saveBtn = byId<HTMLButtonElement>("btn-wp-save");
        saveBtn.disabled = true;
        saveBtn.textContent = "保存中…";
        try {
            const dir = byId<HTMLInputElement>("setting-wp-local-dir").value.trim();
            const saved = await SettingsService.SaveWallpaperToLibrary(
                cur.dataUrl,
                cur.title || "",
                dir,
            );
            const openFolder = () => {
                void SettingsService.OpenWallpaperDir(dir);
            };
            if (saved.duplicated) {
                saveBtn.textContent = "✓ 图库已有此图";
                showToast(`图库中已存在相同图片，未重复保存：${saved.fileName}`, "neutral", {
                    actionLabel: "📂 打开文件夹",
                    onAction: openFolder,
                    durationMs: 6000,
                });
            } else {
                saveBtn.textContent = "✓ 已保存到图库";
                showToast(
                    `已收藏到本地壁纸图库：${saved.fileName}${saved.converted ? "（webp 已转存为 jpg/png 通用格式）" : ""}`,
                    "success",
                    {
                        actionLabel: "📂 打开文件夹",
                        onAction: openFolder,
                        durationMs: 6000,
                    },
                );
            }
        } catch (err) {
            saveBtn.textContent = "💾 保存到本地图库";
            saveBtn.disabled = false;
            showToast(describeError(err), "error");
        }
    });
    byId("btn-wp-next").addEventListener("click", () => {
        if (wpFetching) return;
        // If user stepped backward in history, move forward through already-loaded
        // wallpapers first (0ms, no duplicate fetch); only fetch a new random one
        // when already at the end of the queue!
        if (wpHistoryIdx < wpHistory.length - 1) {
            wpHistoryIdx++;
            byId("wp-preview-error").classList.add("hidden");
            renderWallpaperPreviewItem(wpHistory[wpHistoryIdx]);
            return;
        }
        void fetchNextRandomWallpaper();
    });
    byId("btn-wp-prev").addEventListener("click", () => {
        if (wpFetching || wpHistoryIdx <= 0) return;
        wpHistoryIdx--;
        byId("wp-preview-error").classList.add("hidden");
        renderWallpaperPreviewItem(wpHistory[wpHistoryIdx]);
    });
    byId<HTMLSelectElement>("wp-quick-source").addEventListener("change", async (e) => {
        const src = (e.target as HTMLSelectElement).value || "cn_acg";
        byId<HTMLSelectElement>("setting-wp-source").value = src;
        syncWallpaperSourceRows();
        await persistOptionsQuietly();
        void fetchNextRandomWallpaper();
    });
    byId<HTMLInputElement>("wp-live-preview").addEventListener("change", (e) => {
        const checked = (e.target as HTMLInputElement).checked;
        byId("wallpaper-preview-modal").classList.toggle("wp-live-backdrop", checked);
        const cur = wpHistoryIdx >= 0 ? wpHistory[wpHistoryIdx] : null;
        if (checked && cur) {
            applyTemporaryLivePreview(cur.dataUrl);
        } else {
            refreshWallpaperDOM();
        }
    });
    byId("btn-wp-apply").addEventListener("click", async () => {
        const cur = wpHistoryIdx >= 0 ? wpHistory[wpHistoryIdx] : null;
        if (!cur || wpFetching) return;
        const applyBtn = byId<HTMLButtonElement>("btn-wp-apply");
        applyBtn.disabled = true;
        applyBtn.textContent = "应用中…";
        try {
            const mod = currentModuleId();
            const isLauncher = mod === "launcher";
            const hadPrev = Boolean(currentBgUrl);
            const analyzed = await processWallpaperDataUrl(cur.dataUrl);
            currentBgUrl = analyzed.dataUrl;
            currentBgIsPortrait = analyzed.isPortrait;
            currentBgLuminance = analyzed.luminance;

            byId("bg-preview").style.backgroundImage = `url(${analyzed.dataUrl})`;
            byId("bg-meta-hint").textContent =
                `来源：${cur.source} · 已优化至 ${analyzed.width}×${analyzed.height} 高清 WebP`;

            const bgOp = Number(byId<HTMLInputElement>("setting-bg-opacity").value) || 92;
            const syncedNames = await applyWallpaperForCurrentScope(analyzed.dataUrl, bgOp);
            hasPreviousBg = true;
            syncRevertButtons();
            refreshWallpaperDOM();
            setWallpaperPreviewMini(false);
            resetWallpaperDialogPosition();
            byId("wallpaper-preview-modal").classList.add("hidden");
            const baseScope = isLauncher ? "启动台壁纸" : `「${MODULE_WALLPAPER_NAMES[mod]}」`;
            const scopeText =
                syncedNames.length > 0
                    ? `${baseScope}并同步到 ${syncedNames.join("、")}`
                    : isLauncher
                        ? "启动台壁纸"
                        : `${baseScope}独立壁纸`;
            showToast(
                `已替换${scopeText}（${cur.source} · ${analyzed.width}×${analyzed.height}）`,
                "success",
                hadPrev
                    ? {
                          actionLabel: "↩ 撤回上一张",
                          onAction: () => void revertToPreviousWallpaper(),
                          durationMs: 8000,
                      }
                    : undefined,
            );
        } catch (err) {
            showToast(describeError(err), "error");
        } finally {
            applyBtn.textContent = "✔ 替换为这张";
            applyBtn.disabled = false;
        }
    });

    // General & Connection
    byId<HTMLSelectElement>("setting-language").addEventListener("change", async (e) => {
        const lang = (e.target as HTMLSelectElement).value;
        setLangSetting(lang);
        applyLanguageToDOM();
        onLanguageChanged?.();
        await persistOptionsQuietly();
    });

    byId<HTMLSelectElement>("setting-density").addEventListener("change", async (e) => {
        applyUiDensity((e.target as HTMLSelectElement).value as UiDensity);
        await persistOptionsQuietly();
    });
    byId<HTMLSelectElement>("setting-launcher-close").addEventListener("change", () => {
        void persistOptionsQuietly();
    });

    byId<HTMLSelectElement>("setting-poll").addEventListener("change", async (e) => {
        const v = Number((e.target as HTMLSelectElement).value);
        state.pollDisabled = v === 0;
        if (v > 0) state.pollIntervalSec = v;
        onPollIntervalChanged?.();
        await persistOptionsQuietly();
    });

    byId<HTMLSelectElement>("setting-timeout").addEventListener("change", async (e) => {
        state.connTimeoutSec = Number((e.target as HTMLSelectElement).value) || 5;
        await persistOptionsQuietly();
        showToast(`远程连接超时已设为 ${state.connTimeoutSec} 秒`, "success");
    });

    byId<HTMLInputElement>("setting-autostats").addEventListener("change", async (e) => {
        state.statsEnabled = (e.target as HTMLInputElement).checked;
        onStatsChanged?.();
        await persistOptionsQuietly();
    });

    byId("btn-open-config-dir").addEventListener("click", async () => {
        try {
            await SettingsService.OpenConfigDir();
        } catch (err) {
            showToast(describeError(err), "error");
        }
    });

    byId("btn-reset-settings").addEventListener("click", async () => {
        try {
            const fresh = await SettingsService.Reset();
            currentBgUrl = "";
            document.body.classList.remove("peek-wallpaper");
            removeSmartWallpaper();
            byId("bg-preview").style.backgroundImage = "";
            hydrateUIFromSettings(fresh);
            onLanguageChanged?.();
            onPollIntervalChanged?.();
            showToast("已恢复默认偏好设置", "success");
        } catch (err) {
            showToast(describeError(err), "error");
        }
    });

    // Terminal & Logs
    byId<HTMLSelectElement>("setting-dock").addEventListener("change", async (e) => {
        applyDockPosition((e.target as HTMLSelectElement).value as DockPosition);
        await persistOptionsQuietly();
    });

    byId<HTMLInputElement>("setting-term-fontsize").addEventListener("input", (e) => {
        const px = Number((e.target as HTMLInputElement).value) || 13;
        state.termFontSize = px;
        byId("term-fontsize-val").textContent = `${px}px`;
        onTermFontSizeChanged?.(px);
    });
    byId<HTMLInputElement>("setting-term-fontsize").addEventListener("change", () => void persistOptionsQuietly());

    byId<HTMLSelectElement>("setting-log-tail").addEventListener("change", async (e) => {
        state.defaultLogTail = (e.target as HTMLSelectElement).value || "500";
        await persistOptionsQuietly();
    });

    byId<HTMLSelectElement>("setting-default-shell").addEventListener("change", async (e) => {
        state.defaultShell = (e.target as HTMLSelectElement).value || "auto";
        await persistOptionsQuietly();
    });

    // Theme & Crystal Wallpaper Presets
    byId<HTMLSelectElement>("setting-theme").addEventListener("change", async (e) => {
        applyTheme((e.target as HTMLSelectElement).value as ThemeMode);
        refreshWallpaperDOM();
        await persistOptionsQuietly();
    });

    const applyPreset = async (bgOp: number, panelTrans: number, panelBlur: number, bgBlur: number) => {
        byId<HTMLInputElement>("setting-bg-opacity").value = String(bgOp);
        byId<HTMLInputElement>("setting-panel-trans").value = String(panelTrans);
        byId<HTMLInputElement>("setting-panel-blur").value = String(panelBlur);
        byId<HTMLInputElement>("setting-bg-blur").value = String(bgBlur);
        refreshWallpaperDOM();
        // Only the launcher may rewrite the global wallpaper image; in module
        // windows the preset merely tweaks shared opacity/panel options (saved
        // below by persistOptionsQuietly).
        if (currentBgUrl && currentModuleId() === "launcher") {
            await SettingsService.SetBackground(currentBgUrl, bgOp).catch(() => {});
        }
        await persistOptionsQuietly();
    };

    byId("preset-crystal").addEventListener("click", () => {
        void applyPreset(92, 80, 0, 0);
        showToast("已切换「清透立绘」：零磨砂模糊，清晰透出人物五官", "success");
    });
    byId("preset-ultra").addEventListener("click", () => {
        void applyPreset(100, 92, 0, 0);
        showToast("已切换「极致全透」：92% 水晶透视 + 文字清晰微光描边", "success");
    });
    byId("preset-frost").addEventListener("click", () => {
        void applyPreset(78, 52, 8, 0);
        showToast("已切换「轻柔毛玻璃」：柔和磨砂衬底", "success");
    });

    const fileInp = byId<HTMLInputElement>("bg-file-input");
    byId("btn-pick-bg").addEventListener("click", () => fileInp.click());
    fileInp.addEventListener("change", async () => {
        const file = fileInp.files?.[0];
        if (!file) return;
        try {
            const mod = currentModuleId();
            const isLauncher = mod === "launcher";
            const hadPrev = Boolean(currentBgUrl);
            const analyzed = await processWallpaperFile(file);
            currentBgUrl = analyzed.dataUrl;
            currentBgIsPortrait = analyzed.isPortrait;
            currentBgLuminance = analyzed.luminance;

            byId("bg-preview").style.backgroundImage = `url(${analyzed.dataUrl})`;
            byId("bg-meta-hint").textContent =
                `已优化至 ${analyzed.width}×${analyzed.height} 高清 WebP · 默认已开启零磨砂清透模式`;

            // Default fresh upload to crisp crystal-clear mode so character faces are immediately visible!
            byId<HTMLInputElement>("setting-bg-opacity").value = "92";
            byId<HTMLInputElement>("setting-panel-trans").value = "80";
            byId<HTMLInputElement>("setting-panel-blur").value = "0";
            byId<HTMLInputElement>("setting-bg-zoom").value = "100";
            currentBgPosX = 50;
            currentBgPosY = 32;

            refreshWallpaperDOM();
            const syncedLauncher = await applyWallpaperForCurrentScope(analyzed.dataUrl, 92);
            hasPreviousBg = true;
            syncRevertButtons();
            await persistOptionsQuietly();
            const scopeText = isLauncher
                ? ""
                : syncedLauncher
                    ? `并同步为启动台壁纸`
                    : `到「${MODULE_WALLPAPER_NAMES[mod]}」`;
            showToast(
                `壁纸已应用${scopeText}「清透立绘」模式，可拖动上下焦点微调人物脸部位置`,
                "success",
                hadPrev
                    ? {
                          actionLabel: "↩ 撤回上一张",
                          onAction: () => void revertToPreviousWallpaper(),
                          durationMs: 7000,
                      }
                    : undefined,
            );
        } catch (err) {
            showToast(describeError(err), "error");
        } finally {
            fileInp.value = "";
        }
    });

    byId("btn-clear-bg").addEventListener("click", async () => {
        const mod = currentModuleId();
        const hadPrev = Boolean(currentBgUrl);
        const prevOverride = currentModuleOverride;
        currentBgUrl = "";
        currentModuleOverride = null;
        document.body.classList.remove("peek-wallpaper");
        removeSmartWallpaper();
        byId("bg-preview").style.backgroundImage = "";
        const op = Number(byId<HTMLInputElement>("setting-bg-opacity").value) || 90;
        if (mod === "launcher") {
            await SettingsService.SetBackground("", op).catch(() => {});
        } else {
            // Clearing a module wallpaper = follow the launcher wallpaper again.
            await SettingsService.SetModuleWallpaper(mod, "").catch(() => {});
            await loadSettings().catch(() => {});
        }
        hasPreviousBg = true;
        modulePrevOverride = prevOverride;
        syncRevertButtons();
        showToast(
            mod === "launcher"
                ? "已清除启动台自定义壁纸"
                : `「${MODULE_WALLPAPER_NAMES[mod]}」已恢复跟随启动台壁纸`,
            "success",
            hadPrev
                ? {
                      actionLabel: "↩ 撤回恢复",
                      onAction: () => void revertToPreviousWallpaper(),
                      durationMs: 7000,
                  }
                : undefined,
        );
    });

    // Interactive 2D Focal Point Pad (click or drag freely in X & Y)
    const focalPad = byId("bg-focal-pad");
    const updateFocalFromPointer = (clientX: number, clientY: number) => {
        const rect = focalPad.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const rx = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
        const ry = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
        currentBgPosX = Math.max(1, Math.min(100, Math.round(rx * 100)));
        currentBgPosY = Math.max(1, Math.min(100, Math.round(ry * 100)));
        refreshWallpaperDOM();
    };
    focalPad.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        focalPad.setPointerCapture(e.pointerId);
        updateFocalFromPointer(e.clientX, e.clientY);
        const onMove = (ev: PointerEvent) => updateFocalFromPointer(ev.clientX, ev.clientY);
        const onUp = () => {
            focalPad.removeEventListener("pointermove", onMove);
            focalPad.removeEventListener("pointerup", onUp);
            focalPad.removeEventListener("pointercancel", onUp);
            void persistOptionsQuietly();
        };
        focalPad.addEventListener("pointermove", onMove);
        focalPad.addEventListener("pointerup", onUp);
        focalPad.addEventListener("pointercancel", onUp);
    });
    byId("btn-reset-focal").addEventListener("click", () => {
        currentBgPosX = 50;
        currentBgPosY = 32;
        byId<HTMLInputElement>("setting-bg-zoom").value = "100";
        refreshWallpaperDOM();
        void persistOptionsQuietly();
    });

    for (const id of [
        "setting-bg-opacity",
        "setting-panel-trans",
        "setting-bg-zoom",
        "setting-panel-blur",
        "setting-bg-blur",
    ]) {
        byId<HTMLInputElement>(id).addEventListener("input", () => refreshWallpaperDOM());
        byId<HTMLInputElement>(id).addEventListener("change", () => void persistOptionsQuietly());
    }

    byId<HTMLSelectElement>("setting-bg-fit").addEventListener("change", () => {
        refreshWallpaperDOM();
        void persistOptionsQuietly();
    });

    byId<HTMLSelectElement>("setting-bg-scope").addEventListener("change", (e) => {
        applyBgScope((e.target as HTMLSelectElement).value);
        void persistOptionsQuietly();
    });

    byId<HTMLInputElement>("setting-smart-contrast").addEventListener("change", () => {
        refreshWallpaperDOM();
        void persistOptionsQuietly();
    });
}

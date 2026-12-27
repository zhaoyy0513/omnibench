// ============================================================================
// Centralized App State, Per-Target SWR Memory Cache & Theme/Density Helpers
// ============================================================================

import type { Target } from "../bindings/omnibench/internal/target/models";
import type {
    Container,
    ContainerStat,
    DiskUsageRow,
    Image,
} from "../bindings/omnibench/internal/dockerapi/models";
import type { Project } from "../bindings/omnibench/internal/project/models";
import type { PingResult } from "../bindings/omnibench/services/models";
import { localTargetName } from "./i18n";

export type ViewName = "containers" | "images" | "projects" | "nodes" | "sftp" | "toolbox" | "markdown";
export type ThemeMode = "system" | "dark" | "light";
export type DockPosition = "bottom" | "right";
export type UiDensity = "standard" | "compact";

export interface TargetSnapshot {
    containers: Container[];
    stats: Array<[string, ContainerStat]>;
    images: Image[];
    diskUsage: DiskUsageRow[];
    updatedAt: number;
}

export const state = {
    activeView: "containers" as ViewName,
    targets: [] as Target[],
    activeTargetId: "local",
    pinnedTargetIds: [] as string[],
    pingByTarget: new Map<string, PingResult>(),
    targetCache: new Map<string, TargetSnapshot>(),

    containers: [] as Container[],
    statsById: new Map<string, ContainerStat>(),
    statsEnabled: true,
    containerSearch: "",
    containerStateFilter: "all" as "all" | "running" | "stopped",

    images: [] as Image[],
    diskUsage: [] as DiskUsageRow[],
    imageSearch: "",

    projects: [] as Project[],
    projectTargets: new Map<string, Set<string>>(),

    nodeSearch: "",
    nodeProtoFilter: "all" as "all" | "ssh" | "tcp",

    // Runtime preferences synced with settings.json
    theme: "system" as ThemeMode,
    uiDensity: "standard" as UiDensity,
    dockPosition: "bottom" as DockPosition,
    pollIntervalSec: 5,
    pollDisabled: false,
    connTimeoutSec: 5,
    termFontSize: 13,
    defaultLogTail: "500",
    defaultShell: "auto",
};

export function saveTargetSnapshot(targetId: string) {
    const prev = state.targetCache.get(targetId);
    state.targetCache.set(targetId, {
        containers: state.containers,
        stats: Array.from(state.statsById.entries()),
        images: state.images.length > 0 ? state.images : (prev?.images ?? []),
        diskUsage: state.diskUsage.length > 0 ? state.diskUsage : (prev?.diskUsage ?? []),
        updatedAt: Date.now(),
    });
}

export function restoreTargetSnapshot(targetId: string): boolean {
    const snap = state.targetCache.get(targetId);
    if (!snap) {
        state.containers = [];
        state.statsById.clear();
        state.images = [];
        state.diskUsage = [];
        return false;
    }
    state.containers = snap.containers;
    state.statsById = new Map(snap.stats);
    state.images = snap.images;
    state.diskUsage = snap.diskUsage;
    return true;
}

export function getActiveTarget(): Target | undefined {
    return state.targets.find((t) => t.id === state.activeTargetId);
}

export function displayTargetName(t: Target | undefined): string {
    if (!t) return state.activeTargetId;
    return t.isLocal ? localTargetName() : t.name;
}

export function sortedTargets(list: Target[]): Target[] {
    return [...list].sort((a, b) => {
        if (a.isLocal !== b.isLocal) return a.isLocal ? -1 : 1;
        return a.name.localeCompare(b.name, "zh-CN", { numeric: true });
    });
}

export function applyTheme(mode: ThemeMode) {
    state.theme = mode;
    let resolved: "dark" | "light";
    if (mode === "dark" || mode === "light") {
        resolved = mode;
    } else {
        resolved = window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
    }
    document.documentElement.setAttribute("data-theme", resolved);
    // Persist the RESOLVED theme so the inline anti-flash script in index.html
    // can set the right data-theme before first paint on every window open.
    try {
        localStorage.setItem("omnibench-theme", resolved);
    } catch {
        /* localStorage unavailable — script falls back to prefers-color-scheme */
    }
}

export function applyUiDensity(density: UiDensity) {
    state.uiDensity = density === "compact" ? "compact" : "standard";
    document.body.classList.toggle("density-compact", state.uiDensity === "compact");
}

export function applyDockPosition(pos: DockPosition) {
    state.dockPosition = pos === "right" ? "right" : "bottom";
    const split = document.getElementById("workspace-split");
    split?.classList.toggle("dock-right", state.dockPosition === "right");
}

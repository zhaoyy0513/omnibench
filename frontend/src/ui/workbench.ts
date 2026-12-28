// ============================================================================
// Multi-Tab Dockable Terminal, Log, Build & Task Workbench
// ============================================================================

import { Events } from "@wailsio/runtime";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";

import {
    BuildService,
    ComposeService,
    DockerService,
    SettingsService,
    TerminalService,
} from "../../bindings/omnibench/services";
import {
    CreateContainerRequest,
    type LogEvent,
    type TermEvent,
} from "../../bindings/omnibench/services/models";
import type { Container } from "../../bindings/omnibench/internal/dockerapi/models";
import type { Project } from "../../bindings/omnibench/internal/project/models";
import { DockerBuildlog, DockerLog, DockerTerm } from "../../bindings/events";

import { applyDockPosition, displayTargetName, state } from "../state";
import { byId, copyText, describeError, escapeAttr, escapeHtml } from "../utils";
import { showToast } from "./toast-confirm";
import { launchConfetti, launchErrorPulse } from "./confetti";
import { pickPlayfulEmojiForBackendError, showFunPreBuildAlert } from "./fun-validator";

export type TabKind = "logs" | "exec" | "build" | "task";
export type TabStatus = "running" | "done" | "error";

interface WorkbenchTab {
    id: string; // matches requestId or sessionId
    kind: TabKind;
    title: string;
    subtitle: string;
    status: TabStatus;
    targetId: string;

    term: Terminal;
    fitAddon: FitAddon;
    searchAddon: SearchAddon;
    paneEl: HTMLDivElement;

    // Kind-specific metadata
    containerId?: string;
    containerName?: string;
    tail?: string;
    paused?: boolean;
    pauseBuffer?: string[];
    shell?: string;
    projectId?: string;
    taskKey?: string;
    /** True when this streaming task is a `docker compose` lifecycle command. */
    compose?: boolean;
    project?: Project;
    showPostBuild?: boolean;
    postBuildBusy?: boolean;
    postBuildAction?: "replace" | "run";
    postBuildBusyLabel?: string;
    selectedReplaceTarget?: string;
    onDoneCallback?: () => void;
}

const tabs = new Map<string, WorkbenchTab>();
const activityListeners = new Set<() => void>();
let activeTabId: string | null = null;
let isMinimized = false;
let isMaximized = false;

export function onWorkbenchActivityChange(cb: () => void): () => void {
    activityListeners.add(cb);
    return () => {
        activityListeners.delete(cb);
    };
}

function notifyActivityChange() {
    for (const cb of activityListeners) {
        try {
            cb();
        } catch {
            // Keep other listeners running
        }
    }
}

export function getRunningBuildTargetsForProject(projectId: string): Set<string> {
    const out = new Set<string>();
    for (const tab of tabs.values()) {
        if (tab.kind === "build" && tab.status === "running" && tab.projectId === projectId) {
            out.add(tab.targetId);
        }
    }
    return out;
}

function focusExistingTab(tab: WorkbenchTab, toastMsg: string) {
    showWorkbench();
    activateTab(tab.id);
    requestAnimationFrame(() => {
        const host = document.getElementById("wb-tabs");
        if (!host) return;
        const activeEl = host.querySelector<HTMLElement>(".wb-tab.active");
        if (!activeEl) return;
        activeEl.classList.remove("wb-tab-pulse");
        void activeEl.offsetWidth;
        activeEl.classList.add("wb-tab-pulse");
        window.setTimeout(() => activeEl.classList.remove("wb-tab-pulse"), 700);
    });
    showToast(toastMsg, "neutral");
}
export function setWorkbenchCallbacks(_cb: { onContainersChanged: () => Promise<void> }) {
    // Kept for API compatibility; build/replace/run completion now jumps directly to the
    // corresponding build tab instead of forcing navigation away to the containers view.
}

function getTargetName(targetId: string): string {
    return displayTargetName(state.targets.find((t) => t.id === targetId));
}

function getNotifyStack(): HTMLDivElement {
    let stack = document.getElementById("wb-notify-stack") as HTMLDivElement | null;
    if (!stack) {
        stack = document.createElement("div");
        stack.id = "wb-notify-stack";
        stack.className = "wb-notify-stack";
        document.body.appendChild(stack);
    }
    return stack;
}

function notifyDeployOutcome(opts: {
    tabId: string;
    kind: "success" | "error";
    serverName: string;
    pipelineName: string;
    headline: string;
    detail?: string;
}) {
    const stack = getNotifyStack();
    const card = document.createElement("div");
    card.className = `wb-notify-card is-${opts.kind}`;
    card.setAttribute("role", opts.kind === "error" ? "alert" : "status");

    const icon = document.createElement("div");
    icon.className = "wb-notify-icon";
    icon.textContent = opts.kind === "success" ? "🎉" : "🚨";

    const body = document.createElement("div");
    body.className = "wb-notify-body";

    const meta = document.createElement("div");
    meta.className = "wb-notify-meta";

    const srv = document.createElement("span");
    srv.className = "wb-notify-server";
    srv.textContent = opts.serverName || "未知服务器";
    srv.title = srv.textContent;

    const pipe = document.createElement("span");
    pipe.className = "wb-notify-pipeline";
    pipe.textContent = opts.pipelineName || "构建流水线";
    pipe.title = pipe.textContent;
    meta.append(srv, pipe);

    const head = document.createElement("div");
    head.className = "wb-notify-headline";
    head.textContent = opts.headline;

    body.append(meta, head);

    if (opts.detail) {
        const detail = document.createElement("div");
        detail.className = "wb-notify-detail";
        detail.textContent = opts.detail;
        detail.title = opts.detail;
        body.appendChild(detail);
    }

    const jumpToTab = () => {
        if (tabs.has(opts.tabId)) {
            showWorkbench();
            activateTab(opts.tabId);
        }
    };

    if (opts.kind === "error") {
        const actions = document.createElement("div");
        actions.className = "wb-notify-actions";
        const viewBtn = document.createElement("button");
        viewBtn.type = "button";
        viewBtn.className = "wb-notify-link";
        viewBtn.textContent = "查看日志 →";
        viewBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            jumpToTab();
        });
        actions.appendChild(viewBtn);
        body.appendChild(actions);
        card.addEventListener("click", jumpToTab);
    } else {
        card.style.cursor = "default";
    }

    let dismissTimer: number | null = null;
    const removeCard = () => {
        if (dismissTimer !== null) {
            window.clearTimeout(dismissTimer);
            dismissTimer = null;
        }
        if (!card.isConnected || card.classList.contains("is-leaving")) return;
        card.classList.add("is-leaving");
        window.setTimeout(() => card.remove(), 180);
    };

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "wb-notify-close";
    closeBtn.textContent = "✕";
    closeBtn.title = "关闭提示";
    closeBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        removeCard();
    });

    card.append(icon, body, closeBtn);
    stack.prepend(card);

    // Keep at most 5 visible stacked cards
    while (stack.children.length > 5) {
        stack.lastElementChild?.remove();
    }

    // Success cards auto-dismiss after 60s (pausing while hovered); errors stay pinned
    if (opts.kind === "success") {
        const startTimer = () => {
            if (dismissTimer !== null) window.clearTimeout(dismissTimer);
            dismissTimer = window.setTimeout(removeCard, 60000);
        };
        card.addEventListener("mouseenter", () => {
            if (dismissTimer !== null) {
                window.clearTimeout(dismissTimer);
                dismissTimer = null;
            }
        });
        card.addEventListener("mouseleave", startTimer);
        startTimer();
    }
}

function dumpTermText(term: Terminal): string {
    const buf = term.buffer.active;
    const lines: string[] = [];
    for (let i = 0; i < buf.length; i++) {
        lines.push(buf.getLine(i)?.translateToString(true) ?? "");
    }
    while (lines.length && lines[lines.length - 1] === "") lines.pop();
    return lines.join("\n");
}

function fitActiveTab() {
    if (!activeTabId || isMinimized) return;
    const tab = tabs.get(activeTabId);
    if (!tab) return;
    try {
        tab.fitAddon.fit();
        if (tab.kind === "exec" && tab.status === "running") {
            void TerminalService.ResizeExec(tab.id, tab.term.cols, tab.term.rows);
        }
    } catch {
        // Ignore fit when hidden/zero-sized during layout transition
    }
}

function syncMinimizeButton() {
    const btn = byId("wb-btn-minimize");
    btn.textContent = isMinimized ? "⌃ 展开" : "⌄ 收起";
    btn.title = isMinimized ? "展开工作台" : "收起到右下角";
    syncMinimizedPill();
    const closeAllBtn = document.getElementById("wb-btn-close-all");
    closeAllBtn?.classList.toggle("hidden", tabs.size <= 1);
}

function syncMinimizedPill() {
    const pill = document.getElementById("wb-minimized-pill");
    if (!pill) return;
    if (!isMinimized || tabs.size === 0) {
        pill.classList.add("hidden");
        return;
    }
    const active = activeTabId ? tabs.get(activeTabId) : Array.from(tabs.values())[0];
    let aggStatus: TabStatus = active?.status ?? "done";
    for (const t of tabs.values()) {
        if (t.status === "running") {
            aggStatus = "running";
            break;
        }
        if (t.status === "error") aggStatus = "error";
    }
    const dot = byId("wb-pill-dot");
    dot.className = `wb-tab-dot ${aggStatus}`;
    byId("wb-pill-title").textContent = active ? active.title : "部署工作台";
    const cnt = byId("wb-pill-count");
    if (tabs.size > 1) {
        cnt.textContent = `${tabs.size} 个任务`;
        cnt.classList.remove("hidden");
    } else {
        cnt.classList.add("hidden");
    }
    pill.classList.remove("hidden");
}

function setWorkbenchMaximized(max: boolean) {
    isMaximized = max;
    const split = document.getElementById("workspace-split");
    const wb = byId("workbench");
    split?.classList.toggle("wb-maximized", max);
    wb.classList.toggle("maximized", max);
    const btn = document.getElementById("wb-btn-maximize");
    if (btn) {
        btn.textContent = max ? "◱ 还原分屏" : "⤢ 全屏";
        btn.title = max
            ? "还原为分屏视图"
            : "占满右侧工作区全屏显示（不影响左侧导航栏）";
    }
    requestAnimationFrame(() => fitActiveTab());
}

export function unmaximizeWorkbench() {
    if (isMaximized) {
        setWorkbenchMaximized(false);
    }
}

function showWorkbench() {
    const wb = byId("workbench");
    wb.classList.remove("hidden");
    if (isMinimized) {
        isMinimized = false;
        wb.classList.remove("minimized");
    }
    syncMinimizeButton();
    requestAnimationFrame(() => fitActiveTab());
}

export function updateWorkbenchFontSize(px: number) {
    const size = Math.min(20, Math.max(11, px || 13));
    for (const tab of tabs.values()) {
        tab.term.options.fontSize = size;
    }
    requestAnimationFrame(() => fitActiveTab());
}

function createBaseTab(opts: {
    id: string;
    kind: TabKind;
    title: string;
    subtitle: string;
    targetId: string;
    interactive: boolean;
}): WorkbenchTab {
    showWorkbench();

    const panesHost = byId("wb-panes");
    const paneEl = document.createElement("div");
    paneEl.className = "wb-term-pane hidden";
    panesHost.appendChild(paneEl);

    const term = new Terminal({
        convertEol: !opts.interactive,
        cursorBlink: opts.interactive,
        disableStdin: !opts.interactive,
        fontSize: state.termFontSize || 13,
        fontFamily: '"JetBrains Mono", "Cascadia Code", "SF Mono", Consolas, monospace',
        scrollback: 25000,
        theme: {
            background: "#0b0d13",
            foreground: "#dbe2f0",
            cursor: "#4f8cff",
            selectionBackground: "rgba(79, 140, 255, 0.32)",
        },
    });
    const fitAddon = new FitAddon();
    const searchAddon = new SearchAddon();
    term.loadAddon(fitAddon);
    term.loadAddon(searchAddon);
    term.open(paneEl);

    const tab: WorkbenchTab = {
        id: opts.id,
        kind: opts.kind,
        title: opts.title,
        subtitle: opts.subtitle,
        status: "running",
        targetId: opts.targetId,
        term,
        fitAddon,
        searchAddon,
        paneEl,
        tail: state.defaultLogTail || "500",
        paused: false,
        pauseBuffer: [],
        shell: state.defaultShell || "auto",
    };

    if (opts.interactive) {
        term.onData((data) => {
            if (tab.status === "running") {
                void TerminalService.WriteExec(tab.id, data);
            }
        });
    }

    tabs.set(opts.id, tab);
    activateTab(opts.id);
    notifyActivityChange();
    return tab;
}

export function activateTab(id: string) {
    if (!tabs.has(id)) return;
    activeTabId = id;
    for (const [tid, tab] of tabs.entries()) {
        tab.paneEl.classList.toggle("hidden", tid !== id);
    }
    renderTabBar();
    renderToolbar();
    syncPostBuildBar();
    requestAnimationFrame(() => {
        fitActiveTab();
        const active = tabs.get(id);
        if (active?.kind === "exec") active.term.focus();
    });
}

export function closeTab(id: string) {
    const tab = tabs.get(id);
    if (!tab) return;

    if (tab.status === "running") {
        if (tab.kind === "logs") {
            void DockerService.StopLogs(tab.id).catch(() => {});
        } else if (tab.kind === "task") {
            if (tab.compose) {
                void ComposeService.StopCompose(tab.id).catch(() => {});
            } else {
                void DockerService.StopLogs(tab.id).catch(() => {});
            }
        } else if (tab.kind === "build") {
            void BuildService.StopBuild(tab.id).catch(() => {});
        } else if (tab.kind === "exec") {
            void TerminalService.StopExec(tab.id).catch(() => {});
        }
    }

    tab.term.dispose();
    tab.paneEl.remove();
    tabs.delete(id);
    notifyActivityChange();

    if (tabs.size === 0) {
        activeTabId = null;
        isMinimized = false;
        setWorkbenchMaximized(false);
        const wb = byId("workbench");
        wb.classList.add("hidden");
        wb.classList.remove("minimized");
        syncMinimizedPill();
        return;
    }

    if (activeTabId === id) {
        const keys = Array.from(tabs.keys());
        activateTab(keys[keys.length - 1]);
    } else {
        renderTabBar();
    }
}

export function closeAllTabs() {
    for (const id of Array.from(tabs.keys())) {
        closeTab(id);
    }
}

function renderTabBar() {
    const host = byId("wb-tabs");
    host.innerHTML = "";
    for (const tab of tabs.values()) {
        const btn = document.createElement("div");
        btn.className = `wb-tab ${tab.id === activeTabId ? "active" : ""}`;
        btn.title = `${tab.title} — ${tab.subtitle}`;

        const dot = document.createElement("span");
        dot.className = `wb-tab-dot ${tab.status}`;

        const label = document.createElement("span");
        label.className = "wb-tab-title";
        label.textContent = tab.title;

        const close = document.createElement("button");
        close.type = "button";
        close.className = "wb-tab-close";
        close.innerHTML = "×";
        close.title = "关闭标签";
        close.addEventListener("click", (e) => {
            e.stopPropagation();
            closeTab(tab.id);
        });

        btn.addEventListener("click", () => activateTab(tab.id));
        btn.append(dot, label, close);
        host.appendChild(btn);
    }
    syncMinimizedPill();
    const closeAllBtn = document.getElementById("wb-btn-close-all");
    closeAllBtn?.classList.toggle("hidden", tabs.size <= 1);
}

function renderToolbar() {
    const tab = activeTabId ? tabs.get(activeTabId) : undefined;
    const subEl = byId("wb-subtitle");
    const tailSel = byId<HTMLSelectElement>("wb-tail-select");
    const btnPause = byId<HTMLButtonElement>("wb-btn-pause");
    const shellSel = byId<HTMLSelectElement>("wb-shell-select");
    const btnReconnect = byId<HTMLButtonElement>("wb-btn-reconnect");
    const btnStop = byId<HTMLButtonElement>("wb-btn-stop");

    if (!tab) {
        subEl.textContent = "";
        return;
    }

    subEl.textContent = tab.subtitle;

    // Logs controls
    const isLogs = tab.kind === "logs";
    tailSel.classList.toggle("hidden", !isLogs);
    btnPause.classList.toggle("hidden", !isLogs);
    if (isLogs) {
        tailSel.value = tab.tail || "500";
        btnPause.classList.toggle("active", Boolean(tab.paused));
        btnPause.textContent = tab.paused ? `继续滚动 (${tab.pauseBuffer?.length || 0})` : "暂停滚动";
    }

    // Exec controls
    const isExec = tab.kind === "exec";
    shellSel.classList.toggle("hidden", !isExec);
    btnReconnect.classList.toggle("hidden", !isExec);
    if (isExec) {
        shellSel.value = tab.shell || "auto";
    }

    // Stop button for active build or streaming task
    const canStop = (tab.kind === "build" || tab.kind === "task") && tab.status === "running";
    btnStop.classList.toggle("hidden", !canStop);
}

// ============================================================================
// Public Openers: Logs, Exec Shell, Build, Streaming Pull & Image Transfer
// ============================================================================

export async function openContainerLogs(c: Container, targetId = state.activeTargetId) {
    // Reuse existing log tab for the same container if already open
    for (const existing of tabs.values()) {
        if (existing.kind === "logs" && existing.containerId === c.ID && existing.targetId === targetId) {
            activateTab(existing.id);
            showWorkbench();
            setWorkbenchMaximized(true);
            return;
        }
    }

    const reqId = `logs:${targetId}:${c.ID}:${Date.now()}`;
    const tgt = state.targets.find((t) => t.id === targetId);
    const tab = createBaseTab({
        id: reqId,
        kind: "logs",
        title: `日志 · ${c.Names}`,
        subtitle: `${displayTargetName(tgt)} · ${c.Names} (${c.ID.slice(0, 12)})`,
        targetId,
        interactive: false,
    });
    tab.containerId = c.ID;
    tab.containerName = c.Names;
    renderToolbar();
    setWorkbenchMaximized(true);

    try {
        await DockerService.StreamLogsWithTail(targetId, c.ID, tab.tail || "500", reqId);
    } catch (err) {
        tab.status = "error";
        tab.term.writeln(`\x1b[31m连接日志失败: ${describeError(err)}\x1b[0m`);
        renderTabBar();
    }
}

async function restartLogsWithTail(tab: WorkbenchTab, newTail: string) {
    if (!tab.containerId) return;
    await DockerService.StopLogs(tab.id).catch(() => {});
    tab.tail = newTail;
    tab.paused = false;
    tab.pauseBuffer = [];
    tab.term.clear();
    tab.status = "running";
    renderTabBar();
    renderToolbar();
    try {
        await DockerService.StreamLogsWithTail(tab.targetId, tab.containerId, newTail, tab.id);
    } catch (err) {
        tab.status = "error";
        tab.term.writeln(`\x1b[31m重新加载日志失败: ${describeError(err)}\x1b[0m`);
        renderTabBar();
    }
}

export async function openContainerTerminal(c: Container, targetId = state.activeTargetId, shell = "auto") {
    const sessionId = `exec:${targetId}:${c.ID}:${Date.now()}`;
    const tgt = state.targets.find((t) => t.id === targetId);
    const tab = createBaseTab({
        id: sessionId,
        kind: "exec",
        title: `>_ ${c.Names}`,
        subtitle: `${displayTargetName(tgt)} · ${c.Image}`,
        targetId,
        interactive: true,
    });
    tab.containerId = c.ID;
    tab.containerName = c.Names;
    tab.shell = shell;
    renderToolbar();

    requestAnimationFrame(async () => {
        fitActiveTab();
        const cols = Math.max(tab.term.cols || 100, 40);
        const rows = Math.max(tab.term.rows || 26, 12);
        try {
            await TerminalService.StartExec(targetId, c.ID, shell, cols, rows, sessionId);
            tab.term.focus();
        } catch (err) {
            tab.status = "error";
            tab.term.writeln(`\r\n\x1b[31m无法进入容器终端: ${describeError(err)}\x1b[0m`);
            renderTabBar();
        }
    });
}

async function reconnectExecTab(tab: WorkbenchTab, shell: string) {
    if (!tab.containerId) return;
    await TerminalService.StopExec(tab.id).catch(() => {});
    tab.shell = shell;
    tab.term.clear();
    tab.status = "running";
    renderTabBar();
    renderToolbar();
    fitActiveTab();
    try {
        await TerminalService.StartExec(
            tab.targetId,
            tab.containerId,
            shell,
            Math.max(tab.term.cols || 100, 40),
            Math.max(tab.term.rows || 26, 12),
            tab.id,
        );
        // Blur the <select> dropdown and restore keyboard focus to xterm cleanly
        (document.activeElement as HTMLElement | null)?.blur?.();
        requestAnimationFrame(() => tab.term.focus());
    } catch (err) {
        tab.status = "error";
        tab.term.writeln(`\r\n\x1b[31m重连终端失败: ${describeError(err)}\x1b[0m`);
        renderTabBar();
    }
}

export async function openProjectBuild(p: Project, targetId: string) {
    const tgt = state.targets.find((t) => t.id === targetId);
    const tgtName = displayTargetName(tgt);

    for (const existing of tabs.values()) {
        if (
            existing.kind === "build" &&
            existing.status === "running" &&
            existing.projectId === p.id &&
            existing.targetId === targetId
        ) {
            focusExistingTab(
                existing,
                `[${tgtName}] 流水线「${p.name}」正在构建中，已为你定位到实时日志`,
            );
            return;
        }
    }

    const reqId = `build:${p.id}:${targetId}:${Date.now()}`;
    const tab = createBaseTab({
        id: reqId,
        kind: "build",
        title: `构建 · ${p.name} @ ${tgtName}`,
        subtitle: `${p.imageTag} → ${tgtName}`,
        targetId,
        interactive: false,
    });
    tab.projectId = p.id;
    tab.project = p;
    renderToolbar();
    notifyActivityChange();

    try {
        await BuildService.StartBuild(p.id, targetId, reqId);
    } catch (err) {
        const msg = describeError(err);
        tab.status = "error";
        tab.term.writeln(`\x1b[31m启动构建失败: ${msg}\x1b[0m`);
        renderTabBar();
        renderToolbar();
        notifyActivityChange();
        const mood = pickPlayfulEmojiForBackendError(msg);
        showFunPreBuildAlert({ fieldId: "", emoji: mood.emoji, title: mood.title, detail: msg });
    }
}

export async function openMultiProjectBuild(p: Project, targetIds: string[]) {
    const runningExisting: WorkbenchTab[] = [];
    const freshTargetIds: string[] = [];
    for (const targetId of targetIds) {
        let hit: WorkbenchTab | undefined;
        for (const existing of tabs.values()) {
            if (
                existing.kind === "build" &&
                existing.status === "running" &&
                existing.projectId === p.id &&
                existing.targetId === targetId
            ) {
                hit = existing;
                break;
            }
        }
        if (hit) runningExisting.push(hit);
        else freshTargetIds.push(targetId);
    }

    if (freshTargetIds.length === 0) {
        if (runningExisting.length > 0) {
            focusExistingTab(
                runningExisting[0],
                `所选 ${runningExisting.length} 台服务器均正在构建「${p.name}」，已定位到实时日志`,
            );
        }
        return;
    }

    if (runningExisting.length > 0) {
        const skippedNames = runningExisting.map((t) => getTargetName(t.targetId)).join("、");
        showToast(
            `已跳过正在构建中的 ${runningExisting.length} 台服务器（${skippedNames}），仅启动其余 ${freshTargetIds.length} 台`,
            "neutral",
        );
    }

    const batchId = `mbuild:${p.id}:${Date.now()}`;
    showWorkbench();

    // Pre-create one tab per target so early broadcast lines (like PreBuildCmd) are captured immediately!
    const createdIds: string[] = [];
    for (const targetId of freshTargetIds) {
        const reqId = `${batchId}:${targetId}`;
        const tgt = state.targets.find((t) => t.id === targetId);
        const tgtName = displayTargetName(tgt);
        const tab = createBaseTab({
            id: reqId,
            kind: "build",
            title: `构建 · ${p.name} @ ${tgtName}`,
            subtitle: `${p.imageTag} → ${tgtName}`,
            targetId,
            interactive: false,
        });
        tab.projectId = p.id;
        tab.project = p;
        createdIds.push(reqId);
    }
    if (createdIds.length > 0) activateTab(createdIds[0]);
    notifyActivityChange();

    try {
        await BuildService.StartMultiBuild(p.id, freshTargetIds, batchId);
    } catch (err) {
        const msg = describeError(err);
        const mood = pickPlayfulEmojiForBackendError(msg);
        showFunPreBuildAlert({ fieldId: "", emoji: mood.emoji, title: mood.title, detail: msg });
        for (const id of createdIds) {
            const tab = tabs.get(id);
            if (tab) {
                tab.status = "error";
                tab.term.writeln(`\x1b[31m批量构建启动失败: ${describeError(err)}\x1b[0m`);
            }
        }
        renderTabBar();
        renderToolbar();
        notifyActivityChange();
    }
}

export async function openStreamPull(targetId: string, image: string, onDone?: () => void) {
    const taskKey = `pull:${targetId}:${image}`;
    for (const existing of tabs.values()) {
        if (existing.kind === "task" && existing.status === "running" && existing.taskKey === taskKey) {
            focusExistingTab(existing, `镜像 ${image} 正在拉取中，已定位到日志`);
            return;
        }
    }

    const reqId = `pull:${targetId}:${Date.now()}`;
    const tgt = state.targets.find((t) => t.id === targetId);
    const tab = createBaseTab({
        id: reqId,
        kind: "task",
        title: `拉取 · ${image}`,
        subtitle: `docker pull ${image} @ ${displayTargetName(tgt)}`,
        targetId,
        interactive: false,
    });
    tab.taskKey = taskKey;
    tab.onDoneCallback = onDone;
    renderToolbar();

    try {
        await DockerService.StreamPullImage(targetId, image, reqId);
    } catch (err) {
        tab.status = "error";
        tab.term.writeln(`\x1b[31m拉取失败: ${describeError(err)}\x1b[0m`);
        renderTabBar();
        renderToolbar();
    }
}

export async function openImageTransfer(
    srcTargetId: string,
    dstTargetId: string,
    image: string,
    onDone?: () => void,
) {
    const taskKey = `xfer:${srcTargetId}:${dstTargetId}:${image}`;
    for (const existing of tabs.values()) {
        if (existing.kind === "task" && existing.status === "running" && existing.taskKey === taskKey) {
            focusExistingTab(existing, `镜像 ${image} 正在直传中，已定位到日志`);
            return;
        }
    }

    const reqId = `xfer:${srcTargetId}:${dstTargetId}:${Date.now()}`;
    const src = state.targets.find((t) => t.id === srcTargetId);
    const dst = state.targets.find((t) => t.id === dstTargetId);
    const tab = createBaseTab({
        id: reqId,
        kind: "task",
        title: `直传 · ${image}`,
        subtitle: `${displayTargetName(src)} → ${displayTargetName(dst)}`,
        targetId: dstTargetId,
        interactive: false,
    });
    tab.taskKey = taskKey;
    tab.onDoneCallback = onDone;
    renderToolbar();

    try {
        await DockerService.TransferImage(srcTargetId, dstTargetId, image, reqId);
    } catch (err) {
        tab.status = "error";
        tab.term.writeln(`\x1b[31m镜像直传启动失败: ${describeError(err)}\x1b[0m`);
        renderTabBar();
        renderToolbar();
    }
}

// ============================================================================
// Docker Compose Lifecycle (up / down / restart / stop / start / pull / logs)
// ============================================================================

export const COMPOSE_ACTION_LABELS: Record<string, string> = {
    up: "启动编排 (up -d)",
    down: "停止并移除 (down)",
    restart: "重启服务 (restart)",
    stop: "暂停服务 (stop)",
    start: "启动已有服务 (start)",
    pull: "拉取最新镜像 (pull)",
    logs: "查看编排日志 (logs)",
};

export async function openComposeAction(opts: {
    targetId: string;
    action: string;
    projectPath: string;
    composeFile?: string;
    services?: string;
    build?: boolean;
}): Promise<void> {
    const tgt = state.targets.find((t) => t.id === opts.targetId);
    const tgtName = displayTargetName(tgt);
    const label = COMPOSE_ACTION_LABELS[opts.action] || `compose ${opts.action}`;
    const taskKey = `compose:${opts.targetId}:${opts.action}:${opts.projectPath}`;

    for (const existing of tabs.values()) {
        if (
            existing.kind === "task" &&
            existing.compose &&
            existing.status === "running" &&
            existing.taskKey === taskKey
        ) {
            focusExistingTab(existing, `Compose「${label}」正在执行中，已为你定位到实时日志`);
            return;
        }
    }

    const reqId = `compose:${opts.targetId}:${opts.action}:${Date.now()}`;
    const tab = createBaseTab({
        id: reqId,
        kind: "task",
        title: `Compose · ${opts.action}`,
        subtitle: `docker compose ${opts.action} @ ${tgtName}`,
        targetId: opts.targetId,
        interactive: false,
    });
    tab.compose = true;
    tab.taskKey = taskKey;
    renderToolbar();
    setWorkbenchMaximized(true);

    try {
        await ComposeService.RunCompose(
            opts.targetId,
            opts.action,
            opts.projectPath,
            opts.composeFile || "",
            opts.services || "",
            Boolean(opts.build),
            reqId,
        );
    } catch (err) {
        tab.status = "error";
        tab.term.writeln(`\x1b[31mCompose「${label}」启动失败: ${describeError(err)}\x1b[0m`);
        renderTabBar();
        renderToolbar();
    }
}

// ============================================================================
// Post-Build Deploy Bar (Lossless Replace OR New Container Run)
// ============================================================================

function sanitizeContainerName(raw?: string): string {
    let s = (raw || "").trim();
    if (!s) return "";
    const atIdx = s.indexOf("@");
    if (atIdx >= 0) s = s.slice(0, atIdx);
    const slashIdx = s.lastIndexOf("/");
    const colonIdx = s.lastIndexOf(":");
    if (colonIdx > slashIdx) s = s.slice(0, colonIdx);
    if (slashIdx >= 0) s = s.slice(slashIdx + 1);
    return s.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^[-_]+|[-_]+$/g, "");
}

function imageRepoOnly(ref?: string): string {
    let s = (ref || "").trim().toLowerCase();
    const atIdx = s.indexOf("@");
    if (atIdx >= 0) s = s.slice(0, atIdx);
    const slashIdx = s.lastIndexOf("/");
    const colonIdx = s.lastIndexOf(":");
    if (colonIdx > slashIdx) s = s.slice(0, colonIdx);
    return s;
}

async function syncPostBuildBar() {
    const bar = byId("wb-postbuild");
    const tab = activeTabId ? tabs.get(activeTabId) : undefined;
    if (!tab || tab.kind !== "build" || !tab.showPostBuild || !tab.project) {
        bar.classList.add("hidden");
        return;
    }

    bar.classList.remove("hidden");
    const p = tab.project;
    const pbName = byId<HTMLInputElement>("pb-name");
    const pbPorts = byId<HTMLInputElement>("pb-ports");
    const pbEnv = byId<HTMLInputElement>("pb-env");
    const pbHint = byId("pb-hint");
    const targetSel = byId<HTMLSelectElement>("pb-target-select");
    const btnReplace = byId<HTMLButtonElement>("pb-btn-replace");
    const btnRun = byId<HTMLButtonElement>("pb-btn-run");

    // Derive button state strictly from the currently active tab so multiple servers
    // can run lossless replacement / start concurrently without blocking each other!
    const busy = Boolean(tab.postBuildBusy);
    btnReplace.disabled = busy;
    btnRun.disabled = busy;
    targetSel.disabled = busy;
    btnReplace.textContent =
        busy && tab.postBuildAction === "replace" && tab.postBuildBusyLabel
            ? tab.postBuildBusyLabel
            : "↻ 无损替换";
    btnRun.textContent =
        busy && tab.postBuildAction === "run" && tab.postBuildBusyLabel
            ? tab.postBuildBusyLabel
            : "▶ 启动新服务";

    const cleanDefaultName =
        sanitizeContainerName(p.bindContainerName) ||
        sanitizeContainerName(p.name) ||
        sanitizeContainerName(p.imageTag) ||
        "app";
    pbName.value = cleanDefaultName;
    pbPorts.value = "";
    pbEnv.value = "";
    pbHint.textContent = `✔ 镜像 ${p.imageTag} 已就绪 — 可选择已有服务「无损替换」，或在下方「启动新服务」`;

    // Populate dropdown with live Swarm services / containers on that build target
    targetSel.innerHTML = `<option value="">正在加载服务器已有服务…</option>`;
    const wantRepo = imageRepoOnly(p.imageTag);
    const bindRepo = imageRepoOnly(p.bindContainerName);
    const bindClean = sanitizeContainerName(p.bindContainerName);

    void DockerService.ListContainers(tab.targetId)
        .then((list) => {
            if (activeTabId !== tab.id) return;
            targetSel.innerHTML = "";
            const seen = new Set<string>();
            interface OptEntry {
                value: string;
                label: string;
                score: number;
            }
            const opts: OptEntry[] = [];
            for (const c of list) {
                const key = c.isSwarm && c.swarmService ? `svc:${c.swarmService}` : `c:${c.Names}`;
                if (seen.has(key)) continue;
                seen.add(key);

                const val = c.isSwarm && c.swarmService ? c.swarmService : c.Names;
                const running = (c.State || "").toLowerCase() === "running";
                const cRepo = imageRepoOnly(c.Image);
                let score = running ? 10 : 0;
                if (val.toLowerCase() === (p.bindContainerName || "").toLowerCase() || val.toLowerCase() === bindClean) {
                    score += 100;
                }
                if (cRepo && (cRepo === wantRepo || (bindRepo && cRepo === bindRepo))) {
                    score += 80;
                }
                const prefix = c.isSwarm && c.swarmService ? "[Swarm]" : "[容器]";
                const stateTag = running ? "●" : "○";
                opts.push({
                    value: val,
                    label: `${stateTag} ${prefix} ${val} (${c.Image})`,
                    score,
                });
            }
            opts.sort((a, b) => b.score - a.score || a.label.localeCompare(b.label));

            if (opts.length === 0) {
                const o = document.createElement("option");
                o.value = "";
                o.textContent = "该节点暂无已有服务（可下方启动新服务）";
                targetSel.appendChild(o);
            } else {
                for (const item of opts) {
                    const o = document.createElement("option");
                    o.value = item.value;
                    o.textContent = item.label;
                    targetSel.appendChild(o);
                }
                if (tab.selectedReplaceTarget && opts.some((item) => item.value === tab.selectedReplaceTarget)) {
                    targetSel.value = tab.selectedReplaceTarget;
                } else {
                    tab.selectedReplaceTarget = targetSel.value;
                }
            }
        })
        .catch(() => {
            targetSel.innerHTML = `<option value="${escapeAttr(cleanDefaultName)}">${escapeHtml(cleanDefaultName)}</option>`;
        });

    try {
        const prefill = await BuildService.GetComposePrefill(p.id);
        if (prefill.found) {
            if (prefill.containerName) pbName.value = sanitizeContainerName(prefill.containerName) || cleanDefaultName;
            if (prefill.ports?.length) pbPorts.value = prefill.ports.join(", ");
            if (prefill.env?.length) pbEnv.value = prefill.env.join("; ");
            pbHint.textContent = `✔ 镜像 ${p.imageTag} 已就绪（已从 compose 预填启动参数）`;
        }
    } catch {
        // Ignore missing compose
    }
    requestAnimationFrame(() => fitActiveTab());
}

// ============================================================================
// Event Subscriptions & Workbench Controls Wiring
// ============================================================================

export function initWorkbench() {
    // 1. Streamed Logs, Pulls & Image Transfers
    Events.On(DockerLog, (ev) => {
        const data = ev.data as LogEvent;
        const tab = tabs.get(data.requestId);
        if (!tab) return;

        if (data.line) {
            if (tab.paused) {
                tab.pauseBuffer = tab.pauseBuffer || [];
                tab.pauseBuffer.push(data.line);
                if (tab.id === activeTabId) renderToolbar();
            } else {
                tab.term.writeln(data.line);
            }
        }
        if (data.done) {
            if (data.err) {
                tab.status = "error";
                tab.term.writeln(`\x1b[31m[任务中止] ${data.err}\x1b[0m`);
            } else {
                tab.status = "done";
                if (tab.kind === "task") {
                    tab.term.writeln(`\x1b[32m✔ 操作已完成\x1b[0m`);
                    tab.onDoneCallback?.();
                }
            }
            renderTabBar();
            if (tab.id === activeTabId) renderToolbar();
        }
    });

    // 2. Build Logs
    Events.On(DockerBuildlog, (ev) => {
        const data = ev.data as LogEvent;
        const tab = tabs.get(data.requestId);
        if (!tab) return;

        if (data.line) {
            tab.term.writeln(data.line);
        }
        if (data.done) {
            const serverName = getTargetName(tab.targetId);
            const pipelineName = tab.project?.name || tab.title;
            if (data.err) {
                tab.status = "error";
                tab.term.writeln(`\r\n\x1b[31m✖ 构建失败: ${data.err}\x1b[0m`);
                showWorkbench();
                activateTab(tab.id);
                launchErrorPulse();
                notifyDeployOutcome({
                    tabId: tab.id,
                    kind: "error",
                    serverName,
                    pipelineName,
                    headline: "镜像构建失败",
                    detail: data.err,
                });
            } else {
                tab.status = "done";
                tab.term.writeln(`\r\n\x1b[32m✔ 构建流程执行完毕\x1b[0m`);
                const autoReplaced = Boolean(tab.project?.autoReplace && tab.project?.bindContainerName);
                if (!autoReplaced) {
                    tab.showPostBuild = true;
                }
                showWorkbench();
                activateTab(tab.id);
                launchConfetti();
                notifyDeployOutcome({
                    tabId: tab.id,
                    kind: "success",
                    serverName,
                    pipelineName,
                    headline: autoReplaced ? "构建并自动无损更新成功" : "镜像构建完成，可执行无损替换",
                    detail: tab.project?.imageTag,
                });
            }
            renderTabBar();
            notifyActivityChange();
            if (tab.id === activeTabId) {
                renderToolbar();
                void syncPostBuildBar();
            }
        }
    });

    // 3. Interactive PTY Terminal Output
    Events.On(DockerTerm, (ev) => {
        const data = ev.data as TermEvent;
        const tab = tabs.get(data.sessionId);
        if (!tab) return;

        if (data.data) {
            tab.term.write(data.data);
        }
        if (data.done) {
            tab.status = data.err ? "error" : "done";
            tab.term.writeln(`\r\n\x1b[90m[终端会话已结束${data.err ? `: ${data.err}` : ""}]\x1b[0m`);
            renderTabBar();
            if (tab.id === activeTabId) renderToolbar();
        }
    });

    // Toolbar buttons
    byId<HTMLSelectElement>("wb-tail-select").addEventListener("change", (e) => {
        const tab = activeTabId ? tabs.get(activeTabId) : undefined;
        if (tab && tab.kind === "logs") {
            void restartLogsWithTail(tab, (e.target as HTMLSelectElement).value);
        }
    });

    byId("wb-btn-pause").addEventListener("click", () => {
        const tab = activeTabId ? tabs.get(activeTabId) : undefined;
        if (!tab || tab.kind !== "logs") return;
        tab.paused = !tab.paused;
        if (!tab.paused && tab.pauseBuffer?.length) {
            for (const line of tab.pauseBuffer) tab.term.writeln(line);
            tab.pauseBuffer = [];
        }
        renderToolbar();
    });

    byId<HTMLSelectElement>("wb-shell-select").addEventListener("change", (e) => {
        const tab = activeTabId ? tabs.get(activeTabId) : undefined;
        if (tab && tab.kind === "exec") {
            void reconnectExecTab(tab, (e.target as HTMLSelectElement).value);
        }
    });

    byId("wb-btn-reconnect").addEventListener("click", () => {
        const tab = activeTabId ? tabs.get(activeTabId) : undefined;
        if (tab && tab.kind === "exec") {
            void reconnectExecTab(tab, tab.shell || "auto");
        }
    });

    byId("wb-btn-stop").addEventListener("click", async () => {
        const tab = activeTabId ? tabs.get(activeTabId) : undefined;
        if (!tab || tab.status !== "running") return;
        if (tab.kind === "build") {
            await BuildService.StopBuild(tab.id);
        } else if (tab.kind === "task") {
            if (tab.compose) await ComposeService.StopCompose(tab.id);
            else await DockerService.StopLogs(tab.id);
        }
        tab.status = "done";
        tab.term.writeln(`\r\n\x1b[33m⚠ 已手动停止任务\x1b[0m`);
        renderTabBar();
        renderToolbar();
        notifyActivityChange();
    });

    // Search inside active xterm
    const searchInput = byId<HTMLInputElement>("wb-search-input");
    const runSearch = (next = true) => {
        const tab = activeTabId ? tabs.get(activeTabId) : undefined;
        const q = searchInput.value;
        if (!tab || !q) return;
        if (next) tab.searchAddon.findNext(q, { caseSensitive: false });
        else tab.searchAddon.findPrevious(q, { caseSensitive: false });
    };
    searchInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
            e.preventDefault();
            runSearch(!e.shiftKey);
        }
    });
    byId("wb-search-next").addEventListener("click", () => runSearch(true));
    byId("wb-search-prev").addEventListener("click", () => runSearch(false));

    // Clear, Copy & Save to .log file
    byId("wb-btn-clear").addEventListener("click", () => {
        const tab = activeTabId ? tabs.get(activeTabId) : undefined;
        tab?.term.clear();
    });

    byId("wb-btn-copy").addEventListener("click", () => {
        const tab = activeTabId ? tabs.get(activeTabId) : undefined;
        if (!tab) return;
        const text = tab.term.hasSelection() ? tab.term.getSelection() : dumpTermText(tab.term);
        if (!text) {
            showToast("当前面板无内容可复制");
            return;
        }
        showToast(copyText(text) ? "已复制到剪贴板" : "复制失败", "success");
    });

    byId("wb-btn-export").addEventListener("click", async () => {
        const tab = activeTabId ? tabs.get(activeTabId) : undefined;
        if (!tab) return;
        const text = dumpTermText(tab.term);
        if (!text) {
            showToast("当前面板无内容可导出");
            return;
        }
        const safeName = tab.title.replace(/[^a-zA-Z0-9_\u4e00-\u9fa5.-]+/g, "_") + ".log";
        try {
            const savedPath = await SettingsService.SaveTextFile("导出日志", safeName, text);
            if (savedPath) showToast(`已导出至 ${savedPath}`, "success");
        } catch (err) {
            showToast(describeError(err), "error");
        }
    });

    // Post-build actions: Lossless Replace (from dropdown) vs Launch New Service/Container
    // Fully concurrent per tab across different servers!
    byId<HTMLSelectElement>("pb-target-select").addEventListener("change", (e) => {
        const tab = activeTabId ? tabs.get(activeTabId) : undefined;
        if (tab) {
            tab.selectedReplaceTarget = (e.target as HTMLSelectElement).value;
        }
    });

    byId("pb-btn-replace").addEventListener("click", async () => {
        const targetTab = activeTabId ? tabs.get(activeTabId) : undefined;
        if (!targetTab?.project || targetTab.postBuildBusy) return;
        const selectedTarget = (
            byId<HTMLSelectElement>("pb-target-select").value.trim() ||
            targetTab.selectedReplaceTarget ||
            ""
        ).trim();
        const fallbackName = byId<HTMLInputElement>("pb-name").value.trim();
        const name = selectedTarget || fallbackName;
        if (!name) {
            showToast("请先在下拉框中选择要无损替换的已有服务或容器", "error");
            return;
        }

        const imageTag = targetTab.project.imageTag;
        const serverName = getTargetName(targetTab.targetId);
        const pipelineName = targetTab.project.name;
        targetTab.selectedReplaceTarget = name;
        targetTab.postBuildBusy = true;
        targetTab.postBuildAction = "replace";
        targetTab.postBuildBusyLabel = `⏳ 正在替换「${name}」…`;
        targetTab.status = "running";
        renderTabBar();
        syncPostBuildBar();

        showToast(`[${serverName}] 正在无损替换「${name}」→ ${imageTag}，可切到其他服务器标签并行操作…`);
        targetTab.term.writeln(`\r\n\x1b[36m▶ 正在无损替换服务/容器 [${name}] → ${imageTag} ...\x1b[0m`);

        try {
            await BuildService.ReplaceExistingContainer(targetTab.targetId, name, imageTag);
            targetTab.status = "done";
            targetTab.term.writeln(`\x1b[32m✔ [${name}] 已成功无损更新为 ${imageTag}\x1b[0m`);
            targetTab.showPostBuild = false;
            showWorkbench();
            activateTab(targetTab.id);
            launchConfetti();
            notifyDeployOutcome({
                tabId: targetTab.id,
                kind: "success",
                serverName,
                pipelineName,
                headline: `「${name}」无损替换成功`,
                detail: `已更新为 ${imageTag}`,
            });
        } catch (err) {
            const msg = describeError(err);
            targetTab.status = "error";
            targetTab.term.writeln(`\x1b[31m✖ 替换失败: ${msg}\x1b[0m`);
            showWorkbench();
            activateTab(targetTab.id);
            launchErrorPulse();
            notifyDeployOutcome({
                tabId: targetTab.id,
                kind: "error",
                serverName,
                pipelineName,
                headline: `「${name}」无损替换失败`,
                detail: msg,
            });
        } finally {
            targetTab.postBuildBusy = false;
            targetTab.postBuildAction = undefined;
            targetTab.postBuildBusyLabel = undefined;
            renderTabBar();
            if (activeTabId === targetTab.id) {
                void syncPostBuildBar();
            }
        }
    });

    byId("pb-btn-run").addEventListener("click", async () => {
        const targetTab = activeTabId ? tabs.get(activeTabId) : undefined;
        if (!targetTab?.project || targetTab.postBuildBusy) return;
        const name = sanitizeContainerName(byId<HTMLInputElement>("pb-name").value.trim());
        if (!name) {
            showToast("请输入合法的新服务/容器名称（仅字母、数字、-、_）", "error");
            return;
        }
        byId<HTMLInputElement>("pb-name").value = name;
        const ports = byId<HTMLInputElement>("pb-ports")
            .value.split(",")
            .map((s) => s.trim())
            .filter(Boolean);
        const env = byId<HTMLInputElement>("pb-env")
            .value.split(/[;\n]/)
            .map((s) => s.trim())
            .filter(Boolean);

        const imageTag = targetTab.project.imageTag;
        const serverName = getTargetName(targetTab.targetId);
        const pipelineName = targetTab.project.name;
        targetTab.postBuildBusy = true;
        targetTab.postBuildAction = "run";
        targetTab.postBuildBusyLabel = "⏳ 启动中…";
        targetTab.status = "running";
        renderTabBar();
        syncPostBuildBar();

        showToast(`[${serverName}] 正在启动服务/容器「${name}」，可切到其他服务器标签并行操作…`);
        targetTab.term.writeln(`\r\n\x1b[36m▶ 正在启动新服务/容器 [${name}] (${imageTag}) ...\x1b[0m`);
        try {
            await BuildService.CreateContainer(
                new CreateContainerRequest({
                    targetId: targetTab.targetId,
                    image: imageTag,
                    name,
                    ports,
                    env,
                }),
            );
            targetTab.status = "done";
            targetTab.term.writeln(`\x1b[32m✔ [${name}] 已成功启动 (${imageTag})\x1b[0m`);
            targetTab.showPostBuild = false;
            showWorkbench();
            activateTab(targetTab.id);
            launchConfetti();
            notifyDeployOutcome({
                tabId: targetTab.id,
                kind: "success",
                serverName,
                pipelineName,
                headline: `「${name}」启动成功`,
                detail: `镜像 ${imageTag}`,
            });
        } catch (err) {
            const msg = describeError(err);
            targetTab.status = "error";
            targetTab.term.writeln(`\x1b[31m✖ 启动失败: ${msg}\x1b[0m`);
            showWorkbench();
            activateTab(targetTab.id);
            launchErrorPulse();
            notifyDeployOutcome({
                tabId: targetTab.id,
                kind: "error",
                serverName,
                pipelineName,
                headline: `「${name}」启动失败`,
                detail: msg,
            });
        } finally {
            targetTab.postBuildBusy = false;
            targetTab.postBuildAction = undefined;
            targetTab.postBuildBusyLabel = undefined;
            renderTabBar();
            if (activeTabId === targetTab.id) {
                void syncPostBuildBar();
            }
        }
    });

    // Maximize / Restore Right Pane, Dock position toggle (Bottom <-> Right), Minimize & Close All
    byId("wb-btn-maximize").addEventListener("click", () => {
        setWorkbenchMaximized(!isMaximized);
    });

    byId("wb-btn-dock").addEventListener("click", async () => {
        if (isMaximized) setWorkbenchMaximized(false);
        const next = state.dockPosition === "bottom" ? "right" : "bottom";
        applyDockPosition(next);
        const wb = byId("workbench");
        wb.style.height = "";
        wb.style.width = "";
        requestAnimationFrame(() => fitActiveTab());
        await SettingsService.SetDockPosition(next).catch(() => {});
    });

    byId("wb-btn-minimize").addEventListener("click", () => {
        const wb = byId("workbench");
        isMinimized = !isMinimized;
        wb.classList.toggle("minimized", isMinimized);
        syncMinimizeButton();
        if (!isMinimized) requestAnimationFrame(() => fitActiveTab());
    });

    byId("wb-pill-restore").addEventListener("click", () => {
        showWorkbench();
    });

    byId("wb-pill-close").addEventListener("click", () => {
        closeAllTabs();
    });

    byId("wb-btn-close-current").addEventListener("click", () => {
        if (activeTabId) closeTab(activeTabId);
    });
    byId("wb-btn-close-all").addEventListener("click", closeAllTabs);

    // Drag Resizer
    const resizer = byId("wb-resizer");
    resizer.addEventListener("mousedown", (e) => {
        e.preventDefault();
        if (isMaximized) setWorkbenchMaximized(false);
        const wb = byId("workbench");
        resizer.classList.add("dragging");
        const onMove = (ev: MouseEvent) => {
            if (state.dockPosition === "right") {
                const newW = Math.max(320, Math.min(window.innerWidth * 0.68, window.innerWidth - ev.clientX));
                wb.style.width = `${newW}px`;
            } else {
                const newH = Math.max(140, Math.min(window.innerHeight * 0.78, window.innerHeight - ev.clientY));
                wb.style.height = `${newH}px`;
            }
            fitActiveTab();
        };
        const onUp = () => {
            resizer.classList.remove("dragging");
            window.removeEventListener("mousemove", onMove);
            window.removeEventListener("mouseup", onUp);
            fitActiveTab();
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
    });

    // Copy selection ONLY when focus/target is inside the xterm workbench pane
    // (never hijack Ctrl+C inside modal inputs, textareas, or outside the workbench!)
    document.addEventListener("keydown", (e) => {
        if (!activeTabId || byId("workbench").classList.contains("hidden")) return;
        const target = e.target as HTMLElement | null;
        if (!target || !target.closest("#wb-panes")) return;
        if (target.closest("input, textarea, select")) return;

        const tab = tabs.get(activeTabId);
        if (!tab) return;
        const isCopyShortcut =
            (e.ctrlKey && e.key === "Insert") ||
            (e.ctrlKey && e.shiftKey && (e.key === "C" || e.key === "c")) ||
            (tab.kind !== "exec" && e.ctrlKey && (e.key === "c" || e.key === "C"));
        if (isCopyShortcut && tab.term.hasSelection()) {
            if (copyText(tab.term.getSelection())) {
                showToast("已复制选中终端文本", "success");
                e.preventDefault();
            }
        }
    });

    window.addEventListener("resize", () => fitActiveTab());
    window.addEventListener("beforeunload", () => closeAllTabs());
}

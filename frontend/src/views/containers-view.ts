// ============================================================================
// Containers View: SWR 0ms Target Switching, Non-Blocking Seq Guard & Recreate
// ============================================================================

import { DockerService, SettingsService } from "../../bindings/omnibench/services";
import {
    type Container,
    type ContainerDetail,
    type ContainerStat,
    RecreateRequest,
} from "../../bindings/omnibench/internal/dockerapi/models";
import { PingResult } from "../../bindings/omnibench/services/models";
import {
    displayTargetName,
    getActiveTarget,
    saveTargetSnapshot,
    state,
} from "../state";
import { t, tFmt } from "../i18n";
import {
    byId,
    describeError,
    escapeAttr,
    escapeHtml,
    fmtDockerTime,
    parsePortPills,
} from "../utils";
import { openConfirm, showToast } from "../ui/toast-confirm";
import { openContainerLogs, openContainerTerminal } from "../ui/workbench";
import { renderAllTargetSurfaces, selectTargetInstant, updateNavBadges } from "./sidebar";

// Monotonic request sequence counter: NEVER blocks a new target switch behind
// a slow/offline previous target!
let containerReqSeq = 0;
let slowHintTimer: ReturnType<typeof setTimeout> | undefined;
let containerStatusSort: "none" | "running-first" | "stopped-first" = "none";
const selectedContainerIds = new Set<string>();
const inFlightContainerOps = new Set<string>();
let selectedContainerTargetId = "";

function syncContainerBatchUI(visible: Container[]) {
    const bar = byId("containers-batch-bar");
    const countEl = byId("containers-batch-count");
    const delBtn = byId<HTMLButtonElement>("btn-batch-remove-containers");
    const allChk = byId<HTMLInputElement>("chk-containers-all");

    const count = selectedContainerIds.size;
    bar.classList.toggle("hidden", count === 0);
    countEl.textContent = `已选 ${count} 个`;
    delBtn.textContent = `🗑 批量删除 (${count})`;

    const visibleSelected = visible.filter((c) => selectedContainerIds.has(c.ID)).length;
    allChk.checked = visible.length > 0 && visibleSelected === visible.length;
    allChk.indeterminate = visibleSelected > 0 && visibleSelected < visible.length;
}

let detailContainer: Container | null = null;
let loadedDetail: ContainerDetail | null = null;

function stateClass(s: string): string {
    const low = s.toLowerCase();
    if (low === "running") return "running";
    if (low === "paused") return "paused";
    if (low === "exited" || low === "created") return "exited";
    return "other";
}

function isStopped(s: string): boolean {
    const low = s.toLowerCase();
    return low !== "running" && low !== "paused" && low !== "restarting";
}

function lookupStat(c: Container): ContainerStat | undefined {
    const prefix = c.ID.slice(0, 12);
    return state.statsById.get(prefix) || state.statsById.get(c.ID);
}

function clearSlowBanner() {
    if (slowHintTimer) {
        clearTimeout(slowHintTimer);
        slowHintTimer = undefined;
    }
    byId("containers-connecting").classList.add("hidden");
}

export async function refreshContainers(opts: { silent?: boolean; usedCache?: boolean } = {}) {
    const mySeq = ++containerReqSeq;
    const targetSnapshot = state.activeTargetId;
    const tg = getActiveTarget();

    byId("containers-error").classList.add("hidden");
    clearSlowBanner();

    if (opts.usedCache) {
        byId("containers-sync-status").textContent = t("status.cached");
    } else if (!opts.silent) {
        byId("containers-sync-status").textContent = t("status.refreshing");
        if (state.containers.length === 0) {
            renderSkeletonRows(byId("container-rows"), 6);
            byId("containers-empty").classList.add("hidden");
            byId("containers-table-card").classList.remove("hidden");
        }
        // If a remote host takes > 650ms, offer a 1-click "Cancel & Return to Local" banner!
        if (tg && !tg.isLocal) {
            slowHintTimer = setTimeout(() => {
                if (mySeq !== containerReqSeq || state.activeTargetId !== targetSnapshot) return;
                byId("connecting-host-label").textContent = `正在连接远程节点「${displayTargetName(tg)}」(${tg.host})…`;
                byId("containers-connecting").classList.remove("hidden");
            }, 650);
        }
    }

    const t0 = performance.now();
    try {
        const list = await DockerService.ListContainers(targetSnapshot);
        // Stale response from an abandoned target? Drop silently!
        if (mySeq !== containerReqSeq || targetSnapshot !== state.activeTargetId) return;

        clearSlowBanner();
        state.containers = list;
        state.pingByTarget.set(
            targetSnapshot,
            new PingResult({
                targetId: targetSnapshot,
                reachable: true,
                latencyMs: Math.round(performance.now() - t0),
            }),
        );
        saveTargetSnapshot(targetSnapshot);

        byId("containers-error").classList.add("hidden");
        byId("containers-sync-status").textContent = `${t("status.updated")} · ${new Date().toLocaleTimeString()}`;

        renderContainers();
        renderAllTargetSurfaces();

        // Fetch stats in background without blocking interaction
        const hasRunning = list.some((c) => c.State.toLowerCase() === "running");
        if (state.statsEnabled && hasRunning) {
            DockerService.ListContainerStats(targetSnapshot)
                .then((stats) => {
                    if (mySeq !== containerReqSeq || targetSnapshot !== state.activeTargetId) return;
                    state.statsById.clear();
                    for (const st of stats) {
                        state.statsById.set(st.id.slice(0, 12), st);
                    }
                    saveTargetSnapshot(targetSnapshot);
                    renderContainers();
                })
                .catch(() => {});
        } else if (!hasRunning) {
            state.statsById.clear();
            renderKpiStrip();
        }
    } catch (err) {
        if (mySeq !== containerReqSeq || targetSnapshot !== state.activeTargetId) return;
        clearSlowBanner();

        const msg = describeError(err);
        if (msg.includes("context canceled")) return;

        state.pingByTarget.set(
            targetSnapshot,
            new PingResult({
                targetId: targetSnapshot,
                reachable: false,
                latencyMs: Math.round(performance.now() - t0),
                error: msg,
            }),
        );

        const banner = byId("containers-error");
        banner.textContent = msg;
        banner.classList.remove("hidden");
        byId("containers-sync-status").textContent = t("status.failed");
        if (!opts.usedCache) {
            state.containers = [];
            state.statsById.clear();
            renderContainers();
        }
        renderAllTargetSurfaces();
        updateNavBadges();
    }
}

function renderSkeletonRows(tbody: HTMLElement, cols: number) {
    tbody.innerHTML = "";
    for (let i = 0; i < 4; i++) {
        const tr = document.createElement("tr");
        tr.className = "skeleton-row";
        for (let c = 0; c < cols; c++) {
            const td = document.createElement("td");
            td.innerHTML = `<div class="skeleton-bar"></div>`;
            tr.appendChild(td);
        }
        tbody.appendChild(tr);
    }
}

function renderKpiStrip() {
    const running = state.containers.filter((c) => c.State.toLowerCase() === "running").length;
    const stopped = state.containers.length - running;
    let totalCpu = 0;
    let activeStats = 0;
    for (const st of state.statsById.values()) {
        totalCpu += st.cpuValue || 0;
        activeStats++;
    }

    byId("kpi-running").textContent = String(running);
    byId("kpi-stopped").textContent = String(stopped);
    byId("kpi-cpu").textContent = activeStats > 0 ? `${totalCpu.toFixed(1)}%` : "0.0%";
    byId("kpi-stats-count").textContent = state.statsEnabled
        ? `${activeStats} active`
        : "Off";
}

function filterContainers(all: Container[]): Container[] {
    const q = state.containerSearch.trim().toLowerCase();
    const filtered = all.filter((c) => {
        if (state.containerStateFilter === "running" && isStopped(c.State)) return false;
        if (state.containerStateFilter === "stopped" && !isStopped(c.State)) return false;
        if (q) {
            return (
                c.Names.toLowerCase().includes(q) ||
                (c.swarmService || "").toLowerCase().includes(q) ||
                c.Image.toLowerCase().includes(q) ||
                c.Ports.toLowerCase().includes(q) ||
                c.ID.toLowerCase().includes(q)
            );
        }
        return true;
    });
    if (containerStatusSort !== "none") {
        const rank = (c: Container) => {
            const st = c.State.toLowerCase();
            if (st === "running") return 0;
            if (st === "restarting" || st === "paused") return 1;
            return 2;
        };
        filtered.sort((a, b) => {
            const diff = rank(a) - rank(b);
            if (diff !== 0) {
                return containerStatusSort === "running-first" ? diff : -diff;
            }
            return a.Names.localeCompare(b.Names);
        });
    }
    return filtered;
}

export function renderContainers() {
    renderKpiStrip();

    // Reset selection when switching targets, and prune IDs no longer present
    if (selectedContainerTargetId !== state.activeTargetId) {
        selectedContainerIds.clear();
        selectedContainerTargetId = state.activeTargetId;
    } else {
        const existing = new Set(state.containers.map((c) => c.ID));
        for (const id of Array.from(selectedContainerIds)) {
            if (!existing.has(id)) selectedContainerIds.delete(id);
        }
    }

    const tbody = byId("container-rows");
    const emptyBox = byId("containers-empty");
    const tableCard = byId("containers-table-card");

    if (state.containers.length === 0) {
        tbody.innerHTML = "";
        tableCard.classList.add("hidden");
        emptyBox.classList.remove("hidden");
        syncContainerBatchUI([]);
        return;
    }

    emptyBox.classList.add("hidden");
    tableCard.classList.remove("hidden");
    tbody.innerHTML = "";

    const visible = filterContainers(state.containers);
    byId("containers-no-match").classList.toggle("hidden", visible.length > 0);
    syncContainerBatchUI(visible);

    const tg = getActiveTarget();
    const targetHost = !tg || tg.isLocal ? "localhost" : tg.host;

    for (const c of visible) {
        const tr = document.createElement("tr");
        const isSel = selectedContainerIds.has(c.ID);
        tr.className = `container-row ${isSel ? "row-selected" : ""}`;
        tr.addEventListener("click", (e) => {
            if ((e.target as HTMLElement).closest("button, .port-link, input, .chk-cell")) return;
            void openDetailModal(c);
        });

        const tdChk = document.createElement("td");
        tdChk.className = "chk-cell";
        const chk = document.createElement("input");
        chk.type = "checkbox";
        chk.className = "row-chk";
        chk.checked = isSel;
        chk.addEventListener("change", () => {
            if (chk.checked) selectedContainerIds.add(c.ID);
            else selectedContainerIds.delete(c.ID);
            tr.classList.toggle("row-selected", chk.checked);
            syncContainerBatchUI(visible);
        });
        tdChk.appendChild(chk);

        const tdName = document.createElement("td");
        const swarmPill = c.isSwarm
            ? `<span class="swarm-badge" title="Docker Swarm 服务任务：启停与重启将自动通过 docker service 管理">Swarm · ${escapeHtml(c.swarmService)}</span>`
            : "";
        tdName.innerHTML = `
            <div style="display:flex;align-items:center;gap:10px;">
                <span class="state-dot ${stateClass(c.State)}" title="${escapeAttr(c.State)}"></span>
                <div class="c-name-wrap">
                    <span class="c-name">${escapeHtml(c.Names)}</span>
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                        <span class="c-id-sub">${escapeHtml(c.ID.slice(0, 12))}</span>
                        ${swarmPill}
                    </div>
                </div>
            </div>
        `;

        const tdImg = document.createElement("td");
        tdImg.innerHTML = `<span class="pill" title="${escapeAttr(c.Image)}">${escapeHtml(c.Image)}</span>`;

        const tdMetrics = document.createElement("td");
        tdMetrics.className = "metrics-cell";
        const st = lookupStat(c);
        if (c.State.toLowerCase() === "running" && st) {
            const cpuWidth = Math.min(100, Math.max(2, st.cpuValue));
            const memWidth = Math.min(100, Math.max(2, st.memValue));
            const cpuWarn = st.cpuValue > 85 ? "high" : st.cpuValue > 55 ? "warn" : "";
            const memWarn = st.memValue > 85 ? "high" : st.memValue > 65 ? "warn" : "mem";
            const shortMem = (st.memUsage || "").split("/")[0]?.trim() || st.memPerc;
            tdMetrics.innerHTML = `
                <div class="metric-row" title="CPU: ${escapeAttr(st.cpuPerc)} | PIDs: ${escapeAttr(st.pids)}">
                    <span class="metric-lbl">CPU</span>
                    <div class="metric-track"><div class="metric-fill ${cpuWarn}" style="width:${cpuWidth}%"></div></div>
                    <span class="metric-val">${escapeHtml(st.cpuPerc || "0%")}</span>
                </div>
                <div class="metric-row" title="内存: ${escapeAttr(st.memUsage)} (${escapeAttr(st.memPerc)}) | Net: ${escapeAttr(st.netIO)}">
                    <span class="metric-lbl">RAM</span>
                    <div class="metric-track"><div class="metric-fill ${memWarn}" style="width:${memWidth}%"></div></div>
                    <span class="metric-val">${escapeHtml(shortMem)}</span>
                </div>
            `;
        } else {
            tdMetrics.innerHTML = `<span class="status-meta">—</span>`;
        }

        const tdPorts = document.createElement("td");
        const pills = parsePortPills(c.Ports);
        if (pills.length === 0) {
            tdPorts.innerHTML = `<span class="status-meta">—</span>`;
        } else {
            const wrap = document.createElement("div");
            wrap.className = "ports-wrap";
            for (const p of pills.slice(0, 4)) {
                const badge = document.createElement("span");
                badge.className = "port-link";
                badge.textContent = p.clickable ? `${p.label} ↗` : p.label;
                if (p.clickable && p.hostPort) {
                    const url = `http://${targetHost}:${p.hostPort}`;
                    badge.title = `点击在浏览器打开 ${url}`;
                    badge.addEventListener("click", (e) => {
                        e.stopPropagation();
                        void SettingsService.OpenExternalURL(url).catch((err) =>
                            showToast(describeError(err), "error"),
                        );
                    });
                }
                wrap.appendChild(badge);
            }
            if (pills.length > 4) {
                const more = document.createElement("span");
                more.className = "status-meta";
                more.textContent = `+${pills.length - 4}`;
                wrap.appendChild(more);
            }
            tdPorts.appendChild(wrap);
        }

        const tdStatus = document.createElement("td");
        tdStatus.innerHTML = `<span class="status-meta">${escapeHtml(c.Status)}</span>`;

        const tdActions = document.createElement("td");
        tdActions.appendChild(buildActionIcons(c));

        tr.append(tdChk, tdName, tdImg, tdMetrics, tdPorts, tdStatus, tdActions);
        tbody.appendChild(tr);
    }
}

function makeIconBtn(svg: string, title: string, cls: string, onClick: () => void): HTMLButtonElement {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `icon-btn icon-btn-sm ${cls}`;
    b.title = title;
    b.innerHTML = svg;
    b.addEventListener("click", (e) => {
        e.stopPropagation();
        onClick();
    });
    return b;
}

function buildActionIcons(c: Container): HTMLElement {
    const bar = document.createElement("div");
    const opKey = `${state.activeTargetId}:${c.ID}`;
    const isBusy = inFlightContainerOps.has(opKey);
    bar.className = isBusy ? "action-bar is-busy" : "action-bar";
    const running = c.State.toLowerCase() === "running";

    const stopTitle = c.isSwarm
        ? `停止 Swarm 服务「${c.swarmService}」(scale=0)`
        : t("act.stop");
    const restartTitle = c.isSwarm
        ? `滚动更新重启 Swarm 服务「${c.swarmService}」(service update --force)`
        : t("act.restart");
    const startTitle = c.isSwarm
        ? `启动 Swarm 服务「${c.swarmService}」(scale=1)`
        : t("act.start");

    if (running) {
        bar.appendChild(
            makeIconBtn(
                `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="6" y="6" width="12" height="12" rx="1"/></svg>`,
                stopTitle,
                "danger",
                () => void runContainerAction(c, "stop"),
            ),
        );
        bar.appendChild(
            makeIconBtn(
                `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>`,
                restartTitle,
                "accent",
                () => void runContainerAction(c, "restart"),
            ),
        );
        bar.appendChild(
            makeIconBtn(
                `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>`,
                t("act.terminal"),
                "accent",
                () => void openContainerTerminal(c, state.activeTargetId, state.defaultShell),
            ),
        );
    } else {
        bar.appendChild(
            makeIconBtn(
                `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 3 19 12 5 21 5 3"/></svg>`,
                startTitle,
                "accent",
                () => void runContainerAction(c, "start"),
            ),
        );
    }

    bar.appendChild(
        makeIconBtn(
            `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="16" y2="17"/></svg>`,
            t("act.logs"),
            "",
            () => void openContainerLogs(c),
        ),
    );

    bar.appendChild(
        makeIconBtn(
            `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9"/></svg>`,
            t("act.detail"),
            "",
            () => void openDetailModal(c),
        ),
    );

    bar.appendChild(
        makeIconBtn(
            `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>`,
            t("act.remove"),
            "danger",
            () => confirmRemoveContainer(c),
        ),
    );

    if (isBusy) {
        bar.querySelectorAll("button").forEach((b) => {
            b.disabled = true;
        });
    }

    return bar;
}

async function runContainerAction(c: Container, action: string) {
    const opKey = `${state.activeTargetId}:${c.ID}`;
    if (inFlightContainerOps.has(opKey)) {
        showToast(`容器「${c.Names}」正在执行操作，请稍候…`);
        return;
    }
    inFlightContainerOps.add(opKey);
    renderContainers();

    if (c.isSwarm && action === "restart") {
        showToast(`正在滚动更新 Swarm 服务「${c.swarmService}」…`);
    }
    try {
        await DockerService.ContainerAction(state.activeTargetId, c.ID, action);
        if (c.isSwarm && action !== "remove") {
            const label =
                action === "restart"
                    ? "已通过 docker service update --force 滚动重启"
                    : action === "stop"
                      ? "已缩容为 0 (scale=0)"
                      : action === "start"
                        ? "已恢复启动 (scale=1)"
                        : `${action} 已执行`;
            showToast(`Swarm 服务「${c.swarmService}」${label}`, "success");
        } else {
            showToast(`${c.Names}: ${action} 已执行`, "success");
        }
        await refreshContainers({ silent: true });
    } catch (err) {
        showToast(describeError(err), "error");
    } finally {
        inFlightContainerOps.delete(opKey);
        renderContainers();
    }
}

function confirmRemoveContainer(c: Container) {
    const body = c.isSwarm
        ? `「${c.Names}」属于 Swarm 服务「${c.swarmService}」。仅删除该任务容器不会删除整个服务（若服务运行中，Swarm 会自动拉起新任务；如需停止请点停止按钮缩容为 0）。确定清理此容器记录吗？`
        : tFmt("confirm.removeContainerBody", { name: c.Names });
    openConfirm(
        t("confirm.removeContainerTitle"),
        body,
        () => void runContainerAction(c, "remove"),
    );
}

// ============================================================================
// Container Detail & Full-Parameter In-Place Recreate Modal
// ============================================================================

function switchDetailPane(pane: "overview" | "recreate") {
    byId("detail-tab-overview").classList.toggle("active", pane === "overview");
    byId("detail-tab-recreate").classList.toggle("active", pane === "recreate");
    byId("detail-pane-overview").classList.toggle("hidden", pane !== "overview");
    byId("detail-pane-recreate").classList.toggle("hidden", pane !== "recreate");
}

export async function openDetailModal(c: Container) {
    detailContainer = c;
    loadedDetail = null;
    byId("detail-title").textContent = c.Names;
    byId("detail-swarm-badge").classList.add("hidden");
    switchDetailPane("overview");
    byId("detail-modal").classList.remove("hidden");

    try {
        const d = await DockerService.InspectContainer(state.activeTargetId, c.ID);
        if (!d || detailContainer?.ID !== c.ID) return;
        loadedDetail = d;
        populateDetailModal(d);
    } catch (err) {
        showToast(`读取详情失败: ${describeError(err)}`, "error");
    }
}

export function closeDetailModal() {
    byId("detail-modal").classList.add("hidden");
    detailContainer = null;
    loadedDetail = null;
}

function populateDetailModal(d: ContainerDetail) {
    byId("detail-title").textContent = d.name;
    byId("detail-id").textContent = d.id.slice(0, 16);
    byId("detail-id").title = d.id;
    byId("detail-state").textContent = `${d.state} (重启 ${d.restartCount} 次)`;
    byId("detail-created").textContent = fmtDockerTime(d.created);
    byId("detail-started").textContent = fmtDockerTime(d.startedAt);
    byId("detail-networks").textContent =
        d.networks.map((n) => (n.ip ? `${n.name} (${n.ip})` : n.name)).join(", ") || "default";

    const swarmBadge = byId("detail-swarm-badge");
    if (d.isSwarm) {
        swarmBadge.textContent = `Swarm · ${d.swarmService}`;
        swarmBadge.classList.remove("hidden");
    } else {
        swarmBadge.classList.add("hidden");
    }

    byId<HTMLInputElement>("detail-quick-image").value = d.image;
    byId<HTMLSelectElement>("detail-quick-policy").value = d.restartPolicy || "no";
    byId<HTMLSelectElement>("detail-quick-policy").disabled = d.isSwarm;

    byId("detail-ports-view").textContent =
        d.ports.map((p) => `${p.host} → ${p.container}`).join("\n") || "（未发布宿主机端口）";
    byId("detail-mounts-view").textContent =
        d.mounts
            .map((m) => `[${m.type}] ${m.name || m.source} → ${m.destination}${m.rw ? "" : " (ro)"}`)
            .join("\n") || "（无挂载卷）";
    byId("detail-env-view").textContent = (d.env || []).join("\n") || "（无）";
    byId("detail-cmd-view").textContent =
        [...(d.entrypoint || []), ...(d.cmd || [])].join(" ") || "（镜像默认）";

    byId<HTMLInputElement>("rec-name").value = d.name;
    byId<HTMLInputElement>("rec-image").value = d.image;
    byId<HTMLSelectElement>("rec-restart").value = d.restartPolicy || "no";
    byId<HTMLInputElement>("rec-network").value =
        d.networks.length === 1 && d.networks[0].name !== "bridge" ? d.networks[0].name : "";
    byId<HTMLTextAreaElement>("rec-ports").value = d.ports.map((p) => p.runSpec).join("\n");
    byId<HTMLTextAreaElement>("rec-mounts").value = d.mounts
        .filter((m) => m.type === "bind" || (m.type === "volume" && m.name))
        .map((m) => `${m.type === "volume" ? m.name : m.source}:${m.destination}${m.rw ? "" : ":ro"}`)
        .join("\n");
    byId<HTMLTextAreaElement>("rec-env").value = (d.userEnv || []).join("\n");

    byId<HTMLButtonElement>("btn-recreate-submit").disabled = d.isSwarm;
}

export function syncStatsButtonAppearance() {
    const btnStats = byId("btn-toggle-stats");
    btnStats.classList.toggle("btn-primary", state.statsEnabled);
    btnStats.classList.toggle("btn-ghost", !state.statsEnabled);
}

export function initContainersView() {
    byId("btn-refresh-containers").addEventListener("click", () => void refreshContainers());

    // Multi-select all / clear / batch remove containers
    byId<HTMLInputElement>("chk-containers-all").addEventListener("change", (e) => {
        const checked = (e.target as HTMLInputElement).checked;
        const visible = filterContainers(state.containers);
        for (const c of visible) {
            if (checked) selectedContainerIds.add(c.ID);
            else selectedContainerIds.delete(c.ID);
        }
        renderContainers();
    });
    byId("btn-clear-cselect").addEventListener("click", () => {
        selectedContainerIds.clear();
        renderContainers();
    });
    byId("btn-batch-remove-containers").addEventListener("click", () => {
        const ids = Array.from(selectedContainerIds);
        if (ids.length === 0) return;
        const targets = state.containers.filter((c) => selectedContainerIds.has(c.ID));
        const runningCnt = targets.filter((c) => c.State.toLowerCase() === "running").length;
        const swarmCnt = targets.filter((c) => c.isSwarm).length;
        const warnParts: string[] = [];
        if (runningCnt > 0) warnParts.push(`其中包含 ${runningCnt} 个正在运行的容器`);
        if (swarmCnt > 0) warnParts.push(`${swarmCnt} 个 Swarm 服务任务（删除后 Swarm 可能会自动重建）`);
        const extra = warnParts.length > 0 ? `\n注意：${warnParts.join("，")}。` : "";

        openConfirm(
            `批量删除 ${ids.length} 个容器`,
            `确定要强制删除已选中的 ${ids.length} 个容器吗？此操作不可撤销。${extra}`,
            async () => {
                const btn = byId<HTMLButtonElement>("btn-batch-remove-containers");
                btn.disabled = true;
                let ok = 0;
                const errs: string[] = [];
                for (let i = 0; i < ids.length; i++) {
                    btn.textContent = `删除中 (${i + 1}/${ids.length})…`;
                    try {
                        await DockerService.ContainerAction(state.activeTargetId, ids[i], "remove");
                        selectedContainerIds.delete(ids[i]);
                        ok++;
                    } catch (err) {
                        errs.push(describeError(err));
                    }
                }
                btn.disabled = false;
                await refreshContainers();
                if (errs.length === 0) {
                    showToast(`已成功删除 ${ok} 个容器`, "success");
                } else {
                    showToast(`已删除 ${ok} 个，失败 ${errs.length} 个：\n${errs.slice(0, 3).join("\n")}`, "error");
                }
            },
        );
    });

    const thStatus = byId("th-container-status");
    const sortIcon = byId("sort-icon-cstatus");
    thStatus.addEventListener("click", () => {
        if (containerStatusSort === "none") {
            containerStatusSort = "running-first";
            sortIcon.textContent = "↑ 运行中";
            thStatus.classList.add("is-sorted");
        } else if (containerStatusSort === "running-first") {
            containerStatusSort = "stopped-first";
            sortIcon.textContent = "↓ 未运行";
            thStatus.classList.add("is-sorted");
        } else {
            containerStatusSort = "none";
            sortIcon.textContent = "⇅";
            thStatus.classList.remove("is-sorted");
        }
        renderContainers();
    });

    // Cancel slow remote connection & jump straight back to Local Docker!
    byId("btn-cancel-connecting").addEventListener("click", () => {
        clearSlowBanner();
        void selectTargetInstant("local");
    });

    const btnStats = byId("btn-toggle-stats");
    btnStats.addEventListener("click", () => {
        state.statsEnabled = !state.statsEnabled;
        syncStatsButtonAppearance();
        if (state.statsEnabled) {
            void refreshContainers({ silent: true });
        } else {
            state.statsById.clear();
            renderContainers();
        }
    });

    const searchInp = byId<HTMLInputElement>("container-search");
    const clearBtn = byId("btn-clear-csearch");
    searchInp.addEventListener("input", () => {
        state.containerSearch = searchInp.value;
        clearBtn.classList.toggle("hidden", state.containerSearch === "");
        renderContainers();
    });
    clearBtn.addEventListener("click", () => {
        searchInp.value = "";
        state.containerSearch = "";
        clearBtn.classList.add("hidden");
        renderContainers();
    });

    for (const btn of Array.from(document.querySelectorAll<HTMLButtonElement>("[data-cstate]"))) {
        btn.addEventListener("click", () => {
            state.containerStateFilter = (btn.dataset.cstate as "all" | "running" | "stopped") || "all";
            for (const b of Array.from(document.querySelectorAll<HTMLButtonElement>("[data-cstate]"))) {
                b.classList.toggle("active", b === btn);
            }
            renderContainers();
        });
    }

    byId("btn-close-detail").addEventListener("click", closeDetailModal);
    byId("detail-tab-overview").addEventListener("click", () => switchDetailPane("overview"));
    byId("detail-tab-recreate").addEventListener("click", () => switchDetailPane("recreate"));

    byId("btn-quick-replace-image").addEventListener("click", async () => {
        if (!detailContainer) return;
        const newImg = byId<HTMLInputElement>("detail-quick-image").value.trim();
        if (!newImg) return;
        const btn = byId<HTMLButtonElement>("btn-quick-replace-image");
        btn.disabled = true;
        btn.textContent = "替换中…";
        try {
            await DockerService.ReplaceImage(state.activeTargetId, detailContainer.ID, newImg);
            showToast(`已无损更新镜像为 ${newImg}`, "success");
            closeDetailModal();
            await refreshContainers();
        } catch (err) {
            showToast(describeError(err), "error");
        } finally {
            btn.disabled = false;
            btn.textContent = "无损换镜像";
        }
    });

    byId<HTMLSelectElement>("detail-quick-policy").addEventListener("change", async (e) => {
        if (!detailContainer) return;
        const policy = (e.target as HTMLSelectElement).value;
        try {
            await DockerService.UpdateRestartPolicy(state.activeTargetId, detailContainer.ID, policy);
            showToast(`重启策略已更新为 ${policy}`, "success");
        } catch (err) {
            showToast(describeError(err), "error");
        }
    });

    byId("btn-recreate-submit").addEventListener("click", async () => {
        if (!detailContainer || !loadedDetail) return;
        const btn = byId<HTMLButtonElement>("btn-recreate-submit");
        btn.disabled = true;
        btn.textContent = "正在原位重建…";
        try {
            const req = new RecreateRequest({
                containerId: detailContainer.ID,
                name: byId<HTMLInputElement>("rec-name").value.trim(),
                image: byId<HTMLInputElement>("rec-image").value.trim(),
                restartPolicy: byId<HTMLSelectElement>("rec-restart").value,
                network: byId<HTMLInputElement>("rec-network").value.trim(),
                ports: byId<HTMLTextAreaElement>("rec-ports")
                    .value.split("\n")
                    .map((s) => s.trim())
                    .filter(Boolean),
                mounts: byId<HTMLTextAreaElement>("rec-mounts")
                    .value.split("\n")
                    .map((s) => s.trim())
                    .filter(Boolean),
                env: byId<HTMLTextAreaElement>("rec-env")
                    .value.split("\n")
                    .map((s) => s.trim())
                    .filter(Boolean),
            });
            await DockerService.RecreateContainer(state.activeTargetId, req);
            showToast(`容器「${req.name}」已完成全参数重建`, "success");
            closeDetailModal();
            await refreshContainers();
        } catch (err) {
            showToast(describeError(err), "error");
        } finally {
            btn.disabled = false;
            btn.textContent = "应用参数并重建容器";
        }
    });
}

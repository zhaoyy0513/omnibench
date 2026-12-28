// ============================================================================
// Navigation Rail, Top Searchable Server Switcher & Server Nodes Manager View
// ============================================================================

import {
    DockerService,
    SettingsService,
    TargetService,
    WindowService,
} from "../../bindings/omnibench/services";
import { Data as SettingsData } from "../../bindings/omnibench/internal/settings/models";
import { AuthMethod, ConnMethod, Target } from "../../bindings/omnibench/internal/target/models";
import {
    displayTargetName,
    getActiveTarget,
    sortedTargets,
    state,
    type ViewName,
} from "../state";
import { applyLanguageToDOM, getLangSetting, setLangSetting, t, tFmt } from "../i18n";
import { byId, describeError, escapeAttr, escapeHtml } from "../utils";
import { openConfirm, showToast } from "../ui/toast-confirm";
import { maybeStartOnboarding } from "../ui/onboarding";

let editingTargetId: string | null = null;
let onTargetChanged: ((newTargetId: string) => Promise<void>) | null = null;
let onViewSwitched: ((view: ViewName) => void) | null = null;
let switcherSearch = "";
let quickNodeSearch = "";
let quickNodeLimit = 10;
// LRU queue of most-recently-clicked targets (index 0 = most recent)
const recentTargetOrder: string[] = [];
let ctxMenuTarget: Target | null = null;

function recordRecentTarget(id: string) {
    const idx = recentTargetOrder.indexOf(id);
    if (idx >= 0) recentTargetOrder.splice(idx, 1);
    recentTargetOrder.unshift(id);
}

function hideNodeContextMenu() {
    ctxMenuTarget = null;
    byId("node-ctx-menu").classList.add("hidden");
}

function showNodeContextMenu(tg: Target, x: number, y: number) {
    ctxMenuTarget = tg;
    const menu = byId("node-ctx-menu");
    const connected = !tg.isLocal && targetDotClass(tg.id) === "online";

    byId("node-ctx-title").textContent = displayTargetName(tg);
    byId("node-ctx-disconnect").classList.toggle("hidden", !connected);
    byId("node-ctx-edit").classList.toggle("hidden", tg.isLocal);
    byId("node-ctx-pin").classList.toggle("hidden", tg.isLocal);
    byId("node-ctx-pin").innerHTML = isPinned(tg.id)
        ? "<span>☆ 取消顶部置顶</span>"
        : "<span>★ 置顶到顶部栏</span>";
    byId("node-ctx-sep").classList.toggle("hidden", tg.isLocal);
    byId("node-ctx-delete").classList.toggle("hidden", tg.isLocal);

    menu.classList.remove("hidden");
    const rect = menu.getBoundingClientRect();
    const maxX = window.innerWidth - rect.width - 10;
    const maxY = window.innerHeight - rect.height - 10;
    menu.style.left = `${Math.max(8, Math.min(x, maxX))}px`;
    menu.style.top = `${Math.max(8, Math.min(y, maxY))}px`;
}

async function disconnectTarget(tg: Target) {
    if (tg.isLocal) return;
    try {
        await TargetService.Disconnect(tg.id);
    } catch (err) {
        showToast(describeError(err), "error");
        return;
    }
    state.pingByTarget.delete(tg.id);
    state.targetCache.delete(tg.id);
    const rIdx = recentTargetOrder.indexOf(tg.id);
    if (rIdx >= 0) recentTargetOrder.splice(rIdx, 1);

    showToast(`已断开「${displayTargetName(tg)}」的后台连接`, "success");
    if (state.activeTargetId === tg.id) {
        await selectTargetInstant("local");
    } else {
        renderAllTargetSurfaces();
    }
}

export function setSidebarCallbacks(cb: {
    onTargetChanged: (newTargetId: string) => Promise<void>;
    onViewSwitched: (view: ViewName) => void;
}) {
    onTargetChanged = cb.onTargetChanged;
    onViewSwitched = cb.onViewSwitched;
}

export async function loadTargets() {
    state.targets = await TargetService.List();
    if (!state.targets.some((x) => x.id === state.activeTargetId)) {
        state.activeTargetId = "local";
    }
    renderAllTargetSurfaces();
}

export async function selectTargetInstant(id: string) {
    recordRecentTarget(id);
    if (state.activeTargetId === id) {
        closeSwitcherPopover();
        renderAllTargetSurfaces();
        return;
    }
    // 1. Immediately abort any slow/unreachable in-flight backend SSH/TCP queries!
    void DockerService.CancelActiveQueries().catch(() => {});

    // 2. Switch active target synchronously so UI updates in 0ms
    state.activeTargetId = id;
    closeSwitcherPopover();
    renderAllTargetSurfaces();

    // 3. Trigger SWR view refresh
    await onTargetChanged?.(id);
}

export function updateNavBadges() {
    const running = state.containers.filter((c) => c.State.toLowerCase() === "running").length;
    byId("badge-containers").textContent =
        state.containers.length > 0 ? `${running}/${state.containers.length}` : "0";
    byId("badge-images").textContent = String(state.images.length);
    byId("badge-projects").textContent = String(state.projects.length);
    byId("badge-nodes").textContent = String(state.targets.length);
}

function isPinned(id: string): boolean {
    return id === "local" || state.pinnedTargetIds.includes(id);
}

async function togglePinTarget(id: string) {
    if (id === "local") return;
    const idx = state.pinnedTargetIds.indexOf(id);
    if (idx >= 0) {
        state.pinnedTargetIds.splice(idx, 1);
    } else {
        state.pinnedTargetIds.push(id);
    }
    renderAllTargetSurfaces();
    // Persist pinned list to settings.json
    try {
        const cur = await SettingsService.Get();
        cur.pinnedTargets = [...state.pinnedTargetIds];
        await SettingsService.SaveOptions(new SettingsData(cur));
    } catch {
        // Ignore transient write error
    }
}

function targetDotClass(id: string): string {
    if (id === "local") return "online";
    const ping = state.pingByTarget.get(id);
    if (!ping) return state.targetCache.has(id) ? "online" : "";
    return ping.reachable ? "online" : "offline";
}

function protoInfo(tg: Target): { cls: string; label: string; host: string } {
    if (tg.isLocal) {
        return { cls: "proto-local", label: "LOCAL", host: "Local Docker Engine" };
    }
    if (tg.connMethod === "tcp") {
        return { cls: "proto-tcp", label: "TCP", host: `${tg.host}:${tg.port || 2375}` };
    }
    return { cls: "proto-ssh", label: "SSH", host: `${tg.user}@${tg.host}:${tg.port || 22}` };
}

export function renderAllTargetSurfaces() {
    updateNavBadges();
    renderQuickSidebarList();
    renderTopContextBar();
    renderSwitcherPopoverList();
    renderNodesManagerGrid();
}

// 1. Compact Sidebar Quick List:
//    Local first -> Connected (green dot) in LRU newest-clicked queue order -> Disconnected
function renderQuickSidebarList() {
    const listEl = byId("quick-target-list");
    listEl.innerHTML = "";
    const q = quickNodeSearch.trim().toLowerCase();

    const ordered = sortedTargets(state.targets);
    const localNodes: Target[] = [];
    const onlineRemotes: Target[] = [];
    const otherRemotes: Target[] = [];

    for (const tg of ordered) {
        if (tg.isLocal) {
            localNodes.push(tg);
        } else if (targetDotClass(tg.id) === "online") {
            onlineRemotes.push(tg);
        } else {
            otherRemotes.push(tg);
        }
    }

    // Sort green-dot connected remotes by LRU queue (most recently clicked at the very top!)
    onlineRemotes.sort((a, b) => {
        const ia = recentTargetOrder.indexOf(a.id);
        const ib = recentTargetOrder.indexOf(b.id);
        const ra = ia >= 0 ? ia : 999999;
        const rb = ib >= 0 ? ib : 999999;
        if (ra !== rb) return ra - rb;
        return displayTargetName(a).localeCompare(displayTargetName(b));
    });

    // Disconnected remotes: pinned first, then alphabetical
    otherRemotes.sort((a, b) => {
        const pa = isPinned(a.id) ? 0 : 1;
        const pb = isPinned(b.id) ? 0 : 1;
        if (pa !== pb) return pa - pb;
        return displayTargetName(a).localeCompare(displayTargetName(b));
    });

    const prioritized = [...localNodes, ...onlineRemotes, ...otherRemotes];

    const filtered = q
        ? prioritized.filter(
              (tg) =>
                  displayTargetName(tg).toLowerCase().includes(q) ||
                  (tg.host || "").toLowerCase().includes(q) ||
                  (tg.user || "").toLowerCase().includes(q),
          )
        : prioritized;

    if (filtered.length === 0) {
        const empty = document.createElement("li");
        empty.className = "status-meta";
        empty.style.cssText = "padding:10px 8px;text-align:center;font-size:11.5px;";
        empty.textContent = "无匹配节点";
        listEl.appendChild(empty);
        return;
    }

    const visible = filtered.slice(0, quickNodeLimit);
    for (const tg of visible) {
        const li = document.createElement("li");
        li.className = `quick-target-item ${tg.id === state.activeTargetId ? "active" : ""}`;
        const p = protoInfo(tg);
        const dotCls = targetDotClass(tg.id);
        li.title = `${displayTargetName(tg)} (${p.host}) · 右键可断开连接或编辑`;
        li.innerHTML = `
            <span class="target-dot ${dotCls}"></span>
            <span class="quick-target-name">${escapeHtml(displayTargetName(tg))}</span>
            <span class="proto-tag ${p.cls}">${p.label}</span>
        `;
        li.addEventListener("click", () => {
            void selectTargetInstant(tg.id);
            if (state.activeView !== "containers" && state.activeView !== "images") {
                onViewSwitched?.("containers");
            }
        });
        li.addEventListener("contextmenu", (e) => {
            e.preventDefault();
            e.stopPropagation();
            showNodeContextMenu(tg, e.clientX, e.clientY);
        });
        listEl.appendChild(li);
    }

    const remaining = filtered.length - visible.length;
    if (remaining > 0) {
        const moreBtn = document.createElement("button");
        moreBtn.type = "button";
        moreBtn.className = "quick-show-more-btn";
        moreBtn.textContent = `Show more (${remaining}) ▾`;
        moreBtn.addEventListener("click", () => {
            quickNodeLimit += 10;
            renderQuickSidebarList();
            requestAnimationFrame(() => {
                listEl.scrollTo({ top: listEl.scrollHeight, behavior: "smooth" });
            });
        });
        listEl.appendChild(moreBtn);
    }
}

// 2. Top Context Switcher Bar (instant dropdown + pinned favorite pills)
function renderTopContextBar() {
    const cur = getActiveTarget();
    const p = cur ? protoInfo(cur) : { cls: "proto-local", label: "LOCAL", host: "" };
    byId("switcher-cur-dot").className = `target-dot ${cur ? targetDotClass(cur.id) : ""}`;
    byId("switcher-cur-name").textContent = displayTargetName(cur);
    const protoEl = byId("switcher-cur-proto");
    protoEl.className = `proto-tag ${p.cls}`;
    protoEl.textContent = p.label;
    byId("context-host-hint").textContent = p.host;

    const pillsHost = byId("pinned-pills");
    pillsHost.innerHTML = "";
    const all = sortedTargets(state.targets);
    const pinnedList = all.filter((tg) => tg.isLocal || state.pinnedTargetIds.includes(tg.id));
    for (const tg of pinnedList) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `pinned-pill ${tg.id === state.activeTargetId ? "active" : ""}`;
        btn.innerHTML = `<span class="target-dot ${targetDotClass(tg.id)}"></span><span>${escapeHtml(displayTargetName(tg))}</span>`;
        btn.addEventListener("click", () => void selectTargetInstant(tg.id));
        pillsHost.appendChild(btn);
    }
}

function renderSwitcherPopoverList() {
    const host = byId("switcher-list");
    host.innerHTML = "";
    const q = switcherSearch.trim().toLowerCase();
    const all = sortedTargets(state.targets).filter((tg) => {
        if (!q) return true;
        return (
            displayTargetName(tg).toLowerCase().includes(q) ||
            (tg.host || "").toLowerCase().includes(q) ||
            (tg.user || "").toLowerCase().includes(q)
        );
    });

    if (all.length === 0) {
        host.innerHTML = `<div class="empty-box" style="padding:18px;">无匹配节点</div>`;
        return;
    }

    for (const tg of all) {
        const row = document.createElement("div");
        row.className = `switcher-option ${tg.id === state.activeTargetId ? "active" : ""}`;
        const p = protoInfo(tg);
        const ping = state.pingByTarget.get(tg.id);
        const latencyBadge = ping
            ? ping.reachable
                ? `<span class="mono" style="font-size:10.5px;color:var(--green);">${ping.latencyMs}ms</span>`
                : `<span class="mono" style="font-size:10.5px;color:var(--red);">离线</span>`
            : "";

        row.innerHTML = `
            <span class="target-dot ${targetDotClass(tg.id)}"></span>
            <div style="flex:1;min-width:0;">
                <div style="display:flex;align-items:center;gap:6px;">
                    <span style="font-weight:600;font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(displayTargetName(tg))}</span>
                    <span class="proto-tag ${p.cls}">${p.label}</span>
                    ${latencyBadge}
                </div>
                <div class="mono" style="font-size:10.5px;color:var(--text-faint);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(p.host)}</div>
            </div>
        `;

        if (!tg.isLocal) {
            const star = document.createElement("button");
            star.type = "button";
            star.className = "icon-btn icon-btn-sm";
            const pinned = isPinned(tg.id);
            star.style.color = pinned ? "var(--yellow)" : "var(--text-faint)";
            star.title = pinned ? "取消顶部快捷置顶" : "星标置顶到顶部快捷栏";
            star.textContent = pinned ? "★" : "☆";
            star.addEventListener("click", (e) => {
                e.stopPropagation();
                void togglePinTarget(tg.id);
            });
            row.appendChild(star);
        }

        row.addEventListener("click", () => void selectTargetInstant(tg.id));
        host.appendChild(row);
    }
}

export function openSwitcherPopover() {
    const pop = byId("switcher-popover");
    pop.classList.remove("hidden");
    const inp = byId<HTMLInputElement>("switcher-search");
    inp.value = "";
    switcherSearch = "";
    renderSwitcherPopoverList();
    inp.focus();
}

export function closeSwitcherPopover() {
    byId("switcher-popover").classList.add("hidden");
}

// 3. Dedicated Spacious "服务器节点管理 (Server Nodes)" Grid View
export function renderNodesManagerGrid() {
    const grid = byId("nodes-grid");
    grid.innerHTML = "";

    const q = state.nodeSearch.trim().toLowerCase();
    const all = sortedTargets(state.targets).filter((tg) => {
        if (state.nodeProtoFilter === "ssh" && !tg.isLocal && tg.connMethod !== "ssh") return false;
        if (state.nodeProtoFilter === "tcp" && (tg.isLocal || tg.connMethod !== "tcp")) return false;
        if (state.nodeProtoFilter !== "all" && tg.isLocal) return false;
        if (!q) return true;
        return (
            displayTargetName(tg).toLowerCase().includes(q) ||
            (tg.host || "").toLowerCase().includes(q) ||
            (tg.user || "").toLowerCase().includes(q)
        );
    });

    byId("nodes-count-meta").textContent = `${all.length} / ${state.targets.length} nodes`;

    for (const tg of all) {
        const card = document.createElement("div");
        card.className = `node-card ${tg.id === state.activeTargetId ? "is-current" : ""}`;
        const p = protoInfo(tg);
        const ping = state.pingByTarget.get(tg.id);
        const pinned = isPinned(tg.id);

        let statusHtml = `<span class="status-meta">未巡检</span>`;
        if (tg.isLocal && !ping) {
            statusHtml = `<span class="pill" style="color:var(--green);border-color:rgba(34,201,131,0.3);">本机直连</span>`;
        } else if (ping) {
            statusHtml = ping.reachable
                ? `<span class="pill" style="color:var(--green);border-color:rgba(34,201,131,0.35);">● 在线 ${ping.latencyMs}ms · Docker ${escapeHtml(ping.version)}</span>`
                : `<span class="pill" style="color:var(--red);border-color:rgba(242,75,89,0.35);" title="${escapeAttr(ping.error || "")}">● 离线 (${ping.latencyMs}ms)</span>`;
        }

        const head = document.createElement("div");
        head.style.cssText = "display:flex;align-items:flex-start;justify-content:space-between;gap:8px;";
        head.innerHTML = `
            <div style="min-width:0;flex:1;">
                <div style="display:flex;align-items:center;gap:7px;">
                    <span class="target-dot ${targetDotClass(tg.id)}"></span>
                    <strong style="font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(displayTargetName(tg))}</strong>
                    <span class="proto-tag ${p.cls}">${p.label}</span>
                </div>
                <div class="mono" style="font-size:11.5px;color:var(--text-muted);margin-top:4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(p.host)}</div>
            </div>
        `;

        if (!tg.isLocal) {
            const starBtn = document.createElement("button");
            starBtn.type = "button";
            starBtn.className = "icon-btn icon-btn-sm";
            starBtn.style.fontSize = "15px";
            starBtn.style.color = pinned ? "var(--yellow)" : "var(--text-faint)";
            starBtn.title = pinned ? "已置顶到快捷栏（点击取消）" : "置顶到顶部快捷切换栏";
            starBtn.textContent = pinned ? "★" : "☆";
            starBtn.addEventListener("click", () => void togglePinTarget(tg.id));
            head.appendChild(starBtn);
        }

        const mid = document.createElement("div");
        mid.innerHTML = statusHtml;

        const foot = document.createElement("div");
        foot.style.cssText =
            "display:flex;align-items:center;justify-content:space-between;gap:6px;padding-top:8px;border-top:1px solid var(--border);";

        const enterBtn = document.createElement("button");
        enterBtn.type = "button";
        enterBtn.className = tg.id === state.activeTargetId ? "btn btn-success btn-xs" : "btn btn-primary btn-xs";
        enterBtn.textContent = tg.id === state.activeTargetId ? "当前已选中 · 看容器" : "切换到此节点";
        enterBtn.addEventListener("click", () => {
            void selectTargetInstant(tg.id);
            onViewSwitched?.("containers");
        });

        const rightBtns = document.createElement("div");
        rightBtns.style.cssText = "display:flex;align-items:center;gap:4px;";

        const pingBtn = document.createElement("button");
        pingBtn.type = "button";
        pingBtn.className = "btn btn-ghost btn-xs";
        pingBtn.textContent = "测速";
        pingBtn.addEventListener("click", async () => {
            pingBtn.disabled = true;
            pingBtn.textContent = "…";
            try {
                const res = await TargetService.Ping(tg.id);
                state.pingByTarget.set(tg.id, res);
                renderAllTargetSurfaces();
            } finally {
                pingBtn.disabled = false;
                pingBtn.textContent = "测速";
            }
        });
        rightBtns.appendChild(pingBtn);

        if (!tg.isLocal) {
            const editBtn = document.createElement("button");
            editBtn.type = "button";
            editBtn.className = "btn btn-ghost btn-xs";
            editBtn.textContent = t("act.edit");
            editBtn.addEventListener("click", () => openEditTargetModal(tg));

            const delBtn = document.createElement("button");
            delBtn.type = "button";
            delBtn.className = "icon-btn icon-btn-sm danger";
            delBtn.title = t("act.remove");
            delBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>`;
            delBtn.addEventListener("click", () => confirmDeleteTarget(tg));
            rightBtns.append(editBtn, delBtn);
        }

        foot.append(enterBtn, rightBtns);
        card.append(head, mid, foot);
        grid.appendChild(card);
    }
}

async function pingAllTargetsConcurrently() {
    const btn = byId<HTMLButtonElement>("btn-ping-all");
    btn.disabled = true;
    const origText = btn.textContent;
    btn.textContent = "并发巡检中…";

    // Bounded concurrency = 6 so 30 servers finish in one quick wave without flooding sockets
    const queue = [...state.targets];
    const workers = Array.from({ length: Math.min(6, queue.length) }, async () => {
        while (queue.length > 0) {
            const tg = queue.shift();
            if (!tg) break;
            try {
                const res = await TargetService.Ping(tg.id);
                state.pingByTarget.set(tg.id, res);
                renderAllTargetSurfaces();
            } catch {
                // Ignore individual error
            }
        }
    });

    await Promise.all(workers);
    btn.disabled = false;
    btn.textContent = origText;
    const onlineCount = Array.from(state.pingByTarget.values()).filter((r) => r.reachable).length;
    showToast(`巡检完成: ${onlineCount} / ${state.targets.length} 台节点在线`, "success");
}

function confirmDeleteTarget(tg: Target) {
    openConfirm(
        t("confirm.removeTargetTitle"),
        tFmt("confirm.removeTargetBody", { name: tg.name }),
        async () => {
            try {
                await TargetService.Delete(tg.id);
                state.targetCache.delete(tg.id);
                state.pingByTarget.delete(tg.id);
                if (state.activeTargetId === tg.id) {
                    await selectTargetInstant("local");
                }
                await loadTargets();
                showToast(`已移除节点 ${tg.name}`, "success");
            } catch (err) {
                showToast(describeError(err), "error");
            }
        },
    );
}

// ============================================================================
// Add / Edit Target Modal
// ============================================================================

function toggleConnAndAuthFields() {
    const conn = byId<HTMLSelectElement>("f-conn").value;
    const isSSH = conn === "ssh";
    byId("ssh-fields").classList.toggle("hidden", !isSSH);
    byId("tcp-fields").classList.toggle("hidden", isSSH);

    const auth = byId<HTMLSelectElement>("f-auth").value;
    byId("f-password-field").classList.toggle("hidden", auth !== "password");
    byId("f-keypath-field").classList.toggle("hidden", auth !== "key");
}

export function openAddTargetModal(skipAutoTour = false) {
    editingTargetId = null;
    byId("target-modal-title").textContent = "添加远程服务器节点";
    byId<HTMLFormElement>("target-form").reset();
    byId<HTMLSelectElement>("f-conn").value = "ssh";
    byId<HTMLInputElement>("f-port").value = "22";
    byId<HTMLInputElement>("f-tcp-port").value = "2375";
    byId<HTMLSelectElement>("f-auth").value = "password";
    byId<HTMLInputElement>("f-password").type = "password";
    toggleConnAndAuthFields();
    byId("target-form-error").classList.add("hidden");
    byId("target-modal").classList.remove("hidden");
    byId<HTMLInputElement>("f-name").focus();
    if (!skipAutoTour) {
        maybeStartOnboarding("deploy_target_modal", { delayMs: 280, allowOverModal: true });
    }
}

function openEditTargetModal(tg: Target) {
    editingTargetId = tg.id;
    byId("target-modal-title").textContent = `编辑节点 · ${tg.name}`;
    byId<HTMLInputElement>("f-name").value = tg.name;
    byId<HTMLSelectElement>("f-conn").value = tg.connMethod || "ssh";
    byId<HTMLInputElement>("f-host").value = tg.host || "";
    if (tg.connMethod === "tcp") {
        byId<HTMLInputElement>("f-tcp-port").value = String(tg.port || 2375);
        byId<HTMLInputElement>("f-port").value = "22";
    } else {
        byId<HTMLInputElement>("f-port").value = String(tg.port || 22);
        byId<HTMLInputElement>("f-tcp-port").value = "2375";
    }
    byId<HTMLInputElement>("f-user").value = tg.user || "";
    byId<HTMLSelectElement>("f-auth").value = tg.authMethod || "password";
    byId<HTMLInputElement>("f-password").value = tg.password || "";
    byId<HTMLInputElement>("f-password").type = "password";
    byId<HTMLInputElement>("f-keypath").value = tg.keyPath || "";
    toggleConnAndAuthFields();
    byId("target-form-error").classList.add("hidden");
    byId("target-modal").classList.remove("hidden");
}

export function closeTargetModal() {
    byId("target-modal").classList.add("hidden");
    editingTargetId = null;
}

function buildTargetFromForm(): Target {
    const conn = byId<HTMLSelectElement>("f-conn").value as ConnMethod;
    const isTCP = conn === ConnMethod.ConnTCP;
    const port = isTCP
        ? Number(byId<HTMLInputElement>("f-tcp-port").value) || 2375
        : Number(byId<HTMLInputElement>("f-port").value) || 22;

    return new Target({
        id: editingTargetId || "",
        name: byId<HTMLInputElement>("f-name").value.trim(),
        isLocal: false,
        connMethod: conn,
        host: byId<HTMLInputElement>("f-host").value.trim(),
        port,
        user: isTCP ? "" : byId<HTMLInputElement>("f-user").value.trim(),
        authMethod: isTCP ? AuthMethod.$zero : (byId<HTMLSelectElement>("f-auth").value as AuthMethod),
        password: isTCP ? "" : byId<HTMLInputElement>("f-password").value,
        keyPath: isTCP ? "" : byId<HTMLInputElement>("f-keypath").value.trim(),
    });
}

export function initSidebar() {
    const navButtons: Array<{ id: string; view: ViewName }> = [
        { id: "nav-containers", view: "containers" },
        { id: "nav-images", view: "images" },
        { id: "nav-projects", view: "projects" },
        { id: "nav-nodes", view: "nodes" },
        { id: "nav-sftp", view: "sftp" },
    ];
    for (const item of navButtons) {
        byId(item.id).addEventListener("click", () => onViewSwitched?.(item.view));
    }

    // Sidebar collapse / expand toggle
    byId("btn-toggle-sidebar").addEventListener("click", () => {
        const shell = byId("app-shell");
        if (window.innerWidth <= 900) {
            shell.classList.toggle("sidebar-expanded");
        } else {
            shell.classList.toggle("sidebar-collapsed");
        }
    });

    byId<HTMLInputElement>("quick-target-search").addEventListener("input", (e) => {
        quickNodeSearch = (e.target as HTMLInputElement).value;
        quickNodeLimit = 10;
        renderQuickSidebarList();
    });

    // Return to OmniBench Launcher Hub & quick language toggle (now unified in top-right bar)
    document.getElementById("btn-open-launcher")?.addEventListener("click", () => {
        void WindowService.FocusLauncher();
    });

    document.getElementById("btn-quick-lang")?.addEventListener("click", async () => {
        const cur = getLangSetting();
        const next = cur === "zh" ? "en" : "zh";
        setLangSetting(next);
        applyLanguageToDOM();
        const sel = document.getElementById("setting-language") as HTMLSelectElement | null;
        if (sel) sel.value = next;
        renderAllTargetSurfaces();
        await SettingsService.SetLanguage(next).catch(() => {});
        showToast(next === "zh" ? "已切换为中文" : "Switched to English");
    });

    // Custom right-click menu actions for sidebar quick nodes
    document.addEventListener("click", (e) => {
        if (!(e.target as HTMLElement).closest("#node-ctx-menu")) {
            hideNodeContextMenu();
        }
    });
    byId("node-ctx-disconnect").addEventListener("click", () => {
        const tg = ctxMenuTarget;
        hideNodeContextMenu();
        if (tg) void disconnectTarget(tg);
    });
    byId("node-ctx-edit").addEventListener("click", () => {
        const tg = ctxMenuTarget;
        hideNodeContextMenu();
        if (tg && !tg.isLocal) openEditTargetModal(tg);
    });
    byId("node-ctx-pin").addEventListener("click", () => {
        const tg = ctxMenuTarget;
        hideNodeContextMenu();
        if (tg && !tg.isLocal) void togglePinTarget(tg.id);
    });
    byId("node-ctx-ping").addEventListener("click", async () => {
        const tg = ctxMenuTarget;
        hideNodeContextMenu();
        if (!tg) return;
        showToast(`正在测试「${displayTargetName(tg)}」连通性…`);
        try {
            const res = await TargetService.Ping(tg.id);
            state.pingByTarget.set(tg.id, res);
            if (res.reachable) {
                recordRecentTarget(tg.id);
                showToast(`「${displayTargetName(tg)}」在线 (${res.latencyMs}ms · Docker ${res.version || "OK"})`, "success");
            } else {
                showToast(`「${displayTargetName(tg)}」连接失败：${res.error || "不可达"}`, "error");
            }
            renderAllTargetSurfaces();
        } catch (err) {
            showToast(describeError(err), "error");
        }
    });
    byId("node-ctx-delete").addEventListener("click", () => {
        const tg = ctxMenuTarget;
        hideNodeContextMenu();
        if (!tg || tg.isLocal) return;
        openConfirm(
            t("confirm.removeTargetTitle"),
            tFmt("confirm.removeTargetBody", { name: displayTargetName(tg) }),
            async () => {
                try {
                    await TargetService.Delete(tg.id);
                    state.pingByTarget.delete(tg.id);
                    state.targetCache.delete(tg.id);
                    const wasActive = state.activeTargetId === tg.id;
                    await loadTargets();
                    if (wasActive) await selectTargetInstant("local");
                    showToast(`节点「${displayTargetName(tg)}」已移除`, "success");
                } catch (err) {
                    showToast(describeError(err), "error");
                }
            },
        );
    });

    // Top Server Switcher popover wiring + Ctrl+K global shortcut
    byId("switcher-trigger").addEventListener("click", (e) => {
        e.stopPropagation();
        const pop = byId("switcher-popover");
        if (pop.classList.contains("hidden")) openSwitcherPopover();
        else closeSwitcherPopover();
    });
    byId("switcher-popover").addEventListener("click", (e) => e.stopPropagation());
    document.addEventListener("click", () => closeSwitcherPopover());

    byId<HTMLInputElement>("switcher-search").addEventListener("input", (e) => {
        switcherSearch = (e.target as HTMLInputElement).value;
        renderSwitcherPopoverList();
    });
    byId<HTMLInputElement>("switcher-search").addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
            closeSwitcherPopover();
        }
    });

    byId("switcher-btn-manage").addEventListener("click", () => {
        closeSwitcherPopover();
        onViewSwitched?.("nodes");
    });
    byId("switcher-btn-add").addEventListener("click", () => {
        closeSwitcherPopover();
        openAddTargetModal();
    });

    document.addEventListener("keydown", (e) => {
        if ((e.ctrlKey || e.metaKey) && (e.key === "k" || e.key === "K")) {
            e.preventDefault();
            if (state.activeView !== "containers" && state.activeView !== "images") {
                onViewSwitched?.("containers");
            }
            openSwitcherPopover();
        }
    });

    // Nodes manager view controls
    byId("btn-add-target-quick").addEventListener("click", () => openAddTargetModal());
    byId("btn-nodes-add").addEventListener("click", () => openAddTargetModal());
    byId("btn-ping-all").addEventListener("click", () => void pingAllTargetsConcurrently());

    const nodeSearch = byId<HTMLInputElement>("node-search");
    nodeSearch.addEventListener("input", () => {
        state.nodeSearch = nodeSearch.value;
        renderNodesManagerGrid();
    });
    for (const btn of Array.from(document.querySelectorAll<HTMLButtonElement>("[data-nproto]"))) {
        btn.addEventListener("click", () => {
            state.nodeProtoFilter = (btn.dataset.nproto as "all" | "ssh" | "tcp") || "all";
            for (const b of Array.from(document.querySelectorAll<HTMLButtonElement>("[data-nproto]"))) {
                b.classList.toggle("active", b === btn);
            }
            renderNodesManagerGrid();
        });
    }

    // Target Modal controls
    byId("btn-cancel-target").addEventListener("click", closeTargetModal);
    byId("f-conn").addEventListener("change", toggleConnAndAuthFields);
    byId("f-auth").addEventListener("change", toggleConnAndAuthFields);
    byId("btn-toggle-secret").addEventListener("click", () => {
        const inp = byId<HTMLInputElement>("f-password");
        inp.type = inp.type === "password" ? "text" : "password";
    });
    byId("btn-pick-keypath").addEventListener("click", async () => {
        try {
            const picked = await SettingsService.PickFile("选择 SSH 私钥文件", "");
            if (picked) byId<HTMLInputElement>("f-keypath").value = picked;
        } catch (err) {
            showToast(describeError(err), "error");
        }
    });

    byId("btn-test-connection").addEventListener("click", async () => {
        const btn = byId<HTMLButtonElement>("btn-test-connection");
        const errBox = byId("target-form-error");
        errBox.classList.add("hidden");
        btn.disabled = true;
        btn.textContent = "测试中…";
        try {
            const ver = await TargetService.TestConnection(buildTargetFromForm());
            showToast(`连接成功 · Docker ${ver}`, "success");
        } catch (err) {
            errBox.textContent = describeError(err);
            errBox.classList.remove("hidden");
        } finally {
            btn.disabled = false;
            btn.textContent = "测试连接";
        }
    });

    byId<HTMLFormElement>("target-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        const errBox = byId("target-form-error");
        errBox.classList.add("hidden");
        try {
            const saved = await TargetService.Save(buildTargetFromForm());
            closeTargetModal();
            await loadTargets();
            await selectTargetInstant(saved.id);
            showToast(`节点「${saved.name}」已保存`, "success");
        } catch (err) {
            errBox.textContent = describeError(err);
            errBox.classList.remove("hidden");
        }
    });

    const handleExport = async () => {
        try {
            const path = await TargetService.ExportToFile();
            if (path) showToast(`已导出配置至 ${path}`, "success");
        } catch (err) {
            showToast(describeError(err), "error");
        }
    };
    const handleImport = async () => {
        try {
            const count = await TargetService.ImportFromFile();
            if (count > 0) {
                await loadTargets();
                showToast(`成功导入 ${count} 台服务器节点`, "success");
            }
        } catch (err) {
            showToast(describeError(err), "error");
        }
    };
    byId("btn-nodes-export").addEventListener("click", handleExport);
    byId("btn-nodes-import").addEventListener("click", handleImport);
}

// ============================================================================
// Images & Storage Governance View: Disk Usage, Prune, Stream Pull & Node Sync
// ============================================================================

import { BuildService, DockerService } from "../../bindings/omnibench/services";
import type { RemoteImage } from "../../bindings/omnibench/internal/dockerapi/models";
import { CreateContainerRequest } from "../../bindings/omnibench/services/models";
import {
    displayTargetName,
    getActiveTarget,
    saveTargetSnapshot,
    sortedTargets,
    state,
} from "../state";
import { t, tFmt } from "../i18n";
import { byId, describeError, escapeAttr, escapeHtml } from "../utils";
import { openConfirm, showToast } from "../ui/toast-confirm";
import { openImageTransfer, openStreamPull } from "../ui/workbench";
import { updateNavBadges } from "./sidebar";

let runImageName = "";
let transferImageRef = "";
let onAfterContainerRun: (() => Promise<void>) | null = null;

export function setImagesCallbacks(cb: { onContainerStarted: () => Promise<void> }) {
    onAfterContainerRun = cb.onContainerStarted;
}

let imageReqSeq = 0;
let imageUsageSort: "none" | "unused-first" | "running-first" = "none";
const selectedImageRefs = new Set<string>();
let selectedImageTargetId = "";

function imageRemoveRef(img: { ID: string; Repository: string; Tag: string }): string {
    const isDangling = !img.Repository || img.Repository === "<none>" || !img.Tag || img.Tag === "<none>";
    return !isDangling ? `${img.Repository}:${img.Tag}` : img.ID.replace("sha256:", "").slice(0, 12);
}

function getFilteredImages() {
    const q = state.imageSearch.trim().toLowerCase();
    return q
        ? state.images.filter(
              (i) =>
                  i.Repository.toLowerCase().includes(q) ||
                  i.Tag.toLowerCase().includes(q) ||
                  `${i.Repository}:${i.Tag}`.toLowerCase().includes(q),
          )
        : [...state.images];
}

function syncImageBatchUI(visible: Array<{ ID: string; Repository: string; Tag: string }>) {
    const bar = byId("images-batch-bar");
    const countEl = byId("images-batch-count");
    const delBtn = byId<HTMLButtonElement>("btn-batch-remove-images");
    const allChk = byId<HTMLInputElement>("chk-images-all");

    const count = selectedImageRefs.size;
    bar.classList.toggle("hidden", count === 0);
    countEl.textContent = `已选 ${count} 个`;
    delBtn.textContent = `🗑 批量删除 (${count})`;

    const visibleSelected = visible.filter((img) => selectedImageRefs.has(imageRemoveRef(img))).length;
    allChk.checked = visible.length > 0 && visibleSelected === visible.length;
    allChk.indeterminate = visibleSelected > 0 && visibleSelected < visible.length;
}

interface ImageUsageInfo {
    status: "running" | "stopped" | "unused";
    count: number;
    names: string[];
}

function getImageUsage(img: { ID: string; Repository: string; Tag: string }): ImageUsageInfo {
    const shortId = (img.ID || "").replace(/^sha256:/, "").slice(0, 12).toLowerCase();
    const isDangling = !img.Repository || img.Repository === "<none>" || !img.Tag || img.Tag === "<none>";
    const fullRef = !isDangling ? `${img.Repository}:${img.Tag}`.toLowerCase() : "";
    const bareRepo = !isDangling && img.Tag === "latest" ? img.Repository.toLowerCase() : "";

    const runningNames: string[] = [];
    const stoppedNames: string[] = [];

    for (const c of state.containers) {
        const cImg = (c.Image || "").toLowerCase();
        const cImgId = cImg.replace(/^sha256:/, "");
        const matched =
            (fullRef && cImg === fullRef) ||
            (bareRepo && cImg === bareRepo) ||
            (shortId && (cImgId.startsWith(shortId) || cImg === shortId));
        if (!matched) continue;
        if ((c.State || "").toLowerCase() === "running") {
            runningNames.push(c.Names);
        } else {
            stoppedNames.push(c.Names);
        }
    }

    if (runningNames.length > 0) {
        return { status: "running", count: runningNames.length, names: runningNames };
    }
    if (stoppedNames.length > 0) {
        return { status: "stopped", count: stoppedNames.length, names: stoppedNames };
    }
    return { status: "unused", count: 0, names: [] };
}

export async function refreshImages(opts: { silent?: boolean; usedCache?: boolean } = {}) {
    const mySeq = ++imageReqSeq;
    const targetSnapshot = state.activeTargetId;
    byId("images-error").classList.add("hidden");

    if (opts.usedCache) {
        byId("images-sync-status").textContent = t("status.cached");
    } else if (!opts.silent) {
        byId("images-sync-status").textContent = t("status.refreshing");
    }

    try {
        const [imgs, df] = await Promise.all([
            DockerService.ListImages(targetSnapshot),
            DockerService.GetDiskUsage(targetSnapshot).catch(() => []),
        ]);
        if (mySeq !== imageReqSeq || targetSnapshot !== state.activeTargetId) return;

        state.images = imgs;
        state.diskUsage = df;
        saveTargetSnapshot(targetSnapshot);
        byId("images-error").classList.add("hidden");
        byId("images-sync-status").textContent = `${imgs.length} images`;

        renderDiskUsageStrip();
        renderImages();
        updateNavBadges();
    } catch (err) {
        if (mySeq !== imageReqSeq || targetSnapshot !== state.activeTargetId) return;
        const msg = describeError(err);
        if (msg.includes("context canceled")) return;
        const banner = byId("images-error");
        banner.textContent = msg;
        banner.classList.remove("hidden");
        if (!opts.usedCache) {
            state.images = [];
            renderImages();
        }
        updateNavBadges();
    }
}

export function renderImagesAndStorage() {
    renderDiskUsageStrip();
    renderImages();
}

function renderDiskUsageStrip() {
    const findRow = (kind: string) =>
        state.diskUsage.find((r) => r.type.toLowerCase().includes(kind.toLowerCase()));

    const imgRow = findRow("image");
    const cRow = findRow("container");
    const volRow = findRow("volume");
    const cacheRow = findRow("cache");

    byId("df-images-val").textContent = imgRow?.size || "—";
    byId("df-images-sub").textContent = imgRow ? `可回收 ${imgRow.reclaimable}` : "Images";

    byId("df-containers-val").textContent = cRow?.size || "—";
    byId("df-containers-sub").textContent = cRow ? `活跃 ${cRow.active} / ${cRow.totalCount}` : "Containers";

    byId("df-volumes-val").textContent = volRow?.size || "—";
    byId("df-volumes-sub").textContent = volRow ? `共 ${volRow.totalCount} 个卷` : "Local Volumes";

    byId("df-cache-val").textContent = cacheRow?.size || "—";
    byId("df-cache-sub").textContent = cacheRow ? `可回收 ${cacheRow.reclaimable}` : "Build Cache";
}

export function renderImages() {
    // Reset selection on target switch and prune deleted refs
    if (selectedImageTargetId !== state.activeTargetId) {
        selectedImageRefs.clear();
        selectedImageTargetId = state.activeTargetId;
    } else {
        const existing = new Set(state.images.map(imageRemoveRef));
        for (const ref of Array.from(selectedImageRefs)) {
            if (!existing.has(ref)) selectedImageRefs.delete(ref);
        }
    }

    const tbody = byId("image-rows");
    const emptyBox = byId("images-empty");
    const tableCard = byId("images-table-card");

    if (state.images.length === 0) {
        tbody.innerHTML = "";
        tableCard.classList.add("hidden");
        emptyBox.classList.remove("hidden");
        syncImageBatchUI([]);
        return;
    }

    emptyBox.classList.add("hidden");
    tableCard.classList.remove("hidden");
    tbody.innerHTML = "";

    const visible = getFilteredImages();

    const usageMap = new Map<string, ImageUsageInfo>();
    for (const img of visible) {
        usageMap.set(`${img.ID}|${img.Repository}|${img.Tag}`, getImageUsage(img));
    }

    if (imageUsageSort !== "none") {
        const rank = (u: ImageUsageInfo) => {
            if (imageUsageSort === "unused-first") {
                return u.status === "unused" ? 0 : u.status === "stopped" ? 1 : 2;
            }
            return u.status === "running" ? 0 : u.status === "stopped" ? 1 : 2;
        };
        visible.sort((a, b) => {
            const ua = usageMap.get(`${a.ID}|${a.Repository}|${a.Tag}`)!;
            const ub = usageMap.get(`${b.ID}|${b.Repository}|${b.Tag}`)!;
            const diff = rank(ua) - rank(ub);
            if (diff !== 0) return diff;
            return (b.createdUnix || 0) - (a.createdUnix || 0);
        });
    }

    byId("images-no-match").classList.toggle("hidden", visible.length > 0);
    syncImageBatchUI(visible);

    for (const img of visible) {
        const tr = document.createElement("tr");
        const isDangling = !img.Repository || img.Repository === "<none>" || !img.Tag || img.Tag === "<none>";
        const fullRef = imageRemoveRef(img);
        const usage = usageMap.get(`${img.ID}|${img.Repository}|${img.Tag}`)!;
        const isSel = selectedImageRefs.has(fullRef);
        if (isSel) tr.classList.add("row-selected");

        const tdChk = document.createElement("td");
        tdChk.className = "chk-cell";
        const chk = document.createElement("input");
        chk.type = "checkbox";
        chk.className = "row-chk";
        chk.checked = isSel;
        chk.addEventListener("change", () => {
            if (chk.checked) selectedImageRefs.add(fullRef);
            else selectedImageRefs.delete(fullRef);
            tr.classList.toggle("row-selected", chk.checked);
            syncImageBatchUI(visible);
        });
        tdChk.appendChild(chk);

        const tdRepo = document.createElement("td");
        tdRepo.className = "mono";
        tdRepo.textContent = img.Repository || "<none>";

        const tdTag = document.createElement("td");
        tdTag.innerHTML = `<span class="pill ${isDangling ? "pill-amber" : "pill-accent"}">${escapeHtml(img.Tag || "<none>")}</span>`;

        const tdId = document.createElement("td");
        tdId.className = "mono status-meta";
        tdId.textContent = img.ID ? img.ID.replace("sha256:", "").slice(0, 12) : "—";

        const tdTime = document.createElement("td");
        tdTime.className = "status-meta";
        tdTime.textContent = img.CreatedAt ? img.CreatedAt.replace(/\s+[A-Z]{2,4}$/, "") : "—";

        const tdSize = document.createElement("td");
        tdSize.className = "mono status-meta";
        tdSize.textContent = img.Size || "—";

        const tdUsage = document.createElement("td");
        if (usage.status === "running") {
            tdUsage.title = `正在运行该镜像的容器: ${usage.names.join(", ")}`;
            tdUsage.innerHTML = `<span class="state-chip running"><span class="state-dot"></span>运行中 (${usage.count})</span>`;
        } else if (usage.status === "stopped") {
            tdUsage.title = `已停止但引用该镜像的容器: ${usage.names.join(", ")}`;
            tdUsage.innerHTML = `<span class="state-chip stopped"><span class="state-dot"></span>已停止 (${usage.count})</span>`;
        } else {
            tdUsage.title = "当前没有容器使用此镜像，可安全清理";
            tdUsage.innerHTML = `<span class="pill" style="opacity:0.72;">未使用</span>`;
        }

        const tdAct = document.createElement("td");
        const bar = document.createElement("div");
        bar.className = "action-bar";

        if (!isDangling) {
            // Run as container
            const runBtn = document.createElement("button");
            runBtn.type = "button";
            runBtn.className = "icon-btn icon-btn-sm accent";
            runBtn.title = t("act.run");
            runBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 3 19 12 5 21 5 3"/></svg>`;
            runBtn.addEventListener("click", () => openRunImageModal(fullRef));
            bar.appendChild(runBtn);

            // Registry-free transfer to another server
            const xferBtn = document.createElement("button");
            xferBtn.type = "button";
            xferBtn.className = "icon-btn icon-btn-sm accent";
            xferBtn.title = t("act.transfer");
            xferBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg>`;
            xferBtn.addEventListener("click", () => openTransferModal(fullRef));
            bar.appendChild(xferBtn);
        }

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "icon-btn icon-btn-sm danger";
        delBtn.title = t("act.remove");
        delBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>`;
        delBtn.addEventListener("click", () => {
            openConfirm(
                t("confirm.removeImageTitle"),
                tFmt("confirm.removeImageBody", { name: fullRef }),
                async () => {
                    try {
                        await DockerService.RemoveImage(state.activeTargetId, img.ID);
                        showToast(`已删除 ${fullRef}`, "success");
                        await refreshImages({ silent: true });
                    } catch (err) {
                        showToast(describeError(err), "error");
                    }
                },
            );
        });
        bar.appendChild(delBtn);

        tdAct.appendChild(bar);
        tr.append(tdChk, tdRepo, tdTag, tdId, tdTime, tdSize, tdUsage, tdAct);
        tbody.appendChild(tr);
    }
}

// ============================================================================
// Run Image as Container Modal
// ============================================================================

function suggestContainerName(image: string): string {
    const repo = image.split(":")[0].split("/").pop() || "app";
    const base = repo.replace(/[^a-zA-Z0-9_.-]/g, "-");
    let name = base;
    let n = 1;
    while (state.containers.some((c) => c.Names === name)) {
        name = `${base}-${n++}`;
    }
    return name;
}

export function openRunImageModal(image: string) {
    runImageName = image;
    byId<HTMLInputElement>("ri-image").value = image;
    byId<HTMLInputElement>("ri-name").value = suggestContainerName(image);
    byId<HTMLInputElement>("ri-ports").value = "";
    byId<HTMLInputElement>("ri-mounts").value = "";
    byId<HTMLSelectElement>("ri-restart").value = "unless-stopped";
    byId<HTMLTextAreaElement>("ri-env").value = "";
    byId("run-image-error").classList.add("hidden");
    byId("run-image-target").textContent = `部署目标: ${displayTargetName(getActiveTarget())}`;
    byId("run-image-modal").classList.remove("hidden");
    byId<HTMLInputElement>("ri-name").focus();
}

export function closeRunImageModal() {
    byId("run-image-modal").classList.add("hidden");
}

// ============================================================================
// Cross-Server Registry-Free Image Transfer Modal
// ============================================================================

function openTransferModal(imageRef: string) {
    const others = sortedTargets(state.targets).filter((x) => x.id !== state.activeTargetId);
    if (others.length === 0) {
        showToast("请先在左侧添加至少一台远程服务器节点，再使用跨机直传", "neutral");
        return;
    }
    transferImageRef = imageRef;
    byId("xfer-image-name").textContent = imageRef;
    byId("xfer-source-name").textContent = displayTargetName(getActiveTarget());

    const sel = byId<HTMLSelectElement>("xfer-dest-select");
    sel.innerHTML = "";
    for (const tg of others) {
        const opt = document.createElement("option");
        opt.value = tg.id;
        opt.textContent = `${displayTargetName(tg)} (${tg.connMethod === "tcp" ? "TCP" : "SSH"} · ${tg.host})`;
        sel.appendChild(opt);
    }
    byId("transfer-modal").classList.remove("hidden");
}

export function closeTransferModal() {
    byId("transfer-modal").classList.add("hidden");
}

// ============================================================================
// Remote Docker Hub Search & Quick Pull Modals
// ============================================================================

export function closeImageSearchModal() {
    byId("image-search-modal").classList.add("hidden");
}

export function closeQuickPullModal() {
    byId("quick-pull-modal").classList.add("hidden");
}

function renderRemoteResults(results: RemoteImage[], q: string) {
    const host = byId("remote-search-results");
    host.innerHTML = "";
    if (results.length === 0) {
        host.innerHTML = `<div class="empty-box">未找到与「${escapeHtml(q)}」匹配的镜像</div>`;
        return;
    }
    for (const r of results) {
        const row = document.createElement("div");
        row.className = "remote-item";
        const image = r.name.includes(":") ? r.name : `${r.name}:latest`;
        const stars = r.stars >= 1000 ? `★ ${(r.stars / 1000).toFixed(1)}k` : `★ ${r.stars}`;

        row.innerHTML = `
            <div style="min-width:0;flex:1;">
                <div style="display:flex;align-items:center;gap:6px;">
                    ${r.official ? `<span class="pill pill-accent">官方</span>` : ""}
                    <strong class="mono" style="font-size:12.5px;">${escapeHtml(r.name)}</strong>
                    <span class="status-meta">${escapeHtml(stars)}</span>
                </div>
                <div style="font-size:11.5px;color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:2px;" title="${escapeAttr(r.description)}">
                    ${escapeHtml(r.description || "无描述")}
                </div>
            </div>
        `;

        const pullBtn = document.createElement("button");
        pullBtn.type = "button";
        pullBtn.className = "btn btn-primary btn-xs";
        pullBtn.textContent = "流式拉取";
        pullBtn.addEventListener("click", () => {
            closeImageSearchModal();
            void openStreamPull(state.activeTargetId, image, () => {
                showToast(`镜像 ${image} 拉取完成`, "success");
                void refreshImages({ silent: true });
            });
        });

        row.appendChild(pullBtn);
        host.appendChild(row);
    }
}

export function initImagesView() {
    byId("btn-refresh-images").addEventListener("click", () => void refreshImages());

    // Multi-select all / select unused / clear / batch remove images
    byId<HTMLInputElement>("chk-images-all").addEventListener("change", (e) => {
        const checked = (e.target as HTMLInputElement).checked;
        for (const img of getFilteredImages()) {
            const ref = imageRemoveRef(img);
            if (checked) selectedImageRefs.add(ref);
            else selectedImageRefs.delete(ref);
        }
        renderImages();
    });
    byId("btn-select-unused-images").addEventListener("click", () => {
        const visible = getFilteredImages();
        let added = 0;
        for (const img of visible) {
            if (getImageUsage(img).status === "unused") {
                selectedImageRefs.add(imageRemoveRef(img));
                added++;
            }
        }
        renderImages();
        if (added === 0) {
            showToast("当前列表中没有「未使用」的镜像");
        } else {
            showToast(`已选中 ${added} 个未使用的镜像`, "success");
        }
    });
    byId("btn-clear-iselect").addEventListener("click", () => {
        selectedImageRefs.clear();
        renderImages();
    });
    byId("btn-batch-remove-images").addEventListener("click", () => {
        const refs = Array.from(selectedImageRefs);
        if (refs.length === 0) return;
        const runningRefs = state.images.filter(
            (img) => selectedImageRefs.has(imageRemoveRef(img)) && getImageUsage(img).status === "running",
        );
        const warn =
            runningRefs.length > 0
                ? `\n注意：其中有 ${runningRefs.length} 个镜像正被运行中的容器使用，强制删除可能会失败或仅移除标签。`
                : "";

        openConfirm(
            `批量删除 ${refs.length} 个镜像`,
            `确定要删除已选中的 ${refs.length} 个镜像吗？${warn}`,
            async () => {
                const btn = byId<HTMLButtonElement>("btn-batch-remove-images");
                btn.disabled = true;
                let ok = 0;
                const errs: string[] = [];
                for (let i = 0; i < refs.length; i++) {
                    btn.textContent = `删除中 (${i + 1}/${refs.length})…`;
                    try {
                        await DockerService.RemoveImage(state.activeTargetId, refs[i]);
                        selectedImageRefs.delete(refs[i]);
                        ok++;
                    } catch (err) {
                        errs.push(`${refs[i]}: ${describeError(err)}`);
                    }
                }
                btn.disabled = false;
                await refreshImages();
                if (errs.length === 0) {
                    showToast(`已成功删除 ${ok} 个镜像`, "success");
                } else {
                    showToast(`已删除 ${ok} 个，失败 ${errs.length} 个：\n${errs.slice(0, 3).join("\n")}`, "error");
                }
            },
        );
    });

    const thUsage = byId("th-image-usage");
    const sortUsageIcon = byId("sort-icon-iusage");
    thUsage.addEventListener("click", () => {
        if (imageUsageSort === "none") {
            imageUsageSort = "unused-first";
            sortUsageIcon.textContent = "↑ 未使用";
            thUsage.classList.add("is-sorted");
        } else if (imageUsageSort === "unused-first") {
            imageUsageSort = "running-first";
            sortUsageIcon.textContent = "↓ 运行中";
            thUsage.classList.add("is-sorted");
        } else {
            imageUsageSort = "none";
            sortUsageIcon.textContent = "⇅";
            thUsage.classList.remove("is-sorted");
        }
        renderImages();
    });

    // Local image search
    const inp = byId<HTMLInputElement>("image-search");
    const clr = byId("btn-clear-isearch");
    inp.addEventListener("input", () => {
        state.imageSearch = inp.value;
        clr.classList.toggle("hidden", state.imageSearch === "");
        renderImages();
    });
    clr.addEventListener("click", () => {
        inp.value = "";
        state.imageSearch = "";
        clr.classList.add("hidden");
        renderImages();
    });

    // Prune Dangling Images + Build Cache
    byId("btn-prune-images").addEventListener("click", () => {
        openConfirm(t("confirm.pruneTitle"), t("confirm.pruneBody"), async () => {
            const btn = byId<HTMLButtonElement>("btn-prune-images");
            btn.disabled = true;
            try {
                const summary = await DockerService.PruneImages(state.activeTargetId, true);
                const reclaimedMatch = summary.match(/Total reclaimed space:\s*([^\n\r]+)/i);
                showToast(
                    reclaimedMatch ? `清理完成，释放空间 ${reclaimedMatch[1]}` : "悬空镜像与构建缓存已清理",
                    "success",
                );
                await refreshImages();
            } catch (err) {
                showToast(describeError(err), "error");
            } finally {
                btn.disabled = false;
            }
        });
    });

    // Quick Pull custom image tag
    byId("btn-open-quick-pull").addEventListener("click", () => {
        byId<HTMLInputElement>("qp-image").value = "";
        byId("quick-pull-modal").classList.remove("hidden");
        byId<HTMLInputElement>("qp-image").focus();
    });
    byId("btn-cancel-quick-pull").addEventListener("click", closeQuickPullModal);
    byId("btn-confirm-quick-pull").addEventListener("click", () => {
        const img = byId<HTMLInputElement>("qp-image").value.trim();
        if (!img) return;
        closeQuickPullModal();
        void openStreamPull(state.activeTargetId, img, () => {
            showToast(`镜像 ${img} 拉取完成`, "success");
            void refreshImages({ silent: true });
        });
    });

    // Hub Search modal
    byId("btn-open-hub-search").addEventListener("click", () => {
        byId("image-search-modal").classList.remove("hidden");
        byId<HTMLInputElement>("remote-search-input").focus();
    });
    byId("btn-close-hub-search").addEventListener("click", closeImageSearchModal);

    const doSearch = async () => {
        const q = byId<HTMLInputElement>("remote-search-input").value.trim();
        if (!q) return;
        const btn = byId<HTMLButtonElement>("btn-remote-search");
        const host = byId("remote-search-results");
        btn.disabled = true;
        btn.textContent = "搜索中…";
        host.innerHTML = `<div class="empty-box">正在检索 Docker Hub…</div>`;
        try {
            const res = await DockerService.SearchImages(state.activeTargetId, q);
            renderRemoteResults(res, q);
        } catch (err) {
            host.innerHTML = `<div class="error-banner" style="margin:0;">${escapeHtml(describeError(err))}</div>`;
        } finally {
            btn.disabled = false;
            btn.textContent = "搜索";
        }
    };
    byId("btn-remote-search").addEventListener("click", () => void doSearch());
    byId<HTMLInputElement>("remote-search-input").addEventListener("keydown", (e) => {
        if (e.key === "Enter") void doSearch();
    });

    // Run Image as Container submit
    byId("btn-cancel-run-image").addEventListener("click", closeRunImageModal);
    byId("btn-confirm-run-image").addEventListener("click", async () => {
        const name = byId<HTMLInputElement>("ri-name").value.trim();
        const errBox = byId("run-image-error");
        if (!name) {
            errBox.textContent = "请输入容器名称";
            errBox.classList.remove("hidden");
            return;
        }
        errBox.classList.add("hidden");
        const btn = byId<HTMLButtonElement>("btn-confirm-run-image");
        btn.disabled = true;
        try {
            await BuildService.CreateContainer(
                new CreateContainerRequest({
                    targetId: state.activeTargetId,
                    image: runImageName,
                    name,
                    ports: byId<HTMLInputElement>("ri-ports")
                        .value.split(",")
                        .map((s) => s.trim())
                        .filter(Boolean),
                    mounts: byId<HTMLInputElement>("ri-mounts")
                        .value.split(",")
                        .map((s) => s.trim())
                        .filter(Boolean),
                    restartPolicy: byId<HTMLSelectElement>("ri-restart").value,
                    env: byId<HTMLTextAreaElement>("ri-env")
                        .value.split("\n")
                        .map((s) => s.trim())
                        .filter(Boolean),
                }),
            );
            showToast(`容器「${name}」已启动`, "success");
            closeRunImageModal();
            await onAfterContainerRun?.();
        } catch (err) {
            errBox.textContent = describeError(err);
            errBox.classList.remove("hidden");
        } finally {
            btn.disabled = false;
        }
    });

    // Transfer Image submit
    byId("btn-cancel-transfer").addEventListener("click", closeTransferModal);
    byId("btn-confirm-transfer").addEventListener("click", () => {
        const dstId = byId<HTMLSelectElement>("xfer-dest-select").value;
        if (!dstId || !transferImageRef) return;
        closeTransferModal();
        void openImageTransfer(state.activeTargetId, dstId, transferImageRef, () => {
            showToast(`镜像 ${transferImageRef} 跨机直传完成`, "success");
        });
    });
}

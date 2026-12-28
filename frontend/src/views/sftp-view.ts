// ============================================================================
// SFTP Remote File Manager: browse/upload/download/edit over pooled SSH
// ============================================================================

import { SftpService, SettingsService } from "../../bindings/omnibench/services";
import type { FileEntry } from "../../bindings/omnibench/internal/sftpclient/models";
import { getActiveTarget, state } from "../state";
import { byId, describeError, escapeAttr, escapeHtml } from "../utils";
import { openConfirm, showToast } from "../ui/toast-confirm";

let sftpDir = "";
let sftpTargetId = "";
let sftpEntries: FileEntry[] = [];
let sftpEditingPath: string | null = null;
let sftpSaving = false;
let sftpUploading = false;

function basename(p: string): string {
    const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
    return i >= 0 ? p.slice(i + 1) : p;
}

function fmtSize(n: number): string {
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
    return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function renderBreadcrumb() {
    const host = byId("sftp-breadcrumb");
    const tg = getActiveTarget();
    const name = tg ? (tg.isLocal ? "本机" : tg.name) : "";
    if (!sftpDir || sftpDir === "/") {
        host.innerHTML = `<span class="sftp-crumb root">${escapeHtml(name)} /</span>`;
        return;
    }
    const parts = sftpDir.split("/").filter(Boolean);
    let html = `<span class="sftp-crumb root" data-path="/">${escapeHtml(name)} /</span>`;
    let acc = "";
    for (const p of parts) {
        acc += "/" + p;
        html += `<span class="sftp-crumb" data-path="${escapeAttr(acc)}">${escapeHtml(p)}</span>`;
    }
    host.innerHTML = html;
    for (const el of Array.from(host.querySelectorAll<HTMLElement>(".sftp-crumb"))) {
        el.addEventListener("click", () => void navigate(el.dataset.path || "/"));
    }
}

function renderRows() {
    const tbody = byId("sftp-rows");
    const empty = byId("sftp-empty");
    const card = byId("sftp-table-card");
    tbody.innerHTML = "";

    if (sftpEntries.length === 0) {
        card.classList.add("hidden");
        empty.classList.remove("hidden");
        return;
    }
    empty.classList.add("hidden");
    card.classList.remove("hidden");

    for (const e of sftpEntries) {
        const tr = document.createElement("tr");
        const typeLabel = e.isDir ? "📁 目录" : e.link ? `🔗 链接` : "📄 文件";
        tr.innerHTML = `
            <td>
                <div style="display:flex;align-items:center;gap:8px;">
                    <span class="c-name" style="cursor:pointer;">${escapeHtml(e.name)}</span>
                    ${e.link ? `<span class="status-meta mono">${escapeHtml(e.link)}</span>` : ""}
                </div>
            </td>
            <td><span class="status-meta">${typeLabel}</span></td>
            <td><span class="status-meta mono">${e.isDir ? "—" : fmtSize(e.size)}</span></td>
            <td><span class="status-meta mono">${escapeHtml(e.modTime)}</span></td>
            <td class="action-bar" data-actions></td>
        `;
        // Row click: navigate into dirs
        const nameEl = tr.querySelector<HTMLElement>(".c-name")!;
        nameEl.addEventListener("click", () => {
            if (e.isDir) void navigate(e.path);
            else void openEditor(e.path);
        });

        const actions = tr.querySelector<HTMLElement>("[data-actions]")!;
        const mkBtn = (label: string, title: string, cls: string, fn: () => void) => {
            const b = document.createElement("button");
            b.type = "button";
            b.className = `icon-btn icon-btn-sm ${cls}`;
            b.textContent = label;
            b.title = title;
            b.addEventListener("click", (ev) => {
                ev.stopPropagation();
                fn();
            });
            actions.appendChild(b);
        };

        if (e.isDir) {
            mkBtn("📂", "进入目录", "accent", () => void navigate(e.path));
        } else {
            mkBtn("✏️", "在线编辑（≤2MB 文本）", "accent", () => void openEditor(e.path));
            mkBtn("⬇", "下载到本机", "", () => void downloadEntry(e));
        }
        mkBtn("🗑", "删除", "danger", () => confirmRemove(e));
        tbody.appendChild(tr);
    }
}

async function navigate(dir: string, announce = false) {
    const tg = getActiveTarget();
    if (!tg || tg.isLocal || tg.connMethod !== "ssh") {
        byId("sftp-nonssh-tip").classList.remove("hidden");
        byId("sftp-table-card").classList.add("hidden");
        byId("sftp-empty").classList.add("hidden");
        return;
    }
    byId("sftp-nonssh-tip").classList.add("hidden");
    clearError();
    sftpTargetId = tg.id;
    byId("sftp-sync-status").textContent = "加载中…";
    try {
        const entries = await SftpService.SftpList(tg.id, dir || "/");
        // Guard against target switch during the request
        if (state.activeTargetId !== sftpTargetId) return;
        sftpDir = dir || "/";
        sftpEntries = entries || [];
        renderBreadcrumb();
        renderRows();
        byId("sftp-sync-status").textContent = `共 ${sftpEntries.length} 项 · ${new Date().toLocaleTimeString()}`;
        if (announce) showToast("目录已刷新", "success");
    } catch (err) {
        byId("sftp-sync-status").textContent = "加载失败";
        const banner = byId("sftp-error");
        banner.textContent = describeError(err);
        banner.classList.remove("hidden");
    }
}

function clearError() {
    byId("sftp-error").classList.add("hidden");
}

async function downloadEntry(e: FileEntry) {
    try {
        const localPath = await SftpService.SftpDownload(sftpTargetId, e.path);
        showToast(`已下载到：${localPath}`, "success");
        await SettingsService.RevealInExplorer(localPath).catch(() => {});
    } catch (err) {
        showToast(`下载失败：${describeError(err)}`, "error");
    }
}

function confirmRemove(e: FileEntry) {
    openConfirm(
        e.isDir ? `删除远程目录 ${e.name}？` : `删除远程文件 ${e.name}？`,
        e.isDir
            ? `将递归删除远程目录 ${e.path} 及其全部内容，此操作不可撤销。`
            : `将删除远程文件 ${e.path}，此操作不可撤销。`,
        async () => {
            try {
                await SftpService.SftpRemove(sftpTargetId, e.path, e.isDir);
                showToast(`已删除 ${e.name}`, "success");
                await navigate(sftpDir);
            } catch (err) {
                showToast(`删除失败：${describeError(err)}`, "error");
            }
        },
    );
}

async function openEditor(remotePath: string) {
    try {
        const res = await SftpService.SftpRead(sftpTargetId, remotePath);
        sftpEditingPath = remotePath;
        const body = document.getElementById("sftp-edit-modal");
        byId("sftp-edit-title").textContent = remotePath;
        byId<HTMLTextAreaElement>("sftp-edit-content").value = res.content;
        body?.classList.remove("hidden");
    } catch (err) {
        showToast(describeError(err), "error");
    }
}

function closeEditor() {
    document.getElementById("sftp-edit-modal")?.classList.add("hidden");
    sftpEditingPath = null;
}

// closeSftpEditor is the exported Escape-handler hook used by main.ts.
export function closeSftpEditor(): void {
    if (sftpEditingPath !== null) closeEditor();
}

async function saveEditor() {
    if (!sftpEditingPath || sftpSaving) return;
    sftpSaving = true;
    const content = byId<HTMLTextAreaElement>("sftp-edit-content").value;
    try {
        await SftpService.SftpWrite(sftpTargetId, sftpEditingPath, content);
        showToast("已保存到远程服务器", "success");
        closeEditor();
    } catch (err) {
        showToast(`保存失败：${describeError(err)}`, "error");
    } finally {
        sftpSaving = false;
    }
}

async function uploadFile() {
    if (!sftpDir || sftpUploading) return;
    sftpUploading = true;
    try {
        const local = await SettingsService.PickFile("选择要上传的本机文件", "");
        if (!local) return;
        const name = basename(local);
        showToast(`正在上传 ${name}…`);
        await SftpService.SftpUpload(sftpTargetId, local, sftpDir.replace(/\/$/, "") + "/" + name);
        showToast("上传完成", "success");
        await navigate(sftpDir);
    } catch (err) {
        showToast(`上传失败：${describeError(err)}`, "error");
    } finally {
        sftpUploading = false;
    }
}

function mkdirRemote() {
    const name = window.prompt("输入新目录名称（可含子路径，如 logs/2026）:");
    if (!name || !name.trim()) return;
    const target = sftpDir.replace(/\/$/, "") + "/" + name.trim();
    void SftpService.SftpMkdirAll(sftpTargetId, target)
        .then(async () => {
            showToast(`已创建目录 ${name.trim()}`, "success");
            await navigate(sftpDir);
        })
        .catch((err) => showToast(`创建失败：${describeError(err)}`, "error"));
}

export function initSftpView() {
    byId("btn-sftp-refresh").addEventListener("click", () => void navigate(sftpDir || "/", true));
    byId("btn-sftp-upload").addEventListener("click", () => void uploadFile());
    byId("btn-sftp-mkdir").addEventListener("click", mkdirRemote);
    byId("btn-sftp-edit-save").addEventListener("click", () => void saveEditor());
    byId("btn-sftp-edit-cancel").addEventListener("click", closeEditor);
    byId("btn-sftp-edit-close").addEventListener("click", closeEditor);
    byId("sftp-edit-content").addEventListener("keydown", (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
            e.preventDefault();
            void saveEditor();
        }
    });
}

export async function refreshSftp() {
    clearError();
    // Reset path when switching targets
    if (sftpTargetId !== state.activeTargetId) {
        sftpDir = "/";
        sftpTargetId = state.activeTargetId;
    }
    await navigate(sftpDir || "/");
}

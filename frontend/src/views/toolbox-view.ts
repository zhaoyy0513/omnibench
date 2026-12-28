// ============================================================================
// Developer Toolbox: port killer, JSON format/minify/AI-repair, Base64 codec,
// timestamp converter, radix converter. Tabbed layout in a standalone window
// (opened from the Launcher); one tool per tab, single centered glass panel.
// ============================================================================

import { DevToolsService, PortService, TranslateService } from "../../bindings/omnibench/services";
import type { PortEntry, ProcessInfo } from "../../bindings/omnibench/services/models";
import { byId, describeError, escapeHtml } from "../utils";
import { openConfirm, showToast } from "../ui/toast-confirm";

let lastPortResults: Array<PortEntry & { proc?: ProcessInfo }> = [];

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

async function copyText(text: string, label = "已复制") {
    if (!text) return;
    try {
        await navigator.clipboard.writeText(text);
        showToast(label, "success");
    } catch {
        showToast("复制失败，请手动选择文本复制", "error");
    }
}

function showBanner(id: string, msg: string) {
    const banner = byId(id);
    banner.textContent = msg;
    banner.classList.remove("hidden");
}

function hideBanner(id: string) {
    byId(id).classList.add("hidden");
}

// ---------------------------------------------------------------------------
// Tab switching
// ---------------------------------------------------------------------------

function activateTab(name: string) {
    for (const btn of document.querySelectorAll<HTMLElement>(".tb-tab")) {
        btn.classList.toggle("active", btn.dataset.tbTab === name);
    }
    for (const panel of document.querySelectorAll<HTMLElement>(".tb-panel")) {
        panel.classList.toggle("active", panel.dataset.tbPanel === name);
    }
}

// ---------------------------------------------------------------------------
// Port inspector
// ---------------------------------------------------------------------------

let portSearching = false;

function formatMemoryInMB(raw?: string): string {
    const s = (raw || "").trim();
    if (!s || s === "—") return "—";
    const m = s.match(/^([\d,\s.]+)\s*([KMGTP]?B?)?$/i);
    if (!m) return s;
    const num = Number(m[1].replace(/[,\s]/g, ""));
    if (!Number.isFinite(num)) return s;
    const unit = (m[2] || "K").toUpperCase().replace(/B$/, "");
    let mb = num;
    if (unit === "" || unit === "B") mb = num / (1024 * 1024);
    else if (unit === "K") mb = num / 1024;
    else if (unit === "M") mb = num;
    else if (unit === "G") mb = num * 1024;
    else if (unit === "T") mb = num * 1024 * 1024;
    else return s;
    return `${mb >= 100 ? mb.toFixed(1) : mb.toFixed(2)} M`;
}

function renderPortRows(rows: Array<PortEntry & { proc?: ProcessInfo }>) {
    const tbody = byId("tb-port-rows");
    tbody.innerHTML = "";
    if (rows.length === 0) {
        tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;color:var(--text-faint);padding:14px;">未发现占用</td></tr>`;
        return;
    }
    for (const r of rows) {
        const rawMem = r.proc?.memory || "";
        const formattedMem = formatMemoryInMB(rawMem);
        const tr = document.createElement("tr");
        tr.innerHTML = `
            <td><span class="pill">${escapeHtml(r.protocol)}</span></td>
            <td class="mono status-meta">${escapeHtml(r.local)}</td>
            <td><span class="status-meta">${escapeHtml(r.state || "—")}</span></td>
            <td class="mono">${r.pid}</td>
            <td><span class="c-name">${escapeHtml(r.proc?.name || "")}</span></td>
            <td class="mono status-meta" title="${escapeHtml(rawMem || "未知")}">${escapeHtml(formattedMem)}</td>
            <td></td>
        `;
        const killBtn = document.createElement("button");
        killBtn.type = "button";
        killBtn.className = "btn btn-danger btn-xs";
        killBtn.textContent = "结束进程";
        killBtn.title = `强制结束进程 ${r.proc?.name || r.pid}（PID ${r.pid}）及其子进程`;
        killBtn.addEventListener("click", () => {
            openConfirm(
                `结束进程 ${r.proc?.name || r.pid} (PID ${r.pid})？`,
                `将使用 taskkill /F /T 强制结束该进程及其子进程，可能造成未保存数据丢失。`,
                async () => {
                    killBtn.disabled = true;
                    killBtn.innerHTML = `<span class="tb-port-spinner is-inline" aria-hidden="true"></span><span>结束中…</span>`;
                    try {
                        await PortService.KillProcessByID(r.pid);
                        showToast(`已结束进程 ${r.pid}`, "success");
                        await findPort(false);
                    } catch (err) {
                        killBtn.disabled = false;
                        killBtn.textContent = "结束进程";
                        showToast(describeError(err), "error");
                    }
                },
            );
        });
        tr.lastElementChild!.appendChild(killBtn);
        tbody.appendChild(tr);
    }
}

async function findPort(announce = true) {
    if (portSearching) {
        showToast("正在查询端口占用，请稍候…");
        return;
    }
    const raw = byId<HTMLInputElement>("tb-port-input").value.trim();
    const port = raw === "" ? 0 : Number(raw);
    if (raw !== "" && (!Number.isInteger(port) || port < 0 || port > 65535)) {
        showBanner("tb-port-error", "请输入 0-65535 的有效端口号");
        return;
    }
    hideBanner("tb-port-error");

    const findBtn = byId<HTMLButtonElement>("btn-tb-port-find");
    const progressEl = byId("tb-port-progress");
    const tbody = byId("tb-port-rows");
    const hadRows = lastPortResults.length > 0;

    portSearching = true;
    findBtn.disabled = true;
    findBtn.innerHTML = `<span class="tb-port-spinner is-inline" aria-hidden="true"></span><span>查询中…</span>`;
    progressEl.classList.remove("hidden");
    if (!hadRows) {
        tbody.innerHTML = `<tr><td colspan="7" class="tb-port-empty-loading"><span class="tb-port-spinner" aria-hidden="true"></span><span>正在扫描本机端口…</span></td></tr>`;
    }

    try {
        const res = await PortService.InspectPort(port);
        // Merge entries with proc info by pid
        const procByPid = new Map<number, ProcessInfo>();
        for (const p of res.procs || []) procByPid.set(p.pid, p);
        const rows: Array<PortEntry & { proc?: ProcessInfo }> = (res.entries || []).map((e) => ({
            ...e,
            proc: procByPid.get(e.pid),
        }));
        lastPortResults = rows;
        renderPortRows(rows);
        if (announce) showToast(`找到 ${rows.length} 条记录`, "success");
    } catch (err) {
        if (!hadRows) tbody.innerHTML = "";
        showBanner("tb-port-error", describeError(err));
    } finally {
        portSearching = false;
        findBtn.disabled = false;
        findBtn.textContent = "查找占用";
        progressEl.classList.add("hidden");
    }
}

// ---------------------------------------------------------------------------
// JSON format / minify / AI repair
// ---------------------------------------------------------------------------

async function formatJSON(minify: boolean) {
    hideBanner("tb-json-error");
    byId("btn-tb-json-ai-repair").classList.add("hidden");
    const raw = byId<HTMLTextAreaElement>("tb-json-input").value;
    // Empty editor: nothing to format — reset tree & search to a clean state.
    if (!raw.trim()) {
        rebuildJsonTree();
        return;
    }
    try {
        const out = minify ? await DevToolsService.MinifyJSON(raw) : await DevToolsService.FormatJSON(raw);
        byId<HTMLTextAreaElement>("tb-json-input").value = out;
        rebuildJsonTree();
        showToast(minify ? "已压缩成一行" : "已美化", "success");
    } catch (err) {
        showBanner("tb-json-error", `✖ ${describeError(err)}`);
        setJsonTreeInvalid();
        // Syntax error: offer the AI repair escape hatch.
        byId("btn-tb-json-ai-repair").classList.remove("hidden");
    }
}

async function repairJSONWithAI() {
    const raw = byId<HTMLTextAreaElement>("tb-json-input").value;
    if (!raw.trim()) return;
    const btn = byId<HTMLButtonElement>("btn-tb-json-ai-repair");
    const original = btn.textContent;
    btn.disabled = true;
    btn.textContent = "✨ AI 修复中…";
    try {
        const fixed = await TranslateService.RepairBrokenJSON(raw);
        byId<HTMLTextAreaElement>("tb-json-input").value = fixed;
        rebuildJsonTree();
        hideBanner("tb-json-error");
        btn.classList.add("hidden");
        showToast("AI 已修复 JSON 语法", "success");
    } catch (err) {
        showBanner("tb-json-error", `✖ ${describeError(err)}`);
        setJsonTreeInvalid();
    } finally {
        btn.disabled = false;
        btn.textContent = original;
    }
}

// ---------------------------------------------------------------------------
// JSON structure tree + search-jump (left pane next to the editor)
// ---------------------------------------------------------------------------

type JsonKind = "obj" | "arr" | "str" | "num" | "bool" | "null";

interface JsonNode {
    path: string;
    key: string;
    kind: JsonKind;
    start: number; // char offset of the key (or value for root/primitives)
    end: number; // char offset just past the value / closing bracket
    children: JsonNode[];
    valueText: string;
    isIndex?: boolean; // true for array items (key is "0", "1", … — not a real name)
}

const JSON_TREE_ROW_LIMIT = 4000;
const JSON_SEARCH_RESULT_LIMIT = 80;

let jsonTreeRoot: JsonNode | null = null;
let jsonRowMap = new Map<string, HTMLElement>();
let jsonNodeMap = new Map<string, JsonNode>();

function pathKeyJoin(parent: string, key: string): string {
    return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)
        ? `${parent}.${key}`
        : `${parent}[${JSON.stringify(key)}]`;
}

/**
 * Position-tracking JSON scanner. Builds a structure tree whose [start,end)
 * spans point into the ORIGINAL textarea text (works for pretty and minified
 * JSON alike), so tree clicks can select exactly that hierarchy in the editor.
 * Returns null when the text is not valid JSON.
 */
function scanJSONTree(text: string): JsonNode | null {
    const n = text.length;
    let i = 0;
    const isWs = (c: string) => c === " " || c === "\t" || c === "\n" || c === "\r";
    const ws = () => {
        while (i < n && isWs(text[i])) i++;
    };

    function parseString(): string | null {
        if (text[i] !== '"') return null;
        const start = i;
        i++;
        while (i < n) {
            const c = text[i];
            if (c === "\\") {
                i += 2;
                continue;
            }
            if (c === '"') {
                i++;
                return text.slice(start, i);
            }
            if (c === "\n" || c === "\r") return null;
            i++;
        }
        return null;
    }

    function parseNumber(): string | null {
        const start = i;
        if (text[i] === "-") i++;
        while (i < n && "0123456789.eE+-".includes(text[i])) i++;
        const s = text.slice(start, i);
        return /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(s) ? s : null;
    }

    function parseValue(path: string, key: string, keyStart: number): JsonNode | null {
        ws();
        if (i >= n) return null;
        const c = text[i];
        if (c === "{") {
            const node: JsonNode = { path, key, kind: "obj", start: keyStart >= 0 ? keyStart : i, end: 0, children: [], valueText: "" };
            i++;
            ws();
            if (text[i] === "}") {
                i++;
                node.end = i;
                return node;
            }
            while (true) {
                ws();
                const ks = i;
                const kraw = parseString();
                if (kraw === null) return null;
                let keyName: string;
                try {
                    keyName = JSON.parse(kraw) as string;
                } catch {
                    return null;
                }
                ws();
                if (text[i] !== ":") return null;
                i++;
                const child = parseValue(pathKeyJoin(path, keyName), keyName, ks);
                if (!child) return null;
                node.children.push(child);
                ws();
                if (text[i] === ",") {
                    i++;
                    continue;
                }
                if (text[i] === "}") {
                    i++;
                    node.end = i;
                    return node;
                }
                return null;
            }
        }
        if (c === "[") {
            const node: JsonNode = { path, key, kind: "arr", start: keyStart >= 0 ? keyStart : i, end: 0, children: [], valueText: "" };
            i++;
            ws();
            if (text[i] === "]") {
                i++;
                node.end = i;
                return node;
            }
            let idx = 0;
            while (true) {
                const child = parseValue(`${path}[${idx}]`, String(idx), -1);
                if (!child) return null;
                child.isIndex = true;
                node.children.push(child);
                idx++;
                ws();
                if (text[i] === ",") {
                    i++;
                    continue;
                }
                if (text[i] === "]") {
                    i++;
                    node.end = i;
                    return node;
                }
                return null;
            }
        }
        if (c === '"') {
            const s = parseString();
            if (s === null) return null;
            return { path, key, kind: "str", start: keyStart >= 0 ? keyStart : i - s.length, end: i, children: [], valueText: s };
        }
        if (text.startsWith("true", i)) {
            i += 4;
            return { path, key, kind: "bool", start: keyStart >= 0 ? keyStart : i - 4, end: i, children: [], valueText: "true" };
        }
        if (text.startsWith("false", i)) {
            i += 5;
            return { path, key, kind: "bool", start: keyStart >= 0 ? keyStart : i - 5, end: i, children: [], valueText: "false" };
        }
        if (text.startsWith("null", i)) {
            i += 4;
            return { path, key, kind: "null", start: keyStart >= 0 ? keyStart : i - 4, end: i, children: [], valueText: "null" };
        }
        const num = parseNumber();
        if (num === null) return null;
        return { path, key, kind: "num", start: keyStart >= 0 ? keyStart : i - num.length, end: i, children: [], valueText: num };
    }

    ws();
    const root = parseValue("$", "$", -1);
    if (!root) return null;
    ws();
    if (i < n) return null; // trailing garbage
    return root;
}

function truncatePreview(s: string, max = 46): string {
    return s.length > max ? `${s.slice(0, max)}…` : s;
}

function buildJsonTreeDOM(root: JsonNode) {
    const tree = byId("tb-json-tree");
    tree.innerHTML = "";
    jsonRowMap = new Map();
    jsonNodeMap = new Map();
    let rowCount = 0;
    let truncated = false;

    const render = (node: JsonNode, depth: number, host: HTMLElement) => {
        rowCount++;
        if (rowCount > JSON_TREE_ROW_LIMIT) {
            truncated = true;
            return;
        }
        const wrap = document.createElement("div");
        wrap.className = "tbj-node";
        if (depth >= 2 && (node.kind === "obj" || node.kind === "arr")) wrap.classList.add("tbj-collapsed");

        const row = document.createElement("button");
        row.type = "button";
        row.className = "tbj-row";
        row.dataset.tbjPath = node.path;

        const caret = document.createElement("span");
        caret.className = "tbj-caret";
        caret.textContent = node.kind === "obj" || node.kind === "arr" ? "▾" : "·";

        const key = document.createElement("span");
        key.className = "tbj-key";
        key.textContent = node.path === "$" ? "root" : node.key;

        const badge = document.createElement("span");
        badge.className = `tbj-badge tbj-badge-${node.kind}`;
        if (node.kind === "obj") badge.textContent = `{${node.children.length}}`;
        else if (node.kind === "arr") badge.textContent = `[${node.children.length}]`;
        else badge.textContent = node.kind;

        row.appendChild(caret);
        row.appendChild(key);
        row.appendChild(badge);

        if (node.kind !== "obj" && node.kind !== "arr") {
            const preview = document.createElement("span");
            preview.className = "tbj-preview";
            preview.textContent = truncatePreview(node.valueText);
            preview.title = node.valueText;
            row.appendChild(preview);
        }

        wrap.appendChild(row);
        jsonRowMap.set(node.path, row);
        jsonNodeMap.set(node.path, node);

        if (node.kind === "obj" || node.kind === "arr") {
            const kids = document.createElement("div");
            kids.className = "tbj-children";
            for (const child of node.children) render(child, depth + 1, kids);
            if (node.children.length === 0) {
                const empty = document.createElement("div");
                empty.className = "tbj-row";
                empty.style.cursor = "default";
                empty.innerHTML = `<span class="tbj-caret"></span><span class="tbj-preview">${node.kind === "obj" ? "（空对象）" : "（空数组）"}</span>`;
                kids.appendChild(empty);
            }
            wrap.appendChild(kids);

            caret.addEventListener("click", (e) => {
                e.stopPropagation();
                wrap.classList.toggle("tbj-collapsed");
                caret.textContent = wrap.classList.contains("tbj-collapsed") ? "▸" : "▾";
            });
        }

        row.addEventListener("click", () => revealJsonNode(node));
        host.appendChild(wrap);
    };

    render(root, 0, tree);
    if (truncated) {
        const note = document.createElement("div");
        note.className = "tbj-stale-mark";
        note.textContent = `… 结构过大，仅展示前 ${JSON_TREE_ROW_LIMIT} 个节点（搜索与跳转仍覆盖全量）`;
        tree.appendChild(note);
    }
}

function setJsonTreeEmpty(message: string) {
    jsonTreeRoot = null;
    jsonRowMap = new Map();
    jsonNodeMap = new Map();
    byId("tb-json-tree").innerHTML = `<div class="tb-json-empty">${escapeHtml(message)}</div>`;
    byId("tb-json-stale").classList.add("hidden");
}

function setJsonTreeInvalid() {
    setJsonTreeEmpty("✖ JSON 解析失败 — 请检查语法，或点「✨ AI 修复」");
    clearJsonSearch();
}

/** Rebuilds the tree from the current editor text. Invalid JSON → error hint. */
function rebuildJsonTree() {
    // A rebuilt tree is a fresh start: any previous search is dropped.
    clearJsonSearch();
    const raw = byId<HTMLTextAreaElement>("tb-json-input").value;
    if (!raw.trim()) {
        setJsonTreeEmpty("粘贴 JSON 后点「美化」生成结构树");
        return;
    }
    const root = scanJSONTree(raw);
    if (!root) {
        setJsonTreeInvalid();
        return;
    }
    jsonTreeRoot = root;
    buildJsonTreeDOM(root);
    byId("tb-json-stale").classList.add("hidden");
}

function markJsonTreeStale() {
    const ta = byId<HTMLTextAreaElement>("tb-json-input");
    // Everything deleted → no point keeping the old tree around.
    if (!ta.value.trim()) {
        setJsonTreeEmpty("粘贴 JSON 后点「美化」生成结构树");
        return;
    }
    if (!jsonTreeRoot) return;
    byId("tb-json-stale").classList.remove("hidden");
    // Results from the outdated tree are misleading — reset the search.
    clearJsonSearch();
}

function revealJsonNode(node: JsonNode) {
    const ta = byId<HTMLTextAreaElement>("tb-json-input");
    ta.focus({ preventScroll: true });
    ta.setSelectionRange(node.start, node.end);
    const line = ta.value.slice(0, node.start).split("\n").length - 1;
    const lh = parseFloat(getComputedStyle(ta).lineHeight) || 20;
    ta.scrollTop = Math.max(0, (line - 3) * lh);
    // Highlight the node row in the tree and bring it into view.
    for (const [, el] of jsonRowMap) el.classList.remove("tbj-active");
    const row = jsonRowMap.get(node.path);
    if (row) {
        row.classList.add("tbj-active");
        row.scrollIntoView({ block: "nearest" });
    }
}

/** Expands all ancestors of a path so the node becomes visible in the tree. */
function expandJsonAncestors(path: string) {
    for (const [p, el] of jsonRowMap) {
        const owner = p.slice(0, path.length);
        if (path !== p && path.startsWith(owner)) {
            const node = jsonNodeMap.get(p);
            const wrap = el.parentElement;
            if (node && wrap && (node.kind === "obj" || node.kind === "arr")) {
                wrap.classList.remove("tbj-collapsed");
                const caret = el.querySelector(".tbj-caret");
                if (caret) caret.textContent = "▾";
            }
        }
    }
}

interface JsonSearchHit {
    node: JsonNode;
    viaKey: boolean;
}

function searchJsonTree(q: string): JsonSearchHit[] {
    const hits: JsonSearchHit[] = [];
    const needle = q.toLowerCase();
    const walk = (node: JsonNode) => {
        const viaKey = !node.isIndex && node.path !== "$" && node.key.toLowerCase().includes(needle);
        const valueMatch =
            (node.kind === "str" || node.kind === "num" || node.kind === "bool" || node.kind === "null") &&
            node.valueText.toLowerCase().includes(needle);
        if (viaKey || valueMatch) {
            if (hits.length < JSON_SEARCH_RESULT_LIMIT) hits.push({ node, viaKey });
        }
        for (const child of node.children) walk(child);
    };
    if (jsonTreeRoot) walk(jsonTreeRoot);
    return hits;
}

function runJsonSearch(q: string) {
    const results = byId("tb-json-search-results");
    const tree = byId("tb-json-tree");
    if (!q) {
        clearJsonSearch();
        return;
    }
    if (!jsonTreeRoot) {
        results.classList.remove("hidden");
        tree.classList.add("hidden");
        results.innerHTML = `<div class="tbj-result-head">JSON 尚未解析成功 — 先点「美化」或「✨ AI 修复」</div>`;
        return;
    }
    const hits = searchJsonTree(q);
    results.innerHTML = "";
    const head = document.createElement("div");
    head.className = "tbj-result-head";
    head.textContent = hits.length === 0
        ? `没有匹配「${q}」的键名或值`
        : `找到 ${hits.length}${hits.length >= JSON_SEARCH_RESULT_LIMIT ? "+" : ""} 处匹配（点击跳转）`;
    results.appendChild(head);
    for (const hit of hits) {
        const rowEl = document.createElement("button");
        rowEl.type = "button";
        rowEl.className = "tbj-result-row";
        const pathEl = document.createElement("div");
        pathEl.className = "tbj-result-path";
        pathEl.textContent = hit.node.path;
        const valEl = document.createElement("div");
        valEl.className = "tbj-result-val";
        const value = hit.viaKey && (hit.node.kind === "obj" || hit.node.kind === "arr")
            ? `${hit.node.kind === "obj" ? "对象" : "数组"} · ${hit.node.children.length} 个子项`
            : hit.node.valueText;
        valEl.textContent = truncatePreview(value, 120);
        rowEl.appendChild(pathEl);
        rowEl.appendChild(valEl);
        rowEl.addEventListener("click", () => {
            expandJsonAncestors(hit.node.path);
            revealJsonNode(hit.node);
            clearJsonSearch();
        });
        results.appendChild(rowEl);
    }
    results.classList.remove("hidden");
    tree.classList.add("hidden");
}

function clearJsonSearch() {
    // Fully reset the search UI, including the query itself — a stale query
    // sitting in the box makes it look like the search is still active.
    byId<HTMLInputElement>("tb-json-search").value = "";
    byId("tb-json-search-results").classList.add("hidden");
    byId("tb-json-tree").classList.remove("hidden");
}

// ---------------------------------------------------------------------------
// Base64 codec (Unicode-safe)
// ---------------------------------------------------------------------------

function encodeBase64Utf8(text: string): string {
    const bytes = new TextEncoder().encode(text);
    let bin = "";
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin);
}

function decodeBase64Utf8(input: string): string {
    // Tolerate URL-safe variants and whitespace.
    const norm = input.trim().replace(/-/g, "+").replace(/_/g, "/").replace(/\s+/g, "");
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(norm)) {
        throw new Error("不是有效的 Base64 字符串（含非法字符）");
    }
    const padded = norm + (norm.length % 4 === 0 ? "" : "=".repeat(4 - (norm.length % 4)));
    const bin = atob(padded);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    // fatal: true so broken UTF-8 surfaces as an error instead of 乱码.
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

function base64Action(mode: "enc" | "dec") {
    hideBanner("tb-base64-error");
    const area = byId<HTMLTextAreaElement>("tb-base64-input");
    const raw = area.value;
    if (!raw.trim()) return;
    try {
        area.value = mode === "enc" ? encodeBase64Utf8(raw) : decodeBase64Utf8(raw);
    } catch (err) {
        showBanner("tb-base64-error", `✖ ${err instanceof Error ? err.message : describeError(err)}`);
    }
}

// ---------------------------------------------------------------------------
// Timestamp converter
// ---------------------------------------------------------------------------

// Writes result text and replays the reveal animation so every convert feels
// responsive (clearing stays silent — no flash on empty).
function showResult(el: HTMLElement, text: string) {
    el.textContent = text;
    el.classList.remove("flash");
    if (text) {
        void el.offsetWidth; // force reflow so re-adding the class restarts the animation
        el.classList.add("flash");
    }
}

interface TsZoneDef {
    zone: string; // IANA id
    zh: string;
    en: string;
}

// Common world zones, offset-ordered (UTC-12 → UTC+12). Each option shows its
// STANDARD UTC offset + a representative city, plus "夏令时 UTC±HH:MM" when the
// zone observes daylight saving, so "New York", "Tokyo", "Shanghai"… can be
// spotted (and typed to jump) right in the dropdown. Conversions always go
// through Intl with the IANA id, so each date automatically gets its own
// winter/summer offset.
const TS_ZONES: TsZoneDef[] = [
    { zone: "Etc/GMT+12", zh: "贝克岛", en: "Baker Island" },
    { zone: "Pacific/Pago_Pago", zh: "萨摩亚", en: "Samoa" },
    { zone: "Pacific/Honolulu", zh: "夏威夷", en: "Hawaii" },
    { zone: "America/Anchorage", zh: "安克雷奇", en: "Anchorage" },
    { zone: "America/Los_Angeles", zh: "洛杉矶 / 旧金山", en: "Los Angeles" },
    { zone: "America/Denver", zh: "丹佛", en: "Denver" },
    { zone: "America/Chicago", zh: "芝加哥", en: "Chicago" },
    { zone: "America/New_York", zh: "纽约", en: "New York" },
    { zone: "America/Halifax", zh: "哈利法克斯", en: "Halifax" },
    { zone: "America/Sao_Paulo", zh: "圣保罗", en: "São Paulo" },
    { zone: "UTC", zh: "协调世界时", en: "UTC" },
    { zone: "Europe/London", zh: "伦敦", en: "London" },
    { zone: "Europe/Paris", zh: "巴黎 / 柏林", en: "Paris / Berlin" },
    { zone: "Africa/Cairo", zh: "开罗 / 雅典", en: "Cairo / Athens" },
    { zone: "Europe/Moscow", zh: "莫斯科", en: "Moscow" },
    { zone: "Asia/Dubai", zh: "迪拜", en: "Dubai" },
    { zone: "Asia/Kolkata", zh: "孟买 / 新德里", en: "Mumbai / New Delhi" },
    { zone: "Asia/Bangkok", zh: "曼谷 / 雅加达", en: "Bangkok / Jakarta" },
    { zone: "Asia/Shanghai", zh: "上海 / 北京 / 香港", en: "Shanghai" },
    { zone: "Asia/Tokyo", zh: "东京 / 日本", en: "Tokyo, Japan" },
    { zone: "Australia/Sydney", zh: "悉尼 / 墨尔本", en: "Sydney" },
    { zone: "Pacific/Auckland", zh: "奥克兰", en: "Auckland" },
];

const tsPad = (v: number) => String(v).padStart(2, "0");

// Date.UTC maps years 0–99 to 1900+year; go through setUTCFullYear instead.
function tsUtcMs(y: number, mo: number, d: number, h: number, mi: number, s: number): number {
    const dt = new Date(0);
    dt.setUTCFullYear(y, mo - 1, d);
    dt.setUTCHours(h, mi, s, 0);
    return dt.getTime();
}

// Same guard for local wall-clock time.
function tsLocalMs(y: number, mo: number, d: number, h: number, mi: number, s: number): number {
    const dt = new Date(0);
    dt.setFullYear(y, mo - 1, d);
    dt.setHours(h, mi, s, 0);
    return dt.getTime();
}

/** UTC offset of `zone` ("" = machine local) in minutes east of UTC at `ms`. */
function tsOffsetMinutes(zone: string, ms: number): number {
    if (!zone) return -new Date(ms).getTimezoneOffset();
    const parts = new Intl.DateTimeFormat("en-US", {
        timeZone: zone,
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
    }).formatToParts(new Date(ms));
    const v: Record<string, number> = {};
    for (const p of parts) if (p.type !== "literal") v[p.type] = Number(p.value);
    const asUtc = tsUtcMs(v.year, v.month, v.day, v.hour, v.minute, v.second);
    return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60000);
}

function tsFormatOffset(min: number): string {
    const abs = Math.abs(min);
    return `UTC${min < 0 ? "-" : "+"}${tsPad(Math.floor(abs / 60))}:${tsPad(abs % 60)}`;
}

function tsFormatOffsetColon(min: number): string {
    const abs = Math.abs(min);
    return `${min < 0 ? "-" : "+"}${tsPad(Math.floor(abs / 60))}:${tsPad(abs % 60)}`;
}

/** Standard (winter) and DST (summer) offsets for `zone` in `year`, in minutes
 * east of UTC. Equal when the zone has no daylight saving at all. */
function tsZoneOffsets(zone: string, year: number): { standard: number; dst: number } {
    const jan = tsOffsetMinutes(zone, tsUtcMs(year, 1, 1, 0, 0, 0));
    const jul = tsOffsetMinutes(zone, tsUtcMs(year, 7, 1, 0, 0, 0));
    // DST always moves the clock forward, so the smaller offset is standard.
    return { standard: Math.min(jan, jul), dst: Math.max(jan, jul) };
}

interface TsZoned {
    dateTime: string; // 2026-12-27 17:12:56
    weekday: string; // 星期日
    iso: string; // 2026-12-27T17:12:56+08:00
    offsetMin: number;
    dstTag: string; // " · 标准时" | " · 夏令时" | "" (zone has no DST)
}

function tsFormatZoned(ms: number, zone: string): TsZoned {
    const offsetMin = tsOffsetMinutes(zone, ms);
    const d = new Date(ms + offsetMin * 60000);
    const date = `${d.getUTCFullYear()}-${tsPad(d.getUTCMonth() + 1)}-${tsPad(d.getUTCDate())}`;
    const time = `${tsPad(d.getUTCHours())}:${tsPad(d.getUTCMinutes())}:${tsPad(d.getUTCSeconds())}`;
    const { standard, dst } = tsZoneOffsets(zone, d.getUTCFullYear());
    const dstTag = standard === dst ? "" : offsetMin > standard ? " · 夏令时" : " · 标准时";
    return {
        dateTime: `${date} ${time}`,
        weekday: `星期${"日一二三四五六"[d.getUTCDay()]}`,
        iso: `${date}T${time}${tsFormatOffsetColon(offsetMin)}`,
        offsetMin,
        dstTag,
    };
}

function tsZoneName(zone: string): string {
    if (!zone) return "本地时间";
    return TS_ZONES.find((z) => z.zone === zone)?.zh ?? zone;
}

/** "UTC-05:00 · 纽约 (New York)｜夏令时 UTC-04:00" — standard offset first, DST noted. */
function tsZoneOptionLabel(zone: string, city: string, year: number): string {
    const { standard, dst } = tsZoneOffsets(zone, year);
    const base = `${tsFormatOffset(standard)} · ${city}`;
    return standard === dst ? base : `${base}｜夏令时 ${tsFormatOffset(dst)}`;
}

function initTsZones() {
    const sel = byId<HTMLSelectElement>("tb-ts-tz");
    sel.innerHTML = "";
    const year = new Date().getFullYear();
    const add = (zone: string, text: string) => {
        const opt = document.createElement("option");
        opt.value = zone;
        opt.textContent = text;
        sel.appendChild(opt);
    };
    const localIana = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const localMatch = TS_ZONES.find((z) => z.zone === localIana);
    const { standard: lStd, dst: lDst } = tsZoneOffsets("", year);
    const localBase = localMatch
        ? `本地时间 · ${localMatch.zh} (${tsFormatOffset(lStd)})`
        : `本地时间 (${tsFormatOffset(lStd)})`;
    add("", lStd === lDst ? localBase : `${localBase}｜夏令时 ${tsFormatOffset(lDst)}`);
    for (const z of TS_ZONES) {
        add(z.zone, tsZoneOptionLabel(z.zone, `${z.zh} (${z.en})`, year));
    }
}

// --- live "current timestamp" strip ---------------------------------------

let tsClockTimer: number | null = null;
let tsClockPaused = false;

function tsRenderNowDate(sec: number) {
    const zone = byId<HTMLSelectElement>("tb-ts-tz").value;
    const z = tsFormatZoned(sec * 1000, zone);
    byId("tb-ts-now-date").textContent =
        `${z.dateTime} ${z.weekday} · ${tsZoneName(zone)}（${tsFormatOffset(z.offsetMin)}${z.dstTag}）`;
}

function tsTick() {
    const sec = Math.floor(Date.now() / 1000);
    byId("tb-ts-now-value").textContent = String(sec);
    tsRenderNowDate(sec);
}

function tsSetPaused(paused: boolean) {
    tsClockPaused = paused;
    if (tsClockTimer !== null) {
        window.clearInterval(tsClockTimer);
        tsClockTimer = null;
    }
    byId("tb-ts-now").classList.toggle("paused", paused);
    byId<HTMLButtonElement>("btn-tb-ts-pause").textContent = paused ? "▶ 继续" : "⏸ 停止";
    if (!paused) {
        tsTick();
        tsClockTimer = window.setInterval(tsTick, 1000);
    }
}

// --- timestamp → date -------------------------------------------------------

function convertTimestamp() {
    const out = byId("tb-ts-result");
    const raw = byId<HTMLInputElement>("tb-ts-input").value.trim();
    out.textContent = "";
    if (!raw) return;
    if (!/^-?\d+(\.\d+)?$/.test(raw)) {
        showResult(out, "✖ 请输入数字形式的 Unix 时间戳（可带小数）");
        return;
    }
    const n = Number(raw);
    const unit = byId<HTMLSelectElement>("tb-ts-unit").value;
    // auto: magnitude ≥ 1e12 (≈ 13 digits) is treated as milliseconds.
    const isMs = unit === "ms" || (unit === "auto" && Math.abs(n) >= 1e12);
    const ms = isMs ? n : n * 1000;
    if (!Number.isFinite(ms) || Math.abs(ms) > 8.64e15) {
        showResult(out, "✖ 时间戳超出可表示范围");
        return;
    }
    const zone = byId<HTMLSelectElement>("tb-ts-tz").value;
    const z = tsFormatZoned(ms, zone);
    const utc = tsFormatZoned(ms, "UTC");
    const lines = [
        `${tsZoneName(zone)}：${z.dateTime} ${z.weekday}（${tsFormatOffset(z.offsetMin)}${z.dstTag}）`,
        `UTC：${utc.dateTime}`,
        `ISO：${z.iso}`,
    ];
    if (zone) {
        const local = tsFormatZoned(ms, "");
        lines.push(`本地：${local.dateTime}（${tsFormatOffset(local.offsetMin)}${local.dstTag}）`);
    }
    showResult(out, lines.join("\n"));
}

// --- date → timestamp -------------------------------------------------------

function datetimeToUnix() {
    const out = byId("tb-ts-unix-result");
    const val = byId<HTMLInputElement>("tb-ts-datetime").value;
    out.textContent = "";
    if (!val) return;
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(val);
    if (!m) {
        showResult(out, "✖ 日期格式无效");
        return;
    }
    const [y, mo, d, h, mi, s] = [
        Number(m[1]),
        Number(m[2]),
        Number(m[3]),
        Number(m[4]),
        Number(m[5]),
        Number(m[6] ?? "0"),
    ];
    const zone = byId<HTMLSelectElement>("tb-ts-tz").value;
    let ms: number;
    if (!zone) {
        ms = tsLocalMs(y, mo, d, h, mi, s);
    } else {
        // The wall-clock input is interpreted in the selected zone. Guess with
        // the offset at the "as UTC" instant, then re-check near DST edges.
        const wall = tsUtcMs(y, mo, d, h, mi, s);
        let off = tsOffsetMinutes(zone, wall);
        ms = wall - off * 60000;
        const offAtGuess = tsOffsetMinutes(zone, ms);
        if (offAtGuess !== off) {
            off = offAtGuess;
            ms = wall - off * 60000;
        }
    }
    if (!Number.isFinite(ms)) {
        showResult(out, "✖ 日期超出可表示范围");
        return;
    }
    const z = tsFormatZoned(ms, zone);
    const secs = Math.floor(ms / 1000);
    showResult(
        out,
        [
            `时区：${tsZoneName(zone)}（${tsFormatOffset(z.offsetMin)}${z.dstTag}）`,
            `Unix 秒：${secs}`,
            `Unix 毫秒：${ms}`,
            `ISO：${z.iso}`,
        ].join("\n"),
    );
}

// ---------------------------------------------------------------------------
// Radix converter
// ---------------------------------------------------------------------------

function convertRadix() {
    const out = byId("tb-radix-result");
    const raw = byId<HTMLInputElement>("tb-radix-input").value.trim();
    const from = Number(byId<HTMLSelectElement>("tb-radix-from").value);
    out.textContent = "";
    if (!raw) return;
    let num: number;
    if (from === 10) {
        num = Number(raw);
    } else {
        if (!/^[+-]?[0-9a-fA-F]+$/.test(raw)) {
            showResult(out, `✖ ${raw} 不是有效的 ${from} 进制整数`);
            return;
        }
        num = parseInt(raw, from);
    }
    if (!Number.isFinite(num)) {
        showResult(out, "✖ 无法解析该数值");
        return;
    }
    const lines = [
        `二进制    ${num.toString(2)}`,
        `八进制    ${num.toString(8)}`,
        `十进制    ${num.toString(10)}`,
        `十六进制  ${num.toString(16).toUpperCase()}`,
    ];
    showResult(out, lines.join("\n"));
}

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------

export function initToolboxView() {
    for (const btn of document.querySelectorAll<HTMLElement>(".tb-tab")) {
        btn.addEventListener("click", () => activateTab(btn.dataset.tbTab || "port"));
    }

    byId("btn-tb-port-find").addEventListener("click", () => void findPort());
    byId("tb-port-input").addEventListener("keydown", (e) => {
        if (e.key === "Enter") void findPort();
    });

    byId("btn-tb-json-fmt").addEventListener("click", () => void formatJSON(false));
    byId("btn-tb-json-min").addEventListener("click", () => void formatJSON(true));
    byId("btn-tb-json-ai-repair").addEventListener("click", () => void repairJSONWithAI());
    byId("btn-tb-json-copy").addEventListener("click", async () => {
        // Always copy what the RIGHT editor currently holds. When a hierarchy
        // is selected in it (clicked in the left tree / search-jump), copy
        // just that selected level instead of the whole document.
        const ta = byId<HTMLTextAreaElement>("tb-json-input");
        const start = ta.selectionStart ?? 0;
        const end = ta.selectionEnd ?? 0;
        if (end > start) {
            const selected = ta.value.slice(start, end);
            if (selected !== ta.value) {
                await copyText(selected, "已复制选中层级");
                return;
            }
        }
        await copyText(ta.value, "已复制全部内容");
    });
    byId<HTMLInputElement>("tb-json-search").addEventListener("input", (e) => {
        runJsonSearch((e.target as HTMLInputElement).value.trim());
    });
    const jsonEditor = byId<HTMLTextAreaElement>("tb-json-input");
    jsonEditor.addEventListener("input", markJsonTreeStale);
    // Pasting (already-valid) JSON builds the tree immediately, no button needed.
    jsonEditor.addEventListener("paste", () => {
        setTimeout(() => {
            if (jsonEditor.value.trim()) rebuildJsonTree();
        }, 300);
    });

    byId("btn-tb-base64-enc").addEventListener("click", () => base64Action("enc"));
    byId("btn-tb-base64-dec").addEventListener("click", () => base64Action("dec"));
    byId("btn-tb-base64-copy").addEventListener("click", async () => {
        await copyText(byId<HTMLTextAreaElement>("tb-base64-input").value);
    });

    byId("btn-tb-ts-conv").addEventListener("click", convertTimestamp);
    byId("tb-ts-input").addEventListener("keydown", (e) => {
        if (e.key === "Enter") convertTimestamp();
    });
    byId<HTMLSelectElement>("tb-ts-unit").addEventListener("change", () => {
        if (byId<HTMLInputElement>("tb-ts-input").value.trim()) convertTimestamp();
    });
    byId("btn-tb-ts-clear").addEventListener("click", () => {
        byId<HTMLInputElement>("tb-ts-input").value = "";
        byId("tb-ts-result").textContent = "";
    });
    byId("btn-tb-ts-to-unix").addEventListener("click", datetimeToUnix);
    byId("btn-tb-ts-dt-clear").addEventListener("click", () => {
        byId<HTMLInputElement>("tb-ts-datetime").value = "";
        byId("tb-ts-unix-result").textContent = "";
    });
    byId<HTMLSelectElement>("tb-ts-tz").addEventListener("change", () => {
        const shown = Number(byId("tb-ts-now-value").textContent);
        tsRenderNowDate(Number.isFinite(shown) && shown > 0 ? shown : Math.floor(Date.now() / 1000));
        // Re-render visible results for the new timezone (skip error lines).
        const tsRes = byId("tb-ts-result").textContent.trim();
        if (tsRes && !tsRes.startsWith("✖")) convertTimestamp();
        const unixRes = byId("tb-ts-unix-result").textContent.trim();
        if (unixRes && !unixRes.startsWith("✖")) datetimeToUnix();
    });
    byId("btn-tb-ts-pause").addEventListener("click", () => tsSetPaused(!tsClockPaused));
    byId("btn-tb-ts-refresh").addEventListener("click", tsTick);
    byId("btn-tb-ts-copy-now").addEventListener("click", () => {
        void copyText(byId("tb-ts-now-value").textContent || "", "已复制当前时间戳");
    });
    initTsZones();
    tsSetPaused(false);

    byId("btn-tb-radix").addEventListener("click", convertRadix);
    byId("tb-radix-input").addEventListener("keydown", (e) => {
        if (e.key === "Enter") convertRadix();
    });
}

export { lastPortResults };

// ============================================================================
// DOM, Formatting, Clipboard & Port Parsing Utilities
// ============================================================================

export function byId<T extends HTMLElement = HTMLElement>(id: string): T {
    const node = document.getElementById(id);
    if (!node) throw new Error(`Missing DOM element #${id}`);
    return node as T;
}

export function escapeHtml(s: string): string {
    return s
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
}

export function escapeAttr(s: string): string {
    return escapeHtml(s).replace(/"/g, "&quot;");
}

export function describeError(err: unknown): string {
    if (err instanceof Error) return err.message;
    if (typeof err === "string") return err;
    try {
        return JSON.stringify(err);
    } catch {
        return String(err);
    }
}

// WebView2 asset server runs on a custom origin without guaranteed navigator.clipboard
// permissions; a transient textarea + execCommand("copy") works reliably everywhere.
export function copyText(text: string): boolean {
    if (!text) return false;
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    let ok = false;
    try {
        ok = document.execCommand("copy");
    } catch {
        ok = false;
    }
    ta.remove();
    return ok;
}

export function fmtDockerTime(s: string): string {
    if (!s || s.startsWith("0001-01-01")) return "—";
    const d = new Date(s);
    if (Number.isNaN(d.getTime())) return s;
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export interface ParsedPortPill {
    label: string;      // e.g. "8080 → 80"
    hostPort: string;   // e.g. "8080"
    proto: string;      // "tcp" | "udp"
    clickable: boolean; // tcp published port
}

// Parses `docker ps` Ports strings such as:
// "0.0.0.0:8080->80/tcp, [::]:8080->80/tcp, 6379/tcp"
// Deduplicates IPv4 + IPv6 bindings for the same hostPort->containerPort.
export function parsePortPills(portsRaw: string): ParsedPortPill[] {
    if (!portsRaw || !portsRaw.trim()) return [];
    const seen = new Set<string>();
    const out: ParsedPortPill[] = [];

    for (const part of portsRaw.split(",")) {
        const token = part.trim();
        if (!token) continue;
        // Match published: [hostIp:]hostPort->containerPort/proto
        const m = token.match(/(?:(?:\[[^\]]+\]|[0-9.]+):)?(\d+)->(\d+)\/(\w+)/);
        if (m) {
            const [, hostPort, cPort, proto] = m;
            const key = `${hostPort}->${cPort}/${proto}`;
            if (seen.has(key)) continue;
            seen.add(key);
            out.push({
                label: proto === "tcp" ? `${hostPort}→${cPort}` : `${hostPort}→${cPort}/${proto}`,
                hostPort,
                proto,
                clickable: proto === "tcp",
            });
        } else {
            if (seen.has(token)) continue;
            seen.add(token);
            out.push({
                label: token,
                hostPort: "",
                proto: "tcp",
                clickable: false,
            });
        }
    }
    return out;
}

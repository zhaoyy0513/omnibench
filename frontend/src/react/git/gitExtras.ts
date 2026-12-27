// ============================================================================
// Pure helpers for the Git Workbench "extras": Tags, Auto-Fetch status, etc.
// Kept dependency-free (type-only imports) so they are trivially testable.
// ============================================================================

import type { GitFetchStatus } from "../../../bindings/omnibench/services/models";

const TAG_EMPTY = "Tag 名称不能为空";
const TAG_INVALID_CHARS = "Tag 名称不能包含空格或 ~ ^ : ? * [ \\ 等字符";
const TAG_BAD_EDGE = "Tag 名称不能以 / 开头或结尾（也不能以 . 结尾）";

/**
 * Validates a Git tag name the way `git tag` does, returning a beginner-friendly
 * Chinese error message — or null when the name is acceptable.
 */
export function validateTagName(name: string): string | null {
    const n = name.trim();
    if (!n) return TAG_EMPTY;
    if (n === "HEAD") return "HEAD 不是合法的 Tag 名称";
    if (n.startsWith("-")) return "Tag 名称不能以 - 开头";
    if (n.includes("@{")) return "Tag 名称不能包含 @{";
    if (n.includes("..")) return "Tag 名称不能包含 ..";
    if (n.includes("//")) return "Tag 名称不能包含连续斜杠 //";
    if (n.startsWith("/") || n.endsWith("/") || n.endsWith(".")) return TAG_BAD_EDGE;
    if (/[\s~^:?*\[\\\x00-\x1f\x7f]/.test(n)) return TAG_INVALID_CHARS;
    return null;
}

export interface BehindEntry {
    repo: string;
    branch: string;
    count: number;
    raw: string;
}

/**
 * Parses backend auto-fetch "behind" entries such as
 * `api (main): 落后 3 个提交` into structured rows for the status popover.
 * Unrecognised lines are kept as a raw repo label so nothing is silently dropped.
 */
export function parseBehindEntries(entries?: string[] | null): BehindEntry[] {
    const out: BehindEntry[] = [];
    for (const raw of entries ?? []) {
        const line = (raw ?? "").trim();
        if (!line) continue;
        const m = /^(.+?)\s*\(([^)]*)\)\s*[:：]\s*落后\s*(\d+)\s*个提交/.exec(line);
        if (m) {
            out.push({ repo: m[1].trim(), branch: m[2].trim(), count: Number(m[3]), raw: line });
        } else {
            out.push({ repo: line, branch: "", count: 0, raw: line });
        }
    }
    return out;
}

/** One-line summary of the last auto-fetch cycle for the header badge. */
export function summarizeAutoFetch(
    status: Pick<GitFetchStatus, "running" | "reposFetched" | "behind">,
): string {
    if (!status.running) return "自动拉取未开启";
    const behind = parseBehindEntries(status.behind).length;
    if (behind === 0) {
        return `已自动 Fetch ${status.reposFetched} 个仓库，全部已是最新`;
    }
    return `已自动 Fetch ${status.reposFetched} 个仓库，其中 ${behind} 个仓库落后远端`;
}

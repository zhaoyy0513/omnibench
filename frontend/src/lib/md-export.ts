// ============================================================================
// OmniBench Markdown Export & Clipboard Helpers (Pure, Testable)
// ============================================================================

/**
 * Checks whether a MIME type string represents an image.
 * Works for common image MIME types and data URIs.
 */
export function isImageMime(mime: string): boolean {
    if (!mime) return false;
    const lower = mime.toLowerCase().trim();
    return lower.startsWith("image/") || lower.startsWith("data:image/");
}

/**
 * Derives a file extension from a MIME type string.
 * Falls back to "png" for unknown image types.
 */
export function imageMimeToExtension(mime: string): string {
    if (!mime) return "png";
    const lower = mime.toLowerCase().trim();
    const dataMatch = lower.match(/^data:image\/([a-zA-Z0-9+.-]+)/);
    if (dataMatch && dataMatch[1]) return dataMatch[1].toLowerCase();
    if (lower.startsWith("image/svg+xml")) return "svg";
    if (lower.startsWith("image/png")) return "png";
    if (lower.startsWith("image/jpeg") || lower.startsWith("image/jpg")) return "jpeg";
    if (lower.startsWith("image/gif")) return "gif";
    if (lower.startsWith("image/webp")) return "webp";
    if (lower.startsWith("image/bmp")) return "bmp";
    return "png";
}

/**
 * Derives the export filename from a source path.
 * e.g. "C:\notes\todo.md" + "html" -> "todo.html"
 */
export function deriveExportFilename(sourcePath: string, ext: string): string {
    if (!sourcePath || sourcePath.trim() === "") {
        return `notes.${ext}`;
    }
    const stem = sourcePath.split(/[\\/]/).pop() || "document";
    const base = stem.replace(/\.(md|markdown|txt)$/i, "");
    return `${base}.${ext}`;
}

/**
 * Generates a concise alt-text for pasted images.
 */
export function generateImageAltText(ts?: Date): string {
    const date = ts || new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const t = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
    return `粘贴于 ${t} 的图片`;
}

/**
 * Builds the Markdown image snippet for an embedded (self-contained) data URI.
 * Escapes square brackets in alt text so the image syntax never breaks.
 */
export function buildEmbeddedImageMarkdown(alt: string, dataUrl: string): string {
    const safeAlt = (alt || "image").replace(/[[\]]/g, " ").replace(/\s+/g, " ").trim();
    return `![${safeAlt}](${dataUrl})`;
}

/**
 * Removes interactive/internal markup from the rendered preview HTML so the
 * exported standalone document is clean and static.
 */
export function cleanExportedBodyHtml(html: string): string {
    if (!html) return "";

    let result = html;

    // Strip internal line-mapping attributes
    result = result.replace(/\sdata-src-line="[^"]*"/g, "");

    // Remove interactive buttons (copy code / zoom mermaid)
    result = result.replace(/<button\b[^>]*>[\s\S]*?<\/button>/gi, "");

    // Remove transient virtual translation blocks (they are display-only aids)
    result = result.replace(/<div\b[^>]*class="[^"]*md-virtual-trans[^"]*"[^>]*>[\s\S]*?<\/div>/gi, "");

    // Convert interactive task checkboxes into static glyphs
    result = result.replace(
        /<input\b[^>]*type="checkbox"[^>]*?(checked)?[^>]*\/?>/gi,
        (full) => (/\bchecked\b/i.test(full) ? "☑" : "☐"),
    );

    // Normalize checkbox glyph spacing inside task list items
    result = result.replace(/<span>\s*([☑☐])\s*/g, "<span>$1 ");

    return result;
}

/**
 * Builds a full standalone HTML document suitable for export / print / PDF.
 * CSS is inlined so the file renders offline with no external dependencies.
 */
export interface StandaloneHtmlOptions {
    title: string;
    bodyHtml: string;
    sourceName?: string;
    generatedAt?: Date;
}

const STANDALONE_CSS = `
:root {
  --bg: #ffffff;
  --text: #1f2937;
  --text-secondary: #4b5563;
  --text-faint: #6b7280;
  --border: #e5e7eb;
  --border-strong: #cbd5e1;
  --surface: #f8fafc;
  --accent: #7c3aed;
  --accent-soft: rgba(124, 58, 237, 0.10);
  --red: #ef4444;
  --font-mono: "JetBrains Mono", "Cascadia Code", Consolas, monospace;
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body {
  font-family: "Inter", "PingFang SC", "Microsoft YaHei", -apple-system, BlinkMacSystemFont, sans-serif;
  font-size: 15px;
  line-height: 1.8;
  color: var(--text);
  background: #ffffff;
}
.md-paper {
  max-width: 960px;
  margin: 0 auto;
  padding: 32px 40px 64px;
  word-break: normal;
  overflow-wrap: break-word;
}
.md-paper h1 { font-size: 2em; font-weight: 800; margin: 0.3em 0 0.7em; padding-bottom: 0.3em; border-bottom: 1px solid var(--border); letter-spacing: -0.02em; }
.md-paper h2 { font-size: 1.5em; font-weight: 700; margin: 1.4em 0 0.55em; padding-bottom: 0.25em; border-bottom: 1px solid var(--border); }
.md-paper h3 { font-size: 1.22em; font-weight: 700; margin: 1.25em 0 0.45em; }
.md-paper h4 { font-size: 1.05em; font-weight: 700; margin: 1.1em 0 0.4em; color: var(--text-secondary); }
.md-paper p { margin: 0.75em 0; }
.md-paper a { color: var(--accent); text-decoration: none; border-bottom: 1px solid transparent; }
.md-paper blockquote { margin: 1em 0; padding: 10px 16px; border-left: 3.5px solid var(--accent); background: var(--accent-soft); border-radius: 0 10px 10px 0; color: var(--text-secondary); }
.md-paper blockquote p { margin: 0.25em 0; }
.md-paper .md-alert { margin: 1em 0; padding: 11px 16px; border-left: 3.5px solid var(--accent); background: var(--accent-soft); border-radius: 0 10px 10px 0; }
.md-paper .md-alert-title { display: flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 700; margin-bottom: 6px; color: var(--accent); }
.md-paper .md-alert-body > :first-child { margin-top: 0; }
.md-paper .md-alert-body > :last-child { margin-bottom: 0; }
.md-paper code { font-family: var(--font-mono); font-size: 0.88em; padding: 2px 6px; border-radius: 5px; background: var(--surface); border: 1px solid var(--border); color: var(--accent); }
.md-paper .md-code-block { margin: 1.1em 0; border-radius: 12px; border: 1px solid var(--border); background: var(--surface); overflow: hidden; }
.md-paper .md-code-head { padding: 5px 12px; font-family: var(--font-mono); font-size: 11px; color: var(--text-faint); border-bottom: 1px solid var(--border); }
.md-paper pre { margin: 0; padding: 13px 16px; overflow-x: auto; line-height: 1.62; }
.md-paper pre code { padding: 0; border: none; background: transparent; color: var(--text); font-size: 13px; }
.md-paper ul, .md-paper ol { margin: 0.65em 0; padding-left: 1.65em; }
.md-paper ul { list-style-type: disc; }
.md-paper ul ul { list-style-type: circle; }
.md-paper ul ul ul { list-style-type: square; }
.md-paper ol { list-style-type: decimal; }
.md-paper ol ol { list-style-type: lower-alpha; }
.md-paper li { margin: 0.3em 0; }
.md-paper li.md-task-item { list-style: none; margin-left: -1.4em; display: flex; align-items: baseline; gap: 8px; }
.md-paper .md-table-wrap { width: 100%; overflow-x: auto; margin: 1.15em 0; border-radius: 10px; border: 1px solid var(--border); }
.md-paper table { width: 100%; border-collapse: collapse; margin: 0; font-size: 13.5px; line-height: 1.65; }
.md-paper th, .md-paper td { padding: 10px 14px; border-bottom: 1px solid var(--border); border-right: 1px solid var(--border); text-align: left; vertical-align: top; }
.md-paper th:last-child, .md-paper td:last-child { border-right: none; }
.md-paper tbody tr:last-child td { border-bottom: none; }
.md-paper th { background: var(--surface); font-weight: 700; white-space: nowrap; }
.md-paper tbody tr:nth-child(even) { background: rgba(148, 163, 184, 0.06); }
.md-paper hr { border: none; border-top: 1px solid var(--border-strong); margin: 1.6em 0; }
.md-paper mark { background: rgba(250, 204, 21, 0.36); color: inherit; padding: 1px 4px; border-radius: 4px; }
.md-paper img { max-width: 100%; border-radius: 10px; margin: 0.6em 0; }
.md-paper .md-mermaid-render { padding: 18px 16px; overflow-x: auto; display: flex; justify-content: center; align-items: center; }
.md-paper .md-mermaid-render svg { max-width: 100%; height: auto; }
@media print {
  @page { margin: 1.6cm 1.8cm; }
  body { background: #ffffff; }
  .md-paper { max-width: none; padding: 0; }
  .md-paper h1, .md-paper h2, .md-paper h3, .md-paper h4 { break-after: avoid; page-break-after: avoid; }
  .md-paper pre, .md-paper table, .md-paper img, .md-paper blockquote { break-inside: avoid; page-break-inside: avoid; }
}
`;

export function buildStandaloneHtml(opts: StandaloneHtmlOptions): string {
    const title = opts.title || "OmniBench Markdown";
    const body = opts.bodyHtml || "";
    const metaParts: string[] = [];
    if (opts.sourceName) metaParts.push(`来源：${escapeHtml(opts.sourceName)}`);
    if (opts.generatedAt) {
        const d = opts.generatedAt;
        const pad = (n: number) => String(n).padStart(2, "0");
        metaParts.push(`导出时间：${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`);
    }
    const meta = metaParts.length
        ? `<footer class="md-export-meta">${metaParts.join(" · ")}</footer>`
        : "";

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1.0"/>
<title>${escapeHtml(title)}</title>
<style>${STANDALONE_CSS}</style>
</head>
<body>
<article class="md-paper">
${body}
</article>
${meta}
</body>
</html>`;
}

export function escapeHtml(s: string): string {
    if (s == null) return "";
    return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

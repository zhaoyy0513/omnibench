// ============================================================================
// Playful Animated Build Validator (Lively Emoji Mascot + Field Shake + 1-Click Fix)
// ============================================================================

import { escapeHtml } from "../utils";

export interface ProjectDraftInput {
    name: string;
    kind: string;
    path: string;
    dockerfilePath: string;
    contextPath: string;
    imageTag: string;
    jarDir: string;
    preBuildCmd: string;
    bindContainerName: string;
    autoReplace: boolean;
    buildArgsText: string;
}

export interface ValidationIssue {
    fieldId: string;
    emoji: string;
    title: string;
    detail: string;
    fixLabel?: string;
    fixedValue?: string;
}

const RE_DOCKER_REPO = /^[a-z0-9]+([._-][a-z0-9]+)*(\/[a-z0-9]+([._-][a-z0-9]+)*)*$/;
const RE_DOCKER_TAG = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
const RE_BUILD_ARG_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;
const RE_ILLEGAL_WIN_PATH = /[*?"<>|]/;

function hasUnbalancedQuotes(cmd: string): boolean {
    let inSingle = false;
    let inDouble = false;
    for (let i = 0; i < cmd.length; i++) {
        const ch = cmd[i];
        if (ch === "\\" && inDouble && i + 1 < cmd.length) {
            i++;
            continue;
        }
        if (ch === "'" && !inDouble) inSingle = !inSingle;
        else if (ch === '"' && !inSingle) inDouble = !inDouble;
    }
    return inSingle || inDouble;
}

export function validateImageTag(raw: string, fieldId = "p-image"): ValidationIssue | null {
    const s = raw.trim();
    if (!s) {
        return {
            fieldId,
            emoji: "🏷️",
            title: "镜像 Tag 还空着呢！",
            detail: "不给镜像起名字，Docker 可不知道把包打成谁呀（例如 my-app:v1.0）。",
        };
    }
    if (/\s/.test(s)) {
        const fixed = s.replace(/\s+/g, "");
        return {
            fieldId,
            emoji: "🕵️‍♂️",
            title: "抓到一个潜伏的空格！",
            detail: `Docker 看到镜像 Tag「${s}」里的空格会直接罢工（报错 invalid reference format），删掉空格就能顺畅起飞~`,
            fixLabel: `✨ 一键改为 ${fixed}`,
            fixedValue: fixed,
        };
    }
    if (s.includes("：")) {
        const fixed = s.replace(/：/g, ":");
        return {
            fieldId,
            emoji: "🫠",
            title: "捕获一枚中文冒号「：」！",
            detail: "镜像版本号需要用英文半角冒号「:」，中文冒号 Docker 看不懂哦~",
            fixLabel: `✨ 一键改为 ${fixed}`,
            fixedValue: fixed,
        };
    }
    if (/[^\x21-\x7e]/.test(s)) {
        return {
            fieldId,
            emoji: "🤯",
            title: "镜像 Tag 里混进了神秘字符！",
            detail: "Docker 镜像名只认识英文字母、数字以及 . _ - / :，不能包含中文或特殊符号。",
        };
    }

    const lastSlash = s.lastIndexOf("/");
    const lastColon = s.lastIndexOf(":");
    let namePart = s;
    let tagPart = "";
    let hasTag = false;
    if (lastColon > lastSlash) {
        namePart = s.slice(0, lastColon);
        tagPart = s.slice(lastColon + 1);
        hasTag = true;
    }

    if (!namePart) {
        return {
            fieldId,
            emoji: "🫣",
            title: "冒号前面少了镜像名！",
            detail: "只写了版本号可不行，格式应该是 仓库/镜像名:版本号（如 prime/app:1.0）。",
        };
    }
    if (namePart.includes("//") || namePart.startsWith("/") || namePart.endsWith("/")) {
        return {
            fieldId,
            emoji: "🚧",
            title: "斜杠「/」排错队啦！",
            detail: `镜像名「${namePart}」不能以 / 开头或结尾，也不能出现连续 //。`,
        };
    }

    const segs = namePart.split("/");
    const hasRegistry = segs.length > 1 && (/[.:]/.test(segs[0]) || segs[0] === "localhost");
    const repoPart = hasRegistry ? segs.slice(1).join("/") : namePart;

    if (repoPart !== repoPart.toLowerCase()) {
        const fixedRepo = repoPart.toLowerCase();
        const fixedName = hasRegistry ? `${segs[0]}/${fixedRepo}` : fixedRepo;
        const fixed = hasTag ? `${fixedName}:${tagPart}` : fixedName;
        return {
            fieldId,
            emoji: "🔠",
            title: "Docker 镜像名有大写洁癖！",
            detail: `镜像仓库名「${repoPart}」不能包含大写字母，全部改成小写它才肯干活~`,
            fixLabel: `✨ 一键转小写`,
            fixedValue: fixed,
        };
    }

    if (!RE_DOCKER_REPO.test(repoPart)) {
        return {
            fieldId,
            emoji: "🥴",
            title: "镜像仓库名格式不太对劲！",
            detail: `「${namePart}」不符合 Docker 规范：请使用小写字母、数字，分隔符仅支持 . _ - 且不能在首尾。`,
        };
    }

    if (hasTag) {
        if (!tagPart) {
            return {
                fieldId,
                emoji: "🤔",
                title: "冒号后面空荡荡的~",
                detail: `既然写了冒号，记得补上版本号（例如 ${namePart}:latest），或者干脆把末尾冒号删掉。`,
                fixLabel: `✨ 补全 :latest`,
                fixedValue: `${namePart}:latest`,
            };
        }
        if (tagPart.startsWith(".") || tagPart.startsWith("-")) {
            return {
                fieldId,
                emoji: "🙈",
                title: "版本号不能用「.」或「-」打头！",
                detail: `版本号「${tagPart}」开头字符不合法，建议用字母或数字开头（如 v1.0 或 12-17）。`,
            };
        }
        if (!RE_DOCKER_TAG.test(tagPart)) {
            return {
                fieldId,
                emoji: "😵‍💫",
                title: "版本号里藏了不合法字符！",
                detail: `版本号「${tagPart}」仅允许字母、数字、点(.)、下划线(_)和短横线(-)，最长 128 位。`,
            };
        }
    }

    return null;
}

export function validateProjectDraft(d: ProjectDraftInput): ValidationIssue | null {
    if (!d.name.trim()) {
        return {
            fieldId: "p-name",
            emoji: "🫣",
            title: "流水线还没起名字呢！",
            detail: "先给这条流水线起个好认的名字吧，不然一会儿在一堆卡片里找不到它~",
        };
    }

    const path = d.path.trim();
    if (!path) {
        return {
            fieldId: "p-path",
            emoji: "🧭",
            title: "项目根目录还没选！",
            detail: "点右侧「浏览目录…」告诉我代码放哪儿，我才能帮你打包呀~",
        };
    }
    if (RE_ILLEGAL_WIN_PATH.test(path.replace(/^[A-Za-z]:/, ""))) {
        return {
            fieldId: "p-path",
            emoji: "🚧",
            title: "项目路径里混进了非法字符！",
            detail: "路径中不能包含 * ? \" < > | 这些特殊字符，请检查是不是多粘了引号。",
        };
    }

    const df = (d.dockerfilePath || "").trim();
    if (df && RE_ILLEGAL_WIN_PATH.test(df)) {
        return {
            fieldId: "p-dockerfile",
            emoji: "📄",
            title: "Dockerfile 路径写歪啦！",
            detail: "Dockerfile 相对路径不能包含 * ? \" < > | 等非法字符（通常填 Dockerfile 或 docker/Dockerfile）。",
        };
    }

    const ctx = (d.contextPath || "").trim();
    if (ctx && RE_ILLEGAL_WIN_PATH.test(ctx)) {
        return {
            fieldId: "p-context",
            emoji: "📦",
            title: "构建上下文路径不合法！",
            detail: "构建上下文相对路径不能包含 * ? \" < > | 等非法字符（默认填 . 即可）。",
        };
    }

    // Strict Docker Image Tag check
    const imgIssue = validateImageTag(d.imageTag, "p-image");
    if (imgIssue) return imgIssue;

    // Pre-build command unbalanced quotes check
    const preCmd = d.preBuildCmd.trim();
    if (preCmd && hasUnbalancedQuotes(preCmd)) {
        return {
            fieldId: "p-prebuild",
            emoji: "🗣️",
            title: "预打包命令里的引号落单啦！",
            detail: "单引号或双引号没有成对闭合，执行到一半命令行会卡住报错哦，快检查一下~",
        };
    }

    // Java-specific jarDir sanity check
    if (d.kind === "java" && d.jarDir.trim() && RE_ILLEGAL_WIN_PATH.test(d.jarDir.trim())) {
        return {
            fieldId: "p-jardir",
            emoji: "☕",
            title: "Jar 包目录路径不合法！",
            detail: "Jar 包产出目录不能包含非法字符（Maven 项目默认填 target，Gradle 填 build/libs）。",
        };
    }

    // --build-arg lines check
    const rawLines = (d.buildArgsText || "").split(/\r?\n/);
    for (let i = 0; i < rawLines.length; i++) {
        const line = rawLines[i].trim();
        if (!line || line.startsWith("#")) continue;
        if (line.startsWith("--build-arg")) {
            const fixedLines = rawLines.map((l) =>
                l.trim().startsWith("--build-arg")
                    ? l.trim().replace(/^--build-arg\s*=?\s*/, "")
                    : l,
            );
            return {
                fieldId: "p-buildargs",
                emoji: "🧩",
                title: `构建参数第 ${i + 1} 行不用写 --build-arg！`,
                detail: "系统会自动帮你拼接 --build-arg，每行直接写 KEY=VALUE 就行啦~",
                fixLabel: "✨ 一键去掉前缀",
                fixedValue: fixedLines.join("\n"),
            };
        }
        const eqIdx = line.indexOf("=");
        const key = eqIdx >= 0 ? line.slice(0, eqIdx) : line;
        if (!RE_BUILD_ARG_KEY.test(key)) {
            return {
                fieldId: "p-buildargs",
                emoji: "🧩",
                title: `构建参数第 ${i + 1} 行格式打结啦！`,
                detail: `参数名「${key}」不合法（等号前不能有空格，只能用字母/数字/下划线，例如 JAR_FILE=app.jar）。`,
            };
        }
    }

    // Bind container / service target check
    const bind = d.bindContainerName.trim();
    if (bind && /\s/.test(bind)) {
        const fixed = bind.replace(/\s+/g, "");
        return {
            fieldId: "p-bindcontainer",
            emoji: "🎯",
            title: "匹配目标里也混进了空格！",
            detail: `容器名 / 服务名 / 镜像 Tag「${bind}」不能包含空格，否则构建完找不到要替换的对象哦~`,
            fixLabel: `✨ 一键改为 ${fixed}`,
            fixedValue: fixed,
        };
    }

    return null;
}

export function clearFieldInvalidHighlights(scope: ParentNode = document) {
    scope.querySelectorAll(".fun-field-invalid").forEach((el) => {
        el.classList.remove("fun-field-invalid");
    });
}

export function shakeAndFocusField(fieldId: string) {
    clearFieldInvalidHighlights();
    const el = document.getElementById(fieldId) as HTMLInputElement | HTMLTextAreaElement | null;
    if (!el) return;
    // Force animation reflow so repeated clicks always wiggle!
    void el.offsetWidth;
    el.classList.add("fun-field-invalid");
    el.focus();
    el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    el.addEventListener(
        "input",
        () => el.classList.remove("fun-field-invalid"),
        { once: true },
    );
}

/**
 * Renders a lively animated emoji mascot banner inside a form error container,
 * optionally with a 1-click auto-fix button!
 */
export function renderFunErrorBanner(
    hostEl: HTMLElement,
    issue: ValidationIssue,
    onAutoFix?: (fieldId: string, fixedValue: string) => void,
) {
    hostEl.classList.remove("hidden", "fun-error-card");
    void hostEl.offsetWidth; // trigger fresh pop-in animation
    hostEl.classList.add("fun-error-card");

    hostEl.innerHTML = `
        <span class="fun-error-emoji" aria-hidden="true">${escapeHtml(issue.emoji)}</span>
        <div class="fun-error-content">
            <div class="fun-error-title">${escapeHtml(issue.title)}</div>
            <div class="fun-error-detail">${escapeHtml(issue.detail)}</div>
            ${
                issue.fixLabel && issue.fixedValue !== undefined
                    ? `<button type="button" class="fun-error-fix-btn">${escapeHtml(issue.fixLabel)}</button>`
                    : ""
            }
        </div>
    `;

    if (issue.fixLabel && issue.fixedValue !== undefined && onAutoFix) {
        const btn = hostEl.querySelector<HTMLButtonElement>(".fun-error-fix-btn");
        btn?.addEventListener("click", () => {
            onAutoFix(issue.fieldId, issue.fixedValue!);
        });
    }

    if (issue.fieldId) {
        shakeAndFocusField(issue.fieldId);
    }
}

export function pickPlayfulEmojiForBackendError(msg: string): { emoji: string; title: string } {
    if (/Dockerfile/i.test(msg)) return { emoji: "👻", title: "Dockerfile 玩失踪啦！" };
    if (/不存在|找不到|目录/.test(msg)) return { emoji: "🧭", title: "顺着路径找了一圈没发现它~" };
    if (/空格/.test(msg)) return { emoji: "🕵️‍♂️", title: "抓到一个潜伏的空格！" };
    if (/大写/.test(msg)) return { emoji: "🔠", title: "Docker 镜像名不吃大写字母哦！" };
    if (/build-arg|构建参数/.test(msg)) return { emoji: "🧩", title: "构建参数格式有点小问题~" };
    return { emoji: "🚧", title: "构建配置被拦下啦！" };
}

let floatingAlertEl: HTMLDivElement | null = null;
let floatingTimer: ReturnType<typeof setTimeout> | null = null;

export function hideFunPreBuildAlert() {
    if (floatingTimer) {
        clearTimeout(floatingTimer);
        floatingTimer = null;
    }
    if (floatingAlertEl) {
        floatingAlertEl.classList.remove("is-open");
    }
}

/**
 * Floating playful animated mascot card shown when a user clicks "开始构建"
 * on an already-saved project whose config fails validation.
 */
export function showFunPreBuildAlert(
    issue: ValidationIssue,
    onEditClick?: () => void,
) {
    if (!floatingAlertEl) {
        floatingAlertEl = document.createElement("div");
        floatingAlertEl.id = "fun-prebuild-alert";
        floatingAlertEl.className = "fun-prebuild-alert";
        floatingAlertEl.setAttribute("role", "alert");
        document.body.appendChild(floatingAlertEl);
    }
    if (floatingTimer) {
        clearTimeout(floatingTimer);
        floatingTimer = null;
    }

    floatingAlertEl.classList.remove("is-open");
    void floatingAlertEl.offsetWidth;
    floatingAlertEl.innerHTML = `
        <span class="fun-error-emoji fun-error-emoji-lg" aria-hidden="true">${escapeHtml(issue.emoji)}</span>
        <div class="fun-error-content">
            <div class="fun-error-title">${escapeHtml(issue.title)}</div>
            <div class="fun-error-detail">${escapeHtml(issue.detail)}</div>
            <div class="fun-prebuild-actions">
                ${
                    onEditClick
                        ? `<button type="button" class="btn btn-primary btn-xs fun-prebuild-edit">🛠 立即去修改</button>`
                        : ""
                }
                <button type="button" class="btn btn-ghost btn-xs fun-prebuild-close">知道了</button>
            </div>
        </div>
    `;

    floatingAlertEl.querySelector(".fun-prebuild-edit")?.addEventListener("click", () => {
        hideFunPreBuildAlert();
        onEditClick?.();
    });
    floatingAlertEl.querySelector(".fun-prebuild-close")?.addEventListener("click", () => {
        hideFunPreBuildAlert();
    });

    requestAnimationFrame(() => {
        floatingAlertEl?.classList.add("is-open");
    });
}

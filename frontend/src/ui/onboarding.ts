// ============================================================================
// Comprehensive First-Run Onboarding Tours & Interactive "Try-It" Flows
// Powered by driver.js (11 granular beginner-friendly tours across 4 windows)
// ============================================================================

import { driver, type DriveStep, type Driver } from "driver.js";
import "driver.js/dist/driver.css";
import { WindowService } from "../../bindings/omnibench/services";

export type OnboardingWindow = "launcher" | "deploy" | "markdown" | "translator" | "git" | "toolbox";

export type OnboardingTourId =
    | "launcher"
    | "deploy_containers"
    | "deploy_images"
    | "deploy_projects"
    | "deploy_nodes"
    | "deploy_project_modal"
    | "deploy_target_modal"
    | "deploy_sftp"
    | "deploy_toolbox"
    | "deploy_compose"
    | "markdown_sidebar"
    | "markdown_editor_ai"
    | "markdown_immersive"
    | "translator"
    | "git_overview"
    | "git_timeline"
    | "git_staging"
    | "git_submodules"
    | "git_tags"
    | "git_worktrees";

export interface OnboardingTourMeta {
    id: OnboardingTourId;
    window: OnboardingWindow;
    group: string;
    title: string;
    desc: string;
    hasTryIt?: boolean;
}

export const ONBOARDING_TOURS: OnboardingTourMeta[] = [
    // 1. Launcher
    {
        id: "launcher",
        window: "launcher",
        group: "主启动台 (Launcher)",
        title: "主启动台总览",
        desc: "认识三大独立工具窗口、键盘数字快捷键、壁纸赏图与偏好设置入口",
    },
    // 2. Deploy
    {
        id: "deploy_containers",
        window: "deploy",
        group: "容器与多机部署 (Deploy)",
        title: "容器管理与节点切换",
        desc: "快速切换本机/远程服务器、查看容器运行指标、日志、交互终端与批量管理",
    },
    {
        id: "deploy_images",
        window: "deploy",
        group: "容器与多机部署 (Deploy)",
        title: "镜像与磁盘空间",
        desc: "查看 Docker 磁盘占用、清理悬空缓存、拉取/搜索镜像、一键选中闲置镜像与跨节点直传",
    },
    {
        id: "deploy_projects",
        window: "deploy",
        group: "容器与多机部署 (Deploy)",
        title: "构建与发布流水线",
        desc: "了解本机预打包、多服务器并行构建与容器无损替换的完整工作流",
    },
    {
        id: "deploy_nodes",
        window: "deploy",
        group: "容器与多机部署 (Deploy)",
        title: "服务器节点管理",
        desc: "批量测速巡检、YAML 导入导出、协议筛选、星标置顶与添加远程节点",
    },
    {
        id: "deploy_project_modal",
        window: "deploy",
        group: "容器与多机部署 (Deploy)",
        title: "新建构建流水线（含试一试）",
        desc: "手把手讲解技术栈、项目目录、镜像 Tag、打包钩子与自动无损更新，完成后可弹窗试填",
        hasTryIt: true,
    },
    {
        id: "deploy_target_modal",
        window: "deploy",
        group: "容器与多机部署 (Deploy)",
        title: "新建服务器节点（含试一试）",
        desc: "手把手讲解 SSH 隧道与 TCP 2375 区别、账号/私钥认证与测试连接，完成后可弹窗试填",
        hasTryIt: true,
    },
    {
        id: "deploy_sftp",
        window: "deploy",
        group: "容器与多机部署 (Deploy)",
        title: "远程文件管理 (SFTP)",
        desc: "在 SSH 服务器上浏览目录、上传下载、在线编辑配置文件与新建目录",
    },
    {
        id: "deploy_toolbox",
        window: "toolbox",
        group: "开发者小工具箱 (Toolbox)",
        title: "开发者小工具箱",
        desc: "端口查杀、JSON 美化/压缩/AI 修复、Base64 编解码、时间戳转换与进制转换",
    },
    {
        id: "deploy_compose",
        window: "deploy",
        group: "容器与多机部署 (Deploy)",
        title: "Docker Compose 编排管理",
        desc: "对流水线项目的 compose 文件执行 up / down / restart / pull 并实时查看输出",
    },
    // 3. Markdown
    {
        id: "markdown_sidebar",
        window: "markdown",
        group: "沉浸式文档工作台 (Markdown)",
        title: "左侧栏：文件、历史与大纲",
        desc: "自动加载同目录文件与文件夹、路径面包屑跳转、新建/打开/刷新按钮、右键菜单与历史记忆",
    },
    {
        id: "markdown_editor_ai",
        window: "markdown",
        group: "沉浸式文档工作台 (Markdown)",
        title: "编辑排版、AI 优化与文档转译",
        desc: "四种视图模式、草稿自动暂存、AI 全文/局部排版优化、虚拟双语对照与样式保留转译",
    },
    {
        id: "markdown_immersive",
        window: "markdown",
        group: "沉浸式文档工作台 (Markdown)",
        title: "沉浸式阅读与右下角快捷菜单",
        desc: "逐项介绍沉浸模式下右下角悬浮球里的视图切换、正文缩放、搜索、双语、转译与最小化挂起",
    },
    // 4. Translator
    {
        id: "translator",
        window: "translator",
        group: "工程师技术翻译 (Translator)",
        title: "技术翻译器完整指引",
        desc: "语言选择与互换、Google/AI 直译/AI 排版三模式、AI 模型切换感知、随时停止与双模式复制",
    },
    // 5. Git Workbench (4 granular beginner tours)
    {
        id: "git_overview",
        window: "git",
        group: "Git 仓库总控台 (Git)",
        title: "总控台、克隆仓库与左侧拓扑树",
        desc: "认识左侧「仓库/历史」双栏、克隆远程地址、扫描工作区、5 种父子仓徽章、多仓看板与 AI 周报",
    },
    {
        id: "git_timeline",
        window: "git",
        group: "Git 仓库总控台 (Git)",
        title: "提交时间线、Diff 详情与快捷切分支",
        desc: "掌握 Ctrl+B 秒切/新建本地与远程分支、彩色分支泳道图、子仓指针标记与 AI 提交解读",
    },
    {
        id: "git_staging",
        window: "git",
        group: "Git 仓库总控台 (Git)",
        title: "变更暂存、Stash 与 AI 写 Commit",
        desc: "手把手教你暂存/取消暂存/丢弃文件、使用 Stash 暂存箱，以及用全局 AI 自动生成规范提交说明",
    },
    {
        id: "git_submodules",
        window: "git",
        group: "Git 仓库总控台 (Git)",
        title: "子仓库指针同步与按 Hash 批量拉取",
        desc: "讲清父仓 Pull 与子仓偏移原理、一键「Pull + 同步子仓」、Pin 新指针，以及粘贴服务清单按 Hash 批量拉取",
    },
    {
        id: "git_tags",
        window: "git",
        group: "Git 仓库总控台 (Git)",
        title: "Tag 管理与文件历史追溯",
        desc: "创建/删除/推送 Tag，查看单个文件演进历史与逐行 Blame 追责，Cherry-pick 与 Revert 撤销提交",
    },
    {
        id: "git_worktrees",
        window: "git",
        group: "Git 仓库总控台 (Git)",
        title: "Worktree 多工作树并行开发",
        desc: "一个仓库同时检出多个分支到不同目录，创建、锁定与清理 Worktree",
    },
];

const STORAGE_KEY = "omnibench:onboarding-done-v2";
const PENDING_TOUR_KEY = "omnibench:pending-tour-v1";

export type TourNavigator = (tourId: OnboardingTourId) => Promise<void> | void;

let activeDriver: Driver | null = null;
let currentWindowNavigator: TourNavigator | null = null;
let pendingTryItAction: (() => void) | null = null;

export function getCurrentOnboardingWindow(): OnboardingWindow {
    const raw = (document.body.dataset.tool || "").trim();
    if (
        raw === "launcher" ||
        raw === "deploy" ||
        raw === "markdown" ||
        raw === "translator" ||
        raw === "git" ||
        raw === "toolbox"
    ) {
        return raw;
    }
    return "deploy";
}

export function getTourMeta(tourId: OnboardingTourId): OnboardingTourMeta | undefined {
    return ONBOARDING_TOURS.find((t) => t.id === tourId);
}

export function getCompletedTours(): Record<OnboardingTourId, boolean> {
    const base = {} as Record<OnboardingTourId, boolean>;
    for (const t of ONBOARDING_TOURS) {
        base[t.id] = false;
    }
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return base;
        const parsed = JSON.parse(raw) as Partial<Record<OnboardingTourId, unknown>>;
        for (const t of ONBOARDING_TOURS) {
            base[t.id] = Boolean(parsed[t.id]);
        }
    } catch {
        // Ignore malformed storage
    }
    return base;
}

function saveCompletedTours(state: Record<OnboardingTourId, boolean>) {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
        // Ignore storage quota errors
    }
}

export function isTourCompleted(tourId: OnboardingTourId): boolean {
    return Boolean(getCompletedTours()[tourId]);
}

export function markTourCompleted(tourId: OnboardingTourId) {
    const cur = getCompletedTours();
    cur[tourId] = true;
    saveCompletedTours(cur);
}

export function resetTours(tourIds: OnboardingTourId[]) {
    const cur = getCompletedTours();
    for (const id of tourIds) {
        cur[id] = false;
    }
    saveCompletedTours(cur);
}

export function registerTourNavigator(nav: TourNavigator) {
    currentWindowNavigator = nav;
}

// ============================================================================
// "Try-It" Interactive Modal (for New Pipeline & New Server Node)
// ============================================================================

export function closeTryItModal() {
    document.getElementById("tour-tryit-modal")?.classList.add("hidden");
    pendingTryItAction = null;
}

export function initTryItModal() {
    const modal = document.getElementById("tour-tryit-modal");
    if (!modal) return;
    document.getElementById("btn-tryit-cancel")?.addEventListener("click", closeTryItModal);
    document.getElementById("btn-tryit-close")?.addEventListener("click", closeTryItModal);
    document.getElementById("btn-tryit-start")?.addEventListener("click", () => {
        const fn = pendingTryItAction;
        closeTryItModal();
        if (fn) fn();
    });
}

function openTryItPrompt(title: string, desc: string, confirmLabel: string, onConfirm: () => void) {
    const modal = document.getElementById("tour-tryit-modal");
    if (!modal) return;
    const titleEl = document.getElementById("tour-tryit-title");
    const descEl = document.getElementById("tour-tryit-desc");
    const startBtn = document.getElementById("btn-tryit-start");
    if (titleEl) titleEl.textContent = title;
    if (descEl) descEl.textContent = desc;
    if (startBtn) startBtn.textContent = confirmLabel;
    pendingTryItAction = onConfirm;
    modal.classList.remove("hidden");
}

function startInteractiveProjectTryIt() {
    const modal = document.getElementById("project-modal");
    if (!modal || modal.classList.contains("hidden")) return;

    // Pre-fill safe generic sample values so beginners immediately understand the format
    const setVal = (id: string, val: string) => {
        const el = document.getElementById(id) as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null;
        if (!el) return;
        if (!el.value.trim()) {
            el.value = val;
            el.dispatchEvent(new Event("input", { bubbles: true }));
            el.dispatchEvent(new Event("change", { bubbles: true }));
        }
    };
    setVal("p-name", "demo-order-service");
    setVal("p-path", "C:\\projects\\order-service");
    setVal("p-image", "order-service:1.0.0");
    setVal("p-buildargs", "JAR_FILE=order-service-1.0.0.jar");

    const steps: DriveStep[] = [
        {
            element: "#p-name",
            popover: {
                title: "① 修改流水线名称（可直接输入）",
                description:
                    "我已帮你填入示例名 demo-order-service。现在就可以直接点进输入框，改成你自己的项目名，然后点「下一步」。",
                side: "bottom",
                align: "start",
            },
        },
        {
            element: "#btn-pick-project-dir",
            popover: {
                title: "② 选择你的本地项目目录",
                description:
                    "点击「浏览目录…」挑选包含 Dockerfile（或 pom.xml / package.json）的本机文件夹，系统会自动识别路径。",
                side: "left",
                align: "center",
            },
        },
        {
            element: "#p-image",
            popover: {
                title: "③ 填写产出镜像 Tag",
                description:
                    "例如 my-service:1.0.0。下方「匹配目标」默认会自动跟随这里的值，方便后续一键无损替换旧容器。",
                side: "bottom",
                align: "start",
            },
        },
        {
            element: '#project-form button[type="submit"]',
            popover: {
                title: "④ 保存或取消体验",
                description:
                    "全部填好后点击「保存流水线」就能立刻在列表中一键构建；如果只是先体验一下，点击左侧「取消」关闭即可，不会保存任何脏数据。",
                side: "top",
                align: "end",
            },
        },
    ];

    runDriverSteps(steps, { interactive: true });
}

function startInteractiveTargetTryIt() {
    const modal = document.getElementById("target-modal");
    if (!modal || modal.classList.contains("hidden")) return;

    const setVal = (id: string, val: string) => {
        const el = document.getElementById(id) as HTMLInputElement | null;
        if (!el) return;
        if (!el.value.trim()) {
            el.value = val;
            el.dispatchEvent(new Event("input", { bubbles: true }));
        }
    };
    setVal("f-name", "dev-server-01");
    setVal("f-host", "192.168.1.100");
    setVal("f-user", "root");

    const steps: DriveStep[] = [
        {
            element: "#f-name",
            popover: {
                title: "① 给服务器起个好记的名字",
                description:
                    "例如「测试环境-01」或「prod-node-1」，可直接在这个框里输入修改，方便在顶部切换栏里快速搜索。",
                side: "bottom",
                align: "start",
            },
        },
        {
            element: "#f-host",
            popover: {
                title: "② 填写服务器 IP 或域名",
                description:
                    "把示例 IP 替换为你真实的远程服务器地址（如内网 IP 或公网域名）。",
                side: "bottom",
                align: "start",
            },
        },
        {
            element: "#f-user",
            popover: {
                title: "③ 填写 SSH 登录账号与密码",
                description:
                    "输入登录用户名（如 root / ubuntu），并在下方输入密码或切换为 SSH 私钥文件。非 root 账号无 docker.sock 权限时也会自动兼容。",
                side: "bottom",
                align: "start",
            },
        },
        {
            element: "#btn-test-connection",
            popover: {
                title: "④ 先「测试连接」，再点「保存节点」",
                description:
                    "强烈建议先点左下角「测试连接」确认网络与 Docker 正常，通过后点右下角「保存节点」即可生效；如果只是体验，点「取消」即可。",
                side: "top",
                align: "start",
            },
        },
    ];

    runDriverSteps(steps, { interactive: true });
}

function maybeTriggerTryItAfterTour(tourId: OnboardingTourId) {
    if (tourId === "deploy_project_modal") {
        openTryItPrompt(
            "🎉 流水线引导完成！要不要现在试一试？",
            "我可以先帮你预填一份通用示例配置，并高亮提示几个必填项，让你直接动手体验填写过程（随时可点取消，不会污染现有配置）。",
            "✨ 试一试，带我填写",
            startInteractiveProjectTryIt,
        );
    } else if (tourId === "deploy_target_modal") {
        openTryItPrompt(
            "🎉 服务器节点引导完成！要不要现在试一试？",
            "我可以先帮你预填一份示例服务器信息，并逐步高亮引导你修改 IP、账号与测试连接（随时可点取消，不会保存无效节点）。",
            "✨ 试一试，带我填写",
            startInteractiveTargetTryIt,
        );
    } else if (tourId === "markdown_sidebar" && !isTourCompleted("markdown_editor_ai")) {
        // Seamlessly continue to the editor/AI/transpile tour on first visit
        window.setTimeout(() => void startOnboarding("markdown_editor_ai", { prepare: true }), 260);
    }
}

// ============================================================================
// Detailed Beginner-Friendly Step Definitions (All 11 Tours)
// ============================================================================

function buildSteps(tourId: OnboardingTourId): DriveStep[] {
    switch (tourId) {
        case "launcher":
            return [
                {
                    popover: {
                        title: "欢迎来到 OmniBench 👋",
                        description:
                            "第一次使用别担心！OmniBench 是一个五合一开发者桌面工作台，把「Docker 多机部署」、「Markdown 文档」、「技术翻译」、「Git 总控台」和「开发者小工具箱」整合在一起。接下来花 30 秒带你认识主界面，随时可点「跳过」。",
                    },
                },
                {
                    element: '[data-tour="launcher-tools"]',
                    popover: {
                        title: "五大独立工具窗口",
                        description:
                            "点击任意卡片都会打开独立的工具窗口，彼此互不干扰、可以同时并排使用。熟练后还可以直接按键盘数字键 1 ~ 5 秒开对应工具（5 = 开发者小工具箱）！",
                        side: "top",
                        align: "center",
                    },
                },
                {
                    element: '[data-tour="launcher-wallpaper"]',
                    popover: {
                        title: "随机壁纸与一键赏图",
                        description:
                            "点击「换壁纸」可以随机发现高清壁纸；点击「欣赏壁纸」会暂时隐去界面面板看完整壁纸（按 ESC 恢复），换壁纸后所有窗口会实时同步。",
                        side: "bottom",
                        align: "end",
                    },
                },
                {
                    element: '[data-tour="launcher-settings"]',
                    popover: {
                        title: "偏好设置 & 随时重温新手引导",
                        description:
                            "点击这里或按 Ctrl+, 可打开偏好设置，统一配置全局 AI 模型、路径缓存与深浅主题。里面还有专属的「新手引导」页面，忘记操作时随时可以重新体验任意模块的引导！",
                        side: "bottom",
                        align: "end",
                    },
                },
            ];

        case "deploy_containers":
            return [
                {
                    popover: {
                        title: "Deploy · 容器管理新手引导",
                        description:
                            "这里是你管理本机和远程 Docker 容器的主战场。哪怕你是第一次用，跟着下面几步就能轻松上手。",
                    },
                },
                {
                    element: "#switcher-trigger",
                    popover: {
                        title: "1. 秒切本机 / 远程服务器",
                        description:
                            "点击这里或按 Ctrl+K 可以模糊搜索并立刻切换到任意已添加的服务器；星标置顶的常用服务器也会直接显示在右侧快捷栏里。",
                        side: "bottom",
                        align: "start",
                    },
                },
                {
                    element: ".primary-nav",
                    popover: {
                        title: "2. 左侧四大功能视图",
                        description:
                            "依次是「容器管理」、「镜像与空间」、「构建流水线」和「服务器节点」。第一次点进每个视图时，都会为你准备对应的专属引导！",
                        side: "right",
                        align: "start",
                    },
                },
                {
                    element: ".sidebar-quick-section",
                    popover: {
                        title: "3. 快捷节点列表与右键菜单",
                        description:
                            "这里会按「本机 → 最近连接 → 置顶」排序显示服务器。点右上角 + 可快速添加新服务器；右键任意节点还能快速断开、编辑、置顶或测速。",
                        side: "right",
                        align: "center",
                    },
                },
                {
                    element: "#view-containers .kpi-strip",
                    popover: {
                        title: "4. 实时运行状态概览",
                        description:
                            "一眼看清当前服务器运行中/已停止的容器数和总 CPU 负载。如果远程服务器配置较低，可点右上角「资源监控」随时暂停 CPU/内存采集。",
                        side: "bottom",
                        align: "center",
                    },
                },
                {
                    element: "#view-containers .filter-bar",
                    popover: {
                        title: "5. 搜索、状态筛选与批量操作",
                        description:
                            "按容器名、镜像或端口快速搜索，或只看「运行中 / 已停止」。勾选下方容器后，右侧会自动弹出「批量删除」工具条；点容器行右侧按钮可直接看实时日志、进交互终端或启停重启。",
                        side: "bottom",
                        align: "start",
                    },
                },
                {
                    element: "#btn-topbar-settings",
                    popover: {
                        title: "6. 偏好设置与引导中心",
                        description:
                            "右上角通用工具栏集成「回到工作台 / 中英切换 / 换壁纸 / 赏图 / 偏好设置」：可设置轮询频率、SSH 连接超时、缓存路径，或在「新手引导」里随时重温任意指引。",
                        side: "bottom",
                        align: "end",
                    },
                },
            ];

        case "deploy_images":
            return [
                {
                    popover: {
                        title: "镜像与磁盘空间引导",
                        description:
                            "这里帮你直观掌握服务器上的 Docker 镜像和磁盘占用，还能零仓库把镜像直接传到另一台机器！",
                    },
                },
                {
                    element: "#view-images .kpi-strip",
                    popover: {
                        title: "1. 磁盘占用四大分类",
                        description:
                            "清楚展示镜像总占用、容器读写层、本地数据卷以及 BuildKit 构建缓存的大小，服务器磁盘告急时一眼定位大头。",
                        side: "bottom",
                        align: "center",
                    },
                },
                {
                    element: "#btn-prune-images",
                    popover: {
                        title: "2. 一键清理悬空镜像与缓存",
                        description:
                            "经常重新打包会产生大量无用的 <none> 镜像和构建缓存，点这里可以安全清理释放磁盘空间。",
                        side: "bottom",
                        align: "end",
                    },
                },
                {
                    element: "#btn-open-hub-search",
                    popover: {
                        title: "3. 拉取镜像 & 仓库搜索",
                        description:
                            "知道完整镜像名可以直接点左侧「拉取镜像」；不确定标签名可以点「仓库搜索」在线检索 Docker Hub 镜像并拉取。",
                        side: "bottom",
                        align: "end",
                    },
                },
                {
                    element: "#btn-select-unused-images",
                    popover: {
                        title: "4. 一键选中未使用 & 镜像快捷操作",
                        description:
                            "点击「一键选中未使用」会自动勾选所有闲置镜像，方便批量删除；在下方镜像列表里，你还可以直接「启动容器」或「跨节点直传」（无需 Harbor/Docker Hub，直接流式同步到另一台服务器）。",
                        side: "bottom",
                        align: "start",
                    },
                },
            ];

        case "deploy_projects":
            return [
                {
                    popover: {
                        title: "构建与发布流水线引导",
                        description:
                            "以前改完代码要手动打包、传服务器、docker build 再重启容器？用这里的流水线可以一键全自动完成！",
                    },
                },
                {
                    element: "#btn-add-project",
                    popover: {
                        title: "1. 新建你的第一条流水线",
                        description:
                            "点击右上角「新建流水线」，支持 Java (Maven/Jar)、Node.js、Python 和通用 Dockerfile 项目。首次点开新建弹窗时，还会有手把手的填写引导和「试一试」体验！",
                        side: "bottom",
                        align: "end",
                    },
                },
                {
                    element: "#view-projects",
                    popover: {
                        title: "2. 多机并行构建 & 无损替换",
                        description:
                            "创建好流水线卡片后，在卡片里勾选 1 台或多台目标服务器即可并行构建；构建完成后可以一键「无损替换」旧容器/Swarm 服务，自动保留原有的挂载卷、端口与环境变量。",
                        side: "top",
                        align: "center",
                    },
                },
            ];

        case "deploy_nodes":
            return [
                {
                    popover: {
                        title: "服务器节点管理引导",
                        description:
                            "如果你要同时维护多台测试机或生产机，这里可以集中管理全部节点的连接、测速和配置备份。",
                    },
                },
                {
                    element: "#btn-ping-all",
                    popover: {
                        title: "1. 一键并发测速巡检",
                        description:
                            "点击后会同时探测所有服务器的网络延迟和 Docker 版本，哪台在线、哪台离线一目了然。",
                        side: "bottom",
                        align: "end",
                    },
                },
                {
                    element: "#btn-nodes-export",
                    popover: {
                        title: "2. 导入 / 导出 YAML 配置",
                        description:
                            "换电脑或者团队共享环境时，可以一键把所有服务器节点导出为 YAML 文件，或直接导入已有配置。",
                        side: "bottom",
                        align: "end",
                    },
                },
                {
                    element: "#btn-nodes-add",
                    popover: {
                        title: "3. 添加远程服务器",
                        description:
                            "点击这里添加新服务器（支持 SSH 隧道和 TCP 2375 直连）。首次点开新建弹窗时，也会有手把手的表单引导和「试一试」体验！",
                        side: "bottom",
                        align: "end",
                    },
                },
                {
                    element: "#view-nodes .filter-bar",
                    popover: {
                        title: "4. 搜索、筛选与星标置顶",
                        description:
                            "节点多时可以按名称/IP 搜索，或按 SSH / TCP 筛选；在下方节点卡片点星标 ★ 即可置顶到顶部快捷切换栏。",
                        side: "bottom",
                        align: "start",
                    },
                },
            ];

        case "deploy_project_modal":
            return [
                {
                    popover: {
                        title: "手把手教你新建构建流水线",
                        description:
                            "别被表单项吓到，其实只需要填 3 个核心信息（名称、本地目录、镜像名）就能跑起来！下面逐项带你认识，看完后还可以点「试一试」亲手填一遍。",
                    },
                },
                {
                    element: "#p-name",
                    popover: {
                        title: "1. 流水线名称 & 右侧技术栈",
                        description:
                            "给流水线起个易懂的名字（如 order-service）。右侧「技术栈类型」选 Java/Node/Python/通用后，会自动匹配对应的默认打包命令与提示。",
                        side: "bottom",
                        align: "start",
                    },
                },
                {
                    element: "#btn-pick-project-dir",
                    popover: {
                        title: "2. 选择项目本机根目录",
                        description:
                            "点「浏览目录…」选中你电脑上的项目文件夹（里面包含 Dockerfile 或源码）。下面的 Dockerfile 相对路径和构建上下文默认就是 Dockerfile 和 . ，一般不用改。",
                        side: "left",
                        align: "center",
                    },
                },
                {
                    element: "#p-image",
                    popover: {
                        title: "3. 产出镜像 Tag & 本机打包钩子",
                        description:
                            "左侧填构建后的镜像名和版本（如 order-service:1.0.0）；右侧「本机打包钩子」会在上传构建前先在你电脑跑打包命令（如 mvn package 或 npm run build），不需要可留空。",
                        side: "bottom",
                        align: "start",
                    },
                },
                {
                    element: "#java-fields",
                    popover: {
                        title: "4. Jar 包目录与「扫描最新 Jar」（Java 专属）",
                        description:
                            "Java 项目打包完常会变更 Jar 版本号。点击「扫描最新 Jar」会自动找出 target 里最新的 .jar 并填入下方构建参数，防止打包时找不到文件。",
                        side: "bottom",
                        align: "start",
                    },
                },
                {
                    element: "#p-buildargs",
                    popover: {
                        title: "5. 构建参数 (--build-arg)",
                        description:
                            "如果你的 Dockerfile 里写了 ARG（比如 ARG JAR_FILE），这里每行填一个 KEY=VALUE，构建时会自动透传进去。",
                        side: "top",
                        align: "start",
                    },
                },
                {
                    element: "#p-bindcontainer",
                    popover: {
                        title: "6. 匹配目标与自动无损更新",
                        description:
                            "默认自动跟随上面的镜像 Tag。如果勾选右侧「构建成功后自动无损更新/启动」，镜像一打完就会自动替换服务器上的同名容器或 Swarm 服务，省心到底！",
                        side: "top",
                        align: "start",
                    },
                },
            ];

        case "deploy_target_modal":
            return [
                {
                    popover: {
                        title: "手把手教你添加远程服务器",
                        description:
                            "只需 30 秒就能把远程 Linux 服务器接入 OmniBench。看完每一步后，同样可以点「试一试」动手体验！",
                    },
                },
                {
                    element: "#f-name",
                    popover: {
                        title: "1. 节点显示名称",
                        description:
                            "给这台服务器起个好分辨的名字，比如「测试环境-45」或「prod-api-01」，后面在顶部切换栏里会直接显示这个名字。",
                        side: "bottom",
                        align: "start",
                    },
                },
                {
                    element: "#f-conn",
                    popover: {
                        title: "2. 选择连接协议（SSH vs TCP 2375）",
                        description:
                            "推荐使用默认的「SSH 隧道」：支持容器管理、交互终端和流式构建，且会自动兼容非 root 用户无 docker.sock 权限的问题。如果服务器开放了 2375 端口且没有 SSH 账号，可切换为「TCP 直连 2375」。",
                        side: "bottom",
                        align: "start",
                    },
                },
                {
                    element: "#f-host",
                    popover: {
                        title: "3. 主机 IP / 域名",
                        description:
                            "输入远程服务器的 IP 地址（例如 192.168.1.100）或域名。",
                        side: "bottom",
                        align: "start",
                    },
                },
                {
                    element: "#ssh-fields",
                    popover: {
                        title: "4. SSH 端口、用户名与认证方式",
                        description:
                            "默认端口 22，填好登录用户名后，可以选择「账号密码」或「SSH 私钥文件」登录，点密码框右侧小眼睛还能查看明文核对。",
                        side: "top",
                        align: "start",
                    },
                },
                {
                    element: "#btn-test-connection",
                    popover: {
                        title: "5. 先测试连接，再保存节点",
                        description:
                            "填完后强烈建议先点左下角「测试连接」，看到绿色连通提示后再点右下角「保存节点」，确保万无一失！",
                        side: "top",
                        align: "start",
                    },
                },
            ];

        case "deploy_sftp":
            return [
                {
                    popover: {
                        title: "远程文件管理 (SFTP) 引导",
                        description:
                            "部署完服务经常要上服务器改 nginx 配置、看日志、传文件？这里不用开 Xftp/WinSCP，直接连上你配置好的 SSH 节点就能操作！",
                    },
                },
                {
                    element: "#sftp-breadcrumb",
                    popover: {
                        title: "1. 路径面包屑导航",
                        description:
                            "顶部的每一级目录名都可以点击跳转，就像网页链接一样。默认从根目录 / 开始浏览，点文件名即可打开。",
                        side: "bottom",
                        align: "start",
                    },
                },
                {
                    element: "#btn-sftp-upload",
                    popover: {
                        title: "2. 上传 / 新建 / 刷新",
                        description:
                            "「上传文件」把本机文件传到当前远程目录；「新建目录」支持一次创建多级路径（如 logs/2026）；行内的 ⬇ 按钮把远程文件下载到本机后自动打开所在文件夹。",
                        side: "bottom",
                        align: "end",
                    },
                },
                {
                    element: "#sftp-table-card",
                    popover: {
                        title: "3. 在线编辑与删除",
                        description:
                            "点文件名或 ✏️ 图标会打开编辑器（支持 Ctrl+S 保存回服务器，适合 2MB 内的配置文件）；🗑 删除目录会递归清空，请务必确认路径！注意：文件管理仅支持 SSH 协议节点。",
                        side: "top",
                        align: "center",
                    },
                },
            ];

        case "deploy_toolbox":
            return [
                {
                    popover: {
                        title: "开发者小工具箱引导",
                        description:
                            "日常开发最常遇到的小问题，不用再去百度/开终端拼命令，这里一键搞定！整个工具箱是独立窗口，可从主启动台按数字键 5 秒开。",
                    },
                },
                {
                    element: '[data-tour="tb-tabs"]',
                    popover: {
                        title: "1. 顶部标签页切换工具",
                        description:
                            "工具箱共 5 个工具：端口查杀、JSON、Base64、时间戳、进制转换。点击任意标签页即可切换，每次专注一个工具，界面清爽不拥挤。",
                        side: "bottom",
                        align: "center",
                    },
                },
                {
                    element: '[data-tb-tab="port"]',
                    popover: {
                        title: "2. 端口占用查杀",
                        description:
                            "输入 8080 点「查找占用」，立即看到是谁占了这个端口（协议、PID、进程名、内存），点「结束进程」一键 taskkill /F /T。启动服务报「port already in use」时最有用！留空则列出全部监听端口。",
                        side: "bottom",
                        align: "start",
                    },
                },
                {
                    element: '[data-tb-tab="json"]',
                    popover: {
                        title: "3. JSON 美化 / 压缩 / ✨ AI 修复",
                        description:
                            "粘贴接口返回的 JSON 点「美化」变可读格式，点「压缩成一行」方便传输对比。语法错误会明确提示，并出现「✨ AI 修复」按钮——点一下就调用全局 AI 智能修复语法错误（只修语法，不动数据）。",
                        side: "bottom",
                        align: "start",
                    },
                },
                {
                    element: '[data-tb-tab="base64"]',
                    popover: {
                        title: "4. Base64 编解码",
                        description:
                            "完整支持中文与 Emoji 的 UTF-8 Base64 编解码，修 Token、调试接口必用；解码自动兼容 URL 安全变体（- 和 _）。",
                        side: "bottom",
                        align: "start",
                    },
                },
                {
                    element: '[data-tb-tab="ts"]',
                    popover: {
                        title: "5. 时间戳双向转换",
                        description:
                            "输入 Unix 时间戳自动识别秒/毫秒，给出本地时间（含星期）与 ISO 格式；下方日期选择器可以反向查出时间戳；「当前时间戳」一键取现在时刻并复制。",
                        side: "bottom",
                        align: "start",
                    },
                },
                {
                    element: '[data-tb-tab="radix"]',
                    popover: {
                        title: "6. 进制转换",
                        description:
                            "输入数值选好进制，一次给出 2/8/10/16 四种表示，支持负数与小数，写位运算、看内存地址时很顺手。",
                        side: "bottom",
                        align: "start",
                    },
                },
            ];

        case "markdown_sidebar":
            return [
                {
                    popover: {
                        title: "Markdown · 左侧栏与文件管理引导",
                        description:
                            "Markdown 工作台专门为阅读和整理技术文档打造。先花半分钟认识左侧栏的所有实用功能！",
                    },
                },
                {
                    element: ".md-side-tabs",
                    popover: {
                        title: "1. 文件 / 历史 / 大纲 三标签切换",
                        description:
                            "「文件」浏览当前目录文档；「历史」自动记住最近 10 篇文档以及你上次的视图模式（分栏/纯编辑/纯阅读/沉浸）和精确行号；「大纲」自动提取标题目录，点击秒跳对应章节。",
                        side: "right",
                        align: "start",
                    },
                },
                {
                    element: "#md-path-bar",
                    popover: {
                        title: "2. 智能路径面包屑（支持点击 & 手动编辑）",
                        description:
                            "打开任意单个 .md 文件时，左侧会自动加载同目录下的所有文件和子文件夹！你可以点左上箭头返回上一级、点击任意上级目录名跳转，也可以点右侧铅笔图标（或双击）直接修改/粘贴路径回车直达。",
                        side: "right",
                        align: "start",
                    },
                },
                {
                    element: ".md-folder-actions",
                    popover: {
                        title: "3. 左侧四个快捷文件按钮",
                        description:
                            "从左到右依次是：① 新建空白 .md 文档（Ctrl+S 保存时可选择存入当前目录或另选目录）；② 打开单个 .md 文件；③ 打开/切换文件夹；④ 重新扫描刷新当前目录。",
                        side: "right",
                        align: "start",
                    },
                },
                {
                    element: "#md-file-filter",
                    popover: {
                        title: "4. 快速筛选文件名",
                        description:
                            "目录里文档很多时，在这里输入关键字即可实时过滤文件。列表默认将文件夹排在文件上方，且均按最后修改时间倒序排列，双击文件夹可进入下一层。",
                        side: "right",
                        align: "start",
                    },
                },
                {
                    element: "#md-files-list",
                    popover: {
                        title: "5. 右键文件的 5 大实用功能",
                        description:
                            "在左侧文件列表里对着任意 .md 文件点鼠标右键，可以一键执行：① 📄 转译此文档（生成保留样式的译文 .md）；② ✏ 重命名；③ 📂 在资源管理器中显示（精准定位并高亮选中文件）；④ 📋 复制完整路径；⑤ 🗑 删除文件。",
                        side: "right",
                        align: "center",
                    },
                },
            ];

        case "markdown_editor_ai":
            return [
                {
                    popover: {
                        title: "Markdown · 编辑、AI 优化与文档转译",
                        description:
                            "认识完左侧栏，再来看看顶部工具栏和编辑区里最常用的高效功能！",
                    },
                },
                {
                    element: ".md-toolbar-left",
                    popover: {
                        title: "1. 文档新建、打开与保存",
                        description:
                            "支持新建、打开单个 .md、打开文件夹、保存（Ctrl+S）与另存为。贴心特性：如果你编辑了一半就切换去看别的文件，未保存的草稿会自动暂存，切回来不会丢！",
                        side: "bottom",
                        align: "start",
                    },
                },
                {
                    element: ".md-toolbar-center .segmented",
                    popover: {
                        title: "2. 四种视图模式随时切换",
                        description:
                            "「分栏编辑」左写右看实时同步；「纯编辑」专注码字；「纯阅读」干净排版（支持点击 Mermaid 图表全屏缩放）；「沉浸式」隐藏顶部干扰栏，给你超大阅读写作空间。",
                        side: "bottom",
                        align: "center",
                    },
                },
                {
                    element: "#md-btn-ai-optimize-all",
                    popover: {
                        title: "3. ✨ AI 全文优化 & 局部右键优化（可随时停止）",
                        description:
                            "点击会先弹出 AI 模型确认与 5 秒测速框，确认后调用全局 AI 美化整篇文档排版（支持 Ctrl+Z 撤销）；执行期间按钮会变为红色「■ 停止优化」，随时可中断取消！在编辑区选中某段文字后右键，也可进行局部 AI 优化。",
                        side: "bottom",
                        align: "end",
                    },
                },
                {
                    element: ".md-trans-group",
                    popover: {
                        title: "4. 🌐 虚拟双语译文（不修改原文件）",
                        description:
                            "读英文文档神器！点击会在每个段落下方追加双语译文，完全不会改动原始 .md 文件。勾选右侧「✨ AI」会先确认 AI 模型再精翻，翻译途中再次点击可随时停止并关闭。",
                        side: "bottom",
                        align: "end",
                    },
                },
                {
                    element: "#md-btn-export-trans",
                    popover: {
                        title: "5. 📄 转译并生成新文档（支持后台与随时停止）",
                        description:
                            "选择 Google 或 AI 引擎转译整篇文档，严格保留表格、列表、标题与代码块样式并生成新 .md 文件；转译期间可最小化到右下角后台运行，也可随时点红色「■ 停止转译」立即取消！",
                        side: "bottom",
                        align: "end",
                    },
                },
                {
                    element: "#md-btn-image-hint",
                    popover: {
                        title: "6. 🖼 截图即贴：图片自动内嵌",
                        description:
                            "把截图直接 Ctrl+V 粘贴到编辑区，或把图片文件拖进窗口，会自动以 Base64 内嵌到文档中——单个 .md 文件自带全部图片，拷到任何电脑都能完整显示（上限 8MB）。",
                        side: "bottom",
                        align: "end",
                    },
                },
                {
                    element: "#md-btn-export-html",
                    popover: {
                        title: "7. 📤 导出 HTML / 打印成 PDF",
                        description:
                            "「导出 HTML」生成样式内联的独立网页文件，发给谁都能直接双击打开；「打印 / PDF」调起系统打印对话框，选择「另存为 PDF」即可把文档存成 PDF（自动分页，代码块与表格不会被拦腰截断）。",
                        side: "bottom",
                        align: "start",
                    },
                },
            ];

        case "markdown_immersive":
            return [
                {
                    popover: {
                        title: "沉浸式模式 & 右下角快捷菜单引导",
                        description:
                            "进入沉浸模式后，顶部工具栏会自动收起让你专注阅读和写作；所有高频功能都收纳在右下角的悬浮按钮和展开菜单里！",
                    },
                },
                {
                    element: "#md-fab-orb",
                    popover: {
                        title: "1. 右下角沉浸控制悬浮球",
                        description:
                            "平时鼠标悬停或点击这个圆球，就能展开完整的沉浸快捷菜单；按键盘 ESC 也可以随时退出沉浸模式。",
                        side: "left",
                        align: "end",
                    },
                },
                {
                    element: "#md-dock-group-views",
                    popover: {
                        title: "2. 视图模式快速切换",
                        description:
                            "不用退出沉浸模式，直接在这里就能在「分栏」、「纯编辑」和「纯阅读」三种视图间自由切换。",
                        side: "left",
                        align: "start",
                    },
                },
                {
                    element: "#md-dock-group-font",
                    popover: {
                        title: "3. 正文字号缩放（A- / 100% / A+）",
                        description:
                            "字太小或太大？点 A- / A+ 无级调整阅读字号，点中间百分比数字一键恢复 100% 默认大小。",
                        side: "left",
                        align: "center",
                    },
                },
                {
                    element: "#md-dock-group-utils",
                    popover: {
                        title: "4. 阅读与编辑辅助四件套",
                        description:
                            "包含「文档内搜索 (Ctrl+F)」、「隐藏/显示左侧栏」、「回到顶部」以及「复制全文」四个高频动作，长文档阅读尤其顺手。",
                        side: "left",
                        align: "center",
                    },
                },
                {
                    element: "#md-dock-group-trans",
                    popover: {
                        title: "5. 一键双语对照与转译导出",
                        description:
                            "沉浸模式下照样可以一键开启「Google 虚拟双语」、「AI 虚拟双语」，或者点击「转译导出」把整篇文档翻译生成新 .md 文件。",
                        side: "left",
                        align: "center",
                    },
                },
                {
                    element: "#md-dock-group-bottom",
                    popover: {
                        title: "6. 深浅主题、最小化挂起与退出",
                        description:
                            "最底部支持一键切换深/浅色主题；点「最小化」可以先把文档挂起到右下角小胶囊，去忙别的事再一键恢复；点「退出沉浸」或按 ESC 回到常规界面。",
                        side: "left",
                        align: "end",
                    },
                },
            ];

        case "translator":
            return [
                {
                    popover: {
                        title: "Translator · 工程师技术翻译引导",
                        description:
                            "专为读技术文档、看报错日志、写注释与 Jira 汇报打造！粘贴即译、保留代码标识符，30 秒带你熟悉全部按钮。",
                    },
                },
                {
                    element: '[data-tour="tr-langs"]',
                    popover: {
                        title: "1. 语言选择与一键互换",
                        description:
                            "左侧默认「自动检测」源语言，右侧选目标语言（支持中/英/日/韩/德/法搜索筛选），点中间双向箭头可以一键互换语言并重新翻译。",
                        side: "bottom",
                        align: "start",
                    },
                },
                {
                    element: '[data-tour="tr-modes"]',
                    popover: {
                        title: "2. 三种翻译引擎模式",
                        description:
                            "「Google」免费高速，适合日常速览；「AI 直译」调用全局 AI 精准翻译技术术语；「AI 排版」不仅精准翻译，还会自动加粗重点并用反引号包裹代码标识符，读起来极其舒服！",
                        side: "bottom",
                        align: "center",
                    },
                },
                {
                    element: '[data-tour="tr-ai-settings"]',
                    popover: {
                        title: "3. AI 设置 & 模型切换智能感知",
                        description:
                            "点击这里配置全局 AI 模型与 API Key。如果你在翻译器里切换了新的 AI 模型，关闭配置弹窗时会自动停止旧翻译并询问你是否用新模型重译当前文本！",
                        side: "bottom",
                        align: "end",
                    },
                },
                {
                    element: '[data-tour="tr-input-actions"]',
                    popover: {
                        title: "4. 输入即译 & 随时停止翻译",
                        description:
                            "在上方输入框粘贴或输入内容会自动翻译，也可按 Ctrl+Enter 立即翻译。AI 翻译耗时较长时，右下角按钮会变成红色「停止翻译」，随时可以一键中断。",
                        side: "top",
                        align: "end",
                    },
                },
                {
                    element: '[data-tour="tr-output-actions"]',
                    popover: {
                        title: "5. 排版/源码切换与双模式复制",
                        description:
                            "在「AI 排版」模式下，你可以点「看源码 / 看排版」切换视图，还能分别一键「复制纯文本」（自动去掉星号反引号）或「复制 Markdown」（保留格式直接贴 Jira/GitHub/飞书）！",
                        side: "bottom",
                        align: "end",
                    },
                },
                {
                    element: '[data-tour="tr-glossary-btn"]',
                    popover: {
                        title: "6. 📖 术语表：固定译法，团队统一",
                        description:
                            "把团队常用术语（如 k8s → Kubernetes、灰度发布 → Canary Release）录入术语表后，AI 直译 / AI 排版 / 文档转译都会强制套用固定译法，再也不会同一个词翻出好几个版本！按需注入提示词，不生效于 Google 引擎。",
                        side: "bottom",
                        align: "end",
                    },
                },
            ];

        case "git_overview":
            return [
                {
                    popover: {
                        title: "欢迎使用 OmniBench · Git 仓库总控台 👋",
                        description:
                            "直接读取本机项目目录（零拷贝、100% 兼容系统 SSH 与凭证管理），启动时直接从缓存秒开，不会自动耗时全量扫描。下面 4 步带你快速上手！",
                    },
                },
                {
                    element: '[data-tour="git-sidebar-actions"]',
                    popover: {
                        title: "1. 添加或克隆仓库的 5 个入口",
                        description:
                            "①「克隆」输入远程 HTTPS/SSH 地址拉取新仓库（自动递归子仓，单仓会自动跳过无副作用）；②「扫描目录」选一个总文件夹自动发现仓库；③「单仓」添加单个文件夹；④ 向上箭头可一键从 Deploy 流水线导入；⑤ 最右侧刷新图标由你主动触发全量重扫。",
                        side: "right",
                        align: "start",
                    },
                },
                {
                    element: '[data-tour="git-sidebar-tabs"]',
                    popover: {
                        title: "2. 仓库树 vs 最近历史（随时来回切换）",
                        description:
                            "「仓库」标签按目录展示仓库。只有 Git 子模块及其父仓会显示对应徽章，嵌套仓库与 Worktree（WT）单独标识。右键任意仓库可置顶、快速切分支或单独刷新；「历史」标签自动记住最近看过的 15 个仓库，点一下秒切回去！",
                        side: "right",
                        align: "start",
                    },
                },
                {
                    element: '[data-tour="git-overview"]',
                    popover: {
                        title: "3. 多仓总览看板、按 Hash 拉取与 AI 周报",
                        description:
                            "这里汇总所有仓库的状态，支持「全部 Fetch」、「一键安全 Pull（自动跳过脏仓）」、「📋 按 Hash 清单拉取」（粘贴远端服务表批量对齐版本）以及「✨ AI 周报 / PR 总结」。点击任意仓库即可进入时间线和提交操作！",
                        side: "left",
                        align: "start",
                    },
                },
            ];

        case "git_timeline":
            return [
                {
                    popover: {
                        title: "提交时间线 & 快捷切分支引导",
                        description:
                            "点进任意仓库后，默认进入提交时间线视图，既能直观看到分支合并历史，也能一键切换/新建分支。",
                    },
                },
                {
                    element: '[data-tour="git-repo-actions"]',
                    popover: {
                        title: "1. 顶部快捷操作栏（Ctrl+B 秒切分支）",
                        description:
                            "左侧支持一键「← 返回上一个仓库」；点击分支按钮或按 Ctrl+B 可搜索切换本地/远程分支，或在顶部框里直接输入新分支名按 Enter 秒建！右侧提供 Fetch、Pull、Push，父仓库还会额外显示「Pull + 同步子仓」按钮。",
                        side: "bottom",
                        align: "start",
                    },
                },
                {
                    element: '[data-tour="git-timeline"]',
                    popover: {
                        title: "2. 彩色分支时间线 & 右侧提交详情",
                        description:
                            "左侧用彩色泳道展示分支与合并线，标注 HEAD / 分支 / Tag 和「🔗 子仓指针」变动；点击任意提交，右侧会立刻展开改动文件列表与彩色 Diff，还能点「✨ AI 解读」看懂复杂提交，或「切新分支」从历史节点拉出新分支。",
                        side: "top",
                        align: "center",
                    },
                },
            ];

        case "git_staging":
            return [
                {
                    popover: {
                        title: "变更暂存、Stash 与 AI 写 Commit 引导",
                        description:
                            "不用再背 git add / git reset / git stash 命令，所有提交前的准备工作都在这一页可视化完成！",
                    },
                },
                {
                    element: '[data-tour="git-staging"]',
                    popover: {
                        title: "暂存区、Stash 暂存箱与 AI 自动写提交说明",
                        description:
                            "左上「已暂存」是即将提交的文件，左下「未暂存」可悬停点 + 暂存或 ↩ 丢弃改动；点「Stash」可以把半成品改动临时存起来去切分支。下方点「✨ AI 生成 Commit」会自动读 Diff 生成规范提交信息，最后点「提交」或「提交并推送」即可！",
                        side: "top",
                        align: "center",
                    },
                },
            ];

        case "git_submodules":
            return [
                {
                    popover: {
                        title: "子仓库指针 Pin & 按 Hash 批量拉取引导",
                        description:
                            "专门解决父子 Submodule 仓库最头疼的「指针偏移」和「对齐远端测试环境版本」问题！",
                    },
                },
                {
                    element: '[data-tour="git-submodules"]',
                    popover: {
                        title: "告别难记的 submodule 命令",
                        description:
                            "① 顶部「父仓 Pull + 递归同步子仓」一步拉取父仓并把所有子仓切到最新指针；② 表格里可清晰对比每个子仓「当前 Commit」与「父仓锁定 Pin」，支持单点「Pin 新指针到父仓」、「对齐父仓」或「# 按 Hash 拉取」；③ 点「📋 粘贴清单按 Hash 拉取」可直接粘贴远端服务表，用本地或 AI 解析后批量按 Hash 拉取对齐！",
                        side: "top",
                        align: "center",
                    },
                },
            ];

        case "deploy_compose":
            return [
                {
                    popover: {
                        title: "Docker Compose 编排管理引导",
                        description:
                            "项目里有 docker-compose.yml？不用再 SSH 上服务器敲 compose 命令，这里选好服务器和目录一键执行，输出实时显示在右侧部署工作台，随时可停止！",
                    },
                },
                {
                    element: "#compose-action",
                    popover: {
                        title: "1. 选择要执行的编排操作",
                        description:
                            "up 启动（-d 后台）、down 停止并移除、restart 重启、stop/start 暂停与恢复、pull 拉取最新镜像、logs 查看最近日志。每个操作下方都有中文说明，危险操作（down）会先弹窗确认。",
                        side: "bottom",
                        align: "start",
                    },
                },
                {
                    element: "#compose-path",
                    popover: {
                        title: "2. 填写项目根目录",
                        description:
                            "填写 Compose 文件所在目录（从流水线卡片点 📚 图标进入会自动带入项目路径）。Compose 文件名留空时 Docker 会自动识别 docker-compose.yml / compose.yaml。",
                        side: "bottom",
                        align: "start",
                    },
                },
                {
                    element: "#compose-build-row",
                    popover: {
                        title: "3. 可选：up 时重新构建镜像",
                        description:
                            "勾选「附带 --build」后，up 会先按 Dockerfile 重新构建镜像再启动服务，适合刚改完代码的发布场景。只对 up 操作生效。",
                        side: "top",
                        align: "start",
                    },
                },
                {
                    element: "#compose-cmd-preview",
                    popover: {
                        title: "4. 执行前确认命令预览",
                        description:
                            "这里会实时显示最终将在目标服务器上执行的完整 docker compose 命令，确认无误后点「▶ 运行」，输出会流式打印到右侧部署工作台标签页。",
                        side: "top",
                        align: "start",
                    },
                },
            ];

        case "git_tags":
            return [
                {
                    popover: {
                        title: "Tag 管理与文件追溯引导",
                        description:
                            "发布版本要打 Tag？排查「这行代码是谁改的」？这一页全搞定：左边管理版本标签，右边追溯任意文件的演进历史！",
                    },
                },
                {
                    element: '[data-tour="git-tags"]',
                    popover: {
                        title: "1. Tag 标签管理",
                        description:
                            "输入名称（如 v1.2.0）点「创建」，填附注说明则生成带作者时间的附注 Tag；创建后点行内 ⬆ 推送到 origin，队友才能看到；「推送全部」一键上传所有本地 Tag。⚠ 删除 Tag 只删本地，不影响远端。",
                        side: "right",
                        align: "start",
                    },
                },
                {
                    element: '[data-tour="git-file-trail"]',
                    popover: {
                        title: "2. 文件追溯：历史 + Blame",
                        description:
                            "输入仓库内相对路径（或点上方「当前有改动」的文件）点「追溯」：「提交历史」用 git log --follow 列出改过此文件的所有提交（文件改名也能追踪，点任意一条可直接跳到该提交详情）；「逐行 Blame」显示每一行最后是谁在哪次提交改的。",
                        side: "left",
                        align: "start",
                    },
                },
                {
                    element: '[data-tour="git-autofetch"]',
                    popover: {
                        title: "3. 顶栏的「自动拉取」",
                        description:
                            "开启后 OmniBench 在后台按设定间隔自动 git fetch 所有仓库（只更新远端信息，不动你的工作区），发现落后时在这里亮红点提醒你手动 Pull。",
                        side: "bottom",
                        align: "start",
                    },
                },
            ];

        case "git_worktrees":
            return [
                {
                    popover: {
                        title: "Worktree 多工作树引导",
                        description:
                            "还在为「改 bug 时不敢切分支打断现有开发」发愁？git worktree 让同一个仓库同时检出多个分支到不同文件夹，互不干扰！",
                    },
                },
                {
                    element: '[data-tour="git-worktrees"]',
                    popover: {
                        title: "Worktree 全流程",
                        description:
                            "顶部显示主工作区当前分支；下方填写目标目录（可点「浏览」选文件夹）、可选填新分支名与起点（分支/Tag/Hash）后点「创建」，即在新目录检出一份独立工作区。行内 🔒 锁定防误删，🗑 删除时若工作树有未提交改动会询问是否强制。随时点「在资源管理器中打开」直达对应目录。",
                        side: "top",
                        align: "center",
                    },
                },
            ];
    }
}

function isElementVisible(selector: string): boolean {
    const el = document.querySelector<HTMLElement>(selector);
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 && rect.height <= 0) return false;
    const style = window.getComputedStyle(el);
    return style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0";
}

function runDriverSteps(
    rawSteps: DriveStep[],
    opts: {
        tourId?: OnboardingTourId;
        interactive?: boolean;
        onFinishedNaturally?: () => void;
    } = {},
) {
    if (activeDriver) {
        try {
            activeDriver.destroy();
        } catch {
            // Ignore cleanup error
        }
        activeDriver = null;
    }

    const steps = rawSteps.filter((step) => {
        if (!step.element || typeof step.element !== "string") return true;
        return isElementVisible(step.element);
    });
    if (steps.length === 0) return;

    let skippedByUser = false;
    let finishedNaturally = false;

    const drv = driver({
        showProgress: true,
        progressText: "{{current}} / {{total}}",
        allowClose: true,
        smoothScroll: true,
        stagePadding: 6,
        stageRadius: 10,
        overlayOpacity: opts.interactive ? 0.36 : 0.52,
        disableActiveInteraction: !opts.interactive,
        popoverClass: "omnibench-tour-popover",
        nextBtnText: "下一步 →",
        prevBtnText: "← 上一步",
        doneBtnText: opts.interactive ? "我知道了" : "完成引导",
        steps,
        onNextClick: (_el, _step, { driver: d }) => {
            if (!d.hasNextStep()) {
                finishedNaturally = true;
                d.destroy();
            } else {
                d.moveNext();
            }
        },
        onPopoverRender: (popover, { driver: d }) => {
            const skipBtn = document.createElement("button");
            skipBtn.type = "button";
            skipBtn.className = "omnibench-tour-skip-btn";
            skipBtn.textContent = "跳过";
            skipBtn.title = "跳过本次引导（随时可在偏好设置 → 新手引导中重新体验）";
            skipBtn.addEventListener("click", () => {
                skippedByUser = true;
                if (opts.tourId) markTourCompleted(opts.tourId);
                d.destroy();
            });
            popover.footerButtons.insertBefore(skipBtn, popover.footerButtons.firstChild);
        },
        onDestroyed: () => {
            if (opts.tourId) {
                markTourCompleted(opts.tourId);
            }
            if (opts.tourId === "markdown_immersive") {
                const dock = document.getElementById("md-immersive-dock");
                dock?.classList.remove("tour-pin-open", "is-open");
            }
            if (activeDriver === drv) {
                activeDriver = null;
            }
            if (finishedNaturally && !skippedByUser && opts.onFinishedNaturally) {
                window.setTimeout(opts.onFinishedNaturally, 140);
            }
        },
    });

    activeDriver = drv;
    drv.drive();
}

export async function startOnboarding(tourId: OnboardingTourId, opts?: { prepare?: boolean }) {
    if (opts?.prepare && currentWindowNavigator) {
        await currentWindowNavigator(tourId);
        await new Promise((r) => window.setTimeout(r, 280));
    }
    if (tourId === "markdown_immersive") {
        const dock = document.getElementById("md-immersive-dock");
        dock?.classList.add("is-open", "tour-pin-open");
        await new Promise((r) => window.setTimeout(r, 60));
    }

    const steps = buildSteps(tourId);
    runDriverSteps(steps, {
        tourId,
        onFinishedNaturally: () => maybeTriggerTryItAfterTour(tourId),
    });
}

export function maybeStartOnboarding(
    tourId: OnboardingTourId,
    opts: { delayMs?: number; allowOverModal?: boolean } = {},
) {
    if (isTourCompleted(tourId)) return;
    const delayMs = opts.delayMs ?? 480;
    window.setTimeout(() => {
        if (isTourCompleted(tourId)) return;
        if (activeDriver) return;
        if (!opts.allowOverModal) {
            const openModal = document.querySelector(".modal-overlay:not(.hidden)");
            if (openModal) return;
        }
        void startOnboarding(tourId);
    }, delayMs);
}

// ============================================================================
// Cross-Window Deep Jump (from Preferences -> 新手引导 -> "▶ 立即体验")
// ============================================================================

interface PendingTourPayload {
    tourId: OnboardingTourId;
    targetWindow: OnboardingWindow;
    ts: number;
}

export async function launchTourOrJump(tourId: OnboardingTourId) {
    const meta = getTourMeta(tourId);
    if (!meta) return;

    const curWin = getCurrentOnboardingWindow();
    if (meta.window === curWin) {
        // Maximize current window first so the tour has full, clean screen space
        await WindowService.OpenToolMaximized(curWin).catch(() => {});
        await new Promise((r) => window.setTimeout(r, 220));
        await startOnboarding(tourId, { prepare: true });
        return;
    }

    // Target tour lives in another window: queue via localStorage and open/maximize that window!
    const payload: PendingTourPayload = {
        tourId,
        targetWindow: meta.window,
        ts: Date.now(),
    };
    try {
        localStorage.setItem(PENDING_TOUR_KEY, JSON.stringify(payload));
    } catch {
        // Ignore storage error
    }

    await WindowService.OpenToolMaximized(meta.window).catch(() => {
        if (meta.window === "launcher") {
            void WindowService.FocusLauncher();
        } else {
            void WindowService.OpenTool(meta.window);
        }
    });
}

function readAndConsumePendingTour(myWindow: OnboardingWindow): OnboardingTourId | null {
    try {
        const raw = localStorage.getItem(PENDING_TOUR_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as Partial<PendingTourPayload>;
        if (!parsed.tourId || parsed.targetWindow !== myWindow) return null;
        // Expire stale requests older than 30 seconds
        if (typeof parsed.ts === "number" && Date.now() - parsed.ts > 30_000) {
            localStorage.removeItem(PENDING_TOUR_KEY);
            return null;
        }
        localStorage.removeItem(PENDING_TOUR_KEY);
        return parsed.tourId;
    } catch {
        return null;
    }
}

export function initOnboardingWindowBridge(
    myWindow: OnboardingWindow,
    navigator: TourNavigator,
): boolean {
    registerTourNavigator(navigator);

    // Live listener: if this window is ALREADY open when another window requests a tour here,
    // immediately jump to the right view/modal and launch the tour!
    window.addEventListener("storage", (e) => {
        if (e.key !== PENDING_TOUR_KEY || !e.newValue) return;
        const tourId = readAndConsumePendingTour(myWindow);
        if (tourId) {
            window.setTimeout(() => void startOnboarding(tourId, { prepare: true }), 180);
        }
    });

    // Check if this window was just opened specifically to run a tour
    const pending = readAndConsumePendingTour(myWindow);
    if (pending) {
        window.setTimeout(() => void startOnboarding(pending, { prepare: true }), 420);
        return true;
    }
    return false;
}

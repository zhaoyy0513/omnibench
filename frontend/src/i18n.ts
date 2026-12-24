// ============================================================================
// Bilingual i18n Dictionary & Language Switcher
// ============================================================================

const I18N: Record<string, Record<string, string>> = {
    zh: {
        "nav.containers": "容器管理",
        "nav.images": "镜像与空间",
        "nav.projects": "构建流水线",
        "nav.nodes": "服务器节点",
        "targets.quick": "快捷节点",
        "btn.import": "导入 YAML",
        "btn.export": "导出 YAML",
        "btn.refresh": "刷新",
        "btn.prune": "清理悬空与缓存",
        "btn.hubSearch": "仓库搜索",
        "btn.quickPull": "拉取镜像",
        "btn.addProject": "新建流水线",
        "btn.addNode": "添加服务器",
        "btn.pingAll": "一键测速巡检",
        "filter.all": "全部",
        "filter.running": "运行中",
        "filter.stopped": "已停止",
        "container.search": "搜索容器名称、镜像或端口…",
        "image.search": "搜索本地镜像仓库或标签…",
        "node.search": "搜索服务器名称、主机 IP 或用户名…",
        "kpi.running": "运行中容器",
        "kpi.stopped": "已停止 / 其他",
        "kpi.cpu": "总 CPU 负载",
        "kpi.mem": "活跃监控任务",
        "th.name": "容器 / ID",
        "th.image": "镜像",
        "th.resources": "CPU / 内存",
        "th.ports": "端口映射",
        "th.status": "运行状态",
        "th.actions": "快捷操作",
        "th.repo": "镜像仓库",
        "th.tag": "标签",
        "th.id": "镜像 ID",
        "th.time": "创建时间",
        "th.size": "体积",
        "empty.containers": "当前服务器节点暂无容器。",
        "empty.images": "当前服务器节点暂无镜像。",
        "empty.projects": "尚未配置构建流水线，点击右上角「新建流水线」开始。",
        "images.title": "镜像与磁盘空间",
        "images.subtitle": "按构建时间倒序 · 流式拉取、空间治理与无仓库跨节点直传",
        "projects.title": "构建与发布流水线",
        "projects.subtitle": "预构建本机打包、单机/多节点并发构建与无损容器替换",
        "nodes.title": "服务器节点管理",
        "nodes.subtitle": "支持星标置顶到顶部快捷栏、批量连通性巡检与 YAML 配置导入导出",
        "local.docker": "本机 Docker",
        "status.refreshing": "同步中…",
        "status.updated": "在线",
        "status.cached": "缓存秒开 · 后台校验中…",
        "status.failed": "连接超时 / 离线",
        "act.start": "启动",
        "act.stop": "停止",
        "act.restart": "重启",
        "act.terminal": "进入容器终端",
        "act.logs": "实时日志",
        "act.detail": "详情与参数重建",
        "act.remove": "删除",
        "act.run": "启动容器",
        "act.transfer": "跨机直传",
        "act.build": "开始构建",
        "act.batchBuild": "并发构建",
        "act.edit": "编辑",
        "settings.btn": "偏好设置",
        "settings.title": "偏好设置",
        "settings.general": "通用与连接",
        "settings.terminal": "终端与日志",
        "settings.appearance": "主题与壁纸",
        "settings.paths": "路径设置",
        "settings.ai": "AI 设置",
        "settings.about": "关于",
        "confirm.removeTargetTitle": "移除服务器节点",
        "confirm.removeTargetBody": "确定要移除「{name}」吗？仅删除本地连接记录，不影响远端服务器。",
        "confirm.removeContainerTitle": "强制删除容器",
        "confirm.removeContainerBody": "确定要删除容器「{name}」吗？此操作不可撤销。",
        "confirm.removeProjectTitle": "删除构建流水线",
        "confirm.removeProjectBody": "确定要删除流水线「{name}」吗？不会删除你本地的源代码目录。",
        "confirm.removeImageTitle": "删除镜像",
        "confirm.removeImageBody": "确定要强制删除镜像「{name}」吗？",
        "confirm.pruneTitle": "清理悬空镜像与构建缓存",
        "confirm.pruneBody": "将在当前节点执行 docker image prune 与 builder prune，释放未被使用的悬空层与构建缓存，不会影响运行中的服务。是否继续？",
        "confirm.ok": "确认执行",
        "confirm.cancel": "取消",
    },
    en: {
        "nav.containers": "Containers",
        "nav.images": "Images & Storage",
        "nav.projects": "Build Pipelines",
        "nav.nodes": "Server Nodes",
        "targets.quick": "Quick Nodes",
        "btn.import": "Import YAML",
        "btn.export": "Export YAML",
        "btn.refresh": "Refresh",
        "btn.prune": "Prune Cache",
        "btn.hubSearch": "Hub Search",
        "btn.quickPull": "Pull Image",
        "btn.addProject": "New Pipeline",
        "btn.addNode": "Add Server",
        "btn.pingAll": "Batch Ping",
        "filter.all": "All",
        "filter.running": "Running",
        "filter.stopped": "Stopped",
        "container.search": "Filter containers, images, or ports…",
        "image.search": "Filter local repositories or tags…",
        "node.search": "Filter server names, IPs, or users…",
        "kpi.running": "Running",
        "kpi.stopped": "Stopped / Other",
        "kpi.cpu": "Aggregate CPU",
        "kpi.mem": "Monitored Tasks",
        "th.name": "Container / ID",
        "th.image": "Image",
        "th.resources": "CPU / Memory",
        "th.ports": "Published Ports",
        "th.status": "Status",
        "th.actions": "Actions",
        "th.repo": "Repository",
        "th.tag": "Tag",
        "th.id": "Image ID",
        "th.time": "Created",
        "th.size": "Size",
        "empty.containers": "No containers on this target node.",
        "empty.images": "No images on this target node.",
        "empty.projects": "No build pipelines yet. Click \"New Pipeline\" to create one.",
        "images.title": "Images & Disk Governance",
        "images.subtitle": "Newest first · Streaming pull, cache prune & registry-free transfer",
        "projects.title": "Build & Deploy Pipelines",
        "projects.subtitle": "Pre-build local hooks, multi-node concurrent builds & lossless replace",
        "nodes.title": "Server Nodes Manager",
        "nodes.subtitle": "Pin favorite nodes to top bar, batch ping latency & import/export YAML",
        "local.docker": "Local Docker",
        "status.refreshing": "Syncing…",
        "status.updated": "Online",
        "status.cached": "Instant Cache · Revalidating…",
        "status.failed": "Timeout / Offline",
        "act.start": "Start",
        "act.stop": "Stop",
        "act.restart": "Restart",
        "act.terminal": "Interactive Shell",
        "act.logs": "Live Logs",
        "act.detail": "Inspect & Recreate",
        "act.remove": "Remove",
        "act.run": "Run Container",
        "act.transfer": "Transfer Image",
        "act.build": "Build",
        "act.batchBuild": "Batch Build",
        "act.edit": "Edit",
        "settings.btn": "Preferences",
        "settings.title": "Preferences",
        "settings.general": "General & Connection",
        "settings.terminal": "Terminal & Logs",
        "settings.appearance": "Theme & Wallpaper",
        "settings.paths": "Paths & Storage",
        "settings.ai": "AI Settings",
        "settings.about": "About",
        "confirm.removeTargetTitle": "Remove Server Node",
        "confirm.removeTargetBody": "Remove \"{name}\"? Only the local connection profile is deleted.",
        "confirm.removeContainerTitle": "Force Remove Container",
        "confirm.removeContainerBody": "Force remove container \"{name}\"? This cannot be undone.",
        "confirm.removeProjectTitle": "Delete Build Pipeline",
        "confirm.removeProjectBody": "Delete pipeline \"{name}\"? Your source directory is untouched.",
        "confirm.removeImageTitle": "Remove Image",
        "confirm.removeImageBody": "Force remove image \"{name}\"?",
        "confirm.pruneTitle": "Prune Dangling Images & Build Cache",
        "confirm.pruneBody": "Run docker image prune & builder prune on this node to reclaim unused layers and cache?",
        "confirm.ok": "Confirm",
        "confirm.cancel": "Cancel",
    },
};

let currentLang = "system";

export function getLangSetting(): string {
    return currentLang;
}

export function setLangSetting(lang: string) {
    currentLang = lang || "system";
}

export function resolvedLang(): "zh" | "en" {
    if (currentLang === "zh" || currentLang === "en") return currentLang;
    return navigator.language.toLowerCase().startsWith("zh") ? "zh" : "en";
}

export function t(key: string): string {
    const lang = resolvedLang();
    return I18N[lang]?.[key] ?? I18N.zh[key] ?? key;
}

export function tFmt(key: string, params: Record<string, string>): string {
    let out = t(key);
    for (const [k, v] of Object.entries(params)) {
        out = out.replace("{" + k + "}", v);
    }
    return out;
}

export function localTargetName(): string {
    return t("local.docker");
}

export function applyLanguageToDOM() {
    const lang = resolvedLang();
    document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
    for (const node of Array.from(document.querySelectorAll<HTMLElement>("[data-i18n]"))) {
        node.textContent = t(node.dataset.i18n!);
    }
    for (const node of Array.from(document.querySelectorAll<HTMLInputElement>("[data-i18n-placeholder]"))) {
        node.placeholder = t(node.dataset.i18nPlaceholder!);
    }
}

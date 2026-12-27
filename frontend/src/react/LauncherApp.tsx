import * as React from "react";
import { motion } from "motion/react";
import {
    ArrowUpRight,
    BookOpen,
    Box,
    Dice5,
    Eye,
    GitBranch,
    Languages,
    Minimize2,
    Power,
    Settings,
    Sparkles,
    Wrench,
} from "lucide-react";
import { Events } from "@wailsio/runtime";
import { WindowService } from "../../bindings/omnibench/services";
import { WindowLauncherCloseRequested } from "../../bindings/events";
import { Button } from "../components/ui/Button";
import { Dialog } from "../components/ui/Dialog";
import { cn } from "../lib/cn";

export interface LauncherAppProps {
    onOpenSettings: () => void;
    onOpenWallpaper: () => void;
    onTogglePeek: () => void;
}

interface ToolDef {
    id: "deploy" | "markdown" | "translator" | "git" | "toolbox";
    shortcut: string;
    title: string;
    subtitle: string;
    description: string;
    tags: string[];
    icon: React.ReactNode;
    accentClass: string;
    glowClass: string;
    wide?: boolean;
}

const TOOLS: ToolDef[] = [
    {
        id: "deploy",
        shortcut: "1",
        title: "Deploy",
        subtitle: "容器与多机部署",
        description:
            "管理本机与远程 SSH/TCP Docker 节点、实时日志与交互终端、多机并行构建与 Swarm 无损发布。",
        tags: ["容器管理", "镜像与构建", "Swarm 发布"],
        icon: <Box className="w-5 h-5" />,
        accentClass: "from-blue-500 to-cyan-500 text-white shadow-blue-500/25",
        glowClass: "group-hover:border-blue-500/45",
    },
    {
        id: "markdown",
        shortcut: "2",
        title: "Markdown",
        subtitle: "沉浸式文档工作台",
        description:
            "Typora 风格阅读与编辑、Mermaid 离线渲染缩放、文件夹大纲联动、Ctrl+F 搜索与虚拟双语译文。",
        tags: ["Mermaid 缩放", "沉浸阅读", "虚拟双语"],
        icon: <BookOpen className="w-5 h-5" />,
        accentClass: "from-violet-500 to-indigo-500 text-white shadow-violet-500/25",
        glowClass: "group-hover:border-violet-500/45",
    },
    {
        id: "translator",
        shortcut: "3",
        title: "Translator",
        subtitle: "工程师技术翻译",
        description:
            "输入即译、Google / AI 直译 / AI Markdown 排版三模式切换，保留代码标识符，支持纯文本与 Markdown 双复制。",
        tags: ["Google 翻译", "AI Markdown 排版", "双栏对照"],
        icon: <Languages className="w-5 h-5" />,
        accentClass: "from-emerald-500 to-teal-500 text-white shadow-emerald-500/25",
        glowClass: "group-hover:border-emerald-500/45",
    },
    {
        id: "git",
        shortcut: "4",
        title: "Git",
        subtitle: "多仓库与子仓总控台",
        description:
            "自动识别父子仓/Submodule/嵌套仓/Worktree、彩色分支时间线与 Diff、双层 Pin 指针同步与 AI 提交/周报。",
        tags: ["父子仓识别", "分支时间线", "AI 提交/周报"],
        icon: <GitBranch className="w-5 h-5" />,
        accentClass: "from-orange-500 to-rose-500 text-white shadow-orange-500/25",
        glowClass: "group-hover:border-orange-500/45",
    },
    {
        id: "toolbox",
        shortcut: "5",
        title: "Toolbox",
        subtitle: "开发者小工具箱",
        description:
            "端口占用查杀、JSON 美化 / 压缩 / ✨AI 智能修复、Base64 编解码、时间戳双向转换与进制转换，独立窗口即开即用。",
        tags: ["端口查杀", "✨ AI 修 JSON", "编解码 / 进制"],
        icon: <Wrench className="w-5 h-5" />,
        accentClass: "from-amber-500 to-orange-500 text-white shadow-amber-500/25",
        glowClass: "group-hover:border-amber-500/45",
        wide: true,
    },
];

export function LauncherApp({
    onOpenSettings,
    onOpenWallpaper,
    onTogglePeek,
}: LauncherAppProps) {
    const [closeOpen, setCloseOpen] = React.useState(false);
    const [closeChoice, setCloseChoice] = React.useState<"tray" | "quit">("tray");
    const [rememberChoice, setRememberChoice] = React.useState(false);

    React.useEffect(() => {
        const off = Events.On(WindowLauncherCloseRequested, () => {
            setCloseChoice("tray");
            setRememberChoice(false);
            setCloseOpen(true);
        });
        return () => {
            if (typeof off === "function") off();
        };
    }, []);

    // Keyboard shortcuts: 1 / 2 / 3 to launch tools, Ctrl+, for Preferences
    React.useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            const tag = (e.target as HTMLElement | null)?.tagName;
            if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
            if (closeOpen) return;
            if ((e.ctrlKey || e.metaKey) && e.key === ",") {
                e.preventDefault();
                onOpenSettings();
                return;
            }
            if (!e.ctrlKey && !e.metaKey && !e.altKey) {
                if (e.key === "1") void WindowService.OpenTool("deploy");
                else if (e.key === "2") void WindowService.OpenTool("markdown");
                else if (e.key === "3") void WindowService.OpenTool("translator");
                else if (e.key === "4") void WindowService.OpenTool("git");
                else if (e.key === "5") void WindowService.OpenTool("toolbox");
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [closeOpen, onOpenSettings]);

    const handleConfirmClose = () => {
        setCloseOpen(false);
        if (closeChoice === "tray") {
            void WindowService.HideLauncherToTray(rememberChoice);
        } else {
            void WindowService.QuitApp(rememberChoice);
        }
    };

    return (
        <div className="w-screen h-screen flex flex-col justify-between p-5 select-none overflow-hidden">
            {/* Top Header */}
            <motion.header
                initial={{ opacity: 0, y: -10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ type: "spring", stiffness: 420, damping: 32 }}
                className="et-glass-card flex items-center justify-between gap-3 px-4 py-2.5 rounded-2xl border border-[var(--border)] shadow-sm shrink-0"
            >
                <div className="flex items-center gap-3 min-w-0">
                    <motion.button
                        type="button"
                        whileHover={{ scale: 1.06, rotate: -2 }}
                        whileTap={{ scale: 0.94 }}
                        onClick={onTogglePeek}
                        title="点击欣赏完整壁纸"
                        className="w-10 h-10 rounded-xl overflow-hidden border border-[var(--border-strong)] shadow-sm shrink-0 cursor-pointer"
                    >
                        <img
                            src="/brand-avatar.png"
                            alt="OmniBench"
                            className="w-full h-full object-cover"
                        />
                    </motion.button>
                    <div className="min-w-0">
                        <div className="flex items-center gap-2">
                            <span className="text-[16px] font-extrabold tracking-tight text-[var(--text)]">
                                OmniBench
                            </span>
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent-border)]">
                                <Sparkles className="w-2.5 h-2.5" />
                                WORKSPACE
                            </span>
                        </div>
                        <p className="text-[11.5px] text-[var(--text-muted)] truncate">
                            ALL-IN-ONE PRODUCTIVITY WORKSPACE
                        </p>
                    </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                    <div data-tour="launcher-wallpaper" className="flex items-center gap-1.5">
                        <Button variant="ghost" size="xs" onClick={onOpenWallpaper} title="随机发现壁纸">
                            <Dice5 className="w-3.5 h-3.5" />
                            <span>换壁纸</span>
                        </Button>
                        <Button variant="ghost" size="xs" onClick={onTogglePeek} title="隐藏界面欣赏壁纸">
                            <Eye className="w-3.5 h-3.5" />
                            <span>欣赏壁纸</span>
                        </Button>
                    </div>
                    <Button
                        data-tour="launcher-settings"
                        variant="secondary"
                        size="xs"
                        onClick={onOpenSettings}
                        title="偏好设置 (Ctrl+,)"
                    >
                        <Settings className="w-3.5 h-3.5" />
                        <span>偏好设置</span>
                    </Button>
                </div>
            </motion.header>

            {/* Center Hero + Tool Grid */}
            <main className="launcher-body flex-1 flex flex-col items-center justify-center gap-6 min-h-0 px-2">
                <motion.div
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.04, type: "spring", stiffness: 380, damping: 30 }}
                    className="text-center max-w-xl"
                >
                    <h1 className="text-[24px] font-extrabold tracking-tight text-[var(--text)]">
                        One workspace. Multiple capabilities.
                    </h1>
                    <p className="text-[13px] text-[var(--text-muted)] mt-1.5">
                        多工具独立窗口并行 · 壁纸、深浅主题与全局 AI 配置跨窗口实时同步
                    </p>
                </motion.div>

                <div data-tour="launcher-tools" className="grid grid-cols-1 md:grid-cols-2 gap-4 w-full max-w-[900px]">
                    {TOOLS.map((tool, index) => (
                        <motion.button
                            key={tool.id}
                            type="button"
                            initial={{ opacity: 0, y: 18, scale: 0.97 }}
                            animate={{ opacity: 1, y: 0, scale: 1 }}
                            transition={{
                                delay: 0.07 + index * 0.06,
                                type: "spring",
                                stiffness: 400,
                                damping: 28,
                            }}
                            whileHover={{ y: -5, transition: { type: "spring", stiffness: 460, damping: 24 } }}
                            whileTap={{ scale: 0.985 }}
                            onClick={() => void WindowService.OpenTool(tool.id)}
                            className={cn(
                                "et-glass-card group relative text-left rounded-2xl p-5 flex flex-col justify-between gap-4 border border-[var(--border)] shadow-sm hover:shadow-xl transition-colors duration-200 cursor-pointer overflow-hidden",
                                tool.glowClass,
                                tool.wide && "md:col-span-2",
                            )}
                        >
                            <div className="flex items-start justify-between gap-2">
                                <div
                                    className={cn(
                                        "w-11 h-11 rounded-xl bg-gradient-to-br flex items-center justify-center shadow-lg transition-transform duration-200 group-hover:scale-105",
                                        tool.accentClass,
                                    )}
                                >
                                    {tool.icon}
                                </div>
                                <div className="flex items-center gap-1.5">
                                    <kbd className="px-1.5 py-0.5 rounded-md text-[10px] font-mono font-semibold bg-[var(--bg-surface-2)] text-[var(--text-faint)] border border-[var(--border)]">
                                        {tool.shortcut}
                                    </kbd>
                                    <span className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-[var(--text-faint)] group-hover:text-[var(--accent)] transition-colors">
                                        打开
                                        <ArrowUpRight className="w-3.5 h-3.5 transition-transform duration-200 group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                                    </span>
                                </div>
                            </div>

                            <div className="flex flex-col gap-1.5">
                                <div className="flex items-baseline gap-2">
                                    <span className="text-[16px] font-bold text-[var(--text)]">
                                        {tool.title}
                                    </span>
                                    <span className="text-[12px] font-medium text-[var(--text-muted)]">
                                        {tool.subtitle}
                                    </span>
                                </div>
                                <p className="text-[12px] leading-relaxed text-[var(--text-muted)]">
                                    {tool.description}
                                </p>
                            </div>

                            <div className="flex flex-wrap gap-1.5 pt-1">
                                {tool.tags.map((tag) => (
                                    <span
                                        key={tag}
                                        className="px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-[var(--bg-surface-2)] text-[var(--text-secondary)] border border-[var(--border)]"
                                    >
                                        {tag}
                                    </span>
                                ))}
                            </div>
                        </motion.button>
                    ))}
                </div>
            </main>

            {/* Footer */}
            <footer className="launcher-footer flex items-center justify-between px-2 pt-2 text-[11.5px] text-[var(--text-faint)] shrink-0">
                <span>OmniBench · 按数字键 1 ~ 5 快速唤起对应工具</span>
                <span>关闭主窗口可缩小至右下角系统托盘，不打断已打开工具</span>
            </footer>

            {/* Close-to-Tray vs Quit Dialog */}
            <Dialog
                open={closeOpen}
                onClose={() => setCloseOpen(false)}
                title="关闭 OmniBench 主窗口"
                subtitle="你可以将主窗口隐藏到右下角托盘，让已打开的工具继续运行"
                footer={
                    <>
                        <Button variant="ghost" size="sm" onClick={() => setCloseOpen(false)}>
                            取消
                        </Button>
                        <Button
                            variant={closeChoice === "quit" ? "danger" : "primary"}
                            size="sm"
                            onClick={handleConfirmClose}
                        >
                            确认
                        </Button>
                    </>
                }
            >
                <div className="flex flex-col gap-2.5">
                    <button
                        type="button"
                        onClick={() => setCloseChoice("tray")}
                        className={cn(
                            "w-full text-left p-3.5 rounded-xl border flex items-start gap-3 transition-all cursor-pointer",
                            closeChoice === "tray"
                                ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                                : "border-[var(--border-strong)] bg-[var(--bg-surface-2)] hover:bg-[var(--bg-hover)]",
                        )}
                    >
                        <div className="w-8 h-8 rounded-lg bg-[var(--accent)]/15 text-[var(--accent)] flex items-center justify-center shrink-0 mt-0.5">
                            <Minimize2 className="w-4 h-4" />
                        </div>
                        <div className="min-w-0">
                            <div className="text-[13px] font-bold text-[var(--text)]">
                                最小化到右下角系统托盘（推荐）
                            </div>
                            <div className="text-[11.5px] text-[var(--text-muted)] mt-0.5 leading-relaxed">
                                隐藏主窗口不再占用任务栏，Deploy / Markdown / 翻译器继续运行；单击托盘图标可随时唤出
                            </div>
                        </div>
                    </button>

                    <button
                        type="button"
                        onClick={() => setCloseChoice("quit")}
                        className={cn(
                            "w-full text-left p-3.5 rounded-xl border flex items-start gap-3 transition-all cursor-pointer",
                            closeChoice === "quit"
                                ? "border-red-500/70 bg-red-500/10"
                                : "border-[var(--border-strong)] bg-[var(--bg-surface-2)] hover:bg-[var(--bg-hover)]",
                        )}
                    >
                        <div className="w-8 h-8 rounded-lg bg-red-500/15 text-red-500 flex items-center justify-center shrink-0 mt-0.5">
                            <Power className="w-4 h-4" />
                        </div>
                        <div className="min-w-0">
                            <div className="text-[13px] font-bold text-[var(--text)]">
                                彻底退出整个应用
                            </div>
                            <div className="text-[11.5px] text-[var(--text-muted)] mt-0.5 leading-relaxed">
                                关闭所有已打开的工具窗口并完全结束 OmniBench 进程
                            </div>
                        </div>
                    </button>

                    <label className="flex items-center gap-2 pt-1 text-[12px] text-[var(--text-muted)] cursor-pointer select-none">
                        <input
                            type="checkbox"
                            checked={rememberChoice}
                            onChange={(e) => setRememberChoice(e.target.checked)}
                            className="accent-[var(--accent)]"
                        />
                        <span>记住我的选择，下次不再提示（可在「偏好设置」修改）</span>
                    </label>
                </div>
            </Dialog>
        </div>
    );
}

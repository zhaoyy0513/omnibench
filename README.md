<div align="center">

# OmniBench

### **ALL-IN-ONE PRODUCTIVITY WORKSPACE**
*One workspace. Multiple capabilities.*

[![Release](https://img.shields.io/github/v/release/zhaoyy0513/omnibench?style=flat-square&color=2563eb)](https://github.com/zhaoyy0513/omnibench/releases/latest)
[![Download](https://img.shields.io/badge/Download-Windows%20x64%20(.exe)-10b981?style=flat-square&logo=windows&logoColor=white)](https://github.com/zhaoyy0513/omnibench/releases/latest)
[![Go](https://img.shields.io/badge/Go-1.24+-00ADD8?style=flat-square&logo=go&logoColor=white)](https://go.dev/)
[![Wails v3](https://img.shields.io/badge/Wails-v3-DF0000?style=flat-square)](https://v3.wails.io/)
[![React 19](https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black)](https://react.dev/)
[![Tailwind CSS](https://img.shields.io/badge/Tailwind-v4-38BDF8?style=flat-square&logo=tailwindcss&logoColor=white)](https://tailwindcss.com/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)

</div>

---

**OmniBench** 是一款面向软件工程师打造的轻量级、原生多窗口桌面效率套件。后端基于 **Go + Wails v3**，前端采用 **React 19 + Tailwind CSS v4 + Motion**，将 **多节点 Docker/Swarm 部署工作台**、**沉浸式 Markdown 文档工作室** 与 **AI 技术翻译器** 整合在同一个极速、可扩展的桌面工作空间中。

---

## 📦 下载安装

前往 **[GitHub Releases](https://github.com/zhaoyy0513/omnibench/releases/latest)** 下载最新版本的 `omnibench.exe`（Windows x64 单文件绿色版，无需安装，双击即可运行；依赖系统内置 Edge WebView2 运行时）。

---

## ✨ 核心功能

### 1. 🚀 Deploy — 多节点 Docker & Swarm 部署工作台
- **本地与远程多节点**：支持连接本机 Docker、TCP Docker Daemon 以及 SSH 远程 Linux 服务器，内置 SSH 连接池与侧边栏快速切换。
- **容器与镜像管理**：实时容器检查、流式日志追踪、交互式 PTY 终端（`xterm.js`）、多选批量清理、Docker Hub 搜索，以及免仓库跨节点镜像直传（`docker save | gzip → docker load`）。
- **多技术栈构建流水线**：原生支持 **Java (Maven / Jar 自动识别)**、**Node.js**、**Python** 及 **通用 Dockerfile** 项目，支持构建前钩子、多节点并行发布、Swarm 无损滚动更新与构建前配置校验。
- **可停靠工作台**：支持底部 / 右侧停靠切换，或在后台构建时收起为右下角悬浮状态胶囊。

### 2. 📖 Markdown — 沉浸式文档工作室
- **四模式自由切换 + 按文件独立记忆**：支持 **分栏编辑 / 纯编辑 / 纯阅读 / 沉浸式**，最近 10 条历史记录自动记忆每个文件的模式、沉浸状态、滚动位置与实时行号，切回即回到上次停留处；切换文件自动暂存未保存草稿，无需担心未按 `Ctrl+S` 丢失修改。
- **单层目录浏览器 + 可编辑路径面包屑**：左侧文件栏只展示当前目录第一层（文件夹置顶、按最后修改时间倒序排列），支持双击进入子目录、点击面包屑上级路径跳转、一键返回上一级，或点击编辑直接删改/粘贴路径回车跳转；新建文档按 `Ctrl+S` 支持选择「保存到当前目录」或「选择目录保存」。
- **完整 GFM 与技术文档渲染**：支持多级嵌套/混合列表、GitHub 提示块（`> [!IMPORTANT]` 等）、可点击的 `file:///` 本地文件与 `#anchor` 锚点链接、离线 **Mermaid** 图表全屏缩放查看器、`Ctrl+F` 文档内搜索，以及右键资源管理器精准定位（原生 Shell32 API）。
- **全局 AI 排版优化**：支持编辑器工具栏一键 **✨ AI 优化**（全文结构、标题、重点加粗与视觉美化）以及编辑区选中右键 **✨ AI 优化选中内容**（局部优化），均支持 `Ctrl+Z` 一键撤销。
- **虚拟双语阅读与整篇转译**：不修改原文件的虚拟双语对照翻译、划词翻译，以及支持代码/Mermaid 块保护的整篇文档多语言转译导出。

### 3. 🌐 Translator — 工程师技术翻译器
- **三引擎模式**：一键切换 **Google 翻译**（多级容灾回退）、**AI 直译** 与 **AI 排版精翻**（自动保留代码标识符、反引号与重点加粗）。
- **随时中止与模型切换感知**：翻译过程中提供原地 **■ 停止翻译** 按钮（直接取消底层 HTTP 请求）；在翻译器内打开 AI 设置切换模型时自动停止当前翻译，关闭配置页后主动询问是否用新模型重新翻译。
- **通用 AI 协议支持**：兼容 **OpenAI Chat Completions**、**OpenAI Responses** 与 **Anthropic Messages** 协议，支持拉取模型列表、模糊搜索与 5 秒快速连通性测试。
- **双模式复制**：一键复制纯文本或保留 Markdown 排版的译文。

### 4. 🎨 原生桌面体验与统一数据存储
- **多窗口架构 + 系统托盘**：Launcher 启动中心独立拉起各工具窗口，支持 Windows 系统托盘常驻与快速唤起。
- **水晶壁纸与主题引擎**：浅色 / 深色 / 跟随系统主题，支持本地/随机壁纸、焦点裁剪、毛玻璃透明度与模糊度调节。
- **统一路径与数据迁移**：集中管理 Maven / Node / Python 缓存、壁纸库与应用数据目录，支持带实时进度的数据迁移。

---

## 🛠️ 技术栈

| 层级 | 技术 |
| :--- | :--- |
| **桌面运行时** | Go 1.24+ · [Wails v3](https://v3.wails.io/) |
| **前端界面** | React 19 · TypeScript 5 · Vite · Tailwind CSS v4 · Motion · Lucide |
| **终端与图表** | xterm.js · Mermaid（按窗口按需懒加载） |
| **本地存储** | 轻量 JSON 存储（`%AppData%\omnibench` 或自定义数据根目录） |

---

## 🚀 本地构建与开发

### 环境要求
- **Go** `1.24+`
- **Node.js** `20+` & `npm`
- **Wails v3 CLI**（可选，用于 `wails3 dev` 或重新生成前端绑定）

### 编译 Windows 生产版可执行文件
```bat
.\build.cmd
```
构建完成后将在以下路径生成单文件 Windows GUI 可执行程序：
```text
bin\omnibench.exe
```

### 运行单元测试
```bash
go test ./...
```

---

## 📄 开源协议

基于 [LICENSE](./LICENSE) 协议开源，欢迎使用、反馈与贡献。

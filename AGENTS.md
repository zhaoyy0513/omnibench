# OmniBench Project Guidelines (Agent Prompt)

## 1. Version Numbering Rules (MANDATORY)

The single source of truth for application version is `internal/version/version.go` (`Release`, `Dev`, `BuildDate`). Both the **Release Version (大版本号)** and **Dev Version (小版本号)** are automatically surfaced in **偏好设置 → 关于 (About)**.

### A. 小更新（日常本地开发 / 调试构建，未提交 Git 发版）
- **何时递增**：每次在本地修改代码并重新编译 `bin\omnibench.exe` 供本地验证，但用户**尚未要求**提交 Git / 发布 Release 时。
- **规则**：
  - 保持 `Release`（大版本号）**不变**；
  - 将 `Dev`（小版本号）**加 1**（`0 -> 1 -> 2 -> ...`）；
  - 更新 `BuildDate` 为当天日期（`YYYY-MM-DD`）。
- **展示效果**：关于页中会同时展示大版本（如 `v1.1.0`）、小版本（如 `dev.1`）以及完整开发版本 `v1.1.0-dev.1`。

### B. 大更新（用户明确要求提交 Git / 发布新版本 Release）
- **何时递增**：仅当用户明确指示「提交到 Git」、「改大版本」或「发布新 Release」时。**「改大版本」即完整发版指令**，必须一次性完成下述全部流程，缺一不可。
- **规则**：
  - 递增 `Release`（大版本号，遵循 SemVer `MAJOR.MINOR.PATCH`）：
    - 常规功能迭代 + Bug 修复：**递增 `MINOR`**，并将 `PATCH` 归零（例如 `1.0.0` → `1.1.0`）；
    - 仅紧急 Bug 修复（Hotfix）：**递增 `PATCH`**（例如 `1.1.0` → `1.1.1`）；
    - 重大架构 / 不兼容升级：**递增 `MAJOR`**，并将 `MINOR`、`PATCH` 归零（例如 `1.x.x` → `2.0.0`）。
  - 将 `Dev`（小版本号）**重置为 `0`**；
  - 更新 `BuildDate` 为发版当天日期（`YYYY-MM-DD`）。
- **Git & Release 一致性要求**：
  1. 先更新 `internal/version/version.go`，再运行前端构建与 `go build -trimpath -ldflags "-s -w -H windowsgui" -o bin\omnibench.exe .`，确保打包出的 `omnibench.exe` 与代码版本号完全一致；
  2. **编写 Release 内容（Markdown）**：在 `docs/releases/vX.Y.Z.md` 写清楚本次新增功能与修复的问题（分节 + 要点列表，风格对齐上一个版本的 Release Notes），随代码一并提交到仓库；
  3. 提交到 `main` 分支后，创建与大版本号完全一致的 Git Tag（如 `v1.1.0`）并推送；
  4. GitHub Release 标题与 Tag 均使用同一大版本号（如 `OmniBench v1.1.0` / `v1.1.0`），**上传对应的 `bin\omnibench.exe` 资产**，Release Notes 正文直接采用第 2 步编写的 Markdown 内容。

## 2. New Module Checklist (MANDATORY)

新增工具模块（新的 `?tool=` 独立窗口）时，新模块**必须**在**右上角**统一集成以下 5 项通用工具栏（缺一不可）：

1. **回到工作台**：`LayoutGrid` 图标 + `focusLauncherHub()`（调用 `WindowService.FocusLauncher()` 返回主启动台）；
2. **中 / EN 切换**：`toggleQuickLanguage()`（切换中/英文并持久化到全局设置）；
3. **换壁纸**：`Dice5` 图标 + `openRandomWallpaperModal()`（支持按模块独立设置或同步到多模块）；
4. **赏图**：`Eye` 图标（`.peek-wallpaper-btn`）+ `togglePeekWallpaper()`（有壁纸时自动显示，隐藏面板欣赏壁纸，ESC 恢复）；
5. **设置入口**：`Settings` 图标 +「偏好设置」或「AI 设置」，打开全局设置弹窗（`openSettingsAt` / `openAISettingsPane`）。

### 标准接入方式
- **HTML 视图模块**（Deploy / Markdown / Dev Toolbox）：在右上角放入 `.omni-util-group` 容器，按钮标注 `data-omni-action="launcher|lang|wallpaper|peek|settings|ai-settings"`，由 `settings-modal.ts` 统一事件委托处理；
- **React 独立模块**（Git 总控台 / 翻译器等）：直接复用 `<ModuleUtilBar />`（`frontend/src/components/ui/ModuleUtilBar.tsx`）。

### 壁纸作用域规则（启动台壁纸 + 多模块同步机制）

- **启动台壁纸**（Launcher Wallpaper）：应用刚打开时主启动台（launcher）显示的那张壁纸，存储于 `settings.BackgroundImage`，是所有模块的**默认壁纸**。
- **模块独立壁纸**：任何非启动台模块可通过 `SettingsService.SetModuleWallpaper(module, dataURL)` 设置只属于自己的壁纸（存储于 `settings.ModuleWallpapers[module]`）；未设置的模块自动跟随启动台壁纸。
- **换壁纸时的「同步到」多选下拉框**：随机壁纸预览弹窗必须展示可扩展的「同步到」多选下拉框（选项动态来源于 `MODULE_WALLPAPER_NAMES` / `settings.ValidWallpaperModules`，排除当前模块，支持一键「全选 / 清空」），可同时同步到启动台和/或任意其他模块。
- **恢复跟随**：非启动台模块的壁纸弹窗必须提供「↺ 跟随启动台」按钮（清除该模块的独立壁纸覆盖）。
- 模块列表以 `settings.ValidWallpaperModules` 为准（launcher / deploy / markdown / translator / git / toolbox），新增模块时需同步追加后端 `ValidWallpaperModules` 与前端 `MODULE_WALLPAPER_NAMES`。

## 3. Build & Verification Checklist
- TypeScript check: `.\frontend\node_modules\.bin\tsc.cmd -p frontend\tsconfig.json --noEmit`
- Frontend bundle: `npm --prefix frontend run build`
- Go unit tests: `go test ./services/... ./internal/dockerrun/... ./internal/translate/...`
- Windows binary: `go build -trimpath -ldflags "-s -w -H windowsgui" -o bin\omnibench.exe .`
- Regenerate Wails bindings (whenever Go service method signatures or structs change): `wails3 generate bindings -ts -d frontend/bindings`

# OmniBench Git Workbench Design Spec

**Date:** 2026-12-24  
**Module:** `OmniBench · Git` (`/?tool=git`, Launcher shortcut `4`)  
**Status:** Approved for implementation

## 1. Goals & Scope

OmniBench Git Workbench is a native multi-repository Git control center built on Go + Wails v3 + React 19 + Tailwind CSS v4. It reads local project folders directly via system `git` CLI (zero archive uploads, full compatibility with native SSH keys, Windows Credential Manager, `.gitconfig`, Submodules, and Worktrees).

### Core Capabilities
1. **Multi-Project Configuration & 5-Type Topology Auto-Detection**
   - Supports workspace root scanning (recursive up to depth 4, skipping build/vendor dirs), adding single repositories, custom virtual groups, and 1-click import from Deploy build pipelines.
   - Automatically detects and builds parent-child topology for:
     - `standalone`: independent Git repository
     - `parent`: repository with `.gitmodules` and/or nested child repositories
     - `submodule`: Git submodule child (`.gitmodules` entry or `.git` file pointing to `../.git/modules/...`) with live pointer alignment status
     - `nested`: independent nested `.git` repository inside a parent directory (not a submodule)
     - `worktree`: Git worktree (`.git` file pointing to `.../.git/worktrees/...`) grouped under its main repository
2. **Visual Git Timeline (Branch Graph) & Commit Detail / Diff**
   - Filterable commit history (`--all` vs current branch, search by message/author/path, paginated).
   - SVG multi-lane colored branch graph with ref badges (`HEAD`, local/remote branches, tags) and parent-repo submodule pointer change badges.
   - Side detail drawer displaying commit metadata, changed files (`M/A/D/R`, `+/-` stats), colored Unified/Split diff viewer, and AI commit explanation.
3. **High-Frequency Daily Operations & Dual-Pin Mechanism**
   - Branch switcher (fuzzy search, create, delete), Fetch, Pull (merge/rebase), Push, Stash (push/list/apply/pop/drop), Staging view (stage/unstage/discard/commit/commit+push).
   - **Workspace Pin**: star any repository to pin it to the top of the sidebar.
   - **Submodule Pointer Pin & Sync Panel**: dedicated view for parent repos showing each submodule's current commit/branch vs parent-pinned commit, with foolproof actions (Init & Update Recursive, Align to Parent Pin, Stage/Pin Latest to Parent, Pull All Submodules).
   - **Multi-Repo Overview Board**: workspace/group summary table with Batch Fetch and Batch Safe Pull (auto-skips dirty repos).
4. **Global AI Integration (All Cancellable)**
   - `AI Generate Commit Message` from staged diff.
   - `AI Explain Commit` for any commit detail.
   - `AI Generate Weekly Report / PR Summary` across selected repos and time window, with 1-click send/save to Markdown.
   - All AI calls reuse `settings.Store` global AI config and support immediate cancellation via `GitService.CancelAI()`.

## 2. Backend Architecture

- `internal/gitops/models.go` — All domain structs & JSON models.
- `internal/gitops/runner.go` — Safe `exec.CommandContext` wrapper for `git` (`CREATE_NO_WINDOW` on Windows, `-c core.quotepath=false`, UTF-8, timeout).
- `internal/gitops/store.go` — Persistent `git_workspaces.json` in `appdata.Dir()` with `Relocate()`.
- `internal/gitops/scanner.go` — Directory scanner, 5-type topology builder, concurrent status & submodule enrichment.
- `internal/gitops/graph.go` — `git log` parser, SVG lane layout calculator, commit detail & diff parser.
- `internal/gitops/ops.go` — Daily Git & Submodule operations + batch workspace operations.
- `services/git_service.go` — Wails service bindings + cancellable AI helpers.

## 3. Frontend Architecture

- Independent window `/?tool=git` registered in `services/window_service.go`, Launcher (`LauncherApp.tsx`), System Tray (`main.go`), and Onboarding (`onboarding.ts`).
- Modular React components under `frontend/src/react/git/`:
  - `GitApp.tsx` — Main 3-pane shell, top repo action bar, modals.
  - `RepoSidebar.tsx` — Pinned list + workspace/group parent-child repo tree + context menu.
  - `OverviewBoard.tsx` — Multi-repo KPI board + batch fetch / safe pull + AI report generator.
  - `CommitTimeline.tsx` — SVG branch graph + ref pills + search/filter.
  - `CommitDetailDrawer.tsx` — Commit metadata + file list + Unified/Split diff + AI explain.
  - `StagingView.tsx` — Staged/unstaged files + diff + AI commit message + stash manager.
  - `SubmodulePanel.tsx` — Parent-child submodule pointer alignment table & 1-click sync actions.

## 4. Verification Plan

- Go unit tests in `internal/gitops/gitops_test.go` covering real temporary Git repos (standalone, submodule parent+child, nested repo, worktree, staging/commit, graph lane calculation, diff, submodule pin).
- Frontend TypeScript check (`tsc --noEmit`) + Vite production build (`npm --prefix frontend run build`).
- Full Go tests + Windows binary build (`bin/omnibench.exe`).

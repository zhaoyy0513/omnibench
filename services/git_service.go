package services

import (
	"context"
	"encoding/json"
	"fmt"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"omnibench/internal/gitops"
	"omnibench/internal/project"
	"omnibench/internal/settings"
	"omnibench/internal/translate"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// GitService exposes multi-repo discovery, parent/submodule/worktree topology,
// timeline graph, staging/commit ops, and cancellable AI helpers to the frontend.
type GitService struct {
	store    *gitops.Store
	projects *project.Store
	settings *settings.Store

	aiMu     sync.Mutex
	aiCancel context.CancelFunc
	aiSeq    uint64

	autoMu          sync.Mutex
	autoStop        chan struct{}
	autoInterval    int
	autoStatus      GitFetchStatus
	autoLastFetched int
}

func init() {
	application.RegisterEvent[GitFetchStatus]("git:autofetch")
}

func NewGitService(store *gitops.Store, projects *project.Store, settingsStore *settings.Store) *GitService {
	return &GitService{
		store:    store,
		projects: projects,
		settings: settingsStore,
	}
}

func (s *GitService) registerAICancel(cancel context.CancelFunc) uint64 {
	s.aiMu.Lock()
	defer s.aiMu.Unlock()
	if s.aiCancel != nil {
		s.aiCancel()
	}
	s.aiSeq++
	s.aiCancel = cancel
	return s.aiSeq
}

func (s *GitService) clearAICancel(seq uint64) {
	s.aiMu.Lock()
	defer s.aiMu.Unlock()
	if s.aiSeq == seq {
		s.aiCancel = nil
	}
}

// CancelAI aborts any currently running Git AI operation immediately.
func (s *GitService) CancelAI() {
	s.aiMu.Lock()
	cancel := s.aiCancel
	s.aiCancel = nil
	s.aiMu.Unlock()
	if cancel != nil {
		cancel()
	}
}

// LoadWorkspace returns the cached repository list immediately (zero slow git status scan on startup).
// If no cache exists yet, it performs a fast structure-only scan and caches it.
func (s *GitService) LoadWorkspace() gitops.WorkspaceSnapshot {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	if cached, ok := s.store.LoadCachedSnapshot(); ok {
		gitOK, gitVer := gitops.CheckGitAvailable(ctx)
		cached.GitAvailable = gitOK
		cached.GitVersion = gitVer
		return *cached
	}
	snap := gitops.QuickScanWorkspace(ctx, s.store.GetConfig())
	s.store.SaveCachedSnapshot(snap)
	return snap
}

// ScanWorkspace performs an explicit full scan + live git status enrichment across all configured repos.
func (s *GitService) ScanWorkspace() gitops.WorkspaceSnapshot {
	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
	defer cancel()
	snap := gitops.ScanWorkspace(ctx, s.store.GetConfig())
	s.store.SaveCachedSnapshot(snap)
	return snap
}

// RefreshRepo refreshes live status for a single repository (~50ms) and updates the cached snapshot.
func (s *GitService) RefreshRepo(repoPath string) (*gitops.RepoNode, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	norm := gitops.NormalizePath(repoPath)
	cached, ok := s.store.LoadCachedSnapshot()
	if !ok {
		snap := gitops.QuickScanWorkspace(ctx, s.store.GetConfig())
		cached = &snap
	}
	var updated *gitops.RepoNode
	for i, r := range cached.AllRepos {
		if r != nil && r.ID == norm {
			updated = gitops.RefreshSingleRepo(ctx, r)
			cached.AllRepos[i] = updated
			break
		}
	}
	if updated == nil {
		return nil, fmt.Errorf("未在工作区中找到该仓库")
	}
	// Update matching node inside Roots and Pinned trees in-place
	var replaceInTree func(list []*gitops.RepoNode)
	replaceInTree = func(list []*gitops.RepoNode) {
		for i, n := range list {
			if n == nil {
				continue
			}
			if n.ID == norm {
				cp := *updated
				cp.Children = n.Children
				list[i] = &cp
			}
			if len(n.Children) > 0 {
				replaceInTree(n.Children)
			}
		}
	}
	replaceInTree(cached.Roots)
	replaceInTree(cached.Pinned)
	s.store.SaveCachedSnapshot(*cached)
	return updated, nil
}

// CloneRepo clones a remote Git URL locally, registers it as a tracked repo, and returns its local path.
func (s *GitService) CloneRepo(repoURL, parentDir, folderName, branch string, recursive bool) (string, error) {
	dest, err := gitops.CloneRepo(context.Background(), repoURL, parentDir, folderName, branch, recursive)
	if err != nil {
		return "", err
	}
	if _, err := s.store.AddSource(dest, gitops.SourceRepo, filepath.Base(dest), ""); err != nil {
		return dest, err
	}
	// Refresh structure cache immediately so the cloned repo appears in the sidebar
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	snap := gitops.QuickScanWorkspace(ctx, s.store.GetConfig())
	// Enrich just the newly cloned repo so branch/head are immediately populated
	destNorm := gitops.NormalizePath(dest)
	for i, r := range snap.AllRepos {
		if r != nil && r.ID == destNorm {
			snap.AllRepos[i] = gitops.RefreshSingleRepo(ctx, r)
		}
	}
	s.store.SaveCachedSnapshot(snap)
	return dest, nil
}

// AddSource registers a workspace root folder (recursive) or single repo folder.
func (s *GitService) AddSource(path, kind, name, group string) (gitops.RepoSource, error) {
	src, err := s.store.AddSource(path, gitops.SourceKind(kind), name, group)
	if err != nil {
		return src, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	snap := gitops.QuickScanWorkspace(ctx, s.store.GetConfig())
	s.store.SaveCachedSnapshot(snap)
	return src, nil
}

// RemoveSource removes a configured workspace/repo entry (does not delete files on disk).
func (s *GitService) RemoveSource(id string) error {
	if err := s.store.RemoveSource(id); err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	snap := gitops.QuickScanWorkspace(ctx, s.store.GetConfig())
	s.store.SaveCachedSnapshot(snap)
	return nil
}

// TogglePin toggles the pinned/starred state of a repository.
func (s *GitService) TogglePin(repoPath string) (bool, error) {
	return s.store.TogglePin(repoPath)
}

// AddGroup creates a custom virtual group name.
func (s *GitService) AddGroup(name string) error {
	return s.store.AddGroup(name)
}

// AssignSourceGroup assigns a configured source to a virtual group.
func (s *GitService) AssignSourceGroup(sourceID, group string) error {
	return s.store.AssignSourceGroup(sourceID, group)
}

// ImportFromDeployProjects imports all local project directories configured in Deploy pipelines.
func (s *GitService) ImportFromDeployProjects() (int, error) {
	if s.projects == nil {
		return 0, nil
	}
	list, err := s.projects.List()
	if err != nil {
		return 0, err
	}
	added := 0
	for _, p := range list {
		dir := strings.TrimSpace(p.Path)
		if dir == "" {
			continue
		}
		if _, err := s.store.AddSource(dir, gitops.SourceRepo, p.Name, "Deploy 流水线"); err == nil {
			added++
		}
	}
	return added, nil
}

// ListCommits returns paginated commit graph rows.
func (s *GitService) ListCommits(repoDir string, allBranches bool, query string, skip, limit int) (gitops.CommitListResult, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	return gitops.ListCommits(ctx, repoDir, allBranches, query, skip, limit)
}

// GetCommitDetail returns full commit metadata, changed file list, and unified diff.
func (s *GitService) GetCommitDetail(repoDir, hash string) (gitops.CommitDetail, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	return gitops.GetCommitDetail(ctx, repoDir, hash)
}

// GetCommitFileDiff returns the unified diff for one file in a commit.
func (s *GitService) GetCommitFileDiff(repoDir, hash, filePath string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	return gitops.GetCommitFileDiff(ctx, repoDir, hash, filePath)
}

// GetWorkingStatus returns staged, unstaged, and conflicted files for a repository.
func (s *GitService) GetWorkingStatus(repoDir string) (gitops.WorkingStatus, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	return gitops.GetWorkingStatus(ctx, repoDir)
}

// GetWorkingFileDiff returns the unified diff for a staged or unstaged working file.
func (s *GitService) GetWorkingFileDiff(repoDir, filePath string, staged bool) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	return gitops.GetWorkingFileDiff(ctx, repoDir, filePath, staged)
}

// StageFiles stages selected paths (or all changes if paths is empty).
func (s *GitService) StageFiles(repoDir string, paths []string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	return gitops.StageFiles(ctx, repoDir, paths)
}

// UnstageFiles unstages selected paths (or all if paths is empty).
func (s *GitService) UnstageFiles(repoDir string, paths []string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	return gitops.UnstageFiles(ctx, repoDir, paths)
}

// DiscardFile discards unstaged edits or removes an untracked file.
func (s *GitService) DiscardFile(repoDir, filePath string, untracked bool) error {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	return gitops.DiscardFile(ctx, repoDir, filePath, untracked)
}

// Commit creates a new commit with the given message.
func (s *GitService) Commit(repoDir, message string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	return gitops.Commit(ctx, repoDir, message)
}

// Fetch runs git fetch --prune --all.
func (s *GitService) Fetch(repoDir string) (string, error) {
	return gitops.Fetch(context.Background(), repoDir)
}

// Pull runs git pull (or git pull --rebase).
func (s *GitService) Pull(repoDir string, rebase bool) (string, error) {
	return gitops.Pull(context.Background(), repoDir, rebase)
}

// Push runs git push (setting upstream automatically if needed).
func (s *GitService) Push(repoDir string) (string, error) {
	return gitops.Push(context.Background(), repoDir)
}

// ListBranches returns local and remote branches.
func (s *GitService) ListBranches(repoDir string) ([]gitops.BranchInfo, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	return gitops.ListBranches(ctx, repoDir)
}

// SwitchBranch checks out a local or remote branch.
func (s *GitService) SwitchBranch(repoDir, branch string, isRemote bool) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	return gitops.SwitchBranch(ctx, repoDir, branch, isRemote)
}

// CreateBranch creates and switches to a new branch.
func (s *GitService) CreateBranch(repoDir, newBranch, startPoint string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	return gitops.CreateBranch(ctx, repoDir, newBranch, startPoint)
}

// DeleteBranch deletes a local branch.
func (s *GitService) DeleteBranch(repoDir, branch string, force bool) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	return gitops.DeleteBranch(ctx, repoDir, branch, force)
}

// ListStashes lists all stash entries in repoDir.
func (s *GitService) ListStashes(repoDir string) ([]gitops.StashEntry, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	return gitops.ListStashes(ctx, repoDir)
}

// StashPush stashes current changes (including untracked files).
func (s *GitService) StashPush(repoDir, message string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	return gitops.StashPush(ctx, repoDir, message)
}

// StashAction runs apply, pop, or drop on a stash ref.
func (s *GitService) StashAction(repoDir, action, ref string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	return gitops.StashAction(ctx, repoDir, action, ref)
}

// ListSubmodules returns detailed submodule pointer alignment info for a parent repo.
func (s *GitService) ListSubmodules(parentDir string) ([]gitops.SubmoduleInfo, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	return gitops.ListSubmodules(ctx, parentDir)
}

// SubmoduleInitUpdate runs git submodule update --init --recursive.
func (s *GitService) SubmoduleInitUpdate(parentDir string) (string, error) {
	return gitops.SubmoduleInitUpdate(context.Background(), parentDir)
}

// SubmoduleSyncPin aligns one submodule (or all) to the parent repo's pinned commit.
func (s *GitService) SubmoduleSyncPin(parentDir, relPath string) (string, error) {
	return gitops.SubmoduleSyncPin(context.Background(), parentDir, relPath)
}

// SubmodulePinToParent stages the submodule's current HEAD commit in the parent repo.
func (s *GitService) SubmodulePinToParent(parentDir, relPath string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	return gitops.SubmodulePinToParent(ctx, parentDir, relPath)
}

// SubmodulePullAll safely pulls all initialized submodules of a parent repo.
func (s *GitService) SubmodulePullAll(parentDir string) ([]gitops.BatchOpItem, error) {
	return gitops.SubmodulePullAll(context.Background(), parentDir)
}

// PullWithSubmodules pulls the parent repo and recursively syncs all submodules.
func (s *GitService) PullWithSubmodules(parentDir string) (string, error) {
	return gitops.PullWithSubmodules(context.Background(), parentDir)
}

// CleanStaleLocks removes stale index.lock files in .git and .git/modules/**.
func (s *GitService) CleanStaleLocks(repoDir string) (int, error) {
	return gitops.CleanStaleLocks(repoDir)
}

// CheckoutRef fetches and checks out a specific commit hash, branch, or tag in repoDir.
func (s *GitService) CheckoutRef(repoDir, ref string) (string, error) {
	return gitops.CheckoutRef(context.Background(), repoDir, ref)
}

// BatchCheckoutRefs concurrently checks out target commit hashes across multiple repos.
func (s *GitService) BatchCheckoutRefs(targets []gitops.ManifestTarget, skipDirty bool) []gitops.BatchOpItem {
	return gitops.BatchCheckoutRefs(context.Background(), targets, skipDirty)
}

// ParseManifestLocal parses pasted service version info locally and fuzzy-matches known repos.
func (s *GitService) ParseManifestLocal(rawText string) []gitops.ManifestMatch {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	snap := gitops.ScanWorkspace(ctx, s.store.GetConfig())
	return gitops.ParseManifestLocal(rawText, snap.AllRepos)
}

// ParseManifestAI uses the configured global AI to intelligently parse pasted service version
// lists and map them to the discovered local repositories + Git commit hashes (cancellable).
func (s *GitService) ParseManifestAI(rawText string) ([]gitops.ManifestMatch, error) {
	if strings.TrimSpace(rawText) == "" {
		return nil, fmt.Errorf("请先粘贴服务版本清单")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	seq := s.registerAICancel(cancel)
	defer func() {
		s.clearAICancel(seq)
		cancel()
	}()

	snap := gitops.ScanWorkspace(ctx, s.store.GetConfig())
	repoByNorm := make(map[string]*gitops.RepoNode, len(snap.AllRepos))
	var repoLines []string
	for _, r := range snap.AllRepos {
		if r == nil {
			continue
		}
		repoByNorm[gitops.NormalizePath(r.Path)] = r
		repoLines = append(repoLines, fmt.Sprintf("- name: %s | path: %s | relPath: %s | kind: %s", r.Name, r.Path, r.RelPath, r.Kind))
	}

	aiCfg, err := s.loadAIConfig(`你是一位熟悉微服务与 Git Submodule 架构的研发助手。
用户会粘贴一段远端环境的服务版本清单（每行包含服务名和带 Git Commit Hash 的版本号，如 dev-ba4e05d 或 feature-deep-charge-8398fb3），同时提供本机已扫描出的 Git 仓库列表。
请你提取每个服务对应的 Git Commit Hash（仅提取 7~40 位十六进制哈希本身，不要带分支前缀），并匹配到最合适的本机仓库 path（如果无法匹配则 repoPath 填空字符串 ""）。
严格只输出纯 JSON 数组，不要包裹 markdown 代码块，不要输出任何额外解释！格式如下：
[{"serviceName":"Task Manager (task-manager)","rawVersion":"dev-ba4e05d","targetHash":"ba4e05d","repoPath":"D:\\..."}]`)
	if err != nil {
		return nil, err
	}

	prompt := fmt.Sprintf("本机已扫描的 Git 仓库列表：\n%s\n\n用户粘贴的远端服务版本清单：\n%s",
		strings.Join(repoLines, "\n"), rawText)
	res, err := translate.CompleteAI(ctx, aiCfg, prompt)
	if err != nil {
		return nil, err
	}

	rawJSON := strings.TrimSpace(res.Text)
	// Strip accidental ```json fences if model included them
	if strings.HasPrefix(rawJSON, "```") {
		if nl := strings.Index(rawJSON, "\n"); nl > 0 {
			rawJSON = rawJSON[nl+1:]
		}
		rawJSON = strings.TrimSuffix(strings.TrimSpace(rawJSON), "```")
		rawJSON = strings.TrimSpace(rawJSON)
	}
	if arrStart := strings.Index(rawJSON, "["); arrStart >= 0 {
		if arrEnd := strings.LastIndex(rawJSON, "]"); arrEnd > arrStart {
			rawJSON = rawJSON[arrStart : arrEnd+1]
		}
	}

	type aiRow struct {
		ServiceName string `json:"serviceName"`
		RawVersion  string `json:"rawVersion"`
		TargetHash  string `json:"targetHash"`
		RepoPath    string `json:"repoPath"`
	}
	var parsed []aiRow
	if err := json.Unmarshal([]byte(rawJSON), &parsed); err != nil {
		return nil, fmt.Errorf("AI 返回的 JSON 解析失败，可改用「快速本地解析」：%w", err)
	}

	out := make([]gitops.ManifestMatch, 0, len(parsed))
	seen := map[string]bool{}
	for _, row := range parsed {
		hash := strings.ToLower(strings.TrimSpace(row.TargetHash))
		if hash == "" {
			continue
		}
		m := gitops.ManifestMatch{
			ServiceName: strings.TrimSpace(row.ServiceName),
			RawVersion:  strings.TrimSpace(row.RawVersion),
			TargetHash:  hash,
			Confidence:  "unmatched",
		}
		if r, ok := repoByNorm[gitops.NormalizePath(row.RepoPath)]; ok {
			dedupKey := r.ID + "|" + hash
			if seen[dedupKey] {
				continue
			}
			seen[dedupKey] = true
			m.RepoPath = r.Path
			m.RepoName = r.Name
			m.CurrentHash = r.HeadShort
			m.DirtyCount = r.DirtyCount
			m.Confidence = "ai"
			m.AlreadySynced = r.HeadShort != "" &&
				(strings.HasPrefix(hash, strings.ToLower(r.HeadShort)) ||
					strings.HasPrefix(strings.ToLower(r.HeadShort), hash))
			m.Selected = !m.AlreadySynced
		}
		out = append(out, m)
	}
	return out, nil
}

// BatchFetch fetches multiple repositories concurrently.
func (s *GitService) BatchFetch(repoPaths []string) []gitops.BatchOpItem {
	return gitops.BatchFetch(context.Background(), repoPaths)
}

// BatchSafePull pulls clean repositories and skips dirty ones safely.
func (s *GitService) BatchSafePull(repoPaths []string) []gitops.BatchOpItem {
	return gitops.BatchSafePull(context.Background(), repoPaths)
}

// ============================================================================
// Tags / Cherry-pick / Revert / File History / Blame / Worktrees
// ============================================================================

// ListTags returns all tags in repoDir, newest first.
func (s *GitService) ListTags(repoDir string) ([]gitops.TagInfo, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	return gitops.ListTags(ctx, repoDir)
}

// CreateTag creates a lightweight or annotated tag at startPoint (default HEAD).
func (s *GitService) CreateTag(repoDir, name, startPoint, message string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	return gitops.CreateTag(ctx, repoDir, name, startPoint, message)
}

// DeleteTag removes a local tag.
func (s *GitService) DeleteTag(repoDir, name string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	return gitops.DeleteTag(ctx, repoDir, name)
}

// PushTag pushes one tag (name) or all tags (name == "--all") to origin.
func (s *GitService) PushTag(repoDir, name string) (string, error) {
	return gitops.PushTag(context.Background(), repoDir, name)
}

// CherryPick applies commit(s) onto the current branch (noCommit stages only).
func (s *GitService) CherryPick(repoDir, hash string, noCommit bool) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	return gitops.CherryPick(ctx, repoDir, hash, noCommit)
}

// CherryPickAbort aborts an in-progress cherry-pick.
func (s *GitService) CherryPickAbort(repoDir string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	return gitops.CherryPickAbort(ctx, repoDir)
}

// Revert undoes a commit via an inverse commit (noCommit stages only).
func (s *GitService) Revert(repoDir, hash string, noCommit bool) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	return gitops.Revert(ctx, repoDir, hash, noCommit)
}

// RevertAbort aborts an in-progress revert.
func (s *GitService) RevertAbort(repoDir string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	return gitops.RevertAbort(ctx, repoDir)
}

// ListFileHistory returns commits touching one file (--follow), newest first.
func (s *GitService) ListFileHistory(repoDir, filePath string, limit int) ([]gitops.FileHistoryEntry, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	return gitops.ListFileHistory(ctx, repoDir, filePath, limit)
}

// GetFileBlame returns per-line authorship for a file.
func (s *GitService) GetFileBlame(repoDir, filePath string) ([]gitops.BlameLine, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	return gitops.GetFileBlame(ctx, repoDir, filePath)
}

// ListWorktrees returns linked worktrees of repoDir.
func (s *GitService) ListWorktrees(repoDir string) ([]gitops.WorktreeInfo, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	return gitops.ListWorktrees(ctx, repoDir)
}

// AddWorktree creates a linked worktree, optionally with a new branch.
func (s *GitService) AddWorktree(repoDir, wtPath, newBranch, startPoint string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	return gitops.AddWorktree(ctx, repoDir, wtPath, newBranch, startPoint)
}

// RemoveWorktree removes a linked worktree (force deletes even with changes).
func (s *GitService) RemoveWorktree(repoDir, wtPath string, force bool) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	return gitops.RemoveWorktree(ctx, repoDir, wtPath, force)
}

// LockWorktree protects a worktree from accidental removal.
func (s *GitService) LockWorktree(repoDir, wtPath, reason string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	return gitops.LockWorktree(ctx, repoDir, wtPath, reason)
}

// UnlockWorktree removes a worktree lock.
func (s *GitService) UnlockWorktree(repoDir, wtPath string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	return gitops.UnlockWorktree(ctx, repoDir, wtPath)
}

// ============================================================================
// Auto-fetch: background periodic fetch with behind-count notification
// ============================================================================

// GitFetchStatus reports the result of the most recent auto-fetch cycle.
type GitFetchStatus struct {
	Running   bool     `json:"running"`
	LastRun   string   `json:"lastRun,omitempty"`
	ReposFetched int      `json:"reposFetched"`
	BehindMap []string `json:"behind,omitempty"` // "repo (branch): behind N" entries
	Err       string   `json:"error,omitempty"`
}

// StartAutoFetch launches a background goroutine that periodically fetches
// all configured repos and reports behind counts. Safe to call repeatedly;
// each call replaces the previous schedule (intervalSec <= 0 disables).
func (s *GitService) StartAutoFetch(intervalSec int) error {
	return s.startAutoFetch(intervalSec, nil)
}

// startAutoFetch allows tests to inject a fetch function.
func (s *GitService) startAutoFetch(intervalSec int, fetchFn func(ctx context.Context, dir string) (string, error)) error {
	if intervalSec <= 0 {
		s.stopAutoFetch()
		return nil
	}
	if intervalSec < 60 {
		intervalSec = 60 // never hammer remotes more than once a minute
	}

	s.autoMu.Lock()
	// Replace existing ticker
	if s.autoStop != nil {
		close(s.autoStop)
		s.autoStop = nil
	}
	stop := make(chan struct{})
	s.autoStop = stop
	s.autoInterval = intervalSec
	s.autoMu.Unlock()

	go func() {
		ticker := time.NewTicker(time.Duration(intervalSec) * time.Second)
		defer ticker.Stop()
		// First run after one interval, not immediately at app start (avoid
		// competing with startup scans / offline laptops).
		for {
			select {
			case <-stop:
				return
			case <-ticker.C:
				s.runAutoFetchCycle(fetchFn)
			}
		}
	}()
	return nil
}

func (s *GitService) stopAutoFetch() {
	s.autoMu.Lock()
	if s.autoStop != nil {
		close(s.autoStop)
		s.autoStop = nil
	}
	s.autoMu.Unlock()
}

func (s *GitService) runAutoFetchCycle(fetchFn func(ctx context.Context, dir string) (string, error)) {
	if fetchFn == nil {
		fetchFn = gitops.Fetch
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()

	// Collect all repo paths from the cached snapshot instead of a full rescan.
	cached, ok := s.store.LoadCachedSnapshot()
	var paths []string
	if ok {
		for _, r := range cached.AllRepos {
			if r != nil && r.Path != "" {
				paths = append(paths, r.Path)
			}
		}
	}
	if len(paths) == 0 {
		return
	}

	behind := s.execFetchCycle(ctx, fetchFn, paths, nil)
	fetched := 0
	s.autoMu.Lock()
	fetched = s.autoLastFetched
	s.autoMu.Unlock()

	status := GitFetchStatus{
		Running:   true,
		LastRun:   time.Now().Format("15:04:05"),
		ReposFetched:  fetched,
		BehindMap: behind,
	}
	s.autoMu.Lock()
	s.autoStatus = status
	s.autoMu.Unlock()

	if len(behind) > 0 {
		if a := application.Get(); a != nil {
			a.Event.Emit("git:autofetch", status)
		}
	}
}

// execFetchCycle fetches every path and counts behind commits. listBehind is
// injectable for tests; when nil the real git rev-list is used. Returns the
// behind entries and stores the fetch success count in autoLastFetched.
func (s *GitService) execFetchCycle(ctx context.Context, fetchFn func(ctx context.Context, dir string) (string, error), paths []string, listBehind func(ctx context.Context, dir string) (int, error)) []string {
	fetched := 0
	for _, p := range paths {
		select {
		case <-ctx.Done():
			s.autoMu.Lock()
			s.autoLastFetched = fetched
			s.autoMu.Unlock()
			return nil
		default:
		}
		if _, err := fetchFn(ctx, p); err == nil {
			fetched++
		}
	}
	s.autoMu.Lock()
	s.autoLastFetched = fetched
	s.autoMu.Unlock()

	if listBehind == nil {
		listBehind = func(ctx context.Context, dir string) (int, error) {
			out, err := gitops.RunGit(ctx, dir, "rev-list", "--count", "HEAD..@{upstream}")
			if err != nil {
				return 0, err
			}
			n := 0
			for _, ch := range strings.TrimSpace(out) {
				if ch >= '0' && ch <= '9' {
					n = n*10 + int(ch-'0')
				} else {
					return 0, fmt.Errorf("unexpected rev-list output: %q", out)
				}
			}
			return n, nil
		}
	}

	var behind []string
	for _, p := range paths {
		n, err := listBehind(ctx, p)
		if err != nil || n <= 0 {
			continue
		}
		br, _ := gitops.RunGit(ctx, p, "symbolic-ref", "--short", "HEAD")
		behind = append(behind, fmt.Sprintf("%s (%s): 落后 %d 个提交", filepath.Base(p), strings.TrimSpace(br), n))
	}
	return behind
}

// runAutoFetchCycleForTest drives the cycle with injected fetch + behind
// functions and a fake path list, bypassing the store (used by unit tests).
func (s *GitService) runAutoFetchCycleForTest(fetchFn func(ctx context.Context, dir string) (string, error), behindByPath map[string]int) {
	paths := make([]string, 0, len(behindByPath)+1)
	for p := range behindByPath {
		paths = append(paths, p)
	}
	if len(paths) == 0 {
		paths = []string{`D:\code\api`, `D:\code\web`}
	}
	behind := s.execFetchCycle(context.Background(), fetchFn, paths, func(_ context.Context, dir string) (int, error) {
		return behindByPath[dir], nil
	})

	status := GitFetchStatus{
		Running:   true,
		LastRun:   time.Now().Format("15:04:05"),
		ReposFetched:  func() int { s.autoMu.Lock(); defer s.autoMu.Unlock(); return s.autoLastFetched }(),
		BehindMap: behind,
	}
	s.autoMu.Lock()
	s.autoStatus = status
	s.autoMu.Unlock()
}

// GetAutoFetchStatus returns the last auto-fetch cycle summary.
func (s *GitService) GetAutoFetchStatus() GitFetchStatus {
	s.autoMu.Lock()
	defer s.autoMu.Unlock()
	return s.autoStatus
}

// OpenInTerminal opens the native OS terminal at repoDir.
func (s *GitService) OpenInTerminal(repoDir string) error {
	clean := filepath.Clean(strings.TrimSpace(repoDir))
	if clean == "" {
		return fmt.Errorf("目录路径为空")
	}
	if runtime.GOOS == "windows" {
		if _, err := exec.LookPath("wt.exe"); err == nil {
			return exec.Command("wt.exe", "-d", clean).Start()
		}
		cmd := exec.Command("cmd.exe", "/c", "start", "powershell.exe", "-NoExit", "-Command", fmt.Sprintf("Set-Location -LiteralPath '%s'", strings.ReplaceAll(clean, "'", "''")))
		return cmd.Start()
	}
	return nil
}

// ============================================================================
// Cancellable Global AI Helpers for Git Workbench
// ============================================================================

func (s *GitService) loadAIConfig(sysPrompt string) (translate.AIConfig, error) {
	cfg, err := s.settings.Get()
	if err != nil {
		return translate.AIConfig{}, err
	}
	model := strings.TrimSpace(cfg.AIModel)
	if model == "" {
		model = strings.TrimSpace(cfg.TranslateAIModel)
	}
	return translate.AIConfig{
		Protocol:     cfg.AIProtocol,
		BaseURL:      cfg.AIBaseURL,
		APIKey:       cfg.AIAPIKey,
		Model:        model,
		SystemPrompt: sysPrompt,
	}, nil
}

// GenerateCommitMessage reads the staged diff (or unstaged diff if nothing staged)
// and asks the global AI to draft a concise Conventional Commits message.
func (s *GitService) GenerateCommitMessage(repoDir string) (translate.Result, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	seq := s.registerAICancel(cancel)
	defer func() {
		s.clearAICancel(seq)
		cancel()
	}()

	diff, _ := gitops.RunGit(ctx, repoDir, "diff", "--cached", "--no-color")
	if strings.TrimSpace(diff) == "" {
		diff, _ = gitops.RunGit(ctx, repoDir, "diff", "--no-color")
	}
	if strings.TrimSpace(diff) == "" {
		return translate.Result{}, fmt.Errorf("当前没有检测到已暂存或已修改的代码 Diff，请先暂存改动")
	}
	if len(diff) > 16000 {
		diff = diff[:16000] + "\n...(Diff 已截断)"
	}

	aiCfg, err := s.loadAIConfig(`你是一位资深软件工程师。请根据提供的 Git Diff 生成一条清晰、专业、简洁的 Conventional Commits 提交说明：
1. 第一行格式：<type>(<scope>): <中文简明摘要>（如 feat(git): 支持子仓库指针自动检测与同步），不超过 72 字符。
2. 如有多个要点，空一行后用 2-4 条简洁的 "- " 列表概括核心改动。
3. 严禁输出代码块围栏或多余开场白，只输出可直接提交的 Commit Message 文本。`)
	if err != nil {
		return translate.Result{}, err
	}
	res, err := translate.CompleteAI(ctx, aiCfg, "以下是待提交的 Git Diff：\n\n"+diff)
	if err != nil {
		return translate.Result{}, err
	}
	res.Text = strings.TrimSpace(res.Text)
	return res, nil
}

// ExplainCommit summarizes what a specific commit changed, why, and potential impact.
func (s *GitService) ExplainCommit(repoDir, hash string) (translate.Result, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	seq := s.registerAICancel(cancel)
	defer func() {
		s.clearAICancel(seq)
		cancel()
	}()

	detail, err := gitops.GetCommitDetail(ctx, repoDir, hash)
	if err != nil {
		return translate.Result{}, err
	}
	diff := detail.Diff
	if len(diff) > 16000 {
		diff = diff[:16000] + "\n...(Diff 已截断)"
	}

	aiCfg, err := s.loadAIConfig(`你是一位资深代码评审专家。请用简洁清晰的中文 Markdown 解读这次 Git 提交：
1. **核心目的**：一句话概括这次提交解决了什么问题或新增了什么功能。
2. **关键改动**：分条列出核心文件与逻辑变更（代码标识符用反引号包裹）。
3. **注意事项 / 影响面**：指出可能影响到的模块、兼容性或需要回归测试的点（若无风险简述即可）。`)
	if err != nil {
		return translate.Result{}, err
	}
	prompt := fmt.Sprintf("提交：%s (%s)\n作者：%s\n时间：%s\n说明：%s\n%s\n\nDiff：\n%s",
		detail.ShortHash, detail.Hash, detail.Author, detail.IsoTime, detail.Subject, detail.Body, diff)
	return translate.CompleteAI(ctx, aiCfg, prompt)
}

// GenerateSummary gathers recent commits across 1..N repositories within days
// and generates a structured Markdown Weekly Report or PR Summary.
func (s *GitService) GenerateSummary(repoPaths []string, days int, kind string) (translate.Result, error) {
	if len(repoPaths) == 0 {
		return translate.Result{}, fmt.Errorf("请至少选择一个仓库")
	}
	if days <= 0 || days > 90 {
		days = 7
	}
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	seq := s.registerAICancel(cancel)
	defer func() {
		s.clearAICancel(seq)
		cancel()
	}()

	var sb strings.Builder
	totalCommits := 0
	for _, rp := range repoPaths {
		out, err := gitops.RunGit(ctx, rp, "log", fmt.Sprintf("--since=%d days ago", days), "-n40", "--format=%h | %ad | %an | %s", "--date=short")
		if err != nil || strings.TrimSpace(out) == "" {
			continue
		}
		lines := strings.Split(strings.TrimSpace(out), "\n")
		totalCommits += len(lines)
		sb.WriteString(fmt.Sprintf("### 仓库：%s\n%s\n\n", filepath.Base(rp), strings.TrimSpace(out)))
	}
	if totalCommits == 0 {
		return translate.Result{}, fmt.Errorf("所选仓库在最近 %d 天内没有提交记录", days)
	}

	sysPrompt := `你是一位技术团队负责人。请根据以下多仓库 Git 提交记录，汇总生成一份结构清晰、可直接汇报的中文 Markdown 工作周报（按「核心进展 / 功能迭代 / Bug 修复 / 后续计划」归类，合并同类提交，语言精炼专业）。`
	if kind == "pr" {
		sysPrompt = `你是一位资深工程师。请根据以下 Git 提交记录，生成一份专业的 Markdown PR Summary（包含：变更背景、核心改动清单、影响范围与验证清单）。`
	}
	aiCfg, err := s.loadAIConfig(sysPrompt)
	if err != nil {
		return translate.Result{}, err
	}
	return translate.CompleteAI(ctx, aiCfg, sb.String())
}

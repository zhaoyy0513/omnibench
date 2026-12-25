package gitops

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func initTestRepo(t *testing.T, dir string) {
	t.Helper()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	if _, err := RunGit(ctx, dir, "init", "-b", "main"); err != nil {
		// Fallback for older git without -b
		if _, err2 := RunGit(ctx, dir, "init"); err2 != nil {
			t.Fatalf("git init failed: %v", err2)
		}
	}
	_, _ = RunGit(ctx, dir, "config", "user.name", "Test User")
	_, _ = RunGit(ctx, dir, "config", "user.email", "test@example.com")
	if err := os.WriteFile(filepath.Join(dir, "README.md"), []byte("# Hello\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := RunGit(ctx, dir, "add", "-A"); err != nil {
		t.Fatal(err)
	}
	if _, err := RunGit(ctx, dir, "commit", "-m", "chore: initial commit"); err != nil {
		t.Fatal(err)
	}
}

func TestScanTopologyFiveTypes(t *testing.T) {
	ctx := context.Background()
	if ok, _ := CheckGitAvailable(ctx); !ok {
		t.Skip("git not installed")
	}

	wsRoot := t.TempDir()

	// 1. Standalone repo
	standaloneDir := filepath.Join(wsRoot, "standalone-app")
	initTestRepo(t, standaloneDir)

	// 2. Main repo + Git Worktree
	mainWtDir := filepath.Join(wsRoot, "wt-main")
	initTestRepo(t, mainWtDir)
	wtChildDir := filepath.Join(wsRoot, "wt-hotfix")
	if _, err := RunGit(ctx, mainWtDir, "worktree", "add", "-b", "hotfix/1", wtChildDir); err != nil {
		t.Fatalf("worktree add failed: %v", err)
	}

	// 3. Parent repo + Submodule child + Nested independent repo
	subOriginDir := filepath.Join(t.TempDir(), "sub-origin")
	initTestRepo(t, subOriginDir)

	parentDir := filepath.Join(wsRoot, "monorepo-parent")
	initTestRepo(t, parentDir)
	if _, err := RunGit(ctx, parentDir, "-c", "protocol.file.allow=always", "submodule", "add", subOriginDir, "libs/core-sdk"); err != nil {
		t.Fatalf("submodule add failed: %v", err)
	}
	if _, err := RunGit(ctx, parentDir, "commit", "-m", "feat: add core-sdk submodule"); err != nil {
		t.Fatal(err)
	}

	// Nested independent repo inside parentDir (NOT in .gitmodules)
	nestedDir := filepath.Join(parentDir, "tools", "nested-script")
	initTestRepo(t, nestedDir)

	// Advance submodule by 1 commit to trigger "drifted" status
	subWorkingDir := filepath.Join(parentDir, "libs", "core-sdk")
	if err := os.WriteFile(filepath.Join(subWorkingDir, "extra.txt"), []byte("drift\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := RunGit(ctx, subWorkingDir, "add", "-A"); err != nil {
		t.Fatal(err)
	}
	if _, err := RunGit(ctx, subWorkingDir, "commit", "-m", "feat: advance submodule"); err != nil {
		t.Fatal(err)
	}

	// Configure store & scan
	store := NewStoreAt(filepath.Join(t.TempDir(), "git_workspaces.json"))
	if _, err := store.AddSource(wsRoot, SourceWorkspace, "Test Workspace", "Backend"); err != nil {
		t.Fatal(err)
	}
	if _, err := store.TogglePin(standaloneDir); err != nil {
		t.Fatal(err)
	}

	snap := ScanWorkspace(ctx, store.GetConfig())
	if !snap.GitAvailable {
		t.Fatalf("expected GitAvailable=true")
	}
	if len(snap.Pinned) != 1 || snap.Pinned[0].Name != "standalone-app" {
		t.Fatalf("expected 1 pinned repo standalone-app, got %+v", snap.Pinned)
	}

	byName := map[string]*RepoNode{}
	for _, n := range snap.AllRepos {
		byName[n.Name] = n
	}

	if got := byName["standalone-app"]; got == nil || got.Kind != RepoStandalone {
		t.Fatalf("expected standalone-app=standalone, got %+v", got)
	}
	if got := byName["monorepo-parent"]; got == nil || got.Kind != RepoParent || got.SubmoduleCount != 1 || got.NestedCount != 1 || got.SubmoduleDrift != 1 {
		t.Fatalf("expected monorepo-parent=parent (sub=1, nested=1, drift=1), got %+v", got)
	}
	if got := byName["core-sdk"]; got == nil || got.Kind != RepoSubmodule || got.SubmoduleStatus != "drifted" {
		t.Fatalf("expected core-sdk=submodule (drifted), got %+v", got)
	}
	if got := byName["nested-script"]; got == nil || got.Kind != RepoNested {
		t.Fatalf("expected nested-script=nested, got %+v", got)
	}
	if got := byName["wt-hotfix"]; got == nil || got.Kind != RepoWorktree {
		t.Fatalf("expected wt-hotfix=worktree, got %+v", got)
	}
}

func TestGraphStagingAndDetail(t *testing.T) {
	ctx := context.Background()
	if ok, _ := CheckGitAvailable(ctx); !ok {
		t.Skip("git not installed")
	}
	repoDir := filepath.Join(t.TempDir(), "graph-repo")
	initTestRepo(t, repoDir)

	// Create a feature branch, commit, switch back, merge
	if _, err := CreateBranch(ctx, repoDir, "feat/timeline", ""); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repoDir, "feature.go"), []byte("package main\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := StageFiles(ctx, repoDir, []string{"feature.go"}); err != nil {
		t.Fatal(err)
	}
	ws, err := GetWorkingStatus(ctx, repoDir)
	if err != nil || len(ws.Staged) != 1 {
		t.Fatalf("expected 1 staged file, got %+v (err=%v)", ws, err)
	}
	if _, err := Commit(ctx, repoDir, "feat: add feature.go"); err != nil {
		t.Fatal(err)
	}

	res, err := ListCommits(ctx, repoDir, true, "", 0, 20)
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Commits) != 2 {
		t.Fatalf("expected 2 commits, got %d", len(res.Commits))
	}
	detail, err := GetCommitDetail(ctx, repoDir, res.Commits[0].Hash)
	if err != nil {
		t.Fatal(err)
	}
	if len(detail.Files) != 1 || detail.Files[0].Path != "feature.go" {
		t.Fatalf("expected feature.go in commit detail, got %+v", detail.Files)
	}

	// Test CheckoutRef by short commit hash
	firstHash := res.Commits[1].ShortHash
	resolved, err := CheckoutRef(ctx, repoDir, firstHash)
	if err != nil {
		t.Fatalf("CheckoutRef(%s) failed: %v", firstHash, err)
	}
	if resolved == "" {
		t.Fatalf("expected resolved commit summary")
	}

	// Test BatchCheckoutRefs skipping already-synced repo
	batchRes := BatchCheckoutRefs(ctx, []ManifestTarget{
		{RepoPath: repoDir, TargetRef: firstHash},
	}, true)
	if len(batchRes) != 1 || batchRes[0].Status != "skipped" {
		t.Fatalf("expected already-synced repo to be skipped, got %+v", batchRes)
	}
}

func TestParseManifestLocal(t *testing.T) {
	repos := []*RepoNode{
		{ID: "1", Name: "prime-task-manager", Path: `D:\ws\prime-task-manager`, HeadShort: "1111111"},
		{ID: "2", Name: "prime-traffic-manager", Path: `D:\ws\prime-traffic-manager`, HeadShort: "bfd38b8"},
		{ID: "3", Name: "prime-inventory", Path: `D:\ws\prime-inventory`, HeadShort: "2222222"},
	}
	sample := `
Task Manager	task-manager	dev-ba4e05d
Traffic Manager	traffic	dev-bfd38b8
Inventory	inventory	feature-deep-charge-8398fb3
`
	matches := ParseManifestLocal(sample, repos)
	if len(matches) != 3 {
		t.Fatalf("expected 3 parsed matches, got %d: %+v", len(matches), matches)
	}
	if matches[0].TargetHash != "ba4e05d" || matches[0].RepoName != "prime-task-manager" || !matches[0].Selected {
		t.Fatalf("unexpected match[0]: %+v", matches[0])
	}
	if matches[1].TargetHash != "bfd38b8" || !matches[1].AlreadySynced || matches[1].Selected {
		t.Fatalf("expected traffic already synced, got %+v", matches[1])
	}
	if matches[2].TargetHash != "8398fb3" || matches[2].RepoName != "prime-inventory" {
		t.Fatalf("unexpected match[2]: %+v", matches[2])
	}
}

func TestQuickScanAndCloneRepo(t *testing.T) {
	ctx := context.Background()
	if ok, _ := CheckGitAvailable(ctx); !ok {
		t.Skip("git not installed")
	}

	originDir := filepath.Join(t.TempDir(), "demo-origin")
	initTestRepo(t, originDir)

	cloneParent := t.TempDir()
	clonedPath, err := CloneRepo(ctx, originDir, cloneParent, "my-cloned-repo", "", false)
	if err != nil {
		t.Fatalf("CloneRepo failed: %v", err)
	}
	if filepath.Base(clonedPath) != "my-cloned-repo" {
		t.Fatalf("unexpected clonedPath: %s", clonedPath)
	}

	store := NewStoreAt(filepath.Join(t.TempDir(), "git_workspaces.json"))
	if _, err := store.AddSource(clonedPath, SourceRepo, "my-cloned-repo", ""); err != nil {
		t.Fatal(err)
	}

	quickSnap := QuickScanWorkspace(ctx, store.GetConfig())
	if len(quickSnap.AllRepos) != 1 || quickSnap.AllRepos[0].Name != "my-cloned-repo" {
		t.Fatalf("expected 1 repo in quick scan, got %+v", quickSnap.AllRepos)
	}

	refreshed := RefreshSingleRepo(ctx, quickSnap.AllRepos[0])
	if refreshed == nil || refreshed.Branch == "" || refreshed.HeadShort == "" {
		t.Fatalf("expected RefreshSingleRepo to populate branch/head, got %+v", refreshed)
	}
}

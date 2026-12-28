package gitops

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// initTestRepo2 creates a real git repo with deterministic commits for testing.
func initTestRepo2(t *testing.T) string {
	t.Helper()
	ctx := context.Background()
	dir := t.TempDir()
	run := func(args ...string) {
		_, err := RunGit(ctx, dir, args...)
		if err != nil {
			t.Fatalf("git %v: %v", args, err)
		}
	}
	if _, err := RunGit(ctx, dir, "init", "-b", "main"); err != nil {
		t.Skipf("git unavailable: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "hello.txt"), []byte("line one\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	run("add", ".")
	run("-c", "user.name=T1", "-c", "user.email=t1@test", "commit", "-m", "add hello")
	if err := os.WriteFile(filepath.Join(dir, "hello.txt"), []byte("line one\nline two\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	run("-c", "user.name=T2", "-c", "user.email=t2@test", "commit", "-am", "add line two")
	return dir
}

func TestTagLifecycle(t *testing.T) {
	ctx := context.Background()
	dir := initTestRepo2(t)

	if _, err := CreateTag(ctx, dir, "v1.0.0", "", "release 1"); err != nil {
		t.Fatal(err)
	}
	tags, err := ListTags(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(tags) != 1 || tags[0].Name != "v1.0.0" || !tags[0].IsAnnotated {
		t.Fatalf("unexpected tags: %+v", tags)
	}
	if tags[0].Subject != "release 1" {
		t.Fatalf("annotation subject = %q", tags[0].Subject)
	}

	// Tag the first commit specifically
	first := tags[0].Commit
	if _, err := CreateTag(ctx, dir, "first", first, ""); err != nil {
		t.Fatal(err)
	}
	tags, _ = ListTags(ctx, dir)
	if len(tags) != 2 {
		t.Fatalf("want 2 tags, got %d", len(tags))
	}

	if _, err := DeleteTag(ctx, dir, "first"); err != nil {
		t.Fatal(err)
	}
	tags, _ = ListTags(ctx, dir)
	if len(tags) != 1 {
		t.Fatalf("want 1 tag after delete, got %d", len(tags))
	}
}

func TestCherryPickAndRevert(t *testing.T) {
	ctx := context.Background()
	dir := initTestRepo2(t)

	// Revert the latest commit (add line two)
	if _, err := Revert(ctx, dir, "HEAD", false); err != nil {
		t.Fatal(err)
	}
	content, _ := os.ReadFile(filepath.Join(dir, "hello.txt"))
	if strings.Contains(string(content), "line two") {
		t.Fatalf("revert failed, file still contains line two: %q", content)
	}

	// After the revert, history is: add-hello -> add-line-two -> revert.
	// HEAD~1 is the original "add line two" commit.
	firstLineTwo, err := RunGit(ctx, dir, "rev-parse", "HEAD~1")
	if err != nil {
		t.Fatal(err)
	}
	hash := strings.TrimSpace(firstLineTwo)
	if _, err := CherryPick(ctx, dir, hash, true); err != nil {
		t.Fatalf("cherry-pick --no-commit failed: %v", err)
	}
	content2, _ := os.ReadFile(filepath.Join(dir, "hello.txt"))
	if !strings.Contains(string(content2), "line two") {
		t.Fatalf("cherry-pick --no-commit did not stage changes: %q", content2)
	}
	// --no-commit leaves no sequencer state; reset to restore a clean tree
	if _, err := RunGit(ctx, dir, "reset", "--hard"); err != nil {
		t.Fatal(err)
	}
}

func TestFileHistoryAndBlame(t *testing.T) {
	ctx := context.Background()
	dir := initTestRepo2(t)

	hist, err := ListFileHistory(ctx, dir, "hello.txt", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(hist) != 2 {
		t.Fatalf("want 2 history entries, got %d", len(hist))
	}
	if hist[0].Subject != "add line two" || hist[1].Subject != "add hello" {
		t.Fatalf("unexpected history order: %+v", hist)
	}

	blame, err := GetFileBlame(ctx, dir, "hello.txt")
	if err != nil {
		t.Fatal(err)
	}
	if len(blame) != 2 {
		t.Fatalf("want 2 blame lines, got %d", len(blame))
	}
	if blame[0].Content != "line one" || blame[1].Content != "line two" {
		t.Fatalf("unexpected blame contents: %+v", blame)
	}
	if blame[1].Author != "T2" {
		t.Fatalf("blame author = %q, want T2", blame[1].Author)
	}
}

func TestWorktreeLifecycle(t *testing.T) {
	ctx := context.Background()
	dir := initTestRepo2(t)

	wtDir := filepath.Join(t.TempDir(), "wt-feature")
	if _, err := AddWorktree(ctx, dir, wtDir, "feature-wt", ""); err != nil {
		t.Fatal(err)
	}
	list, err := ListWorktrees(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 2 {
		t.Fatalf("want 2 worktrees, got %+v", list)
	}
	if !list[0].IsMain {
		t.Fatalf("first worktree should be main: %+v", list)
	}
	found := false
	for _, wt := range list[1:] {
		if wt.Branch == "feature-wt" && !wt.IsMain {
			found = true
		}
	}
	if !found {
		t.Fatalf("feature worktree missing: %+v", list)
	}

	if _, err := LockWorktree(ctx, dir, wtDir, "wip"); err != nil {
		t.Fatal(err)
	}
	list, _ = ListWorktrees(ctx, dir)
	canonicalPath := func(p string) string {
		if resolved, rErr := filepath.EvalSymlinks(p); rErr == nil {
			return filepath.Clean(resolved)
		}
		return filepath.Clean(p)
	}
	wantWT := canonicalPath(wtDir)
	locked := false
	for _, wt := range list {
		if strings.EqualFold(canonicalPath(wt.Path), wantWT) && wt.IsLocked && wt.Reason == "wip" {
			locked = true
		}
	}
	if !locked {
		t.Fatalf("worktree not locked: %+v", list)
	}

	if _, err := UnlockWorktree(ctx, dir, wtDir); err != nil {
		t.Fatal(err)
	}
	if _, err := RemoveWorktree(ctx, dir, wtDir, false); err != nil {
		t.Fatal(err)
	}
	list, _ = ListWorktrees(ctx, dir)
	if len(list) != 1 {
		t.Fatalf("want 1 worktree after remove, got %+v", list)
	}
}

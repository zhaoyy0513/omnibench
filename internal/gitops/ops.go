package gitops

import (
	"bufio"
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
)

// GetWorkingStatus parses staged, unstaged, untracked, and conflicted files.
func GetWorkingStatus(ctx context.Context, repoDir string) (WorkingStatus, error) {
	out, err := RunGit(ctx, repoDir, "status", "--porcelain=v1", "-b")
	if err != nil {
		return WorkingStatus{}, err
	}
	ws := WorkingStatus{
		Staged:     []WorkingFile{},
		Unstaged:   []WorkingFile{},
		Conflicted: []WorkingFile{},
	}

	sc := bufio.NewScanner(strings.NewReader(out))
	for sc.Scan() {
		line := sc.Text()
		if strings.HasPrefix(line, "## ") {
			header := strings.TrimPrefix(line, "## ")
			if idx := strings.Index(header, "..."); idx >= 0 {
				ws.Branch = header[:idx]
			} else {
				ws.Branch = strings.Fields(header)[0]
			}
			continue
		}
		if len(line) < 4 {
			continue
		}
		x := line[0]
		y := line[1]
		pathPart := strings.TrimSpace(line[3:])
		oldPath := ""
		if arrow := strings.Index(pathPart, " -> "); arrow >= 0 {
			oldPath = strings.Trim(pathPart[:arrow], `"`)
			pathPart = strings.Trim(pathPart[arrow+4:], `"`)
		} else {
			pathPart = strings.Trim(pathPart, `"`)
		}

		if x == 'U' || y == 'U' || (x == 'A' && y == 'A') || (x == 'D' && y == 'D') {
			ws.Conflicted = append(ws.Conflicted, WorkingFile{
				Path:    pathPart,
				OldPath: oldPath,
				Status:  "U",
			})
			continue
		}
		if x == '?' && y == '?' {
			ws.Unstaged = append(ws.Unstaged, WorkingFile{
				Path:   pathPart,
				Status: "?",
				Staged: false,
			})
			continue
		}
		if x != ' ' && x != '?' {
			ws.Staged = append(ws.Staged, WorkingFile{
				Path:    pathPart,
				OldPath: oldPath,
				Status:  string(x),
				Staged:  true,
			})
		}
		if y != ' ' && y != '?' {
			ws.Unstaged = append(ws.Unstaged, WorkingFile{
				Path:    pathPart,
				OldPath: oldPath,
				Status:  string(y),
				Staged:  false,
			})
		}
	}
	return ws, nil
}

// ListBranches returns local and remote branches.
func ListBranches(ctx context.Context, repoDir string) ([]BranchInfo, error) {
	out, err := RunGit(ctx, repoDir, "for-each-ref",
		"--sort=-committerdate",
		"--format=%(HEAD)\x1f%(refname)\x1f%(refname:short)\x1f%(upstream:short)\x1f%(objectname:short)\x1f%(subject)",
		"refs/heads", "refs/remotes")
	if err != nil {
		return nil, err
	}
	var branches []BranchInfo
	sc := bufio.NewScanner(strings.NewReader(out))
	for sc.Scan() {
		parts := strings.Split(sc.Text(), "\x1f")
		if len(parts) < 6 {
			continue
		}
		refName := parts[1]
		short := parts[2]
		if strings.HasSuffix(short, "/HEAD") {
			continue
		}
		branches = append(branches, BranchInfo{
			Name:      short,
			IsCurrent: strings.TrimSpace(parts[0]) == "*",
			IsRemote:  strings.HasPrefix(refName, "refs/remotes/"),
			Upstream:  parts[3],
			Commit:    parts[4],
			Subject:   parts[5],
		})
	}
	return branches, nil
}

// ListSubmodules inspects a parent repo's .gitmodules and `git submodule status`.
func ListSubmodules(ctx context.Context, parentDir string) ([]SubmoduleInfo, error) {
	gmPath := filepath.Join(parentDir, ".gitmodules")
	gmRaw, err := os.ReadFile(gmPath)
	if err != nil {
		return []SubmoduleInfo{}, nil
	}

	// Parse name, path, url, branch from .gitmodules
	type gmEntry struct {
		name   string
		path   string
		url    string
		branch string
	}
	entries := map[string]*gmEntry{}
	var order []string
	var cur *gmEntry
	sc := bufio.NewScanner(strings.NewReader(string(gmRaw)))
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if strings.HasPrefix(line, "[submodule ") && strings.HasSuffix(line, "]") {
			name := strings.TrimSuffix(strings.TrimPrefix(line, "[submodule "), "]")
			name = strings.Trim(name, `"`)
			cur = &gmEntry{name: name}
			continue
		}
		if cur == nil || strings.HasPrefix(line, "#") || strings.HasPrefix(line, ";") {
			continue
		}
		if eq := strings.Index(line, "="); eq > 0 {
			k := strings.ToLower(strings.TrimSpace(line[:eq]))
			v := strings.TrimSpace(line[eq+1:])
			switch k {
			case "path":
				cur.path = filepath.ToSlash(v)
				entries[cur.path] = cur
				order = append(order, cur.path)
			case "url":
				cur.url = v
			case "branch":
				cur.branch = v
			}
		}
	}

	// Query `git submodule status`
	statusOut, _ := RunGit(ctx, parentDir, "submodule", "status")
	statusMap := map[string]struct {
		prefix   byte
		commit   string
		describe string
	}{}
	sc2 := bufio.NewScanner(strings.NewReader(statusOut))
	for sc2.Scan() {
		line := sc2.Text()
		if len(line) < 2 {
			continue
		}
		prefix := line[0]
		rest := strings.TrimSpace(line[1:])
		fields := strings.Fields(rest)
		if len(fields) < 2 {
			continue
		}
		commit := fields[0]
		rel := filepath.ToSlash(fields[1])
		desc := ""
		if len(fields) >= 3 {
			desc = strings.Join(fields[2:], " ")
		}
		statusMap[rel] = struct {
			prefix   byte
			commit   string
			describe string
		}{prefix: prefix, commit: commit, describe: desc}
	}

	// Query parent index pinned commit via `git ls-tree HEAD` or `git ls-files --stage`
	pinnedMap := map[string]string{}
	if stageOut, err := RunGit(ctx, parentDir, "ls-files", "--stage"); err == nil {
		sc3 := bufio.NewScanner(strings.NewReader(stageOut))
		for sc3.Scan() {
			line := sc3.Text()
			if !strings.HasPrefix(line, "160000 ") {
				continue
			}
			tabIdx := strings.Index(line, "\t")
			if tabIdx < 0 {
				continue
			}
			meta := strings.Fields(line[:tabIdx])
			rel := filepath.ToSlash(strings.TrimSpace(line[tabIdx+1:]))
			if len(meta) >= 2 {
				pinnedMap[rel] = meta[1]
			}
		}
	}

	result := make([]SubmoduleInfo, 0, len(order))
	for _, rel := range order {
		e := entries[rel]
		abs := filepath.Join(parentDir, filepath.FromSlash(rel))
		info := SubmoduleInfo{
			Name:           e.name,
			RelPath:        rel,
			AbsPath:        abs,
			URL:            e.url,
			TrackingBranch: e.branch,
			Status:         "aligned",
		}
		if pin, ok := pinnedMap[rel]; ok && len(pin) >= 7 {
			info.ParentCommit = pin[:7]
		}
		if st, ok := statusMap[rel]; ok {
			if len(st.commit) >= 7 {
				info.CurrentCommit = st.commit[:7]
			}
			info.Describe = st.describe
			switch st.prefix {
			case '-':
				info.Status = "uninitialized"
			case '+':
				info.Status = "drifted"
			case 'U':
				info.Status = "conflict"
			default:
				info.Status = "aligned"
			}
		}

		// Inspect current branch & dirty count inside initialized submodule
		if info.Status != "uninitialized" {
			if br, err := RunGit(ctx, abs, "symbolic-ref", "--short", "HEAD"); err == nil {
				info.CurrentBranch = strings.TrimSpace(br)
			} else {
				info.CurrentBranch = "HEAD (游离)"
			}
			if headOut, err := RunGit(ctx, abs, "rev-parse", "--short", "HEAD"); err == nil {
				info.CurrentCommit = strings.TrimSpace(headOut)
			}
			if stOut, err := RunGit(ctx, abs, "status", "--porcelain=v1"); err == nil {
				lines := strings.Split(strings.TrimSpace(stOut), "\n")
				if len(lines) == 1 && lines[0] == "" {
					info.DirtyCount = 0
				} else {
					info.DirtyCount = len(lines)
				}
			}
		}
		result = append(result, info)
	}
	return result, nil
}

// StageFiles stages one or more relative paths (or all if paths is empty).
func StageFiles(ctx context.Context, repoDir string, paths []string) error {
	if len(paths) == 0 {
		_, err := RunGit(ctx, repoDir, "add", "-A")
		return err
	}
	args := append([]string{"add", "--"}, paths...)
	_, err := RunGit(ctx, repoDir, args...)
	return err
}

// UnstageFiles unstages one or more paths (or all if paths is empty).
func UnstageFiles(ctx context.Context, repoDir string, paths []string) error {
	// Works even on initial repo without HEAD by falling back to git rm --cached
	args := []string{"reset", "HEAD"}
	if len(paths) > 0 {
		args = append(args, "--")
		args = append(args, paths...)
	}
	if _, err := RunGit(ctx, repoDir, args...); err != nil {
		if len(paths) == 0 {
			_, err2 := RunGit(ctx, repoDir, "rm", "-r", "--cached", ".")
			return err2
		}
		rmArgs := append([]string{"rm", "--cached", "--"}, paths...)
		_, err2 := RunGit(ctx, repoDir, rmArgs...)
		return err2
	}
	return nil
}

// DiscardFile discards unstaged changes for a tracked file or deletes an untracked file.
func DiscardFile(ctx context.Context, repoDir, filePath string, untracked bool) error {
	if untracked {
		abs := filepath.Join(repoDir, filepath.FromSlash(filePath))
		return os.RemoveAll(abs)
	}
	_, err := RunGit(ctx, repoDir, "checkout", "--", filePath)
	return err
}

// Commit creates a new commit with message.
func Commit(ctx context.Context, repoDir, message string) (string, error) {
	msg := strings.TrimSpace(message)
	if msg == "" {
		return "", fmt.Errorf("提交说明不能为空")
	}
	return RunGit(ctx, repoDir, "commit", "-m", msg)
}

// Fetch runs git fetch --prune --all.
func Fetch(ctx context.Context, repoDir string) (string, error) {
	return RunGitNet(ctx, repoDir, "fetch", "--prune", "--all")
}

// Pull runs git pull (with --rebase if rebase is true).
func Pull(ctx context.Context, repoDir string, rebase bool) (string, error) {
	if rebase {
		return RunGitNet(ctx, repoDir, "pull", "--rebase")
	}
	return RunGitNet(ctx, repoDir, "pull")
}

// Push runs git push (automatically setting upstream if none exists).
func Push(ctx context.Context, repoDir string) (string, error) {
	out, err := RunGitNet(ctx, repoDir, "push")
	if err != nil && strings.Contains(err.Error(), "has no upstream branch") {
		br, bErr := RunGit(ctx, repoDir, "symbolic-ref", "--short", "HEAD")
		if bErr == nil && strings.TrimSpace(br) != "" {
			return RunGitNet(ctx, repoDir, "push", "-u", "origin", strings.TrimSpace(br))
		}
	}
	return out, err
}

// SwitchBranch checks out a local branch or creates a local tracking branch for a remote branch.
func SwitchBranch(ctx context.Context, repoDir, branch string, isRemote bool) (string, error) {
	if isRemote {
		// e.g. origin/feature-x -> feature-x
		localName := branch
		if slash := strings.Index(branch, "/"); slash > 0 {
			localName = branch[slash+1:]
		}
		if out, err := RunGit(ctx, repoDir, "checkout", localName); err == nil {
			return out, nil
		}
		return RunGit(ctx, repoDir, "checkout", "-b", localName, "--track", branch)
	}
	return RunGit(ctx, repoDir, "checkout", branch)
}

// CreateBranch creates and switches to a new branch (optionally from startPoint).
func CreateBranch(ctx context.Context, repoDir, newBranch, startPoint string) (string, error) {
	name := strings.TrimSpace(newBranch)
	if name == "" {
		return "", fmt.Errorf("新分支名不能为空")
	}
	if strings.TrimSpace(startPoint) != "" {
		return RunGit(ctx, repoDir, "checkout", "-b", name, strings.TrimSpace(startPoint))
	}
	return RunGit(ctx, repoDir, "checkout", "-b", name)
}

// DeleteBranch deletes a local branch.
func DeleteBranch(ctx context.Context, repoDir, branch string, force bool) (string, error) {
	flag := "-d"
	if force {
		flag = "-D"
	}
	return RunGit(ctx, repoDir, "branch", flag, branch)
}

// ListStashes lists all stash entries.
func ListStashes(ctx context.Context, repoDir string) ([]StashEntry, error) {
	out, err := RunGit(ctx, repoDir, "stash", "list", "--format=%gd\x1f%cr\x1f%gs")
	if err != nil {
		return []StashEntry{}, nil
	}
	var list []StashEntry
	sc := bufio.NewScanner(strings.NewReader(out))
	for sc.Scan() {
		parts := strings.SplitN(sc.Text(), "\x1f", 3)
		if len(parts) < 3 {
			continue
		}
		list = append(list, StashEntry{
			Ref:     parts[0],
			RelTime: parts[1],
			Message: parts[2],
		})
	}
	return list, nil
}

// StashPush saves current dirty changes into a stash entry.
func StashPush(ctx context.Context, repoDir, message string) (string, error) {
	msg := strings.TrimSpace(message)
	if msg != "" {
		return RunGit(ctx, repoDir, "stash", "push", "-u", "-m", msg)
	}
	return RunGit(ctx, repoDir, "stash", "push", "-u")
}

// StashApply applies, pops, or drops a stash ref.
func StashAction(ctx context.Context, repoDir, action, ref string) (string, error) {
	switch action {
	case "apply", "pop", "drop":
		if strings.TrimSpace(ref) != "" {
			return RunGit(ctx, repoDir, "stash", action, ref)
		}
		return RunGit(ctx, repoDir, "stash", action)
	default:
		return "", fmt.Errorf("不支持的 Stash 操作: %s", action)
	}
}

// SubmoduleInitUpdate initializes and updates all submodules recursively.
func SubmoduleInitUpdate(ctx context.Context, parentDir string) (string, error) {
	return RunGitLongNet(ctx, parentDir, "submodule", "update", "--init", "--recursive")
}

// SubmoduleSyncPin aligns a specific submodule (or all if relPath=="") to the parent repo's pinned commit.
func SubmoduleSyncPin(ctx context.Context, parentDir, relPath string) (string, error) {
	if strings.TrimSpace(relPath) != "" {
		return RunGitLongNet(ctx, parentDir, "submodule", "update", "--init", "--", relPath)
	}
	return RunGitLongNet(ctx, parentDir, "submodule", "update", "--init", "--recursive")
}

// SubmodulePinToParent stages the submodule's current HEAD commit in the parent repo index
// so the user can commit the updated submodule pointer.
func SubmodulePinToParent(ctx context.Context, parentDir, relPath string) (string, error) {
	if strings.TrimSpace(relPath) == "" {
		return "", fmt.Errorf("子仓库路径不能为空")
	}
	return RunGit(ctx, parentDir, "add", "--", relPath)
}

// SubmodulePullAll fetches and pulls latest remote changes for all initialized submodules.
func SubmodulePullAll(ctx context.Context, parentDir string) ([]BatchOpItem, error) {
	subs, err := ListSubmodules(ctx, parentDir)
	if err != nil {
		return nil, err
	}
	paths := make([]string, 0, len(subs))
	for _, s := range subs {
		if s.Status != "uninitialized" {
			paths = append(paths, s.AbsPath)
		}
	}
	return BatchSafePull(ctx, paths), nil
}

// PullWithSubmodules pulls the parent repository and then recursively updates all
// submodules to match the exact commits recorded by the parent branch.
func PullWithSubmodules(ctx context.Context, parentDir string) (string, error) {
	pullOut, err := Pull(ctx, parentDir, false)
	if err != nil {
		return pullOut, fmt.Errorf("父仓库 Pull 失败: %w", err)
	}
	subOut, err := SubmoduleInitUpdate(ctx, parentDir)
	if err != nil {
		return pullOut + "\n" + subOut, fmt.Errorf("父仓库已拉取，但递归同步子仓失败: %w", err)
	}
	return strings.TrimSpace(pullOut + "\n" + subOut), nil
}

// CheckoutRef fetches remotes and checks out a specific commit hash, branch, or tag.
func CheckoutRef(ctx context.Context, repoDir, ref string) (string, error) {
	target := strings.TrimSpace(ref)
	if target == "" {
		return "", fmt.Errorf("目标 Hash / 分支不能为空")
	}
	// Best-effort fetch first so remote commits/branches are available locally
	_, _ = RunGitNet(ctx, repoDir, "fetch", "--all", "--prune")

	// Try direct checkout first
	if _, err := RunGit(ctx, repoDir, "checkout", target); err != nil {
		// If it's a commit hash not yet fetched (e.g. unreferenced or shallow), try explicit fetch
		_, _ = RunGitNet(ctx, repoDir, "fetch", "origin", target)
		if _, err2 := RunGit(ctx, repoDir, "checkout", target); err2 != nil {
			// Try origin/<target> for remote branch names
			if _, err3 := RunGit(ctx, repoDir, "checkout", "-B", target, "origin/"+target); err3 != nil {
				return "", err2
			}
		}
	}
	headOut, _ := RunGit(ctx, repoDir, "log", "-1", "--format=%h %s")
	return strings.TrimSpace(headOut), nil
}

// BatchCheckoutRefs concurrently checks out target hashes/refs across multiple repositories.
func BatchCheckoutRefs(ctx context.Context, targets []ManifestTarget, skipDirty bool) []BatchOpItem {
	results := make([]BatchOpItem, len(targets))
	sem := make(chan struct{}, 4)
	var wg sync.WaitGroup

	for i, t := range targets {
		idx := i
		target := t
		wg.Add(1)
		sem <- struct{}{}
		go func() {
			defer func() {
				<-sem
				wg.Done()
			}()
			item := BatchOpItem{
				RepoPath: target.RepoPath,
				RepoName: filepath.Base(target.RepoPath),
			}
			ref := strings.TrimSpace(target.TargetRef)
			if target.RepoPath == "" || ref == "" {
				item.Status = "skipped"
				item.Message = "未绑定本地仓库或目标 Hash 为空"
				results[idx] = item
				return
			}

			// Check if already at target commit
			if curHead, err := RunGit(ctx, target.RepoPath, "rev-parse", "HEAD"); err == nil {
				curLow := strings.ToLower(strings.TrimSpace(curHead))
				refLow := strings.ToLower(ref)
				if len(refLow) >= 7 && strings.HasPrefix(curLow, refLow) {
					item.Status = "skipped"
					item.Message = fmt.Sprintf("已在目标提交 %s，无需切换", ref)
					results[idx] = item
					return
				}
			}

			if skipDirty {
				if ws, err := GetWorkingStatus(ctx, target.RepoPath); err == nil {
					if len(ws.Staged)+len(ws.Unstaged)+len(ws.Conflicted) > 0 {
						item.Status = "skipped"
						item.Message = "存在未提交改动，已跳过（可先 Stash 或取消跳过脏仓）"
						results[idx] = item
						return
					}
				}
			}

			resolved, err := CheckoutRef(ctx, target.RepoPath, ref)
			if err != nil {
				item.Status = "error"
				item.Message = err.Error()
			} else {
				item.Status = "ok"
				item.Message = fmt.Sprintf("已切到 %s", resolved)
			}
			results[idx] = item
		}()
	}
	wg.Wait()
	return results
}

// BatchFetch concurrently fetches multiple repositories.
func BatchFetch(ctx context.Context, repoPaths []string) []BatchOpItem {
	results := make([]BatchOpItem, len(repoPaths))
	sem := make(chan struct{}, 5)
	var wg sync.WaitGroup

	for i, rp := range repoPaths {
		idx := i
		p := rp
		wg.Add(1)
		sem <- struct{}{}
		go func() {
			defer func() {
				<-sem
				wg.Done()
			}()
			item := BatchOpItem{RepoPath: p, RepoName: filepath.Base(p)}
			if _, err := Fetch(ctx, p); err != nil {
				item.Status = "error"
				item.Message = err.Error()
			} else {
				item.Status = "ok"
				item.Message = "Fetch 成功"
			}
			results[idx] = item
		}()
	}
	wg.Wait()
	return results
}

// BatchSafePull concurrently pulls clean repositories and safely skips dirty ones.
func BatchSafePull(ctx context.Context, repoPaths []string) []BatchOpItem {
	results := make([]BatchOpItem, len(repoPaths))
	sem := make(chan struct{}, 4)
	var wg sync.WaitGroup

	for i, rp := range repoPaths {
		idx := i
		p := rp
		wg.Add(1)
		sem <- struct{}{}
		go func() {
			defer func() {
				<-sem
				wg.Done()
			}()
			item := BatchOpItem{RepoPath: p, RepoName: filepath.Base(p)}
			ws, err := GetWorkingStatus(ctx, p)
			if err != nil {
				item.Status = "error"
				item.Message = err.Error()
				results[idx] = item
				return
			}
			if len(ws.Staged)+len(ws.Unstaged)+len(ws.Conflicted) > 0 {
				item.Status = "skipped"
				item.Message = "存在未提交改动，已自动跳过以防冲突"
				results[idx] = item
				return
			}
			out, err := Pull(ctx, p, false)
			if err != nil {
				item.Status = "error"
				item.Message = err.Error()
			} else {
				item.Status = "ok"
				if strings.Contains(out, "Already up to date") {
					item.Message = "已是最新"
				} else {
					item.Message = "拉取更新成功"
				}
			}
			results[idx] = item
		}()
	}
	wg.Wait()
	return results
}

// TagInfo describes one Git tag with its target commit.
type TagInfo struct {
	Name    string `json:"name"`
	Commit  string `json:"commit"`
	Subject string `json:"subject"`
	IsAnnotated bool `json:"isAnnotated"`
}

// ListTags returns all tags sorted by creatordate (newest first).
func ListTags(ctx context.Context, repoDir string) ([]TagInfo, error) {
	out, err := RunGit(ctx, repoDir, "for-each-ref",
		"--sort=-creatordate",
		"--format=%(refname:short)\x1f%(objectname:short)\x1f%(contents:subject)\x1f%(objecttype)",
		"refs/tags")
	if err != nil {
		return nil, err
	}
	var tags []TagInfo
	sc := bufio.NewScanner(strings.NewReader(out))
	for sc.Scan() {
		parts := strings.SplitN(sc.Text(), "\x1f", 4)
		if len(parts) < 4 || strings.TrimSpace(parts[0]) == "" {
			continue
		}
		tags = append(tags, TagInfo{
			Name:        parts[0],
			Commit:      parts[1],
			Subject:     parts[2],
			IsAnnotated: parts[3] == "tag",
		})
	}
	return tags, nil
}

// CreateTag creates a tag at startPoint (or HEAD when empty). annotated tags
// carry a message.
func CreateTag(ctx context.Context, repoDir, name, startPoint, message string) (string, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return "", fmt.Errorf("Tag 名称不能为空")
	}
	point := strings.TrimSpace(startPoint)
	if point == "" {
		point = "HEAD"
	}
	if msg := strings.TrimSpace(message); msg != "" {
		return RunGit(ctx, repoDir, "tag", "-a", name, "-m", msg, point)
	}
	return RunGit(ctx, repoDir, "tag", name, point)
}

// DeleteTag removes a local tag.
func DeleteTag(ctx context.Context, repoDir, name string) (string, error) {
	if strings.TrimSpace(name) == "" {
		return "", fmt.Errorf("Tag 名称不能为空")
	}
	return RunGit(ctx, repoDir, "tag", "-d", name)
}

// PushTag pushes one tag (or all with "--tags") to the remote.
func PushTag(ctx context.Context, repoDir, name string) (string, error) {
	if strings.TrimSpace(name) == "--all" {
		return RunGitNet(ctx, repoDir, "push", "origin", "--tags")
	}
	if strings.TrimSpace(name) == "" {
		return "", fmt.Errorf("Tag 名称不能为空")
	}
	return RunGitNet(ctx, repoDir, "push", "origin", name)
}

// CherryPick applies the given commit(s) onto the current branch.
func CherryPick(ctx context.Context, repoDir, hash string, noCommit bool) (string, error) {
	h := strings.TrimSpace(hash)
	if h == "" {
		return "", fmt.Errorf("请选择要 Cherry-pick 的提交")
	}
	args := []string{"cherry-pick"}
	if noCommit {
		args = append(args, "--no-commit")
	}
	args = append(args, h)
	return RunGit(ctx, repoDir, args...)
}

// CherryPickAbort aborts an in-progress cherry-pick and restores the branch.
func CherryPickAbort(ctx context.Context, repoDir string) (string, error) {
	return RunGit(ctx, repoDir, "cherry-pick", "--abort")
}

// Revert undoes the given commit(s) by creating inverse commits.
func Revert(ctx context.Context, repoDir, hash string, noCommit bool) (string, error) {
	h := strings.TrimSpace(hash)
	if h == "" {
		return "", fmt.Errorf("请选择要 Revert 的提交")
	}
	args := []string{"revert", "--no-edit"}
	if noCommit {
		args = append(args, "--no-commit")
	}
	args = append(args, h)
	return RunGit(ctx, repoDir, args...)
}

// RevertAbort aborts an in-progress revert.
func RevertAbort(ctx context.Context, repoDir string) (string, error) {
	return RunGit(ctx, repoDir, "revert", "--abort")
}

// WorktreeInfo describes one linked worktree of a repository.
type WorktreeInfo struct {
	Path     string `json:"path"`
	Head     string `json:"head"`
	Branch   string `json:"branch,omitempty"` // empty when detached or bare
	IsBare   bool   `json:"isBare"`
	IsMain   bool   `json:"isMain"`
	IsLocked bool   `json:"isLocked"`
	Reason   string `json:"reason,omitempty"`
}

// ListWorktrees parses `git worktree list --porcelain` for repoDir.
func ListWorktrees(ctx context.Context, repoDir string) ([]WorktreeInfo, error) {
	out, err := RunGit(ctx, repoDir, "worktree", "list", "--porcelain")
	if err != nil {
		return nil, err
	}
	var list []WorktreeInfo
	var cur *WorktreeInfo
	sc := bufio.NewScanner(strings.NewReader(out))
	for sc.Scan() {
		line := sc.Text()
		switch {
		case strings.HasPrefix(line, "worktree "):
			cur = &WorktreeInfo{Path: filepath.FromSlash(strings.TrimPrefix(line, "worktree "))}
			list = append(list, *cur)
		case strings.HasPrefix(line, "HEAD "):
			if cur != nil {
				cur.Head = strings.TrimPrefix(line, "HEAD ")
			}
		case strings.HasPrefix(line, "branch "):
			if cur != nil {
				cur.Branch = strings.TrimPrefix(strings.TrimPrefix(line, "branch "), "refs/heads/")
			}
		case line == "bare":
			if cur != nil {
				cur.IsBare = true
			}
		case line == "locked":
			if cur != nil {
				cur.IsLocked = true
			}
		case strings.HasPrefix(line, "locked "):
			if cur != nil {
				cur.IsLocked = true
				cur.Reason = strings.TrimPrefix(line, "locked ")
			}
		}
		if cur != nil && len(list) > 0 {
			list[len(list)-1] = *cur
		}
	}
	for i := range list {
		if i == 0 || list[i].IsBare {
			continue
		}
		// The first entry is the main working tree unless it is bare.
		if i == 1 && list[0].IsBare {
			list[i].IsMain = true
		}
	}
	if len(list) > 0 && !list[0].IsBare {
		list[0].IsMain = true
	}
	return list, nil
}

// AddWorktree creates a new linked worktree at <repoDir>-based path wtPath,
// optionally checking out newBranch from startPoint.
func AddWorktree(ctx context.Context, repoDir, wtPath, newBranch, startPoint string) (string, error) {
	wtPath = strings.TrimSpace(wtPath)
	if wtPath == "" {
		return "", fmt.Errorf("请填写 worktree 目标路径")
	}
	args := []string{"worktree", "add"}
	if b := strings.TrimSpace(newBranch); b != "" {
		args = append(args, "-b", b)
	}
	args = append(args, wtPath)
	if p := strings.TrimSpace(startPoint); p != "" {
		args = append(args, p)
	}
	return RunGit(ctx, repoDir, args...)
}

// RemoveWorktree deletes a linked worktree (refuses when it has modifications
// unless force). prunedOnly removes stale administrative entries.
func RemoveWorktree(ctx context.Context, repoDir, wtPath string, force bool) (string, error) {
	wtPath = strings.TrimSpace(wtPath)
	if wtPath == "" {
		return "", fmt.Errorf("缺少 worktree 路径")
	}
	args := []string{"worktree", "remove"}
	if force {
		args = append(args, "--force")
	}
	args = append(args, wtPath)
	out, err := RunGit(ctx, repoDir, args...)
	if err != nil {
		// Fall back to pruning stale entries when the path is already gone.
		if force {
			return RunGit(ctx, repoDir, "worktree", "prune")
		}
		return out, err
	}
	return out, nil
}

// LockWorktree / UnlockWorktree protect a worktree from accidental removal.
func LockWorktree(ctx context.Context, repoDir, wtPath, reason string) (string, error) {
	args := []string{"worktree", "lock"}
	if r := strings.TrimSpace(reason); r != "" {
		args = append(args, "--reason", r)
	}
	args = append(args, strings.TrimSpace(wtPath))
	return RunGit(ctx, repoDir, args...)
}

func UnlockWorktree(ctx context.Context, repoDir, wtPath string) (string, error) {
	return RunGit(ctx, repoDir, "worktree", "unlock", strings.TrimSpace(wtPath))
}

// InferRepoNameFromURL derives a clean default folder name from an HTTPS or SSH Git URL.
func InferRepoNameFromURL(repoURL string) string {
	s := strings.TrimSpace(repoURL)
	s = strings.TrimRight(s, "/\\")
	s = strings.TrimSuffix(s, ".git")
	// Handle both https://host/org/repo and git@host:org/repo
	if idx := strings.LastIndexAny(s, "/:"); idx >= 0 && idx+1 < len(s) {
		s = s[idx+1:]
	}
	s = strings.TrimSpace(s)
	if s == "" {
		return "repo"
	}
	return s
}

// CloneRepo clones a remote Git repository into targetParentDir/folderName and returns the cloned path.
func CloneRepo(ctx context.Context, repoURL, targetParentDir, folderName, branch string, recursive bool) (string, error) {
	url := strings.TrimSpace(repoURL)
	if url == "" {
		return "", fmt.Errorf("请输入 Git 仓库地址（支持 HTTPS 或 SSH）")
	}
	parent := filepath.Clean(strings.TrimSpace(targetParentDir))
	if parent == "" || parent == "." {
		return "", fmt.Errorf("请选择本地存放目录")
	}
	if err := os.MkdirAll(parent, 0o755); err != nil {
		return "", fmt.Errorf("无法创建目标目录: %w", err)
	}

	name := strings.TrimSpace(folderName)
	if name == "" {
		name = InferRepoNameFromURL(url)
	}
	dest := filepath.Join(parent, name)
	if entries, err := os.ReadDir(dest); err == nil && len(entries) > 0 {
		return "", fmt.Errorf("目标文件夹已存在且非空：%s", dest)
	}

	args := []string{"clone"}
	if recursive {
		args = append(args, "--recursive")
	}
	if b := strings.TrimSpace(branch); b != "" {
		args = append(args, "-b", b)
	}
	args = append(args, url, dest)

	// Allow generous timeout (3 minutes) for large repos / recursive submodules
	cctx, cancel := context.WithTimeout(ctx, 180_000_000_000)
	defer cancel()
	if _, err := RunGit(cctx, parent, args...); err != nil {
		return "", err
	}
	return dest, nil
}

// CleanStaleLocks removes stale Git index.lock files under <repoDir>/.git (including
// nested submodule .git/modules/**/index.lock) that were left behind by crashed processes or IDEs.
func CleanStaleLocks(repoDir string) (int, error) {
	gitDir := filepath.Join(filepath.Clean(repoDir), ".git")
	info, err := os.Stat(gitDir)
	if err != nil {
		return 0, fmt.Errorf("未找到 .git 目录: %w", err)
	}
	// If .git is a gitfile (submodule/worktree), resolve its actual gitdir
	if !info.IsDir() {
		raw, rErr := os.ReadFile(gitDir)
		if rErr != nil {
			return 0, rErr
		}
		line := strings.TrimSpace(string(raw))
		if strings.HasPrefix(strings.ToLower(line), "gitdir:") {
			target := strings.TrimSpace(line[len("gitdir:"):])
			if !filepath.IsAbs(target) {
				target = filepath.Clean(filepath.Join(repoDir, target))
			}
			gitDir = target
		}
	}

	removed := 0
	_ = filepath.WalkDir(gitDir, func(path string, d os.DirEntry, wErr error) error {
		if wErr != nil || d.IsDir() {
			return nil
		}
		if strings.EqualFold(d.Name(), "index.lock") {
			if err := os.Remove(path); err == nil {
				removed++
			}
		}
		return nil
	})
	return removed, nil
}

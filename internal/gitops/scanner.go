package gitops

import (
	"bufio"
	"context"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
)

const maxScanDepth = 4

var skippedDirNames = map[string]bool{
	".git":          true,
	"node_modules":  true,
	"target":        true,
	"dist":          true,
	"build":         true,
	"out":           true,
	"vendor":        true,
	".venv":         true,
	"venv":          true,
	"__pycache__":   true,
	".idea":         true,
	".vscode":       true,
	".gradle":       true,
	".next":         true,
	".nuxt":         true,
	".cache":        true,
	"bin":           true,
	"obj":           true,
	"coverage":      true,
	"bower_components": true,
}

type rawRepoEntry struct {
	path           string
	norm           string
	source         RepoSource
	gitFileTarget  string // non-empty when .git is a gitfile ("gitdir: ...")
	isWorktree     bool
	worktreeMain   string // main repo path when isWorktree == true
	isSubmoduleGit bool   // .git file points to /.git/modules/
	hasGitmodules  bool
	declaredSubs   map[string]string // normalized absPath -> relPath from .gitmodules
}

// ScanWorkspace discovers all repositories across configured sources, constructs
// the 5-type parent-child topology, and concurrently enriches live Git status.
func ScanWorkspace(ctx context.Context, cfg Config) WorkspaceSnapshot {
	return scanWorkspaceInternal(ctx, cfg, true)
}

// QuickScanWorkspace discovers directory structure and 5-type topology in milliseconds
// WITHOUT invoking slow per-repo `git status` / `git log` / `git submodule status`.
func QuickScanWorkspace(ctx context.Context, cfg Config) WorkspaceSnapshot {
	return scanWorkspaceInternal(ctx, cfg, false)
}

func scanWorkspaceInternal(ctx context.Context, cfg Config, enrichStatus bool) WorkspaceSnapshot {
	gitOK, gitVer := CheckGitAvailable(ctx)
	snap := WorkspaceSnapshot{
		GitAvailable: gitOK,
		GitVersion:   gitVer,
		Sources:      cfg.Sources,
		Groups:       cfg.Groups,
		Pinned:       []*RepoNode{},
		Roots:        []*RepoNode{},
		AllRepos:     []*RepoNode{},
	}
	if !gitOK {
		return snap
	}

	pinnedSet := make(map[string]bool, len(cfg.Pinned))
	for _, p := range cfg.Pinned {
		pinnedSet[NormalizePath(p)] = true
	}

	discovered := make(map[string]*rawRepoEntry)
	for _, src := range cfg.Sources {
		if strings.TrimSpace(src.Path) == "" {
			continue
		}
		if src.Kind == SourceRepo {
			if entry := inspectRepoDir(src.Path, src); entry != nil {
				discovered[entry.norm] = entry
				// Also scan inside a single repo for submodules or nested child repos!
				scanChildren(src.Path, src, 1, discovered)
			}
		} else {
			scanChildren(src.Path, src, 0, discovered)
		}
	}

	// Also synthesize uninitialized submodule entries declared in any parent's .gitmodules
	// so users can see uninitialized submodules and initialize them with 1 click!
	for _, entry := range listRawSorted(discovered) {
		if !entry.hasGitmodules {
			continue
		}
		for subNorm, relPath := range entry.declaredSubs {
			if _, exists := discovered[subNorm]; !exists {
				absPath := filepath.Join(entry.path, filepath.FromSlash(relPath))
				discovered[subNorm] = &rawRepoEntry{
					path:           absPath,
					norm:           subNorm,
					source:         entry.source,
					isSubmoduleGit: true,
				}
			}
		}
	}

	// Build RepoNode objects
	nodes := make(map[string]*RepoNode, len(discovered))
	for norm, raw := range discovered {
		relToSource, _ := filepath.Rel(raw.source.Path, raw.path)
		if relToSource == "." {
			relToSource = ""
		}
		nodes[norm] = &RepoNode{
			ID:         norm,
			Name:       filepath.Base(raw.path),
			Path:       raw.path,
			Kind:       RepoStandalone,
			SourceID:   raw.source.ID,
			SourceName: raw.source.Name,
			Group:      raw.source.Group,
			RelPath:    filepath.ToSlash(relToSource),
			Pinned:     pinnedSet[norm],
		}
	}

	// Establish 5-type parent-child topology
	// Sort paths shortest-first so parents are always visited before children.
	entries := listRawSorted(discovered)
	attachedChild := make(map[string]bool)

	for _, raw := range entries {
		node := nodes[raw.norm]

		// Case 1: Git Worktree -> attach under main repository if discovered
		if raw.isWorktree {
			node.Kind = RepoWorktree
			if raw.worktreeMain != "" {
				mainNorm := NormalizePath(raw.worktreeMain)
				if mainNode, ok := nodes[mainNorm]; ok && mainNorm != raw.norm {
					node.ParentPath = mainNode.Path
					mainNode.Children = append(mainNode.Children, node)
					mainNode.WorktreeCount++
					attachedChild[raw.norm] = true
					continue
				}
			}
		}

		// Case 2: Nearest ancestor repo in discovered map -> submodule or nested child
		parentRaw := findNearestParentRepo(raw.path, discovered)
		if parentRaw != nil {
			parentNode := nodes[parentRaw.norm]
			node.ParentPath = parentNode.Path
			if rel, err := filepath.Rel(parentRaw.path, raw.path); err == nil {
				node.RelPath = filepath.ToSlash(rel)
			}
			_, declaredSub := parentRaw.declaredSubs[raw.norm]
			if declaredSub || raw.isSubmoduleGit {
				node.Kind = RepoSubmodule
				parentNode.SubmoduleCount++
			} else {
				node.Kind = RepoNested
				parentNode.NestedCount++
			}
			parentNode.Children = append(parentNode.Children, node)
			attachedChild[raw.norm] = true
		}
	}

	// Mark parent repos that have submodules or nested children
	for _, raw := range entries {
		node := nodes[raw.norm]
		if node.Kind == RepoStandalone && (node.SubmoduleCount > 0 || node.NestedCount > 0 || raw.hasGitmodules) {
			node.Kind = RepoParent
		}
	}

	// Enrich live status concurrently with bounded worker pool (only on full scan!)
	allList := make([]*RepoNode, 0, len(nodes))
	for _, raw := range entries {
		allList = append(allList, nodes[raw.norm])
	}

	if enrichStatus {
		sem := make(chan struct{}, 6)
		var wg sync.WaitGroup
		for _, n := range allList {
			node := n
			raw := discovered[node.ID]
			wg.Add(1)
			sem <- struct{}{}
			go func() {
				defer func() {
					<-sem
					wg.Done()
				}()
				enrichRepoStatus(ctx, node, raw)
			}()
		}
		wg.Wait()

		// Enrich parent-level submodule alignment status & drift counts
		for _, raw := range entries {
			parentNode := nodes[raw.norm]
			if parentNode.SubmoduleCount == 0 && !raw.hasGitmodules {
				continue
			}
			subs, err := ListSubmodules(ctx, parentNode.Path)
			if err != nil {
				continue
			}
			drift := 0
			subByNorm := make(map[string]SubmoduleInfo, len(subs))
			for _, s := range subs {
				subByNorm[NormalizePath(s.AbsPath)] = s
				if s.Status != "aligned" {
					drift++
				}
			}
			parentNode.SubmoduleDrift = drift
			for _, child := range parentNode.Children {
				if child.Kind == RepoSubmodule {
					if info, ok := subByNorm[child.ID]; ok {
						child.SubmoduleStatus = info.Status
					}
				}
			}
		}
	} else {
		// Quick mode: mark uninitialized submodules cheaply by checking .git existence
		for _, n := range allList {
			if _, err := os.Stat(filepath.Join(n.Path, ".git")); err != nil {
				n.Branch = "未初始化"
				n.SubmoduleStatus = "uninitialized"
			}
		}
	}

	// Sort children & roots deterministically
	for _, n := range allList {
		if len(n.Children) > 0 {
			sortRepoNodes(n.Children)
		}
	}

	roots := make([]*RepoNode, 0)
	pinned := make([]*RepoNode, 0)
	for _, n := range allList {
		if !attachedChild[n.ID] {
			roots = append(roots, n)
		}
		if n.Pinned {
			pinned = append(pinned, n)
		}
	}
	sortRepoNodes(roots)
	sortRepoNodes(pinned)
	sortRepoNodes(allList)

	snap.Roots = roots
	snap.Pinned = pinned
	snap.AllRepos = allList
	return snap
}

func sortRepoNodes(list []*RepoNode) {
	sort.Slice(list, func(i, j int) bool {
		if list[i].Pinned != list[j].Pinned {
			return list[i].Pinned
		}
		if list[i].Kind != list[j].Kind {
			return kindOrder(list[i].Kind) < kindOrder(list[j].Kind)
		}
		return strings.ToLower(list[i].Name) < strings.ToLower(list[j].Name)
	})
}

func kindOrder(k RepoKind) int {
	switch k {
	case RepoParent:
		return 0
	case RepoStandalone:
		return 1
	case RepoSubmodule:
		return 2
	case RepoNested:
		return 3
	case RepoWorktree:
		return 4
	default:
		return 5
	}
}

func listRawSorted(m map[string]*rawRepoEntry) []*rawRepoEntry {
	out := make([]*rawRepoEntry, 0, len(m))
	for _, v := range m {
		out = append(out, v)
	}
	sort.Slice(out, func(i, j int) bool {
		if len(out[i].norm) != len(out[j].norm) {
			return len(out[i].norm) < len(out[j].norm)
		}
		return out[i].norm < out[j].norm
	})
	return out
}

func findNearestParentRepo(repoPath string, discovered map[string]*rawRepoEntry) *rawRepoEntry {
	cur := filepath.Dir(filepath.Clean(repoPath))
	for {
		if cur == "" || cur == "." {
			return nil
		}
		norm := NormalizePath(cur)
		if parent, ok := discovered[norm]; ok {
			return parent
		}
		next := filepath.Dir(cur)
		if next == cur {
			return nil
		}
		cur = next
	}
}

func scanChildren(root string, src RepoSource, startDepth int, discovered map[string]*rawRepoEntry) {
	cleanRoot := filepath.Clean(root)
	_ = filepath.WalkDir(cleanRoot, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if !d.IsDir() {
			return nil
		}
		rel, _ := filepath.Rel(cleanRoot, path)
		depth := startDepth
		if rel != "." && rel != "" {
			depth += strings.Count(filepath.ToSlash(rel), "/") + 1
		}
		if depth > maxScanDepth {
			return filepath.SkipDir
		}
		if path != cleanRoot && skippedDirNames[strings.ToLower(d.Name())] {
			return filepath.SkipDir
		}

		if entry := inspectRepoDir(path, src); entry != nil {
			if _, exists := discovered[entry.norm]; !exists {
				discovered[entry.norm] = entry
			}
			// Keep walking inside the repo to detect submodules or nested child repos!
		}
		return nil
	})
}

func inspectRepoDir(dir string, src RepoSource) *rawRepoEntry {
	clean := filepath.Clean(dir)
	dotGit := filepath.Join(clean, ".git")
	info, err := os.Stat(dotGit)
	if err != nil {
		return nil
	}

	entry := &rawRepoEntry{
		path:         clean,
		norm:         NormalizePath(clean),
		source:       src,
		declaredSubs: map[string]string{},
	}

	if !info.IsDir() {
		// .git is a gitfile (used by submodules and worktrees)
		if raw, err := os.ReadFile(dotGit); err == nil {
			line := strings.TrimSpace(string(raw))
			if strings.HasPrefix(strings.ToLower(line), "gitdir:") {
				target := strings.TrimSpace(line[len("gitdir:"):])
				if !filepath.IsAbs(target) {
					target = filepath.Clean(filepath.Join(clean, target))
				}
				entry.gitFileTarget = target
				slashed := strings.ToLower(filepath.ToSlash(target))
				if strings.Contains(slashed, "/.git/worktrees/") {
					entry.isWorktree = true
					idx := strings.Index(slashed, "/.git/worktrees/")
					if idx > 0 {
						entry.worktreeMain = filepath.Clean(filepath.FromSlash(filepath.ToSlash(target)[:idx]))
					}
				} else if strings.Contains(slashed, "/.git/modules/") {
					entry.isSubmoduleGit = true
				}
			}
		}
	}

	// Parse .gitmodules if present
	gitmodulesPath := filepath.Join(clean, ".gitmodules")
	if gmRaw, err := os.ReadFile(gitmodulesPath); err == nil {
		entry.hasGitmodules = true
		for _, subRel := range parseGitmodulesPaths(string(gmRaw)) {
			absSub := filepath.Clean(filepath.Join(clean, filepath.FromSlash(subRel)))
			entry.declaredSubs[NormalizePath(absSub)] = subRel
		}
	}

	return entry
}

func parseGitmodulesPaths(content string) []string {
	var paths []string
	sc := bufio.NewScanner(strings.NewReader(content))
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if strings.HasPrefix(line, "#") || strings.HasPrefix(line, ";") {
			continue
		}
		if eq := strings.Index(line, "="); eq > 0 {
			key := strings.TrimSpace(line[:eq])
			val := strings.TrimSpace(line[eq+1:])
			if strings.EqualFold(key, "path") && val != "" {
				paths = append(paths, val)
			}
		}
	}
	return paths
}

func enrichRepoStatus(ctx context.Context, node *RepoNode, raw *rawRepoEntry) {
	// Check if directory actually has a .git (uninitialized submodule may be empty dir)
	if _, err := os.Stat(filepath.Join(node.Path, ".git")); err != nil {
		node.Branch = "未初始化"
		node.SubmoduleStatus = "uninitialized"
		return
	}

	// Single fast status call: git status --porcelain=v2 --branch
	out, err := RunGit(ctx, node.Path, "status", "--porcelain=v2", "--branch")
	if err != nil {
		node.Error = err.Error()
		return
	}

	sc := bufio.NewScanner(strings.NewReader(out))
	for sc.Scan() {
		line := sc.Text()
		switch {
		case strings.HasPrefix(line, "# branch.oid "):
			oid := strings.TrimSpace(strings.TrimPrefix(line, "# branch.oid "))
			if oid != "(initial)" && len(oid) >= 7 {
				node.HeadShort = oid[:7]
			}
		case strings.HasPrefix(line, "# branch.head "):
			head := strings.TrimSpace(strings.TrimPrefix(line, "# branch.head "))
			if head == "(detached)" {
				node.Detached = true
				node.Branch = "HEAD@" + node.HeadShort
			} else {
				node.Branch = head
			}
		case strings.HasPrefix(line, "# branch.upstream "):
			node.Upstream = strings.TrimSpace(strings.TrimPrefix(line, "# branch.upstream "))
		case strings.HasPrefix(line, "# branch.ab "):
			parts := strings.Fields(strings.TrimPrefix(line, "# branch.ab "))
			for _, p := range parts {
				if strings.HasPrefix(p, "+") {
					node.Ahead, _ = strconv.Atoi(p[1:])
				} else if strings.HasPrefix(p, "-") {
					node.Behind, _ = strconv.Atoi(p[1:])
				}
			}
		case strings.HasPrefix(line, "1 ") || strings.HasPrefix(line, "2 "):
			fields := strings.Fields(line)
			if len(fields) >= 2 && len(fields[1]) == 2 {
				xy := fields[1]
				if xy[0] != '.' {
					node.StagedCount++
				}
				if xy[1] != '.' {
					node.UnstagedCount++
				}
			}
		case strings.HasPrefix(line, "u "):
			node.UnstagedCount++
		case strings.HasPrefix(line, "? "):
			node.UntrackedCount++
		}
	}
	node.DirtyCount = node.StagedCount + node.UnstagedCount + node.UntrackedCount

	// Last commit summary (best effort)
	if logOut, err := RunGit(ctx, node.Path, "log", "-1", "--format=%cr\x1f%s"); err == nil {
		parts := strings.SplitN(strings.TrimSpace(logOut), "\x1f", 2)
		if len(parts) == 2 {
			node.LastCommitTime = parts[0]
			node.LastCommitMsg = parts[1]
		}
	}

	// Remote URL (best effort)
	if remOut, err := RunGit(ctx, node.Path, "remote", "get-url", "origin"); err == nil {
		node.RemoteURL = strings.TrimSpace(remOut)
	}
}

// RefreshSingleRepo enriches live Git status for just one repository (fast, ~50ms).
func RefreshSingleRepo(ctx context.Context, existing *RepoNode) *RepoNode {
	if existing == nil {
		return nil
	}
	cp := *existing
	cp.StagedCount = 0
	cp.UnstagedCount = 0
	cp.UntrackedCount = 0
	cp.DirtyCount = 0
	cp.Ahead = 0
	cp.Behind = 0
	cp.Error = ""
	enrichRepoStatus(ctx, &cp, nil)
	if cp.Kind == RepoParent || cp.SubmoduleCount > 0 {
		if subs, err := ListSubmodules(ctx, cp.Path); err == nil {
			drift := 0
			for _, s := range subs {
				if s.Status != "aligned" {
					drift++
				}
			}
			cp.SubmoduleDrift = drift
		}
	}
	return &cp
}

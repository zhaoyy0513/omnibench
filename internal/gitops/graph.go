package gitops

import (
	"bufio"
	"context"
	"fmt"
	"strconv"
	"strings"
	"time"
)

// ListCommits loads a page of commits with SVG branch-lane coordinates and ref badges.
func ListCommits(ctx context.Context, repoDir string, allBranches bool, query string, skip, limit int) (CommitListResult, error) {
	if limit <= 0 || limit > 200 {
		limit = 60
	}
	if skip < 0 {
		skip = 0
	}

	// Fetch limit+1 to detect hasMore cleanly.
	args := []string{
		"log",
		fmt.Sprintf("--skip=%d", skip),
		fmt.Sprintf("-n%d", limit+1),
		"--topo-order",
		"--format=%H\x1f%h\x1f%P\x1f%an\x1f%ae\x1f%cr\x1f%aI\x1f%D\x1f%s",
	}
	if allBranches {
		// Show real branches, remote-tracking branches, tags, and HEAD only.
		// Never pass raw `--all` because tools like T3 Code / IDEs store hidden shadow
		// checkpoints under refs/t3/*, refs/original/*, etc.
		args = append(args, "HEAD", "--branches", "--remotes", "--tags")
	}
	if q := strings.TrimSpace(query); q != "" {
		args = append(args, "--regexp-ignore-case", "--grep="+q)
	}

	out, err := RunGit(ctx, repoDir, args...)
	if err != nil {
		// Empty repo with no commits yet
		if strings.Contains(err.Error(), "does not have any commits yet") ||
			strings.Contains(err.Error(), "your current branch") {
			return CommitListResult{Commits: []CommitItem{}, HasMore: false}, nil
		}
		return CommitListResult{}, err
	}

	lines := strings.Split(strings.TrimRight(out, "\r\n"), "\n")
	rawCommits := make([]CommitItem, 0, len(lines))
	for _, line := range lines {
		if strings.TrimSpace(line) == "" {
			continue
		}
		parts := strings.Split(line, "\x1f")
		if len(parts) < 9 {
			continue
		}
		var parents []string
		if p := strings.TrimSpace(parts[2]); p != "" {
			parents = strings.Fields(p)
		}
		rawCommits = append(rawCommits, CommitItem{
			Hash:      parts[0],
			ShortHash: parts[1],
			Parents:   parents,
			Author:    parts[3],
			Email:     parts[4],
			RelTime:   parts[5],
			IsoTime:   parts[6],
			Refs:      parseDecorations(parts[7]),
			Subject:   parts[8],
		})
	}

	hasMore := false
	if len(rawCommits) > limit {
		hasMore = true
		rawCommits = rawCommits[:limit]
	}

	// Mark commits that touch submodule pointers (mode 160000) in one lightweight pass
	markSubmoduleChanges(ctx, repoDir, rawCommits)

	// Compute deterministic SVG branch-lane coordinates
	computeGraphLanes(rawCommits)

	return CommitListResult{
		Commits: rawCommits,
		HasMore: hasMore,
	}, nil
}

func parseDecorations(raw string) []RefBadge {
	s := strings.TrimSpace(raw)
	if s == "" {
		return nil
	}
	parts := strings.Split(s, ",")
	badges := make([]RefBadge, 0, len(parts))
	for _, part := range parts {
		item := strings.TrimSpace(part)
		if item == "" {
			continue
		}
		switch {
		case strings.HasPrefix(item, "HEAD -> "):
			branch := strings.TrimSpace(strings.TrimPrefix(item, "HEAD -> "))
			badges = append(badges, RefBadge{Name: branch, Kind: "head"})
		case item == "HEAD":
			badges = append(badges, RefBadge{Name: "HEAD", Kind: "head"})
		case strings.HasPrefix(item, "tag: "):
			tag := strings.TrimSpace(strings.TrimPrefix(item, "tag: "))
			badges = append(badges, RefBadge{Name: tag, Kind: "tag"})
		case strings.Contains(item, "/"):
			badges = append(badges, RefBadge{Name: item, Kind: "remote"})
		default:
			badges = append(badges, RefBadge{Name: item, Kind: "branch"})
		}
	}
	return badges
}

func markSubmoduleChanges(ctx context.Context, repoDir string, commits []CommitItem) {
	if len(commits) == 0 {
		return
	}
	// Quick check: if repo has no .gitmodules in HEAD, skip
	if _, err := RunGit(ctx, repoDir, "cat-file", "-e", "HEAD:.gitmodules"); err != nil {
		return
	}
	// Check git log --raw for 160000 mode entries on this commit window
	hashes := make(map[string]int, len(commits))
	for i, c := range commits {
		hashes[c.Hash] = i
	}
	out, err := RunGit(ctx, repoDir, "log", fmt.Sprintf("-n%d", len(commits)+5), "HEAD", "--branches", "--remotes", "--tags", "--raw", "--format=COMMIT:%H")
	if err != nil {
		return
	}
	curIdx := -1
	sc := bufio.NewScanner(strings.NewReader(out))
	for sc.Scan() {
		line := sc.Text()
		if strings.HasPrefix(line, "COMMIT:") {
			h := strings.TrimPrefix(line, "COMMIT:")
			if idx, ok := hashes[h]; ok {
				curIdx = idx
			} else {
				curIdx = -1
			}
			continue
		}
		if curIdx >= 0 && strings.Contains(line, "160000") {
			commits[curIdx].HasSubmoduleChange = true
		}
	}
}

// computeGraphLanes assigns each commit a visual horizontal lane and parent edges
// suitable for rendering a crisp SVG Git branch graph.
func computeGraphLanes(commits []CommitItem) {
	// active[lane] = expected commit hash traveling down this lane ("" = free)
	var active []string
	var colors []int
	nextColor := 0
	maxLanes := 1

	findLane := func(hash string) int {
		for i, h := range active {
			if h == hash {
				return i
			}
		}
		return -1
	}

	allocLane := func(hash string, preferredColor int) (int, int) {
		for i, h := range active {
			if h == "" {
				active[i] = hash
				if preferredColor >= 0 {
					colors[i] = preferredColor
				} else {
					colors[i] = nextColor % 8
					nextColor++
				}
				return i, colors[i]
			}
		}
		active = append(active, hash)
		c := preferredColor
		if c < 0 {
			c = nextColor % 8
			nextColor++
		}
		colors = append(colors, c)
		return len(active) - 1, c
	}

	for i := range commits {
		c := &commits[i]
		lane := findLane(c.Hash)
		var colorIdx int
		if lane == -1 {
			lane, colorIdx = allocLane(c.Hash, -1)
		} else {
			colorIdx = colors[lane]
		}
		c.Lane = lane
		c.ColorIdx = colorIdx

		// Record active lanes passing through this row before mutating for parents
		var passing []int
		for idx, h := range active {
			if h != "" {
				passing = append(passing, idx)
			}
		}
		c.ActiveLanes = passing

		// Clear duplicate lanes pointing to the same commit (branch-in convergence)
		for idx := range active {
			if idx != lane && active[idx] == c.Hash {
				c.Edges = append(c.Edges, GraphEdge{
					FromLane: idx,
					ToLane:   lane,
					ColorIdx: colors[idx],
					Type:     "merge-in",
				})
				active[idx] = ""
			}
		}

		if len(c.Parents) == 0 {
			active[lane] = ""
		} else {
			// Primary parent continues down the same lane unless already tracked elsewhere
			p0 := c.Parents[0]
			existingP0 := findLane(p0)
			if existingP0 >= 0 && existingP0 != lane {
				c.Edges = append(c.Edges, GraphEdge{
					FromLane: lane,
					ToLane:   existingP0,
					ColorIdx: colorIdx,
					Type:     "merge-in",
				})
				active[lane] = ""
			} else {
				active[lane] = p0
				c.Edges = append(c.Edges, GraphEdge{
					FromLane: lane,
					ToLane:   lane,
					ColorIdx: colorIdx,
					Type:     "straight",
				})
			}

			// Merge parents branch out into their own lane
			for _, mp := range c.Parents[1:] {
				existing := findLane(mp)
				if existing >= 0 {
					c.Edges = append(c.Edges, GraphEdge{
						FromLane: lane,
						ToLane:   existing,
						ColorIdx: colors[existing],
						Type:     "branch-out",
					})
				} else {
					newLane, newColor := allocLane(mp, -1)
					c.Edges = append(c.Edges, GraphEdge{
						FromLane: lane,
						ToLane:   newLane,
						ColorIdx: newColor,
						Type:     "branch-out",
					})
				}
			}
		}

		// Trim trailing empty lanes so graph stays compact
		for len(active) > 1 && active[len(active)-1] == "" {
			active = active[:len(active)-1]
			colors = colors[:len(colors)-1]
		}
		if len(active) > maxLanes {
			maxLanes = len(active)
		}
	}

	for i := range commits {
		commits[i].MaxLanes = maxLanes
	}
}

// GetCommitDetail returns full commit metadata, changed files list, and unified diff.
func GetCommitDetail(ctx context.Context, repoDir, hash string) (CommitDetail, error) {
	if strings.TrimSpace(hash) == "" {
		return CommitDetail{}, fmt.Errorf("提交哈希不能为空")
	}

	metaOut, err := RunGit(ctx, repoDir, "show", "-s", "--format=%H\x1f%h\x1f%P\x1f%an\x1f%ae\x1f%aI\x1f%cr\x1f%s\x1f%b", hash)
	if err != nil {
		return CommitDetail{}, err
	}
	parts := strings.SplitN(strings.TrimRight(metaOut, "\r\n"), "\x1f", 9)
	if len(parts) < 9 {
		return CommitDetail{}, fmt.Errorf("无法解析提交信息")
	}

	var parents []string
	if p := strings.TrimSpace(parts[2]); p != "" {
		parents = strings.Fields(p)
	}

	detail := CommitDetail{
		Hash:      parts[0],
		ShortHash: parts[1],
		Parents:   parents,
		Author:    parts[3],
		Email:     parts[4],
		IsoTime:   parts[5],
		RelTime:   parts[6],
		Subject:   parts[7],
		Body:      strings.TrimSpace(parts[8]),
		Files:     []DiffFile{},
	}

	// File list with status + additions/deletions
	statMap := map[string][2]int{}
	binarySet := map[string]bool{}
	if numOut, err := RunGit(ctx, repoDir, "diff-tree", "--no-commit-id", "--numstat", "-r", "--root", hash); err == nil {
		sc := bufio.NewScanner(strings.NewReader(numOut))
		for sc.Scan() {
			cols := strings.Split(sc.Text(), "\t")
			if len(cols) >= 3 {
				p := cols[len(cols)-1]
				if cols[0] == "-" || cols[1] == "-" {
					binarySet[p] = true
				} else {
					add, _ := strconv.Atoi(cols[0])
					del, _ := strconv.Atoi(cols[1])
					statMap[p] = [2]int{add, del}
				}
			}
		}
	}

	if rawOut, err := RunGit(ctx, repoDir, "diff-tree", "--no-commit-id", "--raw", "-r", "--root", "-M", hash); err == nil {
		sc := bufio.NewScanner(strings.NewReader(rawOut))
		for sc.Scan() {
			line := sc.Text()
			if !strings.HasPrefix(line, ":") {
				continue
			}
			tabIdx := strings.Index(line, "\t")
			if tabIdx < 0 {
				continue
			}
			metaFields := strings.Fields(line[1:tabIdx])
			pathCols := strings.Split(line[tabIdx+1:], "\t")
			if len(metaFields) < 5 || len(pathCols) == 0 {
				continue
			}
			oldMode := metaFields[0]
			newMode := metaFields[1]
			status := metaFields[4]
			if len(status) > 1 {
				status = status[:1]
			}
			df := DiffFile{
				Status:      status,
				IsSubmodule: oldMode == "160000" || newMode == "160000",
			}
			if len(pathCols) >= 2 {
				df.OldPath = pathCols[0]
				df.Path = pathCols[1]
			} else {
				df.Path = pathCols[0]
			}
			if st, ok := statMap[df.Path]; ok {
				df.Additions = st[0]
				df.Deletions = st[1]
			}
			df.IsBinary = binarySet[df.Path]
			detail.Files = append(detail.Files, df)
		}
	}

	// Unified diff (capped to 180KB to keep UI responsive on huge commits)
	if diffOut, err := RunGit(ctx, repoDir, "show", "--format=", "--patch", "--no-color", hash); err == nil {
		if len(diffOut) > 180*1024 {
			detail.Diff = diffOut[:180*1024] + "\n... (Diff 超过 180KB 已截断，可点击左侧单个文件查看完整 Diff)"
		} else {
			detail.Diff = diffOut
		}
	}

	return detail, nil
}

// GetCommitFileDiff returns the unified diff for a single file within a commit.
func GetCommitFileDiff(ctx context.Context, repoDir, hash, filePath string) (string, error) {
	return RunGit(ctx, repoDir, "show", "--format=", "--patch", "--no-color", hash, "--", filePath)
}

// GetWorkingFileDiff returns the unified diff for a staged or unstaged working tree file.
func GetWorkingFileDiff(ctx context.Context, repoDir, filePath string, staged bool) (string, error) {
	if staged {
		return RunGit(ctx, repoDir, "diff", "--cached", "--no-color", "--", filePath)
	}
	out, err := RunGit(ctx, repoDir, "diff", "--no-color", "--", filePath)
	if err == nil && strings.TrimSpace(out) != "" {
		return out, nil
	}
	// Untracked file fallback: show preview with diff-style + prefix
	fullDiff, _ := RunGit(ctx, repoDir, "diff", "--no-index", "--no-color", "/dev/null", filePath)
	return fullDiff, nil
}

// FileHistoryEntry is one commit that touched a specific file.
type FileHistoryEntry struct {
	Hash     string `json:"hash"`
	ShortHash string `json:"shortHash"`
	Author   string `json:"author"`
	RelTime  string `json:"relTime"`
	IsoTime  string `json:"isoTime"`
	Subject  string `json:"subject"`
	Status   string `json:"status"` // "A" added, "M" modified, "D" deleted in that commit
}

// ListFileHistory returns commits touching filePath, newest first.
func ListFileHistory(ctx context.Context, repoDir, filePath string, limit int) ([]FileHistoryEntry, error) {
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	out, err := RunGit(ctx, repoDir, "log", "--follow",
		fmt.Sprintf("-n%d", limit),
		"--name-status",
		"--format=%H\x1f%h\x1f%an\x1f%cr\x1f%aI\x1f%s",
		"--", filePath)
	if err != nil {
		return nil, err
	}
	var entries []FileHistoryEntry
	sc := bufio.NewScanner(strings.NewReader(out))
	for sc.Scan() {
		parts := strings.SplitN(sc.Text(), "\x1f", 6)
		if len(parts) >= 6 {
			entries = append(entries, FileHistoryEntry{
				Hash:      parts[0],
				ShortHash: parts[1],
				Author:    parts[2],
				RelTime:   parts[3],
				IsoTime:   parts[4],
				Subject:   parts[5],
			})
			continue
		}
		// name-status line follows its commit header
		if len(entries) > 0 && strings.TrimSpace(sc.Text()) != "" {
			last := &entries[len(entries)-1]
			fields := strings.Fields(sc.Text())
			if len(fields) >= 2 {
				last.Status = fields[0]
			}
		}
	}
	return entries, nil
}

// BlameLine is one line of `git blame` output for a file.
type BlameLine struct {
	Hash     string `json:"hash"`
	ShortHash string `json:"shortHash"`
	Author   string `json:"author"`
	RelTime  string `json:"relTime"`
	LineNo   int    `json:"lineNo"`
	Content  string `json:"content"`
}

// GetFileBlame returns per-line authorship for filePath.
func GetFileBlame(ctx context.Context, repoDir, filePath string) ([]BlameLine, error) {
	out, err := RunGit(ctx, repoDir, "blame", "--porcelain", "--", filePath)
	if err != nil {
		return nil, err
	}
	type commitMeta struct {
		short  string
		author string
		time   string
	}
	meta := map[string]*commitMeta{}
	var lines []BlameLine
	sc := bufio.NewScanner(strings.NewReader(out))
	sc.Buffer(make([]byte, 256*1024), 4*1024*1024)
	// blame --porcelain emits, per line: a "<40-hex> <orig> [<final> [<n>]]"
	// header, followed (first time this commit appears) by metadata lines
	// (author, author-time, ...), and finally a "\t<content>" line.
	sectionCommit := "" // commit hash whose metadata block we are inside
	for sc.Scan() {
		line := sc.Text()
		if strings.HasPrefix(line, "\t") {
			// Content line for the most recent blame header
			if n := len(lines); n > 0 {
				lines[n-1].Content = strings.TrimPrefix(line, "\t")
				lines[n-1].ShortHash = meta[lines[n-1].Hash].short
				lines[n-1].Author = meta[lines[n-1].Hash].author
				lines[n-1].RelTime = meta[lines[n-1].Hash].time
			}
			sectionCommit = ""
			continue
		}
		fields := strings.Fields(line)
		if len(fields) >= 2 && len(fields[0]) == 40 && isAllHex(fields[0]) {
			finalNo := fields[1]
			if len(fields) >= 3 {
				finalNo = fields[2]
			}
			no, _ := strconv.Atoi(finalNo)
			if _, ok := meta[fields[0]]; !ok {
				meta[fields[0]] = &commitMeta{short: fields[0][:8]}
			}
			lines = append(lines, BlameLine{Hash: fields[0], LineNo: no})
			sectionCommit = fields[0]
			continue
		}
		// Metadata line inside the current commit block
		if sectionCommit == "" {
			continue
		}
		m := meta[sectionCommit]
		switch {
		case strings.HasPrefix(line, "author "):
			m.author = strings.TrimPrefix(line, "author ")
		case strings.HasPrefix(line, "author-time "):
			ts := strings.TrimPrefix(line, "author-time ")
			if n, e := strconv.ParseInt(ts, 10, 64); e == nil {
				m.time = time.Unix(n, 0).Format("2006-01-02")
			}
		}
	}
	return lines, nil
}

func isAllHex(s string) bool {
	for _, c := range s {
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')) {
			return false
		}
	}
	return true
}

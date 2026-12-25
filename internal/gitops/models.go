package gitops

// RepoKind classifies how a Git repository relates to its surrounding workspace.
type RepoKind string

const (
	RepoStandalone RepoKind = "standalone" // Independent single Git repo
	RepoParent     RepoKind = "parent"     // Parent repo containing submodules and/or nested child repos
	RepoSubmodule  RepoKind = "submodule"  // Git submodule child declared in parent's .gitmodules
	RepoNested     RepoKind = "nested"     // Independent nested Git repo inside a parent repo (not a submodule)
	RepoWorktree   RepoKind = "worktree"   // Git worktree linked to a main repository
)

// SourceKind distinguishes a workspace root folder (recursive scan) from a single pinned repo folder.
type SourceKind string

const (
	SourceWorkspace SourceKind = "workspace"
	SourceRepo      SourceKind = "repo"
)

// RepoSource is a user-configured local directory to scan or track.
type RepoSource struct {
	ID    string     `json:"id"`
	Name  string     `json:"name"`
	Path  string     `json:"path"`
	Kind  SourceKind `json:"kind"`
	Group string     `json:"group,omitempty"`
}

// Config is persisted in git_workspaces.json inside appdata.Dir().
type Config struct {
	Sources []RepoSource `json:"sources"`
	Pinned  []string     `json:"pinned"` // Normalized lowercase repo paths
	Groups  []string     `json:"groups"` // Custom virtual group names
}

// RepoNode represents a discovered Git repository with live status and parent-child topology.
type RepoNode struct {
	ID              string       `json:"id"` // Normalized path key
	Name            string       `json:"name"`
	Path            string       `json:"path"`
	Kind            RepoKind     `json:"kind"`
	SourceID        string       `json:"sourceId"`
	SourceName      string       `json:"sourceName"`
	Group           string       `json:"group,omitempty"`
	ParentPath      string       `json:"parentPath,omitempty"` // Set for submodule, nested, worktree
	RelPath         string       `json:"relPath,omitempty"`    // Path relative to parent or source root
	Pinned          bool         `json:"pinned"`
	Branch          string       `json:"branch"`
	Detached        bool         `json:"detached"`
	HeadShort       string       `json:"headShort"`
	Upstream        string       `json:"upstream,omitempty"`
	Ahead           int          `json:"ahead"`
	Behind          int          `json:"behind"`
	StagedCount     int          `json:"stagedCount"`
	UnstagedCount   int          `json:"unstagedCount"`
	UntrackedCount  int          `json:"untrackedCount"`
	DirtyCount      int          `json:"dirtyCount"`
	SubmoduleCount  int          `json:"submoduleCount"`
	SubmoduleDrift  int          `json:"submoduleDrift"` // Count of submodules whose HEAD differs from parent pin or uninitialized
	NestedCount     int          `json:"nestedCount"`
	WorktreeCount   int          `json:"worktreeCount"`
	LastCommitMsg   string       `json:"lastCommitMsg,omitempty"`
	LastCommitTime  string       `json:"lastCommitTime,omitempty"`
	RemoteURL       string       `json:"remoteUrl,omitempty"`
	SubmoduleStatus string       `json:"submoduleStatus,omitempty"` // "aligned" | "drifted" | "uninitialized" | "conflict"
	Error           string       `json:"error,omitempty"`
	Children        []*RepoNode  `json:"children,omitempty"`
}

// WorkspaceSnapshot is the complete tree returned to the frontend.
type WorkspaceSnapshot struct {
	GitAvailable bool         `json:"gitAvailable"`
	GitVersion   string       `json:"gitVersion"`
	Sources      []RepoSource `json:"sources"`
	Groups       []string     `json:"groups"`
	Pinned       []*RepoNode  `json:"pinned"`
	Roots        []*RepoNode  `json:"roots"`
	AllRepos     []*RepoNode  `json:"allRepos"` // Flat list for quick search & overview board
}

// SubmoduleInfo describes a single submodule entry from the parent repo's perspective.
type SubmoduleInfo struct {
	Name          string `json:"name"`
	RelPath       string `json:"relPath"`
	AbsPath       string `json:"absPath"`
	URL           string `json:"url"`
	TrackingBranch string `json:"trackingBranch,omitempty"`
	ParentCommit  string `json:"parentCommit"`  // Commit pinned in parent index/tree
	CurrentCommit string `json:"currentCommit"` // Actual HEAD commit inside submodule
	CurrentBranch string `json:"currentBranch"`
	Status        string `json:"status"` // "aligned" | "drifted" | "uninitialized" | "conflict"
	DirtyCount    int    `json:"dirtyCount"`
	Describe      string `json:"describe,omitempty"`
}

// BranchInfo represents a local or remote Git branch.
type BranchInfo struct {
	Name      string `json:"name"`
	IsCurrent bool   `json:"isCurrent"`
	IsRemote  bool   `json:"isRemote"`
	Upstream  string `json:"upstream,omitempty"`
	Ahead     int    `json:"ahead"`
	Behind    int    `json:"behind"`
	Commit    string `json:"commit"`
	Subject   string `json:"subject"`
}

// StashEntry represents one git stash item.
type StashEntry struct {
	Ref     string `json:"ref"`     // e.g. stash@{0}
	Message string `json:"message"` // stash summary
	RelTime string `json:"relTime"`
}

// RefBadge is a branch, remote-tracking branch, HEAD, or tag decoration on a commit.
type RefBadge struct {
	Name string `json:"name"`
	Kind string `json:"kind"` // "head" | "branch" | "remote" | "tag"
}

// GraphEdge connects a commit row to one of its parent lanes in the SVG timeline.
type GraphEdge struct {
	FromLane int    `json:"fromLane"`
	ToLane   int    `json:"toLane"`
	ColorIdx int    `json:"colorIdx"`
	Type     string `json:"type"` // "straight" | "merge-in" | "branch-out"
}

// CommitItem is one row in the visual Git timeline.
type CommitItem struct {
	Hash               string      `json:"hash"`
	ShortHash          string      `json:"shortHash"`
	Parents            []string    `json:"parents"`
	Author             string      `json:"author"`
	Email              string      `json:"email"`
	RelTime            string      `json:"relTime"`
	IsoTime            string      `json:"isoTime"`
	Subject            string      `json:"subject"`
	Refs               []RefBadge  `json:"refs,omitempty"`
	Lane               int         `json:"lane"`
	ColorIdx           int         `json:"colorIdx"`
	MaxLanes           int         `json:"maxLanes"`
	ActiveLanes        []int       `json:"activeLanes"` // Lane indices passing through this row
	Edges              []GraphEdge `json:"edges,omitempty"`
	HasSubmoduleChange bool        `json:"hasSubmoduleChange"`
}

// CommitListResult returns a page of timeline commits.
type CommitListResult struct {
	Commits []CommitItem `json:"commits"`
	HasMore bool         `json:"hasMore"`
}

// DiffFile describes a single changed file in a commit or working tree.
type DiffFile struct {
	Path        string `json:"path"`
	OldPath     string `json:"oldPath,omitempty"`
	Status      string `json:"status"` // "M" | "A" | "D" | "R" | "U" | "T"
	Additions   int    `json:"additions"`
	Deletions   int    `json:"deletions"`
	IsSubmodule bool   `json:"isSubmodule,omitempty"`
	IsBinary    bool   `json:"isBinary,omitempty"`
}

// CommitDetail holds full commit metadata, changed files, and optional unified diff.
type CommitDetail struct {
	Hash      string     `json:"hash"`
	ShortHash string     `json:"shortHash"`
	Parents   []string   `json:"parents"`
	Author    string     `json:"author"`
	Email     string     `json:"email"`
	IsoTime   string     `json:"isoTime"`
	RelTime   string     `json:"relTime"`
	Subject   string     `json:"subject"`
	Body      string     `json:"body"`
	Files     []DiffFile `json:"files"`
	Diff      string     `json:"diff"`
}

// WorkingFile represents a staged or unstaged file in the working tree.
type WorkingFile struct {
	Path      string `json:"path"`
	OldPath   string `json:"oldPath,omitempty"`
	Status    string `json:"status"` // "M" | "A" | "D" | "R" | "?" | "U"
	Staged    bool   `json:"staged"`
	Additions int    `json:"additions,omitempty"`
	Deletions int    `json:"deletions,omitempty"`
}

// WorkingStatus summarizes the current working tree for the Staging view.
type WorkingStatus struct {
	Branch     string        `json:"branch"`
	Ahead      int           `json:"ahead"`
	Behind     int           `json:"behind"`
	Staged     []WorkingFile `json:"staged"`
	Unstaged   []WorkingFile `json:"unstaged"`
	Conflicted []WorkingFile `json:"conflicted"`
}

// BatchOpItem reports the per-repo outcome of a batch Fetch or Safe Pull.
type BatchOpItem struct {
	RepoPath string `json:"repoPath"`
	RepoName string `json:"repoName"`
	Status   string `json:"status"` // "ok" | "skipped" | "error"
	Message  string `json:"message"`
}

// ManifestMatch is one parsed service-to-repo Git hash target from pasted deployment info.
type ManifestMatch struct {
	ServiceName   string `json:"serviceName"`
	RawVersion    string `json:"rawVersion"`
	TargetHash    string `json:"targetHash"`
	RepoPath      string `json:"repoPath"`
	RepoName      string `json:"repoName"`
	CurrentHash   string `json:"currentHash"`
	DirtyCount    int    `json:"dirtyCount"`
	AlreadySynced bool   `json:"alreadySynced"`
	Confidence    string `json:"confidence"` // "exact" | "fuzzy" | "ai" | "unmatched"
	Selected      bool   `json:"selected"`
}

// ManifestTarget specifies a concrete repo + commit hash/ref to checkout.
type ManifestTarget struct {
	RepoPath   string `json:"repoPath"`
	TargetRef  string `json:"targetRef"`
}


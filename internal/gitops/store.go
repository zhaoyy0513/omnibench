package gitops

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"

	"omnibench/internal/appdata"
)

const (
	storeFileName = "git_workspaces.json"
	cacheFileName = "git_snapshot_cache.json"
)

// Store manages persisted Git workspaces, single repos, virtual groups, and pinned repos.
type Store struct {
	mu        sync.Mutex
	path      string
	cachePath string
	cfg       Config
}

func NewStore() (*Store, error) {
	dir, err := appdata.ResolveDir()
	if err != nil {
		return nil, err
	}
	s := &Store{
		path:      filepath.Join(dir, storeFileName),
		cachePath: filepath.Join(dir, cacheFileName),
	}
	s.loadLocked()
	return s, nil
}

// NewStoreAt creates a Store backed by a specific file path (useful for unit tests).
func NewStoreAt(filePath string) *Store {
	s := &Store{
		path:      filePath,
		cachePath: filepath.Join(filepath.Dir(filePath), cacheFileName),
	}
	s.loadLocked()
	return s
}

func (s *Store) Relocate(newDir string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if strings.TrimSpace(newDir) == "" {
		return
	}
	s.path = filepath.Join(newDir, storeFileName)
	s.cachePath = filepath.Join(newDir, cacheFileName)
	s.loadLocked()
}

func (s *Store) loadLocked() {
	s.cfg = Config{
		Sources: []RepoSource{},
		Pinned:  []string{},
		Groups:  []string{},
	}
	raw, err := os.ReadFile(s.path)
	if err != nil {
		return
	}
	var loaded Config
	if err := json.Unmarshal(raw, &loaded); err != nil {
		return
	}
	if loaded.Sources != nil {
		s.cfg.Sources = loaded.Sources
	}
	if loaded.Pinned != nil {
		s.cfg.Pinned = loaded.Pinned
	}
	if loaded.Groups != nil {
		s.cfg.Groups = loaded.Groups
	}
}

func (s *Store) saveLocked() error {
	if err := os.MkdirAll(filepath.Dir(s.path), 0o755); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(s.cfg, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(s.path, raw, 0o644)
}

func newID() string {
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func (s *Store) GetConfig() Config {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := Config{
		Sources: append([]RepoSource(nil), s.cfg.Sources...),
		Pinned:  append([]string(nil), s.cfg.Pinned...),
		Groups:  append([]string(nil), s.cfg.Groups...),
	}
	return out
}

func (s *Store) AddSource(path string, kind SourceKind, name, group string) (RepoSource, error) {
	clean := filepath.Clean(strings.TrimSpace(path))
	if clean == "" || clean == "." {
		return RepoSource{}, fmt.Errorf("请选择有效的本地文件夹路径")
	}
	info, err := os.Stat(clean)
	if err != nil || !info.IsDir() {
		return RepoSource{}, fmt.Errorf("目录不存在或无法访问：%s", clean)
	}
	if kind != SourceWorkspace && kind != SourceRepo {
		kind = SourceWorkspace
	}
	if strings.TrimSpace(name) == "" {
		name = filepath.Base(clean)
	}
	group = strings.TrimSpace(group)

	s.mu.Lock()
	defer s.mu.Unlock()

	norm := NormalizePath(clean)
	for i, existing := range s.cfg.Sources {
		if NormalizePath(existing.Path) == norm {
			s.cfg.Sources[i].Name = strings.TrimSpace(name)
			s.cfg.Sources[i].Kind = kind
			if group != "" {
				s.cfg.Sources[i].Group = group
			}
			s.ensureGroupLocked(group)
			if err := s.saveLocked(); err != nil {
				return RepoSource{}, err
			}
			return s.cfg.Sources[i], nil
		}
	}

	src := RepoSource{
		ID:    newID(),
		Name:  strings.TrimSpace(name),
		Path:  clean,
		Kind:  kind,
		Group: group,
	}
	s.cfg.Sources = append(s.cfg.Sources, src)
	s.ensureGroupLocked(group)
	if err := s.saveLocked(); err != nil {
		return RepoSource{}, err
	}
	return src, nil
}

func (s *Store) RemoveSource(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	next := make([]RepoSource, 0, len(s.cfg.Sources))
	for _, src := range s.cfg.Sources {
		if src.ID != id {
			next = append(next, src)
		}
	}
	s.cfg.Sources = next
	return s.saveLocked()
}

func (s *Store) TogglePin(repoPath string) (bool, error) {
	norm := NormalizePath(repoPath)
	if norm == "" {
		return false, fmt.Errorf("仓库路径为空")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for i, p := range s.cfg.Pinned {
		if p == norm {
			s.cfg.Pinned = append(s.cfg.Pinned[:i], s.cfg.Pinned[i+1:]...)
			return false, s.saveLocked()
		}
	}
	s.cfg.Pinned = append(s.cfg.Pinned, norm)
	return true, s.saveLocked()
}

func (s *Store) AddGroup(name string) error {
	clean := strings.TrimSpace(name)
	if clean == "" {
		return fmt.Errorf("分组名称不能为空")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.ensureGroupLocked(clean)
	return s.saveLocked()
}

func (s *Store) AssignSourceGroup(sourceID, group string) error {
	clean := strings.TrimSpace(group)
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range s.cfg.Sources {
		if s.cfg.Sources[i].ID == sourceID {
			s.cfg.Sources[i].Group = clean
			s.ensureGroupLocked(clean)
			return s.saveLocked()
		}
	}
	return fmt.Errorf("未找到指定工作区/仓库配置")
}

func (s *Store) ensureGroupLocked(name string) {
	if name == "" {
		return
	}
	for _, g := range s.cfg.Groups {
		if strings.EqualFold(g, name) {
			return
		}
	}
	s.cfg.Groups = append(s.cfg.Groups, name)
	sort.Strings(s.cfg.Groups)
}

// LoadCachedSnapshot reads the last scanned workspace tree from disk for instant startup.
func (s *Store) LoadCachedSnapshot() (*WorkspaceSnapshot, bool) {
	s.mu.Lock()
	cp := s.cachePath
	cfg := Config{
		Sources: append([]RepoSource(nil), s.cfg.Sources...),
		Pinned:  append([]string(nil), s.cfg.Pinned...),
		Groups:  append([]string(nil), s.cfg.Groups...),
	}
	s.mu.Unlock()

	if cp == "" {
		return nil, false
	}
	raw, err := os.ReadFile(cp)
	if err != nil {
		return nil, false
	}
	var snap WorkspaceSnapshot
	if err := json.Unmarshal(raw, &snap); err != nil {
		return nil, false
	}
	// Sync latest pinned/sources metadata onto cached snapshot
	pinnedSet := make(map[string]bool, len(cfg.Pinned))
	for _, p := range cfg.Pinned {
		pinnedSet[NormalizePath(p)] = true
	}
	snap.Sources = cfg.Sources
	snap.Groups = cfg.Groups
	snap.Pinned = []*RepoNode{}
	for _, r := range snap.AllRepos {
		if r == nil {
			continue
		}
		r.Pinned = pinnedSet[r.ID]
		if r.Pinned {
			snap.Pinned = append(snap.Pinned, r)
		}
	}
	var applyPin func(list []*RepoNode)
	applyPin = func(list []*RepoNode) {
		for _, n := range list {
			if n == nil {
				continue
			}
			n.Pinned = pinnedSet[n.ID]
			if len(n.Children) > 0 {
				applyPin(n.Children)
			}
		}
	}
	applyPin(snap.Roots)
	return &snap, true
}

// SaveCachedSnapshot persists the latest workspace snapshot to disk.
func (s *Store) SaveCachedSnapshot(snap WorkspaceSnapshot) {
	s.mu.Lock()
	cp := s.cachePath
	s.mu.Unlock()
	if cp == "" {
		return
	}
	if err := os.MkdirAll(filepath.Dir(cp), 0o755); err != nil {
		return
	}
	raw, err := json.Marshal(snap)
	if err != nil {
		return
	}
	_ = os.WriteFile(cp, raw, 0o644)
}

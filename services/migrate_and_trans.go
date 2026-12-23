package services

import (
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"

	"omnibench/internal/appdata"

	"github.com/wailsapp/wails/v3/pkg/application"
)

const EventMigrateProgress = "settings:migrate-progress"

func init() {
	application.RegisterEvent[MigrateProgressEvent](EventMigrateProgress)
}

// ============================================================================
// File-backed Markdown Virtual Translation Store (<DataDir>/md_translations.json)
// ============================================================================

type MarkdownPinnedTrans struct {
	Text        string `json:"text"`
	EngineLabel string `json:"engineLabel"`
	IsAI        bool   `json:"isAI"`
}

type MarkdownDocTransState struct {
	DocKey    string                         `json:"docKey"`
	Active    bool                           `json:"active"`
	UseAI     bool                           `json:"useAI"`
	Pinned    map[string]MarkdownPinnedTrans `json:"pinned"`
	UpdatedAt int64                          `json:"updatedAt"`
}

type MarkdownTranslationStore struct {
	KV   map[string]string                `json:"kv"`
	Docs map[string]MarkdownDocTransState `json:"docs"`
}

func (s *SettingsService) mdTransPath() string {
	return filepath.Join(s.store.Dir(), "md_translations.json")
}

func (s *SettingsService) readMdTransLocked() MarkdownTranslationStore {
	out := MarkdownTranslationStore{
		KV:   map[string]string{},
		Docs: map[string]MarkdownDocTransState{},
	}
	raw, err := os.ReadFile(s.mdTransPath())
	if err != nil {
		return out
	}
	_ = json.Unmarshal(raw, &out)
	if out.KV == nil {
		out.KV = map[string]string{}
	}
	if out.Docs == nil {
		out.Docs = map[string]MarkdownDocTransState{}
	}
	return out
}

func (s *SettingsService) writeMdTransLocked(st MarkdownTranslationStore) error {
	p := s.mdTransPath()
	_ = os.MkdirAll(filepath.Dir(p), 0o755)
	data, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	tmp := p + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, p)
}

// GetMarkdownTranslationStore returns all cached virtual translations stored in
// <DataDir>/md_translations.json.
func (s *SettingsService) GetMarkdownTranslationStore() (MarkdownTranslationStore, error) {
	s.transMu.Lock()
	defer s.transMu.Unlock()
	return s.readMdTransLocked(), nil
}

// PutMarkdownParagraphTranslation persists a single paragraph's translation into
// <DataDir>/md_translations.json.
func (s *SettingsService) PutMarkdownParagraphTranslation(key, translated string) error {
	if strings.TrimSpace(key) == "" || strings.TrimSpace(translated) == "" {
		return nil
	}
	s.transMu.Lock()
	defer s.transMu.Unlock()
	st := s.readMdTransLocked()
	st.KV[key] = translated
	return s.writeMdTransLocked(st)
}

// SaveMarkdownDocTransState persists a document's virtual translation toggle and
// pinned paragraph translations into <DataDir>/md_translations.json.
func (s *SettingsService) SaveMarkdownDocTransState(state MarkdownDocTransState) error {
	if strings.TrimSpace(state.DocKey) == "" {
		return nil
	}
	s.transMu.Lock()
	defer s.transMu.Unlock()
	st := s.readMdTransLocked()
	if state.Pinned == nil {
		state.Pinned = map[string]MarkdownPinnedTrans{}
	}
	state.UpdatedAt = time.Now().UnixMilli()
	st.Docs[state.DocKey] = state
	return s.writeMdTransLocked(st)
}

// ============================================================================
// Directory Relocation & Live-Progress Data Migration
// ============================================================================

type MigrateItem struct {
	Kind    string `json:"kind"`    // "appdata" | "wallpapers" | "logs" | "maven" | "node" | "python"
	Label   string `json:"label"`   // Human-readable name
	FromDir string `json:"fromDir"` // Current directory
	ToDir   string `json:"toDir"`   // Target directory
}

type MigrateDirSummary struct {
	Kind       string `json:"kind"`
	Label      string `json:"label"`
	FromDir    string `json:"fromDir"`
	ToDir      string `json:"toDir"`
	FileCount  int    `json:"fileCount"`
	TotalBytes int64  `json:"totalBytes"`
	Truncated  bool   `json:"truncated"` // true if scan hit safety cap (large cache)
}

type MigrateProgressEvent struct {
	Label       string `json:"label"`
	CurrentFile string `json:"currentFile"`
	DoneFiles   int    `json:"doneFiles"`
	TotalFiles  int    `json:"totalFiles"`
	DoneBytes   int64  `json:"doneBytes"`
	TotalBytes  int64  `json:"totalBytes"`
	Percent     int    `json:"percent"`
	Done        bool   `json:"done"`
	Error       string `json:"error,omitempty"`
}

func emitMigrateProgress(ev MigrateProgressEvent) {
	if app := application.Get(); app != nil {
		app.Event.Emit(EventMigrateProgress, ev)
	}
}

func samePath(a, b string) bool {
	ca := filepath.Clean(strings.TrimSpace(a))
	cb := filepath.Clean(strings.TrimSpace(b))
	return strings.EqualFold(ca, cb)
}

// appDataFileNames lists the core config/data files managed by OmniBench inside AppDataDir.
var appDataFileNames = map[string]bool{
	"targets.json":         true,
	"projects.json":        true,
	"settings.json":        true,
	"md_history.json":      true,
	"md_translations.json": true,
}

func collectFilesForItem(item MigrateItem, maxFiles int) ([]string, int64, bool) {
	from := strings.TrimSpace(item.FromDir)
	if from == "" {
		return nil, 0, false
	}
	info, err := os.Stat(from)
	if err != nil || !info.IsDir() {
		return nil, 0, false
	}

	var files []string
	var totalBytes int64
	truncated := false

	if item.Kind == "appdata" {
		entries, err := os.ReadDir(from)
		if err != nil {
			return nil, 0, false
		}
		for _, e := range entries {
			if e.IsDir() || !appDataFileNames[strings.ToLower(e.Name())] {
				continue
			}
			fi, err := e.Info()
			if err != nil {
				continue
			}
			files = append(files, filepath.Join(from, e.Name()))
			totalBytes += fi.Size()
		}
		return files, totalBytes, false
	}

	_ = filepath.WalkDir(from, func(p string, d fs.DirEntry, wErr error) error {
		if wErr != nil {
			return nil
		}
		if d.IsDir() {
			return nil
		}
		if maxFiles > 0 && len(files) >= maxFiles {
			truncated = true
			return fs.SkipAll
		}
		fi, err := d.Info()
		if err != nil {
			return nil
		}
		files = append(files, p)
		totalBytes += fi.Size()
		return nil
	})
	return files, totalBytes, truncated
}

// InspectMigrationDirs scans changed path pairs to report file counts & sizes
// before the user confirms migration.
func (s *SettingsService) InspectMigrationDirs(items []MigrateItem) ([]MigrateDirSummary, error) {
	out := make([]MigrateDirSummary, 0, len(items))
	for _, item := range items {
		if strings.TrimSpace(item.FromDir) == "" || strings.TrimSpace(item.ToDir) == "" {
			continue
		}
		if samePath(item.FromDir, item.ToDir) {
			continue
		}
		files, bytes, trunc := collectFilesForItem(item, 8000)
		out = append(out, MigrateDirSummary{
			Kind:       item.Kind,
			Label:      item.Label,
			FromDir:    item.FromDir,
			ToDir:      item.ToDir,
			FileCount:  len(files),
			TotalBytes: bytes,
			Truncated:  trunc,
		})
	}
	return out, nil
}

// RelocateAppDataDir switches the active AppData directory pointer & live stores
// without copying files (used when the user chooses to switch without migrating).
func (s *SettingsService) RelocateAppDataDir(newDir string) (string, error) {
	clean := filepath.Clean(strings.TrimSpace(newDir))
	if clean == "" || clean == "." {
		return "", fmt.Errorf("应用数据目录不能为空")
	}
	if err := appdata.SetCustomDir(clean); err != nil {
		return "", err
	}
	resolved, err := appdata.ResolveDir()
	if err != nil {
		return "", err
	}
	if s.onRelocate != nil {
		s.onRelocate(resolved)
	}
	emitSettingsUpdated()
	return resolved, nil
}

// ExecuteMigration safely copies files for each selected changed directory while
// streaming live progress via "settings:migrate-progress". When an item has
// Kind == "appdata", it also updates data_dir.txt and relocates live stores.
func (s *SettingsService) ExecuteMigration(items []MigrateItem) error {
	type fileTask struct {
		label   string
		srcPath string
		dstPath string
		size    int64
	}

	var tasks []fileTask
	var totalBytes int64
	var newAppDataDir string

	for _, item := range items {
		if strings.TrimSpace(item.ToDir) == "" || samePath(item.FromDir, item.ToDir) {
			continue
		}
		if err := os.MkdirAll(item.ToDir, 0o755); err != nil {
			return fmt.Errorf("创建目标目录 %s 失败: %w", item.ToDir, err)
		}
		if item.Kind == "appdata" {
			newAppDataDir = filepath.Clean(item.ToDir)
		}
		files, _, _ := collectFilesForItem(item, 0)
		for _, src := range files {
			rel, err := filepath.Rel(item.FromDir, src)
			if err != nil {
				continue
			}
			fi, err := os.Stat(src)
			if err != nil {
				continue
			}
			tasks = append(tasks, fileTask{
				label:   item.Label,
				srcPath: src,
				dstPath: filepath.Join(item.ToDir, rel),
				size:    fi.Size(),
			})
			totalBytes += fi.Size()
		}
	}

	totalFiles := len(tasks)
	doneFiles := 0
	var doneBytes int64
	lastEmit := time.Time{}

	emitMigrateProgress(MigrateProgressEvent{
		Label:      "准备迁移…",
		TotalFiles: totalFiles,
		TotalBytes: totalBytes,
		Percent:    0,
	})

	buf := make([]byte, 64*1024)
	for _, tk := range tasks {
		if err := os.MkdirAll(filepath.Dir(tk.dstPath), 0o755); err != nil {
			emitMigrateProgress(MigrateProgressEvent{Done: true, Error: err.Error()})
			return err
		}
		if err := copyFileBuffered(tk.srcPath, tk.dstPath, buf); err != nil {
			emitMigrateProgress(MigrateProgressEvent{Done: true, Error: err.Error()})
			return fmt.Errorf("复制 %s 失败: %w", filepath.Base(tk.srcPath), err)
		}
		doneFiles++
		doneBytes += tk.size
		now := time.Now()
		if now.Sub(lastEmit) >= 60*time.Millisecond || doneFiles == totalFiles {
			lastEmit = now
			pct := 100
			if totalBytes > 0 {
				pct = int((doneBytes * 100) / totalBytes)
			} else if totalFiles > 0 {
				pct = (doneFiles * 100) / totalFiles
			}
			if pct > 99 && doneFiles < totalFiles {
				pct = 99
			}
			emitMigrateProgress(MigrateProgressEvent{
				Label:       tk.label,
				CurrentFile: filepath.Base(tk.srcPath),
				DoneFiles:   doneFiles,
				TotalFiles:  totalFiles,
				DoneBytes:   doneBytes,
				TotalBytes:  totalBytes,
				Percent:     pct,
			})
		}
	}

	if newAppDataDir != "" {
		if err := appdata.SetCustomDir(newAppDataDir); err != nil {
			emitMigrateProgress(MigrateProgressEvent{Done: true, Error: err.Error()})
			return err
		}
		if s.onRelocate != nil {
			s.onRelocate(newAppDataDir)
		}
	}

	emitMigrateProgress(MigrateProgressEvent{
		Label:      "迁移完成",
		DoneFiles:  doneFiles,
		TotalFiles: totalFiles,
		DoneBytes:  doneBytes,
		TotalBytes: totalBytes,
		Percent:    100,
		Done:       true,
	})
	emitSettingsUpdated()
	return nil
}

func copyFileBuffered(src, dst string, buf []byte) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()

	tmp := dst + ".migrate.tmp"
	out, err := os.Create(tmp)
	if err != nil {
		return err
	}
	if _, err := io.CopyBuffer(out, in, buf); err != nil {
		_ = out.Close()
		_ = os.Remove(tmp)
		return err
	}
	if err := out.Close(); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return os.Rename(tmp, dst)
}

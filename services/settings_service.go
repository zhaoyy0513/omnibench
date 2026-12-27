package services

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"omnibench/internal/settings"
	"omnibench/internal/sshx"
	"omnibench/internal/version"
	"omnibench/internal/wallpaper"

	"github.com/wailsapp/wails/v3/pkg/application"
)

func init() {
	application.RegisterEvent[string]("settings:updated")
}

func emitSettingsUpdated() {
	if app := application.Get(); app != nil {
		app.Event.Emit("settings:updated", "changed")
	}
}

// SettingsService exposes UI/operational preference persistence and native OS
// helpers (directory/file pickers, config directory opener, log save dialog,
// browser URL opening) to the frontend.
type SettingsService struct {
	store       *settings.Store
	onRelocate  func(newDir string)
	transMu     sync.Mutex
	mdHistoryMu sync.Mutex
}

func (s *SettingsService) SetRelocateHandler(fn func(newDir string)) {
	s.onRelocate = fn
}

func NewSettingsService(store *settings.Store) *SettingsService {
	if saved, err := store.Get(); err == nil && saved.ConnTimeoutSec > 0 {
		sshx.SetDialTimeout(time.Duration(saved.ConnTimeoutSec) * time.Second)
	}
	return &SettingsService{store: store}
}

func (s *SettingsService) Get() (settings.Data, error) {
	return s.store.Get()
}

// GetAppInfo returns application metadata including both Release (major) and
// Dev (minor) version numbers for the Preferences -> About tab.
func (s *SettingsService) GetAppInfo() version.AppInfo {
	return version.Info()
}

// SaveOptions persists all non-image preference fields in one atomic write and
// immediately updates runtime dial timeouts.
func (s *SettingsService) SaveOptions(next settings.Data) (settings.Data, error) {
	saved, err := s.store.SaveAll(next, true)
	if err != nil {
		return settings.Data{}, err
	}
	sshx.SetDialTimeout(time.Duration(saved.ConnTimeoutSec) * time.Second)
	emitSettingsUpdated()
	return saved, nil
}

func (s *SettingsService) SetLanguage(lang string) error {
	err := s.store.SetLanguage(lang)
	if err == nil {
		emitSettingsUpdated()
	}
	return err
}

func (s *SettingsService) SetTheme(theme string) error {
	err := s.store.SetTheme(theme)
	if err == nil {
		emitSettingsUpdated()
	}
	return err
}

func (s *SettingsService) SetDockPosition(pos string) error {
	return s.store.SetDockPosition(pos)
}

func (s *SettingsService) SetBackground(dataURL string, opacity int) error {
	err := s.store.SetBackground(dataURL, opacity)
	if err == nil {
		emitSettingsUpdated()
	}
	return err
}

func (s *SettingsService) RevertBackground() (string, error) {
	restored, err := s.store.RevertBackground()
	if err == nil {
		emitSettingsUpdated()
	}
	return restored, err
}

func (s *SettingsService) SetBackgroundOpacity(opacity int) error {
	err := s.store.SetBackgroundOpacity(opacity)
	if err == nil {
		emitSettingsUpdated()
	}
	return err
}

func (s *SettingsService) SetBackgroundScope(scope string) error {
	err := s.store.SetBackgroundScope(scope)
	if err == nil {
		emitSettingsUpdated()
	}
	return err
}

// SetModuleWallpaper stores (or clears, with an empty dataURL) an independent
// wallpaper override for one module window. Modules without an override keep
// following the launcher wallpaper.
func (s *SettingsService) SetModuleWallpaper(module string, dataURL string) error {
	err := s.store.SetModuleWallpaper(module, dataURL)
	if err == nil {
		emitSettingsUpdated()
	}
	return err
}

func (s *SettingsService) SetPanelOpacity(opacity int) error {
	return s.store.SetPanelOpacity(opacity)
}

func (s *SettingsService) Reset() (settings.Data, error) {
	if err := s.store.Reset(); err != nil {
		return settings.Data{}, err
	}
	saved, err := s.store.Get()
	if err == nil {
		sshx.SetDialTimeout(time.Duration(saved.ConnTimeoutSec) * time.Second)
		emitSettingsUpdated()
	}
	return saved, err
}

// GetConfigDir returns the OS path where targets.json, projects.json, and
// settings.json are stored.
func (s *SettingsService) GetConfigDir() string {
	return s.store.Dir()
}

// OpenConfigDir opens the app's configuration folder in the OS file explorer.
func (s *SettingsService) OpenConfigDir() error {
	return application.Get().Browser.OpenFile(s.store.Dir())
}

func isDialogCancelled(err error) bool {
	if err == nil {
		return false
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "cancel")
}

// PickDirectory opens a native OS directory selection dialog.
func (s *SettingsService) PickDirectory(title, defaultDir string) (string, error) {
	dlg := application.Get().Dialog.OpenFile().
		CanChooseDirectories(true).
		CanChooseFiles(false)
	if title != "" {
		dlg.SetTitle(title)
	}
	if defaultDir != "" {
		if info, err := os.Stat(defaultDir); err == nil && info.IsDir() {
			dlg.SetDirectory(defaultDir)
		}
	}
	path, err := dlg.PromptForSingleSelection()
	if isDialogCancelled(err) {
		return "", nil
	}
	return path, err
}

// PickFile opens a native OS file selection dialog.
func (s *SettingsService) PickFile(title, defaultDir string) (string, error) {
	dlg := application.Get().Dialog.OpenFile().
		CanChooseFiles(true).
		CanChooseDirectories(false).
		ShowHiddenFiles(true)
	if title != "" {
		dlg.SetTitle(title)
	}
	if defaultDir != "" {
		if info, err := os.Stat(defaultDir); err == nil && info.IsDir() {
			dlg.SetDirectory(defaultDir)
		}
	}
	path, err := dlg.PromptForSingleSelection()
	if isDialogCancelled(err) {
		return "", nil
	}
	return path, err
}

// SaveTextFile prompts for a save path via a native dialog and writes content.
func (s *SettingsService) SaveTextFile(title, defaultFilename, content string) (string, error) {
	dlg := application.Get().Dialog.SaveFile()
	if title != "" {
		dlg.SetMessage(title)
	}
	if defaultFilename != "" {
		dlg.SetFilename(defaultFilename)
	}
	if saved, err := s.store.Get(); err == nil && strings.TrimSpace(saved.LogExportDir) != "" {
		dir := strings.TrimSpace(saved.LogExportDir)
		if err := os.MkdirAll(dir, 0o755); err == nil {
			dlg.SetDirectory(dir)
		}
	}
	dlg.AddFilter("Log / Text", "*.log;*.txt")
	path, err := dlg.PromptForSingleSelection()
	if isDialogCancelled(err) || path == "" {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		return "", fmt.Errorf("写入日志文件失败: %w", err)
	}
	return path, nil
}

// OpenFolder ensures dir exists and opens it in the OS file explorer.
func (s *SettingsService) OpenFolder(dir string) error {
	target := strings.TrimSpace(dir)
	if target == "" {
		return fmt.Errorf("请先配置目录路径")
	}
	if err := os.MkdirAll(target, 0o755); err != nil {
		return fmt.Errorf("创建目录失败: %w", err)
	}
	return application.Get().Browser.OpenFile(target)
}

// MarkdownFileResult holds the path and UTF-8 content of an opened .md file.
type MarkdownFileResult struct {
	Path    string `json:"path"`
	Content string `json:"content"`
}

// OpenMarkdownFile prompts the user to select a local Markdown/text file and
// returns its path and contents.
func (s *SettingsService) OpenMarkdownFile(defaultDir string) (MarkdownFileResult, error) {
	dlg := application.Get().Dialog.OpenFile().
		SetTitle("打开 Markdown 文件").
		CanChooseFiles(true).
		CanChooseDirectories(false).
		AddFilter("Markdown / Text", "*.md;*.markdown;*.txt")
	if defaultDir != "" {
		if info, err := os.Stat(defaultDir); err == nil && info.IsDir() {
			dlg.SetDirectory(defaultDir)
		}
	}
	path, err := dlg.PromptForSingleSelection()
	if isDialogCancelled(err) || path == "" {
		return MarkdownFileResult{}, nil
	}
	if err != nil {
		return MarkdownFileResult{}, err
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return MarkdownFileResult{}, fmt.Errorf("读取 Markdown 文件失败: %w", err)
	}
	return MarkdownFileResult{Path: path, Content: string(data)}, nil
}

// ReadMarkdownFile silently reads a previously opened .md file from disk so
// the Markdown Studio can resume where the user left off.
func (s *SettingsService) ReadMarkdownFile(path string) (MarkdownFileResult, error) {
	p := strings.TrimSpace(path)
	if p == "" {
		return MarkdownFileResult{}, fmt.Errorf("文件路径为空")
	}
	data, err := os.ReadFile(p)
	if err != nil {
		return MarkdownFileResult{}, err
	}
	return MarkdownFileResult{Path: p, Content: string(data)}, nil
}

// MarkdownFileEntry describes one first-level directory or .md file inside a folder.
type MarkdownFileEntry struct {
	Name    string `json:"name"`
	RelPath string `json:"relPath"`
	Path    string `json:"path"`
	IsDir   bool   `json:"isDir"`
	ModTime int64  `json:"modTime"`
}

// MarkdownFolderResult lists first-level subdirectories and Markdown files found inside a folder.
type MarkdownFolderResult struct {
	Folder string              `json:"folder"`
	Files  []MarkdownFileEntry `json:"files"`
}

// OpenMarkdownFolder prompts for a local directory and returns its first-level
// subdirectories and Markdown files sorted by modification time (newest first).
func (s *SettingsService) OpenMarkdownFolder(defaultDir string) (MarkdownFolderResult, error) {
	dir, err := s.PickDirectory("选择 Markdown 文档文件夹", defaultDir)
	if err != nil || dir == "" {
		return MarkdownFolderResult{}, err
	}
	return s.ScanMarkdownFolder(dir)
}

// ScanMarkdownFolder scans only the first level of folder, returning subdirectories
// first and *.md / *.markdown files second, each group sorted by last modified time descending.
func (s *SettingsService) ScanMarkdownFolder(folder string) (MarkdownFolderResult, error) {
	root := strings.TrimSpace(folder)
	if root == "" {
		return MarkdownFolderResult{}, fmt.Errorf("文件夹路径为空")
	}
	// Normalize bare Windows drive letters like "D:" -> "D:\"
	if len(root) == 2 && root[1] == ':' {
		root += `\`
	}
	root = filepath.Clean(root)
	info, err := os.Stat(root)
	if err != nil || !info.IsDir() {
		return MarkdownFolderResult{}, fmt.Errorf("文件夹不存在: %s", root)
	}

	skipDirs := map[string]bool{
		".git": true, "node_modules": true, "target": true, "dist": true,
		"build": true, ".idea": true, ".vscode": true, "vendor": true,
		"venv": true, ".venv": true, "__pycache__": true, "bin": true,
		"obj": true, "out": true, "$recycle.bin": true,
		"system volume information": true,
	}

	entries, err := os.ReadDir(root)
	if err != nil {
		return MarkdownFolderResult{}, fmt.Errorf("读取文件夹失败: %w", err)
	}

	files := make([]MarkdownFileEntry, 0, len(entries))
	for _, e := range entries {
		name := e.Name()
		full := filepath.Join(root, name)
		if e.IsDir() {
			low := strings.ToLower(name)
			if skipDirs[low] || strings.HasPrefix(name, ".") || strings.HasPrefix(name, "$") {
				continue
			}
			var modMs int64
			if fi, err := e.Info(); err == nil {
				modMs = fi.ModTime().UnixMilli()
			}
			files = append(files, MarkdownFileEntry{
				Name:    name,
				RelPath: name,
				Path:    full,
				IsDir:   true,
				ModTime: modMs,
			})
			continue
		}
		ext := strings.ToLower(filepath.Ext(name))
		if ext == ".md" || ext == ".markdown" {
			var modMs int64
			if fi, err := e.Info(); err == nil {
				modMs = fi.ModTime().UnixMilli()
			}
			files = append(files, MarkdownFileEntry{
				Name:    name,
				RelPath: name,
				Path:    full,
				IsDir:   false,
				ModTime: modMs,
			})
		}
	}

	sort.Slice(files, func(i, j int) bool {
		if files[i].IsDir != files[j].IsDir {
			return files[i].IsDir
		}
		if files[i].ModTime != files[j].ModTime {
			return files[i].ModTime > files[j].ModTime
		}
		return strings.ToLower(files[i].Name) < strings.ToLower(files[j].Name)
	})

	return MarkdownFolderResult{Folder: root, Files: files}, nil
}

// MarkdownHistoryEntry stores one recently opened Markdown file and its exact
// reading/editing state (layout mode + immersive flag + scroll/cursor position)
// so the user can resume seamlessly across file switches and app restarts.
type MarkdownHistoryEntry struct {
	Path             string `json:"path"`
	Name             string `json:"name"`
	EditorScrollTop  int    `json:"editorScrollTop"`
	PreviewScrollTop int    `json:"previewScrollTop"`
	CursorPos        int    `json:"cursorPos"`
	LastLine         int    `json:"lastLine"`
	LayoutMode       string `json:"layoutMode,omitempty"`
	Immersive        bool   `json:"immersive,omitempty"`
	OpenedAt         int64  `json:"openedAt"`
}

const maxMarkdownHistoryEntries = 10

func normalizeMarkdownLayoutMode(mode string) string {
	switch strings.ToLower(strings.TrimSpace(mode)) {
	case "split", "edit", "read":
		return strings.ToLower(strings.TrimSpace(mode))
	default:
		return ""
	}
}

func (s *SettingsService) mdHistoryPath() string {
	return filepath.Join(s.store.Dir(), "md_history.json")
}

func (s *SettingsService) readMarkdownHistoryLocked() ([]MarkdownHistoryEntry, error) {
	data, err := os.ReadFile(s.mdHistoryPath())
	if os.IsNotExist(err) {
		return []MarkdownHistoryEntry{}, nil
	}
	if err != nil {
		return nil, err
	}
	var list []MarkdownHistoryEntry
	if err := json.Unmarshal(data, &list); err != nil {
		return []MarkdownHistoryEntry{}, nil
	}
	if len(list) > maxMarkdownHistoryEntries {
		list = list[:maxMarkdownHistoryEntries]
	}
	return list, nil
}

func (s *SettingsService) writeMarkdownHistoryLocked(list []MarkdownHistoryEntry) error {
	raw, err := json.MarshalIndent(list, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.mdHistoryPath() + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, s.mdHistoryPath())
}

// ListMarkdownHistory returns recently opened Markdown files (newest first).
func (s *SettingsService) ListMarkdownHistory() ([]MarkdownHistoryEntry, error) {
	s.mdHistoryMu.Lock()
	defer s.mdHistoryMu.Unlock()
	return s.readMarkdownHistoryLocked()
}

// SaveMarkdownHistory upserts one entry to the front of md_history.json (max 10 entries).
func (s *SettingsService) SaveMarkdownHistory(entry MarkdownHistoryEntry) ([]MarkdownHistoryEntry, error) {
	s.mdHistoryMu.Lock()
	defer s.mdHistoryMu.Unlock()

	p := strings.TrimSpace(entry.Path)
	if p == "" {
		return s.readMarkdownHistoryLocked()
	}
	if entry.Name == "" {
		entry.Name = filepath.Base(p)
	}
	if entry.OpenedAt <= 0 {
		entry.OpenedAt = time.Now().UnixMilli()
	}
	entry.LayoutMode = normalizeMarkdownLayoutMode(entry.LayoutMode)
	list, err := s.readMarkdownHistoryLocked()
	if err != nil {
		return nil, err
	}
	if entry.LayoutMode == "" {
		for _, item := range list {
			if strings.EqualFold(item.Path, p) {
				entry.LayoutMode = normalizeMarkdownLayoutMode(item.LayoutMode)
				break
			}
		}
	}
	next := make([]MarkdownHistoryEntry, 0, maxMarkdownHistoryEntries)
	next = append(next, entry)
	for _, item := range list {
		if !strings.EqualFold(item.Path, p) {
			next = append(next, item)
		}
		if len(next) >= maxMarkdownHistoryEntries {
			break
		}
	}
	if err := s.writeMarkdownHistoryLocked(next); err != nil {
		return nil, err
	}
	return next, nil
}

// RemoveMarkdownHistory removes one entry (or clears all if path == "").
func (s *SettingsService) RemoveMarkdownHistory(path string) ([]MarkdownHistoryEntry, error) {
	s.mdHistoryMu.Lock()
	defer s.mdHistoryMu.Unlock()

	p := strings.TrimSpace(path)
	if p == "" {
		_ = os.Remove(s.mdHistoryPath())
		return []MarkdownHistoryEntry{}, nil
	}
	list, err := s.readMarkdownHistoryLocked()
	if err != nil {
		return nil, err
	}
	next := make([]MarkdownHistoryEntry, 0, len(list))
	for _, item := range list {
		if !strings.EqualFold(item.Path, p) {
			next = append(next, item)
		}
	}
	if err := s.writeMarkdownHistoryLocked(next); err != nil {
		return nil, err
	}
	return next, nil
}

// SaveMarkdownFile writes content to existingPath directly if provided;
// otherwise opens a native Save File dialog for *.md and returns the saved path.
func (s *SettingsService) SaveMarkdownFile(existingPath, defaultFilename, content string) (string, error) {
	path := strings.TrimSpace(existingPath)
	if path == "" {
		dlg := application.Get().Dialog.SaveFile().
			SetMessage("保存 Markdown 文件").
			AddFilter("Markdown", "*.md").
			AddFilter("Text", "*.txt")
		if defaultFilename != "" {
			dlg.SetFilename(defaultFilename)
		} else {
			dlg.SetFilename("notes.md")
		}
		picked, err := dlg.PromptForSingleSelection()
		if isDialogCancelled(err) || picked == "" {
			return "", nil
		}
		if err != nil {
			return "", err
		}
		path = picked
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		return "", fmt.Errorf("保存 Markdown 文件失败: %w", err)
	}
	return path, nil
}

// DeleteMarkdownFile permanently removes a local Markdown file (regular file only)
// and cleans up its entry from the Markdown reading history.
func (s *SettingsService) DeleteMarkdownFile(filePath string) error {
	clean := filepath.Clean(strings.TrimSpace(filePath))
	if clean == "" || clean == "." {
		return fmt.Errorf("文件路径不能为空")
	}
	info, err := os.Stat(clean)
	if err != nil {
		return fmt.Errorf("找不到文件: %w", err)
	}
	if info.IsDir() {
		return fmt.Errorf("不能直接删除文件夹，仅支持删除单个文件")
	}
	if err := os.Remove(clean); err != nil {
		return fmt.Errorf("删除文件失败: %w", err)
	}
	_, _ = s.RemoveMarkdownHistory(clean)
	return nil
}

// RenameMarkdownFile renames a local Markdown file within the same directory
// and returns the resulting full path.
func (s *SettingsService) RenameMarkdownFile(oldPath, newName string) (string, error) {
	cleanOld := filepath.Clean(strings.TrimSpace(oldPath))
	trimmed := strings.TrimSpace(newName)
	if cleanOld == "" || trimmed == "" {
		return "", fmt.Errorf("原路径与新文件名不能为空")
	}
	if strings.ContainsAny(trimmed, `/\:*?"<>|`) || trimmed == "." || trimmed == ".." {
		return "", fmt.Errorf("文件名不能包含路径分隔符或非法字符")
	}
	info, err := os.Stat(cleanOld)
	if err != nil {
		return "", fmt.Errorf("找不到原文件: %w", err)
	}
	if info.IsDir() {
		return "", fmt.Errorf("仅支持重命名单个文件")
	}
	newPath := filepath.Join(filepath.Dir(cleanOld), trimmed)
	if strings.EqualFold(cleanOld, newPath) && cleanOld == newPath {
		return cleanOld, nil
	}
	if !strings.EqualFold(cleanOld, newPath) {
		if _, err := os.Stat(newPath); err == nil {
			return "", fmt.Errorf("目标文件名已存在: %s", trimmed)
		}
	}
	if err := os.Rename(cleanOld, newPath); err != nil {
		return "", fmt.Errorf("重命名失败: %w", err)
	}
	// Preserve per-file history state (layout mode, scroll position) under the new path.
	s.mdHistoryMu.Lock()
	if list, err := s.readMarkdownHistoryLocked(); err == nil && len(list) > 0 {
		changed := false
		for i := range list {
			if strings.EqualFold(list[i].Path, cleanOld) {
				list[i].Path = newPath
				list[i].Name = filepath.Base(newPath)
				changed = true
			}
		}
		if changed {
			_ = s.writeMarkdownHistoryLocked(list)
		}
	}
	s.mdHistoryMu.Unlock()
	return newPath, nil
}

// RevealInExplorer opens the OS file manager with the target file selected.
func (s *SettingsService) RevealInExplorer(filePath string) error {
	clean := filepath.Clean(strings.TrimSpace(filePath))
	if clean == "" || clean == "." {
		return fmt.Errorf("文件路径不能为空")
	}
	absPath, err := filepath.Abs(clean)
	if err != nil {
		absPath = clean
	}
	if _, err := os.Stat(absPath); err != nil {
		return fmt.Errorf("找不到文件（可能已被移动或删除）: %s", absPath)
	}
	return revealInExplorerOS(absPath)
}

// OpenExternalURL opens an http/https URL in the user's default system browser.
func (s *SettingsService) OpenExternalURL(rawURL string) error {
	rawURL = strings.TrimSpace(rawURL)
	u, err := url.Parse(rawURL)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") {
		return fmt.Errorf("仅支持打开 http/https 链接: %s", rawURL)
	}
	return application.Get().Browser.OpenURL(rawURL)
}

// FetchRandomWallpaper fetches a random candidate wallpaper from the chosen
// source (cn_acg, wallhaven, local_dir, or custom) without overwriting the
// user's saved wallpaper until they confirm in the preview dialog.
func (s *SettingsService) FetchRandomWallpaper(source, localDir, customURL, lastRef string) (wallpaper.FetchResult, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if strings.TrimSpace(localDir) == "" {
		localDir = s.store.DefaultWallpaperDir()
	}
	return wallpaper.Fetch(ctx, source, localDir, customURL, lastRef)
}

// OpenWallpaperDir ensures the local wallpaper library directory exists and
// opens it in the OS file explorer so the user can directly manage saved images.
func (s *SettingsService) OpenWallpaperDir(dir string) error {
	target := strings.TrimSpace(dir)
	if target == "" {
		target = s.store.DefaultWallpaperDir()
	}
	if err := os.MkdirAll(target, 0o755); err != nil {
		return fmt.Errorf("创建壁纸目录失败: %w", err)
	}
	return application.Get().Browser.OpenFile(target)
}

// WallpaperSaveResult reports what happened when saving a previewed wallpaper
// into the local library, including content-dedup and format-conversion info.
type WallpaperSaveResult struct {
	Path       string `json:"path"`
	FileName   string `json:"fileName"`
	Duplicated bool   `json:"duplicated"`
	Converted  bool   `json:"converted"`
}

// SaveWallpaperToLibrary decodes a previewed data URL, converts webp sources
// into gallery-friendly formats and writes it into the user's local wallpaper
// library so it can later be rotated via the "local_dir" wallpaper source.
// Identical content is detected via size-prefiltered byte comparison, so
// re-saving the same picture never creates a second file.
func (s *SettingsService) SaveWallpaperToLibrary(dataURL, title, dir string) (WallpaperSaveResult, error) {
	target := strings.TrimSpace(dir)
	if target == "" {
		target = s.store.DefaultWallpaperDir()
	}
	if err := os.MkdirAll(target, 0o755); err != nil {
		return WallpaperSaveResult{}, fmt.Errorf("创建壁纸目录失败: %w", err)
	}

	comma := strings.Index(dataURL, ",")
	if comma < 0 || !strings.HasPrefix(dataURL, "data:") {
		return WallpaperSaveResult{}, fmt.Errorf("无效的图片数据格式")
	}
	raw, err := base64.StdEncoding.DecodeString(dataURL[comma+1:])
	if err != nil {
		return WallpaperSaveResult{}, fmt.Errorf("解码图片数据失败: %w", err)
	}
	if len(raw) == 0 {
		return WallpaperSaveResult{}, fmt.Errorf("图片数据为空")
	}

	out, ext, converted, err := wallpaper.NormalizeForLibrary(raw)
	if err != nil {
		return WallpaperSaveResult{}, fmt.Errorf("处理图片数据失败: %w", err)
	}

	if dupPath, dup, dupErr := wallpaper.FindDuplicate(target, out); dupErr == nil && dup {
		return WallpaperSaveResult{
			Path:       dupPath,
			FileName:   filepath.Base(dupPath),
			Duplicated: true,
			Converted:  converted,
		}, nil
	}

	base := sanitizeWallpaperName(title)
	if base == "" {
		base = "anime-" + time.Now().Format("20060102-150405")
	}
	sum := sha256.Sum256(out)
	name := fmt.Sprintf("%s-%s%s", base, hex.EncodeToString(sum[:])[:10], ext)
	outPath := filepath.Join(target, name)
	// Name collisions (same title, different content whose hash prefixes
	// collide) are resolved with a counter suffix instead of overwriting.
	for i := 2; i < 1000; i++ {
		if _, statErr := os.Stat(outPath); statErr != nil {
			break
		}
		outPath = filepath.Join(target, fmt.Sprintf("%s-%s-%d%s", base, hex.EncodeToString(sum[:])[:10], i, ext))
	}
	if err := os.WriteFile(outPath, out, 0o644); err != nil {
		return WallpaperSaveResult{}, fmt.Errorf("保存壁纸失败: %w", err)
	}
	return WallpaperSaveResult{Path: outPath, FileName: filepath.Base(outPath), Converted: converted}, nil
}

func sanitizeWallpaperName(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if strings.HasPrefix(s, "http://") || strings.HasPrefix(s, "https://") {
		if u, err := url.Parse(s); err == nil {
			s = filepath.Base(u.Path)
		}
	}
	s = strings.TrimSuffix(s, filepath.Ext(s))
	var b strings.Builder
	for _, r := range s {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9', r == '-', r == '_':
			b.WriteRune(r)
		case r == '#' || r == ' ':
			b.WriteRune('-')
		}
	}
	res := strings.Trim(b.String(), "-_")
	if len(res) > 42 {
		res = res[:42]
	}
	return res
}

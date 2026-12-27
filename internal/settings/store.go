// Package settings persists UI and operational preferences as JSON under the
// OS user config directory, alongside targets.json and projects.json.
package settings

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"omnibench/internal/appdata"
)

type Store struct {
	mu   sync.Mutex
	dir  string
	path string
	data Data
}

// TranslateGlossaryEntry pins one source term to a fixed translation.
type TranslateGlossaryEntry struct {
	Term        string `json:"term"`
	Translation string `json:"translation"`
}

type Data struct {
	// Language: "system" | "zh" | "en".
	Language string `json:"language,omitempty"`
	// Theme: "system" | "dark" | "light".
	Theme string `json:"theme,omitempty"`
	// UiDensity: "standard" | "compact".
	UiDensity string `json:"uiDensity,omitempty"`
	// DockPosition: "bottom" | "right".
	DockPosition string `json:"dockPosition,omitempty"`
	// LauncherCloseAction: "ask" (default) | "tray" | "quit".
	LauncherCloseAction string `json:"launcherCloseAction,omitempty"`

	// PollIntervalSec: 0 (manual only), 3, 5 (default when unset/negative), 10, 30.
	// PollDisabled distinguishes intentional "0 (off)" from unset JSON zero value.
	PollIntervalSec int  `json:"pollIntervalSec,omitempty"`
	PollDisabled    bool `json:"pollDisabled,omitempty"`
	// ConnTimeoutSec: SSH/remote dial timeout in seconds (3, 5, 8, 15). Default 5.
	ConnTimeoutSec int `json:"connTimeoutSec,omitempty"`
	// DisableAutoStats turns off automatic `docker stats` polling when true.
	DisableAutoStats bool `json:"disableAutoStats,omitempty"`

	// Terminal & Log defaults
	TermFontSize   int    `json:"termFontSize,omitempty"`   // 11..18, default 13
	DefaultLogTail string `json:"defaultLogTail,omitempty"` // "100" | "500" | "2000" | "all"
	DefaultShell   string `json:"defaultShell,omitempty"`   // "auto" | "/bin/bash" | "/bin/sh"

	// PinnedTargets holds favorite target IDs shown as quick-switch pills in the header.
	PinnedTargets []string `json:"pinnedTargets,omitempty"`

	// Wallpaper & Smart Crystal / Glass Adaptation
	BackgroundImage         string `json:"backgroundImage,omitempty"`
	PreviousBackgroundImage string `json:"previousBackgroundImage,omitempty"`
	// ModuleWallpapers stores per-module wallpaper overrides (module id →
	// image data URL). Modules without an entry follow BackgroundImage —
	// the launcher wallpaper. Launcher itself never has an override.
	ModuleWallpapers     map[string]string `json:"moduleWallpapers,omitempty"`
	BackgroundOpacity    int               `json:"backgroundOpacity,omitempty"`    // 5..100, default 85
	BackgroundBlur       int               `json:"backgroundBlur,omitempty"`       // 0..24 px, default 0
	BackgroundFit        string            `json:"backgroundFit,omitempty"`        // "cover" | "contain-blur" | "auto"
	BackgroundPosX       int               `json:"backgroundPosX,omitempty"`       // 1..100 horizontal focal %, default 50
	BackgroundPosY       int               `json:"backgroundPosY,omitempty"`       // 1..100 vertical focal %, default 32
	BackgroundZoom       int               `json:"backgroundZoom,omitempty"`       // 100..180 zoom %, default 100
	BackgroundScope      string            `json:"backgroundScope,omitempty"`      // "full" | "right"
	PanelOpacity         int               `json:"panelOpacity,omitempty"`         // legacy field kept for compat
	PanelTransparency    int               `json:"panelTransparency,omitempty"`    // 5..96 (higher = MORE see-through!), default 78
	PanelBlur            int               `json:"panelBlur,omitempty"`            // 0..16 px (0 = crystal clear, >0 = frosted glass)
	DisableSmartContrast bool              `json:"disableSmartContrast,omitempty"` // auto luminance/contrast assist

	// Random Wallpaper Discovery Source
	WallpaperSource    string `json:"wallpaperSource,omitempty"`    // "cn_acg" | "wallhaven" | "local_dir" | "custom"
	WallpaperLocalDir  string `json:"wallpaperLocalDir,omitempty"`  // local folder for random rotation
	WallpaperCustomURL string `json:"wallpaperCustomUrl,omitempty"` // custom random image API URL

	// Centralized Path Settings ("路径设置" TAB)
	StorageRootDir    string `json:"storageRootDir,omitempty"`    // optional unified root e.g. D:\omnibench-data
	MavenRepoDir      string `json:"mavenRepoDir,omitempty"`      // -Dmaven.repo.local=<dir>
	MavenSettingsFile string `json:"mavenSettingsFile,omitempty"` // -s <settings.xml>
	NodeRootDir       string `json:"nodeRootDir,omitempty"`       // auto-creates cache/ & global/
	PythonRootDir     string `json:"pythonRootDir,omitempty"`     // auto-creates cache/ & packages/
	LogExportDir      string `json:"logExportDir,omitempty"`      // default folder when exporting logs

	// Global AI Configuration (shared by Translator and future AI-powered tools)
	AIProtocol            string                   `json:"aiProtocol,omitempty"`            // "openai" | "responses" | "anthropic"
	AIBaseURL             string                   `json:"aiBaseUrl,omitempty"`             // Base URL e.g. https://api.openai.com/v1
	AIAPIKey              string                   `json:"aiApiKey,omitempty"`              // API Key
	AIModel               string                   `json:"aiModel,omitempty"`               // Global default model e.g. gpt-4o-mini / glm-4-flash / auto/glm-5.4
	TranslateAIModel      string                   `json:"translateAiModel,omitempty"`      // Optional per-tool override for Translator
	TranslateSystemPrompt string                   `json:"translateSystemPrompt,omitempty"` // Custom translator context / system prompt
	TranslateAIEnabled    bool                     `json:"translateAiEnabled,omitempty"`    // Remember whether AI toggle is ON in Translator
	TranslateGlossary     []TranslateGlossaryEntry `json:"translateGlossary,omitempty"`     // Terminology table applied to AI translations
}

func defaultData() Data {
	return Data{
		Language:              "system",
		Theme:                 "system",
		UiDensity:             "standard",
		DockPosition:          "bottom",
		LauncherCloseAction:   "ask",
		PollIntervalSec:       5,
		ConnTimeoutSec:        5,
		TermFontSize:          13,
		DefaultLogTail:        "500",
		DefaultShell:          "auto",
		BackgroundFit:         "cover",
		BackgroundPosX:        50,
		BackgroundPosY:        32,
		BackgroundZoom:        100,
		BackgroundScope:       "full",
		PanelTransparency:     78,
		PanelBlur:             0,
		WallpaperSource:       "cn_acg",
		AIProtocol:            "openai",
		AIBaseURL:             "https://api.openai.com/v1",
		AIModel:               "gpt-4o-mini",
		TranslateSystemPrompt: "你是一位资深软件工程师兼专业技术翻译。请将用户输入精准翻译为目标语言：保留代码标识符、变量名、命令行、API 路径与常见技术专有名词不乱翻，保持原有段落与格式，只输出译文本身，不要添加额外解释。",
	}
}

func normalize(d *Data) {
	if d.Language == "" {
		d.Language = "system"
	}
	if d.Theme == "" {
		d.Theme = "system"
	}
	if d.UiDensity != "compact" {
		d.UiDensity = "standard"
	}
	if d.DockPosition != "right" {
		d.DockPosition = "bottom"
	}
	switch d.LauncherCloseAction {
	case "ask", "tray", "quit":
	default:
		d.LauncherCloseAction = "ask"
	}
	if d.PollIntervalSec <= 0 {
		d.PollIntervalSec = 5
	}
	if d.ConnTimeoutSec <= 0 {
		d.ConnTimeoutSec = 5
	}
	if d.TermFontSize < 11 || d.TermFontSize > 20 {
		d.TermFontSize = 13
	}
	if d.DefaultLogTail == "" {
		d.DefaultLogTail = "500"
	}
	if d.DefaultShell == "" {
		d.DefaultShell = "auto"
	}
	if d.BackgroundFit == "" {
		d.BackgroundFit = "cover"
	}
	if d.BackgroundPosX <= 0 || d.BackgroundPosX > 100 {
		d.BackgroundPosX = 50
	}
	if d.BackgroundPosY <= 0 || d.BackgroundPosY > 100 {
		d.BackgroundPosY = 32
	}
	if d.BackgroundZoom < 100 || d.BackgroundZoom > 180 {
		d.BackgroundZoom = 100
	}
	if d.BackgroundScope == "" {
		d.BackgroundScope = "full"
	}
	if d.PanelTransparency <= 0 || d.PanelTransparency > 96 {
		d.PanelTransparency = 78
	}
	if d.PanelBlur < 0 || d.PanelBlur > 16 {
		d.PanelBlur = 0
	}
	switch d.WallpaperSource {
	case "cn_acg", "wallhaven", "local_dir", "custom":
	default:
		d.WallpaperSource = "cn_acg"
	}
	switch d.AIProtocol {
	case "openai", "responses", "anthropic":
	default:
		d.AIProtocol = "openai"
	}
	if d.TranslateSystemPrompt == "" {
		d.TranslateSystemPrompt = "你是一位资深软件工程师兼专业技术翻译。请将用户输入精准翻译为目标语言：保留代码标识符、变量名、命令行、API 路径与常见技术专有名词不乱翻，保持原有段落与格式，只输出译文本身，不要添加额外解释。"
	}
	// Per-module wallpaper overrides: drop unknown modules and empty values so
	// cleared entries disappear instead of shadowing the launcher wallpaper.
	if d.ModuleWallpapers != nil {
		cleaned := make(map[string]string, len(d.ModuleWallpapers))
		for mod, url := range d.ModuleWallpapers {
			if ValidWallpaperModules[mod] && url != "" {
				cleaned[mod] = url
			}
		}
		if len(cleaned) == 0 {
			cleaned = nil
		}
		d.ModuleWallpapers = cleaned
	}
}

// ValidWallpaperModules lists the module ids that may hold an independent
// wallpaper. The launcher is included for symmetry; its image IS the
// launcher wallpaper, so overrides for it are never stored.
var ValidWallpaperModules = map[string]bool{
	"launcher":   true,
	"deploy":     true,
	"markdown":   true,
	"translator": true,
	"git":        true,
	"toolbox":    true,
}

// SetModuleWallpaper stores (or, with an empty dataURL, clears) an
// independent wallpaper override for one module window.
func (s *Store) SetModuleWallpaper(module, dataURL string) error {
	if !ValidWallpaperModules[module] {
		return fmt.Errorf("未知的工具模块: %s", module)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.load(); err != nil {
		return err
	}
	if dataURL == "" {
		if s.data.ModuleWallpapers != nil {
			delete(s.data.ModuleWallpapers, module)
			if len(s.data.ModuleWallpapers) == 0 {
				s.data.ModuleWallpapers = nil
			}
		}
		return s.persist()
	}
	if s.data.ModuleWallpapers == nil {
		s.data.ModuleWallpapers = make(map[string]string, 2)
	}
	s.data.ModuleWallpapers[module] = dataURL
	return s.persist()
}

func NewStore() (*Store, error) {
	appDir, err := appdata.ResolveDir()
	if err != nil {
		return nil, err
	}
	return &Store{
		dir:  appDir,
		path: filepath.Join(appDir, "settings.json"),
		data: defaultData(),
	}, nil
}

// Relocate switches this store to a new data directory at runtime.
func (s *Store) Relocate(newDir string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.dir = newDir
	s.path = filepath.Join(newDir, "settings.json")
}

func (s *Store) Dir() string {
	return s.dir
}

func (s *Store) DefaultWallpaperDir() string {
	return filepath.Join(s.dir, "wallpapers")
}

func (s *Store) load() error {
	data, err := os.ReadFile(s.path)
	if os.IsNotExist(err) {
		s.data = defaultData()
		s.data.WallpaperLocalDir = s.DefaultWallpaperDir()
		return nil
	}
	if err != nil {
		return err
	}
	s.data = defaultData()
	if err := json.Unmarshal(data, &s.data); err != nil {
		return fmt.Errorf("读取 settings.json 失败: %w", err)
	}
	normalize(&s.data)
	if s.data.WallpaperLocalDir == "" {
		s.data.WallpaperLocalDir = s.DefaultWallpaperDir()
	}
	return nil
}

func (s *Store) persist() error {
	data, err := json.MarshalIndent(s.data, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, s.path)
}

func (s *Store) Get() (Data, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.load(); err != nil {
		return Data{}, err
	}
	return s.data, nil
}

// SaveAll replaces the persisted settings data (preserving BackgroundImage when
// keepExistingBg is true so lightweight option updates don't have to resend the
// image data URL over IPC).
func (s *Store) SaveAll(next Data, keepExistingBg bool) (Data, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.load(); err != nil {
		return Data{}, err
	}
	if keepExistingBg {
		next.BackgroundImage = s.data.BackgroundImage
		next.PreviousBackgroundImage = s.data.PreviousBackgroundImage
	}
	// Per-module wallpaper overrides survive every lightweight save path; a
	// payload may only replace them by carrying an explicit non-nil map.
	if next.ModuleWallpapers == nil {
		next.ModuleWallpapers = s.data.ModuleWallpapers
	}
	normalize(&next)
	if next.WallpaperLocalDir == "" {
		next.WallpaperLocalDir = s.DefaultWallpaperDir()
	}
	s.data = next
	if err := s.persist(); err != nil {
		return Data{}, err
	}
	return s.data, nil
}

// SetTranslateGlossary replaces the translator terminology table. Entries are
// trimmed, rows with an empty term or translation are dropped, and duplicate
// terms (case-insensitive) keep only their first occurrence.
func (s *Store) SetTranslateGlossary(entries []TranslateGlossaryEntry) ([]TranslateGlossaryEntry, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.load(); err != nil {
		return nil, err
	}

	normalized := make([]TranslateGlossaryEntry, 0, len(entries))
	seen := make(map[string]bool, len(entries))
	for _, e := range entries {
		term := strings.TrimSpace(e.Term)
		tr := strings.TrimSpace(e.Translation)
		if term == "" || tr == "" {
			continue
		}
		key := strings.ToLower(term)
		if seen[key] {
			continue
		}
		seen[key] = true
		normalized = append(normalized, TranslateGlossaryEntry{Term: term, Translation: tr})
	}

	s.data.TranslateGlossary = normalized
	if err := s.persist(); err != nil {
		return nil, err
	}
	return normalized, nil
}

func (s *Store) SetLanguage(lang string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.load(); err != nil {
		return err
	}
	s.data.Language = lang
	return s.persist()
}

func (s *Store) SetTheme(theme string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.load(); err != nil {
		return err
	}
	switch theme {
	case "light", "dark", "system":
		s.data.Theme = theme
	default:
		s.data.Theme = "system"
	}
	return s.persist()
}

func (s *Store) SetDockPosition(pos string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.load(); err != nil {
		return err
	}
	if pos != "right" {
		pos = "bottom"
	}
	s.data.DockPosition = pos
	return s.persist()
}

func (s *Store) SetBackground(dataURL string, opacity int) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.load(); err != nil {
		return err
	}
	if s.data.BackgroundImage != "" && s.data.BackgroundImage != dataURL {
		s.data.PreviousBackgroundImage = s.data.BackgroundImage
	}
	s.data.BackgroundImage = dataURL
	if opacity > 0 {
		s.data.BackgroundOpacity = opacity
	}
	return s.persist()
}

// RevertBackground swaps BackgroundImage with PreviousBackgroundImage so the
// user can always undo a confirmed wallpaper replacement (even after restart).
func (s *Store) RevertBackground() (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.load(); err != nil {
		return "", err
	}
	if s.data.PreviousBackgroundImage == "" {
		return "", fmt.Errorf("没有可撤回的上一张壁纸")
	}
	s.data.BackgroundImage, s.data.PreviousBackgroundImage = s.data.PreviousBackgroundImage, s.data.BackgroundImage
	if err := s.persist(); err != nil {
		return "", err
	}
	return s.data.BackgroundImage, nil
}

func (s *Store) SetBackgroundOpacity(opacity int) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.load(); err != nil {
		return err
	}
	s.data.BackgroundOpacity = opacity
	return s.persist()
}

func (s *Store) SetPanelOpacity(opacity int) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.load(); err != nil {
		return err
	}
	s.data.PanelOpacity = opacity
	return s.persist()
}

func (s *Store) SetBackgroundScope(scope string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.load(); err != nil {
		return err
	}
	s.data.BackgroundScope = scope
	return s.persist()
}

func (s *Store) Reset() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.data = defaultData()
	return s.persist()
}

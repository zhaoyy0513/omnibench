package services

import (
	"fmt"
	"sync"

	"omnibench/internal/settings"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

const EventLauncherCloseRequested = "window:launcher-close-requested"
const EventLauncherRestored = "window:launcher-restored"

func init() {
	application.RegisterEvent[struct{}](EventLauncherCloseRequested)
	application.RegisterEvent[string](EventLauncherRestored)
}

// WindowService manages independent top-level OS windows for each OmniBench
// module (Deploy, Markdown, Translator) plus the Windows System Tray so the
// launcher hub can stay out of the taskbar while tool windows remain open.
type WindowService struct {
	mu       sync.Mutex
	settings *settings.Store
	windows  map[string]*application.WebviewWindow
	quitting bool
}

func NewWindowService(store *settings.Store) *WindowService {
	return &WindowService{
		settings: store,
		windows:  map[string]*application.WebviewWindow{},
	}
}

func (w *WindowService) RegisterMain(win *application.WebviewWindow) {
	w.mu.Lock()
	w.windows["launcher"] = win
	w.mu.Unlock()

	win.RegisterHook(events.Common.WindowClosing, func(e *application.WindowEvent) {
		w.mu.Lock()
		isQuitting := w.quitting
		w.mu.Unlock()
		if isQuitting {
			return
		}

		action := "ask"
		if w.settings != nil {
			if cfg, err := w.settings.Get(); err == nil && cfg.LauncherCloseAction != "" {
				action = cfg.LauncherCloseAction
			}
		}

		switch action {
		case "tray":
			e.Cancel()
			win.Hide()
		case "quit":
			w.mu.Lock()
			w.quitting = true
			w.mu.Unlock()
			if app := application.Get(); app != nil {
				app.Quit()
			}
		default: // "ask"
			e.Cancel()
			win.Show()
			win.UnMinimise()
			win.Focus()
			if app := application.Get(); app != nil {
				app.Event.Emit(EventLauncherCloseRequested, struct{}{})
			}
		}
	})
}

type toolWindowSpec struct {
	title  string
	width  int
	height int
	url    string
}

var toolSpecs = map[string]toolWindowSpec{
	"deploy": {
		title:  "OmniBench · Deploy",
		width:  1280,
		height: 800,
		url:    "/?tool=deploy",
	},
	"markdown": {
		title:  "OmniBench · Markdown",
		width:  1200,
		height: 780,
		url:    "/?tool=markdown",
	},
	"translator": {
		title:  "OmniBench · 翻译器",
		width:  980,
		height: 680,
		url:    "/?tool=translator",
	},
	"git": {
		title:  "OmniBench · Git 仓库总控台",
		width:  1320,
		height: 820,
		url:    "/?tool=git",
	},
	"toolbox": {
		title:  "OmniBench · 开发者小工具箱",
		width:  1080,
		height: 780,
		url:    "/?tool=toolbox",
	},
}

// OpenTool opens an independent OS window for tool ("deploy" | "markdown" |
// "translator" | "git" | "toolbox"), or unminimizes and focuses it if already open.
func (w *WindowService) OpenTool(tool string) error {
	spec, ok := toolSpecs[tool]
	if !ok {
		return fmt.Errorf("未知工具模块: %s", tool)
	}

	w.mu.Lock()
	if existing, exists := w.windows[tool]; exists && existing != nil {
		w.mu.Unlock()
		existing.Show()
		existing.UnMinimise()
		existing.Focus()
		return nil
	}
	w.mu.Unlock()

	app := application.Get()
	win := app.Window.NewWithOptions(application.WebviewWindowOptions{
		Name:             "omnibench-" + tool,
		Title:            spec.title,
		Width:            spec.width,
		Height:           spec.height,
		BackgroundColour: application.NewRGB(WindowBackgroundRGB(w.settings)),
		URL:              spec.url,
	})

	win.RegisterHook(events.Common.WindowClosing, func(e *application.WindowEvent) {
		w.mu.Lock()
		if cur, ok := w.windows[tool]; ok && cur == win {
			delete(w.windows, tool)
		}
		w.mu.Unlock()
	})

	w.mu.Lock()
	w.windows[tool] = win
	w.mu.Unlock()
	return nil
}

// FocusLauncher brings the main OmniBench hub window back from the system tray.
func (w *WindowService) FocusLauncher() {
	w.RestoreLauncherFromTray("focus")
}

// RestoreLauncherFromTray shows, unminimizes, and focuses the launcher window,
// emitting EventLauncherRestored so the UI plays its bottom-right tray-rise animation.
func (w *WindowService) RestoreLauncherFromTray(reason string) {
	w.mu.Lock()
	win := w.windows["launcher"]
	w.mu.Unlock()
	if win != nil {
		win.Show()
		win.UnMinimise()
		win.Focus()
	}
	if app := application.Get(); app != nil {
		app.Event.Emit(EventLauncherRestored, reason)
	}
}

// OpenToolMaximized opens (or focuses) the requested window ("launcher" | "deploy" |
// "markdown" | "translator") and maximizes it so interactive onboarding tours have
// full, spacious screen real estate.
func (w *WindowService) OpenToolMaximized(tool string) error {
	if tool == "launcher" {
		w.mu.Lock()
		win := w.windows["launcher"]
		w.mu.Unlock()
		if win != nil {
			win.Show()
			win.UnMinimise()
			win.Maximise()
			win.Focus()
		}
		return nil
	}

	if err := w.OpenTool(tool); err != nil {
		return err
	}
	w.mu.Lock()
	win := w.windows[tool]
	w.mu.Unlock()
	if win != nil {
		win.Show()
		win.UnMinimise()
		win.Maximise()
		win.Focus()
	}
	return nil
}

// HideLauncherToTray hides the main launcher window from the taskbar while
// keeping open tool windows and the system tray icon active.
func (w *WindowService) HideLauncherToTray(remember bool) error {
	if remember && w.settings != nil {
		if cfg, err := w.settings.Get(); err == nil {
			cfg.LauncherCloseAction = "tray"
			_, _ = w.settings.SaveAll(cfg, true)
			emitSettingsUpdated()
		}
	}
	w.mu.Lock()
	win := w.windows["launcher"]
	w.mu.Unlock()
	if win != nil {
		win.Hide()
	}
	return nil
}

// QuitApp exits OmniBench completely, closing all open windows.
func (w *WindowService) QuitApp(remember bool) {
	if remember && w.settings != nil {
		if cfg, err := w.settings.Get(); err == nil {
			cfg.LauncherCloseAction = "quit"
			_, _ = w.settings.SaveAll(cfg, true)
		}
	}
	w.mu.Lock()
	w.quitting = true
	w.mu.Unlock()
	if app := application.Get(); app != nil {
		app.Quit()
	}
}

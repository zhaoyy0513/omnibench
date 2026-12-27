package settings

import (
	"path/filepath"
	"testing"
)

func newModuleWallpaperTestStore(t *testing.T) *Store {
	t.Helper()
	dir := t.TempDir()
	return &Store{dir: dir, path: filepath.Join(dir, "settings.json")}
}

func TestSetModuleWallpaperOverrideAndClear(t *testing.T) {
	s := newModuleWallpaperTestStore(t)

	// Setting an override for a module keeps the launcher wallpaper untouched.
	if err := s.SetBackground("data:image/webp;base64,LAUNCHER", 90); err != nil {
		t.Fatalf("SetBackground: %v", err)
	}
	if err := s.SetModuleWallpaper("deploy", "data:image/webp;base64,DEPLOY"); err != nil {
		t.Fatalf("SetModuleWallpaper: %v", err)
	}
	data, err := s.Get()
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	if data.ModuleWallpapers["deploy"] != "data:image/webp;base64,DEPLOY" {
		t.Fatalf("deploy override not stored, got %q", data.ModuleWallpapers["deploy"])
	}
	if data.BackgroundImage != "data:image/webp;base64,LAUNCHER" {
		t.Fatalf("launcher wallpaper must stay independent, got %q", data.BackgroundImage)
	}

	// Per-module revert swaps with the module's previous override, not the launcher's.
	if err := s.SetModuleWallpaper("deploy", "data:image/webp;base64,DEPLOY2"); err != nil {
		t.Fatalf("SetModuleWallpaper #2: %v", err)
	}

	// Clearing the override removes the key so the module follows the launcher again.
	if err := s.SetModuleWallpaper("deploy", ""); err != nil {
		t.Fatalf("clear override: %v", err)
	}
	data, _ = s.Get()
	if _, exists := data.ModuleWallpapers["deploy"]; exists {
		t.Fatalf("cleared override should be deleted, got %q", data.ModuleWallpapers["deploy"])
	}
}

func TestSetModuleWallpaperRejectsUnknownModule(t *testing.T) {
	s := newModuleWallpaperTestStore(t)
	if err := s.SetModuleWallpaper("bogus-module", "data:image/webp;base64,X"); err == nil {
		t.Fatalf("unknown module must be rejected")
	}
	if err := s.SetModuleWallpaper("", "data:image/webp;base64,X"); err == nil {
		t.Fatalf("empty module must be rejected")
	}
	for _, mod := range []string{"launcher", "deploy", "markdown", "translator", "git", "toolbox"} {
		if err := s.SetModuleWallpaper(mod, ""); err != nil {
			t.Fatalf("known module %q clear should succeed: %v", mod, err)
		}
	}
}

func TestSaveAllPreservesModuleWallpapers(t *testing.T) {
	s := newModuleWallpaperTestStore(t)
	if err := s.SetModuleWallpaper("translator", "data:image/webp;base64,TR"); err != nil {
		t.Fatalf("SetModuleWallpaper: %v", err)
	}

	// Lightweight option updates (payload without wallpaper fields) must not
	// wipe per-module overrides.
	next := Data{Language: "en"}
	if _, err := s.SaveAll(next, true); err != nil {
		t.Fatalf("SaveAll keepExistingBg=true: %v", err)
	}
	data, _ := s.Get()
	if data.ModuleWallpapers["translator"] != "data:image/webp;base64,TR" {
		t.Fatalf("override lost after SaveAll(keep=true), got %+v", data.ModuleWallpapers)
	}

	// keepExistingBg=false must still preserve overrides unless the payload
	// explicitly carries a non-nil map.
	next2 := Data{Language: "zh"}
	if _, err := s.SaveAll(next2, false); err != nil {
		t.Fatalf("SaveAll keepExistingBg=false: %v", err)
	}
	data, _ = s.Get()
	if data.ModuleWallpapers["translator"] != "data:image/webp;base64,TR" {
		t.Fatalf("override lost after SaveAll(keep=false), got %+v", data.ModuleWallpapers)
	}
}

func TestNormalizeDropsInvalidModuleWallpapers(t *testing.T) {
	s := newModuleWallpaperTestStore(t)
	if err := s.SetModuleWallpaper("markdown", "data:image/webp;base64,MD"); err != nil {
		t.Fatalf("SetModuleWallpaper: %v", err)
	}
	// Force-persist an invalid payload through SaveAll with an explicit map.
	next := Data{
		Language:         "zh",
		ModuleWallpapers: map[string]string{"hacker": "x", "deploy": "", "git": "data:image/webp;base64,GIT"},
	}
	if _, err := s.SaveAll(next, false); err != nil {
		t.Fatalf("SaveAll: %v", err)
	}
	data, _ := s.Get()
	if _, exists := data.ModuleWallpapers["hacker"]; exists {
		t.Fatalf("unknown module key must be dropped: %+v", data.ModuleWallpapers)
	}
	if _, exists := data.ModuleWallpapers["deploy"]; exists {
		t.Fatalf("empty override must be dropped: %+v", data.ModuleWallpapers)
	}
	if data.ModuleWallpapers["git"] != "data:image/webp;base64,GIT" {
		t.Fatalf("valid override must survive: %+v", data.ModuleWallpapers)
	}
}

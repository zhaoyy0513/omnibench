// Package appdata resolves and updates the active OmniBench data & config
// directory. A tiny pointer file under %AppData%\omnibench\data_dir.txt lets
// users relocate all app data (targets, projects, settings, Markdown history &
// virtual translations) to any drive/folder.
package appdata

import (
	"os"
	"path/filepath"
	"strings"
)

// DefaultDir returns the OS default config folder (%AppData%\omnibench).
func DefaultDir() (string, error) {
	base, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	dir := filepath.Join(base, "omnibench")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	return dir, nil
}

func pointerPath() (string, error) {
	def, err := DefaultDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(def, "data_dir.txt"), nil
}

// ResolveDir returns the active application data directory. If the user has
// relocated it via Path Settings, that folder is returned; otherwise DefaultDir.
func ResolveDir() (string, error) {
	def, err := DefaultDir()
	if err != nil {
		return "", err
	}
	ptr := filepath.Join(def, "data_dir.txt")
	if raw, err := os.ReadFile(ptr); err == nil {
		custom := strings.TrimSpace(string(raw))
		if custom != "" {
			if mkErr := os.MkdirAll(custom, 0o755); mkErr == nil {
				return custom, nil
			}
		}
	}
	return def, nil
}

// SetCustomDir persists the chosen data directory into data_dir.txt. Passing
// empty string or the default directory resets back to default.
func SetCustomDir(dir string) error {
	ptr, err := pointerPath()
	if err != nil {
		return err
	}
	def, err := DefaultDir()
	if err != nil {
		return err
	}
	clean := filepath.Clean(strings.TrimSpace(dir))
	if clean == "" || clean == "." || strings.EqualFold(clean, filepath.Clean(def)) {
		_ = os.Remove(ptr)
		return nil
	}
	if err := os.MkdirAll(clean, 0o755); err != nil {
		return err
	}
	return os.WriteFile(ptr, []byte(clean), 0o600)
}

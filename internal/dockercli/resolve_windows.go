//go:build windows

package dockercli

import (
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/sys/windows/registry"
)

const (
	machineEnvironmentKey = `SYSTEM\CurrentControlSet\Control\Session Manager\Environment`
	userEnvironmentKey    = `Environment`
	dockerUninstallKey    = `SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\Docker Desktop`
)

func readRegistryString(root registry.Key, keyPath, name string) string {
	key, err := registry.OpenKey(root, keyPath, registry.QUERY_VALUE)
	if err != nil {
		return ""
	}
	defer key.Close()
	value, kind, err := key.GetStringValue(name)
	if err != nil {
		return ""
	}
	if kind == registry.EXPAND_SZ {
		if expanded, err := registry.ExpandString(value); err == nil {
			return expanded
		}
	}
	return value
}

// savedEnvPath reads the persisted machine/user PATH instead of the possibly
// stale PATH copied into this long-running GUI process at launch.
func savedEnvPath() string {
	parts := make([]string, 0, 2)
	if machine := readRegistryString(registry.LOCAL_MACHINE, machineEnvironmentKey, "Path"); machine != "" {
		parts = append(parts, machine)
	}
	if user := readRegistryString(registry.CURRENT_USER, userEnvironmentKey, "Path"); user != "" {
		parts = append(parts, user)
	}
	return strings.Join(parts, string(os.PathListSeparator))
}

func dockerDesktopDirs() []string {
	dirs := make([]string, 0, 2)
	if installDir := readRegistryString(registry.LOCAL_MACHINE, dockerUninstallKey, "InstallLocation"); strings.TrimSpace(installDir) != "" {
		dirs = append(dirs, installDir)
	}
	if programFiles := os.Getenv("ProgramFiles"); programFiles != "" {
		dirs = append(dirs, filepath.Join(programFiles, "Docker", "Docker"))
	}
	return dirs
}

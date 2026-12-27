// Package dockercli locates the local Docker CLI for OmniBench's own child
// processes. A GUI app can keep an environment inherited before Docker Desktop
// was installed, so a missing entry in the current PATH is not conclusive.
package dockercli

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

type lookupEnv struct {
	lookPath    func(string) (string, error)
	savedPath   func() string
	installDirs func() []string
	stat        func(string) (os.FileInfo, error)
}

// Resolve returns the first usable docker executable: inherited PATH, the
// currently saved Windows PATH, Docker Desktop's registered install directory,
// then the official default install directory.
func Resolve() (string, error) {
	return resolve(lookupEnv{
		lookPath:    func(name string) (string, error) { return exec.LookPath(name) },
		savedPath:   savedEnvPath,
		installDirs: dockerDesktopDirs,
		stat:        os.Stat,
	})
}

func resolve(env lookupEnv) (string, error) {
	if env.lookPath != nil {
		if exe, err := env.lookPath("docker"); err == nil && exe != "" {
			return exe, nil
		}
	}

	name := "docker"
	if runtime.GOOS == "windows" {
		name = "docker.exe"
	}
	usable := func(path string) (string, bool) {
		info, err := env.stat(path)
		if err != nil || info.IsDir() {
			return "", false
		}
		if runtime.GOOS != "windows" && info.Mode()&0o111 == 0 {
			return "", false
		}
		if abs, err := filepath.Abs(path); err == nil {
			return abs, true
		}
		return path, true
	}

	if env.savedPath != nil {
		for _, dir := range filepath.SplitList(env.savedPath()) {
			// Windows PATH entries are sometimes quoted (and an empty entry
			// must never turn into a lookup in the current directory).
			dir = strings.Trim(strings.TrimSpace(dir), `"`)
			if dir == "" {
				continue
			}
			if exe, ok := usable(filepath.Join(dir, name)); ok {
				return exe, nil
			}
		}
	}

	if env.installDirs != nil {
		for _, dir := range env.installDirs() {
			dir = strings.Trim(strings.TrimSpace(dir), `"`)
			if dir == "" {
				continue
			}
			if exe, ok := usable(filepath.Join(dir, "resources", "bin", name)); ok {
				return exe, nil
			}
		}
	}

	return "", fmt.Errorf("%w: 未找到 Docker CLI（%s）。请确认已安装 Docker Desktop，或检查系统 PATH 环境变量；若刚完成安装，请重启 OmniBench 及其启动器。", exec.ErrNotFound, name)
}

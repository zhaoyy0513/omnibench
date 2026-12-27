package dockercli

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func dockerName() string {
	if runtime.GOOS == "windows" {
		return "docker.exe"
	}
	return "docker"
}

func writeDocker(t *testing.T, dir string) string {
	t.Helper()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, dockerName())
	if err := os.WriteFile(path, []byte("fake docker"), 0o755); err != nil {
		t.Fatal(err)
	}
	return path
}

func missingLookPath(string) (string, error) {
	return "", exec.ErrNotFound
}

func TestResolvePrefersInheritedPath(t *testing.T) {
	inherited := writeDocker(t, filepath.Join(t.TempDir(), "inherited"))
	savedDir := filepath.Dir(writeDocker(t, filepath.Join(t.TempDir(), "saved")))
	got, err := resolve(lookupEnv{
		lookPath:    func(string) (string, error) { return inherited, nil },
		savedPath:   func() string { return savedDir },
		installDirs: func() []string { return nil },
		stat:        os.Stat,
	})
	if err != nil {
		t.Fatal(err)
	}
	if got != inherited {
		t.Fatalf("got %q, want inherited PATH executable %q", got, inherited)
	}
}

func TestResolveFallsBackToSavedPathWhenInheritedPathStale(t *testing.T) {
	dir := filepath.Dir(writeDocker(t, filepath.Join(t.TempDir(), "Docker Desktop", "resources", "bin")))
	// Machine PATH can contain an empty entry or surrounding quotes.
	saved := ";" + `"` + dir + `"` + string(os.PathListSeparator) + filepath.Join(t.TempDir(), "missing")
	got, err := resolve(lookupEnv{
		lookPath:    missingLookPath,
		savedPath:   func() string { return saved },
		installDirs: func() []string { return nil },
		stat:        os.Stat,
	})
	if err != nil {
		t.Fatal(err)
	}
	want := filepath.Join(dir, dockerName())
	if got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
}

func TestResolveFallsBackToDockerDesktopInstallDir(t *testing.T) {
	installRoot := filepath.Join(t.TempDir(), "docker")
	want := writeDocker(t, filepath.Join(installRoot, "resources", "bin"))
	got, err := resolve(lookupEnv{
		lookPath:    missingLookPath,
		savedPath:   func() string { return filepath.Join(t.TempDir(), "missing") },
		installDirs: func() []string { return []string{installRoot} },
		stat:        os.Stat,
	})
	if err != nil {
		t.Fatal(err)
	}
	if got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
}

func TestResolveReturnsActionableErrorWhenDockerMissing(t *testing.T) {
	got, err := resolve(lookupEnv{
		lookPath:    missingLookPath,
		savedPath:   func() string { return filepath.Join(t.TempDir(), "missing") },
		installDirs: func() []string { return []string{filepath.Join(t.TempDir(), "absent")} },
		stat:        os.Stat,
	})
	if got != "" {
		t.Fatalf("got executable %q, want empty", got)
	}
	if !errors.Is(err, exec.ErrNotFound) {
		t.Fatalf("error %v does not wrap exec.ErrNotFound", err)
	}
	for _, want := range []string{"未找到 Docker CLI", "Docker Desktop", "PATH"} {
		if !strings.Contains(err.Error(), want) {
			t.Errorf("error %q missing %q", err, want)
		}
	}
}

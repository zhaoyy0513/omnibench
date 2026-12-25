package gitops

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

const (
	defaultReadTimeout = 12 * time.Second
	defaultNetTimeout  = 45 * time.Second
)

// NormalizePath returns a canonical lowercase comparison key for a repo path.
func NormalizePath(p string) string {
	cleaned := filepath.Clean(strings.TrimSpace(p))
	return strings.ToLower(cleaned)
}

// CheckGitAvailable verifies system git.exe and returns its version string.
func CheckGitAvailable(ctx context.Context) (bool, string) {
	cctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	out, err := RunGit(cctx, "", "--version")
	if err != nil {
		return false, ""
	}
	return true, strings.TrimSpace(out)
}

// RunGit executes a git command in repoDir with UTF-8 output and no terminal popup.
func RunGit(ctx context.Context, repoDir string, args ...string) (string, error) {
	if _, ok := ctx.Deadline(); !ok {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, defaultReadTimeout)
		defer cancel()
	}

	fullArgs := make([]string, 0, len(args)+6)
	// Ensure non-ASCII (e.g. Chinese) file paths are printed verbatim instead of octal escapes,
	// and enable Windows long paths (>260 chars) for deeply nested submodules (propagated via GIT_CONFIG_PARAMETERS).
	fullArgs = append(fullArgs, "-c", "core.quotepath=false", "-c", "core.longpaths=true")
	fullArgs = append(fullArgs, args...)

	cmd := exec.CommandContext(ctx, "git", fullArgs...)
	if repoDir != "" {
		cmd.Dir = repoDir
	}
	// Prevent git from hanging on password prompts and prevent read commands
	// (like git status) from creating optional index.lock files that collide with IDEs or submodule updates.
	cmd.Env = append(os.Environ(),
		"GIT_TERMINAL_PROMPT=0",
		"GIT_OPTIONAL_LOCKS=0",
		"LC_ALL=C.UTF-8",
	)
	hideCmdWindow(cmd)

	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	err := cmd.Run()
	if err != nil {
		errText := strings.TrimSpace(stderr.String())
		if errText == "" {
			errText = strings.TrimSpace(stdout.String())
		}
		if errText == "" {
			errText = err.Error()
		}
		return stdout.String(), fmt.Errorf("%s", errText)
	}
	return stdout.String(), nil
}

// RunGitNet executes a network git command (fetch/pull/push) with a longer timeout.
func RunGitNet(ctx context.Context, repoDir string, args ...string) (string, error) {
	cctx, cancel := context.WithTimeout(ctx, defaultNetTimeout)
	defer cancel()
	return RunGit(cctx, repoDir, args...)
}

// RunGitLongNet executes heavy recursive network operations (e.g. submodule init/update --recursive)
// with a 5-minute timeout.
func RunGitLongNet(ctx context.Context, repoDir string, args ...string) (string, error) {
	cctx, cancel := context.WithTimeout(ctx, 300*time.Second)
	defer cancel()
	return RunGit(cctx, repoDir, args...)
}

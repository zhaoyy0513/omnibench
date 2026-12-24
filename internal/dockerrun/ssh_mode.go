package dockerrun

import (
	"context"
	"fmt"
	"strings"
	"sync"

	"golang.org/x/crypto/ssh"

	"omnibench/internal/sshx"
	"omnibench/internal/target"
)

type sshDockerMode int

const (
	sshModeDirect sshDockerMode = iota
	sshModeLocalTCP
	sshModeSudoNoPass
	sshModeSudoPass
)

var (
	sshModeMu    sync.RWMutex
	sshModeCache = map[string]sshDockerMode{}
)

func sshModeKey(t target.Target) string {
	port := t.Port
	if port == 0 {
		port = 22
	}
	return fmt.Sprintf("%s:%d|%s", strings.ToLower(strings.TrimSpace(t.Host)), port, strings.TrimSpace(t.User))
}

// ResetSSHModes clears cached SSH docker invocation strategies (e.g. after target edits).
func ResetSSHModes() {
	sshModeMu.Lock()
	clear(sshModeCache)
	sshModeMu.Unlock()
}

func getSSHMode(t target.Target) sshDockerMode {
	sshModeMu.RLock()
	m := sshModeCache[sshModeKey(t)]
	sshModeMu.RUnlock()
	return m
}

func setSSHMode(t target.Target, m sshDockerMode) {
	sshModeMu.Lock()
	sshModeCache[sshModeKey(t)] = m
	sshModeMu.Unlock()
}

func isDockerSockPermissionDenied(output string) bool {
	low := strings.ToLower(output)
	return strings.Contains(low, "permission denied") &&
		(strings.Contains(low, "docker.sock") || strings.Contains(low, "docker daemon socket"))
}

// probeFallbackSSHMode tries non-root fallbacks when `docker` cannot access
// /var/run/docker.sock:
//  1. DOCKER_HOST=tcp://127.0.0.1:2375 docker ... (loopback Engine API, zero sudo needed)
//  2. sudo -n docker ... (passwordless sudo)
//  3. sudo -S -p '' docker ... (password sudo using the SSH login password)
func probeFallbackSSHMode(ctx context.Context, client *ssh.Client, t target.Target) (sshDockerMode, bool) {
	if _, err := sshx.RunCommand(ctx, client, "DOCKER_HOST=tcp://127.0.0.1:2375 docker version --format '{{.Server.Version}}'"); err == nil {
		setSSHMode(t, sshModeLocalTCP)
		return sshModeLocalTCP, true
	}
	if _, err := sshx.RunCommand(ctx, client, "sudo -n docker version --format '{{.Server.Version}}'"); err == nil {
		setSSHMode(t, sshModeSudoNoPass)
		return sshModeSudoNoPass, true
	}
	if t.Password != "" {
		probeCmd := fmt.Sprintf("printf '%%s\\n' %s | sudo -S -p '' docker version --format '{{.Server.Version}}'", shellQuote(t.Password))
		if _, err := sshx.RunCommand(ctx, client, probeCmd); err == nil {
			setSSHMode(t, sshModeSudoPass)
			return sshModeSudoPass, true
		}
	}
	return sshModeDirect, false
}

// FormatSSHDockerCommand formats `docker <args...>` for a remote SSH host using
// the cached invocation strategy. When usesStdin is true (e.g. `docker build -`,
// `docker load`, or interactive PTY `docker exec -it`), sudo-password mode first
// refreshes the sudo credential timestamp on a helper session so stdin stays clean.
func FormatSSHDockerCommand(ctx context.Context, client *ssh.Client, t target.Target, args []string, usesStdin bool) string {
	joined := shellJoin(args)
	switch getSSHMode(t) {
	case sshModeLocalTCP:
		return "DOCKER_HOST=tcp://127.0.0.1:2375 docker " + joined
	case sshModeSudoNoPass:
		return "sudo -n docker " + joined
	case sshModeSudoPass:
		if t.Password == "" {
			return "sudo -n docker " + joined
		}
		if usesStdin {
			// Refresh sudo timestamp on a separate channel so the main channel's
			// stdin (tarball stream or interactive PTY) is not polluted by the password.
			warmCmd := fmt.Sprintf("printf '%%s\\n' %s | sudo -S -p '' -v", shellQuote(t.Password))
			_, _ = sshx.RunCommand(ctx, client, warmCmd)
			return "sudo -n docker " + joined
		}
		return fmt.Sprintf("printf '%%s\\n' %s | sudo -S -p '' docker %s", shellQuote(t.Password), joined)
	default:
		return "docker " + joined
	}
}

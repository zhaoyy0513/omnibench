// Package dockerrun executes `docker` CLI commands against a target --
// locally via os/exec, over SSH for ssh-connected remotes, or by pointing
// the local `docker` CLI at a remote Engine API port (DOCKER_HOST) for
// tcp-connected remotes -- behind one shared interface. Nothing here talks
// to the Docker Engine API directly; it always shells out to `docker`.
package dockerrun

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strings"

	"omnibench/internal/dockercli"
	"omnibench/internal/sshx"
	"omnibench/internal/target"
)

var resolveDockerCLI = dockercli.Resolve

// localCommand builds the exec.Cmd for either the true local target or a
// tcp-connected remote: both run the docker binary installed on this
// machine, the only difference being whether DOCKER_HOST points it at a
// remote daemon.
func localCommand(ctx context.Context, t target.Target, args []string) (*exec.Cmd, error) {
	dockerPath, err := resolveDockerCLI()
	if err != nil {
		return nil, err
	}
	cmd := exec.CommandContext(ctx, dockerPath, args...)
	// Suppress the flashing cmd box: on Windows a GUI-process child without
	// this flag allocates its own console (one black window per docker
	// command, per poll). No-op on other platforms.
	hideWindow(cmd)
	configureKillTree(cmd)
	// BuildKit explicitly on (local and tcp alike): a stray
	// DOCKER_BUILDKIT=0 in the user environment would flip the CLI onto the
	// legacy builder, which rejects modern flags and is deprecated anyway.
	env := []string{"DOCKER_BUILDKIT=1"}
	if !t.IsLocal && t.ConnMethod == target.ConnTCP {
		port := t.Port
		if port == 0 {
			port = 2375
		}
		env = append(env, fmt.Sprintf("DOCKER_HOST=tcp://%s:%d", t.Host, port))
	}
	cmd.Env = append(os.Environ(), env...)
	return cmd, nil
}

// usesSSH reports whether commands for t must go over an SSH session rather
// than running the local docker binary (possibly pointed at a remote host).
func usesSSH(t target.Target) bool {
	return !t.IsLocal && t.ConnMethod == target.ConnSSH
}

// Run executes `docker <args...>` against the target and returns combined
// stdout+stderr. It blocks until the command exits. SSH targets reuse the
// pooled connection (see sshx.Pool) -- one handshake, many commands.
func Run(ctx context.Context, t target.Target, args ...string) (string, error) {
	if !usesSSH(t) {
		cmd, err := localCommand(ctx, t, args)
		if err != nil {
			return "", fmt.Errorf("docker %s: %w", strings.Join(args, " "), err)
		}
		out, err := cmd.CombinedOutput()
		if err != nil {
			return string(out), fmt.Errorf("docker %s: %w\n%s", strings.Join(args, " "), err, out)
		}
		return string(out), nil
	}

	client, err := sshx.GetContext(ctx, t)
	if err != nil {
		return "", err
	}

	cmdStr := FormatSSHDockerCommand(ctx, client, t, args, false)
	out, err := sshx.RunCommand(ctx, client, cmdStr)
	if err != nil && getSSHMode(t) == sshModeDirect && isDockerSockPermissionDenied(out) {
		if _, ok := probeFallbackSSHMode(ctx, client, t); ok {
			cmdStr = FormatSSHDockerCommand(ctx, client, t, args, false)
			out, err = sshx.RunCommand(ctx, client, cmdStr)
		} else {
			return out, fmt.Errorf("docker %s (远程 %s): %w\n%s\n提示：SSH 用户 %q 无 /var/run/docker.sock 权限，请在服务器执行 sudo usermod -aG docker %s 后重新登录，或改用 TCP 2375 直连。", strings.Join(args, " "), t.Name, err, out, t.User, t.User)
		}
	}
	if err != nil {
		return out, fmt.Errorf("docker %s (远程 %s): %w\n%s", strings.Join(args, " "), t.Name, err, out)
	}
	sshx.MarkHealthy(t)
	return out, nil
}

// Stream executes a long-running `docker <args...>` command (e.g. `logs -f`
// or `build`) and invokes onLine for each line of combined output until the
// command exits or ctx is cancelled. Uses the pooled SSH connection; the
// pool detects a dead connection and re-dials on the next call.
func Stream(ctx context.Context, t target.Target, onLine func(string), args ...string) error {
	if !usesSSH(t) {
		cmd, err := localCommand(ctx, t, args)
		if err != nil {
			return fmt.Errorf("docker %s: %w", strings.Join(args, " "), err)
		}
		return streamLocal(cmd, onLine)
	}

	client, err := sshx.GetContext(ctx, t)
	if err != nil {
		return err
	}

	return sshx.StreamCommand(ctx, client, FormatSSHDockerCommand(ctx, client, t, args, false), onLine)
}

func streamLocal(cmd *exec.Cmd, onLine func(string)) error {
	pr, pw := io.Pipe()
	cmd.Stdout = pw
	cmd.Stderr = pw

	if err := cmd.Start(); err != nil {
		_ = pw.Close()
		return err
	}

	done := make(chan error, 1)
	go func() {
		done <- cmd.Wait()
		_ = pw.Close()
	}()

	scanner := bufio.NewScanner(pr)
	scanner.Buffer(make([]byte, 64*1024), 1024*1024)
	for scanner.Scan() {
		onLine(scanner.Text())
	}
	return <-done
}

func shellJoin(args []string) string {
	quoted := make([]string, len(args))
	for i, a := range args {
		quoted[i] = shellQuote(a)
	}
	return strings.Join(quoted, " ")
}

// shellQuote wraps a in single quotes for POSIX sh, escaping embedded quotes.
// ponytail: args here come from this app's own code (container IDs, fixed
// flags), never from untrusted external input -- a full shell-escaping
// library would be solving a problem that doesn't exist yet.
func shellQuote(a string) string {
	return "'" + strings.ReplaceAll(a, "'", `'\''`) + "'"
}

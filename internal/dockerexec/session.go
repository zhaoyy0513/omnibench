// Package dockerexec opens interactive PTY shell sessions inside running
// containers (`docker exec -it ...`), over either a pooled SSH session (for
// ConnSSH targets) or a local OS pseudo-console (Windows ConPTY for local
// and ConnTCP targets).
package dockerexec

import (
	"context"
	"fmt"
	"io"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"

	"omnibench/internal/dockerrun"
	"omnibench/internal/sshx"
	"omnibench/internal/target"
)

// Session is an active interactive `docker exec` terminal.
type Session interface {
	Write(p []byte) error
	Resize(cols, rows int) error
	Wait() error
	Close() error
}

// buildShellArgs returns the `docker exec -it <container> ...` argument slice.
// When shell is empty or "auto", it prefers bash and falls back to sh.
func buildShellArgs(containerID, shell string) []string {
	shell = strings.TrimSpace(shell)
	switch shell {
	case "/bin/bash", "bash":
		return []string{"exec", "-it", containerID, "/bin/bash"}
	case "/bin/sh", "sh":
		return []string{"exec", "-it", containerID, "/bin/sh"}
	case "/bin/ash", "ash":
		return []string{"exec", "-it", containerID, "/bin/ash"}
	default:
		probe := "export TERM=xterm-256color; if command -v bash >/dev/null 2>&1; then exec bash; elif command -v ash >/dev/null 2>&1; then exec ash; else exec sh; fi"
		return []string{"exec", "-it", containerID, "sh", "-c", probe}
	}
}

// Start launches an interactive container shell session and streams raw ANSI
// chunks to onOutput until the session exits or Close is called.
func Start(t target.Target, containerID, shell string, cols, rows int, onOutput func(string)) (Session, error) {
	if strings.TrimSpace(containerID) == "" {
		return nil, fmt.Errorf("容器 ID 不能为空")
	}
	if cols <= 0 {
		cols = 100
	}
	if rows <= 0 {
		rows = 28
	}
	if !t.IsLocal && t.ConnMethod == target.ConnSSH {
		return startSSH(t, containerID, shell, cols, rows, onOutput)
	}
	return startLocalPTY(t, containerID, shell, cols, rows, onOutput)
}

type sshExecSession struct {
	session *ssh.Session
	stdin   io.WriteCloser
	once    sync.Once
}

func startSSH(t target.Target, containerID, shell string, cols, rows int, onOutput func(string)) (Session, error) {
	client, err := sshx.Get(t)
	if err != nil {
		return nil, err
	}
	sess, err := client.NewSession()
	if err != nil {
		return nil, fmt.Errorf("创建 SSH 会话失败: %w", err)
	}

	modes := ssh.TerminalModes{
		ssh.ECHO:          1,
		ssh.TTY_OP_ISPEED: 14400,
		ssh.TTY_OP_OSPEED: 14400,
	}
	if err := sess.RequestPty("xterm-256color", rows, cols, modes); err != nil {
		_ = sess.Close()
		return nil, fmt.Errorf("申请远程 PTY 失败: %w", err)
	}

	stdin, err := sess.StdinPipe()
	if err != nil {
		_ = sess.Close()
		return nil, err
	}
	stdout, err := sess.StdoutPipe()
	if err != nil {
		_ = sess.Close()
		return nil, err
	}
	stderr, err := sess.StderrPipe()
	if err != nil {
		_ = sess.Close()
		return nil, err
	}

	args := buildShellArgs(containerID, shell)
	warmCtx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	cmd := dockerrun.FormatSSHDockerCommand(warmCtx, client, t, args, true)
	cancel()

	if err := sess.Start(cmd); err != nil {
		_ = sess.Close()
		return nil, fmt.Errorf("启动远程容器终端失败: %w", err)
	}

	pump := func(r io.Reader) {
		buf := make([]byte, 4096)
		for {
			n, rerr := r.Read(buf)
			if n > 0 {
				onOutput(string(buf[:n]))
			}
			if rerr != nil {
				return
			}
		}
	}
	go pump(stdout)
	go pump(stderr)

	return &sshExecSession{session: sess, stdin: stdin}, nil
}

func (s *sshExecSession) Write(p []byte) error {
	_, err := s.stdin.Write(p)
	return err
}

func (s *sshExecSession) Resize(cols, rows int) error {
	if cols <= 0 || rows <= 0 {
		return nil
	}
	return s.session.WindowChange(rows, cols)
}

func (s *sshExecSession) Wait() error {
	return s.session.Wait()
}

func (s *sshExecSession) Close() error {
	var err error
	s.once.Do(func() {
		_ = s.stdin.Close()
		_ = s.session.Signal(ssh.SIGHUP)
		err = s.session.Close()
	})
	return err
}

//go:build !windows

package dockerexec

import (
	"fmt"
	"io"
	"os"
	"os/exec"
	"sync"

	"omnibench/internal/dockercli"
	"omnibench/internal/target"
)

type pipeExecSession struct {
	cmd   *exec.Cmd
	stdin io.WriteCloser
	once  sync.Once
}

func startLocalPTY(t target.Target, containerID, shell string, _ int, _ int, onOutput func(string)) (Session, error) {
	// Non-Windows fallback using `docker exec -i` via standard pipes.
	args := []string{"exec", "-i", containerID, "sh", "-c", "export TERM=xterm-256color; if command -v bash >/dev/null 2>&1; then exec bash -i; else exec sh -i; fi"}
	if shell == "/bin/sh" || shell == "sh" {
		args = []string{"exec", "-i", containerID, "/bin/sh", "-i"}
	} else if shell == "/bin/bash" || shell == "bash" {
		args = []string{"exec", "-i", containerID, "/bin/bash", "-i"}
	}

	dockerPath, err := dockercli.Resolve()
	if err != nil {
		return nil, err
	}
	cmd := exec.Command(dockerPath, args...)
	env := append([]string{}, os.Environ()...)
	if !t.IsLocal && t.ConnMethod == target.ConnTCP {
		port := t.Port
		if port == 0 {
			port = 2375
		}
		env = append(env, fmt.Sprintf("DOCKER_HOST=tcp://%s:%d", t.Host, port))
	}
	cmd.Env = env

	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return nil, err
	}

	if err := cmd.Start(); err != nil {
		return nil, err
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

	return &pipeExecSession{cmd: cmd, stdin: stdin}, nil
}

func (s *pipeExecSession) Write(p []byte) error {
	_, err := s.stdin.Write(p)
	return err
}

func (s *pipeExecSession) Resize(_ int, _ int) error {
	return nil
}

func (s *pipeExecSession) Wait() error {
	return s.cmd.Wait()
}

func (s *pipeExecSession) Close() error {
	s.once.Do(func() {
		_ = s.stdin.Close()
		if s.cmd.Process != nil {
			_ = s.cmd.Process.Kill()
		}
	})
	return nil
}

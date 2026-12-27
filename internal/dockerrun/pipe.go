package dockerrun

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"strings"

	"golang.org/x/crypto/ssh"

	"omnibench/internal/sshx"
	"omnibench/internal/target"
)

// ReadBinary executes `docker <args...>` (such as `docker save <image>`) and
// streams raw binary stdout into dst while capturing stderr for diagnostics.
func ReadBinary(ctx context.Context, t target.Target, dst io.Writer, args ...string) error {
	if !usesSSH(t) {
		cmd, err := localCommand(ctx, t, args)
		if err != nil {
			return fmt.Errorf("docker %s: %w", strings.Join(args, " "), err)
		}
		var stderr bytes.Buffer
		cmd.Stdout = dst
		cmd.Stderr = &stderr
		if err := cmd.Run(); err != nil {
			return fmt.Errorf("docker %s: %w\n%s", strings.Join(args, " "), err, stderr.String())
		}
		return nil
	}

	client, err := sshx.GetContext(ctx, t)
	if err != nil {
		return err
	}
	sess, err := client.NewSession()
	if err != nil {
		return err
	}
	defer sess.Close()

	var stderr bytes.Buffer
	sess.Stdout = dst
	sess.Stderr = &stderr

	command := FormatSSHDockerCommand(ctx, client, t, args, false)
	if err := sess.Start(command); err != nil {
		return err
	}

	done := make(chan error, 1)
	go func() { done <- sess.Wait() }()

	select {
	case <-ctx.Done():
		_ = sess.Signal(ssh.SIGKILL)
		_ = sess.Close()
		return ctx.Err()
	case err := <-done:
		if err != nil {
			return fmt.Errorf("docker %s (远程 %s): %w\n%s", strings.Join(args, " "), t.Name, err, stderr.String())
		}
		return nil
	}
}

// WriteBinaryAndStream executes `docker <args...>` (such as `docker load`)
// reading binary data from stdin and streaming combined text output lines to
// onLine.
func WriteBinaryAndStream(ctx context.Context, t target.Target, stdin io.Reader, onLine func(string), args ...string) error {
	if !usesSSH(t) {
		cmd, err := localCommand(ctx, t, args)
		if err != nil {
			return fmt.Errorf("docker %s: %w", strings.Join(args, " "), err)
		}
		cmd.Stdin = stdin
		return streamLocal(cmd, onLine)
	}

	client, err := sshx.GetContext(ctx, t)
	if err != nil {
		return err
	}
	return sshx.StreamCommandWithStdin(ctx, client, FormatSSHDockerCommand(ctx, client, t, args, true), stdin, onLine)
}

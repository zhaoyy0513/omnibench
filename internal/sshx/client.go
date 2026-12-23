// Package sshx runs commands on a remote host over SSH -- a thin wrapper
// around golang.org/x/crypto/ssh with context-cancellable dialing and
// configurable connection timeouts.
package sshx

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net"
	"os"
	"sync/atomic"
	"time"

	"golang.org/x/crypto/ssh"

	"omnibench/internal/target"
)

var dialTimeoutNs atomic.Int64

func init() {
	dialTimeoutNs.Store(int64(5 * time.Second))
}

// SetDialTimeout updates the TCP + SSH handshake timeout used for new remote
// connections (configurable from Preferences, e.g. 3s when outside LAN).
func SetDialTimeout(d time.Duration) {
	if d < 1*time.Second {
		d = 3 * time.Second
	}
	if d > 60*time.Second {
		d = 60 * time.Second
	}
	dialTimeoutNs.Store(int64(d))
}

// GetDialTimeout returns the active SSH dial timeout.
func GetDialTimeout() time.Duration {
	return time.Duration(dialTimeoutNs.Load())
}

// Dial opens an SSH connection using the current configured timeout.
func Dial(t target.Target) (*ssh.Client, error) {
	ctx, cancel := context.WithTimeout(context.Background(), GetDialTimeout())
	defer cancel()
	return DialContext(ctx, t)
}

// DialContext opens an SSH connection to the target's host, aborting
// immediately if ctx is cancelled (e.g. when the user switches to another
// server while an unreachable LAN host is still dialing).
func DialContext(ctx context.Context, t target.Target) (*ssh.Client, error) {
	if t.IsLocal {
		return nil, fmt.Errorf("本机目标无需 SSH 连接")
	}
	auth, err := authMethods(t)
	if err != nil {
		return nil, err
	}
	port := t.Port
	if port == 0 {
		port = 22
	}
	timeout := GetDialTimeout()
	config := &ssh.ClientConfig{
		User:            t.User,
		Auth:            auth,
		HostKeyCallback: ssh.InsecureIgnoreHostKey(),
		Timeout:         timeout,
	}
	addr := net.JoinHostPort(t.Host, fmt.Sprintf("%d", port))

	dialer := net.Dialer{Timeout: timeout}
	rawConn, err := dialer.DialContext(ctx, "tcp", addr)
	if err != nil {
		return nil, fmt.Errorf("连接 %s 失败: %w", t.Name, err)
	}

	// Bound handshake duration and honour ctx cancellation during SSH handshake.
	_ = rawConn.SetDeadline(time.Now().Add(timeout))
	type handshakeRes struct {
		client *ssh.Client
		err    error
	}
	resCh := make(chan handshakeRes, 1)
	go func() {
		c, chans, reqs, herr := ssh.NewClientConn(rawConn, addr, config)
		if herr != nil {
			_ = rawConn.Close()
			resCh <- handshakeRes{err: herr}
			return
		}
		// Clear deadline once authenticated so long-lived pooled sessions survive.
		_ = rawConn.SetDeadline(time.Time{})
		resCh <- handshakeRes{client: ssh.NewClient(c, chans, reqs)}
	}()

	select {
	case <-ctx.Done():
		_ = rawConn.Close()
		return nil, ctx.Err()
	case res := <-resCh:
		if res.err != nil {
			return nil, fmt.Errorf("连接 %s 认证失败: %w", t.Name, res.err)
		}
		return res.client, nil
	}
}

func authMethods(t target.Target) ([]ssh.AuthMethod, error) {
	if t.AuthMethod == target.AuthKey {
		key, err := os.ReadFile(t.KeyPath)
		if err != nil {
			return nil, fmt.Errorf("读取私钥失败: %w", err)
		}
		signer, err := ssh.ParsePrivateKey(key)
		if err != nil {
			return nil, fmt.Errorf("解析私钥失败: %w", err)
		}
		return []ssh.AuthMethod{ssh.PublicKeys(signer)}, nil
	}

	secret := t.Password
	methods := []ssh.AuthMethod{ssh.Password(secret)}
	methods = append(methods, ssh.KeyboardInteractive(
		func(name, instruction string, questions []string, echos []bool) ([]string, error) {
			answers := make([]string, len(questions))
			for i := range answers {
				answers[i] = secret
			}
			return answers, nil
		}))
	return methods, nil
}

type outputBuffer struct{ data []byte }

func (b *outputBuffer) Write(p []byte) (int, error) {
	b.data = append(b.data, p...)
	return len(p), nil
}

func (b *outputBuffer) String() string { return string(b.data) }

// RunCommand runs command in a new session and returns combined stdout+stderr.
func RunCommand(ctx context.Context, client *ssh.Client, command string) (string, error) {
	session, err := client.NewSession()
	if err != nil {
		return "", err
	}
	defer session.Close()

	var buf outputBuffer
	session.Stdout = &buf
	session.Stderr = &buf

	done := make(chan error, 1)
	go func() { done <- session.Run(command) }()

	select {
	case <-ctx.Done():
		_ = session.Signal(ssh.SIGKILL)
		_ = session.Close()
		return buf.String(), ctx.Err()
	case err := <-done:
		return buf.String(), err
	}
}

// StreamCommand runs command in a new session and invokes onLine for each line.
func StreamCommand(ctx context.Context, client *ssh.Client, command string, onLine func(string)) error {
	return StreamCommandWithStdin(ctx, client, command, nil, onLine)
}

// StreamCommandWithStdin streams stdin into the remote process while emitting
// stdout+stderr lines to onLine.
func StreamCommandWithStdin(ctx context.Context, client *ssh.Client, command string, stdin io.Reader, onLine func(string)) error {
	session, err := client.NewSession()
	if err != nil {
		return err
	}
	defer session.Close()

	if stdin != nil {
		session.Stdin = stdin
	}
	pr, pw := io.Pipe()
	session.Stdout = pw
	session.Stderr = pw

	if err := session.Start(command); err != nil {
		_ = pw.Close()
		return err
	}

	done := make(chan error, 1)
	go func() {
		done <- session.Wait()
		_ = pw.Close()
	}()
	go func() {
		<-ctx.Done()
		_ = session.Signal(ssh.SIGKILL)
		_ = session.Close()
	}()

	scanner := bufio.NewScanner(pr)
	scanner.Buffer(make([]byte, 64*1024), 1024*1024)
	for scanner.Scan() {
		onLine(scanner.Text())
	}
	return <-done
}

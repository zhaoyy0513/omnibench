package internal_test

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/binary"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"

	"omnibench/internal/compose"
	"omnibench/internal/dockerapi"
	"omnibench/internal/dockerexec"
	"omnibench/internal/dockerrun"
	"omnibench/internal/sshx"
	"omnibench/internal/target"
)

// startMockLinuxDockerSSHD spins up a real RFC-4254 SSH server on 127.0.0.1:0
// backed by the local Linux-engine Docker CLI, so every SSH code path in Poly
// Deploy (connection pooling, keyboard-interactive/password auth, PTY exec,
// tar-stream `docker build -`, and `docker save | gzip -> ssh docker load`)
// can be tested offline on Windows without LAN servers.
func startMockLinuxDockerSSHD(t *testing.T, user, pass string) (port int, stop func()) {
	t.Helper()

	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("generate host key: %v", err)
	}
	signer, err := ssh.NewSignerFromKey(priv)
	if err != nil {
		t.Fatalf("new signer: %v", err)
	}

	cfg := &ssh.ServerConfig{
		PasswordCallback: func(c ssh.ConnMetadata, password []byte) (*ssh.Permissions, error) {
			if c.User() == user && string(password) == pass {
				return nil, nil
			}
			return nil, fmt.Errorf("auth rejected")
		},
	}
	cfg.AddHostKey(signer)

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen ssh: %v", err)
	}

	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go handleSSHConn(conn, cfg)
		}
	}()

	addr := ln.Addr().(*net.TCPAddr)
	return addr.Port, func() {
		sshx.DropAll()
		_ = ln.Close()
	}
}

func handleSSHConn(netConn net.Conn, cfg *ssh.ServerConfig) {
	defer netConn.Close()
	_, chans, reqs, err := ssh.NewServerConn(netConn, cfg)
	if err != nil {
		return
	}
	go ssh.DiscardRequests(reqs)

	for newChan := range chans {
		if newChan.ChannelType() != "session" {
			_ = newChan.Reject(ssh.UnknownChannelType, "unsupported channel")
			continue
		}
		ch, requests, err := newChan.Accept()
		if err != nil {
			continue
		}
		go handleSSHSession(ch, requests)
	}
}

func handleSSHSession(ch ssh.Channel, requests <-chan *ssh.Request) {
	hasPTY := false
	for req := range requests {
		switch req.Type {
		case "pty-req":
			hasPTY = true
			if req.WantReply {
				_ = req.Reply(true, nil)
			}
		case "window-change":
			if req.WantReply {
				_ = req.Reply(true, nil)
			}
		case "signal":
			if req.WantReply {
				_ = req.Reply(true, nil)
			}
		case "exec":
			if len(req.Payload) < 4 {
				if req.WantReply {
					_ = req.Reply(false, nil)
				}
				_ = ch.Close()
				return
			}
			n := binary.BigEndian.Uint32(req.Payload[:4])
			cmdStr := string(req.Payload[4 : 4+n])
			if req.WantReply {
				_ = req.Reply(true, nil)
			}
			go runBridgedDockerCommand(ch, cmdStr, hasPTY)
		default:
			if req.WantReply {
				_ = req.Reply(false, nil)
			}
		}
	}
}

// parsePOSIXSingleQuoted splits `docker 'arg1' 'arg2' ...` produced by
// dockerrun/dockerexec into exact argv tokens so we invoke local docker.exe
// directly with identical arguments and binary stdin/stdout streams.
func parsePOSIXSingleQuoted(cmdStr string) []string {
	cmdStr = strings.TrimSpace(cmdStr)
	if strings.HasPrefix(cmdStr, "docker ") {
		cmdStr = strings.TrimSpace(strings.TrimPrefix(cmdStr, "docker "))
	}
	var args []string
	var cur strings.Builder
	inSingle := false
	for i := 0; i < len(cmdStr); i++ {
		c := cmdStr[i]
		if c == '\'' {
			if inSingle && i+3 < len(cmdStr) && cmdStr[i+1:i+4] == `'\''` {
				cur.WriteByte('\'')
				i += 3
				continue
			}
			inSingle = !inSingle
			continue
		}
		if !inSingle && (c == ' ' || c == '\t') {
			if cur.Len() > 0 {
				args = append(args, cur.String())
				cur.Reset()
			}
			continue
		}
		cur.WriteByte(c)
	}
	if cur.Len() > 0 {
		args = append(args, cur.String())
	}
	return args
}

func runBridgedDockerCommand(ch ssh.Channel, cmdStr string, hasPTY bool) {
	defer ch.Close()

	args := parsePOSIXSingleQuoted(cmdStr)
	// On Windows host without a console attached to the mock sshd goroutine,
	// `docker.exe exec -it` rejects `-t` unless run under ConPTY; strip `-t`
	// into `-i` for the mock sshd child so `sh` inside the Linux container runs
	// interactively over the SSH channel pipes.
	if hasPTY {
		for i, a := range args {
			if a == "-it" {
				args[i] = "-i"
			}
		}
	}

	cmd := exec.Command("docker", args...)
	cmd.Stdin = ch
	cmd.Stdout = ch
	cmd.Stderr = ch.Stderr()

	exitCode := uint32(0)
	if err := cmd.Run(); err != nil {
		exitCode = 1
		if ee, ok := err.(*exec.ExitError); ok {
			exitCode = uint32(ee.ExitCode())
		}
	}
	_ = ch.CloseWrite()
	exitPayload := make([]byte, 4)
	binary.BigEndian.PutUint32(exitPayload, exitCode)
	_, _ = ch.SendRequest("exit-status", false, exitPayload)
}

func TestComposeServicesAndLocalShell(t *testing.T) {
	tmp := t.TempDir()
	composeYAML := `
services:
  web:
    container_name: demo-web
    ports:
      - "18080:80/tcp"
    volumes:
      - "./html:/usr/share/nginx/html:ro"
    restart: unless-stopped
    environment:
      TZ: Asia/Shanghai
      APP_ENV: prod
`
	if err := os.WriteFile(filepath.Join(tmp, "compose.yaml"), []byte(composeYAML), 0o644); err != nil {
		t.Fatal(err)
	}

	svcs, err := compose.ReadServices(tmp)
	if err != nil {
		t.Fatalf("ReadServices: %v", err)
	}
	if len(svcs) != 1 || svcs[0].ContainerName != "demo-web" {
		t.Fatalf("unexpected services: %+v", svcs)
	}
	if len(svcs[0].Ports) != 1 || svcs[0].Ports[0] != "18080:80" {
		t.Fatalf("unexpected ports: %+v", svcs[0].Ports)
	}
	if len(svcs[0].Volumes) != 1 || svcs[0].Restart != "unless-stopped" {
		t.Fatalf("unexpected volumes/restart: %+v", svcs[0])
	}

	var lines []string
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := dockerrun.StreamLocalShell(ctx, tmp, "echo PREBUILD_HOOK_SUCCESS", func(line string) {
		lines = append(lines, line)
	}); err != nil {
		t.Fatalf("StreamLocalShell: %v", err)
	}
	joined := strings.Join(lines, "\n")
	if !strings.Contains(joined, "PREBUILD_HOOK_SUCCESS") {
		t.Fatalf("expected hook output, got: %q", joined)
	}

	// Verify Swarm service label parsing from `docker ps --format '{{json .}}'`
	gotSvc := dockerapi.ParseSwarmServiceFromLabels("com.docker.swarm.node.id=abc,com.docker.swarm.service.name=simulator_tps-forklift-simulator,com.docker.swarm.task.id=xyz")
	if gotSvc != "simulator_tps-forklift-simulator" {
		t.Fatalf("unexpected swarm service parsed: %q", gotSvc)
	}
	if empty := dockerapi.ParseSwarmServiceFromLabels("maintainer=test,env=dev"); empty != "" {
		t.Fatalf("expected empty for non-swarm labels, got: %q", empty)
	}
}

func TestLocalConPTYStatsAndFullRecreate(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	local := target.Target{ID: "local", Name: "本机 Docker", IsLocal: true}
	if _, err := dockerrun.Run(ctx, local, "version"); err != nil {
		t.Skipf("local docker unavailable: %v", err)
	}

	cName := "poly-sandbox-alpine"
	_, _ = dockerrun.Run(ctx, local, "rm", "-f", cName)
	defer func() {
		_, _ = dockerrun.Run(context.Background(), local, "rm", "-f", cName)
	}()

	// 1. Start disposable Linux container with initial port & env
	if _, err := dockerrun.Run(ctx, local,
		"run", "-d", "--name", cName,
		"-p", "127.0.0.1:18765:80",
		"-e", "CUSTOM_KEY=v1",
		"alpine:latest", "sh", "-c", "echo LOG_LINE_1; echo LOG_LINE_2; sleep 120",
	); err != nil {
		t.Fatalf("docker run test container: %v", err)
	}

	// 2. Test Windows ConPTY interactive exec (`docker.exe exec -it`)!
	var outMu sync.Mutex
	var outBuf strings.Builder
	sess, err := dockerexec.Start(local, cName, "auto", 100, 28, func(chunk string) {
		outMu.Lock()
		outBuf.WriteString(chunk)
		outMu.Unlock()
	})
	if err != nil {
		t.Fatalf("dockerexec.Start (ConPTY): %v", err)
	}
	defer sess.Close()

	_ = sess.Resize(120, 32)
	if err := sess.Write([]byte("echo CONPTY_LINUX_OK_$(uname -s)\r")); err != nil {
		t.Fatalf("ConPTY Write: %v", err)
	}

	deadline := time.Now().Add(8 * time.Second)
	foundConPTY := false
	for time.Now().Before(deadline) {
		outMu.Lock()
		txt := outBuf.String()
		outMu.Unlock()
		if strings.Contains(txt, "CONPTY_LINUX_OK_Linux") {
			foundConPTY = true
			break
		}
		time.Sleep(150 * time.Millisecond)
	}
	_ = sess.Close()
	if !foundConPTY {
		outMu.Lock()
		got := outBuf.String()
		outMu.Unlock()
		t.Fatalf("did not receive expected ConPTY output; got:\n%s", got)
	}

	// 3. Test Stats & DiskUsage
	stats, err := dockerapi.Stats(ctx, local)
	if err != nil {
		t.Fatalf("dockerapi.Stats: %v", err)
	}
	foundStat := false
	for _, st := range stats {
		if st.Name == cName {
			foundStat = true
			break
		}
	}
	if !foundStat {
		t.Fatalf("expected %s in stats, got %+v", cName, stats)
	}

	df, err := dockerapi.DiskUsage(ctx, local)
	if err != nil || len(df) == 0 {
		t.Fatalf("dockerapi.DiskUsage: err=%v rows=%+v", err, df)
	}

	// 4. Test Inspect UserEnv delta & Full-Parameter RecreateContainer
	detail, err := dockerapi.Inspect(ctx, local, cName)
	if err != nil {
		t.Fatalf("Inspect: %v", err)
	}
	hasCustom := false
	for _, e := range detail.UserEnv {
		if e == "CUSTOM_KEY=v1" {
			hasCustom = true
		}
		if strings.HasPrefix(e, "PATH=") {
			t.Fatalf("UserEnv leaked image default PATH: %v", detail.UserEnv)
		}
	}
	if !hasCustom {
		t.Fatalf("expected CUSTOM_KEY=v1 in UserEnv, got %v", detail.UserEnv)
	}

	if err := dockerapi.RecreateContainer(ctx, local, dockerapi.RecreateRequest{
		ContainerID:   cName,
		Name:          cName,
		Image:         "alpine:latest",
		Ports:         []string{"127.0.0.1:18766:80/tcp"},
		Env:           []string{"CUSTOM_KEY=v2_updated"},
		RestartPolicy: "on-failure:2",
	}); err != nil {
		t.Fatalf("RecreateContainer: %v", err)
	}

	after, err := dockerapi.Inspect(ctx, local, cName)
	if err != nil {
		t.Fatalf("Inspect after recreate: %v", err)
	}
	if len(after.Ports) != 1 || !strings.Contains(after.Ports[0].Host, "18766") {
		t.Fatalf("expected updated port 18766, got %+v", after.Ports)
	}
	if after.RestartPolicy != "on-failure" || after.RestartMaxRetry != 2 {
		t.Fatalf("expected on-failure:2, got %s:%d", after.RestartPolicy, after.RestartMaxRetry)
	}
}

func TestSSHSandboxBuildExecAndTransfer(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()

	local := target.Target{ID: "local", Name: "本机 Docker", IsLocal: true}
	if _, err := dockerrun.Run(ctx, local, "version"); err != nil {
		t.Skipf("local docker unavailable: %v", err)
	}

	port, stopSSH := startMockLinuxDockerSSHD(t, "polytest", "s3cret!")
	defer stopSSH()

	remote := target.Target{
		ID:         "ssh-sandbox",
		Name:       "SSH沙盒节点",
		IsLocal:    false,
		ConnMethod: target.ConnSSH,
		Host:       "127.0.0.1",
		Port:       port,
		User:       "polytest",
		AuthMethod: target.AuthPassword,
		Password:   "s3cret!",
	}

	// 1. Test SSH pooled command execution (`docker version`)
	ver, err := dockerrun.Run(ctx, remote, "version", "--format", "{{.Server.Os}}")
	if err != nil || strings.TrimSpace(ver) != "linux" {
		t.Fatalf("SSH docker version failed: ver=%q err=%v", ver, err)
	}

	// 2. Test SSH Tar-Stream Remote Build (`StreamBuildSSH`)
	buildDir := t.TempDir()
	dockerfile := "FROM alpine:latest\nARG GREETING=hello\nRUN echo $GREETING > /greeting.txt\n"
	if err := os.WriteFile(filepath.Join(buildDir, "Dockerfile"), []byte(dockerfile), 0o644); err != nil {
		t.Fatal(err)
	}
	imgTag := "poly-sandbox-sshbuild:test"
	defer func() {
		_, _ = dockerrun.Run(context.Background(), local, "rmi", "-f", imgTag)
	}()

	var buildLog []string
	if err := dockerrun.StreamBuildSSH(
		ctx,
		remote,
		buildDir,
		"Dockerfile",
		imgTag,
		[]string{"--build-arg", "GREETING=omnibench2"},
		func(line string) { buildLog = append(buildLog, line) },
	); err != nil {
		t.Fatalf("StreamBuildSSH failed: %v\nlog:\n%s", err, strings.Join(buildLog, "\n"))
	}

	// 3. Test Registry-Free Cross-Node Image Transfer (`docker save | gzip -> ssh docker load`)
	var xferLines []string
	if err := dockerapi.TransferImage(ctx, local, remote, imgTag, func(line string) {
		xferLines = append(xferLines, line)
	}); err != nil {
		t.Fatalf("TransferImage failed: %v\nlines:\n%s", err, strings.Join(xferLines, "\n"))
	}
	joinedXfer := strings.Join(xferLines, "\n")
	if !strings.Contains(joinedXfer, "传输完成") {
		t.Fatalf("expected transfer completion banner, got:\n%s", joinedXfer)
	}

	// 4. Test SSH PTY Container Exec Session
	cName := "poly-sandbox-sshexec"
	_, _ = dockerrun.Run(ctx, remote, "rm", "-f", cName)
	defer func() {
		_, _ = dockerrun.Run(context.Background(), remote, "rm", "-f", cName)
	}()
	if _, err := dockerrun.Run(ctx, remote, "run", "-d", "--name", cName, imgTag, "sleep", "60"); err != nil {
		t.Fatalf("remote run: %v", err)
	}

	var mu sync.Mutex
	var sshOut strings.Builder
	sess, err := dockerexec.Start(remote, cName, "/bin/sh", 80, 24, func(chunk string) {
		mu.Lock()
		sshOut.WriteString(chunk)
		mu.Unlock()
	})
	if err != nil {
		t.Fatalf("SSH dockerexec.Start: %v", err)
	}
	defer sess.Close()

	_ = sess.Write([]byte("cat /greeting.txt && exit\n"))
	deadline := time.Now().Add(8 * time.Second)
	okSSH := false
	for time.Now().Before(deadline) {
		mu.Lock()
		s := sshOut.String()
		mu.Unlock()
		if strings.Contains(s, "omnibench2") {
			okSSH = true
			break
		}
		time.Sleep(150 * time.Millisecond)
	}
	if !okSSH {
		mu.Lock()
		s := sshOut.String()
		mu.Unlock()
		t.Fatalf("SSH exec did not output /greeting.txt ('omnibench2'), got:\n%s", s)
	}
}

// TestOfflineServerDoesNotBlockRapidSwitch verifies that dialing a hanging /
// unreachable LAN SSH server NEVER blocks switching back to local Docker or
// another reachable SSH server, and aborts immediately upon context cancel.
func TestOfflineServerDoesNotBlockRapidSwitch(t *testing.T) {
	// Create a blackhole TCP listener that accepts TCP connections and hangs
	// silently without ever sending an SSH banner (simulating a hung firewall/VPN).
	blackholeLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer blackholeLn.Close()
	go func() {
		for {
			c, err := blackholeLn.Accept()
			if err != nil {
				return
			}
			// Hold open until test ends
			go func(conn net.Conn) {
				time.Sleep(15 * time.Second)
				_ = conn.Close()
			}(c)
		}
	}()
	bhPort := blackholeLn.Addr().(*net.TCPAddr).Port

	goodPort, stopGood := startMockLinuxDockerSSHD(t, "ops", "pass123")
	defer stopGood()

	hungTarget := target.Target{
		ID:         "hung-lan",
		Name:       "离线内网机",
		ConnMethod: target.ConnSSH,
		Host:       "127.0.0.1",
		Port:       bhPort,
		User:       "root",
		AuthMethod: target.AuthPassword,
		Password:   "irrelevant",
	}
	goodTarget := target.Target{
		ID:         "good-ssh",
		Name:       "在线节点",
		ConnMethod: target.ConnSSH,
		Host:       "127.0.0.1",
		Port:       goodPort,
		User:       "ops",
		AuthMethod: target.AuthPassword,
		Password:   "pass123",
	}
	local := target.Target{ID: "local", Name: "本机 Docker", IsLocal: true}

	// Start dialing the hung LAN server
	hungCtx, cancelHung := context.WithCancel(context.Background())
	hungDone := make(chan time.Duration, 1)
	go func() {
		t0 := time.Now()
		_, _ = dockerrun.Run(hungCtx, hungTarget, "ps")
		hungDone <- time.Since(t0)
	}()

	time.Sleep(60 * time.Millisecond)

	// While hungTarget is still stuck in handshake, switch to BOTH local and
	// goodTarget, and cancel hungCtx (just as selectTargetInstant does!).
	tSwitch := time.Now()
	cancelHung()

	ctxFast, cancelFast := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancelFast()

	if _, err := dockerrun.Run(ctxFast, local, "version", "--format", "{{.Client.Version}}"); err != nil {
		t.Fatalf("local switch failed while hung server was pending: %v", err)
	}
	if _, err := dockerrun.Run(ctxFast, goodTarget, "version", "--format", "{{.Client.Version}}"); err != nil {
		t.Fatalf("good SSH switch failed while hung server was pending: %v", err)
	}
	switchElapsed := time.Since(tSwitch)
	if switchElapsed > 2*time.Second {
		t.Fatalf("switching away from hung server was blocked (%s > 2s)", switchElapsed)
	}

	abortDur := <-hungDone
	if abortDur > 500*time.Millisecond {
		t.Fatalf("hung query did not abort promptly on cancel (%s)", abortDur)
	}
}


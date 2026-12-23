package dockerrun

import (
	"context"
	"runtime"
	"testing"
	"time"
)

func TestStreamLocalShellCancelKillsProcessTree(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	go func() {
		time.Sleep(300 * time.Millisecond)
		cancel()
	}()

	cmdStr := "sleep 20"
	if runtime.GOOS == "windows" {
		// ping spawns a real child process under cmd.exe, verifying /T tree kill
		cmdStr = "ping -n 20 127.0.0.1"
	}

	start := time.Now()
	_ = StreamLocalShell(ctx, t.TempDir(), cmdStr, func(string) {})
	elapsed := time.Since(start)

	if elapsed > 4*time.Second {
		t.Fatalf("expected process tree to be killed promptly on cancel, took %v", elapsed)
	}
}

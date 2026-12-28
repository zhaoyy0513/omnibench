package singleinstance

import (
	"sync/atomic"
	"testing"
	"time"
)

func TestSameBuild(t *testing.T) {
	a := InstanceInfo{Version: "v1.4.0-dev.7", ExeSize: 100, ExeModUnix: 1700000000}
	b := a
	if !SameBuild(a, b) {
		t.Fatal("identical build metadata should match")
	}
	b.ExeModUnix++
	if SameBuild(a, b) {
		t.Fatal("different modtime should not match")
	}
	b = a
	b.Version = "v1.4.0"
	if SameBuild(a, b) {
		t.Fatal("different version should not match")
	}
}

func TestServerCheckAndActions(t *testing.T) {
	dir := t.TempDir()
	var activated atomic.Bool
	var quit atomic.Bool

	info := CurrentInfo("v1.4.0-dev.7", "2026-12-28")
	g, err := StartServer(dir, info,
		func() { activated.Store(true) },
		func() { quit.Store(true) },
	)
	if err != nil {
		t.Fatalf("StartServer: %v", err)
	}
	defer g.Close()

	live, ok := CheckExisting(dir)
	if !ok {
		t.Fatal("expected existing server to be alive")
	}
	if live.Version != "v1.4.0-dev.7" {
		t.Fatalf("version = %q, want v1.4.0-dev.7", live.Version)
	}

	if err := SendAction(live.Port, live.Token, "activate"); err != nil {
		t.Fatalf("activate: %v", err)
	}
	if err := SendAction(live.Port, live.Token, "quit"); err != nil {
		t.Fatalf("quit: %v", err)
	}

	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) && (!activated.Load() || !quit.Load()) {
		time.Sleep(15 * time.Millisecond)
	}
	if !activated.Load() {
		t.Fatal("activate callback was not invoked")
	}
	if !quit.Load() {
		t.Fatal("quit callback was not invoked")
	}
}

package services

import (
	"strings"
	"testing"
)

func TestBuildComposeArgsUp(t *testing.T) {
	args := buildComposeArgs("up", `D:\proj`, "compose.yaml", "web,db", true)
	joined := strings.Join(args, " ")
	for _, want := range []string{"compose", "-f", "compose.yaml", "up", "-d", "web", "db"} {
		if !strings.Contains(joined, want) {
			t.Errorf("args %v missing %q", args, want)
		}
	}
}

func TestBuildComposeArgsDownNoServices(t *testing.T) {
	args := buildComposeArgs("down", "/x", "compose.yaml", "", false)
	if !strings.Contains(strings.Join(args, " "), " down") {
		t.Errorf("args %v missing down", args)
	}
	for _, a := range args {
		if a == "-d" {
			t.Errorf("down must not carry -d: %v", args)
		}
	}
}

func TestBuildComposeArgsRejectsUnknownAction(t *testing.T) {
	defer func() {
		if r := recover(); r == nil {
			t.Fatal("expected panic for unknown action")
		}
	}()
	_ = buildComposeArgs("rm -rf /", "/x", "compose.yaml", "", false)
}

func TestSplitComposeServices(t *testing.T) {
	got := splitComposeServices("web, db ,,web")
	if len(got) != 2 || got[0] != "web" || got[1] != "db" {
		t.Fatalf("got %+v", got)
	}
}

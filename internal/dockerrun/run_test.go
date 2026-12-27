package dockerrun

import (
	"context"
	"errors"
	"testing"

	"omnibench/internal/target"
)

func TestLocalCommandUsesResolvedDockerExecutable(t *testing.T) {
	old := resolveDockerCLI
	defer func() { resolveDockerCLI = old }()
	want := `D:\develop\docker\resources\bin\docker.exe`
	resolveDockerCLI = func() (string, error) { return want, nil }

	cmd, err := localCommand(context.Background(), target.Target{IsLocal: true}, []string{"ps", "-a"})
	if err != nil {
		t.Fatal(err)
	}
	if cmd.Path != want {
		t.Fatalf("command path = %q, want %q", cmd.Path, want)
	}
}

func TestLocalCommandReportsDockerResolutionFailure(t *testing.T) {
	old := resolveDockerCLI
	defer func() { resolveDockerCLI = old }()
	missing := errors.New("docker CLI missing")
	resolveDockerCLI = func() (string, error) { return "", missing }

	_, err := localCommand(context.Background(), target.Target{IsLocal: true}, []string{"ps"})
	if !errors.Is(err, missing) {
		t.Fatalf("error = %v, want wrapped %v", err, missing)
	}
}

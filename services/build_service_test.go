package services

import (
	"os"
	"path/filepath"
	"testing"
)

func TestEnsureJarBuildArg(t *testing.T) {
	// Empty BuildArgsText + Dockerfile declares ARG JAR_FILE -> auto-inject!
	got, changed := ensureJarBuildArg("", "rcs-error-1.0.2.jar", true)
	if !changed || got != "JAR_FILE=rcs-error-1.0.2.jar" {
		t.Fatalf("expected auto-injected JAR_FILE, got %q (changed=%v)", got, changed)
	}

	// Existing JAR_FILE -> update to latest jar
	got, changed = ensureJarBuildArg("ENV=prod\nJAR_FILE=old.jar", "rcs-error-1.0.2.jar", true)
	if !changed || got != "ENV=prod\nJAR_FILE=rcs-error-1.0.2.jar" {
		t.Fatalf("expected updated JAR_FILE, got %q (changed=%v)", got, changed)
	}

	// Dockerfile does NOT declare ARG JAR_FILE and BuildArgsText is empty -> no-op
	got, changed = ensureJarBuildArg("", "rcs-error-1.0.2.jar", false)
	if changed || got != "" {
		t.Fatalf("expected no-op, got %q (changed=%v)", got, changed)
	}
}

func TestDockerfileDeclaresArg(t *testing.T) {
	dir := t.TempDir()
	df := filepath.Join(dir, "Dockerfile")
	_ = os.WriteFile(df, []byte("FROM eclipse-temurin:21-jdk-alpine\nARG JAR_FILE\nADD target/${JAR_FILE} /rcs/error.jar\n"), 0o644)
	if !dockerfileDeclaresArg(df, "JAR_FILE") {
		t.Fatal("expected dockerfileDeclaresArg to detect ARG JAR_FILE")
	}
	if dockerfileDeclaresArg(df, "OTHER_ARG") {
		t.Fatal("did not expect OTHER_ARG")
	}
}

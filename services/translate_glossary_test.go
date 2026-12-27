package services

import (
	"strings"
	"testing"

	"omnibench/internal/settings"
)

func TestGlossaryPromptIncludesOnlyMatchingTerms(t *testing.T) {
	entries := []settings.TranslateGlossaryEntry{
		{Term: "k8s", Translation: "Kubernetes"},
		{Term: "Pod", Translation: "容器组"},
		{Term: "蓝绿发布", Translation: "Blue-Green Deployment"},
	}

	// Case-insensitive matching: "Deploy k8s pods" hits k8s but not the exact "Pod"? It does
	// contain "pods" — substring matching intentionally hits it too.
	p := glossaryPromptFor(entries, "Deploy k8s pods")
	if !strings.Contains(p, "k8s → Kubernetes") {
		t.Fatalf("prompt should pin k8s, got: %q", p)
	}
	if !strings.Contains(p, "Pod → 容器组") {
		t.Fatalf("substring match should include Pod, got: %q", p)
	}
	if strings.Contains(p, "蓝绿发布") {
		t.Fatalf("non-occurring term should be excluded, got: %q", p)
	}

	// No matching terms at all -> no prompt block.
	if got := glossaryPromptFor(entries, "nothing relevant here"); got != "" {
		t.Fatalf("want empty prompt for non-matching text, got %q", got)
	}

	// Empty glossary -> empty prompt.
	if got := glossaryPromptFor(nil, "k8s"); got != "" {
		t.Fatalf("nil glossary should yield empty prompt, got %q", got)
	}
}

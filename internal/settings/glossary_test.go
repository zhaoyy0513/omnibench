package settings

import (
	"path/filepath"
	"testing"
)

func newGlossaryTestStore(t *testing.T) *Store {
	t.Helper()
	dir := t.TempDir()
	return &Store{dir: dir, path: filepath.Join(dir, "settings.json")}
}

func TestSetTranslateGlossaryNormalizesAndPersists(t *testing.T) {
	s := newGlossaryTestStore(t)

	got, err := s.SetTranslateGlossary([]TranslateGlossaryEntry{
		{Term: " K8s ", Translation: " Kubernetes "},
		{Term: "k8s", Translation: "duplicate-should-drop"}, // same term (case-insensitive) as first
		{Term: "", Translation: "ignored-empty-term"},
		{Term: "   ", Translation: "ignored-blank-term"},
		{Term: "Pod", Translation: ""}, // empty translation -> dropped
		{Term: "Pod", Translation: "容器组"},
	})
	if err != nil {
		t.Fatalf("SetTranslateGlossary returned error: %v", err)
	}
	if len(got) != 2 {
		t.Fatalf("want 2 normalized entries, got %d: %+v", len(got), got)
	}
	if got[0].Term != "K8s" || got[0].Translation != "Kubernetes" {
		t.Fatalf("entry0 = %+v, want trimmed K8s->Kubernetes", got[0])
	}
	if got[1].Term != "Pod" || got[1].Translation != "容器组" {
		t.Fatalf("entry1 = %+v, want Pod->容器组", got[1])
	}

	// Persistence: a fresh store over the same dir must see the saved glossary.
	dir := s.dir
	s2 := &Store{dir: dir, path: filepath.Join(dir, "settings.json")}
	if err := s2.load(); err != nil {
		t.Fatalf("reload settings.json: %v", err)
	}
	d, err := s2.Get()
	if err != nil {
		t.Fatalf("Get after reload: %v", err)
	}
	if len(d.TranslateGlossary) != 2 {
		t.Fatalf("persisted glossary has %d entries, want 2: %+v", len(d.TranslateGlossary), d.TranslateGlossary)
	}
	if d.TranslateGlossary[0].Term != "K8s" {
		t.Fatalf("persisted entry0 = %+v", d.TranslateGlossary[0])
	}

	// Clearing works too.
	if _, err := s.SetTranslateGlossary(nil); err != nil {
		t.Fatalf("clear glossary: %v", err)
	}
	d, _ = s.Get()
	if len(d.TranslateGlossary) != 0 {
		t.Fatalf("glossary should be empty after clearing, got %+v", d.TranslateGlossary)
	}
}

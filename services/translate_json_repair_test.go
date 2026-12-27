package services

import (
	"strings"
	"testing"
)

func TestJSONRepairSystemPromptContent(t *testing.T) {
	p := jsonRepairSystemPrompt
	if !strings.Contains(p, "只输出") || !strings.Contains(p, "JSON") {
		t.Fatalf("system prompt must demand JSON-only output, got: %q", p)
	}
	if !strings.Contains(p, "修复") {
		t.Fatalf("system prompt must mention repairing, got: %q", p)
	}
}

func TestCleanRepairedJSONStripsFenceAndWhitespace(t *testing.T) {
	// ```json fenced output (what AI models typically return)
	out, err := cleanRepairedJSON("```json\n{\"a\": 1}\n```")
	if err != nil {
		t.Fatalf("fenced valid JSON should clean cleanly: %v", err)
	}
	if out != "{\"a\": 1}" {
		t.Fatalf("want raw JSON without fence, got %q", out)
	}

	// Bare fence without language header
	out, err = cleanRepairedJSON("```\n[1, 2]\n```")
	if err != nil {
		t.Fatalf("bare fence should strip: %v", err)
	}
	if out != "[1, 2]" {
		t.Fatalf("want [1, 2], got %q", out)
	}

	// No fence at all, plain whitespace padding
	out, err = cleanRepairedJSON("  {\"ok\": true}  \n")
	if err != nil {
		t.Fatalf("plain JSON should pass: %v", err)
	}
	if out != "{\"ok\": true}" {
		t.Fatalf("want trimmed JSON, got %q", out)
	}
}

func TestCleanRepairedJSONRejectsInvalidOutput(t *testing.T) {
	// AI returned garbage that is still not JSON — must be rejected, not saved.
	if _, err := cleanRepairedJSON("抱歉，我无法修复这段 JSON"); err == nil {
		t.Fatalf("non-JSON prose must be rejected with an error")
	}
	if _, err := cleanRepairedJSON("{\"a\": 1,}"); err == nil {
		t.Fatalf("still-broken JSON (trailing comma) must be rejected")
	}
}

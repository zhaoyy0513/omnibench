package sysutil

import (
	"testing"
)

func TestFormatJSON(t *testing.T) {
	out, err := FormatJSON(`{"a":1,"b":[2,3]}`)
	if err != nil {
		t.Fatal(err)
	}
	want := "{\n    \"a\": 1,\n    \"b\": [\n        2,\n        3\n    ]\n}"
	if out != want {
		t.Fatalf("got %q want %q", out, want)
	}
	if _, err := FormatJSON("{bad"); err == nil {
		t.Fatal("expected error for invalid JSON")
	}
}

func TestValidateYAML(t *testing.T) {
	if err := ValidateYAML("a: 1\nb:\n  - x\n"); err != nil {
		t.Fatalf("valid yaml rejected: %v", err)
	}
	if err := ValidateYAML("a: [1\n"); err == nil {
		t.Fatal("invalid yaml accepted")
	}
}

func TestDescribeCron(t *testing.T) {
	// Exact strings are pinned so regressions in wording are caught.
	cases := map[string]string{
		"0 9 * * 1-5":  "9 时第 0 分，每周 周一、周二、周三、周四、周五",
		"*/5 * * * *":  "每小时第 0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55 分钟",
		"30 2 1 * *":   "2 时第 30 分，每月 1 日",
		"0 0 * * 0":    "0 时第 0 分，每周 周日",
		"15 10 1 1 *":  "10 时第 15 分，1 月 1 日",
		"* * * * *":    "每分钟",
	}
	for expr, want := range cases {
		got, err := DescribeCron(expr)
		if err != nil {
			t.Errorf("%s: %v", expr, err)
			continue
		}
		if got != want {
			t.Errorf("%s: got %q want %q", expr, got, want)
		}
	}
	if _, err := DescribeCron("bad"); err == nil {
		t.Fatal("expected error for bad cron")
	}
}

func TestNextCronRuns(t *testing.T) {
	runs, err := NextCronRuns("*/5 * * * *", 3)
	if err != nil {
		t.Fatal(err)
	}
	if len(runs) != 3 {
		t.Fatalf("want 3 runs, got %d", len(runs))
	}
	for i := 1; i < len(runs); i++ {
		if !runs[i].After(runs[i-1]) {
			t.Fatalf("runs not ascending: %+v", runs)
		}
	}
}

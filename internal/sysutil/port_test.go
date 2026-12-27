package sysutil

import (
	"runtime"
	"testing"
)

func TestParseNetstatLine(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("windows-only parser")
	}
	line := "  TCP    0.0.0.0:8080           0.0.0.0:0              LISTENING       1234"
	e, ok := parseNetstatLine(line)
	if !ok {
		t.Fatalf("line not parsed: %q", line)
	}
	if e.Port != 8080 || e.PID != 1234 || e.Protocol != "TCP" || e.State != "LISTENING" {
		t.Fatalf("entry = %+v", e)
	}
	if _, ok := parseNetstatLine("garbage"); ok {
		t.Fatal("garbage should not parse")
	}
	// IPv6 [::]:135
	line6 := "  TCP    [::]:135               [::]:0                 LISTENING       567"
	e, ok = parseNetstatLine(line6)
	if !ok || e.Port != 135 || e.PID != 567 {
		t.Fatalf("ipv6 entry = %+v ok=%v", e, ok)
	}
}

func TestParseTasklistLine(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("windows-only parser")
	}
	// "Image Name","PID","Session Name","Session#","Mem Usage"
	line := `"java.exe","1234","Console","1","123,456 K"`
	p, err := parseTasklistCSVLine(line)
	if err != nil {
		t.Fatal(err)
	}
	if p.Name != "java.exe" || p.PID != 1234 || p.Memory != "123,456 K" {
		t.Fatalf("proc = %+v", p)
	}
}

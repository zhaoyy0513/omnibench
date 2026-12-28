package sftpclient

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestJoinRemotePath(t *testing.T) {
	cases := []struct{ base, name, want string }{
		{"/var/www", "app.log", "/var/www/app.log"},
		{"/var/www/", "app.log", "/var/www/app.log"},
		{"/", "etc", "/etc"},
		{"/var/www", "..", "/var"},
		{"/var/www/conf", ".", "/var/www/conf"},
		{"/var/www/conf", "../..", "/var"},
	}
	for _, c := range cases {
		if got := JoinRemotePath(c.base, c.name); got != c.want {
			t.Errorf("Join(%q,%q) = %q want %q", c.base, c.name, got, c.want)
		}
	}
}

func TestParseLSAttrs(t *testing.T) {
	attrs := map[string]string{
		"drwxr-xr-x  2 root     root      4096 Dec 26 10:00 .":   "dir",
		"-rw-r--r--  1 root     root       123 Dec 26 10:00 a.txt": "file",
		"lrwxrwxrwx  1 root     root         7 Dec 26 10:00 l -> /bin": "link",
	}
	for line, kind := range attrs {
		got := classifyLSLine(line)
		if got != kind {
			t.Errorf("classify(%q) = %q want %q", line, got, kind)
		}
	}
}

func TestLocalTempTransferPath(t *testing.T) {
	p := LocalTempTransferPath("app.log")
	if filepath.Base(p) != "app.log" {
		t.Fatalf("base = %q", filepath.Base(p))
	}
	if runtime.GOOS == "windows" && !filepath.IsAbs(p) {
		t.Fatalf("not absolute: %q", p)
	}
	for _, tc := range []struct{ in, want string }{
		{`C:\foo\bar\report.txt`, "report.txt"},
		{"../../etc/passwd", "passwd"},
		{"", "download"},
		{"..", "download"},
		{".", "download"},
	} {
		got := filepath.Base(LocalTempTransferPath(tc.in))
		if got != tc.want {
			t.Errorf("LocalTempTransferPath(%q) base = %q, want %q", tc.in, got, tc.want)
		}
	}
	_ = os.RemoveAll(filepath.Dir(p))
}

func TestRemoveRejectsDangerousPaths(t *testing.T) {
	c := New(nil)
	for _, bad := range []string{"", "   ", "/", "///", ".", "..", "/a/.."} {
		if err := c.Remove(context.Background(), "any", bad, true); err == nil {
			t.Errorf("Remove(%q) expected error, got nil", bad)
		}
	}
}

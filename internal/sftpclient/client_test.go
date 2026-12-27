package sftpclient

import (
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
	_ = os.RemoveAll(filepath.Dir(p))
}

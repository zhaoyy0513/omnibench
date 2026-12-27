package wallpaper

import (
	"os"
	"path/filepath"
	"testing"
)

func writeLibFile(t *testing.T, dir, name string, content []byte) string {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, name), content, 0o644); err != nil {
		t.Fatal(err)
	}
	return filepath.Join(dir, name)
}

func TestFindDuplicateMatchesIdenticalContent(t *testing.T) {
	dir := t.TempDir()
	content := []byte("same-image-bytes")
	want := writeLibFile(t, dir, "wallpaper-a.jpg", content)

	got, found, err := FindDuplicate(dir, content)
	if err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	if !found || got != want {
		t.Fatalf("found=%v path=%s, 期望 true %s", found, got, want)
	}
}

func TestFindDuplicateFindsRenamedFile(t *testing.T) {
	dir := t.TempDir()
	content := []byte("identical-content")
	want := writeLibFile(t, dir, "user-renamed-this.png", content)

	got, found, err := FindDuplicate(dir, content)
	if err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	if !found || got != want {
		t.Fatalf("重命名后的文件也必须命中: found=%v path=%s", found, got)
	}
}

func TestFindDuplicateIgnoresDifferentContent(t *testing.T) {
	dir := t.TempDir()
	writeLibFile(t, dir, "other.jpg", []byte("totally-different-bytes"))

	_, found, err := FindDuplicate(dir, []byte("new-content"))
	if err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	if found {
		t.Fatal("内容不同不应命中")
	}
}

func TestFindDuplicateIgnoresDifferentSize(t *testing.T) {
	dir := t.TempDir()
	content := []byte("image-bytes-1234")
	bigger := append(bytesClone(content), 0x00) // 同前缀但大小不同
	writeLibFile(t, dir, "bigger.jpg", bigger)

	_, found, err := FindDuplicate(dir, content)
	if err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	if found {
		t.Fatal("大小不同的文件不应命中")
	}
}

func TestFindDuplicateSkipsNonImageFiles(t *testing.T) {
	dir := t.TempDir()
	writeLibFile(t, dir, "notes.txt", []byte("image-bytes-1234"))

	_, found, err := FindDuplicate(dir, []byte("image-bytes-1234"))
	if err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	if found {
		t.Fatal("非图片扩展名的文件不应参与比对")
	}
}

func TestFindDuplicateEmptyDir(t *testing.T) {
	_, found, err := FindDuplicate(t.TempDir(), []byte("anything"))
	if err != nil || found {
		t.Fatalf("空目录: found=%v err=%v, 期望 false nil", found, err)
	}
}

func bytesClone(b []byte) []byte {
	out := make([]byte, len(b))
	copy(out, b)
	return out
}

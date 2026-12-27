package services

import (
	"encoding/base64"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func testSettingsSvc() *SettingsService {
	return &SettingsService{}
}

func dataURLFor(mime string, raw []byte) string {
	return "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(raw)
}

func libFileNames(t *testing.T, dir string) []string {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	names := make([]string, 0, len(entries))
	for _, e := range entries {
		names = append(names, e.Name())
	}
	return names
}

func TestSaveWallpaperToLibraryConvertsOpaqueWebpToJpeg(t *testing.T) {
	dir := t.TempDir()
	svc := testSettingsSvc()
	raw, err := os.ReadFile(filepath.Join("..", "internal", "wallpaper", "testdata", "tiny-lossless.webp"))
	if err != nil {
		t.Fatal(err)
	}

	res, err := svc.SaveWallpaperToLibrary(dataURLFor("image/webp", raw), "wallhaven-abc", dir)
	if err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	if res.Duplicated {
		t.Fatal("首次保存不应命中去重")
	}
	if !res.Converted {
		t.Fatal("webp 应被转换，converted=false")
	}
	if !strings.HasSuffix(res.FileName, ".jpg") {
		t.Fatalf("FileName=%s, 期望 .jpg 后缀", res.FileName)
	}
	if !strings.HasPrefix(res.FileName, "wallhaven-abc-") {
		t.Fatalf("FileName=%s, 期望 标题-哈希 命名", res.FileName)
	}
	// 实际落盘内容必须是 jpeg
	onDisk, err := os.ReadFile(res.Path)
	if err != nil {
		t.Fatal(err)
	}
	if kind := http.DetectContentType(onDisk); kind != "image/jpeg" {
		t.Fatalf("落盘格式=%s, 期望 image/jpeg", kind)
	}
}

func TestSaveWallpaperToLibraryRejectsDuplicateContent(t *testing.T) {
	dir := t.TempDir()
	svc := testSettingsSvc()
	raw, err := os.ReadFile(filepath.Join("..", "internal", "wallpaper", "testdata", "tiny-lossy.webp"))
	if err != nil {
		t.Fatal(err)
	}

	first, err := svc.SaveWallpaperToLibrary(dataURLFor("image/webp", raw), "wallpaper-a", dir)
	if err != nil {
		t.Fatalf("first save err: %v", err)
	}
	// 同一内容、不同标题再存一次 → 必须命中去重，不产生新文件
	second, err := svc.SaveWallpaperToLibrary(dataURLFor("image/webp", raw), "wallpaper-b-different-title", dir)
	if err != nil {
		t.Fatalf("second save err: %v", err)
	}
	if !second.Duplicated {
		t.Fatal("相同内容二次保存必须 Duplicated=true")
	}
	if second.Path != first.Path {
		t.Fatalf("second.Path=%s, 期望指向已存在文件 %s", second.Path, first.Path)
	}
	names := libFileNames(t, dir)
	if len(names) != 1 {
		t.Fatalf("图库文件数=%d (%v), 期望仅 1 个", len(names), names)
	}
}

func TestSaveWallpaperToLibraryDedupFindsUserRenamedFile(t *testing.T) {
	dir := t.TempDir()
	svc := testSettingsSvc()
	raw, err := os.ReadFile(filepath.Join("..", "internal", "wallpaper", "testdata", "tiny-lossless.webp"))
	if err != nil {
		t.Fatal(err)
	}

	first, err := svc.SaveWallpaperToLibrary(dataURLFor("image/webp", raw), "orig", dir)
	if err != nil {
		t.Fatal(err)
	}
	renamed := filepath.Join(dir, "my-favorite-renamed.jpg")
	if err := os.Rename(first.Path, renamed); err != nil {
		t.Fatal(err)
	}
	second, err := svc.SaveWallpaperToLibrary(dataURLFor("image/webp", raw), "orig", dir)
	if err != nil {
		t.Fatal(err)
	}
	if !second.Duplicated || second.Path != renamed {
		t.Fatalf("重命名后仍需命中: Duplicated=%v Path=%s want %s", second.Duplicated, second.Path, renamed)
	}
	if names := libFileNames(t, dir); len(names) != 1 {
		t.Fatalf("图库文件数=%d, 期望 1", len(names))
	}
}

func TestSaveWallpaperToLibraryKeepsAnimatedWebpBytes(t *testing.T) {
	dir := t.TempDir()
	svc := testSettingsSvc()
	raw, err := os.ReadFile(filepath.Join("..", "internal", "wallpaper", "testdata", "tiny-animated.webp"))
	if err != nil {
		t.Fatal(err)
	}

	res, err := svc.SaveWallpaperToLibrary(dataURLFor("image/webp", raw), "anim", dir)
	if err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	if res.Converted {
		t.Fatal("动图 webp 解码失败应原样保留，converted=false")
	}
	if !strings.HasSuffix(res.FileName, ".webp") {
		t.Fatalf("FileName=%s, 期望 .webp", res.FileName)
	}
	onDisk, err := os.ReadFile(res.Path)
	if err != nil {
		t.Fatal(err)
	}
	if string(onDisk) != string(raw) {
		t.Fatal("动图 webp 必须逐字节保留")
	}
}

func TestSaveWallpaperToLibraryJpegPassthrough(t *testing.T) {
	dir := t.TempDir()
	svc := testSettingsSvc()

	var raw = []byte{0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 'J', 'F', 'I', 'F', 0x00, 1, 2, 3, 4, 5, 0xFF, 0xD9}
	res, err := svc.SaveWallpaperToLibrary(dataURLFor("image/jpeg", raw), "photo", dir)
	if err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	if res.Converted {
		t.Fatal("jpeg 不应被重新编码")
	}
	if !strings.HasSuffix(res.FileName, ".jpg") {
		t.Fatalf("FileName=%s, 期望 .jpg", res.FileName)
	}
	onDisk, err := os.ReadFile(res.Path)
	if err != nil {
		t.Fatal(err)
	}
	if string(onDisk) != string(raw) {
		t.Fatal("jpeg 字节必须原样落盘")
	}
}

func TestSaveWallpaperToLibrarySameTitleDifferentContentBothSaved(t *testing.T) {
	dir := t.TempDir()
	svc := testSettingsSvc()
	a, err := os.ReadFile(filepath.Join("..", "internal", "wallpaper", "testdata", "tiny-lossless.webp"))
	if err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(filepath.Join("..", "internal", "wallpaper", "testdata", "tiny-alpha-lossy.webp"))
	if err != nil {
		t.Fatal(err)
	}

	first, err := svc.SaveWallpaperToLibrary(dataURLFor("image/webp", a), "same-title", dir)
	if err != nil {
		t.Fatal(err)
	}
	second, err := svc.SaveWallpaperToLibrary(dataURLFor("image/webp", b), "same-title", dir)
	if err != nil {
		t.Fatal(err)
	}
	if second.Duplicated {
		t.Fatal("内容不同不应误判为重复")
	}
	if second.Path == first.Path {
		t.Fatal("不同内容同名标题必须得到不同文件名")
	}
	if names := libFileNames(t, dir); len(names) != 2 {
		t.Fatalf("图库文件数=%d (%v), 期望 2", len(names), names)
	}
}

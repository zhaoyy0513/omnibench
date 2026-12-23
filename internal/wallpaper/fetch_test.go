package wallpaper

import (
	"bytes"
	"context"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func makeTestPNG(t *testing.T, w, h int, c color.RGBA) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.Set(x, y, c)
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("encode png: %v", err)
	}
	return buf.Bytes()
}

func TestFetchLocalDirAvoidsImmediateRepeat(t *testing.T) {
	dir := t.TempDir()
	f1 := filepath.Join(dir, "a.png")
	f2 := filepath.Join(dir, "b.png")
	if err := os.WriteFile(f1, makeTestPNG(t, 16, 9, color.RGBA{R: 255, A: 255}), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(f2, makeTestPNG(t, 32, 18, color.RGBA{G: 255, A: 255}), 0o644); err != nil {
		t.Fatal(err)
	}

	res, err := Fetch(context.Background(), "local_dir", dir, "", f1)
	if err != nil {
		t.Fatalf("Fetch local_dir failed: %v", err)
	}
	if res.Ref != f2 {
		t.Fatalf("expected non-repeating %s, got %s", f2, res.Ref)
	}
	if res.Resolution != "32×18" {
		t.Fatalf("expected 32×18 resolution, got %q", res.Resolution)
	}
	if !strings.HasPrefix(res.DataURL, "data:image/png;base64,") {
		t.Fatalf("unexpected dataUrl prefix: %.40s", res.DataURL)
	}
}

func TestFetchCustomURLDirectAndJSON(t *testing.T) {
	pngBytes := makeTestPNG(t, 20, 10, color.RGBA{B: 255, A: 255})
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/img.png":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(pngBytes)
		case "/json":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"code": 200,
				"data": map[string]any{
					"imgurl": srv.URL + "/img.png",
				},
			})
		}
	}))
	defer srv.Close()

	res1, err := Fetch(context.Background(), "custom", "", srv.URL+"/img.png", "")
	if err != nil {
		t.Fatalf("custom direct failed: %v", err)
	}
	if res1.Resolution != "20×10" {
		t.Fatalf("expected 20×10, got %q", res1.Resolution)
	}

	res2, err := Fetch(context.Background(), "custom", "", srv.URL+"/json", "")
	if err != nil {
		t.Fatalf("custom json failed: %v", err)
	}
	if res2.Resolution != "20×10" || !strings.HasPrefix(res2.DataURL, "data:image/png;base64,") {
		t.Fatalf("unexpected json result: res=%q prefix=%.30s", res2.Resolution, res2.DataURL)
	}
}

package wallpaper

import (
	"bytes"
	"image"
	"image/gif"
	"image/jpeg"
	"image/png"
	"net/http"
	"os"
	"path/filepath"
	"testing"
)

func fixtureBytes(t *testing.T, name string) []byte {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("testdata", name))
	if err != nil {
		t.Fatalf("读取测试夹具 %s 失败: %v", name, err)
	}
	return raw
}

func assertKind(t *testing.T, raw []byte, want string) {
	t.Helper()
	if got := http.DetectContentType(raw); got != want {
		t.Fatalf("输出格式 = %s, 期望 %s", got, want)
	}
}

func TestNormalizeForLibraryOpaqueWebpBecomesJpeg(t *testing.T) {
	raw := fixtureBytes(t, "tiny-lossless.webp")
	out, ext, converted, err := NormalizeForLibrary(raw)
	if err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	if !converted {
		t.Fatal("期望 webp 被转换，converted=false")
	}
	if ext != ".jpg" {
		t.Fatalf("ext = %s, 期望 .jpg", ext)
	}
	assertKind(t, out, "image/jpeg")
}

func TestNormalizeForLibraryTransparentWebpBecomesPng(t *testing.T) {
	raw := fixtureBytes(t, "tiny-alpha-lossy.webp")
	out, ext, converted, err := NormalizeForLibrary(raw)
	if err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	if !converted {
		t.Fatal("期望 webp 被转换，converted=false")
	}
	if ext != ".png" {
		t.Fatalf("ext = %s, 期望 .png（带透明通道）", ext)
	}
	assertKind(t, out, "image/png")
}

func TestNormalizeForLibraryAnimatedWebpKeptAsIs(t *testing.T) {
	raw := fixtureBytes(t, "tiny-animated.webp")
	out, ext, converted, err := NormalizeForLibrary(raw)
	if err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	if converted {
		t.Fatal("无法解码的 webp 应原样保留，converted=true 不符合预期")
	}
	if ext != ".webp" {
		t.Fatalf("ext = %s, 期望 .webp", ext)
	}
	if !bytes.Equal(out, raw) {
		t.Fatal("兜底路径必须逐字节保留原始数据")
	}
}

func TestNormalizeForLibraryPassthroughStdFormats(t *testing.T) {
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 4, 4)), nil); err != nil {
		t.Fatal(err)
	}
	jpegBytes := bytes.Clone(buf.Bytes())

	buf.Reset()
	if err := png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 4, 4))); err != nil {
		t.Fatal(err)
	}
	pngBytes := bytes.Clone(buf.Bytes())

	buf.Reset()
	if err := gif.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 4, 4)), nil); err != nil {
		t.Fatal(err)
	}
	gifBytes := bytes.Clone(buf.Bytes())

	cases := []struct {
		name string
		raw  []byte
		want string
	}{
		{"jpeg", jpegBytes, ".jpg"},
		{"png", pngBytes, ".png"},
		{"gif", gifBytes, ".gif"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			out, ext, converted, err := NormalizeForLibrary(tc.raw)
			if err != nil {
				t.Fatalf("unexpected err: %v", err)
			}
			if converted || !bytes.Equal(out, tc.raw) || ext != tc.want {
				t.Fatalf("passthrough 失败: converted=%v ext=%s bytesChanged=%v (want ext=%s)",
					converted, ext, !bytes.Equal(out, tc.raw), tc.want)
			}
		})
	}
}

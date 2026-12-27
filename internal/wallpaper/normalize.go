package wallpaper

import (
	"bytes"
	"image"
	"image/jpeg"
	"image/png"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	xwebp "golang.org/x/image/webp"
)

// normalizeJPEGQuality balances wallpaper visual quality against library disk
// usage when re-encoding webp sources into JPEG.
const normalizeJPEGQuality = 90

// NormalizeForLibrary converts wallpaper bytes into a gallery-friendly format
// so every file saved into the local library stays usable regardless of the
// source format: webp images are re-encoded as JPEG (fully opaque) or PNG
// (with transparency); anything that cannot be decoded (e.g. animated webp)
// is returned unchanged so it still renders fine inside the app.
//
// It reports the file extension matching the returned bytes and whether a
// conversion happened.
func NormalizeForLibrary(raw []byte) (out []byte, ext string, converted bool, err error) {
	if http.DetectContentType(raw) != "image/webp" {
		return raw, sniffExt(raw), false, nil
	}

	img, decodeErr := xwebp.Decode(bytes.NewReader(raw))
	if decodeErr != nil {
		// Animated / unsupported webp variants cannot be re-encoded here, but
		// the bytes themselves remain fully usable inside the app: keep them.
		return raw, ".webp", false, nil
	}

	if hasVisibleAlpha(img) {
		var buf bytes.Buffer
		if encodeErr := png.Encode(&buf, img); encodeErr != nil {
			return raw, ".webp", false, nil
		}
		return buf.Bytes(), ".png", true, nil
	}

	var buf bytes.Buffer
	if encodeErr := jpeg.Encode(&buf, img, &jpeg.Options{Quality: normalizeJPEGQuality}); encodeErr != nil {
		return raw, ".webp", false, nil
	}
	return buf.Bytes(), ".jpg", true, nil
}

// hasVisibleAlpha reports whether any pixel of img is not fully opaque, so the
// image must be stored in a format that keeps transparency (PNG).
func hasVisibleAlpha(img image.Image) bool {
	b := img.Bounds()
	for y := b.Min.Y; y < b.Max.Y; y++ {
		for x := b.Min.X; x < b.Max.X; x++ {
			if _, _, _, a := img.At(x, y).RGBA(); a < 0xFFFF {
				return true
			}
		}
	}
	return false
}

// FindDuplicate scans dir for an existing image file whose bytes are exactly
// identical to content, so re-saving the same picture never creates a second
// copy even if the user renamed files manually. Only files whose size matches
// content are hashed, keeping the scan cheap for large libraries.
func FindDuplicate(dir string, content []byte) (string, bool, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return "", false, err
	}
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		switch strings.ToLower(filepath.Ext(e.Name())) {
		case ".png", ".jpg", ".jpeg", ".webp", ".gif":
		default:
			continue
		}
		info, infoErr := e.Info()
		if infoErr != nil || info.Size() != int64(len(content)) {
			continue
		}
		existing, readErr := os.ReadFile(filepath.Join(dir, e.Name()))
		if readErr != nil || !bytes.Equal(existing, content) {
			continue
		}
		return filepath.Join(dir, e.Name()), true, nil
	}
	return "", false, nil
}

func sniffExt(raw []byte) string {
	switch http.DetectContentType(raw) {
	case "image/png":
		return ".png"
	case "image/jpeg":
		return ".jpg"
	case "image/gif":
		return ".gif"
	}
	return ".jpg"
}

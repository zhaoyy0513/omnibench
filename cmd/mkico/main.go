// 图标生成工具: 从源立绘聚焦人物头像区域, 采用 4x 超采样超椭圆圆角 (Squircle)
// + 柔和樱粉高光微描边生成:
//   1. build/icon.ico (多尺寸透明圆角 Windows 任务栏/窗口图标)
//   2. frontend/public/brand-avatar.png (应用内左上角高清头像徽章)
package main

import (
	"bufio"
	"encoding/binary"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"math"
	"os"

	xdraw "golang.org/x/image/draw"
)

var sizes = []int{16, 24, 32, 48, 64, 128, 256}

func main() {
	srcPath := `D:\person\zled\樱花咖啡馆里的兔耳少女.png`
	icoOutPath := `build\icon.ico`
	avatarOutPath := `frontend\public\brand-avatar.png`

	f, err := os.Open(srcPath)
	if err != nil {
		panic(err)
	}
	defer f.Close()
	src, err := png.Decode(bufio.NewReader(f))
	if err != nil {
		panic(err)
	}

	// 聚焦头部、五官、樱花发饰与兔耳根部 (占原图 74% 边长, 中心偏右上一点点对准脸部)
	sb := src.Bounds()
	minSide := sb.Dx()
	if sb.Dy() < minSide {
		minSide = sb.Dy()
	}
	cropSide := int(float64(minSide) * 0.74)
	cx := sb.Min.X + int(float64(sb.Dx())*0.53)
	cy := sb.Min.Y + int(float64(sb.Dy())*0.41)
	x0 := clampInt(cx-cropSide/2, sb.Min.X, sb.Max.X-cropSide)
	y0 := clampInt(cy-cropSide/2, sb.Min.Y, sb.Max.Y-cropSide)
	faceCrop := image.Rect(x0, y0, x0+cropSide, y0+cropSide)

	// 1. 输出应用左上角 160x160 高清头像 PNG (由 CSS 控制圆角与微光边框, 保持最锐利画质)
	avatarImg := image.NewRGBA(image.Rect(0, 0, 160, 160))
	xdraw.CatmullRom.Scale(avatarImg, avatarImg.Bounds(), src, faceCrop, xdraw.Over, nil)
	savePNGFile(avatarOutPath, avatarImg)
	fmt.Println("written avatar:", avatarOutPath)

	// 2. 输出多尺寸超椭圆圆角 (Win11 / macOS 风格 Squircle) Windows .ico
	var entries [][]byte
	for _, size := range sizes {
		dst := renderSquircleIcon(src, faceCrop, size)
		raw := encodePNG(dst)
		entries = append(entries, raw)
		fmt.Printf("ico %dx%d -> %d bytes\n", size, size, len(raw))
	}

	out, err := os.Create(icoOutPath)
	if err != nil {
		panic(err)
	}
	defer out.Close()
	w := bufio.NewWriter(out)

	write16(w, 0)
	write16(w, 1)
	write16(w, uint16(len(entries)))
	offset := uint32(6 + 16*len(entries))
	for i, size := range sizes {
		b := byte(size)
		if size == 256 {
			b = 0
		}
		write8(w, b)
		write8(w, b)
		write8(w, 0)
		write8(w, 0)
		write16(w, 1)
		write16(w, 32)
		write32(w, uint32(len(entries[i])))
		write32(w, offset)
		offset += uint32(len(entries[i]))
	}
	for _, raw := range entries {
		_, _ = w.Write(raw)
	}
	_ = w.Flush()
	fmt.Println("written ico:", icoOutPath)
}

// renderSquircleIcon 使用 4x4 子像素抗锯齿遮罩将头像裁剪为平滑超椭圆圆角图标
// (|x/r|^4.4 + |y/r|^4.4 <= 1), 既保留比纯圆形更大的五官/发饰可视面积,
// 又拥有圆润丝滑的弧度与淡樱粉高光边缘。
func renderSquircleIcon(src image.Image, crop image.Rectangle, size int) *image.RGBA {
	scaled := image.NewRGBA(image.Rect(0, 0, size, size))
	xdraw.CatmullRom.Scale(scaled, scaled.Bounds(), src, crop, xdraw.Over, nil)

	dst := image.NewRGBA(image.Rect(0, 0, size, size))
	center := float64(size) / 2.0
	// 留出 ~2% 抗锯齿安全边距, 让任务栏圆角边缘绝不被切平
	radius := center * 0.965
	exponent := 4.4

	borderWidth := math.Max(1.0, float64(size)*0.024)
	innerRadius := radius - borderWidth

	const sub = 4
	for y := 0; y < size; y++ {
		for x := 0; x < size; x++ {
			insideCount := 0
			borderCount := 0
			for sy := 0; sy < sub; sy++ {
				for sx := 0; sx < sub; sx++ {
					px := (float64(x) + (float64(sx)+0.5)/sub) - center
					py := (float64(y) + (float64(sy)+0.5)/sub) - center

					nx := math.Abs(px) / radius
					ny := math.Abs(py) / radius
					dOuter := math.Pow(nx, exponent) + math.Pow(ny, exponent)
					if dOuter <= 1.0 {
						insideCount++
						if size >= 24 && innerRadius > 1 {
							inx := math.Abs(px) / innerRadius
							iny := math.Abs(py) / innerRadius
							if math.Pow(inx, exponent)+math.Pow(iny, exponent) > 1.0 {
								borderCount++
							}
						}
					}
				}
			}

			if insideCount == 0 {
				continue
			}

			cov := float64(insideCount) / float64(sub*sub)
			c := scaled.RGBAAt(x, y)
			r, g, b := float64(c.R), float64(c.G), float64(c.B)

			// 极细柔和樱粉珍珠内描边 (提升深浅任务栏上的立体精致感)
			if borderCount > 0 {
				bRatio := (float64(borderCount) / float64(insideCount)) * 0.42
				r = r*(1-bRatio) + 255*bRatio
				g = g*(1-bRatio) + 216*bRatio
				b = b*(1-bRatio) + 230*bRatio
			}

			alpha := cov * (float64(c.A) / 255.0)
			dst.SetRGBA(x, y, color.RGBA{
				R: uint8(math.Round(r * alpha)),
				G: uint8(math.Round(g * alpha)),
				B: uint8(math.Round(b * alpha)),
				A: uint8(math.Round(255 * alpha)),
			})
		}
	}
	return dst
}

func clampInt(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

func savePNGFile(path string, img image.Image) {
	f, err := os.Create(path)
	if err != nil {
		panic(err)
	}
	defer f.Close()
	if err := png.Encode(f, img); err != nil {
		panic(err)
	}
}

func encodePNG(img image.Image) []byte {
	var out []byte
	w := pngWriter{b: &out}
	_ = png.Encode(w, img)
	return out
}

type pngWriter struct{ b *[]byte }

func (p pngWriter) Write(d []byte) (int, error) { *p.b = append(*p.b, d...); return len(d), nil }

func write8(w *bufio.Writer, v byte)     { _ = w.WriteByte(v) }
func write16(w *bufio.Writer, v uint16) { _ = binary.Write(w, binary.LittleEndian, v) }
func write32(w *bufio.Writer, v uint32) { _ = binary.Write(w, binary.LittleEndian, v) }

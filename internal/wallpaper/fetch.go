package wallpaper

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const maxImageBytes = 16 * 1024 * 1024 // 16 MiB safety cap

// FetchResult holds a fetched candidate wallpaper ready for preview before
// the user decides whether to apply it or keep their current wallpaper.
type FetchResult struct {
	DataURL    string `json:"dataUrl"`
	Source     string `json:"source"`
	Resolution string `json:"resolution"`
	Title      string `json:"title"`
	Ref        string `json:"ref"`
}

var cnACGEndpoints = []struct {
	name string
	url  string
}{
	{name: "LoliAPI 二次元精选", url: "https://www.loliapi.com/acg/pc/"},
	{name: "Alcy 二次元精选", url: "https://t.alcy.cc/pc"},
	{name: "Yimian 萌图", url: "https://api.yimian.xyz/img?type=moe&size=1920x1080"},
}

// Fetch retrieves a random wallpaper candidate from the selected source.
func Fetch(ctx context.Context, source, localDir, customURL, lastRef string) (FetchResult, error) {
	switch strings.TrimSpace(source) {
	case "wallhaven":
		return fetchWallhaven(ctx, lastRef)
	case "local_dir":
		return fetchLocalDir(localDir, lastRef)
	case "custom":
		return fetchCustomURL(ctx, customURL)
	default:
		return fetchCNACG(ctx)
	}
}

func fetchCNACG(ctx context.Context) (FetchResult, error) {
	// Shuffle starting endpoint slightly for variety while keeping LoliAPI/Alcy prioritized.
	start := randInt(len(cnACGEndpoints))
	var errs []string
	for i := 0; i < len(cnACGEndpoints); i++ {
		ep := cnACGEndpoints[(start+i)%len(cnACGEndpoints)]
		body, ct, finalURL, err := httpGetWithProxyFallback(ctx, ep.url, false)
		if err != nil {
			errs = append(errs, fmt.Sprintf("%s: %v", ep.name, err))
			continue
		}
		res, err := bytesToResult(body, ct, ep.name, finalURL, finalURL)
		if err != nil {
			errs = append(errs, fmt.Sprintf("%s: %v", ep.name, err))
			continue
		}
		return res, nil
	}
	return FetchResult{}, fmt.Errorf("国内随机二次元源暂时不可用（%s）", strings.Join(errs, "；"))
}

type wallhavenResp struct {
	Data []struct {
		ID         string `json:"id"`
		Path       string `json:"path"`
		Resolution string `json:"resolution"`
		Category   string `json:"category"`
	} `json:"data"`
}

func fetchWallhaven(ctx context.Context, lastRef string) (FetchResult, error) {
	apiURL := "https://wallhaven.cc/api/v1/search?categories=010&purity=100&sorting=random&atleast=1920x1080&ratios=landscape"
	body, _, _, err := httpGetWithProxyFallback(ctx, apiURL, true)
	if err != nil {
		return FetchResult{}, fmt.Errorf("连接 Wallhaven 失败（如在国内请确认系统代理已开启，或切换到「国内高速二次元」源）: %w", err)
	}

	var parsed wallhavenResp
	if err := json.Unmarshal(body, &parsed); err != nil {
		return FetchResult{}, fmt.Errorf("解析 Wallhaven 返回数据失败: %w", err)
	}
	if len(parsed.Data) == 0 {
		return FetchResult{}, fmt.Errorf("Wallhaven 未返回可用壁纸")
	}

	candidates := parsed.Data
	if len(candidates) > 1 && lastRef != "" {
		filtered := make([]struct {
			ID         string `json:"id"`
			Path       string `json:"path"`
			Resolution string `json:"resolution"`
			Category   string `json:"category"`
		}, 0, len(candidates))
		for _, item := range candidates {
			if item.ID != lastRef && item.Path != "" {
				filtered = append(filtered, item)
			}
		}
		if len(filtered) > 0 {
			candidates = filtered
		}
	}

	// Try up to 3 different candidates in case a single Wallhaven CDN node stalls.
	start := randInt(len(candidates))
	maxTries := 3
	if len(candidates) < maxTries {
		maxTries = len(candidates)
	}
	var lastErr error
	for i := 0; i < maxTries; i++ {
		chosen := candidates[(start+i)%len(candidates)]
		imgBytes, ct, _, err := httpGetWithProxyFallback(ctx, chosen.Path, true)
		if err != nil {
			lastErr = err
			continue
		}
		res, err := bytesToResult(imgBytes, ct, "Wallhaven 动漫 (SFW)", "Wallhaven #"+chosen.ID, chosen.ID)
		if err != nil {
			lastErr = err
			continue
		}
		if res.Resolution == "" && chosen.Resolution != "" {
			res.Resolution = chosen.Resolution
		}
		return res, nil
	}
	return FetchResult{}, fmt.Errorf("下载 Wallhaven 壁纸失败: %w", lastErr)
}

func fetchLocalDir(localDir, lastRef string) (FetchResult, error) {
	dir := strings.TrimSpace(localDir)
	if dir == "" {
		return FetchResult{}, fmt.Errorf("尚未配置本地壁纸文件夹，请先在「偏好设置 → 主题与壁纸」中选择一个图片文件夹")
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return FetchResult{}, fmt.Errorf("读取本地壁纸文件夹失败: %w", err)
	}

	var files []string
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		ext := strings.ToLower(filepath.Ext(e.Name()))
		switch ext {
		case ".png", ".jpg", ".jpeg", ".webp", ".gif":
			files = append(files, filepath.Join(dir, e.Name()))
		}
	}
	if len(files) == 0 {
		return FetchResult{}, fmt.Errorf("文件夹 %s 中未找到 png/jpg/webp 图片文件", dir)
	}

	pool := files
	if len(files) > 1 && lastRef != "" {
		filtered := make([]string, 0, len(files))
		for _, f := range files {
			if !strings.EqualFold(f, lastRef) {
				filtered = append(filtered, f)
			}
		}
		if len(filtered) > 0 {
			pool = filtered
		}
	}

	chosen := pool[randInt(len(pool))]
	data, err := os.ReadFile(chosen)
	if err != nil {
		return FetchResult{}, fmt.Errorf("读取本地图片失败: %w", err)
	}
	if len(data) > maxImageBytes {
		return FetchResult{}, fmt.Errorf("本地图片 %s 体积超过 16MB", filepath.Base(chosen))
	}
	return bytesToResult(data, "", "本地壁纸图库", filepath.Base(chosen), chosen)
}

func fetchCustomURL(ctx context.Context, rawURL string) (FetchResult, error) {
	rawURL = strings.TrimSpace(rawURL)
	if rawURL == "" {
		return FetchResult{}, fmt.Errorf("尚未填写自定义随机壁纸 URL，请先在「偏好设置 → 主题与壁纸」中配置")
	}
	u, err := url.Parse(rawURL)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") {
		return FetchResult{}, fmt.Errorf("自定义壁纸 URL 必须以 http:// 或 https:// 开头")
	}

	body, ct, finalURL, err := httpGetWithProxyFallback(ctx, rawURL, true)
	if err != nil {
		return FetchResult{}, fmt.Errorf("请求自定义壁纸接口失败: %w", err)
	}

	// Direct image response
	if isImageBytes(body, ct) {
		return bytesToResult(body, ct, "自定义随机源", finalURL, finalURL)
	}

	// JSON response containing an image URL
	trimmed := bytes.TrimSpace(body)
	if len(trimmed) > 0 && (trimmed[0] == '{' || trimmed[0] == '[') {
		var anyJSON any
		if err := json.Unmarshal(trimmed, &anyJSON); err == nil {
			if imgURL := extractImageURLFromJSON(anyJSON); imgURL != "" {
				imgBytes, imgCT, imgFinal, err := httpGetWithProxyFallback(ctx, imgURL, true)
				if err != nil {
					return FetchResult{}, fmt.Errorf("下载自定义接口返回的图片失败: %w", err)
				}
				return bytesToResult(imgBytes, imgCT, "自定义随机源", imgFinal, imgFinal)
			}
		}
	}

	return FetchResult{}, fmt.Errorf("自定义 URL 返回的内容既不是图片也不是包含图片链接的 JSON")
}

func extractImageURLFromJSON(v any) string {
	preferredKeys := []string{"imgurl", "image_url", "imageUrl", "picurl", "pic", "url", "path", "src", "image", "data"}
	switch val := v.(type) {
	case map[string]any:
		for _, k := range preferredKeys {
			if sub, ok := val[k]; ok {
				if found := extractImageURLFromJSON(sub); found != "" {
					return found
				}
			}
		}
		for _, sub := range val {
			if found := extractImageURLFromJSON(sub); found != "" {
				return found
			}
		}
	case []any:
		for _, item := range val {
			if found := extractImageURLFromJSON(item); found != "" {
				return found
			}
		}
	case string:
		s := strings.TrimSpace(val)
		if strings.HasPrefix(s, "http://") || strings.HasPrefix(s, "https://") {
			return s
		}
	}
	return ""
}

// httpGetWithProxyFallback automatically detects the local Windows system proxy
// (Clash / v2rayN / WinINET). When preferProxy is true (e.g. Wallhaven), it
// tries the detected local proxy FIRST — if the proxy isn't listening locally,
// loopback refuses in <5ms and it immediately falls back to direct without
// wasting 14 seconds waiting on a blocked overseas TCP connection.
func isLoopbackURL(rawURL string) bool {
	u, err := url.Parse(rawURL)
	if err != nil {
		return false
	}
	host := strings.ToLower(u.Hostname())
	return host == "localhost" || host == "127.0.0.1" || host == "::1"
}

func httpGetWithProxyFallback(ctx context.Context, rawURL string, preferProxy bool) ([]byte, string, string, error) {
	if isLoopbackURL(rawURL) {
		return httpGetOnce(ctx, rawURL, nil)
	}
	proxyStr := windowsSystemProxy()
	var proxyURL *url.URL
	if proxyStr != "" {
		if pu, err := url.Parse(proxyStr); err == nil {
			proxyURL = pu
		}
	}

	if preferProxy && proxyURL != nil {
		body, ct, finalURL, err := httpGetOnce(ctx, rawURL, proxyURL)
		if err == nil {
			return body, ct, finalURL, nil
		}
		// Only fall back to direct if the local proxy itself isn't listening
		// (e.g. proxy switched off); if the proxy connected and the upstream
		// timed out, avoid wasting seconds hitting a blocked direct IP.
		errLower := strings.ToLower(err.Error())
		if strings.Contains(errLower, "proxyconnect") || strings.Contains(errLower, "refused") {
			return httpGetOnce(ctx, rawURL, nil)
		}
		return nil, "", "", err
	}

	body, ct, finalURL, err := httpGetOnce(ctx, rawURL, nil)
	if err == nil {
		return body, ct, finalURL, nil
	}
	if proxyURL != nil {
		if b2, ct2, u2, err2 := httpGetOnce(ctx, rawURL, proxyURL); err2 == nil {
			return b2, ct2, u2, nil
		}
	}
	return nil, "", "", err
}

func httpGetOnce(ctx context.Context, rawURL string, proxyURL *url.URL) ([]byte, string, string, error) {
	tr := &http.Transport{
		Proxy: http.ProxyFromEnvironment,
		DialContext: (&net.Dialer{
			Timeout:   6 * time.Second,
			KeepAlive: 15 * time.Second,
		}).DialContext,
		TLSHandshakeTimeout: 6 * time.Second,
	}
	if proxyURL != nil {
		tr.Proxy = http.ProxyURL(proxyURL)
	}
	client := &http.Client{
		Transport: tr,
		Timeout:   18 * time.Second,
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, "", "", err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) OmniBench/2.0")
	req.Header.Set("Accept", "image/avif,image/webp,image/apng,image/*,application/json;q=0.9,*/*;q=0.8")

	resp, err := client.Do(req)
	if err != nil {
		return nil, "", "", err
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, "", "", fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	limited := io.LimitReader(resp.Body, maxImageBytes+1)
	data, err := io.ReadAll(limited)
	if err != nil {
		return nil, "", "", err
	}
	if len(data) > maxImageBytes {
		return nil, "", "", fmt.Errorf("图片体积超过 16MB 限制")
	}
	finalURL := rawURL
	if resp.Request != nil && resp.Request.URL != nil {
		finalURL = resp.Request.URL.String()
	}
	return data, resp.Header.Get("Content-Type"), finalURL, nil
}

func isImageBytes(data []byte, contentType string) bool {
	if len(data) < 12 {
		return false
	}
	if strings.HasPrefix(strings.ToLower(strings.TrimSpace(contentType)), "image/") {
		return true
	}
	detected := http.DetectContentType(data)
	return strings.HasPrefix(detected, "image/")
}

func bytesToResult(data []byte, contentType, source, title, ref string) (FetchResult, error) {
	if !isImageBytes(data, contentType) {
		return FetchResult{}, fmt.Errorf("返回数据不是有效图片格式")
	}
	mime := strings.TrimSpace(strings.Split(contentType, ";")[0])
	if !strings.HasPrefix(strings.ToLower(mime), "image/") {
		mime = http.DetectContentType(data)
	}
	resolution := ""
	if cfg, _, err := image.DecodeConfig(bytes.NewReader(data)); err == nil && cfg.Width > 0 && cfg.Height > 0 {
		resolution = fmt.Sprintf("%d×%d", cfg.Width, cfg.Height)
	}
	b64 := base64.StdEncoding.EncodeToString(data)
	return FetchResult{
		DataURL:    "data:" + mime + ";base64," + b64,
		Source:     source,
		Resolution: resolution,
		Title:      title,
		Ref:        ref,
	}, nil
}

func randInt(n int) int {
	if n <= 1 {
		return 0
	}
	v, err := rand.Int(rand.Reader, big.NewInt(int64(n)))
	if err != nil {
		return int(time.Now().UnixNano() % int64(n))
	}
	return int(v.Int64())
}

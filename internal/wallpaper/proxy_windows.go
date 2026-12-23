//go:build windows

package wallpaper

import (
	"strings"

	"golang.org/x/sys/windows/registry"
)

// windowsSystemProxy reads the user's WinINET proxy settings (Clash, v2rayN,
// Mihomo, Windows Network Proxy). Handles both plain "127.0.0.1:7897" and
// per-scheme "http=127.0.0.1:7897;https=127.0.0.1:7897" formats.
func windowsSystemProxy() string {
	key, err := registry.OpenKey(registry.CURRENT_USER, `Software\Microsoft\Windows\CurrentVersion\Internet Settings`, registry.QUERY_VALUE)
	if err != nil {
		return ""
	}
	defer key.Close()

	proxy, _, err := key.GetStringValue("ProxyServer")
	if err != nil || strings.TrimSpace(proxy) == "" {
		return ""
	}
	proxy = strings.TrimSpace(proxy)

	// Handle "http=127.0.0.1:7897;https=127.0.0.1:7897" format
	if strings.Contains(proxy, "=") {
		var fallback string
		for _, part := range strings.Split(proxy, ";") {
			part = strings.TrimSpace(part)
			if kv := strings.SplitN(part, "=", 2); len(kv) == 2 {
				k := strings.ToLower(strings.TrimSpace(kv[0]))
				v := strings.TrimSpace(kv[1])
				if v == "" {
					continue
				}
				if k == "https" {
					return ensureHTTPProxyScheme(v)
				}
				if k == "http" && fallback == "" {
					fallback = v
				}
			}
		}
		if fallback != "" {
			return ensureHTTPProxyScheme(fallback)
		}
		return ""
	}

	return ensureHTTPProxyScheme(proxy)
}

func ensureHTTPProxyScheme(addr string) string {
	if strings.Contains(addr, "://") {
		return addr
	}
	return "http://" + addr
}

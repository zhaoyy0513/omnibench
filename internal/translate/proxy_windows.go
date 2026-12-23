//go:build windows

package translate

import (
	"strings"

	"golang.org/x/sys/windows/registry"
)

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
					return ensureScheme(v)
				}
				if k == "http" && fallback == "" {
					fallback = v
				}
			}
		}
		if fallback != "" {
			return ensureScheme(fallback)
		}
		return ""
	}
	return ensureScheme(proxy)
}

func ensureScheme(addr string) string {
	if strings.Contains(addr, "://") {
		return addr
	}
	return "http://" + addr
}

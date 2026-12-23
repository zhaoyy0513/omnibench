//go:build windows

package dockerapi

import (
	"golang.org/x/sys/windows/registry"
)

// windowsSystemProxy reads the user's WinINET proxy settings (the ones
// "Settings > Network > Proxy" writes). ProxyEnable=1 is the normal case;
// ProxyEnable=0 with a ProxyServer still set is common with Clash-type
// tools that toggle the switch but leave the address behind -- the proxy
// process is usually still listening, and a failed probe costs only the
// connection timeout of one request. Returns "" when no address exists.
func windowsSystemProxy() string {
	key, err := registry.OpenKey(registry.CURRENT_USER, `Software\Microsoft\Windows\CurrentVersion\Internet Settings`, registry.QUERY_VALUE)
	if err != nil {
		return ""
	}
	defer key.Close()

	proxy, _, err := key.GetStringValue("ProxyServer")
	if err != nil || proxy == "" {
		return ""
	}
	// "127.0.0.1:7897" is scheme-less; the Hub API is HTTPS so tag it http://.
	if proxy[0] != '[' && !containsScheme(proxy) {
		return "http://" + proxy
	}
	return proxy
}

func containsScheme(s string) bool {
	for i := 0; i+2 < len(s); i++ {
		if s[i] == ':' && s[i+1] == '/' && s[i+2] == '/' {
			return true
		}
	}
	return false
}

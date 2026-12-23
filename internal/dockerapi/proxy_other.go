//go:build !windows

package dockerapi

// windowsSystemProxy is a no-op on non-Windows: proxy discovery there goes
// through the standard HTTPS_PROXY / HTTP_PROXY environment variables,
// which http.ProxyFromEnvironment (via the direct attempt) already honors.
func windowsSystemProxy() string {
	return ""
}

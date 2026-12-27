//go:build !windows

package sysutil

// IsOSLightTheme reports the OS app-theme preference. Non-Windows platforms
// default to light, matching the app's default visual style.
func IsOSLightTheme() bool {
	return true
}

//go:build windows

package sysutil

import (
	"golang.org/x/sys/windows/registry"
)

// IsOSLightTheme reports whether Windows is configured to use the light app
// theme (Settings > Personalization > Colors). Reading the registry value
// AppsUseLightTheme: 1 = light, 0 = dark. Any read failure defaults to light,
// which matches the app's default visual style.
func IsOSLightTheme() bool {
	k, err := registry.OpenKey(registry.CURRENT_USER,
		`Software\Microsoft\Windows\CurrentVersion\Themes\Personalize`, registry.QUERY_VALUE)
	if err != nil {
		return true
	}
	defer k.Close()
	v, _, err := k.GetIntegerValue("AppsUseLightTheme")
	if err != nil {
		return true
	}
	return v == 1
}

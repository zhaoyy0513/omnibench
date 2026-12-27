package services

import (
	"omnibench/internal/settings"
	"omnibench/internal/sysutil"
)

// WindowBackgroundRGB resolves the persisted theme preference (with "system"
// following the OS app theme) into the window background colour that matches
// the page the window is about to render, preventing a dark→light flash.
func WindowBackgroundRGB(store *settings.Store) (uint8, uint8, uint8) {
	theme := ""
	if store != nil {
		if saved, err := store.Get(); err == nil {
			theme = saved.Theme
		}
	}
	return themeBackgroundRGB(theme, sysutil.IsOSLightTheme())
}

// Window background colours matching the CSS design tokens in
// frontend/src/styles/tokens.css, so a new window's pre-paint background is
// the same colour as the page it is about to render (no dark→light flash).
var (
	themeBGLight = [3]uint8{242, 245, 250} // --bg of :root[data-theme="light"]
	themeBGDark  = [3]uint8{11, 14, 20}    // --bg of :root[data-theme="dark"]
)

// themeBackgroundRGB maps a theme preference ("system" | "dark" | "light",
// empty treated as "system") to the window background colour that matches the
// page it will render. osLight is the resolved OS app-theme used for the
// "system" preference.
func themeBackgroundRGB(theme string, osLight bool) (uint8, uint8, uint8) {
	resolve := func() [3]uint8 {
		switch theme {
		case "light":
			return themeBGLight
		case "dark":
			return themeBGDark
		default:
			if osLight {
				return themeBGLight
			}
			return themeBGDark
		}
	}
	c := resolve()
	return c[0], c[1], c[2]
}

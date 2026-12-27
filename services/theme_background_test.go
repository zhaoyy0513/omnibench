package services

import "testing"

type themeRGB struct{ r, g, b uint8 }

func TestThemeBackgroundRGB(t *testing.T) {
	light := themeRGB{242, 245, 250} // --bg of :root[data-theme="light"] (#F2F5FA)
	dark := themeRGB{11, 14, 20}     // --bg of :root[data-theme="dark"] (#0B0E14)

	cases := []struct {
		name    string
		theme   string
		osLight bool
		want    themeRGB
	}{
		{"explicit light", "light", false, light},
		{"explicit dark beats os light", "dark", true, dark},
		{"system follows os light", "system", true, light},
		{"system follows os dark", "system", false, dark},
		{"empty theme resolves like system", "", true, light},
		{"unknown theme resolves like system", "weird", false, dark},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			r, g, b := themeBackgroundRGB(tc.theme, tc.osLight)
			got := themeRGB{r, g, b}
			if got != tc.want {
				t.Fatalf("theme=%q osLight=%v → %v, 期望 %v", tc.theme, tc.osLight, got, tc.want)
			}
		})
	}
}

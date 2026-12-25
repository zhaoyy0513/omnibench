package version

import (
	"fmt"
	"runtime"
)

// Single source of truth for OmniBench versioning.
// Follow AGENTS.md for exact bump rules:
//   - Dev (小版本号): increment during local development builds (0 -> 1 -> 2 ...) while keeping Release unchanged.
//   - Release (大版本号): increment ONLY when explicitly asked to commit to Git / publish a Release, and reset Dev to 0.
const (
	AppName     = "OmniBench"
	Tagline     = "All-in-One Productivity Workspace"
	Release     = "1.3.0"
	Dev         = 0
	BuildDate   = "2026-12-26"
	RepoURL     = "https://github.com/zhaoyy0513/omnibench"
	ReleasesURL = "https://github.com/zhaoyy0513/omnibench/releases"
	License     = "MIT License"
)

// AppInfo is exposed to the frontend Preferences -> About tab.
type AppInfo struct {
	AppName        string `json:"appName"`
	Tagline        string `json:"tagline"`
	ReleaseVersion string `json:"releaseVersion"`
	DevVersion     string `json:"devVersion"`
	FullVersion    string `json:"fullVersion"`
	IsDevBuild     bool   `json:"isDevBuild"`
	BuildDate      string `json:"buildDate"`
	GoVersion      string `json:"goVersion"`
	Platform       string `json:"platform"`
	RepoURL        string `json:"repoUrl"`
	ReleasesURL    string `json:"releasesUrl"`
	License        string `json:"license"`
}

// Info returns the compiled application metadata and version details.
func Info() AppInfo {
	rel := "v" + Release
	devStr := fmt.Sprintf("dev.%d", Dev)
	full := rel
	if Dev > 0 {
		full = fmt.Sprintf("%s-%s", rel, devStr)
	}
	return AppInfo{
		AppName:        AppName,
		Tagline:        Tagline,
		ReleaseVersion: rel,
		DevVersion:     devStr,
		FullVersion:    full,
		IsDevBuild:     Dev > 0,
		BuildDate:      BuildDate,
		GoVersion:      runtime.Version(),
		Platform:       runtime.GOOS + "/" + runtime.GOARCH,
		RepoURL:        RepoURL,
		ReleasesURL:    ReleasesURL,
		License:        License,
	}
}

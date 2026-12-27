//go:build !windows

package dockercli

func savedEnvPath() string { return "" }

func dockerDesktopDirs() []string { return nil }

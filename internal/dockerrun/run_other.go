//go:build !windows

package dockerrun

import "os/exec"

// hideWindow is a no-op on non-Windows platforms: console allocation is a
// Windows-specific behavior, other systems never flash a window for
// command-line children.
func hideWindow(cmd *exec.Cmd) {}

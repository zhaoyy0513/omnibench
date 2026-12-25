//go:build !windows

package gitops

import "os/exec"

func hideCmdWindow(_ *exec.Cmd) {}

//go:build windows

package dockerrun

import (
	"os/exec"
	"syscall"
)

// CREATE_NO_WINDOW is the process-creation flag that stops a console
// subsystem child from allocating a visible console window. It's defined in
// the Windows API (0x08000000) but not exported by Go's syscall package on
// all toolchains, so it's declared here with its documented value.
const createNoWindow = 0x08000000

// hideWindow marks a child process to not allocate its own console window.
// The app is a windowsgui binary, so every `docker` child that gets a fresh
// console flashes a black cmd box on screen for the command's duration --
// one per poll, very visible. CREATE_NO_WINDOW suppresses that; stdin/out
// still work through the pipes we already set.
func hideWindow(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{
		CreationFlags: createNoWindow,
	}
}

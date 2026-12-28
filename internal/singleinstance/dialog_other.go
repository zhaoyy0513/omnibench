//go:build !windows

package singleinstance

import (
	"os"
	"syscall"
)

func promptVersionConflict(_, _ string) ConflictChoice {
	return ChoiceUseNew
}

func processAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	p, err := os.FindProcess(pid)
	if err != nil {
		return false
	}
	return p.Signal(syscall.Signal(0)) == nil
}

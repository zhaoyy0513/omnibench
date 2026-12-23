//go:build windows

package dockerrun

import (
	"os/exec"
	"strconv"
	"time"
)

// configureKillTree configures cmd so context cancellation terminates the
// entire Windows process tree (e.g. cmd.exe -> mvn.cmd -> java.exe) via
// `taskkill /F /T /PID`, instead of killing only the top-level cmd.exe wrapper.
func configureKillTree(cmd *exec.Cmd) {
	cmd.WaitDelay = 2 * time.Second
	cmd.Cancel = func() error {
		if cmd.Process == nil {
			return nil
		}
		kill := exec.Command("taskkill", "/F", "/T", "/PID", strconv.Itoa(cmd.Process.Pid))
		hideWindow(kill)
		if err := kill.Run(); err != nil {
			return cmd.Process.Kill()
		}
		return nil
	}
}

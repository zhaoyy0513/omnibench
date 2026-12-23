package dockerrun

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"strings"
)

// StreamLocalShell runs a shell command string (e.g. a project's PreBuildCmd
// such as "mvn clean package -DskipTests" or "npm run build") inside workDir
// on the local host and streams combined stdout+stderr lines to onLine.
func StreamLocalShell(ctx context.Context, workDir, command string, onLine func(string)) error {
	return StreamLocalShellEnv(ctx, workDir, command, nil, onLine)
}

// StreamLocalShellEnv runs command inside workDir with optional extraEnv
// key=value pairs appended to the inherited OS environment.
func StreamLocalShellEnv(ctx context.Context, workDir, command string, extraEnv []string, onLine func(string)) error {
	command = strings.TrimSpace(command)
	if command == "" {
		return nil
	}
	if workDir != "" {
		if info, err := os.Stat(workDir); err != nil || !info.IsDir() {
			return fmt.Errorf("构建工作目录不存在: %s", workDir)
		}
	}

	var cmd *exec.Cmd
	if runtime.GOOS == "windows" {
		cmd = exec.CommandContext(ctx, "cmd.exe", "/C", command)
	} else {
		cmd = exec.CommandContext(ctx, "sh", "-c", command)
	}
	hideWindow(cmd)
	configureKillTree(cmd)
	cmd.Dir = workDir
	cmd.Env = append(os.Environ(), extraEnv...)
	return streamLocal(cmd, onLine)
}

// Package services — Compose lifecycle management: run docker compose
// up/down/restart/logs against a project's compose file on any target,
// streaming output like builds do.
package services

import (
	"context"
	"fmt"
	"strings"
	"sync"

	"omnibench/internal/dockerrun"
	"omnibench/internal/target"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// ComposeAction is the whitelist of allowed compose subcommands.
type composeAction struct {
	cmd       []string // e.g. ["up","-d"] or ["down"]
	stream    bool     // whether to stream output via events
	needsSvcs bool     // whether service list is meaningful
}

var composeActions = map[string]composeAction{
	"up":      {cmd: []string{"up", "-d", "--remove-orphans"}, stream: true},
	"down":    {cmd: []string{"down"}, stream: true},
	"restart": {cmd: []string{"restart"}, stream: true},
	"stop":    {cmd: []string{"stop"}, stream: true},
	"start":   {cmd: []string{"start"}, stream: true},
	"pull":    {cmd: []string{"pull"}, stream: true},
	"logs":    {cmd: []string{"logs", "--tail=200"}, stream: true, needsSvcs: false},
}

// buildComposeArgs returns the full docker compose arg list. Panics on an
// unknown action — callers must only pass keys of composeActions.
func buildComposeArgs(action, projectPath, composeFile, services string, build bool) []string {
	spec, ok := composeActions[action]
	if !ok {
		panic(fmt.Sprintf("未知 compose 操作: %s", action))
	}
	args := []string{"compose", "--project-directory", projectPath}
	if composeFile != "" {
		args = append(args, "-f", composeFile)
	}
	args = append(args, spec.cmd...)
	if action == "up" && build {
		args = append(args, "--build")
	}
	for _, svc := range splitComposeServices(services) {
		args = append(args, svc)
	}
	return args
}

// splitComposeServices splits "a, b,c" into ["a","b","c"], dropping empties
// and duplicates (compose errors out on repeated service names).
func splitComposeServices(s string) []string {
	seen := map[string]bool{}
	var out []string
	for _, p := range strings.Split(s, ",") {
		if v := strings.TrimSpace(p); v != "" && !seen[v] {
			seen[v] = true
			out = append(out, v)
		}
	}
	return out
}

// ComposeService manages docker compose lifecycle commands, streaming their
// combined output over the "docker:log" event channel keyed by requestID.
type ComposeService struct {
	targets *target.Store

	mu      sync.Mutex
	cancels map[string]context.CancelFunc
}

func NewComposeService(targets *target.Store) *ComposeService {
	return &ComposeService{targets: targets, cancels: map[string]context.CancelFunc{}}
}

func (c *ComposeService) resolveTarget(targetID string) (target.Target, error) {
	list, err := c.targets.List()
	if err != nil {
		return target.Target{}, err
	}
	for _, t := range list {
		if t.ID == targetID {
			return t, nil
		}
	}
	return target.Target{}, fmt.Errorf("未找到目标: %s", targetID)
}

// StopCompose cancels a running compose command.
func (c *ComposeService) StopCompose(requestID string) {
	c.mu.Lock()
	cancel, ok := c.cancels[requestID]
	delete(c.cancels, requestID)
	c.mu.Unlock()
	if ok {
		cancel()
	}
}

// RunCompose executes `docker compose <action>` for the given project
// directory, streaming combined output over "docker:log" (requestID keyed).
// action: up | down | restart | stop | start | pull | logs.
func (c *ComposeService) RunCompose(targetID, action, projectPath, composeFile, services string, build bool, requestID string) error {
	t, err := c.resolveTarget(targetID)
	if err != nil {
		return err
	}
	if strings.TrimSpace(projectPath) == "" {
		return fmt.Errorf("项目目录不能为空")
	}
	if _, ok := composeActions[action]; !ok {
		return fmt.Errorf("不支持的 compose 操作: %s", action)
	}

	args := buildComposeArgs(action, projectPath, composeFile, services, build)

	c.mu.Lock()
	if prev, ok := c.cancels[requestID]; ok {
		prev()
	}
	ctx, cancel := context.WithCancel(context.Background())
	c.cancels[requestID] = cancel
	c.mu.Unlock()

	app := application.Get()
	go func() {
		defer func() {
			c.mu.Lock()
			delete(c.cancels, requestID)
			c.mu.Unlock()
		}()
		emit := func(line string) {
			if app != nil {
				app.Event.Emit("docker:log", LogEvent{RequestID: requestID, Line: line})
			}
		}
		emit(fmt.Sprintf("$ docker %s", strings.Join(args, " ")))
		err := dockerrun.Stream(ctx, t, emit, args...)
		errMsg := ""
		if err != nil && ctx.Err() == nil {
			errMsg = err.Error()
		}
		if app != nil {
			app.Event.Emit("docker:log", LogEvent{RequestID: requestID, Done: true, Err: errMsg})
		}
	}()
	return nil
}

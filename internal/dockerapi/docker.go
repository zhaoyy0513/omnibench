// Package dockerapi provides the actual container operations (list,
// start/stop/restart/remove, log streaming, image listing) on top of
// dockerrun.
package dockerapi

import (
	"context"
	"encoding/json"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"

	"omnibench/internal/dockerrun"
	"omnibench/internal/target"
)

// Container mirrors the fields `docker ps --format '{{json .}}'` emits.
// Field names/casing match the docker CLI's own JSON keys, plus derived Swarm
// metadata so the UI and actions know immediately whether a row belongs to a
// Docker Swarm service.
type Container struct {
	ID           string `json:"ID"`
	Image        string `json:"Image"`
	Command      string `json:"Command"`
	CreatedAt    string `json:"CreatedAt"`
	RunningFor   string `json:"RunningFor"`
	Status       string `json:"Status"`
	Ports        string `json:"Ports"`
	State        string `json:"State"`
	Names        string `json:"Names"`
	Size         string `json:"Size"`
	Labels       string `json:"Labels"`
	IsSwarm      bool   `json:"isSwarm"`
	SwarmService string `json:"swarmService"`
}

// Image mirrors the fields `docker images --format '{{json .}}'` emits,
// plus the creation timestamp this app needs for "newest build first".
type Image struct {
	ID           string `json:"ID"`
	Repository   string `json:"Repository"`
	Tag          string `json:"Tag"`
	Digest       string `json:"Digest"`
	CreatedAt    string `json:"CreatedAt"`
	CreatedSince string `json:"CreatedSince"`
	Size         string `json:"Size"`
	// CreatedUnix is the parsed creation time, used for sorting newest-first.
	CreatedUnix int64 `json:"createdUnix"`
}

// List returns every container (running and stopped) on the target.
func List(ctx context.Context, t target.Target) ([]Container, error) {
	out, err := dockerrun.Run(ctx, t, "ps", "-a", "--format", "{{json .}}")
	if err != nil {
		return nil, err
	}

	var containers []Container
	for _, line := range strings.Split(strings.TrimSpace(out), "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		var c Container
		if err := json.Unmarshal([]byte(line), &c); err != nil {
			return nil, fmt.Errorf("解析 docker ps 输出失败: %w (行: %s)", err, line)
		}
		if svc := ParseSwarmServiceFromLabels(c.Labels); svc != "" {
			c.IsSwarm = true
			c.SwarmService = svc
		}
		containers = append(containers, c)
	}
	return containers, nil
}

// ListImages returns every image on the target, newest first. The CLI's
// "CreatedAt" is a human string ("2026-12-02 09:24:38 +0800 CST"), so the
// sort key is parsed back out of it; entries that can't be parsed fall back
// to 0 and sort last.
func ListImages(ctx context.Context, t target.Target) ([]Image, error) {
	out, err := dockerrun.Run(ctx, t, "images", "--format", "{{json .}}", "--no-trunc")
	if err != nil {
		return nil, err
	}

	var images []Image
	for _, line := range strings.Split(strings.TrimSpace(out), "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		var img Image
		if err := json.Unmarshal([]byte(line), &img); err != nil {
			return nil, fmt.Errorf("解析 docker images 输出失败: %w (行: %s)", err, line)
		}
		img.CreatedUnix = parseDockerTime(img.CreatedAt)
		images = append(images, img)
	}

	sort.SliceStable(images, func(i, j int) bool {
		return images[i].CreatedUnix > images[j].CreatedUnix
	})
	return images, nil
}

// parseDockerTime parses the CLI's "CreatedAt" string into a unix
// timestamp. The format is "YYYY-MM-DD HH:MM:SS +0800 CST" -- the trailing
// zone abbreviation varies, so only the date/time and numeric offset are
// used. Returns 0 when the value can't be parsed.
func parseDockerTime(s string) int64 {
	s = strings.TrimSpace(s)
	if s == "" {
		return 0
	}
	// Drop the trailing zone name ("CST", "UTC", ...) if present.
	if idx := strings.LastIndex(s, " "); idx > 0 {
		s = s[:idx]
	}
	layouts := []string{
		"2006-01-02 15:04:05 -0700",
		"2006-01-02 15:04:05",
		time.RFC3339,
	}
	for _, layout := range layouts {
		if ts, err := time.Parse(layout, s); err == nil {
			return ts.Unix()
		}
	}
	// Last resort: the numeric epoch some CLI versions emit.
	if n, err := strconv.ParseInt(s, 10, 64); err == nil {
		return n
	}
	return 0
}

// ParseSwarmServiceFromLabels extracts com.docker.swarm.service.name from the
// comma-separated Labels string emitted by `docker ps --format '{{json .}}'`.
func ParseSwarmServiceFromLabels(labels string) string {
	for _, entry := range strings.Split(labels, ",") {
		k, v, ok := strings.Cut(strings.TrimSpace(entry), "=")
		if ok && k == swarmServiceLabel {
			return strings.TrimSpace(v)
		}
	}
	return ""
}

// ResolveSwarmService checks whether containerOrService is either a container
// belonging to a Swarm service or directly the name/ID of a Swarm service.
func ResolveSwarmService(ctx context.Context, t target.Target, containerOrService string) (string, bool) {
	containerOrService = strings.TrimSpace(containerOrService)
	if containerOrService == "" {
		return "", false
	}

	// 1. Check container's Swarm service label first.
	if out, err := dockerrun.Run(ctx, t, "inspect", "--format", `{{index .Config.Labels "com.docker.swarm.service.name"}}`, containerOrService); err == nil {
		svc := strings.TrimSpace(out)
		if svc != "" && svc != "<no value>" {
			return svc, true
		}
		// It exists as a plain standalone container (no swarm label).
		return "", false
	}

	// 2. Not a container ID/name -- check if it's directly a Swarm service name.
	if out, err := dockerrun.Run(ctx, t, "service", "inspect", "--format", "{{.Spec.Name}}", containerOrService); err == nil {
		svc := strings.TrimSpace(out)
		if svc != "" && svc != "<no value>" {
			return svc, true
		}
	}
	return "", false
}

// Action performs a lifecycle action on a container, automatically routing to
// Swarm service commands (`docker service update --force` / `docker service
// scale`) when the target container is managed by Docker Swarm.
func Action(ctx context.Context, t target.Target, containerID, action string) error {
	if action == "start" || action == "stop" || action == "restart" || action == "pause" || action == "unpause" {
		if svc, isSwarm := ResolveSwarmService(ctx, t, containerID); isSwarm {
			switch action {
			case "restart":
				_, err := dockerrun.Run(ctx, t, "service", "update", "--force", svc)
				return err
			case "stop":
				_, err := dockerrun.Run(ctx, t, "service", "scale", svc+"=0")
				return err
			case "start":
				_, err := dockerrun.Run(ctx, t, "service", "scale", svc+"=1")
				return err
			case "pause", "unpause":
				return fmt.Errorf("Swarm 服务「%s」不支持暂停操作，请使用停止（缩容为 0）或重启（滚动更新）", svc)
			}
		}
	}

	switch action {
	case "start", "stop", "restart", "pause", "unpause":
		_, err := dockerrun.Run(ctx, t, action, containerID)
		return err
	case "remove":
		_, err := dockerrun.Run(ctx, t, "rm", "-f", containerID)
		return err
	default:
		return fmt.Errorf("未知操作: %s", action)
	}
}

// RemoveImage deletes an image by id. `-f` forces removal even when a
// container still references it.
func RemoveImage(ctx context.Context, t target.Target, imageID string) error {
	_, err := dockerrun.Run(ctx, t, "rmi", "-f", imageID)
	return err
}

// Logs streams `docker logs -f` for containerID, invoking onLine for each
// line of combined output, until the context is cancelled or the stream ends
// on its own.
func Logs(ctx context.Context, t target.Target, containerID string, onLine func(string)) error {
	return LogsWithTail(ctx, t, containerID, "500", onLine)
}

// LogsWithTail streams `docker logs -f --tail <tail>` for containerID.
// tail accepts "all" or a positive integer string ("100", "500", "2000");
// empty or invalid values fall back to "500".
func LogsWithTail(ctx context.Context, t target.Target, containerID, tail string, onLine func(string)) error {
	tail = strings.TrimSpace(tail)
	if tail != "all" {
		if n, err := strconv.Atoi(tail); err != nil || n <= 0 {
			tail = "500"
		}
	}
	return dockerrun.Stream(ctx, t, onLine, "logs", "-f", "--tail", tail, "--timestamps", containerID)
}

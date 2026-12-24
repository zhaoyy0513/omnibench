package services

import (
	"context"
	"fmt"
	"net"
	"os"
	"strings"
	"time"

	"omnibench/internal/dockerrun"
	"omnibench/internal/sshx"
	"omnibench/internal/target"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// TargetService exposes CRUD over the configured Docker targets (the local
// machine plus any remote servers reached over SSH).
type TargetService struct {
	store *target.Store
}

func NewTargetService(store *target.Store) *TargetService {
	return &TargetService{store: store}
}

func (s *TargetService) List() ([]target.Target, error) {
	return s.store.List()
}

func (s *TargetService) Save(t target.Target) (target.Target, error) {
	if !t.IsLocal && strings.TrimSpace(t.Host) == "" {
		return target.Target{}, fmt.Errorf("主机地址不能为空")
	}
	if !t.IsLocal && t.ConnMethod != target.ConnTCP && strings.TrimSpace(t.User) == "" {
		return target.Target{}, fmt.Errorf("用户名不能为空")
	}
	saved, err := s.store.Save(t)
	if err != nil {
		return target.Target{}, err
	}
	// Credentials may have changed -- forget any pooled SSH connection and
	// cached SSH docker invocation modes so the next command re-probes cleanly.
	sshx.DropAll()
	dockerrun.ResetSSHModes()
	return saved, nil
}

func (s *TargetService) Delete(id string) error {
	err := s.store.Delete(id)
	if err == nil {
		sshx.DropAll()
		dockerrun.ResetSSHModes()
	}
	return err
}

// Disconnect closes and removes the pooled SSH connection for targetID so the
// node returns to an idle disconnected state without deleting its configuration.
func (s *TargetService) Disconnect(targetID string) error {
	targets, err := s.store.List()
	if err != nil {
		return err
	}
	for _, t := range targets {
		if t.ID == targetID {
			if !t.IsLocal && t.ConnMethod == target.ConnSSH {
				sshx.Drop(t)
			}
			return nil
		}
	}
	return fmt.Errorf("未找到目标: %s", targetID)
}

// PingResult reports reachability, round-trip latency, and Docker Engine
// version for one target node.
type PingResult struct {
	TargetID  string `json:"targetId"`
	Reachable bool   `json:"reachable"`
	LatencyMs int64  `json:"latencyMs"`
	Version   string `json:"version"`
	Error     string `json:"error,omitempty"`
}

// Ping checks whether targetID is reachable right now within sshx.GetDialTimeout()
// and returns latency + Docker Engine version without throwing on unreachable hosts.
func (s *TargetService) Ping(targetID string) (PingResult, error) {
	targets, err := s.store.List()
	if err != nil {
		return PingResult{}, err
	}
	var found *target.Target
	for i := range targets {
		if targets[i].ID == targetID {
			found = &targets[i]
			break
		}
	}
	if found == nil {
		return PingResult{}, fmt.Errorf("未找到目标: %s", targetID)
	}

	timeout := sshx.GetDialTimeout() + 2*time.Second
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()

	start := time.Now()
	ver, perr := dockerrun.Run(ctx, *found, "version", "--format", "{{.Server.Version}}")
	elapsed := time.Since(start).Milliseconds()
	if perr != nil {
		return PingResult{
			TargetID:  targetID,
			Reachable: false,
			LatencyMs: elapsed,
			Error:     strings.TrimSpace(perr.Error()),
		}, nil
	}
	return PingResult{
		TargetID:  targetID,
		Reachable: true,
		LatencyMs: elapsed,
		Version:   strings.TrimSpace(ver),
	}, nil
}

// TestConnection runs `docker version` against the target as a connectivity
// + auth + "docker CLI actually exists there" check in one shot. For
// ssh-connected targets it additionally probes the Docker Engine API port
// (2375) with a raw TCP dial and reports whether it is open -- pure
// diagnostics, it does not affect pass/fail -- because an open 2375 means
// the target could be switched to the tcp connection method and gain
// remote-build capability.
func (s *TargetService) TestConnection(t target.Target) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	version, err := dockerrun.Run(ctx, t, "version", "--format", "{{.Server.Version}}")
	version = strings.TrimSpace(version)

	if err == nil && t.ConnMethod == target.ConnSSH {
		if open := probePort(t.Host, 2375); open {
			version += "\n（2375 端口开放：可改为「直连 2375」方式，这台服务器就能远程构建）"
		} else {
			version += "\n（2375 端口未开放：仅能 SSH 管理容器，不能远程构建）"
		}
	}
	return version, err
}

// probePort does a quick raw TCP dial to host:port and reports whether the
// connection succeeded.
func probePort(host string, port int) bool {
	conn, err := net.DialTimeout("tcp", net.JoinHostPort(host, fmt.Sprintf("%d", port)), 3*time.Second)
	if err != nil {
		return false
	}
	_ = conn.Close()
	return true
}

// ExportToFile prompts for a save path via a native dialog and writes every
// configured remote target to it as YAML. Returns "" (no error) if the user
// cancels the dialog.
func (s *TargetService) ExportToFile() (string, error) {
	path, err := application.Get().Dialog.SaveFile().
		SetMessage("导出服务器配置").
		SetFilename("omnibench-targets.yaml").
		AddFilter("YAML", "*.yaml;*.yml").
		PromptForSingleSelection()
	if err != nil || path == "" {
		return "", err
	}

	data, err := s.store.ExportYAML()
	if err != nil {
		return "", err
	}
	if err := os.WriteFile(path, []byte(data), 0o600); err != nil {
		return "", fmt.Errorf("写入文件失败: %w", err)
	}
	return path, nil
}

// ImportFromFile prompts for a YAML file via a native dialog and imports
// every target it contains. Returns 0 (no error) if the user cancels the
// dialog.
func (s *TargetService) ImportFromFile() (int, error) {
	path, err := application.Get().Dialog.OpenFile().
		SetTitle("导入服务器配置").
		AddFilter("YAML", "*.yaml;*.yml").
		PromptForSingleSelection()
	if err != nil || path == "" {
		return 0, err
	}

	data, err := os.ReadFile(path)
	if err != nil {
		return 0, fmt.Errorf("读取文件失败: %w", err)
	}
	return s.store.ImportYAML(string(data))
}

// Package dockerapi: one-shot container resource utilization snapshot via
// `docker stats --no-stream`.
package dockerapi

import (
	"context"
	"encoding/json"
	"strconv"
	"strings"

	"omnibench/internal/dockerrun"
	"omnibench/internal/target"
)

// ContainerStat holds one container's point-in-time CPU/memory/IO metrics.
type ContainerStat struct {
	ID       string  `json:"id"`
	Name     string  `json:"name"`
	CPUPerc  string  `json:"cpuPerc"`
	CPUValue float64 `json:"cpuValue"`
	MemUsage string  `json:"memUsage"`
	MemPerc  string  `json:"memPerc"`
	MemValue float64 `json:"memValue"`
	NetIO    string  `json:"netIO"`
	BlockIO  string  `json:"blockIO"`
	PIDs     string  `json:"pids"`
}

// Stats returns a point-in-time resource snapshot for all running containers
// on the target.
func Stats(ctx context.Context, t target.Target) ([]ContainerStat, error) {
	out, err := dockerrun.Run(ctx, t, "stats", "--no-stream", "--format", "{{json .}}")
	if err != nil {
		return nil, err
	}

	var stats []ContainerStat
	for _, line := range strings.Split(strings.TrimSpace(out), "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		var raw struct {
			ID       string `json:"ID"`
			Name     string `json:"Name"`
			CPUPerc  string `json:"CPUPerc"`
			MemUsage string `json:"MemUsage"`
			MemPerc  string `json:"MemPerc"`
			NetIO    string `json:"NetIO"`
			BlockIO  string `json:"BlockIO"`
			PIDs     string `json:"PIDs"`
		}
		if err := json.Unmarshal([]byte(line), &raw); err != nil {
			continue
		}
		stats = append(stats, ContainerStat{
			ID:       raw.ID,
			Name:     strings.TrimPrefix(raw.Name, "/"),
			CPUPerc:  raw.CPUPerc,
			CPUValue: parsePercent(raw.CPUPerc),
			MemUsage: raw.MemUsage,
			MemPerc:  raw.MemPerc,
			MemValue: parsePercent(raw.MemPerc),
			NetIO:    raw.NetIO,
			BlockIO:  raw.BlockIO,
			PIDs:     raw.PIDs,
		})
	}
	return stats, nil
}

func parsePercent(s string) float64 {
	s = strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(s), "%"))
	v, err := strconv.ParseFloat(s, 64)
	if err != nil || v < 0 {
		return 0
	}
	return v
}

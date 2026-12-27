package services

import (
	"context"
	"time"

	"omnibench/internal/sysutil"
)

// PortService exposes the local port-occupancy inspector + process killer.
type PortService struct{}

func NewPortService() *PortService { return &PortService{} }

// PortEntry mirrors sysutil.PortEntry for bindings.
type PortEntry struct {
	Protocol string `json:"protocol"`
	Local    string `json:"local"`
	Port     int    `json:"port"`
	State    string `json:"state"`
	PID      int    `json:"pid"`
}

// ProcessInfo mirrors sysutil.ProcessInfo for bindings.
type ProcessInfo struct {
	Name   string `json:"name"`
	PID    int    `json:"pid"`
	Memory string `json:"memory,omitempty"`
}

// PortInspectResult is what the frontend toolbox renders.
type PortInspectResult struct {
	Port    int           `json:"port"`
	Entries []PortEntry   `json:"entries"`
	Procs   []ProcessInfo `json:"procs"`
}

// InspectPort returns who is listening on port (0 = list all listening ports).
func (p *PortService) InspectPort(port int) (PortInspectResult, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	entries, procs, err := sysutil.FindPortOwners(ctx, port)
	if err != nil {
		return PortInspectResult{}, err
	}
	outE := make([]PortEntry, 0, len(entries))
	for _, e := range entries {
		outE = append(outE, PortEntry{Protocol: e.Protocol, Local: e.Local, Port: e.Port, State: e.State, PID: e.PID})
	}
	outP := make([]ProcessInfo, 0, len(procs))
	for _, pr := range procs {
		outP = append(outP, ProcessInfo{Name: pr.Name, PID: pr.PID, Memory: pr.Memory})
	}
	return PortInspectResult{Port: port, Entries: outE, Procs: outP}, nil
}

// KillProcessByID force-terminates a local process by PID.
func (p *PortService) KillProcessByID(pid int) error {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	return sysutil.KillProcess(ctx, pid)
}

// DevToolsService exposes JSON/YAML formatting + cron helpers.
type DevToolsService struct{}

func NewDevToolsService() *DevToolsService { return &DevToolsService{} }

// FormatJSON pretty-prints JSON (4-space indent).
func (d *DevToolsService) FormatJSON(raw string) (string, error) { return sysutil.FormatJSON(raw) }

// MinifyJSON compacts JSON.
func (d *DevToolsService) MinifyJSON(raw string) (string, error) { return sysutil.MinifyJSON(raw) }

// ValidateYAML validates a YAML document and returns the first error.
func (d *DevToolsService) ValidateYAML(raw string) error { return sysutil.ValidateYAML(raw) }

// DescribeCron explains a 5-field cron expression in Chinese.
func (d *DevToolsService) DescribeCron(expr string) (string, error) { return sysutil.DescribeCron(expr) }

// NextCronRuns returns the next n fire times ("2006-01-02 15:04:05") of a cron.
func (d *DevToolsService) NextCronRuns(expr string, n int) ([]string, error) {
	times, err := sysutil.NextCronRuns(expr, n)
	if err != nil {
		return nil, err
	}
	out := make([]string, len(times))
	for i, ts := range times {
		out[i] = ts.Format("2006-01-02 15:04:05")
	}
	return out, nil
}

// Package sysutil provides small host-system diagnostics used by the Deploy
// toolbox: port ownership lookup and process termination on Windows.
package sysutil

import (
	"context"
	"fmt"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// PortEntry is one port-to-process mapping.
type PortEntry struct {
	Protocol string `json:"protocol"`
	Local    string `json:"local"`
	Port     int    `json:"port"`
	State    string `json:"state"`
	PID      int    `json:"pid"`
}

// ProcessInfo describes a process owning a port.
type ProcessInfo struct {
	Name   string `json:"name"`
	PID    int    `json:"pid"`
	Memory string `json:"memory,omitempty"`
}

var netstatAddrRe = regexp.MustCompile(`^(?:\[[^\]]+\]|[0-9.]+):(\d+)$`)

// parseNetstatLine parses one line of `netstat -ano` output (Windows).
func parseNetstatLine(line string) (PortEntry, bool) {
	fields := strings.Fields(line)
	if len(fields) < 4 || (fields[0] != "TCP" && fields[0] != "UDP") {
		return PortEntry{}, false
	}
	m := netstatAddrRe.FindStringSubmatch(fields[1])
	if m == nil {
		return PortEntry{}, false
	}
	port, err := strconv.Atoi(m[1])
	if err != nil || port <= 0 {
		return PortEntry{}, false
	}
	pid := 0
	if fields[0] == "UDP" {
		// UDP lines: Proto Local Foreign <PID> (no state)
		pid, _ = strconv.Atoi(fields[len(fields)-1])
		return PortEntry{
			Protocol: "UDP",
			Local:    fields[1],
			Port:     port,
			State:    "",
			PID:      pid,
		}, true
	}
	// TCP lines: Proto Local Foreign State PID
	if len(fields) < 5 {
		return PortEntry{}, false
	}
	pid, err = strconv.Atoi(fields[len(fields)-1])
	if err != nil {
		return PortEntry{}, false
	}
	return PortEntry{
		Protocol: "TCP",
		Local:    fields[1],
		Port:     port,
		State:    fields[3],
		PID:      pid,
	}, true
}

// parseTasklistCSVLine parses one CSV row of `tasklist /fo csv /nh`.
func parseTasklistCSVLine(line string) (ProcessInfo, error) {
	fields := strings.Split(strings.TrimSpace(line), `","`)
	if len(fields) < 2 {
		return ProcessInfo{}, fmt.Errorf("无法解析进程行: %s", line)
	}
	name := strings.Trim(fields[0], `"`)
	pid, err := strconv.Atoi(strings.Trim(fields[1], `"`))
	if err != nil {
		return ProcessInfo{}, fmt.Errorf("无效 PID: %s", fields[1])
	}
	mem := ""
	if len(fields) >= 5 {
		mem = strings.Trim(fields[4], `"`)
	}
	return ProcessInfo{Name: name, PID: pid, Memory: mem}, nil
}

func runCapture(ctx context.Context, timeout time.Duration, name string, args ...string) (string, error) {
	cctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	cmd := exec.CommandContext(cctx, name, args...)
	hideWindow(cmd)
	out, err := cmd.CombinedOutput()
	return string(out), err
}

// FindPortOwners returns which processes listen on the given port (0 = all).
// Windows implementation uses netstat -ano + tasklist for image names.
func FindPortOwners(ctx context.Context, port int) ([]PortEntry, []ProcessInfo, error) {
	out, err := runCapture(ctx, 20*time.Second, "netstat", "-ano")
	if err != nil {
		return nil, nil, fmt.Errorf("执行 netstat 失败: %w", err)
	}
	var entries []PortEntry
	for _, line := range strings.Split(out, "\n") {
		e, ok := parseNetstatLine(line)
		if !ok {
			continue
		}
		if port > 0 && e.Port != port {
			continue
		}
		entries = append(entries, e)
	}
	if len(entries) == 0 {
		return entries, nil, nil
	}

	// Collect unique PIDs and fetch image names via tasklist.
	pidSet := map[int]bool{}
	for _, e := range entries {
		if e.PID > 0 {
			pidSet[e.PID] = true
		}
	}
	tlOut, tlErr := runCapture(ctx, 20*time.Second, "tasklist", "/fo", "csv", "/nh")
	procsByPid := map[int]ProcessInfo{}
	if tlErr == nil {
		for _, line := range strings.Split(tlOut, "\n") {
			p, err := parseTasklistCSVLine(line)
			if err != nil {
				continue
			}
			procsByPid[p.PID] = p
		}
	}
	var procs []ProcessInfo
	for pid := range pidSet {
		if p, ok := procsByPid[pid]; ok {
			procs = append(procs, p)
		} else {
			procs = append(procs, ProcessInfo{Name: fmt.Sprintf("PID %d", pid), PID: pid})
		}
	}
	return entries, procs, nil
}

// KillProcess force-terminates a process by PID (taskkill /F /T).
func KillProcess(ctx context.Context, pid int) error {
	if pid <= 0 {
		return fmt.Errorf("无效 PID: %d", pid)
	}
	cctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	out, err := exec.CommandContext(cctx, "taskkill", "/F", "/T", "/PID", strconv.Itoa(pid)).CombinedOutput()
	if err != nil {
		return fmt.Errorf("结束进程 %d 失败: %s", pid, strings.TrimSpace(string(out)))
	}
	return nil
}

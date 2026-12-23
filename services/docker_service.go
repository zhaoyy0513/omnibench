package services

import (
	"context"
	"fmt"
	"sync"
	"time"

	"omnibench/internal/dockerapi"
	"omnibench/internal/target"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// LogEvent is one line of container log output, pushed to the frontend over
// the "docker:log" event. RequestID lets multiple log panels (or a panel
// that got reopened after switching containers) tell their lines apart.
type LogEvent struct {
	RequestID string `json:"requestId"`
	Line      string `json:"line"`
	Done      bool   `json:"done"`
	Err       string `json:"err,omitempty"`
}

func init() {
	application.RegisterEvent[LogEvent]("docker:log")
}

// DockerService lists/controls containers and streams their logs, on the
// local machine or any configured remote target.
type DockerService struct {
	store *target.Store

	mu           sync.Mutex
	cancels      map[string]context.CancelFunc
	queryCancels map[string]context.CancelFunc
}

func NewDockerService(store *target.Store) *DockerService {
	return &DockerService{
		store:        store,
		cancels:      map[string]context.CancelFunc{},
		queryCancels: map[string]context.CancelFunc{},
	}
}

// acquireQueryContext cancels any previous in-flight query in the same slot
// ("containers", "stats", "images", "df") so switching away from an offline
// LAN server aborts its pending dial immediately instead of queuing up.
func (d *DockerService) acquireQueryContext(slot string, timeout time.Duration) (context.Context, context.CancelFunc) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	d.mu.Lock()
	if prev, ok := d.queryCancels[slot]; ok {
		prev()
	}
	d.queryCancels[slot] = cancel
	d.mu.Unlock()
	return ctx, cancel
}

// CancelActiveQueries aborts all in-flight list/stats/df queries immediately
// (called when the user switches target servers).
func (d *DockerService) CancelActiveQueries() {
	d.mu.Lock()
	for k, cancel := range d.queryCancels {
		cancel()
		delete(d.queryCancels, k)
	}
	d.mu.Unlock()
}

func (d *DockerService) resolveTarget(targetID string) (target.Target, error) {
	targets, err := d.store.List()
	if err != nil {
		return target.Target{}, err
	}
	for _, t := range targets {
		if t.ID == targetID {
			return t, nil
		}
	}
	return target.Target{}, fmt.Errorf("未找到目标: %s", targetID)
}

func (d *DockerService) ListContainers(targetID string) ([]dockerapi.Container, error) {
	t, err := d.resolveTarget(targetID)
	if err != nil {
		return nil, err
	}
	ctx, cancel := d.acquireQueryContext("containers", 15*time.Second)
	defer cancel()
	return dockerapi.List(ctx, t)
}

// ListContainerStats returns a point-in-time CPU/memory/IO snapshot for all
// running containers on the target.
func (d *DockerService) ListContainerStats(targetID string) ([]dockerapi.ContainerStat, error) {
	t, err := d.resolveTarget(targetID)
	if err != nil {
		return nil, err
	}
	ctx, cancel := d.acquireQueryContext("stats", 15*time.Second)
	defer cancel()
	return dockerapi.Stats(ctx, t)
}

// ListImages returns every image on the target, newest build first.
func (d *DockerService) ListImages(targetID string) ([]dockerapi.Image, error) {
	t, err := d.resolveTarget(targetID)
	if err != nil {
		return nil, err
	}
	ctx, cancel := d.acquireQueryContext("images", 20*time.Second)
	defer cancel()
	return dockerapi.ListImages(ctx, t)
}

// RemoveImage deletes an image from the target by id.
func (d *DockerService) RemoveImage(targetID, imageID string) error {
	t, err := d.resolveTarget(targetID)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	return dockerapi.RemoveImage(ctx, t, imageID)
}

func (d *DockerService) ContainerAction(targetID, containerID, action string) error {
	t, err := d.resolveTarget(targetID)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	defer cancel()
	return dockerapi.Action(ctx, t, containerID, action)
}

// InspectContainer returns the curated detail view (ports, mounts, env,
// networks, labels, swarm detection) for one container.
func (d *DockerService) InspectContainer(targetID, containerID string) (*dockerapi.ContainerDetail, error) {
	t, err := d.resolveTarget(targetID)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	return dockerapi.Inspect(ctx, t, containerID)
}

// ReplaceImage swaps the image behind a container. Plain containers are
// recreated in place with the same name/ports/mounts/env; Swarm service
// tasks trigger `docker service update --image` on the owning service
// instead.
func (d *DockerService) ReplaceImage(targetID, containerID, newImage string) error {
	t, err := d.resolveTarget(targetID)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 180*time.Second)
	defer cancel()
	return dockerapi.ReplaceImage(ctx, t, containerID, newImage)
}

// RecreateContainer recreates a plain container in place with edited image,
// ports, mounts, environment variables, restart policy, and network.
func (d *DockerService) RecreateContainer(targetID string, req dockerapi.RecreateRequest) error {
	t, err := d.resolveTarget(targetID)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 180*time.Second)
	defer cancel()
	return dockerapi.RecreateContainer(ctx, t, req)
}

// UpdateRestartPolicy changes a container's restart policy in place
// (`docker update --restart`) -- instant, no recreate. policy is one of
// no | always | unless-stopped | on-failure[:N].
func (d *DockerService) UpdateRestartPolicy(targetID, containerID, policy string) error {
	t, err := d.resolveTarget(targetID)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	return dockerapi.UpdateRestartPolicy(ctx, t, containerID, policy)
}

// SearchImages searches Docker Hub from the target machine, official
// images first, then by star count; top 30 results.
func (d *DockerService) SearchImages(targetID, query string) ([]dockerapi.RemoteImage, error) {
	t, err := d.resolveTarget(targetID)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	return dockerapi.SearchImages(ctx, t, query)
}

// PullImage downloads an image from the registry onto the target. Generous
// timeout: a first pull of a big image on a slow link is minutes.
func (d *DockerService) PullImage(targetID, image string) error {
	t, err := d.resolveTarget(targetID)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	return dockerapi.PullImage(ctx, t, image)
}

// StreamPullImage pulls image on targetID and streams progress lines over
// "docker:log" under requestID. Cancel via StopLogs(requestID).
func (d *DockerService) StreamPullImage(targetID, image, requestID string) error {
	t, err := d.resolveTarget(targetID)
	if err != nil {
		return err
	}
	d.StopLogs(requestID)

	ctx, cancel := context.WithCancel(context.Background())
	d.mu.Lock()
	d.cancels[requestID] = cancel
	d.mu.Unlock()

	app := application.Get()
	go func() {
		defer func() {
			d.mu.Lock()
			delete(d.cancels, requestID)
			d.mu.Unlock()
		}()

		err := dockerapi.StreamPullImage(ctx, t, image, func(line string) {
			app.Event.Emit("docker:log", LogEvent{RequestID: requestID, Line: line})
		})

		errMsg := ""
		if err != nil && ctx.Err() == nil {
			errMsg = err.Error()
		}
		app.Event.Emit("docker:log", LogEvent{RequestID: requestID, Done: true, Err: errMsg})
	}()
	return nil
}

// GetDiskUsage returns the `docker system df` breakdown on targetID.
func (d *DockerService) GetDiskUsage(targetID string) ([]dockerapi.DiskUsageRow, error) {
	t, err := d.resolveTarget(targetID)
	if err != nil {
		return nil, err
	}
	ctx, cancel := d.acquireQueryContext("df", 20*time.Second)
	defer cancel()
	return dockerapi.DiskUsage(ctx, t)
}

// PruneImages removes dangling images (and optionally BuildKit cache) on
// targetID and returns the reclaimed space summary.
func (d *DockerService) PruneImages(targetID string, includeBuildCache bool) (string, error) {
	t, err := d.resolveTarget(targetID)
	if err != nil {
		return "", err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	return dockerapi.Prune(ctx, t, includeBuildCache)
}

// TransferImage streams an image directly from srcTargetID to dstTargetID
// (`docker save` -> gzip -> `docker load`), emitting progress lines over
// "docker:log" under requestID. Cancel via StopLogs(requestID).
func (d *DockerService) TransferImage(srcTargetID, dstTargetID, image, requestID string) error {
	src, err := d.resolveTarget(srcTargetID)
	if err != nil {
		return err
	}
	dst, err := d.resolveTarget(dstTargetID)
	if err != nil {
		return err
	}
	d.StopLogs(requestID)

	ctx, cancel := context.WithCancel(context.Background())
	d.mu.Lock()
	d.cancels[requestID] = cancel
	d.mu.Unlock()

	app := application.Get()
	go func() {
		defer func() {
			d.mu.Lock()
			delete(d.cancels, requestID)
			d.mu.Unlock()
		}()

		err := dockerapi.TransferImage(ctx, src, dst, image, func(line string) {
			app.Event.Emit("docker:log", LogEvent{RequestID: requestID, Line: line})
		})

		errMsg := ""
		if err != nil && ctx.Err() == nil {
			errMsg = err.Error()
		}
		app.Event.Emit("docker:log", LogEvent{RequestID: requestID, Done: true, Err: errMsg})
	}()
	return nil
}

// StreamLogs starts streaming logs for containerID under requestID and
// returns immediately; lines arrive as "docker:log" events carrying the same
// requestID. A previous stream under the same requestID is cancelled first,
// so the frontend can just call this again when the user switches containers.
func (d *DockerService) StreamLogs(targetID, containerID, requestID string) error {
	return d.StreamLogsWithTail(targetID, containerID, "500", requestID)
}

// StreamLogsWithTail starts streaming logs with a configurable --tail count
// ("100", "500", "2000", or "all").
func (d *DockerService) StreamLogsWithTail(targetID, containerID, tail, requestID string) error {
	t, err := d.resolveTarget(targetID)
	if err != nil {
		return err
	}
	d.StopLogs(requestID)

	ctx, cancel := context.WithCancel(context.Background())
	d.mu.Lock()
	d.cancels[requestID] = cancel
	d.mu.Unlock()

	app := application.Get()
	go func() {
		defer func() {
			d.mu.Lock()
			delete(d.cancels, requestID)
			d.mu.Unlock()
		}()

		err := dockerapi.LogsWithTail(ctx, t, containerID, tail, func(line string) {
			app.Event.Emit("docker:log", LogEvent{RequestID: requestID, Line: line})
		})

		errMsg := ""
		if err != nil && ctx.Err() == nil {
			errMsg = err.Error()
		}
		app.Event.Emit("docker:log", LogEvent{RequestID: requestID, Done: true, Err: errMsg})
	}()
	return nil
}

// StopLogs cancels the stream started under requestID, if any. Call it when
// the user closes the log panel or switches to a different container.
func (d *DockerService) StopLogs(requestID string) {
	d.mu.Lock()
	cancel, ok := d.cancels[requestID]
	delete(d.cancels, requestID)
	d.mu.Unlock()
	if ok {
		cancel()
	}
}

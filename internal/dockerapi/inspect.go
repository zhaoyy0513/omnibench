// Container detail (docker inspect) and Portainer-style image replace:
// destroy the old container and recreate it with the same ports / mounts /
// env / restart policy against a new image. Swarm-managed task containers
// are detected by their com.docker.swarm.* labels and replaced with
// `docker service update --image` instead.
package dockerapi

import (
	"context"
	"encoding/json"
	"fmt"
	"sort"
	"strconv"
	"strings"

	"omnibench/internal/dockerrun"
	"omnibench/internal/target"
)

// swarmServiceLabel marks a container as a Swarm service task; its value is
// the service name `docker service update` needs.
const swarmServiceLabel = "com.docker.swarm.service.name"

// PortMap is one published port: how the container port maps to the host.
// RunSpec is the exact "-p" argument that recreates this mapping.
type PortMap struct {
	Container string `json:"container"` // "6379/tcp"
	Host      string `json:"host"`      // "6379" or "127.0.0.1:6379"
	RunSpec   string `json:"runSpec"`   // "6379:6379/tcp" or "127.0.0.1:6379:6379/tcp"
}

// Mount is one volume/bind mount of the container.
type Mount struct {
	Type        string `json:"type"` // volume | bind
	Name        string `json:"name"` // volume name (volume mounts)
	Source      string `json:"source"`
	Destination string `json:"destination"`
	RW          bool   `json:"rw"`
}

// NetworkInfo is one network the container is attached to.
type NetworkInfo struct {
	Name string `json:"name"`
	IP   string `json:"ip"`
}

// ContainerDetail is the curated inspect result the frontend renders.
type ContainerDetail struct {
	ID            string            `json:"id"`
	Name          string            `json:"name"`
	Image         string            `json:"image"`    // Config.Image: the tag the container was started with
	ImageID       string            `json:"imageId"`  // sha256 without prefix
	State         string            `json:"state"`    // running / exited / paused ...
	Created       string            `json:"created"`
	StartedAt     string            `json:"startedAt"`
	RestartCount  int               `json:"restartCount"`
	RestartPolicy string            `json:"restartPolicy"` // no / always / unless-stopped / on-failure
	// RestartMaxRetry carries the on-failure retry count so replace can
	// reconstruct "on-failure:N" verbatim.
	RestartMaxRetry int      `json:"restartMaxRetry"`
	Entrypoint      []string `json:"entrypoint"`
	Cmd           []string          `json:"cmd"`
	Env           []string          `json:"env"`
	UserEnv       []string          `json:"userEnv"`
	Ports         []PortMap         `json:"ports"`
	Mounts        []Mount           `json:"mounts"`
	Networks      []NetworkInfo     `json:"networks"`
	Labels        map[string]string `json:"labels"`
	// Swarm detection: a container scheduled by Swarm carries the service
	// label; its lifecycle belongs to the service, not to `docker run`.
	IsSwarm       bool              `json:"isSwarm"`
	SwarmService  string            `json:"swarmService"`
	SwarmTaskName string            `json:"swarmTaskName"`
}

// inspectRaw mirrors only the parts of `docker inspect` JSON this app uses;
// everything else is ignored by the unmarshaller.
type inspectRaw struct {
	ID      string `json:"Id"`
	Name    string `json:"Name"`
	Created string `json:"Created"`
	Image   string `json:"Image"`
	State   struct {
		Status       string `json:"Status"`
		StartedAt    string `json:"StartedAt"`
		RestartCount int    `json:"RestartCount"`
	} `json:"State"`
	Config struct {
		Image      string            `json:"Image"`
		Env        []string          `json:"Env"`
		Cmd        []string          `json:"Cmd"`
		Entrypoint []string          `json:"Entrypoint"`
		Labels     map[string]string `json:"Labels"`
	} `json:"Config"`
	HostConfig struct {
		PortBindings map[string][]struct {
			HostIp   string `json:"HostIp"`
			HostPort string `json:"HostPort"`
		} `json:"PortBindings"`
		RestartPolicy struct {
			Name              string `json:"Name"`
			MaximumRetryCount int    `json:"MaximumRetryCount"`
		} `json:"RestartPolicy"`
		NetworkMode string `json:"NetworkMode"`
	} `json:"HostConfig"`
	Mounts []struct {
		Type        string `json:"Type"`
		Name        string `json:"Name"`
		Source      string `json:"Source"`
		Destination string `json:"Destination"`
		RW          bool   `json:"RW"`
	} `json:"Mounts"`
	NetworkSettings struct {
		Networks map[string]struct {
			IPAddress string `json:"IPAddress"`
		} `json:"Networks"`
	} `json:"NetworkSettings"`
}

// Inspect runs `docker inspect` for containerID and distills it into
// ContainerDetail.
func Inspect(ctx context.Context, t target.Target, containerID string) (*ContainerDetail, error) {
	out, err := dockerrun.Run(ctx, t, "inspect", "--format", "{{json .}}", containerID)
	if err != nil {
		return nil, err
	}
	var raw inspectRaw
	if err := json.Unmarshal([]byte(strings.TrimSpace(out)), &raw); err != nil {
		return nil, fmt.Errorf("解析 docker inspect 输出失败: %w", err)
	}
	d := raw.toDetail()
	if cfg, cerr := imageConfig(ctx, t, d.Image); cerr == nil && cfg != nil {
		d.UserEnv = envExcept(d.Env, cfg.Env)
	} else {
		d.UserEnv = d.Env
	}
	return &d, nil
}

func (r inspectRaw) toDetail() ContainerDetail {
	labels := r.Config.Labels
	if labels == nil {
		labels = map[string]string{}
	}
	d := ContainerDetail{
		ID:              r.ID,
		Name:            strings.TrimPrefix(r.Name, "/"),
		Image:           r.Config.Image,
		ImageID:         strings.TrimPrefix(r.Image, "sha256:"),
		State:           r.State.Status,
		Created:         r.Created,
		StartedAt:       r.State.StartedAt,
		RestartCount:    r.State.RestartCount,
		RestartPolicy:   r.HostConfig.RestartPolicy.Name,
		RestartMaxRetry: r.HostConfig.RestartPolicy.MaximumRetryCount,
		Entrypoint:      r.Config.Entrypoint,
		Cmd:             r.Config.Cmd,
		Env:             r.Config.Env,
		Labels:          labels,
	}
	if svc := labels[swarmServiceLabel]; svc != "" {
		d.IsSwarm = true
		d.SwarmService = svc
		d.SwarmTaskName = labels["com.docker.swarm.task.name"]
	}

	// Ports: walk the bindings map; a wildcard/unset HostIp stays out of the
	// display and RunSpec so the recreate command stays clean.
	for cport, binds := range r.HostConfig.PortBindings {
		for _, b := range binds {
			specific := b.HostIp != "" && b.HostIp != "0.0.0.0" && b.HostIp != "::"
			host := b.HostPort
			runSpec := b.HostPort + ":" + cport
			if specific {
				host = b.HostIp + ":" + b.HostPort
				runSpec = b.HostIp + ":" + runSpec
			}
			d.Ports = append(d.Ports, PortMap{Container: cport, Host: host, RunSpec: runSpec})
		}
	}
	sort.Slice(d.Ports, func(i, j int) bool { return d.Ports[i].Container < d.Ports[j].Container })

	for _, m := range r.Mounts {
		d.Mounts = append(d.Mounts, Mount{
			Type: m.Type, Name: m.Name, Source: m.Source, Destination: m.Destination, RW: m.RW,
		})
	}

	// Networks: a map, so sort by name for stable display.
	names := make([]string, 0, len(r.NetworkSettings.Networks))
	for name := range r.NetworkSettings.Networks {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		d.Networks = append(d.Networks, NetworkInfo{Name: name, IP: r.NetworkSettings.Networks[name].IPAddress})
	}
	return d
}

// ReplaceImage swaps the image behind a container:
//   - Swarm task: `docker service update --image` on the owning service
//     (incremental update -- every other service setting is kept by Swarm).
//   - Plain container: recreate -- destroy the container and `docker run`
//     a new one with the same name, ports, mounts, env, restart policy and
//     network against the new image. Named/anonymous volumes are re-attached
//     by name so data survives.
//
// The new image is verified available (pull, or already local) BEFORE any
// destruction: a typo'd tag must abort, not leave the old container gone.
func ReplaceImage(ctx context.Context, t target.Target, containerID, newImage string) error {
	if newImage == "" {
		return fmt.Errorf("镜像不能为空")
	}
	if _, err := dockerrun.Run(ctx, t, "pull", newImage); err != nil {
		// pull can fail for locally-built images with no registry copy;
		// only abort when the image doesn't exist locally either.
		if _, ierr := dockerrun.Run(ctx, t, "image", "inspect", newImage); ierr != nil {
			return fmt.Errorf("新镜像 %s 拉取失败且本地不存在，已取消替换: %s", newImage, err)
		}
	}

	// Swarm-first check: works whether the caller passed a task container ID,
	// full task container name, OR directly the Swarm service name!
	if svc, isSwarm := ResolveSwarmService(ctx, t, containerID); isSwarm {
		_, err := dockerrun.Run(ctx, t, "service", "update", "--force", "--image", newImage, svc)
		return err
	}

	d, err := Inspect(ctx, t, containerID)
	if err != nil {
		return err
	}

	if d.IsSwarm {
		if d.SwarmService == "" {
			return fmt.Errorf("容器带有 Swarm 标记但缺少服务名，无法执行服务更新")
		}
		_, err := dockerrun.Run(ctx, t, "service", "update", "--force", "--image", newImage, d.SwarmService)
		return err
	}

	name := d.Name
	if name == "" {
		return fmt.Errorf("容器名为空，无法重建")
	}

	// The old image's own defaults must NOT be re-applied as flags: its
	// PATH, its entrypoint script (may not exist in the new image at all --
	// e2e caught exactly that with redis's docker-entrypoint.sh onto
	// alpine), its CMD. Only what the user overrode at run time (explicit
	// -e/--entrypoint/args) belongs in the recreate command. Deduct the old
	// image's config from the container's config; what remains is the delta.
	oldImageCfg, cfgErr := imageConfig(ctx, t, d.Image)
	userEnv, userEntrypoint, userCmd := d.Env, d.Entrypoint, d.Cmd
	if cfgErr == nil && oldImageCfg != nil {
		userEnv = envExcept(d.Env, oldImageCfg.Env)
		if equalStrings(d.Entrypoint, oldImageCfg.Entrypoint) {
			userEntrypoint = nil // inherited from the image, not user-set
		}
		if equalStrings(d.Cmd, oldImageCfg.Cmd) {
			userCmd = nil
		}
	}

	args := []string{"run", "-d", "--name", name}
	for _, p := range d.Ports {
		args = append(args, "-p", p.RunSpec)
	}
	for _, e := range userEnv {
		args = append(args, "-e", e)
	}
	for _, m := range d.Mounts {
		switch m.Type {
		case "bind":
			args = append(args, "-v", mountSpec(m.Source, m.Destination, m.RW))
		case "volume":
			if m.Name == "" {
				continue
			}
			args = append(args, "-v", mountSpec(m.Name, m.Destination, m.RW))
		}
	}
	if rp := d.RestartPolicy; rp != "" && rp != "no" {
		if rp == "on-failure" && d.RestartMaxRetry > 0 {
			rp = fmt.Sprintf("%s:%d", rp, d.RestartMaxRetry)
		}
		args = append(args, "--restart", rp)
	}
	// NetworkMode: default/bridge means the default bridge, nothing to pass.
	// Everything else (custom network, host, none, container:xxx) is passed
	// through verbatim -- docker run accepts all of these as --network.
	switch nm := d.networkMode(); nm {
	case "", "default", "bridge":
	default:
		args = append(args, "--network", nm)
	}
	// ponytail: a multi-element Entrypoint can't be expressed by the CLI's
	// single-value --entrypoint flag; single-element user-set ones are
	// carried over, everything else falls back to the new image's own
	// entrypoint.
	if len(userEntrypoint) == 1 {
		args = append(args, "--entrypoint", userEntrypoint[0])
	}
	args = append(args, newImage)
	args = append(args, userCmd...)

	// Replace semantics: the old container must go before the new one can
	// take its name. Nothing to remove just means the rm fails harmlessly.
	_, _ = dockerrun.Run(ctx, t, "rm", "-f", name)

	_, err = dockerrun.Run(ctx, t, args...)
	return err
}

// RecreateRequest carries user-edited container parameters for an in-place
// recreate (destroying the old container and starting a new one with updated
// image, ports, mounts, environment variables, restart policy, and network).
type RecreateRequest struct {
	ContainerID   string   `json:"containerId"`
	Name          string   `json:"name"`
	Image         string   `json:"image"`
	Ports         []string `json:"ports"`         // "hostPort:containerPort[/proto]"
	Mounts        []string `json:"mounts"`        // "srcOrVol:dest[:ro]"
	Env           []string `json:"env"`           // "KEY=VALUE" (user overrides)
	RestartPolicy string   `json:"restartPolicy"` // no | always | unless-stopped | on-failure[:N]
	Network       string   `json:"network"`       // optional network mode
}

// RecreateContainer recreates an existing plain container with edited ports,
// mounts, user env, image, and restart policy, while preserving any custom
// entrypoint/cmd overrides the container originally had.
func RecreateContainer(ctx context.Context, t target.Target, req RecreateRequest) error {
	req.Image = strings.TrimSpace(req.Image)
	if req.Image == "" {
		return fmt.Errorf("镜像不能为空")
	}

	d, err := Inspect(ctx, t, req.ContainerID)
	if err != nil {
		return err
	}
	if d.IsSwarm {
		return fmt.Errorf("Swarm 编排容器暂不支持单容器参数重建，请仅修改镜像触发服务滚动更新")
	}

	// Ensure target image is available before removing the existing container.
	if _, ierr := dockerrun.Run(ctx, t, "image", "inspect", req.Image); ierr != nil {
		if _, perr := dockerrun.Run(ctx, t, "pull", req.Image); perr != nil {
			return fmt.Errorf("镜像 %s 本地不存在且拉取失败，已取消重建: %s", req.Image, perr)
		}
	}

	name := strings.TrimSpace(req.Name)
	if name == "" {
		name = d.Name
	}
	if name == "" {
		return fmt.Errorf("容器名称不能为空")
	}

	oldImageCfg, cfgErr := imageConfig(ctx, t, d.Image)
	userEntrypoint, userCmd := d.Entrypoint, d.Cmd
	if cfgErr == nil && oldImageCfg != nil {
		if equalStrings(d.Entrypoint, oldImageCfg.Entrypoint) {
			userEntrypoint = nil
		}
		if equalStrings(d.Cmd, oldImageCfg.Cmd) {
			userCmd = nil
		}
	}

	args := []string{"run", "-d", "--name", name}
	for _, p := range req.Ports {
		p = strings.TrimSpace(p)
		if p != "" {
			args = append(args, "-p", p)
		}
	}
	for _, m := range req.Mounts {
		m = strings.TrimSpace(m)
		if m != "" {
			args = append(args, "-v", m)
		}
	}
	for _, e := range req.Env {
		e = strings.TrimSpace(e)
		if e != "" {
			args = append(args, "-e", e)
		}
	}
	rp := strings.TrimSpace(req.RestartPolicy)
	if rp == "" {
		rp = d.RestartPolicy
		if rp == "on-failure" && d.RestartMaxRetry > 0 {
			rp = fmt.Sprintf("%s:%d", rp, d.RestartMaxRetry)
		}
	}
	if rp != "" && rp != "no" {
		args = append(args, "--restart", rp)
	}

	nm := strings.TrimSpace(req.Network)
	if nm == "" {
		nm = d.networkMode()
	}
	switch nm {
	case "", "default", "bridge":
	default:
		args = append(args, "--network", nm)
	}

	if len(userEntrypoint) == 1 {
		args = append(args, "--entrypoint", userEntrypoint[0])
	}
	args = append(args, req.Image)
	args = append(args, userCmd...)

	// Remove the old container (by original ID, and any conflicting target name).
	_, _ = dockerrun.Run(ctx, t, "rm", "-f", d.ID)
	if name != d.Name {
		_, _ = dockerrun.Run(ctx, t, "rm", "-f", name)
	}

	_, err = dockerrun.Run(ctx, t, args...)
	return err
}

// networkMode re-derives the network from the detail: ContainerDetail
// intentionally doesn't carry the raw HostConfig, so use the first attached
// network's name when there is exactly one. ponytail: single-network
// containers are the norm; multi-network recreate via extra `docker network
// connect` calls can come later if a real user needs it.
func (d *ContainerDetail) networkMode() string {
	if len(d.Networks) == 1 {
		return d.Networks[0].Name
	}
	return ""
}

func mountSpec(srcOrVolume, dest string, rw bool) string {
	spec := srcOrVolume + ":" + dest
	if !rw {
		spec += ":ro"
	}
	return spec
}

// UpdateRestartPolicy changes a container's restart policy in place via
// `docker update` -- instant, no recreate, keeps the running state.
// policy: no | always | unless-stopped | on-failure[:N]
func UpdateRestartPolicy(ctx context.Context, t target.Target, containerID, policy string) error {
	switch {
	case policy == "no" || policy == "always" || policy == "unless-stopped" || policy == "on-failure":
	case strings.HasPrefix(policy, "on-failure:"):
		n := strings.TrimPrefix(policy, "on-failure:")
		if n == "" {
			return fmt.Errorf("on-failure 需要重试次数，如 on-failure:3")
		}
		if _, err := strconv.Atoi(n); err != nil {
			return fmt.Errorf("重试次数必须是数字: %s", n)
		}
	default:
		return fmt.Errorf("不支持的重启策略: %s", policy)
	}
	_, err := dockerrun.Run(ctx, t, "update", "--restart", policy, containerID)
	return err
}

// imageConfig fetches an image's baked-in Config (Env/Entrypoint/Cmd) so
// ReplaceImage can tell what the user passed at run time from what the
// image itself provides. Only those three fields are kept.
func imageConfig(ctx context.Context, t target.Target, image string) (*struct {
	Env        []string `json:"Env"`
	Entrypoint []string `json:"Entrypoint"`
	Cmd        []string `json:"Cmd"`
}, error) {
	out, err := dockerrun.Run(ctx, t, "image", "inspect", "--format", "{{json .Config}}", image)
	if err != nil {
		return nil, err
	}
	var cfg struct {
		Env        []string `json:"Env"`
		Entrypoint []string `json:"Entrypoint"`
		Cmd        []string `json:"Cmd"`
	}
	if err := json.Unmarshal([]byte(strings.TrimSpace(out)), &cfg); err != nil {
		return nil, fmt.Errorf("解析镜像配置失败: %w", err)
	}
	return &cfg, nil
}

// envExcept returns the entries of envs that are not inherited from the
// image's own Env list -- i.e. the user's explicit -e flags. Comparison is
// on the KEY only for inherited entries (a user may legitimately override
// an image value with the same key, which must survive the subtraction);
// entries absent from the image list are always kept.
func envExcept(envs, imageEnvs []string) []string {
	imageKeys := map[string]string{}
	for _, e := range imageEnvs {
		if k, _, ok := strings.Cut(e, "="); ok {
			imageKeys[k] = e
		}
	}
	var out []string
	for _, e := range envs {
		k, _, ok := strings.Cut(e, "=")
		if !ok {
			out = append(out, e)
			continue
		}
		if img, inherited := imageKeys[k]; inherited && img == e {
			continue // byte-identical to the image's value: inherited, skip
		}
		out = append(out, e)
	}
	return out
}

func equalStrings(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

package dockerapi

import (
	"context"
	"fmt"
	"strings"

	"omnibench/internal/dockerrun"
	"omnibench/internal/target"
)

// ImageRepo strips any :tag or @sha256:... digest suffix from a Docker image
// reference so "prime-rcs-error:1.0.2" and "prime-rcs-error:1.0.1" share the
// same repository key ("prime-rcs-error").
func ImageRepo(ref string) string {
	s := strings.TrimSpace(ref)
	if s == "" {
		return ""
	}
	if at := strings.Index(s, "@"); at >= 0 {
		s = s[:at]
	}
	// Only treat ':' as a tag separator when it appears after the last '/'
	// (so registry ports like "10.102.129.12:5000/app" are preserved).
	lastSlash := strings.LastIndex(s, "/")
	if colon := strings.LastIndex(s, ":"); colon > lastSlash {
		s = s[:colon]
	}
	return strings.TrimSpace(s)
}

// SanitizeServiceName derives a valid Docker container / Swarm service name
// from a user-supplied target or image tag (e.g. "dck0.prime/rcs-error:1.0.2"
// -> "rcs-error").
func SanitizeServiceName(raw string) string {
	repo := ImageRepo(raw)
	if repo == "" {
		return ""
	}
	if slash := strings.LastIndex(repo, "/"); slash >= 0 {
		repo = repo[slash+1:]
	}
	var b strings.Builder
	for _, r := range strings.ToLower(repo) {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9', r == '-', r == '_':
			b.WriteRune(r)
		case r == '.':
			b.WriteRune('-')
		}
	}
	return strings.Trim(b.String(), "-_")
}

// IsSwarmManager reports whether the target Docker Engine is an active Swarm
// manager capable of executing `docker service create / update`.
func IsSwarmManager(ctx context.Context, t target.Target) bool {
	out, err := dockerrun.Run(ctx, t, "info", "--format", "{{.Swarm.LocalNodeState}}|{{.Swarm.ControlAvailable}}")
	if err != nil {
		return false
	}
	parts := strings.Split(strings.TrimSpace(out), "|")
	return len(parts) == 2 && strings.EqualFold(strings.TrimSpace(parts[0]), "active") && strings.EqualFold(strings.TrimSpace(parts[1]), "true")
}

type swarmServiceEntry struct {
	Name     string
	Image    string
	Replicas string
}

func listSwarmServices(ctx context.Context, t target.Target) []swarmServiceEntry {
	out, err := dockerrun.Run(ctx, t, "service", "ls", "--format", "{{.Name}}\t{{.Image}}\t{{.Replicas}}")
	if err != nil {
		return nil
	}
	var res []swarmServiceEntry
	for _, line := range strings.Split(strings.TrimSpace(out), "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		parts := strings.Split(line, "\t")
		if len(parts) >= 2 {
			rep := ""
			if len(parts) >= 3 {
				rep = strings.TrimSpace(parts[2])
			}
			res = append(res, swarmServiceEntry{
				Name:     strings.TrimSpace(parts[0]),
				Image:    strings.TrimSpace(parts[1]),
				Replicas: rep,
			})
		}
	}
	return res
}

func matchesTarget(name, image, bindTarget, baseName, wantRepo, bindRepo string) bool {
	if name != "" {
		if bindTarget != "" && strings.EqualFold(name, bindTarget) {
			return true
		}
		if baseName != "" && strings.EqualFold(name, baseName) {
			return true
		}
	}
	imgRepo := ImageRepo(image)
	if imgRepo != "" {
		if wantRepo != "" && strings.EqualFold(imgRepo, wantRepo) {
			return true
		}
		if bindRepo != "" && strings.EqualFold(imgRepo, bindRepo) {
			return true
		}
	}
	return false
}

// SmartDeployImage updates or launches a service/container for newImage on
// target t using a 3-tier Swarm-aware strategy:
//  1. Running match (by service/container name OR image repository):
//     - Swarm task -> `docker service update --force --image <newImage> <svc>`
//     - Standalone -> lossless `ReplaceImage`
//  2. Stopped / scaled-to-0 match (existing Swarm service or exited container):
//     - Swarm service -> `docker service update --force --image <newImage>` (+ `--replicas 1` if 0/0)
//     - Exited container -> lossless `ReplaceImage` (recreates & starts it)
//  3. No match found at all -> start a fresh workload:
//     - Swarm manager -> `docker service create --name <baseName> ... <newImage>` (visible in Portainer Services)
//     - Standalone -> `docker run -d --name <baseName> --restart unless-stopped ... <newImage>`
func SmartDeployImage(
	ctx context.Context,
	t target.Target,
	bindTarget, newImage string,
	composePorts, composeEnv []string,
	emit func(string),
) error {
	bindTarget = strings.TrimSpace(bindTarget)
	wantRepo := ImageRepo(newImage)
	bindRepo := ImageRepo(bindTarget)
	baseName := SanitizeServiceName(bindTarget)
	if baseName == "" {
		baseName = SanitizeServiceName(newImage)
	}
	if baseName == "" {
		return fmt.Errorf("无法从镜像名 %s 推导出合法的服务/容器名", newImage)
	}

	containers, _ := List(ctx, t)

	// Tier 1: Prefer currently RUNNING container / Swarm task matching name or image repo.
	for _, c := range containers {
		if !strings.EqualFold(c.State, "running") {
			continue
		}
		matchName := c.Names
		if c.IsSwarm && c.SwarmService != "" {
			matchName = c.SwarmService
		}
		if !matchesTarget(matchName, c.Image, bindTarget, baseName, wantRepo, bindRepo) &&
			!matchesTarget(c.Names, c.Image, bindTarget, baseName, wantRepo, bindRepo) {
			continue
		}
		if c.IsSwarm && c.SwarmService != "" {
			emit(fmt.Sprintf("▶ 命中运行中的 Swarm 服务 [%s] (原镜像: %s)，执行滚动更新…", c.SwarmService, c.Image))
			if _, err := dockerrun.Run(ctx, t, "service", "update", "--force", "--image", newImage, c.SwarmService); err != nil {
				return fmt.Errorf("Swarm 服务 %s 滚动更新失败: %w", c.SwarmService, err)
			}
			emit(fmt.Sprintf("✔ Swarm 服务 [%s] 已滚动更新为 %s（Portainer Services 实时可见）", c.SwarmService, newImage))
			return nil
		}
		emit(fmt.Sprintf("▶ 命中运行中的独立容器 [%s] (原镜像: %s)，执行无损替换…", c.Names, c.Image))
		if err := ReplaceImage(ctx, t, c.ID, newImage); err != nil {
			return fmt.Errorf("独立容器 %s 无损替换失败: %w", c.Names, err)
		}
		emit(fmt.Sprintf("✔ 独立容器 [%s] 已无损更新为 %s（完整保留端口/挂载/网络/环境变量）", c.Names, newImage))
		return nil
	}

	// Tier 2a: No running container matched — check existing Swarm Services (including 0/0 scaled services).
	isSwarmMgr := IsSwarmManager(ctx, t)
	if isSwarmMgr {
		for _, svc := range listSwarmServices(ctx, t) {
			if !matchesTarget(svc.Name, svc.Image, bindTarget, baseName, wantRepo, bindRepo) {
				continue
			}
			args := []string{"service", "update", "--force", "--image", newImage}
			if strings.HasPrefix(svc.Replicas, "0/0") {
				args = append(args, "--replicas", "1")
				emit(fmt.Sprintf("▶ 命中已停止的 Swarm 服务 [%s] (%s)，更新镜像并拉起为 1 副本…", svc.Name, svc.Replicas))
			} else {
				emit(fmt.Sprintf("▶ 命中已有 Swarm 服务 [%s] (原镜像: %s)，执行滚动更新…", svc.Name, svc.Image))
			}
			args = append(args, svc.Name)
			if _, err := dockerrun.Run(ctx, t, args...); err != nil {
				return fmt.Errorf("Swarm 服务 %s 更新失败: %w", svc.Name, err)
			}
			emit(fmt.Sprintf("✔ Swarm 服务 [%s] 已更新并启动 %s", svc.Name, newImage))
			return nil
		}
	}

	// Tier 2b: Check stopped standalone containers matching name or image repo.
	for _, c := range containers {
		if strings.EqualFold(c.State, "running") || c.IsSwarm {
			continue
		}
		if !matchesTarget(c.Names, c.Image, bindTarget, baseName, wantRepo, bindRepo) {
			continue
		}
		emit(fmt.Sprintf("▶ 命中已停止的独立容器 [%s] (原镜像: %s)，使用新镜像重建并启动…", c.Names, c.Image))
		if err := ReplaceImage(ctx, t, c.ID, newImage); err != nil {
			return fmt.Errorf("重建容器 %s 失败: %w", c.Names, err)
		}
		emit(fmt.Sprintf("✔ 独立容器 [%s] 已更新并重新启动 (%s)", c.Names, newImage))
		return nil
	}

	// Tier 3: Nothing running or stopped exists — launch a brand-new Swarm service or standalone container!
	if isSwarmMgr {
		emit(fmt.Sprintf("▶ 未找到运行中或已有的匹配服务，检测到目标为 Swarm 管理节点，正在创建 Swarm 服务 [%s]…", baseName))
		args := []string{"service", "create", "--name", baseName}
		for _, p := range composePorts {
			if p = strings.TrimSpace(p); p != "" {
				args = append(args, "--publish", p)
			}
		}
		for _, e := range composeEnv {
			if e = strings.TrimSpace(e); e != "" {
				args = append(args, "--env", e)
			}
		}
		args = append(args, newImage)
		if _, err := dockerrun.Run(ctx, t, args...); err != nil {
			return fmt.Errorf("创建 Swarm 服务 %s 失败: %w", baseName, err)
		}
		emit(fmt.Sprintf("✔ 已通过 docker service create 启动新 Swarm 服务 [%s] (%s)，可在 Portainer Services 中查看", baseName, newImage))
		return nil
	}

	emit(fmt.Sprintf("▶ 未找到运行中或已有的匹配容器，正在作为独立容器启动 [%s]…", baseName))
	args := []string{"run", "-d", "--name", baseName, "--restart", "unless-stopped"}
	for _, p := range composePorts {
		if p = strings.TrimSpace(p); p != "" {
			args = append(args, "-p", p)
		}
	}
	for _, e := range composeEnv {
		if e = strings.TrimSpace(e); e != "" {
			args = append(args, "-e", e)
		}
	}
	args = append(args, newImage)
	if _, err := dockerrun.Run(ctx, t, args...); err != nil {
		return fmt.Errorf("启动新容器 %s 失败: %w", baseName, err)
	}
	emit(fmt.Sprintf("✔ 已启动新独立容器 [%s] (%s)", baseName, newImage))
	return nil
}

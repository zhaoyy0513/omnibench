package services

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"omnibench/internal/compose"
	"omnibench/internal/dockerapi"
	"omnibench/internal/dockerrun"
	"omnibench/internal/project"
	"omnibench/internal/settings"
	"omnibench/internal/target"

	"github.com/wailsapp/wails/v3/pkg/application"
)

func init() {
	application.RegisterEvent[LogEvent]("docker:buildlog")
}

// BuildService runs `docker build` (plus optional local PreBuildCmd and
// post-build lossless ReplaceImage) for a configured Project across single or
// multiple targets, streaming output live over "docker:buildlog".
type BuildService struct {
	projects *project.Store
	targets  *target.Store
	settings *settings.Store

	mu      sync.Mutex
	cancels map[string]context.CancelFunc
}

func NewBuildService(projects *project.Store, targets *target.Store, settingsStore *settings.Store) *BuildService {
	return &BuildService{
		projects: projects,
		targets:  targets,
		settings: settingsStore,
		cancels:  map[string]context.CancelFunc{},
	}
}

func (b *BuildService) resolveTarget(targetID string) (target.Target, error) {
	targets, err := b.targets.List()
	if err != nil {
		return target.Target{}, err
	}
	for _, candidate := range targets {
		if candidate.ID == targetID {
			return candidate, nil
		}
	}
	return target.Target{}, fmt.Errorf("未找到目标: %s", targetID)
}

// BuildableTargets returns every configured target (local, TCP, and SSH).
func (b *BuildService) BuildableTargets() ([]target.Target, error) {
	return b.targets.List()
}

// runPreBuild executes p.PreBuildCmd locally inside p.Path if configured, and
// for Java projects automatically refreshes any JAR_FILE= build-arg entry to
// the latest built jar. Returns the updated Project snapshot for building.
func (b *BuildService) preparePreBuildCommand(cmdText string, emit func(string)) (string, []string) {
	if b.settings == nil {
		return cmdText, nil
	}
	cfg, err := b.settings.Get()
	if err != nil {
		return cmdText, nil
	}

	var extraEnv []string
	var applied []string

	// Maven local repo & settings.xml injection when running mvn/mvnw
	lower := strings.ToLower(strings.TrimSpace(cmdText))
	isMvn := strings.HasPrefix(lower, "mvn ") || strings.HasPrefix(lower, "mvn.cmd ") ||
		strings.Contains(lower, "\\mvn") || strings.Contains(lower, "/mvn")
	if isMvn {
		if repo := strings.TrimSpace(cfg.MavenRepoDir); repo != "" && !strings.Contains(lower, "-dmaven.repo.local") {
			_ = os.MkdirAll(repo, 0o755)
			// On Windows cmd.exe/mvn.cmd, quotes inside -Dkey="val" are NOT stripped
			// and become literal quotes in the path! Wrap the whole -D flag only if needed.
			if strings.ContainsAny(repo, " \t") {
				cmdText = fmt.Sprintf(`%s "-Dmaven.repo.local=%s"`, cmdText, repo)
			} else {
				cmdText = fmt.Sprintf(`%s -Dmaven.repo.local=%s`, cmdText, repo)
			}
			applied = append(applied, "Maven仓库="+repo)
		}
		if sf := strings.TrimSpace(cfg.MavenSettingsFile); sf != "" &&
			!strings.Contains(lower, " -s ") && !strings.Contains(lower, "--settings") {
			if strings.ContainsAny(sf, " \t") {
				cmdText = fmt.Sprintf(`%s -s "%s"`, cmdText, sf)
			} else {
				cmdText = fmt.Sprintf(`%s -s %s`, cmdText, sf)
			}
			applied = append(applied, "settings.xml="+filepath.Base(sf))
		}
	}

	// Node / npm / pnpm unified root -> auto-create cache/ & global/
	if nodeRoot := strings.TrimSpace(cfg.NodeRootDir); nodeRoot != "" {
		cacheDir := filepath.Join(nodeRoot, "cache")
		globalDir := filepath.Join(nodeRoot, "global")
		_ = os.MkdirAll(cacheDir, 0o755)
		_ = os.MkdirAll(globalDir, 0o755)
		extraEnv = append(extraEnv,
			"npm_config_cache="+cacheDir,
			"npm_config_prefix="+globalDir,
			"PNPM_HOME="+globalDir,
		)
		applied = append(applied, "Node缓存="+cacheDir)
	}

	// Python / pip / uv unified root -> auto-create cache/ & packages/
	if pyRoot := strings.TrimSpace(cfg.PythonRootDir); pyRoot != "" {
		cacheDir := filepath.Join(pyRoot, "cache")
		pkgDir := filepath.Join(pyRoot, "packages")
		_ = os.MkdirAll(cacheDir, 0o755)
		_ = os.MkdirAll(pkgDir, 0o755)
		extraEnv = append(extraEnv,
			"PIP_CACHE_DIR="+cacheDir,
			"UV_CACHE_DIR="+filepath.Join(pyRoot, "uv-cache"),
			"PYTHONUSERBASE="+pkgDir,
		)
		applied = append(applied, "Pip缓存="+cacheDir)
	}

	if len(applied) > 0 {
		emit("ℹ 已应用路径设置: " + strings.Join(applied, " · "))
	}
	return cmdText, extraEnv
}

func (b *BuildService) runPreBuild(ctx context.Context, p project.Project, emit func(string)) (project.Project, error) {
	cmdText := strings.TrimSpace(p.PreBuildCmd)
	if cmdText != "" {
		effectiveCmd, extraEnv := b.preparePreBuildCommand(cmdText, emit)
		emit(fmt.Sprintf("▶ [1/2 本机预构建钩子] %s (目录: %s)", effectiveCmd, p.Path))
		if err := dockerrun.StreamLocalShellEnv(ctx, p.Path, effectiveCmd, extraEnv, emit); err != nil {
			return p, fmt.Errorf("构建前命令执行失败: %w", err)
		}
		emit("✔ 本机预构建命令完成")
	}

	if p.Kind == project.KindJava {
		if jarName, jerr := project.ScanLatestJarIn(p.Path, p.JarDir); jerr == nil && jarName != "" {
			hasArgInDockerfile := dockerfileDeclaresArg(p.DockerfileAbsPath(), "JAR_FILE")
			updated, changed := ensureJarBuildArg(p.BuildArgsText, jarName, hasArgInDockerfile)
			if changed {
				p.BuildArgsText = updated
				_, _ = b.projects.Save(p)
				emit(fmt.Sprintf("✔ 已自动同步最新 Jar 包参数: JAR_FILE=%s", jarName))
			}
		}
	}
	return p, nil
}

func dockerfileDeclaresArg(dockerfilePath, argName string) bool {
	data, err := os.ReadFile(dockerfilePath)
	if err != nil {
		return false
	}
	want := strings.ToUpper(argName)
	for _, line := range strings.Split(string(data), "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "#") {
			continue
		}
		fields := strings.Fields(trimmed)
		if len(fields) >= 2 && strings.EqualFold(fields[0], "ARG") {
			decl := strings.ToUpper(strings.SplitN(fields[1], "=", 2)[0])
			if decl == want {
				return true
			}
		}
	}
	return false
}

func ensureJarBuildArg(buildArgsText, jarName string, appendIfMissing bool) (string, bool) {
	lines := strings.Split(buildArgsText, "\n")
	found := false
	changed := false
	for i, line := range lines {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "JAR_FILE=") {
			found = true
			if trimmed != "JAR_FILE="+jarName {
				lines[i] = "JAR_FILE=" + jarName
				changed = true
			}
		}
	}
	if !found && appendIfMissing {
		if strings.TrimSpace(buildArgsText) == "" {
			return "JAR_FILE=" + jarName, true
		}
		return strings.TrimRight(buildArgsText, "\r\n") + "\nJAR_FILE=" + jarName, true
	}
	return strings.Join(lines, "\n"), changed
}

func (b *BuildService) buildOnTarget(ctx context.Context, p project.Project, t target.Target, emit func(string)) error {
	emit(fmt.Sprintf("▶ 开始镜像构建: %s → 节点 [%s]", p.ImageTag, t.Name))
	var err error
	if t.ConnMethod == target.ConnSSH && !t.IsLocal {
		dockerfileRel, relErr := p.DockerfileRelToContext()
		if relErr != nil {
			return relErr
		}
		err = dockerrun.StreamBuildSSH(ctx, t, p.ContextAbsPath(), dockerfileRel, p.ImageTag, p.BuildArgs(), emit)
	} else {
		args := []string{"build"}
		args = append(args, p.BuildArgs()...)
		args = append(args, "-f", p.DockerfileAbsPath())
		args = append(args, "-t", p.ImageTag)
		args = append(args, p.ContextAbsPath())
		err = dockerrun.Stream(ctx, t, emit, args...)
	}
	if err != nil {
		return err
	}

	// Optional automatic Swarm-aware lossless replace / start right after build succeeds.
	if p.AutoReplace {
		bindName := strings.TrimSpace(p.BindContainerName)
		if bindName == "" {
			bindName = p.ImageTag
		}
		var composePorts, composeEnv []string
		if prefill, found, err := compose.ReadFirstService(p.Path); err == nil && found {
			composePorts = prefill.Ports
			composeEnv = prefill.Env
		}
		if rerr := dockerapi.SmartDeployImage(ctx, t, bindName, p.ImageTag, composePorts, composeEnv, emit); rerr != nil {
			return fmt.Errorf("镜像已构建成功，但自动更新/启动失败: %w", rerr)
		}
	}
	return nil
}

// StartBuild runs optional PreBuildCmd + `docker build` (and optional
// AutoReplace) for projectID against a single targetID, streaming output over
// "docker:buildlog" under requestID.
func (b *BuildService) StartBuild(projectID, targetID, requestID string) error {
	p, err := b.projects.Get(projectID)
	if err != nil {
		return err
	}
	if err := p.ValidateForBuild(); err != nil {
		return err
	}
	t, err := b.resolveTarget(targetID)
	if err != nil {
		return err
	}

	b.StopBuild(requestID)

	ctx, cancel := context.WithCancel(context.Background())
	b.mu.Lock()
	b.cancels[requestID] = cancel
	b.mu.Unlock()

	app := application.Get()
	emit := func(line string) {
		app.Event.Emit("docker:buildlog", LogEvent{RequestID: requestID, Line: line})
	}

	go func() {
		defer func() {
			b.mu.Lock()
			delete(b.cancels, requestID)
			b.mu.Unlock()
		}()

		updatedProj, err := b.runPreBuild(ctx, p, emit)
		if err == nil {
			err = b.buildOnTarget(ctx, updatedProj, t, emit)
		}

		errMsg := ""
		if err != nil && ctx.Err() == nil {
			errMsg = err.Error()
		}
		app.Event.Emit("docker:buildlog", LogEvent{RequestID: requestID, Done: true, Err: errMsg})
	}()
	return nil
}

// MultiBuildTask describes one per-target build stream spawned by StartMultiBuild.
type MultiBuildTask struct {
	TargetID   string `json:"targetId"`
	TargetName string `json:"targetName"`
	RequestID  string `json:"requestId"`
}

// StartMultiBuild runs the project's PreBuildCmd ONCE locally (preventing
// concurrent local builds from racing on the same workspace) and then fans out
// `docker build` (plus optional AutoReplace) concurrently across every target
// in targetIDs. Each target gets its own requestId (`batchID + ":" + targetID`)
// so the multi-tab workbench can follow and cancel each server independently.
func (b *BuildService) StartMultiBuild(projectID string, targetIDs []string, batchID string) ([]MultiBuildTask, error) {
	p, err := b.projects.Get(projectID)
	if err != nil {
		return nil, err
	}
	if err := p.ValidateForBuild(); err != nil {
		return nil, err
	}
	if len(targetIDs) == 0 {
		return nil, fmt.Errorf("请至少选择一台目标服务器")
	}

	var resolved []target.Target
	seen := map[string]bool{}
	for _, id := range targetIDs {
		if seen[id] {
			continue
		}
		seen[id] = true
		t, terr := b.resolveTarget(id)
		if terr != nil {
			return nil, terr
		}
		resolved = append(resolved, t)
	}

	tasks := make([]MultiBuildTask, len(resolved))
	ctxs := make([]context.Context, len(resolved))
	preCtx, preCancel := context.WithCancel(context.Background())
	remaining := len(resolved)

	for i, t := range resolved {
		reqID := fmt.Sprintf("%s:%s", batchID, t.ID)
		b.StopBuild(reqID)
		ctx, cancel := context.WithCancel(context.Background())
		var once sync.Once
		wrappedCancel := func() {
			once.Do(func() {
				cancel()
				b.mu.Lock()
				remaining--
				cancelPre := remaining <= 0
				b.mu.Unlock()
				if cancelPre {
					preCancel()
				}
			})
		}
		b.mu.Lock()
		b.cancels[reqID] = wrappedCancel
		b.mu.Unlock()
		ctxs[i] = ctx
		tasks[i] = MultiBuildTask{
			TargetID:   t.ID,
			TargetName: t.Name,
			RequestID:  reqID,
		}
	}

	app := application.Get()
	broadcast := func(line string) {
		for _, tk := range tasks {
			app.Event.Emit("docker:buildlog", LogEvent{RequestID: tk.RequestID, Line: line})
		}
	}

	go func() {
		defer preCancel()

		updatedProj, preErr := b.runPreBuild(preCtx, p, broadcast)
		if preErr != nil {
			for _, tk := range tasks {
				b.StopBuild(tk.RequestID)
				errMsg := ""
				if preCtx.Err() == nil {
					errMsg = preErr.Error()
				}
				app.Event.Emit("docker:buildlog", LogEvent{
					RequestID: tk.RequestID,
					Done:      true,
					Err:       errMsg,
				})
			}
			return
		}

		var wg sync.WaitGroup
		for i, t := range resolved {
			wg.Add(1)
			go func(idx int, tgt target.Target) {
				defer wg.Done()
				reqID := tasks[idx].RequestID
				ctx := ctxs[idx]
				defer func() {
					b.mu.Lock()
					delete(b.cancels, reqID)
					b.mu.Unlock()
				}()
				if ctx.Err() != nil {
					app.Event.Emit("docker:buildlog", LogEvent{RequestID: reqID, Done: true})
					return
				}

				emit := func(line string) {
					app.Event.Emit("docker:buildlog", LogEvent{RequestID: reqID, Line: line})
				}
				err := b.buildOnTarget(ctx, updatedProj, tgt, emit)
				errMsg := ""
				if err != nil && ctx.Err() == nil {
					errMsg = err.Error()
				}
				app.Event.Emit("docker:buildlog", LogEvent{RequestID: reqID, Done: true, Err: errMsg})
			}(i, t)
		}
		wg.Wait()
	}()

	return tasks, nil
}

// StopBuild cancels the build started under requestID, if any.
func (b *BuildService) StopBuild(requestID string) {
	b.mu.Lock()
	cancel, ok := b.cancels[requestID]
	delete(b.cancels, requestID)
	b.mu.Unlock()
	if ok {
		cancel()
	}
}

// ComposePrefill mirrors compose.Prefill for the frontend binding.
type ComposePrefill struct {
	Found         bool     `json:"found"`
	ServiceName   string   `json:"serviceName"`
	ContainerName string   `json:"containerName"`
	Ports         []string `json:"ports"`
	Volumes       []string `json:"volumes"`
	Env           []string `json:"env"`
	Restart       string   `json:"restart"`
}

// GetComposePrefill returns prefill values from the first service in the
// project's compose file, if present.
func (b *BuildService) GetComposePrefill(projectID string) (ComposePrefill, error) {
	p, err := b.projects.Get(projectID)
	if err != nil {
		return ComposePrefill{}, err
	}
	prefill, found, err := compose.ReadFirstService(p.Path)
	if err != nil {
		return ComposePrefill{}, err
	}
	if !found {
		return ComposePrefill{Found: false}, nil
	}
	return ComposePrefill{
		Found:         true,
		ServiceName:   prefill.ServiceName,
		ContainerName: prefill.ContainerName,
		Ports:         prefill.Ports,
		Volumes:       prefill.Volumes,
		Env:           prefill.Env,
		Restart:       prefill.Restart,
	}, nil
}

// GetComposeServices returns all services found in the project's compose file
// so multi-service projects let the user choose which service to prefill from.
func (b *BuildService) GetComposeServices(projectID string) ([]ComposePrefill, error) {
	p, err := b.projects.Get(projectID)
	if err != nil {
		return nil, err
	}
	services, err := compose.ReadServices(p.Path)
	if err != nil {
		return nil, err
	}
	out := make([]ComposePrefill, len(services))
	for i, s := range services {
		out[i] = ComposePrefill{
			Found:         true,
			ServiceName:   s.ServiceName,
			ContainerName: s.ContainerName,
			Ports:         s.Ports,
			Volumes:       s.Volumes,
			Env:           s.Env,
			Restart:       s.Restart,
		}
	}
	return out, nil
}

// CreateContainerRequest describes a container to create from an image.
type CreateContainerRequest struct {
	TargetID      string   `json:"targetId"`
	Image         string   `json:"image"`
	Name          string   `json:"name"`
	Ports         []string `json:"ports"`                   // "hostPort:containerPort"
	Mounts        []string `json:"mounts,omitempty"`        // "src:dst[:ro]"
	Env           []string `json:"env"`                     // "KEY=VALUE"
	RestartPolicy string   `json:"restartPolicy,omitempty"` // no | always | unless-stopped | on-failure
	Network       string   `json:"network,omitempty"`       // custom network name
}

// CreateContainer runs the image as a new Swarm service (on Swarm managers) or
// standalone container. Automatically sanitizes illegal characters (like / or :)
// out of req.Name so passing an image tag never fails with "Invalid container name".
func (b *BuildService) CreateContainer(req CreateContainerRequest) error {
	t, err := b.resolveTarget(req.TargetID)
	if err != nil {
		return err
	}
	if strings.TrimSpace(req.Image) == "" {
		return fmt.Errorf("镜像不能为空")
	}

	rawName := strings.TrimSpace(req.Name)
	safeName := rawName
	if rawName == "" || strings.ContainsAny(rawName, "/: ") {
		safeName = dockerapi.SanitizeServiceName(rawName)
		if safeName == "" {
			safeName = dockerapi.SanitizeServiceName(req.Image)
		}
	}
	if safeName == "" {
		return fmt.Errorf("容器/服务名称不能为空")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	defer cancel()

	// If safeName matches an existing Swarm service (or Swarm task container),
	// update that Swarm service instead of spawning a stray standalone container!
	if svc, isSwarm := dockerapi.ResolveSwarmService(ctx, t, safeName); isSwarm {
		return dockerapi.ReplaceImage(ctx, t, svc, req.Image)
	}

	// If target is a Swarm manager, create a proper Swarm Service so Portainer sees it!
	if dockerapi.IsSwarmManager(ctx, t) {
		args := []string{"service", "create", "--name", safeName}
		for _, p := range req.Ports {
			if p = strings.TrimSpace(p); p != "" {
				args = append(args, "--publish", p)
			}
		}
		for _, e := range req.Env {
			if e = strings.TrimSpace(e); e != "" {
				args = append(args, "--env", e)
			}
		}
		if nm := strings.TrimSpace(req.Network); nm != "" && nm != "default" && nm != "bridge" {
			args = append(args, "--network", nm)
		}
		args = append(args, req.Image)
		_, err = dockerrun.Run(ctx, t, args...)
		return err
	}

	_, _ = dockerrun.Run(ctx, t, "rm", "-f", safeName)

	args := []string{"run", "-d", "--name", safeName}
	for _, p := range req.Ports {
		if p = strings.TrimSpace(p); p != "" {
			args = append(args, "-p", p)
		}
	}
	for _, m := range req.Mounts {
		if m = strings.TrimSpace(m); m != "" {
			args = append(args, "-v", m)
		}
	}
	for _, e := range req.Env {
		if e = strings.TrimSpace(e); e != "" {
			args = append(args, "-e", e)
		}
	}
	if rp := strings.TrimSpace(req.RestartPolicy); rp != "" && rp != "no" {
		args = append(args, "--restart", rp)
	}
	if nm := strings.TrimSpace(req.Network); nm != "" && nm != "default" && nm != "bridge" {
		args = append(args, "--network", nm)
	}
	args = append(args, req.Image)

	_, err = dockerrun.Run(ctx, t, args...)
	return err
}

// ReplaceExistingContainer performs a lossless in-place image replacement on an
// existing container or Swarm service (matching by exact name/ID or image repo).
func (b *BuildService) ReplaceExistingContainer(targetID, containerNameOrID, newImage string) error {
	t, err := b.resolveTarget(targetID)
	if err != nil {
		return err
	}
	targetRef := strings.TrimSpace(containerNameOrID)
	img := strings.TrimSpace(newImage)
	if targetRef == "" {
		return fmt.Errorf("请选择或输入要无损替换的已有服务/容器")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 180*time.Second)
	defer cancel()

	// Try direct Swarm service or container match first.
	if _, isSwarm := dockerapi.ResolveSwarmService(ctx, t, targetRef); isSwarm {
		return dockerapi.ReplaceImage(ctx, t, targetRef, img)
	}
	if _, ierr := dockerapi.Inspect(ctx, t, targetRef); ierr == nil {
		return dockerapi.ReplaceImage(ctx, t, targetRef, img)
	}
	// Fallback to smart name + image repository matching.
	return dockerapi.SmartDeployImage(ctx, t, targetRef, img, nil, nil, func(string) {})
}

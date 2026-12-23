// Package project manages the list of local build projects: a path to a
// Dockerfile-based project, plus the arguments needed to build it into a
// Docker image.
package project

import (
	"crypto/rand"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"unicode"

	"omnibench/internal/appdata"
)

var (
	reBuildArgKey = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)
	reDockerTag   = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$`)
	reDockerRepo  = regexp.MustCompile(`^[a-z0-9]+([._-][a-z0-9]+)*(/[a-z0-9]+([._-][a-z0-9]+)*)*$`)
)

// ValidateDockerImageRef checks that raw is a valid Docker image reference
// (optional registry[:port]/repo[:tag]) with no whitespace or illegal chars.
func ValidateDockerImageRef(raw string) error {
	s := strings.TrimSpace(raw)
	if s == "" {
		return fmt.Errorf("产出镜像 Tag 不能为空")
	}
	for _, r := range s {
		if unicode.IsSpace(r) {
			return fmt.Errorf("产出镜像 Tag「%s」不能包含空格，请删掉空格后再试", s)
		}
		if r == '：' {
			return fmt.Errorf("产出镜像 Tag 中包含中文冒号「：」，请改成英文冒号「:」")
		}
		if r > 127 || r < 33 {
			return fmt.Errorf("产出镜像 Tag 仅支持英文数字及 . _ - / : 字符")
		}
	}

	// Split optional :tag (only after the last '/' so registry:port isn't misread)
	lastSlash := strings.LastIndex(s, "/")
	lastColon := strings.LastIndex(s, ":")
	namePart := s
	tagPart := ""
	hasTag := false
	if lastColon > lastSlash {
		namePart = s[:lastColon]
		tagPart = s[lastColon+1:]
		hasTag = true
	}

	if namePart == "" {
		return fmt.Errorf("镜像名称不能为空（格式如 my-app:v1.0）")
	}
	if strings.Contains(namePart, "//") || strings.HasPrefix(namePart, "/") || strings.HasSuffix(namePart, "/") {
		return fmt.Errorf("镜像名称不能以「/」开头、结尾或包含连续「//」")
	}

	// If first segment looks like a registry host (contains '.' or ':' or is "localhost"),
	// validate the remaining repository path in lowercase.
	segs := strings.Split(namePart, "/")
	repoPart := namePart
	if len(segs) > 1 && (strings.ContainsAny(segs[0], ".:") || segs[0] == "localhost") {
		repoPart = strings.Join(segs[1:], "/")
	}
	if repoPart != strings.ToLower(repoPart) {
		return fmt.Errorf("Docker 镜像仓库名「%s」不能包含大写字母，请改为全小写", repoPart)
	}
	if !reDockerRepo.MatchString(repoPart) {
		return fmt.Errorf("镜像名称「%s」格式不合法，仅允许小写字母、数字及 . _ - /", namePart)
	}

	if hasTag {
		if tagPart == "" {
			return fmt.Errorf("冒号后面缺少版本号（例如 %s:latest）", namePart)
		}
		if strings.HasPrefix(tagPart, ".") || strings.HasPrefix(tagPart, "-") {
			return fmt.Errorf("镜像版本号「%s」不能以「.」或「-」开头", tagPart)
		}
		if !reDockerTag.MatchString(tagPart) {
			return fmt.Errorf("镜像版本号「%s」包含非法字符或超过 128 位", tagPart)
		}
	}
	return nil
}

// Validate checks static field correctness before saving or building.
func (p Project) Validate() error {
	if strings.TrimSpace(p.Path) == "" {
		return fmt.Errorf("项目本机根目录不能为空")
	}
	if err := ValidateDockerImageRef(p.ImageTag); err != nil {
		return err
	}
	if strings.ContainsAny(p.BindContainerName, " \t\r\n") {
		return fmt.Errorf("匹配目标「%s」不能包含空格", p.BindContainerName)
	}
	for i, raw := range strings.Split(p.BuildArgsText, "\n") {
		line := strings.TrimSpace(raw)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if strings.HasPrefix(line, "--build-arg") {
			return fmt.Errorf("构建参数第 %d 行不需要写 --build-arg 前缀，直接写 KEY=VALUE 即可", i+1)
		}
		key := line
		if eq := strings.Index(line, "="); eq >= 0 {
			key = line[:eq]
		}
		if !reBuildArgKey.MatchString(key) {
			return fmt.Errorf("构建参数第 %d 行参数名「%s」不合法（不能含空格，仅支持字母/数字/下划线）", i+1, key)
		}
	}
	return nil
}

// ValidateForBuild checks both field syntax and local filesystem prerequisites.
func (p Project) ValidateForBuild() error {
	if err := p.Validate(); err != nil {
		return err
	}
	info, err := os.Stat(p.Path)
	if err != nil || !info.IsDir() {
		return fmt.Errorf("项目本机根目录不存在或不是文件夹: %s", p.Path)
	}
	ctxPath := p.ContextAbsPath()
	if ci, err := os.Stat(ctxPath); err != nil || !ci.IsDir() {
		return fmt.Errorf("构建上下文目录不存在: %s", ctxPath)
	}
	dfPath := p.DockerfileAbsPath()
	if di, err := os.Stat(dfPath); err != nil || di.IsDir() {
		return fmt.Errorf("未找到 Dockerfile 文件: %s", dfPath)
	}
	return nil
}

// Kind is the project's language/stack. It only controls which optional
// fields the UI shows (e.g. the jar-scan helper for Java) -- the build
// itself is always just "run this Dockerfile", regardless of Kind.
type Kind string

const (
	KindJava    Kind = "java"
	KindPython  Kind = "python"
	KindNode    Kind = "node"
	KindGeneric Kind = "generic"
)

// Project is a local directory that can be built into a Docker image.
type Project struct {
	ID string `json:"id"`
	// Name is a user-facing label, independent of the directory name.
	Name string `json:"name"`
	// Kind drives which language-specific helper fields the UI shows.
	// Defaults to KindGeneric when empty.
	Kind Kind `json:"kind"`
	// Path is the absolute path to the project root on this machine.
	Path string `json:"path"`
	// DockerfilePath is relative to Path. Defaults to "Dockerfile".
	DockerfilePath string `json:"dockerfilePath"`
	// ContextPath is the build context, relative to Path. Defaults to ".".
	ContextPath string `json:"contextPath"`
	// ImageTag is the tag the built image gets, e.g. "rcs-error:latest".
	ImageTag string `json:"imageTag"`
	// BuildArgsText holds one `KEY=VALUE` per line, passed as `--build-arg`.
	// Blank lines and lines starting with # are ignored.
	BuildArgsText string `json:"buildArgsText"`
	// JarDir, if set, is where ScanLatestJar looks for *.jar files
	// (relative to Path). Only meaningful when Kind == KindJava. Defaults
	// to "target".
	JarDir string `json:"jarDir,omitempty"`
	// PreBuildCmd is an optional local shell command run inside Path before
	// `docker build` starts (e.g. "mvn clean package -DskipTests" or
	// "npm run build").
	PreBuildCmd string `json:"preBuildCmd,omitempty"`
	// BindContainerName is an optional existing container name associated
	// with this project for one-click lossless image replacement post-build.
	BindContainerName string `json:"bindContainerName,omitempty"`
	// AutoReplace automatically triggers ReplaceImage on BindContainerName
	// when a build finishes without error.
	AutoReplace bool `json:"autoReplace,omitempty"`
}

// BuildArgs parses BuildArgsText into docker's `--build-arg KEY=VALUE` pairs.
func (p Project) BuildArgs() []string {
	var args []string
	for _, line := range strings.Split(p.BuildArgsText, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		args = append(args, "--build-arg", line)
	}
	return args
}

func (p Project) dockerfilePath() string {
	rel := p.DockerfilePath
	if rel == "" {
		rel = "Dockerfile"
	}
	return filepath.Join(p.Path, rel)
}

func (p Project) contextPath() string {
	rel := p.ContextPath
	if rel == "" {
		rel = "."
	}
	return filepath.Join(p.Path, rel)
}

// DockerfileAbsPath returns the absolute path to the project's Dockerfile.
func (p Project) DockerfileAbsPath() string { return p.dockerfilePath() }

// ContextAbsPath returns the absolute path to the build context.
func (p Project) ContextAbsPath() string { return p.contextPath() }

// DockerfileRelToContext returns the Dockerfile's path relative to the
// build-context root. A tar-stream build (ssh-connected targets) can only
// reference files inside the streamed tarball, so this errors when the
// Dockerfile lives outside the context directory -- such layouts still
// build fine against local and tcp targets, which pass real local paths.
func (p Project) DockerfileRelToContext() (string, error) {
	rel, err := filepath.Rel(p.contextPath(), p.dockerfilePath())
	if err != nil {
		return "", err
	}
	if rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", fmt.Errorf("Dockerfile 不在构建上下文目录内，无法通过 SSH 流式构建")
	}
	return filepath.ToSlash(rel), nil
}

// Store persists projects as JSON under the OS user config directory.
type Store struct {
	mu   sync.Mutex
	path string
}

func NewStore() (*Store, error) {
	appDir, err := appdata.ResolveDir()
	if err != nil {
		return nil, err
	}
	return &Store{path: filepath.Join(appDir, "projects.json")}, nil
}

// Relocate switches this store to a new data directory at runtime.
func (s *Store) Relocate(newDir string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.path = filepath.Join(newDir, "projects.json")
}

func (s *Store) readAll() ([]Project, error) {
	data, err := os.ReadFile(s.path)
	if os.IsNotExist(err) {
		return []Project{}, nil
	}
	if err != nil {
		return nil, err
	}
	var projects []Project
	if err := json.Unmarshal(data, &projects); err != nil {
		return nil, fmt.Errorf("读取 projects.json 失败: %w", err)
	}
	for i := range projects {
		if projects[i].Kind == "" {
			projects[i].Kind = KindGeneric
		}
	}
	return projects, nil
}

func (s *Store) writeAll(projects []Project) error {
	data, err := json.MarshalIndent(projects, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, s.path)
}

func (s *Store) List() ([]Project, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.readAll()
}

func (s *Store) Get(id string) (Project, error) {
	projects, err := s.List()
	if err != nil {
		return Project{}, err
	}
	for _, p := range projects {
		if p.ID == id {
			return p, nil
		}
	}
	return Project{}, fmt.Errorf("未找到项目: %s", id)
}

// Save inserts p (generating an ID if empty) or replaces the project with
// the same ID.
func (s *Store) Save(p Project) (Project, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if err := p.Validate(); err != nil {
		return Project{}, err
	}
	if p.Kind == "" {
		p.Kind = KindGeneric
	}

	projects, err := s.readAll()
	if err != nil {
		return Project{}, err
	}

	if p.ID == "" {
		id, err := genID()
		if err != nil {
			return Project{}, err
		}
		p.ID = id
	}

	found := false
	for i, existing := range projects {
		if existing.ID == p.ID {
			projects[i] = p
			found = true
			break
		}
	}
	if !found {
		projects = append(projects, p)
	}

	if err := s.writeAll(projects); err != nil {
		return Project{}, err
	}
	return p, nil
}

func (s *Store) Delete(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	projects, err := s.readAll()
	if err != nil {
		return err
	}
	out := projects[:0]
	for _, p := range projects {
		if p.ID != id {
			out = append(out, p)
		}
	}
	return s.writeAll(out)
}

// ScanLatestJarIn looks in projectPath/jarDir (default "target") for *.jar
// files and returns the most recently modified one's filename. It takes the
// path directly (not a saved Project) so the UI can offer this as a helper
// while the user is still filling in a new, unsaved project.
func ScanLatestJarIn(projectPath, jarDir string) (string, error) {
	if projectPath == "" {
		return "", fmt.Errorf("请先填写项目路径")
	}
	dir := jarDir
	if dir == "" {
		dir = "target"
	}
	full := filepath.Join(projectPath, dir)
	entries, err := os.ReadDir(full)
	if err != nil {
		return "", fmt.Errorf("读取 %s 失败: %w", full, err)
	}

	type candidate struct {
		name      string
		modTime   int64
		secondary bool
	}
	var candidates []candidate
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".jar") {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		low := strings.ToLower(e.Name())
		secondary := strings.HasSuffix(low, "-plain.jar") ||
			strings.HasSuffix(low, "-sources.jar") ||
			strings.HasSuffix(low, "-javadoc.jar") ||
			strings.HasSuffix(low, "-tests.jar")
		candidates = append(candidates, candidate{e.Name(), info.ModTime().UnixNano(), secondary})
	}
	if len(candidates) == 0 {
		return "", fmt.Errorf("%s 下没有找到 .jar 文件", full)
	}
	sort.Slice(candidates, func(i, j int) bool {
		if candidates[i].secondary != candidates[j].secondary {
			return !candidates[i].secondary
		}
		return candidates[i].modTime > candidates[j].modTime
	})
	return candidates[0].name, nil
}

func genID() (string, error) {
	b := make([]byte, 8)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return fmt.Sprintf("%x", b), nil
}

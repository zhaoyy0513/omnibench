// Package target manages the list of Docker hosts this app can talk to:
// the local machine, a remote host reached over SSH (container management
// only), or a remote host reached directly over its exposed Docker Engine
// API port (management AND build -- `docker build` ships the build context
// straight to the remote daemon over this connection, no SSH account needed).
package target

import (
	"crypto/rand"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sync"

	"omnibench/internal/appdata"
)

type AuthMethod string

const (
	AuthPassword AuthMethod = "password"
	AuthKey      AuthMethod = "key"
)

// ConnMethod is how a remote target is reached. It has no meaning for the
// local target.
type ConnMethod string

const (
	// ConnSSH reaches the host over SSH and runs `docker ...` as a normal
	// shell command there. Needs an SSH account. Builds stream the context
	// tarball over the session to a remote `docker build -` (see
	// dockerrun.StreamBuildSSH).
	ConnSSH ConnMethod = "ssh"
	// ConnTCP talks directly to the host's Docker Engine API port (the
	// classic unauthenticated 2375/tcp). No account needed at all -- the
	// local `docker` CLI is pointed at it via DOCKER_HOST, which also makes
	// `docker build` work: the build context is streamed to the remote
	// daemon and the image is built there.
	ConnTCP ConnMethod = "tcp"
)

// Target is a managed Docker host.
type Target struct {
	ID         string     `json:"id"`
	Name       string     `json:"name"`
	IsLocal    bool       `json:"isLocal"`
	ConnMethod ConnMethod `json:"connMethod,omitempty"` // ssh | tcp, remote only
	Host       string     `json:"host,omitempty"`
	// Port: SSH port (default 22) when ConnMethod==ssh, Engine API port
	// (default 2375) when ConnMethod==tcp.
	Port       int        `json:"port,omitempty"`
	User       string     `json:"user,omitempty"`       // ssh only
	AuthMethod AuthMethod `json:"authMethod,omitempty"` // ssh only
	// ponytail: stored as plaintext in a local-only config file (single-user
	// desktop tool, same trust level as the plaintext docker.json it
	// replaces). Move to the OS credential store if this ever leaves a
	// single machine.
	Password string `json:"password,omitempty"` // ssh only
	KeyPath  string `json:"keyPath,omitempty"`   // ssh only
}

// Store persists targets as JSON under the OS user config directory.
type Store struct {
	mu   sync.Mutex
	path string
}

func NewStore() (*Store, error) {
	appDir, err := appdata.ResolveDir()
	if err != nil {
		return nil, err
	}
	return &Store{path: filepath.Join(appDir, "targets.json")}, nil
}

// Relocate switches this store to a new data directory at runtime.
func (s *Store) Relocate(newDir string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.path = filepath.Join(newDir, "targets.json")
}

func localTarget() Target {
	return Target{ID: "local", Name: "本机 Docker", IsLocal: true}
}

// ensureLocal guarantees the synthetic "local" target is always present and first.
func ensureLocal(targets []Target) []Target {
	for _, t := range targets {
		if t.IsLocal {
			return targets
		}
	}
	return append([]Target{localTarget()}, targets...)
}

func (s *Store) readAll() ([]Target, error) {
	data, err := os.ReadFile(s.path)
	if os.IsNotExist(err) {
		return []Target{localTarget()}, nil
	}
	if err != nil {
		return nil, err
	}
	var targets []Target
	if err := json.Unmarshal(data, &targets); err != nil {
		return nil, fmt.Errorf("读取 targets.json 失败: %w", err)
	}
	for i := range targets {
		if !targets[i].IsLocal && targets[i].ConnMethod == "" {
			targets[i].ConnMethod = ConnSSH // back-compat: old targets were always SSH
		}
	}
	return ensureLocal(targets), nil
}

func (s *Store) writeAll(targets []Target) error {
	data, err := json.MarshalIndent(targets, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, s.path)
}

func (s *Store) List() ([]Target, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.readAll()
}

// Save inserts t (if t.ID is empty, a new one is generated) or replaces the
// existing target with the same ID.
func (s *Store) Save(t Target) (Target, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if t.IsLocal {
		return Target{}, fmt.Errorf("本机目标不可修改")
	}
	if t.ConnMethod == "" {
		return Target{}, fmt.Errorf("请选择连接方式")
	}

	targets, err := s.readAll()
	if err != nil {
		return Target{}, err
	}

	if t.ID == "" {
		id, err := genID()
		if err != nil {
			return Target{}, err
		}
		t.ID = id
	}

	found := false
	for i, existing := range targets {
		if existing.ID == t.ID {
			targets[i] = t
			found = true
			break
		}
	}
	if !found {
		targets = append(targets, t)
	}

	if err := s.writeAll(targets); err != nil {
		return Target{}, err
	}
	return t, nil
}

func (s *Store) Delete(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	targets, err := s.readAll()
	if err != nil {
		return err
	}

	out := targets[:0]
	for _, t := range targets {
		if t.ID == id {
			if t.IsLocal {
				return fmt.Errorf("本机目标不可删除")
			}
			continue
		}
		out = append(out, t)
	}
	return s.writeAll(out)
}

func genID() (string, error) {
	b := make([]byte, 8)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return fmt.Sprintf("%x", b), nil
}

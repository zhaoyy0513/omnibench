package singleinstance

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"time"
)

const instanceFileName = "instance.json"

// ConflictChoice is the user's decision when starting a build that differs
// from an already-running OmniBench instance.
type ConflictChoice int

const (
	ChoiceUseNew ConflictChoice = iota
	ChoiceUseOld
	ChoiceCancel
)

// InstanceInfo describes a running OmniBench process for single-instance
// activation and version-mismatch detection.
type InstanceInfo struct {
	PID        int    `json:"pid"`
	Port       int    `json:"port"`
	Version    string `json:"version"`
	BuildDate  string `json:"buildDate"`
	ExePath    string `json:"exePath"`
	ExeSize    int64  `json:"exeSize"`
	ExeModUnix int64  `json:"exeModUnix"`
	Token      string `json:"token"`
}

// Guard keeps the single-instance control server alive for the process lifetime.
type Guard struct {
	server   *http.Server
	filePath string
	pid      int
	once     sync.Once
}

func (g *Guard) Close() {
	if g == nil {
		return
	}
	g.once.Do(func() {
		_ = g.server.Close()
		if data, err := os.ReadFile(g.filePath); err == nil {
			var info InstanceInfo
			if json.Unmarshal(data, &info) == nil && info.PID == g.pid {
				_ = os.Remove(g.filePath)
			}
		}
	})
}

func randomToken() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// CurrentInfo collects identity metadata for the current process and binary.
func CurrentInfo(ver, buildDate string) InstanceInfo {
	info := InstanceInfo{
		PID:       os.Getpid(),
		Version:   ver,
		BuildDate: buildDate,
		Token:     randomToken(),
	}
	if exe, err := os.Executable(); err == nil {
		info.ExePath = exe
		if st, sErr := os.Stat(exe); sErr == nil {
			info.ExeSize = st.Size()
			info.ExeModUnix = st.ModTime().Unix()
		}
	}
	return info
}

// SameBuild reports whether two instances match the same version and binary.
func SameBuild(a, b InstanceInfo) bool {
	return a.Version == b.Version && a.ExeSize == b.ExeSize && a.ExeModUnix == b.ExeModUnix
}

// CheckExisting checks instance.json in dir and pings the recorded localhost
// control server to verify the instance is alive.
func CheckExisting(dir string) (*InstanceInfo, bool) {
	path := filepath.Join(dir, instanceFileName)
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, false
	}
	var info InstanceInfo
	if err := json.Unmarshal(raw, &info); err != nil || info.Port <= 0 || info.PID <= 0 {
		return nil, false
	}
	client := &http.Client{Timeout: 500 * time.Millisecond}
	resp, err := client.Get(fmt.Sprintf("http://127.0.0.1:%d/ping", info.Port))
	if err != nil {
		return nil, false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, false
	}
	var live InstanceInfo
	if err := json.NewDecoder(resp.Body).Decode(&live); err != nil || live.PID <= 0 {
		return nil, false
	}
	// Preserve token from instance.json so /ping never leaks auth tokens.
	live.Token = info.Token
	live.Port = info.Port
	return &live, true
}

// SendAction sends an authenticated POST ("activate" or "quit") to a running instance.
func SendAction(port int, token, action string) error {
	if action != "activate" && action != "quit" {
		return fmt.Errorf("unsupported action: %s", action)
	}
	req, err := http.NewRequest(http.MethodPost, fmt.Sprintf("http://127.0.0.1:%d/%s", port, action), nil)
	if err != nil {
		return err
	}
	req.Header.Set("X-OmniBench-Token", token)
	client := &http.Client{Timeout: 1500 * time.Millisecond}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("control server returned status %d", resp.StatusCode)
	}
	return nil
}

// WaitAndForceStop waits up to timeout for pid to exit, force-terminating it if needed.
func WaitAndForceStop(pid int, timeout time.Duration) {
	if pid <= 0 {
		return
	}
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if !processAlive(pid) {
			return
		}
		time.Sleep(120 * time.Millisecond)
	}
	if p, err := os.FindProcess(pid); err == nil {
		_ = p.Kill()
	}
}

// StartServer starts a localhost-only control server and writes instance.json.
func StartServer(dir string, info InstanceInfo, onActivate func(), onQuit func()) (*Guard, error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	info.Port = ln.Addr().(*net.TCPAddr).Port
	if info.Token == "" {
		info.Token = randomToken()
	}

	publicInfo := info
	publicInfo.Token = ""

	mux := http.NewServeMux()
	mux.HandleFunc("/ping", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(publicInfo)
	})
	mux.HandleFunc("/activate", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.Header.Get("X-OmniBench-Token") != info.Token {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		w.WriteHeader(http.StatusOK)
		if onActivate != nil {
			go onActivate()
		}
	})
	mux.HandleFunc("/quit", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.Header.Get("X-OmniBench-Token") != info.Token {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		w.WriteHeader(http.StatusOK)
		if onQuit != nil {
			go onQuit()
		}
	})

	srv := &http.Server{Handler: mux}
	filePath := filepath.Join(dir, instanceFileName)
	data, err := json.Marshal(info)
	if err != nil {
		_ = ln.Close()
		return nil, err
	}
	if err := os.WriteFile(filePath, data, 0o600); err != nil {
		_ = ln.Close()
		return nil, err
	}

	go func() {
		if serveErr := srv.Serve(ln); serveErr != nil && !errors.Is(serveErr, http.ErrServerClosed) {
			// Best-effort local control listener
		}
	}()

	return &Guard{
		server:   srv,
		filePath: filePath,
		pid:      info.PID,
	}, nil
}

// AcquireOrHandoff enforces single-instance launch with version-mismatch handling:
//   - Same version & binary: activates the existing instance and returns shouldContinue=false.
//   - Different version / rebuilt exe: asks the user whether to close the old instance and
//     run the new one, reuse the old instance, or cancel.
func AcquireOrHandoff(dir, ver, buildDate string, onActivate func(), onQuit func()) (*Guard, bool, error) {
	current := CurrentInfo(ver, buildDate)
	if existing, alive := CheckExisting(dir); alive {
		if SameBuild(*existing, current) {
			_ = SendAction(existing.Port, existing.Token, "activate")
			return nil, false, nil
		}
		switch promptVersionConflict(existing.Version, current.Version) {
		case ChoiceUseNew:
			_ = SendAction(existing.Port, existing.Token, "quit")
			WaitAndForceStop(existing.PID, 2500*time.Millisecond)
		case ChoiceUseOld:
			_ = SendAction(existing.Port, existing.Token, "activate")
			return nil, false, nil
		default:
			return nil, false, nil
		}
	}
	g, err := StartServer(dir, current, onActivate, onQuit)
	if err != nil {
		return nil, false, err
	}
	return g, true, nil
}

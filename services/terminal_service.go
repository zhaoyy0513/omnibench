package services

import (
	"fmt"
	"sync"

	"omnibench/internal/dockerexec"
	"omnibench/internal/target"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// TermEvent carries raw PTY output bytes (or completion status) for one
// interactive container shell session over the "docker:term" event.
type TermEvent struct {
	SessionID string `json:"sessionId"`
	Data      string `json:"data"`
	Done      bool   `json:"done"`
	Err       string `json:"err,omitempty"`
}

func init() {
	application.RegisterEvent[TermEvent]("docker:term")
}

// TerminalService manages interactive `docker exec -it` shell sessions across
// local, TCP, and SSH targets.
type TerminalService struct {
	store *target.Store

	mu       sync.Mutex
	sessions map[string]dockerexec.Session
}

func NewTerminalService(store *target.Store) *TerminalService {
	return &TerminalService{
		store:    store,
		sessions: map[string]dockerexec.Session{},
	}
}

func (s *TerminalService) resolveTarget(targetID string) (target.Target, error) {
	targets, err := s.store.List()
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

// StartExec opens an interactive shell in containerID under sessionID and
// emits output chunks on "docker:term". Any existing session with the same
// sessionID is closed first.
func (s *TerminalService) StartExec(targetID, containerID, shell string, cols, rows int, sessionID string) error {
	t, err := s.resolveTarget(targetID)
	if err != nil {
		return err
	}
	s.StopExec(sessionID)

	app := application.Get()
	sess, err := dockerexec.Start(t, containerID, shell, cols, rows, func(chunk string) {
		app.Event.Emit("docker:term", TermEvent{
			SessionID: sessionID,
			Data:      chunk,
		})
	})
	if err != nil {
		return err
	}

	s.mu.Lock()
	s.sessions[sessionID] = sess
	s.mu.Unlock()

	go func() {
		werr := sess.Wait()
		s.mu.Lock()
		current, stillActive := s.sessions[sessionID]
		wasCurrent := stillActive && current == sess
		if wasCurrent {
			delete(s.sessions, sessionID)
		}
		s.mu.Unlock()

		// If this session was already closed or replaced by a newer session
		// (e.g. switching shell from auto -> /bin/sh -> /bin/bash), do NOT emit
		// a stale Done event that would mark the new session as terminated!
		if !wasCurrent {
			return
		}

		errMsg := ""
		if werr != nil {
			errMsg = werr.Error()
		}
		app.Event.Emit("docker:term", TermEvent{
			SessionID: sessionID,
			Done:      true,
			Err:       errMsg,
		})
	}()

	return nil
}

// WriteExec sends user keystrokes / pasted text to an active shell session.
func (s *TerminalService) WriteExec(sessionID, data string) error {
	s.mu.Lock()
	sess, ok := s.sessions[sessionID]
	s.mu.Unlock()
	if !ok {
		return fmt.Errorf("终端会话已关闭")
	}
	return sess.Write([]byte(data))
}

// ResizeExec notifies the underlying PTY when the xterm widget changes size.
func (s *TerminalService) ResizeExec(sessionID string, cols, rows int) error {
	s.mu.Lock()
	sess, ok := s.sessions[sessionID]
	s.mu.Unlock()
	if !ok {
		return nil
	}
	return sess.Resize(cols, rows)
}

// StopExec closes an active terminal session, if any.
func (s *TerminalService) StopExec(sessionID string) {
	s.mu.Lock()
	sess, ok := s.sessions[sessionID]
	delete(s.sessions, sessionID)
	s.mu.Unlock()
	if ok {
		_ = sess.Close()
	}
}

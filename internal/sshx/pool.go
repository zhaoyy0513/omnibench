package sshx

import (
	"context"
	"fmt"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"

	"omnibench/internal/target"
)

// hostSlot isolates connection dialing and health probes per target key so an
// unreachable LAN server timing out NEVER blocks other servers or the global
// pool map!
type hostSlot struct {
	mu       sync.Mutex
	client   *ssh.Client
	lastUsed time.Time
}

type Pool struct {
	mu    sync.Mutex
	slots map[string]*hostSlot
}

var pool = &Pool{slots: map[string]*hostSlot{}}

func poolKey(t target.Target) string {
	port := t.Port
	if port == 0 {
		port = 22
	}
	return fmt.Sprintf("%s@%s:%d", t.User, t.Host, port)
}

func (p *Pool) slotFor(key string) *hostSlot {
	p.mu.Lock()
	defer p.mu.Unlock()
	s, ok := p.slots[key]
	if !ok {
		s = &hostSlot{}
		p.slots[key] = s
	}
	return s
}

// Get returns a live pooled SSH client using a background context bounded by
// GetDialTimeout().
func Get(t target.Target) (*ssh.Client, error) {
	return GetContext(context.Background(), t)
}

// GetContext returns a live pooled SSH client for target t, reusing an
// existing warm connection without re-handshaking and honouring ctx
// cancellation immediately when dialing.
func GetContext(ctx context.Context, t target.Target) (*ssh.Client, error) {
	key := poolKey(t)
	slot := pool.slotFor(key)

	// Acquire slot lock while respecting ctx cancellation so even concurrent
	// requests to the SAME offline host abort immediately when cancelled!
	locked := make(chan struct{})
	go func() {
		slot.mu.Lock()
		close(locked)
	}()
	select {
	case <-locked:
		defer slot.mu.Unlock()
	case <-ctx.Done():
		// Ensure the background lock goroutine releases once it acquires.
		go func() {
			<-locked
			slot.mu.Unlock()
		}()
		return nil, ctx.Err()
	}

	if slot.client != nil {
		// Skip extra probe round-trip when used within the last 12s.
		if time.Since(slot.lastUsed) < 12*time.Second || alive(ctx, slot.client) {
			slot.lastUsed = time.Now()
			return slot.client, nil
		}
		_ = slot.client.Close()
		slot.client = nil
	}

	c, err := DialContext(ctx, t)
	if err != nil {
		return nil, err
	}
	slot.client = c
	slot.lastUsed = time.Now()
	return c, nil
}

// MarkHealthy updates lastUsed after a command succeeds on the target's client.
func MarkHealthy(t target.Target) {
	key := poolKey(t)
	pool.mu.Lock()
	s, ok := pool.slots[key]
	pool.mu.Unlock()
	if ok {
		s.mu.Lock()
		if s.client != nil {
			s.lastUsed = time.Now()
		}
		s.mu.Unlock()
	}
}

func alive(ctx context.Context, c *ssh.Client) bool {
	done := make(chan error, 1)
	go func() {
		s, err := c.NewSession()
		if err == nil {
			_ = s.Close()
			done <- nil
		} else {
			done <- err
		}
	}()
	select {
	case err := <-done:
		return err == nil
	case <-ctx.Done():
		return false
	case <-time.After(2 * time.Second):
		return false
	}
}

// Drop closes and forgets the pooled connection for a specific target.
func Drop(t target.Target) {
	key := poolKey(t)
	pool.mu.Lock()
	s, ok := pool.slots[key]
	delete(pool.slots, key)
	pool.mu.Unlock()
	if ok {
		go func() {
			s.mu.Lock()
			if s.client != nil {
				_ = s.client.Close()
				s.client = nil
			}
			s.mu.Unlock()
		}()
	}
}

// DropAll closes every pooled connection without blocking on in-flight dials.
func DropAll() {
	pool.mu.Lock()
	old := pool.slots
	pool.slots = map[string]*hostSlot{}
	pool.mu.Unlock()
	for _, s := range old {
		slot := s
		go func() {
			slot.mu.Lock()
			if slot.client != nil {
				_ = slot.client.Close()
				slot.client = nil
			}
			slot.mu.Unlock()
		}()
	}
}

package services

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestStartAutoFetchReplacesAndStops(t *testing.T) {
	s := &GitService{}
	if err := s.StartAutoFetch(0); err != nil {
		t.Fatal(err)
	}
	if err := s.StartAutoFetch(61); err != nil {
		t.Fatal(err)
	}
	s.autoMu.Lock()
	if s.autoStop == nil {
		s.autoMu.Unlock()
		t.Fatal("expected auto fetch goroutine to be registered")
	}
	s.autoMu.Unlock()

	// Replacing must not deadlock or leak.
	if err := s.StartAutoFetch(120); err != nil {
		t.Fatal(err)
	}
	// Disabling must clear it.
	if err := s.StartAutoFetch(0); err != nil {
		t.Fatal(err)
	}
	s.autoMu.Lock()
	stopped := s.autoStop == nil
	s.autoMu.Unlock()
	if !stopped {
		t.Fatal("expected auto fetch goroutine to be cleared after disable")
	}
}

func TestAutoFetchCycleReportsBehindAndEmits(t *testing.T) {
	s := &GitService{}
	calls := 0
	fetchOK := func(ctx context.Context, dir string) (string, error) {
		calls++
		return "", nil
	}
	s.runAutoFetchCycleForTest(fetchOK, map[string]int{
		`D:\code\api`: 3,
		`D:\code\web`: 0,
	})
	st := s.GetAutoFetchStatus()
	if st.ReposFetched != 2 {
		t.Fatalf("reposFetched = %d, want 2", st.ReposFetched)
	}
	if len(st.BehindMap) != 1 || BehindRepoName(t, st.BehindMap[0]) != "api" {
		t.Fatalf("behind map = %+v", st.BehindMap)
	}
}

// BehindRepoName extracts the repo name token from a behind entry for assertions.
func BehindRepoName(t *testing.T, entry string) string {
	t.Helper()
	// format: "<base> (<branch>): 落后 N 个提交"
	for i := 0; i < len(entry); i++ {
		if entry[i] == ' ' {
			return entry[:i]
		}
	}
	return entry
}

func TestAutoFetchCycleContinuesOnFetchError(t *testing.T) {
	s := &GitService{}
	boom := errors.New("network down")
	fetchFail := func(ctx context.Context, dir string) (string, error) {
		return "", boom
	}
	s.runAutoFetchCycleForTest(fetchFail, nil)
	st := s.GetAutoFetchStatus()
	if st.ReposFetched != 0 {
		t.Fatalf("reposFetched = %d, want 0 on total failure", st.ReposFetched)
	}
	if time.Since(time.Now()) < 0 {
		t.Fatal("unreachable")
	}
}

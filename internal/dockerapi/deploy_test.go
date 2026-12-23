package dockerapi

import "testing"

func TestImageRepoAndSanitizeServiceName(t *testing.T) {
	cases := []struct {
		in   string
		repo string
		name string
	}{
		{"prime-rcs-error:1.0.2", "prime-rcs-error", "prime-rcs-error"},
		{"dck0.prime/rcs-error:1.0.2", "dck0.prime/rcs-error", "rcs-error"},
		{"10.102.129.12:5000/prime/rcs-error:latest", "10.102.129.12:5000/prime/rcs-error", "rcs-error"},
		{"nginx@sha256:abcdef", "nginx", "nginx"},
		{"My.Service:v2", "My.Service", "my-service"},
	}
	for _, tc := range cases {
		if got := ImageRepo(tc.in); got != tc.repo {
			t.Errorf("ImageRepo(%q) = %q, want %q", tc.in, got, tc.repo)
		}
		if got := SanitizeServiceName(tc.in); got != tc.name {
			t.Errorf("SanitizeServiceName(%q) = %q, want %q", tc.in, got, tc.name)
		}
	}
}

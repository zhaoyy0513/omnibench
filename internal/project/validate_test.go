package project

import "testing"

func TestValidateDockerImageRef(t *testing.T) {
	valid := []string{
		"prime/tps-bridge:12-17-1",
		"my-service:latest",
		"harbor.example.com:5000/team/app_v2:1.0.3",
		"localhost:5000/demo/api:v2",
		"nginx",
	}
	for _, ref := range valid {
		if err := ValidateDockerImageRef(ref); err != nil {
			t.Errorf("expected %q to be valid, got err: %v", ref, err)
		}
	}

	invalid := []string{
		"",
		"prime/tps-bridge:12-17 -1",
		"prime/tps-bridge：1.0",
		"Prime/TpsBridge:1.0",
		"prime/app:",
		"prime/app:-bad",
		"/prime/app:1.0",
		"prime//app:1.0",
	}
	for _, ref := range invalid {
		if err := ValidateDockerImageRef(ref); err == nil {
			t.Errorf("expected %q to be invalid, but got nil", ref)
		}
	}
}

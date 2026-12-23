// Package compose does a best-effort read of a project's compose file --
// just enough to prefill a "run this image as a container" form (container
// name, port mappings, volumes, restart policy, environment variables) after
// a build succeeds.
package compose

import (
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"gopkg.in/yaml.v3"
)

// Prefill is what we can usefully pull out of a compose file for one service.
type Prefill struct {
	ServiceName   string
	ContainerName string
	Ports         []string // "hostPort:containerPort"
	Volumes       []string // "src:dst[:ro]"
	Env           []string // "KEY=VALUE"
	Restart       string
}

type composeFile struct {
	Services map[string]composeService `yaml:"services"`
}

type composeService struct {
	ContainerName string    `yaml:"container_name"`
	Ports         []string  `yaml:"ports"`
	Volumes       []string  `yaml:"volumes"`
	Restart       string    `yaml:"restart"`
	Environment   yaml.Node `yaml:"environment"`
}

// ReadFirstService looks for a compose file directly under projectPath and
// returns a Prefill built from the first service (sorted deterministically by
// service key).
func ReadFirstService(projectPath string) (Prefill, bool, error) {
	all, err := ReadServices(projectPath)
	if err != nil || len(all) == 0 {
		return Prefill{}, false, err
	}
	return all[0], true, nil
}

// ReadServices returns prefill metadata for every service in the project's
// compose file, sorted by service name.
func ReadServices(projectPath string) ([]Prefill, error) {
	candidates := []string{
		"compose.yaml", "compose.yml",
		"docker-compose.yaml", "docker-compose.yml",
	}
	var data []byte
	var err error
	for _, name := range candidates {
		data, err = os.ReadFile(filepath.Join(projectPath, name))
		if err == nil {
			break
		}
	}
	if err != nil {
		return nil, nil
	}

	var cf composeFile
	if err := yaml.Unmarshal(data, &cf); err != nil {
		return nil, fmt.Errorf("解析 docker-compose 失败: %w", err)
	}
	if len(cf.Services) == 0 {
		return nil, nil
	}

	keys := make([]string, 0, len(cf.Services))
	for k := range cf.Services {
		keys = append(keys, k)
	}
	sort.Strings(keys)

	out := make([]Prefill, 0, len(keys))
	for _, k := range keys {
		svc := cf.Services[k]
		cname := svc.ContainerName
		if cname == "" {
			cname = k
		}
		out = append(out, Prefill{
			ServiceName:   k,
			ContainerName: cname,
			Ports:         normalizePorts(svc.Ports),
			Volumes:       svc.Volumes,
			Env:           decodeEnvironment(svc.Environment),
			Restart:       svc.Restart,
		})
	}
	return out, nil
}

func normalizePorts(raw []string) []string {
	out := make([]string, 0, len(raw))
	for _, p := range raw {
		p = strings.SplitN(p, "/", 2)[0]
		out = append(out, p)
	}
	return out
}

func decodeEnvironment(node yaml.Node) []string {
	switch node.Kind {
	case yaml.MappingNode:
		var out []string
		for i := 0; i+1 < len(node.Content); i += 2 {
			out = append(out, node.Content[i].Value+"="+node.Content[i+1].Value)
		}
		return out
	case yaml.SequenceNode:
		var out []string
		for _, item := range node.Content {
			out = append(out, item.Value)
		}
		return out
	default:
		return nil
	}
}

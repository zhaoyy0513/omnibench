package dockerapi

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"omnibench/internal/dockerrun"
	"omnibench/internal/target"
)

// DiskUsageRow mirrors one category from `docker system df --format '{{json .}}'`.
type DiskUsageRow struct {
	Type        string `json:"type"`        // Images | Containers | Local Volumes | Build Cache
	TotalCount  string `json:"totalCount"`  // string count
	Active      string `json:"active"`      // string active count
	Size        string `json:"size"`        // human size, e.g. "4.12GB"
	Reclaimable string `json:"reclaimable"` // e.g. "1.05GB (25%)"
}

// DiskUsage fetches the storage breakdown (`docker system df`) on the target.
func DiskUsage(ctx context.Context, t target.Target) ([]DiskUsageRow, error) {
	out, err := dockerrun.Run(ctx, t, "system", "df", "--format", "{{json .}}")
	if err != nil {
		return nil, err
	}
	var rows []DiskUsageRow
	for _, line := range strings.Split(strings.TrimSpace(out), "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		var raw struct {
			Type        string `json:"Type"`
			TotalCount  string `json:"TotalCount"`
			Active      string `json:"Active"`
			Size        string `json:"Size"`
			Reclaimable string `json:"Reclaimable"`
		}
		if err := json.Unmarshal([]byte(line), &raw); err != nil {
			continue
		}
		rows = append(rows, DiskUsageRow{
			Type:        raw.Type,
			TotalCount:  raw.TotalCount,
			Active:      raw.Active,
			Size:        raw.Size,
			Reclaimable: raw.Reclaimable,
		})
	}
	return rows, nil
}

// Prune removes dangling images (`docker image prune -f`) and optionally
// unused BuildKit build cache (`docker builder prune -f`), returning a
// human-readable summary of reclaimed space.
func Prune(ctx context.Context, t target.Target, includeBuildCache bool) (string, error) {
	var sections []string

	imgOut, err := dockerrun.Run(ctx, t, "image", "prune", "-f")
	if err != nil {
		return "", err
	}
	sections = append(sections, "[镜像清理]\n"+strings.TrimSpace(imgOut))

	if includeBuildCache {
		cacheOut, cerr := dockerrun.Run(ctx, t, "builder", "prune", "-f")
		if cerr == nil {
			sections = append(sections, "[构建缓存清理]\n"+strings.TrimSpace(cacheOut))
		}
	}
	return strings.Join(sections, "\n\n"), nil
}

// StreamPullImage runs `docker pull <image>` and emits progress lines as they
// arrive.
func StreamPullImage(ctx context.Context, t target.Target, image string, onLine func(string)) error {
	image = strings.TrimSpace(image)
	if image == "" {
		return fmt.Errorf("镜像不能为空")
	}
	return dockerrun.Stream(ctx, t, onLine, "pull", image)
}

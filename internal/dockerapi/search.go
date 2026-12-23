// Docker Hub search via the Hub's public HTTP API (hub.docker.com/v2).
//
// Why not `docker search`: the CLI's search is executed by the daemon,
// which connects to index.docker.io directly and ignores the registry
// mirrors -- on networks where that domain is DNS-poisoned (very common in
// CN), every search fails even though pulls through the mirrors work. The
// HTTP API is served from a different address and is often still reachable;
// when it isn't, we fall back to `docker search` and to a local system
// proxy if one is configured.
package dockerapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"sort"
	"strconv"
	"strings"
	"time"

	"omnibench/internal/dockerrun"
	"omnibench/internal/target"
)

// RemoteImage is one Docker Hub search result.
type RemoteImage struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	Stars       int    `json:"stars"`
	Pulls       string `json:"pulls"`
	Official    bool   `json:"official"`
}

const (
	searchFetchLimit   = 50
	searchDisplayLimit = 30
)

// hubProxyTimeout bounds one Hub API request. The proxy fallback can add a
// second attempt, so the total search call stays well under the service's
// 45s budget.
const hubProxyTimeout = 12 * time.Second

// SearchImages queries Docker Hub for query and ranks the results: official
// images first, then stars desc, then name. Ranking rationale: official
// images are the curated, safe default; stars are the best available
// popularity proxy for everything else; name keeps the order stable on
// ties. The result count mirrors the search UI, not the raw page size.
func SearchImages(ctx context.Context, t target.Target, query string) ([]RemoteImage, error) {
	query = strings.TrimSpace(query)
	if query == "" {
		return nil, fmt.Errorf("请输入搜索关键词")
	}

	// Local targets search from this machine (Hub API or, if that fails,
	// the local docker CLI). Remote targets search over SSH -- the Hub API
	// is reached from the remote host's network, and the SSH session simply
	// runs `docker search` there (pulls for that target go over the same
	// network, so reachability matches).
	if t.IsLocal {
		return searchLocal(query)
	}
	return searchRemote(ctx, t, query)
}

// searchLocal tries the Hub HTTP API first (direct, then via a detected
// system proxy), then falls back to `docker search` on the local CLI.
func searchLocal(query string) ([]RemoteImage, error) {
	var lastErr error
	for _, mode := range []string{"direct", "proxy"} {
		results, err := hubAPISearch(query, mode == "proxy")
		if err == nil {
			return SearchImagesShared(results), nil
		}
		lastErr = err
	}
	results, err := dockerCLISearch(context.Background(), target.Target{IsLocal: true}, query)
	if err == nil {
		return SearchImagesShared(results), nil
	}
	return nil, fmt.Errorf("Docker Hub 搜索不可达（已尝试直连、系统代理、docker search）: %w", lastErr)
}

// searchRemote runs `docker search` on the SSH host -- its network is what
// pulls will use, so its reachability is the honest answer.
func searchRemote(ctx context.Context, t target.Target, query string) ([]RemoteImage, error) {
	results, err := dockerCLISearch(ctx, t, query)
	if err != nil {
		return nil, err
	}
	return SearchImagesShared(results), nil
}

// hubAPISearch performs one Hub API search request. viaProxy routes it
// through a locally detected system proxy.
func hubAPISearch(query string, viaProxy bool) ([]RemoteImage, error) {
	proxyURL, err := httpProxyURL(viaProxy)
	if err != nil {
		return nil, err
	}
	client := &http.Client{Timeout: hubProxyTimeout, Transport: &http.Transport{Proxy: proxyURL}}

	u := "https://hub.docker.com/v2/search/repositories/?page_size=" + strconv.Itoa(searchFetchLimit) +
		"&query=" + url.QueryEscape(query)
	req, err := http.NewRequestWithContext(context.Background(), http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "omnibench/1.0")
	req.Header.Set("Accept", "application/json")

	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("hub api http %d", resp.StatusCode)
	}

	var payload struct {
		Results []struct {
			RepoName         string `json:"repo_name"`
			ShortDescription string `json:"short_description"`
			StarCount        int    `json:"star_count"`
			PullCount        int64  `json:"pull_count"`
			IsOfficial       bool   `json:"is_official"`
		} `json:"results"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return nil, err
	}

	images := make([]RemoteImage, 0, len(payload.Results))
	for _, r := range payload.Results {
		images = append(images, RemoteImage{
			Name:        r.RepoName,
			Description: strings.TrimSpace(r.ShortDescription),
			Stars:       r.StarCount,
			Pulls:       humanCount(r.PullCount),
			Official:    r.IsOfficial,
		})
	}
	return images, nil
}

// httpProxyURL returns the proxy function for the HTTP transport. When
// viaProxy is false it's no-proxy (direct). When true it reads the Windows
// system proxy (also honored via HTTPS_PROXY env on other platforms).
func httpProxyURL(viaProxy bool) (func(*http.Request) (*url.URL, error), error) {
	if !viaProxy {
		return nil, nil // http.ProxyFromEnvironment's nil => direct
	}
	if p := os.Getenv("HTTPS_PROXY"); p != "" {
		return http.ProxyURL(mustParseURL(p)), nil
	}
	if p := windowsSystemProxy(); p != "" {
		return http.ProxyURL(mustParseURL(p)), nil
	}
	return nil, fmt.Errorf("no system proxy configured")
}

func mustParseURL(raw string) *url.URL {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme == "" {
		return &url.URL{Scheme: "http", Host: raw}
	}
	return u
}

// humanCount renders a pull count as "2.0k" / "20.4M" for display.
func humanCount(n int64) string {
	switch {
	case n >= 1_000_000:
		return fmt.Sprintf("%.1fM", float64(n)/1_000_000)
	case n >= 1_000:
		return fmt.Sprintf("%.1fk", float64(n)/1_000)
	default:
		return strconv.FormatInt(n, 10)
	}
}

// dockerCLISearch runs `docker search` on the target and parses the CLI's
// all-string JSON output.
func dockerCLISearch(ctx context.Context, t target.Target, query string) ([]RemoteImage, error) {
	out, err := dockerrun.Run(ctx, t, "search", "--limit", strconv.Itoa(searchFetchLimit), "--format", "{{json .}}", query)
	if err != nil {
		return nil, err
	}
	var images []RemoteImage
	for _, line := range strings.Split(strings.TrimSpace(out), "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		var raw struct {
			Name        string `json:"Name"`
			Description string `json:"Description"`
			Stars       string `json:"StarCount"`
			Official    string `json:"IsOfficial"`
		}
		if err := json.Unmarshal([]byte(line), &raw); err != nil {
			continue // skip malformed line, keep the rest
		}
		stars, _ := strconv.Atoi(raw.Stars)
		images = append(images, RemoteImage{
			Name:        raw.Name,
			Description: strings.TrimSpace(raw.Description),
			Stars:       stars,
			Official:    raw.Official == "true",
		})
	}
	return images, nil
}

// SearchImagesShared ranks and caps a result list -- shared by every search
// path so the ordering rule lives in exactly one place.
func SearchImagesShared(images []RemoteImage) []RemoteImage {
	sort.SliceStable(images, func(i, j int) bool {
		if images[i].Official != images[j].Official {
			return images[i].Official
		}
		if images[i].Stars != images[j].Stars {
			return images[i].Stars > images[j].Stars
		}
		return images[i].Name < images[j].Name
	})
	if len(images) > searchDisplayLimit {
		images = images[:searchDisplayLimit]
	}
	return images
}

// PullImage downloads image on the target. Blocking; callers pick the
// timeout (a big first pull on a slow link can take minutes).
func PullImage(ctx context.Context, t target.Target, image string) error {
	image = strings.TrimSpace(image)
	if image == "" {
		return fmt.Errorf("镜像不能为空")
	}
	_, err := dockerrun.Run(ctx, t, "pull", image)
	return err
}

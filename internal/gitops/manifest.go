package gitops

import (
	"bufio"
	"regexp"
	"strings"
)

var (
	// Matches a 7..40 char hex git commit hash at the end of a version token (e.g. dev-ba4e05d, feature-deep-charge-8398fb3, :a1b2c3d, @a1b2c3d)
	reTrailingHash = regexp.MustCompile(`(?:^|[-_:@/\s])([0-9a-fA-F]{7,40})$`)
	// Matches a standalone 7..40 char hex token anywhere in a line (must contain at least one digit and one hex letter, or length >= 7)
	reBareHex = regexp.MustCompile(`\b([0-9a-fA-F]{7,40})\b`)
)

func hasHexMix(s string) bool {
	hasDigit := false
	hasAlpha := false
	for _, r := range s {
		if r >= '0' && r <= '9' {
			hasDigit = true
		} else if (r >= 'a' && r <= 'f') || (r >= 'A' && r <= 'F') {
			hasAlpha = true
		}
	}
	return hasDigit && hasAlpha
}

func normalizeToken(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	s = strings.TrimPrefix(s, "prime-")
	s = strings.TrimSuffix(s, "-service")
	s = strings.TrimSuffix(s, "-webapp")
	s = strings.TrimSuffix(s, "-web")
	s = strings.ReplaceAll(s, "_", "-")
	s = strings.ReplaceAll(s, " ", "-")
	return s
}

// ParseManifestLocal extracts (serviceName, rawVersion, gitHash) rows from pasted text
// (tab-separated tables, spaces, Docker tags, etc.) and fuzzy-matches them against known local repos.
func ParseManifestLocal(rawText string, repos []*RepoNode) []ManifestMatch {
	var results []ManifestMatch
	seenRepoHash := map[string]bool{}

	sc := bufio.NewScanner(strings.NewReader(rawText))
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") || strings.HasPrefix(line, "//") {
			continue
		}

		// Split by tab first; fallback to whitespace
		var cols []string
		if strings.Contains(line, "\t") {
			for _, c := range strings.Split(line, "\t") {
				c = strings.TrimSpace(c)
				if c != "" {
					cols = append(cols, c)
				}
			}
		} else {
			cols = strings.Fields(line)
		}
		if len(cols) == 0 {
			continue
		}

		// Extract hash from the last column first, then scan backwards
		rawVer := ""
		hash := ""
		for i := len(cols) - 1; i >= 0; i-- {
			tok := strings.Trim(cols[i], `,"'()[]`)
			if m := reTrailingHash.FindStringSubmatch(tok); len(m) == 2 && (hasHexMix(m[1]) || len(m[1]) >= 8) {
				rawVer = tok
				hash = strings.ToLower(m[1])
				break
			}
		}
		if hash == "" {
			if m := reBareHex.FindStringSubmatch(line); len(m) == 2 && hasHexMix(m[1]) {
				rawVer = m[1]
				hash = strings.ToLower(m[1])
			}
		}
		if hash == "" {
			continue
		}

		// Determine service name candidate(s)
		serviceName := cols[0]
		candidates := []string{}
		for _, c := range cols {
			if c == rawVer {
				continue
			}
			candidates = append(candidates, c)
		}
		if len(candidates) >= 2 {
			// Often col 0 is Display Name ("Task Manager"), col 1 is slug ("task-manager")
			serviceName = candidates[1] + " (" + candidates[0] + ")"
		} else if len(candidates) == 1 {
			serviceName = candidates[0]
		}

		matchedRepo, confidence := matchBestRepo(candidates, repos)
		item := ManifestMatch{
			ServiceName: serviceName,
			RawVersion:  rawVer,
			TargetHash:  hash,
			Confidence:  confidence,
		}
		if matchedRepo != nil {
			item.RepoPath = matchedRepo.Path
			item.RepoName = matchedRepo.Name
			item.CurrentHash = matchedRepo.HeadShort
			item.DirtyCount = matchedRepo.DirtyCount
			item.AlreadySynced = matchedRepo.HeadShort != "" &&
				(strings.HasPrefix(strings.ToLower(hash), strings.ToLower(matchedRepo.HeadShort)) ||
					strings.HasPrefix(strings.ToLower(matchedRepo.HeadShort), strings.ToLower(hash)))
			item.Selected = !item.AlreadySynced

			// Deduplicate if multiple webapps/services map to the exact same repo + hash
			dedupKey := NormalizePath(matchedRepo.Path) + "|" + hash
			if seenRepoHash[dedupKey] {
				continue
			}
			seenRepoHash[dedupKey] = true
		}

		results = append(results, item)
	}
	return results
}

func matchBestRepo(candidates []string, repos []*RepoNode) (*RepoNode, string) {
	if len(repos) == 0 || len(candidates) == 0 {
		return nil, "unmatched"
	}

	var best *RepoNode
	bestScore := 0
	bestConf := "unmatched"

	for _, r := range repos {
		if r == nil {
			continue
		}
		rLow := strings.ToLower(r.Name)
		rNorm := normalizeToken(r.Name)
		relLow := strings.ToLower(r.RelPath)

		for _, rawCand := range candidates {
			cLow := strings.ToLower(strings.TrimSpace(rawCand))
			cNorm := normalizeToken(rawCand)
			if cLow == "" || cNorm == "" {
				continue
			}
			score := 0
			conf := "fuzzy"
			switch {
			case cLow == rLow || cLow == strings.TrimPrefix(rLow, "prime-"):
				score = 100
				conf = "exact"
			case cNorm == rNorm && len(cNorm) >= 3:
				score = 90
				conf = "exact"
			case strings.Contains(rLow, cLow) && len(cLow) >= 4:
				score = 72
			case strings.Contains(cLow, strings.TrimPrefix(rLow, "prime-")) && len(strings.TrimPrefix(rLow, "prime-")) >= 4:
				score = 68
			case strings.Contains(rNorm, cNorm) && len(cNorm) >= 4:
				score = 62
			case strings.Contains(relLow, cLow) && len(cLow) >= 4:
				score = 55
			}
			if score > bestScore {
				bestScore = score
				best = r
				bestConf = conf
			}
		}
	}

	if bestScore < 55 {
		return nil, "unmatched"
	}
	return best, bestConf
}

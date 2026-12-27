// Package sysutil — developer utilities: JSON formatting, YAML validation,
// cron expression description & next-run computation. Zero external deps:
// cron is the standard 5-field subset (minute hour day month weekday).
package sysutil

import (
	"encoding/json"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"

	"gopkg.in/yaml.v3"
)

// FormatJSON pretty-prints JSON with 4-space indent (Chinese-friendly).
func FormatJSON(raw string) (string, error) {
	var v any
	dec := json.NewDecoder(strings.NewReader(strings.TrimSpace(raw)))
	dec.UseNumber()
	if err := dec.Decode(&v); err != nil {
		return "", fmt.Errorf("JSON 解析失败: %w", err)
	}
	out, err := json.MarshalIndent(v, "", "    ")
	if err != nil {
		return "", err
	}
	return string(out), nil
}

// MinifyJSON removes insignificant whitespace.
func MinifyJSON(raw string) (string, error) {
	var v any
	dec := json.NewDecoder(strings.NewReader(strings.TrimSpace(raw)))
	dec.UseNumber()
	if err := dec.Decode(&v); err != nil {
		return "", fmt.Errorf("JSON 解析失败: %w", err)
	}
	out, err := json.Marshal(v)
	if err != nil {
		return "", err
	}
	return string(out), nil
}

// ValidateYAML reports the first parse error in a YAML document, if any.
func ValidateYAML(raw string) error {
	var v any
	if err := yaml.Unmarshal([]byte(raw), &v); err != nil {
		return fmt.Errorf("YAML 解析失败: %w", err)
	}
	return nil
}

// ======================================================================
// Cron (standard 5-field: minute hour day-of-month month day-of-week)
// ======================================================================

const (
	cronDom = 1 << iota
	cronDow
)

var weekdayNames = []string{"周日", "周一", "周二", "周三", "周四", "周五", "周六"}

// DescribeCron returns a short human description of a 5-field cron expression.
func DescribeCron(expr string) (string, error) {
	fields := strings.Fields(strings.TrimSpace(expr))
	if len(fields) != 5 {
		return "", fmt.Errorf("Cron 表达式需要 5 个字段（分 时 日 月 周），收到 %d 个", len(fields))
	}
	minute, err := parseCronField(fields[0], 0, 59)
	if err != nil {
		return "", fmt.Errorf("分钟字段无效: %w", err)
	}
	hour, err := parseCronField(fields[1], 0, 23)
	if err != nil {
		return "", fmt.Errorf("小时字段无效: %w", err)
	}
	dom, err := parseCronField(fields[2], 1, 31)
	if err != nil {
		return "", fmt.Errorf("日字段无效: %w", err)
	}
	month, err := parseCronField(fields[3], 1, 12)
	if err != nil {
		return "", fmt.Errorf("月字段无效: %w", err)
	}
	dow, err := parseCronField(fields[4], 0, 6)
	if err != nil {
		return "", fmt.Errorf("周字段无效: %w", err)
	}

	var parts []string
	// Time part
	if len(hour) == 24 && len(minute) == 60 {
		// every minute
	} else if len(hour) == 24 {
		parts = append(parts, fmt.Sprintf("每小时第 %s 分钟", sortedList(minute)))
	} else if len(minute) == 60 {
		parts = append(parts, fmt.Sprintf("每天 %s 点整", sortedList(hour)))
	} else {
		parts = append(parts, fmt.Sprintf("%s 时第 %s 分", sortedList(hour), sortedList(minute)))
	}

	// Day part
	domAny := len(dom) == 31
	dowAny := len(dow) == 7
	monthAny := len(month) == 12
	switch {
	case domAny && dowAny && monthAny:
		// every day, nothing to add
	case !domAny:
		dayStr := sortedList(dom)
		if monthAny {
			parts = append(parts, "每月 "+dayStr+" 日")
		} else {
			parts = append(parts, sortedList(month)+" 月 "+dayStr+" 日")
		}
	case !dowAny:
		var names []string
		for _, d := range sortInts(dow) {
			names = append(names, weekdayNames[d])
		}
		parts = append(parts, "每周 "+strings.Join(names, "、"))
	case !monthAny:
		parts = append(parts, sortedList(month)+" 月")
	}

	if len(parts) == 0 {
		return "每分钟", nil
	}
	return strings.Join(parts, "，"), nil
}

func sortedList(set map[int]bool) string {
	ints := sortInts(set)
	strs := make([]string, 0, len(ints))
	for _, v := range ints {
		strs = append(strs, strconv.Itoa(v))
	}
	return strings.Join(strs, ", ")
}

func sortInts(set map[int]bool) []int {
	out := make([]int, 0, len(set))
	for v := range set {
		out = append(out, v)
	}
	sort.Ints(out)
	return out
}

// parseCronField parses one cron field into a set of allowed values,
// supporting *, */n, ranges a-b, lists a,b,c and step ranges a-b/n.
func parseCronField(field string, min, max int) (map[int]bool, error) {
	set := map[int]bool{}
	for _, part := range strings.Split(field, ",") {
		part = strings.TrimSpace(part)
		step := 1
		rangePart := part
		if slash := strings.Index(part, "/"); slash >= 0 {
			rangePart = part[:slash]
			s, err := strconv.Atoi(part[slash+1:])
			if err != nil || s <= 0 {
				return nil, fmt.Errorf("步长无效: %q", part)
			}
			step = s
		}
		lo, hi := min, max
		if rangePart != "*" {
			if dash := strings.Index(rangePart, "-"); dash >= 0 {
				a, err1 := strconv.Atoi(rangePart[:dash])
				b, err2 := strconv.Atoi(rangePart[dash+1:])
				if err1 != nil || err2 != nil {
					return nil, fmt.Errorf("范围无效: %q", rangePart)
				}
				lo, hi = a, b
			} else {
				v, err := strconv.Atoi(rangePart)
				if err != nil {
					return nil, fmt.Errorf("数值无效: %q", rangePart)
				}
				lo, hi = v, v
			}
		}
		if lo < min || hi > max || lo > hi {
			return nil, fmt.Errorf("数值超出范围 [%d,%d]: %q", min, max, part)
		}
		for v := lo; v <= hi; v += step {
			set[v] = true
		}
	}
	return set, nil
}

// NextCronRuns computes the next n fire times of a cron expression after now.
func NextCronRuns(expr string, n int) ([]time.Time, error) {
	if n <= 0 || n > 50 {
		n = 5
	}
	fields := strings.Fields(strings.TrimSpace(expr))
	if len(fields) != 5 {
		return nil, fmt.Errorf("Cron 表达式需要 5 个字段，收到 %d 个", len(fields))
	}
	minute, err := parseCronField(fields[0], 0, 59)
	if err != nil {
		return nil, err
	}
	hour, err := parseCronField(fields[1], 0, 23)
	if err != nil {
		return nil, err
	}
	dom, err := parseCronField(fields[2], 1, 31)
	if err != nil {
		return nil, err
	}
	month, err := parseCronField(fields[3], 1, 12)
	if err != nil {
		return nil, err
	}
	dow, err := parseCronField(fields[4], 0, 6)
	if err != nil {
		return nil, err
	}
	domRestricted := len(dom) != 31
	dowRestricted := len(dow) != 7

	var runs []time.Time
	// Walk minute by minute, cap at ~2 years of minutes to bound work.
	t := time.Now().Truncate(time.Minute).Add(time.Minute)
	limit := t.AddDate(2, 0, 0)
	for len(runs) < n && t.Before(limit) {
		if !month[int(t.Month())] {
			// Jump to first day of next month at 00:00
			t = time.Date(t.Year(), t.Month()+1, 1, 0, 0, 0, 0, t.Location())
			continue
		}
		dayOK := dom[int(t.Day())]
		weekOK := dow[int(t.Weekday())]
		// Standard cron: day-of-month OR day-of-week when both restricted.
		if domRestricted && dowRestricted {
			if !dayOK && !weekOK {
				dayOK = false
			} else {
				dayOK = true
			}
		} else if domRestricted {
			if !dayOK {
				dayOK = false
			}
		} else if dowRestricted {
			if !weekOK {
				dayOK = false
			}
		}
		if !dayOK {
			t = time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, t.Location()).AddDate(0, 0, 1)
			continue
		}
		if !hour[int(t.Hour())] {
			t = time.Date(t.Year(), t.Month(), t.Day(), t.Hour(), 0, 0, 0, t.Location()).Add(time.Hour)
			continue
		}
		if !minute[int(t.Minute())] {
			t = t.Add(time.Minute)
			continue
		}
		runs = append(runs, t)
		t = t.Add(time.Minute)
	}
	if len(runs) < n {
		return nil, fmt.Errorf("在两年内未找到足够的执行时间，请检查表达式")
	}
	return runs, nil
}

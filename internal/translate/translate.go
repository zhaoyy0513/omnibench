package translate

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"
)

// Result holds the translated text and metadata returned to the UI.
type Result struct {
	Text         string `json:"text"`
	DetectedLang string `json:"detectedLang"`
	Engine       string `json:"engine"`
	LatencyMs    int64  `json:"latencyMs"`
}

// Google translates text via a resilient 3-tier chain:
//  1. Google Translate (clients5.google.com dict-chrome-ex, low rate-limit)
//  2. Google Translate (translate.googleapis.com gtx)
//  3. MyMemory Translate (works direct in mainland China without proxy)
func Google(ctx context.Context, text, sourceLang, targetLang string) (Result, error) {
	text = strings.TrimSpace(text)
	if text == "" {
		return Result{}, fmt.Errorf("请输入要翻译的内容")
	}
	if sourceLang == "" {
		sourceLang = "auto"
	}
	if targetLang == "" {
		targetLang = "zh-CN"
	}

	if res, err := googleClients5(ctx, text, sourceLang, targetLang); err == nil {
		return res, nil
	}

	res, gErr := googleSingle(ctx, text, sourceLang, targetLang)
	if gErr == nil {
		return res, nil
	}

	if mRes, mErr := myMemoryTranslate(ctx, text, sourceLang, targetLang); mErr == nil {
		return mRes, nil
	}

	return Result{}, fmt.Errorf("翻译请求失败（请检查网络连接，或开启 AI 精翻）: %w", gErr)
}

func googleClients5(ctx context.Context, text, sourceLang, targetLang string) (Result, error) {
	start := time.Now()
	form := url.Values{}
	form.Set("q", text)
	endpoint := fmt.Sprintf(
		"https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=%s&tl=%s",
		url.QueryEscape(sourceLang),
		url.QueryEscape(targetLang),
	)
	headers := map[string]string{
		"Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
	}

	body, err := doHTTPWithProxy(ctx, http.MethodPost, endpoint, []byte(form.Encode()), headers, true)
	if err != nil {
		return Result{}, err
	}

	var raw any
	if err := json.Unmarshal(body, &raw); err != nil {
		return Result{}, err
	}

	var out, detected string
	switch v := raw.(type) {
	case string:
		out = v
	case []any:
		if len(v) > 0 {
			switch first := v[0].(type) {
			case string:
				out = first
				if len(v) > 1 {
					if d, ok := v[1].(string); ok {
						detected = d
					}
				}
			case []any:
				if len(first) > 0 {
					if s, ok := first[0].(string); ok {
						out = s
					}
				}
				if len(first) > 1 {
					if d, ok := first[1].(string); ok {
						detected = d
					}
				}
			}
		}
	}

	out = strings.TrimSpace(out)
	if out == "" {
		return Result{}, fmt.Errorf("Google 翻译返回为空")
	}
	return Result{
		Text:         out,
		DetectedLang: detected,
		Engine:       "Google 翻译",
		LatencyMs:    time.Since(start).Milliseconds(),
	}, nil
}

func googleSingle(ctx context.Context, text, sourceLang, targetLang string) (Result, error) {
	start := time.Now()
	form := url.Values{}
	form.Set("q", text)
	endpoint := fmt.Sprintf(
		"https://translate.googleapis.com/translate_a/single?client=gtx&sl=%s&tl=%s&dt=t",
		url.QueryEscape(sourceLang),
		url.QueryEscape(targetLang),
	)
	headers := map[string]string{
		"Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
	}

	body, err := doHTTPWithProxy(ctx, http.MethodPost, endpoint, []byte(form.Encode()), headers, true)
	if err != nil {
		return Result{}, err
	}

	var parsed []any
	if err := json.Unmarshal(body, &parsed); err != nil || len(parsed) == 0 {
		return Result{}, fmt.Errorf("解析 Google 翻译结果失败")
	}

	var sb strings.Builder
	if segments, ok := parsed[0].([]any); ok {
		for _, seg := range segments {
			if pair, ok := seg.([]any); ok && len(pair) > 0 {
				if chunk, ok := pair[0].(string); ok {
					sb.WriteString(chunk)
				}
			}
		}
	}
	detected := ""
	if len(parsed) > 2 {
		if d, ok := parsed[2].(string); ok {
			detected = d
		}
	}

	out := strings.TrimSpace(sb.String())
	if out == "" {
		return Result{}, fmt.Errorf("Google 翻译返回为空")
	}
	return Result{
		Text:         out,
		DetectedLang: detected,
		Engine:       "Google 翻译",
		LatencyMs:    time.Since(start).Milliseconds(),
	}, nil
}

func guessSourceLangForFallback(text, targetLang string) string {
	cjk := 0
	total := 0
	for _, r := range text {
		if r > 32 {
			total++
			if (r >= 0x4E00 && r <= 0x9FFF) || (r >= 0x3400 && r <= 0x4DBF) {
				cjk++
			}
		}
	}
	if total > 0 && cjk*4 > total {
		return "zh-CN"
	}
	if strings.HasPrefix(strings.ToLower(targetLang), "en") {
		return "zh-CN"
	}
	return "en"
}

func myMemoryTranslate(ctx context.Context, text, sourceLang, targetLang string) (Result, error) {
	start := time.Now()
	src := sourceLang
	if src == "" || src == "auto" {
		src = guessSourceLangForFallback(text, targetLang)
	}
	dst := targetLang
	if dst == "" {
		dst = "zh-CN"
	}
	// MyMemory GET supports up to ~500 chars per request; keep it snappy.
	if len(text) > 1500 {
		return Result{}, fmt.Errorf("text too long for fallback")
	}
	endpoint := fmt.Sprintf(
		"https://api.mymemory.translated.net/get?q=%s&langpair=%s",
		url.QueryEscape(text),
		url.QueryEscape(src+"|"+dst),
	)
	body, err := doHTTPWithProxy(ctx, http.MethodGet, endpoint, nil, nil, false)
	if err != nil {
		return Result{}, err
	}
	var resp struct {
		ResponseStatus int `json:"responseStatus"`
		ResponseData   struct {
			TranslatedText string `json:"translatedText"`
		} `json:"responseData"`
	}
	if err := json.Unmarshal(body, &resp); err != nil {
		return Result{}, err
	}
	out := strings.TrimSpace(resp.ResponseData.TranslatedText)
	if out == "" || (resp.ResponseStatus != 0 && resp.ResponseStatus != 200) {
		return Result{}, fmt.Errorf("MyMemory 翻译返回异常")
	}
	return Result{
		Text:         out,
		DetectedLang: src,
		Engine:       "MyMemory 翻译",
		LatencyMs:    time.Since(start).Milliseconds(),
	}, nil
}

// AIConfig carries LLM parameters for AI translation across OpenAI Chat
// Completions, OpenAI Responses, and Anthropic Messages protocols.
type AIConfig struct {
	Protocol     string // "openai" | "responses" | "anthropic"
	BaseURL      string
	APIKey       string
	Model        string
	SystemPrompt string
}

func normalizeProtocol(p string) string {
	switch strings.ToLower(strings.TrimSpace(p)) {
	case "responses":
		return "responses"
	case "anthropic":
		return "anthropic"
	default:
		return "openai"
	}
}

func resolveAIEndpoint(protocol, base string) string {
	base = strings.TrimRight(strings.TrimSpace(base), "/")
	switch normalizeProtocol(protocol) {
	case "responses":
		if strings.HasSuffix(base, "/responses") {
			return base
		}
		return base + "/responses"
	case "anthropic":
		if strings.HasSuffix(base, "/messages") {
			return base
		}
		if strings.HasSuffix(base, "/v1") {
			return base + "/messages"
		}
		return base + "/v1/messages"
	default:
		if strings.HasSuffix(base, "/chat/completions") {
			return base
		}
		return base + "/chat/completions"
	}
}

func resolveModelsEndpoint(protocol, base string) string {
	base = strings.TrimRight(strings.TrimSpace(base), "/")
	for _, suf := range []string{"/chat/completions", "/responses", "/messages"} {
		base = strings.TrimSuffix(base, suf)
	}
	base = strings.TrimRight(base, "/")
	if normalizeProtocol(protocol) == "anthropic" && !strings.HasSuffix(base, "/v1") {
		return base + "/v1/models"
	}
	return base + "/models"
}

// TranslateAI translates text using the configured protocol (openai, responses,
// or anthropic).
func TranslateAI(ctx context.Context, cfg AIConfig, text, sourceLang, targetLang string) (Result, error) {
	text = strings.TrimSpace(text)
	if text == "" {
		return Result{}, fmt.Errorf("请输入要翻译的内容")
	}
	if strings.TrimSpace(cfg.SystemPrompt) == "" {
		cfg.SystemPrompt = "你是一位资深软件工程师兼专业技术翻译。请将用户输入精准翻译为目标语言：保留代码标识符、变量名、命令行、API 路径与常见技术专有名词，只输出译文本身。"
	}
	srcHint := langLabel(sourceLang)
	dstHint := langLabel(targetLang)
	userMsg := fmt.Sprintf("请将以下内容从「%s」翻译为「%s」：\n\n%s", srcHint, dstHint, text)
	res, err := CompleteAI(ctx, cfg, userMsg)
	if err != nil {
		return Result{}, err
	}
	res.DetectedLang = sourceLang
	return res, nil
}

// CompleteAI sends a stateless prompt using the shared global AI configuration
// (OpenAI Chat Completions, OpenAI Responses, or Anthropic Messages).
func CompleteAI(ctx context.Context, cfg AIConfig, userMsg string) (Result, error) {
	userMsg = strings.TrimSpace(userMsg)
	if userMsg == "" {
		return Result{}, fmt.Errorf("输入内容不能为空")
	}
	proto := normalizeProtocol(cfg.Protocol)
	base := strings.TrimRight(strings.TrimSpace(cfg.BaseURL), "/")
	if base == "" {
		if proto == "anthropic" {
			base = "https://api.anthropic.com"
		} else {
			base = "https://api.openai.com/v1"
		}
	}
	model := strings.TrimSpace(cfg.Model)
	if model == "" {
		return Result{}, fmt.Errorf("请先选择或填写 AI 模型名称（可点击「获取模型」自动拉取）")
	}
	if strings.TrimSpace(cfg.APIKey) == "" && !isLoopbackURL(base) {
		return Result{}, fmt.Errorf("尚未配置 AI API Key，请先在「偏好设置 → AI 设置」中填写")
	}

	endpoint := resolveAIEndpoint(proto, base)
	sysPrompt := strings.TrimSpace(cfg.SystemPrompt)

	headers := map[string]string{
		"Content-Type": "application/json",
	}
	key := strings.TrimSpace(cfg.APIKey)
	preferProxy := !isDomesticHost(endpoint)

	buildPayload := func(disableThinking bool) []byte {
		switch proto {
		case "anthropic":
			if key != "" {
				headers["x-api-key"] = key
			}
			headers["anthropic-version"] = "2023-06-01"
			b, _ := json.Marshal(map[string]any{
				"model":      model,
				"max_tokens": 8192,
				"system":     sysPrompt,
				"messages": []map[string]string{
					{"role": "user", "content": userMsg},
				},
			})
			return b
		case "responses":
			if key != "" {
				headers["Authorization"] = "Bearer " + key
			}
			m := map[string]any{
				"model":        model,
				"instructions": sysPrompt,
				"input":        userMsg,
				"store":        false,
			}
			b, _ := json.Marshal(m)
			return b
		default: // openai chat completions
			if key != "" {
				headers["Authorization"] = "Bearer " + key
			}
			m := map[string]any{
				"model": model,
				"messages": []map[string]string{
					{"role": "system", "content": sysPrompt},
					{"role": "user", "content": userMsg},
				},
				"temperature": 0.25,
			}
			if disableThinking {
				m["thinking"] = map[string]string{"type": "disabled"}
			}
			b, _ := json.Marshal(m)
			return b
		}
	}

	wantDisableThinking := proto == "openai" && shouldDisableThinking(endpoint, model)
	start := time.Now()
	body, err := doHTTPWithProxy(ctx, http.MethodPost, endpoint, buildPayload(wantDisableThinking), headers, preferProxy)
	if err != nil && wantDisableThinking && strings.Contains(err.Error(), "HTTP 400") {
		// Graceful fallback if an intermediate gateway rejects the "thinking" field.
		body, err = doHTTPWithProxy(ctx, http.MethodPost, endpoint, buildPayload(false), headers, preferProxy)
	}
	if err != nil {
		return Result{}, fmt.Errorf("AI 接口请求失败 (%s): %w", proto, err)
	}

	out, err := extractAIText(proto, body)
	if err != nil {
		return Result{}, err
	}
	return Result{
		Text:      strings.TrimSpace(out),
		Engine:    "AI · " + model,
		LatencyMs: time.Since(start).Milliseconds(),
	}, nil
}

// TranslateAIBatch translates multiple independent snippets in a single stateless
// LLM request (strict JSON string array output) to cut round-trip overhead ~6x
// during bilingual document translation. Falls back per-item if parsing fails.
func TranslateAIBatch(ctx context.Context, cfg AIConfig, texts []string, sourceLang, targetLang string) ([]string, error) {
	if len(texts) == 0 {
		return nil, nil
	}
	if len(texts) == 1 {
		res, err := TranslateAI(ctx, cfg, texts[0], sourceLang, targetLang)
		if err != nil {
			return nil, err
		}
		return []string{res.Text}, nil
	}

	inputJSON, _ := json.Marshal(texts)
	batchCfg := cfg
	batchCfg.SystemPrompt = "你是专业技术翻译。输入是一个 JSON 字符串数组，请将每个元素精准翻译为目标语言，保留代码标识符、变量名和专业术语，严格按相同长度和顺序仅返回一个合法 JSON 字符串数组，不要输出任何 Markdown 代码块或额外解释。"
	res, err := TranslateAI(ctx, batchCfg, string(inputJSON), sourceLang, targetLang)
	if err == nil {
		raw := strings.TrimSpace(res.Text)
		// Strip accidental ```json ... ``` fences if any model includes them
		if strings.HasPrefix(raw, "```") {
			if idx := strings.Index(raw, "\n"); idx >= 0 {
				raw = raw[idx+1:]
			}
			raw = strings.TrimSuffix(strings.TrimSpace(raw), "```")
			raw = strings.TrimSpace(raw)
		}
		var arr []string
		if jErr := json.Unmarshal([]byte(raw), &arr); jErr == nil && len(arr) == len(texts) {
			return arr, nil
		}
	}

	// Safe fallback: translate each snippet independently
	out := make([]string, len(texts))
	for i, t := range texts {
		r, iErr := TranslateAI(ctx, cfg, t, sourceLang, targetLang)
		if iErr != nil {
			return nil, iErr
		}
		out[i] = r.Text
	}
	return out, nil
}

func shouldDisableThinking(endpoint, model string) bool {
	lowURL := strings.ToLower(endpoint)
	lowModel := strings.ToLower(model)
	if strings.Contains(lowURL, "bigmodel.cn") {
		return true
	}
	for _, kw := range []string{"glm-4.5", "glm-4.6", "glm-4.7", "glm-5", "qwen3"} {
		if strings.Contains(lowModel, kw) {
			return true
		}
	}
	return false
}

func extractAIText(proto string, body []byte) (string, error) {
	switch proto {
	case "anthropic":
		var resp struct {
			Content []struct {
				Type string `json:"type"`
				Text string `json:"text"`
			} `json:"content"`
			Error *struct {
				Message string `json:"message"`
			} `json:"error"`
		}
		if err := json.Unmarshal(body, &resp); err != nil {
			return "", fmt.Errorf("解析 Anthropic 返回结果失败: %w", err)
		}
		if resp.Error != nil && resp.Error.Message != "" {
			return "", fmt.Errorf("AI 接口返回错误: %s", resp.Error.Message)
		}
		var sb strings.Builder
		for _, c := range resp.Content {
			if c.Text != "" {
				sb.WriteString(c.Text)
			}
		}
		if strings.TrimSpace(sb.String()) == "" {
			return "", fmt.Errorf("AI 未返回有效译文")
		}
		return sb.String(), nil

	case "responses":
		var resp struct {
			OutputText string `json:"output_text"`
			Output     []struct {
				Type    string `json:"type"`
				Content []struct {
					Type string `json:"type"`
					Text string `json:"text"`
				} `json:"content"`
			} `json:"output"`
			Error *struct {
				Message string `json:"message"`
			} `json:"error"`
		}
		if err := json.Unmarshal(body, &resp); err != nil {
			return "", fmt.Errorf("解析 Responses 返回结果失败: %w", err)
		}
		if resp.Error != nil && resp.Error.Message != "" {
			return "", fmt.Errorf("AI 接口返回错误: %s", resp.Error.Message)
		}
		if strings.TrimSpace(resp.OutputText) != "" {
			return resp.OutputText, nil
		}
		var sb strings.Builder
		for _, item := range resp.Output {
			for _, c := range item.Content {
				if c.Text != "" {
					sb.WriteString(c.Text)
				}
			}
		}
		if strings.TrimSpace(sb.String()) == "" {
			return "", fmt.Errorf("AI 未返回有效译文")
		}
		return sb.String(), nil

	default: // openai chat completions
		var resp struct {
			Choices []struct {
				Message struct {
					Content string `json:"content"`
				} `json:"message"`
			} `json:"choices"`
			Error *struct {
				Message string `json:"message"`
			} `json:"error"`
		}
		if err := json.Unmarshal(body, &resp); err != nil {
			return "", fmt.Errorf("解析 AI 返回结果失败: %w", err)
		}
		if resp.Error != nil && resp.Error.Message != "" {
			return "", fmt.Errorf("AI 接口返回错误: %s", resp.Error.Message)
		}
		if len(resp.Choices) == 0 || strings.TrimSpace(resp.Choices[0].Message.Content) == "" {
			return "", fmt.Errorf("AI 未返回有效译文")
		}
		return resp.Choices[0].Message.Content, nil
	}
}

// ListModels queries the provider's /models endpoint (OpenAI, Magpie,
// Anthropic, BigModel, DeepSeek, or local Ollama) and returns sorted model IDs.
func ListModels(ctx context.Context, protocol, baseURL, apiKey string) ([]string, error) {
	proto := normalizeProtocol(protocol)
	base := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if base == "" {
		return nil, fmt.Errorf("请先填写 AI 接口地址")
	}
	endpoint := resolveModelsEndpoint(proto, base)

	headers := map[string]string{
		"Accept": "application/json",
	}
	key := strings.TrimSpace(apiKey)
	if proto == "anthropic" {
		if key != "" {
			headers["x-api-key"] = key
		}
		headers["anthropic-version"] = "2023-06-01"
	} else if key != "" {
		headers["Authorization"] = "Bearer " + key
	}

	preferProxy := !isDomesticHost(endpoint)
	body, err := doHTTPWithProxy(ctx, http.MethodGet, endpoint, nil, headers, preferProxy)
	if err != nil {
		return nil, fmt.Errorf("获取模型列表失败 (%s): %w", endpoint, err)
	}

	var parsed struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
		Models []struct {
			Name string `json:"name"`
			ID   string `json:"id"`
		} `json:"models"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return nil, fmt.Errorf("解析模型列表失败: %w", err)
	}

	seen := map[string]bool{}
	out := make([]string, 0, len(parsed.Data)+len(parsed.Models))
	for _, m := range parsed.Data {
		id := strings.TrimSpace(m.ID)
		if id != "" && !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	for _, m := range parsed.Models {
		id := strings.TrimSpace(m.ID)
		if id == "" {
			id = strings.TrimSpace(m.Name)
		}
		if id != "" && !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("接口未返回可用模型列表，请检查接口地址或手动输入模型名称")
	}
	sort.Strings(out)
	return out, nil
}

func langLabel(code string) string {
	switch strings.ToLower(strings.TrimSpace(code)) {
	case "", "auto":
		return "自动检测语言"
	case "zh-cn", "zh":
		return "简体中文"
	case "zh-tw":
		return "繁體中文"
	case "en":
		return "English"
	case "ja":
		return "日本語"
	case "ko":
		return "한국어"
	case "de":
		return "Deutsch"
	case "fr":
		return "Français"
	default:
		return code
	}
}

func isLoopbackURL(rawURL string) bool {
	u, err := url.Parse(rawURL)
	if err != nil {
		return false
	}
	host := strings.ToLower(u.Hostname())
	return host == "localhost" || host == "127.0.0.1" || host == "::1"
}

func isDomesticHost(rawURL string) bool {
	u, err := url.Parse(rawURL)
	if err != nil {
		return false
	}
	h := strings.ToLower(u.Hostname())
	for _, suf := range []string{".cn", "deepseek.com", "siliconflow.cn", "dashscope.aliyuncs.com", "bigmodel.cn", "volces.com", "moonshot.cn", "baichuan-ai.com"} {
		if strings.HasSuffix(h, suf) || h == suf {
			return true
		}
	}
	return false
}

func doHTTPWithProxy(ctx context.Context, method, rawURL string, payload []byte, headers map[string]string, preferProxy bool) ([]byte, error) {
	if isLoopbackURL(rawURL) {
		return doHTTPOnce(ctx, method, rawURL, payload, headers, nil)
	}
	var proxyURL *url.URL
	if p := windowsSystemProxy(); p != "" {
		if pu, err := url.Parse(p); err == nil {
			proxyURL = pu
		}
	}
	if preferProxy && proxyURL != nil {
		body, err := doHTTPOnce(ctx, method, rawURL, payload, headers, proxyURL)
		if err == nil {
			return body, nil
		}
		// Only skip direct fallback if we got a real HTTP error from the upstream server.
		if !strings.HasPrefix(err.Error(), "HTTP ") {
			if b2, err2 := doHTTPOnce(ctx, method, rawURL, payload, headers, nil); err2 == nil {
				return b2, nil
			}
		}
		return nil, err
	}
	body, err := doHTTPOnce(ctx, method, rawURL, payload, headers, nil)
	if err == nil {
		return body, nil
	}
	if proxyURL != nil && !strings.HasPrefix(err.Error(), "HTTP ") {
		if b2, err2 := doHTTPOnce(ctx, method, rawURL, payload, headers, proxyURL); err2 == nil {
			return b2, nil
		}
	}
	return nil, err
}

var (
	httpClientsMu sync.Mutex
	httpClients   = map[string]*http.Client{}
)

func pooledHTTPClient(proxyURL *url.URL) *http.Client {
	key := ""
	if proxyURL != nil {
		key = proxyURL.String()
	}
	httpClientsMu.Lock()
	defer httpClientsMu.Unlock()
	if c, ok := httpClients[key]; ok {
		return c
	}
	tr := &http.Transport{
		Proxy: http.ProxyFromEnvironment,
		DialContext: (&net.Dialer{
			Timeout:   8 * time.Second,
			KeepAlive: 30 * time.Second,
		}).DialContext,
		TLSHandshakeTimeout: 8 * time.Second,
		MaxIdleConns:        32,
		MaxIdleConnsPerHost: 16,
		IdleConnTimeout:     90 * time.Second,
		ForceAttemptHTTP2:   true,
	}
	if proxyURL != nil {
		tr.Proxy = http.ProxyURL(proxyURL)
	}
	c := &http.Client{
		Transport: tr,
		Timeout:   120 * time.Second,
	}
	httpClients[key] = c
	return c
}

func doHTTPOnce(ctx context.Context, method, rawURL string, payload []byte, headers map[string]string, proxyURL *url.URL) ([]byte, error) {
	client := pooledHTTPClient(proxyURL)

	var bodyReader io.Reader
	if len(payload) > 0 {
		bodyReader = bytes.NewReader(payload)
	}
	req, err := http.NewRequestWithContext(ctx, method, rawURL, bodyReader)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) OmniBench/1.0")
	for k, v := range headers {
		req.Header.Set(k, v)
	}

	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	data, err := io.ReadAll(io.LimitReader(resp.Body, 4*1024*1024))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg := strings.TrimSpace(string(data))
		if len(msg) > 220 {
			msg = msg[:220] + "…"
		}
		return nil, fmt.Errorf("HTTP %d: %s", resp.StatusCode, msg)
	}
	return data, nil
}

package services

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"omnibench/internal/settings"
	"omnibench/internal/translate"
)

const polishSystemPrompt = `你是一位资深软件工程师兼专业技术翻译与排版专家。请将用户输入精准、地道地翻译为目标语言，并在单次输出中顺手做好清爽的 Markdown 技术排版：
1. 用 **加粗** 突出每条的核心结论、小标题或关键判断（如 **1. Root cause:**）。
2. 所有代码标识符、类名、方法名、变量名、文件名、行号、Commit Hash、命令行、类型名（如 ` + "`HashMap`" + `、` + "`TestController.java:99`" + `、` + "`5c6811fa`" + `）统一用反引号 ` + "`...`" + ` 包裹且严禁翻译标识符本身。
3. 原文中的直接引用或原话可用 *斜体* 区分，保持原有编号与段落结构。
4. 只输出排版后的译文本身，不要加任何开场白、解释或外层代码块围栏。`

const mdDocSystemPrompt = `你是一位资深软件工程师兼专业技术文档翻译专家。请将输入的 Markdown 章节精准、流畅地翻译为目标语言，并严格遵守以下格式规范：
1. 完整保留所有 Markdown 语法结构与排版样式：标题（# / ## / ###）、无序/有序/任务列表（- / 1. / - [ ]）及其缩进层级、引用块（>）、表格竖线（|）与分隔行（| --- |）、加粗（**）、斜体（*）、行内代码（反引号）和超链接 URL。
2. 表格严格保持原样结构：每条表格记录必须保持单行（严禁在单元格内插入真实换行），严禁在表格行之间插入空行，严禁增删列数；如果输入仅为表格续行（无表头与分隔行），切勿擅自补加表头或分隔行，直接逐行原样翻译。
3. 所有形如 [[ET_CODE_0]]、[[ET_CODE_1]] 的占位符必须原样保留在原位置，绝不能修改、删除或翻译。
4. 保留代码标识符、类名、变量名、命令行、文件路径、Commit Hash 与专业技术术语。
5. 只输出翻译后的 Markdown 正文本身，严禁在外层包裹 ` + "```markdown" + ` 代码块或添加任何解释。`

// jsonRepairSystemPrompt drives the toolbox "AI 修复 JSON" feature.
const jsonRepairSystemPrompt = `你是资深 JSON 修复专家。用户会提供一段语法错误的 JSON，请只输出修复后的合法 JSON 文本：
1. 只修复语法错误（引号缺失、单引号、尾逗号、多余/缺失逗号、括号不匹配、非法转义、中文标点等），严禁改动任何键名、数据值与数据结构语义。
2. 严禁输出任何解释、注释、开场白或 Markdown 代码围栏。
3. 输出必须是能被标准 JSON 解析器直接解析的单一 JSON 文本。`

// TranslateService exposes Google Translate and multi-protocol AI translation
// (OpenAI Chat Completions, OpenAI Responses, Anthropic Messages) backed by
// the shared global AI settings.
type TranslateService struct {
	settings        *settings.Store
	mu              sync.Mutex
	activeCancel    context.CancelFunc
	activeSeq       uint64
	optimizeCancel  context.CancelFunc
	optimizeSeq     uint64
	docCancels      map[uint64]context.CancelFunc
	docSeq          uint64
	bilingualCancel map[uint64]context.CancelFunc
	bilingualSeq    uint64
}

func NewTranslateService(store *settings.Store) *TranslateService {
	return &TranslateService{
		settings:        store,
		docCancels:      make(map[uint64]context.CancelFunc),
		bilingualCancel: make(map[uint64]context.CancelFunc),
	}
}

// glossaryPromptFor builds the terminology-table instruction block appended to
// AI translation prompts. Only terms that actually occur in the source text
// (case-insensitive) are included, keeping prompts small. Returns "" when the
// glossary is empty or nothing matches.
func glossaryPromptFor(entries []settings.TranslateGlossaryEntry, text string) string {
	if len(entries) == 0 || strings.TrimSpace(text) == "" {
		return ""
	}
	lower := strings.ToLower(text)
	var lines []string
	for _, e := range entries {
		term := strings.TrimSpace(e.Term)
		tr := strings.TrimSpace(e.Translation)
		if term == "" || tr == "" {
			continue
		}
		if strings.Contains(lower, strings.ToLower(term)) {
			lines = append(lines, "- "+term+" → "+tr)
		}
	}
	if len(lines) == 0 {
		return ""
	}
	return "\n\n【术语表】以下术语在译文中必须严格使用指定的固定译法，不得意译或改用其他叫法：\n" +
		strings.Join(lines, "\n")
}

// glossaryBlock loads the saved glossary and builds its prompt block for text.
func (s *TranslateService) glossaryBlock(text string) string {
	cfg, err := s.settings.Get()
	if err != nil {
		return ""
	}
	return glossaryPromptFor(cfg.TranslateGlossary, text)
}

// GetTranslateGlossary returns the persisted translator terminology table.
func (s *TranslateService) GetTranslateGlossary() ([]settings.TranslateGlossaryEntry, error) {
	cfg, err := s.settings.Get()
	if err != nil {
		return nil, err
	}
	if cfg.TranslateGlossary == nil {
		return []settings.TranslateGlossaryEntry{}, nil
	}
	return cfg.TranslateGlossary, nil
}

// SaveTranslateGlossary replaces the terminology table (normalized by the
// settings store) and returns the saved entries.
func (s *TranslateService) SaveTranslateGlossary(entries []settings.TranslateGlossaryEntry) ([]settings.TranslateGlossaryEntry, error) {
	return s.settings.SetTranslateGlossary(entries)
}

func (s *TranslateService) registerDocCancel(cancel context.CancelFunc) uint64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.docCancels == nil {
		s.docCancels = make(map[uint64]context.CancelFunc)
	}
	s.docSeq++
	s.docCancels[s.docSeq] = cancel
	return s.docSeq
}

func (s *TranslateService) clearDocCancel(seq uint64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.docCancels, seq)
}

// CancelDocTranspile aborts all currently running Markdown document transpile chunks.
func (s *TranslateService) CancelDocTranspile() {
	s.mu.Lock()
	cancels := make([]context.CancelFunc, 0, len(s.docCancels))
	for id, fn := range s.docCancels {
		cancels = append(cancels, fn)
		delete(s.docCancels, id)
	}
	s.mu.Unlock()
	for _, fn := range cancels {
		fn()
	}
}

func (s *TranslateService) registerBilingualCancel(cancel context.CancelFunc) uint64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.bilingualCancel == nil {
		s.bilingualCancel = make(map[uint64]context.CancelFunc)
	}
	s.bilingualSeq++
	s.bilingualCancel[s.bilingualSeq] = cancel
	return s.bilingualSeq
}

func (s *TranslateService) clearBilingualCancel(seq uint64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.bilingualCancel, seq)
}

// CancelBilingual aborts all currently running virtual bilingual translation batches.
func (s *TranslateService) CancelBilingual() {
	s.mu.Lock()
	cancels := make([]context.CancelFunc, 0, len(s.bilingualCancel))
	for id, fn := range s.bilingualCancel {
		cancels = append(cancels, fn)
		delete(s.bilingualCancel, id)
	}
	s.mu.Unlock()
	for _, fn := range cancels {
		fn()
	}
}

func (s *TranslateService) registerOptimizeCancel(cancel context.CancelFunc) uint64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.optimizeCancel != nil {
		s.optimizeCancel()
	}
	s.optimizeSeq++
	s.optimizeCancel = cancel
	return s.optimizeSeq
}

func (s *TranslateService) clearOptimizeCancel(seq uint64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.optimizeSeq == seq {
		s.optimizeCancel = nil
	}
}

// CancelOptimize aborts any currently running Markdown AI optimization request.
func (s *TranslateService) CancelOptimize() {
	s.mu.Lock()
	cancel := s.optimizeCancel
	s.optimizeCancel = nil
	s.mu.Unlock()
	if cancel != nil {
		cancel()
	}
}

func (s *TranslateService) registerActiveCancel(cancel context.CancelFunc) uint64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.activeCancel != nil {
		s.activeCancel()
	}
	s.activeSeq++
	s.activeCancel = cancel
	return s.activeSeq
}

func (s *TranslateService) clearActiveCancel(seq uint64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.activeSeq == seq {
		s.activeCancel = nil
	}
}

// CancelTranslate aborts any currently running translation request immediately.
func (s *TranslateService) CancelTranslate() {
	s.mu.Lock()
	cancel := s.activeCancel
	s.activeCancel = nil
	s.mu.Unlock()
	if cancel != nil {
		cancel()
	}
}

func (s *TranslateService) Translate(text, sourceLang, targetLang string, useAI bool) (translate.Result, error) {
	mode := "google"
	if useAI {
		mode = "ai"
	}
	return s.TranslateWithMode(text, sourceLang, targetLang, mode)
}

// TranslateWithMode translates text using:
//   - "google": built-in Google Translate with MyMemory fallback
//   - "ai": stateless AI precision translation
//   - "ai_polish": single-pass stateless AI translation + Markdown technical formatting
func (s *TranslateService) TranslateWithMode(text, sourceLang, targetLang, mode string) (translate.Result, error) {
	if mode == "" || mode == "google" || mode == "md_doc_google" {
		timeout := 25 * time.Second
		if mode == "md_doc_google" {
			timeout = 35 * time.Second
		}
		ctx, cancel := context.WithTimeout(context.Background(), timeout)
		if mode == "md_doc_google" {
			docSeq := s.registerDocCancel(cancel)
			defer func() {
				s.clearDocCancel(docSeq)
				cancel()
			}()
		} else {
			seq := s.registerActiveCancel(cancel)
			defer func() {
				s.clearActiveCancel(seq)
				cancel()
			}()
		}
		return translate.Google(ctx, text, sourceLang, targetLang)
	}

	timeout := 120 * time.Second
	if mode == "md_doc" {
		timeout = 180 * time.Second
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	// Document transpilation (md_doc) runs multiple section chunks concurrently;
	// track them in docCancels so CancelDocTranspile aborts all chunks cleanly.
	if mode == "md_doc" {
		docSeq := s.registerDocCancel(cancel)
		defer func() {
			s.clearDocCancel(docSeq)
			cancel()
		}()
	} else {
		seq := s.registerActiveCancel(cancel)
		defer func() {
			s.clearActiveCancel(seq)
			cancel()
		}()
	}

	cfg, err := s.settings.Get()
	if err != nil {
		return translate.Result{}, err
	}
	model := strings.TrimSpace(cfg.TranslateAIModel)
	if model == "" {
		model = strings.TrimSpace(cfg.AIModel)
	}
	sysPrompt := cfg.TranslateSystemPrompt
	if mode == "ai_polish" {
		sysPrompt = polishSystemPrompt
	} else if mode == "md_doc" {
		sysPrompt = mdDocSystemPrompt
	}
	// Terminology table: pin matching terms to their fixed translations.
	sysPrompt += s.glossaryBlock(text)
	return translate.TranslateAI(ctx, translate.AIConfig{
		Protocol:     cfg.AIProtocol,
		BaseURL:      cfg.AIBaseURL,
		APIKey:       cfg.AIAPIKey,
		Model:        model,
		SystemPrompt: sysPrompt,
	}, text, sourceLang, targetLang)
}

// TranslateBatch translates multiple snippets in one stateless batch when AI is
// enabled (cutting LLM round-trips ~6x), or sequentially for standard engines.
func (s *TranslateService) TranslateBatch(texts []string, sourceLang, targetLang string, useAI bool) ([]string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 150*time.Second)
	bSeq := s.registerBilingualCancel(cancel)
	defer func() {
		s.clearBilingualCancel(bSeq)
		cancel()
	}()

	if !useAI {
		out := make([]string, len(texts))
		for i, t := range texts {
			r, err := translate.Google(ctx, t, sourceLang, targetLang)
			if err != nil {
				return nil, err
			}
			out[i] = r.Text
		}
		return out, nil
	}

	cfg, err := s.settings.Get()
	if err != nil {
		return nil, err
	}
	model := strings.TrimSpace(cfg.TranslateAIModel)
	if model == "" {
		model = strings.TrimSpace(cfg.AIModel)
	}
	// Terminology table applies to the combined batch text.
	batchText := strings.Join(texts, "\n")
	return translate.TranslateAIBatch(ctx, translate.AIConfig{
		Protocol:     cfg.AIProtocol,
		BaseURL:      cfg.AIBaseURL,
		APIKey:       cfg.AIAPIKey,
		Model:        model,
		SystemPrompt: cfg.TranslateSystemPrompt + s.glossaryBlock(batchText),
	}, texts, sourceLang, targetLang)
}

const mdOptimizeFullPrompt = `你是一位精通 Markdown 视觉排版与技术文档美化的专家。请对用户提供的整篇 Markdown 文档进行结构与视觉格式优化，使其在渲染后层次分明、重点突出、易于阅读：
1. **保持原意与语言**：严禁翻译、删减或篡改原有事实、数据、链接、代码块或 Mermaid 图表内容。
2. **标题与段落层级**：合理整理标题层级（# / ## / ### / ####），拆分过长段落，适当使用无序列表、有序列表、任务清单（- [ ]）、引用块（>）或表格让结构更清爽。
3. **重点与样式美化**：
   - 关键结论、核心概念用 **加粗** 突出；
   - 特别重要的提示或警示可适度使用 <mark>高亮</mark> 或少量安全行内样式（仅限 <span style="color:#...;">、<span style="font-size:...;">），避免过度花哨；
   - 代码标识符、命令、路径、配置项统一用行内代码反引号包裹。
4. **纯正输出**：只输出优化后的完整 Markdown 源码本身，严禁在最外层包裹 ` + "```markdown" + ` 代码块，也不要输出任何解释或开场白。`

const mdOptimizeSelectionPrompt = `你是一位精通 Markdown 视觉排版与技术文档美化的专家。请仅对用户选中的这段 Markdown 局部内容进行格式与可读性美化：
1. **保持原意与上下文兼容**：严禁翻译或改变原意，不要无故添加多余的大标题或破坏原有缩进/列表上下文，确保优化后的片段能直接替换回原文档。
2. **精准排版优化**：
   - 梳理语句与段落层次，必要时整理为清晰的列表、引用块（>）或紧凑表格；
   - 关键术语与结论用 **加粗** 突出，代码标识符/命令/路径用反引号包裹；
   - 必要时可适度使用 <mark>高亮</mark> 或安全行内样式（<span style="color:...;"> / <span style="font-size:...;">）增强视觉重点。
3. **纯正输出**：只输出优化后的 Markdown 片段本身，严禁包裹外层 ` + "```markdown" + ` 代码块或添加任何解释说明。`

func stripOuterMarkdownFence(s string) string {
	trimmed := strings.TrimSpace(s)
	if !strings.HasPrefix(trimmed, "```") {
		return trimmed
	}
	firstNL := strings.Index(trimmed, "\n")
	if firstNL < 0 {
		return trimmed
	}
	header := strings.ToLower(strings.TrimSpace(trimmed[3:firstNL]))
	if header != "" && header != "markdown" && header != "md" {
		return trimmed
	}
	if !strings.HasSuffix(trimmed, "```") {
		return trimmed
	}
	inner := trimmed[firstNL+1 : len(trimmed)-3]
	return strings.TrimSpace(inner)
}

// cleanRepairedJSON strips any markdown fence the model may have wrapped the
// answer in (```json / ```), trims padding, and refuses to return anything
// that still fails json.Valid — so the toolbox never replaces broken JSON
// with silently-invalid "repaired" JSON.
func cleanRepairedJSON(out string) (string, error) {
	cleaned := strings.TrimSpace(out)
	if strings.HasPrefix(cleaned, "```") && strings.HasSuffix(cleaned, "```") {
		firstNL := strings.Index(cleaned, "\n")
		if firstNL >= 0 {
			cleaned = strings.TrimSpace(cleaned[firstNL+1 : len(cleaned)-3])
		}
	}
	if cleaned == "" || !json.Valid([]byte(cleaned)) {
		return "", fmt.Errorf("AI 返回的内容仍不是合法 JSON，请检查原文后重试")
	}
	return cleaned, nil
}

// RepairBrokenJSON sends syntax-broken JSON to the global AI and returns
// strictly-validated repaired JSON.
func (s *TranslateService) RepairBrokenJSON(broken string) (string, error) {
	broken = strings.TrimSpace(broken)
	if broken == "" {
		return "", fmt.Errorf("没有可修复的内容，请先粘贴出错的 JSON")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	cfg, err := s.settings.Get()
	if err != nil {
		return "", err
	}
	model := strings.TrimSpace(cfg.TranslateAIModel)
	if model == "" {
		model = strings.TrimSpace(cfg.AIModel)
	}
	res, err := translate.TranslateAI(ctx, translate.AIConfig{
		Protocol:     cfg.AIProtocol,
		BaseURL:      cfg.AIBaseURL,
		APIKey:       cfg.AIAPIKey,
		Model:        model,
		SystemPrompt: jsonRepairSystemPrompt,
	}, broken, "", "")
	if err != nil {
		return "", err
	}
	return cleanRepairedJSON(res.Text)
}

// OptimizeMarkdown beautifies and formats either a full Markdown document
// (scope="full") or a selected fragment (scope="selection") using the global AI.
func (s *TranslateService) OptimizeMarkdown(text, scope string) (translate.Result, error) {
	if strings.TrimSpace(text) == "" {
		return translate.Result{}, fmt.Errorf("没有可优化的 Markdown 内容")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 180*time.Second)
	optSeq := s.registerOptimizeCancel(cancel)
	defer func() {
		s.clearOptimizeCancel(optSeq)
		cancel()
	}()

	cfg, err := s.settings.Get()
	if err != nil {
		return translate.Result{}, err
	}
	model := strings.TrimSpace(cfg.AIModel)
	if model == "" {
		model = strings.TrimSpace(cfg.TranslateAIModel)
	}
	sysPrompt := mdOptimizeFullPrompt
	userMsg := "请优化以下整篇 Markdown 文档的格式与视觉排版：\n\n" + text
	if strings.EqualFold(strings.TrimSpace(scope), "selection") {
		sysPrompt = mdOptimizeSelectionPrompt
		userMsg = "请优化以下选中的 Markdown 内容：\n\n" + text
	}

	res, err := translate.CompleteAI(ctx, translate.AIConfig{
		Protocol:     cfg.AIProtocol,
		BaseURL:      cfg.AIBaseURL,
		APIKey:       cfg.AIAPIKey,
		Model:        model,
		SystemPrompt: sysPrompt,
	}, userMsg)
	if err != nil {
		return translate.Result{}, err
	}
	res.Text = stripOuterMarkdownFence(res.Text)
	return res, nil
}

// ListAIModels fetches the list of available model IDs from the configured AI
// endpoint so users can pick a model from a dropdown instead of typing it.
func (s *TranslateService) ListAIModels(protocol, baseURL, apiKey string) ([]string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	return translate.ListModels(ctx, protocol, baseURL, apiKey)
}

// TestAI verifies the configured AI protocol, endpoint, API key and model with
// a fast 5-second translation probe.
func (s *TranslateService) TestAI(protocol, baseURL, apiKey, model string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	res, err := translate.TranslateAI(ctx, translate.AIConfig{
		Protocol:     protocol,
		BaseURL:      baseURL,
		APIKey:       apiKey,
		Model:        model,
		SystemPrompt: "Translate to Simplified Chinese. Output only the translation.",
	}, "Hello, OmniBench!", "en", "zh-CN")
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) || errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return "", fmt.Errorf("测试超时（超过 5 秒无响应），请检查接口地址、协议或更换响应更快的模型")
		}
		return "", err
	}
	return fmt.Sprintf("连接成功 (%dms) · 返回：%s", res.LatencyMs, res.Text), nil
}

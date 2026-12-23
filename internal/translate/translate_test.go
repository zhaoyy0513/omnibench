package translate

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestResolveEndpoints(t *testing.T) {
	cases := []struct {
		proto string
		base  string
		want  string
	}{
		{"openai", "https://open.bigmodel.cn/api/coding/paas/v4", "https://open.bigmodel.cn/api/coding/paas/v4/chat/completions"},
		{"responses", "https://open.bigmodel.cn/api/v1", "https://open.bigmodel.cn/api/v1/responses"},
		{"anthropic", "https://open.bigmodel.cn/api/anthropic", "https://open.bigmodel.cn/api/anthropic/v1/messages"},
		{"anthropic", "https://api.anthropic.com/v1", "https://api.anthropic.com/v1/messages"},
	}
	for _, tc := range cases {
		if got := resolveAIEndpoint(tc.proto, tc.base); got != tc.want {
			t.Fatalf("resolveAIEndpoint(%q, %q) = %q, want %q", tc.proto, tc.base, got, tc.want)
		}
	}
}

func TestTranslateAIThreeProtocolsAndListModels(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": []map[string]string{
					{"id": "zhipu/glm-5.4"},
					{"id": "auto/glm-5.4"},
				},
			})
		case "/v1/chat/completions":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"choices": []map[string]any{
					{"message": map[string]string{"content": "你好，OmniBench（OpenAI）"}},
				},
			})
		case "/v1/responses":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"output": []map[string]any{
					{"type": "message", "content": []map[string]string{{"type": "output_text", "text": "你好，OmniBench（Responses）"}}},
				},
			})
		case "/anthropic/v1/messages":
			if r.Header.Get("anthropic-version") == "" || r.Header.Get("x-api-key") == "" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"content": []map[string]string{{"type": "text", "text": "你好，OmniBench（Anthropic）"}},
			})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	models, err := ListModels(context.Background(), "openai", srv.URL+"/v1", "magpie")
	if err != nil {
		t.Fatalf("ListModels failed: %v", err)
	}
	if len(models) != 2 || models[0] != "auto/glm-5.4" || models[1] != "zhipu/glm-5.4" {
		t.Fatalf("unexpected models: %v", models)
	}

	r1, err := TranslateAI(context.Background(), AIConfig{Protocol: "openai", BaseURL: srv.URL + "/v1", APIKey: "k", Model: "auto/glm-5.4"}, "hi", "en", "zh-CN")
	if err != nil || r1.Text != "你好，OmniBench（OpenAI）" {
		t.Fatalf("openai failed: res=%+v err=%v", r1, err)
	}

	r2, err := TranslateAI(context.Background(), AIConfig{Protocol: "responses", BaseURL: srv.URL + "/v1", APIKey: "k", Model: "glm-5"}, "hi", "en", "zh-CN")
	if err != nil || r2.Text != "你好，OmniBench（Responses）" {
		t.Fatalf("responses failed: res=%+v err=%v", r2, err)
	}

	r3, err := TranslateAI(context.Background(), AIConfig{Protocol: "anthropic", BaseURL: srv.URL + "/anthropic", APIKey: "k", Model: "glm-5"}, "hi", "en", "zh-CN")
	if err != nil || r3.Text != "你好，OmniBench（Anthropic）" {
		t.Fatalf("anthropic failed: res=%+v err=%v", r3, err)
	}
}

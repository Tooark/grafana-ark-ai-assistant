package providers_test

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/tooark/arkaiassistant/pkg/llm"
	"github.com/tooark/arkaiassistant/pkg/netguard"
	"github.com/tooark/arkaiassistant/pkg/providers"
)

const secret = "sk-test-SECRET-123"

// conversation exercita texto do usuário, uma chamada de ferramenta e o seu
// resultado.
var conversation = []llm.Message{
	{Role: llm.RoleUser, Content: "Which dashboards can I see?"},
	{Role: llm.RoleAssistant, Content: "Let me check.", ToolCalls: []llm.ToolCall{
		{ID: "call_1", Name: "list_dashboards", Arguments: json.RawMessage(`{"query":"node"}`),
			ProviderMeta: json.RawMessage(`{"id":"fc-1","thoughtSignature":"sig-abc"}`)},
	}},
	{Role: llm.RoleTool, ToolCallID: "call_1", ToolName: "list_dashboards", Content: `[{"title":"Node"}]`},
}

var toolSpecs = []llm.ToolSpec{{
	Name: "list_dashboards", Description: "List dashboards",
	Parameters: json.RawMessage(`{"type":"object","properties":{"query":{"type":"string"}}}`),
}}

type captured struct {
	method, path string
	header       http.Header
	body         map[string]any
}

func server(t *testing.T, status int, reply string) (*httptest.Server, *captured) {
	t.Helper()
	c := &captured{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c.method, c.path, c.header = r.Method, r.URL.Path, r.Header.Clone()
		if data, _ := io.ReadAll(r.Body); len(data) > 0 {
			if err := json.Unmarshal(data, &c.body); err != nil {
				t.Errorf("request body is not JSON: %v", err)
			}
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, _ = io.WriteString(w, reply)
	}))
	t.Cleanup(srv.Close)
	return srv, c
}

func newProvider(t *testing.T, kind llm.Kind, baseURL string) llm.Provider {
	t.Helper()
	key := secret
	if kind == llm.KindOllama {
		key = ""
	}
	client, err := netguard.NewHTTPClient(5 * time.Second)
	if err != nil {
		t.Fatal(err)
	}
	p, err := providers.New(llm.Config{Kind: kind, BaseURL: baseURL, APIKey: key, HTTPClient: client})
	if err != nil {
		t.Fatal(err)
	}
	return p
}

func generate(t *testing.T, p llm.Provider) llm.ChatResult {
	t.Helper()
	res, err := p.Generate(context.Background(), llm.ChatRequest{
		Model: "test-model", System: "be helpful", Messages: conversation, Tools: toolSpecs, MaxOutputTokens: 100,
	})
	if err != nil {
		t.Fatalf("Generate: %v", err)
	}
	return res
}

func asList(t *testing.T, v any) []any {
	t.Helper()
	l, ok := v.([]any)
	if !ok {
		t.Fatalf("expected list, got %T (%v)", v, v)
	}
	return l
}

func asMap(t *testing.T, v any) map[string]any {
	t.Helper()
	m, ok := v.(map[string]any)
	if !ok {
		t.Fatalf("expected object, got %T (%v)", v, v)
	}
	return m
}

func TestAnthropic(t *testing.T) {
	srv, c := server(t, 200, `{"content":[{"type":"text","text":"Checking"},{"type":"tool_use","id":"tu_1","name":"get_dashboard","input":{"uid":"abc"}}],
		"stop_reason":"tool_use","usage":{"input_tokens":10,"output_tokens":5}}`)
	res := generate(t, newProvider(t, llm.KindAnthropic, srv.URL))

	if c.path != "/v1/messages" || c.header.Get("x-api-key") != secret || c.header.Get("anthropic-version") == "" {
		t.Fatalf("bad request: %s %v", c.path, c.header)
	}
	if c.body["system"] != "be helpful" || c.body["max_tokens"] != float64(100) {
		t.Errorf("system/max_tokens not sent: %v", c.body)
	}
	msgs := asList(t, c.body["messages"])
	if len(msgs) != 3 {
		t.Fatalf("want 3 alternating messages, got %d", len(msgs))
	}
	last := asMap(t, msgs[2])
	block := asMap(t, asList(t, last["content"])[0])
	if last["role"] != "user" || block["type"] != "tool_result" || block["tool_use_id"] != "call_1" {
		t.Errorf("tool result not mapped: %v", last)
	}
	tool := asMap(t, asList(t, c.body["tools"])[0])
	if tool["input_schema"] == nil {
		t.Errorf("tool schema missing: %v", tool)
	}
	if res.Message.Content != "Checking" || len(res.Message.ToolCalls) != 1 || res.Message.ToolCalls[0].ID != "tu_1" ||
		string(res.Message.ToolCalls[0].Arguments) != `{"uid":"abc"}` {
		t.Errorf("bad result: %+v", res.Message)
	}
	if res.Usage.InputTokens != 10 || res.Usage.OutputTokens != 5 {
		t.Errorf("usage: %+v", res.Usage)
	}
}

func TestOpenAI(t *testing.T) {
	srv, c := server(t, 200, `{"choices":[{"message":{"content":null,"tool_calls":[{"id":"c9","type":"function","function":{"name":"get_dashboard","arguments":"{\"uid\":\"x\"}"}},{"id":"c10","type":"custom","custom":{"name":"x","input":"y"}}]},"finish_reason":"tool_calls"}],
		"usage":{"prompt_tokens":7,"completion_tokens":3}}`)
	res := generate(t, newProvider(t, llm.KindOpenAI, srv.URL))

	if c.path != "/chat/completions" || c.header.Get("Authorization") != "Bearer "+secret {
		t.Fatalf("bad request: %s", c.path)
	}
	if c.body["max_completion_tokens"] != float64(100) || c.body["max_tokens"] != nil {
		t.Errorf("OpenAI must use max_completion_tokens: %v", c.body)
	}
	msgs := asList(t, c.body["messages"])
	if asMap(t, msgs[0])["role"] != "system" || len(msgs) != 4 {
		t.Fatalf("messages: %v", msgs)
	}
	asst := asMap(t, msgs[2])
	fn := asMap(t, asMap(t, asList(t, asst["tool_calls"])[0])["function"])
	if fn["arguments"] != `{"query":"node"}` {
		t.Errorf("arguments must be a JSON string: %v", fn)
	}
	if tm := asMap(t, msgs[3]); tm["role"] != "tool" || tm["tool_call_id"] != "call_1" {
		t.Errorf("tool message: %v", tm)
	}
	if len(res.Message.ToolCalls) != 1 || res.Message.ToolCalls[0].Name != "get_dashboard" || string(res.Message.ToolCalls[0].Arguments) != `{"uid":"x"}` {
		t.Errorf("bad result: %+v", res.Message)
	}
}

func TestOpenRouterUsesMaxCompletionTokens(t *testing.T) {
	srv, c := server(t, 200, `{"choices":[{"message":{"content":"hi"},"finish_reason":"stop"}]}`)
	res := generate(t, newProvider(t, llm.KindOpenRouter, srv.URL))
	if c.body["max_completion_tokens"] != float64(100) || c.body["max_tokens"] != nil {
		t.Errorf("OpenRouter must use max_completion_tokens: %v", c.body)
	}
	if res.Message.Content != "hi" {
		t.Errorf("content: %q", res.Message.Content)
	}
}

func TestGemini(t *testing.T) {
	srv, c := server(t, 200, `{"candidates":[{"content":{"role":"model","parts":[
		{"text":"thinking","thought":true},
		{"functionCall":{"name":"get_dashboard","args":{"uid":"z"}},"thoughtSignature":"sig-new"}]},"finishReason":"STOP"}],
		"usageMetadata":{"promptTokenCount":4,"candidatesTokenCount":2}}`)
	res := generate(t, newProvider(t, llm.KindGemini, srv.URL))

	if c.path != "/models/test-model:generateContent" || c.header.Get("x-goog-api-key") != secret {
		t.Fatalf("bad request: %s", c.path)
	}
	contents := asList(t, c.body["contents"])
	model := asMap(t, contents[1])
	part := asMap(t, asList(t, model["parts"])[1])
	if model["role"] != "model" || part["thoughtSignature"] != "sig-abc" || asMap(t, part["functionCall"])["id"] != "fc-1" {
		t.Errorf("thought signature / call id must round-trip: %v", model)
	}
	resp := asMap(t, asMap(t, asList(t, asMap(t, contents[2])["parts"])[0])["functionResponse"])
	if resp["id"] != "fc-1" || resp["name"] != "list_dashboards" {
		t.Errorf("function response: %v", resp)
	}
	if res.Message.Content != "" {
		t.Errorf("thought text must be dropped, got %q", res.Message.Content)
	}
	tc := res.Message.ToolCalls[0]
	if tc.Name != "get_dashboard" || !strings.Contains(string(tc.ProviderMeta), "sig-new") {
		t.Errorf("tool call: %+v", tc)
	}
}

func TestOllama(t *testing.T) {
	srv, c := server(t, 200, `{"message":{"role":"assistant","content":"","tool_calls":[{"function":{"name":"list_dashboards","arguments":{"query":"x"}}}]},
		"done_reason":"stop","prompt_eval_count":3,"eval_count":2}`)
	res := generate(t, newProvider(t, llm.KindOllama, srv.URL))
	if c.path != "/api/chat" || c.body["stream"] != false {
		t.Fatalf("bad request: %s %v", c.path, c.body)
	}
	if c.header.Get("Authorization") != "" {
		t.Errorf("no auth header expected without key")
	}
	msgs := asList(t, c.body["messages"])
	if tm := asMap(t, msgs[3]); tm["role"] != "tool" || tm["tool_name"] != "list_dashboards" {
		t.Errorf("tool message: %v", tm)
	}
	if len(res.Message.ToolCalls) != 1 || res.Message.ToolCalls[0].ID == "" {
		t.Errorf("tool call needs a generated id: %+v", res.Message)
	}
}

// answers é um transporte que dá sempre a mesma resposta, sem usar a rede.
type answers string

func (a answers) RoundTrip(r *http.Request) (*http.Response, error) {
	return &http.Response{StatusCode: http.StatusOK, Header: http.Header{"Content-Type": {"application/json"}},
		Body: io.NopCloser(strings.NewReader(string(a))), Request: r}, nil
}

// Um servidor Ollama repassa modelos ao serviço de nuvem dele. Só fica no
// servidor o que ele diz que roda ali.
func TestWhereAnOllamaModelRuns(t *testing.T) {
	const local = `{"details":{"family":"qwen2"},"capabilities":["tools"]}`
	for name, c := range map[string]struct {
		status       int
		model, reply string
		local, asked bool
	}{
		"local":                   {200, "qwen2.5:7b", local, true, true},
		"local, no tag":           {200, "my-cloud", local, true, true},
		"local, in a registry":    {200, "registry:5000/x/cloud-notes", local, true, true},
		"copy of a cloud model":   {200, "mine:latest", `{"remote_host":"https://ollama.com:443","remote_model":"gpt-oss:120b"}`, false, true},
		"only the remote model":   {200, "mine:latest", `{"remote_model":"gpt-oss:120b"}`, false, true},
		"only the remote host":    {200, "mine:latest", `{"remote_host":"https://ollama.com:443"}`, false, true},
		"cloud tag":               {200, "gpt-oss:cloud", local, false, false},
		"cloud tag, another case": {200, "gpt-oss:120B-Cloud ", local, false, false},
		"not found":               {404, "qwen2.5:7b", `{"error":"model not found"}`, false, true},
		"not JSON":                {200, "qwen2.5:7b", "<html>", false, true},
	} {
		srv, got := server(t, c.status, c.reply)
		if answer := llm.RunsLocally(context.Background(), newProvider(t, llm.KindOllama, srv.URL), c.model); answer != c.local {
			t.Errorf("%s: %v", name, answer)
		}
		if asked := got.path == "/api/show" && got.body["model"] == c.model; asked != c.asked {
			t.Errorf("%s: asked %q %v", name, got.path, got.body)
		}
	}
	// O próprio serviço de nuvem fala a mesma API e não se diz remoto.
	client := &http.Client{Transport: answers(local)}
	for address, runs := range map[string]bool{
		"https://ollama.com": false, "https://OLLAMA.com.": false, "https://api.ollama.com:443": false,
		"https://ollama.com.example.org": true, "https://my-ollama.com": true,
	} {
		p, err := providers.New(llm.Config{Kind: llm.KindOllama, BaseURL: address, HTTPClient: client})
		if err != nil {
			t.Fatal(err)
		}
		if llm.RunsLocally(context.Background(), p, "gpt-oss:120b") != runs {
			t.Errorf("%s: want %v", address, runs)
		}
	}
	if llm.RunsLocally(context.Background(), newProvider(t, llm.KindOpenAI, ""), "gpt") {
		t.Error("OpenAI does not run locally")
	}
}

func TestListModels(t *testing.T) {
	cases := []struct {
		kind  llm.Kind
		reply string
		want  string
	}{
		{llm.KindAnthropic, `{"data":[{"id":"claude-x","display_name":"Claude X"}]}`, "claude-x"},
		{llm.KindOpenAI, `{"data":[{"id":"gpt-x"}]}`, "gpt-x"},
		{llm.KindGemini, `{"models":[{"name":"models/gemini-x","supportedGenerationMethods":["generateContent"]},{"name":"models/embed","supportedGenerationMethods":["embedContent"]}]}`, "gemini-x"},
		{llm.KindOllama, `{"models":[{"name":"llama3:latest","model":"llama3:latest"}]}`, "llama3:latest"},
	}
	for _, tc := range cases {
		t.Run(string(tc.kind), func(t *testing.T) {
			srv, _ := server(t, 200, tc.reply)
			models, err := newProvider(t, tc.kind, srv.URL).ListModels(context.Background())
			if err != nil || len(models) != 1 || models[0].ID != tc.want {
				t.Fatalf("models=%v err=%v", models, err)
			}
		})
	}
}

func TestErrorsNeverLeakKey(t *testing.T) {
	srv, _ := server(t, 401, `{"error":{"message":"invalid key `+secret+`"}}`)
	_, err := newProvider(t, llm.KindOpenAI, srv.URL).ListModels(context.Background())
	if err == nil {
		t.Fatal("expected error")
	}
	if strings.Contains(err.Error(), secret) || !strings.Contains(err.Error(), "401") {
		t.Fatalf("error must be redacted and keep status: %v", err)
	}
}

func TestRedirectsAreRefused(t *testing.T) {
	target, c := server(t, 200, `{"models":[]}`)
	redirect := httptest.NewServer(http.RedirectHandler(target.URL+"/api/tags", http.StatusFound))
	t.Cleanup(redirect.Close)
	_, err := newProvider(t, llm.KindOllama, redirect.URL).ListModels(context.Background())
	if err == nil || c.path != "" {
		t.Fatalf("redirect must not be followed (err=%v, target hit=%q)", err, c.path)
	}
}

func TestMissingKeyRejected(t *testing.T) {
	_, err := providers.New(llm.Config{Kind: llm.KindAnthropic, HTTPClient: http.DefaultClient})
	if err == nil {
		t.Fatal("expected error for missing API key")
	}
}

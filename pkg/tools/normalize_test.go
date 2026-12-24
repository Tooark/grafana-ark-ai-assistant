package tools

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/tooark/arkaiassistant/pkg/llm"
)

// As entradas vêm de chamadas que o qwen2.5:7b fez de verdade.
func TestNormalize(t *testing.T) {
	allowed := map[string]bool{}
	for _, n := range Names() {
		allowed[n] = true
	}
	for _, c := range []struct{ name, in, want string }{
		{ListDashboards, `{"query":"API","limit":{"type":"integer","value":20}}`, `{"limit":20,"query":"API"}`},
		{QueryPrometheus, `{"datasourceUid":"p","expr":"up","from":"1h","to":"now"}`, `{"datasourceUid":"p","expr":"up","from":"now-1h","to":"now"}`},
		{QueryPrometheus, `{"datasourceUid":"p","expr":"up","from":"-24h"}`, `{"datasourceUid":"p","expr":"up","from":"now-24h"}`},
		{GetPanelData, `{"dashboardUid":"d","panelId":4,"from":"now - 1h","to":null}`, `{"dashboardUid":"d","from":"now-1h","panelId":4}`},
		{GetPanelData, `{"dashboardUid":"d","panelId":"4","variables":{"host":"a"}}`, `{"dashboardUid":"d","panelId":"4","variables":{"host":"a"}}`},
	} {
		got := Normalize(llm.ToolCall{Name: c.name, Arguments: json.RawMessage(c.in)})
		if string(got.Arguments) != c.want {
			t.Errorf("%s: got %s, want %s", c.in, got.Arguments, c.want)
		}
		if err := Validate(got, allowed); err != nil {
			t.Errorf("%s: %v", got.Arguments, err)
		}
	}
	// Corrigir o formato não pode afrouxar as regras.
	for _, in := range []string{`{"datasourceUid":"../x","expr":"up"}`, `{"datasourceUid":"p","expr":"up","from":"yesterday"}`, `{"datasourceUid":"p","expr":"up","evil":1}`} {
		if Validate(Normalize(llm.ToolCall{Name: QueryPrometheus, Arguments: json.RawMessage(in)}), allowed) == nil {
			t.Errorf("%s must stay invalid", in)
		}
	}
}

func TestWrittenCalls(t *testing.T) {
	allowed := map[string]bool{ListDashboards: true, GetPanelData: true}
	for text, want := range map[string]int{
		"Vamos ver.\n```json\n{\"name\": \"get_panel_data\", \"arguments\": {\"dashboardUid\": \"a\", \"panelId\": 5}}\n```\ne\n```json\n{\"name\": \"get_panel_data\", \"arguments\": {\"dashboardUid\": \"a\", \"panelId\": 6}}\n```": 2,
		"Vou chamar `get_panel_data`:\n```json\n{\n  \"dashboardUid\": \"a\",\n  \"panelId\": 7\n}\n```":                                                                                                                                1,
		"{\"dashboardUid\": \"a\", \"panelId\": 7}":                                        0, // nenhuma ferramenta citada
		"{\"name\":\"query_loki\",\"arguments\":{\"datasourceUid\":\"l\",\"expr\":\"x\"}}": 0, // não oferecida
		"{\"name\":\"get_panel_data\",\"arguments\":{\"panelId\":7}}":                      0, // inválida
		"A métrica {job=\"x\"} está em 5%.":                                                0,
	} {
		if got := WrittenCalls(text, allowed); len(got) != want {
			t.Errorf("%q: got %d calls, want %d: %+v", text, len(got), want, got)
		}
	}
}

// Uma sequência longa de chaves não fechadas não pode ser decodificada de novo
// a partir de cada uma delas.
func TestWrittenCallsIsBounded(t *testing.T) {
	text := strings.Repeat(`{"a":`, 60000)
	start := time.Now()
	if got := WrittenCalls(text, map[string]bool{GetPanelData: true}); len(got) != 0 {
		t.Errorf("want no calls, got %d", len(got))
	}
	if spent := time.Since(start); spent > 2*time.Second {
		t.Errorf("the scan took %s", spent)
	}
}

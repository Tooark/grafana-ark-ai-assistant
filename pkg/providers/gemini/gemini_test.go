package gemini

import (
	"encoding/json"
	"testing"

	"github.com/tooark/arkaiassistant/pkg/llm"
)

func TestCallsThatGeminiDidNotMakeAreMarked(t *testing.T) {
	signature := func(calls ...llm.ToolCall) string {
		return convertMessages([]llm.Message{{Role: llm.RoleAssistant, ToolCalls: calls}})[0].Parts[0].ThoughtSignature
	}
	if got := signature(llm.ToolCall{ID: "1", Name: "x"}); got != noSignature {
		t.Errorf("injected call has signature %q", got)
	}
	if got := signature(llm.ToolCall{ID: "1", Name: "x", ProviderMeta: json.RawMessage(`{"thoughtSignature":"abc"}`)}); got != "abc" {
		t.Errorf("Gemini's own signature changed to %q", got)
	}
	// Modelos sem assinaturas não enviam nenhuma, e não podem receber nenhuma de volta.
	if got := signature(llm.ToolCall{ID: "1", Name: "x", ProviderMeta: json.RawMessage(`{"id":"7"}`)}); got != "" {
		t.Errorf("unexpected signature %q", got)
	}
}

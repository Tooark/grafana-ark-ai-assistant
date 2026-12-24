package chat

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/tooark/arkaiassistant/pkg/llm"
	"github.com/tooark/arkaiassistant/pkg/tools"
)

func bigTurn(id string, size int) []llm.Message {
	turn := toolTurn(id)
	turn[len(turn)-1].Content = strings.Repeat("x", size)
	return turn
}

func TestFitContextKeepsTheQuestion(t *testing.T) {
	var msgs []llm.Message
	msgs = append(msgs, user("old question"))
	msgs = append(msgs, bigTurn("a", 9000)...)
	msgs = append(msgs, llm.Message{Role: llm.RoleAssistant, Content: "old answer"})
	msgs = append(msgs, user("current question"))
	msgs = append(msgs, bigTurn("b", 9000)...)
	msgs = append(msgs, bigTurn("c", 9000)...)

	for _, max := range []int{100000, 8000, 5000, 3000, 1000, 10} {
		out := fitContext(msgs, max)
		if _, err := Sanitize(out); err != nil {
			t.Fatalf("max %d: history became invalid: %v", max, err)
		}
		found := false
		for _, m := range out {
			found = found || m.Content == "current question"
		}
		if !found {
			t.Errorf("max %d: the current question was dropped", max)
		}
		if max >= 1000 && totalTokens(out) > max {
			t.Errorf("max %d: still %d tokens", max, totalTokens(out))
		}
	}
	// O resultado mais novo é o último a perder conteúdo.
	out := fitContext(msgs, 5000)
	if got := len(out[len(out)-1].Content); got != 9000 {
		t.Errorf("newest result was cut to %d bytes while older ones could go", got)
	}
	if len(msgs[2].Content) != 9000 {
		t.Error("the caller's history was modified")
	}
}

func TestRunFitsFixedContext(t *testing.T) {
	f := &fakeProvider{reply: llm.ChatResult{Message: llm.Message{Role: llm.RoleAssistant, Content: "ok"}}}
	msgs := append([]llm.Message{user("hi")}, bigTurn("a", 15000)...)
	in := Input{Model: "m", Messages: msgs, Tools: tools.All(), MaxToolRounds: 5, MaxOutputTokens: 4096, ContextTokens: 8192}
	if _, err := Run(context.Background(), f, in); err != nil {
		t.Fatal(err)
	}
	used := estimateTokens(len(f.got.System)) + totalTokens(f.got.Messages) + f.got.MaxOutputTokens
	for _, spec := range f.got.Tools {
		used += estimateTokens(len(spec.Description) + len(spec.Parameters))
	}
	if f.got.ContextTokens != 8192 || f.got.MaxOutputTokens != 2048 || used > 8192 {
		t.Errorf("context=%d output=%d used=%d", f.got.ContextTokens, f.got.MaxOutputTokens, used)
	}
	in.ContextTokens = 0
	if _, err := Run(context.Background(), f, in); err != nil {
		t.Fatal(err)
	}
	if f.got.MaxOutputTokens != 4096 || len(f.got.Messages[2].Content) != 15000 {
		t.Error("providers that manage their own context must get the history unchanged")
	}
}

func TestSystemPromptOnlyNamesOfferedTools(t *testing.T) {
	p := SystemPrompt(PromptInput{Now: time.Unix(0, 0), Offered: lookup(tools.ListDashboards, tools.GetDashboard), DataWithheld: true})
	for _, name := range []string{tools.GetPanelData, tools.ListMetrics, tools.QueryPrometheus, tools.ListAlertRules} {
		if strings.Contains(p, name) {
			t.Errorf("prompt mentions %s, which is not offered", name)
		}
	}
	if !strings.Contains(p, "has not allowed metric") {
		t.Error("the model must know why it cannot read values")
	}
	if strings.Contains(SystemPrompt(PromptInput{Offered: tools.All()}), "has not allowed metric") {
		t.Error("data policy mentioned although nothing was withheld")
	}
}

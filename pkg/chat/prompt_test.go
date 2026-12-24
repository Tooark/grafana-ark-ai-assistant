package chat

import (
	"context"
	"strings"
	"testing"

	"github.com/tooark/arkaiassistant/pkg/llm"
	"github.com/tooark/arkaiassistant/pkg/tools"
)

func TestPromptStartsFromTheScreen(t *testing.T) {
	prompt := func(screen *Screen, names ...string) string {
		return SystemPrompt(PromptInput{Offered: lookup(names...), Screen: screen})
	}
	all := tools.Names()
	if got := prompt(&Screen{DashboardUID: "d1"}, all...); !strings.Contains(got, "1. The user is looking at the dashboard with uid d1") {
		t.Errorf("the open dashboard must be the first step:\n%s", got)
	}
	if got := prompt(&Screen{DashboardUID: "d1", PanelID: 7}, all...); !strings.Contains(got, "1. The user is looking at panel id 7 of dashboard uid d1") {
		t.Errorf("the open panel must be the first step:\n%s", got)
	}
	// Sem uma ferramenta para lê-la, a tela seria só uma distração.
	for _, got := range []string{prompt(nil, all...), prompt(&Screen{DashboardUID: "d1"}, tools.ListDatasources), prompt(&Screen{DashboardUID: "d1"})} {
		if strings.Contains(got, "is looking at") {
			t.Errorf("unexpected screen in the prompt:\n%s", got)
		}
	}
}

func TestPromptIsReadOnlyWithoutTheDashboardTool(t *testing.T) {
	var reading []string
	for _, name := range tools.Names() {
		if name != tools.CreateDashboard && name != tools.AddToDashboard && name != tools.EditPanel {
			reading = append(reading, name)
		}
	}
	prompt := func(more ...string) string {
		return SystemPrompt(PromptInput{Offered: lookup(append(append([]string{}, reading...), more...)...)})
	}
	off := prompt()
	if !strings.Contains(off, "You have read-only access") || strings.Contains(off, "Create button") || strings.Contains(off, "button under") ||
		strings.Contains(off, tools.CreateDashboard) || strings.Contains(off, tools.AddToDashboard) || strings.Contains(off, tools.EditPanel) {
		t.Errorf("the prompt mentions a tool that is off:\n%s", off)
	}
	on := prompt(tools.CreateDashboard)
	if strings.Contains(on, "read-only access") || !strings.Contains(on, "only the user creates it") ||
		strings.Contains(on, tools.AddToDashboard) || strings.Contains(on, tools.EditPanel) || strings.Contains(on, "applies") {
		t.Errorf("the prompt must explain who creates the dashboard, and nothing about changes:\n%s", on)
	}
	changes := prompt(tools.AddToDashboard, tools.EditPanel)
	if strings.Contains(changes, "read-only access") || strings.Contains(changes, tools.CreateDashboard) || strings.Contains(changes, "a new dashboard,") ||
		!strings.Contains(changes, "You can prepare new panels for an existing dashboard, a change to one panel, but only the user creates or applies it") ||
		!strings.Contains(changes, "call add_to_dashboard once") || !strings.Contains(changes, "call edit_panel with only what changes") {
		t.Errorf("the prompt must explain who applies a change:\n%s", changes)
	}
	if one := prompt(tools.EditPanel); strings.Contains(one, tools.AddToDashboard) || !strings.Contains(one, "You can prepare a change to one panel, but") {
		t.Errorf("the prompt mentions a tool that is off:\n%s", one)
	}
}

func TestInstructionsOfTheAdministrator(t *testing.T) {
	p := &scripted{replies: []llm.Message{{Content: "The UPS should stay above 40%. See [the runbook](/d/ups/ups)."}}}
	out, err := Run(context.Background(), p, Input{Model: "m", Messages: []llm.Message{user("what about the UPS?")}, Tools: tools.All(), MaxToolRounds: 3,
		Instructions: "The UPS must stay above 40%: /d/ups/ups"})
	if err != nil || len(p.got) != 1 || len(out.UnverifiedValues) != 0 {
		t.Errorf("what the administrator wrote is not invented: %+v %v", out, err)
	}
	system := p.got[0].System
	if notes, rules := strings.Index(system, "The UPS must stay"), strings.Index(system, "\nRules:"); notes < 0 || notes > rules {
		t.Errorf("the rules must come after the instructions:\n%s", system)
	}
	if strings.Contains(SystemPrompt(PromptInput{}), "administrator") {
		t.Error("no instructions, no mention of them")
	}
}

func TestLinkToTheOpenDashboardIsNotInvented(t *testing.T) {
	answer := "See [Servers](/d/d1/servers)."
	if unseenClaim(answer, nil, &Screen{DashboardUID: "d1"}) != "" || unseenClaim(answer, nil, nil) == "" {
		t.Error("only a link to the open dashboard is known without a search")
	}
}

func TestOpenPanelIsReadBeforeAskingTheModel(t *testing.T) {
	f := &fakeProvider{reply: llm.ChatResult{Message: llm.Message{Role: llm.RoleAssistant, Content: "done"}}}
	run := func(msgs []llm.Message, names ...string) Output {
		t.Helper()
		out, err := Run(context.Background(), f, Input{
			Model: "m", Messages: msgs, Tools: lookup(names...), MaxToolRounds: 3, Screen: &Screen{DashboardUID: "d1", PanelID: 7},
		})
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	question := []llm.Message{user("is this ok?")}
	out := run(question, tools.ListDashboards, tools.GetPanelData)
	if len(out.ToolCalls) != 1 || !out.ToolCalls[0].Allowed || string(out.ToolCalls[0].Arguments) != `{"dashboardUid":"d1","panelId":7}` || f.got.Model != "" {
		t.Fatalf("the open panel must be read without asking the model: %+v", out)
	}
	answered := append(question, out.Message, llm.Message{Role: llm.RoleTool, ToolCallID: out.ToolCalls[0].ID, Content: "{}"})
	if out = run(answered, tools.GetPanelData); len(out.ToolCalls) != 0 || out.Message.Content != "done" {
		t.Errorf("the model must answer after the panel was read: %+v", out)
	}
	// Quem decide é a política do administrador, não a tela.
	if out = run(question, tools.ListDashboards); len(out.ToolCalls) != 0 {
		t.Errorf("a panel was read although the tool is not offered: %+v", out)
	}
}

package chat

import (
	"context"
	"slices"
	"testing"

	"github.com/tooark/arkaiassistant/pkg/llm"
	"github.com/tooark/arkaiassistant/pkg/tools"
)

func TestChangeToolsAreOfferedOnRequest(t *testing.T) {
	for question, want := range map[string][2]bool{ // criar, alterar
		"Adicione um painel de memória ao dashboard Homelab":     {true, true},
		"Inclua o gráfico de disco no dashboard de vendas":       {true, true},
		"Add a panel with the error rate to this dashboard":      {true, true},
		"Agrega un panel de CPU al tablero":                      {true, true},
		"Mude o título do painel de CPU para Processador":        {false, true},
		"Troque a unidade deste gráfico para bytes":              {false, true},
		"Altere a consulta para somar por instância":             {false, true},
		"Change this panel to a gauge":                           {false, true},
		"Rename the panel to Latency":                            {false, true},
		"Set the thresholds to 80 and 90":                        {false, true},
		"Cambia el título del panel":                             {false, true},
		"Quanto de CPU o pve2 está usando agora?":                {false, false},
		"What does this panel show?":                             {false, false},
		"Quais dashboards existem sobre vendas?":                 {false, false},
		"Por que o alerta de disco está disparando desde ontem?": {false, false},
	} {
		p := &scripted{replies: []llm.Message{{Content: "ok"}}}
		out, err := Run(context.Background(), p, Input{Model: "m", Messages: []llm.Message{user(question)}, Tools: tools.All(), MaxToolRounds: 3})
		if err != nil {
			t.Fatal(err)
		}
		got := [2]bool{slices.Contains(out.ToolsOffered, tools.CreateDashboard), slices.Contains(out.ToolsOffered, tools.AddToDashboard)}
		if got != want || got[1] != slices.Contains(out.ToolsOffered, tools.EditPanel) {
			t.Errorf("%q: offered creating=%v changing=%v", question, got[0], got[1])
		}
	}
}

func TestDashboardToolIsOfferedOnRequest(t *testing.T) {
	for question, want := range map[string]bool{
		"Crie um dashboard com os painéis de CPU e de memória do homelab.":                                      true,
		"Monte um painel novo com a memória livre":                                                              true,
		"Monte um dashboard novo com a memória livre e a carga do servidor Linux, com consultas ao Prometheus.": true,
		"quero um dash de vendas":                     true,
		"Faça um gráfico da carga":                    true,
		"Can you build a dashboard for the API?":      true,
		"I need a new panel with the error rate":      true,
		"Créame un tablero con la memoria":            true,
		"Haz un panel de CPU":                         true,
		"Quanto de CPU o pve2 está usando agora?":     false,
		"Qual é a temperatura da sala do datacenter?": false,
		"Tem algum disco quase cheio?":                false,
		"What does this panel show?":                  false,
		"Quais dashboards existem sobre vendas?":      false,
	} {
		p := &scripted{replies: []llm.Message{{Content: "ok"}}}
		out, err := Run(context.Background(), p, Input{Model: "m", Messages: []llm.Message{user(question)}, Tools: tools.All(), MaxToolRounds: 3})
		if err != nil {
			t.Fatal(err)
		}
		if got := slices.Contains(out.ToolsOffered, tools.CreateDashboard); got != want {
			t.Errorf("%q: offered=%v", question, got)
		}
	}
	// Permanece nas continuações.
	if !asksForChange([]llm.Message{user("troque o título do painel de CPU"), {Role: llm.RoleAssistant, Content: "ok"}, user("e a unidade para bytes")}) ||
		!asksForChange([]llm.Message{user("e agora?"), {Role: llm.RoleTool, ToolName: tools.EditPanel, Content: "prepared"}}) {
		t.Error("a follow-up lost the tools that change a dashboard")
	}
	if !asksForDashboard([]llm.Message{user("crie um dashboard de CPU"), {Role: llm.RoleAssistant, Content: "ok"}, user("e a memória?")}) {
		t.Error("a follow-up lost the tool")
	}
}

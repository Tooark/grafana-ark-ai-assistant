package chat

import (
	"context"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/tooark/arkaiassistant/pkg/llm"
	"github.com/tooark/arkaiassistant/pkg/tools"
)

func TestUngroundedValues(t *testing.T) {
	history := []llm.Message{
		user("Is anything above 85%?"),
		{Role: llm.RoleTool, Content: `{"last":"57.83%","max":1302,"size":8589934592,"sales":612,"revenue":113200,"p95":1500,"ratio":0.42,"lastTime":"2026-12-16T19:24:31Z","url":"/d/x/node-77"}`},
		{Role: llm.RoleAssistant, Content: "It was 33% yesterday."},
	}
	cases := []struct {
		answer string
		want   []string
	}{
		{"CPU is at 57.8%.", nil},
		{"A CPU está em 57,83%.", nil},
		{"About 58% of the CPU.", nil},
		{"Nothing is above 85%.", nil},          // o número do próprio usuário
		{"It holds 8 GiB of data.", nil},        // convertido de bytes
		{"Receita de R$ 113.200 hoje.", nil},    // milhares em pt-BR
		{"Revenue: $113,200.", nil},             // milhares em en
		{"p95 is 1.5 s, 42% of the limit", nil}, // convertido
		{"0% errors", nil},
		{"There are 3 dashboards, updated in 2026.", nil}, // não são medições
		{"See panel 12 for details.", nil},
		{"pve2 is using 15% CPU.", []string{"15%"}},
		{"Memory: **45 %** used, 33% before", []string{"45 %", "33%"}}, // a própria afirmação anterior não é evidência
		{"Latency is 731 ms", []string{"731 ms"}},
		{"Disk is 77% full, 24% free", []string{"77%", "24%"}}, // números de uma URL e de um timestamp
	}
	for _, c := range cases {
		if got := ungroundedValues(context.Background(), c.answer, history); !reflect.DeepEqual(got, c.want) {
			t.Errorf("%q: got %q, want %q", c.answer, got, c.want)
		}
	}
}

// A resposta e os dados de um alarme falso real: todos os valores calculados
// estavam certos, e o usuário foi avisado para não confiar neles.
func TestArithmeticIsChecked(t *testing.T) {
	history := []llm.Message{
		user("Qual região vendeu mais e qual canal tem mais pedidos?"),
		{Role: llm.RoleTool, Content: `{"panel":"Vendas por região (R$ mil)","tables":[{"columns":["regiao","vendas"],"rows":[["Sudeste",612],["Sul",248],["Nordeste",197],["Centro-Oeste",121],["Norte",64]],"rowCount":5}]}` + "\n\nNEXT STEP: answer"},
		{Role: llm.RoleTool, Content: `{"panel":"Pedidos por canal","tables":[{"columns":["canal","pedidos"],"rows":[["Site",5400],["App",3900],["Marketplace",1700],["Telefone",300]],"rowCount":4}]}`},
		{Role: llm.RoleTool, Content: `{"tables":[{"columns":["endpoint","rps","p95_ms","error_pct"],"rows":[["/api/checkout",42,780,2.4],["/api/search",310,410,0.3]],"rowCount":2}]}`},
		{Role: llm.RoleTool, Content: `{"rows":[["a",1,333,7],["b",2`}, // truncado
		{Role: llm.RoleTool, Content: `{"series":[{"name":"pve1","last":"20.0%"},{"name":"pve2","last":"60.0%"}]}`},
	}
	for answer, want := range map[string][]string{
		"O total foi de R$ 1.242 mil; o Sudeste teve 49% e o Site, 48% dos pedidos.": nil,
		"O Sudeste vendeu 612, ou R$ 364 mil a mais que o Sul (248).":                nil,
		"Sudeste (612) vendeu 147% a mais que o Sul (248).":                          nil,
		"A média por região foi de R$ 248,4 mil.":                                    nil,
		"O /api/checkout tem p95 de 780 ms, com 2,4% de erros.":                      nil,
		"Foram 333 ms.":                                    nil,
		"O total foi de R$ 1.542 mil.":                     {"R$ 1.542 mil"},
		"O Sudeste teve 55% das vendas.":                   {"55%"},
		"Sudeste (612) vendeu 80% a mais que o Sul (248).": {"80%"},
		"O pve2 tem 75% do uso.":                           {"75%"}, // uma participação de porcentagens
	} {
		if got := ungroundedValues(context.Background(), answer, history); !reflect.DeepEqual(got, want) {
			t.Errorf("%q: got %q, want %q", answer, got, want)
		}
	}
}

func TestProblemWith(t *testing.T) {
	search := []llm.Message{
		user("Which endpoint is slowest?"),
		{Role: llm.RoleTool, ToolName: tools.ListDashboards, Content: `[{"uid":"web","url":"/d/web/slo","panels":[{"id":7}]}]`},
	}
	read := append(search[:2:2], llm.Message{Role: llm.RoleTool, ToolName: tools.GetPanelData, Content: `{"rows":[]}`})
	cases := []struct {
		name, answer string
		history      []llm.Message
		want         string
	}{
		{"points at an unread panel", "See [slowest](/d/web/slo?viewPanel=7).", search, "instead of reading it"},
		{"panel was read", "It is checkout, see [slowest](/d/web/slo?viewPanel=7).", read, ""},
		{"lists dashboards", "You have [SLO](/d/web/slo).", search, ""},
		{"invented link", "See [x](/d/room-temperature/x).", search, "does not exist"},
		{"never searched", "Nenhuma das dashboards encontradas mostra isso.", search[:1], "did not search"},
		{"never searched, in other words", "Não consegui encontrar nenhum painel sobre isso.", search[:1], "did not search"},
		{"searched and found nothing", "Não consegui encontrar nenhum painel sobre isso.", search, ""},
		{"greeting", "Hi! I can help you with your dashboards and panels.", []llm.Message{user("hi")}, ""},
	}
	for _, c := range cases {
		got := problemWith(c.answer, nil, c.history, tools.All(), nil)
		if (c.want == "") != (got == "") || !strings.Contains(got, c.want) {
			t.Errorf("%s: got %q, want %q", c.name, got, c.want)
		}
	}
}

// scripted responde a cada chamada com a próxima resposta e registra as
// requisições.
type scripted struct {
	replies []llm.Message
	got     []llm.ChatRequest
}

func (s *scripted) ListModels(context.Context) ([]llm.Model, error) { return nil, nil }
func (s *scripted) Generate(_ context.Context, r llm.ChatRequest) (llm.ChatResult, error) {
	reply := s.replies[len(s.got)]
	s.got = append(s.got, r)
	reply.Role = llm.RoleAssistant
	return llm.ChatResult{Message: reply, Usage: llm.Usage{InputTokens: 10, OutputTokens: 1}}, nil
}

func TestRunRetriesInventedValues(t *testing.T) {
	history := append([]llm.Message{user("CPU?")}, toolTurn("a")...)
	in := Input{Model: "m", Messages: history, Tools: tools.All(), MaxToolRounds: 5}
	invented := llm.Message{Content: "CPU is at 15%."}
	readIt := llm.Message{ToolCalls: []llm.ToolCall{{ID: "x", Name: tools.GetPanelData, Arguments: []byte(`{"dashboardUid":"d","panelId":1}`)}}}

	// O modelo se corrige lendo o valor.
	p := &scripted{replies: []llm.Message{invented, readIt}}
	out, err := Run(context.Background(), p, in)
	if err != nil {
		t.Fatal(err)
	}
	if len(p.got) != 2 || len(out.ToolCalls) != 1 || len(out.UnverifiedValues) != 0 || out.Usage.InputTokens != 20 {
		t.Errorf("expected one retry that calls the tool: %+v", out)
	}
	last := p.got[1].Messages[len(p.got[1].Messages)-1]
	if last.Role != llm.RoleUser || !strings.Contains(last.Content, "15%") || !strings.Contains(last.Content, "has not seen") {
		t.Errorf("the retry must name the invented value: %+v", last)
	}

	// Ele insiste: o usuário recebe um aviso, e não há loop infinito.
	p = &scripted{replies: []llm.Message{invented, invented, invented}}
	if out, err = Run(context.Background(), p, in); err != nil {
		t.Fatal(err)
	}
	if len(p.got) != 3 || !reflect.DeepEqual(out.UnverifiedValues, []string{"15%"}) {
		t.Errorf("expected a flagged answer after two retries: %+v", out)
	}

	// Sem ferramentas não há nova tentativa: perguntas gerais podem citar fatos
	// conhecidos.
	p = &scripted{replies: []llm.Message{invented}}
	in.Tools = nil
	if out, err = Run(context.Background(), p, in); err != nil || len(p.got) != 1 || out.UnverifiedValues != nil {
		t.Errorf("chat without tools must not be checked: %+v %v", out, err)
	}
}

func TestDetectLanguage(t *testing.T) {
	for text, want := range map[string]string{
		"Qual região vendeu mais e qual canal tem mais pedidos?": "Portuguese",
		"Quanto de CPU o pve2 está usando agora?":                "Portuguese",
		"¿Cuál región vendió más y qué canal tiene más pedidos?": "Spanish",
		"Which region sold the most?":                            "English",
		"Welche Server sind ausgefallen?":                        "German",
		"Quels serveurs sont en panne ?":                         "French",
		"pve1?":                                                  "",
	} {
		if got := detectLanguage(text); got != want {
			t.Errorf("%q: %q, want %q", text, got, want)
		}
	}
	msgs := []llm.Message{user("Quanto de CPU o pve2 está usando?"), {Role: llm.RoleAssistant, Content: "the"}, user("pve1?")}
	if got := conversationLanguage(msgs); got != "Portuguese" {
		t.Errorf("follow-up: %q", got)
	}
}

func TestAnnouncesStep(t *testing.T) {
	for text, want := range map[string]bool{
		"Sudeste vendeu mais.\n\nAgora, vamos verificar os dados de pedidos por canal.": true,
		"Vou consultar o painel de CPU:":                                                true,
		"Let me check the CPU panel.":                                                   true,
		"Voy a consultar el panel de CPU.":                                              true,
		"Isto nos dará as métricas. Vamos fazer essa consulta agora.":                   true,
		"O canal com mais pedidos é o Site, com 5400 pedidos.":                          false,
		"Vamos verificar? O disco está em 92%.":                                         false,
		"Quer que eu consulte os logs? Posso dizer onde, se vou verificar ok?":          false,
		"CPU is at 40%. The latest check was fine.":                                     false,
	} {
		if got := announcesStep(text); got != want {
			t.Errorf("%q: %v", text, got)
		}
	}
}

func TestRunRetriesAnnouncedStep(t *testing.T) {
	p := &scripted{replies: []llm.Message{
		{Content: "Let me check the panel."},
		{ToolCalls: []llm.ToolCall{{ID: "x", Name: tools.ListDashboards, Arguments: []byte(`{}`)}}},
	}}
	out, err := Run(context.Background(), p, Input{Model: "m", Messages: []llm.Message{user("CPU?")}, Tools: tools.All(), MaxToolRounds: 5})
	if err != nil || len(out.ToolCalls) != 1 || !out.ToolCalls[0].Allowed {
		t.Errorf("expected the announced step to be taken: %+v %v", out, err)
	}
}

func TestRunUsesWrittenCalls(t *testing.T) {
	p := &scripted{replies: []llm.Message{{Content: "Vamos ver.\n{\"name\":\"get_panel_data\",\"arguments\":{\"dashboardUid\":\"d\",\"panelId\":5,\"from\":\"1h\"}}"}}}
	out, err := Run(context.Background(), p, Input{Model: "m", Messages: []llm.Message{user("CPU?")}, Tools: tools.All(), MaxToolRounds: 5})
	if err != nil || len(p.got) != 1 || len(out.ToolCalls) != 1 || !out.ToolCalls[0].Allowed || out.Message.Content != "" {
		t.Fatalf("expected the written call to run: %+v %v", out, err)
	}
	if got := string(out.ToolCalls[0].Arguments); !strings.Contains(got, "now-1h") || out.ToolCalls[0].ID == "" {
		t.Errorf("expected normalized arguments and an id: %s", got)
	}
}

func TestCleanLinks(t *testing.T) {
	history := []llm.Message{user("see https://real.example/d/b/y"), {Role: llm.RoleTool, Content: `{"url":"/d/a/x"}`}}
	answer := "CPU is 5%.\n[A](https://grafana-url.com/d/a/x?viewPanel=2) [B](https://real.example/d/b/y) [Docs](https://grafana.com/docs/)\n\n![chart](https://evil.example/?d=5)"
	want := "CPU is 5%.\n[A](/d/a/x?viewPanel=2) [B](https://real.example/d/b/y) [Docs](https://grafana.com/docs/)"
	if got := cleanLinks(answer, history); got != want {
		t.Errorf("got %q", got)
	}
}

func TestDriftToEnglish(t *testing.T) {
	mixed := "A memória está em 65%.\n\nThis information comes from the panel and you can see the details in the link."
	for _, c := range []struct {
		answer, language string
		want             bool
	}{
		{mixed, "Portuguese", true},
		{mixed, "English", false},
		{mixed, "", false},
		{"A memória está em 65% no painel Node Exporter Full, do servidor pve2, e o valor máximo foi de 70%.", "Portuguese", false},
		{"Painel: [Memory of the server](/d/a/x)", "Portuguese", false},
	} {
		if got := driftsToEnglish(c.answer, c.language); got != c.want {
			t.Errorf("%q (%s): %v", c.answer, c.language, got)
		}
	}
}

func TestCountsAreNotMoney(t *testing.T) {
	result := func(s string) llm.Message { return llm.Message{Role: llm.RoleTool, Content: s} }
	orders := result(`{"panel":"Pedidos por hora","series":[{"name":"pedidos","max":160,"min":40}]}`)
	sales := result(`{"panel":"Vendas por região (R$ mil)","tables":[{"columns":["região","vendas"],"rows":[["Sudeste",612],["Sul",248]]}]}`)
	for _, c := range []struct {
		answer  string
		history []llm.Message
		want    int
	}{
		{"O melhor pedido foi de R$ 160.", []llm.Message{sales, orders}, 1},
		{"O Sudeste vendeu R$ 612 mil, de um total de R$ 860 mil.", []llm.Message{sales, orders}, 0},
		{"O custo é R$ 160.", []llm.Message{orders, user("meu limite é 160 reais")}, 0},
	} {
		if got := ungroundedValues(context.Background(), c.answer, c.history); len(got) != c.want {
			t.Errorf("%q: %v", c.answer, got)
		}
	}
}

func TestClaimsCreation(t *testing.T) {
	prepared := []llm.Message{user("crie um dashboard"), {Role: llm.RoleTool, ToolName: tools.CreateDashboard, Content: `{"status":"NOT CREATED YET"}`}}
	for answer, want := range map[string]bool{
		"Criei o dashboard Homelab com 3 painéis.":                           true,
		"O dashboard foi criado com sucesso!":                                true,
		"I have created the dashboard for you.":                              true,
		"He creado el dashboard.":                                            true,
		"Preparei o dashboard Homelab. Use o botão Criar abaixo.":            false,
		"O dashboard ainda não foi criado: use o botão.":                     false,
		"The dashboard has not been created yet.":                            false,
		"O dashboard mostra CPU e memória e será criado quando você clicar.": false,
		"O alerta foi criado ontem.":                                         false,
		"Assim que o dashboard foi criado, abra-o pela pasta.":               false,
	} {
		if got := claimsCreation(answer, prepared); got != want {
			t.Errorf("%q: %v", answer, got)
		}
	}
	created := append(prepared, llm.Message{Role: llm.RoleTool, ToolName: tools.CreateDashboard, Content: createdByUser + " The dashboard now exists"})
	if claimsCreation("O dashboard foi criado.", created) {
		t.Error("the user did create it")
	}
}

func TestClaimsChange(t *testing.T) {
	prepared := []llm.Message{user("troque o título do painel"), {Role: llm.RoleTool, ToolName: tools.EditPanel, Content: `{"status":"NOT CHANGED YET"}`}}
	for answer, want := range map[string]bool{
		"Alterei o título do painel para Processador.":                             true,
		"O painel foi atualizado com sucesso!":                                     true,
		"Os painéis foram adicionados ao dashboard.":                               true,
		"I've added the panel to the dashboard.":                                   true,
		"The panel has been updated.":                                              true,
		"He cambiado el título del panel.":                                         true,
		"Preparei a mudança do título. Use o botão Aplicar mudança abaixo.":        false,
		"O painel ainda não foi alterado: use o botão abaixo.":                     false,
		"The panel has not been changed yet.":                                      false,
		"O título será alterado quando você clicar no botão.":                      false,
		"Assim que o painel foi atualizado pelo botão, recarregue o dashboard.":    false,
		"O alerta foi atualizado ontem.":                                           false,
		"O painel mostra a CPU do servidor, e a mudança troca a unidade para MiB.": false,
	} {
		if got := claimsChange(answer, prepared); got != want {
			t.Errorf("%q: %v", answer, got)
		}
	}
	applied := append(prepared, llm.Message{Role: llm.RoleTool, ToolName: tools.EditPanel, Content: appliedByUser + " The dashboard was changed"})
	if claimsChange("O painel foi atualizado.", applied) {
		t.Error("the user did apply it")
	}
	// Sem uma alteração preparada, a resposta trata de outra coisa.
	if claimsChange("O painel foi atualizado ontem pelo João.", []llm.Message{user("quem mexeu no painel?")}) {
		t.Error("no change was prepared in this conversation")
	}
}

func TestNamedPanelIsReadInsteadOfInvented(t *testing.T) {
	found := []llm.Message{user("is a disk full?"), {Role: llm.RoleTool, ToolName: tools.ListDashboards, Content: `{"dashboards":[
		{"uid":"web","title":"Web","panels":[{"id":1,"title":"Disk"},{"id":9,"title":"Disk used by mount point"}]},
		{"uid":"lab","title":"Lab","panels":[{"id":4,"title":"Disk used by mount point"}]}]}
NEXT STEP: read it`}}
	answer := llm.ChatResult{Message: llm.Message{Role: llm.RoleAssistant, Content: "I opened [disk used by mount point](/d/lab/lab): /var is at 85%."}}
	p := &scripted{}
	out, invented := review(context.Background(), p, llm.ChatRequest{}, answer, found, tools.All(), nil)
	if len(p.got) != 0 || len(invented) != 0 || len(out.Message.ToolCalls) != 1 || string(out.Message.ToolCalls[0].Arguments) != `{"dashboardUid":"lab","panelId":4}` {
		t.Errorf("the panel must be read without asking again: %+v %v", out.Message, invented)
	}
	// Um título com variável é escrito com o valor dela.
	host := []llm.Message{user("cpu?"), {Role: llm.RoleTool, ToolName: tools.GetDashboard, Content: `{"uid":"lab","panels":[{"id":2,"title":"CPU (%) - $host"}]}`}}
	said := llm.ChatResult{Message: llm.Message{Role: llm.RoleAssistant, Content: "The panel CPU (%) - pve2 shows 48.2%."}}
	if out, _ = review(context.Background(), &scripted{}, llm.ChatRequest{}, said, host, tools.All(), nil); len(out.Message.ToolCalls) != 1 {
		t.Errorf("the panel with a variable in its title must be read: %+v", out.Message)
	}
	// Não onde o administrador mantém os valores longe do modelo.
	p = &scripted{replies: []llm.Message{{Content: "I cannot tell."}}}
	if out, _ = review(context.Background(), p, llm.ChatRequest{}, answer, found, lookup(tools.ListDashboards), nil); len(out.Message.ToolCalls) != 0 {
		t.Errorf("read although the tool is not offered: %+v", out.Message)
	}
}

func TestSecondChanceOnlyWhenNothingWasRead(t *testing.T) {
	text := func(s string) llm.Message { return llm.Message{Role: llm.RoleAssistant, Content: s} }
	run := func(history []llm.Message, replies ...llm.Message) (llm.ChatResult, []string) {
		t.Helper()
		p := &scripted{replies: replies}
		out, invented := review(context.Background(), p, llm.ChatRequest{}, llm.ChatResult{Message: text("It is at 95%.")}, history,
			lookup(tools.ListDashboards, tools.GetPanelData), nil)
		if len(p.got) != len(replies) {
			t.Errorf("%d requests, want %d", len(p.got), len(replies))
		}
		return out, invented
	}
	searched := []llm.Message{user("is a disk full?"), {Role: llm.RoleTool, ToolName: tools.ListDashboards, Content: `{"dashboards":[]}`}}
	call := llm.Message{ToolCalls: []llm.ToolCall{{ID: "1", Name: tools.GetPanelData, Arguments: []byte(`{"dashboardUid":"d","panelId":4}`)}}}
	if out, invented := run(searched, text("It is at 88%."), call); len(out.Message.ToolCalls) != 1 || len(invented) != 0 {
		t.Errorf("the second chance must be used: %+v %v", out.Message, invented)
	}
	// Nunca continua para sempre, e o aviso permanece.
	if _, invented := run(searched, text("It is at 88%."), text("It is at 87%.")); len(invented) != 1 {
		t.Errorf("unverified: %v", invented)
	}
	read := append(searched, llm.Message{Role: llm.RoleTool, ToolName: tools.GetPanelData, Content: `{"tables":[]}`})
	run(read, text("It is at 88%."))
}

// Um usuário escolhe o histórico e pode pedir ao modelo qualquer resposta: a
// verificação precisa continuar barata, por mais valores que dividam uma
// linha.
func TestUngroundedValuesIsBounded(t *testing.T) {
	var result, answer strings.Builder
	result.WriteString(`{"values":[`)
	for i := 0; i < 19000; i++ {
		if i > 0 {
			result.WriteByte(',')
		}
		result.WriteString(strconv.Itoa(1000000 + i*7))
	}
	result.WriteString("]}")
	for i := 0; i < 1500; i++ {
		answer.WriteString(strconv.Itoa(11+i*3) + "." + strconv.Itoa(i%10) + "% ")
	}
	history := []llm.Message{user("list the usage"), {Role: llm.RoleTool, Content: result.String()}}

	start := time.Now()
	got := ungroundedValues(context.Background(), answer.String(), history)
	if spent := time.Since(start); spent > 3*time.Second {
		t.Errorf("the check took %s", spent)
	}
	if len(got) == 0 || len(got) > maxChecked {
		t.Errorf("want between 1 and %d unverified values, got %d", maxChecked, len(got))
	}

	cancelled, cancel := context.WithCancel(context.Background())
	cancel()
	if got := ungroundedValues(cancelled, answer.String(), history); len(got) != 0 {
		t.Errorf("a cancelled request still checked %d values", len(got))
	}
}

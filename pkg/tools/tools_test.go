package tools

import (
	"encoding/json"
	"testing"

	"github.com/tooark/arkaiassistant/pkg/llm"
)

func call(name, args string) llm.ToolCall {
	return llm.ToolCall{ID: "1", Name: name, Arguments: json.RawMessage(args)}
}

func TestSchemasAreValidJSON(t *testing.T) {
	for _, tool := range All() {
		var v map[string]any
		if err := json.Unmarshal(tool.Spec.Parameters, &v); err != nil || v["type"] != "object" {
			t.Errorf("%s: invalid schema: %v", tool.Spec.Name, err)
		}
	}
}

func TestValidate(t *testing.T) {
	all := map[string]bool{}
	for _, n := range Names() {
		all[n] = true
	}
	cases := []struct {
		call llm.ToolCall
		ok   bool
	}{
		{call(ListDashboards, `{}`), true},
		{call(ListDashboards, `{"query":"node","limit":10}`), true},
		{call(ListDashboards, `{"limit":500}`), false},
		{call(ListDashboards, `{"userId":1}`), false}, // campo desconhecido
		{call(GetDashboard, `{"uid":"abc-123"}`), true},
		{call(GetDashboard, `{"uid":"../../api/admin"}`), false},
		{call(GetDashboard, `{}`), false},
		{call(QueryPrometheus, `{"datasourceUid":"prom","expr":"up","from":"now-6h","to":"now"}`), true},
		{call(QueryPrometheus, `{"datasourceUid":"prom","expr":"up","from":"yesterday"}`), false},
		{call(QueryPrometheus, `{"datasourceUid":"prom","expr":""}`), false},
		{call(QueryLoki, `{"datasourceUid":"loki","expr":"{job=\"x\"}","limit":100}`), true},
		{call(QueryLoki, `{"datasourceUid":"loki","expr":"{job=\"x\"}","limit":1000}`), false},
		{call(ListAlertRules, `{"state":"firing"}`), true},
		{call(ListAlertRules, `{"state":"deleted"}`), false},
		{call(GetDashboard, `{"uid":"a","panelSearch":"cpu"}`), true},
		{call(GetPanelData, `{"dashboardUid":"a","panelId":3}`), true},
		{call(GetPanelData, `{"dashboardUid":"a","panelId":"3","variables":"host=a; $env=b"}`), true},
		{call(GetPanelData, `{"dashboardUid":"a","panelId":3,"variables":{"host":"a"}}`), true},
		{call(GetPanelData, `{"dashboardUid":"a"}`), false},
		{call(GetPanelData, `{"dashboardUid":"a","panelId":"x"}`), false},
		{call(GetPanelData, `{"dashboardUid":"a","panelId":3,"variables":"host"}`), false},
		{call(GetPanelData, `{"dashboardUid":"a","panelId":3,"variables":{"a b":"x"}}`), false},
		{call(GetPanelData, `{"dashboardUid":"a","panelId":3,"query":"drop table x"}`), false}, // não há como enviar uma consulta
		{call(GetPanelData, `{"dashboardUid":"a","panelId":3,"from":"last week"}`), false},
		{call(ListMetrics, `{"datasourceUid":"p","search":"memory"}`), true},
		{call(ListMetrics, `{}`), false},
		{call(CreateDashboard, `{"title":"T","panels":[{"dashboardUid":"a","panelId":"3"}]}`), true},
		{call(CreateDashboard, `{"title":"T","from":"now-7d","panels":[{"title":"Up","datasourceUid":"p","expr":"up","visualization":"stat","unit":"short"}]}`), true},
		{call(CreateDashboard, `{"title":"","panels":[{"dashboardUid":"a","panelId":3}]}`), false},
		{call(CreateDashboard, `{"title":"T","panels":[]}`), false},
		{call(CreateDashboard, `{"title":"T","panels":[{"title":"x"}]}`), false},
		{call(CreateDashboard, `{"title":"T","panels":[{"dashboardUid":"a"}]}`), false},
		{call(CreateDashboard, `{"title":"T","panels":[{"expr":"up"}]}`), false},
		// Um painel copiado mantém sua própria consulta, e nenhum painel aceita
		// SQL nem JSON bruto.
		{call(CreateDashboard, `{"title":"T","panels":[{"dashboardUid":"a","panelId":3,"expr":"select 1"}]}`), false},
		{call(CreateDashboard, `{"title":"T","panels":[{"datasourceUid":"p","rawSql":"select 1"}]}`), false},
		{call(CreateDashboard, `{"title":"T","panels":[{"datasourceUid":"p","expr":"up","targets":[]}]}`), false},
		{call(CreateDashboard, `{"title":"T","folderUid":"x","panels":[{"dashboardUid":"a","panelId":3}]}`), false},
		{call("delete_dashboard", `{"uid":"x"}`), false},
		{call(ListDashboards, `not json`), true}, // tratado como {}
	}
	for _, c := range cases {
		err := Validate(c.call, all)
		if (err == nil) != c.ok {
			t.Errorf("%s %s: ok=%v err=%v", c.call.Name, c.call.Arguments, c.ok, err)
		}
	}
}

func TestValidateChangesToDashboards(t *testing.T) {
	all := map[string]bool{AddToDashboard: true, EditPanel: true}
	for _, c := range []struct {
		call llm.ToolCall
		ok   bool
	}{
		{call(AddToDashboard, `{"dashboardUid":"d1","panels":[{"dashboardUid":"a","panelId":3}]}`), true},
		{call(AddToDashboard, `{"dashboardUid":"d1","panels":[{"title":"Up","datasourceUid":"p","expr":"up","visualization":"stat"}]}`), true},
		{call(AddToDashboard, `{"dashboardUid":"d1","panels":"[{\"dashboardUid\":\"a\",\"panelId\":3}]"}`), true}, // uma lista escrita como texto
		{call(AddToDashboard, `{"panels":[{"dashboardUid":"a","panelId":3}]}`), false},
		{call(AddToDashboard, `{"dashboardUid":"../x","panels":[{"dashboardUid":"a","panelId":3}]}`), false},
		{call(AddToDashboard, `{"dashboardUid":"d1","panels":[]}`), false},
		{call(AddToDashboard, `{"dashboardUid":"d1","panels":[{"expr":"up"}]}`), false},
		{call(AddToDashboard, `{"dashboardUid":"d1","title":"New","panels":[{"dashboardUid":"a","panelId":3}]}`), false}, // não é um dashboard novo
		{call(EditPanel, `{"dashboardUid":"d1","panelId":2,"title":"CPU"}`), true},
		{call(EditPanel, `{"dashboardUid":"d1","panelId":"2","unit":"percent","visualization":"stat"}`), true},
		{call(EditPanel, `{"dashboardUid":"d1","panelId":2,"expr":"sum(rate(x[5m]))"}`), true},
		{call(EditPanel, `{"dashboardUid":"d1","panelId":2,"thresholds":[{"value":80,"color":"orange"},{"value":"90","color":"red"}]}`), true},
		{call(EditPanel, `{"dashboardUid":"d1","panelId":2,"thresholds":"[{\"value\":80,\"color\":\"red\"}]"}`), true},
		{call(EditPanel, `{"dashboardUid":"d1","panelId":2}`), false},   // nada a alterar
		{call(EditPanel, `{"dashboardUid":"d1","title":"CPU"}`), false}, // qual painel?
		{call(EditPanel, `{"panelId":2,"title":"CPU"}`), false},         // qual dashboard?
		{call(EditPanel, `{"dashboardUid":"d1","panelId":2,"visualization":"piechart"}`), false},
		{call(EditPanel, `{"dashboardUid":"d1","panelId":2,"thresholds":[{"value":80,"color":"#f00"}]}`), false},
		{call(EditPanel, `{"dashboardUid":"d1","panelId":2,"thresholds":[{"color":"red"}]}`), false},
		// Nada além dos campos listados: nem JSON do painel, nem fonte de
		// dados, nem outra linguagem de consulta.
		{call(EditPanel, `{"dashboardUid":"d1","panelId":2,"rawSql":"select 1"}`), false},
		{call(EditPanel, `{"dashboardUid":"d1","panelId":2,"title":"x","targets":[{"rawSql":"select 1"}]}`), false},
		{call(EditPanel, `{"dashboardUid":"d1","panelId":2,"title":"x","datasourceUid":"other"}`), false},
		{call(EditPanel, `{"dashboardUid":"d1","panelId":2,"title":"x","options":{"a":1}}`), false},
	} {
		err := Validate(Normalize(c.call), all)
		if (err == nil) != c.ok {
			t.Errorf("%s %s: ok=%v err=%v", c.call.Name, c.call.Arguments, c.ok, err)
		}
	}
}

func TestValidateRespectsOfferedSet(t *testing.T) {
	err := Validate(call(QueryLoki, `{"datasourceUid":"l","expr":"x"}`), map[string]bool{ListDashboards: true})
	if err == nil {
		t.Fatal("tool not offered must be denied")
	}
}

func TestToolsThatReturnValuesAreMarked(t *testing.T) {
	metadata := map[string]bool{ListDashboards: true, GetDashboard: true, ListDatasources: true, CreateDashboard: true, AddToDashboard: true, EditPanel: true}
	prepares := map[string]bool{CreateDashboard: true, AddToDashboard: true, EditPanel: true}
	for _, tool := range All() {
		if tool.SharesData == metadata[tool.Spec.Name] {
			t.Errorf("%s: SharesData=%v", tool.Spec.Name, tool.SharesData)
		}
	}
	for _, name := range DefaultEnabled {
		if !metadata[name] || prepares[name] {
			t.Errorf("%s must not be enabled by default", name)
		}
	}
}

func TestUsefulWith(t *testing.T) {
	for _, c := range []struct {
		tool  string
		types []string
		want  bool
	}{
		{QueryPrometheus, []string{"loki"}, false},
		{QueryPrometheus, []string{"mysql", "prometheus"}, true},
		{ListMetrics, []string{"loki"}, true},
		{QueryLoki, nil, false},
		{GetPanelData, nil, true},
	} {
		tool, _ := Lookup(c.tool)
		if got := tool.UsefulWith(c.types); got != c.want {
			t.Errorf("%s with %v: %v", c.tool, c.types, got)
		}
	}
}

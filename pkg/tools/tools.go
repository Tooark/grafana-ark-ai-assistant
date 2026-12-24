// Package tools declara as ferramentas do Grafana oferecidas aos modelos. Todas
// apenas leem. create_dashboard, add_to_dashboard e edit_panel preparam um
// rascunho, e só o clique do usuário no botão desse rascunho o salva; nenhuma
// ferramenta altera ou exclui nada por conta própria.
//
// As ferramentas são EXECUTADAS NO NAVEGADOR com a sessão do Grafana do próprio
// usuário que fez a requisição (veja docs/03-security.md e
// docs/09-authorization-poc.md), de modo que o próprio Grafana impõe as
// permissões efetivas desse usuário. O backend apenas decide quais ferramentas
// um modelo pode ver e valida cada chamada que o modelo faz antes de mandar o
// navegador executá-la.
package tools

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/tooark/arkaiassistant/pkg/llm"
)

// Nomes das ferramentas disponíveis.
const (
	ListDashboards  = "list_dashboards"
	GetDashboard    = "get_dashboard"
	GetPanelData    = "get_panel_data"
	ListDatasources = "list_datasources"
	ListMetrics     = "list_metrics"
	QueryPrometheus = "query_prometheus"
	QueryLoki       = "query_loki"
	ListAlertRules  = "list_alert_rules"
	Investigate     = "investigate"
	CreateDashboard = "create_dashboard"
	AddToDashboard  = "add_to_dashboard"
	EditPanel       = "edit_panel"
)

// Tool é a definição de uma ferramenta.
type Tool struct {
	Spec llm.ToolSpec
	// SharesData marca as ferramentas que retornam dados de métricas, logs ou
	// alertas, em oposição a metadados. Enviar a saída delas a um provider de
	// nuvem exige o opt-in explícito do administrador.
	SharesData bool
	// DatasourceTypes limita a ferramenta a instâncias que têm um destes tipos
	// de fonte de dados. Vazio significa que ela é sempre útil.
	DatasourceTypes []string
	// MinRole é o menor papel na organização que recebe a ferramenta quando o
	// administrador não escolheu um. Vazio significa Viewer.
	MinRole  string
	validate func(raw json.RawMessage) error
}

// Tipos de plugin de fonte de dados que falam PromQL e LogQL.
var (
	prometheusTypes = []string{"prometheus", "grafana-amazonprometheus-datasource", "grafana-azureprometheus-datasource"}
	lokiTypes       = []string{"loki"}
)

// UsefulWith indica se a ferramenta consegue fazer algo com os tipos de fonte
// de dados informados. Oferecer query_prometheus onde não há Prometheus só
// distrai os modelos menores.
func (t Tool) UsefulWith(types []string) bool {
	if len(t.DatasourceTypes) == 0 {
		return true
	}
	for _, want := range t.DatasourceTypes {
		for _, have := range types {
			if have == want {
				return true
			}
		}
	}
	return false
}

// looseInt aceita 3 e "3": modelos menores costumam pôr números entre aspas.
type looseInt int

func (n *looseInt) UnmarshalJSON(b []byte) error {
	v, err := strconv.Atoi(strings.Trim(string(b), "\""))
	if err != nil {
		return fmt.Errorf("%s is not an integer", b)
	}
	*n = looseInt(v)
	return nil
}

// variableValues aceita {"host":"a"} e "host=a;env=b". O schema oferece a forma
// em string porque nem todo provider aceita objetos de formato livre.
type variableValues map[string]string

func (m *variableValues) UnmarshalJSON(b []byte) error {
	var obj map[string]string
	if json.Unmarshal(b, &obj) == nil {
		*m = obj
		return nil
	}
	var text string
	if err := json.Unmarshal(b, &text); err != nil {
		return errors.New("variables must look like name=value;name=value")
	}
	*m = variableValues{}
	for _, pair := range strings.Split(text, ";") {
		if strings.TrimSpace(pair) == "" {
			continue
		}
		name, value, ok := strings.Cut(pair, "=")
		if !ok {
			return errors.New("variables must look like name=value;name=value")
		}
		(*m)[strings.TrimPrefix(strings.TrimSpace(name), "$")] = strings.TrimSpace(value)
	}
	return nil
}

var uidPattern = regexp.MustCompile(`^[A-Za-z0-9_\-.]{1,64}$`)
var traceIDPattern = regexp.MustCompile(`^[0-9a-fA-F]{16,32}$`)
var variablePattern = regexp.MustCompile(`^[A-Za-z0-9_]{1,64}$`)
var relTimePattern = regexp.MustCompile(`^now(-[0-9]{1,4}[smhdw])?$`)

func decodeStrict(raw json.RawMessage, v any) error {
	dec := json.NewDecoder(bytes.NewReader(llm.ArgsObject(raw)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return fmt.Errorf("invalid arguments: %v", err)
	}
	return nil
}

func checkTime(name, v string) error {
	if v == "" || relTimePattern.MatchString(v) {
		return nil
	}
	if _, err := time.Parse(time.RFC3339, v); err == nil {
		return nil
	}
	return fmt.Errorf("%s must be 'now', 'now-<n><s|m|h|d|w>' or RFC3339", name)
}

func checkLen(name, v string, max int, required bool) error {
	if required && strings.TrimSpace(v) == "" {
		return fmt.Errorf("%s is required", name)
	}
	if len(v) > max {
		return fmt.Errorf("%s is longer than %d characters", name, max)
	}
	return nil
}

func checkUID(name, v string) error {
	if !uidPattern.MatchString(v) {
		return fmt.Errorf("%s must be a Grafana UID", name)
	}
	return nil
}

var catalog = []Tool{
	{
		Spec: llm.ToolSpec{
			Name:        ListDashboards,
			Description: "Search the dashboards the current user can see, by dashboard title or panel title. Start here for any question about data. Returns title, UID, folder, tags, description and URL. If nothing matches, it returns the dashboards that exist so you can pick one.",
			Parameters: json.RawMessage(`{"type":"object","properties":{
				"query":{"type":"string","description":"One or two keywords from the user's question. Omit to list everything."},
				"tag":{"type":"string","description":"Only if the user named a tag. Never guess one."},
				"limit":{"type":"integer","description":"Maximum results, 1-50. Default 20."}}}`),
		},
		validate: func(raw json.RawMessage) error {
			var a struct {
				Query string   `json:"query"`
				Tag   string   `json:"tag"`
				Limit looseInt `json:"limit"`
			}
			if err := decodeStrict(raw, &a); err != nil {
				return err
			}
			if a.Limit < 0 || a.Limit > 50 {
				return errors.New("limit must be between 1 and 50")
			}
			return errors.Join(checkLen("query", a.Query, 200, false), checkLen("tag", a.Tag, 100, false))
		},
	},
	{
		Spec: llm.ToolSpec{
			Name:        GetDashboard,
			Description: "Open a dashboard by UID and list its variables and panels (id, title, type, query). It does not return current values: use get_panel_data with a panel id for those.",
			Parameters: json.RawMessage(`{"type":"object","properties":{
				"uid":{"type":"string","description":"Dashboard UID, from list_dashboards."},
				"panelSearch":{"type":"string","description":"Optional keyword: return only panels whose title contains it. Useful in large dashboards."}},
				"required":["uid"]}`),
		},
		validate: func(raw json.RawMessage) error {
			var a struct {
				UID         string `json:"uid"`
				PanelSearch string `json:"panelSearch"`
			}
			if err := decodeStrict(raw, &a); err != nil {
				return err
			}
			return errors.Join(checkUID("uid", a.UID), checkLen("panelSearch", a.PanelSearch, 100, false))
		},
	},
	{
		Spec: llm.ToolSpec{
			Name:        GetPanelData,
			Description: "Read the values a dashboard panel shows, for any data source type. Runs the panel's own saved query with the user's permissions; you cannot change the query. Call get_dashboard first to find the panel id and the variables.",
			Parameters: json.RawMessage(`{"type":"object","properties":{
				"dashboardUid":{"type":"string","description":"Dashboard UID."},
				"panelId":{"type":"integer","description":"Panel id, from get_dashboard."},
				"variables":{"type":"string","description":"Optional dashboard variable values as name=value pairs separated by semicolons, for example host=web1;env=prod. Leave out to use the values on the user's screen, or else the saved ones."},
				"from":{"type":"string","description":"Start: now-<n><s|m|h|d|w> or RFC3339. Leave out to use the range on the user's screen, or else the dashboard's own."},
				"to":{"type":"string","description":"End: now or RFC3339. Default now."}},
				"required":["dashboardUid","panelId"]}`),
		},
		SharesData: true,
		validate: func(raw json.RawMessage) error {
			var a struct {
				DashboardUID string         `json:"dashboardUid"`
				PanelID      *looseInt      `json:"panelId"`
				Variables    variableValues `json:"variables"`
				From         string         `json:"from"`
				To           string         `json:"to"`
			}
			if err := decodeStrict(raw, &a); err != nil {
				return err
			}
			if a.PanelID == nil || *a.PanelID < 0 {
				return errors.New("panelId is required: use a panel id from get_dashboard")
			}
			if len(a.Variables) > 20 {
				return errors.New("too many variables")
			}
			for name, value := range a.Variables {
				if !variablePattern.MatchString(name) {
					return fmt.Errorf("invalid variable name %q", name)
				}
				if err := checkLen("variable "+name, value, 500, false); err != nil {
					return err
				}
			}
			return errors.Join(checkUID("dashboardUid", a.DashboardUID), checkTime("from", a.From), checkTime("to", a.To))
		},
	},
	{
		Spec: llm.ToolSpec{
			Name:        ListDatasources,
			Description: "List the data sources the current user can query: name, UID and type.",
			Parameters: json.RawMessage(`{"type":"object","properties":{
				"type":{"type":"string","description":"Optional data source type filter, e.g. prometheus or loki."}}}`),
		},
		validate: func(raw json.RawMessage) error {
			var a struct {
				Type string `json:"type"`
			}
			if err := decodeStrict(raw, &a); err != nil {
				return err
			}
			return checkLen("type", a.Type, 100, false)
		},
	},
	{
		Spec: llm.ToolSpec{
			Name:        ListMetrics,
			Description: "Discover what a Prometheus or Loki data source contains. Prometheus: metric names that contain the search text. Loki: label names and their values. Use it before writing a query, never invent metric or label names.",
			Parameters: json.RawMessage(`{"type":"object","properties":{
				"datasourceUid":{"type":"string","description":"Prometheus or Loki data source UID, from list_datasources."},
				"search":{"type":"string","description":"Optional text the metric or label name must contain, for example memory or cpu."}},
				"required":["datasourceUid"]}`),
		},
		SharesData:      true,
		DatasourceTypes: append(append([]string(nil), prometheusTypes...), lokiTypes...),
		validate: func(raw json.RawMessage) error {
			var a struct {
				DatasourceUID string `json:"datasourceUid"`
				Search        string `json:"search"`
			}
			if err := decodeStrict(raw, &a); err != nil {
				return err
			}
			return errors.Join(checkUID("datasourceUid", a.DatasourceUID), checkLen("search", a.Search, 100, false))
		},
	},
	{
		Spec: llm.ToolSpec{
			Name:        QueryPrometheus,
			Description: "Run a read-only PromQL range query on a Prometheus data source, when no dashboard panel already answers the question. Do not use dashboard variables such as $host. The result is summarized and truncated. Maximum range 7 days.",
			Parameters: json.RawMessage(`{"type":"object","properties":{
				"datasourceUid":{"type":"string","description":"Prometheus data source UID."},
				"expr":{"type":"string","description":"PromQL expression."},
				"from":{"type":"string","description":"Start: now-<n><s|m|h|d|w> or RFC3339. Default now-1h."},
				"to":{"type":"string","description":"End: now or RFC3339. Default now."}},
				"required":["datasourceUid","expr"]}`),
		},
		SharesData:      true,
		DatasourceTypes: prometheusTypes,
		validate: func(raw json.RawMessage) error {
			var a struct {
				DatasourceUID string `json:"datasourceUid"`
				Expr          string `json:"expr"`
				From          string `json:"from"`
				To            string `json:"to"`
			}
			if err := decodeStrict(raw, &a); err != nil {
				return err
			}
			return errors.Join(checkUID("datasourceUid", a.DatasourceUID), checkLen("expr", a.Expr, 2000, true),
				checkTime("from", a.From), checkTime("to", a.To))
		},
	},
	{
		Spec: llm.ToolSpec{
			Name:        QueryLoki,
			Description: "Run a read-only LogQL query on a Loki data source. Returns at most 100 log lines (or metric series for metric queries). Maximum range 24 hours.",
			Parameters: json.RawMessage(`{"type":"object","properties":{
				"datasourceUid":{"type":"string","description":"Loki data source UID."},
				"expr":{"type":"string","description":"LogQL expression."},
				"from":{"type":"string","description":"Start: now-<n><s|m|h|d|w> or RFC3339. Default now-1h."},
				"to":{"type":"string","description":"End: now or RFC3339. Default now."},
				"limit":{"type":"integer","description":"Maximum log lines, 1-100. Default 50."}},
				"required":["datasourceUid","expr"]}`),
		},
		SharesData:      true,
		DatasourceTypes: lokiTypes,
		validate: func(raw json.RawMessage) error {
			var a struct {
				DatasourceUID string   `json:"datasourceUid"`
				Expr          string   `json:"expr"`
				From          string   `json:"from"`
				To            string   `json:"to"`
				Limit         looseInt `json:"limit"`
			}
			if err := decodeStrict(raw, &a); err != nil {
				return err
			}
			if a.Limit < 0 || a.Limit > 100 {
				return errors.New("limit must be between 1 and 100")
			}
			return errors.Join(checkUID("datasourceUid", a.DatasourceUID), checkLen("expr", a.Expr, 2000, true),
				checkTime("from", a.From), checkTime("to", a.To))
		},
	},
	{
		Spec: llm.ToolSpec{
			Name:        ListAlertRules,
			Description: "List Grafana-managed alert rules the current user can see, with their state (firing, pending, normal).",
			Parameters: json.RawMessage(`{"type":"object","properties":{
				"state":{"type":"string","enum":["firing","pending","normal","all"],"description":"Filter by state. Default all."}}}`),
		},
		SharesData: true,
		validate: func(raw json.RawMessage) error {
			var a struct {
				State string `json:"state"`
			}
			if err := decodeStrict(raw, &a); err != nil {
				return err
			}
			switch a.State {
			case "", "firing", "pending", "normal", "all":
				return nil
			}
			return errors.New("state must be firing, pending, normal or all")
		},
	},
	{
		Spec: llm.ToolSpec{
			Name:        Investigate,
			Description: "Find out why something is failing. In one call it reads the alert, the error logs of the affected service, the traces those logs link to, and the logs of the service that failed inside the trace. Use it for \"why\" questions about an alert, an error or a slow or failing service, before any other tool.",
			Parameters: json.RawMessage(`{"type":"object","properties":{
				"alert":{"type":"string","description":"Name of the alert rule, or part of it. Leave out to use the alert that is firing."},
				"service":{"type":"string","description":"Name of the service, host or application, when the question is not about an alert."},
				"traceId":{"type":"string","description":"Only if the user gave a trace ID."},
				"from":{"type":"string","description":"Start: now-<n><s|m|h|d|w> or RFC3339. Leave out to start before the alert fired."},
				"to":{"type":"string","description":"End: now or RFC3339. Default now."}}}`),
		},
		SharesData: true,
		validate: func(raw json.RawMessage) error {
			var a struct {
				Alert   string `json:"alert"`
				Service string `json:"service"`
				TraceID string `json:"traceId"`
				From    string `json:"from"`
				To      string `json:"to"`
			}
			if err := decodeStrict(raw, &a); err != nil {
				return err
			}
			if a.TraceID != "" && !traceIDPattern.MatchString(a.TraceID) {
				return errors.New("traceId must have 16 to 32 hexadecimal digits; leave it out if the user gave none")
			}
			return errors.Join(checkLen("alert", a.Alert, 200, false), checkLen("service", a.Service, 200, false),
				checkTime("from", a.From), checkTime("to", a.To))
		},
	},
	{
		Spec: llm.ToolSpec{
			Name:        CreateDashboard,
			Description: "Prepare a new dashboard and show it to the user, who decides whether to create it. Only for requests to create or build a dashboard. Each panel is either a copy of an existing panel (dashboardUid and panelId, from get_dashboard) or a new PromQL or LogQL query (datasourceUid and expr). Prefer copies: for any other data source, such as SQL, only copies are possible. Send all panels in one call.",
			Parameters: json.RawMessage(`{"type":"object","properties":{
				"title":{"type":"string","description":"Title of the new dashboard, in the user's language."},
				"from":{"type":"string","description":"Time range of the dashboard, such as now-6h or now-7d. Leave out unless the user asked for one."},
				"panels":{"type":"array","description":"The panels, in display order.","items":{"type":"object","properties":{
					"title":{"type":"string","description":"Title of the panel. Leave out to keep the title of a copied panel."},
					"dashboardUid":{"type":"string","description":"To copy a panel: UID of its dashboard."},
					"panelId":{"type":"integer","description":"To copy a panel: its id."},
					"datasourceUid":{"type":"string","description":"For a new query: UID of a Prometheus or Loki data source."},
					"expr":{"type":"string","description":"For a new query: PromQL or LogQL, with real metric names and without dashboard variables."},
					"visualization":{"type":"string","enum":["timeseries","stat","gauge","bargauge","table","logs"],"description":"For a new query. Default timeseries."},
					"unit":{"type":"string","description":"For a new query: Grafana unit, such as percent, bytes, s, ms or short."}}}}},
				"required":["title","panels"]}`),
		},
		// Salvar exige uma pasta do usuário, que um Viewer não pode criar.
		MinRole:  "Editor",
		validate: validateDashboard,
	},
	{
		Spec: llm.ToolSpec{
			Name:        AddToDashboard,
			Description: "Prepare new panels for the end of a dashboard that already exists, and show them to the user, who decides whether to apply the change. Only for requests to add something to an existing dashboard, not for a new dashboard. Each panel is either a copy of an existing panel (dashboardUid and panelId, from get_dashboard) or a new PromQL or LogQL query (datasourceUid and expr). Send all new panels in one call.",
			Parameters: json.RawMessage(`{"type":"object","properties":{
				"dashboardUid":{"type":"string","description":"UID of the existing dashboard that gets the new panels."},
				"panels":{"type":"array","description":"The new panels, in display order.","items":{"type":"object","properties":{
					"title":{"type":"string","description":"Title of the panel. Leave out to keep the title of a copied panel."},
					"dashboardUid":{"type":"string","description":"To copy a panel: UID of the dashboard it is in."},
					"panelId":{"type":"integer","description":"To copy a panel: its id."},
					"datasourceUid":{"type":"string","description":"For a new query: UID of a Prometheus or Loki data source."},
					"expr":{"type":"string","description":"For a new query: PromQL or LogQL, with real metric names and without dashboard variables."},
					"visualization":{"type":"string","enum":["timeseries","stat","gauge","bargauge","table","logs"],"description":"For a new query. Default timeseries."},
					"unit":{"type":"string","description":"For a new query: Grafana unit, such as percent, bytes, s, ms or short."}}}}},
				"required":["dashboardUid","panels"]}`),
		},
		MinRole:  "Editor",
		validate: validateAddition,
	},
	{
		Spec: llm.ToolSpec{
			Name:        EditPanel,
			Description: "Prepare a change to one panel of an existing dashboard, and show it to the user, who decides whether to apply it. Only for requests to change a panel. Send only what changes. The query can only be changed in a panel with a single PromQL or LogQL query. One panel per call.",
			Parameters: json.RawMessage(`{"type":"object","properties":{
				"dashboardUid":{"type":"string","description":"UID of the dashboard."},
				"panelId":{"type":"integer","description":"Id of the panel, from get_dashboard."},
				"title":{"type":"string","description":"New title."},
				"description":{"type":"string","description":"New description."},
				"visualization":{"type":"string","enum":["timeseries","stat","gauge","bargauge","table","logs"],"description":"New kind of chart."},
				"unit":{"type":"string","description":"New Grafana unit, such as percent, bytes, s, ms or short."},
				"thresholds":{"type":"array","description":"New thresholds: the value from which each color applies. Below the first one the panel stays green.","items":{"type":"object","properties":{
					"value":{"type":"number"},
					"color":{"type":"string","enum":["green","yellow","orange","red","blue","purple"]}},"required":["value","color"]}},
				"expr":{"type":"string","description":"New PromQL or LogQL query, with real metric names. It may use the variables of the dashboard."}},
				"required":["dashboardUid","panelId"]}`),
		},
		MinRole:  "Editor",
		validate: validatePanelEdit,
	},
}

type panelDraft struct {
	Title         string    `json:"title"`
	DashboardUID  string    `json:"dashboardUid"`
	PanelID       *looseInt `json:"panelId"`
	DatasourceUID string    `json:"datasourceUid"`
	Expr          string    `json:"expr"`
	Visualization string    `json:"visualization"`
	Unit          string    `json:"unit"`
}

// check aceita uma cópia ou uma consulta, nunca as duas e nunca uma consulta
// sem sua fonte de dados. O navegador também confere se a fonte de dados fala
// PromQL ou LogQL, porque só a sessão do usuário conhece o tipo dela.
func (p panelDraft) check() error {
	lengths := errors.Join(checkLen("title", p.Title, 150, false), checkLen("expr", p.Expr, 2000, false),
		checkLen("visualization", p.Visualization, 40, false), checkLen("unit", p.Unit, 40, false))
	switch {
	case p.DashboardUID != "" && (p.Expr != "" || p.DatasourceUID != ""):
		return errors.New("use either dashboardUid and panelId to copy a panel, or datasourceUid and expr for a query, not both")
	case p.DashboardUID != "":
		if p.PanelID == nil || *p.PanelID < 0 {
			return errors.New("panelId is required to copy a panel: use a panel id from get_dashboard")
		}
		return errors.Join(checkUID("dashboardUid", p.DashboardUID), lengths)
	case p.Expr != "" && p.DatasourceUID != "":
		return errors.Join(checkUID("datasourceUid", p.DatasourceUID), lengths)
	}
	return errors.New("needs dashboardUid and panelId to copy a panel, or datasourceUid and expr for a query")
}

// maxPanels também está em src/tools/createDashboard.ts.
const maxPanels = 20

var dashboardRange = regexp.MustCompile(`^now-[0-9]{1,4}[mhdw]$`)

func validateDashboard(raw json.RawMessage) error {
	var a struct {
		Title  string       `json:"title"`
		From   string       `json:"from"`
		Panels []panelDraft `json:"panels"`
	}
	if err := decodeStrict(raw, &a); err != nil {
		return err
	}
	if len(a.Panels) == 0 || len(a.Panels) > maxPanels {
		return fmt.Errorf("panels must have 1 to %d panels", maxPanels)
	}
	if a.From != "" && !dashboardRange.MatchString(a.From) {
		return errors.New("from must look like now-6h or now-7d")
	}
	for i, p := range a.Panels {
		if err := p.check(); err != nil {
			return fmt.Errorf("panel %d: %w", i+1, err)
		}
	}
	return checkLen("title", a.Title, 150, true)
}

func validateAddition(raw json.RawMessage) error {
	var a struct {
		DashboardUID string       `json:"dashboardUid"`
		Panels       []panelDraft `json:"panels"`
	}
	if err := decodeStrict(raw, &a); err != nil {
		return err
	}
	if a.DashboardUID == "" {
		return errors.New("dashboardUid is required: the UID of the dashboard that gets the panels")
	}
	if len(a.Panels) == 0 || len(a.Panels) > maxPanels {
		return fmt.Errorf("panels must have 1 to %d panels", maxPanels)
	}
	for i, p := range a.Panels {
		if err := p.check(); err != nil {
			return fmt.Errorf("panel %d: %w", i+1, err)
		}
	}
	return checkUID("dashboardUid", a.DashboardUID)
}

// As mesmas listas estão em src/tools/createDashboard.ts e
// src/tools/editPanel.ts.
var (
	visualizations  = []string{"timeseries", "stat", "gauge", "bargauge", "table", "logs"}
	thresholdColors = []string{"green", "yellow", "orange", "red", "blue", "purple"}
)

const maxThresholds = 5

// looseNumber aceita 80 e "80".
type looseNumber float64

func (n *looseNumber) UnmarshalJSON(b []byte) error {
	v, err := strconv.ParseFloat(strings.Trim(string(b), "\""), 64)
	if err != nil {
		return fmt.Errorf("%s is not a number", b)
	}
	*n = looseNumber(v)
	return nil
}

func oneOf(name, v string, list []string) error {
	for _, known := range list {
		if v == known {
			return nil
		}
	}
	return fmt.Errorf("%s must be one of %s", name, strings.Join(list, ", "))
}

// validatePanelEdit aceita uma lista fechada de alterações. Não há como enviar
// o JSON do painel, e uma consulta é sempre apenas texto: o navegador confere
// se o painel fala PromQL ou LogQL, porque só a sessão do usuário consegue
// lê-lo.
func validatePanelEdit(raw json.RawMessage) error {
	var a struct {
		DashboardUID  string    `json:"dashboardUid"`
		PanelID       *looseInt `json:"panelId"`
		Title         string    `json:"title"`
		Description   string    `json:"description"`
		Visualization string    `json:"visualization"`
		Unit          string    `json:"unit"`
		Expr          string    `json:"expr"`
		Thresholds    []struct {
			Value *looseNumber `json:"value"`
			Color string       `json:"color"`
		} `json:"thresholds"`
	}
	if err := decodeStrict(raw, &a); err != nil {
		return err
	}
	if a.PanelID == nil || *a.PanelID < 0 {
		return errors.New("panelId is required: use a panel id from get_dashboard")
	}
	if a.Title == "" && a.Description == "" && a.Visualization == "" && a.Unit == "" && a.Expr == "" && len(a.Thresholds) == 0 {
		return errors.New("say what changes: title, description, visualization, unit, thresholds or expr")
	}
	if a.Visualization != "" {
		if err := oneOf("visualization", a.Visualization, visualizations); err != nil {
			return err
		}
	}
	if len(a.Thresholds) > maxThresholds {
		return fmt.Errorf("at most %d thresholds", maxThresholds)
	}
	for i, step := range a.Thresholds {
		if step.Value == nil {
			return fmt.Errorf("threshold %d: value is required", i+1)
		}
		if err := oneOf(fmt.Sprintf("threshold %d: color", i+1), step.Color, thresholdColors); err != nil {
			return err
		}
	}
	return errors.Join(checkUID("dashboardUid", a.DashboardUID), checkLen("title", a.Title, 150, false),
		checkLen("description", a.Description, 500, false), checkLen("unit", a.Unit, 40, false), checkLen("expr", a.Expr, 2000, false))
}

// All retorna todas as definições de ferramenta.
func All() []Tool { return append([]Tool(nil), catalog...) }

// ValidUID indica se s está bem formado como UID do Grafana.
func ValidUID(s string) bool { return uidPattern.MatchString(s) }

// Lookup retorna a ferramenta de nome name.
func Lookup(name string) (Tool, bool) {
	for _, t := range catalog {
		if t.Spec.Name == name {
			return t, true
		}
	}
	return Tool{}, false
}

// Names retorna o nome de todas as ferramentas.
func Names() []string {
	names := make([]string, 0, len(catalog))
	for _, t := range catalog {
		names = append(names, t.Spec.Name)
	}
	return names
}

// DefaultEnabled são as ferramentas habilitadas quando o administrador não
// escolheu: apenas metadados, sem dados de métricas nem de logs.
var DefaultEnabled = []string{ListDashboards, GetDashboard, ListDatasources}

// Validate confere uma chamada de ferramenta feita pelo modelo. allowed é o
// conjunto de nomes de ferramenta oferecidos nesta requisição.
func Validate(call llm.ToolCall, allowed map[string]bool) error {
	if !allowed[call.Name] {
		return fmt.Errorf("tool %q is not available", call.Name)
	}
	t, ok := Lookup(call.Name)
	if !ok {
		return fmt.Errorf("unknown tool %q", call.Name)
	}
	return t.validate(call.Arguments)
}

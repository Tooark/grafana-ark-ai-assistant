package config

import (
	"encoding/base64"
	"strings"
	"testing"
)

func TestParseDefaultsAndValidation(t *testing.T) {
	cfg, err := Parse([]byte(`{"providers":[
		{"id":"ok","name":"OK","kind":"anthropic","enabled":true},
		{"id":"Bad ID","name":"x","kind":"openai"},
		{"id":"ok","name":"dup","kind":"openai"},
		{"id":"ol","name":"Ollama without URL","kind":"ollama"},
		{"id":"kind","name":"x","kind":"skynet"},
		{"id":"url","name":"x","kind":"openai","baseUrl":"file:///etc/passwd"}
	],"enabledTools":["list_dashboards","rm_rf"],"limits":{"maxToolRounds":999}}`),
		map[string]string{"providerKey_ok": "k"})
	if err == nil {
		t.Fatal("expected validation errors")
	}
	for _, want := range []string{"Bad ID", "duplicate", "Ollama requires", "skynet", "http or https", "rm_rf"} {
		if !strings.Contains(err.Error(), want) {
			t.Errorf("error should mention %q: %v", want, err)
		}
	}
	if len(cfg.Providers) != 1 || cfg.Providers[0].ID != "ok" || cfg.Providers[0].MinRole != "Viewer" {
		t.Errorf("only the valid provider must remain: %+v", cfg.Providers)
	}
	if cfg.ProviderKey("ok") != "k" || cfg.Limits.MaxToolRounds != 20 || cfg.Limits.RequestsPerMinute != DefaultRequestsPerMinute {
		t.Errorf("keys/limits: %+v", cfg.Limits)
	}
}

func TestDefaultTools(t *testing.T) {
	cfg, err := Parse(nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	if !cfg.ToolEnabled("list_dashboards") || cfg.ToolEnabled("query_loki") {
		t.Errorf("defaults must be metadata tools only: %v", cfg.EnabledTools)
	}
	if _, err := cfg.StorageKey(); err == nil {
		t.Error("missing storage key must be an error")
	}
}

func TestStorageKey(t *testing.T) {
	good := base64.StdEncoding.EncodeToString(make([]byte, 32))
	cfg, _ := Parse(nil, map[string]string{StorageKeySecret: good})
	if k, err := cfg.StorageKey(); err != nil || len(k) != 32 {
		t.Errorf("valid key rejected: %v", err)
	}
	cfg, _ = Parse(nil, map[string]string{StorageKeySecret: base64.StdEncoding.EncodeToString(make([]byte, 16))})
	if _, err := cfg.StorageKey(); err == nil {
		t.Error("short key accepted")
	}
}

func TestRoleAtLeast(t *testing.T) {
	if !RoleAtLeast("Admin", "Editor") || RoleAtLeast("Viewer", "Editor") || RoleAtLeast("None", "Viewer") || RoleAtLeast("", "Viewer") {
		t.Error("role ordering is wrong")
	}
}

func TestToolMinRoles(t *testing.T) {
	cfg, err := Parse([]byte(`{"enabledTools":["list_dashboards","create_dashboard"]}`), nil)
	if err != nil {
		t.Fatal(err)
	}
	// Criar exige uma pasta, então seu padrão é Editor; ler é para todos.
	if cfg.ToolMinRole("create_dashboard") != "Editor" || cfg.ToolMinRole("list_dashboards") != "Viewer" {
		t.Errorf("defaults: %s, %s", cfg.ToolMinRole("create_dashboard"), cfg.ToolMinRole("list_dashboards"))
	}
	for role, want := range map[string]bool{"Viewer": false, "Editor": true, "Admin": true, "None": false, "": false} {
		if got := cfg.ToolAllowed("create_dashboard", role); got != want {
			t.Errorf("create_dashboard for %q: %v", role, got)
		}
	}
	if cfg.ToolAllowed("query_loki", "Admin") {
		t.Error("a role does not enable a tool that is off")
	}

	cfg, err = Parse([]byte(`{"enabledTools":["create_dashboard"],"toolMinRoles":{"create_dashboard":"Admin"}}`), nil)
	if err != nil || cfg.ToolAllowed("create_dashboard", "Editor") || !cfg.ToolAllowed("create_dashboard", "Admin") {
		t.Errorf("configured role must win: %v", err)
	}

	// Uma entrada ruim é reportada, e um papel que não pode ser lido fecha a
	// ferramenta para todos, menos os administradores: um erro de digitação
	// não pode abri-la.
	cfg, err = Parse([]byte(`{"enabledTools":["create_dashboard"],"toolMinRoles":{"create_dashboard":"Everyone","no_such_tool":"Viewer"}}`), nil)
	if err == nil || !strings.Contains(err.Error(), "invalid minimum role") || !strings.Contains(err.Error(), "unknown tool") {
		t.Errorf("bad entries must be reported: %v", err)
	}
	if cfg.ToolMinRole("create_dashboard") != "Admin" || cfg.ToolAllowed("create_dashboard", "Editor") || !cfg.ToolAllowed("create_dashboard", "Admin") {
		t.Errorf("a bad role must mean Admin only, got %s", cfg.ToolMinRole("create_dashboard"))
	}
	cfg, _ = Parse([]byte(`{"enabledTools":["list_dashboards"],"toolMinRoles":{"list_dashboards":"admin"}}`), nil)
	if cfg.ToolAllowed("list_dashboards", "Viewer") || cfg.ToolAllowed("list_dashboards", "Editor") {
		t.Error("a misspelled role opened a tool to more than administrators")
	}
}

func TestSavedConversationsLimit(t *testing.T) {
	for in, want := range map[string]int{
		`{}`:                                     DefaultSavedConversations,
		`{"limits":{"maxSavedConversations":0}}`: DefaultSavedConversations,
		`{"limits":{"maxSavedConversations":-5}}`:    1,
		`{"limits":{"maxSavedConversations":250}}`:   250,
		`{"limits":{"maxSavedConversations":99999}}`: MaxSavedConversations,
	} {
		if cfg, err := Parse([]byte(in), nil); err != nil || cfg.Limits.MaxSavedConversations != want {
			t.Errorf("%s: %+v %v, want %d", in, cfg, err, want)
		}
	}
}

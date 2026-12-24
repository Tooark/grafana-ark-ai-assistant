package plugin

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/grafana/grafana-plugin-sdk-go/backend/log"

	"github.com/tooark/arkaiassistant/pkg/audit"
	"github.com/tooark/arkaiassistant/pkg/auth"
	"github.com/tooark/arkaiassistant/pkg/chat"
	"github.com/tooark/arkaiassistant/pkg/config"
	"github.com/tooark/arkaiassistant/pkg/llm"
	"github.com/tooark/arkaiassistant/pkg/tools"
)

const maxBodyBytes = 2 << 20

func (a *App) registerRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /health", a.handleHealth)
	mux.HandleFunc("GET /whoami", a.withUser(a.handleWhoami))
	mux.HandleFunc("GET /settings", a.withUser(a.handleSettings))
	mux.HandleFunc("GET /providers", a.withUser(a.handleProviders))
	// POST, porque um provider pessoal vai junto, selado.
	mux.HandleFunc("POST /models", a.withUserLimit(maxProviderBytes, a.handleModels))
	mux.HandleFunc("POST /chat", a.withUser(a.handleChat))
	mux.HandleFunc("POST /admin/providers/{id}/test", a.withUser(a.handleTestGlobal))
	mux.HandleFunc("POST /admin/models/preview", a.withUser(a.handlePreviewGlobal))
	a.registerPersonal(mux)
	a.registerConversations(mux)
}

type userHandler func(w http.ResponseWriter, r *http.Request, p auth.Principal)

// withUser exige um usuário autenticado com pelo menos o papel Viewer. A
// identidade vem somente do contexto de plugin do Grafana.
func (a *App) withUser(h userHandler) http.HandlerFunc { return a.withUserLimit(maxBodyBytes, h) }

// withUserLimit é o withUser para handlers com limite de corpo próprio.
func (a *App) withUserLimit(maxBody int64, h userHandler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		p, err := auth.FromContext(r.Context())
		if err != nil {
			writeError(w, errStatus(http.StatusUnauthorized, "authentication required"))
			return
		}
		if !config.RoleAtLeast(p.Role, "Viewer") {
			audit.Log(r.Context(), audit.Event{Action: r.URL.Path, Decision: "deny", Reason: "no org role", OrgID: p.OrgID, Login: p.Login})
			writeError(w, errStatus(http.StatusForbidden, "an org role is required"))
			return
		}
		if r.Body == nil { // uma requisição sem corpo, em que a leitura quebraria
			r.Body = http.NoBody
		}
		r.Body = http.MaxBytesReader(w, r.Body, maxBody)
		h(w, r, p)
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	enc := json.NewEncoder(w)
	// Escrever cada "<" como \u003c só serve dentro de HTML, e deixaria uma
	// conversa até seis vezes maior.
	enc.SetEscapeHTML(false)
	_ = enc.Encode(v)
}

// writeError mapeia erros para respostas seguras; erros desconhecidos vão para
// o log e ficam escondidos atrás de uma mensagem genérica.
func writeError(w http.ResponseWriter, err error) {
	var he *httpError
	var pe *llm.ProviderError
	switch {
	case errors.As(err, &he):
		writeJSON(w, he.status, map[string]string{"error": he.msg})
	case chat.IsValidation(err):
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
	case errors.As(err, &pe):
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "provider error: " + pe.Error()})
	default:
		log.DefaultLogger.Error("Request failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal error"})
	}
}

// logReason descreve uma falha para o log de auditoria. O que um provider
// escreveu fica de fora, e um erro desconhecido já foi registrado por
// writeError.
func logReason(err error) string {
	var he *httpError
	var pe *llm.ProviderError
	switch {
	case errors.As(err, &pe):
		return pe.LogText()
	case errors.As(err, &he), chat.IsValidation(err):
		return err.Error()
	}
	return "internal error"
}

func decodeBody(r *http.Request, v any) error {
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			return errStatus(http.StatusRequestEntityTooLarge, "the request is too large")
		}
		return errStatus(http.StatusBadRequest, "invalid request body: "+err.Error())
	}
	return nil
}

// maxChatParts limita as peças de uma requisição de chat: objetos, listas e os
// itens deles. Uma peça vazia ocupa três bytes no corpo e perto de cem na
// memória, então o limite do corpo não basta. Uma conversa real tem centenas.
const maxChatParts = 50_000

// countParts conta as peças de um texto JSON sem guardar nada. O que está
// dentro de uma string não conta.
func countParts(raw []byte) int {
	parts, inString := 0, false
	for i := 0; i < len(raw); i++ {
		switch c := raw[i]; {
		case inString && c == '\\':
			i++
		case c == '"':
			inString = !inString
		case !inString && (c == '{' || c == '[' || c == ','):
			parts++
		}
	}
	return parts
}

func decodeChat(r *http.Request, req *chatRequest) error {
	var raw json.RawMessage
	if err := decodeBody(r, &raw); err != nil {
		return err
	}
	if countParts(raw) > maxChatParts {
		return errStatus(http.StatusRequestEntityTooLarge, "the request is too large")
	}
	r.Body = io.NopCloser(bytes.NewReader(raw))
	return decodeBody(r, req)
}

// acquire aplica os limites de taxa e de concorrência por usuário.
func (a *App) acquire(ctx context.Context, p auth.Principal, action string) (func(), error) {
	release, reason, ok := a.limiter.Acquire(p.Key())
	if !ok {
		audit.Log(ctx, audit.Event{Action: action, Decision: "deny", Reason: reason, OrgID: p.OrgID, Login: p.Login})
		return nil, errStatus(http.StatusTooManyRequests, reason)
	}
	return release, nil
}

func (a *App) handleHealth(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

// handleWhoami dá suporte à prova de conceito de autorização (docs/09): mostra
// qual identidade e quais NOMES de cabeçalho chegam ao backend. Os valores
// nunca são retornados.
func (a *App) handleWhoami(w http.ResponseWriter, r *http.Request, p auth.Principal) {
	if !a.cfg.Diagnostics {
		writeError(w, errStatus(http.StatusNotFound, "not found"))
		return
	}
	names := make([]string, 0, len(r.Header))
	for k := range r.Header {
		names = append(names, k)
	}
	sort.Strings(names)
	resp := map[string]any{
		"login":       p.Login,
		"role":        p.Role,
		"orgId":       p.OrgID,
		"namespace":   p.Namespace,
		"headerNames": names,
		"hasIdToken":  r.Header.Get("X-Grafana-Id") != "",
		"hasCookie":   r.Header.Get("Cookie") != "",
		"hasAuthz":    r.Header.Get("Authorization") != "",
	}
	writeJSON(w, http.StatusOK, resp)
}

type toolInfo struct {
	Name       string `json:"name"`
	SharesData bool   `json:"sharesData"`
	Enabled    bool   `json:"enabled"`
	// MinRole é o menor papel na organização que recebe a ferramenta, e Allowed
	// indica se o usuário que faz a requisição a tem.
	MinRole string `json:"minRole"`
	Allowed bool   `json:"allowed"`
}

func (a *App) handleSettings(w http.ResponseWriter, _ *http.Request, p auth.Principal) {
	var toolList []toolInfo
	for _, t := range tools.All() {
		toolList = append(toolList, toolInfo{
			Name: t.Spec.Name, SharesData: t.SharesData, Enabled: a.cfg.ToolEnabled(t.Spec.Name),
			MinRole: a.cfg.ToolMinRole(t.Spec.Name), Allowed: a.cfg.ToolAllowed(t.Spec.Name, p.Role),
		})
	}
	resp := map[string]any{
		"login":                    p.Login,
		"isAdmin":                  p.IsAdmin(),
		"allowDataToCloud":         a.cfg.AllowDataToCloud,
		"tools":                    toolList,
		"limits":                   a.cfg.Limits,
		"kinds":                    llm.AllKinds,
		"historyEnabled":           a.cfg.HistoryEnabled(),
		"personalProvidersEnabled": a.cfg.PersonalProvidersEnabled,
		"ollamaAllowedHosts":       a.cfg.OllamaAllowedHosts,
		// Sem a chave de armazenamento nada é selado nem aberto.
		"storageReady": a.vaultErr == nil,
	}
	if a.vaultErr == nil {
		// Todo texto selado diz com que chave foi selado: o navegador compara, e
		// marca o que uma troca de chave tornou ilegível.
		resp["storageKeyId"] = a.vault.KeyID()
	}
	if p.IsAdmin() {
		if a.vaultErr != nil {
			resp["storageError"] = a.vaultErr.Error()
		}
		if a.cfgErr != nil {
			resp["configError"] = a.cfgErr.Error()
		}
		keys := map[string]bool{}
		for _, g := range a.cfg.Providers {
			keys[g.ID] = a.cfg.HasProviderKey(g.ID)
		}
		resp["providerKeysConfigured"] = keys
	}
	writeJSON(w, http.StatusOK, resp)
}

func (a *App) handleProviders(w http.ResponseWriter, _ *http.Request, p auth.Principal) {
	views := []ProfileView{}
	for _, g := range a.visibleGlobals(p) {
		if g.Kind.RequiresAPIKey() && !a.cfg.HasProviderKey(g.ID) {
			continue
		}
		views = append(views, globalView(g))
	}
	writeJSON(w, http.StatusOK, map[string]any{"providers": views})
}

func filterModels(models []llm.Model, allowed []string) []llm.Model {
	sort.Slice(models, func(i, j int) bool { return models[i].ID < models[j].ID })
	if len(allowed) == 0 {
		return models
	}
	set := map[string]bool{}
	for _, m := range allowed {
		set[m] = true
	}
	out := []llm.Model{}
	for _, m := range models {
		if set[m.ID] {
			out = append(out, m)
			delete(set, m.ID)
		}
	}
	// Modelos permitidos que o catálogo não listou continuam sendo oferecidos.
	for _, m := range allowed {
		if set[m] {
			out = append(out, llm.Model{ID: m})
		}
	}
	return out
}

func (a *App) handleModels(w http.ResponseWriter, r *http.Request, p auth.Principal) {
	var req profileRef
	if err := decodeBody(r, &req); err != nil {
		writeError(w, err)
		return
	}
	// Antes de abrir um provider pessoal: um texto que não abre também custa.
	release, err := a.acquire(r.Context(), p, "models")
	if err != nil {
		writeError(w, err)
		return
	}
	defer release()
	prof, err := a.resolveProfile(p, req)
	if err != nil {
		writeError(w, err)
		return
	}
	provider, err := a.buildProvider(prof)
	if err != nil {
		writeError(w, errStatus(http.StatusBadRequest, err.Error()))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	models, err := provider.ListModels(ctx)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"models": filterModels(models, prof.AllowedModels)})
}

type chatRequest struct {
	profileRef
	Model    string        `json:"model"`
	Messages []llm.Message `json:"messages"`
	UseTools *bool         `json:"useTools,omitempty"`
	// DatasourceTypes são os tipos de fonte de dados que o navegador consegue
	// ver. Eles só restringem as ferramentas oferecidas; nunca acrescentam uma.
	DatasourceTypes *[]string `json:"datasourceTypes,omitempty"`
	// Screen é o dashboard que o usuário tem aberto. Não concede nada: as
	// ferramentas o leem com as permissões do próprio usuário, como qualquer
	// outro.
	Screen *chat.Screen `json:"screen,omitempty"`
}

// offeredTools aplica a política de ferramentas do administrador para o papel
// do usuário na organização, que vem do Grafana. mayShareData indica se o
// modelo pode receber valores de métricas, logs e alertas. withheld indica que
// essa política deixa o modelo sem nenhum meio de lê-los.
func (a *App) offeredTools(mayShareData bool, role string, req chatRequest) (offered []tools.Tool, withheld bool) {
	if req.UseTools != nil && !*req.UseTools {
		return nil, false
	}
	withheld = true
	for _, t := range tools.All() {
		if !a.cfg.ToolAllowed(t.Spec.Name, role) {
			continue
		}
		if t.SharesData && !mayShareData {
			continue
		}
		if req.DatasourceTypes != nil && !t.UsefulWith(*req.DatasourceTypes) {
			continue
		}
		offered = append(offered, t)
		withheld = withheld && !t.SharesData
	}
	return offered, withheld
}

// withheldResult fica no lugar de um resultado de ferramenta que não pode sair
// para um provider de nuvem.
const withheldResult = "[withheld: the administrator does not allow the data this tool returned to be sent to this provider. " +
	"If the user asks about it, say that this provider may not receive it and that a local model can.]"

// withoutSharedData não deixa resultados anteriores de métricas, logs e alertas
// chegarem a um provider de nuvem. Não oferecer as ferramentas não basta: uma
// conversa que os leu com um modelo local pode continuar com outro provider. Um
// resultado cuja ferramenta é desconhecida também é retido. O que o usuário e o
// assistente escreveram permanece.
func withoutSharedData(msgs []llm.Message) []llm.Message {
	names := map[string]string{}
	for _, m := range msgs {
		for _, c := range m.ToolCalls {
			names[c.ID] = c.Name
		}
	}
	out := make([]llm.Message, len(msgs))
	copy(out, msgs)
	for i, m := range out {
		if m.Role != llm.RoleTool {
			continue
		}
		name := names[m.ToolCallID]
		if name == "" {
			name = m.ToolName
		}
		if t, ok := tools.Lookup(name); !ok || t.SharesData {
			out[i].Content = withheldResult
		}
	}
	return out
}

func (a *App) handleChat(w http.ResponseWriter, r *http.Request, p auth.Principal) {
	start := a.now()
	// Antes de ler o corpo: é ele que ocupa a memória que o limite protege.
	release, err := a.acquire(r.Context(), p, "chat")
	if err != nil {
		writeError(w, err)
		return
	}
	defer release()
	var req chatRequest
	if err := decodeChat(r, &req); err != nil {
		writeError(w, err)
		return
	}
	ev := audit.Event{Action: "chat", OrgID: p.OrgID, Login: p.Login, ProfileID: req.Profile}
	deny := func(err error) {
		ev.Decision, ev.Reason = "deny", logReason(err)
		audit.Log(r.Context(), ev)
		writeError(w, err)
	}
	prof, err := a.resolveProfile(p, req.profileRef)
	if err != nil {
		deny(err)
		return
	}
	ev.ProviderKind = string(prof.Kind)
	model := strings.TrimSpace(req.Model)
	if model == "" {
		model = prof.DefaultModel
	}
	if model == "" {
		deny(errStatus(http.StatusBadRequest, "choose a model"))
		return
	}
	if len(prof.AllowedModels) > 0 && !contains(prof.AllowedModels, model) {
		deny(errStatus(http.StatusForbidden, "this model is not allowed for this provider"))
		return
	}
	ev.Model = model
	provider, err := a.buildProvider(prof)
	if err != nil {
		deny(errStatus(http.StatusBadRequest, err.Error()))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), a.timeout())
	defer cancel()
	mayShareData := a.cfg.AllowDataToCloud || llm.RunsLocally(ctx, provider, model)
	offered, withheld := a.offeredTools(mayShareData, p.Role, req)
	contextTokens := 0
	if prof.Kind == llm.KindOllama {
		contextTokens = a.cfg.Limits.OllamaContextTokens
	}
	messages := req.Messages
	if !mayShareData {
		messages = withoutSharedData(messages)
	}
	out, err := chat.Run(ctx, provider, chat.Input{
		Model:           model,
		Messages:        messages,
		Tools:           offered,
		DataWithheld:    withheld,
		ContextTokens:   contextTokens,
		MaxToolRounds:   a.cfg.Limits.MaxToolRounds,
		MaxOutputTokens: a.cfg.Limits.MaxOutputTokens,
		Screen:          req.Screen,
		Instructions:    a.cfg.Instructions,
		Now:             a.now(),
	})
	ev.LatencyMs = a.now().Sub(start).Milliseconds()
	if err != nil {
		ev.Decision, ev.Reason = "error", logReason(err)
		audit.Log(r.Context(), ev)
		writeError(w, err)
		return
	}
	for _, tc := range out.ToolCalls {
		status := "allowed"
		if !tc.Allowed {
			status = "denied"
		}
		ev.ToolCalls = append(ev.ToolCalls, tc.Name+":"+status)
	}
	ev.Decision = "allow"
	ev.InputTokens, ev.OutputTokens = out.Usage.InputTokens, out.Usage.OutputTokens
	audit.Log(r.Context(), ev)
	writeJSON(w, http.StatusOK, out)
}

func contains(list []string, v string) bool {
	for _, x := range list {
		if x == v {
			return true
		}
	}
	return false
}

// testProvider lista modelos como verificação de conectividade e de
// credenciais.
func (a *App) testProvider(w http.ResponseWriter, r *http.Request, p auth.Principal, prof resolvedProfile, action string) {
	ev := audit.Event{Action: action, OrgID: p.OrgID, Login: p.Login, ProfileID: prof.Ref, ProviderKind: string(prof.Kind)}
	provider, err := a.buildProvider(prof)
	if err == nil {
		ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
		defer cancel()
		var models []llm.Model
		if models, err = provider.ListModels(ctx); err == nil {
			ev.Decision = "allow"
			audit.Log(r.Context(), ev)
			writeJSON(w, http.StatusOK, map[string]any{"ok": true, "modelCount": len(models)})
			return
		}
	}
	ev.Decision, ev.Reason = "error", logReason(err)
	audit.Log(r.Context(), ev)
	writeJSON(w, http.StatusOK, map[string]any{"ok": false, "error": err.Error()})
}

// handleTestGlobal permite que um Org Admin teste um provider global, mesmo um
// desabilitado. O papel é conferido aqui, não apenas escondido na UI.
func (a *App) handleTestGlobal(w http.ResponseWriter, r *http.Request, p auth.Principal) {
	if !p.IsAdmin() {
		audit.Log(r.Context(), audit.Event{Action: "provider.test", Decision: "deny", Reason: "not admin", OrgID: p.OrgID, Login: p.Login})
		writeError(w, errStatus(http.StatusForbidden, "administrator role required"))
		return
	}
	g, ok := a.cfg.FindGlobal(r.PathValue("id"))
	if !ok {
		writeError(w, errProfileNotFound)
		return
	}
	const action = "provider.test"
	release, err := a.acquire(r.Context(), p, action)
	if err != nil {
		writeError(w, err)
		return
	}
	defer release()
	prof := resolvedProfile{ProfileView: globalView(g), BaseURL: g.BaseURL, apiKey: a.cfg.ProviderKey(g.ID)}
	a.testProvider(w, r, p, prof, action)
}

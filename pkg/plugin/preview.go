package plugin

import (
	"context"
	"net/http"
	"strings"
	"time"

	"github.com/tooark/arkaiassistant/pkg/audit"
	"github.com/tooark/arkaiassistant/pkg/auth"
	"github.com/tooark/arkaiassistant/pkg/llm"
	"github.com/tooark/arkaiassistant/pkg/netguard"
)

// previewRequest lista os modelos de um provider que está sendo editado e
// talvez ainda não tenha sido salvo. Uma chave digitada no formulário é usada
// como está. Uma chave já armazenada só é reutilizada quando o tipo e a URL
// base não mudaram, de modo que uma URL editada nunca recebe uma chave
// armazenada.
type previewRequest struct {
	Kind    llm.Kind `json:"kind"`
	BaseURL string   `json:"baseUrl"`
	APIKey  *string  `json:"apiKey,omitempty"`
	// ID do provider salvo cuja chave armazenada pode ser reutilizada.
	ID string `json:"id,omitempty"`
	// Sealed é o endpoint selado de um provider pessoal salvo.
	Sealed string `json:"sealed,omitempty"`
}

// Cota por usuário para prévias de modelos (separada da do chat).
const (
	previewPerMinute  = 30
	previewConcurrent = 4
)

func sameURL(a, b string) bool {
	return strings.TrimRight(strings.TrimSpace(a), "/") == strings.TrimRight(strings.TrimSpace(b), "/")
}

func (r *previewRequest) typedKey() string {
	if r.APIKey == nil {
		return ""
	}
	return strings.TrimSpace(*r.APIKey)
}

// acquirePreview conta uma prévia na cota do usuário. release termina a prévia.
func (a *App) acquirePreview(ctx context.Context, p auth.Principal, action string) (release func(), err error) {
	release, reason, ok := a.previewLimiter.Acquire(p.Key())
	if !ok {
		audit.Log(ctx, audit.Event{Action: action, Decision: "deny", Reason: reason, OrgID: p.OrgID, Login: p.Login})
		return nil, errStatus(http.StatusTooManyRequests, reason)
	}
	return release, nil
}

func (a *App) listPreview(w http.ResponseWriter, r *http.Request, p auth.Principal, action string, prof resolvedProfile) {
	ev := audit.Event{Action: action, OrgID: p.OrgID, Login: p.Login, ProviderKind: string(prof.Kind)}
	provider, err := a.buildProvider(prof)
	if err != nil {
		writeError(w, errStatus(http.StatusBadRequest, err.Error()))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	models, err := provider.ListModels(ctx)
	if err != nil {
		ev.Decision, ev.Reason = "error", logReason(err)
		audit.Log(r.Context(), ev)
		writeError(w, err)
		return
	}
	ev.Decision = "allow"
	audit.Log(r.Context(), ev)
	writeJSON(w, http.StatusOK, map[string]any{"models": filterModels(models, nil)})
}

// handlePreviewGlobal é para Org Admins que editam providers globais.
func (a *App) handlePreviewGlobal(w http.ResponseWriter, r *http.Request, p auth.Principal) {
	if !p.IsAdmin() {
		audit.Log(r.Context(), audit.Event{Action: "provider.preview", Decision: "deny", Reason: "not admin", OrgID: p.OrgID, Login: p.Login})
		writeError(w, errStatus(http.StatusForbidden, "administrator role required"))
		return
	}
	var req previewRequest
	if err := decodeBody(r, &req); err != nil {
		writeError(w, err)
		return
	}
	if !req.Kind.Valid() {
		writeError(w, errStatus(http.StatusBadRequest, "unsupported provider kind"))
		return
	}
	req.BaseURL = strings.TrimSpace(req.BaseURL)
	if req.Kind == llm.KindOllama && req.BaseURL == "" {
		writeError(w, errStatus(http.StatusBadRequest, "Ollama requires a base URL"))
		return
	}
	if req.BaseURL != "" {
		if _, err := netguard.ValidateBaseURL(req.BaseURL); err != nil {
			writeError(w, errStatus(http.StatusBadRequest, err.Error()))
			return
		}
	}
	key := req.typedKey()
	if key == "" && req.ID != "" {
		if g, ok := a.cfg.FindGlobal(req.ID); ok && g.Kind == req.Kind && sameURL(g.BaseURL, req.BaseURL) {
			key = a.cfg.ProviderKey(g.ID)
		}
	}
	if req.Kind.RequiresAPIKey() && key == "" {
		writeError(w, errStatus(http.StatusBadRequest, "enter the API key to list models"))
		return
	}
	const action = "provider.preview"
	release, err := a.acquirePreview(r.Context(), p, action)
	if err != nil {
		writeError(w, err)
		return
	}
	defer release()
	a.listPreview(w, r, p, action, resolvedProfile{ProfileView: ProfileView{Kind: req.Kind}, BaseURL: req.BaseURL, apiKey: key})
}

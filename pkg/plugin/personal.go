package plugin

import (
	"encoding/json"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/tooark/arkaiassistant/pkg/audit"
	"github.com/tooark/arkaiassistant/pkg/auth"
	"github.com/tooark/arkaiassistant/pkg/chat"
	"github.com/tooark/arkaiassistant/pkg/config"
	"github.com/tooark/arkaiassistant/pkg/llm"
	"github.com/tooark/arkaiassistant/pkg/netguard"
	"github.com/tooark/arkaiassistant/pkg/vault"

	"github.com/grafana/grafana-plugin-sdk-go/backend/log"
)

// Um provider pessoal pertence a um usuário, com a chave de API dele. O backend
// não o guarda: sela o endpoint, o navegador grava o texto selado no
// armazenamento do usuário no Grafana e o manda de volta a cada uso. Nenhuma
// rota devolve o que está dentro do texto selado.

// endpoint é o que um provider pessoal guarda selado. O tipo e a URL ficam
// junto da chave porque decidem para onde ela vai: mudar o que está em volta do
// texto selado não a manda para outro lugar.
type endpoint struct {
	Kind    llm.Kind `json:"kind"`
	BaseURL string   `json:"baseUrl,omitempty"`
	APIKey  string   `json:"apiKey,omitempty"`
}

// PersonalProfile é um provider pessoal como o navegador o guarda. Só Sealed é
// usado de volta; o resto é o que a página mostra.
type PersonalProfile struct {
	ID           string   `json:"id"`
	Name         string   `json:"name"`
	Kind         llm.Kind `json:"kind"`
	BaseURL      string   `json:"baseUrl,omitempty"`
	DefaultModel string   `json:"defaultModel,omitempty"`
	HasSecret    bool     `json:"hasSecret"`
	Sealed       string   `json:"sealed"`
}

type personalInput struct {
	ID           string   `json:"id"`
	Name         string   `json:"name"`
	Kind         llm.Kind `json:"kind"`
	BaseURL      string   `json:"baseUrl"`
	DefaultModel string   `json:"defaultModel"`
	// APIKey: omitida mantém a chave que está em Sealed, "" a remove.
	APIKey *string `json:"apiKey,omitempty"`
	// Sealed é o texto selado do provider que está sendo alterado.
	Sealed string `json:"sealed,omitempty"`
}

// maxProviderBytes é várias vezes o maior provider pessoal, já selado e com uma
// chave nova junto.
const maxProviderBytes = 64 << 10

func (a *App) registerPersonal(mux *http.ServeMux) {
	handle := func(pattern string, h userHandler) {
		mux.HandleFunc(pattern, a.withUserLimit(maxProviderBytes, h))
	}
	handle("POST /me/providers/seal", a.handleSealPersonal)
	handle("POST /me/providers/test", a.handleTestPersonal)
	handle("POST /me/models/preview", a.handlePreviewPersonal)
}

// checkPersonal recusa os providers pessoais quando o administrador não os
// permite ou quando não há chave de armazenamento.
func (a *App) checkPersonal() error {
	if !a.cfg.PersonalProvidersEnabled {
		return errStatus(http.StatusForbidden, "personal providers are disabled by the administrator")
	}
	if a.vaultErr != nil {
		return errStatus(http.StatusServiceUnavailable, "personal provider storage is not ready: "+a.vaultErr.Error())
	}
	return nil
}

// checkPersonalEndpoint valida as regras de URL base dos providers pessoais: os
// tipos de nuvem sempre usam o endpoint público; o Ollama precisa estar na
// allowlist.
func (a *App) checkPersonalEndpoint(kind llm.Kind, baseURL string) error {
	if kind != llm.KindOllama {
		if baseURL != "" {
			return errStatus(http.StatusBadRequest, "personal providers of this kind use the public endpoint; base URL must be empty")
		}
		return nil
	}
	u, err := netguard.ValidateBaseURL(baseURL)
	if err != nil {
		return errStatus(http.StatusBadRequest, err.Error())
	}
	if !netguard.HostAllowed(u, a.cfg.OllamaAllowedHosts) {
		return errStatus(http.StatusForbidden, "this Ollama host is not in the administrator's allowlist")
	}
	return nil
}

// openPersonal abre o endpoint de um provider pessoal de quem fez a requisição.
func (a *App) openPersonal(p auth.Principal, id, sealed string) (endpoint, error) {
	var e endpoint
	plain, err := a.vault.Open(vault.Provider, ownerOf(p), id, sealed)
	if err == nil {
		err = json.Unmarshal(plain, &e)
	}
	if err != nil {
		log.DefaultLogger.Warn("Cannot open a personal provider", "reason", err)
		return endpoint{}, errStatus(http.StatusUnprocessableEntity, "cannot open this provider: enter its API key again")
	}
	return e, nil
}

// resolvePersonal devolve um provider pessoal pronto para uso.
func (a *App) resolvePersonal(p auth.Principal, id, sealed string) (resolvedProfile, error) {
	if err := a.checkPersonal(); err != nil {
		return resolvedProfile{}, err
	}
	if !config.ValidID(id) || sealed == "" {
		return resolvedProfile{}, errProfileNotFound
	}
	e, err := a.openPersonal(p, id, sealed)
	if err != nil {
		return resolvedProfile{}, err
	}
	// De novo a cada uso: a allowlist pode ter mudado desde que foi selado.
	if err := a.checkPersonalEndpoint(e.Kind, e.BaseURL); err != nil {
		return resolvedProfile{}, err
	}
	if e.Kind.RequiresAPIKey() && e.APIKey == "" {
		return resolvedProfile{}, errStatus(http.StatusBadRequest, "this provider has no API key")
	}
	view := ProfileView{Ref: scopePersonal + ":" + id, Scope: scopePersonal, Kind: e.Kind}
	return resolvedProfile{ProfileView: view, BaseURL: e.BaseURL, apiKey: e.APIKey}, nil
}

// personalKey decide a chave de API de um provider pessoal em edição. A que
// veio na requisição vence, também quando é vazia, e aí o texto selado nem é
// aberto: digitar a chave de novo conserta um provider que não abre mais. Uma
// chave já selada só continua quando o tipo e a URL não mudaram.
func (a *App) personalKey(p auth.Principal, in personalInput) (string, error) {
	if in.APIKey != nil {
		return strings.TrimSpace(*in.APIKey), nil
	}
	if in.Sealed == "" {
		return "", nil
	}
	old, err := a.openPersonal(p, in.ID, in.Sealed)
	if err != nil {
		return "", err
	}
	if old.APIKey != "" && (old.Kind != in.Kind || !sameURL(old.BaseURL, in.BaseURL)) {
		return "", errStatus(http.StatusBadRequest, "the provider or its URL changed: enter the API key again")
	}
	return old.APIKey, nil
}

func (a *App) validatePersonal(in *personalInput) error {
	in.Name = strings.TrimSpace(in.Name)
	in.BaseURL = strings.TrimSpace(in.BaseURL)
	in.DefaultModel = strings.TrimSpace(in.DefaultModel)
	if !config.ValidID(in.ID) {
		return errStatus(http.StatusBadRequest, "invalid provider ID")
	}
	if in.Name == "" || utf8.RuneCountInString(in.Name) > 100 {
		return errStatus(http.StatusBadRequest, "name is required (max 100 characters)")
	}
	if !in.Kind.Valid() {
		return errStatus(http.StatusBadRequest, "unsupported provider kind")
	}
	// O navegador guarda todos os providers de um usuário em um só objeto.
	if len(in.BaseURL) > 2048 {
		return errStatus(http.StatusBadRequest, "base URL is too long")
	}
	if in.DefaultModel != "" && !chat.ValidModel(in.DefaultModel) {
		return errStatus(http.StatusBadRequest, "invalid model id")
	}
	if in.APIKey != nil && len(*in.APIKey) > 4096 {
		return errStatus(http.StatusBadRequest, "API key is too long")
	}
	return a.checkPersonalEndpoint(in.Kind, in.BaseURL)
}

// sealPersonal valida e sela um provider, novo ou alterado.
func (a *App) sealPersonal(p auth.Principal, in personalInput) (PersonalProfile, error) {
	if err := a.validatePersonal(&in); err != nil {
		return PersonalProfile{}, err
	}
	key, err := a.personalKey(p, in)
	if err != nil {
		return PersonalProfile{}, err
	}
	if key == "" && in.Kind.RequiresAPIKey() {
		return PersonalProfile{}, errStatus(http.StatusBadRequest, "API key is required for this provider")
	}
	plain, err := json.Marshal(endpoint{Kind: in.Kind, BaseURL: in.BaseURL, APIKey: key})
	if err != nil {
		return PersonalProfile{}, err
	}
	sealed, err := a.vault.Seal(vault.Provider, ownerOf(p), in.ID, plain)
	if err != nil {
		return PersonalProfile{}, err
	}
	return PersonalProfile{
		ID: in.ID, Name: in.Name, Kind: in.Kind, BaseURL: in.BaseURL, DefaultModel: in.DefaultModel,
		HasSecret: key != "", Sealed: sealed,
	}, nil
}

func (a *App) handleSealPersonal(w http.ResponseWriter, r *http.Request, p auth.Principal) {
	var in personalInput
	err := a.checkPersonal()
	if err == nil {
		err = decodeBody(r, &in)
	}
	if err != nil {
		writeError(w, err)
		return
	}
	release, reason, ok := a.vaultLimiter.Acquire(p.Key())
	if !ok {
		writeError(w, errStatus(http.StatusTooManyRequests, reason))
		return
	}
	defer release()
	ev := audit.Event{Action: "personal_provider.seal", OrgID: p.OrgID, Login: p.Login, ProfileID: in.ID, ProviderKind: string(in.Kind)}
	sealed, err := a.sealPersonal(p, in)
	if err != nil {
		ev.Decision, ev.Reason = "deny", logReason(err)
		audit.Log(r.Context(), ev)
		writeError(w, err)
		return
	}
	ev.Decision = "allow"
	audit.Log(r.Context(), ev)
	// Login diz ao navegador para quem isto foi selado, como nas conversas.
	writeJSON(w, http.StatusOK, map[string]any{"login": p.Login, "provider": sealed})
}

func (a *App) handleTestPersonal(w http.ResponseWriter, r *http.Request, p auth.Principal) {
	var in struct {
		ID     string `json:"id"`
		Sealed string `json:"sealed"`
	}
	if err := decodeBody(r, &in); err != nil {
		writeError(w, err)
		return
	}
	const action = "personal_provider.test"
	release, err := a.acquire(r.Context(), p, action)
	if err != nil {
		writeError(w, err)
		return
	}
	defer release()
	prof, err := a.resolvePersonal(p, in.ID, in.Sealed)
	if err != nil {
		writeError(w, err)
		return
	}
	a.testProvider(w, r, p, prof, action)
}

// handlePreviewPersonal lista os modelos de um provider pessoal que está sendo
// editado. Valem as mesmas regras de endpoint do salvamento.
func (a *App) handlePreviewPersonal(w http.ResponseWriter, r *http.Request, p auth.Principal) {
	var req previewRequest
	err := a.checkPersonal()
	if err == nil {
		err = decodeBody(r, &req)
	}
	if err == nil && !req.Kind.Valid() {
		err = errStatus(http.StatusBadRequest, "unsupported provider kind")
	}
	req.BaseURL = strings.TrimSpace(req.BaseURL)
	if err == nil {
		err = a.checkPersonalEndpoint(req.Kind, req.BaseURL)
	}
	if err != nil {
		writeError(w, err)
		return
	}
	const action = "personal_provider.preview"
	release, err := a.acquirePreview(r.Context(), p, action)
	if err != nil {
		writeError(w, err)
		return
	}
	defer release()
	key := req.typedKey()
	if key == "" && req.Sealed != "" {
		var old endpoint
		if old, err = a.openPersonal(p, req.ID, req.Sealed); err == nil && old.Kind == req.Kind && sameURL(old.BaseURL, req.BaseURL) {
			key = old.APIKey
		}
	}
	if err == nil && key == "" && req.Kind.RequiresAPIKey() {
		err = errStatus(http.StatusBadRequest, "enter the API key to list models")
	}
	if err != nil {
		writeError(w, err)
		return
	}
	a.listPreview(w, r, p, action, resolvedProfile{ProfileView: ProfileView{Kind: req.Kind}, BaseURL: req.BaseURL, apiKey: key})
}

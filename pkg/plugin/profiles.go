package plugin

import (
	"net/http"
	"strings"

	"github.com/tooark/arkaiassistant/pkg/auth"
	"github.com/tooark/arkaiassistant/pkg/config"
	"github.com/tooark/arkaiassistant/pkg/llm"
)

// As referências de perfil são "global:<id>" ou "personal:<id>".
const (
	scopeGlobal   = "global"
	scopePersonal = "personal"
)

// ProfileView é o que o navegador vê de um perfil de provider utilizável.
type ProfileView struct {
	Ref           string   `json:"ref"`
	Scope         string   `json:"scope"`
	Name          string   `json:"name"`
	Kind          llm.Kind `json:"kind"`
	DefaultModel  string   `json:"defaultModel,omitempty"`
	AllowedModels []string `json:"allowedModels,omitempty"`
}

// profileRef é a parte de uma requisição que escolhe um provider.
type profileRef struct {
	Profile string `json:"profile"`
	// Sealed é o endpoint selado de um provider pessoal, que só o navegador
	// guarda.
	Sealed string `json:"sealed,omitempty"`
}

type resolvedProfile struct {
	ProfileView
	BaseURL string
	apiKey  string
}

// httpError carrega um código de status e uma mensagem segura para mostrar aos
// usuários.
type httpError struct {
	status int
	msg    string
}

func (e *httpError) Error() string { return e.msg }

func errStatus(status int, msg string) error { return &httpError{status: status, msg: msg} }

var errProfileNotFound = errStatus(http.StatusNotFound, "provider not found")

// visibleGlobals lista os providers globais habilitados que o principal pode
// usar.
func (a *App) visibleGlobals(p auth.Principal) []config.GlobalProvider {
	var out []config.GlobalProvider
	for _, g := range a.cfg.Providers {
		if g.Enabled && config.RoleAtLeast(p.Role, g.MinRole) {
			out = append(out, g)
		}
	}
	return out
}

func globalView(g config.GlobalProvider) ProfileView {
	return ProfileView{
		Ref: scopeGlobal + ":" + g.ID, Scope: scopeGlobal, Name: g.Name, Kind: g.Kind,
		DefaultModel: g.DefaultModel, AllowedModels: g.AllowedModels,
	}
}

// resolveProfile autoriza o principal para ref e retorna o perfil com seu
// segredo. Perfis desconhecidos e perfis proibidos retornam 404 do mesmo jeito.
func (a *App) resolveProfile(p auth.Principal, ref profileRef) (resolvedProfile, error) {
	scope, id, ok := strings.Cut(ref.Profile, ":")
	if !ok || id == "" {
		return resolvedProfile{}, errProfileNotFound
	}
	switch scope {
	case scopeGlobal:
		for _, g := range a.visibleGlobals(p) {
			if g.ID != id {
				continue
			}
			if g.Kind.RequiresAPIKey() && !a.cfg.HasProviderKey(g.ID) {
				return resolvedProfile{}, errStatus(http.StatusServiceUnavailable, "this provider has no API key configured")
			}
			return resolvedProfile{ProfileView: globalView(g), BaseURL: g.BaseURL, apiKey: a.cfg.ProviderKey(g.ID)}, nil
		}
		return resolvedProfile{}, errProfileNotFound
	case scopePersonal:
		return a.resolvePersonal(p, id, ref.Sealed)
	}
	return resolvedProfile{}, errProfileNotFound
}

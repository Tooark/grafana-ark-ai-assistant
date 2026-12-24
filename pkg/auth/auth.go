// Package auth deriva o principal que faz a requisição a partir do contexto
// de plugin do Grafana. A identidade NUNCA vem do corpo da requisição, da
// query nem de headers definidos pelo navegador.
package auth

import (
	"context"
	"errors"
	"fmt"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
)

// ErrNoUser é retornado quando a requisição não tem usuário autenticado.
var ErrNoUser = errors.New("no authenticated Grafana user in request context")

// Principal é o usuário do Grafana autenticado em uma requisição.
type Principal struct {
	OrgID int64
	// Namespace identifica a organização como a API do Grafana a escreve:
	// "default" para a primeira, "org-2" para a segunda.
	Namespace string
	Login     string
	// Role é o papel básico na org: Viewer, Editor, Admin (ou None).
	Role string
}

// FromContext retorna o principal que o Grafana anexou à requisição.
func FromContext(ctx context.Context) (Principal, error) {
	pc := backend.PluginConfigFromContext(ctx)
	if pc.User == nil || pc.User.Login == "" || pc.OrgID <= 0 || pc.Namespace == "" {
		return Principal{}, ErrNoUser
	}
	return Principal{OrgID: pc.OrgID, Namespace: pc.Namespace, Login: pc.User.Login, Role: pc.User.Role}, nil
}

// Key identifica o principal para os limites por usuário.
func (p Principal) Key() string { return fmt.Sprintf("%d/%s", p.OrgID, p.Login) }

// IsAdmin informa se o principal é Admin da org.
func (p Principal) IsAdmin() bool { return p.Role == "Admin" }

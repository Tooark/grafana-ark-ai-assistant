package plugin

import (
	"encoding/json"
	"errors"
	"net/http"
	"sort"

	"github.com/grafana/grafana-plugin-sdk-go/backend/log"

	"github.com/tooark/arkaiassistant/pkg/auth"
	"github.com/tooark/arkaiassistant/pkg/config"
	"github.com/tooark/arkaiassistant/pkg/history"
	"github.com/tooark/arkaiassistant/pkg/vault"
)

// Selar e abrir tem cota própria, para não esgotar os limites do chat.
const (
	vaultPerMinute  = 120
	vaultConcurrent = 4
	// maxConversationBytes deixa espaço para os campos em volta das mensagens.
	maxConversationBytes = history.MaxMessageBytes + 64<<10
	// maxHeadersBytes deixa folga para a maior lista de um navegador: a do maior
	// limite possível, com os títulos mais longos. Não depende do limite em uso,
	// porque quem já salvou mais que ele ainda abre a lista.
	maxHeadersBytes = config.MaxSavedConversations * 2 << 10
)

func (a *App) registerConversations(mux *http.ServeMux) {
	handle := func(pattern string, maxBody int64, h userHandler) {
		mux.HandleFunc(pattern, a.withUserLimit(maxBody, a.withVault(h)))
	}
	handle("POST /me/conversations/seal", maxConversationBytes, a.handleSealConversation)
	handle("POST /me/conversations/open-headers", maxHeadersBytes, a.handleOpenHeaders)
	handle("POST /me/conversations/open-messages", maxConversationBytes, a.handleOpenMessages)
}

// withVault exige uma chave de armazenamento e aplica a cota.
func (a *App) withVault(h userHandler) userHandler {
	return func(w http.ResponseWriter, r *http.Request, p auth.Principal) {
		if a.vaultErr != nil {
			writeError(w, errStatus(http.StatusServiceUnavailable, "the conversation history is not ready: "+a.vaultErr.Error()))
			return
		}
		release, reason, ok := a.vaultLimiter.Acquire(p.Key())
		if !ok {
			writeError(w, errStatus(http.StatusTooManyRequests, reason))
			return
		}
		defer release()
		h(w, r, p)
	}
}

// ownerOf é o dono do que é selado e aberto em uma requisição: sempre quem a
// fez.
func ownerOf(p auth.Principal) vault.Owner {
	return vault.Owner{Namespace: p.Namespace, Login: p.Login}
}

// conversationError transforma os erros de selar e abrir em respostas.
func conversationError(err error) error {
	switch {
	case errors.Is(err, history.ErrTooLarge):
		return errStatus(http.StatusRequestEntityTooLarge, history.ErrTooLarge.Error())
	case errors.Is(err, vault.ErrKeyChanged), errors.Is(err, vault.ErrUnreadable):
		log.DefaultLogger.Warn("Cannot open a saved conversation", "reason", err)
		return errStatus(http.StatusUnprocessableEntity, "cannot open the conversation; was the storage key or the login changed?")
	}
	return err
}

// decodeConversation diz que é a conversa que passou do limite do corpo.
func decodeConversation(r *http.Request, v any) error {
	err := decodeBody(r, v)
	var he *httpError
	if errors.As(err, &he) && he.status == http.StatusRequestEntityTooLarge {
		return history.ErrTooLarge
	}
	return err
}

// checkMessages aceita uma lista de objetos. O que há dentro pertence ao
// navegador: volta apenas para o mesmo usuário, e o chat confere cada mensagem
// de novo antes que um modelo a veja.
func checkMessages(raw json.RawMessage) error {
	// Só conta os objetos: guardar o que há neles custaria muito mais memória
	// que o texto, em uma lista feita para isso.
	var list []struct{}
	if err := json.Unmarshal(raw, &list); err != nil || len(list) == 0 {
		return errStatus(http.StatusBadRequest, "messages must be a list of objects")
	}
	return nil
}

// handleSealConversation sela uma conversa para quem a enviou. Só isto o
// administrador pode desligar: quem já salvou conversas ainda as abre e exclui.
func (a *App) handleSealConversation(w http.ResponseWriter, r *http.Request, p auth.Principal) {
	if !a.cfg.HistoryEnabled() {
		writeError(w, errStatus(http.StatusForbidden, "saving conversations is disabled by the administrator"))
		return
	}
	var in struct {
		ID         string          `json:"id"`
		Title      string          `json:"title"`
		Dashboards int             `json:"dashboards"`
		Messages   json.RawMessage `json:"messages"`
	}
	err := decodeConversation(r, &in)
	if err == nil && (!history.ValidID(in.ID) || in.Dashboards < 0) {
		err = errStatus(http.StatusBadRequest, "invalid conversation")
	}
	if err == nil {
		err = checkMessages(in.Messages)
	}
	var sealed history.Sealed
	if err == nil {
		head := history.Header{ID: in.ID, Title: in.Title, UpdatedAt: a.now().UTC(), Dashboards: in.Dashboards}
		sealed, err = history.Seal(a.vault, ownerOf(p), head, in.Messages)
	}
	if err != nil {
		writeError(w, conversationError(err))
		return
	}
	writeJSON(w, http.StatusOK, struct {
		// Login diz ao navegador para quem isto foi selado: a página pode ter
		// sido aberta por outro usuário.
		Login string `json:"login"`
		history.Sealed
	}{p.Login, sealed})
}

// handleOpenHeaders abre a lista de conversas, da última salva para a primeira.
// Uma que não abre continua na lista, para poder ser excluída.
func (a *App) handleOpenHeaders(w http.ResponseWriter, r *http.Request, p auth.Principal) {
	var in struct {
		// O cabeçalho selado de cada conversa, pelo ID dela.
		Headers map[string]string `json:"headers"`
	}
	if err := decodeBody(r, &in); err != nil {
		writeError(w, err)
		return
	}
	list := make([]history.Header, 0, len(in.Headers))
	for id, sealed := range in.Headers {
		h, err := history.OpenHeader(a.vault, ownerOf(p), id, sealed)
		if err != nil {
			h = history.Header{ID: id, Unreadable: true}
		}
		list = append(list, h)
	}
	sort.Slice(list, func(i, j int) bool {
		if !list[i].UpdatedAt.Equal(list[j].UpdatedAt) {
			return list[i].UpdatedAt.After(list[j].UpdatedAt)
		}
		return list[i].ID < list[j].ID
	})
	writeJSON(w, http.StatusOK, map[string]any{"login": p.Login, "conversations": list})
}

func (a *App) handleOpenMessages(w http.ResponseWriter, r *http.Request, p auth.Principal) {
	var in struct {
		ID       string `json:"id"`
		Messages string `json:"messages"`
	}
	err := decodeConversation(r, &in)
	if err == nil && !history.ValidID(in.ID) {
		err = errStatus(http.StatusBadRequest, "invalid conversation")
	}
	var messages []byte
	if err == nil {
		messages, err = history.OpenMessages(a.vault, ownerOf(p), in.ID, in.Messages)
	}
	if err != nil {
		writeError(w, conversationError(err))
		return
	}
	writeJSON(w, http.StatusOK, map[string]json.RawMessage{"messages": messages})
}

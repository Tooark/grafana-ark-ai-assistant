// Package history sela e abre as conversas que um usuário salva. Quem as grava
// e lê é o navegador, no armazenamento do usuário no Grafana: aqui nada é
// guardado.
//
// Uma conversa tem duas partes, seladas em separado: o cabeçalho, que a lista
// mostra, e as mensagens, que só são abertas quando o usuário a escolhe.
package history

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"regexp"
	"strings"
	"time"

	"github.com/tooark/arkaiassistant/pkg/vault"
)

const (
	// MaxMessageBytes limita as mensagens de uma conversa, em JSON.
	MaxMessageBytes = 3 << 20
	// O Grafana aceita objetos maiores, mas foi feito para que os do
	// armazenamento de um usuário fiquem abaixo de 3 MB.
	maxSealedBytes = 2_800_000
	maxTitleRunes  = 120
)

// ErrTooLarge é retornado para uma conversa acima de um dos dois limites.
var ErrTooLarge = errors.New("the conversation is too long to be saved: start a new one")

// "<vaga>-<parte sorteada>": quem escolhe o ID é o navegador, que o usa também
// para dar nome ao objeto das mensagens.
var idPattern = regexp.MustCompile(`^[1-9][0-9]{0,3}-[0-9a-f]{16}$`)

// ValidID informa se id é um ID de conversa.
func ValidID(id string) bool { return idPattern.MatchString(id) }

// Header é o que a lista de conversas mostra.
type Header struct {
	ID        string    `json:"id"`
	Title     string    `json:"title"`
	UpdatedAt time.Time `json:"updatedAt"`
	// Dashboards é quantos foram criados a partir da conversa.
	Dashboards int `json:"dashboards"`
	// Unreadable: não abre mais. Só pode ser excluída.
	Unreadable bool `json:"unreadable,omitempty"`
}

// Sealed é uma conversa pronta para ser guardada pelo navegador.
type Sealed struct {
	Header         Header `json:"header"`
	SealedHeader   string `json:"sealedHeader"`
	SealedMessages string `json:"sealedMessages"`
}

// Seal sela uma conversa para o seu dono.
func Seal(v *vault.Vault, o vault.Owner, h Header, messages []byte) (Sealed, error) {
	if len(messages) > MaxMessageBytes {
		return Sealed{}, ErrTooLarge
	}
	h.Title = cleanTitle(h.Title)
	plain, err := json.Marshal(h)
	if err != nil {
		return Sealed{}, fmt.Errorf("encode the header: %w", err)
	}
	sealedHeader, err := v.Seal(vault.ConversationHeader, o, h.ID, plain)
	if err != nil {
		return Sealed{}, fmt.Errorf("seal the header: %w", err)
	}
	packed, err := pack(messages)
	if err != nil {
		return Sealed{}, fmt.Errorf("compress the messages: %w", err)
	}
	sealedMessages, err := v.Seal(vault.ConversationMessages, o, h.ID, packed)
	if err != nil {
		return Sealed{}, fmt.Errorf("seal the messages: %w", err)
	}
	if len(sealedMessages) > maxSealedBytes {
		return Sealed{}, ErrTooLarge
	}
	return Sealed{Header: h, SealedHeader: sealedHeader, SealedMessages: sealedMessages}, nil
}

// OpenHeader abre o cabeçalho de uma conversa.
func OpenHeader(v *vault.Vault, o vault.Owner, id, sealed string) (Header, error) {
	plain, err := v.Open(vault.ConversationHeader, o, id, sealed)
	if err != nil {
		return Header{}, err
	}
	var h Header
	if err := json.Unmarshal(plain, &h); err != nil {
		return Header{}, vault.ErrUnreadable
	}
	return h, nil
}

// OpenMessages abre as mensagens de uma conversa.
func OpenMessages(v *vault.Vault, o vault.Owner, id, sealed string) ([]byte, error) {
	packed, err := v.Open(vault.ConversationMessages, o, id, sealed)
	if err != nil {
		return nil, err
	}
	messages, err := unpack(packed)
	if err != nil {
		return nil, vault.ErrUnreadable
	}
	return messages, nil
}

func pack(data []byte) ([]byte, error) {
	var out bytes.Buffer
	w := gzip.NewWriter(&out)
	if _, err := w.Write(data); err != nil {
		return nil, err
	}
	// Close escreve o fim do arquivo gzip, sem o qual ele não abre.
	if err := w.Close(); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}

func unpack(data []byte) ([]byte, error) {
	r, err := gzip.NewReader(bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	defer func() { _ = r.Close() }()
	out, err := io.ReadAll(io.LimitReader(r, MaxMessageBytes+1))
	if err == nil && len(out) > MaxMessageBytes {
		err = ErrTooLarge
	}
	return out, err
}

// cleanTitle deixa um título em uma linha de tamanho razoável. Ele vem da
// primeira pergunta, que pode ser longa, e por isso só o começo é lido.
func cleanTitle(s string) string {
	title := make([]rune, 0, maxTitleRunes+1)
	for word := range strings.FieldsSeq(s) {
		if len(title) > 0 {
			title = append(title, ' ')
		}
		for _, r := range word {
			if len(title) >= maxTitleRunes {
				return strings.TrimSpace(string(title)) + "…"
			}
			title = append(title, r)
		}
	}
	return string(title)
}

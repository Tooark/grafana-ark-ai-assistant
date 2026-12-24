// Package vault sela os dados pessoais que o plugin devolve ao navegador.
//
// O backend não guarda nada de um usuário. O que é pessoal fica no armazenamento
// por usuário do Grafana, que não cifra o que recebe, e quem grava e lê lá é o
// navegador, com a sessão do próprio usuário. Por isso tudo sai daqui selado com
// AES-256-GCM e só volta a ser legível aqui.
//
// Um texto selado só abre para o mesmo dono (namespace da organização e login),
// a mesma finalidade e o mesmo registro. Copiado para outro usuário, ou
// entregue a uma rota que trata de outra coisa, ele não abre. A finalidade é
// escolhida pelo código de cada rota, nunca pela requisição.
//
// A chave é a chave de armazenamento do plugin. Ela é criada no navegador do
// administrador ou vem do provisionamento, fica em secureJsonData, e o Grafana
// nunca a devolve a um navegador.
package vault

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
)

// Purpose diz para que um texto foi selado. Cada finalidade tem a sua própria
// chave, derivada da chave de armazenamento.
type Purpose string

// As finalidades. O valor entra na derivação da chave: mudar um deles torna
// ilegível o que já foi selado.
const (
	Provider             Purpose = "provider"
	ConversationHeader   Purpose = "conversation-header"
	ConversationMessages Purpose = "conversation-messages"
)

var purposes = []Purpose{Provider, ConversationHeader, ConversationMessages}

// KeySize é o tamanho da chave de armazenamento, em bytes.
const KeySize = 32

// Motivos pelos quais um texto selado não abre.
var (
	// ErrKeyChanged: foi selado com outra chave de armazenamento.
	ErrKeyChanged = errors.New("sealed with another storage key")
	// ErrUnreadable: a chave é a atual, mas o texto está danificado ou foi
	// selado para outro usuário, outra finalidade ou outro registro.
	ErrUnreadable = errors.New("damaged, or sealed for something else")
)

const (
	version = "v1"
	// O rótulo separa as chaves deste plugin de qualquer outro uso da mesma
	// chave de armazenamento.
	label = "ark-ai-assistant/" + version + "/"
)

// Só a escrita canônica de um texto selado é aceita.
var encoding = base64.RawURLEncoding.Strict()

// Owner é o dono de um texto selado. Os dois campos vêm do contexto de plugin
// do Grafana.
type Owner struct {
	Namespace string
	Login     string
}

// Vault sela e abre textos com uma chave de armazenamento.
type Vault struct {
	// keyID identifica a chave de armazenamento sem revelar nada dela. Vai em
	// todo texto selado e distingue "a chave foi trocada" de "isto não é seu".
	keyID string
	aeads map[Purpose]cipher.AEAD
}

// New deriva as chaves de cada finalidade a partir da chave de armazenamento.
func New(storageKey []byte) (*Vault, error) {
	if len(storageKey) != KeySize {
		return nil, fmt.Errorf("the storage key must have %d bytes", KeySize)
	}
	id, err := hkdf.Key(sha256.New, storageKey, nil, label+"key-id", 6)
	if err != nil {
		return nil, fmt.Errorf("derive the key ID: %w", err)
	}
	v := &Vault{keyID: hex.EncodeToString(id), aeads: map[Purpose]cipher.AEAD{}}
	for _, p := range purposes {
		key, err := hkdf.Key(sha256.New, storageKey, nil, label+string(p), KeySize)
		if err != nil {
			return nil, fmt.Errorf("derive the %s key: %w", p, err)
		}
		block, err := aes.NewCipher(key)
		if err != nil {
			return nil, err
		}
		if v.aeads[p], err = cipher.NewGCM(block); err != nil {
			return nil, err
		}
	}
	return v, nil
}

// KeyID identifica a chave de armazenamento em uso. É a segunda parte de todo
// texto selado com ela, então o navegador sabe o que ainda pode ser aberto.
func (v *Vault) KeyID() string { return v.keyID }

// additional são os dados autenticados que prendem um texto ao seu dono e ao
// seu registro. JSON, para que nenhum separador dentro de um login confunda um
// campo com o outro.
func additional(o Owner, id string) ([]byte, error) {
	if o.Namespace == "" || o.Login == "" || id == "" {
		return nil, errors.New("missing owner or record")
	}
	return json.Marshal([]string{o.Namespace, o.Login, id})
}

// Seal sela plain para um dono, uma finalidade e um registro.
func (v *Vault) Seal(p Purpose, o Owner, id string, plain []byte) (string, error) {
	aead, ok := v.aeads[p]
	if !ok {
		return "", fmt.Errorf("unknown purpose %q", p)
	}
	ad, err := additional(o, id)
	if err != nil {
		return "", err
	}
	// O nonce é sorteado a cada vez e vai na frente do texto cifrado. É o que
	// NewGCMWithRandomNonce faria, mas o validador do catálogo do Grafana lê o
	// nonce nil dessa forma como um nonce fixo.
	nonce := make([]byte, aead.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}
	sealed := aead.Seal(nonce, nonce, plain, ad)
	return version + "." + v.keyID + "." + encoding.EncodeToString(sealed), nil
}

// Open abre um texto selado por Seal com o mesmo dono, a mesma finalidade e o
// mesmo registro.
func (v *Vault) Open(p Purpose, o Owner, id, sealed string) ([]byte, error) {
	aead, ok := v.aeads[p]
	if !ok {
		return nil, fmt.Errorf("unknown purpose %q", p)
	}
	ad, err := additional(o, id)
	if err != nil {
		return nil, err
	}
	parts := strings.SplitN(sealed, ".", 4)
	if len(parts) != 3 || parts[0] != version {
		return nil, ErrUnreadable
	}
	if parts[1] != v.keyID {
		return nil, ErrKeyChanged
	}
	data, err := encoding.DecodeString(parts[2])
	if err != nil || len(data) < aead.NonceSize() {
		return nil, ErrUnreadable
	}
	nonce, sealedText := data[:aead.NonceSize()], data[aead.NonceSize():]
	plain, err := aead.Open(nil, nonce, sealedText, ad)
	if err != nil {
		return nil, ErrUnreadable
	}
	return plain, nil
}

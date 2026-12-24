// Package llm define o modelo de chat, neutro em relação ao provider, usado
// pelo plugin.
//
// Cada adaptador de provider de IA converte entre estes tipos e o seu próprio
// formato de rede, de modo que o orquestrador e o frontend nunca lidam com
// payloads específicos de um provider.
package llm

import (
	"context"
	"encoding/json"
	"net/http"
)

// Kind identifica uma implementação de provider.
type Kind string

const (
	KindAnthropic  Kind = "anthropic"
	KindOpenAI     Kind = "openai"
	KindGemini     Kind = "gemini"
	KindOpenRouter Kind = "openrouter"
	KindOllama     Kind = "ollama"
)

// AllKinds lista os tipos de provider suportados, na ordem de exibição.
var AllKinds = []Kind{KindAnthropic, KindOpenAI, KindGemini, KindOpenRouter, KindOllama}

// Valid informa se k é um tipo de provider suportado.
func (k Kind) Valid() bool {
	for _, v := range AllKinds {
		if v == k {
			return true
		}
	}
	return false
}

// RequiresAPIKey informa se a chave de API é obrigatória para o tipo.
func (k Kind) RequiresAPIKey() bool { return k != KindOllama }

// Role é o papel de uma mensagem de chat.
type Role string

const (
	RoleUser      Role = "user"
	RoleAssistant Role = "assistant"
	RoleTool      Role = "tool"
)

// ToolCall é um pedido do modelo para executar uma ferramenta.
type ToolCall struct {
	ID        string          `json:"id"`
	Name      string          `json:"name"`
	Arguments json.RawMessage `json:"arguments"`
	// ProviderMeta são dados opacos do provider que precisam ser devolvidos
	// sem alteração no próximo turno (por exemplo, as assinaturas de pensamento
	// do Gemini).
	ProviderMeta json.RawMessage `json:"providerMeta,omitempty"`
}

// Message é um turno de uma conversa.
type Message struct {
	Role    Role   `json:"role"`
	Content string `json:"content,omitempty"`
	// ToolCalls é preenchido em mensagens do assistente que pedem ferramentas.
	ToolCalls []ToolCall `json:"toolCalls,omitempty"`
	// ToolCallID e ToolName são preenchidos em mensagens de resultado de ferramenta.
	ToolCallID string `json:"toolCallId,omitempty"`
	ToolName   string `json:"toolName,omitempty"`
	IsError    bool   `json:"isError,omitempty"`
}

// ToolSpec descreve uma ferramenta oferecida ao modelo. Parameters é um
// objeto JSON schema restrito ao subconjunto que todo provider aceita.
type ToolSpec struct {
	Name        string          `json:"name"`
	Description string          `json:"description"`
	Parameters  json.RawMessage `json:"parameters"`
}

// ChatRequest é uma requisição de geração neutra em relação ao provider.
type ChatRequest struct {
	Model           string
	System          string
	Messages        []Message
	Tools           []ToolSpec
	MaxOutputTokens int
	// ContextTokens define a janela de contexto nos providers que deixam o
	// chamador escolhê-la (Ollama). 0 mantém o padrão do provider.
	ContextTokens int
}

// Usage informa o consumo de tokens quando o provider o retorna.
type Usage struct {
	InputTokens  int `json:"inputTokens"`
	OutputTokens int `json:"outputTokens"`
}

// ChatResult é o resultado de geração neutro em relação ao provider.
type ChatResult struct {
	Message    Message `json:"message"`
	Usage      Usage   `json:"usage"`
	StopReason string  `json:"stopReason,omitempty"`
}

// Model é uma entrada do catálogo de modelos de um provider.
type Model struct {
	ID   string `json:"id"`
	Name string `json:"name,omitempty"`
}

// Provider é implementado por cada adaptador de provider de IA.
type Provider interface {
	ListModels(ctx context.Context) ([]Model, error)
	Generate(ctx context.Context, req ChatRequest) (ChatResult, error)
}

// LocalRunner é um provider que pode rodar em infraestrutura que o
// administrador controla, em oposição a uma API de nuvem de terceiros.
type LocalRunner interface {
	// RunsLocally só é verdadeiro quando o servidor confirma que é ele mesmo
	// quem roda o modelo.
	RunsLocally(ctx context.Context, model string) bool
}

// RunsLocally informa se o que é enviado a um modelo fica no servidor do
// provider. Na dúvida, não fica.
func RunsLocally(ctx context.Context, p Provider, model string) bool {
	l, ok := p.(LocalRunner)
	return ok && l.RunsLocally(ctx, model)
}

// Config guarda o que um adaptador precisa para falar com um provider.
type Config struct {
	Kind    Kind
	BaseURL string
	APIKey  string
	// HTTPClient não pode ser nil; ele carrega os timeouts e a política de
	// redirecionamento.
	HTTPClient *http.Client
}

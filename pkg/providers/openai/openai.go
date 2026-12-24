// Package openai implementa o adaptador de Chat Completions da OpenAI. O
// OpenRouter expõe o mesmo formato de rede, então também é atendido por este
// pacote.
package openai

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"

	"github.com/tooark/arkaiassistant/pkg/llm"
)

const (
	// DefaultBaseURL é o endpoint público da API da OpenAI.
	DefaultBaseURL = "https://api.openai.com/v1"
	// OpenRouterBaseURL é o endpoint público da API do OpenRouter.
	OpenRouterBaseURL = "https://openrouter.ai/api/v1"
)

// Client fala com uma API Chat Completions compatível com a OpenAI.
type Client struct {
	cfg        llm.Config
	openRouter bool
}

// New retorna um cliente para a OpenAI ou, quando cfg.Kind é KindOpenRouter,
// para o OpenRouter. BaseURL vazio seleciona o endpoint público do tipo.
func New(cfg llm.Config) *Client {
	openRouter := cfg.Kind == llm.KindOpenRouter
	if cfg.BaseURL == "" {
		cfg.BaseURL = DefaultBaseURL
		if openRouter {
			cfg.BaseURL = OpenRouterBaseURL
		}
	}
	if !openRouter {
		cfg.Kind = llm.KindOpenAI
	}
	cfg.BaseURL = strings.TrimRight(cfg.BaseURL, "/")
	return &Client{cfg: cfg, openRouter: openRouter}
}

func (c *Client) headers() map[string]string {
	h := map[string]string{"Authorization": "Bearer " + c.cfg.APIKey}
	if c.openRouter {
		// Headers opcionais de atribuição documentados pelo OpenRouter.
		h["X-Title"] = "Ark AI Assistant"
	}
	return h
}

// ListModels retorna o catálogo de modelos.
func (c *Client) ListModels(ctx context.Context) ([]llm.Model, error) {
	var out struct {
		Data []struct {
			ID   string `json:"id"`
			Name string `json:"name"`
		} `json:"data"`
	}
	if err := llm.DoJSON(ctx, c.cfg, http.MethodGet, c.cfg.BaseURL+"/models", c.headers(), nil, &out); err != nil {
		return nil, err
	}
	models := make([]llm.Model, 0, len(out.Data))
	for _, m := range out.Data {
		models = append(models, llm.Model{ID: m.ID, Name: m.Name})
	}
	return models, nil
}

type function struct {
	Name      string `json:"name"`
	Arguments string `json:"arguments"`
}

type toolCall struct {
	ID       string   `json:"id"`
	Type     string   `json:"type"`
	Function function `json:"function"`
}

type message struct {
	Role       string     `json:"role"`
	Content    *string    `json:"content"`
	ToolCalls  []toolCall `json:"tool_calls,omitempty"`
	ToolCallID string     `json:"tool_call_id,omitempty"`
}

type toolDef struct {
	Type     string `json:"type"`
	Function struct {
		Name        string          `json:"name"`
		Description string          `json:"description"`
		Parameters  json.RawMessage `json:"parameters"`
	} `json:"function"`
}

type request struct {
	Model               string    `json:"model"`
	Messages            []message `json:"messages"`
	Tools               []toolDef `json:"tools,omitempty"`
	MaxCompletionTokens int       `json:"max_completion_tokens,omitempty"`
}

type response struct {
	Choices []struct {
		Message struct {
			Content   *string    `json:"content"`
			ToolCalls []toolCall `json:"tool_calls"`
		} `json:"message"`
		FinishReason string `json:"finish_reason"`
	} `json:"choices"`
	Usage struct {
		PromptTokens     int `json:"prompt_tokens"`
		CompletionTokens int `json:"completion_tokens"`
	} `json:"usage"`
}

func strPtr(s string) *string { return &s }

func convertMessages(system string, in []llm.Message) []message {
	var out []message
	if system != "" {
		out = append(out, message{Role: "system", Content: strPtr(system)})
	}
	for _, m := range in {
		switch m.Role {
		case llm.RoleUser:
			out = append(out, message{Role: "user", Content: strPtr(m.Content)})
		case llm.RoleAssistant:
			msg := message{Role: "assistant"}
			if m.Content != "" || len(m.ToolCalls) == 0 {
				msg.Content = strPtr(m.Content)
			}
			for _, tc := range m.ToolCalls {
				msg.ToolCalls = append(msg.ToolCalls, toolCall{
					ID:       tc.ID,
					Type:     "function",
					Function: function{Name: tc.Name, Arguments: string(llm.ArgsObject(tc.Arguments))},
				})
			}
			out = append(out, msg)
		case llm.RoleTool:
			content := m.Content
			if m.IsError {
				content = "ERROR: " + content
			}
			out = append(out, message{Role: "tool", ToolCallID: m.ToolCallID, Content: strPtr(content)})
		}
	}
	return out
}

// Generate envia uma requisição Chat Completions.
func (c *Client) Generate(ctx context.Context, req llm.ChatRequest) (llm.ChatResult, error) {
	// O OpenRouter também documenta max_completion_tokens (max_tokens está obsoleto).
	body := request{Model: req.Model, Messages: convertMessages(req.System, req.Messages), MaxCompletionTokens: req.MaxOutputTokens}
	for _, t := range req.Tools {
		var d toolDef
		d.Type = "function"
		d.Function.Name = t.Name
		d.Function.Description = t.Description
		d.Function.Parameters = t.Parameters
		body.Tools = append(body.Tools, d)
	}
	var out response
	if err := llm.DoJSON(ctx, c.cfg, http.MethodPost, c.cfg.BaseURL+"/chat/completions", c.headers(), body, &out); err != nil {
		return llm.ChatResult{}, err
	}
	if len(out.Choices) == 0 {
		return llm.ChatResult{}, &llm.ProviderError{Kind: c.cfg.Kind, Message: "response has no choices"}
	}
	choice := out.Choices[0]
	msg := llm.Message{Role: llm.RoleAssistant}
	if choice.Message.Content != nil {
		msg.Content = *choice.Message.Content
	}
	for i, tc := range choice.Message.ToolCalls {
		if tc.Type != "" && tc.Type != "function" {
			continue // ex.: ferramentas "custom", que este plugin nunca oferece
		}
		id := tc.ID
		if id == "" {
			id = fmt.Sprintf("call_%d", i)
		}
		msg.ToolCalls = append(msg.ToolCalls, llm.ToolCall{ID: id, Name: tc.Function.Name, Arguments: llm.ArgsObject(json.RawMessage(tc.Function.Arguments))})
	}
	return llm.ChatResult{
		Message:    msg,
		Usage:      llm.Usage{InputTokens: out.Usage.PromptTokens, OutputTokens: out.Usage.CompletionTokens},
		StopReason: choice.FinishReason,
	}, nil
}

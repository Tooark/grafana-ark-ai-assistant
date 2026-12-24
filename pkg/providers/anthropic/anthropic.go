// Package anthropic implementa o adaptador da Messages API da Anthropic.
package anthropic

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"

	"github.com/tooark/arkaiassistant/pkg/llm"
)

// DefaultBaseURL é o endpoint público da API da Anthropic.
const DefaultBaseURL = "https://api.anthropic.com"

const apiVersion = "2023-06-01"

// Client fala com a Messages API da Anthropic.
type Client struct {
	cfg llm.Config
}

// New retorna um cliente; BaseURL vazio significa a API pública.
func New(cfg llm.Config) *Client {
	if cfg.BaseURL == "" {
		cfg.BaseURL = DefaultBaseURL
	}
	cfg.BaseURL = strings.TrimRight(cfg.BaseURL, "/")
	cfg.Kind = llm.KindAnthropic
	return &Client{cfg: cfg}
}

func (c *Client) headers() map[string]string {
	return map[string]string{
		"x-api-key":         c.cfg.APIKey,
		"anthropic-version": apiVersion,
	}
}

// ListModels retorna os modelos disponíveis para a chave de API.
func (c *Client) ListModels(ctx context.Context) ([]llm.Model, error) {
	var out struct {
		Data []struct {
			ID          string `json:"id"`
			DisplayName string `json:"display_name"`
		} `json:"data"`
	}
	if err := llm.DoJSON(ctx, c.cfg, http.MethodGet, c.cfg.BaseURL+"/v1/models?limit=1000", c.headers(), nil, &out); err != nil {
		return nil, err
	}
	models := make([]llm.Model, 0, len(out.Data))
	for _, m := range out.Data {
		models = append(models, llm.Model{ID: m.ID, Name: m.DisplayName})
	}
	return models, nil
}

type block struct {
	Type      string          `json:"type"`
	Text      string          `json:"text,omitempty"`
	ID        string          `json:"id,omitempty"`
	Name      string          `json:"name,omitempty"`
	Input     json.RawMessage `json:"input,omitempty"`
	ToolUseID string          `json:"tool_use_id,omitempty"`
	Content   string          `json:"content,omitempty"`
	IsError   bool            `json:"is_error,omitempty"`
}

type message struct {
	Role    string  `json:"role"`
	Content []block `json:"content"`
}

type tool struct {
	Name        string          `json:"name"`
	Description string          `json:"description"`
	InputSchema json.RawMessage `json:"input_schema"`
}

type request struct {
	Model     string    `json:"model"`
	MaxTokens int       `json:"max_tokens"`
	System    string    `json:"system,omitempty"`
	Messages  []message `json:"messages"`
	Tools     []tool    `json:"tools,omitempty"`
}

type response struct {
	Content    []block `json:"content"`
	StopReason string  `json:"stop_reason"`
	Usage      struct {
		InputTokens  int `json:"input_tokens"`
		OutputTokens int `json:"output_tokens"`
	} `json:"usage"`
}

// convertMessages mapeia mensagens neutras para mensagens da Anthropic.
// Resultados de ferramenta viram blocos tool_result em um turno do usuário, e
// turnos consecutivos com o mesmo papel são fundidos, pois a API exige papéis
// alternados.
func convertMessages(in []llm.Message) []message {
	var out []message
	appendBlocks := func(role string, blocks []block) {
		if len(blocks) == 0 {
			return
		}
		if n := len(out); n > 0 && out[n-1].Role == role {
			out[n-1].Content = append(out[n-1].Content, blocks...)
			return
		}
		out = append(out, message{Role: role, Content: blocks})
	}
	for _, m := range in {
		switch m.Role {
		case llm.RoleUser:
			if m.Content != "" {
				appendBlocks("user", []block{{Type: "text", Text: m.Content}})
			}
		case llm.RoleAssistant:
			var blocks []block
			if m.Content != "" {
				blocks = append(blocks, block{Type: "text", Text: m.Content})
			}
			for _, tc := range m.ToolCalls {
				blocks = append(blocks, block{Type: "tool_use", ID: tc.ID, Name: tc.Name, Input: llm.ArgsObject(tc.Arguments)})
			}
			appendBlocks("assistant", blocks)
		case llm.RoleTool:
			content := m.Content
			if content == "" {
				content = "(empty result)"
			}
			appendBlocks("user", []block{{Type: "tool_result", ToolUseID: m.ToolCallID, Content: content, IsError: m.IsError}})
		}
	}
	return out
}

// Generate envia uma requisição à Messages API.
func (c *Client) Generate(ctx context.Context, req llm.ChatRequest) (llm.ChatResult, error) {
	body := request{
		Model:     req.Model,
		MaxTokens: req.MaxOutputTokens,
		System:    req.System,
		Messages:  convertMessages(req.Messages),
	}
	for _, t := range req.Tools {
		body.Tools = append(body.Tools, tool{Name: t.Name, Description: t.Description, InputSchema: t.Parameters})
	}
	var out response
	if err := llm.DoJSON(ctx, c.cfg, http.MethodPost, c.cfg.BaseURL+"/v1/messages", c.headers(), body, &out); err != nil {
		return llm.ChatResult{}, err
	}
	msg := llm.Message{Role: llm.RoleAssistant}
	var text []string
	for _, b := range out.Content {
		switch b.Type {
		case "text":
			text = append(text, b.Text)
		case "tool_use":
			msg.ToolCalls = append(msg.ToolCalls, llm.ToolCall{ID: b.ID, Name: b.Name, Arguments: llm.ArgsObject(b.Input)})
		}
	}
	msg.Content = strings.Join(text, "\n\n")
	return llm.ChatResult{
		Message:    msg,
		Usage:      llm.Usage{InputTokens: out.Usage.InputTokens, OutputTokens: out.Usage.OutputTokens},
		StopReason: out.StopReason,
	}, nil
}

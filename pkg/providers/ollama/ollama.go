// Package ollama implementa o adaptador de /api/chat do Ollama.
package ollama

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"

	"github.com/grafana/grafana-plugin-sdk-go/backend/log"

	"github.com/tooark/arkaiassistant/pkg/llm"
)

// Client fala com um servidor Ollama. O plugin nunca instala nem inicia o
// Ollama; BaseURL precisa apontar para um servidor que o administrador opera.
type Client struct {
	cfg llm.Config
}

// New retorna um cliente. BaseURL é obrigatório e validado pelo chamador.
func New(cfg llm.Config) *Client {
	cfg.BaseURL = strings.TrimRight(cfg.BaseURL, "/")
	cfg.Kind = llm.KindOllama
	return &Client{cfg: cfg}
}

func (c *Client) headers() map[string]string {
	if c.cfg.APIKey == "" {
		return nil
	}
	// Para Ollama atrás de um proxy reverso com autenticação.
	return map[string]string{"Authorization": "Bearer " + c.cfg.APIKey}
}

// ListModels retorna os modelos disponíveis localmente (GET /api/tags).
func (c *Client) ListModels(ctx context.Context) ([]llm.Model, error) {
	var out struct {
		Models []struct {
			Name  string `json:"name"`
			Model string `json:"model"`
		} `json:"models"`
	}
	if err := llm.DoJSON(ctx, c.cfg, http.MethodGet, c.cfg.BaseURL+"/api/tags", c.headers(), nil, &out); err != nil {
		return nil, err
	}
	models := make([]llm.Model, 0, len(out.Models))
	for _, m := range out.Models {
		id := m.Model
		if id == "" {
			id = m.Name
		}
		models = append(models, llm.Model{ID: id, Name: m.Name})
	}
	return models, nil
}

// cloudHost é o serviço de nuvem do Ollama, que fala a mesma API.
const cloudHost = "ollama.com"

// isCloudName reconhece os nomes que um servidor Ollama repassa ao serviço de
// nuvem: "modelo:cloud" e "modelo:tag-cloud".
func isCloudName(model string) bool {
	tag := strings.ToLower(strings.TrimSpace(model[strings.LastIndex(model, ":")+1:]))
	return strings.Contains(model, ":") && (tag == "cloud" || strings.HasSuffix(tag, "-cloud"))
}

// RunsLocally implementa llm.LocalRunner. Um servidor Ollama também repassa
// modelos a um serviço de nuvem, e um deles pode ter qualquer nome, porque o
// dono do servidor pode copiá-lo: só o servidor sabe (POST /api/show).
func (c *Client) RunsLocally(ctx context.Context, model string) bool {
	u, err := url.Parse(c.cfg.BaseURL)
	if err != nil {
		return false
	}
	host := strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")
	if host == cloudHost || strings.HasSuffix(host, "."+cloudHost) || isCloudName(model) {
		return false
	}
	var out struct {
		RemoteHost  string `json:"remote_host"`
		RemoteModel string `json:"remote_model"`
	}
	body := map[string]string{"model": model}
	if err := llm.DoJSON(ctx, c.cfg, http.MethodPost, c.cfg.BaseURL+"/api/show", c.headers(), body, &out); err != nil {
		reason := "invalid answer"
		var pe *llm.ProviderError
		if errors.As(err, &pe) {
			reason = pe.LogText()
		}
		log.DefaultLogger.FromContext(ctx).Warn("Ollama did not say where the model runs, so it is treated as a cloud model", "error", reason)
		return false
	}
	return out.RemoteHost == "" && out.RemoteModel == ""
}

type function struct {
	Name      string          `json:"name"`
	Arguments json.RawMessage `json:"arguments"`
}

type toolCall struct {
	ID       string   `json:"id,omitempty"`
	Function function `json:"function"`
}

type message struct {
	Role      string     `json:"role"`
	Content   string     `json:"content"`
	ToolCalls []toolCall `json:"tool_calls,omitempty"`
	ToolName  string     `json:"tool_name,omitempty"`
}

type toolDef struct {
	Type     string `json:"type"`
	Function struct {
		Name        string          `json:"name"`
		Description string          `json:"description"`
		Parameters  json.RawMessage `json:"parameters"`
	} `json:"function"`
}

// temperature é baixa porque o assistente escolhe ferramentas e cita números:
// com o padrão do servidor, modelos pequenos respondem à mesma pergunta de um
// jeito diferente a cada vez.
const temperature = 0.2

type options struct {
	NumPredict int `json:"num_predict,omitempty"`
	// NumCtx importa: muitos servidores Ollama carregam modelos com 4096 tokens,
	// que um único dashboard consegue encher, e então descartam as mensagens mais
	// antigas em silêncio.
	NumCtx      int     `json:"num_ctx,omitempty"`
	Temperature float64 `json:"temperature"`
}

type request struct {
	Model    string    `json:"model"`
	Messages []message `json:"messages"`
	Tools    []toolDef `json:"tools,omitempty"`
	Stream   bool      `json:"stream"`
	Options  options   `json:"options"`
}

type response struct {
	Message         message `json:"message"`
	DoneReason      string  `json:"done_reason"`
	PromptEvalCount int     `json:"prompt_eval_count"`
	EvalCount       int     `json:"eval_count"`
}

func convertMessages(system string, in []llm.Message) []message {
	var out []message
	if system != "" {
		out = append(out, message{Role: "system", Content: system})
	}
	for _, m := range in {
		switch m.Role {
		case llm.RoleUser:
			out = append(out, message{Role: "user", Content: m.Content})
		case llm.RoleAssistant:
			msg := message{Role: "assistant", Content: m.Content}
			for _, tc := range m.ToolCalls {
				msg.ToolCalls = append(msg.ToolCalls, toolCall{Function: function{Name: tc.Name, Arguments: llm.ArgsObject(tc.Arguments)}})
			}
			out = append(out, msg)
		case llm.RoleTool:
			content := m.Content
			if m.IsError {
				content = "ERROR: " + content
			}
			out = append(out, message{Role: "tool", Content: content, ToolName: m.ToolName})
		}
	}
	return out
}

// Generate envia uma requisição de chat sem streaming.
func (c *Client) Generate(ctx context.Context, req llm.ChatRequest) (llm.ChatResult, error) {
	body := request{Model: req.Model, Messages: convertMessages(req.System, req.Messages), Stream: false}
	body.Options = options{NumPredict: req.MaxOutputTokens, NumCtx: req.ContextTokens, Temperature: temperature}
	for _, t := range req.Tools {
		var d toolDef
		d.Type = "function"
		d.Function.Name = t.Name
		d.Function.Description = t.Description
		d.Function.Parameters = t.Parameters
		body.Tools = append(body.Tools, d)
	}
	var out response
	if err := llm.DoJSON(ctx, c.cfg, http.MethodPost, c.cfg.BaseURL+"/api/chat", c.headers(), body, &out); err != nil {
		return llm.ChatResult{}, err
	}
	msg := llm.Message{Role: llm.RoleAssistant, Content: out.Message.Content}
	for i, tc := range out.Message.ToolCalls {
		id := tc.ID
		if id == "" {
			id = fmt.Sprintf("ollama_call_%d", i)
		}
		msg.ToolCalls = append(msg.ToolCalls, llm.ToolCall{ID: id, Name: tc.Function.Name, Arguments: llm.ArgsObject(tc.Function.Arguments)})
	}
	return llm.ChatResult{
		Message:    msg,
		Usage:      llm.Usage{InputTokens: out.PromptEvalCount, OutputTokens: out.EvalCount},
		StopReason: out.DoneReason,
	}, nil
}

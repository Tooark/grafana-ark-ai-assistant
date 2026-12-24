// Package gemini implementa o adaptador de generateContent do Google Gemini.
package gemini

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"

	"github.com/tooark/arkaiassistant/pkg/llm"
)

// DefaultBaseURL é o endpoint público da API do Gemini.
const DefaultBaseURL = "https://generativelanguage.googleapis.com/v1beta"

// Client fala com a API do Gemini.
type Client struct {
	cfg llm.Config
}

// New retorna um cliente; BaseURL vazio significa a API pública.
func New(cfg llm.Config) *Client {
	if cfg.BaseURL == "" {
		cfg.BaseURL = DefaultBaseURL
	}
	cfg.BaseURL = strings.TrimRight(cfg.BaseURL, "/")
	cfg.Kind = llm.KindGemini
	return &Client{cfg: cfg}
}

func (c *Client) headers() map[string]string {
	return map[string]string{"x-goog-api-key": c.cfg.APIKey}
}

// ListModels retorna os modelos que suportam generateContent.
func (c *Client) ListModels(ctx context.Context) ([]llm.Model, error) {
	var out struct {
		Models []struct {
			Name                       string   `json:"name"`
			DisplayName                string   `json:"displayName"`
			SupportedGenerationMethods []string `json:"supportedGenerationMethods"`
		} `json:"models"`
	}
	if err := llm.DoJSON(ctx, c.cfg, http.MethodGet, c.cfg.BaseURL+"/models?pageSize=1000", c.headers(), nil, &out); err != nil {
		return nil, err
	}
	var models []llm.Model
	for _, m := range out.Models {
		for _, method := range m.SupportedGenerationMethods {
			if method == "generateContent" {
				models = append(models, llm.Model{ID: strings.TrimPrefix(m.Name, "models/"), Name: m.DisplayName})
				break
			}
		}
	}
	return models, nil
}

type functionCall struct {
	ID   string          `json:"id,omitempty"`
	Name string          `json:"name"`
	Args json.RawMessage `json:"args,omitempty"`
}

type functionResponse struct {
	ID       string         `json:"id,omitempty"`
	Name     string         `json:"name"`
	Response map[string]any `json:"response"`
}

type part struct {
	Text             string            `json:"text,omitempty"`
	FunctionCall     *functionCall     `json:"functionCall,omitempty"`
	FunctionResponse *functionResponse `json:"functionResponse,omitempty"`
	ThoughtSignature string            `json:"thoughtSignature,omitempty"`
	Thought          bool              `json:"thought,omitempty"`
}

type content struct {
	Role  string `json:"role,omitempty"`
	Parts []part `json:"parts"`
}

type functionDeclaration struct {
	Name        string          `json:"name"`
	Description string          `json:"description"`
	Parameters  json.RawMessage `json:"parameters"`
}

type toolDef struct {
	FunctionDeclarations []functionDeclaration `json:"functionDeclarations"`
}

type request struct {
	Contents          []content `json:"contents"`
	SystemInstruction *content  `json:"systemInstruction,omitempty"`
	Tools             []toolDef `json:"tools,omitempty"`
	GenerationConfig  struct {
		MaxOutputTokens int `json:"maxOutputTokens,omitempty"`
	} `json:"generationConfig"`
}

type response struct {
	Candidates []struct {
		Content      content `json:"content"`
		FinishReason string  `json:"finishReason"`
	} `json:"candidates"`
	PromptFeedback *struct {
		BlockReason string `json:"blockReason"`
	} `json:"promptFeedback"`
	UsageMetadata struct {
		PromptTokenCount     int `json:"promptTokenCount"`
		CandidatesTokenCount int `json:"candidatesTokenCount"`
	} `json:"usageMetadata"`
}

// meta é o que guardamos em ToolCall.ProviderMeta para reconstruir o turno
// depois.
type meta struct {
	ID               string `json:"id,omitempty"`
	ThoughtSignature string `json:"thoughtSignature,omitempty"`
}

// noSignature é o valor documentado pelo Google para chamadas que o próprio
// Gemini não fez (foi o plugin, ou outro modelo mais cedo na conversa). Sem
// ele, os modelos mais novos respondem HTTP 400.
const noSignature = "skip_thought_signature_validator"

func decodeMeta(raw json.RawMessage) meta {
	var m meta
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &m)
	}
	return m
}

func convertMessages(in []llm.Message) []content {
	// Mapeia os IDs de chamada de ferramenta para os IDs de function call do
	// lado do provider, que podem vir vazios em modelos que não os retornam.
	providerIDs := map[string]string{}
	var out []content
	appendParts := func(role string, parts []part) {
		if len(parts) == 0 {
			return
		}
		if n := len(out); n > 0 && out[n-1].Role == role {
			out[n-1].Parts = append(out[n-1].Parts, parts...)
			return
		}
		out = append(out, content{Role: role, Parts: parts})
	}
	for _, m := range in {
		switch m.Role {
		case llm.RoleUser:
			if m.Content != "" {
				appendParts("user", []part{{Text: m.Content}})
			}
		case llm.RoleAssistant:
			var parts []part
			if m.Content != "" {
				parts = append(parts, part{Text: m.Content})
			}
			for i, tc := range m.ToolCalls {
				md := decodeMeta(tc.ProviderMeta)
				if i == 0 && len(tc.ProviderMeta) == 0 {
					md.ThoughtSignature = noSignature
				}
				providerIDs[tc.ID] = md.ID
				parts = append(parts, part{
					FunctionCall:     &functionCall{ID: md.ID, Name: tc.Name, Args: llm.ArgsObject(tc.Arguments)},
					ThoughtSignature: md.ThoughtSignature,
				})
			}
			appendParts("model", parts)
		case llm.RoleTool:
			key := "result"
			if m.IsError {
				key = "error"
			}
			appendParts("user", []part{{FunctionResponse: &functionResponse{
				ID:       providerIDs[m.ToolCallID],
				Name:     m.ToolName,
				Response: map[string]any{key: m.Content},
			}}})
		}
	}
	return out
}

// Generate envia uma requisição generateContent.
func (c *Client) Generate(ctx context.Context, req llm.ChatRequest) (llm.ChatResult, error) {
	body := request{Contents: convertMessages(req.Messages)}
	body.GenerationConfig.MaxOutputTokens = req.MaxOutputTokens
	if req.System != "" {
		body.SystemInstruction = &content{Parts: []part{{Text: req.System}}}
	}
	if len(req.Tools) > 0 {
		var decls []functionDeclaration
		for _, t := range req.Tools {
			decls = append(decls, functionDeclaration{Name: t.Name, Description: t.Description, Parameters: t.Parameters})
		}
		body.Tools = []toolDef{{FunctionDeclarations: decls}}
	}
	endpoint := fmt.Sprintf("%s/models/%s:generateContent", c.cfg.BaseURL, url.PathEscape(strings.TrimPrefix(req.Model, "models/")))
	var out response
	if err := llm.DoJSON(ctx, c.cfg, http.MethodPost, endpoint, c.headers(), body, &out); err != nil {
		return llm.ChatResult{}, err
	}
	if len(out.Candidates) == 0 {
		failure := &llm.ProviderError{Kind: llm.KindGemini, Message: "response has no candidates"}
		if out.PromptFeedback != nil && out.PromptFeedback.BlockReason != "" {
			failure.Message, failure.Detail = "prompt blocked", out.PromptFeedback.BlockReason
		}
		return llm.ChatResult{}, failure
	}
	cand := out.Candidates[0]
	msg := llm.Message{Role: llm.RoleAssistant}
	var text []string
	for i, p := range cand.Content.Parts {
		switch {
		case p.FunctionCall != nil:
			id := p.FunctionCall.ID
			if id == "" {
				id = fmt.Sprintf("gemini_call_%d", i)
			}
			md, _ := json.Marshal(meta{ID: p.FunctionCall.ID, ThoughtSignature: p.ThoughtSignature})
			msg.ToolCalls = append(msg.ToolCalls, llm.ToolCall{
				ID:           id,
				Name:         p.FunctionCall.Name,
				Arguments:    llm.ArgsObject(p.FunctionCall.Args),
				ProviderMeta: md,
			})
		case p.Thought:
			// Resumos de pensamento não fazem parte da resposta.
		case p.Text != "":
			text = append(text, p.Text)
		}
	}
	msg.Content = strings.Join(text, "")
	return llm.ChatResult{
		Message:    msg,
		Usage:      llm.Usage{InputTokens: out.UsageMetadata.PromptTokenCount, OutputTokens: out.UsageMetadata.CandidatesTokenCount},
		StopReason: cand.FinishReason,
	}, nil
}

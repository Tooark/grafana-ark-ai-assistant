// Package providers constrói adaptadores de provider a partir de uma
// configuração neutra.
package providers

import (
	"fmt"

	"github.com/tooark/arkaiassistant/pkg/llm"
	"github.com/tooark/arkaiassistant/pkg/providers/anthropic"
	"github.com/tooark/arkaiassistant/pkg/providers/gemini"
	"github.com/tooark/arkaiassistant/pkg/providers/ollama"
	"github.com/tooark/arkaiassistant/pkg/providers/openai"
)

// New retorna o adaptador para cfg.Kind.
func New(cfg llm.Config) (llm.Provider, error) {
	if cfg.HTTPClient == nil {
		return nil, fmt.Errorf("provider %s: missing HTTP client", cfg.Kind)
	}
	if cfg.Kind.RequiresAPIKey() && cfg.APIKey == "" {
		return nil, fmt.Errorf("provider %s: API key is not configured", cfg.Kind)
	}
	switch cfg.Kind {
	case llm.KindAnthropic:
		return anthropic.New(cfg), nil
	case llm.KindOpenAI, llm.KindOpenRouter:
		return openai.New(cfg), nil
	case llm.KindGemini:
		return gemini.New(cfg), nil
	case llm.KindOllama:
		if cfg.BaseURL == "" {
			return nil, fmt.Errorf("provider ollama: base URL is required")
		}
		return ollama.New(cfg), nil
	default:
		return nil, fmt.Errorf("unsupported provider kind %q", cfg.Kind)
	}
}

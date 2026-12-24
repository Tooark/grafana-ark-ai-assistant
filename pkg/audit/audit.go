// Package audit grava eventos de auditoria estruturados no log do plugin do
// Grafana. Os eventos nunca contêm prompts, respostas, payloads de ferramentas
// nem segredos.
package audit

import (
	"context"
	"strings"

	"github.com/grafana/grafana-plugin-sdk-go/backend/log"
)

// Event é uma ação auditável.
type Event struct {
	Action       string // ex.: chat, personal_provider.seal, provider.test
	Decision     string // allow ou deny
	Reason       string
	OrgID        int64
	Login        string
	ProfileID    string
	ProviderKind string
	Model        string
	ToolCalls    []string
	LatencyMs    int64
	InputTokens  int
	OutputTokens int
}

// maxField limita o tamanho de cada texto de um evento.
const maxField = 200

// Log emite o evento no nível info (eventos deny, no nível warn).
func Log(ctx context.Context, e Event) {
	args := []any{
		"audit", true,
		"action", e.Action,
		"decision", e.Decision,
		"orgId", e.OrgID,
		"login", e.Login,
	}
	add := func(k string, v any, present bool) {
		if present {
			// Vários destes vêm da requisição: um usuário não pode conseguir gravar linhas de log
			// enormes.
			if s, ok := v.(string); ok && len(s) > maxField {
				v = s[:maxField] + "…"
			}
			args = append(args, k, v)
		}
	}
	add("reason", e.Reason, e.Reason != "")
	add("profileId", e.ProfileID, e.ProfileID != "")
	add("providerKind", e.ProviderKind, e.ProviderKind != "")
	add("model", e.Model, e.Model != "")
	add("toolCalls", strings.Join(e.ToolCalls, ","), len(e.ToolCalls) > 0)
	add("latencyMs", e.LatencyMs, e.LatencyMs > 0)
	add("inputTokens", e.InputTokens, e.InputTokens > 0)
	add("outputTokens", e.OutputTokens, e.OutputTokens > 0)
	logger := log.DefaultLogger.FromContext(ctx)
	if e.Decision == "deny" {
		logger.Warn("audit", args...)
		return
	}
	logger.Info("audit", args...)
}

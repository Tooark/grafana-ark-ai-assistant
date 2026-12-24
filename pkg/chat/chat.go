// Package chat executa um passo de uma conversa: valida o histórico enviado
// pelo navegador, chama o provider e confere as chamadas de ferramenta que ele
// retorna.
//
// O backend não guarda estado. O navegador mantém o histórico, executa as
// chamadas de ferramenta permitidas com a sessão do próprio usuário no Grafana
// e envia os resultados de volta na requisição seguinte. Um usuário só
// consegue adulterar a própria conversa, e não ganha nada que o Grafana já
// não mostraria a ele.
package chat

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/tooark/arkaiassistant/pkg/llm"
	"github.com/tooark/arkaiassistant/pkg/tools"
)

// Limites de entrada.
const (
	MaxMessages        = 100
	MaxMessageBytes    = 32 << 10
	MaxToolResultBytes = 16 << 10
	MaxTotalBytes      = 512 << 10
	MaxToolCallsPerMsg = 10
)

var modelPattern = regexp.MustCompile(`^[A-Za-z0-9._:/@+\-]{1,200}$`)

// ValidModel informa se um ID de modelo é bem formado.
func ValidModel(m string) bool { return modelPattern.MatchString(m) }

// ToolDecision diz ao navegador se ele pode executar uma chamada de ferramenta.
type ToolDecision struct {
	llm.ToolCall
	Allowed bool   `json:"allowed"`
	Reason  string `json:"reason,omitempty"`
}

// Screen é o dashboard que o usuário está vendo. Guarda apenas
// identificadores: títulos e valores de variáveis são escritos por outras
// pessoas e não seriam seguros no prompt de sistema. O próprio navegador
// aplica o intervalo de tempo e as variáveis.
type Screen struct {
	DashboardUID string `json:"dashboardUid"`
	PanelID      int    `json:"panelId,omitempty"`
}

// Validate confere uma tela enviada pelo navegador.
func (s *Screen) Validate() error {
	if s != nil && (!tools.ValidUID(s.DashboardUID) || s.PanelID < 0) {
		return invalid("invalid screen")
	}
	return nil
}

// Input é um passo do chat.
type Input struct {
	Model           string
	Messages        []llm.Message
	Tools           []tools.Tool
	MaxToolRounds   int
	MaxOutputTokens int
	// ContextTokens é a janela de contexto do modelo quando o plugin a
	// controla (Ollama). 0 significa que o provider gerencia a sua.
	ContextTokens int
	// DataWithheld diz ao modelo que a política ocultou as ferramentas de
	// dados.
	DataWithheld bool
	// Screen é nil quando o usuário não está em um dashboard.
	Screen *Screen
	// Instruções do administrador, para o prompt de sistema.
	Instructions string
	Now          time.Time
}

// Output é o resultado de um passo do chat.
type Output struct {
	Message          llm.Message    `json:"message"`
	ToolCalls        []ToolDecision `json:"toolCalls"`
	Usage            llm.Usage      `json:"usage"`
	StopReason       string         `json:"stopReason,omitempty"`
	ToolsOffered     []string       `json:"toolsOffered"`
	ToolLimitReached bool           `json:"toolLimitReached,omitempty"`
	// UnverifiedValues são medições na resposta que nenhuma ferramenta
	// retornou e que não são aritmética sobre valores retornados.
	UnverifiedValues []string `json:"unverifiedValues,omitempty"`
}

// ValidationError é um erro do cliente na conversa enviada.
type ValidationError struct{ Msg string }

func (e *ValidationError) Error() string { return e.Msg }

func invalid(format string, args ...any) error {
	return &ValidationError{Msg: fmt.Sprintf(format, args...)}
}

func truncate(s string, max int) string {
	if len(s) <= max {
		return s
	}
	cut := max
	for cut > 0 && !utf8.RuneStart(s[cut]) {
		cut--
	}
	return s[:cut] + "\n…[truncated]"
}

// Sanitize valida o histórico e retorna uma cópia com os resultados de
// ferramenta grandes demais truncados. Cada chamada de ferramenta precisa ser
// respondida por exatamente um resultado de ferramenta antes do próximo turno
// do usuário ou do assistente.
func Sanitize(in []llm.Message) ([]llm.Message, error) {
	if len(in) == 0 {
		return nil, invalid("conversation is empty")
	}
	if len(in) > MaxMessages {
		return nil, invalid("conversation has more than %d messages; start a new one", MaxMessages)
	}
	out := make([]llm.Message, 0, len(in))
	total := 0
	pending := map[string]string{} // ID da chamada de ferramenta sem resposta -> nome
	for i, m := range in {
		switch m.Role {
		case llm.RoleUser:
			if len(pending) > 0 {
				return nil, invalid("message %d: tool calls were not answered", i)
			}
			if strings.TrimSpace(m.Content) == "" {
				return nil, invalid("message %d: empty user message", i)
			}
			if len(m.Content) > MaxMessageBytes {
				return nil, invalid("message %d is too long", i)
			}
			m = llm.Message{Role: llm.RoleUser, Content: m.Content}
		case llm.RoleAssistant:
			if len(pending) > 0 {
				return nil, invalid("message %d: tool calls were not answered", i)
			}
			if len(m.ToolCalls) > MaxToolCallsPerMsg {
				return nil, invalid("message %d has too many tool calls", i)
			}
			m.Content = truncate(m.Content, MaxMessageBytes)
			for _, tc := range m.ToolCalls {
				if tc.ID == "" || tc.Name == "" {
					return nil, invalid("message %d: tool call without id or name", i)
				}
				if _, dup := pending[tc.ID]; dup {
					return nil, invalid("message %d: duplicate tool call id", i)
				}
				pending[tc.ID] = tc.Name
			}
			m = llm.Message{Role: llm.RoleAssistant, Content: m.Content, ToolCalls: m.ToolCalls}
		case llm.RoleTool:
			name, ok := pending[m.ToolCallID]
			if !ok {
				return nil, invalid("message %d: tool result does not match a pending tool call", i)
			}
			delete(pending, m.ToolCallID)
			m = llm.Message{
				Role:       llm.RoleTool,
				ToolCallID: m.ToolCallID,
				ToolName:   name,
				Content:    truncate(m.Content, MaxToolResultBytes),
				IsError:    m.IsError,
			}
		default:
			return nil, invalid("message %d: invalid role", i)
		}
		total += len(m.Content)
		if total > MaxTotalBytes {
			return nil, invalid("conversation is too large; start a new one")
		}
		out = append(out, m)
	}
	if len(pending) > 0 {
		return nil, invalid("the last tool calls were not answered")
	}
	if last := out[len(out)-1].Role; last != llm.RoleUser && last != llm.RoleTool {
		return nil, invalid("conversation must end with a user message or tool results")
	}
	return out, nil
}

// toolRounds conta os turnos do assistente com chamadas de ferramenta desde
// a última mensagem do usuário.
func toolRounds(msgs []llm.Message) int {
	n := 0
	for i := len(msgs) - 1; i >= 0; i-- {
		if msgs[i].Role == llm.RoleUser {
			break
		}
		if msgs[i].Role == llm.RoleAssistant && len(msgs[i].ToolCalls) > 0 {
			n++
		}
	}
	return n
}

// Run executa um passo do chat usando provider.
func Run(ctx context.Context, provider llm.Provider, in Input) (Output, error) {
	if !ValidModel(in.Model) {
		return Output{}, invalid("invalid model id")
	}
	msgs, err := Sanitize(in.Messages)
	if err != nil {
		return Output{}, err
	}
	if err := in.Screen.Validate(); err != nil {
		return Output{}, err
	}
	offered := withoutUnasked(in.Tools, msgs)
	limitReached := false
	if len(offered) > 0 && toolRounds(msgs) >= in.MaxToolRounds {
		offered, limitReached = nil, true
	}
	if call := readScreenPanel(in.Screen, offered, msgs); call != nil {
		return *call, nil
	}
	req := llm.ChatRequest{
		Model: in.Model,
		System: SystemPrompt(PromptInput{
			Instructions: in.Instructions,
			Now:          in.Now, Offered: offered, LimitReached: limitReached, DataWithheld: in.DataWithheld && len(offered) > 0,
			Language: conversationLanguage(msgs), Screen: in.Screen,
		}),
		Messages:        msgs,
		MaxOutputTokens: in.MaxOutputTokens,
		ContextTokens:   in.ContextTokens,
	}
	allowed := map[string]bool{}
	out := Output{ToolsOffered: []string{}, ToolCalls: []ToolDecision{}, ToolLimitReached: limitReached}
	for _, t := range offered {
		req.Tools = append(req.Tools, t.Spec)
		allowed[t.Spec.Name] = true
		out.ToolsOffered = append(out.ToolsOffered, t.Spec.Name)
	}
	if in.ContextTokens > 0 {
		req.MaxOutputTokens = outputReserve(in.ContextTokens, in.MaxOutputTokens)
		budget := in.ContextTokens - req.MaxOutputTokens - estimateTokens(len(req.System))
		for _, t := range req.Tools {
			budget -= estimateTokens(len(t.Description) + len(t.Parameters))
		}
		req.Messages = fitContext(msgs, budget)
	}
	res, err := provider.Generate(ctx, req)
	if err != nil {
		return Output{}, err
	}
	useWrittenCalls(&res, allowed)
	if len(offered) > 0 && len(res.Message.ToolCalls) == 0 {
		known := msgs
		if in.Instructions != "" {
			// Valores e links que estão nas instruções não são inventados.
			known = append([]llm.Message{{Role: llm.RoleUser, Content: in.Instructions}}, msgs...)
		}
		res, out.UnverifiedValues = review(ctx, provider, req, res, known, offered, in.Screen)
		if useWrittenCalls(&res, allowed) {
			out.UnverifiedValues = nil
		}
	}
	if len(res.Message.ToolCalls) > MaxToolCallsPerMsg {
		res.Message.ToolCalls = res.Message.ToolCalls[:MaxToolCallsPerMsg]
	}
	seen := map[string]bool{}
	for i := range res.Message.ToolCalls {
		tc := &res.Message.ToolCalls[i]
		*tc = tools.Normalize(*tc)
		if tc.ID == "" || seen[tc.ID] {
			tc.ID = fmt.Sprintf("call_%d_%d", len(msgs), i)
		}
		seen[tc.ID] = true
		d := ToolDecision{ToolCall: *tc, Allowed: true}
		if err := tools.Validate(*tc, allowed); err != nil {
			d.Allowed, d.Reason = false, err.Error()
		}
		out.ToolCalls = append(out.ToolCalls, d)
	}
	res.Message.Content = cleanLinks(res.Message.Content, msgs)
	out.Message = res.Message
	out.Usage = res.Usage
	out.StopReason = res.StopReason
	return out, nil
}

// readScreenPanel responde a uma pergunta sobre o painel aberto com o único
// passo que está sempre certo: ler esse painel. Modelos menores costumam
// procurar em outro lugar, e nenhum modelo precisa ser consultado, então isso
// também economiza uma requisição.
func readScreenPanel(screen *Screen, offered []tools.Tool, msgs []llm.Message) *Output {
	if screen == nil || screen.PanelID == 0 || msgs[len(msgs)-1].Role != llm.RoleUser {
		return nil
	}
	out := Output{ToolsOffered: []string{}}
	canRead := false
	for _, t := range offered {
		out.ToolsOffered = append(out.ToolsOffered, t.Spec.Name)
		canRead = canRead || t.Spec.Name == tools.GetPanelData
	}
	if !canRead {
		return nil
	}
	call := readPanel(*screen, msgs)
	out.Message = llm.Message{Role: llm.RoleAssistant, ToolCalls: []llm.ToolCall{call}}
	out.ToolCalls = []ToolDecision{{ToolCall: call, Allowed: true}}
	return &out
}

// readPanel é a chamada que lê um painel, feita sem consultar o modelo.
func readPanel(panel Screen, msgs []llm.Message) llm.ToolCall {
	args, _ := json.Marshal(map[string]any{"dashboardUid": panel.DashboardUID, "panelId": panel.PanelID})
	return llm.ToolCall{ID: fmt.Sprintf("screen_%d", len(msgs)), Name: tools.GetPanelData, Arguments: args}
}

// useWrittenCalls transforma em chamadas de verdade as que o modelo escreveu
// no texto. Elas passam pela mesma validação de qualquer outra chamada.
func useWrittenCalls(res *llm.ChatResult, allowed map[string]bool) bool {
	if len(allowed) == 0 || len(res.Message.ToolCalls) > 0 {
		return false
	}
	res.Message.ToolCalls = tools.WrittenCalls(res.Message.Content, allowed)
	if len(res.Message.ToolCalls) == 0 {
		return false
	}
	res.Message.Content = "" // o usuário veria JSON cru
	return true
}

// problemWith explica o que há de errado em uma resposta final, ou retorna "".
func problemWith(answer string, invented []string, history []llm.Message, offered []tools.Tool, screen *Screen) string {
	if len(invented) > 0 {
		return fmt.Sprintf("no tool returned %s with this unit, and it is not a correct calculation from returned values. Read the real value with a tool now. If no tool can provide it, leave it out, and say it could not be read if the question needs it.",
			strings.Join(invented, ", "))
	}
	if claim := unseenClaim(answer, history, screen); claim != "" {
		return claim + "."
	}
	if claimsCreation(answer, history) {
		return "no dashboard was created. You can only prepare one with " + tools.CreateDashboard + ", if you have it, and then the user creates it with the Create button under your answer. Do that, or say so."
	}
	if claimsChange(answer, history) {
		return "nothing was changed. You only prepared the change, and the user applies it with the button under your answer. Say that."
	}
	if language := conversationLanguage(history); driftsToEnglish(answer, language) {
		return "part of it is in English. Write all of it in " + language + "."
	}
	if announcesStep(answer) {
		return "it announces a step, but no tool was called. Call it now. If nothing is left to check, give the complete answer."
	}
	if pointsWithoutReading(answer, history, dataToolsOf(offered)) {
		return "it sends the user to a panel instead of reading it. If the question asks for what the panel shows, call " + tools.GetPanelData + " now."
	}
	return ""
}

func dataToolsOf(offered []tools.Tool) map[string]bool {
	names := map[string]bool{}
	for _, t := range offered {
		if t.SharesData {
			names[t.Spec.Name] = true
		}
	}
	return names
}

// review confere uma resposta final e dá ao modelo uma chance de corrigi-la,
// ou duas quando ele afirma valores sem ter lido nenhum. Retorna os valores
// que continuam sem verificação.
func review(ctx context.Context, provider llm.Provider, req llm.ChatRequest, first llm.ChatResult, history []llm.Message, offered []tools.Tool, screen *Screen) (llm.ChatResult, []string) {
	answer, invented := retry(ctx, provider, req, first, history, offered, screen)
	if len(invented) > 0 && len(answer.Message.ToolCalls) == 0 && readNothing(history, dataToolsOf(offered)) {
		return retry(ctx, provider, req, answer, history, offered, screen)
	}
	return answer, invented
}

// retry diz ao modelo o que há de errado na resposta, se houver algo. Uma
// nova tentativa que falha mantém a resposta, porque o aviso importa mais.
func retry(ctx context.Context, provider llm.Provider, req llm.ChatRequest, first llm.ChatResult, history []llm.Message, offered []tools.Tool, screen *Screen) (llm.ChatResult, []string) {
	invented := ungroundedValues(ctx, first.Message.Content, history)
	problem := problemWith(first.Message.Content, invented, history, offered, screen)
	if problem == "" {
		return first, nil
	}
	if len(invented) > 0 && readNothing(history, dataToolsOf(offered)) {
		// "The panel X shows 85%": ele achou o painel certo e pulou a leitura.
		// Esse passo não precisa de modelo.
		if panel, ok := namedPanel(first.Message.Content, history); ok && dataToolsOf(offered)[tools.GetPanelData] {
			first.Message.Content = ""
			first.Message.ToolCalls = []llm.ToolCall{readPanel(panel, history)}
			return first, nil
		}
		problem = "you have not read any value for this question, so " + strings.Join(invented, ", ") + " is made up. Do not write an answer yet: call " +
			tools.GetPanelData + ", or another tool that returns values, with the ids you already have."
	}
	again := req
	// O usuário nunca vê a primeira resposta. Se isso não for dito, os modelos
	// pedem desculpas por ela e o usuário fica sem saber do que estão falando.
	again.Messages = append(append([]llm.Message(nil), req.Messages...),
		llm.Message{Role: llm.RoleAssistant, Content: first.Message.Content},
		llm.Message{Role: llm.RoleUser, Content: "Automatic check of your draft, which the user has not seen: " + problem +
			" When you answer, write the complete answer to my question as if it were the first one. Do not mention the draft, a correction or this check."})
	second, err := provider.Generate(ctx, again)
	if err != nil || (strings.TrimSpace(second.Message.Content) == "" && len(second.Message.ToolCalls) == 0) {
		return first, invented
	}
	second.Usage.InputTokens += first.Usage.InputTokens
	second.Usage.OutputTokens += first.Usage.OutputTokens
	if len(second.Message.ToolCalls) > 0 {
		return second, nil
	}
	return second, ungroundedValues(ctx, second.Message.Content, history)
}

// IsValidation informa se err é um erro de validação do lado do cliente.
func IsValidation(err error) bool {
	var v *ValidationError
	return errors.As(err, &v)
}

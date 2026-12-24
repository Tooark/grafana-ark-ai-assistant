package chat

import (
	"github.com/tooark/arkaiassistant/pkg/llm"
)

// Os modelos servidos pelo Ollama têm uma janela de contexto fixa, e o Ollama
// descarta em silêncio as mensagens mais antigas quando uma requisição não
// cabe. Isso pode remover a própria pergunta do usuário. fitContext torna a
// escolha explícita: abre mão primeiro dos resultados antigos de ferramentas,
// depois dos turnos antigos, depois do final dos resultados atuais, e nunca
// da pergunta.

const (
	// bytesPerToken é baixo de propósito: JSON e texto que não é inglês usam
	// mais tokens por byte do que prosa em inglês.
	bytesPerToken = 3
	// messageOverhead cobre os marcadores de papel e a estrutura das chamadas
	// de ferramenta.
	messageOverhead = 8
	minResultBytes  = 400
	droppedResult   = "[Result removed to save context. Call the tool again if you still need it.]"
)

func estimateTokens(n int) int { return n/bytesPerToken + messageOverhead }

func messageTokens(m llm.Message) int {
	n := len(m.Content)
	for _, tc := range m.ToolCalls {
		n += len(tc.Name) + len(tc.Arguments)
	}
	return estimateTokens(n)
}

func totalTokens(msgs []llm.Message) int {
	n := 0
	for _, m := range msgs {
		n += messageTokens(m)
	}
	return n
}

// outputReserve é a parte de uma janela fixa reservada para a resposta.
func outputReserve(contextTokens, maxOutput int) int {
	if quarter := contextTokens / 4; maxOutput <= 0 || maxOutput > quarter {
		return quarter
	}
	return maxOutput
}

// fitContext retorna msgs reduzido a cerca de max tokens. O slice de entrada
// não é modificado.
func fitContext(msgs []llm.Message, max int) []llm.Message {
	if totalTokens(msgs) <= max {
		return msgs
	}
	out := append([]llm.Message(nil), msgs...)

	// A última mensagem do usuário e o último turno do assistente ficam
	// inteiros.
	lastUser, lastAssistant := 0, -1
	for i, m := range out {
		switch m.Role {
		case llm.RoleUser:
			lastUser = i
		case llm.RoleAssistant:
			lastAssistant = i
		}
	}

	// 1. Resultados antigos de ferramentas, os mais antigos primeiro.
	for i := 0; i < lastAssistant && totalTokens(out) > max; i++ {
		if out[i].Role == llm.RoleTool && len(out[i].Content) > len(droppedResult) {
			out[i].Content = droppedResult
		}
	}

	// 2. Turnos antigos inteiros. Cortar em uma mensagem do usuário mantém cada
	// chamada de ferramenta junto do seu resultado.
	for totalTokens(out) > max && lastUser > 0 {
		next := 1
		for next < lastUser && out[next].Role != llm.RoleUser {
			next++
		}
		out = out[next:]
		lastUser -= next
		lastAssistant -= next
	}

	// 3. Os resultados atuais de ferramentas, os mais longos primeiro.
	for totalTokens(out) > max {
		longest := -1
		for i, m := range out {
			if m.Role == llm.RoleTool && len(m.Content) > minResultBytes &&
				(longest < 0 || len(m.Content) > len(out[longest].Content)) {
				longest = i
			}
		}
		if longest < 0 {
			break
		}
		out[longest].Content = truncate(out[longest].Content, len(out[longest].Content)*3/4)
	}
	return out
}

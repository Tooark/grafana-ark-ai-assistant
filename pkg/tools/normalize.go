package tools

import (
	"encoding/json"
	"regexp"
	"strings"

	"github.com/tooark/arkaiassistant/pkg/llm"
)

// Modelos menores muitas vezes acertam quase toda a chamada: "1h" em vez de
// "now-1h", ou o schema de um argumento em volta do seu valor. Recusar uma
// chamada assim faz com que desistam da ferramenta certa, então o sentido óbvio
// é restaurado antes. O resultado ainda passa por Validate, e nada aqui
// acrescenta um argumento que o modelo não escreveu.

var bareDuration = regexp.MustCompile(`^-?([0-9]{1,4}[smhdw])$`)

// Normalize retorna a chamada com os erros comuns de formatação corrigidos.
func Normalize(call llm.ToolCall) llm.ToolCall {
	dec := json.NewDecoder(strings.NewReader(string(llm.ArgsObject(call.Arguments))))
	dec.UseNumber()
	var args map[string]any
	if dec.Decode(&args) != nil {
		return call
	}
	for name, v := range args {
		// {"type":"integer","value":20} -> 20
		if obj, ok := v.(map[string]any); ok && obj["type"] != nil {
			if inner, has := obj["value"]; has && len(obj) == 2 {
				v = inner
			}
		}
		if v == nil {
			delete(args, name)
			continue
		}
		if text, ok := v.(string); ok && (name == "from" || name == "to") {
			text = strings.ReplaceAll(text, " ", "")
			if m := bareDuration.FindStringSubmatch(text); m != nil {
				text = "now-" + m[1]
			}
			v = text
		}
		// Alguns modelos escrevem uma lista como texto.
		if text, ok := v.(string); ok && (name == "panels" || name == "thresholds") {
			var list []any
			if json.Unmarshal([]byte(text), &list) == nil {
				v = list
			}
		}
		args[name] = v
	}
	fixed, err := json.Marshal(args)
	if err != nil {
		return call
	}
	call.Arguments = fixed
	return call
}

// maxWrittenCalls limita as chamadas recuperadas de uma resposta.
const maxWrittenCalls = 4

// Uma chamada escrita como texto é curta e fica perto do início. Sem estes
// limites, um texto longo de chaves não fechadas é decodificado de novo a
// partir de cada uma delas.
const (
	maxWrittenText     = 16 << 10
	maxWrittenAttempts = 50
)

// WrittenCalls encontra chamadas de ferramenta que um modelo escreveu como
// texto em vez de fazê-las, como {"name":"get_panel_data","arguments":{...}}.
// Também aceita argumentos soltos quando o texto cita exatamente uma
// ferramenta. Só são retornadas chamadas válidas a ferramentas que estão em
// allowed.
func WrittenCalls(text string, allowed map[string]bool) []llm.ToolCall {
	var mentioned []string
	for name := range allowed {
		if strings.Contains(text, name) {
			mentioned = append(mentioned, name)
		}
	}
	if len(text) > maxWrittenText {
		text = text[:maxWrittenText]
	}
	var out []llm.ToolCall
	failed := 0
	for i := 0; i < len(text) && len(out) < maxWrittenCalls && failed < maxWrittenAttempts; {
		at := strings.IndexByte(text[i:], '{')
		if at < 0 {
			break
		}
		i += at
		dec := json.NewDecoder(strings.NewReader(text[i:]))
		var obj map[string]json.RawMessage
		if dec.Decode(&obj) != nil {
			i++
			failed++
			continue
		}
		raw := text[i : i+int(dec.InputOffset())]
		i += len(raw)
		call := llm.ToolCall{}
		if json.Unmarshal(obj["name"], &call.Name) == nil && call.Name != "" {
			if call.Arguments = obj["arguments"]; call.Arguments == nil {
				call.Arguments = obj["parameters"]
			}
		} else if len(mentioned) == 1 && len(obj) > 0 {
			call = llm.ToolCall{Name: mentioned[0], Arguments: json.RawMessage(raw)}
		}
		if call = Normalize(call); Validate(call, allowed) == nil {
			out = append(out, call)
		}
	}
	return out
}

package chat

import (
	"regexp"

	"github.com/tooark/arkaiassistant/pkg/llm"
	"github.com/tooark/arkaiassistant/pkg/tools"
)

// As palavras de um pedido de dashboard novo, nos idiomas da interface do
// usuário. Elas casam demais de propósito: uma oferta a mais custa pouco, e
// uma que falta deixa o usuário sem o recurso.
var (
	creationVerb = regexp.MustCompile(`(?i)\b(cri(a|e|ar|em|amos)|mont(a|e|ar|em)|ger(a|e|ar)|constru\w*|fa(z|ça|zer)|adicion\w*|inclu\w*|coloc\w*|coloqu\w*|copi\w*|junt\w*|prepar\w*|quer(o|ia)|gostaria|precis\w*|nov[oa]s?` +
		`|creat\w*|build\w*|make|generate|add|put|copy|set up|want|need|new` +
		`|cr[eé]a(r|me|rme)?|cree|haz\w*|hacer|arm(a|ar)|constr\w*|gener\w*|quiero|quisiera|necesit\w*|agreg\w*|añad\w*|nuev[oa]s?)\b`)
	creationNoun = regexp.MustCompile(`(?i)\b(dash(board)?s?|pain(el|éis|eis)|panel(s|es)?|tableros?|gr[aá]ficos?|charts?|graphs?|visuali[sz]a\w*)\b`)
)

// asksForDashboard informa se o usuário pediu um dashboard novo em algum
// ponto desta conversa. Uma continuação ("add memory too") também conta.
func asksForDashboard(msgs []llm.Message) bool {
	for _, m := range msgs {
		if m.Role == llm.RoleTool && m.ToolName == tools.CreateDashboard ||
			m.Role == llm.RoleUser && creationVerb.MatchString(m.Content) && creationNoun.MatchString(m.Content) {
			return true
		}
	}
	return false
}

// As palavras de um pedido para alterar um dashboard que existe. Um pedido
// para adicionar algo a ele usa as palavras de uma criação.
var (
	changeVerb = regexp.MustCompile(`(?i)\b(alter\w*|mud(a|e|ar|em)|troc\w*|troqu\w*|edit\w*|renome\w*|atualiz\w*|modifi\w*|ajust\w*|substitu\w*|defin\w*` +
		`|chang\w*|renam\w*|updat\w*|replac\w*|switch\w*|turn|set` +
		`|cambi\w*|renombr\w*|actualiz\w*|reemplaz\w*|pon(er|ga)?)\b`)
	changeNoun = regexp.MustCompile(`(?i)\b(t[ií]tulos?|titles?|descri\w*|unidade?s?|units?|consultas?|quer(y|ies)|limites?|thresholds?|umbral(es)?|cor(es)?|colou?rs?|colores)\b`)
)

// changesDashboards são as ferramentas que preparam uma alteração em um
// dashboard que já existe.
var changesDashboards = map[string]bool{tools.AddToDashboard: true, tools.EditPanel: true}

// asksForChange informa se o usuário pediu para adicionar algo a um dashboard
// existente, ou para alterá-lo, em algum ponto desta conversa.
func asksForChange(msgs []llm.Message) bool {
	for _, m := range msgs {
		if m.Role == llm.RoleTool && changesDashboards[m.ToolName] {
			return true
		}
		if m.Role == llm.RoleUser && (creationVerb.MatchString(m.Content) || changeVerb.MatchString(m.Content)) &&
			(creationNoun.MatchString(m.Content) || changeNoun.MatchString(m.Content)) {
			return true
		}
	}
	return false
}

// withoutUnasked deixa de fora as ferramentas que preparam um dashboard ou uma
// alteração até que o usuário peça. Com uma ferramenta dessas sempre à mão,
// modelos menores se oferecem para montar um painel em vez de procurar o que
// responde à pergunta.
func withoutUnasked(offered []tools.Tool, msgs []llm.Message) []tools.Tool {
	create, change := asksForDashboard(msgs), asksForChange(msgs)
	var kept []tools.Tool
	for _, t := range offered {
		switch {
		case t.Spec.Name == tools.CreateDashboard && !create:
		case changesDashboards[t.Spec.Name] && !change:
		default:
			kept = append(kept, t)
		}
	}
	return kept
}

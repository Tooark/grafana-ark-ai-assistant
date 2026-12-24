package chat

import (
	"context"
	"encoding/json"
	"math"
	"regexp"
	"strconv"
	"strings"

	"github.com/tooark/arkaiassistant/pkg/llm"
	"github.com/tooark/arkaiassistant/pkg/tools"
)

// Modelos de linguagem, principalmente os pequenos, às vezes afirmam um valor
// plausível que nunca leram ("CPU is at 15%"). Em uma ferramenta de
// monitoramento isso é pior do que não responder, e nenhum prompt evita isso
// de forma confiável. Por isso, todo valor medido em uma resposta final é
// comparado com o que as ferramentas retornaram na conversa.

// measuredPattern encontra números que se leem como medições: seguidos de uma
// unidade ou de um sinal de porcentagem, ou precedidos de um símbolo de moeda.
// Números soltos ficam de fora, porque posições em listas, anos e contagens
// não são medições.
var measuredPattern = regexp.MustCompile(
	`(?i)(?:(R\$|US\$|\$|€|£)\s*)?(\d+(?:[.,]\d+)*)\s*(%|°\s?C|°\s?F|(?:[kmgt]i?b|[kmgt]b|bytes?|ms|µs|s|seg(?:undos?)?|seconds?|min(?:utos?|utes?)?|h(?:oras?|ours?)?|dias?|d[ií]as|days?|weeks?|semanas?|req/s|rps|ops|iops|[kmg]?hz|[kmg]?w|v|graus|mil|milh(?:ão|ões)|million|thousand)(?:/s)?(?:[^\p{L}\p{N}]|$))?`)

var numberPattern = regexp.MustCompile(`\d+(?:[.,]\d+)*`)

// readings retorna os valores possíveis de um número escrito: "1,302" é 1302
// em inglês e 1.302 em português, e a resposta pode usar qualquer um dos dois.
func readings(s string) []float64 {
	var out []float64
	add := func(text string) {
		if v, err := strconv.ParseFloat(text, 64); err == nil {
			out = append(out, v)
		}
	}
	add(strings.ReplaceAll(s, ",", ""))
	add(strings.ReplaceAll(strings.ReplaceAll(s, ".", ""), ",", "."))
	return out
}

// resultJSON decodifica o JSON no início de um resultado de ferramenta. Pode
// vir texto depois.
func resultJSON(content string) (any, bool) {
	start := strings.IndexAny(content, "{[")
	if start < 0 {
		return nil, false
	}
	var doc any
	err := json.NewDecoder(strings.NewReader(content[start:])).Decode(&doc)
	return doc, err == nil
}

// appendResultNumbers coleta os números de um resultado de ferramenta. Lê o
// JSON em vez do texto, em que [42,780,2.4] parece um único número longo.
func appendResultNumbers(known []float64, content string) []float64 {
	doc, ok := resultJSON(content)
	if !ok {
		// Cortado no meio: aqui a vírgula é separador na maioria das vezes.
		return appendNumbers(appendNumbers(known, content), strings.ReplaceAll(content, ",", " "))
	}
	var walk func(any)
	walk = func(node any) {
		switch n := node.(type) {
		case float64:
			known = append(known, math.Abs(n)) // sinais não fazem parte de measuredPattern
		case string:
			known = appendNumbers(known, n)
		case []any:
			for _, v := range n {
				walk(v)
			}
		case map[string]any:
			for _, v := range n {
				walk(v)
			}
		}
	}
	walk(doc)
	return known
}

func appendNumbers(known []float64, text string) []float64 {
	for _, n := range numberPattern.FindAllString(notEvidence.ReplaceAllString(text, " "), -1) {
		known = append(known, readings(n)...)
	}
	return known
}

// Conversões que uma resposta correta pode ter feito, conforme a unidade que
// ela usa.
var (
	plainScales = []float64{1, 1e3, 1e6, 1e9}
	byteScales  = []float64{1, 1e3, 1e6, 1e9, 1e12, 1 << 10, 1 << 20, 1 << 30, 1 << 40, 8}
	timeScales  = []float64{1, 1e3, 1e6, 1e9, 60, 3600, 86400, 604800, 24, 7}
)

// near admite arredondamento: 57.8 pode ser dito como "58%".
func near(a, v float64) bool {
	diff := math.Abs(a - v)
	return diff <= math.Abs(v)*0.01 || diff < 0.051 || (a >= 10 && diff <= 0.5)
}

// matchesValue informa se o valor escrito a pode vir do valor conhecido k,
// admitindo arredondamento e as conversões que a unidade permite.
func matchesValue(a, k float64, unit string) bool {
	if k == 0 {
		return a == 0
	}
	unit = strings.ToLower(unit)
	if strings.HasPrefix(unit, "%") {
		return near(a, k) || (k > 0 && k <= 1 && near(a, k*100))
	}
	scales := plainScales
	switch {
	case byteUnit.MatchString(unit):
		scales = byteScales
	case timeUnit.MatchString(unit):
		scales = timeScales
	}
	for _, scale := range scales {
		if near(a, k/scale) || (scale > 1 && near(a, k*scale)) {
			return true
		}
	}
	return false
}

var (
	byteUnit = regexp.MustCompile(`^([kmgt]i?b|bytes?)`)
	timeUnit = regexp.MustCompile(`^(ms|µs|s|seg|min|h|dia|día|day|week|semana)`)
	// Timestamps e links são cheios de números pequenos que não provam nada.
	notEvidence = regexp.MustCompile(`\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?|/d/[^"\s]+`)
)

// aboutMoney encontra resultados que trazem quantias em dinheiro. Uma contagem
// de 160 pedidos dita como "R$ 160" tem o número certo e ainda assim está
// errada.
var aboutMoney = regexp.MustCompile(`(?i)R\$|US\$|\$\s?\d|€|£|\b(usd|brl|eur|gbp)\b|revenue|price|cost|receita|fatur|preço|custo|gasto|ticket|ingreso|precio`)

// maxKnown limita o trabalho em conversas com muitos números.
const maxKnown = 20000

// maxChecked limita os valores de uma resposta que são conferidos. Pode-se
// pedir a um modelo que escreva centenas de valores em uma linha, e cada um
// deles é comparado com tudo o que as ferramentas retornaram.
const maxChecked = 300

// evidence responde se um número é um dos que as ferramentas retornaram, e
// guarda a resposta: o mesmo número de uma linha é consultado uma vez para
// cada valor que está nela.
type evidence struct {
	known []float64
	seen  map[float64]bool
}

func (e *evidence) has(v float64) bool {
	if found, ok := e.seen[v]; ok {
		return found
	}
	found := false
	for _, k := range e.known {
		if near(v, k) {
			found = true
			break
		}
	}
	if e.seen == nil {
		e.seen = map[float64]bool{}
	}
	e.seen[v] = found
	return found
}

// ungroundedValues retorna os valores medidos em answer que não aparecem nem
// em um resultado de ferramenta nem em algo que o usuário escreveu, e que
// também não são aritmética correta sobre esses valores (veja derived).
func ungroundedValues(ctx context.Context, answer string, history []llm.Message) []string {
	matches := measuredPattern.FindAllStringSubmatchIndex(answer, -1)
	if len(matches) == 0 {
		return nil
	}
	var known, knownMoney []float64
	var columns, moneyColumns [][]float64
	for _, m := range history {
		if m.Role == llm.RoleAssistant {
			continue // uma resposta anterior não é evidência
		}
		if m.Role == llm.RoleTool {
			numbers, cols := appendResultNumbers(nil, m.Content), resultColumns(m.Content)
			known = append(known, numbers...)
			columns = append(columns, cols...)
			if aboutMoney.MatchString(m.Content) {
				knownMoney = append(knownMoney, numbers...)
				moneyColumns = append(moneyColumns, cols...)
			}
		} else {
			known = appendNumbers(known, m.Content)
			knownMoney = appendNumbers(knownMoney, m.Content)
		}
		if len(known) > maxKnown {
			return nil
		}
	}
	var out []string
	seen := map[string]bool{}
	all, money := &evidence{known: known}, &evidence{known: knownMoney}
	checked := 0
	for _, at := range matches {
		// A requisição foi cancelada ou o tempo acabou: ninguém espera pelo resto.
		if checked >= maxChecked || ctx.Err() != nil {
			break
		}
		m := make([]string, 4)
		for i := range m {
			if at[2*i] >= 0 {
				m[i] = answer[at[2*i]:at[2*i+1]]
			}
		}
		if m[1] == "" && m[3] == "" {
			continue
		}
		checked++
		from, evidenceColumns := all, columns
		if m[1] != "" {
			from, evidenceColumns = money, moneyColumns
		}
		grounded := false
		for _, v := range readings(m[2]) {
			// "0 errors" e "100% up" são conclusões, não leituras.
			if v == 0 || (v == 100 && m[3] == "%") {
				grounded = true
			}
			for _, k := range from.known {
				if grounded {
					break
				}
				grounded = matchesValue(v, k, m[3])
			}
			grounded = grounded || derived(v, m[3], evidenceColumns, operands(answer, at[4], at[5], from))
		}
		text := strings.TrimRight(strings.TrimSpace(m[0]), ".,;:!?)*_ ")
		if !grounded && !seen[text] {
			seen[text] = true
			out = append(out, text)
		}
	}
	return out
}

// announcedPattern encontra uma resposta que termina prometendo um passo
// ("Now let's check the orders.") nos idiomas da interface do usuário. Sem
// uma chamada de ferramenta, essa promessa é tudo o que o usuário receberia.
var announcedPattern = regexp.MustCompile(
	`(?i)(\b(let me|let's|i'll|i will|i am going to|i'm going to|next, i)\b|\b(vamos|vou|irei|iremos|deixe-me)\b|\b(voy a|vamos a|déjame|permíteme)\b)[^.!?\n]{0,160}(check|look|quer|fetch|retriev|read|get|run|search|open|list|verific|consult|busc|obter|obten|analis|analiz|execut|ejecut|ler|leer|abrir|explor|revis)[^.!?\n]{0,160}[.:!…]*$`)

// announcesStep informa se answer termina com um anúncio em vez de um
// resultado. Uma pergunta de volta ao usuário ("Shall I check the logs?")
// não é problema.
func announcesStep(answer string) bool {
	answer = strings.TrimRight(answer, " \n\t*_")
	if strings.HasSuffix(answer, "?") {
		return false
	}
	lines := strings.Split(answer, "\n")
	return announcedPattern.MatchString(lines[len(lines)-1])
}

// ---- Aritmética ----
//
// Uma boa resposta muitas vezes acrescenta algo que nenhuma ferramenta
// retornou: um total, uma participação, uma diferença. A verificação refaz
// essa aritmética, de modo que resultados corretos passam e os errados
// continuam sendo pegos. Ela só combina valores que pertencem ao mesmo
// conjunto (uma coluna de um resultado, ou uma linha da resposta): com todos
// os pares de números de uma conversa, quase qualquer porcentagem "bateria".

// maxOperands limita os valores de uma linha que são combinados.
const maxOperands = 8

// maxLineContext é a distância de um valor, em bytes, até onde a linha dele é
// lida em busca de operandos.
const maxLineContext = 300

// derived informa se o valor a é um total, uma média ou uma participação de
// uma coluna de resultado, ou uma soma, diferença ou razão de valores citados
// na mesma linha.
func derived(a float64, unit string, columns [][]float64, line []float64) bool {
	percent := strings.HasPrefix(unit, "%")
	for _, col := range columns {
		sum := 0.0
		for _, v := range col {
			sum += v
		}
		if !percent {
			if matchesValue(a, sum, unit) || matchesValue(a, sum/float64(len(col)), unit) {
				return true
			}
			continue
		}
		for _, v := range col {
			if sum > 0 && near(a, v/sum*100) {
				return true
			}
		}
	}
	for i, x := range line {
		for j, y := range line {
			if i == j {
				continue
			}
			if !percent {
				if matchesValue(a, x+y, unit) || (x > y && matchesValue(a, x-y, unit)) {
					return true
				}
			} else if y != 0 && (near(a, x/y*100) || near(a, math.Abs(x-y)/math.Abs(y)*100)) {
				return true
			}
		}
	}
	return false
}

// operands retorna os números que estão na mesma linha da resposta que o
// valor em [start, end) e que alguma ferramenta de fato retornou.
func operands(answer string, start, end int, known *evidence) []float64 {
	from := strings.LastIndexByte(answer[:start], '\n') + 1
	to := len(answer)
	if i := strings.IndexByte(answer[end:], '\n'); i >= 0 {
		to = end + i
	}
	// Uma soma ou uma razão é escrita ao lado de suas partes. Reler uma linha
	// inteira de milhares de caracteres para cada um de seus valores era o que
	// deixava esta verificação lenta.
	if start-from > maxLineContext {
		from = start - maxLineContext
	}
	if to-end > maxLineContext {
		to = end + maxLineContext
	}
	var out []float64
	rest := notEvidence.ReplaceAllString(answer[from:start]+" "+answer[end:to], " ")
	for _, n := range numberPattern.FindAllString(rest, -1) {
		for _, v := range readings(n) {
			// Inteiros pequenos são, na maioria, posições em listas e horas.
			if v < 10 && v == math.Trunc(v) {
				continue
			}
			if known.has(v) {
				out = append(out, v)
			}
		}
		if len(out) >= maxOperands {
			break
		}
	}
	return out
}

// resultColumns retorna as colunas numéricas das tabelas de um resultado de
// ferramenta, e o último valor, a média, o mínimo e o máximo de suas séries.
func resultColumns(content string) [][]float64 {
	doc, ok := resultJSON(content)
	if !ok {
		return nil
	}
	var out [][]float64
	collectColumns(doc, &out)
	return out
}

func collectColumns(node any, out *[][]float64) {
	switch n := node.(type) {
	case []any:
		for _, v := range n {
			collectColumns(v, out)
		}
	case map[string]any:
		for key, v := range n {
			list, isList := v.([]any)
			switch {
			case key == "rows" && isList:
				addColumns(out, list, func(row any) map[string]any {
					cells, _ := row.([]any)
					byIndex := map[string]any{}
					for i, c := range cells {
						byIndex[strconv.Itoa(i)] = c
					}
					return byIndex
				})
			case key == "series" && isList:
				addColumns(out, list, func(row any) map[string]any {
					s, _ := row.(map[string]any)
					return map[string]any{"last": s["last"], "avg": s["avg"], "min": s["min"], "max": s["max"]}
				})
			default:
				collectColumns(v, out)
			}
		}
	}
}

// cellPattern lê uma célula formatada como "8.2 GiB". Porcentagens ficam de
// fora: somá-las não significa nada.
var cellPattern = regexp.MustCompile(`^(-?\d+(?:\.\d+)?)(?:\s*[^\d\s%][^\d%]*)?$`)

func addColumns(out *[][]float64, rows []any, cells func(any) map[string]any) {
	columns := map[string][]float64{}
	for _, row := range rows {
		for key, c := range cells(row) {
			switch v := c.(type) {
			case float64:
				columns[key] = append(columns[key], v)
			case string:
				if m := cellPattern.FindStringSubmatch(v); m != nil {
					if n, err := strconv.ParseFloat(m[1], 64); err == nil {
						columns[key] = append(columns[key], n)
					}
				}
			}
		}
	}
	for _, col := range columns {
		if len(col) > 1 {
			*out = append(*out, col)
		}
	}
}

// ---- Afirmações sobre o próprio Grafana ----

var (
	dashboardLink = regexp.MustCompile(`/d/([A-Za-z0-9_-]+)`)
	panelLink     = regexp.MustCompile(`/d/[^\s)"]*[?&](?:viewPanel|panelId)=`)
	anyURL        = regexp.MustCompile(`https?://`)
	claimsSearch  = regexp.MustCompile(`(?i)(dashboard|painel|painéis|panel)[^.\n]{0,80}\b(encontrad|listad|found|listed|encontrado)|\b(encontrei|i found|encontré)\b` +
		`|\b(?:não|nao|no|not|couldn't|didn't|cannot|can't)(?: (?:consegui|foi possível|pude|he podido|fue posible))? (?:encontr|localiz|find\b)`)
)

// unseenClaim encontra afirmações sobre dashboards que o modelo não tem como
// saber: um link que nenhuma ferramenta retornou, ou resultados de busca
// quando nada foi buscado.
func unseenClaim(answer string, history []llm.Message, screen *Screen) string {
	var evidence strings.Builder
	if screen != nil {
		evidence.WriteString(screen.DashboardUID + "\n")
	}
	searched := false
	for _, m := range history {
		if m.Role != llm.RoleAssistant {
			evidence.WriteString(m.Content)
			evidence.WriteByte('\n')
		}
		searched = searched || m.Role == llm.RoleTool
	}
	for _, m := range dashboardLink.FindAllStringSubmatch(answer, -1) {
		if !strings.Contains(evidence.String(), m[1]) {
			return "the link " + m[0] + " does not exist. Use only links that a tool returned"
		}
	}
	if !searched && (anyURL.MatchString(answer) || claimsSearch.MatchString(answer)) {
		return "you described search results but did not search. Call a tool now"
	}
	return ""
}

var (
	markdownImage = regexp.MustCompile(`!\[[^\]]*\]\([^)]*\)`)
	absoluteLink  = regexp.MustCompile(`(https?://[^/\s)"]+)((?:/[^\s)"]*)?/d/[A-Za-z0-9_-]+)`)
)

// cleanLinks remove imagens, que o chat nunca carrega, e o host inventado que
// modelos menores colocam na frente do caminho de um dashboard.
func cleanLinks(answer string, history []llm.Message) string {
	answer = markdownImage.ReplaceAllString(answer, "")
	return strings.TrimSpace(absoluteLink.ReplaceAllStringFunc(answer, func(link string) string {
		parts := absoluteLink.FindStringSubmatch(link)
		for _, m := range history {
			if m.Role != llm.RoleAssistant && strings.Contains(m.Content, parts[1]) {
				return link
			}
		}
		return parts[2]
	}))
}

// pointsWithoutReading aponta uma resposta que manda o usuário para um painel
// que o modelo poderia ter lido, quando nenhuma ferramenta de dados foi usada
// para esta pergunta.
func pointsWithoutReading(answer string, history []llm.Message, dataTools map[string]bool) bool {
	return panelLink.MatchString(answer) && readNothing(history, dataTools)
}

// readNothing informa que o modelo poderia ter lido valores para esta
// pergunta e não leu.
func readNothing(history []llm.Message, dataTools map[string]bool) bool {
	for i := len(history) - 1; i >= 0 && history[i].Role != llm.RoleUser; i-- {
		if history[i].Role == llm.RoleTool && dataTools[history[i].ToolName] {
			return false
		}
	}
	return len(dataTools) > 0
}

// foundDashboard é um dashboard com seus painéis, como list_dashboards e
// get_dashboard o retornam.
type foundDashboard struct {
	UID    string
	Panels []struct {
		ID    int
		Title string
	}
}

// namedPanel encontra o painel de que uma resposta fala, entre os que foram
// encontrados para esta pergunta. O título mais longo vence: "CPU" faz parte
// de muitos.
func namedPanel(answer string, history []llm.Message) (screen Screen, found bool) {
	lower := strings.ToLower(answer)
	best, bestLinked := 0, false
	for i := len(history) - 1; i >= 0 && history[i].Role != llm.RoleUser; i-- {
		if history[i].Role != llm.RoleTool {
			continue
		}
		var result struct {
			foundDashboard
			Dashboards []foundDashboard
		}
		// Pode vir texto depois do JSON, por isso ele não é lido com Unmarshal.
		if json.NewDecoder(strings.NewReader(history[i].Content)).Decode(&result) != nil {
			continue
		}
		for _, d := range append(result.Dashboards, result.foundDashboard) {
			linked := d.UID != "" && strings.Contains(answer, d.UID)
			for _, p := range d.Panels {
				// "CPU - $host" é escrito como "CPU - pve1" em uma resposta.
				title, _, _ := strings.Cut(strings.ToLower(p.Title), "$")
				title = strings.TrimRight(title, " -–:([|")
				size := len(title)
				if d.UID == "" || size < 3 || !strings.Contains(lower, title) {
					continue
				}
				if size > best || size == best && linked && !bestLinked {
					best, bestLinked = size, linked
					screen, found = Screen{DashboardUID: d.UID, PanelID: p.ID}, true
				}
			}
		}
	}
	return screen, found
}

// ---- Afirmações sobre dashboards alterados ----

// changedPattern encontra "I added the panel" e "the panel was updated" nos
// idiomas da interface do usuário.
var changedPattern = regexp.MustCompile(`(?i)\b(adicionei|inclu[ií]|alterei|atualizei|mudei|troquei|renomeei|editei|modifiquei|apliquei` +
	`|(?:foi|foram|está|estão) (?:adicionad|incluíd|alterad|atualizad|modificad|aplicad|renomead|trocad)[oa]s?` +
	`|i(?:'ve| have)? (?:added|changed|updated|renamed|edited|applied|replaced)` +
	`|(?:was|were|has been|have been|is now|are now|successfully) (?:added|changed|updated|renamed|edited|applied|replaced)` +
	`|he (?:añadido|agregado|cambiado|actualizado|aplicado|renombrado|modificado)` +
	`|(?:fue|fueron|ha sido|han sido|se ha|se han) (?:añadid|agregad|cambiad|actualizad|aplicad|renombrad|modificad)[oa]s?)\b`)

var changedThing = regexp.MustCompile(`(?i)\b(dashboards?|pain(el|éis|eis)|panel(s|es)?|tableros?|gr[aá]ficos?|charts?|t[ií]tulos?|titles?|consultas?|quer(y|ies)|unidade?s?|units?)\b`)

// appliedByUser é o início do resultado que src/hooks/useConversation.ts
// escreve depois que o usuário pressiona o botão de uma alteração.
const appliedByUser = "The user pressed Apply."

// claimsChange aponta uma resposta que diz que um dashboard foi alterado,
// quando uma alteração foi preparada nesta conversa e o usuário não aplicou
// nenhuma. Sem uma alteração preparada, não diz nada: nesse caso a resposta
// trata de outra coisa.
func claimsChange(answer string, history []llm.Message) bool {
	prepared := false
	for _, m := range history {
		if m.Role == llm.RoleTool && changesDashboards[m.ToolName] {
			if strings.HasPrefix(m.Content, appliedByUser) {
				return false
			}
			prepared = true
		}
	}
	if !prepared {
		return false
	}
	for _, sentence := range strings.FieldsFunc(answer, func(r rune) bool { return strings.ContainsRune(".!?\n", r) }) {
		if at := changedPattern.FindStringIndex(sentence); at != nil && changedThing.MatchString(sentence) &&
			!deniedPattern.MatchString(sentence[:at[0]]) {
			return true
		}
	}
	return false
}

// ---- Afirmações sobre dashboards criados ----

// createdPattern encontra "I created the dashboard" nos idiomas da interface
// do usuário, e deniedPattern as frases que dizem o contrário.
var (
	createdPattern = regexp.MustCompile(`(?i)\b(criei|foi criado|está criado|criado com sucesso|i(?:'ve| have)? created|(?:was|has been|is now|successfully) created|he creado|(?:fue|ha sido|se ha) creado)\b|\b(?:creé |creado con éxito)`)
	deniedPattern  = regexp.MustCompile(`(?i)\b(não|nao|not|no|aún|until|once|quando|assim que|cuando|após|after|se|if|si)\b`)
)

// createdByUser é o início do resultado que src/hooks/useConversation.ts
// escreve depois que o usuário pressiona o botão.
const createdByUser = "The user pressed Create."

// claimsCreation aponta uma resposta que diz que um dashboard foi criado,
// quando o usuário não criou nenhum nesta conversa.
func claimsCreation(answer string, history []llm.Message) bool {
	for _, m := range history {
		if m.Role == llm.RoleTool && m.ToolName == tools.CreateDashboard && strings.HasPrefix(m.Content, createdByUser) {
			return false
		}
	}
	for _, sentence := range strings.FieldsFunc(answer, func(r rune) bool { return strings.ContainsRune(".!?\n", r) }) {
		if at := createdPattern.FindStringIndex(sentence); at != nil && strings.Contains(strings.ToLower(sentence), "dashboard") &&
			!deniedPattern.MatchString(sentence[:at[0]]) {
			return true
		}
	}
	return false
}

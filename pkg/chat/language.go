package chat

import (
	"regexp"
	"strings"

	"github.com/tooark/arkaiassistant/pkg/llm"
)

// Os resultados das ferramentas são, em sua maioria, em inglês, e modelos
// menores acabam passando para o inglês junto com eles. "Answer in
// Portuguese" funciona onde "answer in the language of the question" não
// funciona, então o idioma da pergunta é estimado a partir de palavras muito
// comuns. Na dúvida, o prompt mantém a regra geral.

var stopWords = map[string][]string{
	"English":    {"the", "is", "are", "which", "what", "how", "many", "much", "my", "any", "of", "and", "there", "does", "do", "show", "with", "for", "has", "have", "was", "did", "in", "list", "hello", "hi", "why"},
	"Portuguese": {"qual", "quais", "quanto", "quantos", "quanta", "quantas", "está", "estão", "não", "uma", "um", "os", "as", "dos", "das", "do", "da", "no", "na", "em", "tem", "há", "mais", "meu", "minha", "meus", "com", "foi", "são", "algum", "alguma", "por", "oi", "olá", "tudo", "bem", "você", "e", "o", "agora", "liste", "mostre"},
	"Spanish":    {"cuál", "cuáles", "cuánto", "cuántos", "cuánta", "cuántas", "qué", "está", "están", "no", "una", "un", "los", "las", "el", "la", "del", "en", "hay", "más", "mi", "mis", "con", "fue", "son", "algún", "alguna", "por", "hola", "cómo", "y", "ahora", "muestra", "tiene"},
	"French":     {"quel", "quelle", "quels", "quelles", "combien", "est", "sont", "les", "des", "du", "une", "un", "le", "la", "et", "avec", "pour", "pas", "mon", "mes", "où", "comment", "bonjour", "il", "y", "dans"},
	"German":     {"welche", "welcher", "welches", "wie", "viel", "viele", "ist", "sind", "der", "die", "das", "und", "ein", "eine", "mit", "für", "nicht", "mein", "meine", "gibt", "es", "wo", "hallo", "im", "von"},
	"Italian":    {"quale", "quali", "quanto", "quanti", "è", "sono", "il", "lo", "gli", "le", "di", "del", "della", "una", "un", "e", "con", "per", "non", "mio", "miei", "ciao", "come", "c'è"},
}

var wordPattern = regexp.MustCompile(`[\p{L}']+`)

// detectLanguage retorna o nome em inglês do idioma de text, ou "".
func detectLanguage(text string) string {
	words := wordPattern.FindAllString(strings.ToLower(text), 200)
	best, bestScore, second := "", 0, 0
	for language, list := range stopWords {
		score := 0
		for _, w := range words {
			for _, s := range list {
				if w == s {
					score++
					break
				}
			}
		}
		switch {
		case score > bestScore:
			best, bestScore, second = language, score, bestScore
		case score > second:
			second = score
		}
	}
	if bestScore == 0 || bestScore == second {
		return ""
	}
	return best
}

// minDriftWords impede que nomes curtos contem como uma frase.
const minDriftWords = 8

// quotedText é escrito por outras pessoas, em qualquer idioma: links, títulos
// e código.
var quotedText = regexp.MustCompile("\\[[^\\]]*\\]\\([^)]*\\)|\"[^\"]*\"|`[^`]*`|\\*\\*[^*]*\\*\\*")

// driftsToEnglish aponta uma resposta que muda para o inglês no meio do
// caminho, o que modelos menores fazem depois de ler resultados de ferramenta
// em inglês.
func driftsToEnglish(answer, language string) bool {
	if language == "" || language == "English" {
		return false
	}
	for _, line := range strings.Split(quotedText.ReplaceAllString(answer, " "), "\n") {
		if len(wordPattern.FindAllString(line, minDriftWords)) == minDriftWords && detectLanguage(line) == "English" {
			return true
		}
	}
	return false
}

// conversationLanguage olha primeiro a mensagem mais recente do usuário; uma
// continuação curta como "pve1?" herda o idioma das anteriores.
func conversationLanguage(msgs []llm.Message) string {
	for i := len(msgs) - 1; i >= 0; i-- {
		if msgs[i].Role == llm.RoleUser {
			if language := detectLanguage(msgs[i].Content); language != "" {
				return language
			}
		}
	}
	return ""
}

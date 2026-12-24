package plugin

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/grafana/grafana-plugin-sdk-go/backend/log"

	"github.com/tooark/arkaiassistant/pkg/providers"
)

// recorder guarda o que o plugin escreve no log do nível info para cima, que é
// o que um Grafana grava por padrão.
type recorder struct {
	mu    sync.Mutex
	lines []string
}

func (r *recorder) add(level, msg string, args []any) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.lines = append(r.lines, level+" "+msg+" "+fmt.Sprintln(args...))
}

func (r *recorder) Debug(string, ...any)                   {}
func (r *recorder) Info(msg string, args ...any)           { r.add("info", msg, args) }
func (r *recorder) Warn(msg string, args ...any)           { r.add("warn", msg, args) }
func (r *recorder) Error(msg string, args ...any)          { r.add("error", msg, args) }
func (r *recorder) With(...any) log.Logger                 { return r }
func (r *recorder) Level() log.Level                       { return log.Info }
func (r *recorder) FromContext(context.Context) log.Logger { return r }

// take devolve o que foi gravado desde a última chamada.
func (r *recorder) take() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	all := strings.Join(r.lines, "")
	r.lines = nil
	return all
}

func record(t *testing.T) *recorder {
	t.Helper()
	r, before := &recorder{}, log.DefaultLogger
	log.DefaultLogger = r
	t.Cleanup(func() { log.DefaultLogger = before })
	return r
}

// O log do Grafana é lido por mais gente do que a conversa. O erro de um
// provider pode repetir a pergunta, e o erro da rede cita o endereço dele: quem
// perguntou lê o primeiro, e o log não recebe nenhum dos dois.
func TestProviderFailuresInTheLog(t *testing.T) {
	const said = "you asked about the salary dashboard"
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte(`{"error":"` + said + `"}`))
	}))
	defer upstream.Close()
	address := strings.TrimPrefix(upstream.URL, "http://")

	logged := record(t)
	e := newEnv(t, func(s map[string]any) {
		s["providers"] = []map[string]any{
			{"id": "local", "name": "Local", "kind": "ollama", "enabled": true, "baseUrl": upstream.URL, "defaultModel": "llama"},
		}
	})
	e.app.newProvider = providers.New
	requests := map[string]any{
		"chat":                       chatBody("global:local"),
		"admin/providers/local/test": nil,
		"admin/models/preview":       map[string]any{"kind": "ollama", "baseUrl": upstream.URL},
	}
	check := func(path string, body any, answer, reason string) {
		t.Helper()
		logged.take()
		r := e.call(&admin, "POST", path, body)
		if !strings.Contains(string(r.body), answer) {
			t.Errorf("%s: the user is not told what failed: %s", path, r.body)
		}
		lines := logged.take()
		if !strings.Contains(lines, reason) {
			t.Errorf("%s: the log does not say %q: %s", path, reason, lines)
		}
		for _, hidden := range []string{said, address} {
			if strings.Contains(lines, hidden) {
				t.Errorf("%s: the log shows %q: %s", path, hidden, lines)
			}
		}
	}
	for path, body := range requests {
		check(path, body, said, "ollama: HTTP 400")
	}
	upstream.Close()
	for path, body := range requests {
		check(path, body, "could not connect", "ollama: could not connect")
	}
}

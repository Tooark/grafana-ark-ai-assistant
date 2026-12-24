package llm

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"syscall"

	"github.com/grafana/grafana-plugin-sdk-go/backend/log"
)

// MaxResponseBytes limita quanto da resposta de um provider é lido.
const MaxResponseBytes = 8 << 20

// userAgent identifica o plugin para o provider. Sem ele, o SDK mandaria também
// a versão do Grafana e o sistema do servidor.
const userAgent = "tooark-arkaiassistant-app"

// ProviderError é uma falha do upstream. Nunca contém a chave de API.
type ProviderError struct {
	Kind       Kind
	StatusCode int
	// Message descreve a falha com palavras deste plugin.
	Message string
	// Detail é o que o provider escreveu. É só para quem perguntou: pode repetir
	// parte da pergunta, então não vai para o log.
	Detail string
}

// Error é o texto completo, para o usuário que fez a pergunta.
func (e *ProviderError) Error() string {
	if e.Detail == "" {
		return e.LogText()
	}
	return e.LogText() + ": " + e.Detail
}

// LogText é a falha sem nada que o provider tenha escrito, para o log.
func (e *ProviderError) LogText() string {
	s := string(e.Kind)
	if e.StatusCode > 0 {
		s += fmt.Sprintf(": HTTP %d", e.StatusCode)
	}
	if e.Message != "" {
		s += ": " + e.Message
	}
	return s
}

// Redact remove de s todas as ocorrências de secret e o trunca.
func Redact(s, secret string) string {
	if secret != "" {
		s = strings.ReplaceAll(s, secret, "[redacted]")
	}
	s = strings.TrimSpace(s)
	const max = 300
	if len(s) > max {
		s = s[:max] + "…"
	}
	return s
}

// transportReason diz por que uma conexão falhou sem dizer para onde.
func transportReason(err error) string {
	var dns *net.DNSError
	var cert *tls.CertificateVerificationError
	var unknownCA x509.UnknownAuthorityError
	var hostname x509.HostnameError
	switch {
	case errors.As(err, &dns):
		return "host name not found"
	case errors.As(err, &cert), errors.As(err, &unknownCA), errors.As(err, &hostname):
		return "the TLS certificate was not accepted"
	case errors.Is(err, syscall.ECONNREFUSED):
		return "connection refused"
	case errors.Is(err, syscall.EHOSTUNREACH), errors.Is(err, syscall.ENETUNREACH):
		return "no route to the host"
	case errors.Is(err, syscall.ECONNRESET):
		return "connection reset"
	case isTimeout(err):
		return "timed out"
	}
	return "the connection failed (the Grafana log has the details at debug level)"
}

// isTimeout procura um timeout em toda a cadeia de erros. O *url.Error de fora
// só pergunta ao erro logo abaixo dele, e o cliente do SDK põe o seu próprio
// erro entre os dois.
func isTimeout(err error) bool {
	for ; err != nil; err = errors.Unwrap(err) {
		if t, ok := err.(net.Error); ok && t.Timeout() {
			return true
		}
	}
	return false
}

// DoJSON envia uma requisição JSON e decodifica uma resposta JSON em out.
// Respostas fora de 2xx viram um *ProviderError cujo detalhe é extraído dos
// envelopes de erro comuns e tem o segredo removido.
func DoJSON(ctx context.Context, cfg Config, method, url string, headers map[string]string, body, out any) error {
	var reader io.Reader
	if body != nil {
		buf, err := json.Marshal(body)
		if err != nil {
			return fmt.Errorf("encode request: %w", err)
		}
		reader = bytes.NewReader(buf)
	}
	req, err := http.NewRequestWithContext(ctx, method, url, reader)
	if err != nil {
		return &ProviderError{Kind: cfg.Kind, Message: "invalid address"}
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", userAgent)
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := cfg.HTTPClient.Do(req)
	if err != nil {
		if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
			return &ProviderError{Kind: cfg.Kind, Message: "request cancelled or timed out"}
		}
		// O erro do Go cita a URL e o endereço a que tentou conectar. Todo usuário do chat leria
		// onde um provider global fica na rede, então isso só aparece no log, e só com o nível debug
		// ligado: o evento de auditoria já diz qual provider falhou e por quê.
		log.DefaultLogger.Debug("Provider unreachable", "kind", string(cfg.Kind), "error", Redact(err.Error(), cfg.APIKey))
		return &ProviderError{Kind: cfg.Kind, Message: "could not connect: " + transportReason(err)}
	}
	defer func() { _ = resp.Body.Close() }()
	data, err := io.ReadAll(io.LimitReader(resp.Body, MaxResponseBytes+1))
	if err != nil {
		return &ProviderError{Kind: cfg.Kind, StatusCode: resp.StatusCode, Message: "reading response failed"}
	}
	if len(data) > MaxResponseBytes {
		return &ProviderError{Kind: cfg.Kind, StatusCode: resp.StatusCode, Message: "response too large"}
	}
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		return &ProviderError{Kind: cfg.Kind, StatusCode: resp.StatusCode, Detail: Redact(errorMessage(data), cfg.APIKey)}
	}
	if out == nil {
		return nil
	}
	if err := json.Unmarshal(data, out); err != nil {
		return &ProviderError{Kind: cfg.Kind, StatusCode: resp.StatusCode, Message: "invalid JSON response"}
	}
	return nil
}

// errorMessage extrai uma mensagem legível dos envelopes de erro usuais:
// {"error":{"message":...}}, {"error":"..."}, {"message":...}.
func errorMessage(data []byte) string {
	var env struct {
		Error   json.RawMessage `json:"error"`
		Message string          `json:"message"`
	}
	if json.Unmarshal(data, &env) == nil {
		var nested struct {
			Message string `json:"message"`
		}
		if len(env.Error) > 0 && json.Unmarshal(env.Error, &nested) == nil && nested.Message != "" {
			return nested.Message
		}
		var plain string
		if len(env.Error) > 0 && json.Unmarshal(env.Error, &plain) == nil && plain != "" {
			return plain
		}
		if env.Message != "" {
			return env.Message
		}
	}
	return string(data)
}

// ArgsObject retorna os argumentos brutos de uma ferramenta como um objeto
// JSON, usando {} como padrão.
func ArgsObject(raw json.RawMessage) json.RawMessage {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || trimmed[0] != '{' || !json.Valid(trimmed) {
		return json.RawMessage(`{}`)
	}
	return trimmed
}

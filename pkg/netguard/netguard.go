// Package netguard valida endpoints de saída configurados por usuários e
// constrói clientes HTTP que não seguem redirecionamentos (proteção contra
// SSRF).
package netguard

import (
	"errors"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode"

	"github.com/grafana/grafana-plugin-sdk-go/backend/httpclient"
	"go.opentelemetry.io/otel"
)

// ValidateBaseURL verifica que raw é uma URL http(s) absoluta, sem
// credenciais, query ou fragmento.
func ValidateBaseURL(raw string) (*url.URL, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, errors.New("URL is required")
	}
	u, err := url.Parse(raw)
	if err != nil {
		// O erro do Go repete a URL inteira, com a senha que alguém tenha posto nela.
		return nil, errors.New("invalid URL")
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return nil, errors.New("URL must use http or https")
	}
	if u.Host == "" || u.Hostname() == "" {
		return nil, errors.New("URL must include a host")
	}
	if u.User != nil {
		return nil, errors.New("URL must not contain credentials")
	}
	// O adaptador acrescenta o caminho da API ao fim do texto. Um "?" ou "#",
	// mesmo sem nada depois, o deixaria de fora do caminho, e quem escreveu a URL
	// escolheria o que é chamado no servidor.
	if strings.ContainsAny(raw, "?#") {
		return nil, errors.New("URL must not contain a query or fragment")
	}
	return u, nil
}

func hostPort(u *url.URL) (string, string) {
	port := u.Port()
	if port == "" {
		if u.Scheme == "https" {
			port = "443"
		} else {
			port = "80"
		}
	}
	return strings.ToLower(u.Hostname()), port
}

// HostAllowed informa se o host de u corresponde a uma entrada da allowlist.
// As entradas são "host" (qualquer porta) ou "host:port"; entradas IPv6 usam
// "[addr]:port". A comparação é exata: sem curingas, sem casamento por sufixo.
// Um nome com letras fora do ASCII nunca corresponde: o cliente HTTP o converte
// do seu próprio jeito, e chamaria um nome diferente do que foi comparado.
func HostAllowed(u *url.URL, allowed []string) bool {
	host, port := hostPort(u)
	if strings.ContainsFunc(u.Hostname(), func(r rune) bool { return r > unicode.MaxASCII }) {
		return false
	}
	for _, entry := range allowed {
		entry = strings.ToLower(strings.TrimSpace(entry))
		if entry == "" {
			continue
		}
		if h, p, err := net.SplitHostPort(entry); err == nil {
			if h == host && p == port {
				return true
			}
			continue
		}
		if strings.Trim(entry, "[]") == host {
			return true
		}
	}
	return false
}

// NewHTTPClient retorna o cliente HTTP do SDK do Grafana, com timeout geral,
// para falar com um provider de IA. Ele recusa redirecionamentos, para que um
// endpoint permitido não possa desviar requisições para outro lugar, e não
// repassa nada da requisição do usuário: ForwardHTTPHeaders fica desligado e os
// cabeçalhos de rastreamento são retirados.
func NewHTTPClient(timeout time.Duration) (*http.Client, error) {
	timeouts := httpclient.DefaultTimeoutOptions
	timeouts.Timeout = timeout
	var base *http.Transport
	return httpclient.New(httpclient.Options{
		Timeouts:    &timeouts,
		Middlewares: append(httpclient.DefaultMiddlewares(), httpclient.NamedMiddlewareFunc("no-trace-headers", withoutTraceHeaders)),
		ConfigureTransport: func(_ httpclient.Options, transport *http.Transport) {
			// O transporte do SDK define o próprio dialer, e com isso o Go deixa de
			// negociar HTTP/2 sozinho.
			transport.ForceAttemptHTTP2 = true
			base = transport
		},
		ConfigureClient: func(_ httpclient.Options, client *http.Client) {
			client.Transport = closableTransport{RoundTripper: client.Transport, base: base}
			client.CheckRedirect = func(*http.Request, []*http.Request) error {
				return errors.New("redirects are not allowed")
			}
		},
	})
}

// withoutTraceHeaders retira os cabeçalhos que o middleware de rastreamento do
// SDK acrescenta. O span da chamada continua no rastreamento do Grafana, mas o
// provider é um terceiro: não precisa dos identificadores, e o cabeçalho
// "baggage" pode trazer dados de quem fez a requisição.
func withoutTraceHeaders(_ httpclient.Options, next http.RoundTripper) http.RoundTripper {
	return httpclient.RoundTripperFunc(func(req *http.Request) (*http.Response, error) {
		for _, name := range otel.GetTextMapPropagator().Fields() {
			req.Header.Del(name)
		}
		return next.RoundTrip(req)
	})
}

// closableTransport devolve ao cliente o CloseIdleConnections, que os
// middlewares do SDK escondem.
type closableTransport struct {
	http.RoundTripper
	base *http.Transport
}

// CloseIdleConnections é chamado por http.Client.CloseIdleConnections.
func (t closableTransport) CloseIdleConnections() { t.base.CloseIdleConnections() }

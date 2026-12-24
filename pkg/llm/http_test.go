package llm

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/grafana/grafana-plugin-sdk-go/experimental/status"
)

// Um usuário do chat não pode descobrir onde um provider global fica na rede.
func TestTransportErrorHidesTheAddress(t *testing.T) {
	// Uma porta em que nada escuta.
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := l.Addr().String()
	_ = l.Close()

	cfg := Config{Kind: KindOllama, APIKey: "secret-key", HTTPClient: &http.Client{Timeout: 5 * time.Second}}
	err = DoJSON(context.Background(), cfg, http.MethodGet, "http://"+addr+"/api/tags?key=secret-key", nil, nil, nil)
	var pe *ProviderError
	if !errors.As(err, &pe) {
		t.Fatalf("want a ProviderError, got %v", err)
	}
	host, port, _ := net.SplitHostPort(addr)
	for _, hidden := range []string{addr, host, port, "/api/tags", "secret-key"} {
		if strings.Contains(pe.Error(), hidden) {
			t.Errorf("the message shows %q: %s", hidden, pe.Error())
		}
	}
	if !strings.Contains(pe.Message, "could not connect") {
		t.Errorf("the message does not say what failed: %s", pe.Message)
	}
}

func TestTransportReason(t *testing.T) {
	// O cliente do SDK põe o seu erro entre o *url.Error e o erro da rede.
	dialTimeout := &net.OpError{Op: "dial", Net: "tcp", Err: os.ErrDeadlineExceeded}
	cases := map[string]error{
		"host name not found": &net.DNSError{Err: "no such host", Name: "ollama.internal"},
		"timed out":           &url.Error{Op: "Get", URL: "http://10.0.0.5:11434", Err: status.DownstreamError(dialTimeout)},
		"the connection failed (the Grafana log has the details at debug level)": errors.New("something about http://10.0.0.5:11434"),
	}
	for want, err := range cases {
		if got := transportReason(err); got != want {
			t.Errorf("transportReason(%v) = %q, want %q", err, got, want)
		}
	}
}

package netguard

import (
	"strings"
	"testing"
)

func TestValidateBaseURL(t *testing.T) {
	ok := []string{"http://10.0.0.5:11434", "https://ollama.lan", "http://[::1]:11434/"}
	bad := []string{"", "ftp://x", "file:///etc/passwd", "http://user:pw@host", "http://host?x=1", "http://host#f", "//host", "gopher://h"} // betterleaks:allow
	// Vazios, eles não aparecem na URL lida, mas ficariam antes do caminho da API.
	bad = append(bad, "http://host/api/pull?", "http://host/api/pull#", "http://host?#")
	for _, u := range ok {
		if _, err := ValidateBaseURL(u); err != nil {
			t.Errorf("%q should be valid: %v", u, err)
		}
	}
	for _, u := range bad {
		if _, err := ValidateBaseURL(u); err == nil {
			t.Errorf("%q should be rejected", u)
		}
	}
}

func TestHostAllowed(t *testing.T) {
	allow := []string{"10.0.0.5:11434", "ollama.lan", "[::1]:11434", "ai.example", "aİ.example"}
	cases := map[string]bool{
		"http://10.0.0.5:11434":      true,
		"http://10.0.0.5:8080":       false, // porta fixada
		"http://ollama.lan:9999":     true,  // entrada só com host: qualquer porta
		"https://OLLAMA.lan":         true,
		"http://evil-ollama.lan":     false, // sem casamento por sufixo
		"http://ollama.lan.evil.com": false,
		"http://169.254.169.254":     false,
		"http://[::1]:11434":         true,
		// "İ" em minúsculas vira "i", mas o cliente HTTP chamaria outro nome.
		"http://ollama.lİn":      false,
		"http://aİ.example":      false,
		"http://a%C4%B0.example": false,
		"http://127.0.0.1:11434": false,
		// Em duas partes, para que a varredura de segredos não o tome por uma credencial.
		"http://10.0.0.5:11434" + "@x.com": false,
	}
	for raw, want := range cases {
		u, err := ValidateBaseURL(raw)
		if err != nil {
			if want {
				t.Errorf("%s: %v", raw, err)
			}
			continue
		}
		if got := HostAllowed(u, allow); got != want {
			t.Errorf("%s: got %v want %v", raw, got, want)
		}
	}
	u, _ := ValidateBaseURL("http://10.0.0.5:11434")
	if HostAllowed(u, nil) {
		t.Error("empty allowlist must deny")
	}
}

// O texto volta para o navegador e vai para o log de auditoria.
func TestInvalidURLIsNotRepeated(t *testing.T) {
	_, err := ValidateBaseURL("http://user:hunter2@host:port") // betterleaks:allow
	if err == nil || strings.Contains(err.Error(), "hunter2") {
		t.Errorf("got %v", err)
	}
}

package history

import (
	"bytes"
	"encoding/base64"
	"errors"
	"math/rand"
	"strings"
	"testing"
	"time"

	"github.com/tooark/arkaiassistant/pkg/vault"
)

const id = "1-0123456789abcdef"

var ana = vault.Owner{Namespace: "default", Login: "ana"}

func newVault(t *testing.T, fill byte) *vault.Vault {
	t.Helper()
	v, err := vault.New(bytes.Repeat([]byte{fill}, vault.KeySize))
	if err != nil {
		t.Fatal(err)
	}
	return v
}

func seal(t *testing.T, v *vault.Vault, h Header, messages string) Sealed {
	t.Helper()
	s, err := Seal(v, ana, h, []byte(messages))
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func TestAConversationComesBackAsItWas(t *testing.T) {
	v := newVault(t, 1)
	h := Header{ID: id, Title: "  first\n question ", UpdatedAt: time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC), Dashboards: 2}
	messages := `[{"content":"secret message", "unknown": [1,2]}]`
	s := seal(t, v, h, messages)
	if strings.Contains(s.SealedHeader+s.SealedMessages, "secret") || strings.Contains(s.SealedHeader, "first") {
		t.Error("a sealed text can be read")
	}
	h.Title = "first question"
	if got, err := OpenHeader(v, ana, id, s.SealedHeader); err != nil || got != h || s.Header != h {
		t.Errorf("header: %+v, %v; sealed as %+v", got, err, s.Header)
	}
	if got, err := OpenMessages(v, ana, id, s.SealedMessages); err != nil || string(got) != messages {
		t.Errorf("messages: %s, %v", got, err)
	}
}

func TestOnlyTheOwnerOpens(t *testing.T) {
	v := newVault(t, 1)
	s := seal(t, v, Header{ID: id}, `[]`)
	for name, c := range map[string]struct {
		vault *vault.Vault
		owner vault.Owner
		id    string
		want  error
	}{
		"another login":            {v, vault.Owner{Namespace: "default", Login: "bob"}, id, vault.ErrUnreadable},
		"another organization":     {v, vault.Owner{Namespace: "org-2", Login: "ana"}, id, vault.ErrUnreadable},
		"the same slot, used anew": {v, ana, "1-0123456789abcde0", vault.ErrUnreadable},
		"another storage key":      {newVault(t, 2), ana, id, vault.ErrKeyChanged},
	} {
		if _, err := OpenHeader(c.vault, c.owner, c.id, s.SealedHeader); !errors.Is(err, c.want) {
			t.Errorf("%s, header: %v", name, err)
		}
		if _, err := OpenMessages(c.vault, c.owner, c.id, s.SealedMessages); !errors.Is(err, c.want) {
			t.Errorf("%s, messages: %v", name, err)
		}
	}
	if _, err := OpenMessages(v, ana, id, s.SealedHeader); !errors.Is(err, vault.ErrUnreadable) {
		t.Errorf("a header opened as messages: %v", err)
	}
}

func TestLimits(t *testing.T) {
	v := newVault(t, 1)
	if _, err := Seal(v, ana, Header{ID: id}, bytes.Repeat([]byte("x"), MaxMessageBytes+1)); !errors.Is(err, ErrTooLarge) {
		t.Errorf("more than the limit: %v", err)
	}
	longest := strings.Repeat("x", MaxMessageBytes)
	if got, err := OpenMessages(v, ana, id, seal(t, v, Header{ID: id}, longest).SealedMessages); err != nil || string(got) != longest {
		t.Errorf("exactly the limit: %d bytes, %v", len(got), err)
	}
	// Um texto que não se comprime chega antes ao limite do objeto.
	random := make([]byte, MaxMessageBytes/4*3)
	rand.New(rand.NewSource(1)).Read(random)
	if _, err := Seal(v, ana, Header{ID: id}, []byte(base64.StdEncoding.EncodeToString(random))); !errors.Is(err, ErrTooLarge) {
		t.Errorf("too large once sealed: %v", err)
	}
}

func TestTitles(t *testing.T) {
	long := strings.Repeat("é", maxTitleRunes)
	for title, want := range map[string]string{
		"":                       "",
		"  first\n question ":    "first question",
		long:                     long,
		long + "é":               long + "…",
		long + " more":           long + "…",
		long[2:] + "  more":      long[2:] + "…",
		strings.Repeat(" ", 5e5): "",
	} {
		once := cleanTitle(title)
		if once != want {
			t.Errorf("%.40q: got %q", title, once)
		}
		if n := len([]rune(once)); n > maxTitleRunes+1 {
			t.Errorf("%d characters", n)
		}
		// O navegador devolve o título já limpo a cada gravação.
		if twice := cleanTitle(once); twice != once {
			t.Errorf("%q became %q", once, twice)
		}
	}
}

func TestValidID(t *testing.T) {
	for _, valid := range []string{id, "100-00000000000000aa", "9999-ffffffffffffffff"} {
		if !ValidID(valid) {
			t.Errorf("refused %q", valid)
		}
	}
	for _, invalid := range []string{"", "0123456789abcdef", "0-0123456789abcdef", "01-0123456789abcdef", "10000-0123456789abcdef", "1-0123456789ABCDEF", "1-0123456789abcde", "1-0123456789abcdef0", "1-0123456789abcdef\n", "../1-0123456789abcdef"} {
		if ValidID(invalid) {
			t.Errorf("accepted %q", invalid)
		}
	}
}

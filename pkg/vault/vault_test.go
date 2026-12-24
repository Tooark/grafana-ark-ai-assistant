package vault

import (
	"bytes"
	"errors"
	"strings"
	"testing"
)

var alice = Owner{Namespace: "default", Login: "alice"}

func open(t *testing.T, fill byte) *Vault {
	t.Helper()
	v, err := New(bytes.Repeat([]byte{fill}, KeySize))
	if err != nil {
		t.Fatal(err)
	}
	return v
}

func seal(t *testing.T, v *Vault, p Purpose, o Owner, id, plain string) string {
	t.Helper()
	s, err := v.Seal(p, o, id, []byte(plain))
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func TestRoundTrip(t *testing.T) {
	v := open(t, 1)
	for _, p := range purposes {
		for _, plain := range []string{"", "olá", strings.Repeat("0123456789", 300_000)} {
			got, err := v.Open(p, alice, "1", seal(t, v, p, alice, "1", plain))
			if err != nil || string(got) != plain {
				t.Errorf("%s, %d bytes: got %d bytes, %v", p, len(plain), len(got), err)
			}
		}
	}
}

// O texto selado fica no navegador e no banco do Grafana: em outras mãos, ou em
// outra rota, ele não pode abrir.
func TestOpensOnlyWhereItWasSealed(t *testing.T) {
	v := open(t, 1)
	sealed := seal(t, v, Provider, alice, "provider-1", "secret")
	cases := map[string]struct {
		purpose Purpose
		owner   Owner
		id      string
	}{
		"another login":          {Provider, Owner{"default", "bob"}, "provider-1"},
		"login in another case":  {Provider, Owner{"default", "Alice"}, "provider-1"},
		"another organization":   {Provider, Owner{"org-2", "alice"}, "provider-1"},
		"another record":         {Provider, alice, "provider-2"},
		"a conversation header":  {ConversationHeader, alice, "provider-1"},
		"messages":               {ConversationMessages, alice, "provider-1"},
		"fields moved to others": {Provider, Owner{"default\",\"alice", "provider-1"}, "provider-1"},
	}
	for name, c := range cases {
		if plain, err := v.Open(c.purpose, c.owner, c.id, sealed); !errors.Is(err, ErrUnreadable) || plain != nil {
			t.Errorf("%s: got %q, %v", name, plain, err)
		}
	}
}

// Um separador dentro de um login não pode fazer dois donos parecerem um.
func TestFieldsCannotRunTogether(t *testing.T) {
	v := open(t, 1)
	pairs := [][2]struct {
		owner Owner
		id    string
	}{
		{{Owner{"default", "a|b"}, "c"}, {Owner{"default", "a"}, "b|c"}},
		{{Owner{"default", `a","b`}, "c"}, {Owner{"default", "a"}, `b","c`}},
		{{Owner{"default/a", "b"}, "c"}, {Owner{"default", "a/b"}, "c"}},
	}
	for _, p := range pairs {
		sealed := seal(t, v, Provider, p[0].owner, p[0].id, "x")
		if _, err := v.Open(Provider, p[1].owner, p[1].id, sealed); !errors.Is(err, ErrUnreadable) {
			t.Errorf("%v opened what was sealed for %v: %v", p[1], p[0], err)
		}
	}
}

func TestTellsAChangedKeyFromDamage(t *testing.T) {
	v := open(t, 1)
	sealed := seal(t, v, Provider, alice, "1", "secret")
	if _, err := open(t, 2).Open(Provider, alice, "1", sealed); !errors.Is(err, ErrKeyChanged) {
		t.Errorf("another storage key: %v", err)
	}
	body := strings.LastIndex(sealed, ".") + 1
	flip := func(i int) string {
		c := byte('A')
		if sealed[i] == 'A' {
			c = 'B'
		}
		return sealed[:i] + string(c) + sealed[i+1:]
	}
	damaged := map[string]string{
		"empty":          "",
		"not sealed":     "secret",
		"two parts":      "v1.abc",
		"four parts":     sealed + ".x",
		"later version":  "v2" + sealed[2:],
		"nonce changed":  flip(body),
		"text changed":   flip(body + 20),
		"tag changed":    flip(len(sealed) - 3),
		"cut short":      sealed[:len(sealed)-4],
		"only the nonce": sealed[:body+16],
		"half a nonce":   sealed[:body+8],
		"no text":        sealed[:body],
		"not base64":     sealed[:body] + "%%%%",
	}
	for name, s := range damaged {
		if _, err := v.Open(Provider, alice, "1", s); !errors.Is(err, ErrUnreadable) {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestSealedTextShowsNothing(t *testing.T) {
	v := open(t, 1)
	a, b := seal(t, v, Provider, alice, "1", "same text"), seal(t, v, Provider, alice, "1", "same text")
	if a == b {
		t.Error("two sealed copies of one text are equal: the nonce was reused")
	}
	for _, s := range []string{a, b} {
		if strings.Split(s, ".")[1] != v.KeyID() {
			t.Errorf("%s does not name the storage key %s", s, v.KeyID())
		}
	}
	for _, c := range a {
		if !strings.ContainsRune("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.", c) {
			t.Fatalf("%q needs escaping in JSON or in a URL", c)
		}
	}
}

// Quem já tem dados salvos perderia tudo se a derivação das chaves ou o formato
// mudassem sem uma versão nova.
func TestOpensWhatEarlierVersionsSealed(t *testing.T) {
	const saved = "v1.4217e1dcec81.3XY5Dqon5g4gY4qCuRet98zfTSOWZhFGhMnQy7jnp4WmDutvfZMBIqZlg5r2D99jak4TCqN_eg"
	got, err := open(t, 1).Open(Provider, alice, "provider-1", saved)
	if err != nil || string(got) != "sealed by the first version" {
		t.Errorf("got %q, %v", got, err)
	}
}

func TestRefusesWhatHasNoOwner(t *testing.T) {
	v := open(t, 1)
	for _, c := range []struct {
		owner Owner
		id    string
	}{{Owner{"", "alice"}, "1"}, {Owner{"default", ""}, "1"}, {alice, ""}} {
		if _, err := v.Seal(Provider, c.owner, c.id, nil); err == nil {
			t.Errorf("sealed for %v %q", c.owner, c.id)
		}
		if _, err := v.Open(Provider, c.owner, c.id, "v1.x.y"); err == nil {
			t.Errorf("opened for %v %q", c.owner, c.id)
		}
	}
	if _, err := v.Seal("something else", alice, "1", nil); err == nil {
		t.Error("sealed for an unknown purpose")
	}
	if _, err := New([]byte("short")); err == nil {
		t.Error("accepted a short storage key")
	}
}

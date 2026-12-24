package plugin

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
)

// As chaves destes testes começam com "sk-typed": testEnv.call falha quando uma
// resposta, de qualquer rota, contém uma delas.

const (
	aliceKey  = "sk-typed-alice"
	ollamaURL = "http://10.0.0.5:11434"
)

func withPersonal(s map[string]any) {
	s["personalProvidersEnabled"] = true
	s["ollamaAllowedHosts"] = []string{"10.0.0.5:11434", "ollama.lan"}
}

func personalBody(id, key string) map[string]any {
	return map[string]any{"id": id, "name": "Mine", "kind": "openai", "defaultModel": "model-a", "apiKey": key}
}

func sealProvider(e *testEnv, u user, body map[string]any) PersonalProfile {
	e.t.Helper()
	r := e.call(&u, "POST", "me/providers/seal", body)
	var out struct {
		Login    string          `json:"login"`
		Provider PersonalProfile `json:"provider"`
	}
	if err := json.Unmarshal(r.body, &out); err != nil || r.status != http.StatusOK || out.Login != u.login {
		e.t.Fatalf("seal %v as %s: %d %s", body, u.login, r.status, r.body)
	}
	return out.Provider
}

// uses são as quatro rotas que falam com um provider pessoal salvo.
func uses(e *testEnv, u user, id, sealed string) map[string]response {
	e.t.Helper()
	ref := "personal:" + id
	ask := chatBody(ref)
	ask["model"], ask["sealed"] = "model-a", sealed
	return map[string]response{
		"chat":    e.call(&u, "POST", "chat", ask),
		"models":  e.call(&u, "POST", "models", map[string]any{"profile": ref, "sealed": sealed}),
		"test":    e.call(&u, "POST", "me/providers/test", map[string]any{"id": id, "sealed": sealed}),
		"preview": e.call(&u, "POST", "me/models/preview", map[string]any{"kind": "openai", "id": id, "sealed": sealed}),
	}
}

func usesTheKey(e *testEnv, u user, id, sealed, key string) {
	e.t.Helper()
	before := len(e.fake.cfgs)
	for name, r := range uses(e, u, id, sealed) {
		if r.status != http.StatusOK {
			e.t.Errorf("%s/org%d %s: %d %s", u.login, u.org, name, r.status, r.body)
		}
	}
	built := e.fake.cfgs[before:]
	if len(built) != 4 {
		e.t.Errorf("%s/org%d: %d providers built, want 4", u.login, u.org, len(built))
	}
	for _, cfg := range built {
		if cfg.APIKey != key || cfg.Kind != "openai" || cfg.BaseURL != "" {
			e.t.Errorf("%s/org%d: provider built with %+v, want the key %q", u.login, u.org, cfg, key)
		}
	}
}

func refused(e *testEnv, why string, u user, id, sealed string) {
	e.t.Helper()
	before := len(e.fake.cfgs)
	for name, r := range uses(e, u, id, sealed) {
		if r.status != http.StatusUnprocessableEntity || !strings.Contains(string(r.body), "enter its API key again") {
			e.t.Errorf("%s: %s/org%d %s: %d %s", why, u.login, u.org, name, r.status, r.body)
		}
	}
	if len(e.fake.cfgs) != before {
		e.t.Errorf("%s: a provider was built", why)
	}
}

// Um administrador do servidor consegue copiar o que um usuário guarda. O texto
// selado não serve para mais ninguém, nem para o mesmo login em outra
// organização, nem sob outro ID.
func TestPersonalProviderBelongsToOneUser(t *testing.T) {
	e := newEnv(t, withPersonal)
	mine := sealProvider(e, alice, personalBody("provider-1", aliceKey))
	if !mine.HasSecret || mine.ID != "provider-1" || mine.Name != "Mine" || mine.Kind != "openai" || mine.DefaultModel != "model-a" {
		t.Errorf("sealed: %+v", mine)
	}
	usesTheKey(e, alice, "provider-1", mine.Sealed, aliceKey)

	for _, u := range []user{bob, alice2, admin} {
		refused(e, "another user", u, "provider-1", mine.Sealed)
		// Nem alterando: a chave da Alice não passa para um provider de outro.
		body := map[string]any{"id": "provider-1", "name": "x", "kind": "openai", "sealed": mine.Sealed}
		if r := e.call(&u, "POST", "me/providers/seal", body); r.status != http.StatusUnprocessableEntity {
			t.Errorf("%s/org%d takes over: %d %s", u.login, u.org, r.status, r.body)
		}
	}
	refused(e, "another ID", alice, "provider-2", mine.Sealed)
	refused(e, "a damaged text", alice, "provider-1", mine.Sealed[:len(mine.Sealed)-4])
}

// Cada usuário numera os seus, então vários têm o mesmo ID.
func TestSamePersonalIDForTwoUsers(t *testing.T) {
	e := newEnv(t, withPersonal)
	owners := []user{alice, bob, alice2}
	sealed := map[user]string{}
	key := func(u user) string { return "sk-typed-" + u.login + string(rune('0'+u.org)) }
	for _, u := range owners {
		sealed[u] = sealProvider(e, u, personalBody("provider-1", key(u))).Sealed
	}
	for _, u := range owners {
		usesTheKey(e, u, "provider-1", sealed[u], key(u))
	}
}

// O que foi selado como provider não abre como conversa, e o contrário: a rota
// das conversas devolve o que abre, e a chave de API sairia por ela.
func TestSealedProviderIsNotAConversation(t *testing.T) {
	e := newEnv(t, withPersonal)
	provider := sealProvider(e, alice, personalBody(conversationID, aliceKey)).Sealed
	if status, body := openMessages(e, alice, conversationID, provider); status != http.StatusUnprocessableEntity {
		t.Errorf("opened as messages: %d %s", status, body)
	}
	got := openHeaders(e, alice, map[string]string{conversationID: provider}).Conversations
	if len(got) != 1 || !got[0].Unreadable || got[0].Title != "" {
		t.Errorf("opened as a header: %+v", got)
	}
	c := seal(e, alice, conversationID, "title")
	refused(e, "a header", alice, conversationID, c.SealedHeader)
	refused(e, "messages", alice, conversationID, c.SealedMessages)
}

func TestPersonalEndpointRules(t *testing.T) {
	e := newEnv(t, withPersonal)
	long := strings.Repeat("x", 101)
	cases := []struct {
		change map[string]any
		want   int
	}{
		{map[string]any{}, http.StatusOK},
		{map[string]any{"kind": "ollama", "baseUrl": ollamaURL, "apiKey": nil}, http.StatusOK},
		{map[string]any{"kind": "ollama", "baseUrl": "http://169.254.169.254"}, http.StatusForbidden},
		{map[string]any{"kind": "ollama", "baseUrl": "http://127.0.0.1:3000"}, http.StatusForbidden},
		{map[string]any{"kind": "ollama", "baseUrl": "file:///etc/passwd"}, http.StatusBadRequest},
		{map[string]any{"kind": "ollama"}, http.StatusBadRequest},
		{map[string]any{"kind": "ollama", "baseUrl": "http://ollama.lan/" + strings.Repeat("x", 2048)}, http.StatusBadRequest},
		{map[string]any{"baseUrl": ollamaURL}, http.StatusBadRequest}, // só o Ollama tem URL
		{map[string]any{"apiKey": nil}, http.StatusBadRequest},        // chave obrigatória
		{map[string]any{"apiKey": "  "}, http.StatusBadRequest},
		{map[string]any{"apiKey": strings.Repeat("x", 4097)}, http.StatusBadRequest},
		{map[string]any{"kind": "bogus"}, http.StatusBadRequest},
		{map[string]any{"name": " "}, http.StatusBadRequest},
		{map[string]any{"name": long}, http.StatusBadRequest},
		{map[string]any{"defaultModel": "a model\nwith a line"}, http.StatusBadRequest},
		{map[string]any{"id": "../provider-1"}, http.StatusBadRequest},
		{map[string]any{"id": ""}, http.StatusBadRequest},
		{map[string]any{"login": "admin"}, http.StatusBadRequest}, // o dono é sempre quem chama
	}
	for _, c := range cases {
		body := personalBody("provider-1", aliceKey)
		for name, value := range c.change {
			if value == nil {
				delete(body, name)
			} else {
				body[name] = value
			}
		}
		if r := e.call(&alice, "POST", "me/providers/seal", body); r.status != c.want {
			t.Errorf("%v: got %d want %d (%s)", c.change, r.status, c.want, r.body)
		}
	}
}

// A chave guardada só continua quando ela segue indo para o mesmo lugar.
func TestStoredPersonalKeyStaysWithItsEndpoint(t *testing.T) {
	e := newEnv(t, withPersonal)
	ollama := func(change map[string]any) map[string]any {
		body := map[string]any{"id": "provider-1", "name": "Mine", "kind": "ollama", "baseUrl": ollamaURL}
		for name, value := range change {
			body[name] = value
		}
		return body
	}
	saved := sealProvider(e, alice, ollama(map[string]any{"apiKey": aliceKey})).Sealed
	keyOf := func(p PersonalProfile) string {
		t.Helper()
		if r := e.call(&alice, "POST", "me/providers/test", map[string]any{"id": p.ID, "sealed": p.Sealed}); r.json(t)["ok"] != true {
			t.Fatalf("test: %d %s", r.status, r.body)
		}
		return e.fake.lastCfg().APIKey
	}

	for name, c := range map[string]struct {
		change map[string]any
		key    string
	}{
		"renamed":                      {map[string]any{"sealed": saved, "name": "Renamed"}, aliceKey},
		"a slash at the end":           {map[string]any{"sealed": saved, "baseUrl": ollamaURL + "/"}, aliceKey},
		"a new key":                    {map[string]any{"sealed": saved, "apiKey": "sk-typed-new"}, "sk-typed-new"},
		"no key any more":              {map[string]any{"sealed": saved, "apiKey": ""}, ""},
		"another host, with a new key": {map[string]any{"sealed": saved, "baseUrl": "http://ollama.lan", "apiKey": "sk-typed-new"}, "sk-typed-new"},
		"another host, with no key":    {map[string]any{"sealed": saved, "baseUrl": "http://ollama.lan", "apiKey": ""}, ""},
	} {
		got := sealProvider(e, alice, ollama(c.change))
		if key := keyOf(got); key != c.key || got.HasSecret != (c.key != "") {
			t.Errorf("%s: key %q, hasSecret %v; want the key %q", name, key, got.HasSecret, c.key)
		}
	}
	for name, change := range map[string]map[string]any{
		"another host": {"sealed": saved, "baseUrl": "http://ollama.lan"},
		"another kind": {"sealed": saved, "kind": "openai", "baseUrl": ""},
	} {
		r := e.call(&alice, "POST", "me/providers/seal", ollama(change))
		if r.status != http.StatusBadRequest || !strings.Contains(string(r.body), "enter the API key again") {
			t.Errorf("%s keeps the stored key: %d %s", name, r.status, r.body)
		}
	}
	// Entre dois tipos de nuvem a URL é a mesma: nenhuma.
	cloud := personalBody("provider-1", aliceKey)
	cloud["sealed"] = sealProvider(e, alice, cloud).Sealed
	cloud["kind"] = "anthropic"
	delete(cloud, "apiKey")
	if r := e.call(&alice, "POST", "me/providers/seal", cloud); r.status != http.StatusBadRequest || !strings.Contains(string(r.body), "enter the API key again") {
		t.Errorf("another cloud kind keeps the stored key: %d %s", r.status, r.body)
	}
}

// personalEnv é um Grafana com outra chave de armazenamento e, talvez, outras
// configurações.
func personalEnv(t *testing.T, storageKey byte, mutate func(map[string]any)) *testEnv {
	t.Helper()
	settings := defaultSettings()
	withPersonal(settings)
	if mutate != nil {
		mutate(settings)
	}
	jsonData, _ := json.Marshal(settings)
	secrets := map[string]string{}
	if storageKey != 0 {
		secrets["storageKey"] = base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{storageKey}, 32))
	}
	fake := &fakeProvider{}
	app, err := newApp(context.Background(), backend.AppInstanceSettings{JSONData: jsonData, DecryptedSecureJSONData: secrets}, fake.factory)
	if err != nil {
		t.Fatal(err)
	}
	return &testEnv{t: t, app: app, fake: fake}
}

// Trocar a chave de armazenamento torna ilegível o que estava selado. Digitar a
// chave de API de novo conserta o provider, sem apagá-lo.
func TestTypedKeyRepairsAProviderSealedWithAnOldStorageKey(t *testing.T) {
	old := sealProvider(personalEnv(t, 7, nil), alice, personalBody("provider-1", aliceKey)).Sealed
	e := personalEnv(t, 8, nil)
	refused(e, "the storage key was replaced", alice, "provider-1", old)

	body := personalBody("provider-1", "")
	delete(body, "apiKey")
	body["sealed"] = old
	if r := e.call(&alice, "POST", "me/providers/seal", body); r.status != http.StatusUnprocessableEntity {
		t.Errorf("saved without the key: %d %s", r.status, r.body)
	}
	body["apiKey"] = "sk-typed-again"
	repaired := sealProvider(e, alice, body)
	usesTheKey(e, alice, "provider-1", repaired.Sealed, "sk-typed-again")

	// É por este valor que o navegador sabe qual deles não abre mais.
	id, _ := e.call(&alice, "GET", "settings", nil).json(t)["storageKeyId"].(string)
	if id == "" || strings.Split(repaired.Sealed, ".")[1] != id || strings.Split(old, ".")[1] == id {
		t.Errorf("storageKeyId %q does not tell %s from %s", id, repaired.Sealed, old)
	}
}

// Tirar um host da allowlist vale também para o que já estava salvo.
func TestAllowlistAppliesToSavedPersonalProviders(t *testing.T) {
	body := map[string]any{"id": "provider-1", "name": "Mine", "kind": "ollama", "baseUrl": ollamaURL}
	saved := sealProvider(personalEnv(t, 7, nil), alice, body).Sealed
	e := personalEnv(t, 7, func(s map[string]any) { s["ollamaAllowedHosts"] = []string{"ollama.lan"} })
	for name, r := range uses(e, alice, "provider-1", saved) {
		// A prévia usa o endpoint do formulário, que aqui é outro.
		if name != "preview" && (r.status != http.StatusForbidden || !strings.Contains(string(r.body), "allowlist")) {
			t.Errorf("%s: %d %s", name, r.status, r.body)
		}
	}
	if len(e.fake.cfgs) != 0 {
		t.Error("a provider was built for a host that is no longer allowed")
	}
}

// personalRoutes são todas as rotas que servem providers pessoais.
func personalRoutes(e *testEnv, sealed string) map[string]response {
	e.t.Helper()
	routes := uses(e, alice, "provider-1", sealed)
	routes["seal"] = e.call(&alice, "POST", "me/providers/seal", personalBody("provider-1", aliceKey))
	return routes
}

func TestPersonalProvidersCanBeTurnedOff(t *testing.T) {
	saved := sealProvider(personalEnv(t, 7, nil), alice, personalBody("provider-1", aliceKey)).Sealed
	e := personalEnv(t, 7, func(s map[string]any) { s["personalProvidersEnabled"] = false })
	for name, r := range personalRoutes(e, saved) {
		if r.status != http.StatusForbidden || !strings.Contains(string(r.body), "disabled by the administrator") {
			t.Errorf("%s: %d %s", name, r.status, r.body)
		}
	}
	// Quem nunca configurou o plugin não os permite.
	if enabled := newEnv(t, nil).call(&alice, "GET", "settings", nil).json(t)["personalProvidersEnabled"]; enabled != false {
		t.Errorf("enabled by default: %v", enabled)
	}
}

func TestPersonalProvidersNeedAStorageKey(t *testing.T) {
	e := personalEnv(t, 0, nil)
	for name, r := range personalRoutes(e, "v1.x.y") {
		if r.status != http.StatusServiceUnavailable || !strings.Contains(string(r.body), "personal provider storage is not ready") {
			t.Errorf("%s: %d %s", name, r.status, r.body)
		}
	}
	if len(e.fake.cfgs) != 0 {
		t.Error("a provider was built without a storage key")
	}
	if settings := e.call(&alice, "GET", "settings", nil).json(t); settings["storageKeyId"] != nil {
		t.Errorf("storage key ID without a storage key: %v", settings)
	}
}

// O navegador manda o texto selado que encontrou. Quando não encontra nenhum, a
// resposta é a de um provider que não existe, também para um ID que é o de um
// provider global.
func TestPersonalReferenceWithoutAProviderIsNotFound(t *testing.T) {
	e := newEnv(t, withPersonal)
	for _, ref := range []string{"personal:provider-1", "personal:claude", "personal:", "personal:../x"} {
		for name, r := range map[string]response{
			"chat":   e.call(&alice, "POST", "chat", chatBody(ref)),
			"models": e.call(&alice, "POST", "models", map[string]any{"profile": ref}),
		} {
			// O navegador reconhece o erro pelo texto exato.
			if r.status != http.StatusNotFound || r.json(t)["error"] != "provider not found" {
				t.Errorf("%s %s: %d %s", name, ref, r.status, r.body)
			}
		}
	}
	// Um texto selado não muda qual provider global responde.
	sealed := sealProvider(e, alice, personalBody("claude", aliceKey)).Sealed
	ask := chatBody("global:claude")
	ask["sealed"] = sealed
	if r := e.call(&alice, "POST", "chat", ask); r.status != http.StatusOK || e.fake.lastCfg().APIKey != globalKey {
		t.Errorf("global provider with a sealed text: %d %s", r.status, r.body)
	}
}

func TestPersonalModelPreview(t *testing.T) {
	e := newEnv(t, withPersonal)
	const path = "me/models/preview"
	saved := sealProvider(e, alice, personalBody("provider-1", aliceKey)).Sealed
	for name, c := range map[string]struct {
		body map[string]any
		key  string
	}{
		"the stored key":  {map[string]any{"kind": "openai", "id": "provider-1", "sealed": saved}, aliceKey},
		"a typed key":     {map[string]any{"kind": "openai", "id": "provider-1", "sealed": saved, "apiKey": "sk-typed-new"}, "sk-typed-new"},
		"another kind":    {map[string]any{"kind": "anthropic", "id": "provider-1", "sealed": saved, "apiKey": "sk-typed-new"}, "sk-typed-new"},
		"an allowed host": {map[string]any{"kind": "ollama", "baseUrl": ollamaURL}, ""},
	} {
		r := e.call(&alice, "POST", path, c.body)
		if r.status != http.StatusOK || len(r.json(t)["models"].([]any)) != 3 {
			t.Fatalf("%s: %d %s", name, r.status, r.body)
		}
		if got := e.fake.lastCfg().APIKey; got != c.key {
			t.Errorf("%s: used %q, want %q", name, got, c.key)
		}
	}

	before := len(e.fake.cfgs)
	for name, c := range map[string]struct {
		body map[string]any
		want int
	}{
		"a host that is not allowed":              {map[string]any{"kind": "ollama", "baseUrl": "http://169.254.169.254"}, http.StatusForbidden},
		"a base URL for a cloud provider":         {map[string]any{"kind": "openai", "baseUrl": ollamaURL, "apiKey": "x"}, http.StatusBadRequest},
		"the stored key of another kind":          {map[string]any{"kind": "anthropic", "id": "provider-1", "sealed": saved}, http.StatusBadRequest},
		"no key":                                  {map[string]any{"kind": "openai"}, http.StatusBadRequest},
		"a kind that does not exist":              {map[string]any{"kind": "bogus", "apiKey": "x"}, http.StatusBadRequest},
		"the stored key of a provider with an ID": {map[string]any{"kind": "openai", "id": "claude"}, http.StatusBadRequest},
	} {
		if r := e.call(&alice, "POST", path, c.body); r.status != c.want {
			t.Errorf("%s: got %d want %d (%s)", name, r.status, c.want, r.body)
		}
	}
	if len(e.fake.cfgs) != before {
		t.Error("a rejected preview reached the provider factory")
	}
}

// Uma chave guardada para um host do Ollama não vai para outro, mesmo permitido.
func TestPreviewKeepsTheStoredKeyWithItsHost(t *testing.T) {
	e := newEnv(t, withPersonal)
	saved := sealProvider(e, alice, map[string]any{"id": "provider-1", "name": "Mine", "kind": "ollama", "baseUrl": ollamaURL, "apiKey": aliceKey}).Sealed
	for baseURL, key := range map[string]string{ollamaURL: aliceKey, "http://ollama.lan": ""} {
		body := map[string]any{"kind": "ollama", "baseUrl": baseURL, "id": "provider-1", "sealed": saved}
		if r := e.call(&alice, "POST", "me/models/preview", body); r.status != http.StatusOK {
			t.Fatalf("%s: %d %s", baseURL, r.status, r.body)
		}
		if got := e.fake.lastCfg(); got.APIKey != key || got.BaseURL != baseURL {
			t.Errorf("%s received %+v, want the key %q", baseURL, got, key)
		}
	}
}

// O maior provider que as regras aceitam passa, também quando é alterado com uma
// chave nova. Além disso, o pedido nem é lido.
func TestSizeOfAPersonalProvider(t *testing.T) {
	e := newEnv(t, withPersonal)
	largest := map[string]any{
		"id": "provider-1", "name": strings.Repeat("n", 100), "kind": "ollama",
		"baseUrl": ollamaURL + "/" + strings.Repeat("u", 2048-len(ollamaURL)-1), "apiKey": strings.Repeat("k", 4096),
	}
	sealed := sealProvider(e, alice, largest).Sealed
	largest["sealed"] = sealed
	sealProvider(e, alice, largest)
	if r := e.call(&alice, "POST", "models", map[string]any{"profile": "personal:provider-1", "sealed": sealed}); r.status != http.StatusOK {
		t.Errorf("the largest provider cannot be used: %d %s", r.status, r.body)
	}

	tooLong := strings.Repeat("x", maxProviderBytes)
	for path, body := range map[string]map[string]any{
		"models":            {"profile": "personal:provider-1", "sealed": tooLong},
		"me/providers/seal": {"id": "provider-1", "sealed": tooLong},
		"me/providers/test": {"id": "provider-1", "sealed": tooLong},
		"me/models/preview": {"id": "provider-1", "sealed": tooLong},
	} {
		if r := e.call(&alice, "POST", path, body); r.status != http.StatusRequestEntityTooLarge {
			t.Errorf("%s: %d %s", path, r.status, r.body)
		}
	}
}

func TestSealingProvidersHasAQuota(t *testing.T) {
	e := newEnv(t, withPersonal)
	for range vaultPerMinute {
		sealProvider(e, alice, personalBody("provider-1", aliceKey))
	}
	if r := e.call(&alice, "POST", "me/providers/seal", personalBody("provider-1", aliceKey)); r.status != http.StatusTooManyRequests {
		t.Errorf("over the quota: %d", r.status)
	}
	sealProvider(e, bob, personalBody("provider-1", aliceKey))
	if r := e.call(&alice, "POST", "chat", chatBody("global:claude")); r.status != http.StatusOK {
		t.Errorf("chat: %d %s", r.status, r.body)
	}
}

// Nem a chave nem o texto selado vão para o log, também quando não abre.
func TestPersonalProvidersInTheLog(t *testing.T) {
	logged := record(t)
	e := newEnv(t, withPersonal)
	saved := sealProvider(e, alice, personalBody("provider-1", aliceKey)).Sealed
	usesTheKey(e, alice, "provider-1", saved, aliceKey)
	refused(e, "another user", bob, "provider-1", saved)
	lines := logged.take()
	if !strings.Contains(lines, "personal_provider.seal") || !strings.Contains(lines, "Cannot open a personal provider") {
		t.Errorf("the log does not tell what happened: %s", lines)
	}
	for _, hidden := range []string{aliceKey, saved, saved[:40]} {
		if strings.Contains(lines, hidden) {
			t.Errorf("the log shows %q", hidden)
		}
	}
}

// Um texto selado que não abre também conta na cota de quem o manda.
func TestOpeningAPersonalProviderHasAQuota(t *testing.T) {
	const sealed = "v1.old.text"
	for path, c := range map[string]struct {
		quota int
		body  map[string]any
	}{
		"models":            {2, map[string]any{"profile": "personal:provider-1", "sealed": sealed}},
		"me/providers/test": {2, map[string]any{"id": "provider-1", "sealed": sealed}},
		"me/models/preview": {previewPerMinute, map[string]any{"id": "provider-1", "kind": "openai", "sealed": sealed}},
	} {
		e := newEnv(t, func(s map[string]any) {
			withPersonal(s)
			s["limits"] = map[string]any{"requestsPerMinute": 2}
		})
		for range c.quota {
			if r := e.call(&alice, "POST", path, c.body); r.status != http.StatusUnprocessableEntity {
				t.Errorf("%s: %d %s", path, r.status, r.body)
			}
		}
		if r := e.call(&alice, "POST", path, c.body); r.status != http.StatusTooManyRequests {
			t.Errorf("%s over the quota: %d %s", path, r.status, r.body)
		}
	}
}

func TestNameOfAPersonalProvider(t *testing.T) {
	e := newEnv(t, withPersonal)
	body := personalBody("provider-1", aliceKey)
	body["name"] = strings.Repeat("ã", 100)
	if saved := sealProvider(e, alice, body); saved.Name != body["name"] {
		t.Errorf("got %q", saved.Name)
	}
	body["name"] = strings.Repeat("ã", 101)
	if r := e.call(&alice, "POST", "me/providers/seal", body); r.status != http.StatusBadRequest {
		t.Errorf("101 characters: %d", r.status)
	}
}

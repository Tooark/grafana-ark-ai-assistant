package plugin

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/grafana/grafana-plugin-sdk-go/backend"

	"github.com/tooark/arkaiassistant/pkg/config"
	"github.com/tooark/arkaiassistant/pkg/history"
)

const (
	conversationID = "1-0011223344556677"
	otherID        = "2-8899aabbccddeeff"
	twoMessages    = `[{"role":"user","content":"Which region?"},{"role":"assistant","content":"South <b>&</b>","toolCalls":[{"id":"1","name":"x","arguments":{},"providerMeta":{"thoughtSignature":"sig"}}]}]`
)

func request(e *testEnv, u user, path, body string) (int, []byte) {
	e.t.Helper()
	var in any
	if body != "" {
		in = json.RawMessage(body)
	}
	r := e.call(&u, "POST", "me/conversations/"+path, in)
	return r.status, r.body
}

func conversation(id, title, messages string) string {
	return fmt.Sprintf(`{"id":%q,"title":%q,"dashboards":2,"messages":%s}`, id, title, messages)
}

type sealedAnswer struct {
	Login          string         `json:"login"`
	Header         history.Header `json:"header"`
	SealedHeader   string         `json:"sealedHeader"`
	SealedMessages string         `json:"sealedMessages"`
}

func seal(e *testEnv, u user, id, title string) sealedAnswer {
	e.t.Helper()
	status, body := request(e, u, "seal", conversation(id, title, twoMessages))
	var out sealedAnswer
	if err := json.Unmarshal(body, &out); err != nil || status != http.StatusOK {
		e.t.Fatalf("seal: %d %s", status, body)
	}
	return out
}

func openMessages(e *testEnv, u user, id, sealed string) (int, []byte) {
	e.t.Helper()
	in, _ := json.Marshal(map[string]string{"id": id, "messages": sealed})
	return request(e, u, "open-messages", string(in))
}

type headersAnswer struct {
	Login         string           `json:"login"`
	Conversations []history.Header `json:"conversations"`
}

func openHeaders(e *testEnv, u user, headers map[string]string) headersAnswer {
	e.t.Helper()
	in, _ := json.Marshal(map[string]any{"headers": headers})
	status, body := request(e, u, "open-headers", string(in))
	var out headersAnswer
	if err := json.Unmarshal(body, &out); err != nil || status != http.StatusOK {
		e.t.Fatalf("open the headers: %d %s", status, body)
	}
	return out
}

func TestConversationsBelongToOneUser(t *testing.T) {
	e := newEnv(t, nil)
	sealed := seal(e, alice, conversationID, "Which region?")
	if sealed.Login != "alice" || sealed.Header.Title != "Which region?" || sealed.Header.Dashboards != 2 {
		t.Errorf("sealed: %+v", sealed)
	}
	// O que vai para o armazenamento do Grafana não deixa ler nada.
	for _, clear := range []string{"region", "South", "alice"} {
		if strings.Contains(sealed.SealedHeader+sealed.SealedMessages, clear) {
			t.Errorf("%q can be read in what is stored", clear)
		}
	}

	status, body := openMessages(e, alice, conversationID, sealed.SealedMessages)
	if want := `{"messages":` + twoMessages + `}`; status != http.StatusOK || strings.TrimSpace(string(body)) != want {
		t.Errorf("the messages must come back unchanged: %d %s", status, body)
	}
	list := openHeaders(e, alice, map[string]string{conversationID: sealed.SealedHeader})
	if list.Login != "alice" || len(list.Conversations) != 1 || list.Conversations[0] != sealed.Header {
		t.Errorf("headers: %+v", list)
	}

	// Um administrador não é exceção, nem o mesmo login em outra organização.
	for _, other := range []user{bob, admin, alice2} {
		status, body := openMessages(e, other, conversationID, sealed.SealedMessages)
		if status != http.StatusUnprocessableEntity || strings.Contains(string(body), "region") {
			t.Errorf("%+v opens the messages: %d %s", other, status, body)
		}
		list := openHeaders(e, other, map[string]string{conversationID: sealed.SealedHeader})
		if want := (history.Header{ID: conversationID, Unreadable: true}); len(list.Conversations) != 1 || list.Conversations[0] != want {
			t.Errorf("%+v opens the header: %+v", other, list)
		}
		if list.Login != other.login {
			t.Errorf("the answer names %q, not who asked (%q)", list.Login, other.login)
		}
	}
}

// Cada parte só abre como o que é: o navegador, ou quem mexer no banco de dados
// do Grafana, não troca uma pela outra.
func TestSealedPartsCannotBeSwapped(t *testing.T) {
	e := newEnv(t, nil)
	first, second := seal(e, alice, conversationID, "First"), seal(e, alice, otherID, "Second")
	parts := strings.Split(first.SealedMessages, ".")
	for name, sealed := range map[string]string{
		"the header as messages":    first.SealedHeader,
		"messages of another one":   second.SealedMessages,
		"cut":                       first.SealedMessages[:len(first.SealedMessages)-8],
		"sealed with another key":   parts[0] + ".000000000000." + parts[2],
		"not sealed":                twoMessages,
		"nothing":                   "",
		"with other bytes in front": parts[0] + "." + parts[1] + ".AAAA" + parts[2],
	} {
		status, body := openMessages(e, alice, conversationID, sealed)
		if status != http.StatusUnprocessableEntity || !strings.Contains(string(body), "cannot open the conversation") {
			t.Errorf("%s: %d %s", name, status, body)
		}
	}
	for id, sealed := range map[string]string{conversationID: second.SealedHeader, otherID: first.SealedMessages} {
		if list := openHeaders(e, alice, map[string]string{id: sealed}); !list.Conversations[0].Unreadable {
			t.Errorf("a header of another conversation opened: %+v", list)
		}
	}
}

func TestConversationListOrder(t *testing.T) {
	e := newEnv(t, nil)
	start := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	headers := map[string]string{"9-ffffffffffffffff": "damaged"}
	for i, id := range []string{"1-0000000000000001", "2-0000000000000002", "3-0000000000000003"} {
		e.app.now = func() time.Time { return start.Add(time.Duration(i) * time.Hour) }
		headers[id] = seal(e, alice, id, "x").SealedHeader
	}
	var got []string
	for _, h := range openHeaders(e, alice, headers).Conversations {
		got = append(got, h.ID[:1])
	}
	if order := strings.Join(got, ""); order != "3219" {
		t.Errorf("newest first and the unreadable one last, got %s", order)
	}
	if list := openHeaders(e, alice, map[string]string{}); list.Conversations == nil || len(list.Conversations) != 0 {
		t.Errorf("no conversations must be an empty list: %+v", list)
	}
}

func TestConversationInput(t *testing.T) {
	e := newEnv(t, nil)
	for name, body := range map[string]string{
		"no body":             ``,
		"no fields":           `{}`,
		"no ID":               conversation("", "x", twoMessages),
		"an ID with a path":   conversation("1-../../x", "x", twoMessages),
		"no messages":         conversation(conversationID, "x", `[]`),
		"messages as text":    conversation(conversationID, "x", `"x"`),
		"a list of numbers":   conversation(conversationID, "x", `[1]`),
		"negative dashboards": `{"id":"` + conversationID + `","dashboards":-1,"messages":[{}]}`,
		"an owner":            `{"id":"` + conversationID + `","messages":[{}],"owner":"bob"}`,
	} {
		if status, answer := request(e, alice, "seal", body); status != http.StatusBadRequest {
			t.Errorf("seal, %s: %d %s", name, status, answer)
		}
	}
	if status, answer := openMessages(e, alice, "", "x"); status != http.StatusBadRequest {
		t.Errorf("open without an ID: %d %s", status, answer)
	}
	if status, answer := request(e, alice, "open-headers", `{"headers":{},"login":"bob"}`); status != http.StatusBadRequest {
		t.Errorf("open for somebody else: %d %s", status, answer)
	}
	// Acima do limite das mensagens, e acima do que o backend aceita receber.
	for _, size := range []int{history.MaxMessageBytes + 1, history.MaxMessageBytes + 1<<20} {
		big := conversation(conversationID, "x", `[{"content":"`+strings.Repeat("x", size)+`"}]`)
		if status, answer := request(e, alice, "seal", big); status != http.StatusRequestEntityTooLarge || !strings.Contains(string(answer), "too long") {
			t.Errorf("%d bytes: %d %s", size, status, answer)
		}
	}
	list := `{"headers":{"` + conversationID + `":"` + strings.Repeat("x", maxHeadersBytes) + `"}}`
	if status, answer := request(e, alice, "open-headers", list); status != http.StatusRequestEntityTooLarge {
		t.Errorf("a list above the limit: %d %.80s", status, answer)
	}
}

// Se a maior lista possível não coubesse, quem a tem não abriria nem excluiria
// mais nada.
func TestTheLargestHistoryCanBeOpened(t *testing.T) {
	e := newEnv(t, nil)
	// Em JSON, "<" vira seis bytes, o maior tamanho de um caractere.
	sealed := seal(e, alice, conversationID, strings.Repeat("<", 500)).SealedHeader
	headers := map[string]string{}
	for i := range config.MaxSavedConversations {
		headers[fmt.Sprintf("%d-0011223344556677", i+1)] = sealed
	}
	body, _ := json.Marshal(map[string]any{"headers": headers})
	status, answer := request(e, alice, "open-headers", string(body))
	var out struct {
		Conversations []history.Header `json:"conversations"`
	}
	if err := json.Unmarshal(answer, &out); err != nil || status != http.StatusOK || len(out.Conversations) != config.MaxSavedConversations {
		t.Errorf("%d bytes: %d %.80s", len(body), status, answer)
	}
}

// Quem pode ler o Grafana pode enviar isto: não pode custar muito mais memória
// do que o próprio texto.
func TestCheckingMessagesIsCheap(t *testing.T) {
	raw := json.RawMessage("[" + strings.Repeat("{},", 500_000) + "{}]")
	allocations := testing.AllocsPerRun(1, func() {
		if err := checkMessages(raw); err != nil {
			t.Error(err)
		}
	})
	if allocations > 100 {
		t.Errorf("%.0f allocations", allocations)
	}
}

// Um ajuste que não pode ser lido esconde o que o administrador desligou, então
// nada é selado. E o motivo não é a falta da chave.
func TestBrokenSettingsFailClosed(t *testing.T) {
	key := base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{7}, 32))
	app, err := newApp(context.Background(), backend.AppInstanceSettings{
		JSONData:                []byte(`{"savedConversations":false,"limits":{"requestsPerMinute":"30"}}`),
		DecryptedSecureJSONData: map[string]string{"storageKey": key},
	}, (&fakeProvider{}).factory)
	if err != nil {
		t.Fatal(err)
	}
	e := &testEnv{t: t, app: app}
	if status, body := request(e, alice, "seal", conversation(conversationID, "x", twoMessages)); status != http.StatusServiceUnavailable {
		t.Errorf("seal: %d %s", status, body)
	}
	settings := e.call(&admin, "GET", "settings", nil).json(t)
	if settings["storageError"] != "the plugin settings could not be read" || settings["configError"] == nil || settings["login"] != admin.login {
		t.Errorf("settings: %v", settings)
	}
}

// Desligar o salvamento não tira de ninguém o que já está salvo.
func TestSavingCanBeTurnedOff(t *testing.T) {
	sealed := seal(newEnv(t, nil), alice, conversationID, "Before")
	e := newEnv(t, func(s map[string]any) { s["savedConversations"] = false })
	if status, _ := request(e, alice, "seal", conversation(conversationID, "x", twoMessages)); status != http.StatusForbidden {
		t.Errorf("seal: %d", status)
	}
	if status, body := openMessages(e, alice, conversationID, sealed.SealedMessages); status != http.StatusOK {
		t.Errorf("open: %d %s", status, body)
	}
	if list := openHeaders(e, alice, map[string]string{conversationID: sealed.SealedHeader}); list.Conversations[0].Title != "Before" {
		t.Errorf("headers: %+v", list)
	}
	settings := e.call(&alice, "GET", "settings", nil).json(t)
	if settings["historyEnabled"] != false || settings["storageReady"] != true || settings["login"] != alice.login {
		t.Errorf("settings: %v", settings)
	}
}

func TestNoStorageKeyFailsClosed(t *testing.T) {
	jsonData, _ := json.Marshal(defaultSettings())
	app, err := newApp(context.Background(), backend.AppInstanceSettings{JSONData: jsonData}, (&fakeProvider{}).factory)
	if err != nil {
		t.Fatal(err)
	}
	e := &testEnv{t: t, app: app}
	for path, body := range map[string]string{
		"seal":          conversation(conversationID, "x", twoMessages),
		"open-headers":  `{"headers":{}}`,
		"open-messages": `{"id":"` + conversationID + `","messages":"x"}`,
	} {
		if status, answer := request(e, alice, path, body); status != http.StatusServiceUnavailable {
			t.Errorf("%s without a storage key: %d %s", path, status, answer)
		}
	}
	// Todos sabem que não está pronto; por quê, só um administrador.
	for u, explained := range map[user]bool{alice: false, admin: true} {
		settings := e.call(&u, "GET", "settings", nil).json(t)
		if _, ok := settings["storageError"]; ok != explained || settings["storageReady"] != false {
			t.Errorf("%s: %v", u.login, settings)
		}
	}
}

// Uma janela que salva sem parar não tira de ninguém o chat, nem o dela.
func TestConversationsHaveTheirOwnQuota(t *testing.T) {
	e := newEnv(t, nil)
	for range vaultPerMinute {
		openHeaders(e, alice, map[string]string{})
	}
	if status, _ := request(e, alice, "open-headers", `{"headers":{}}`); status != http.StatusTooManyRequests {
		t.Errorf("over the quota: %d", status)
	}
	openHeaders(e, bob, map[string]string{})
	if r := e.call(&alice, "POST", "chat", chatBody("global:claude")); r.status != http.StatusOK {
		t.Errorf("chat: %d %s", r.status, r.body)
	}
}

func TestDashboardToolNeedsTheAdministrator(t *testing.T) {
	const profile = "global:claude"
	ask := map[string]any{"profile": profile, "model": "model-a", "useTools": true,
		"messages": []map[string]any{{"role": "user", "content": "create a dashboard"}}}
	e := newEnv(t, func(s map[string]any) { delete(s, "enabledTools") })
	if r := e.call(&alice, "POST", "chat", ask); r.status != http.StatusOK {
		t.Fatalf("%d %s", r.status, r.body)
	}
	if names := strings.Join(e.fake.lastTools(), ","); strings.Contains(names, "create_dashboard") {
		t.Errorf("offered by default: %s", names)
	}
	e = newEnv(t, func(s map[string]any) { s["enabledTools"] = []string{"list_dashboards", "create_dashboard"} })
	// Habilitada, ela é para Editors, a menos que o administrador escolha outro
	// papel.
	if r := e.call(&editor, "POST", "chat", ask); r.status != http.StatusOK {
		t.Fatalf("%d %s", r.status, r.body)
	}
	if names := strings.Join(e.fake.lastTools(), ","); !strings.Contains(names, "create_dashboard") {
		t.Errorf("not offered although enabled: %s", names)
	}
}

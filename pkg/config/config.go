// Package config interpreta e valida as configurações do plugin de app
// guardadas pelo Grafana: valores não secretos em jsonData, segredos em
// secureJsonData.
package config

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"

	"github.com/tooark/arkaiassistant/pkg/llm"
	"github.com/tooark/arkaiassistant/pkg/netguard"
	"github.com/tooark/arkaiassistant/pkg/tools"
)

// Chaves do JSON seguro.
const (
	// StorageKeySecret guarda a chave AES-256 em base64 das conversas salvas.
	StorageKeySecret = "storageKey"
	// providerKeyPrefix + ID do provider guarda a chave de API de um provider
	// global.
	providerKeyPrefix = "providerKey_"
)

// ProviderSecretKey retorna a chave em secureJsonData de um provider global.
func ProviderSecretKey(id string) string { return providerKeyPrefix + id }

// Papéis básicos de organização do Grafana, do menor para o maior.
var roleRank = map[string]int{"Viewer": 1, "Editor": 2, "Admin": 3}

// ValidRole informa se r é um papel básico que pode ser usado como papel
// mínimo.
func ValidRole(r string) bool { _, ok := roleRank[r]; return ok }

// RoleAtLeast informa se role é pelo menos min.
func RoleAtLeast(role, min string) bool {
	have, ok := roleRank[role]
	return ok && have >= roleRank[min]
}

var idPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,39}$`)

// ValidID informa se id é um ID válido de perfil de provider.
func ValidID(id string) bool { return idPattern.MatchString(id) }

// GlobalProvider é um perfil de provider configurado por um administrador.
type GlobalProvider struct {
	ID            string   `json:"id"`
	Name          string   `json:"name"`
	Kind          llm.Kind `json:"kind"`
	BaseURL       string   `json:"baseUrl,omitempty"`
	DefaultModel  string   `json:"defaultModel,omitempty"`
	AllowedModels []string `json:"allowedModels,omitempty"`
	Enabled       bool     `json:"enabled"`
	// MinRole é o menor papel de organização que pode usá-lo. O padrão é
	// Viewer.
	MinRole string `json:"minRole,omitempty"`
}

// Limits são limites de segurança por usuário. O backend aplica todos, menos o
// de conversas salvas, que é do navegador.
type Limits struct {
	RequestsPerMinute     int `json:"requestsPerMinute,omitempty"`
	MaxConcurrent         int `json:"maxConcurrent,omitempty"`
	MaxOutputTokens       int `json:"maxOutputTokens,omitempty"`
	MaxToolRounds         int `json:"maxToolRounds,omitempty"`
	RequestTimeoutSeconds int `json:"requestTimeoutSeconds,omitempty"`
	// OllamaContextTokens é a janela de contexto pedida ao Ollama. Valores
	// maiores leem dashboards maiores, mas usam mais memória de GPU.
	OllamaContextTokens int `json:"ollamaContextTokens,omitempty"`
	// MaxSavedConversations é quantas conversas um usuário pode ter salvas. O
	// backend não guarda nem conta as conversas, então quem recusa mais uma é
	// a página.
	MaxSavedConversations int `json:"maxSavedConversations,omitempty"`
}

// Settings é o jsonData interpretado.
type Settings struct {
	Providers []GlobalProvider `json:"providers"`
	// ProviderSeq é o maior número já usado em um ID "provider-<n>". A página
	// de configuração o mantém, para que o ID de um provider removido não seja
	// dado a um novo. O backend apenas o repassa.
	ProviderSeq int `json:"providerSeq,omitempty"`
	// PersonalProvidersEnabled permite que os usuários cadastrem seus próprios
	// providers.
	PersonalProvidersEnabled bool `json:"personalProvidersEnabled"`
	// OllamaAllowedHosts são os únicos hosts que providers pessoais do Ollama
	// podem usar.
	OllamaAllowedHosts []string `json:"ollamaAllowedHosts,omitempty"`
	// SavedConversations permite que os usuários salvem conversas no Grafana,
	// seladas com a chave de armazenamento. Cada conversa é temporária até que
	// seu usuário escolha salvá-la, então isso é permitido a menos que seja
	// desligado. Desligado, o que já foi salvo ainda pode ser aberto e excluído.
	SavedConversations *bool `json:"savedConversations,omitempty"`
	// EnabledTools são os nomes das ferramentas oferecidas aos modelos. nil
	// significa os padrões.
	EnabledTools []string `json:"enabledTools"`
	// ToolMinRoles é o menor papel de organização que recebe uma ferramenta,
	// por nome de ferramenta. Uma ferramenta sem entrada tem seu próprio
	// padrão. Isso restringe o que o assistente oferece; o que um usuário pode
	// fazer no Grafana continua sendo decidido pelo Grafana.
	ToolMinRoles map[string]string `json:"toolMinRoles,omitempty"`
	// AllowDataToCloud permite que ferramentas que retornam dados de métricas,
	// logs ou alertas sejam usadas com providers de nuvem (qualquer um que não
	// seja o Ollama).
	AllowDataToCloud bool `json:"allowDataToCloud"`
	// Instructions são as notas do administrador sobre este ambiente,
	// acrescentadas ao prompt de sistema. Todo usuário do Grafana pode lê-las
	// em jsonData.
	Instructions string `json:"instructions,omitempty"`
	// Diagnostics habilita GET /whoami, usado por scripts/poc-authz.mjs. Só
	// para instâncias de teste; não há opção para isso na UI.
	Diagnostics bool   `json:"diagnostics,omitempty"`
	Limits      Limits `json:"limits"`
}

// HistoryEnabled informa se os usuários podem salvar conversas.
func (s Settings) HistoryEnabled() bool {
	return s.SavedConversations == nil || *s.SavedConversations
}

// Config é a configuração completa e validada do plugin.
type Config struct {
	Settings
	providerKeys map[string]string
	storageKey   []byte
	storageErr   error
}

// Valores padrão dos limites.
const (
	DefaultRequestsPerMinute  = 20
	DefaultMaxConcurrent      = 2
	DefaultMaxOutputTokens    = 4096
	DefaultMaxToolRounds      = 8
	DefaultTimeoutSeconds     = 300 // modelos locais podem ser lentos
	DefaultOllamaContext      = 8192
	DefaultSavedConversations = 100
)

// MaxSavedConversations é o maior limite de conversas salvas que um
// administrador pode escolher. A lista de um usuário é um objeto só, lido e
// gravado inteiro a cada resposta de uma conversa salva.
const MaxSavedConversations = 1000

// MaxInstructions deixa espaço para a conversa em janelas de contexto
// pequenas.
const MaxInstructions = 4000

func clamp(v, def, min, max int) int {
	if v == 0 {
		return def
	}
	if v < min {
		return min
	}
	if v > max {
		return max
	}
	return v
}

// Parse lê jsonData e os segredos descriptografados. Providers globais
// inválidos são reportados como erros; nada é descartado em silêncio.
func Parse(jsonData []byte, secrets map[string]string) (*Config, error) {
	cfg := &Config{providerKeys: map[string]string{}}
	if len(jsonData) > 0 {
		if err := json.Unmarshal(jsonData, &cfg.Settings); err != nil {
			return nil, fmt.Errorf("invalid plugin settings: %w", err)
		}
	}
	l := &cfg.Limits
	l.RequestsPerMinute = clamp(l.RequestsPerMinute, DefaultRequestsPerMinute, 1, 600)
	l.MaxConcurrent = clamp(l.MaxConcurrent, DefaultMaxConcurrent, 1, 20)
	l.MaxOutputTokens = clamp(l.MaxOutputTokens, DefaultMaxOutputTokens, 256, 64000)
	l.MaxToolRounds = clamp(l.MaxToolRounds, DefaultMaxToolRounds, 1, 20)
	l.RequestTimeoutSeconds = clamp(l.RequestTimeoutSeconds, DefaultTimeoutSeconds, 10, 600)
	l.OllamaContextTokens = clamp(l.OllamaContextTokens, DefaultOllamaContext, 4096, 262144)
	l.MaxSavedConversations = clamp(l.MaxSavedConversations, DefaultSavedConversations, 1, MaxSavedConversations)

	if cfg.EnabledTools == nil {
		cfg.EnabledTools = append([]string(nil), tools.DefaultEnabled...)
	}
	var errs []error
	for _, name := range cfg.EnabledTools {
		if _, ok := tools.Lookup(name); !ok {
			errs = append(errs, fmt.Errorf("unknown tool %q", name))
		}
	}
	// Uma entrada ruim é reportada. Um papel que não pode ser lido nunca abre
	// uma ferramenta além do que o administrador quis: ele vira Admin.
	for name, role := range cfg.ToolMinRoles {
		if _, ok := tools.Lookup(name); !ok {
			errs = append(errs, fmt.Errorf("minimum role for unknown tool %q", name))
			delete(cfg.ToolMinRoles, name)
		} else if !ValidRole(role) {
			errs = append(errs, fmt.Errorf("tool %q: invalid minimum role %q, only Admin gets it", name, role))
			cfg.ToolMinRoles[name] = "Admin"
		}
	}
	cfg.Instructions = strings.TrimSpace(cfg.Instructions)
	if len(cfg.Instructions) > MaxInstructions {
		errs = append(errs, fmt.Errorf("the instructions are longer than %d bytes and are not used", MaxInstructions))
		cfg.Instructions = ""
	}

	// Providers inválidos são descartados (e reportados) para que uma entrada
	// ruim não desabilite os outros.
	seen := map[string]bool{}
	valid := make([]GlobalProvider, 0, len(cfg.Providers))
	for _, p := range cfg.Providers {
		if p.MinRole == "" {
			p.MinRole = "Viewer"
		}
		if err := validateGlobal(p); err != nil {
			errs = append(errs, fmt.Errorf("provider %q: %w", p.ID, err))
			continue
		}
		if seen[p.ID] {
			errs = append(errs, fmt.Errorf("provider %q: duplicate ID", p.ID))
			continue
		}
		seen[p.ID] = true
		cfg.providerKeys[p.ID] = secrets[ProviderSecretKey(p.ID)]
		valid = append(valid, p)
	}
	cfg.Providers = valid

	if raw := secrets[StorageKeySecret]; raw != "" {
		key, err := base64.StdEncoding.DecodeString(strings.TrimSpace(raw))
		if err != nil || len(key) != 32 {
			cfg.storageErr = errors.New("storage key must be 32 bytes, base64 encoded")
		} else {
			cfg.storageKey = key
		}
	} else {
		cfg.storageErr = errors.New("storage key is not configured")
	}
	return cfg, errors.Join(errs...)
}

func validateGlobal(p GlobalProvider) error {
	if !ValidID(p.ID) {
		return errors.New("ID must match [a-z0-9][a-z0-9-]{0,39}")
	}
	if !p.Kind.Valid() {
		return fmt.Errorf("unsupported kind %q", p.Kind)
	}
	if strings.TrimSpace(p.Name) == "" {
		return errors.New("name is required")
	}
	if !ValidRole(p.MinRole) {
		return fmt.Errorf("invalid minimum role %q", p.MinRole)
	}
	if p.Kind == llm.KindOllama && p.BaseURL == "" {
		// "Ollama" é nome próprio, e a interface traduz esta mensagem pelo texto exato.
		return errors.New("Ollama requires a base URL") //nolint:staticcheck
	}
	if p.BaseURL != "" {
		if _, err := netguard.ValidateBaseURL(p.BaseURL); err != nil {
			return err
		}
	}
	return nil
}

// ProviderKey retorna a chave de API de um provider global.
func (c *Config) ProviderKey(id string) string { return c.providerKeys[id] }

// HasProviderKey informa se um provider global tem chave de API.
func (c *Config) HasProviderKey(id string) bool { return c.providerKeys[id] != "" }

// StorageKey retorna a chave com que o backend sela o que é de um usuário, ou o
// motivo de ela estar indisponível.
func (c *Config) StorageKey() ([]byte, error) { return c.storageKey, c.storageErr }

// FindGlobal retorna o provider global de ID id.
func (c *Config) FindGlobal(id string) (GlobalProvider, bool) {
	for _, p := range c.Providers {
		if p.ID == id {
			return p, true
		}
	}
	return GlobalProvider{}, false
}

// ToolMinRole é o menor papel de organização que recebe uma ferramenta.
func (c *Config) ToolMinRole(name string) string {
	if role, ok := c.ToolMinRoles[name]; ok {
		return role
	}
	if t, ok := tools.Lookup(name); ok && t.MinRole != "" {
		return t.MinRole
	}
	return "Viewer"
}

// ToolAllowed informa se um usuário com este papel de organização recebe uma
// ferramenta: ela está habilitada e o papel é alto o suficiente. Um papel
// desconhecido não recebe nada.
func (c *Config) ToolAllowed(name, role string) bool {
	return c.ToolEnabled(name) && RoleAtLeast(role, c.ToolMinRole(name))
}

// ToolEnabled informa se uma ferramenta está habilitada pelo administrador.
func (c *Config) ToolEnabled(name string) bool {
	for _, n := range c.EnabledTools {
		if n == name {
			return true
		}
	}
	return false
}

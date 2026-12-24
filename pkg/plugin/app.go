package plugin

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/backend/instancemgmt"
	"github.com/grafana/grafana-plugin-sdk-go/backend/log"
	"github.com/grafana/grafana-plugin-sdk-go/backend/resource/httpadapter"

	"github.com/tooark/arkaiassistant/pkg/config"
	"github.com/tooark/arkaiassistant/pkg/llm"
	"github.com/tooark/arkaiassistant/pkg/netguard"
	"github.com/tooark/arkaiassistant/pkg/providers"
	"github.com/tooark/arkaiassistant/pkg/ratelimit"
	"github.com/tooark/arkaiassistant/pkg/vault"
)

// PluginID é o ID do plugin no Grafana.
const PluginID = "tooark-arkaiassistant-app"

var (
	_ backend.CallResourceHandler   = (*App)(nil)
	_ instancemgmt.InstanceDisposer = (*App)(nil)
	_ backend.CheckHealthHandler    = (*App)(nil)
)

// ProviderFactory constrói um adaptador de provider; substituído nos testes.
type ProviderFactory func(cfg llm.Config) (llm.Provider, error)

// App é uma instância do plugin. O Grafana cria uma por organização e a recria
// sempre que as configurações do plugin mudam.
type App struct {
	backend.CallResourceHandler

	cfg     *config.Config
	cfgErr  error
	limiter *ratelimit.Limiter
	// A listagem de modelos durante a edição de um provider tem cota própria,
	// para que os formulários de edição não esgotem os limites do chat (e
	// vice-versa).
	previewLimiter *ratelimit.Limiter
	// Selar e abrir o que o navegador guarda também tem.
	vaultLimiter *ratelimit.Limiter

	// httpClient é o de todos os providers desta instância: as conexões são
	// reaproveitadas entre as rodadas de uma conversa e fechadas em Dispose.
	httpClient  *http.Client
	newProvider ProviderFactory
	now         func() time.Time

	// vault sela o que o navegador guarda. Sem uma chave de armazenamento, é nil
	// e vaultErr diz por quê.
	vault    *vault.Vault
	vaultErr error
}

// NewApp cria uma instância a partir das configurações do app.
func NewApp(ctx context.Context, settings backend.AppInstanceSettings) (instancemgmt.Instance, error) {
	return newApp(ctx, settings, providers.New)
}

func newApp(ctx context.Context, settings backend.AppInstanceSettings, factory ProviderFactory) (*App, error) {
	cfg, err := config.Parse(settings.JSONData, settings.DecryptedSecureJSONData)
	unreadable := cfg == nil
	if unreadable {
		// Configurações que não puderam ser interpretadas: roda com uma
		// configuração vazia, sem os segredos, e reporta.
		cfg, _ = config.Parse(nil, nil)
	}
	if err != nil {
		log.DefaultLogger.FromContext(ctx).Warn("Plugin settings have problems", "error", err)
	}
	httpClient, clientErr := netguard.NewHTTPClient(time.Duration(cfg.Limits.RequestTimeoutSeconds) * time.Second)
	if clientErr != nil {
		return nil, fmt.Errorf("create the HTTP client: %w", clientErr)
	}
	a := &App{
		cfg:            cfg,
		cfgErr:         err,
		limiter:        ratelimit.New(cfg.Limits.RequestsPerMinute, cfg.Limits.MaxConcurrent),
		previewLimiter: ratelimit.New(previewPerMinute, previewConcurrent),
		vaultLimiter:   ratelimit.New(vaultPerMinute, vaultConcurrent),
		httpClient:     httpClient,
		newProvider:    factory,
		now:            time.Now,
	}
	a.vault, a.vaultErr = openVault(cfg)
	if unreadable {
		// A chave não falta: o que não se sabe é o que o administrador permitiu.
		a.vaultErr = errors.New("the plugin settings could not be read")
	}
	mux := http.NewServeMux()
	a.registerRoutes(mux)
	a.CallResourceHandler = httpadapter.New(mux)
	return a, nil
}

func openVault(cfg *config.Config) (*vault.Vault, error) {
	key, err := cfg.StorageKey()
	if err != nil {
		return nil, err
	}
	return vault.New(key)
}

// Dispose é chamado quando as configurações mudam e uma nova instância
// substitui esta. Requisições em andamento não são interrompidas.
func (a *App) Dispose() { a.httpClient.CloseIdleConnections() }

// CheckHealth reporta problemas de configuração à UI de administração.
func (a *App) CheckHealth(_ context.Context, _ *backend.CheckHealthRequest) (*backend.CheckHealthResult, error) {
	if a.cfgErr != nil {
		return &backend.CheckHealthResult{Status: backend.HealthStatusError, Message: a.cfgErr.Error()}, nil
	}
	return &backend.CheckHealthResult{Status: backend.HealthStatusOk, Message: "ok"}, nil
}

func (a *App) timeout() time.Duration {
	return time.Duration(a.cfg.Limits.RequestTimeoutSeconds) * time.Second
}

// buildProvider retorna um adaptador para um perfil resolvido.
func (a *App) buildProvider(p resolvedProfile) (llm.Provider, error) {
	return a.newProvider(llm.Config{
		Kind:       p.Kind,
		BaseURL:    p.BaseURL,
		APIKey:     p.apiKey,
		HTTPClient: a.httpClient,
	})
}

package main

import (
	"os"

	"github.com/grafana/grafana-plugin-sdk-go/backend/app"
	"github.com/grafana/grafana-plugin-sdk-go/backend/log"
	"github.com/tooark/arkaiassistant/pkg/plugin"
)

func main() {
	// Começa a escutar as requisições enviadas pelo Grafana. Esta chamada é
	// bloqueante: só termina quando o Grafana encerra o processo ou quando o
	// plugin decide sair por conta própria com os.Exit. Manage gerencia
	// automaticamente o ciclo de vida das instâncias do app. Recebe a factory de
	// instâncias do app como primeiro argumento. Essa factory é chamada
	// automaticamente a cada requisição recebida do Grafana para criar
	// instâncias diferentes de `App` (por ID de plugin).
	if err := app.Manage("tooark-arkaiassistant-app", plugin.NewApp, app.ManageOpts{}); err != nil {
		log.DefaultLogger.Error("The plugin stopped", "error", err)
		os.Exit(1)
	}
}

//go:build mage
// +build mage

package main

import (
	"os"
	"os/exec"

	// mage:import
	build "github.com/grafana/grafana-plugin-sdk-go/build"
)

func init() {
	// Mantém as pastas da máquina de build, e com elas o nome do seu usuário, fora dos binários.
	_ = build.SetBeforeBuildCallback(func(cfg build.Config) (build.Config, error) {
		if cfg.Env == nil {
			cfg.Env = map[string]string{}
		}
		cfg.Env["GOFLAGS"] = "-trimpath"
		return cfg, nil
	})
}

// Notices escreve as licenças de terceiros na pasta do plugin compilado. Vem
// depois das builds do frontend e do backend, porque lê o que elas produziram.
func Notices() error {
	cmd := exec.Command("node", "scripts/third-party-notices.mjs")
	cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	return cmd.Run()
}

// Default configura o target padrão.
var Default = build.BuildAll

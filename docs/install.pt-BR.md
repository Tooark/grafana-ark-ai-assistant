# Instalar pelo GitHub

> Versão em português do [install.md](./install.md). Em caso de divergência, vale a versão em inglês.

Para um Grafana que não recebe o plugin do catálogo do Grafana. Precisa ser o Grafana 13.2 ou mais recente em um servidor seu: o Grafana Cloud não carrega plugins sem assinatura. Uma versão que o Grafana ainda não assinou é uma prévia: use-a em um servidor onde você aceita isso.

O `0.1.0` abaixo representa a versão. A mais nova está na [última versão publicada](https://github.com/Tooark/grafana-ark-ai-assistant/releases/latest).

## Permitir o plugin

Só se a versão não é assinada. O Grafana passa a carregar este plugin sem verificar quem o fez. Separe-o com uma vírgula dos outros plugins que já estão na lista.

No `grafana.ini`:

```ini
[plugins]
allow_loading_unsigned_plugins = tooark-arkaiassistant-app
```

Em um contêiner, a mesma opção é uma variável de ambiente, como abaixo.

## Instalar

### Em um contêiner

O Grafana baixa o plugin quando inicia. Com o Docker Compose:

```yaml
services:
  grafana:
    image: grafana/grafana:13.4.1 # 13.2 ou mais recente
    environment:
      GF_PLUGINS_ALLOW_LOADING_UNSIGNED_PLUGINS: tooark-arkaiassistant-app
      GF_PLUGINS_PREINSTALL_SYNC: tooark-arkaiassistant-app@0.1.0@https://github.com/Tooark/grafana-ark-ai-assistant/releases/download/v0.1.0/tooark-arkaiassistant-app-0.1.0.zip
```

As duas variáveis são as mesmas no chart do Helm do Grafana, em `env`.

### Em um servidor

```bash
sudo grafana cli --pluginUrl https://github.com/Tooark/grafana-ark-ai-assistant/releases/download/v0.1.0/tooark-arkaiassistant-app-0.1.0.zip plugins install tooark-arkaiassistant-app
sudo systemctl restart grafana-server
```

### A partir do arquivo zip

Para um servidor sem acesso à internet, ou para conferir antes onde o zip foi compilado:

```bash
gh attestation verify tooark-arkaiassistant-app-0.1.0.zip --repo Tooark/grafana-ark-ai-assistant
```

Copie o zip para o servidor. O `--pluginUrl` também aceita o caminho de um arquivo, ou você extrai o zip no diretório de plugins do Grafana, por exemplo `/var/lib/grafana/plugins/`. O resultado é a pasta `tooark-arkaiassistant-app`. Depois, reinicie o Grafana.

Continue em [Primeiros passos](../README.pt-BR.md#primeiros-passos).

## Atualizar

Troque a versão e o endereço e faça o mesmo de novo: a versão nova toma o lugar da antiga. Se você mesmo extrai o zip, exclua a pasta antes. As configurações e o que as pessoas salvaram estão no banco de dados do Grafana e ficam.

## Remover

Antes, peça às pessoas que excluam as conversas e os providers pessoais delas, porque remover o plugin não exclui nada do que guardaram. [Dados de um usuário](03-security.pt-BR.md#dados-de-um-usuário) descreve o que fazer quando isso não é mais possível.

Em um contêiner, retire `GF_PLUGINS_PREINSTALL_SYNC` antes de excluir a pasta do plugin, ou o Grafana o instala de novo.

Para compilar o plugin você mesmo, veja [Preparação do ambiente](../CONTRIBUTING.pt-BR.md#preparação-do-ambiente) no guia de contribuição.

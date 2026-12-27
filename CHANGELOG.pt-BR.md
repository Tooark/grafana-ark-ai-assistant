# Changelog

> Versão em português do [CHANGELOG.md](https://github.com/Tooark/grafana-ark-ai-assistant/blob/main/CHANGELOG.md). Em caso de divergência, vale a versão em inglês.

Todas as mudanças relevantes deste projeto são registradas aqui. O formato é baseado no [Keep a Changelog](https://keepachangelog.com/), e as versões seguem o [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.0] - 2026-12-30

A primeira versão. Precisa do Grafana 13.2 ou mais recente.

### Adicionado

- **Chat dentro do Grafana**, em uma página própria e em uma janela em todo dashboard. A janela conhece o dashboard, o painel, o período e as variáveis que estão na tela.
- **O seu próprio provider de IA**: Anthropic, OpenAI, Google Gemini, OpenRouter, Ollama, ou um servidor compatível com a API Chat Completions da OpenAI. Os administradores configuram providers para todos, com um papel mínimo e uma lista de modelos permitidos. Se eles permitirem, os usuários adicionam providers com chaves próprias. [Quais foram testados](https://github.com/Tooark/grafana-ark-ai-assistant/blob/main/README.pt-BR.md#providers-de-ia).
- **Ferramentas que leem o Grafana com a sessão do usuário**: dashboards, os valores de qualquer painel, consultas ao Prometheus e ao Loki, regras de alerta. O assistente vê o que o usuário pode ver, e nada mais.
- **Investigação de um alerta ou erro**, da regra de alerta até os logs, os traces e o serviço que falhou.
- **Dashboards novos e mudanças nos que já existem**, desligados por padrão. O assistente prepara uma prévia, com gráficos feitos com os dados do usuário. Só o clique do usuário salva, em uma pasta privada dele ou como uma nova versão do dashboard.
- **Respostas conferidas**: um valor medido que não veio de uma consulta do Grafana é marcado.
- **Controle sobre os dados**: valores de métricas, logs e alertas só vão para um provider em nuvem se um administrador permitir. Só conta como local um modelo que o próprio servidor Ollama roda. [O que é enviado e o que é guardado](https://github.com/Tooark/grafana-ark-ai-assistant/blob/main/PRIVACY.pt-BR.md).
- **As conversas são temporárias**. **Salvar conversa** guarda uma, cifrada, no armazenamento do próprio usuário no Grafana. Funciona com várias réplicas do Grafana e não precisa de serviço extra.
- **Limites** para cada usuário: requisições por minuto e ao mesmo tempo, rodadas de ferramentas, tokens, tempo e conversas salvas (100 no início, no máximo 1000).
- **Uma linha de auditoria** no log do Grafana para cada pergunta: login, provider, modelo e ferramentas, sem a pergunta nem a resposta.
- Interface em inglês, português do Brasil e espanhol, utilizável com o teclado, com leitores de tela e em telas pequenas.

### Se você usou uma prévia

- Os providers pessoais e as conversas salvas ficavam em arquivos, e não são importados. Adicione os providers de novo.
- Exclua a pasta `plugin-data/tooark-arkaiassistant-app` na pasta de dados do Grafana, a menos que você tenha configurado outra: a chave de armazenamento ainda abre o que está nela.

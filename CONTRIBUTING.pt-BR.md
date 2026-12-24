# Contribuir com o Ark AI Assistant

> Versão em português do [CONTRIBUTING.md](./CONTRIBUTING.md). Em caso de divergência, vale a versão em inglês.

Obrigado por ajudar. Relatos de bugs, traduções, correções de providers, um teste com um provider ou modelo que não temos e novas ferramentas que leem o Grafana são todos bem-vindos. O Ark AI Assistant é uma prévia (0.x): nada tem garantia de continuar compatível até a 1.0. Uma equipe muito pequena o mantém no próprio tempo, então uma resposta pode levar uma ou duas semanas. Antes de algo maior que uma correção pequena, abra uma issue, para que ninguém trabalhe à toa.

Ao participar, você concorda com o [Código de Conduta](./CODE_OF_CONDUCT.pt-BR.md). Problemas de segurança nunca passam por canais públicos: veja [SECURITY.pt-BR.md](./SECURITY.pt-BR.md).

## Formas de contribuir

- **Relate um bug** pelo formulário de bug. Deixe de fora chaves de API, tokens, nomes de hosts internos e dados reais.
- **Proponha uma funcionalidade** pelo formulário de funcionalidade: descreva o problema antes da solução.
- **Melhore a documentação**, em inglês e em português do Brasil.
- **Traduza a interface**: `src/locales/` tem `en-US`, `pt-BR` e `es-ES`.
- **Teste com o seu ambiente**: outras versões do Grafana a partir da 13.2, outros providers de IA e modelos, outras fontes de dados.
- **Escreva código** para uma issue aberta, depois de avisar nela.

## Como uma contribuição entra

1. Faça um fork do repositório, crie um branch no seu fork e abra o pull request para o `main`.
2. Um mantenedor aprova as verificações antes que elas rodem. Isso acontece em todo pull request de fora do projeto e não diz nada sobre a sua mudança.
3. Você não precisa de nenhum segredo nem de acesso: o que as verificações fazem também funciona na sua máquina.
4. Um mantenedor revisa e integra. Se nada acontecer em duas semanas, escreva um comentário no pull request.

## Regras que não são negociáveis

Elas protegem as pessoas que instalam o plugin. Uma mudança que quebre uma delas não será integrada.

1. **Os dados do Grafana são lidos com a sessão do próprio usuário que faz o pedido, no navegador.** Sem service account, sem token de administrador, sem fallback quando o acesso é negado.
2. **As ferramentas só leem**, e o modelo nunca decide permissões. As chamadas de ferramenta dele são entradas não confiáveis, validadas em Go e de novo no navegador. `create_dashboard` retorna um rascunho; o que muda dashboards e pastas fica em `src/services/dashboards.ts`, chamado apenas por botões. As únicas outras coisas que o plugin grava no Grafana são as conversas e os providers pessoais que o usuário deles escolheu salvar (`src/services/userStorage.ts`), com as conversas e as chaves de API cifradas.
3. **O modelo nunca escreve uma consulta para uma fonte de dados arbitrária.** `get_panel_data` só executa consultas salvas em um dashboard. `query_prometheus` e `query_loki` aceitam PromQL e LogQL, que não podem modificar dados. Os painéis de um dashboard novo seguem a mesma regra.
4. **Os segredos nunca saem abertos do backend**: nem em respostas, nem em logs, nem em mensagens de erro, nem no bundle. O que pertence a um usuário só sai de lá selado para ele (`pkg/vault`), e nenhuma rota devolve o que está dentro de um provider selado.
5. Uma ferramenta que retorna dados de métricas, logs ou alertas é marcada com `SharesData`, para ficar desligada por padrão e longe dos providers em nuvem até que um administrador permita.

## Idioma

- Os nomes de arquivos e pastas, e todos os nomes no código (funções, variáveis, tipos, propriedades, rotas, chaves de configuração), são em inglês.
- Os comentários e a documentação no código (JSDoc, comentários de documentação do Go) são em português do Brasil. Se você não escreve em português, comente em inglês e um mantenedor traduz. Strings não são comentários: prompts, descrições de ferramentas, mensagens de log e de erro e nomes de testes continuam em inglês. Os arquivos que o Grafana gerencia em `.config/`, os workflows em `.github/`, os hooks em `.githooks/` e os scripts do kit (`scripts/repo-policy.sh`, `scripts/install-hooks.sh`, `scripts/release.sh`) mantêm os comentários em inglês.
- O texto que o usuário vê passa pelo `@grafana/i18n`, com o texto em inglês no código e as traduções em `src/locales/` (`pt-BR` e `es-ES`). O ESLint recusa texto sem tradução.
- Os documentos do projeto na raiz (`README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `CHANGELOG.md` e os outros) e em `docs/` são em inglês, cada um com uma versão em português ao lado, chamada `<name>.pt-BR.md`. Um pull request que altera um altera o outro. Se você não escreve em português, altere só o arquivo em inglês e avise: um mantenedor atualiza o outro antes de integrar. Se eles divergirem, vale o arquivo em inglês.
- `LICENSE`, `NOTICE`, os arquivos em `.github/` e `src/README.md` (a página do plugin no catálogo do Grafana) existem só em inglês.

## Experimente

Com o Docker em execução, e nada mais instalado:

```bash
docker compose up -d --wait   # depois http://localhost:3000, admin / admin
```

Clique em **Skip** quando o Grafana pedir uma senha nova, e você está no chat. Este Grafana tem dados de demonstração: uma loja cujo checkout está falhando, os servidores e os custos dela. Você não precisa de conta nem de chave.

**Aqui não há modelo de IA.** O provider "Demo (scripted, no AI)" segue um roteiro (`dev/demo/ai.mjs`), entende perguntas como as da tabela, em inglês, e avisa isso embaixo de cada resposta. O resto é de verdade: as ferramentas, a sua sessão e as permissões dela, as consultas e as conferências do backend.

| Pergunte                                      | O que mostra                                                       |
| --------------------------------------------- | ------------------------------------------------------------------ |
| Is any disk almost full?                      | Encontra um painel pelo título e lê os valores dele                |
| What is the error rate of the checkout?       | O mesmo, com uma consulta ao Prometheus                            |
| Which alerts are firing?                      | As regras de alerta e o estado delas                               |
| Why is the checkout failing?                  | Segue do alerta aos logs e traces, e acha a causa em outro serviço |
| Query Prometheus: how many orders per minute? | Procura os nomes das métricas e depois executa PromQL              |
| Create a dashboard about the checkout.        | Prepara uma prévia. Só o seu clique no botão cria o dashboard      |

Experimente também:

- **Permissões.** Em uma janela anônima, entre como `viewer` / `viewer` e pergunte "How much does the cloud cost?". Só os Admins podem abrir esse dashboard, então o assistente não o encontra.
- **A janela em um dashboard.** Abra **Dashboards → Ark AI Assistant demo → Checkout service** e clique no botão do assistente na barra da direita.
- **Os seus dados.** Ative **Save conversation** e encontre a conversa em **History**. Em **More apps → Ark AI Assistant → My providers**, adicione um provider Ollama com o endereço `http://demo-ai:11434`: o mesmo roteiro, agora como um provider seu. Os dois são guardados criptografados, e nenhum outro usuário os vê.
- **Um modelo de verdade.** Adicione a sua chave em **My providers** e escolha esse provider no chat. Para um servidor Ollama neste computador, use o endereço `http://host.docker.internal:11434` e um modelo que aceite ferramentas. No Linux, esse servidor precisa escutar em todos os endereços (`OLLAMA_HOST=0.0.0.0`).
- **Um modelo local no Docker**, só em um computador rápido: `docker compose --profile ollama up -d --wait`, depois `docker compose exec ollama ollama pull qwen2.5:3b`, e o endereço `http://ollama:11434`. Ele baixa cerca de 5,5 GB e roda no processador. Um notebook (i7-1255U) levou mais de 4 minutos na primeira etapa de uma resposta. `docker compose --profile ollama down -v` remove tudo, inclusive o modelo.

A primeira inicialização baixa cerca de 750 MB de imagens. Quando `dist/` não tem o plugin, um contêiner o compila antes, o que leva alguns minutos: `docker compose logs -f plugin-build` mostra o andamento. Para pular a compilação, descompacte o pacote do plugin de modo que `dist/plugin.json` exista.

A porta 3000 precisa estar livre. `docker compose down` remove tudo, inclusive as chaves que você adicionou. Use este ambiente somente no seu computador: as senhas e a chave de armazenamento dele são públicas.

## Preparação do ambiente

Você precisa do Node.js 24 ou mais recente, do pnpm 10 ou mais recente (o CI usa a versão em `packageManager` do `package.json`), da versão do Go indicada em `go.mod` e do Docker, que pode rodar no WSL.

```bash
pnpm install
bash scripts/install-hooks.sh   # uma vez por clone: ativa as regras de commit e push abaixo
pnpm build
go run github.com/magefile/mage@v1.15.0 build:linux
pnpm server:dev   # http://localhost:3000, admin / admin
```

Não edite os arquivos em `.config/`; as ferramentas de plugin do Grafana os gerenciam. O build usa o `webpack.config.ts` da raiz, que estende o delas: ele pega o `react-dom/client` do Grafana, porque uma segunda cópia do React quebraria a janela do assistente. Mudanças em `src/plugin.json` exigem reiniciar o Grafana. O `pnpm server:dev` inicia o `dev/docker-compose.yaml`: o plugin sem provider e sem dados. Reiniciar esse contêiner redefine as configurações do plugin para as de `dev/plugins/apps.yaml`; para manter as suas, monte uma pasta vazia no lugar, como diz o comentário nesse arquivo.

Os testes de ponta a ponta (`pnpm e2e`) usam o ambiente de [Experimente](#experimente), como o pipeline.

Os pacotes do Grafana no `package.json` são mais novos que o Grafana mais antigo que o plugin suporta (`grafanaDependency` em `src/plugin.json`). Por isso o ESLint avisa sobre APIs que o Grafana marcou como obsoletas depois dessa versão, como `Alert` e `theme.typography.bodySmall`. As substitutas não existem no Grafana mais antigo suportado, então deixe esses avisos como estão até o `grafanaDependency` subir.

O pacote do plugin tem o arquivo `THIRD_PARTY_NOTICES.txt`, com as licenças dos pacotes npm e dos módulos Go que estão dentro dele. O CI o escreve com `mage buildAll notices`, a partir do que foi compilado. O job `package` falha quando uma dependência nova tem uma licença que não está na lista de `scripts/third-party-notices.mjs`: leia a licença, e só a acrescente se ela permitir que o plugin continue sob a Apache-2.0.

Há dois pacotes do TypeScript instalados, como descreve o anúncio do TypeScript 7. O `tsc`, que o `pnpm typecheck` executa, é o TypeScript 7: a entrada `@typescript/native` do `package.json`. O ESLint, o carregamento do `webpack.config.ts` e a verificação de tipos dentro do build importam a API do TypeScript 6.0, que é a entrada chamada `typescript`. O TypeScript 7 não tem essa API, então não aponte a entrada chamada `typescript` para ele.

### Dados de teste

```bash
node scripts/poc-authz.mjs                  # usuários de teste e a prova de autorização
node scripts/seed-testdata-dashboards.mjs   # dashboards de demonstração; adicione antes uma fonte de dados TestData
docker compose -f dev/docker-compose.yaml --profile demo up -d   # opcional: Prometheus, node_exporter, Loki e Tempo reais
node scripts/seed-demo-stack.mjs            # conecta esses serviços, importa um dashboard real grande e cria um incidente
```

Os dashboards de demonstração ficam na pasta "Ark Demo", e em "Ark Demo Restrito", que só administradores podem abrir. Execute o script de novo para restaurá-los; `--cleanup` os remove. Execute esses scripts só contra um Grafana de teste.

## Branches, commits e pull requests

As regras estão em `scripts/repo-policy.sh` e `.repo-policy`. Os hooks do git e as verificações de um pull request leem os mesmos arquivos, então o que passa na sua máquina passa lá.

- **Crie o branch a partir de `main`**, com o tipo da mudança como prefixo: `feat/panel-thresholds`, `fix/ollama-timeout`, `docs/install-guide`. Nada é enviado direto para `main`.
- **Os commits seguem o [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/)** e levam sign-off: `git commit -s -m "fix(tools): keep the folder of a changed dashboard"`. Os tipos são `feat`, `fix`, `docs`, `chore`, `refactor`, `test`, `perf`, `build`, `ci`, `style` e `revert`. Escopos usuais: `frontend`, `backend`, `tools`, `providers`, `chat`, `i18n`, `docs`, `ci`, `deps`. Uma mudança que quebra a compatibilidade leva `!` depois do tipo ou do escopo.
- **O sign-off é o [Developer Certificate of Origin](https://developercertificate.org/)**: com `Signed-off-by` (`git commit -s`) você declara que pode contribuir com a mudança sob a licença do projeto. Os commits são públicos para sempre: use um endereço de e-mail que você aceita publicar, como o `…@users.noreply.github.com` que o GitHub dá a você.
- **`Signed-off-by` é a única linha de autoria.** Um commit com `Co-Authored-By`, ou com a linha `Claude-Session` de uma ferramenta de IA, é recusado. O GitHub escreve a primeira quando você aceita uma sugestão em uma revisão; faça a mudança sugerida em um commit seu. Quem escreveu a mudança com você acrescenta o próprio `Signed-off-by`.
- **Os direitos autorais continuam seus.** Não há contrato de contribuição. A sua contribuição é licenciada sob a Apache-2.0, como diz a seção 5 da licença.
- **Ferramentas de IA são bem-vindas, e você responde pelo resultado.** Entenda e teste o que você envia, e avise no pull request quando uma ferramenta escreveu a maior parte. Uma mudança que ninguém parece ter lido é fechada.
- **O título do pull request também é um Conventional Commit.** Os pull requests são integrados por squash, então o título se torna o commit em `main`. Um assunto por pull request.
- **Três verificações rodam em todo pull request**: `ci` (o comando abaixo, o linter do Go, uma varredura de segredos e uma varredura de dependências, o pacote do plugin e os testes de ponta a ponta), `pr-title` e `dco`.
- **Um achado das varreduras é corrigido, ou aceito com o motivo.** Os achados aceitos ficam em `.betterleaksignore` (segredos) e `.trivyignore` (dependências), e cada um é explicado em [docs/03-security.pt-BR.md](./docs/03-security.pt-BR.md#achados-que-os-scanners-aceitam). Um segredo de verdade é revogado, não aceito.

## Antes de abrir um pull request

```bash
pnpm check             # lint (tipos, ESLint, Prettier, go vet), testes (Jest, go test) e build
pnpm lint              # só a primeira parte
pnpm test              # só os testes
pnpm i18n-extract      # quando você alterou texto da interface; depois traduza pt-BR e es-ES
```

`pnpm check` é o comando que o CI executa, e o que o hook `pre-push` executa antes de cada push. Ele grava o build do frontend em `dist/`.

Adicione uma linha em `## [Unreleased]` no `CHANGELOG.md` e no `CHANGELOG.pt-BR.md` para tudo o que um usuário notaria.

### Quando você altera o prompt, uma ferramenta ou a saída dela

Testes unitários não conseguem dizer se um modelo continua respondendo bem. Execute a avaliação contra um modelo real, antes e depois da sua mudança, e coloque os dois totais no pull request:

```bash
node scripts/eval-chat.mjs --runs 5
```

Ela faz perguntas do jeito que um usuário faria, sem nomes de dashboards, e verifica as chamadas de ferramenta e a resposta. Teste também com um modelo local pequeno, como o `qwen2.5:7b`: se funciona nele, funciona nos maiores. Não corrija um caso que falha colocando no prompt palavras dos dashboards de demonstração.

## Onde fica cada coisa

| Caminho                         | O que faz                                                                                                                                 |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `pkg/tools/tools.go`            | Definições das ferramentas mostradas ao modelo e validação dos argumentos                                                                 |
| `pkg/chat/prompt.go`            | Prompt de sistema                                                                                                                         |
| `pkg/chat/grounding.go`         | Verifica que os valores de uma resposta vieram de uma ferramenta                                                                          |
| `pkg/chat/budget.go`            | Encaixa uma conversa no contexto fixo do Ollama                                                                                           |
| `pkg/providers/`                | Um adaptador por provider de IA                                                                                                           |
| `pkg/plugin/`                   | Rotas HTTP, política, limites                                                                                                             |
| `pkg/vault/`                    | Cifra o que o navegador guarda para um usuário; o backend em si não guarda nada                                                           |
| `pkg/history/`                  | O que uma conversa salva contém, e os limites dela                                                                                        |
| `src/tools/`                    | Implementações das ferramentas que rodam no navegador                                                                                     |
| `src/services/dashboards.ts`    | Cria e exclui dashboards, somente a partir de botões                                                                                      |
| `src/services/conversations.ts` | Conversas salvas. Os providers pessoais ficam em `personalProviders.ts`. Só `userStorage.ts` chama o armazenamento por usuário do Grafana |
| `src/services/saving.ts`        | Grava as conversas, uma gravação após a outra, também depois que o usuário foi para outra página                                          |
| `src/hooks/useChat.ts`          | Loop da conversa; `useConversation.ts` decide quando ela é salva                                                                          |
| `src/assistant/`                | A janela nos dashboards e os links que a abrem                                                                                            |

### As rotas do backend

Todas as rotas ficam em `/api/plugins/tooark-arkaiassistant-app/resources/` e exigem um usuário autenticado com um papel na organização.

| Método | Rota                              | Observações                                                                                                                                                   |
| ------ | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/settings`                       | Resumo da política para o usuário atual (o admin recebe diagnósticos)                                                                                         |
| GET    | `/providers`                      | Providers globais que o usuário pode usar                                                                                                                     |
| POST   | `/models`                         | Catálogo de modelos, filtrado pela lista de modelos permitidos pelo admin                                                                                     |
| POST   | `/chat`                           | Um passo da conversa; devolve a resposta e as chamadas de ferramentas já validadas. Um provider pessoal vai com a requisição, cifrado                         |
| POST   | `/me/providers/seal`              | Confere e cifra um provider pessoal para o usuário que o envia. Nenhuma rota devolve a chave de API de novo                                                   |
| POST   | `/me/providers/test`              | Conecta a um provider pessoal                                                                                                                                 |
| POST   | `/me/models/preview`              | Lista os modelos de um provider pessoal que está sendo editado, com as regras de endpoint dos providers pessoais                                              |
| POST   | `/me/conversations/seal`          | Cifra uma conversa para o usuário que a envia; 403 quando o salvamento está desligado. O navegador guarda o resultado no armazenamento por usuário do Grafana |
| POST   | `/me/conversations/open-headers`  | Decifra a lista de conversas salvas, para o usuário que as salvou                                                                                             |
| POST   | `/me/conversations/open-messages` | Decifra as mensagens de uma conversa salva, para o usuário que a salvou                                                                                       |
| POST   | `/admin/providers/{id}/test`      | Só Org Admin                                                                                                                                                  |
| POST   | `/admin/models/preview`           | Só Org Admin; lista os modelos de um provider que está sendo editado. Uma chave guardada só é reutilizada para o mesmo tipo e a mesma URL                     |
| GET    | `/whoami`                         | Diagnóstico de identidade para a prova de autorização; 404 a menos que `jsonData.diagnostics` seja true                                                       |

### Adicionar uma ferramenta

1. Declare-a em `pkg/tools/tools.go`: nome, descrição, schema e `validate`. Defina `SharesData` se ela retorna valores.
2. Implemente-a em `src/tools/` e registre-a em `src/tools/grafanaTools.ts`. Valide os argumentos de novo.
3. Quando nada combina, retorne algo útil (o que de fato existe) em vez de uma lista vazia. Mantenha o resultado pequeno.
4. Adicione o rótulo dela em `src/components/AppConfig/AppConfig.tsx`, testes dos dois lados e um caso de avaliação.

## Releases

Uma versão é lançada por um pull request, nunca por uma tag enviada à mão:

1. Defina a nova versão em `package.json` (o webpack a copia para o `plugin.json`).
2. Renomeie `## [Unreleased]` nos dois changelogs para `## [X.Y.Z] - YYYY-MM-DD` e abra um novo `## [Unreleased]` vazio acima dele.
3. Abra o pull request com o título `chore(release): X.Y.Z`.

Quando ele é integrado, o workflow de release roda as verificações de novo nesse commit, faz o build e empacota o plugin, assina o pacote quando há um token de política de acesso do Grafana, e cria a tag `vX.Y.Z` e a release no GitHub com o zip e o checksum dele. O último job roda no ambiente `release`: quando as configurações do repositório pedem, um mantenedor precisa aprová-lo (**Actions → Release → Review deployments**).

As notas da release no GitHub são a seção `## [X.Y.Z]` do `CHANGELOG.md`, o changelog em inglês, copiada palavra por palavra, sem nada a mais. `bash scripts/release.sh notes` mostra essas notas antes de você abrir o pull request.

O workflow olha cada push em `main` que muda o `package.json` ou o `CHANGELOG.md`, e só lança uma versão quando esse push mudou a versão, ou escreveu a seção do changelog de uma versão que ainda não tinha. Qualquer outro push não publica nada: o job de release é pulado. A primeira release funciona do mesmo jeito: o `package.json` já diz 0.1.0, então o pull request que escreve `## [0.1.0]` é o que lança essa versão.

Um pull request que muda a versão sem escrever a seção dela faz o workflow de release falhar antes de qualquer build e não publicar nada; o pull request que escrever a seção lança a versão. Para terminar uma execução que falhou no meio, inicie o workflow à mão (**Actions → Release → Run workflow**, em `main`).

## Comunidade

- Perguntas: [SUPPORT.pt-BR.md](./SUPPORT.pt-BR.md)
- Quem decide, e como se tornar mantenedor: [MAINTAINERS.pt-BR.md](./MAINTAINERS.pt-BR.md)
- Conduta: [CODE_OF_CONDUCT.pt-BR.md](./CODE_OF_CONDUCT.pt-BR.md)
- Segurança: [SECURITY.pt-BR.md](./SECURITY.pt-BR.md)

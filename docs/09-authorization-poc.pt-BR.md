# 09. Prova de conceito de autorização (resultado)

> Versão em português do [09-authorization-poc.md](./09-authorization-poc.md). Em caso de divergência, vale a versão em inglês.

> Primeira execução em 2026-12-16 contra Grafana OSS **13.2.4**. Última em 2026-12-23, com as verificações das conversas salvas e dos providers pessoais, contra **13.2.0**, **13.3.4**, **13.4.1** e um build nightly. Todas em Docker, com o plugin `tooark-arkaiassistant-app` v0.1.0 compilado deste repositório, e com o formulário de login do Grafana.

## Pergunta

O backend do plugin consegue consultar dados do Grafana **com as permissões efetivas do usuário que fez a requisição**, sem service account privilegiada ([03 - Segurança](03-security.pt-BR.md#regras), regras 3, 4 e 6)?

## O que a documentação oficial diz

- _"Grafana doesn't forward cookies to app plugin backends."_ Não há opção equivalente a "Allowed cookies" para app plugins.
- Para identificar o usuário, o backend recebe `PluginContext.User` (login, nome, e-mail, papel) e o cabeçalho `X-Grafana-Id` (token de identidade assinado).
- _"To call the Grafana API from your app backend, use a managed service account."_ Exige o feature toggle `externalServiceAccounts`, só funciona com uma organização e tem as permissões do plugin, não as do usuário.
- A checagem de permissões RBAC no backend (`authlib` + `X-Grafana-Id`) também depende dessa service account. Atribuir papéis customizados a usuários exige Grafana Enterprise.

## O que foi medido (`scripts/poc-authz.mjs`)

Um Admin do servidor Grafana, um Admin da organização que não administra o servidor e um Viewer, todos logados pelo formulário (cookie de sessão, como no navegador). Pasta "Ark PoC Restricted" sem permissão para Viewer, com um dashboard dentro, e outro dashboard em General.

| Verificação                                                                                                             | Resultado                                                                                                                                |
| ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Viewer `GET /api/search` lista o dashboard público                                                                      | PASS                                                                                                                                     |
| Viewer **não** vê o dashboard restrito na busca                                                                         | PASS                                                                                                                                     |
| Viewer `GET /api/dashboards/uid/<restrito>`                                                                             | PASS: HTTP 403, sem conteúdo                                                                                                             |
| Admin vê e lê os dois dashboards                                                                                        | PASS                                                                                                                                     |
| Backend recebe a identidade correta (Viewer/Admin) via `PluginContext`                                                  | PASS                                                                                                                                     |
| Cabeçalhos que chegam ao backend                                                                                        | `Accept`, `Accept-Encoding`, `Accept-Language`, `Content-Type`, `Sec-Fetch-Mode`, `X-Forwarded-For`, `X-Grafana-Id`, `X-Grafana-Referer` |
| Cookie ou `Authorization` do usuário chega ao backend                                                                   | **Não**                                                                                                                                  |
| Viewer em rota de admin do plugin                                                                                       | PASS: 403                                                                                                                                |
| Campos de identidade forjados no corpo (`userId`, `login`)                                                              | PASS: 400                                                                                                                                |
| O Viewer salva uma conversa: nenhum texto legível no que o backend devolve nem no que o Grafana guarda                  | PASS                                                                                                                                     |
| O Admin da organização lê, altera, exclui ou lista o que o Viewer guardou                                               | PASS: 403                                                                                                                                |
| Qualquer um dos Admins entrega o texto selado ao backend do plugin                                                      | PASS: 422, e o título não aparece                                                                                                        |
| O Viewer lê a conversa de volta e a exclui; ela não abre com outro ID                                                   | PASS                                                                                                                                     |
| O Viewer cria um provider pessoal: a chave de API não está no que o backend devolve nem no que o Grafana guarda         | PASS                                                                                                                                     |
| O Admin da organização lê, altera, exclui ou lista o que o Viewer guardou                                               | PASS: 403                                                                                                                                |
| Qualquer um dos Admins entrega o provider selado ao backend do plugin, para testar, listar modelos, conversar ou salvar | PASS: 422, e a chave não aparece                                                                                                         |
| O Viewer renomeia o provider sem digitar a chave de novo                                                                | PASS                                                                                                                                     |
| O Viewer manda a chave guardada para outro serviço de IA, ou a abre com outro ID                                        | PASS: 400 e 422                                                                                                                          |

**48/48 verificações passaram** em cada versão. Nenhum serviço de IA foi chamado.

## Conclusão e decisão

1. **O backend não tem credencial delegável do usuário.** Usar a service account seria exatamente o fallback privilegiado que `03-security.pt-BR.md` proíbe. O `X-Grafana-Id` identifica o usuário, mas não é documentado como credencial para a API HTTP do Grafana, então não é usado para isso.
2. **Decisão: as ferramentas de leitura executam no navegador**, com a sessão do próprio usuário (`getBackendSrv()`), e o Grafana autoriza cada chamada no ponto de acesso aos dados. O fluxo:
   1. O navegador envia a conversa para `POST /chat`.
   2. O backend resolve o provider e confere o papel do usuário, monta o prompt de sistema, oferece só as ferramentas permitidas pela política do admin, chama o modelo e **valida cada tool call** (nome na lista oferecida, schema estrito, limites).
   3. O navegador executa apenas as chamadas marcadas `allowed`, revalida os argumentos e devolve o resultado na próxima requisição.
   4. O backend limita rodadas de ferramentas, tamanho dos resultados e taxa por usuário.
3. **O que isso garante.** Um usuário só pode adulterar a própria conversa. Mesmo forjando resultados, não obtém nada que o Grafana não lhe mostraria: não há caminho no backend que leia dados do Grafana.
4. **Falha fechada.** 403/404 viram erro para o modelo, sem nova tentativa com outra identidade.

## Teste de ponta a ponta no navegador (`scripts/e2e-chat-authz.mjs`)

Com um Ollama falso e determinístico (`scripts/mock-ollama.mjs`), que sempre pede `list_dashboards` e devolve o resultado, o Playwright faz login como cada usuário pelo formulário e faz a mesma pergunta no chat:

| Usuário | Dashboard público na resposta | Dashboard restrito na resposta |
| ------- | ----------------------------- | ------------------------------ |
| Admin   | sim                           | sim                            |
| Viewer  | sim                           | **não**                        |

**4/4 verificações passaram.**

## Situação por ferramenta

| Ferramenta                       | API chamada pelo navegador                                                                                    | Quem autoriza                                                        | Situação                                                                                      |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `list_dashboards`                | `GET /api/search`                                                                                             | Grafana (pasta/dashboard)                                            | Provado (PoC + e2e)                                                                           |
| `get_dashboard`                  | `GET /api/dashboards/uid/:uid`                                                                                | Grafana (pasta/dashboard)                                            | Provado (403 para Viewer)                                                                     |
| `list_datasources`               | lista do frontend (`getDataSourceSrv().getList()`)                                                            | Grafana (boot data filtrado por usuário)                             | Implementado; só metadados                                                                    |
| `get_panel_data`                 | dashboard pelo UID e depois a query salva no painel (`getDataSourceSrv().get()` + `ds.query()`)               | Grafana (pasta/dashboard e `datasources:query`)                      | Implementado, **desligado por padrão**                                                        |
| `list_metrics`                   | `GET /api/datasources/uid/:uid/resources/...`                                                                 | Grafana (`datasources:query`)                                        | Implementado, **desligado por padrão**                                                        |
| `query_prometheus`               | a fonte de dados pelo UID, depois de conferir o tipo (`getDataSourceSrv().get()` + `ds.query()`)              | Grafana (`datasources:query`)                                        | Implementado, **desligado por padrão**; testado com Prometheus real                           |
| `query_loki`                     | a fonte de dados pelo UID, depois de conferir o tipo (`getDataSourceSrv().get()` + `ds.query()`)              | Grafana (`datasources:query`)                                        | Implementado, **desligado por padrão**                                                        |
| `list_alert_rules`               | `GET /api/prometheus/grafana/api/v1/rules`                                                                    | Grafana (regras por pasta)                                           | Implementado, **desligado por padrão**                                                        |
| `investigate`                    | regras de alerta, Loki e Tempo, pelas mesmas APIs acima                                                       | Grafana                                                              | Implementado, **desligado por padrão**; testado com Loki e Tempo reais                        |
| `create_dashboard`               | leitura dos painéis copiados; nada é gravado                                                                  | Grafana (pasta/dashboard)                                            | Implementado, **desligado por padrão**                                                        |
| Botões Criar e Excluir           | `POST /api/folders`, `POST /api/dashboards/db`, `DELETE /api/dashboards/uid/:uid`                             | Grafana (`folders:create`, `dashboards:create`, `dashboards:delete`) | Testado: Viewer recusado, Editor e Admin criam                                                |
| `add_to_dashboard`, `edit_panel` | leitura do dashboard nos dois formatos e dos painéis copiados; uma consulta nova roda uma vez; nada é gravado | Grafana (pasta/dashboard e `datasources:query`)                      | Implementado, **desligado por padrão**                                                        |
| Botão Aplicar mudança            | `PUT /apis/dashboard.grafana.app/v2/namespaces/:ns/dashboards/:uid`, com o `resourceVersion` lido             | Grafana (`dashboards:write` naquele dashboard)                       | Testado: Viewer e pasta só de leitura recusados, Editor salva, pasta privada continua privada |

Observação: no Grafana OSS, permissões por data source são recurso Enterprise. Na prática, todo usuário com papel na org pode consultar todos os data sources. As ferramentas de consulta não ampliam isso, mas enviam métricas e logs ao provider de IA. Por isso ficam desligadas por padrão e, com providers em nuvem, exigem também o opt-in "Allow data tools with cloud providers".

## Como repetir

```bash
docker compose -f dev/docker-compose.yaml up -d --build   # Grafana de teste, sem login anônimo
node scripts/poc-authz.mjs                        # 48 verificações de API; exige providers pessoais permitidos
# Ollama falso na mesma rede do Grafana:
docker run -d --rm --name ark-mock-llm --network grafana-ark-ai-assistant_default \
  -v "$PWD/scripts:/s:ro" node:22-bookworm node /s/mock-ollama.mjs
pnpm exec playwright install chromium
node scripts/e2e-chat-authz.mjs                   # 4 verificações no navegador; configura o provider
                                                  # "e2e-mock" e desativa os outros providers globais
node scripts/poc-authz.mjs --cleanup
```

Rode **só em uma instância de teste**. Para uma que não está em `http://localhost:3000`, defina `GRAFANA_URL`, `GRAFANA_ADMIN_USER` e `GRAFANA_ADMIN_PASSWORD`. O script cria dois usuários (um Viewer e um Admin da organização), uma pasta e dois dashboards com prefixo `ark-poc`, e salva uma conversa e um provider pessoal, que ele exclui no fim. `--cleanup` apaga os usuários, a pasta e os dashboards.

## Pendências

- Repetir com outros métodos de login (OAuth, LDAP, um proxy de autenticação): eles podem mudar o que chega ao backend. O desenho no navegador não depende disso.
- Avaliar se `X-Grafana-Id` pode servir para auditoria assinada (verificação via `/api/signing-keys/keys`), não para acesso a dados.

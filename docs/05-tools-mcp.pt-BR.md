# 05. Ferramentas do Grafana

> Versão em português do [05-tools-mcp.md](./05-tools-mcp.md). Em caso de divergência, vale a versão em inglês.

## As ferramentas

As ferramentas rodam **no navegador, com a sessão do usuário** (ver [09](09-authorization-poc.pt-BR.md)). O backend Go decide quais oferecer, valida cada chamada e verifica a resposta.

| Ferramenta         | O que faz                                                                                    | Envia valores ao provider? |
| ------------------ | -------------------------------------------------------------------------------------------- | -------------------------- |
| `list_dashboards`  | Busca por título de dashboard e de painel; se nada combina, amplia a busca sozinha           | Não                        |
| `get_dashboard`    | Painéis, variáveis e queries de um dashboard                                                 | Não                        |
| `list_datasources` | Data sources visíveis                                                                        | Não                        |
| `get_panel_data`   | Valores de um painel, de **qualquer** data source, executando a query salva no dashboard     | Sim                        |
| `list_metrics`     | Nomes de métricas e labels do Prometheus e do Loki                                           | Sim                        |
| `query_prometheus` | PromQL escrita pelo modelo                                                                   | Sim                        |
| `query_loki`       | LogQL escrita pelo modelo                                                                    | Sim                        |
| `list_alert_rules` | Regras de alerta e estado                                                                    | Sim                        |
| `investigate`      | Segue o rastro de um alerta ou erro: regra → logs → trace → logs do serviço que falhou       | Sim                        |
| `create_dashboard` | **Prepara** um dashboard; só o clique do usuário cria                                        | Não                        |
| `add_to_dashboard` | **Prepara** painéis novos para o fim de um dashboard existente; só o clique do usuário salva | Não                        |
| `edit_panel`       | **Prepara** uma mudança em um painel de um dashboard existente; só o clique do usuário salva | Não                        |

As que enviam valores ficam **desligadas por padrão** e, com providers em nuvem, exigem também a opção "Allow data tools with cloud providers".

### Por que `get_panel_data` é a ferramenta principal

- Funciona com SQL, InfluxDB, Zabbix, Prometheus e qualquer outro plugin, sem código específico.
- O modelo escolhe o painel, o período e os valores das variáveis. **Nunca escreve nem altera a query.** Um modelo com SQL livre poderia escrever no banco; aqui não há esse caminho.
- O valor de uma variável precisa ser uma das opções dela, ou texto simples sem caracteres que mudem a query.

### Rastro de um alerta (`investigate`)

O código segue os vínculos que o Grafana já conhece; o modelo só explica o resultado. Labels da regra de alerta → seletor do Loki → `derivedFields` do Loki → trace → `tracesToLogsV2` do Tempo. O que falta ou é negado vira uma nota na resposta.

### Criação de dashboards

- O modelo só recebe a ferramenta quando a conversa pede um dashboard, painel ou gráfico novo (`pkg/chat/creation.go`). Com ela sempre à mão, modelos pequenos ofereciam criar um painel em vez de procurar o que já responde.
- O modelo escolhe título e painéis. Cada painel é a **cópia** de um que o usuário pode ler, ou uma consulta PromQL/LogQL. SQL escrito pelo modelo não tem caminho, nem pela prévia salva no histórico: tudo é conferido de novo na confirmação.
- O cartão do rascunho desenha cada painel com os dados que ele mostraria (`PanelRenderer` do `@grafana/runtime`, um componente interno do Grafana). As consultas rodam no navegador com as permissões do usuário e seus resultados não vão para o modelo. Se o Grafana não consegue desenhar um painel ali, os dados aparecem em linhas.
- Gravar e excluir ficam em `src/services/dashboards.ts`, chamados só por botões, com a sessão do usuário. Não existe ferramenta de exclusão.
- O vínculo entre conversa e dashboard fica na mensagem da prévia dele, e é salvo com a conversa. Um 404 do Grafana desfaz o vínculo; um 403, não.
- Um dashboard novo vai para a pasta do próprio usuário (UID `ark-ai-assistant-u<id do usuário>`, título "Ark AI Assistant - <nome do usuário>", na raiz). `ensureOwnFolder` pergunta ao Grafana quem é o usuário, cria a pasta se preciso e, antes de gravar, garante que a única permissão dela é a desse usuário como Admin (`POST /api/folders/:uid/permissions`). Se isso não for possível, falha em vez de gravar. Medido no Grafana 13.2.4: um Editor é Admin da pasta que cria na raiz e consegue fechá-la; numa pasta dentro de outra compartilhada a mesma chamada é recusada; mudanças de permissão levam cerca de 30 segundos para valer para os outros usuários.
- Só dashboards que continuam nessa pasta, ou na pasta "Ark AI Assistant" que todos compartilhavam antes, podem ser excluídos pelo plugin.
- `toolMinRoles` nas configurações dá o menor papel da organização que recebe uma ferramenta. `create_dashboard`, `add_to_dashboard` e `edit_panel` têm Editor como padrão, cada uma com o seu. O backend aplica isso ao escolher as ferramentas de cada pedido (`offeredTools`), com o papel que vem do contexto do plugin.

### Mudanças em dashboards existentes

- `add_to_dashboard` prepara painéis para o fim de um dashboard, com as mesmas regras de painel do `create_dashboard`. `edit_panel` prepara uma mudança em um painel a partir de uma lista fechada de campos: título, descrição, tipo de gráfico, unidade, limites (thresholds) e `expr`. O modelo nunca envia o JSON do dashboard: `pkg/tools/tools.go` rejeita campos desconhecidos, e `src/tools/panelEdit.ts` lê os argumentos de novo no navegador.
- `expr` só é aceito em painel com uma única consulta visível cuja fonte de dados é Prometheus ou Loki. O tipo vem do painel e da fonte de dados, nunca do modelo. As variáveis da consulta nova precisam existir no dashboard, e a consulta roda uma vez antes de a prévia aparecer.
- Um tipo de gráfico novo descarta as opções do antigo, porque elas pertencem a outro plugin de painel. Uma consulta de linhas de log só pode ser mostrada como logs ou como tabela.
- As duas ferramentas ficam desligadas por padrão. O modelo só as recebe quando a conversa pede uma mudança (`asksForChange` em `pkg/chat/creation.go`).
- Ler e salvar usam `dashboard.grafana.app/v2` (`src/tools/dashboardV2.ts`), a API que o editor do Grafana 13.2 usa para todo dashboard, inclusive os guardados no formato clássico. O plugin lê `…/dto`, muda um elemento ou acrescenta novos à grade onde o dashboard termina, e devolve o objeto inteiro como `Dashboard`, com o `resourceVersion` lido.
- Por que não `/api/dashboards/db` (medido no Grafana 13.2.4): salvar por ela um dashboard com abas transforma as abas em linhas e descarta a exibição condicional, restaurar uma versão não as traz de volta, e salvar sem `folderUid` move o dashboard para a raiz, para fora de uma pasta privada.
- A forma clássica continua sendo lida, para a prévia (que desenha painéis clássicos) e para o `canSave`. `applyEdit` em `src/tools/panelEdit.ts` é uma função só para as duas formas, então a prévia e o que é salvo não divergem.
- Nada é gravado antes do clique. No clique (`saveChange` em `src/services/dashboards.ts`) o dashboard é lido de novo e a mudança é refeita a partir do que a conversa guardou. Um `generation` diferente do da prévia, ou um 409 do Grafana, não salva nada. A mensagem da nova versão cita o assistente e a mudança.
- Recusados: usuário sem `canSave`, dashboards gerenciados fora do Grafana (anotação `grafana.app/managedBy` ou `meta.provisioned`; o Grafana informa `canSave: true` para um dashboard provisionado por arquivo), painéis de biblioteca, layout sem grade no fim, e Grafana sem a API v2.
- O Grafana não valida o conteúdo de um dashboard v2: aceitou um elemento inválido e um item de layout que não aponta para nada. Por isso, o que é enviado é montado apenas pelo código do plugin.
- Salvar por essa API grava os valores padrão do Grafana em um dashboard que não os tinha (versão do esquema, campos padrão de variáveis e painéis, uma consulta vazia em painel de texto) e renumera as linhas de um dashboard clássico. Um salvamento no editor do Grafana 13.2.4 gravou os mesmos padrões (medido), e um segundo salvamento não muda mais nada. Os IDs dos painéis ficam.
- Não há botão de desfazer. O histórico de versões do dashboard guarda a versão anterior, e o cartão diz isso. Testado: **Restaurar** no histórico de versões do Grafana, feito por um Editor, trouxe de volta um dashboard clássico e um dashboard com abas como eram, e uma versão salva depois por uma pessoa não leva a nota do assistente.
- Uma mudança é preparada por resposta: uma segunda prévia na mesma resposta substitui a primeira.
- Um dashboard que o usuário acabou de criar pode ser alterado na hora, mesmo em pasta privada criada no mesmo instante (medido). Uma conta de usuário criada há segundos recebeu "acesso negado" em pasta compartilhada por cerca de 40 segundos.
- Não testado: um modelo real escolhendo essas ferramentas (até agora só chamadas simuladas), dashboards mantidos em repositório Git, e Grafana abaixo do 13.2.

### Contexto da tela

Para o modelo vão só o UID do dashboard e o ID do painel. Período e variáveis ficam no navegador, e as ferramentas os aplicam quando o modelo não informa outros. Se há um painel aberto, o backend manda lê-lo antes de consultar o modelo.

### O que torna as respostas confiáveis

1. O prompt descreve um procedimento curto e cita só as ferramentas disponíveis.
2. Cada resultado volta com a pergunta original e o próximo passo.
3. Valores medidos que nenhuma ferramenta devolveu geram uma nova tentativa (duas, se nada foi lido); se persistirem, o chat mostra um aviso.
4. Se o modelo só anuncia o que vai fazer, sem fazer, recebe uma nova tentativa.
5. Dizer que criou ou alterou um dashboard que o usuário ainda não confirmou também gera nova tentativa.
6. Com Ollama, o plugin define a janela de contexto e descarta resultados antigos antes de cortar a pergunta.

A qualidade é medida com `node scripts/eval-chat.mjs`, contra um modelo real.

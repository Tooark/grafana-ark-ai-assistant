# Ark AI Assistant

> Versão em português do [README.md](./README.md). Em caso de divergência, vale a versão em inglês.

Um app plugin de chat de IA para o Grafana self-hosted. Pergunte sobre seus dashboards, métricas, logs e alertas com o provider de IA que **você** escolher: Anthropic Claude, OpenAI, Google Gemini, OpenRouter, o seu próprio servidor Ollama, ou outro serviço que fale o formato Chat Completions da OpenAI. O Grafana Cloud não é necessário, e não há serviço extra para manter: o backend Go vem dentro do plugin.

> **Prévia (0.x), ainda não assinada.** ID do plugin `tooark-arkaiassistant-app`. As configurações e os dados guardados ainda podem mudar entre versões; o [changelog](CHANGELOG.pt-BR.md) avisa quando você precisa fazer algo. O motivo de cada escolha está nas [notas de design](docs/README.pt-BR.md).

## Como ele mantém as suas permissões

- **As ferramentas do Grafana rodam no seu navegador, com a sua própria sessão.** Quando o modelo pede para listar dashboards ou executar uma consulta, o navegador chama a API do Grafana como você, e assim o Grafana aplica as suas permissões de pasta, dashboard, fonte de dados e alerta. Não há service account nem fallback privilegiado. O Grafana não repassa as credenciais do usuário aos backends de app plugins, então esta é a única forma de manter as permissões de cada usuário ([prova de conceito](docs/09-authorization-poc.pt-BR.md)).
- **O backend guarda os segredos e a política.** Só ele consegue ler uma chave de API. Ele monta o prompt de sistema, decide quais ferramentas um modelo pode ver, valida cada chamada de ferramenta feita pelo modelo e aplica limites de requisições e de concorrência por usuário. A identidade sempre vem do Grafana, nunca do corpo da requisição.
- **Nada muda sem o seu clique.** Nenhuma ferramenta grava no Grafana. Três ferramentas, todas desligadas por padrão, apenas preparam uma prévia com os gráficos desenhados a partir dos seus dados: `create_dashboard` (um dashboard novo), `add_to_dashboard` (painéis novos no fim de um dashboard existente) e `edit_panel` (uma mudança em um painel). Um dashboard só é criado, alterado ou excluído quando você pressiona o botão, com as suas próprias permissões. Para ler valores de qualquer fonte de dados (SQL, InfluxDB, Zabbix e assim por diante), o assistente executa a consulta salva em um painel de dashboard; ele não pode escrever a própria consulta, exceto em PromQL e LogQL.
- **O compartilhamento de dados precisa ser ativado.** As ferramentas de métricas, logs e alertas só são oferecidas com modelos que rodam no seu próprio servidor Ollama, a menos que um administrador as permita com providers em nuvem. Os modelos de nuvem do Ollama contam como nuvem. Os resultados lidos antes em uma conversa com um modelo local não são enviados quando ela continua com um provider em nuvem.

## Recursos

|                           |                                                                                                                                                                                                                                      |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Providers                 | Anthropic, OpenAI, Gemini, OpenRouter, Ollama, e servidores compatíveis com a API da OpenAI: veja [Providers de IA](#providers-de-ia)                                                                                                |
| Providers globais         | Configurados por um Org Admin, com um papel mínimo e uma lista opcional de modelos permitidos; as chaves ficam no `secureJsonData` cifrado do Grafana                                                                                |
| Meus providers            | Os usuários podem adicionar chaves de API próprias, se um administrador permitir: cifradas, no banco de dados do próprio Grafana, onde os outros usuários não conseguem usá-las                                                      |
| Onde                      | Uma página de chat e uma janela em cada dashboard, que conhece o dashboard, o painel, o período e as variáveis que estão na tela                                                                                                     |
| Ferramentas               | Buscar dashboards e painéis, ler valores de painéis de qualquer fonte de dados, descobrir e consultar o Prometheus e o Loki, listar regras de alerta                                                                                 |
| Causa raiz                | `investigate` segue um alerta até os logs do serviço, os traces que aparecem neles e o serviço que falhou, onde as suas fontes de dados estão vinculadas                                                                             |
| Dashboards novos          | Montados a partir de cópias de painéis que você pode ler, ou de PromQL e LogQL; salvos na sua pasta privada depois que você confirma a prévia                                                                                        |
| Mudanças                  | Painéis novos no fim de um dashboard existente, ou uma mudança em um painel, mostrada antes e depois; salvas com as suas permissões depois que você pressiona **Aplicar mudança**                                                    |
| Histórico                 | As conversas são temporárias. O usuário pode salvar uma, com os dashboards criados nela: cifrada, no banco de dados do próprio Grafana, onde outros usuários não conseguem abri-la                                                   |
| Instruções                | Um administrador pode descrever o ambiente: nomes, valores normais, passos para investigar                                                                                                                                           |
| Conferência das respostas | Os valores de uma resposta são comparados com o que as ferramentas devolveram, e os cálculos são refeitos; os que não podem ser confirmados são marcados                                                                             |
| Idiomas                   | English, Português (Brasil), Español (España); os outros idiomas do Grafana usam o inglês                                                                                                                                            |
| Segurança                 | Limites de requisições e de concorrência por usuário, limite de rodadas de ferramentas, tempos limite, truncamento de resultados, lista de hosts Ollama permitidos, sem redirecionamentos, log de auditoria sem prompts nem segredos |

## Providers de IA

Você traz a sua própria conta ou o seu próprio servidor. O projeto não vende acesso a modelos, não tem acordo com nenhum provider e não ganha nada quando você usa um.

| Provider                                                                                                          | Você precisa de                                                                                                                                  | Testado com o serviço real             |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------- |
| Ollama                                                                                                            | O endereço do seu servidor                                                                                                                       | Sim, com `qwen2.5:7b`                  |
| Anthropic                                                                                                         | Uma chave de API                                                                                                                                 | Sim                                    |
| OpenAI                                                                                                            | Uma chave de API                                                                                                                                 | Ainda não, só com um servidor simulado |
| Google Gemini                                                                                                     | Uma chave de API                                                                                                                                 | Ainda não, só com um servidor simulado |
| OpenRouter                                                                                                        | Uma chave de API                                                                                                                                 | Ainda não, só com um servidor simulado |
| Um servidor compatível com a API Chat Completions da OpenAI, como um gateway ou um servidor de inferência próprio | Um administrador adiciona um provider do tipo **OpenAI** e preenche a **URL base** dele, por exemplo `https://gateway.example.com/v1`, e a chave | Não. Pode funcionar: conte para nós    |

- O modelo precisa aceitar chamadas de ferramentas (tool calling).
- Uma chave de API não é o mesmo que uma assinatura de chat (Claude Pro ou Max, ChatGPT Plus e assim por diante). Elas não funcionam aqui.
- Para um servidor compatível: só administradores podem definir o endereço. O plugin acrescenta `/chat/completions` e `/models` a ele. O campo da chave não pode ficar vazio; se o seu servidor não precisa de chave, digite um texto qualquer. O plugin envia o limite de uma resposta como `max_completion_tokens`, que servidores antigos podem não conhecer. Para a política de dados, um servidor assim conta como provider de nuvem, mesmo quando está na sua própria rede.

Se você usa um dos que não foram testados, conte como foi nas [Discussions](https://github.com/Tooark/grafana-ark-ai-assistant/discussions).

## Requisitos

- Grafana OSS ou Enterprise self-hosted, **13.2 ou posterior**.
- Um servidor Grafana em Linux (amd64, arm64, arm), macOS (amd64, arm64) ou Windows (amd64). Os testes automáticos rodam em Linux amd64.
- HTTPS de saída do servidor Grafana para os providers que você usa, ou acesso de rede ao seu servidor Ollama.

## Primeiros passos

Para conhecê-lo antes, com dados de demonstração e sem conta de IA, veja [Experimente](CONTRIBUTING.pt-BR.md#experimente).

O plugin ainda não está no catálogo do Grafana. Até lá, [instale-o pelo GitHub](docs/install.pt-BR.md).

1. Como administrador da organização, abra **Administration → Plugins and data → Plugins → Ark AI Assistant → Configuração**.
2. Adicione um provider global e a chave de API dele, ou o endereço do seu servidor Ollama. Depois use **Salvar configuração** e **Testar**.
3. Escolha as ferramentas do Grafana. Instalações novas começam só com as que leem títulos e consultas. Ative **Ler os valores dos painéis** para que o assistente possa responder a perguntas como "quanta memória está em uso?", e **Investigar alertas e erros** para perguntas de "por quê". **Preparar novos dashboards**, **Preparar painéis novos para dashboards existentes** e **Preparar mudanças em painéis de dashboards existentes** deixam o assistente propor dashboards e mudanças.
4. Decida se os usuários podem adicionar providers próprios, com os hosts Ollama que eles podem usar, e se podem salvar conversas (permitido no início; cada uma é temporária até que o usuário a salve). Em **Limites**, escolha quantas conversas cada usuário pode salvar (100 no início, no máximo 1000). Os dois ficam no banco de dados do próprio Grafana, cifrados com uma chave que é criada quando você salva.
5. Os usuários abrem **More apps → Ark AI Assistant → Chat**, ou o botão do assistente na barra lateral de qualquer dashboard. No menu de um painel, ele fica em **Extensions → Perguntar à IA sobre este painel**.

> **Grafana em um contêiner (Docker, Kubernetes, LXC):** `localhost` é o próprio contêiner. Use o endereço do seu servidor Ollama como o contêiner o vê, por exemplo `http://192.168.1.50:11434`, e não exponha o Ollama à Internet.

## Como usar

### Como seguir um alerta até a causa

`investigate` usa os vínculos que o Grafana já conhece, então vai até onde eles vão:

| Passo               | Precisa de                                                                               |
| ------------------- | ---------------------------------------------------------------------------------------- |
| Alerta → logs       | Labels na regra de alerta, como `service` ou `app`, que também existam no Loki           |
| Logs → trace        | **Derived fields** na fonte de dados do Loki, apontando para a fonte de dados de tracing |
| Trace → outros logs | **Trace to logs** na fonte de dados de tracing (Tempo)                                   |

O que o usuário não pode ler, ou o que não está vinculado, fica de fora e é mencionado na resposta.

### Dashboards criados pelo assistente

- O cartão no chat desenha cada painel com os dados que ele mostraria, antes de qualquer coisa ser criada. As consultas rodam no seu navegador com as suas permissões, e os resultados não são enviados ao modelo. Um painel que o Grafana não consegue desenhar dentro do chat (o painel de logs na janela do assistente) é mostrado em linhas. **Ocultar gráficos** interrompe as consultas.
- Cada usuário tem uma pasta própria, "Ark AI Assistant - <nome do usuário>", criada com o primeiro dashboard dele. Antes de salvar, o plugin remove dela todas as permissões, exceto a do próprio usuário, e não salva nada se a pasta não puder ser tornada privada. Os administradores da organização ainda conseguem abri-la: o Grafana não permite fechar uma pasta para eles.
- O usuário precisa da permissão do Grafana para criar pastas (Editor, por padrão). **Papel mínimo**, ao lado da ferramenta na configuração, escolhe quem recebe a ferramenta do assistente (Editor, por padrão). Ele só restringe: não dá a ninguém uma permissão que o Grafana não dá.
- Para compartilhar um dashboard, mova-o para outra pasta no Grafana. O acesso dado à própria pasta privada é removido de novo na próxima vez que o usuário criar um dashboard.
- Os dashboards criados antes de cada usuário ter uma pasta continuam na pasta compartilhada "Ark AI Assistant".
- Um painel copiado de outro dashboard mantém a consulta. Quem puder abrir o dashboard novo, depois que você o mover ou compartilhar, pode vê-la, mesmo que não possa abrir o original.
- Ao excluir uma conversa, o plugin pergunta se os dashboards dela também devem ser excluídos. Um dashboard que foi movido para outra pasta fica como está.

### Mudanças em dashboards existentes

- Duas ferramentas, cada uma ligada pelo administrador e cada uma com o seu próprio **Papel mínimo** (Editor por padrão): **Preparar painéis novos para dashboards existentes** e **Preparar mudanças em painéis de dashboards existentes**. O assistente só as recebe quando a conversa pede uma mudança.
- Um painel novo é a cópia de um painel que você pode ler, ou uma consulta PromQL ou LogQL. Ele vai para o fim do dashboard, e as variáveis de que um painel copiado precisa vêm junto.
- Em um painel, o assistente pode mudar o título, a descrição, o tipo de gráfico, a unidade, os limites (thresholds) e, quando o painel tem uma única consulta Prometheus ou Loki, essa consulta. A consulta de qualquer outra fonte de dados não pode ser alterada. Ele não pode excluir, mover nem redimensionar painéis.
- O cartão mostra cada campo antes e depois, e desenha os dois gráficos. **Aplicar mudança** salva com as suas permissões, na mesma pasta. A mudança vale para todos que usam o dashboard. Uma mudança é preparada por resposta.
- Não há botão de desfazer. Cada mudança é uma versão no histórico de versões do dashboard, com uma mensagem que cita o assistente, e a versão anterior pode ser restaurada por lá.
- Se alguém salvou o dashboard depois que a prévia foi preparada, nada é salvo e a mudança precisa ser preparada de novo.
- Dashboards provisionados por arquivos, por um repositório ou por um plugin são recusados, assim como os painéis de biblioteca.
- Uma mudança é salva do jeito que o editor do Grafana salva (API de dashboards v2), então abas, linhas e layouts automáticos são mantidos. O primeiro salvamento de um dashboard que foi salvo pela última vez por um Grafana mais antigo também grava nele os valores padrão do Grafana, como aconteceria ao salvá-lo no editor.

### Como obter boas respostas

- **Modelo.** Ele precisa ter suporte a tool calling. `qwen2.5:7b` é o menor modelo testado; modelos locais maiores e modelos em nuvem acompanham melhor as perguntas de vários passos.
- **Contexto do Ollama.** O plugin pede 8192 tokens ao Ollama, porque o padrão usual dele, 4096, é pequeno demais para um dashboard grande. Aumente **Contexto do Ollama (tokens)** em Limites se você tiver memória de GPU sobrando.
- **Dashboards.** O assistente encontra os dados pelo título do dashboard, pelo título do painel e pela descrição. Nomes claros ("Uso de disco por host") funcionam muito melhor do que "Panel Title". Defina as unidades nos painéis, para que os valores sejam informados corretamente.
- **Respostas lentas.** Uma pergunta costuma exigir duas ou três chamadas ao modelo. Se um modelo local estourar o tempo limite, aumente **Tempo limite (segundos)** em Limites.

### Teclado, leitores de tela e telas pequenas

- Tudo funciona com o teclado. A janela do assistente recebe o foco ao abrir, fecha com Escape e devolve o foco ao elemento que a abriu.
- As respostas novas são anunciadas pelos leitores de tela, e as prévias de gráficos são descritas como imagens com o título do painel.
- A página de chat, a janela do assistente e a configuração cabem em uma tela de 360 px de largura, e a janela continua utilizável em uma tela baixa.
- Verificado com o axe-core (regras WCAG 2.1 A e AA) nos temas claro e escuro e nos três idiomas.

## Dados e privacidade

O plugin não tem telemetria e não envia nada aos autores. Ele envia dados para um lugar só: o provider de IA selecionado no chat. São a sua pergunta, a conversa e o que as ferramentas leem no Grafana: títulos, nomes de pastas e consultas sempre, valores só se um administrador permitir. [PRIVACY.pt-BR.md](PRIVACY.pt-BR.md) lista o que é enviado, o que é guardado, onde, e quem consegue ler.

## Ajuda, contribuição e segurança

- Perguntas e ideias: [Discussions](https://github.com/Tooark/grafana-ark-ai-assistant/discussions). Defeitos: [issues](https://github.com/Tooark/grafana-ark-ai-assistant/issues/new/choose). O que esperar: [SUPPORT.pt-BR.md](SUPPORT.pt-BR.md).
- Como relatar uma vulnerabilidade, e o que o plugin garante: [SECURITY.pt-BR.md](SECURITY.pt-BR.md). Nunca abra uma issue pública para uma vulnerabilidade.
- Como compilar, como contribuir, e as regras que uma mudança precisa respeitar: [CONTRIBUTING.pt-BR.md](CONTRIBUTING.pt-BR.md). Todos os que participam seguem o [Código de Conduta](CODE_OF_CONDUCT.pt-BR.md).
- Quem mantém o projeto e como as decisões são tomadas: [MAINTAINERS.pt-BR.md](MAINTAINERS.pt-BR.md).
- O que mudou em cada versão: [CHANGELOG.pt-BR.md](CHANGELOG.pt-BR.md).

## Licença e marcas

Apache-2.0. Veja [LICENSE](LICENSE) e [NOTICE](NOTICE). As licenças dos softwares que estão dentro do pacote estão no arquivo `THIRD_PARTY_NOTICES.txt` dele.

As marcas da Grafana Labs pertencem à Grafana Labs e são usadas com a permissão dela. Não somos afiliados, endossados nem patrocinados pela Grafana Labs ou por suas afiliadas.

Anthropic, Claude, OpenAI, Google, Gemini, OpenRouter, Ollama e os outros nomes de produtos pertencem aos seus donos. Eles são usados aqui só para dizer com o que o plugin funciona. O projeto não é afiliado, endossado nem patrocinado por nenhum deles.

# Changelog

> Versão em português do [CHANGELOG.md](./CHANGELOG.md). Em caso de divergência, vale a versão em inglês.

Todas as mudanças relevantes deste projeto são registradas aqui. O formato é baseado no [Keep a Changelog](https://keepachangelog.com/), e as versões seguem o [Semantic Versioning](https://semver.org/).

## [Unreleased]

A primeira versão, 0.1.0, ainda não foi lançada. Tudo o que está abaixo está nas builds de prévia.

### Adicionado

- Página de chat com seleção de provider e modelo, respostas em Markdown (sanitizadas) e chamadas de ferramentas visíveis.
- Providers: Anthropic, OpenAI, Google Gemini, OpenRouter, Ollama.
- Providers globais configurados por Org Admins (papel mínimo, lista de modelos permitidos, chaves em `secureJsonData`).
- Providers pessoais: quando um administrador permite, os usuários adicionam providers com chaves de API próprias em **My providers**. Uma chave é cifrada no backend com AES-256-GCM antes de ir para o banco de dados do próprio Grafana, os outros usuários não conseguem usá-la, e ela nunca mais é mostrada. Um endereço do Ollama precisa estar na lista do administrador. Os de builds de prévia anteriores precisam ser adicionados de novo.
- Janela do assistente em todos os dashboards, aberta pela barra lateral do dashboard ou pelo menu de um painel. Ela conhece o dashboard, o painel, o período e as variáveis que estão na tela, e continua aberta enquanto você navega.
- `investigate` encontra a causa de um alerta ou erro: a regra de alerta, os logs do serviço dela, os traces aos quais esses logs levam e os logs do serviço que falhou. Usa os vínculos configurados nas fontes de dados Loki e Tempo, e diz o que não conseguiu ler.
- `create_dashboard` prepara um dashboard a partir de cópias de painéis que o usuário pode ler, ou de PromQL e LogQL. Fica desligada por padrão, o modelo só a recebe quando o usuário pede um dashboard, e só o clique do usuário na prévia cria o dashboard, na pasta "Ark AI Assistant".
- O cartão de um dashboard preparado desenha os painéis com dados reais antes de o usuário criá-lo. As consultas rodam no navegador com as permissões do usuário, e seus resultados não são enviados ao modelo.
- As conversas são temporárias. **Salvar conversa** guarda uma delas, cifrada com AES-256-GCM no banco de dados do próprio Grafana, onde outros usuários não conseguem abri-la. Só precisa de uma chave, criada quando um administrador salva a configuração, e funciona com várias réplicas do Grafana. Um administrador escolhe quantas cada usuário pode salvar: 100 no início, no máximo 1000. A conversa salva guarda os dashboards criados nela; ao excluí-la, ou ao voltar para conversa temporária, o plugin pergunta se eles também devem ser excluídos. O que os builds de prévia anteriores guardavam em arquivos, conversas e providers pessoais, não é importado. A pasta, `plugin-data/tooark-arkaiassistant-app` na pasta de dados do Grafana, a menos que outra tenha sido configurada, não é mais usada: exclua-a, porque a chave de armazenamento ainda abre o que está nela.
- Instruções para o assistente: um administrador pode descrever o ambiente.
- Ferramentas do Grafana somente leitura, executadas no navegador com a sessão do próprio usuário: `list_dashboards`, `get_dashboard`, `get_panel_data`, `list_datasources`, `list_metrics`, `query_prometheus`, `query_loki`, `list_alert_rules`.
- `get_panel_data` lê o que um painel mostra, de qualquer fonte de dados, executando a consulta salva no dashboard com as permissões do usuário. Aceita variáveis, painéis de biblioteca, fontes de dados mistas e transformações.
- O assistente lê a resposta inteira do Loki e do Tempo, que mandam um período longo em partes. Antes, `get_panel_data` usava só o dia mais recente de um painel Loki que mostra vários dias. Quando um painel tem mais linhas de log do que cabem, o assistente recebe as mais novas e fica sabendo quantas ficaram de fora.
- Variáveis que dependem de outras variáveis (job, depois host, depois instância) são resolvidas em ordem também fora do dashboard. Antes, na página de chat, um dashboard salvo sem valores de variáveis ficava com os painéis vazios: `get_panel_data` não encontrava dados, e os gráficos de uma mudança preparada mostravam "No data".
- A busca de dashboards cobre os títulos dos painéis, ignora acentos ao ordenar os painéis e se amplia sozinha quando nada combina.
- As respostas são verificadas: um valor medido que nenhuma ferramenta devolveu, e que não é aritmética correta sobre valores devolvidos, faz o modelo tentar de novo, e é marcado no chat se persistir. Links de dashboard inventados, respostas que apontam para um painel sem lê-lo e afirmações de que um dashboard foi criado ou alterado também geram uma nova tentativa.
- As listas numeradas das respostas mantêm os números quando há um parágrafo ou um bloco de código entre dois passos.
- Chamadas de ferramentas com pequenos erros de formato (`1h` em vez de `now-1h`), ou escritas como texto por modelos menores, são corrigidas e depois validadas como qualquer outra.
- As requisições ao Ollama definem uma janela de contexto (8192 tokens por padrão, configurável), e os resultados antigos de ferramentas são descartados antes que a pergunta precise ser cortada.
- Os formulários de provider listam os modelos do provider assim que uma URL ou chave de API é informada: o modelo padrão é uma lista com busca, e os modelos permitidos são uma seleção múltipla. Uma chave guardada só é reutilizada enquanto o tipo de provider e a URL não mudam.
- `get_dashboard` descreve os painéis TestData (cenário, alias, labels e CSV inline), que não têm texto de consulta.
- Interface em inglês, português do Brasil e espanhol (Espanha); os outros idiomas usam o inglês.
- Acessibilidade: a janela do assistente é um diálogo com rótulo, que recebe e devolve o foco do teclado e fecha com Escape; as respostas são anunciadas; prévias, estados de ferramentas e mensagens têm texto para leitores de tela; nenhuma violação do axe-core (WCAG 2.1 A e AA) nos dois temas.
- Telas pequenas: o chat, a janela do assistente e a configuração cabem em uma tela de 360 px de largura; tabelas largas nas respostas rolam dentro da própria caixa.
- As listas das respostas têm recuo, para que os marcadores e os números fiquem dentro da resposta, e um espaço abaixo delas.
- O texto citado nas respostas tem a mesma letra do resto da resposta. Antes, ela era maior e mais fina.
- Os erros do backend e de um dashboard preparado são mostrados no idioma do usuário.
- Os dashboards novos vão para uma pasta do usuário, "Ark AI Assistant - <nome do usuário>", que só o usuário e os administradores conseguem abrir. A pasta é fechada antes de o dashboard ser salvo, e nada é salvo se ela não puder ser fechada.
- **Papel mínimo** para `create_dashboard` na configuração (Editor por padrão), aplicado no backend.
- `add_to_dashboard` prepara painéis novos no fim de um dashboard existente, e `edit_panel` prepara uma mudança em um painel: título, descrição, tipo de gráfico, unidade, limites (thresholds) e, em um painel com uma única consulta Prometheus ou Loki, a consulta. As duas ficam desligadas por padrão, cada uma tem o seu **Papel mínimo**, o modelo só as recebe quando o usuário pede uma mudança, e só o clique do usuário em **Aplicar mudança** salva a mudança, com as permissões do usuário e na mesma pasta.
- O cartão de uma mudança preparada mostra cada campo antes e depois e desenha os dois gráficos. Uma mudança é recusada se o dashboard foi salvo por outra pessoa depois da prévia, se ele é gerenciado fora do Grafana ou se o painel é um painel de biblioteca. Cada mudança é uma versão no histórico de versões do dashboard, e é por ele que a mudança é desfeita.
- As mudanças são salvas pela API v2 de dashboards do Grafana, como faz o editor do próprio Grafana, por isso abas, linhas, layouts automáticos e exibição condicional são mantidos.
- Os IDs de provider são `provider-<number>`, para providers globais e pessoais, e o número de um provider removido não é usado de novo. Antes, adicionar um provider depois de remover outro podia repetir um ID. Os IDs que já existem ficam como estão.
- O modelo é informado do nome do botão de criar como o usuário o vê, e de que a prévia com esse botão volta depois que o usuário exclui o dashboard.
- Os resultados de ferramentas de dados lidos antes em uma conversa não são enviados a providers em nuvem, a menos que o administrador permita o envio de dados a eles.
- Só um modelo que um servidor Ollama diz que ele mesmo roda recebe dados de métricas, logs e alertas sem essa permissão. Um servidor Ollama também repassa alguns modelos ao serviço de nuvem do Ollama, e esses contam como nuvem.
- Os formulários avisam quando o endereço de um provider começa com `http://`, porque as perguntas, as respostas e a chave de API passam então sem criptografia.
- Endereços de fora do Grafana em uma resposta são mostrados como texto, não como links.
- Um provider que não pode ser alcançado não mostra mais o seu endereço ao usuário, e o log do Grafana só o mostra no nível debug.
- O log do Grafana não repete mais o que um provider escreveu em um erro, só o tipo do provider, o status HTTP e o que falhou. Quem fez a pergunta continua lendo o texto completo.
- A verificação das respostas e a recuperação de chamadas de ferramentas escritas como texto têm custo limitado, seja o que for que o modelo escreva.
- Os binários do backend são compilados com `-trimpath`.
- As requisições aos providers de IA passam pelo cliente HTTP do SDK de plugins do Grafana. Cada uma é um span quando o rastreamento está ligado no Grafana, e nenhuma leva algo da requisição do usuário: nem cookie, nem token, nem identificador de rastreamento, nem a versão do Grafana.
- O pacote lista os softwares de terceiros que estão dentro dele, com as licenças, em `THIRD_PARTY_NOTICES.txt`.
- Documentação em inglês com uma versão em português de cada arquivo (`<name>.pt-BR.md`), para os arquivos do projeto e para as notas de design em `docs/`.
- [Dados e privacidade](PRIVACY.pt-BR.md): o que é enviado a um provider de IA, o que é guardado, onde, quem consegue ler e como excluir. O README diz quais providers foram testados com o serviço real, e há páginas sobre [como conseguir ajuda](SUPPORT.pt-BR.md) e [quem mantém o projeto](MAINTAINERS.pt-BR.md).
- Política do backend: lista de ferramentas permitidas, validação estrita de argumentos, limite de rodadas de ferramentas, limites de taxa e de concorrência por usuário, timeouts, lista de hosts Ollama permitidos, sem redirecionamentos, log de auditoria sem prompts nem segredos.

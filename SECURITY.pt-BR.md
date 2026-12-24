# Política de segurança

> Versão em português do [SECURITY.md](./SECURITY.md). Em caso de divergência, vale a versão em inglês.

O Ark AI Assistant guarda as chaves de API dos providers de IA e envia o que suas ferramentas leem no Grafana ao provider que o usuário seleciona. Uma falha nele pode expor chaves, ou mostrar a um usuário dados que o Grafana não mostraria a ele. Levamos os relatos a sério e somos gratos por eles.

## Relatar uma vulnerabilidade

**Não abra issue, discussão nem pull request públicos para uma vulnerabilidade.**

- Preferencial: [relate em particular pelo GitHub](https://github.com/Tooark/grafana-ark-ai-assistant/security/advisories/new). Só você e os mantenedores veem o relato.
- Sem conta no GitHub: e-mail para **[security@tooark.com](mailto:security@tooark.com)**.

Por favor, inclua a versão ou o commit do plugin, a versão do Grafana, o provider de IA e o modelo quando forem relevantes, o que acontece e qual é o impacto, e os passos para reproduzir. **Deixe de fora** chaves de API reais, tokens, nomes de hosts internos e dados dos seus dashboards, métricas e logs.

## O que esperar

| Quando               | O quê                                                                         |
| -------------------- | ----------------------------------------------------------------------------- |
| Em até 3 dias úteis  | Confirmamos que o relato chegou                                               |
| Em até 10 dias úteis | Primeira avaliação: confirmado ou não, severidade, versões afetadas           |
| Em até 90 dias       | Uma correção para severidade alta e crítica, antes disso quando há exploração |
| Depois da correção   | Divulgação coordenada, com crédito no aviso de segurança, se você quiser      |

Contamos a você como o trabalho está andando e combinamos com você uma data de divulgação. Se uma correção não puder ficar pronta em 90 dias, dizemos por quê e propomos uma nova data. Se você não tiver resposta no prazo, use o outro canal. Não há recompensa por falhas (bug bounty).

## Versões com suporte

| Versão                                                       | Correções de segurança |
| ------------------------------------------------------------ | ---------------------- |
| A release 0.x mais recente, no Grafana 13.2 ou mais recente  | Sim                    |
| Releases mais antigas, e builds feitos a partir de um branch | Não, atualize antes    |

Não há correções para versões anteriores enquanto o plugin for uma prévia.

## Escopo

Dentro do escopo:

- O backend do plugin e suas rotas HTTP, o frontend, as ferramentas que rodam no navegador, o zip da release e o processo de release.
- O que mais queremos saber: um usuário lendo pelo assistente o que o Grafana não mostraria a ele; qualquer coisa gravada no Grafana sem o clique do usuário; uma chave de API voltando ao navegador, ou chegando a outro usuário, a um log ou a uma mensagem de erro; um provider pessoal ou uma conversa salva chegando a outro usuário, a um log ou a uma mensagem de erro; uma forma de alcançar um endereço que a configuração não permite (SSRF); cross-site scripting armazenado no chat; uma garantia quebrada da lista abaixo.

Fora do escopo:

- Vulnerabilidades no próprio Grafana, em uma fonte de dados ou em um provider de IA. Relate-as aos responsáveis por eles, e avise-nos se o plugin as agrava.
- O que um Org Admin pode fazer com a configuração do plugin: um Org Admin é confiável quanto aos providers, como acontece com as fontes de dados.
- Respostas erradas ou enganosas de um modelo, a menos que quebrem uma das garantias abaixo.
- Negação de serviço por volume de tráfego e engenharia social contra os mantenedores.
- O que quem administra o servidor Grafana pode fazer com o banco de dados, a configuração e o disco dele, e relatos que dependem de um servidor já comprometido.
- Resultados de um scanner sem uma forma de usá-los contra o plugin.

## Porto seguro (safe harbor)

Não vamos mover nem apoiar ação judicial contra pesquisadores que, de boa-fé: testem apenas instalações próprias ou que tenham permissão para testar; evitem violações de privacidade, destruição de dados e interrupção de serviço; nos deem um prazo razoável para corrigir um problema antes de divulgá-lo; e não usem uma descoberta além do necessário para demonstrá-la. Em caso de dúvida, pergunte antes em [security@tooark.com](mailto:security@tooark.com).

## O que o plugin garante

- **Um usuário nunca vê pelo assistente mais do que vê pelo próprio Grafana.** As ferramentas chamam a API do Grafana a partir do navegador, com a sessão desse usuário. Não há service account.
- **Nada é modificado sem o clique do usuário.** Nenhuma ferramenta grava no Grafana. `create_dashboard`, `add_to_dashboard` e `edit_panel` só preparam uma prévia; os botões que criam, alteram ou excluem um dashboard ficam fora do alcance do modelo e usam as permissões do próprio usuário. Só dashboards que estão na pasta do próprio usuário no assistente, ou na pasta que todos os usuários compartilhavam em versões anteriores, podem ser excluídos pelo plugin. A única coisa que o plugin grava sozinho é a cópia cifrada de uma conversa, e só enquanto o usuário dela está com "Salvar conversa" ligado.
- **O modelo nunca escreve uma consulta para uma fonte de dados arbitrária**, nem por meio de um dashboard novo ou alterado: um painel novo é a cópia inalterada de um que o usuário pode ler, ou PromQL ou LogQL, e a consulta de um painel existente só pode ser substituída quando é a única consulta de um painel Prometheus ou Loki. Isso é verificado de novo quando o usuário confirma.
- **Uma mudança em um dashboard existente mexe em uma coisa só.** O modelo preenche uma lista fechada de campos (título, descrição, tipo de gráfico, unidade, limites, PromQL ou LogQL) e nunca envia o JSON do dashboard. No clique, o plugin lê o dashboard de novo, recusa se não for a versão que foi mostrada na prévia, altera aquele único painel ou acrescenta os novos, e devolve o restante como o Grafana retornou, para a mesma pasta.
- `get_panel_data` executa apenas consultas já salvas em um dashboard que o usuário pode abrir. O valor de uma variável escolhido pelo modelo precisa ser uma das opções da variável, ou texto simples sem caracteres que possam mudar uma consulta.
- **Nenhuma chave de API pode ser lida de volta.** As chaves globais ficam no `secureJsonData` cifrado do Grafana. Uma chave pessoal é cifrada no backend com AES-256-GCM, junto do tipo e do endereço do provider dela, antes de ir para o banco de dados do Grafana. Ela só é decifrada no backend, para o usuário que a adicionou, e só para chamar aquele provider naquele endereço. Nenhuma rota do plugin a devolve.
- **Os providers pessoais e as conversas salvas pertencem a um único usuário.** Outros usuários não conseguem listá-los, lê-los, usá-los, alterá-los nem excluí-los, inclusive os administradores da organização: o Grafana recusa, e o plugin só os abre para a organização e o login que os salvaram. As conversas são cifradas do mesmo jeito que as chaves pessoais, inclusive os títulos. Uma conversa só é armazenada depois que o usuário dela liga "Salvar conversa". Daí em diante ela é salva de novo depois de cada resposta, até o usuário desligar essa opção, o que exclui a cópia. Um administrador pode desligar os providers pessoais e o salvamento para todos; o que foi gravado antes continua lá, e o usuário dele ainda pode excluí-lo. O administrador do **servidor** Grafana é um caso diferente, explicado abaixo.
- **Valores de métricas, logs e alertas só vão para providers em nuvem se um administrador permitir.** Isso inclui resultados que a mesma conversa leu antes com um modelo local: eles são retidos quando ela continua com um provider em nuvem. Só conta como local um modelo que um servidor Ollama diz que ele mesmo roda: os modelos de nuvem dele, e um servidor que não diz, contam como nuvem. O que o usuário e o assistente escreveram fica na conversa, inclusive os valores em respostas anteriores.
- **A prévia de um dashboard ou de uma mudança preparados apenas lê.** Ela executa as consultas do rascunho no navegador, com as permissões do usuário, e não envia os resultados ao modelo.
- **Uma resposta só tem links para este Grafana.** Qualquer outro endereço é mostrado como texto, para que um rótulo não esconda para onde ele leva.
- O log de auditoria registra quem usou qual provider, qual modelo e quais ferramentas, com o login do usuário e sem prompts, respostas ou segredos.

Qualquer coisa que quebre uma delas é uma vulnerabilidade.

## O que ter em mente

- **Tudo o que uma ferramenta retorna é enviado ao provider de IA selecionado.** Títulos de dashboards, nomes de pastas, títulos de painéis e consultas são metadados e são enviados mesmo com as ferramentas de dados desligadas.
- **Linhas de log e rótulos podem conter texto escrito por um atacante** que tenta conduzir o modelo (prompt injection). As ferramentas só leem e rodam com as permissões do próprio usuário, e as respostas são sanitizadas, o que limita o efeito, mas uma resposta ainda pode ser enganosa.
- **Modelos erram.** O plugin compara os valores medidos de uma resposta com os resultados das ferramentas e marca os que não consegue rastrear. Essa verificação pode deixar erros passarem. Confira no dashboard antes de agir.
- O tráfego para um endereço de provider que começa com `http://` não é cifrado, nem a chave de API. Os formulários avisam. Use um endereço assim, por exemplo o de um servidor Ollama, só em uma rede confiável.
- **Quem administra o servidor Grafana controla o que está no banco de dados dele.** O administrador do servidor consegue ver quantas conversas um usuário salvou, o tamanho delas e quando foram salvas, e o nome, o tipo, o endereço e o modelo padrão dos providers pessoais. Esse papel consegue excluir tudo isso ou recolocar uma cópia antiga e, no fim, também consegue ler conversas e chaves de API, porque pode definir a chave de armazenamento e entrar como qualquer usuário. O mesmo vale para quem tem o banco de dados e a `secret_key` do Grafana. Uma conversa salva inclui os dados que foram lidos para as respostas dela.
- **Excluir um provider pessoal não revoga a chave de API dele.** Faça isso no serviço de IA.
- **O que um usuário exclui some do plugin na hora, e do banco de dados mais tarde.** O Grafana guarda versões anteriores do que é armazenado ali, ainda cifradas, e descarta uma delas depois que o mesmo lugar é gravado mais 20 vezes. Os providers pessoais de um usuário dividem um só lugar, que raramente é gravado, então uma chave excluída pode ficar ali por muito tempo: revogue-a. O título de uma conversa fica na lista de conversas do usuário, que todo salvamento grava. As mensagens têm um lugar só delas, que uma conversa nova pode ocupar. Se nenhuma ocupar, o Grafana 13.3 e os mais recentes as removem 7 dias depois da exclusão, e o Grafana 13.2 só com `garbage_collection_enabled = true` na seção `[unified_storage]` da configuração dele. Até uma versão ser descartada, uma sessão do mesmo usuário ainda consegue lê-la pela API do Grafana. Se outra janela ainda mostra a conversa com "Salvar conversa" ligado, a próxima resposta ali a salva de novo.
- Os providers pessoais e as conversas salvas só abrem com a chave de armazenamento e para o login com que foram salvos. Depois que a chave é trocada, ou que o login é renomeado, é preciso digitar de novo a chave de API de um provider, e uma conversa só pode ser excluída. Um usuário que é excluído e criado de novo não os recebe de volta.
- **Remover o plugin ou um usuário não exclui nada do que as pessoas guardaram.** Tudo continua no banco de dados, cifrado, até o administrador do servidor Grafana excluir. Peça antes às pessoas que excluam as conversas e os providers pessoais delas. [Dados de um usuário](docs/03-security.pt-BR.md#dados-de-um-usuário) descreve o que fazer quando isso não é mais possível.
- **Um dashboard novo vai para uma pasta que só o usuário dele pode abrir.** A pasta é encontrada por um UID formado a partir do ID do usuário, e antes de cada salvamento o plugin verifica, com a sessão do usuário, que a única permissão dela é a do próprio usuário. Se isso não for possível (a pasta foi criada por outra pessoa, foi movida para dentro de outra pasta, ou o usuário não pode gerenciá-la), nada é salvo. Os administradores da organização sempre têm acesso, e uma mudança de permissões leva cerca de 30 segundos para chegar aos outros usuários no Grafana; por isso a pasta é fechada antes de o dashboard existir.
- **O papel mínimo de uma ferramenta é decidido no backend**, a partir do papel que o Grafana informa para o usuário. Ele restringe o que o assistente oferece; não é uma permissão. O que um usuário pode salvar é decidido pelo Grafana.
- **Uma mudança aplicada vale para todos que usam o dashboard.** Um texto escrito por um atacante em uma linha de log ou em um rótulo pode conduzir o modelo a propor um título ou uma consulta enganosos. O cartão mostra cada campo antes e depois, e nada é salvo sem o clique: leia o cartão antes de aplicar. A versão anterior fica no histórico de versões do dashboard.
- **As ferramentas que alteram dashboards ficam desligadas por padrão, e cada uma tem o seu próprio papel mínimo.** Se um usuário pode salvar um dashboard, quem decide é o Grafana, com a sessão do usuário. Dashboards gerenciados fora do Grafana (provisionamento, um repositório, um plugin) e painéis de biblioteca são recusados.
- **O Grafana não verifica o conteúdo de um dashboard salvo pela API dele.** O que o plugin salva é montado pelo código do próprio plugin, a partir da lista fechada acima. Isso não foi testado com dashboards mantidos em um repositório Git.
- Um painel copiado para um dashboard novo mantém a consulta dele. Qualquer pessoa com quem o usuário compartilhe o dashboard depois consegue ler essa consulta, mesmo sem acesso ao original.
- **Um Org Admin é confiável quanto aos providers, como acontece com as fontes de dados.** Quem pode editar um provider global pode apontá-lo para outro endereço, que passa a receber a chave armazenada dele, e pode fazer o servidor Grafana chamar endereços da rede do próprio servidor. Atribua o papel levando isso em conta.
- Os usuários podem ler as instruções que um administrador escreve para o assistente. Não coloque segredos nelas.
- Faça backup do banco de dados do Grafana e da `secret_key` dele: as conversas, os providers pessoais e a chave de armazenamento estão todos no banco. Trate uma cópia dele como uma cópia das senhas das suas fontes de dados.

[PRIVACY.pt-BR.md](PRIVACY.pt-BR.md) descreve o que o plugin envia a um provider de IA e o que ele guarda.

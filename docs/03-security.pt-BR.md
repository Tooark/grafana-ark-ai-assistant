# 03. Segurança, identidade e autorização

> Versão em português do [03-security.md](./03-security.md). Em caso de divergência, vale a versão em inglês.

As regras que o código cumpre, como os dados de um usuário são protegidos e quais achados dos scanners são aceitos. O que o plugin garante a quem o usa está em [SECURITY.pt-BR.md](../SECURITY.pt-BR.md).

## Regras

1. **Só administradores da organização configuram o plugin.** O backend verifica o papel em toda rota de administração. Um botão escondido não é um controle.
2. Os usuários podem usar os providers globais que o papel deles permite, e gerenciar **somente os seus** providers pessoais.
3. **Os dados do Grafana são lidos com as permissões efetivas do usuário que pergunta.** Nenhum token de administrador e nenhuma service account toma o lugar de uma permissão que o usuário não tem.
4. Quando não há como fazer algo com a autorização do usuário, isso é **recusado**.
5. A chave de um provider de IA dá acesso a esse provider, e a nada no Grafana.
6. O modelo não decide nenhuma permissão. As chamadas de ferramenta dele são entradas não confiáveis, validadas no backend e de novo no navegador.
7. O que pertence a um usuário fica preso à organização e ao login em toda leitura e gravação.

### Por que o backend não lê o Grafana

O Grafana identifica o usuário para o backend de um plugin, mas não dá a ele nenhuma credencial para agir como esse usuário. Chamar a API do Grafana com uma service account e filtrar o resultado depois não é o mesmo que a autorização do Grafana, então o plugin não faz isso. Em vez disso, as ferramentas rodam no navegador, e o Grafana decide sobre cada chamada. O backend recebe a identidade só do Grafana: um ID de usuário, uma organização ou um token no corpo de uma requisição é recusado. Como isso foi testado está em [Prova de conceito de autorização](09-authorization-poc.pt-BR.md).

## Segredos

- As chaves dos providers globais ficam em `secureJsonData`, nunca em `jsonData`.
- O que pertence a um usuário é cifrado pelo backend: ver [Dados de um usuário](#dados-de-um-usuário).
- Nenhuma rota devolve uma chave. A página de configuração só fica sabendo se há uma.
- Nenhuma chave é gravada em logs, mensagens de erro, `localStorage` ou no bundle.
- Os formulários avisam sobre um endereço de provider sem TLS.

## Proteção contra SSRF e abuso

- O backend valida o endereço de todo provider, não segue redirecionamentos e limita os endereços Ollama dos providers pessoais aos hosts que um administrador listou.
- Limites: requisições por minuto e ao mesmo tempo para cada usuário, e rodadas de ferramentas e tokens para cada resposta.
- Toda requisição tem um tempo limite e um tamanho máximo, nos dois sentidos, e pode ser cancelada.
- Nenhuma chamada de ferramenta de um modelo roda sem validação contra o schema e a lista de ferramentas permitidas.
- O que logs, métricas e dashboards contêm são **dados não confiáveis** (prompt injection).
- Valores só vão para um provider em nuvem quando um administrador permite. Um modelo local com o Ollama é a alternativa.

## Auditoria

O backend grava uma linha para cada pergunta e para cada teste, alteração ou lista de modelos de um provider: a organização, o login, o provider, o modelo, as ferramentas, se foi permitido, o tempo que levou e os tokens. Nenhuma pergunta, resposta, resultado ou chave. As linhas ficam no log do servidor Grafana, que decide por quanto tempo elas são guardadas.

## Matriz de testes de segurança

| Caso                                                   | Resultado esperado                                                                 |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| Um Viewer pede um dashboard sem acesso                 | 403 do Grafana; nenhum conteúdo chega ao modelo                                    |
| O usuário A tenta ler um provider pessoal do usuário B | Recusado, mesmo com um ID conhecido                                                |
| Um usuário põe outro `userId` no corpo                 | Recusado; a identidade vem do Grafana                                              |
| Um provider global compartilhado                       | A chave nunca é enviada ao navegador                                               |
| O modelo tenta gravar                                  | Nenhuma ferramenta grava; um dashboard preparado só é salvo pelo clique do usuário |
| O Grafana recusa uma chamada                           | Nenhuma segunda tentativa com uma conta privilegiada                               |
| Um usuário muda de organização                         | O que foi salvo em uma não abre em outra                                           |
| Um prompt malicioso em uma linha de log                | Nenhum acesso a uma ferramenta que não é permitida                                 |

## Revisão de 2026-12-17

Uma revisão independente não encontrou problema de severidade alta. O que mudou por causa dela:

| Achado                                                                      | Mudança                                                                                                                                  |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Um usuário conseguia manter o backend ocupado pela verificação de respostas | No máximo 60 valores de uma resposta são verificados, os valores conhecidos são lembrados e um pedido cancelado interrompe a verificação |
| "Sem dados para a nuvem" só retirava as ferramentas                         | Resultados de ferramentas de dados já presentes na conversa são substituídos antes de um provedor em nuvem vê-los                        |
| Um rótulo na resposta podia esconder um endereço externo                    | Só links para este Grafana continuam sendo links                                                                                         |
| Uma variável sem opções aceitava espaços e `//`                             | Esse valor não tem espaço, aspas, operador, `--` nem `//`, e tem no máximo 128 caracteres                                                |
| Erros de conexão mostravam o endereço do provedor                           | O usuário vê o tipo da falha; o log só tem o endereço no nível debug                                                                     |
| Textos longos no log de auditoria                                           | Cada campo é cortado em 200 caracteres                                                                                                   |
| Caminhos da máquina de build nos binários                                   | Compilados com `-trimpath`                                                                                                               |

Conhecido e aceito: um Org Admin é confiável quanto ao endereço de um provedor global, como acontece com data sources, e quem administra o servidor Grafana controla o que está no banco de dados dele. Os dois pontos estão em `SECURITY.md`.

## Dados de um usuário

Os provedores pessoais e as conversas salvas ficam no armazenamento por usuário do Grafana: objetos pequenos no banco de dados do próprio Grafana, cada um com um usuário como dono. O Grafana não os cifra, então o backend sela o conteúdo primeiro, e o navegador o guarda com a sessão daquele usuário. O backend em si não guarda nada, por isso várias réplicas do Grafana funcionam. Ele só precisa da chave de armazenamento, que é criada quando um administrador salva a configuração. Quem provisiona o plugin com um arquivo a define ali, em `secureJsonData.storageKey`: 32 bytes aleatórios em base64, por exemplo de `openssl rand -base64 32`. O Grafana aplica o arquivo de novo a cada início, por isso troque a chave ali: uma chave trocada na página de configuração só vale até o próximo início.

| Quem                                                                | O que consegue fazer                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Outro usuário                                                       | Nada. O Grafana recusa (403), e o backend não abre                                                                                                                                                                                                                                                              |
| Administrador da organização                                        | Não consegue ler, alterar nem excluir. Consegue tornar tudo ilegível ao trocar a chave de armazenamento                                                                                                                                                                                                         |
| Administrador do servidor Grafana                                   | Consegue ver o número, o tamanho e os horários das conversas, e o nome, o tipo, o endereço e o modelo dos provedores pessoais. Consegue excluí-los ou recolocar uma cópia antiga. No fim também consegue ler o conteúdo, porque esse papel pode definir a chave de armazenamento e entrar como qualquer usuário |
| Quem tem o banco de dados do Grafana e a `secret_key` dele          | Tudo                                                                                                                                                                                                                                                                                                            |
| Um script na página do usuário (outro plugin, cross-site scripting) | O que o usuário consegue fazer                                                                                                                                                                                                                                                                                  |

- **Selagem** (`pkg/vault`): AES-256-GCM. A chave de armazenamento é criada no navegador do administrador, fica no `secureJsonData` e nunca é devolvida a um navegador; cada finalidade tem a sua própria chave, derivada dela com HKDF-SHA256. Um texto selado é preso à organização, ao login e ao ID da conversa ou do provedor, por isso não abre quando é copiado para outro usuário ou para outro registro.
- **Provedores pessoais** (`pkg/plugin/personal.go`): o tipo e o endereço são selados junto da chave de API, então mudar o que está em volta do texto selado não manda a chave para outro lugar. O navegador envia o texto selado em cada requisição que usa o provedor. O backend o abre, confere de novo que os provedores pessoais são permitidos e que um endereço do Ollama está na lista do administrador, e o esquece depois da requisição. Nenhuma rota devolve o que estava dentro: os testes procuram a chave em todas as respostas. Uma chave guardada só é mantida enquanto o tipo e o endereço continuam os mesmos, e uma chave digitada para um serviço é apagada do formulário quando outro é escolhido. O chat nunca troca sozinho um provedor pessoal por um do administrador, nem o contrário: quando o que o usuário escolheu não existe mais, é o usuário quem escolhe de novo.
- **Armazenamento** (`src/services/userStorage.ts`): o plugin chama a API por conta própria porque o hook do Grafana (`usePluginUserStorage`) guarda no navegador uma gravação que falhou, sem avisar quem chamou. Um objeto fica abaixo de 3 MB. O nome dele começa com o ID do plugin e termina com o UID do usuário no Grafana, que não é o ID numérico. Os nomes chegam ao log e às métricas do Grafana, então nada sobre o conteúdo está neles.
- **Quantas conversas**: um administrador define o número por usuário, 100 no início e no máximo 1000. A página o aplica a cada conversa nova. O backend não guarda nem conta nada, então este limite mantém o banco de dados pequeno, mas não impede um usuário que chama a API do Grafana diretamente: o próprio Grafana não tem limite para o armazenamento de um usuário. Com um número menor, o que já foi salvo continua lá. Antes de aumentá-lo, considere dois custos. Uma conversa ocupa até 21 vezes o tamanho dela, porque o Grafana guarda as versões anteriores. E cada lugar da lista tem um nome próprio, que acrescenta 11 séries às métricas do Grafana até ele reiniciar, seja qual for o número de usuários.
- **Quando uma conversa é salva** (`src/services/saving.ts`): assim que "Salvar conversa" está ligado e há uma pergunta, depois a cada resposta, e quando o usuário sai da conversa antes de a resposta chegar. O que não pôde ser salvo é avisado ao usuário, também depois que ele saiu da página.
- **Duas janelas**: uma gravação diz em que versão se baseia, e o Grafana a recusa quando outra janela salvou antes. Nenhuma janela sobrescreve o que não conhece: o que ela mostra é salvo então como uma segunda conversa, e ela avisa. Isso também acontece quando a conversa foi excluída na outra janela. Uma janela mostra a conversa como ela estava quando foi aberta, e não a lê de novo sozinha. Excluir remove a conversa com tudo o que qualquer janela salvou nela, e nunca outra que tenha ocupado o lugar dela. Os provedores pessoais de um usuário ficam em um só objeto: uma janela muda apenas o que é adicionado, salvo ou excluído nela, em cima do que está armazenado naquele momento.
- **Visitantes que não entraram no Grafana** dividem um único armazenamento. Nada é salvo para eles.
- **Excluir** tira uma conversa ou um provedor do plugin na hora. Não revoga uma chave de API: isso é feito no serviço de IA. O Grafana guarda até 20 versões anteriores de um objeto, ainda seladas. As mensagens de uma conversa são um objeto próprio: quando ele é excluído, o Grafana 13.3 e os mais recentes removem as versões dele depois de 7 dias, e o Grafana 13.2 só com `garbage_collection_enabled = true` em `[unified_storage]`. Uma conversa nova ocupa a menor vaga livre, muitas vezes o mesmo objeto, e então as versões antigas só saem depois de mais 20 gravações. O título fica no índice, que nunca é excluído, então ele também só sai depois de mais 20 gravações. O mesmo vale para um provedor pessoal com a chave selada dele, em um objeto que só é gravado quando um provedor é adicionado, alterado ou excluído. Até lá, uma sessão do mesmo usuário ainda consegue ler uma versão antiga pela API do Grafana, e o backend a abre.
- **O que fica para trás**: desativar ou desinstalar o plugin, excluir um usuário ou removê-lo de uma organização não exclui nada. Peça antes às pessoas que excluam as conversas e os provedores pessoais delas. Depois disso, só o administrador do servidor Grafana consegue, como descrito abaixo.
- **Trocar a chave de armazenamento**: uma conversa que está aberta em uma tela é salva com a chave nova depois da próxima resposta. As outras só podem ser excluídas. Por alguns segundos depois da troca, uma gravação ainda pode usar a chave antiga sem avisar, então troque a chave quando ninguém estiver usando o assistente. É preciso digitar de novo a chave de API de um provedor pessoal: **My providers** marca os que precisam disso.
- **Backup**: o banco de dados do Grafana e a `secret_key` dele.

Para excluir o que um usuário deixou, o administrador do servidor Grafana lista os objetos desse usuário e os exclui um a um:

```http
GET /apis/userstorage.grafana.app/v0alpha1/namespaces/<namespace>/user-storage?labelSelector=service=tooark-arkaiassistant-app,user=<UID>
DELETE /apis/userstorage.grafana.app/v0alpha1/namespaces/<namespace>/user-storage/<nome do objeto>
```

- O namespace é `default` para a primeira organização e `org-<ID>` para qualquer outra. Repita em cada uma a que o usuário pertencia.
- O UID está em `GET /api/users/<ID>`. O Grafana o esquece junto com o usuário, então anote-o antes. Sem `user=<UID>`, a lista traz os objetos de todos os usuários da organização.
- Exclua só objetos cujo nome começa com `tooark-arkaiassistant-app.`. Um `DELETE` sem um nome remove o que todos os usuários da organização guardaram, também de outros plugins.

## Achados que os scanners aceitam

O job `scan` do pipeline roda dois scanners em todo pull request. O Betterleaks procura segredos em todo o histórico do git, e o Trivy procura dependências vulneráveis nos lockfiles. Um achado é corrigido ou é aceito em um de dois arquivos na raiz do repositório, com o motivo: `.betterleaksignore` para segredos e `.trivyignore` para dependências. Esta seção explica cada entrada dos dois arquivos.

### Segredos (`.betterleaksignore`)

Um valor aceito é marcado com `betterleaks:allow` na própria linha. O arquivo é para um achado em um commit que já está no `main`, onde não dá mais para marcar uma linha: uma entrada é uma impressão digital, `commit:arquivo:regra:linha`. Hoje ele não tem nenhuma.

Os valores abaixo estão marcados. Nenhum deles é um segredo: cada um precisa estar no repositório para o desenvolvimento ou para um teste, e nenhum dá acesso a nada fora da máquina de um desenvolvedor.

#### Chave de armazenamento do Grafana de desenvolvimento e do de "Experimente"

- **Onde:** `dev/plugins/apps.yaml` e `provisioning/plugins/apps.yaml`, `secureJsonData.storageKey` (regra `generic-api-key`).
- **O que é:** a chave AES-256 que o plugin usa para criptografar os providers pessoais e as conversas salvas. O primeiro arquivo é do Grafana que o `pnpm server:dev` inicia (`dev/docker-compose.yaml`). O segundo é do Grafana de "Experimente" e dos testes de ponta a ponta (`docker-compose.yaml`). Os dois começam com o armazenamento criptografado funcionando, sem nenhum passo manual.
- **Por que não é um segredo:** foi publicada de propósito, e os dois arquivos dizem que ela não deve ser usada em nenhum outro lugar. Não é a chave de nenhuma instalação. O pacote do plugin contém apenas `dist/`, então um plugin instalado nunca lê esses arquivos. Em uma instalação, a chave são 32 bytes aleatórios gerados no navegador do administrador quando a configuração é salva, e fica no `secureJsonData` do Grafana.
- **Quando vira um risco:** quando as pessoas salvam conversas ou chaves de API reais em um Grafana que usa esta chave. Quem conseguir ler o banco de dados desse Grafana, ou for administrador do servidor, consegue descriptografá-las com a chave publicada. Isso acontece quando um desses dois Grafanas é usado para trabalho real, ou quando o banco dele é mantido depois que a montagem é removida: a chave continua no banco.
- **O que fazer:** use os dois arquivos do Compose somente para desenvolvimento, para testes e para experimentar o plugin. Em um Grafana que as pessoas usam, tire antes a chave do arquivo de provisionamento, porque o Grafana aplica o arquivo de novo a cada início. Depois use **Trocar chave** (**Replace key** em inglês) na configuração do plugin e salve. O que foi armazenado com a chave antiga não pode mais ser lido, então é preciso digitar de novo as chaves de API dos provedores pessoais, e as conversas salvas se perdem.

#### Endereços nos testes da verificação de endereço dos providers

- **Onde:** `pkg/netguard/netguard_test.go`, nos testes de `ValidateBaseURL` (regra `generic-credential-uri`).
- **O que são:** endereços com usuário e senha antes do host, que a verificação de endereços de providers precisa recusar. Eles não são repetidos aqui, porque o scanner acusaria esta página também.
- **Por que não são segredos:** o usuário, a senha e os hosts são valores de exemplo, e nenhum serviço os aceita.
- **Por que eles ficam:** removê-los ou disfarçá-los enfraqueceria os testes.

#### Antes de aceitar um achado

1. Leia o achado no artefato `scan-reports` do job que falhou.
2. Se for um segredo de verdade, revogue-o primeiro. Uma entrada não corrige um vazamento: o valor continua no histórico do git, onde qualquer pessoa com acesso ao repositório pode lê-lo.
3. Se não for um segredo, marque a linha com `betterleaks:allow`, ou adicione a impressão digital ao `.betterleaksignore` quando o commit já estiver no `main`. Escreva um comentário que diga o porquê, e descreva-o nesta seção, no mesmo pull request.

### Dependências (`.trivyignore`)

Uma entrada é o ID de uma vulnerabilidade e uma data de validade. Quando a data passa, a varredura volta a falhar e o motivo precisa ser conferido de novo. A varredura só falha com vulnerabilidades de severidade alta ou crítica que tenham uma versão corrigida.

Hoje não existe nenhuma entrada. Quando só outro pacote pede uma versão vulnerável, `overrides` no `pnpm-workspace.yaml` faz o pnpm instalar a corrigida.

O `react-router` é um desses casos, e o plugin não o distribui: `Route` e `Routes` vêm da cópia que o Grafana fornece em tempo de execução, e os source maps do bundle não listam nenhum código de roteador. Os scanners e o validador do Grafana leem o lockfile, então o lockfile precisa ter uma versão corrigida de qualquer forma. Importar qualquer coisa que o `react-router-dom` implemente por conta própria (`Link`, `BrowserRouter`) colocaria código de roteador no bundle: confira a versão de novo antes de fazer isso.

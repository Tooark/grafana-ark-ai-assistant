# Dados e privacidade

> Versão em português do [PRIVACY.md](./PRIVACY.md). Em caso de divergência, vale a versão em inglês.

O Ark AI Assistant é um software que você executa no seu próprio Grafana. Os autores não recebem nada dele: nenhuma telemetria, nenhuma estatística de uso, nenhuma conta. Ele envia dados para um lugar só, o provider de IA selecionado no chat.

## O que é enviado ao provider de IA

Quem chama o provider é o servidor Grafana, não o navegador. O provider vê o endereço desse servidor e a chave de API, nunca o endereço nem a sessão do Grafana do usuário.

Cada pergunta envia:

- as instruções do plugin para o modelo e a hora atual;
- o que um administrador escreveu em **Instruções para o assistente**;
- a conversa até ali: perguntas, respostas, chamadas de ferramentas e os resultados delas;
- num dashboard, o UID dele e o ID do painel selecionado.

O que os resultados contêm depende das ferramentas que estão ligadas:

| Resultados | Exemplos                                                                                                                               | Enviados quando                                                                                                                  |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Metadados  | Títulos, descrições, tags e nomes de pastas de dashboards; títulos e consultas de painéis; variáveis; nomes e tipos de fontes de dados | As ferramentas do Grafana estão ligadas                                                                                          |
| Valores    | Números de painéis e métricas, nomes de métricas e rótulos, linhas de log, regras de alerta e o estado delas, traces                   | Um administrador ligou a ferramenta e, para um provider de nuvem, também permitiu as ferramentas de dados com providers de nuvem |

- **O que conta como nuvem.** Só conta como local um modelo que o servidor Ollama diz que ele mesmo executa. Os modelos de nuvem do Ollama, um servidor Ollama que não diz, e todos os outros tipos de provider contam como nuvem, também quando um administrador apontou um deles para um servidor seu. Um servidor Ollama fora da sua rede também conta como local: o plugin não tem como saber de quem ele é.
- **Os resultados são enviados como estão.** O plugin não procura dados pessoais nem segredos neles. Um título, uma consulta ou uma linha de log pode conter um nome, um endereço de e-mail ou um nome de host. A pasta que o plugin cria para os dashboards de um usuário tem o nome desse usuário no título.
- O login, o e-mail, o ID e a sessão do usuário não são enviados. O provider vê o nome deste plugin como o programa que o chama.

Por quanto tempo o provider guarda os dados, onde os processa e se treina modelos com eles é um assunto entre você e o provider. Leia os termos dele antes de permitir valores.

## O que é guardado

| O quê                                                                     | Onde                                                             | Quem pode ler                                          |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------ |
| Configurações: providers sem as chaves, ferramentas, limites, instruções  | As configurações do plugin na organização, no Grafana            | Todos os que podem entrar nessa organização            |
| Chaves de API dos providers globais, e a chave que cifra o que é guardado | A parte cifrada das configurações do plugin (`secureJsonData`)   | Ninguém pelo Grafana; o backend do plugin as usa       |
| Conversas salvas, cifradas, com os títulos                                | O armazenamento do próprio usuário, no banco de dados do Grafana | O usuário delas                                        |
| Providers pessoais: a chave de API cifrada, junto com o endereço          | O armazenamento do próprio usuário, no banco de dados do Grafana | O usuário deles, que não consegue ler a chave de volta |
| O nome, o tipo, o endereço e o modelo padrão deles, como texto comum      | O mesmo lugar                                                    | O usuário deles e o administrador do servidor Grafana  |
| O último provider e o último modelo escolhidos                            | O navegador (`localStorage`)                                     | Quem usa esse navegador                                |
| Dashboards criados ou alterados com o assistente                          | O Grafana, como qualquer outro dashboard                         | Quem tem permissão no Grafana                          |
| O log de auditoria                                                        | O log do servidor Grafana                                        | Quem pode ler esse log                                 |

**As conversas** são temporárias. Elas vivem na página aberta e somem quando ela é fechada ou recarregada, a menos que o usuário ligue **Salvar conversa**. Uma conversa salva inclui os resultados das ferramentas, então pode conter valores e linhas de log. Um administrador pode desligar o salvamento para todos. O que foi salvo antes fica, e o usuário ainda pode excluir.

**O log de auditoria** tem uma linha para cada pedido a um provider de IA (uma pergunta que usa ferramentas faz alguns) e para cada teste, mudança ou lista de modelos de um provider: a ação, se foi permitida, o ID da organização, o **login**, o provider, o modelo, os nomes das ferramentas, o tempo que levou e o número de tokens. Ele não tem perguntas, respostas, resultados nem chaves. Quando um provider não pode ser alcançado, o endereço dele só é escrito enquanto o Grafana registra no nível debug. Por quanto tempo o log é guardado é uma configuração do seu servidor.

## Como excluir

- Exclua uma conversa em **Histórico**, ou desligue **Salvar conversa** nela. Exclua um provider pessoal em **My providers**, e revogue a chave de API dele no serviço de IA.
- **Excluir não é apagar na hora.** O Grafana mantém versões antigas do que está no banco de dados dele, ainda cifradas, e as descarta depois. [Quanto tempo isso leva](SECURITY.pt-BR.md#o-que-ter-em-mente) depende da versão do Grafana.
- Remover o plugin, ou um usuário, não exclui nada do que as pessoas guardaram. O administrador do servidor Grafana consegue: veja [Dados de um usuário](docs/03-security.pt-BR.md#dados-de-um-usuário).
- Um administrador que substitui a chave de armazenamento torna ilegível tudo o que foi guardado antes, para todos os usuários da organização.

## Quem administra o servidor consegue ler

A cifra protege o que está guardado de quem vê o armazenamento, mas não a chave. A chave está nas configurações cifradas do Grafana. Quem administra o servidor Grafana, com o banco de dados e a configuração dele, consegue as duas coisas. Se outra pessoa administra o Grafana que você usa, ela tecnicamente consegue ler as conversas que você salva e as chaves de API que você digita.

## Se você administra o Grafana para outras pessoas

Você decide quais providers elas podem usar, quais dados podem ir para eles e quem pode salvar conversas. Informar os seus usuários, e ter uma base legal para dados pessoais (pela LGPD ou pelo GDPR, por exemplo), é a sua parte. Os autores do plugin não tratam nenhum dado por você.

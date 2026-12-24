# Data and privacy

🌍 Português: [PRIVACY.pt-BR.md](./PRIVACY.pt-BR.md)

Ark AI Assistant is software that you run in your own Grafana. Its authors receive nothing from it: no telemetry, no usage statistics, no account. It sends data to one place only, the AI provider that is selected in the chat.

## What is sent to the AI provider

The Grafana server calls the provider, not the browser. The provider sees the address of that server and the API key, never the address or the Grafana session of the user.

Every question sends:

- the plugin's instructions for the model, and the current time;
- what an administrator wrote under **Instructions for the assistant**;
- the conversation so far: questions, answers, tool calls and their results;
- on a dashboard, its UID and the ID of the selected panel.

What the results contain depends on the tools that are turned on:

| Results  | Examples                                                                                                                            | Sent when                                                                                                   |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Metadata | Titles, descriptions, tags and folder names of dashboards; titles and queries of panels; variables; names and types of data sources | Grafana tools are on                                                                                        |
| Values   | Numbers of panels and metrics, metric and label names, log lines, alert rules and their state, traces                               | An administrator turned on the tool and, for a cloud provider, also allowed data tools with cloud providers |

- **What counts as cloud.** Only a model that an Ollama server says it runs itself counts as local. The cloud models of Ollama, an Ollama server that does not say, and every other kind of provider count as cloud, also when an administrator pointed it at a server of your own. An Ollama server outside your network counts as local too: the plugin cannot know whose it is.
- **Results are sent as they are.** The plugin does not look for personal data or secrets in them. A title, a query or a log line can contain a name, an e-mail address or a host name. The folder that the plugin creates for the dashboards of a user has the name of that user in its title.
- The login, e-mail address, user ID and session of the user are not sent. The provider sees the name of this plugin as the program that calls it.

How long the provider keeps the data, where it processes it and whether it trains models with it is between you and the provider. Read its terms before you allow values.

## What is stored

| What                                                                 | Where                                                        | Who can read it                                             |
| -------------------------------------------------------------------- | ------------------------------------------------------------ | ----------------------------------------------------------- |
| Settings: providers without their keys, tools, limits, instructions  | The plugin settings of the organization, in Grafana          | Everybody who can sign in to that organization              |
| API keys of global providers, and the key that encrypts stored data  | The encrypted part of the plugin settings (`secureJsonData`) | Nobody through Grafana; the backend of the plugin uses them |
| Saved conversations, encrypted, titles too                           | The user's own storage in Grafana's database                 | Their user                                                  |
| Personal providers: the API key encrypted, together with the address | The user's own storage in Grafana's database                 | Their user, who cannot read the key back                    |
| Their name, kind, address and default model, as plain text           | The same place                                               | Their user and the administrator of the Grafana server      |
| The provider and model chosen last                                   | The browser (`localStorage`)                                 | Whoever uses that browser                                   |
| Dashboards created or changed with the assistant                     | Grafana, like any other dashboard                            | Whoever has permission in Grafana                           |
| The audit log                                                        | The log of the Grafana server                                | Whoever can read that log                                   |

**Conversations** are temporary. They live in the open page and are gone when it is closed or reloaded, unless the user turns on **Save conversation**. A saved conversation includes the results of the tools, so it can contain values and log lines. An administrator can turn saving off for everyone. What was saved before stays, and its user can still delete it.

**The audit log** has a line for each request to an AI provider (a question that uses tools makes a few) and for each test, change or model list of a provider: the action, whether it was allowed, the organization ID, the **login**, the provider, the model, the names of the tools, the time it took and the number of tokens. It has no questions, answers, results or keys. When a provider cannot be reached, its address is written only while Grafana logs at debug level. How long the log is kept is a setting of your server.

## How to delete it

- Delete a conversation in **History**, or turn **Save conversation** off in it. Delete a personal provider under **My providers**, and revoke its API key at the AI service.
- **Deleting is not erasing at once.** Grafana keeps older versions of what is stored in its database, still encrypted, and drops them later. [How long that takes](SECURITY.md#what-to-keep-in-mind) depends on the version of Grafana.
- Removing the plugin, or a user, deletes nothing of what people stored. The administrator of the Grafana server can: see [Data of one user](docs/03-security.md#data-of-one-user).
- An administrator who replaces the storage key makes everything that was stored before unreadable, for every user of the organization.

## Who runs the server can read it

Encryption protects what is stored from people who see the storage but not the key. The key is in Grafana's encrypted settings. Whoever runs the Grafana server, with its database and its configuration, can get both. If somebody else runs the Grafana you use, that person can technically read the conversations you save and the API keys you enter.

## If you run Grafana for other people

You decide which providers they can use, which data may go to them and who may save conversations. Telling your users, and having a legal basis for personal data (under the LGPD or the GDPR, for example), is your part. The authors of the plugin process no data for you.

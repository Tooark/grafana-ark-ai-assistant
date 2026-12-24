# Ark AI Assistant

🌍 Português: [README.pt-BR.md](./README.pt-BR.md)

An AI chat app plugin for self-hosted Grafana. Ask about your dashboards, metrics, logs and alerts with the AI provider **you** choose: Anthropic Claude, OpenAI, Google Gemini, OpenRouter, your own Ollama server, or another service that speaks the OpenAI Chat Completions format. Grafana Cloud is not required, and there is no extra service to run: the Go backend ships inside the plugin.

> **Preview (0.x), not signed yet.** Plugin ID `tooark-arkaiassistant-app`. Settings and stored data can still change between versions; the [changelog](CHANGELOG.md) says when you have to do something. Why it works the way it does is in the [design notes](docs/README.md).

## How it keeps your permissions

- **Grafana tools run in your browser with your own session.** When the model asks to list dashboards or run a query, the browser calls the Grafana API as you, so Grafana applies your folder, dashboard, data source and alert permissions. There is no service account and no privileged fallback. Grafana does not forward user credentials to app plugin backends, so this is the only way to keep each user's permissions ([proof of concept](docs/09-authorization-poc.md)).
- **The backend holds the secrets and the policy.** Only it can read an API key. It builds the system prompt, decides which tools a model may see, validates every tool call the model makes, and applies per-user rate and concurrency limits. Identity always comes from Grafana, never from the request body.
- **Nothing changes without your click.** No tool writes to Grafana. Three tools, all off by default, only prepare a preview with the charts drawn from your data: `create_dashboard` (a new dashboard), `add_to_dashboard` (new panels at the end of an existing one) and `edit_panel` (a change to one panel). A dashboard is created, changed or deleted only when you press the button, with your own permissions. To read values from any data source (SQL, InfluxDB, Zabbix and so on), the assistant runs the query saved in a dashboard panel; it cannot write its own, except PromQL and LogQL.
- **Data sharing is opt-in.** Metric, log and alert tools are only offered with models that run on your own Ollama server, unless an admin allows them with cloud providers. The cloud models of Ollama count as cloud. Results read earlier in a conversation with a local model are withheld when it continues with a cloud provider.

## Features

|                  |                                                                                                                                                                |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Providers        | Anthropic, OpenAI, Gemini, OpenRouter, Ollama, and servers compatible with the API of OpenAI: see [AI providers](#ai-providers)                                |
| Global providers | Configured by an Org Admin, with a minimum role and an optional model allowlist; keys stored in Grafana's encrypted `secureJsonData`                           |
| My providers     | Users can add API keys of their own, if an administrator allows it: encrypted, in Grafana's own database, where other users cannot use them                    |
| Where            | A chat page, and a window on every dashboard that knows the dashboard, panel, time range and variables on screen                                               |
| Tools            | Search dashboards and panels, read panel values from any data source, discover and query Prometheus and Loki, list alert rules                                 |
| Root cause       | `investigate` follows an alert to the logs of its service, the traces in them and the service that failed, where your data sources are linked                  |
| New dashboards   | Built from copies of panels you can read, or from PromQL and LogQL; saved in your own private folder after you confirm the preview                             |
| Changes          | New panels at the end of an existing dashboard, or a change to one panel, shown before and after; saved with your permissions after you press **Apply change** |
| History          | Conversations are temporary. The user can save one, with the dashboards created in it: encrypted, in Grafana's own database, where other users cannot open it  |
| Instructions     | An administrator can describe the environment: names, normal values, steps to investigate                                                                      |
| Answer checks    | Values in an answer are compared with what the tools returned, and calculations are redone; the ones that cannot be confirmed are marked                       |
| Languages        | English, Português (Brasil), Español (España); other Grafana languages fall back to English                                                                    |
| Safety           | Per-user rate and concurrency limits, tool round limit, timeouts, result truncation, Ollama host allowlist, no redirects, audit log without prompts or secrets |

## AI providers

You bring your own account or your own server. The project sells no access to models, has no agreement with any provider and earns nothing when you use one.

| Provider                                                                                                         | You need                                                                                                                                     | Tested with the real service          |
| ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| Ollama                                                                                                           | The address of your server                                                                                                                   | Yes, with `qwen2.5:7b`                |
| Anthropic                                                                                                        | An API key                                                                                                                                   | Yes                                   |
| OpenAI                                                                                                           | An API key                                                                                                                                   | Not yet, only with a simulated server |
| Google Gemini                                                                                                    | An API key                                                                                                                                   | Not yet, only with a simulated server |
| OpenRouter                                                                                                       | An API key                                                                                                                                   | Not yet, only with a simulated server |
| A server compatible with the Chat Completions API of OpenAI, such as a gateway or a self-hosted inference server | An administrator adds a provider of the kind **OpenAI** and fills in its **Base URL**, for example `https://gateway.example.com/v1`, and key | No. It may work: tell us              |

- The model must support tool calling.
- An API key is not the same as a chat subscription (Claude Pro or Max, ChatGPT Plus and so on). Those do not work here.
- For a compatible server: only administrators can set the address. The plugin adds `/chat/completions` and `/models` to it. The key field cannot stay empty; if your server needs no key, type any text. The plugin sends the limit of an answer as `max_completion_tokens`, which old servers may not know. For the data policy such a server counts as a cloud provider, also when it is in your own network.

If you use one of the untested ones, please tell us how it went in [Discussions](https://github.com/Tooark/grafana-ark-ai-assistant/discussions).

## Requirements

- Self-hosted Grafana OSS or Enterprise **13.2 or later**.
- A Grafana server on Linux (amd64, arm64, arm), macOS (amd64, arm64) or Windows (amd64). The automatic tests run on Linux amd64.
- Outbound HTTPS from the Grafana server to the providers you use, or network access to your Ollama server.

## Getting started

To look at it first, with demo data and without an AI account, see [Try it](CONTRIBUTING.md#try-it).

The plugin is not in the Grafana catalog yet. Until then, [install it from GitHub](docs/install.md).

1. As an administrator of the organization, open **Administration → Plugins and data → Plugins → Ark AI Assistant → Configuration**.
2. Add a global provider and its API key, or the address of your Ollama server. Then **Save configuration** and **Test**.
3. Choose the Grafana tools. New installations start with the ones that read titles and queries only. Enable **Read the values of dashboard panels** so the assistant can answer questions such as "how much memory is in use?", and **Investigate alerts and errors** for "why" questions. **Prepare new dashboards**, **Prepare new panels for existing dashboards** and **Prepare changes to panels of existing dashboards** let the assistant propose dashboards and changes.
4. Decide whether users may add providers of their own, with the Ollama hosts these may use, and whether they may save conversations (allowed at first; each one is temporary until its user saves it). Under **Limits**, choose how many conversations each user can save (100 at first, at most 1000). Both are kept in Grafana's own database, encrypted with a key that is created when you save.
5. Users open **More apps → Ark AI Assistant → Chat**, or the assistant button in the sidebar of any dashboard. In the menu of a panel it is under **Extensions → Ask AI about this panel**.

> **Grafana in a container (Docker, Kubernetes, LXC):** `localhost` is the container itself. Use the address of your Ollama server as the container sees it, for example `http://192.168.1.50:11434`, and do not expose Ollama to the Internet.

## Using it

### Follow an alert to its cause

`investigate` uses the links that Grafana already knows, so it goes as far as they go:

| Step               | Needs                                                                           |
| ------------------ | ------------------------------------------------------------------------------- |
| Alert → logs       | Labels on the alert rule, such as `service` or `app`, that also exist in Loki   |
| Logs → trace       | **Derived fields** in the Loki data source, pointing to the tracing data source |
| Trace → other logs | **Trace to logs** in the tracing data source (Tempo)                            |

What the user cannot read, or what is not linked, is left out and mentioned in the answer.

### Dashboards created by the assistant

- The card in the chat draws every panel with the data it would show, before anything is created. The queries run in your browser with your permissions, and their results are not sent to the model. A panel that Grafana cannot draw inside the chat (the logs panel in the assistant window) is shown as rows. **Hide charts** stops the queries.
- Each user has a folder of their own, "Ark AI Assistant - <user name>", created with their first dashboard. Before saving, the plugin removes every permission from it except the user's own, and it saves nothing if the folder cannot be made private. Organization administrators can still open it: Grafana does not let a folder be closed to them.
- The user needs Grafana's permission to create folders (Editor, by default). **Minimum role**, next to the tool in the configuration, chooses who gets the tool from the assistant (Editor, by default). It only narrows: it gives nobody a permission that Grafana does not.
- To share a dashboard, move it to another folder in Grafana. Access given to the private folder itself is removed again the next time the user creates a dashboard.
- Dashboards created before each user had a folder stay in the shared folder "Ark AI Assistant".
- A panel copied from another dashboard keeps its query. People who can open the new dashboard, once you move or share it, can see it, even if they cannot open the original.
- Deleting a conversation asks whether its dashboards go too. A dashboard that was moved to another folder is left alone.

### Changes to existing dashboards

- Two tools, each turned on by the administrator and each with its own **Minimum role** (Editor by default): **Prepare new panels for existing dashboards** and **Prepare changes to panels of existing dashboards**. The assistant gets them only when the conversation asks for a change.
- A new panel is a copy of a panel you can read, or a PromQL or LogQL query. It goes to the end of the dashboard, and the variables that a copied panel needs come along.
- In a panel, the assistant can change the title, the description, the kind of chart, the unit, the thresholds and, when the panel has a single Prometheus or Loki query, that query. The query of any other data source cannot be changed. It cannot delete, move or resize panels.
- The card shows every field before and after, and draws both charts. **Apply change** saves with your permissions, in the same folder. The change is for everyone who uses the dashboard. One change is prepared per answer.
- There is no undo button. Each change is a version in the version history of the dashboard, with a message that names the assistant, and the version before can be restored there.
- If somebody saved the dashboard after the preview was prepared, nothing is saved and the change has to be prepared again.
- Dashboards provisioned from files, from a repository or by a plugin are refused, and so are library panels.
- A change is saved the way the editor of Grafana saves (dashboard API v2), so tabs, rows and automatic layouts are kept. The first save of a dashboard that an older Grafana saved last also writes Grafana's default values to it, as saving it in the editor would.

### Get good answers

- **Model.** It must support tool calling. `qwen2.5:7b` is the smallest model tested; larger local models and cloud models follow multi-step questions better.
- **Ollama context.** The plugin asks Ollama for 8192 tokens, because its usual default of 4096 is too small for one large dashboard. Raise **Ollama context (tokens)** under Limits if you have GPU memory to spare.
- **Dashboards.** The assistant finds data by dashboard title, panel title and description. Clear names ("Disk usage by host") work much better than "Panel Title". Set units on panels, so values are reported correctly.
- **Slow answers.** A question usually takes two or three model calls. If a local model times out, raise **Timeout (seconds)** under Limits.

### Keyboard, screen readers and small screens

- Everything works with the keyboard. The assistant window takes the focus when it opens, closes with Escape and gives the focus back to what opened it.
- New answers are announced by screen readers, and chart previews are described as pictures with the title of the panel.
- The chat page, the assistant window and the configuration fit a 360 px wide screen, and the window stays usable on a short one.
- Checked with axe-core (WCAG 2.1 A and AA rules) in the light and dark themes and in the three languages.

## Data and privacy

The plugin has no telemetry and sends nothing to its authors. It sends data to one place only: the AI provider selected in the chat. That is your question, the conversation, and what the tools read in Grafana: titles, folder names and queries always, values only if an administrator allows it. [PRIVACY.md](PRIVACY.md) lists what is sent, what is stored, where, and who can read it.

## Help, contributing and security

- Questions and ideas: [Discussions](https://github.com/Tooark/grafana-ark-ai-assistant/discussions). Bugs: [issues](https://github.com/Tooark/grafana-ark-ai-assistant/issues/new/choose). What to expect: [SUPPORT.md](SUPPORT.md).
- How to report a vulnerability, and what the plugin guarantees: [SECURITY.md](SECURITY.md). Never open a public issue for a vulnerability.
- How to build it, how to contribute, and the rules a change must keep: [CONTRIBUTING.md](CONTRIBUTING.md). Everyone who takes part follows the [Code of Conduct](CODE_OF_CONDUCT.md).
- Who maintains the project and how decisions are made: [MAINTAINERS.md](MAINTAINERS.md).
- What changed in each version: [CHANGELOG.md](CHANGELOG.md).

## License and trademarks

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE). The licenses of the software inside the release package are in its file `THIRD_PARTY_NOTICES.txt`.

The Grafana Labs Marks are trademarks of Grafana Labs, and are used with Grafana Labs' permission. We are not affiliated with, endorsed or sponsored by Grafana Labs or its affiliates.

Anthropic, Claude, OpenAI, Google, Gemini, OpenRouter, Ollama and the other product names belong to their owners. They are used here only to say what the plugin works with. The project is not affiliated with, endorsed or sponsored by any of them.

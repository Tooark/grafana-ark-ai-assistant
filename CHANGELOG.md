# Changelog

🌍 Português: [CHANGELOG.pt-BR.md](./CHANGELOG.pt-BR.md)

All notable changes to this project are recorded here. The format is based on [Keep a Changelog](https://keepachangelog.com/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

The first version, 0.1.0, has not been released yet. Everything below is in the preview builds.

### Added

- Chat page with provider and model selection, Markdown answers (sanitized) and visible tool calls.
- Providers: Anthropic, OpenAI, Google Gemini, OpenRouter, Ollama.
- Global providers configured by Org Admins (minimum role, model allowlist, keys in `secureJsonData`).
- Personal providers: when an administrator allows it, users add providers with API keys of their own under **My providers**. A key is encrypted in the backend with AES-256-GCM before it is stored in Grafana's own database, other users cannot use it, and it is never shown again. An Ollama address must be in the list of the administrator. Those of earlier preview builds have to be added again.
- Assistant window on every dashboard, opened from the dashboard sidebar or from a panel menu. It knows the dashboard, panel, time range and variables on screen, and stays open while you move around.
- `investigate` finds the cause of an alert or error: alert rule, logs of its service, the traces they link to, and the logs of the service that failed. It uses the links configured in the Loki and Tempo data sources, and says what it could not read.
- `create_dashboard` prepares a dashboard from copies of panels the user can read, or from PromQL and LogQL. It is off by default, the model only gets it when the user asks for a dashboard, and only the user's click on the preview creates it, in the folder "Ark AI Assistant".
- The card of a prepared dashboard draws its panels with real data before the user creates it. The queries run in the browser with the user's permissions, and their results are not sent to the model.
- Conversations are temporary. **Save conversation** keeps one, encrypted with AES-256-GCM in Grafana's own database, where other users cannot open it. All it needs is a key, which is created when an administrator saves the configuration, and it works with several replicas of Grafana. An administrator chooses how many each user can save: 100 at first, at most 1000. It keeps the dashboards created in the conversation; deleting it, or going back to temporary, asks whether they go too. What earlier preview builds kept in files, conversations and personal providers, is not imported. The folder, `plugin-data/tooark-arkaiassistant-app` in the data folder of Grafana unless another one was configured, is no longer used: delete it, because the storage key still opens what is in it.
- Instructions for the assistant: an administrator can describe the environment.
- Read-only Grafana tools executed in the browser with the user's own session: `list_dashboards`, `get_dashboard`, `get_panel_data`, `list_datasources`, `list_metrics`, `query_prometheus`, `query_loki`, `list_alert_rules`.
- `get_panel_data` reads what a panel shows, for any data source, by running the query saved in the dashboard with the user's permissions. It supports variables, library panels, mixed data sources and transformations.
- The assistant reads the whole answer of Loki and Tempo, which send a long time range in parts. Before, `get_panel_data` used only the newest day of a Loki panel that shows several days. When a panel has more log lines than fit, the assistant gets the newest ones and is told how many were left out.
- Variables that depend on other variables (job, then host, then instance) are resolved in order also outside the dashboard. Before, on the chat page, a dashboard saved without variable values had empty panels: `get_panel_data` found no data, and the charts of a prepared change showed "No data".
- Dashboard search covers panel titles, ignores accents when ranking panels, and widens by itself when nothing matches.
- Answers are checked: a measured value that no tool returned, and that is not correct arithmetic on returned values, makes the model try again, and is marked in the chat if it remains. Invented dashboard links, answers that point to a panel without reading it, and claims that a dashboard was created or changed also get a retry.
- Numbered lists in answers keep their numbers when a paragraph or a block of code stands between two steps.
- Tool calls with small format mistakes (`1h` for `now-1h`), or written as text by smaller models, are repaired and then validated like any other.
- Ollama requests set a context window (8192 tokens by default, configurable) and old tool results are dropped before the question would be.
- Provider forms list the provider's models as soon as a URL or API key is entered: the default model is a searchable list and the allowed models a multi-select. A stored key is only reused while the provider kind and URL are unchanged.
- `get_dashboard` describes TestData panels (scenario, alias, labels and inline CSV), which have no query text.
- User interface in English, Brazilian Portuguese and Spanish (Spain); other languages fall back to English.
- Accessibility: the assistant window is a labelled dialog that takes and returns the keyboard focus and closes with Escape; answers are announced; previews, tool states and messages have text for screen readers; no axe-core violation (WCAG 2.1 A and AA) in both themes.
- Small screens: the chat, the assistant window and the configuration fit a 360 px wide screen; wide tables in answers scroll in their own box.
- Lists in answers are indented, so bullets and numbers stay inside the answer, and have space below them.
- Quoted text in answers has the same letter as the rest of the answer. Before, it was larger and thinner.
- Errors of the backend and of a prepared dashboard are shown in the language of the user.
- New dashboards go to a folder of the user, "Ark AI Assistant - <user name>", that only the user and administrators can open. The folder is closed before the dashboard is saved, and nothing is saved if it cannot be closed.
- **Minimum role** for `create_dashboard` in the configuration (Editor by default), enforced in the backend.
- `add_to_dashboard` prepares new panels at the end of an existing dashboard, and `edit_panel` prepares a change to one panel: title, description, kind of chart, unit, thresholds and, for a panel with a single Prometheus or Loki query, the query. Both are off by default, each has its own **Minimum role**, the model only gets them when the user asks for a change, and only the user's click on **Apply change** saves it, with the user's permissions and in the same folder.
- The card of a prepared change shows each field before and after and draws both charts. A change is refused if the dashboard was saved by somebody else after the preview, if it is managed outside Grafana, or if the panel is a library panel. Each change is a version in the version history of the dashboard, which is the way to undo it.
- Changes are saved through Grafana's dashboard API v2, as its own editor does, so tabs, rows, automatic layouts and conditional display are kept.
- Provider IDs are `provider-<number>`, for global and personal providers, and the number of a removed provider is not used again. Adding a provider after removing one could repeat an ID before. IDs that already exist stay as they are.
- The model is told the name of the create button as the user sees it, and that the preview with that button is back after the user deletes the dashboard.
- Results of data tools read earlier in a conversation are withheld from cloud providers unless the administrator allows data to go to them.
- Only a model that an Ollama server says it runs itself gets metric, log and alert data without that permission. An Ollama server also forwards some models to the cloud service of Ollama, and those count as cloud.
- The forms warn when a provider address starts with `http://`, because the questions, the answers and the API key then travel without encryption.
- Addresses outside Grafana in an answer are shown as text, not as links.
- A provider that cannot be reached no longer shows its address to the user, and the Grafana log has it only at debug level.
- The Grafana log no longer repeats what a provider wrote in an error, only the kind of provider, the HTTP status and what failed. The user who asked still reads the whole text.
- The answer check and the recovery of tool calls written as text have a bounded cost, whatever the model writes.
- Backend binaries are built with `-trimpath`.
- Requests to AI providers go through the HTTP client of Grafana's plugin SDK. Each one is a span when tracing is on in Grafana, and none carries anything from the user's request: no cookie, token, trace identifier or Grafana version.
- The package lists the third-party software inside it, with the licenses, in `THIRD_PARTY_NOTICES.txt`.
- Documentation in English with a Portuguese version of each file (`<name>.pt-BR.md`), for the project files and for the design notes in `docs/`.
- [Data and privacy](PRIVACY.md): what is sent to an AI provider, what is stored, where, who can read it and how to delete it. The README says which providers were tested with the real service, and there are pages about [getting help](SUPPORT.md) and [who maintains the project](MAINTAINERS.md).
- Backend policy: tool allowlist, strict argument validation, tool round limit, per-user rate and concurrency limits, timeouts, Ollama host allowlist, no redirects, audit log without prompts or secrets.

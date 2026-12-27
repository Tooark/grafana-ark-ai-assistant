# Changelog

🌍 Português: [CHANGELOG.pt-BR.md](https://github.com/Tooark/grafana-ark-ai-assistant/blob/main/CHANGELOG.pt-BR.md)

All notable changes to this project are recorded here. The format is based on [Keep a Changelog](https://keepachangelog.com/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.0] - 2026-12-30

The first release. It needs Grafana 13.2 or later.

### Added

- **Chat inside Grafana**, on a page of its own and in a window on every dashboard. The window knows the dashboard, the panel, the time range and the variables on screen.
- **Your own AI provider**: Anthropic, OpenAI, Google Gemini, OpenRouter, Ollama, or a server compatible with the Chat Completions API of OpenAI. Administrators set up providers for everybody, with a minimum role and a list of allowed models. If they allow it, users add providers with keys of their own. [Which ones were tested](https://github.com/Tooark/grafana-ark-ai-assistant#ai-providers).
- **Tools that read Grafana with the session of the user**: dashboards, the values of any panel, Prometheus and Loki queries, alert rules. The assistant sees what the user may see, and nothing else.
- **Investigation of an alert or error**, from the alert rule to the logs, the traces and the service that failed.
- **New dashboards and changes to existing ones**, off by default. The assistant prepares a preview, with charts drawn from the data of the user. Only the click of the user saves it, in a folder that is private to that user or as a new version of the dashboard.
- **Checked answers**: a measured value that did not come from a Grafana query is marked.
- **Control over the data**: values of metrics, logs and alerts go to a cloud provider only if an administrator allows it. Only a model that an Ollama server runs itself counts as local. [What is sent and what is stored](https://github.com/Tooark/grafana-ark-ai-assistant/blob/main/PRIVACY.md).
- **Conversations are temporary**. **Save conversation** keeps one, encrypted, in the user's own storage in Grafana. It works with several replicas of Grafana and needs no extra service.
- **Limits** for each user: requests per minute and at the same time, tool rounds, tokens, time and saved conversations (100 at first, at most 1000).
- **An audit line** in the Grafana log for each question: login, provider, model and tools, without the question or the answer.
- Interface in English, Brazilian Portuguese and Spanish, usable with the keyboard, with screen readers and on small screens.

### If you used a preview build

- Personal providers and saved conversations were kept in files, and are not imported. Add the providers again.
- Delete the folder `plugin-data/tooark-arkaiassistant-app` in the data folder of Grafana, unless you had configured another one: the storage key still opens what is in it.

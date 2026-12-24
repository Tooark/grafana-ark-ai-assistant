# Ark AI Assistant

An AI chat app plugin for self-hosted Grafana. Ask about your dashboards, metrics, logs and alerts with the AI provider you choose: Anthropic Claude, OpenAI, Google Gemini, OpenRouter, your own Ollama server, or another service that speaks the OpenAI Chat Completions format. You bring your own account or server. Grafana Cloud is not required, and there is no extra service to run: the backend ships inside the plugin.

> **Preview (0.x).** Settings and stored data can still change between versions; the [changelog](https://github.com/Tooark/grafana-ark-ai-assistant/blob/main/CHANGELOG.md) says when you have to do something. Tested with the real service: Ollama and Anthropic. The others were tested only with a simulated server so far: [what was tested](https://github.com/Tooark/grafana-ark-ai-assistant#ai-providers).

## Your permissions stay yours

Grafana tools run **in your browser with your own Grafana session**, so Grafana applies your folder, dashboard and data source permissions on every call. The assistant can never see more than you can, and it changes nothing without your click.

## Features

- **Global providers** set up by an administrator, with a minimum role and an optional model allowlist. Users never see the API keys.
- **Personal providers** (optional): users add API keys of their own. A key is encrypted before it is stored in Grafana's own database, and other users cannot use it.
- **Grafana tools**: find dashboards and panels and describe them. If the administrator enables it, also read panel values from any data source, query Prometheus and Loki, and list alert rules.
- **On every dashboard**: a window that knows the dashboard, panel, time range and variables on your screen.
- **Root cause** (optional): follows an alert to its logs, its traces and the service that failed.
- **New dashboards** (optional): the assistant prepares a preview with the charts drawn from your data, and you decide whether to create it.
- **Changes to dashboards** (optional): the assistant prepares new panels for an existing dashboard, or a change to one panel, and shows it before and after. You decide whether to apply it, and each change is a version in the history of the dashboard.
- **History**: conversations are temporary. Turn on **Save conversation** to keep one: it is encrypted and kept in Grafana's own database, where other users cannot open it.
- **Checked answers**: values that did not come from a Grafana query are marked.
- **Data sharing control**: metric, log and alert data is only sent to cloud providers, the cloud models of Ollama included, when the administrator allows it.
- **Languages**: English, Brazilian Portuguese and Spanish, following the user's Grafana language.
- **Limits**: per-user requests per minute, concurrency, tool rounds, output tokens, timeouts and number of saved conversations.

## Getting started

1. Open **Administration → Plugins and data → Plugins → Ark AI Assistant → Configuration**.
2. Add a provider (for example Anthropic with your API key, or Ollama with `http://<ollama-host>:11434`). Once the key or URL is entered, pick the default model and, optionally, the allowed models from the provider's list. Then **Save configuration** and **Test**.
3. Under **Grafana tools**, enable **Read the values of dashboard panels**, so the assistant can answer questions about current values.
4. Optional: enable **Investigate alerts and errors**, **Prepare new dashboards**, **Prepare new panels for existing dashboards** and **Prepare changes to panels of existing dashboards**, or allow personal providers. If users should not save conversations, turn that off.
5. Open **More apps → Ark AI Assistant → Chat**, or the assistant button in the sidebar of a dashboard, and ask a question about your data, such as "Is any disk almost full?".

## Requirements

- Self-hosted Grafana OSS or Enterprise, 13.2 or later.
- A Grafana server on Linux (amd64, arm64, arm), macOS (amd64, arm64) or Windows (amd64).
- Outbound HTTPS to the cloud providers you use, or network access to your Ollama server. Ollama is not bundled.
- A model that supports tool calling. For a cloud provider, an API key: a chat subscription does not work here.

## Data and privacy

The plugin has no telemetry and sends nothing to its authors. It sends data only to the AI provider selected in the chat: the question, the conversation and what the tools read in Grafana. Titles, folder names and queries are always part of it. Values of metrics, logs and alerts are sent only when an administrator turns those tools on and, for cloud providers, allows it. The terms of the provider apply.

The plugin writes an audit line in the log of the Grafana server for each request to an AI provider, and a question that uses tools makes a few: the login, the provider, the model and the names of the tools, without the question or the answer. [What is sent and what is stored](https://github.com/Tooark/grafana-ark-ai-assistant/blob/main/PRIVACY.md).

## Help

[Documentation](https://github.com/Tooark/grafana-ark-ai-assistant#readme) · [Questions](https://github.com/Tooark/grafana-ark-ai-assistant/discussions) · [Bugs](https://github.com/Tooark/grafana-ark-ai-assistant/issues) · [Security](https://github.com/Tooark/grafana-ark-ai-assistant/blob/main/SECURITY.md) · [Source code](https://github.com/Tooark/grafana-ark-ai-assistant)

## Trademarks

The Grafana Labs Marks are trademarks of Grafana Labs, and are used with Grafana Labs' permission. We are not affiliated with, endorsed or sponsored by Grafana Labs or its affiliates.

Anthropic, Claude, OpenAI, Google, Gemini, OpenRouter and Ollama belong to their owners and are named only to say what the plugin works with. The project is not affiliated with, endorsed or sponsored by any of them.

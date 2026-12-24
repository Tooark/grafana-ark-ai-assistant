# Security policy

🌍 Português: [SECURITY.pt-BR.md](./SECURITY.pt-BR.md)

Ark AI Assistant holds the API keys of AI providers and sends what its tools read in Grafana to the provider a user selects. A weakness in it can expose keys, or show a user data that Grafana would not show them. We take reports seriously and we are grateful for them.

## Reporting a vulnerability

**Do not open a public issue, discussion or pull request for a vulnerability.**

- Preferred: [report it privately on GitHub](https://github.com/Tooark/grafana-ark-ai-assistant/security/advisories/new). Only you and the maintainers see the report.
- Without a GitHub account: e-mail **[security@tooark.com](mailto:security@tooark.com)**.

Please include the plugin version or commit, the Grafana version, the AI provider and model when they matter, what happens and its impact, and the steps to reproduce it. **Leave out** real API keys, tokens, internal host names and data from your dashboards, metrics and logs.

## What to expect

| When                    | What                                                               |
| ----------------------- | ------------------------------------------------------------------ |
| Within 3 business days  | We confirm that the report arrived                                 |
| Within 10 business days | First assessment: confirmed or not, severity, affected versions    |
| Within 90 days          | A fix for high and critical severity, sooner when it is exploited  |
| After the fix           | Coordinated disclosure, with credit in the advisory if you want it |

We tell you how the work is going and agree on a disclosure date with you. If a fix cannot be ready in 90 days, we say why and propose a new date. If you hear nothing in time, use the other channel. There is no bug bounty.

## Supported versions

| Version                                          | Security fixes   |
| ------------------------------------------------ | ---------------- |
| The latest 0.x release, on Grafana 13.2 or later | Yes              |
| Older releases, and builds from a branch         | No, update first |

There are no back-ports while the plugin is a preview.

## Scope

In scope:

- The plugin backend and its HTTP routes, the frontend, the tools that run in the browser, the release zip and the release process.
- What we most want to hear about: a user reading through the assistant what Grafana would not show them; anything written to Grafana without the user's click; an API key coming back to the browser, or reaching another user, a log or an error message; a personal provider or a saved conversation reaching another user, a log or an error message; a way to reach an address the configuration does not allow (SSRF); stored cross-site scripting in the chat; a broken guarantee from the list below.

Out of scope:

- Vulnerabilities in Grafana itself, in a data source or in an AI provider. Report them to their owners, and tell us if the plugin makes them worse.
- What an Org Admin can do with the plugin configuration: an Org Admin is trusted with the providers, as with data sources.
- Wrong or misleading answers of a model, unless they break one of the guarantees below.
- Denial of service by traffic volume, and social engineering of the maintainers.
- What the person who runs the Grafana server can do with its database, configuration and disk, and reports that need a server that is already compromised.
- Results of a scanner without a way to use them against the plugin.

## Safe harbor

We will not take or support legal action against researchers who, in good faith: test only installations of their own or ones they are allowed to test; avoid privacy violations, data destruction and service interruption; give us a reasonable time to fix a problem before disclosing it; and do not use a finding beyond what is needed to show it. If in doubt, ask first at [security@tooark.com](mailto:security@tooark.com).

## What the plugin guarantees

- **A user never sees more through the assistant than through Grafana itself.** Tools call the Grafana API from the browser with that user's session. There is no service account.
- **Nothing is modified without the user's click.** No tool writes to Grafana. `create_dashboard`, `add_to_dashboard` and `edit_panel` only prepare a preview; the buttons that create, change or delete a dashboard are outside the model's reach and use the user's own permissions. Only dashboards in the user's own folder of the assistant, or in the folder all users shared in earlier versions, can be deleted from the plugin. The one thing the plugin writes by itself is the encrypted copy of a conversation, and only while its user has "Save conversation" on.
- **The model never writes a query for an arbitrary data source**, also not through a new or changed dashboard: a new panel is an unchanged copy of one the user can read, or PromQL or LogQL, and the query of an existing panel can be replaced only when it is the single query of a Prometheus or Loki panel. This is checked again when the user confirms.
- **A change to an existing dashboard touches one thing.** The model fills a closed list of fields (title, description, kind of chart, unit, thresholds, PromQL or LogQL) and never sends dashboard JSON. At the click the plugin reads the dashboard again, refuses if it is not the version that was previewed, changes that one panel or appends the new ones, and sends the rest back as Grafana returned it, to the same folder.
- `get_panel_data` runs only queries already saved in a dashboard the user can open. A variable value chosen by the model must be one of the variable's options, or plain text without characters that could change a query.
- **No API key can be read back.** Global keys are in Grafana's encrypted `secureJsonData`. A personal key is encrypted in the backend with AES-256-GCM, together with the kind and the address of its provider, before it is stored in Grafana's database. It is decrypted only in the backend, for the user who added it, and only to call that provider at that address. No route of the plugin returns it.
- **Personal providers and saved conversations belong to one user.** Other users cannot list, read, use, change or delete them, administrators of the organization included: Grafana refuses it, and the plugin opens them only for the organization and login that saved them. Conversations are encrypted in the same way as personal keys, titles too. A conversation is stored only after its user turns on "Save conversation". From then on it is saved again after each answer, until the user turns that off, which deletes the copy. An administrator can turn personal providers and saving off for everyone; what was stored before stays, and its user can still delete it. The administrator of the Grafana **server** is a different case, explained below.
- **Metric, log and alert values go to cloud providers only if an administrator allows it.** This includes results that the same conversation read earlier with a local model: they are withheld when it continues with a cloud provider. Only a model that an Ollama server says it runs itself counts as local: its cloud models, and a server that does not say, count as cloud. What the user and the assistant wrote stays in the conversation, values in earlier answers included.
- **The preview of a prepared dashboard or change only reads.** It runs the queries of the draft in the browser, with the user's permissions, and does not send their results to the model.
- **An answer links only to this Grafana.** Any other address is shown as text, so a label cannot hide where it leads.
- The audit log records who used which provider, model and tools, with the login of the user and without prompts, answers or secrets.

Anything that breaks one of these is a vulnerability.

## What to keep in mind

- **Whatever a tool returns is sent to the selected AI provider.** Dashboard titles, folder names, panel titles and queries are metadata and are sent even when data tools are off.
- **Log lines and labels can contain text written by an attacker** who tries to steer the model (prompt injection). Tools only read, run with the user's own permissions, and answers are sanitized, which limits the effect, but an answer can still be misleading.
- **Models make mistakes.** The plugin compares measured values in an answer with the tool results and marks the ones it cannot trace. That check can miss errors. Verify in the dashboard before you act.
- Traffic to a provider address that starts with `http://` is not encrypted, the API key included. The forms warn about it. Use such an address, for example of an Ollama server, only on a trusted network.
- **Whoever runs the Grafana server controls what is in its database.** The server administrator can see how many conversations a user saved, their size and when they were saved, and the name, kind, address and default model of personal providers. This role can delete all of it or put back an older copy, and in the end can also read conversations and API keys, because it can set the storage key and sign in as any user. The same is true for whoever has the database and the `secret_key` of Grafana. A saved conversation includes the data that was read for its answers.
- **Deleting a personal provider does not revoke its API key.** Do that at the AI service.
- **What a user deletes is gone from the plugin at once, and from the database later.** Grafana keeps older versions of what is stored there, still encrypted, and drops one after the same place was written 20 more times. The personal providers of a user share one place, which is seldom written, so a deleted key can stay there for a long time: revoke it. The title of a conversation is in the list of the user's conversations, which every save writes. The messages have a place of their own, which a new conversation may take. If none does, Grafana 13.3 and later removes them 7 days after the deletion, and Grafana 13.2 only with `garbage_collection_enabled = true` in the `[unified_storage]` section of its configuration. Until a version is dropped, a session of the same user can still read it through Grafana's API. If another window still shows the conversation with "Save conversation" on, the next answer there saves it again.
- Personal providers and saved conversations open only with the storage key and for the login they were saved with. After the key is replaced, or the login is renamed, a provider needs its API key typed again, and a conversation can only be deleted. A user who is deleted and created again does not get them back.
- **Removing the plugin or a user deletes nothing of what people stored.** It stays in the database, encrypted, until the administrator of the Grafana server deletes it. Ask people to delete their conversations and personal providers first. [Data of one user](docs/03-security.md#data-of-one-user) describes what to do when that is no longer possible.
- **A new dashboard goes to a folder that only its user can open.** The folder is found by a UID made from the user's ID, and before every save the plugin checks that its only permission is the user's own, with the user's session. If that cannot be done (the folder was created by somebody else, was moved under another folder, or the user may not manage it), nothing is saved. Organization administrators always have access, and a change of permissions takes about 30 seconds to reach other users in Grafana, which is why the folder is closed before the dashboard exists.
- **The minimum role of a tool is decided in the backend**, from the role Grafana reports for the user. It narrows what the assistant offers; it is not a permission. What a user may save is decided by Grafana.
- **An applied change is for everyone who uses the dashboard.** Text written by an attacker in a log line or a label can steer the model into proposing a misleading title or query. The card shows every field before and after, and nothing is saved without the click: read it before applying. The version before stays in the version history of the dashboard.
- **The tools that change dashboards are off by default, and each has its own minimum role.** Whether a user may save a dashboard is decided by Grafana, with the user's session. Dashboards managed outside Grafana (provisioning, a repository, a plugin) and library panels are refused.
- **Grafana does not check the content of a dashboard saved through its API.** What the plugin saves is built by its own code from the closed list above. It was not tested with dashboards kept in a Git repository.
- A panel copied to a new dashboard keeps its query. Whoever the user later shares the dashboard with can read that query, even without access to the original.
- **An Org Admin is trusted with the providers, as with data sources.** Whoever can edit a global provider can point it at another address, which then receives its stored key, and can make the Grafana server call addresses in its own network. Give the role accordingly.
- Users can read the instructions that an administrator writes for the assistant. Do not put secrets in them.
- Back up Grafana's database and its `secret_key`: the conversations, the personal providers and the storage key are all in the database. Treat a copy of it like a copy of the passwords of your data sources.

[PRIVACY.md](PRIVACY.md) describes what the plugin sends to an AI provider and what it stores.

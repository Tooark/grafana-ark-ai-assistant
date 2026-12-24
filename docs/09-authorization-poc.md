# 09. Authorization proof of concept (result)

🌍 Português: [09-authorization-poc.pt-BR.md](./09-authorization-poc.pt-BR.md)

> First run on 2026-12-16 against Grafana OSS **13.2.4**. Last run on 2026-12-23, with the checks of saved conversations and personal providers, against **13.2.0**, **13.3.4**, **13.4.1** and a nightly build. All in Docker, with the plugin `tooark-arkaiassistant-app` v0.1.0 built from this repository, and with the login form of Grafana.

## Question

Can the plugin backend query Grafana data **with the effective permissions of the user who made the request**, without a privileged service account ([03 - Security](03-security.md#rules), rules 3, 4 and 6)?

## What the official documentation says

- _"Grafana doesn't forward cookies to app plugin backends."_ There is no option equivalent to "Allowed cookies" for app plugins.
- To identify the user, the backend receives `PluginContext.User` (login, name, e-mail, role) and the `X-Grafana-Id` header (a signed identity token).
- _"To call the Grafana API from your app backend, use a managed service account."_ It requires the `externalServiceAccounts` feature toggle, only works with one organization, and has the plugin's permissions, not the user's.
- Checking RBAC permissions in the backend (`authlib` + `X-Grafana-Id`) also depends on that service account. Assigning custom roles to users requires Grafana Enterprise.

## What was measured (`scripts/poc-authz.mjs`)

An Admin of the Grafana server, an Admin of the organization who does not administer the server, and a Viewer, all logged in through the form (session cookie, as in the browser). A folder "Ark PoC Restricted" without permission for the Viewer, with a dashboard inside, and another dashboard in General.

| Check                                                                                                            | Result                                                                                                                                   |
| ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Viewer `GET /api/search` lists the public dashboard                                                              | PASS                                                                                                                                     |
| Viewer does **not** see the restricted dashboard in the search                                                   | PASS                                                                                                                                     |
| Viewer `GET /api/dashboards/uid/<restricted>`                                                                    | PASS: HTTP 403, no content                                                                                                               |
| Admin sees and reads both dashboards                                                                             | PASS                                                                                                                                     |
| Backend receives the correct identity (Viewer/Admin) through `PluginContext`                                     | PASS                                                                                                                                     |
| Headers that reach the backend                                                                                   | `Accept`, `Accept-Encoding`, `Accept-Language`, `Content-Type`, `Sec-Fetch-Mode`, `X-Forwarded-For`, `X-Grafana-Id`, `X-Grafana-Referer` |
| The user's cookie or `Authorization` reaches the backend                                                         | **No**                                                                                                                                   |
| Viewer on a plugin admin route                                                                                   | PASS: 403                                                                                                                                |
| Forged identity fields in the body (`userId`, `login`)                                                           | PASS: 400                                                                                                                                |
| The Viewer saves a conversation: no readable text in what the backend returns or in what Grafana stores          | PASS                                                                                                                                     |
| The Admin of the organization reads, changes, deletes or lists what the Viewer stored                            | PASS: 403                                                                                                                                |
| Either Admin gives the sealed text to the plugin backend                                                         | PASS: 422, and the title is not shown                                                                                                    |
| The Viewer reads the conversation back and deletes it; it does not open under another ID                         | PASS                                                                                                                                     |
| The Viewer creates a personal provider: the API key is not in what the backend returns or in what Grafana stores | PASS                                                                                                                                     |
| The Admin of the organization reads, changes, deletes or lists what the Viewer stored                            | PASS: 403                                                                                                                                |
| Either Admin gives the sealed provider to the plugin backend, to test it, list models, chat or save it           | PASS: 422, and the key is not shown                                                                                                      |
| The Viewer renames the provider without typing the key again                                                     | PASS                                                                                                                                     |
| The Viewer sends the stored key to another AI service, or opens it under another ID                              | PASS: 400 and 422                                                                                                                        |

**48/48 checks passed** on each version. No AI service was called.

## Conclusion and decision

1. **The backend has no delegable user credential.** Using the service account would be exactly the privileged fallback that `03-security.md` forbids. `X-Grafana-Id` identifies the user, but it is not documented as a credential for the Grafana HTTP API, so it is not used for that.
2. **Decision: the read tools execute in the browser**, with the user's own session (`getBackendSrv()`), and Grafana authorizes each call at the point of data access. The flow:
   1. The browser sends the conversation to `POST /chat`.
   2. The backend resolves the provider and checks the user's role, builds the system prompt, offers only the tools allowed by the administrator's policy, calls the model and **validates each tool call** (name in the offered list, strict schema, limits).
   3. The browser executes only the calls marked `allowed`, revalidates the arguments and returns the result in the next request.
   4. The backend limits tool rounds, result size and the per-user rate.
3. **What this guarantees.** A user can only tamper with their own conversation. Even by forging results, they obtain nothing that Grafana would not show them: there is no path in the backend that reads Grafana data.
4. **Fail closed.** 403/404 become an error for the model, with no retry under another identity.

## End-to-end test in the browser (`scripts/e2e-chat-authz.mjs`)

With a fake, deterministic Ollama (`scripts/mock-ollama.mjs`), which always asks for `list_dashboards` and returns the result, Playwright logs in as each user through the form and asks the same question in the chat:

| User   | Public dashboard in the answer | Restricted dashboard in the answer |
| ------ | ------------------------------ | ---------------------------------- |
| Admin  | yes                            | yes                                |
| Viewer | yes                            | **no**                             |

**4/4 checks passed.**

## Status per tool

| Tool                                              | API called by the browser                                                                                     | Who authorizes                                                       | Status                                                                                    |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `list_dashboards`                                 | `GET /api/search`                                                                                             | Grafana (folder/dashboard)                                           | Proven (PoC + e2e)                                                                        |
| `get_dashboard`                                   | `GET /api/dashboards/uid/:uid`                                                                                | Grafana (folder/dashboard)                                           | Proven (403 for the Viewer)                                                               |
| `list_datasources`                                | frontend list (`getDataSourceSrv().getList()`)                                                                | Grafana (boot data filtered per user)                                | Implemented; metadata only                                                                |
| `get_panel_data`                                  | dashboard by UID and then the query saved in the panel (`getDataSourceSrv().get()` + `ds.query()`)            | Grafana (folder/dashboard and `datasources:query`)                   | Implemented, **off by default**                                                           |
| `list_metrics`                                    | `GET /api/datasources/uid/:uid/resources/...`                                                                 | Grafana (`datasources:query`)                                        | Implemented, **off by default**                                                           |
| `query_prometheus`                                | the data source by UID, after a check of its type (`getDataSourceSrv().get()` + `ds.query()`)                 | Grafana (`datasources:query`)                                        | Implemented, **off by default**; tested with a real Prometheus                            |
| `query_loki`                                      | the data source by UID, after a check of its type (`getDataSourceSrv().get()` + `ds.query()`)                 | Grafana (`datasources:query`)                                        | Implemented, **off by default**                                                           |
| `list_alert_rules`                                | `GET /api/prometheus/grafana/api/v1/rules`                                                                    | Grafana (rules per folder)                                           | Implemented, **off by default**                                                           |
| `investigate`                                     | alert rules, Loki and Tempo, through the same APIs above                                                      | Grafana                                                              | Implemented, **off by default**; tested with real Loki and Tempo                          |
| `create_dashboard`                                | reading of the copied panels; nothing is written                                                              | Grafana (folder/dashboard)                                           | Implemented, **off by default**                                                           |
| "Create dashboard" and "Delete dashboard" buttons | `POST /api/folders`, `POST /api/dashboards/db`, `DELETE /api/dashboards/uid/:uid`                             | Grafana (`folders:create`, `dashboards:create`, `dashboards:delete`) | Tested: Viewer refused, Editor and Admin create                                           |
| `add_to_dashboard`, `edit_panel`                  | reading of the dashboard in both formats and of the copied panels; a new query runs once; nothing is written  | Grafana (folder/dashboard and `datasources:query`)                   | Implemented, **off by default**                                                           |
| "Apply change" button                             | `PUT /apis/dashboard.grafana.app/v2/namespaces/:ns/dashboards/:uid`, with the `resourceVersion` that was read | Grafana (`dashboards:write` on that dashboard)                       | Tested: Viewer and view-only folder refused, Editor saves, a private folder stays private |

Note: in Grafana OSS, permissions per data source are an Enterprise feature. In practice, every user with a role in the org can query all data sources. The query tools do not widen this, but they send metrics and logs to the AI provider. That is why they are off by default and, with cloud providers, also require the opt-in "Allow data tools with cloud providers".

## How to repeat

```bash
docker compose -f dev/docker-compose.yaml up -d --build   # test Grafana, without anonymous login
node scripts/poc-authz.mjs                        # 48 API checks; needs personal providers allowed
# Fake Ollama on the same network as Grafana:
docker run -d --rm --name ark-mock-llm --network grafana-ark-ai-assistant_default \
  -v "$PWD/scripts:/s:ro" node:22-bookworm node /s/mock-ollama.mjs
pnpm exec playwright install chromium
node scripts/e2e-chat-authz.mjs                   # 4 checks in the browser; configures the provider
                                                  # "e2e-mock" and disables the other global providers
node scripts/poc-authz.mjs --cleanup
```

Run it **on a test instance only**. For one that is not at `http://localhost:3000`, set `GRAFANA_URL`, `GRAFANA_ADMIN_USER` and `GRAFANA_ADMIN_PASSWORD`. The script creates two users (a Viewer and an Admin of the organization), a folder and two dashboards with the prefix `ark-poc`, and saves a conversation and a personal provider that it deletes at the end. `--cleanup` removes the users, the folder and the dashboards.

## Open items

- Repeat it with other login methods (OAuth, LDAP, an auth proxy): they can change what reaches the backend. The in-browser design does not depend on that.
- Evaluate whether `X-Grafana-Id` can be used for signed auditing (verification through `/api/signing-keys/keys`), not for data access.

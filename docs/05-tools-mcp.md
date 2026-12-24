# 05. Grafana tools

🌍 Português: [05-tools-mcp.pt-BR.md](./05-tools-mcp.pt-BR.md)

## The tools

The tools run **in the browser, with the user's session** (see [09](09-authorization-poc.md)). The Go backend decides which ones to offer, validates each call and checks the response.

| Tool               | What it does                                                                                    | Sends values to the provider? |
| ------------------ | ----------------------------------------------------------------------------------------------- | ----------------------------- |
| `list_dashboards`  | Searches by dashboard title and panel title; if nothing matches, it widens the search by itself | No                            |
| `get_dashboard`    | Panels, variables and queries of a dashboard                                                    | No                            |
| `list_datasources` | Visible data sources                                                                            | No                            |
| `get_panel_data`   | Values of a panel, from **any** data source, by running the query saved in the dashboard        | Yes                           |
| `list_metrics`     | Metric names and labels from Prometheus and Loki                                                | Yes                           |
| `query_prometheus` | PromQL written by the model                                                                     | Yes                           |
| `query_loki`       | LogQL written by the model                                                                      | Yes                           |
| `list_alert_rules` | Alert rules and their state                                                                     | Yes                           |
| `investigate`      | Follows the trail of an alert or error: rule → logs → trace → logs of the service that failed   | Yes                           |
| `create_dashboard` | **Prepares** a dashboard; only the user's click creates it                                      | No                            |
| `add_to_dashboard` | **Prepares** new panels for the end of an existing dashboard; only the user's click saves them  | No                            |
| `edit_panel`       | **Prepares** a change to one panel of an existing dashboard; only the user's click saves it     | No                            |

The ones that send values are **off by default** and, with cloud providers, also require the option "Allow data tools with cloud providers".

### Why `get_panel_data` is the main tool

- It works with SQL, InfluxDB, Zabbix, Prometheus and any other plugin, without specific code.
- The model chooses the panel, the time range and the variable values. **It never writes or changes the query.** A model with free SQL could write to the database; here that path does not exist.
- The value of a variable must be one of its options, or plain text without characters that change the query.

### Trail of an alert (`investigate`)

The code follows the links that Grafana already knows; the model only explains the result. Labels of the alert rule → Loki selector → Loki `derivedFields` → trace → Tempo `tracesToLogsV2`. What is missing or denied becomes a note in the answer.

### Dashboard creation

- The model only receives the tool when the conversation asks for a new dashboard, panel or chart (`pkg/chat/creation.go`). With it always at hand, small models offered to create a panel instead of looking for what already answers the question.
- The model chooses the title and the panels. Each panel is the **copy** of one that the user can read, or a PromQL/LogQL query. SQL written by the model has no path, not even through the preview saved in the history: everything is checked again at confirmation.
- The card of the draft draws each panel with the data it would show (`PanelRenderer` of `@grafana/runtime`, an internal Grafana component). The queries run in the browser with the user's permissions and their results do not go to the model. If Grafana cannot draw a panel there, the data is shown as rows.
- Saving and deleting are in `src/services/dashboards.ts`, called only by buttons, with the user's session. There is no deletion tool.
- The link between a conversation and a dashboard is in the message of its preview, and is saved with the conversation. A 404 from Grafana removes the link; a 403 does not.
- A new dashboard goes to the folder of its user (UID `ark-ai-assistant-u<user id>`, title "Ark AI Assistant - <user name>", at the root). `ensureOwnFolder` asks Grafana who the user is, creates the folder if needed and, before saving, makes sure its only permission is that user as Admin (`POST /api/folders/:uid/permissions`). It fails instead of saving when that is not possible. Measured on Grafana 13.2.4: an Editor is Admin of a root folder they create and can close it; in a folder nested under a shared parent the same call is refused; permission changes reach other users after about 30 seconds.
- Only dashboards that are still in that folder, or in the folder "Ark AI Assistant" that all users shared before, can be deleted by the plugin.
- `toolMinRoles` in the settings gives the lowest org role that gets a tool. `create_dashboard`, `add_to_dashboard` and `edit_panel` default to Editor, each on its own. The backend applies it when it chooses the tools of a request (`offeredTools`), with the role from the plugin context.

### Changes to existing dashboards

- `add_to_dashboard` prepares panels for the end of a dashboard, with the same rules for a panel as `create_dashboard`. `edit_panel` prepares a change to one panel from a closed list of fields: title, description, kind of chart, unit, thresholds and `expr`. The model never sends dashboard JSON: `pkg/tools/tools.go` rejects unknown fields, and `src/tools/panelEdit.ts` reads the arguments again in the browser.
- `expr` is accepted only for a panel with one visible query whose data source is Prometheus or Loki. The type comes from the panel and its data source, never from the model. The variables in the new query must exist in the dashboard, and the query runs once before the preview is shown.
- A new kind of chart drops the options of the old one, because they belong to another panel plugin. A query of log lines can only be shown as logs or as a table.
- Both tools are off by default. The model receives them only when the conversation asks for a change (`asksForChange` in `pkg/chat/creation.go`).
- Reading and saving use `dashboard.grafana.app/v2` (`src/tools/dashboardV2.ts`), the API that the editor of Grafana 13.2 uses for every dashboard, also for the ones stored in the classic format. The plugin reads `…/dto`, changes one element or appends new ones to the grid where the dashboard ends, and sends the whole object back as a `Dashboard` with its `resourceVersion`.
- Why not `/api/dashboards/db` (measured on Grafana 13.2.4): saving a dashboard with tabs through it turns the tabs into rows and drops conditional display, restoring a version does not bring them back, and a save without `folderUid` moves the dashboard to the root, out of a private folder.
- The classic form is still read, for the preview (which draws classic panels) and for `canSave`. `applyEdit` in `src/tools/panelEdit.ts` is one function for both forms, so the preview and what is saved cannot drift apart.
- Nothing is written before the click. At the click (`saveChange` in `src/services/dashboards.ts`) the dashboard is read again and the change is built again from what the conversation kept. A `generation` other than the previewed one, or a 409 from Grafana, saves nothing. The message of the new version names the assistant and the change.
- Refused: a user without `canSave`, dashboards managed outside Grafana (annotation `grafana.app/managedBy` or `meta.provisioned`; Grafana reports `canSave: true` for a dashboard provisioned from a file), library panels, a layout without a grid at its end, and a Grafana without the v2 API.
- Grafana does not validate the content of a v2 dashboard: it accepted an invalid element and a layout item that points to nothing. What is sent is therefore built only by the code of the plugin.
- A save through this API writes Grafana's defaults into a dashboard that did not have them (schema version, default fields of variables and panels, an empty query in a text panel) and numbers the rows of a classic dashboard again. A save in the editor of Grafana 13.2.4 wrote the same defaults (measured), and a second save changes nothing more. Panel ids stay.
- There is no undo button. The version history of the dashboard has the version before, and the card says so. Tested: **Restore** in the version history of Grafana, pressed by an Editor, brought back a classic dashboard and a dashboard with tabs as they were, and a version saved later by a person does not carry the note of the assistant.
- One change is prepared per answer: a second preview in the same answer replaces the first.
- A dashboard that the user created a moment ago can be changed at once, also in a private folder made in the same moment (measured). A user account created seconds ago got "access denied" in a shared folder for about 40 seconds.
- Not tested: a real model choosing these tools (only simulated calls so far), dashboards kept in a Git repository, and Grafana below 13.2.

### Screen context

Only the dashboard UID and the panel ID go to the model. The time range and the variables stay in the browser, and the tools apply them when the model does not give other ones. If a panel is open, the backend orders it to be read before consulting the model.

### What makes the answers reliable

1. The prompt describes a short procedure and mentions only the available tools.
2. Each result comes back with the original question and the next step.
3. Measured values that no tool returned trigger a retry (two, if nothing was read); if they persist, the chat shows a warning.
4. If the model only announces what it is going to do, without doing it, it gets a retry.
5. Saying that it created or changed a dashboard that the user has not confirmed yet also triggers a retry.
6. With Ollama, the plugin sets the context window and discards old results before cutting the question.

Quality is measured with `node scripts/eval-chat.mjs`, against a real model.

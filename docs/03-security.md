# 03. Security, identity and authorization

🌍 Português: [03-security.pt-BR.md](./03-security.pt-BR.md)

The rules the code keeps, how the data of one user is protected, and which findings of the scanners are accepted. What the plugin guarantees to the people who use it is in [SECURITY.md](../SECURITY.md).

## Rules

1. **Only administrators of the organization configure the plugin.** The backend checks the role on every administration route. A hidden button is not a control.
2. Users can use the global providers their role allows, and manage **only their own** personal providers.
3. **Grafana data is read with the effective permissions of the user who asks.** No administrator token and no service account takes the place of a permission the user does not have.
4. When there is no way to do something with the authorization of the user, it is **refused**.
5. The key of an AI provider gives access to that provider, and to nothing in Grafana.
6. The model decides no permission. Its tool calls are untrusted input, validated in the backend and again in the browser.
7. What belongs to a user is bound to the organization and the login in every read and write.

### Why the backend does not read Grafana

Grafana identifies the user to the backend of a plugin, but gives it no credential to act as that user. Calling the API of Grafana with a service account and filtering the result afterwards is not the same as the authorization of Grafana, so the plugin does not do it. The tools run in the browser instead, and Grafana decides about each call. The backend takes the identity only from Grafana: a user ID, an organization or a token in the body of a request is refused. How this was tested is in [Authorization proof of concept](09-authorization-poc.md).

## Secrets

- Keys of global providers are in `secureJsonData`, never in `jsonData`.
- What belongs to one user is encrypted by the backend: see [Data of one user](#data-of-one-user).
- No route returns a key. The configuration page learns only whether one is set.
- No key is written to logs, error messages, `localStorage` or the bundle.
- The forms warn about a provider address without TLS.

## Protection against SSRF and abuse

- The backend validates the address of every provider, follows no redirect, and limits the Ollama addresses of personal providers to the hosts an administrator listed.
- Limits: requests per minute and at the same time for each user, and rounds of tools and tokens for each answer.
- Every request has a timeout and a maximum size, in both directions, and can be cancelled.
- No tool call of a model runs without validation against the schema and the list of allowed tools.
- What logs, metrics and dashboards contain is **untrusted data** (prompt injection).
- Values go to a cloud provider only when an administrator allows it. A local model with Ollama is the alternative.

## Audit

The backend writes one line for each question and for each test, change or model list of a provider: the organization, the login, the provider, the model, the tools, whether it was allowed, the time it took and the tokens. No question, answer, result or key. The lines are in the log of the Grafana server, which decides how long they are kept.

## Security test matrix

| Case                                               | Expected result                                                             |
| -------------------------------------------------- | --------------------------------------------------------------------------- |
| A Viewer asks for a dashboard without access       | 403 of Grafana; no content reaches the model                                |
| User A tries to read a personal provider of user B | Refused, also with a known ID                                               |
| A user puts another `userId` in the body           | Refused; the identity comes from Grafana                                    |
| A shared global provider                           | The key is never sent to the browser                                        |
| The model tries to write                           | No tool writes; a prepared dashboard is saved only by the click of the user |
| Grafana refuses a call                             | No second try with a privileged account                                     |
| A user changes the organization                    | What was saved in one does not open in another                              |
| A malicious prompt in a log line                   | No access to a tool that is not allowed                                     |

## Review of 2026-12-17

An independent review found no high-severity issue. What changed because of it:

| Finding                                                     | Change                                                                                                           |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| A user could keep the backend busy through the answer check | At most 60 values of an answer are checked, known values are remembered, and a cancelled request stops the check |
| "No data to cloud" only withheld the tools                  | Results of data tools already in the conversation are replaced before a cloud provider sees them                 |
| A label in an answer could hide an outside address          | Only links to this Grafana stay links                                                                            |
| A variable without options accepted spaces and `//`         | Such a value has no space, quote, operator, `--` or `//`, and at most 128 characters                             |
| Connection errors showed the address of the provider        | The user sees the kind of failure; the log has the address only at debug level                                   |
| Long texts in the audit log                                 | Every field is cut at 200 characters                                                                             |
| Paths of the build machine in the binaries                  | Built with `-trimpath`                                                                                           |

Known and accepted: an Org Admin is trusted with the address of a global provider, as with data sources, and whoever runs the Grafana server controls what is in its database. Both are in `SECURITY.md`.

## Data of one user

Personal providers and saved conversations are kept in Grafana's user storage: small objects in Grafana's own database, each with one user as its owner. Grafana does not encrypt them, so the backend seals the content first, and the browser stores it with the session of that user. The backend itself stores nothing, so several replicas of Grafana work. All it needs is the storage key, which is created when an administrator saves the configuration. Whoever provisions the plugin from a file sets it there, as `secureJsonData.storageKey`: 32 random bytes in base64, for example from `openssl rand -base64 32`. Grafana applies the file again at every start, so replace the key there: one that is replaced on the configuration page lasts only until the next start.

| Who                                                                     | What they can do                                                                                                                                                                                                                                                                 |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Another user                                                            | Nothing. Grafana refuses it (403), and the backend does not open it                                                                                                                                                                                                              |
| Administrator of the organization                                       | Cannot read, change or delete it. Can make all of it unreadable by replacing the storage key                                                                                                                                                                                     |
| Administrator of the Grafana server                                     | Can see the number, the size and the times of the conversations, and the name, kind, address and model of personal providers. Can delete them or put back an older copy. In the end can also read the content, because this role can set the storage key and sign in as any user |
| Whoever has Grafana's database and its `secret_key`                     | Everything                                                                                                                                                                                                                                                                       |
| A script in the page of the user (another plugin, cross-site scripting) | What the user can do                                                                                                                                                                                                                                                             |

- **Sealing** (`pkg/vault`): AES-256-GCM. The storage key is created in the browser of the administrator, is kept in `secureJsonData` and is never sent back to a browser; each purpose has its own key, derived from it with HKDF-SHA256. A sealed text is bound to the organization, the login and the ID of the conversation or provider, so it does not open when it is copied to another user or to another record.
- **Personal providers** (`pkg/plugin/personal.go`): the kind and the address are sealed together with the API key, so changing what is stored around the sealed text does not send the key anywhere else. The browser sends the sealed text with every request that uses the provider. The backend opens it, checks again that personal providers are allowed and that an Ollama address is in the list of the administrator, and forgets it after the request. No route returns what was inside: the tests look for the key in every answer. A stored key is kept only while the kind and the address stay the same, and a key that was typed for one service is cleared when another one is chosen. The chat never exchanges a personal provider and one of the administrator by itself: when the one the user chose is gone, the user chooses again.
- **Storage** (`src/services/userStorage.ts`): the plugin calls the API itself because Grafana's hook (`usePluginUserStorage`) keeps a failed write in the browser without telling the caller. An object stays under 3 MB. Its name begins with the plugin ID and ends with the UID of the user in Grafana, which is not the numeric ID. Names reach the log and the metrics of Grafana, so nothing about the content is in them.
- **How many conversations**: an administrator sets the number for each user, 100 at first and at most 1000. The page applies it to each new conversation. The backend stores nothing and does not count, so this limit keeps the database small but does not stop a user who calls Grafana's API directly: Grafana itself has no limit for the storage of a user. With a lower number, what was saved before stays. Before you raise it, think of two costs. A conversation takes up to 21 times its size, because Grafana keeps the older versions. And each place in the list has a name of its own, which adds 11 series to the metrics of Grafana until it restarts, whatever the number of users.
- **When a conversation is saved** (`src/services/saving.ts`): as soon as "Save conversation" is on and there is a question, then after each answer, and when the user leaves the conversation before the answer came. What could not be saved is told to the user, also after the page was left.
- **Two windows**: a write names the version it is based on, and Grafana refuses it when another window saved first. No window overwrites what it does not know: what it shows is then saved as a second conversation, and it says so. This also happens when the conversation was deleted in the other window. A window shows a conversation as it was when it opened it, and does not read it again by itself. Deleting removes the conversation with everything that any window saved in it, and never another one that took its place. The personal providers of a user are in one object: a window changes only the one that is added, saved or deleted in it, on top of what is stored at that moment.
- **Visitors who are not signed in** share one storage in Grafana. Nothing is saved for them.
- **Deleting** removes a conversation or a provider from the plugin at once. It does not revoke an API key: that is done at the AI service. Grafana keeps up to 20 older versions of an object, still sealed. The messages of a conversation are an object of their own: when it is deleted, Grafana 13.3 and later removes its versions after 7 days, and Grafana 13.2 only with `garbage_collection_enabled = true` in `[unified_storage]`. A new conversation takes the lowest free slot, often the same object, and then the old versions leave only after 20 more writes. The title is in the index, which is never deleted, so it also leaves only after 20 more writes. The same is true for a personal provider with its sealed key, in an object that is written only when a provider is added, changed or deleted. Until then, a session of the same user can still read an old version through Grafana's API, and the backend opens it.
- **What stays behind**: disabling or uninstalling the plugin, deleting a user or removing a user from an organization deletes nothing. Ask people to delete their conversations and personal providers first. After that, only the administrator of the Grafana server can, as described below.
- **Replacing the storage key**: a conversation that is open on a screen is saved with the new key after its next answer. The others can only be deleted. For a few seconds after the change, a save can still use the old key without a warning, so replace the key while nobody uses the assistant. A personal provider needs its API key typed again: **My providers** marks the ones that do.
- **Backup**: Grafana's database and its `secret_key`.

To delete what a user left, the administrator of the Grafana server lists the objects of that user and deletes them one by one:

```http
GET /apis/userstorage.grafana.app/v0alpha1/namespaces/<namespace>/user-storage?labelSelector=service=tooark-arkaiassistant-app,user=<UID>
DELETE /apis/userstorage.grafana.app/v0alpha1/namespaces/<namespace>/user-storage/<name of the object>
```

- The namespace is `default` for the first organization and `org-<ID>` for any other. Repeat it in each one the user belonged to.
- The UID is in `GET /api/users/<ID>`. Grafana forgets it together with the user, so note it before. Without `user=<UID>`, the list has the objects of every user of the organization.
- Delete only objects whose name begins with `tooark-arkaiassistant-app.`. A `DELETE` without a name removes what every user of the organization stored, for other plugins too.

## Findings the scanners accept

The `scan` job of the pipeline runs two scanners on every pull request. Betterleaks looks for secrets in the whole git history, and Trivy looks for vulnerable dependencies in the lockfiles. A finding is either fixed or accepted in one of two files at the root of the repository, with its reason: `.betterleaksignore` for secrets and `.trivyignore` for dependencies. This section explains every entry of both files.

### Secrets (`.betterleaksignore`)

A value that is accepted is marked with `betterleaks:allow` on its own line. The file is for a finding in a commit that is already in `main`, where no line can be marked any more: an entry is a fingerprint, `commit:file:rule:line`. It has no entry today.

The values below are marked. None of them is a secret: each has to be in the repository for development or for a test, and none gives access to anything outside the machine of a developer.

#### Storage key of the development and "Try it" Grafana

- **Where:** `dev/plugins/apps.yaml` and `provisioning/plugins/apps.yaml`, `secureJsonData.storageKey` (rule `generic-api-key`).
- **What it is:** the AES-256 key the plugin uses to encrypt personal providers and saved conversations. The first file is for the Grafana that `pnpm server:dev` starts (`dev/docker-compose.yaml`). The second is for the one of "Try it" and of the end-to-end tests (`docker-compose.yaml`). Both begin with the encrypted storage working, with no manual step.
- **Why it is not a secret:** it is published on purpose, and both files say that it must not be used anywhere else. It is not the key of any installation. The plugin package holds only `dist/`, so an installed plugin never reads these files. In an installation the key is 32 random bytes generated in the browser of the administrator when the configuration is saved, and it is kept in Grafana's `secureJsonData`.
- **When it becomes a risk:** when people save real conversations or API keys in a Grafana that uses this key. Whoever can read the database of that Grafana, or is its server administrator, can decrypt them with the published key. This happens when one of these two Grafanas is used for real work, or when its database is kept after the mount is removed: the key stays in the database.
- **What to do:** use the two compose files only for development, for tests and to try the plugin. On a Grafana that people use, first take the key out of the provisioning file, because Grafana applies the file again at every start. Then use **Replace key** in the plugin configuration and save. What was stored with the old key can no longer be read, so personal providers need their API keys typed again, and the saved conversations are lost.

#### Addresses in the tests of the provider address check

- **Where:** `pkg/netguard/netguard_test.go`, in the tests of `ValidateBaseURL` (rule `generic-credential-uri`).
- **What they are:** addresses with a user and a password before the host, which the check of provider addresses must refuse. They are not repeated here, because the scanner would flag this page as well.
- **Why they are not secrets:** the user, the password and the hosts are placeholders, and no service accepts them.
- **Why they stay:** removing or disguising them would weaken the tests.

#### Before accepting a finding

1. Read the finding in the `scan-reports` artifact of the failed job.
2. If it is a real secret, revoke it first. An entry does not fix a leak: the value stays in the git history, where anybody with access to the repository can read it.
3. If it is not a secret, mark its line with `betterleaks:allow`, or add its fingerprint to `.betterleaksignore` when the commit is already in `main`. Write a comment that says why, and describe it in this section, in the same pull request.

### Dependencies (`.trivyignore`)

An entry is the ID of a vulnerability and an expiry date. When the date passes, the scan fails again and the reason has to be checked again. The scan fails only on vulnerabilities of high or critical severity that have a fixed version.

No entry exists today. When only another package asks for a vulnerable version, `overrides` in `pnpm-workspace.yaml` makes pnpm install the fixed one.

`react-router` is one of those, and the plugin does not ship it: `Route` and `Routes` come from the copy Grafana provides at runtime, and the source maps of the bundle list no router code. The scanners and the Grafana validator read the lockfile, so the lockfile has to name a fixed version anyway. Importing anything `react-router-dom` implements itself (`Link`, `BrowserRouter`) would put router code in the bundle: check the version again before doing that.

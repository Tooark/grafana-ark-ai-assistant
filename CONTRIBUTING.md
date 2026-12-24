# Contributing to Ark AI Assistant

🌍 Português: [CONTRIBUTING.pt-BR.md](./CONTRIBUTING.pt-BR.md)

Thanks for helping. Bug reports, translations, provider fixes, a test with a provider or model we do not have, and new tools that read Grafana are all welcome. Ark AI Assistant is a preview (0.x): nothing is promised to stay compatible until 1.0. A very small team maintains it in its own time, so an answer can take a week or two. Before anything bigger than a small fix, open an issue, so that nobody works for nothing.

By taking part you agree to the [Code of Conduct](./CODE_OF_CONDUCT.md). Security problems never go through public channels: see [SECURITY.md](./SECURITY.md).

## Ways to contribute

- **Report a bug** with the bug form. Leave out API keys, tokens, internal host names and real data.
- **Propose a feature** with the feature form: describe the problem before the solution.
- **Improve the documentation**, in English and in Brazilian Portuguese.
- **Translate the interface**: `src/locales/` has `en-US`, `pt-BR` and `es-ES`.
- **Test with your setup**: other Grafana versions from 13.2 on, other AI providers and models, other data sources.
- **Write code** for an open issue, after saying so in it.

## How a contribution gets in

1. Fork the repository, make a branch in your fork and open the pull request against `main`.
2. A maintainer approves the checks before they run. This happens for every pull request from outside the project and says nothing about your change.
3. You need no secret and no access: what the checks do also works on your machine.
4. A maintainer reviews and merges. If nothing happens for two weeks, write a comment in the pull request.

## Rules that are not negotiable

These protect the people who install the plugin. A change that breaks one of them will not be merged.

1. **Grafana data is read with the requesting user's own session, in the browser.** No service account, no admin token, no fallback when access is denied.
2. **Tools only read**, and the model never decides permissions. Its tool calls are untrusted input, validated in Go and again in the browser. `create_dashboard` returns a draft; what changes dashboards and folders is in `src/services/dashboards.ts`, called only by buttons. The only other things the plugin writes to Grafana are the conversations and the personal providers that their user chose to save (`src/services/userStorage.ts`), with the conversations and the API keys encrypted.
3. **The model never writes a query for an arbitrary data source.** `get_panel_data` only runs queries saved in a dashboard. `query_prometheus` and `query_loki` accept PromQL and LogQL, which cannot modify data. The panels of a new dashboard follow the same rule.
4. **Secrets never leave the backend in the clear**: not in responses, logs, error messages or the bundle. What belongs to one user leaves it only sealed for that user (`pkg/vault`), and no route returns what is inside a sealed provider.
5. A tool that returns metric, log or alert data is marked `SharesData`, so it stays off by default and away from cloud providers until an administrator allows it.

## Language

- File and folder names, and every name in the code (functions, variables, types, properties, routes, configuration keys), are in English.
- Comments and in-code documentation (JSDoc, Go doc comments) are in Brazilian Portuguese. If you do not write it, comment in English and a maintainer translates. Strings are not comments: prompts, tool descriptions, log and error messages and test names stay in English. The files Grafana manages in `.config/`, the workflows in `.github/`, the hooks in `.githooks/` and the kit scripts (`scripts/repo-policy.sh`, `scripts/install-hooks.sh`, `scripts/release.sh`) keep their comments in English.
- Text the user sees goes through `@grafana/i18n`, with the English text in the code and translations in `src/locales/` (`pt-BR` and `es-ES`). ESLint refuses untranslated text.
- The project documents in the root (`README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `CHANGELOG.md` and the others) and in `docs/` are in English, each with a Portuguese version beside it, named `<name>.pt-BR.md`. A pull request that changes one changes the other. If you do not write Portuguese, change the English file only and say so: a maintainer updates the other one before the merge. If they differ, the English one is right.
- `LICENSE`, `NOTICE`, the files in `.github/` and `src/README.md` (the page of the plugin in the Grafana catalog) exist in English only.

## Try it

With Docker running, and nothing else installed:

```bash
docker compose up -d --wait   # then http://localhost:3000, admin / admin
```

Press **Skip** when Grafana asks for a new password, and you are in the chat. This Grafana has demo data: a shop whose checkout is failing, its servers and its costs. You need no account and no key.

**There is no AI model here.** The provider "Demo (scripted, no AI)" follows a script (`dev/demo/ai.mjs`), understands questions like the ones below, and says so under every answer. The rest is real: the tools, your session and its permissions, the queries, and the checks of the backend.

| Ask                                           | What it shows                                                                    |
| --------------------------------------------- | -------------------------------------------------------------------------------- |
| Is any disk almost full?                      | Finds a panel by its title and reads its values                                  |
| What is the error rate of the checkout?       | The same, with a query to Prometheus                                             |
| Which alerts are firing?                      | The alert rules and their state                                                  |
| Why is the checkout failing?                  | Follows the alert to the logs and traces, and finds the cause in another service |
| Query Prometheus: how many orders per minute? | Looks up the names of the metrics, then runs PromQL                              |
| Create a dashboard about the checkout.        | Prepares a preview. Only your click on the button creates the dashboard          |

Also try:

- **Permissions.** In a private window, sign in as `viewer` / `viewer` and ask "How much does the cloud cost?". Only Admins can open that dashboard, so the assistant does not find it.
- **The window on a dashboard.** Open **Dashboards → Ark AI Assistant demo → Checkout service** and press the assistant button in the bar on the right.
- **Your own data.** Turn on **Save conversation** and find the conversation under **History**. Under **More apps → Ark AI Assistant → My providers**, add an Ollama provider with the address `http://demo-ai:11434`: the same script, now as a provider of yours. Both are stored encrypted, and no other user sees them.
- **A real model.** Add your own key under **My providers**, then choose it in the chat. For an Ollama server on this computer, use the address `http://host.docker.internal:11434` and a model that supports tools. On Linux, that server has to listen on all addresses (`OLLAMA_HOST=0.0.0.0`).
- **A local model in Docker**, only on a fast computer: `docker compose --profile ollama up -d --wait`, then `docker compose exec ollama ollama pull qwen2.5:3b`, and the address `http://ollama:11434`. It downloads about 5.5 GB and runs on the processor. A laptop (i7-1255U) took more than 4 minutes for the first step of an answer. `docker compose --profile ollama down -v` removes everything, the model included.

The first start downloads about 750 MB of images. When `dist/` has no plugin, a container builds it first, which takes some minutes: `docker compose logs -f plugin-build` shows the progress. To skip the build, unpack the plugin package so that `dist/plugin.json` exists.

Port 3000 has to be free. `docker compose down` removes everything, including the keys you added. Use this environment only on your own computer: its passwords and its storage key are public.

## Set up

You need Node.js 24 or later, pnpm 10 or later (CI uses the version in `packageManager` of `package.json`), the Go version in `go.mod`, and Docker, which can run in WSL.

```bash
pnpm install
bash scripts/install-hooks.sh   # once per clone: turns on the commit and push rules below
pnpm build
go run github.com/magefile/mage@v1.15.0 build:linux
pnpm server:dev   # http://localhost:3000, admin / admin
```

Do not edit files in `.config/`; Grafana's plugin tools manage them. The build uses `webpack.config.ts` in the root, which extends theirs: it takes `react-dom/client` from Grafana, because a second copy of React would break the assistant window. Changes to `src/plugin.json` need a Grafana restart. `pnpm server:dev` starts `dev/docker-compose.yaml`: the plugin without a provider and without data. Restarting that container resets the plugin settings to `dev/plugins/apps.yaml`; to keep yours, mount an empty folder instead, as the comment in that file says.

The end-to-end tests (`pnpm e2e`) use the environment of [Try it](#try-it), as the pipeline does.

The Grafana packages in `package.json` are newer than the oldest Grafana the plugin supports (`grafanaDependency` in `src/plugin.json`). ESLint therefore warns about APIs that Grafana deprecated after that version, such as `Alert` and `theme.typography.bodySmall`. Their replacements do not exist in the oldest supported Grafana, so leave these warnings until `grafanaDependency` is raised.

The package of the plugin has the file `THIRD_PARTY_NOTICES.txt`, with the licenses of the npm packages and Go modules that are inside it. CI writes it with `mage buildAll notices`, from what was built. The job `package` fails when a new dependency has a license that is not on the list in `scripts/third-party-notices.mjs`: read the license, and add it only if it lets the plugin stay under Apache-2.0.

Two TypeScript packages are installed, as the TypeScript 7 announcement describes. `tsc`, which `pnpm typecheck` runs, is TypeScript 7: the entry `@typescript/native` in `package.json`. ESLint, the loading of `webpack.config.ts` and the type check inside the build import the TypeScript 6.0 API, which is the entry named `typescript`. TypeScript 7 does not have that API, so do not point the entry named `typescript` at it.

### Test data

```bash
node scripts/poc-authz.mjs                  # test users, and the authorization proof
node scripts/seed-testdata-dashboards.mjs   # demo dashboards; add a TestData data source first
docker compose -f dev/docker-compose.yaml --profile demo up -d   # optional: real Prometheus, node_exporter, Loki and Tempo
node scripts/seed-demo-stack.mjs            # connects them, imports a large real dashboard and creates an incident
```

The demo dashboards are in the folder "Ark Demo", and in "Ark Demo Restrito", which only administrators can open. Run the script again to reset them; `--cleanup` removes them. Run these scripts against a test Grafana only.

## Branches, commits and pull requests

The rules are in `scripts/repo-policy.sh` and `.repo-policy`. The git hooks and the checks of a pull request read the same files, so what passes on your machine passes there.

- **Branch from `main`**, with the type of the change as prefix: `feat/panel-thresholds`, `fix/ollama-timeout`, `docs/install-guide`. Nothing is pushed straight to `main`.
- **Commits are [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/)** with a sign-off: `git commit -s -m "fix(tools): keep the folder of a changed dashboard"`. The types are `feat`, `fix`, `docs`, `chore`, `refactor`, `test`, `perf`, `build`, `ci`, `style` and `revert`. Usual scopes: `frontend`, `backend`, `tools`, `providers`, `chat`, `i18n`, `docs`, `ci`, `deps`. A breaking change takes `!` after the type or scope.
- **The sign-off is the [Developer Certificate of Origin](https://developercertificate.org/)**: with `Signed-off-by` (`git commit -s`) you state that you may contribute the change under the license of the project. Commits are public for ever: use an e-mail address you are happy to publish, such as the `…@users.noreply.github.com` address GitHub gives you.
- **`Signed-off-by` is the only authorship line.** A commit with `Co-Authored-By`, or with the `Claude-Session` line of an AI tool, is refused. GitHub writes the first one when you accept a suggestion in a review, so make the suggested change in a commit of your own instead. Someone who wrote the change with you adds their own `Signed-off-by`.
- **You keep your copyright.** There is no contributor agreement. Your contribution is licensed under Apache-2.0, as section 5 of the license says.
- **AI tools are welcome, and you answer for the result.** Understand and test what you send, and say so in the pull request when a tool wrote most of it. A change that nobody seems to have read is closed.
- **The title of the pull request is a Conventional Commit too.** Pull requests are merged by squash, so the title becomes the commit on `main`. One subject per pull request.
- **Three checks run on every pull request**: `ci` (the command below, the Go linter, a secret scan and a dependency scan, the plugin package and the end-to-end tests), `pr-title` and `dco`.
- **A finding of the scans is fixed, or accepted with its reason.** Accepted findings are in `.betterleaksignore` (secrets) and `.trivyignore` (dependencies), and each one is explained in [docs/03-security.md](./docs/03-security.md#findings-the-scanners-accept). A real secret is revoked, not accepted.

## Before you open a pull request

```bash
pnpm check             # lint (types, ESLint, Prettier, go vet), tests (Jest, go test) and build
pnpm lint              # only the first part
pnpm test              # only the tests
pnpm i18n-extract      # when you changed UI text, then translate pt-BR and es-ES
```

`pnpm check` is the command CI runs, and the one the `pre-push` hook runs before every push. It writes the frontend build to `dist/`.

Add a line under `## [Unreleased]` in `CHANGELOG.md` and in `CHANGELOG.pt-BR.md` for anything a user would notice.

### When you change the prompt, a tool or its output

Unit tests cannot tell whether a model still answers well. Run the evaluation against a real model, before and after your change, and put both totals in the pull request:

```bash
node scripts/eval-chat.mjs --runs 5
```

It asks questions the way a user would, without dashboard names, and checks the tool calls and the answer. Test with a small local model too, such as `qwen2.5:7b`: if it works there, it works on larger ones. Do not fix a failing case by putting words from the demo dashboards into the prompt.

## Where things are

| Path                            | What it does                                                                                                                   |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `pkg/tools/tools.go`            | Tool definitions shown to the model, and argument validation                                                                   |
| `pkg/chat/prompt.go`            | System prompt                                                                                                                  |
| `pkg/chat/grounding.go`         | Checks that values in an answer came from a tool                                                                               |
| `pkg/chat/budget.go`            | Fits a conversation into Ollama's fixed context                                                                                |
| `pkg/providers/`                | One adapter per AI provider                                                                                                    |
| `pkg/plugin/`                   | HTTP routes, policy, limits                                                                                                    |
| `pkg/vault/`                    | Encrypts what the browser stores for a user; the backend itself stores nothing                                                 |
| `pkg/history/`                  | What a saved conversation holds, and its limits                                                                                |
| `src/tools/`                    | Tool implementations that run in the browser                                                                                   |
| `src/services/dashboards.ts`    | Creates and deletes dashboards, from buttons only                                                                              |
| `src/services/conversations.ts` | Saved conversations. Personal providers are in `personalProviders.ts`. Only `userStorage.ts` calls the user storage of Grafana |
| `src/services/saving.ts`        | Writes the conversations one after another, also after their user went to another page                                         |
| `src/hooks/useChat.ts`          | Conversation loop; `useConversation.ts` decides when it is saved                                                               |
| `src/assistant/`                | The window on dashboards, and the links that open it                                                                           |

### The routes of the backend

All routes live under `/api/plugins/tooark-arkaiassistant-app/resources/` and require a logged-in user with an org role.

| Method | Route                             | Notes                                                                                                                                          |
| ------ | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/settings`                       | Policy summary for the current user (admin gets diagnostics)                                                                                   |
| GET    | `/providers`                      | Global providers the user may use                                                                                                              |
| POST   | `/models`                         | Model catalog, filtered by the admin allowlist                                                                                                 |
| POST   | `/chat`                           | One conversation step; returns the answer and vetted tool calls. A personal provider goes with the request, encrypted                          |
| POST   | `/me/providers/seal`              | Checks and encrypts a personal provider for the user who sends it. No route returns the API key again                                          |
| POST   | `/me/providers/test`              | Connects to a personal provider                                                                                                                |
| POST   | `/me/models/preview`              | Lists the models of a personal provider being edited, with the endpoint rules of personal providers                                            |
| POST   | `/me/conversations/seal`          | Encrypts a conversation for the user who sends it; 403 when saving is turned off. The browser stores the result in the user storage of Grafana |
| POST   | `/me/conversations/open-headers`  | Decrypts the list of saved conversations, for the user who saved them                                                                          |
| POST   | `/me/conversations/open-messages` | Decrypts the messages of one saved conversation, for the user who saved it                                                                     |
| POST   | `/admin/providers/{id}/test`      | Org Admin only                                                                                                                                 |
| POST   | `/admin/models/preview`           | Org Admin only; lists the models of a provider being edited. A stored key is reused only for the same kind and URL                             |
| GET    | `/whoami`                         | Identity diagnostics for the authorization proof; 404 unless `jsonData.diagnostics` is true                                                    |

### Add a tool

1. Declare it in `pkg/tools/tools.go`: name, description, schema and `validate`. Set `SharesData` if it returns values.
2. Implement it in `src/tools/` and register it in `src/tools/grafanaTools.ts`. Validate the arguments again.
3. When nothing matches, return something useful (what does exist) instead of an empty list. Keep the result small.
4. Add its label in `src/components/AppConfig/AppConfig.tsx`, tests on both sides, and an evaluation case.

## Releases

A version is released by a pull request, never by a tag pushed by hand:

1. Set the new version in `package.json` (webpack copies it into `plugin.json`).
2. Rename `## [Unreleased]` in both changelogs to `## [X.Y.Z] - YYYY-MM-DD`, and open a new empty `## [Unreleased]` above it.
3. Open the pull request with the title `chore(release): X.Y.Z`.

When it is merged, the release workflow runs the checks again on that commit, builds and packages the plugin, signs it when there is a Grafana access policy token, and creates the tag `vX.Y.Z` and the GitHub release with the zip and its checksum. Its last job runs in the environment `release`: where the settings of the repository ask for it, a maintainer has to approve it (**Actions → Release → Review deployments**).

The notes of the GitHub release are the `## [X.Y.Z]` section of `CHANGELOG.md`, the English changelog, copied word for word, with nothing added. `bash scripts/release.sh notes` prints them before you open the pull request.

The workflow looks at every push to `main` that changes `package.json` or `CHANGELOG.md`, and releases only when that push changed the version, or wrote the changelog section of a version that had none. Any other push publishes nothing: its release job is skipped. The first release works the same way: `package.json` already says 0.1.0, so the pull request that writes `## [0.1.0]` is the one that releases it.

A pull request that changes the version without writing its section makes the release workflow fail before it builds anything, and publishes nothing; the pull request that writes the section releases the version. To finish a run that failed halfway, start the workflow by hand (**Actions → Release → Run workflow**, on `main`).

## Community

- Questions: [SUPPORT.md](./SUPPORT.md)
- Who decides, and how to become a maintainer: [MAINTAINERS.md](./MAINTAINERS.md)
- Conduct: [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md)
- Security: [SECURITY.md](./SECURITY.md)

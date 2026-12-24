# Summary

<!--
What this pull request does and why. Reference the issue it closes.
The TITLE is what lands on main (squash merge): write it as a Conventional
Commit, e.g. "fix(tools): keep the folder of a changed dashboard".
-->

## Affected areas

- [ ] Frontend (`src/`): chat, assistant window, configuration
- [ ] Tools that read or change Grafana (`src/tools/`, `src/services/`, `pkg/tools/`)
- [ ] Backend (`pkg/`): routes, policy, providers, prompt, storage
- [ ] Translations (`src/locales/`)
- [ ] Documentation
- [ ] CI, release, dependencies

## Type of change

- [ ] `feat`: new capability
- [ ] `fix`: bug fix
- [ ] `docs`: documentation only
- [ ] `refactor` / `perf` / `test`: no behavior change for users
- [ ] `build` / `ci` / `chore`: tooling, pipeline, dependencies
- [ ] Breaking change (`!` in the title, described under "Impact")

## Impact

<!--
Who has to do something because of this change, and what: a new setting, a
removed option, a changed default, a Grafana restart. "None" is a valid answer.
-->

## Checklist

- [ ] One subject per pull request
- [ ] `pnpm check` passes locally (the pre-push hook ran it)
- [ ] Every commit is signed off (`git commit -s`), with no `Co-Authored-By` or `Claude-Session` line
- [ ] Tests cover the new behavior, or the reason there are none is stated above
- [ ] UI text goes through `t()`, and `pt-BR` and `es-ES` are translated
- [ ] English files and their `.pt-BR.md` versions say the same, or a maintainer has to translate
- [ ] `CHANGELOG.md` and `CHANGELOG.pt-BR.md` updated under `[Unreleased]` when users can see the change
- [ ] No secret, token or personal data in the diff

## Security notes

<!--
Required when the change touches a tool, a route, the prompt, a provider or
stored data. State which of the rules in CONTRIBUTING.md it touches and how
they still hold: Grafana is read with the user's own session; tools only
read; the model never writes a query for an arbitrary data source; secrets
never leave the backend in the clear; data tools are marked SharesData.
-->

### If the prompt, a tool or its output changed

- [ ] `node scripts/eval-chat.mjs --runs 5` was run before and after, and both totals are above

### If this pull request releases a version

- [ ] `package.json` names the new version
- [ ] `CHANGELOG.md` and `CHANGELOG.pt-BR.md` have the `## [X.Y.Z]` section for it

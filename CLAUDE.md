## Project knowledge

This repository contains a **Grafana plugin**. You must Read @./.config/AGENTS/instructions.md before doing changes.

## Tooark rules

- **Package manager:** pnpm only. `pnpm check` is what CI runs (lint, tests, build). `pnpm build` and `pnpm check` write to `dist/`.
- **Language in code:** names (files, functions, variables, types, properties, routes, configuration keys) are in English. Comments and in-code documentation (JSDoc, Go doc comments) are in Brazilian Portuguese. Do not translate strings: text the user sees goes through `@grafana/i18n`, and prompts, tool descriptions, log and error messages and test names stay in English.
- **Language in documents:** `README.md`, `SECURITY.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `CHANGELOG.md` and `docs/*.md` are in English, each with a `<name>.pt-BR.md` twin that changes in the same commit. `.github/`, `.config/`, the hooks in `.githooks/` and the kit scripts (`scripts/repo-policy.sh`, `scripts/install-hooks.sh`, `scripts/release.sh`) stay in English.
- **Commits:** Conventional Commits subject and `git commit -s`; `Signed-off-by` is the only authorship line, with no `Co-Authored-By` or `Claude-Session` (the hooks in `.githooks/` enforce all three). Never push to `main` or push a version tag: releases follow the steps in `CONTRIBUTING.md`.
- **Security:** the rules under "Rules that are not negotiable" in `CONTRIBUTING.md` apply to every change.

#!/usr/bin/env bash
# =============================================================================
# Tooark — git hooks installer (idempotent; Linux, macOS, WSL, Git Bash).
#
# Points git at .githooks/ and reports what is still missing on this machine
# for the repository rules: a commit identity and commit signing.
#
#   bash scripts/install-hooks.sh        (called by `make setup`)
# =============================================================================
set -euo pipefail

git rev-parse --git-dir >/dev/null 2>&1 || { echo "install-hooks: not inside a git repository" >&2; exit 1; }
cd "$(git rev-parse --show-toplevel)"

HOOKS_DIR=".githooks"
[ -d "$HOOKS_DIR" ] || { echo "install-hooks: $HOOKS_DIR/ not found" >&2; exit 1; }

if [ "$(git config --local --get core.hooksPath || true)" = "$HOOKS_DIR" ]; then
  echo "ok    core.hooksPath is already $HOOKS_DIR"
else
  git config --local core.hooksPath "$HOOKS_DIR"
  echo "ok    core.hooksPath = $HOOKS_DIR"
fi

# Windows ignores the executable bit; Git Bash runs the hooks either way.
case "${OSTYPE:-}" in
  msys* | cygwin* | win32*) ;;
  *) find "$HOOKS_DIR" scripts -maxdepth 1 -type f ! -name '*.md' ! -name '*.mjs' -exec chmod +x {} + ;;
esac

for hook in "$HOOKS_DIR"/*; do
  [ -f "$hook" ] && echo "      hook: $(basename "$hook")"
done

if [ -z "$(git config --get user.name || true)" ] || [ -z "$(git config --get user.email || true)" ]; then
  echo "todo  set your identity: git config --global user.name '...' && git config --global user.email '...'"
fi

if [ "$(git config --get commit.gpgsign || true)" = "true" ]; then
  echo "ok    commits are signed ($(git config --get gpg.format || echo openpgp))"
else
  cat <<'EOF'
todo  sign your commits (recommended everywhere, required to push to a protected branch):
        git config --global gpg.format ssh
        git config --global user.signingkey ~/.ssh/id_ed25519.pub
        git config --global commit.gpgsign true
        git config --global tag.gpgsign true
      then add the same public key on GitHub as a "Signing Key" (Settings > SSH and GPG keys).
EOF
fi

echo "ok    hooks installed. Commit with: git commit -s"

#!/usr/bin/env bash
# =============================================================================
# Tooark — repository policy, in one place.
#
# The commit rules are written here once and read by everything that enforces
# them: the commit-msg hook, the pre-push hook, the pull request checks in CI
# and the organization audit. Change the rule here and nowhere else.
#
#   repo-policy.sh get KEY [default]      value of KEY in .repo-policy
#   repo-policy.sh msg FILE               a commit message file (commit-msg hook)
#   repo-policy.sh title "TEXT"           a pull request title
#   repo-policy.sh range BASE [HEAD]      every non-merge commit in BASE..HEAD
#                                         (--dco-only: skip the subject rule;
#                                         rules 2 and 3 still apply)
#   repo-policy.sh subjects               subjects on stdin, one per line;
#                                         prints the ones that break the rule
#   repo-policy.sh coauthor-regex         prints the rule 3 pattern (the audit
#                                         reads it, so it is written only here)
#   repo-policy.sh coauthor-exempt-regex  prints the pattern of the exempt
#                                         Co-Authored-By lines (empty if none)
#
# The rules:
#   1. Conventional Commits 1.0 subject   type(scope)!: summary, 1-100 chars
#   2. DCO                                Signed-off-by: Name <email>
#      (off when .repo-policy says DCO=0)
#   3. Signed-off-by is the only          no Co-Authored-By: and no
#      authorship trailer                 Claude-Session: line, in any case.
#                                         Someone who wrote the change with
#                                         you adds their own Signed-off-by.
#      Squash merges keep the messages of the branch commits in the body of
#      the commit on main, so the hook checks every message (fixup! and
#      merge commits included) and `range` every non-merge commit of the
#      branch. A line GitHub itself adds when squashing is seen only by the
#      audit. BREAKING CHANGE: and other footers stay allowed.
#      Exempt: a Co-Authored-By of an account in COAUTHOR_EXEMPT (.repo-policy,
#      default dependabot[bot]), the line GitHub adds when a Dependabot pull
#      request is squashed. Claude-Session is never exempt.
# =============================================================================
set -uo pipefail

TYPES='feat|fix|docs|chore|refactor|test|perf|build|ci|style|revert'
CC_REGEX="^(${TYPES})(\([a-z0-9][a-z0-9._/-]*\))?!?: [^ ].{0,99}$"
DCO_REGEX='^Signed-off-by: [^<]+ <[^@ ]+@[^> ]+>$'
# Matched without regard to case. Kept free of backslashes and quotes: the
# audit puts it inside a jq string.
COAUTHOR_REGEX='^[[:space:]]*(co-authored-by|claude-session)[[:space:]]*:'

ROOT="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
POLICY_FILE="${REPO_POLICY_FILE:-$ROOT/.repo-policy}"

# Reads KEY=VALUE from .repo-policy without running the file: it is data, and a
# hook that sourced it would execute whatever a branch put there.
policy_get() {
  local key="$1" default="${2:-}" value=""
  if [ -f "$POLICY_FILE" ]; then
    value="$(sed -nE "s/^${key}=(.*)$/\1/p" "$POLICY_FILE" | tail -n1 | tr -d '\r')"
    value="${value%\"}"
    value="${value#\"}"
  fi
  printf '%s\n' "${value:-$default}"
}

dco_required() { [ "$(policy_get DCO 1)" != "0" ]; }

# coauthor_exempt_regex: the Co-Authored-By lines of the accounts in
# COAUTHOR_EXEMPT (separated by spaces). Every character that is not a letter,
# a digit, - or _ goes inside brackets, so `dependabot[bot]` is matched as
# written and the pattern stays free of backslashes and quotes, like
# COAUTHOR_REGEX. Prints nothing when the list is empty.
coauthor_exempt_regex() {
  local accounts=() account alt="" escaped i char
  read -r -a accounts <<<"$(policy_get COAUTHOR_EXEMPT 'dependabot[bot]')"
  for account in "${accounts[@]}"; do
    escaped=""
    for ((i = 0; i < ${#account}; i++)); do
      char="${account:i:1}"
      case "$char" in
        [A-Za-z0-9_-]) escaped+="$char" ;;
        *) escaped+="[$char]" ;;
      esac
    done
    alt+="${alt:+|}$escaped"
  done
  [ -n "$alt" ] || return 0
  printf '%s\n' "^[[:space:]]*co-authored-by[[:space:]]*:[[:space:]]*($alt)[[:space:]]*(<|$)"
}

# has_coauthor: the message on stdin carries a line that rule 3 refuses.
has_coauthor() {
  local lines exempt
  lines="$(grep -Ei "$COAUTHOR_REGEX" || true)"
  [ -n "$lines" ] || return 1
  exempt="$(coauthor_exempt_regex)"
  [ -z "$exempt" ] || lines="$(printf '%s\n' "$lines" | grep -Eiv "$exempt" || true)"
  [ -n "$lines" ]
}

explain_coauthor() {
  {
    echo "  Signed-off-by is the only authorship line: drop Co-Authored-By and Claude-Session."
    echo "  Claude Code: .claude/settings.json with \"attribution\": {\"commit\": \"\", \"pr\": \"\", \"sessionUrl\": false}"
  } >&2
}

subject_ok() { printf '%s' "$1" | grep -Eq "$CC_REGEX"; }

explain_subject() {
  {
    echo "  expected: <type>(<scope>)!: <summary>     scope and ! are optional"
    echo "  types:    ${TYPES//|/, }"
    echo "  scope:    lowercase letters, digits, . _ / -     summary: 1-100 characters"
    echo "  examples: feat(api): add request tabs"
    echo "            fix(web)!: drop the legacy login route"
  } >&2
}

cmd_msg() {
  local file="${1:?usage: repo-policy.sh msg FILE}" content subject
  [ -f "$file" ] || { echo "repo-policy: no such message file: $file" >&2; return 2; }
  # `git commit -v` appends the diff below a scissors line; none of it is part
  # of the message, and a context line of it could look like a trailer.
  content="$(sed -n '/^# -* >8 -*$/q;p' "$file" | grep -v '^#' || true)"
  subject="$(printf '%s\n' "$content" | sed '/^[[:space:]]*$/d' | head -n1)"
  [ -n "$subject" ] || { echo "repo-policy: empty commit message" >&2; return 1; }

  # Before the early return below: the body of a merge or fixup! commit also
  # reaches main inside the squash message.
  if printf '%s\n' "$content" | has_coauthor; then
    echo "repo-policy: the message has a Co-Authored-By or Claude-Session line" >&2
    explain_coauthor
    return 1
  fi

  case "$subject" in
    # Written by git itself; the branch is squashed when it is merged.
    "Merge "* | "fixup! "* | "squash! "* | "amend! "*) return 0 ;;
    "Revert \""*) ;;
    *)
      if ! subject_ok "$subject"; then
        echo "repo-policy: the subject is not a Conventional Commit: $subject" >&2
        explain_subject
        return 1
      fi
    ;;
  esac

  if dco_required && ! printf '%s\n' "$content" | grep -Eq "$DCO_REGEX"; then
    {
      echo "repo-policy: missing 'Signed-off-by: Name <email>' (Developer Certificate of Origin)"
      echo "  use: git commit -s          fix the last commit: git commit --amend -s --no-edit"
    } >&2
    return 1
  fi
}

cmd_title() {
  local title="${1:?usage: repo-policy.sh title \"TEXT\"}"
  if subject_ok "$title"; then
    echo "ok: $title"
    return 0
  fi
  echo "repo-policy: the title is not a Conventional Commit: $title" >&2
  explain_subject
  return 1
}

cmd_range() {
  local dco_only=0 base head sha short subject failures=0 checked=0
  if [ "${1:-}" = "--dco-only" ]; then
    dco_only=1
    shift
  fi
  base="${1:?usage: repo-policy.sh range [--dco-only] BASE [HEAD]}"
  head="${2:-HEAD}"
  git rev-parse --verify --quiet "$base^{commit}" >/dev/null ||
    { echo "repo-policy: base $base not found (fetch it first)" >&2; return 2; }

  for sha in $(git rev-list --no-merges "$base..$head"); do
    checked=$((checked + 1))
    short="$(git rev-parse --short "$sha")"
    subject="$(git log -1 --format=%s "$sha")"
    local problems=()

    if [ "$dco_only" -eq 0 ]; then
      case "$subject" in
        "Revert \""* | "fixup! "* | "squash! "* | "amend! "*) ;;
        *) subject_ok "$subject" || problems+=("subject is not a Conventional Commit") ;;
      esac
    fi
    if dco_required && ! git log -1 --format=%B "$sha" | grep -Eq "$DCO_REGEX"; then
      problems+=("missing Signed-off-by (git rebase --signoff $base)")
    fi
    # Outside the --dco-only switch: the pull request check must see it.
    if git log -1 --format=%B "$sha" | has_coauthor; then
      problems+=("Co-Authored-By or Claude-Session line (reword the commit: git rebase -i $base)")
    fi

    if [ "${#problems[@]}" -eq 0 ]; then
      printf '  PASS  %s  %s\n' "$short" "$subject"
    else
      failures=$((failures + 1))
      local problem
      for problem in "${problems[@]}"; do
        printf '  FAIL  %s  %s -- %s\n' "$short" "$subject" "$problem"
        [ -n "${GITHUB_ACTIONS:-}" ] && printf '::error::%s %s: %s\n' "$short" "$subject" "$problem"
      done
    fi
  done

  printf '%d commit(s) checked, %d failed\n' "$checked" "$failures"
  [ "$failures" -eq 0 ]
}

cmd_subjects() {
  local line failures=0
  while IFS= read -r line || [ -n "$line" ]; do
    [ -n "$line" ] || continue
    case "$line" in "Revert \""*) continue ;; esac
    if ! subject_ok "$line"; then
      printf '%s\n' "$line"
      failures=$((failures + 1))
    fi
  done
  [ "$failures" -eq 0 ]
}

case "${1:-}" in
  get) shift; policy_get "${1:?usage: repo-policy.sh get KEY [default]}" "${2:-}" ;;
  msg) shift; cmd_msg "$@" ;;
  title) shift; cmd_title "$@" ;;
  range) shift; cmd_range "$@" ;;
  subjects) cmd_subjects ;;
  coauthor-regex) printf '%s\n' "$COAUTHOR_REGEX" ;;
  coauthor-exempt-regex) coauthor_exempt_regex ;;
  *)
    echo "usage: repo-policy.sh get KEY [default] | msg FILE | title TEXT | range [--dco-only] BASE [HEAD] | subjects | coauthor-regex | coauthor-exempt-regex" >&2
    exit 2
  ;;
esac

#!/usr/bin/env bash
# =============================================================================
# Tooark — publishes the release the version file names (classes A, B and C).
#
# Class B: a release is the version file reaching the default branch. The
# release workflow runs this on every push there that touches the file, and
# nobody pushes a version tag by hand.
#
#   release.sh plan      says what there is to do; in a workflow it also writes
#                        version, tag and state to $GITHUB_OUTPUT
#   release.sh publish   creates the release and its tag, then moves the
#                        floating tags (when FLOATING_TAGS=1)
#   release.sh notes     prints the notes the release of this version gets
#                        from the changelog; nothing when it has no section
#
# Classes A and C: the tag arrives first (pushed by semantic-release or by the
# maintainer) and the workflow publishes it.
#
#   release.sh verify-tag TAG    the tag names the version in the version file,
#                                sits on the default branch and has its notes
#   release.sh publish-tag TAG   verify-tag, then the release and floating tags
#
# The state `plan` reports, for the tag TAG_PREFIX + version:
#
#   published   the tag and its release exist      nothing is released
#   new         neither exists                     this commit is tagged and
#                                                  released
#   tagged      the tag exists, the release not    the tag is released as it
#                                                  is, if it is this commit
#
# A version tag is never moved and never recreated, and a version is only cut
# from a commit that is on the default branch. `plan` and `verify-tag` only
# read, so they are safe to run from a clone.
#
# Settings come from the environment, then from .repo-policy, then a default:
#   VERSION_FILE (VERSION)   VERSION_KEY ()   TAG_PREFIX (v)
#   FLOATING_TAGS (0)        CHANGELOG_FILE (CHANGELOG.md)   DEFAULT_BRANCH (main)
#   GENERATE_NOTES (1)
# A monorepo with one version line per package calls this once per package:
#   VERSION_FILE=packages/shell/package.json TAG_PREFIX=shell-v \
#   CHANGELOG_FILE=packages/shell/CHANGELOG.md bash scripts/release.sh publish
#
# Needs git, and gh authenticated for the repository of the clone.
# =============================================================================
set -euo pipefail

cd "$(dirname "$0")/.."

REMOTE="${RELEASE_REMOTE:-origin}"

die() {
  # The annotation is what shows up on the summary page of a workflow run.
  if [ -n "${GITHUB_ACTIONS:-}" ]; then
    printf '::error::%s\n' "$*"
  fi
  printf 'release: %s\n' "$*" >&2
  exit 1
}

# -----------------------------------------------------------------------------
# conf KEY DEFAULT: the environment wins, then the line of .repo-policy (even
# when it is empty: "CHANGELOG_FILE=" turns the changelog off), then DEFAULT.
# -----------------------------------------------------------------------------
conf() {
  local key="$1" default="$2"
  if [ -n "${!key+set}" ]; then
    printf '%s' "${!key}"
  elif [ -f .repo-policy ] && grep -q "^${key}=" .repo-policy; then
    sed -nE "s/^${key}=(.*)$/\1/p" .repo-policy | tail -n1 | tr -d '\r"'
  else
    printf '%s' "$default"
  fi
}

VERSION_FILE="$(conf VERSION_FILE VERSION)"
VERSION_KEY="$(conf VERSION_KEY "")"
TAG_PREFIX="$(conf TAG_PREFIX v)"
FLOATING_TAGS="$(conf FLOATING_TAGS 0)"
CHANGELOG_FILE="$(conf CHANGELOG_FILE CHANGELOG.md)"
DEFAULT_BRANCH="$(conf DEFAULT_BRANCH main)"
GENERATE_NOTES="$(conf GENERATE_NOTES 1)"

SEMVER='^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z][0-9A-Za-z.-]*)?$'

# -----------------------------------------------------------------------------
# Prints the version a file declares. JSON: the first "version" key (the one
# of the package itself in a package.json). MSBuild: <Version>. Anything else:
# the VERSION_KEY= line, or the first line that is not blank or a comment.
# -----------------------------------------------------------------------------
read_version() {
  local file="$1"

  case "$file" in
    *.json)
      sed -nE 's/^[[:space:]]*"version"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' "$file" | head -n1
    ;;
    *.props | *.csproj | *.targets)
      sed -nE 's/.*<Version>([^<]+)<\/Version>.*/\1/p' "$file" | head -n1
    ;;
    *)
      if [ -n "$VERSION_KEY" ]; then
        sed -nE "s/^${VERSION_KEY}=(.*)$/\1/p" "$file" | head -n1
      else
        grep -vE '^[[:space:]]*(#|$)' "$file" | head -n1
      fi
    ;;
  esac | tr -d '\r[:space:]'
}

# -----------------------------------------------------------------------------
# Prints the commit a tag of the remote points at; nothing when it has no such
# tag. An annotated tag is listed twice, the second time peeled to its commit
# (refs/tags/<tag>^{}), and that is the line that counts.
# -----------------------------------------------------------------------------
remote_tag_commit() {
  local listing
  listing="$(git ls-remote --tags "$REMOTE" "refs/tags/$1" "refs/tags/$1^{}")"
  awk 'NF { commit = $1 } END { if (commit != "") print commit }' <<<"$listing"
}

# -----------------------------------------------------------------------------
# Tells whether GitHub has a release for a tag. Only a 404 means it has none:
# any other failure stops the run, because "could not ask" read as "not
# released" would go on to publish.
# -----------------------------------------------------------------------------
release_exists() {
  local answer

  if answer="$(gh api "repos/{owner}/{repo}/releases/tags/$1" --jq .tag_name 2>&1)"; then
    return 0
  fi
  if [[ $answer == *"HTTP 404"* ]]; then
    return 1
  fi

  die "could not look up the release of $1: $answer"
}

# -----------------------------------------------------------------------------
# Prints the body of the changelog section of a version, without the blank
# lines around it. The section ends at the next version heading or at the link
# definitions that close the file. "### [X.Y.Z]" counts too: it is how
# semantic-release heads a patch. Nothing when there is no changelog.
# -----------------------------------------------------------------------------
changelog_section() {
  [ -n "$CHANGELOG_FILE" ] && [ -f "$CHANGELOG_FILE" ] || return 0
  awk -v heading="## [$1]" -v patch="### [$1]" '
    index($0, heading) == 1 || index($0, patch) == 1 { found = 1; next }
    found && (/^###? \[/ || /^\[[^]]+\]: /) { exit }
    !found { next }
    /^[[:space:]]*$/ { blank++; next }
    {
      if (printed) { for (; blank > 0; blank--) print "" }
      blank = 0
      print
      printed = 1
    }
  ' "$CHANGELOG_FILE"
}

# A repository that keeps a changelog releases nothing without its section:
# a release that says nothing tells consumers nothing about what to act on.
require_notes() {
  [ -n "$CHANGELOG_FILE" ] && [ -f "$CHANGELOG_FILE" ] || return 0
  [ -n "$(changelog_section "$version")" ] ||
    die "$CHANGELOG_FILE has no '## [$version]' section, or an empty one; write it before releasing"
}

[ -f "$VERSION_FILE" ] || die "version file '$VERSION_FILE' not found (VERSION_FILE in .repo-policy)"
version="$(read_version "$VERSION_FILE" || true)"
[[ $version =~ $SEMVER ]] || die "version '$version' in $VERSION_FILE is not MAJOR.MINOR.PATCH[-prerelease]"
tag="${TAG_PREFIX}${version}"
commit="${GITHUB_SHA:-$(git rev-parse HEAD)}"
prerelease=""
[[ $version == *-* ]] && prerelease=1

# -----------------------------------------------------------------------------
# Sets `state`, and refuses what no later step could put right.
# -----------------------------------------------------------------------------
plan() {
  local tag_commit
  tag_commit="$(remote_tag_commit "$tag")"

  if release_exists "$tag"; then
    state="published"
    echo "$tag is already released; nothing to publish"
  elif [ -z "$tag_commit" ]; then
    state="new"
    echo "$tag does not exist yet; ${commit:0:12} is to be tagged and released"
  elif [ "$tag_commit" = "$commit" ]; then
    state="tagged"
    echo "$tag exists on this commit without a release; the release is to be created on it"
  else
    die "$tag exists on ${tag_commit:0:12} without a release, and this run is on ${commit:0:12}." \
      "A version tag is never moved: publish it by hand with" \
      "'gh release create $tag --verify-tag', or name a new version in $VERSION_FILE"
  fi

  [ "$state" = "published" ] || require_notes
}

# -----------------------------------------------------------------------------
# Points <prefix>MAJOR and <prefix>MAJOR.MINOR at the release, each only when
# the release is the newest of that line: 1.4.1 released after 1.5.0 moves
# v1.4 and leaves v1 where it is. A pre-release moves nothing.
# -----------------------------------------------------------------------------
move_floating_tags() {
  local released listing versions esc major minor alias pattern newest current
  [ "$FLOATING_TAGS" = "1" ] || return 0

  if [ -n "$prerelease" ]; then
    echo "$tag is a pre-release; the floating tags stay where they are"
    return 0
  fi

  released="$(remote_tag_commit "$tag")"
  [ -n "$released" ] || die "$tag is not on $REMOTE after the release was created"

  esc="$(printf '%s' "$TAG_PREFIX" | sed 's/[][\.*^$/]/\\&/g')"
  listing="$(git ls-remote --tags --refs "$REMOTE" "refs/tags/${TAG_PREFIX}*")"
  versions="$(awk '{ sub(".*refs/tags/", ""); print }' <<<"$listing" |
    grep -E "^${esc}[0-9]+\.[0-9]+\.[0-9]+$" || true)"

  major="${version%%.*}"
  minor="${version#*.}"
  minor="${minor%%.*}"

  for alias in "${TAG_PREFIX}${major}" "${TAG_PREFIX}${major}.${minor}"; do
    if [ "$alias" = "${TAG_PREFIX}${major}" ]; then
      pattern="^${esc}${major}\.[0-9]+\.[0-9]+$"
    else
      pattern="^${esc}${major}\.${minor}\.[0-9]+$"
    fi

    newest="$(grep -E "$pattern" <<<"$versions" | sort -V | tail -n1 || true)"
    if [ "$newest" != "$tag" ]; then
      echo "$alias stays where it is: $newest is newer than $tag"
      continue
    fi

    current="$(remote_tag_commit "$alias")"
    if [ "$current" = "$released" ]; then
      echo "$alias already points at $tag"
      continue
    fi

    echo "moving $alias -> $tag"
    git push --force "$REMOTE" "$released:refs/tags/$alias"
  done
}

# -----------------------------------------------------------------------------
# create_release ARGS...: the release notes open with the changelog section and
# --generate-notes appends the list of merged pull requests. GENERATE_NOTES=0
# leaves that list out: the notes are the changelog section, word for word
# (and empty in a repository that keeps no changelog).
# -----------------------------------------------------------------------------
create_release() {
  local notes generate=""
  [ "$GENERATE_NOTES" = "0" ] || generate=1
  notes="$(mktemp)"
  # Expanded now, on purpose: `notes` is local and gone by the time the trap runs.
  # shellcheck disable=SC2064
  trap "rm -f '$notes'" EXIT
  changelog_section "$version" >"$notes"

  if ! gh release create "$tag" "$@" --title "$tag" --notes-file "$notes" \
    ${generate:+--generate-notes} ${prerelease:+--prerelease}; then
    die "could not create the release $tag. If GitHub answered with a repository rule" \
      "violation, a tag ruleset does not let this workflow create $tag"
  fi

  echo "released $tag"
}

# -----------------------------------------------------------------------------
# A version is only cut from the default branch: a commit on a side branch
# never went through a pull request, whatever started the run.
# -----------------------------------------------------------------------------
require_on_default_branch() {
  local what="$1" sha="$2"
  git rev-parse --verify --quiet "refs/remotes/$REMOTE/$DEFAULT_BRANCH" >/dev/null ||
    die "$REMOTE/$DEFAULT_BRANCH is not in this clone (fetch with full history: fetch-depth 0)"
  git merge-base --is-ancestor "$sha" "refs/remotes/$REMOTE/$DEFAULT_BRANCH" ||
    die "$what (${sha:0:12}) is not on $DEFAULT_BRANCH: a version is only cut from there"
}

publish() {
  plan
  [ "$state" = "published" ] || require_on_default_branch "this commit" "$commit"

  if [ "$state" = "new" ]; then
    # --target makes GitHub create the tag with the release, in one request.
    create_release --target "$commit"
  elif [ "$state" = "tagged" ]; then
    create_release --verify-tag
  fi

  move_floating_tags
}

# -----------------------------------------------------------------------------
# Classes A and C: the tag that was pushed must be the one the tree declares,
# and must sit on the default branch. A tag on a side branch would publish
# code that never went through a pull request.
# -----------------------------------------------------------------------------
verify_tag() {
  local pushed="${1:?usage: release.sh verify-tag TAG}" tag_commit
  [ "$pushed" = "$tag" ] ||
    die "the tag $pushed does not match $VERSION_FILE, which declares $tag"

  tag_commit="$(git rev-parse --verify --quiet "refs/tags/$pushed^{commit}" || true)"
  [ -n "$tag_commit" ] || die "the tag $pushed is not in this clone (fetch the tags first)"
  require_on_default_branch "the tag $pushed" "$tag_commit"

  require_notes
  echo "$pushed matches $VERSION_FILE and is on $DEFAULT_BRANCH"
}

publish_tag() {
  verify_tag "$@"

  if release_exists "$tag"; then
    echo "$tag is already released"
  else
    create_release --verify-tag
  fi

  move_floating_tags
}

case "${1:-}" in
  plan)
    plan
    if [ -n "${GITHUB_OUTPUT:-}" ]; then
      printf 'version=%s\ntag=%s\nstate=%s\n' "$version" "$tag" "$state" >>"$GITHUB_OUTPUT"
    fi
  ;;
  publish) publish ;;
  notes) changelog_section "$version" ;;
  verify-tag) shift; verify_tag "$@" ;;
  publish-tag) shift; publish_tag "$@" ;;
  *)
    echo "usage: $0 plan | publish | notes | verify-tag TAG | publish-tag TAG" >&2
    exit 2
  ;;
esac

#!/usr/bin/env bash
# Compares the migration ids of HEAD with the built commit of every published release.
# The published releases are the record of what users run, so a draft does not count, and
# a release with partial assets does. Needs GH_TOKEN, GITHUB_REPOSITORY and an origin remote.
# Usage: bash scripts/check-released-migration-ids.sh
set -euo pipefail
shopt -s inherit_errexit

work="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/released-migration-ids.XXXXXX")"
trap 'rm -rf "$work"' EXIT

# --paginate reads every page, so the list holds every release and not only the newest ones.
gh api --paginate "repos/$GITHUB_REPOSITORY/releases?per_page=100" \
  --jq '.[] | select(.draft | not) | .tag_name' > "$work/release-tags.txt"
if [[ ! -s "$work/release-tags.txt" ]]; then
  echo "::notice::The repository has no published release. The migration id check has no base."
  exit 0
fi

git ls-remote --tags origin > "$work/tag-refs.txt"
node scripts/check-migration-ids.mjs --release-tags "$work/release-tags.txt" \
  --tag-refs "$work/tag-refs.txt" > "$work/bases.txt"
mapfile -t bases < "$work/bases.txt"
echo "Published releases: $(wc -l < "$work/release-tags.txt"). Distinct built commits: ${#bases[@]}."

# Fetch only the commits that are missing. A depth-1 fetch makes a full clone shallow, and
# every worktree that shares it, so only a clone that is already shallow uses one.
missing=()
for base in "${bases[@]}"; do GIT_NO_LAZY_FETCH=1 git cat-file -e "$base^{commit}" 2>/dev/null || missing+=("$base"); done
if (( ${#missing[@]} > 0 )); then
  if [[ "$(git rev-parse --is-shallow-repository)" == true ]]; then
    git fetch --no-tags --depth=1 origin "${missing[@]}"
  else
    git fetch --no-tags origin "${missing[@]}"
  fi
fi
args=()
for base in "${bases[@]}"; do args+=(--base "$base"); done
node scripts/check-migration-ids.mjs --released-base "${args[@]}" --head HEAD

#!/usr/bin/env bash
set -euo pipefail

TAG="${1:-}"
REPO="${2:-${GITHUB_REPOSITORY:-chenlcme/file-preview}}"
CHANGELOG="${3:-CHANGELOG.md}"

if [[ -z "$TAG" ]]; then
  echo "usage: $0 <tag> [owner/repo] [changelog-path]" >&2
  exit 1
fi

VERSION="${TAG#v}"

extract_changelog() {
  local file="$1"
  local ver="$2"
  [[ -f "$file" ]] || return 0
  awk -v ver="$ver" '
    BEGIN { in_section = 0 }
    /^##[[:space:]]+/ {
      if (in_section) {
        exit
      }
      heading = $0
      sub(/^##[[:space:]]+/, "", heading)
      sub(/^\[/, "", heading)
      sub(/^v/, "", heading)
      sub(/\].*$/, "", heading)
      sub(/[[:space:]].*$/, "", heading)
      if (heading == ver) {
        in_section = 1
        next
      }
    }
    in_section {
      if ($0 ~ /^\[[^]]+\]:[[:space:]]+/) {
        exit
      }
      print
    }
  ' "$file" | awk '
    { lines[NR] = $0 }
    END {
      start = 1
      while (start <= NR && lines[start] ~ /^[[:space:]]*$/) start++
      end = NR
      while (end >= start && lines[end] ~ /^[[:space:]]*$/) end--
      for (i = start; i <= end; i++) print lines[i]
    }
  '
}

PREV_TAG=""
if git rev-parse -q --verify "refs/tags/${TAG}" >/dev/null 2>&1; then
  PREV_TAG="$(git describe --tags --abbrev=0 --match "v*" "${TAG}^" 2>/dev/null || true)"
else
  PREV_TAG="$(git describe --tags --abbrev=0 --match "v*" HEAD 2>/dev/null || true)"
fi

NOTES="$(extract_changelog "$CHANGELOG" "$VERSION")"

if [[ -z "$NOTES" ]]; then
  RANGE="$TAG"
  if ! git rev-parse -q --verify "refs/tags/${TAG}" >/dev/null 2>&1; then
    RANGE="HEAD"
  fi
  if [[ -n "$PREV_TAG" ]]; then
    RANGE="${PREV_TAG}..${RANGE}"
  fi
  COMMITS="$(git log --no-merges --pretty=format:'- %s (%h)' "$RANGE" 2>/dev/null || true)"
  if [[ -n "$COMMITS" ]]; then
    NOTES="$(printf '### Changes\n\n%s' "$COMMITS")"
  else
    NOTES="Release ${TAG}."
  fi
fi

printf '%s\n' "$NOTES"
if [[ -n "$PREV_TAG" && "$NOTES" != *"/compare/"* ]]; then
  printf '\n**Full Changelog**: https://github.com/%s/compare/%s...%s\n' "$REPO" "$PREV_TAG" "$TAG"
fi

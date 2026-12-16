#!/usr/bin/env bash
# Does a push to main change anything this self-CI lane reads?
#
# Usage: self-ci-push-salience.sh <lane>
# Reads GITHUB_EVENT_NAME and GITHUB_EVENT_PATH. Prints exactly one line,
# `run=true` or `run=false`, on stdout. Never exits non-zero on its own.
#
# WHY. Every pull request into main already ran these lanes on its merge
# commit, so a post-merge push run repeats work unless the push changed what
# the lane reads. Owner decision (cms-platform#1271, decision 1, and the fleet
# audit's "limit the post-merge runs", 2026-12-14): keep the push runs, gate
# them on salient paths.
#
# SCOPE. Push events ONLY. Anything else, a pull request above all, answers
# `run=true` before reading a byte: the six lanes publish REQUIRED contexts,
# and decision 2 is "no change to required checks". The skip is step-level
# inside each job, so a skipped push run still reports success.
#
# FAIL-SAFE, the same rules as self-fixture-e2e.yml's push gate: an unknown
# lane, a missing or non-40-hex SHA, an all-zero SHA (a new branch), a commit
# that cannot be fetched, a failed diff and an empty diff all answer
# `run=true`. A wrong `true` costs minutes; a wrong `false` skips a check.
#
# node-unit-lints is deliberately NOT a lane here: its lints read the whole
# tree (AGENTS.md, docs/, every workflow), so no path list can stand for it.
set -uo pipefail

lane="${1:-}"
say() { printf 'run=%s\n' "$1"; exit 0; }

[ "${GITHUB_EVENT_NAME:-}" = "push" ] || say true
[ -n "${GITHUB_EVENT_PATH:-}" ] && [ -f "$GITHUB_EVENT_PATH" ] || say true

# Each lane's allow-list: a path that matches makes the lane salient.
case "$lane" in
  actionlint)        lane_re='^\.github/|^examples/site/\.github/' ;;
  ruby-theme-specs)  lane_re='^theme/|^scripts/|^e2e/fixture-site|^examples/|^Gemfile' ;;
  plugin-validate)   lane_re='^plugin\.json$|^\.claude-plugin/|^skills/|^commands/|^agents/|^hooks/|^\.mcp\.json$' ;;
  cfn-lint)          lane_re='^infrastructure/|^oauth-proxy/|^analytics-api/' ;;
  python-unit-tests) lane_re='^scripts/|^oauth-proxy/|^analytics-api/|^infrastructure/analytics/|^skills/|^docs/skill-impact\.md$|^\.github/|^examples/site/\.github/|requirements[^/]*\.txt$' ;;
  *) say true ;;
esac
# Salient for every lane: the workflow that runs them, its composite actions,
# and this script.
always_re='^\.github/workflows/self-ci\.yml$|^\.github/actions/|^scripts/self-ci-push-salience\.sh$'

before="$(jq -r '.before // empty' "$GITHUB_EVENT_PATH" 2>/dev/null)" || say true
after="$(jq -r '.after // empty' "$GITHUB_EVENT_PATH" 2>/dev/null)" || say true
[[ "$before" =~ ^[0-9a-f]{40}$ && "$after" =~ ^[0-9a-f]{40}$ ]] || say true
[[ "$before" =~ ^0+$ || "$after" =~ ^0+$ ]] && say true

# The lanes check out shallow; fetch either end only if it is missing.
for c in "$before" "$after"; do
  if ! git cat-file -e "${c}^{commit}" 2>/dev/null; then
    git fetch --quiet --no-tags --depth=1 origin "$c" 2>/dev/null || say true
  fi
done

changed="$(git diff --name-only --no-renames "$before" "$after" 2>/dev/null)" || say true
[ -n "$changed" ] || say true

while IFS= read -r f; do
  if [[ "$f" =~ $always_re || "$f" =~ $lane_re ]]; then say true; fi
done <<<"$changed"
say false

#!/usr/bin/env bash
# Narrow the visual-regression screenshot run to pages this pull request
# changes. Run from the SITE checkout root by visual-regression.yml, after
# "Detect changed pages":
#
#   bash .cms-platform/scripts/visual-regression-prefilter.sh \
#     <page-changes.json> <work-dir>
#
# Builds the site at HEAD and at the merge base with origin/main, both with
# one Jekyll `time:` (now, taken once: a fixed past date would hide every
# post dated after it on a site without `future: true`), then lets e2e/build-identical-pages.js move
# every page whose built HTML did not change out of the capture lists. Why,
# and what counts as "did not change": that file's header.
#
# Any failure exits non-zero BEFORE page-changes.json is rewritten (the node
# step writes it atomically, last), so the caller's fallback is the old
# behavior: every page is captured.
set -euo pipefail
# A permanent failure would otherwise look like the old behavior and cost
# minutes on every run unnoticed (the caller's step is continue-on-error).
trap 'echo "::warning title=visual-regression prefilter::failed at line ${LINENO}; capturing every page"' ERR

changes_json="$1"
work_dir="$2"
site_root="$PWD"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

rm -rf "$work_dir"
mkdir -p "$work_dir"
fixed_time="$work_dir/fixed-time.yml"
printf 'time: "%s"\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >"$fixed_time"

base_sha="$(git merge-base origin/main HEAD)"
echo "[visreg-prefilter] merge base ${base_sha}"
git worktree add --detach --quiet "$work_dir/base-src" "$base_sha"
trap 'git -C "$site_root" worktree remove --force "$work_dir/base-src" || echo "[visreg-prefilter] worktree cleanup failed" >&2' EXIT

# HEAD: same gems as the real build ("Build Jekyll site").
bundle exec jekyll build --quiet \
  --config "_config.yml,${fixed_time}" \
  --destination "$work_dir/head-site"

# Merge base: its OWN Gemfile.lock, so a theme-gem bump is compared against
# the old gem. Gems already installed by setup-ruby are reused through the
# shared BUNDLE_PATH (setup-ruby's `path` is <site>/vendor/bundle); only a
# changed gem (usually the theme) is fetched.
(
  cd "$work_dir/base-src"
  export BUNDLE_GEMFILE="$work_dir/base-src/Gemfile"
  export BUNDLE_PATH="${BUNDLE_PATH:-${site_root}/vendor/bundle}"
  # setup-ruby's deployment mode lives in <site>/.bundle/config, which the
  # worktree lacks: never re-resolve the merge base's lockfile.
  export BUNDLE_FROZEN=true
  bundle install --quiet
  bundle exec jekyll build --quiet \
    --config "_config.yml,${fixed_time}" \
    --destination "$work_dir/base-site"
)

node "$here/../e2e/build-identical-pages.js" \
  "$changes_json" "$work_dir/head-site" "$work_dir/base-site"

# Both builds are complete and compared: the screenshot step may serve them
# (e2e/visreg-sides.js). Without this marker it falls back to _site vs
# production.
touch "$work_dir/ready"

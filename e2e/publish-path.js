// @lane: local — pure data + decision; no browser, no network, no fs
/*
 * Which cms-platform paths can change what a site's real-prod loop tests.
 *
 * A platform bump push runs the host loop (cms-recursion-churn.js, BUMP_LOOP):
 * it loads the production admin, publishes, deletes and checks the live URL.
 * When every platform file that changed between the site's old and new
 * platform_ref is OFF that path (docs, skills, release bookkeeping, unit
 * lints, workflows the site never runs, infrastructure a bump does not
 * deploy), the loop would test exactly the code it tested last time, so the
 * bump skips it (Dec 18 2026 decision: batched bumps skip the loop when no
 * release in the batch touched the publish path).
 *
 * The list is an ALLOW-list of what is off the path. Anything not named here
 * is on the path, so a new directory or file type runs the loop until someone
 * decides otherwise. A wrong "on path" costs one loop run; a wrong "off path"
 * ships an untested publish break, so every doubt resolves to "on path".
 */
"use strict";

// Directories (repo-relative prefixes) whose files a bump never puts in front
// of the loop. Each line says why.
const OFF_PATH_DIRS = [
  "docs/", //                       prose
  "skills/", //                     agent skills, shipped through the marketplace, not the gem
  ".claude-plugin/", //             plugin manifest
  ".githooks/", //                  local git hooks
  ".agent-checks/", //              commit-time checks
  "examples/", //                   the scaffold's example site, not a consumer
  "scaffold/", //                   the new-site generator
  "theme/spec/", //                 Ruby theme specs, excluded from the gem
  "scripts/skill_gates/", //        skill-change gates (self CI)
  "scripts/cross_post/", //         cross-post.yml, runs after publish, not in the loop
  "scripts/media_discovery/", //    media-discovery.yml
  "scripts/analytics_modules/", //  analytics stacks, deployed by analytics-stacks.yml
  "scripts/analytics_rollup/", //   analytics-rollup.yml
  "scripts/analytics_stacks/", //   analytics-stacks.yml
  "analytics-api/", //              analytics stack code
  "infrastructure/", //             CloudFormation, deployed by hand or its own workflow, never by a bump
  "oauth-proxy/", //                deployed by hand (a release does not deploy it)
  ".github/ISSUE_TEMPLATE/",
  ".github/rulesets/", //           repo settings for THIS repo
];

// Exact files that are off the path.
const OFF_PATH_FILES = new Set([
  "LICENSE",
  ".gitignore",
  "plugin.json", //                    plugin manifest (changes every release)
  "skills.lock",
  "repo-settings.yml", //              settings for THIS repo
  ".github/dependabot.yml",
  ".github/scheduler.yml", //          THIS repo's crons
  ".github/fleet-contributor-rules.md",
  ".github/CODEOWNERS",
  ".github/pull_request_template.md",
  // Platform-only workflows: no consumer calls them, so a site's loop never
  // runs their code.
  ".github/workflows/release.yml",
  ".github/workflows/release-candidates.yml",
  ".github/workflows/site-bump-when-quiet.yml",
  ".github/workflows/repo-settings-apply.yml",
  ".github/workflows/repo-settings-audit.yml",
  ".github/workflows/repo-settings-pat-verify.yml",
]);

// THIS repo's own CI (self-ci.yml, self-fixture-e2e.yml, ...).
const SELF_WORKFLOW = /^\.github\/workflows\/self-[^/]+\.ya?ml$/;

// A pure-fs unit lint (`e2e/<name>.test.js`, the node-unit-lints lane). The
// loops run `*.spec.js` files and the helpers they require, never these.
const UNIT_LINT = /^e2e\/[^/]+\.test\.js$/;

// Markdown is prose everywhere except where it is site input: the theme gem
// (a layout or page could be .md) and the e2e fixture sites.
function isOffPathMarkdown(p) {
  return /\.md$/i.test(p) && !p.startsWith("theme/") && !/^e2e\/fixture-site/.test(p);
}

// Is this one repo-relative cms-platform path off the publish path?
function isOffPublishPath(p) {
  if (typeof p !== "string" || p === "" || p.includes("..")) return false;
  return (
    OFF_PATH_FILES.has(p) ||
    OFF_PATH_DIRS.some((d) => p.startsWith(d)) ||
    SELF_WORKFLOW.test(p) ||
    UNIT_LINT.test(p) ||
    isOffPathMarkdown(p)
  );
}

// Does a platform diff touch the publish path? `files` is the list of changed
// cms-platform paths between the old and new platform_ref. Anything that is
// not a non-empty array of strings counts as touching it (fail open: run).
function touchesPublishPath(files) {
  if (!Array.isArray(files) || files.length === 0) return true;
  return files.some((p) => !isOffPublishPath(p));
}

module.exports = { OFF_PATH_DIRS, OFF_PATH_FILES, isOffPublishPath, touchesPublishPath };

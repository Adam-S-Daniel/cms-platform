# Fleet caller currency (#424)

How a repo that calls `scheduled-run-health.yml` stays on a current platform release
without a human. Read it before changing that reusable's checkout,
`scripts/check-platform-currency.js`, a fleet caller's `with:` block, or a fleet repo's
Dependabot `ignore` for cms-platform. The pin-agreement lint this builds on:
`docs/PIN-CONSISTENCY.md` ("Pin AGREEMENT").

## The problem

`platform-bump.yml` moves the two consumers; nothing moved the seven fleet repos that
also call `scheduled-run-health.yml`. On 2026-09-15 six sat 20 releases behind, and
GHA-bench was **half-bumped** (`uses:@v0.1.106`, `platform_ref: v0.1.87`): the new
workflow passed flags the old script silently ignored, so #313's lane never ran and the
job reported green. Three defects stack, each enough alone:

1. **A caller named the version twice** (`uses:@` and `platform_ref:`); Dependabot moves
   only the first (#283).
2. **In most fleet repos nothing moves the pin**: an unscoped cms-platform `ignore`
   copied from the consumers, no `dependabot.yml`, or Dependabot never running
   ([claude-memory-map#31](https://github.com/Adam-S-Daniel/claude-memory-map/issues/31)).
3. **Nothing went red when a caller fell behind.**

So the fix must work whatever the reason a caller is behind: Dependabot dead, ignored or
absent is the common case, not the edge.

## The decision

### 1. The reusable names its own version

Inside a reusable, `job.workflow_repository` / `job.workflow_sha` describe the
**reusable's** file
([contexts reference](https://docs.github.com/en/actions/reference/workflows-and-actions/contexts),
runner v2.334.0+). `scheduled-run-health.yml` checks its audit script out at
`job.workflow_repository`@`job.workflow_sha`, the commit the caller's `uses:@` resolved
to. The caller names the version once, so a Dependabot bump is atomic by construction:
the skew class is **removed**, not detected. **Never put `inputs.platform_ref` back into
that checkout.**

- **It reads `toJSON(job)` in shell, not `${{ job.workflow_sha }}`.** actionlint types
  `job` without the `workflow_*` properties
  ([rhysd/actionlint#647](https://github.com/rhysd/actionlint/issues/647)), so a direct
  reference reds the required actionlint lane. Shell also lets the step validate each
  value.
- **An empty or malformed value fails the step loudly** (old runner, GHES); it never
  falls back to a guessed ref, which would be the silent green this fixes.
- **`platform_ref` / `platform_repo` are still accepted but no longer select the tree.**
  Removing them would startup-fail every existing caller on the very bump delivering
  this. A disagreeing value emits a `::warning::` asking for the line to be deleted.

### 2. Dependabot moves the one ref, with no cooldown

- **Each fleet caller exempts cms-platform from the cooldown:**
  `cooldown: exclude: ["Adam-S-Daniel/cms-platform/*"]` in its `github-actions` entry,
  so the bump opens on the next run while third-party actions keep the 7-day wait
  (`exclude` beats `include`;
  [options reference](https://docs.github.com/en/code-security/reference/supply-chain-security/dependabot-options-reference)).
  A cms-platform release is this account's own, gated by its own checks, so holding it
  back buys nothing.
- **The two consumers are unaffected:** `platform-bump.yml` adopts a release at once and
  both ignore cms-platform in Dependabot (#242, #244).
- Repos with a `dependabot-auto-merge` workflow land the PR without a human. No new
  credential, workflow or writer is introduced.

### 3. A currency lane goes red when a caller falls behind

`scripts/check-platform-currency.js`, the reusable's last step, fails when the first
stable release newer than the caller's pin was published more than `behind_days` ago.

- **Default 14 days:** up to 7 for Dependabot's weekly run plus 7 to merge. A repo can
  tighten it with `interval: daily`, at the cost of more third-party PRs.
- **A non-release ref** (a branch or SHA, e.g. this repo's self-caller at `main`) is
  skipped.
- It runs after the audit, so a stale caller still gets audited; the next day's audit
  reports the red run into the usual `ci` issue.
- It lives **in the reusable**, not a central sweep: no caller list to maintain, a
  private caller's finding stays private, and it fires however the caller got stuck.
  Blind spot: a caller pinned below the release that introduced the lane can't run it.

## Rejected options

- **Pin-agreement lint fleet-wide (#283 option 1):** loud, but moves nothing; every
  Dependabot PR would wait for a human. It stays shipped as a check, not the mechanism.
- **`platform-bump.yml` for fleet repos (#283 option 2):** a second bump writer needing
  the App with `workflows: write` in each repo (widening reach into private
  `repo-settings`) for files that don't exist there.
- **A bot copying `uses:@` into `platform_ref` on Dependabot's branch:** needs a
  workflow-writing credential on Dependabot PRs to maintain the duplication.
- **A composite action:** `sha_pinning_required` forces a SHA on an action ref, breaking
  the cms-platform tag carve-out.
- **`job_workflow_sha` from an OIDC token:** every caller grants `id-token: write`.
- **`${{ job.workflow_sha }}` with the actionlint finding suppressed by message:**
  depends on a scanner's message text.
- **Removing the `platform_ref` input outright:** startup-fails every caller on the
  delivering bump.
- **A central sweep here:** `GITHUB_TOKEN` can't read private callers, and findings would
  land in a public issue.

## Rollout

- **Phase 0 (2026-09-15):** every stale caller moved by hand to one release with both
  refs equal, GHA-bench's half-bump repaired.
- **Phase 1:** this mechanism, [#431](https://github.com/Adam-S-Daniel/cms-platform/pull/431).
- **Phase 2, per fleet caller, ONE commit doing all of:**
  - move `uses:@` to a release carrying the mechanism;
  - **delete** the `platform_ref:` line;
  - remove every `Adam-S-Daniel/cms-platform/*` Dependabot `ignore` **and any test
    asserting it** (e.g. claude-memory-map's `tests/tests_dependabot_config.js`). Read
    the repo's `dependabot.yml` and config tests at the time; don't trust a list;
  - add the cooldown `exclude` above;
  - for a repo with no `github-actions` Dependabot entry (`agentskills`), add one with
    that `exclude` or accept the currency lane as its only signal (owner's call).

  **The ignore goes in the same commit that removes `platform_ref`, never before**:
  dropped earlier, it re-exposes a two-ref caller to the half-bump. Whether Dependabot
  runs at all in the zero-run repos is claude-memory-map#31's to settle; until then the
  currency lane is what makes them visible.

The consumers need nothing: `platform-bump` keeps their two refs equal and
pin-consistency keeps checking `platform_ref` against `platform.lock`.

## What this does not cover

- **Other reusables checking out at `inputs.platform_ref`:** only consumers call them,
  where `platform-bump` and `check-platform-pin-consistency.js` hold both refs together.
  A fleet repo calling one would need the same self-resolution.
- **`pin-agreement.yml`** stays shipped and adopted nowhere; after Phase 2 a fleet
  caller has no second ref to compare.

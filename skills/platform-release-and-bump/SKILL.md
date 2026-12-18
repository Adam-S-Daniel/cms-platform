---
name: platform-release-and-bump
description: Cut a new cms-platform release (vX.Y.Z) and reconcile BOTH consumer repos (adamdaniel.ai, jodidaniel.com) to it in single-version lockstep. Use when you've merged a platform fix and need it to flow to consumers, when bumping platform_ref, or when the pin-consistency guard fails after a partial bump. Covers the release dispatch, the exact set of references to bump (platform_ref, gem tag+revision, workflow and composite @ref pins), the pin-consistency check, and the lockstep invariant. Trigger on "cut a release", "release vX.Y.Z", "bump platform_ref", "reconcile consumers", "platform-pin-consistency", or "flow the fix to consumers".
compatibility: Requires gh CLI authed to Adam-S-Daniel (repo + workflow scope), Node 20 and Ruby 3.2 with Ripper for candidate Gemfile parsing. Run from ~/repos/{cms-platform,adamdaniel.ai,jodidaniel.com}.
---

# Cut a platform release + reconcile consumers (lockstep)

A cms-platform fix only reaches a consumer when the consumer's `platform_ref`
(and every co-pinned reference) points at a RELEASE that contains it. The
consumers are kept in **single-version lockstep** — every platform-version
reference in a consumer repo agrees on ONE `vX.Y.Z` (enforced by the
pin-consistency guard, issue #29). So a platform change is a 3-step cascade:
**release → bump each consumer → verify**.

## 1. Cut the release

The release workflow tags `main` HEAD + creates a GitHub Release. Merge your
fix and the atomic release-version bump to `main` with independent review and
confirm `main`'s self-CI is green FIRST. The release PR's body needs the
`Independent review: CLEAN at <full head sha>` stamp (`AGENTS.md`, "Current
release"). Then one dispatch does the rest
(#898): with both candidate inputs empty, `release.yml` refuses a wrong ref,
version or existing release, calls `release-candidates.yml` to open (or re-pin)
a draft PR in **each** consumer pinned to the exact platform `main` commit,
waits (up to 90 minutes) until the gate passes or stops at the first failure,
naming it, and then runs the same gate, tag and fanout as below. Production pins
stay fixed, and the validation drafts are never merged. See
[`docs/CONTRIBUTING.md`](../../docs/CONTRIBUTING.md) for the complete promotion
gate contract (including hand-built drafts when a consumer's caller predates
candidate mode).

```bash
gh workflow run release.yml -R Adam-S-Daniel/cms-platform -f version=vX.Y.Z --ref main
```

To prepare the drafts separately (`gh workflow run release-candidates.yml -R
Adam-S-Daniel/cms-platform --ref main`, which prints the dispatch line) or use
drafts built by hand, wait for each draft's required checks and e2e matrix/site
verifier work jobs to succeed, then dispatch `release.yml` with both candidate
PR numbers:

```bash
gh workflow run release.yml -R Adam-S-Daniel/cms-platform -f version=vX.Y.Z --ref main \
  -f candidate_adamdaniel_ai_pr='<draft-pr-number>' \
  -f candidate_jodidaniel_com_pr='<draft-pr-number>'
# the release tag == main HEAD; grab its SHA (only Gemfile.lock's `revision:` needs it; composites are tag-pinned):
gh api repos/Adam-S-Daniel/cms-platform/git/refs/tags/vX.Y.Z --jq '.object.sha'
```

The dispatched SHA must equal the platform commit tested by both drafts. A new
platform `main` commit requires fresh candidate pins and results. The gate fails
closed on unreadable, missing, pending, failed, cancelled or skipped validations,
uploads a sanitized `release-candidate-results` artifact, and only then permits
the stable tag and fanout. Prereleases (`-f prerelease=true` with a suffixed tag)
skip this promotion gate and fanout and do not change production pins.

## 2. Bump each consumer

A consumer pins the platform in MANY places; they must ALL move together or
the pin-consistency guard fails:

- **Both consumers** pin every cross-repo platform ref — reusable workflow and
  composite action alike — by **`@vX.Y.Z`** TAG, so only the version string
  changes: every ref ends in the release tag, with no SHA pin and no pin
  comment. The ref count moves with every workflow added or removed, so read
  it off the pin-consistency summary line, not this file.
- **Both consumers' `Gemfile.lock`** also has a git `revision:`, which is
  the resolved commit SHA and must move to the new release commit too.
- **A bump replaces version STRINGS, never SHAs** (bar `Gemfile.lock`'s
  `revision:` above, and draft candidate validation above, which deliberately
  uses full commit SHA pins). If you find yourself hunting 40-hex SHAs or
  `# vX.Y.Z` comments in a stable adoption's workflows, you are working from
  the retired SHA-plus-comment model (see `docs/PIN-CONSISTENCY.md`).

The robust, idempotent way is the same script the workflow runs. It moves only
real pins (a parser finds them; prose that names the old version stays as it
is — cms-platform#530), so do NOT hand-roll a text replace of the old version:

```bash
cd <consumer>
git fetch origin --quiet && git checkout -b chore/bump-platform-vX.Y.Z origin/main
# <platform> is a checkout of the release being adopted (it needs the `yaml`
# package: `npm ci` in <platform>/e2e, or `npm install yaml`).
node <platform>/scripts/rewrite-platform-pins.js --root . \
  --slug Adam-S-Daniel/cms-platform --from vA.B.C --to vX.Y.Z \
  --new-sha <new release commit SHA>
```

The script is all or nothing (one file it cannot rewrite safely and it writes
nothing, exit 1) and a second run is a no-op. References it moves, only where
the ref equals `--from`: `platform.lock` (`platform_ref:`), `Gemfile` (the
`tag:` of the `cms-platform-theme` gem naming the platform), `Gemfile.lock`
(the platform GIT block's `tag:`, plus its `revision:`, which `--new-sha` sets
to the release commit), `.github/workflows/**` (`uses:@` pins, reusable and
composite alike, both tag-pinned, plus `platform_ref:` with-inputs, including a
commented-out opt-in pin such as examples/site's `# platform_ref:`).

**This manual path does NOT seed newly-dictated workflow callers** — unlike
`platform-bump.yml` (below), it only rewrites pins in files the consumer
already has. If `check-platform-pin-consistency.js` reports `workflow-set:
MISSING (platform-dictated)` after a manual bump, either copy the missing file
from `examples/site/.github/workflows/<name>.yml` by hand and re-pin it, or
just use the automated `platform-bump.yml` reusable instead.

## 2b. Sequencing: let other `main` merges settle first

`platform-bump` branches off `main` at the moment it runs, so dispatching it
while another PR is mid-merge cuts the bump branch from the PRE-merge tree.
That either conflicts on `update-branch` (`422 merge conflict between base and
head`), or — worse — makes the bump PR run the new release's checks against a
tree that is missing the other PR's fix. Both happened at v0.1.81. If a bump PR
is already open and stale, REGENERATE it from current `main` rather than
merging through the conflict, and re-run the verifier below before
force-pushing. See `docs/PIN-CONSISTENCY.md`, "A bump PR cut in the same minute
as another `main` merge carries a stale tree".

The automated path does this wait for you: `site-bump-when-quiet.yml` dispatches the
bumps only after no `release.yml` run is unfinished and no open platform PR has checks
running (`docs/OPERATIONS.md`, "Site bumps wait for a quiet pipe"). For a bump you
dispatch by hand, check the pipe yourself.

## 3. Verify, then commit + PR + merge

**The bump is done when this exits 0 — nothing else counts as verification.**
Run it from the CONSUMER repo root:

```bash
bash <platform>/scripts/verify-consumer-pins.sh --platform-dir <platform>
# → last line MUST be "verify-consumer-pins: PASS"   (exit 0)
```

It asserts `platform.lock`'s `platform_ref`, that NO other platform version ref
survives in `platform.lock` / `Gemfile` / `Gemfile.lock` / `.github/workflows/`,
that every workflow parses as YAML, and then runs
`check-platform-pin-consistency.js --require-canonical`, parity included.
**A green run of this script — not a visual diff review, and not a report that
says the edits look complete — is what makes a consumer bump done.** Never
substitute the bare checker: without `--require-canonical` (and a canonical set)
it skips the workflow-SET and workflow-CONTENT parity that police a consumer's
`secrets:` map, and still exits 0. It does say so — a degraded run prints a
"workflow-set parity skipped" notice and ends "parity is UNVERIFIED" rather than
"Pins are consistent" — but an exit-0 run with a notice is one CI does not fail
on, which is why the flag, not the reader, has to be the thing that enforces it.
Don't look for a fixed check COUNT here — it is
derived from how many pin references the consumer's tree carries and moves with
every workflow added or removed (a count quoted here once went stale: see
`docs/PIN-CONSISTENCY.md`). Read the count off the script's own summary line,
which prints the real one every run.

If it reports a mismatch, a reference was missed (commonly `Gemfile.lock`'s
`revision:` on jodidaniel, or a stale version token in a LEFTOVER `# vX.Y.Z`
trailing comment — house style carries none). Fix, re-run.
Then commit, push, open the PR, and merge once CI is green. Both consumers
require `e2e / e2e` and `parity / parity`; on either site wait for the real
e2e run, not just the docs-stub (a site whose bump has not yet retired its
stub workflow still reports a second, synthetic `e2e / e2e`).

**Delegating the bump?** Put that exact command in the spec as the definition of
done and require its exit code in the report; a subagent that cannot run it must
report BLOCKED rather than describe partial work as progress. See cms-platform
`docs/CONTRIBUTING.md` "Delegated mechanical work is done when a VERIFIER exits
0" for the v0.1.76 incident this rule comes from.

## The lockstep invariant + gotchas

- **Keep BOTH consumers on the same version.** A platform-infra-only release
  (e.g. a test-harness fix) is still worth bumping both, so they never skew —
  the pin-consistency guard is per-repo, but lockstep across repos is the design.
- **`platform-bump.yml`** automates step 2 and is dispatched by `site-bump-when-quiet.yml` (started by `release.yml`) once the platform pipe is quiet (no cron; `bump_now` skips the wait; re-dispatch by hand if that failed; see `docs/OPERATIONS.md`, "Site bumps wait for a quiet pipe") and is an
  **atomic single-version bump**: it rewrites
  EVERY version ref in one PR — `platform_ref:` + `platform.lock`, the `uses:@`
  pins, the gem `tag:`, `Gemfile.lock` `tag:` + `revision:` (it resolves the
  release commit sha itself), and any composite `@<tag>` pin — so its PR passes
  `pin-consistency` alone. It checks out with a **Workflows: write** credential
  so the workflow-file push is authorized — otherwise GitHub rejects it
  (`refusing to allow ... to update workflow ... without 'workflows' permission`).
  Since #238 that credential is the CMS automation App's per-run installation
  token, minted from `vars.CMS_AUTOMATION_APP_ID` + the `app_private_key`
  secret (nothing to rotate). The caller-PAT fallback (the `gh_token` input)
  was REMOVED in v0.1.103, so a consumer without the App fails the bump with
  an `::error::` naming both knobs.
  Locked by `e2e/platform-bump-atomic.test.js` and
  `e2e/app-token-platform-writers.test.js`. It also seeds any workflow
  caller the release newly made platform-dictated (a file
  `examples/site/.github/workflows/` gained since the consumer's last bump),
  so the bump PR passes the workflow-set-parity check too, not just
  pin-consistency. **Caveat:** a consumer only gets the atomic bump once its
  `platform-bump` thin caller pins a release that CONTAINS this fix (≥
  v0.1.23); to bump a consumer still on an older caller, do step 2 manually
  (above). **Neither Dependabot ecosystem is wired as a net for a
  cms-platform reference.** The `bundler` ecosystem
  `ignore`s `cms-platform-theme`, and the `github-actions`
  ecosystem `ignore`s every `Adam-S-Daniel/cms-platform/*` ref (reusable and
  composite `uses:@<tag>` pins alike) — `platform-bump` is
  the sole bumper of everything a consumer pins to the platform. Dependabot
  stays wired only for the site's own non-cms-platform deps (see cms-platform
  `docs/SYNC.md`).
- **Loop triggers are pairwise-disjoint (#70); the shared lane serializes
  time-overlap.** Each real-prod loop's heavy job shares the
  `prod-mutating-loop` concurrency group (HARD mutual exclusion — never two
  loops mutating prod at once), but a push used to fire MULTIPLE loops at once
  (shared salient paths) and GitHub then cancel-EVICTED the co-arriving sibling
  (1 running + only the latest pending kept). Fixed by making the three loops'
  push paths disjoint: prod OWNS the shared infra paths on push; media/host
  cover them via their daily cron. So a consumer bump (a `.github/workflows/**`
  push) now fires at most one loop. The shared group still holds only one
  pending run behind the running one, so a single cron/dispatch overlap waits,
  but a third arrival evicts whichever run is pending. Still: do consumer bumps,
  THEN let the loops settle before dispatching a validation loop.
- **A release that changes an `examples/site` caller's `secrets:` map is
  reconciled BY `platform-bump`, in the bump commit.** The pin-consistency
  guard's workflow-CONTENT parity check compares each job's `secrets:` map
  **WHOLE, including VALUES** (`stableStringify(a.secrets) !==
  stableStringify(b.secrets)`) and **symmetrically**, against the template at
  the **CONSUMER's own `platform_ref`** — i.e. the NEW ref the bump PR
  introduces — so a mismatch surfaces first on the bump PR itself, and the fix
  cannot be split into its own PR. `platform-bump` therefore runs
  `scripts/reconcile-caller-secrets.js` (fetched at the new ref, beside the
  checker whose `structuralShape()` it reuses) over every existing caller:
  keys the template gained are added with the template's comments, keys it
  dropped are removed, changed values take the template's; the consumer's own
  comments and formatting are kept, and the result is re-parsed before it is
  saved. The PR body names each reconciled job (the bump PRs that failed
  `workflow-content: DRIFT ... secrets: map` before it existed:
  `docs/PIN-CONSISTENCY.md`). **When it still needs a hand edit:** the PR body
  carries a `:warning:` naming a `secrets:` map that could NOT be reconciled
  (a flow-style job, an anchored map — the run log's `MANUAL` line says which),
  or the bump targets a release older than the script. Then add or drop the
  `secrets:` lines in the same bump PR, exactly as the template has them.
  The same lesson covers a release that REMOVES a dictated caller: workflow-set
  parity reports EXTRA unless the thin caller is deleted in the same commit as
  the `platform_ref` bump, which `platform-bump` now does too (#315). This is
  the class of drift that let jodidaniel's sweep caller silently lose its
  `CMS_E2E_PAT` map and `startup_failure` for weeks — now caught, and fixed,
  at the bump.
- **The workflow callers' `pull_request` types omit `edited`** (#222 part 2). **`deploy-preview.yml` is the ONE
  exception and KEEPS `closed`** — it is the only caller declaring it, and the
  reusable's teardown (S3 `rm --recursive` + bot-comment update) fires only on that action; the replacement lint asserts
  `closed` POSITIVELY, so applying the generic diff there fails self-CI. Residual risk to record
  beside `delete_branch_on_merge=true`: dropping `edited` reverts #145 / PR #166,
  whose case is a PR **retargeted onto a different base** — that fires
  `pull_request: edited` and, with no listener, the whole required suite silently
  never re-runs against the new base. `delete_branch_on_merge=true` makes GitHub
  auto-retarget dependent PRs, so the precondition is now MORE likely, and a base
  retarget changes the effective diff **without** emitting `synchronize`. The
  justification is the measurement: the guard fired twice in four days,
  self-heals on any PR that gets another push, and there were **zero** base
  retargets in 60 PRs.

## Definition of done — do NOT stop at "merged + bumped"

A release + consumer bump is not complete until you've also (this is Adam's
explicit bar — green unit lints routinely ship a live regression):

0. **Got `scripts/verify-consumer-pins.sh` to exit 0 on EVERY bumped consumer**
   (step 3 above) — the pin half of the bump is not done on prose, only on that
   exit code.
1. **Driven the prod-mutate validation loop to GREEN** — first look at the
   loop's last green run on the site (`docs/OPERATIONS.md`, "Site bumps wait for
   a quiet pipe"): if it already tested the code you care about, cite it. Else
   dispatch `cms-publish-loop-prod.yml` (and `cms-media-roundtrip.yml` if
   relevant) on the affected site and iterate until a run succeeds end-to-end
   (create → reflect → delete → 404). The live loop catches what unit lints and
   even an adversarial multi-agent review miss.
2. **Audited + driven every workflow green** — each workflow re-ran after the
   last real (non-generated) change and its latest run SUCCEEDED.
3. **Cleared OPTIONAL checks too** — drive `UNSTABLE` → clean, not just
   `BLOCKED` → mergeable; a red non-required check still isn't done (unless it's
   a known user-credential / go-live blocker, which you surface explicitly).

See cms-platform AGENTS.md "Definition of done (non-trivial changes)".

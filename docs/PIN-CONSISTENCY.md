# Platform-pin consistency (anti-skew)

How `scripts/check-platform-pin-consistency.js` keeps every place a consumer
names the platform version in lockstep, how its workflow-content parity check
catches a drifted thin caller, and what `platform-bump.yml` must do so its own
PR passes both. Read this before changing the checker, `platform-bump.yml`'s
seed/retire/reconcile logic, or anything that adds a new pin shape. Why
Dependabot is kept off every platform reference, and the release → bump flow:
[`SYNC.md`](SYNC.md). See also the `platform-release-and-bump` skill.

- [Single-version pin consistency guard (anti-skew, #29)](#single-version-pin-consistency-guard-anti-skew-29)
- [Pin AGREEMENT — the one-file check a fleet repo can actually run (#283)](#pin-agreement--the-one-file-check-a-fleet-repo-can-actually-run-283)
- [A pin carries no version comment - lint-locked (2026-08-20)](#a-pin-carries-no-version-comment---lint-locked-2026-08-20)
- [platform-bump moves files and one dictated input, not just pins (#315)](#platform-bump-moves-files-and-one-dictated-input-not-just-pins-315)

## Single-version pin consistency guard (anti-skew, #29)

**The invariant:** every platform version reference in a consumer equals
`platform.lock`'s `platform_ref`, the source of truth. `platform-bump` is the
single writer of all of them (Dependabot ignores every one:
[`SYNC.md`](SYNC.md#dependabot-does-not-own-any-cms-platform-version-reference-242-244)).
Skew is a latent bug source: adamdaniel.ai once ran `@v0.1.0` loop callers
against a `v0.1.5` gem.

| Reference | Checked as |
|---|---|
| reusable `uses: …/.github/workflows/<n>.yml@<ref>` | `<ref>` == `platform_ref` |
| composite `uses: …/.github/actions/<n>@<ref>` | same rule: a TAG, == `platform_ref` |
| each caller's literal `with: platform_ref:` (#220) | == `platform_ref` |
| `Gemfile` `gem "cms-platform-theme", …, tag:` + `Gemfile.lock` git-source `tag:` | == `platform_ref` |

**`platform-bump.yml` rewrites `.github/workflows/*` and pushes, so its
credential MUST carry `workflows: write`**, or GitHub refuses the push
(`refusing to allow … to update workflow … without 'workflows' permission`;
#13). That credential is the CMS automation App's installation token, required
since v0.1.103 (the `CMS_PLATFORM_PAT` fallback was removed); provisioning is in
`docs/CONSUMER-PROVISIONING.md`.

The checker (Node; needs only the `yaml` lib):

- **Canonical version** = `platform.lock` `platform_ref`; missing or unparseable
  is a hard fail.
- **Parses** every `.github/workflows/**/*.yml` with the `yaml` parser (anchors
  resolved, never regex) and collects `uses:@` refs to the platform repo
  (`--owner`/`--repo`, default from `platform.lock` `platform_repo`). It reads
  no comments at all.
- **Never SHA-pin a platform ref.** Composites were once SHA-pinned with the
  version in a `# vX.Y.Z` comment; that retired on 2026-08-20 with the
  fleet-wide pin-comment retirement. The fleet guidance's "Pinning GitHub
  Actions" carve-out (cms-platform refs stay on the release tag) covers
  composites too. `scripts/rewrite-platform-pins.js` moves only a pin
  whose ref equals the consumer's current `platform_ref`, so a SHA beside a tag
  is skipped SILENTLY and the consumer stays on the old
  tree.
- **Checks each caller's `platform_ref:` input (#220).** The reusable checks the
  platform out at `inputs.platform_ref`, so this value, not the `uses:@` pin,
  decides which tree runs, and the content-parity check below masks `with:`
  values. A map value (an input DECLARATION such as
  `platform_ref: { type: string, default: main }`) and a `${{ … }}` expression
  are skipped. **A stale `platform_ref` shows no symptom until a reusable needs
  a path the old tree lacks**: never judge skew by whether runs pass.
- Tolerates a consumer with no Gemfile; ignores non-cms-platform `uses:`.
- **Aggregates ALL** violations: per-file report (file, found, expected) plus
  `::error file=` annotations under `GITHUB_ACTIONS`. Exit non-zero iff any
  mismatch.

Wiring: the reusable `.github/workflows/platform-pin-consistency.yml` checks the
platform out at the consumer's `platform_ref` into `.cms-platform/`, installs
`yaml`, and runs the script; the `examples/site` thin caller fires on
`pull_request` with NO `paths:` filter (any pin-bearing file can skew).
Self-test: `e2e/check-platform-pin-consistency.test.js` (node-unit-lints;
consistent fixture → 0, skewed fixture → non-zero naming each file and value).

**Workflow-content (call-interface) parity.** The same guard also checks
workflow-SET parity (#54: no platform-dictated caller `MISSING`, none `EXTRA`)
and that each thin caller matches the `examples/site` template's call interface:
each job's `uses` target, `with` KEY set, `secrets:` map and permissions. Version
refs, site-specific `with` VALUES and site-tuned `on:` triggers are masked or
excluded. `checkWorkflowContentParity()` parses both files and names the
drifting facet. Why: pin checks compare only `@ref` strings, so a jodidaniel
caller that dropped its required `secrets: CMS_E2E_PAT:` map `startup_failure`'d
for weeks unseen.

### `platform-bump` reconciles `secrets:` maps in the bump commit

The canonical template is read at the consumer's OWN `platform_ref`, so a
release that changes a caller's `secrets:` map would fail
`workflow-content: DRIFT` on its own bump PR (v0.1.114, #467).
`platform-bump` runs `scripts/reconcile-caller-secrets.js` at the new ref over
every caller the consumer has, in the same commit as the pin rewrite:

- Drift is decided with this checker's `structuralShape()`, so "reconciled"
  means "this guard agrees".
- `secrets:` keys the template gained are added (with its comments), dropped
  keys removed, changed values take the template's; a map the template no
  longer has is deleted; `secrets: inherit` or a flow map is replaced by the
  template's block.
- Each job's `with:` KEY set (never `OPTIONAL_WITH_KEYS`) and the
  `workflow_dispatch` inputs are reconciled by key: an added key brings the
  template's text and comments, a dropped key goes with the comments above it,
  a shared key keeps the consumer's value (often site identity). An added
  `platform_ref` takes the job's own `uses:@` ref; an added key whose template
  value is the `example.com` placeholder is `MANUAL`. This is how
  `candidate_sha` (`docs/CONTRIBUTING.md`) reached both consumers with no hand
  edit.
- The write splices only the affected lines, so comments and formatting
  elsewhere survive. The result is re-parsed and must match the template and
  change nothing else, or the file is left alone and reported `MANUAL`.

A `MANUAL` result (flow-style job, anchored or aliased map) or a skipped pass
puts a `:warning:` in the bump PR body; fix it by hand in that PR (this guard
still fails it). Test: `e2e/platform-bump-secrets-reconcile.test.js`.

`platform-bump` also regenerates both deploy callers' `paths` lists from the site's
`_config.yml` (`e2e/deploy-paths.js`; `docs/OPERATIONS.md`, "What makes a site deploy").

### Opt-in `with:` keys are exempt from the key-set compare (media archive, launch preview)

The `withKeys` compare is an exact set match, but the template ships two opt-in
inputs COMMENTED OUT (the private media-PDF archive, `docs/MEDIA-ARCHIVE.md`):
`deploy-preview.yml`'s `media_archive_bucket` and `deploy-production.yml`'s
`media_archive_bucket` + `platform_ref`, plus the fixed launch preview's
`launch_preview_slug` + `preview_bucket` on `deploy-production.yml`
(`docs/OPERATIONS.md`). A consumer that uncommented them used
to report `DRIFT` (jodidaniel.com reverted, commit 07e5c4b).

- `OPTIONAL_WITH_KEYS` in `scripts/check-platform-pin-consistency.js` maps each
  basename to those keys; `structuralShape()` strips them from both sides. It
  is a REVIEWED list on purpose: deriving it from commented-out lines would let
  any stray `#` line silently retire a guard for every consumer.
- `checkOptionalInputPairing()` re-asserts what the exemption dropped: a
  `deploy-production.yml` job with a non-empty `media_archive_bucket` must also
  set `platform_ref`. Otherwise the PDF-publish steps would run
  `publish-opted-in-pdfs.sh` from the reusable's default `main` checkout.
  `deploy-preview.yml` always passes `platform_ref`, so it needs no pairing
  check.

### How a stale `platform_ref` INPUT got there, and why the seeder had to change (#220)

`platform-bump`'s seeder (copying a newly-dictated caller from
`examples/site/.github/workflows/`) once stamped only the `uses:@` pin, because
that was all the checker recognized. jodidaniel.com's
`cms-scheduled-publish-loop.yml`, seeded at v0.1.62, kept the template's
`platform_ref: v0.1.59`; later bumps move only a pin equal to the consumer's
previous ref, so it froze for 14 releases until a job died on a missing
composite. The seeder now stamps `platform_ref:` too (bare, `"quoted"`,
`'quoted'`). **Keep the seeder's and the checker's shape lists in lockstep,
both directions**: one's blind spot becomes the other's.

### A bump PR cut in the same minute as another `main` merge carries a stale tree (v0.1.81)

`platform-bump` branches off `main` when it runs, so a bump dispatched while
another PR is mid-merge omits that PR's change. It then either conflicts
(`update-branch` → `422 merge conflict between base and head`) or, worse, runs
the new release's checks against unfixed content (v0.1.81: the bump branches
missed the #242 `dependabot.yml` change the new lint asserted).

**Let every other `main` merge settle before dispatching `platform-bump`.**
`site-bump-when-quiet.yml` waits for open platform PRs itself; for a hand-dispatched
bump, check the site yourself. If a
bump PR is already stale, regenerate it rather than `update-branch` through the
conflict, on top of current `main`:

```bash
node scripts/rewrite-platform-pins.js --from <CUR> --to <LATEST> --new-sha <release commit>
scripts/verify-consumer-pins.sh --platform-dir <platform>
```

The rewrite touches `platform.lock`, `Gemfile`, `Gemfile.lock` and
`.github/workflows/**` and moves only pins, never prose naming the old version
(cms-platform#530). Then force-push the bump branch. Seed a caller only if the
release newly dictates one.

**Relock.** When the platform GIT block moved, the script re-resolves
`Gemfile.lock` with the lock's own `BUNDLED WITH` Bundler in a throwaway
`GEM_HOME`: `bundle _<ver>_ lock --update cms-platform-theme --conservative`,
so a floor the theme gemspec adds (jekyll-seo-tag `>= 2.9.1`) reaches the
consumer and nothing else moves. Needs `ruby`/`gem` on `PATH` and network to
rubygems.org and GitHub. A failed relock, or a lock left pinned anywhere but
`--to` at `--new-sha`, restores every file and exits 1. It lives in the script
(fetched at the NEW release) rather than the reusable (run at the OLD one), so
the release that adds a floor is the first bump to honor it. Offline tests set
`CMS_PIN_REWRITE_NO_RELOCK=1`.

The Bundler key follows `--to`: a 40-hex commit SHA (release candidate,
`docs/CONTRIBUTING.md`) is written `ref: "<sha>"` in `Gemfile` and
`revision: <sha>` + `ref: <sha>` in the `Gemfile.lock` GIT block (the only shape
the checker's candidate path accepts); a release tag is written `tag:`, so a
stable bump moves a candidate-shaped tree back.

### The bump runs the reusable pinned by the consumer (v0.1.126, #559)

The bump's code comes from the consumer's CURRENT `platform-bump.yml` `uses:`
pin; `LATEST` is only its target. So a fix to the bump (e.g.
[PR #559](https://github.com/Adam-S-Daniel/cms-platform/pull/559), shipped in
v0.1.126) first runs on the bump FROM that release. Comments the old global
version replacement already rewrote need separate repairs; the bump does not
fix them.

### The consumer gate's stale-pin rule has one home, and two callers

`scripts/verify-consumer-pins.sh`'s check 2, "no platform version token other
than the canonical one on any platform-mentioning line", reads LINES, so it sees
a stale version in a leftover trailing `# vX.Y.Z (date)` comment that the YAML
checker cannot (parsers drop comments).

The rule lives in **`scripts/stale-platform-refs.js`**, `require`d by
`e2e/template-pin-rules.js`, which the scaffold-template guard
(`e2e/examples-site-pins-current.test.js`) applies to `examples/site`. Sharing
the code is load-bearing: two earlier parse-only copies let the template guard
pass while a site scaffolded from it failed its own `verify-consumer-pins.sh`.

- **Changing the rule changes both.** Output format is unchanged; exit is
  three-valued (0 clean, 1 stale, 2 could-not-run), so "did not run" never reads
  as a pass.
- **`verify-consumer-pins.sh` hard-FAILs without that file** in the
  `--platform-dir` tree. No CI workflow sparse-checks it out, but a
  hand-assembled platform dir needs it.
- `e2e/examples-site-scaffold-agreement.test.js` holds it end to end: it mutates
  the template, applies the scaffolder's real `substitute()`, and runs this
  script on the result.

## Pin AGREEMENT — the one-file check a fleet repo can actually run (#283)

Everything above needs a `platform.lock`, a gem and the pin-consistency
reusable, which only the two consumers have. Fleet repos that just call one
reusable get none of it.

### The defect

A caller that names the version twice:

```yaml
jobs:
  audit:
    uses: Adam-S-Daniel/cms-platform/.github/workflows/scheduled-run-health.yml@v0.1.88
    with:
      platform_ref: v0.1.88
```

Dependabot's `github-actions` ecosystem moves the `uses:` ref but **cannot**
move the `with:` value. The new reusable then runs the OLD script its stale
`platform_ref` checks out, which silently ignores flags it does not know, and
the job goes **green** having done none of the new detection. A one-time
hand-bump fixed the values but not the mechanism: the repos fell a release
behind again at the next release. #424 removed the second reference for
`scheduled-run-health.yml`: [`FLEET-CALLER-CURRENCY.md`](FLEET-CALLER-CURRENCY.md).

### The check

`scripts/check-pin-agreement.js`: **any mapping carrying both a
`uses:@<ref>` and a `with.platform_ref` must have the two refs equal.**

- **Identity-free**: it compares a file against itself (no slug, lockfile or
  canonical version), so any repo can run it.
- **It parses**, with `merge: true`, because either half may be an alias or a
  `<<:` merge (regex would read that as clean). Findings are located by key path
  (`jobs.audit`), not line.
- **Three-valued exit**: `0` agree, `1` skew, `2` could-not-run, including a
  scan of ZERO files.

### Where it lives, and why not somewhere else

`.github/workflows/pin-agreement.yml` is a reusable workflow (the
only thing a fleet repo can adopt: one thin caller, no Node project). It checks
the caller's tree out, sparse-checks the script out of the platform, installs
`yaml` at the version `e2e/package.json` vets, and runs it. Adopt it by copying
the caller snippet in its header, on `pull_request` + `push` over
`.github/workflows/**`. It is sound both ways: it reads the caller's own
(current) tree, and a `platform_ref` predating the script fails the step loudly.
It is deliberately **not** in `examples/site/.github/workflows/`: that would
make both consumers' workflow-set parity report MISSING.
`e2e/pin-agreement.test.js` (a registered meta-spec) runs it over synthetic
workflows, `examples/site` and this repo's workflows, and locks the reusable's
shape.

### What this deliberately does NOT do

It makes the skew LOUD, not impossible. No fleet repo adopted it, and #283
closed without a fleet fix. #424 removed the second reference instead, because
a lint moves no pin (every Dependabot bump would go red and wait for a human).
Extending `platform-bump` to these repos was rejected: they have no
`platform.lock`, gem or pin gate. The lint stays shipped as a general check.

## A pin carries no version comment - lint-locked (2026-08-20)

The managed half of `AGENTS.md` states the rule; these specs stop it drifting
back after the fleet-wide strip of every trailing `# vX.Y.Z (YYYY-MM-DD)` label
(and of `dependabot-comment-sync.yml` and `scripts/sync-action-pin-comments.sh`,
both deleted). Every `uses:` line ends at its ref: `@<sha>` for a third-party
action, `@<tag>` for a platform ref. Resolve a SHA's version with
`git ls-remote <url> | grep <sha>`. Why: Dependabot rewrites a pin comment only when it
matches the FROM version, so a drifted comment never self-repairs and then lies (#194, #179).

- `e2e/action-pin-comment-lint.test.js`, the PLATFORM half: this repo's
  workflows, `.github/actions/*/action.yml` and the `examples/site` templates.
  Registered in `PLATFORM_META_SPECS`.
- `e2e/consumer-action-pin-comment-lint.test.js`, the CONSUMER half: a site's
  own `.github` tree. Deliberately NOT registered (the #244 lesson: registering
  would testIgnore it on the lane it exists for). Do not "tidy" it onto the list.

Both drive one detector, `e2e/pin-comment-rules.js`. It PARSES:
`YAML.parseDocument()` keeps a same-line trailing comment as `node.comment`
(verified on `yaml` 2.9.0 for plain, quoted, last-line, composite-action and
flow-mapping shapes), and it reads only that comment. A line scan would be
wrong: `…/e2e-tests.yml@v0.1.88` and `docker://alpine:3.20` carry a version in
the VALUE. A non-version comment (`# zizmor: ignore[...]`) stays legal.

Both consumers were measured with every platform ref on the release tag, no SHA
and no pin comment (2026-08-20 at v0.1.88, again 2026-10-04 at v0.1.130). The
checker's check count varies by release, so quote its summary line, not a number.

## platform-bump moves files and one dictated input, not just pins (#315)

In one commit, the bump:

1. re-pins;
2. SEEDS a newly-dictated thin caller (copied from `examples/site` at the new
   ref, pins and `platform_ref:` stamped; v0.1.54's `dependabot-rearm-sweep.yml`
   failed both bump PRs `workflow-set: MISSING` before this);
3. RETIRES a caller that left the canonical set;
4. RECONCILES `cms-automerge-nudge.yml`'s `required_contexts` from that repo's
   ruleset in `repo-settings.yml`, plus `secrets:`/`with:` maps
   ([above](#platform-bump-reconciles-secrets-maps-in-the-bump-commit));
5. MOVES each dictated caller's `on: schedule` crons into the site's
   `.github/scheduler.yml` (`scripts/reconcile-caller-schedules.js`, below).

It seeds a missing `oauth-proxy/deploy.sh` or `infrastructure/bootstrap/deploy.sh`
delegating wrapper the same way (#518): the scaffolder emits both, but a site
scaffolded before v0.1.29 never received them. Nothing checks for them, so
this is delivery only, never a red.

Retire and reconcile must ride the bump commit: pin-consistency compares the
workflow set against the platform at the consumer's OWN ref, so splitting them
off fails the other way (`MISSING` instead of `EXTRA`).

- "Was this caller ever dictated?" is answered by the canonical set at the OLD
  ref, never by "the consumer has a file we don't recognize". That is what stops
  it deleting site-authored workflows.
- `required_contexts` is DERIVED per consumer from `repo-settings.yml`, never
  copied from the template: a consumer may map `main` to a different library
  entry.
- `workflow-set: EXTRA` is reported by `platform-pin-consistency /
  pin-consistency`, NOT `parity / parity` (`parity-preview.yml`'s gate). Only
  the latter is in `consumer-main`'s required set, so a stale or orphaned caller
  reports on an OPTIONAL check.

### The bump moves a site's crons to the fleet workflow scheduler

The fleet workflow scheduler (aws-estate `docs/scheduler.md`) dispatches each
cron listed in a repo's `.github/scheduler.yml` on time, as
`asd-fleet-workflow-scheduler[bot]`. A cron left in a workflow's `on: schedule`
stays with GitHub, which starts it hours late (the scheduler's audit warns
`on-schedule`); a cron in both places is its `two-sources` error. The
`examples/site` callers carry no `on: schedule`, and their crons are in
`examples/site/.github/scheduler.yml`, which the scaffolder copies.

Nothing else would move an existing site's crons: the seed pass never rewrites
a caller that exists, and content parity ignores `on:` because a site tunes its
own crons. So when the release being bumped to carries
`examples/site/.github/scheduler.yml`, platform-bump runs
`scripts/reconcile-caller-schedules.js` before the commit. For each dictated
caller the site has, it removes `on: schedule` (and the comments directly
above it), adds the SITE's crons to `.github/scheduler.yml` with the canonical
entry's `max_runtime` and the dispatch `inputs` the caller declares, and adds
`workflow_dispatch` if missing. A seeded caller gets the canonical entry; a
retired caller loses its entry; a site-authored workflow is never read; a
top-level `scheduler: off` leaves the site alone. A file it cannot rewrite
exactly (each result is re-parsed and must equal the old document minus
`on.schedule`), or a cron already in both places, is a MANUAL line in the run
log and a warning in the PR body; nothing is half-written.

A dispatched run's event is `workflow_dispatch`, so every reusable expression
that tests `github.event_name == 'schedule'` also accepts that bot actor
(`e2e/platform-bump-schedule-reconcile.test.js` fails one that does not), and
an `inputs:` entry in `scheduler.yml` sets each dispatch input whose default is
not what a scheduled run did (`dry_run: true` on `page-frame-live.yml` and
`cross-post.yml`; `cross-post.yml`'s required `post_path`, which its
scheduled branch never reads).

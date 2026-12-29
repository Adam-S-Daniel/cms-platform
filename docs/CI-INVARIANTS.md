# CI invariants: loops, required checks, and self-healing automation

Operational rules for the platform's CI machinery, each with the guard that
holds it. Read the relevant section before touching a required-context job,
a scheduled audit, a prod loop, the local e2e `webServer`, or any `run:` /
`actions/github-script` body that reads a `${{ … }}` expression. See also the
`ci-watcher-loops` and `browser-testing` skills, and
[`STUCK-PR-TRIAGE.md`](STUCK-PR-TRIAGE.md) for a stuck publish loop.
History lives in `docs/VERSION-HISTORY.md`; the issue numbers here point to it.

Contents:

- [Dependabot batch-strand re-arm sweep](#dependabot-batch-strand-re-arm-sweep-118-122-postmortem)
- [Scheduled-run health audit (silent-failure alerting)](#silent-failure-alerting-the-scheduled-run-health-audit-v0157-push-lane-279)
- [An unapproved environment gate must not hold a concurrency group](#an-unapproved-environment-gate-must-not-hold-a-concurrency-group-313)
- [E2E local webServer](#e2e-local-webserver-decap-readiness--4000-crash-resilience)
- [A cancelled required check blocks the merge](#a-cancelled-required-check-blocks-the-merge-1815)
- [E2E workflow matrix and the prod loops](#e2e-workflow-matrix-ported)
- [Workflow interpolation sinks](#workflow-interpolation-sinks-run-and-withscript-261)
- [The contributor trust boundary](#the-contributor-trust-boundary-fork-code-never-meets-a-secret-536)
- [Editorial-workflow label audit](#editorial-workflow-label-audit-v016-self-heal--label-at-creation-v0148)
- [`site-verify.yml`: a consumer's post-build verifier](#a-consumers-own-post-build-verifier-runs-through-site-verifyyml-377)
- [Liquid output encoding](#liquid-output-is-encoded-where-it-prints-liquid-escape-lintrb)
- [`listing_excerpt`](#an-excerpt-in-a-listing-prints-through-listing_excerpt-1067)
- [No outside resources on a built page](#a-built-page-loads-nothing-from-another-site-outside-resourcesrb)
- [JavaScript HTML sinks](#javascript-html-sinks-take-escaped-values-only-eslinthtml-sinksconfigmjs-982)
- [`site-agent-checks.yml`](#a-consumers-fleet-agent-checks-runner-runs-through-site-agent-checksyml-_agent-guidance313)
- [`site-privacy-comment-alert.yml`](#a-consumers-privacy-comment-alert-runs-through-site-privacy-comment-alertyml-_agent-guidance653)
- [`secrets.*` in a step-level `if:`](#secrets-is-not-allowed-in-a-step-level-if-startup-failure-not-a-flake)
- [A stale PR base keeps old pins](#a-pull_request-workflow-runs-the-file-from-the-prs-merge-context-so-a-stale-base-keeps-old-pins)
- [Browser output in Actions logs](#browser-output-in-actions-logs-539)
- [Publish watchdog](#publish-watchdog-a-stuck-publish-raises-an-issue)
- [A loop that executed zero tests is a failure](#a-loop-that-executed-zero-tests-is-a-failure-1068)
- [A prod test is invisible to the public](#a-prod-test-is-invisible-to-the-public-1367)

## Dependabot batch-strand re-arm sweep (#118-122 postmortem)

`self-dependabot-auto-merge.yml` (→ the reusable `dependabot-auto-merge.yml`)
fires only on `pull_request`, so it arms native auto-merge once per PR. A
BATCH of Dependabot PRs strands: the first merge advances `main`, GitHub
auto-disables auto-merge on the rest, every later PR is now behind, and no
further `pull_request` event arrives to re-arm it. #121 and #122 sat `CLEAN`
for 6 days.

**Fix: a scheduled sweep**, `dependabot-rearm-sweep.yml` (reusable,
pure-`gh`-API, no per-PR checkout). For each open `dependabot[bot]` PR with
every check SUCCESS/NEUTRAL/SKIPPED and `mergeable == MERGEABLE`, it re-checks
the manifest-path allowlist, then:

1. **Merges directly** (`gh pr merge --squash`, no `--auto`) first. Never gate
   this on `mergeStateStatus == CLEAN`: that gate made the branch unreachable
   (v0.1.76), because `BLOCKED` conflates "behind" with every other blocker.
2. **Refreshes a behind branch** (`.behind_by > 0` from the compare API) with
   `gh pr update-branch` when the direct merge is refused. A refreshed PR does
   NOT get `--auto`: the refresh invalidates the checks this run verified, so it
   lands on the NEXT sweep. `UPDATED` is a success outcome.
3. `--auto --squash` is recovery only.

**Counters and exit code.** A PR that can be neither merged nor refreshed nor
re-armed counts as **FAILED** and the run exits non-zero; one whose state
cannot be resolved counts as UNDETERMINED; `mergeable == UNKNOWN` is
re-queried (up to 5 times). Same "red means a human is needed" contract as
`audit-editorial-labels.js --fix`. (A failed merge once counted nothing, and a
month of `merged=0` read as success.)

**A behind workflow-file PR needs a `workflows`-capable identity (#458).** The
discriminator is `behind_by > 0` on a diff touching `.github/workflows/`, not
the event context: resolving it writes workflow content Dependabot never
pushed, which GitHub refuses to any identity without the `workflows`
permission, and `GITHUB_TOKEN` never holds it (it then reads `blocked` while an
admin reads `clean`). There is no classic branch protection here; the
`main` ruleset requires 0 approving reviews and has no bypass actors, so no
identity can write to `main` directly. Do NOT
re-derive "`GITHUB_TOKEN` cannot merge workflow-file PRs": up-to-date ones
merge fine (#182, #193).

- The sweep mints a short-lived CMS automation App token
  (`scripts/mint-app-token.js`, `contents=write,pull_requests=write,workflows=write`)
  for `gh pr update-branch` ONLY.
- Without the App (`vars.CMS_AUTOMATION_APP_ID` + `secrets.app_private_key`,
  wired from the caller's `secrets.CMS_AUTOMATION_APP_PRIVATE_KEY`) the sweep
  prints a `::notice::` and refreshes on `GITHUB_TOKEN`, degraded: a
  `GITHUB_TOKEN` push fires no workflow runs, so the PR can sit `UPDATED`
  forever, and a `::warning::` says so.
- A still-unresolvable PR's FAILED warning tells a human to comment
  `` @dependabot rebase ``. The sweep cannot post it (Dependabot rejects it
  from `github-actions[bot]`).
- Both `self-dependabot-rearm.yml` and the consumer template
  `examples/site/.github/workflows/dependabot-rearm-sweep.yml` pass
  `app_private_key`. A template `secrets:` change reaches consumers through
  `platform-bump.yml`'s `scripts/reconcile-caller-secrets.js`, in the bump
  commit (`docs/PIN-CONSISTENCY.md`, "`platform-bump` reconciles `secrets:`
  maps in the bump commit"); hand-edit only a caller the bump PR body flags
  `MANUAL`.

**The merge path deliberately KEEPS `github.token`.** A `GITHUB_TOKEN` merge
fires no push workflows; an App- or PAT-attributed one would, and a bump
touching the three prod-loop workflows would fire all three onto the
`prod-mutating-loop` group, which drops a co-arriving sibling.

**Pins carry no version comment (2026-08-20).** Rule, incident and lint:
`docs/PIN-CONSISTENCY.md`, "A pin carries no version comment". Do not reintroduce a
comment-writing job (`dependabot-comment-sync.yml` was deleted).

**Cooldown is the standing gate on third-party SHAs.** `.github/dependabot.yml`
holds the rationale inline:

- `github-actions`: flat `cooldown: {default-days: 7}`. Adding any
  `semver-*-days` key there is a schema error that disables the whole entry.
- npm ecosystems (`/e2e` and the others): `default-days: 7`,
  `semver-major-days: 30`. Leave `semver-minor`/`-patch` undefined (they fall
  back to `default-days`).
- 7 is a deliberate raise over GitHub's 3. Security advisories and our own actions
  (`exclude` of `Adam-S-Daniel/*` and `jodidaniel/*`) bypass cooldown.
- **Not applied to a consumer's `github-actions` ecosystem:** neither consumer
  pins a third-party action (every `uses:` targets cms-platform), and
  Dependabot `ignore`s every `Adam-S-Daniel/cms-platform/*` ref (#244,
  `docs/SYNC.md`), so there is nothing to hold.

**github-actions minor+patch updates are grouped** (`actions-minor-patch`,
`applies-to: version-updates`, `update-types: [minor, patch]`), because a
batch is the normal weekly case. **Majors stay individual** so a bad one is
revertible alone (setup-node 6->7, #179); never add `major` to that group.
`e2e/dependabot-groups.test.js` pins the group's shape.

- **The manifest-path allowlist lives in `scripts/check-dependabot-manifest-paths.sh`**,
  the single source for both `dependabot-auto-merge.yml` and the sweep:
  npm and bundler manifests and lockfiles, pip `requirements*.txt`
  (jodidaniel.com#430), in any directory, plus `.github/workflows/` YAML.
- **`self-dependabot-rearm.yml`** runs the sweep here (daily, dispatched by the fleet
  scheduler from `.github/scheduler.yml`; it has no `on: schedule`); a site adopts it with the thin caller
  `examples/site/.github/workflows/dependabot-rearm-sweep.yml`.

## Silent-failure alerting: the scheduled-run health audit (v0.1.57, push lane #279)

A failed `schedule` run or default-branch `push` run has no PR to go red on and
sends no notification. (adamdaniel.ai's label audit was red 24/30 days
unnoticed; jodidaniel.com's sweep startup-failed for a month; a `.gitleaks.toml`
change failed eight consecutive pushes to `main`, #279.)

**`.github/workflows/scheduled-run-health.yml`** (reusable; logic in
`scripts/audit-scheduled-runs.js`, sparse-checked-out, called with
`--repo ${{ github.repository }}` because the workspace has no git repo) scans
the caller repo's last `window_hours` (default **48h**):

- **Lanes.** Schedule runs; default-branch push runs (`push_scan`, default on);
  and default-branch `workflow_dispatch`/`workflow_run`/`repository_dispatch`/`dynamic`
  runs (`other_scan`, default on). Alerts on `failure`, `startup_failure`,
  `timed_out`, never `cancelled` (loops and concurrency groups cancel by
  design). Lanes render as separate sections.
- **One tracking issue** (label `ci`, hidden `<!-- scheduled-run-health-audit -->`
  marker): opened on the first finding (the notification IS the alert), new
  runs commented with run-id dedupe (hidden `<!-- run-ids: … -->` block),
  auto-closed once a full window passes clean.
- **Work queue.** `work_label` (default `agent-ready`) is added when the issue
  opens, and when new findings land on an open issue with none of
  `agent-ready`, `agent-working`, `agent-blocked`, `on-hold`; an hourly fleet
  worker routine in `_agent-guidance` turns those issues into fix PRs. Body and
  comments end in a `## To check` list, one item per workflow. Before opening a
  new issue, the audit drops findings that a tracking issue closed inside the
  window already reported (a `Closes #n` fix PR closes it while its runs are
  still in the window).
- **Why 48h:** crons here run late. Measured on both sites from 2026-11-25 to
  2026-12-09, a `*/5` cron ran 4 to 26 hours apart and two daily audits up to
  ~33h apart; 48h still covers that. Run-id dedupe prevents double reports.
  **Never depend on cron cadence**: treat a cron backstop as hours away, never
  minutes; anything that must happen soon needs an event trigger.

**Runner-starvation carve-out (v0.1.76).** GitHub reports a run `failure` when
its jobs were cancelled before any runner was assigned. `partitionStarvedRuns`
suppresses a run only when ALL hold: (1) it HAS jobs, (2) it is not a
`startup_failure`, (3) no job failed or timed out, (4) at least one job was
cancelled WITHOUT a runner (`runner_id: 0`; a skipped job has `runner_id: null`),
(5) every job is `cancelled` or `skipped`. Clause (1) is load-bearing: a
`startup_failure` run has zero jobs and `[].every()` is vacuously true. The
jobs fetch (`per_page=100`, only for already-alertable runs) **fails SOFT**: an
error keeps the run alertable. A `::notice::` names suppressed workflows so a
runner outage stays visible.

**Dependabot security no-op carve-out (2026-12-11).** GitHub marks a Dependabot
security-update job `failure` when it opens no PR because the fix is impossible
(a transitive package its parent pins), unneeded, or already open: 34 such
`dynamic/dependabot` runs from September to December 2026 fed tracking issues
(#976, #1166, #1260) the fleet worker could only close as "nothing to fix".
`partitionDependabotNoOps` reads the job logs of failed `dynamic/dependabot/*`
runs only, and suppresses one when its log carries `"command":"security"` and
its final `| Type | Details |` error table lists nothing but
`security_update_not_possible`, `security_update_not_needed` or
`pull_request_exists_for_security_update`. A config error
(`dependency_file_not_found`), any other type, or a log with no table stays
alertable, and a log-fetch error fails SOFT the same way. The vulnerability stays
on the Dependabot alerts tab, which the daily security triage reads; a
`::notice::` lists the suppressed run ids.

**Absence is not health: dead scheduled workflows (#258).** A workflow GitHub
auto-disabled emits no runs, so the audit once called the repo healthy and
closed an open issue. `GET /repos/{repo}/actions/workflows` `state` now feeds
the same finding set and lifecycle. Do not undo:

- **`DEAD_WORKFLOW_STATES` is `disabled_inactivity` + `disabled_manually`
  only.** `deleted` and `disabled_fork` are deliberate exclusions.
- **Public repos only** (the 60-day auto-disable applies to public repos).
  `isPublicRepo`/`isPrivateRepo` demand a strict boolean `private`; anything
  else is a probe failure, never a skip.
- **UNKNOWN never reads as "no findings."** A failed probe sets
  `deadProbeFailed`: no auto-close, `::notice::`, red run.
- **`disabled_inactivity` skips the per-workflow schedule-runs probe**
  (`SELF_EVIDENCING_CRON_STATES`): the state itself proves a cron, and "no run
  records" cannot tell "never a cron" from "records deleted". This premise is
  GitHub's documented behavior, not measured here. `disabled_manually` KEEPS
  the probe (`workflowScheduledRunsEndpoint`), or every hand-disabled workflow
  would block auto-close forever. That probe fails SOFT (unreadable stays
  reported); the "schedule probe fails SOFT" fixtures in
  `e2e/scheduled-run-health.test.js` use `disabled_manually` on purpose
  (with `disabled_inactivity` they call the probe zero times: a vacuous green).
  Do not use YAML to detect a cron: no consumer workflow is on disk, there is
  no YAML parser in the runtime, and the file may have lost `on: schedule`.
- Dead workflows dedupe on a separate `<!-- dead-workflows: … -->` block keyed
  by file basename, reported once per tracking issue.
- **A TRUNCATED listing is UNKNOWN too (#425).** Fewer runs than `total_count`,
  the 1,000-result cap, or an exhausted page cap with no `total_count` reds the
  run, suppresses the auto-close, and prints an `::error::` with both counts.

**Exit-code contract.** Green when the alert was filed or updated (the issue is
the channel); red only when the audit itself is broken. Same contract as
`audit-editorial-labels.js --fix`. A probe that could not answer is the audit
failing, so it reds the run; the next day's run reports it.

**Callers.** `self-scheduled-run-health.yml` (cron `47 8 * * *` in
`.github/scheduler.yml`, plus dispatch; no workflow here has `on: schedule`);
consumers get `examples/site/.github/workflows/scheduled-run-health.yml`
(seeded by `platform-bump`). Grant `actions: read` + `issues: write`; declare
the dispatch `dry_run` as `type: string`, `fromJSON`-coerced (a typed boolean
startup-fails the handoff). Lint: `e2e/scheduled-run-health.test.js`
(in `PLATFORM_META_SPECS`).

### The no-recent-success lane (#313)

Conclusion-keyed lanes miss a workflow that never fails but never succeeds:
`repo-settings-apply.yml` ran eleven days, all `cancelled`, converging nothing.
This lane asks only "did it SUCCEED lately?", so `cancelled`, starvation and a
wedged approval gate all reach it.

- **Candidates** are workflows already in the first lane's schedule runs: no
  extra listing call, and a weekly cron is never judged on a day it did not fire.
- **Stale** when there is no success in the last `STALE_SCAN_RUNS` (20) runs
  with at least `STALE_MIN_RUNS` (3) on record, or the last success is older
  than `--stale-days` (default 14, the reusable's `stale_days` input).
- **A probe error is UNKNOWN** (`staleProbeFailed`): no auto-close, red audit.
  The opposite fail-soft direction from `partitionStarvedRuns` and
  `filterDeadScheduledWorkflows`, because a false staleness alert is the error
  here.
- **A success in the 48h window listing decides it without the history call.**
  A history listing missing a window run newer than its own oldest run is a
  stale snapshot and scores UNKNOWN (`probeFailed`), never stale
  (jodidaniel.com#264).
- Dedupe channel: `<!-- stale-workflows: … -->`. The close gate requires all
  lanes clean.

### A later success does not clear a failure (2026-09-15)

The close rule stays "a full window passes clean". Letting a later success
clear a failure closes issues a day sooner but never reports 28-31 failures
(including most of #279's). Evidence and the alternatives measured:
`docs/HEALTH-AUDIT-CLOSE-RULE.md` (data in `docs/health-audit-close-rule/`).
Read it before touching the close gate.

### Dependabot config health is deliberately NOT a lane here (#429)

GitHub's verdict on `.github/dependabot.yml` is a check run from the
`dependabot` app on the commit that changed it, which this audit never reads.
The detector is a daily sweep in `_agent-guidance` that files an issue in the
affected repo. Why not here:

- **Reach:** only 10 of the 21 repos under the two owners run this audit, and
  most callers lag (#424).
- **Silence scores wrong:** an invalid config replacing a valid one keeps update
  jobs running green, so a "no recent Dependabot job" lane would read healthy.
- **The check sits on the merge commit**, not the path commit
  `commits?path=` returns.
- **SchemaStore's schema passes files GitHub rejects**
  (`cooldown.semver-major-days` on any ecosystem).

Decision and threshold:
https://github.com/Adam-S-Daniel/cms-platform/issues/429#issuecomment-5687542401.

## An UNAPPROVED environment gate must not hold a concurrency group (#313)

`repo-settings-apply.yml` applied nothing for eleven days. A run parked at an
unapproved `environment:` gate is not finished, so it held the workflow-level
group for ten days, and `cancel-in-progress: false` keeps only the holder plus
the LATEST pending run: every other run was cancelled while pending, with zero
jobs.

**Read the JOBS, not the run conclusion or the YAML.** A run pending on
concurrency and a run waiting on a gate look alike from outside; only
`/actions/runs/<id>/jobs` tells them apart (`total_count: 0` = never started).

The invariant: **a job that can WAIT ON A HUMAN gets no workflow-level
concurrency group.** Scope the group to the job that writes, PER INDEPENDENT
UNIT OF WORK (next section), and let newest win.

- `plan` is read-only and has no group, so every run plans and publishes its
  summary, which makes a wedged gate visible.
- `apply` keeps the group with `cancel-in-progress: true`. What it cancels is
  normally a job parked at a gate having written nothing, superseded by a run
  that planned against newer `main`. It also makes overlapping applies
  impossible. The residual risk is the ~10s a live apply takes; the script
  converges and `fail-fast: false` already accepts a partial matrix.
- This deliberately reverses the v0.1.27 half-apply lesson.
  `e2e/repo-settings-apply.test.js` inverts that assertion; do not "restore" it.

This is not the "a required check gets no `concurrency` group" rule
(`repo-settings-apply` publishes no required context). The shared lesson:
anything that can occupy a group indefinitely turns every later run into a
silent, job-less cancellation.

### `analytics-stacks.yml`: the second human-gated job (#1331)

`analytics-stacks.yml`'s `deploy-approved` job waits at the site's `aws`
environment for every analytics stack change that is not routine. It has no
concurrency group, and neither has the workflow or its `examples/site` caller.
The job before it, `deploy`, keeps a job-level group
(`analytics-stacks-deploy`, `cancel-in-progress: false`): it never waits on a
person, and it stops two runs building change sets on one stack at once. A
newer bump's run therefore never queues behind an unapproved one. The group
queues runs in the order their checks finish, not push order, so both deploy
jobs read `platform.lock` on `main` first (and `deploy` again before a routine
execute): a superseded run deletes its change sets and ends green, and an
older release never overwrites a newer one. `deploy` also checks the `aws` environment
exists with a required reviewer and a `main`-only branch policy
(`scripts/verify-repo-settings-environment.js`) before `deploy-approved` can
name it, because naming a missing environment creates it unprotected. Locked by
`e2e/analytics-stacks-workflows.test.js`. It publishes no required context.

`site-stacks-check.yml` (#1343) is the daily read-only sibling: dispatch-only,
no concurrency group, no `paths` filter, no required context. A finding opens or
updates one `site-stacks` issue and the run stays green; an unassumable check
role is a finding (`continue-on-error` on the assume step), so a site whose
aws-estate trust is not yet deployed does not go red. Locked by
`e2e/site-stacks-check-workflow.test.js`.

### The sequel: a constant group across a MATRIX is the same bug, renamed

`apply` is a two-leg matrix (one per owner; an installation token is per
owner), and **a job-level `concurrency` block applies to each leg separately**.
A constant group name had one leg kill the other within a second, every run.
For four days the one real drift (#310, on the `Adam-S-Daniel` leg) was never
applied, while two human approvals landed on the `jodidaniel` leg, which had
nothing to do.

- **Interpolate the matrix axis:** `group: repo-settings-apply-${{ matrix.owner }}`.
  `e2e/repo-settings-apply.test.js` asserts it on both lanes (proven red with the
  constant).
- **The run conclusion lies:** a run with an approved, successful leg concluded
  `cancelled` (#319). Read the jobs.

### The third layer: a gate nobody can refuse is not a control

A gate that fires daily on routine tightenings trains the reviewer to click.
`scripts/repo-settings-write-risk.js` classifies every planned write:

- **Applied unattended** (cannot reduce protection): a required check ADDED, a
  merge method DISABLED, `sha_pinning_required` on, a stricter fork-PR approval
  policy, a ruleset created, an environment created from the manifest.
- **Sent to a human:** a required check removed, a bypass actor added,
  enforcement relaxed, ref conditions moved, a rule dropped, any `pull_request`
  parameter change, and **anything unrecognized**. It is an ALLOWLIST.

Both of these are load-bearing:

1. **Fail closed.** A false GATED costs one click; a false SAFE is an
   unattended weakening write.
2. **Enforced at WRITE time.** The ungated lane passes `--refuse-weakening`,
   which re-derives the verdict from the plan it is about to apply and refuses
   the whole plan if anything is gated-class. A wrong `if:` costs a red job,
   never a weakening write.

**A human who is needed is told.** The plan job opens an assigned issue naming
the run, approval URL, reviewers and the writes needing a look, and closes it
when the gate resolves; a later no-approval run closes a stale one. The issue
carries a `<!-- run:N -->` marker so a superseded run cannot close the live
request (`scripts/gate-approval-issue.js`).

**What they are told is a diff.** `scripts/audit-repo-settings.js --plan-json`
writes each write with its verdict, reason and facet-level `changes` (for a
ruleset PUT: id, settings URL, governed refs). The gated reason names what an
actor IS (`RepositoryRole 5 = admin (bypass: always)`; fixed ids: maintain 2,
write 4, admin 5). The issue and job summary render each write as a
```` ```diff ```` fence, gated writes first, the full audit output under
`<details>`. `gate-approval-issue.js render` prints the same to stdout.

### Read-only ruleset plans cannot verify bypass actors

The plan job deliberately mints `administration=read`. GitHub's
[`GET /repos/{owner}/{repo}/rulesets/{ruleset_id}`](https://docs.github.com/en/rest/repos/rules#get-a-repository-ruleset)
omits `bypass_actors` unless the caller has repository-ruleset write access, so
an absent field is unknown — it is not an empty actor list. Treating it as `[]`
fabricated a daily `[] -> admin` drift on both consumer feature rulesets.

- The read-only audit reports the field as `UNVERIFIABLE` and never plans a
  bypass-only write from that absence. It still plans other visible drift on
  the same ruleset.
- A ruleset `PUT` replaces the full body, so the classifier gates such a plan
  with `cannot verify live bypass_actors` when the manifest's list is non-empty
  or omitted (it could add an actor). A declared `bypass_actors: []` can only
  remove actors, so that `PUT` is classified on its other deltas and applies
  unattended when they are safe.
- The approved apply mints a write-scoped token and replans before writing.
  Approval does not expand the planner token or grant lasting credential scope.
  Bypass-only drift therefore cannot be detected by the scheduled read-only
  scan; `--refuse-weakening` remains the enforcement for the unattended lane.

For an admin-visible check without applying anything, use plan-only mode (omit
`--yes`):

```bash
node scripts/audit-repo-settings.js --fix
```

### Two clean-merging PRs made the classifier fail OPEN, six minutes apart

The classifier and the `securityWrites` bucket (#355) merged six minutes apart,
each correct against its own base. `planWrites()` iterated a hardcoded bucket
list, so security writes were invisible: a security-only plan never applied,
and a mixed plan with a security DELETE would have routed ungated. An allowlist
over a data structure someone else owns fails open by default. Two guards in
`e2e/repo-settings-audit.test.js` hold the line:

- **A cross-check that PARSES `buildFixPlan`'s `plan.push({...})`** (acorn) and
  fails on any key `repo-settings-write-risk.js` does not know. A new surface
  needs a `classifyWrite` case or an explicit unfixable/metadata entry.
- **An unrecognized bucket classifies as GATED at runtime** and counts as a
  write. An EMPTY unknown bucket is not a write.

### A plan can be non-empty and have nothing to apply

`buildFixPlan` emits an entry for any finding, including ones `--fix --yes`
refuses to write (a manual-only key like `default_branch`, a fix-skipped
ruleset, an unmanaged live ruleset, a fix-forbidden environment). Plan-only now
exits 0 when there are no applicable WRITES and lists what needs manual
reconciliation; the post-apply re-audit separates a failed write from a finding
the tool declines to write.

### The second layer: a lossy PUT is refused, and that is correct

A manifest-built PUT replaces a rule body wholesale, so a live ruleset carrying
a field the manifest lacks is fix-skipped (`SKIPPED ruleset "main" — its live
body carries an unknown non-allowlisted field`). Applying would silently turn
that protection off. When this fires, add the field to
`repo-settings.yml`. The `rule-param-extra` informational prints its live
VALUE, which decides whether to declare it as is (the
`require_extra_approval_for_unattributed_changes` case) or as `false`.

## E2E local webServer: decap readiness + :4000 crash resilience

`e2e/playwright.config.js`'s local lane (`TARGET=local`) starts two webServers,
both lint-locked by `e2e/webserver-readiness.test.js` (AST).

- **decap-server (:8081) waits on `port: 8081` (TCP), NOT a `url:` probe.**
  decap-server returns 404 for every GET route and Playwright accepts only
  200-403, so a `url:` probe times the lane out. TCP is the only form that works.
- **The :4000 static server is `e2e/static-serve.js`, NOT bare `serve` (#1815).**
  Bare `serve@14` pipes a file ReadStream with no `'error'` listener, so a racy
  ENOENT on a `_site/admin/*` asset crashes the shared server and fails every
  later `@admin` spec (an 85-failure cascade that wedged the prod loops).
  `static-serve.js` keeps the same engine and config but attaches the listener
  plus an `uncaughtException` backstop. Never reintroduce bare `serve … -l 4000`.

## A cancelled required check blocks the merge (#1815)

Symptom: every required check green, auto-merge armed, `mergeStateStatus:
BLOCKED`, and `gh api -X PUT repos/<r>/pulls/<n>/merge` returns
`405: Required status check "<ctx>" is cancelled`. A **cancelled check run for
a required context shadows the success on the same head sha**; GitHub picks
between them non-deterministically, and no merge mechanism (auto-merge,
`pulls.merge`, the nudge) overrides it.

**Rule: no required context may end `cancelled`.** Route one is a
`concurrency` group on a job that fires more than once per sha. Label flips
(`cms/draft`→`cms/ready`→`decap-cms/*`) keep the sha, and webhook latency can
land an `opened` run after a force-push on the same sha too (adamdaniel.ai PR
#3006), so **no trigger set is collision-free**. A required-context publisher
gets NO `concurrency` block at all. `cancel-in-progress: false` is not enough:
GitHub keeps the running run plus only the latest pending one and cancels the
rest (v0.1.27 tried it; v0.1.28 removed the group). The old
`push`/`synchronize` carve-out was withdrawn at #285: `secrets-scan.yml`,
`visual-regression.yml` and `self-ci.yml` carry no `concurrency:` block. The
accepted cost is superseded runs finishing; runner minutes are recoverable, a
wedged required check is not.

Locks: `e2e/workflow-graph.test.js` (`validate-content` in
`cms-editorial-workflow.yml`), `e2e/required-context-cancellable.test.js`
(every required context, platform tree + `examples/site` templates), and its
consumer-mode sibling `e2e/consumer-required-context-cancellable.test.js`.

**One non-required job keeps its group on purpose.** `auto-merge-when-ready`
in `cms-editorial-workflow.yml` holds `cms-editorial-auto-merge-<pr>` with
`cancel-in-progress: false`, so a third ready-label run in a burst cancels the
pending one and leaves a cancelled check run on the head (3 on adamdaniel.ai,
4 on jodidaniel.com in the window #1274 measured). It stays: neither site's
`main` ruleset requires it (both required sets read 2026-12-14), so it cannot
shadow a required success, and `publish-watchdog.test.js` and the nudge
already tolerate a recent cancel of it. Requiring it would bring it under the
rule above.

**Fix it in the PLATFORM reusable.** A reusable's `concurrency` removal reaches
consumers with the `platform_ref` bump. A caller `on:`/`types:` change does not:
`platform-bump.yml` seeds only a MISSING caller, and
`check-platform-pin-consistency.js`'s `structuralShape()` excludes `on:`, so a
template-only trigger change reaches no live site while a lint over
`examples/site/` stays green.

### A `timeout-minutes` is the SECOND route to a cancelled required check (#289)

**A job killed at its `timeout-minutes` wall concludes `cancelled`, not
`timed_out`**, with the same unblockable 405. After v0.1.87 removed every
group, `parity / parity` and `preview-media / preview-media` still ended
`cancelled` on adamdaniel.ai at exactly 30 minutes (#3217, #3202). Removing
groups raises queueing, which counts against the wall.

**Fix: put the wall on a work job no ruleset names, and publish the context
from an unkillable gate**, not a bigger number:

- `parity-preview.yml`: work job `parity-probe` (`timeout-minutes: 30`), gate
  `parity` (`needs: parity-probe`, `if: ${{ always() }}`, no timeout) that
  fails unless `needs.parity-probe.result == 'success'`.
- `preview-media.yml`: `media-probe` + `preview-media`, same split.
- Same pattern as `e2e / e2e` in `e2e-tests.yml` and
  `visual-regression / approve-regression`.

**Only pages whose built HTML the PR changes are screenshotted (2026-12-08).**
`detect-changed-pages.js` marks every page changed on a `_config.yml`, layout,
include or CSS edit, and the spec captured every page twice: about 25 minutes
on jodidaniel.com (515 pages) for PR 716, which changed only a PDF-capture key
and rendered nothing differently. The `build-base` job now
builds the merge base too (its own `Gemfile.lock`, so a theme bump is compared
against the old gem; both builds with one `time:` taken once, or Jekyll's build
time leaks into page metadata; not a fixed past date, which hides every post
dated after it on a site without `future: true`) and `e2e/build-identical-pages.js` drops pages whose
`index.html` is byte-identical. Any changed shared file (CSS, JS, an image,
JSON, an `.html` other than `index.html`/`404.html`; not `admin/`, `.xml` or
`.txt`) keeps every page, the admin shells and new pages are always kept, and
any error leaves the full list with a warning annotation.
On jodidaniel.com's last eleven bumps it left 2 pages (the admin shells) and
added about 5 seconds.

**A capture never depends on how far an animation had got (2026-12-29).**
jodidaniel.com PR #1133 sent two byte-identical pages to review because their
load fade was shot part-way on one side. `e2e/wait-for-render.js` now also waits
for every CSS animation and transition that ends (5 s at most), and both sides
are shot with `STEADY_SCREENSHOT`, which makes Playwright finish a longer one and
show an endless one at rest. Rerunning that PR's own two builds, 60 pages: 25
had some pixel difference before, none after, in the same time. With the site in
live mode (its first 36 pages), 8 were reported different before, none after.
Motion drawn by script (a canvas, a `requestAnimationFrame` loop) is not covered.

**The before side is the merge-base build, served on the runner; pages run in
parallel and stop early (2026-12-08).** `e2e/visreg-sides.js`: once the
prefilter has written its `ready` marker, the spec compares the
HEAD build (port 4000) against the merge-base build (port 4001) instead of
`_site` against production, with production as the fallback. That removes the
CloudFront round trip and its timing flukes, and keeps changes merged to main
after the branch started out of this PR's review. Each test captures one page
on both sides and compares it on the spot; `playwright.regression.config.js`
runs 8 at a time (120 jodidaniel.com pages on 4 CPUs: 360 s serial, 100 s at 4,
62 s at 8, no gain past 8). Once `MAX_COMPARISONS` (the viewer's 5) pages
differ, the rest are skipped and recorded in `not-checked.txt` (status
`not-checked`, outside every count): review is already required and the viewer
is full. `e2e/visreg-capture-order.js` puts pages whose HTML did not change
first, spread across sections, so a broken shared file is found within a few
pages (a background-color CSS edit on all 514 jodidaniel.com pages: stopped
after 12 differing, 23 s). A shared change that alters nothing still checks
every page (about 4.5 minutes for 514 pages at 8 workers). Worker processes
share state only through append-only line files (`different.txt`,
`not-checked.txt`, `prod-missing.txt`).

**The pull request's code never runs where the verdict is made (#1197).** A
same-repository branch's Gemfile and `_plugins/*.rb` run during its Jekyll
build. When that build shared a job with the screenshots and
`compute-visual-diffs.js`, a plugin could write a clean `diffs.json` (or copy
its own build over the "before" side) and the required
`visual-regression / approve-regression` gate auto-passed. Now `build-head`
builds the pull request with a read-only token and no secrets, `build-base`
builds the merge base from main's own code, and `generate` downloads both as
artifacts and screenshots, compares and decides without running any file of
the pull request: its site checkout sits in `site/`, off the platform scripts'
module path, and it restores no npm, bundle or browser cache (see "No npm cache
in the pull request harness jobs" below). The
compute step fails on a missing, empty or malformed `diffs.json` and on a
capture that compared no page, and `approve-regression` fails when the head
build failed or `generate` did not run after it. What this does not stop: a
page's own JavaScript, served in the screenshot browser, can still choose what
to render; review of the diff is the guard for that. Locked by
`e2e/visual-regression-step-order.test.js`.

**No npm cache in the pull request harness jobs (owner decision, 2026-12-28).**
Four jobs run `npm ci` in `.cms-platform/e2e` with no cache, on purpose:
`e2e-tests.yml` `project`, `visual-regression.yml` `generate`,
`preview-media.yml` `media-probe` and `parity-preview.yml` `parity-probe`. Do
not add `cache: npm` or an `actions/cache` step for it.

- `project` runs the pull request's own code: its local lane builds the site
  with the branch's Gemfile and `_plugins/`.
- The other three run only platform scripts and read the site's tree as data,
  but that does not make a cache safe there. Every workflow on one pull request
  shares one cache scope, and `project` and `build-head` run pull request code
  in it. A restored cache is unpacked with absolute paths allowed (`tar -P`),
  so a planted one can overwrite any file the job later runs, and all three
  feed a required check.
- There is little to save: `npm ci` takes 7 to 11 seconds at the median (30
  successful runs of each workflow per site, 2026-12-28), and many runs skip
  the step.

Locked by `e2e/pr-harness-no-npm-cache.test.js`.

**The apt cache stays on (owner decision, 2026-12-29).** The one cache these
four jobs do restore is the apt `.deb` cache in `install-playwright-browsers`
(`docs/E2E-PARALLELISM.md`). Pull request code could plant one the same way, and
an exact hit installs its packages as root. It is kept because a slow mirror
once held a lane for 25 minutes and the reach of a planted one is small:

- **One pull request.** The planted entry sits in that pull request's cache
  scope. Other pull requests and `main` read only what the default branch saved.
- **What it can reach.** In `generate`: a fake clean `diffs.json`, which skips
  the visual review; the preview role, which can read, write and delete in that
  site's preview bucket (every open pull request's preview) and nothing else;
  and a job token with `contents: read` and `pull-requests: write`. In the two
  probe jobs: a false pass and the same kind of token.
- **What it cannot reach.** Pushing code, the production bucket and the private
  PDF archive. This relies on the split deploy roles
  (`docs/CONSUMER-PROVISIONING.md`, "Deploy roles") and on no job here using
  `CMS_E2E_PAT` on a pull request, which can push and approve the review gate.
  `parity-probe` did use it until 2026-12-29;
  `e2e/e2e-local-lane-no-pat.test.js` keeps it out.
- **Who could do it.** Someone who can push a branch gains nothing: they can
  edit a workflow in their own pull request and get more. That leaves a
  malicious package in a dependency update, and if that merges it runs in the
  production build, which is the bigger danger.

Revisit this if one of these jobs is ever given a stronger credential.

**The comparison video shows only visually different pages, and new pages are not regressions.**
A page is "new" only when the before side (the merge-base build, or production in the fallback) confirms absence (HTTP 404/410, recorded in `prod-missing.txt` by `regression-video.spec.js`); `detect-changed-pages.js`'s `new` list just means the source file is absent from `origin/main`, so a renamed file or permalink takeover at a live address is fetched and compared normally (2026-12-06). If that fetch fails for another reason (timeout, 5xx), the spec still writes a "Before Version Unavailable" picture, so the page scores `different` and goes to manual review: the safe direction. A failed after-side capture leaves no after picture, which also scores `different`. Only a test that dies outright on both sides leaves `no-baseline`.
`visual-regression.yml` runs `compute-visual-diffs.js` first, then
`e2e/generate-video.sh`, which asks `e2e/video-page-list.js` for the page list
and drops every page not classified `different`: `identical` ones and `new` ones (a new page has no production side; by owner decision 2026-12-05 it neither counts toward `visuallyDifferent`, so never parks the PR in `regression-review`, nor appears in the PR comment, the reviews dashboard or its viewer). Rendering all of them cost a
jodidaniel.com platform bump (514 pages, none different) 13-16 minutes of
ffmpeg while `approve-regression` waited (2026-12-05). With nothing to show, the
video is a placeholder card naming how many pages were compared (new pages are not counted as compared; a changeset of only new pages says so), unless a
kept page made no segment because its screenshot is missing (the capture step
is `continue-on-error`): then the card says differing pages lack screenshots,
never "no differences"; and pages compared against no production screenshot
(`no-baseline`) are named as such, never counted as compared. It fails open:
a missing, unreadable or malformed `diffs.json` keeps every page (the old full
video) and prints a `::warning::`.

**The video is off by default; the viewer shows five pages and links the rest.**
The reusable's `comparison_video` input (boolean, default `false`) gates the
ffmpeg install and `generate-video.sh`; when on, the run writes `video: true`
into `diffs.json`, and only that flag makes the PR comment link `regression.mp4`
and the reviews dashboard show "Watch as a video" (no `window.CMS_*` global).
Off, the PNG sync and `regression.json` upload still run and `generate` still
succeeds, so `approve-regression` is unaffected. `compare.js` toggles at most
`MAX_COMPARISONS` (5) pages; every other page that looks different, including
one without pictures, is listed below it with preview and live links
(`splitForReview`, `e2e/visual-regression-comparison-video.test.js`).

`e2e/required-context-cancellable-utils.js`'s `cancellationHazards()` reports
four causes: a `concurrency` declaration at any of the four governing sites, a
`timeout-minutes` on the publishing job, a matrix publisher without
`strategy.fail-fast: false`, and a `needs:` publisher whose `if:` lacks
`always()` (it would SKIP instead of failing). Not visible to any lint: a human
Cancel, `gh run cancel`, GitHub's 6-hour job and 35-day run ceilings, runner
eviction, org cancellation policy.

**Do not add `cancelled` to `audit-scheduled-runs.js`'s `BAD_CONCLUSIONS`**:
the runner-starvation carve-out is a cancelled shape, and that audit scans
`schedule`/`push`, while this failure is on `pull_request`.

### A step that downloads Node carries its own wall (#1375)

**Every `actions/setup-node` step has a step-level `timeout-minutes`: 5, or 2
in a job walled at 5 minutes or less.** A step killed at its own wall is a
FAILED step, so its job and check run end `failure` within minutes. A job
killed at its JOB wall ends `cancelled`, the conclusion the rule above
forbids, and a job with no wall waits for GitHub's 360 minutes. Measured with
three one-minute walls on a scratch branch (run 50568359880):

| Wall | Step | Job and check run |
|---|---|---|
| step `timeout-minutes` | `failure`: "The action '<name>' has timed out after 1 minutes." | `failure`; the later step is skipped |
| the same step with `continue-on-error: true` | outcome `failure`, conclusion `success` | `success`; the later step runs |
| job `timeout-minutes` | `cancelled`: "The operation was canceled." | `cancelled` |

**The stall (2026-12-18, both consumers on v0.1.242).** The workflows ask for
Node 20. The `ubuntu-26.04` image does not carry it (its tool cache holds 22,
24 and 26), so every setup-node step downloads it. Five jobs stalled there
between 20:23 and 21:32 UTC, out of the 906 setup-node steps in each site's
600 runs up to 22:28 UTC that evening:

| Job | Setup Node ran | Ended by |
|---|---|---|
| jodidaniel.com `e2e / project (chromium-mobile)` (job 155433783190) | 44 min 57 s | the 45-minute job wall: `cancelled` |
| adamdaniel.ai `e2e / project (chromium-large-text)` (155438332073) | 22 min 3 s | a cancel of the run |
| adamdaniel.ai `prerelease-guard / prerelease-guard` (155447600926), a required check with no job wall | 6 min 52 s | a cancel of the run |
| adamdaniel.ai `preview-media / media-probe` (155455024885) | 8 min 31 s | a cancel of the run |
| adamdaniel.ai `signal / signal` (155474434811) | 4 min 56 s | the 5-minute job wall: `cancelled` |

In the first four, the first download request hung until the action's own
"Request timeout" six minutes later, its retry succeeded within 20 seconds,
the step printed `node: v20.20.2`, and then the step never exited (38 minutes
more in the first row); the fifth met its job wall while that first request
still hung. Thirteen sibling project jobs of that jodidaniel.com run set Node
up in 3 to 5 seconds in the same half minute: a stall is one connection's bad
luck, not a slow network. This repo's own runs
show none (0 of 571 steps over the 400 runs to 2026-12-19, and none in its 60
cancelled runs since June).

**Why 5.** A healthy step takes seconds: those 571 ran 3 s to 62 s (median 5 s,
p99 11 s; the 62 s one was a slow download that finished), and the sites' 901
healthy steps in the incident hours ran 2 s to 37 s. No larger number rescues
a stalled step, because it hangs after its work is done; five minutes is about
five times the slowest healthy step and under the action's six-minute request
timeout. **Why not a retry.** A second setup-node behind `continue-on-error`
would turn a stall into a two-minute delay, but it doubles 49 steps and their
`with:` blocks for an event seen on one day. Asking for a Node version the
image already holds removes the download, and with it the stall.

**Node 24 since v0.1.244.** Every `setup-node` step here asks for Node 24,
which both `ubuntu-24.04` and `ubuntu-26.04` keep in their tool cache (24 is
the default on 26.04), so the step is a local lookup on either image
`ubuntu-latest` points at and fetches nothing (#1375). Node 20 reached end of
life in April 2026. The step walls stay: they cost nothing and still cover a
runner image that drops 24 from its cache.

`e2e/setup-node-bounded.test.js` locks the rule, and two shapes a bare "has a
timeout" check would miss:

- **A job wall at or below the step wall fires first**, and the job ends
  `cancelled` after all (the last row above). Hence 2 in the four jobs walled
  at 5 minutes or less.
- **A composite action's step cannot carry `timeout-minutes`**: the runner's
  action schema has no such key. `repo-settings-converge` runs setup-node, so
  each job that calls it must first run a bounded setup-node for the same
  version; the composite's copy is then served from the runner's tool cache
  ("Found in cache @ /opt/hostedtoolcache/node/20.20.2/x64", job 154719757138)
  and downloads nothing.

Not covered: the other steps that fetch from the network (checkout,
setup-ruby, cache and artifact steps).

## A required context has one publisher (#1276)

A REQUIRED context must be reported by exactly one workflow per head commit.
Both consumers published `e2e / e2e` from two: `e2e-tests.yml` (the real
Playwright lane, with a trigger-level `paths-ignore`) and `e2e-stub.yml` (a
five-second synthetic success with the same list as `paths`). The two filters
are not complements: `paths` starts the stub when ANY changed file matches,
`paths-ignore` skips the real lane only when EVERY file does. So a pull request
touching `AGENTS.md` plus one other file started both, and the stub went green
two to seventeen minutes before the real check run existed. On 2026-12-08 the
AGENTS.md sync auto-merged inside that gap on both sites
([adamdaniel.ai PR 5374](https://github.com/Adam-S-Daniel/adamdaniel.ai/pull/5374),
merged 16:09:13Z, real gate started 16:11:25Z;
[jodidaniel.com PR 719](https://github.com/jodidaniel/jodidaniel.com/pull/719),
merged 16:09:26Z, real gate started 16:10:50Z). Both real runs passed
afterwards. A ruleset cannot tell the two apart: both come from the same app,
so an integration id does not help.

The rule since v0.1.222: **a caller that publishes a required context carries
no `paths` or `paths-ignore` on its trigger.** The list moves into the
reusable as an input (`e2e-tests.yml`'s `paths_ignore`), the `content-route`
composite routes `content` when every changed path is on it
(`e2e/paths-ignore-route.js`; `.github/workflows/` is never ignored), and the
job reports success without running a test. `e2e/required-context-single-publisher.test.js`
locks the platform side; `e2e/consumer-required-check-mirrors.test.js` runs in
each site's own lane and fails a site caller that still filters its trigger or
still has a stub. Callers that publish nothing required keep their path
filters (`.github/workflows/README.md`).

## E2E workflow matrix (ported)

Every e2e workflow is a **reusable `workflow_call` here plus a thin caller in
`examples/site/.github/workflows/`**. Each reusable checks the platform out
into `.cms-platform/` and calls composites as `./.cms-platform/.github/actions/…`.

| Reusable | Caller trigger | Notes |
|---|---|---|
| `e2e-tests` | pull_request | → `docs/E2E-PARALLELISM.md` |
| `parity-preview`, `preview-media` | pull_request | always-run + early-skip: the reusable's salient detector IS the skip, so the caller has NO `paths:` (missing-check trap) |
| `canary-prod` | scheduler dispatch + dispatch | |
| `warm-e2e-apt-cache` | scheduler dispatch + dispatch | seeds the apt `.deb` cache (default-branch-only saves) |
| `cms-publish-loop-prod`, `cms-media-roundtrip`, `cms-publish-loop-host` | push + dispatch (media, host: + scheduler dispatch) | the three real-prod loops, below |
| `visual-regression` | pull_request | lints `e2e/visual-regression-content-skip.test.js`, `e2e/visual-regression-skip-review.test.js` (content-skip list, `visually-different` output, conditional `regression-review` environment) |

**The three prod loops** (lint `e2e/workflow-prod-loop-serialized.test.js`):

- Each loop job carries the byte-identical `prod-mutating-loop` group (HARD
  mutual exclusion), a `recursion-gate` job and the `await-prod-deploy` gate.
- The example callers' push triggers are **pairwise-disjoint** (#70): prod OWNS
  the shared infra paths (`admin/**`, `playwright.config.js`, `package*.json`,
  `_config.yml`, `_layouts/post.html`); media and host cover them by weekly
  cron (host Tuesday, scheduled-publish Wednesday, media Thursday). One push cannot fire two loops and evict one in the shared lane.
- **The lane is REPOSITORY-scoped.** Actions has no cross-repo concurrency, and
  the group is evaluated in the caller's repo, so the two consumers' loops can
  and should overlap (verified: overlapping runs both succeed). Do NOT add
  `${{ github.repository }}` to the group: a no-op that breaks byte-identity.

Composites: `.github/actions/await-prod-deploy` (deploy-wait URL from a
`prod-url` input) and `.github/actions/cms-recursion-gate` (resolves
`e2e/cms-recursion-churn.js` from the workspace or `.cms-platform/`).

**Deliberately not ported** (adamdaniel-only; see each workflow's
"PLATFORM PORT NOTES" header): the GHCR prebaked runner image, `build-image`
jobs and `container:` blocks (deps install inline). Ported helpers: `scripts/diagnose-stuck-pr.js`
(via `e2e/with-stuck-pr-diagnostic.js`), `scripts/auto-resolve-newline-conflict.js`;
see [`STUCK-PR-TRIAGE.md`](STUCK-PR-TRIAGE.md). `visual-regression` needs a buildable
Jekyll site, AWS OIDC/S3/CloudFront and a `regression-review` environment;
baselines are per site.

### Prod-loop deploy-lane diagnostic — judge on the spec's OWN deploy (#21)

The prod loops watch **Decap → cms PR → auto-merge → deploy-production → URL
reflects**. When the URL does not reflect, `e2e/deploy-pill.js`'s
`waitForChangeReflected` asks `makeDeployQueueExtender`
(`e2e/github-actions-poll.js`) whether to keep waiting or call a real miss.

**Verdicts** (anchored on the create PR's `merged_at`, passed as
`getMergedAt`; only `deploy-production` runs with `created_at >= mergedAt`
count):

| `verdict.kind` | When | `realMiss` |
|---|---|---|
| `deploy-completed-url-missing` | a run fired and completed; the failure is serving (S3 sync / CloudFront / cache) | false |
| `pr-awaiting-required-check` / `pr-required-check-red` | the PR has not merged (`getPr` supplied); bounded extension | false |
| `no-deploy-fired` | the PR merged (or no PR info) and no run fired, lane idle | true |

- `deploy-pill.js` reads `onBudgetExhausted.verdict` and reports the true leg.
  Without `mergedAt` the legacy sliding-window heuristic (`recentWindowMs`)
  decides; it mis-called "quiescent" after the spec's own deploy had finished.
- **`no-deploy-fired` must stay reachable** (a unit test locks it).
- Extension is double-bounded: `maxTotalExtendMs` in the extender,
  `maxExtensions` in `waitForChangeReflected`.
- The forward/create legs pass `getPr`; the rest stay bare on purpose (no PR in
  scope: delete legs, `cms-unpublish-republish`). The extender asks "has the PR
  merged?" rather than taking a `requiredContexts` list, because there is no
  single source of those lists (#215).
- **#21 is not a theme defect.** The 2099 canary's page builds;
  `exclude_e2e_posts` only hides it (`sitemap:false`, `feed_exclude:true`,
  `noindex,nofollow`), and the page still serves. Do not touch it to fix a
  reflect miss.
- Locks: `e2e/github-actions-poll.test.js`, `e2e/deploy-pill.test.js`.

**Budgets must span auto-merge latency (#1815).** A reflect leg shorter than
the ~30-min auto-merge wait gives up before the merge and reads an innocently
idle lane. `cms-media-roundtrip.spec.js`: `REFLECT_TIMEOUT_MS` and
`MERGE_TIMEOUT_MS` 30 min, `TEST_TIMEOUT_MS` 130 min; `cms-media-roundtrip.yml`
`timeout-minutes: 150`. Do NOT shrink them. `e2e/cms-loop-budget-alignment.test.js`
locks: media's min reflect leg ≥ prod-mutate's and ≥ 30 min, media's
`waitForMerge` ≥ prod-mutate's, media's `TEST_TIMEOUT_MS` ≥ prod-mutate's, and
the spec timeout fits the job's `timeout-minutes`.

**The DELETE leg (#45).** The loops delete the canary in the editor and wait for
`/blog/<slug>/` to 404. `confirmEditorDelete` (`e2e/cms-editor-ui.js`) awaits
the `POST /git/trees` as proof the delete was dispatched, so a silent no-op is
not mistaken for a reflect miss (see the `browser-testing` skill). The UI only
uses the git data API; the ruleset rejects the final
`PATCH /git/refs/heads/main` with 422, and `theme/admin/publish-via-auto-merge.js`
catches that, opens a `cms/` PR at the deletion commit labeled `cms/ready`, and
auto-merge lands it. `e2e/cms-delete-published.spec.js` covers that recovery.

### Ephemeral canary branch hygiene (#22)

The prod loops push per-run branches that orphan when a run fails:
`cms/posts/2099-12-31-e2e-prod-mutate-<runId>`,
`cms/posts/2099-12-31-e2e-media-roundtrip-<runId>`, and the host loop's
`cms/e2e/canary-*`, `cms/e2e-fixture/*`, `cms/e2e_fixture/*` (the single-page
loops' hidden entry) and `cms/media/{0-,}e2e-publish-loop-*`. Two defenses:

- **An `if: always()` cleanup step** in each loop reusable, FAIL-OPEN
  (`continue-on-error: true`, every delete `|| echo`-guarded), deletes every
  branch on the loop's own prefix with **no open PR**. Auth: `CMS_E2E_PAT`.
- **`sweep-stale-cms-prs.yml`**'s `TEST_ONLY_PATTERNS` includes both
  `cms/posts/2099-12-31-e2e-{prod-mutate,media-roundtrip}-` prefixes (never
  human-authored) and the single-page loops' prefixes, so the daily sweep reaps
  them too. Those loops refuse to start while the hidden entry's PR is open, so
  without the sweep one killed run would block every later one.

The cleanup is one composite, `prune-ephemeral-branches`; each loop passes its
own `prefixes` (one per line, each starting `cms/`). Lock:
`e2e/workflow-loop-branch-cleanup.test.js`. A new ephemeral prefix goes in its
loop's `prefixes`, that lint, and the sweep safelist.

The sweep's PR-listing steps send their reads through `gh_read`, which retries a
transient 5xx or network error twice (5 s, 15 s) before failing with gh's own
message: one GraphQL 504 turned the daily run red (adamdaniel.ai run
46265393992). Writes are not retried, since a timed-out write that landed would
double-comment. Same lock.

### A bump push fires ALL THREE loops, so exactly one of them runs

A bump rewrites the `uses:@<ref>` pin in every loop's own workflow file, which
is each loop's own trigger path, so a bump fires all three at once and the
shared group drops a co-arriving sibling. The `recursion-gate` bump rule (#57)
prevents that: on a bump-only push only the host loop (`BUMP_LOOP`) runs, after
`await-prod-deploy` sees the bump live, and the others skip. `isBumpOnlyPush`
(`e2e/cms-recursion-churn.js`) accepts version pins plus paths that cannot
change the built site (`AGENTS.md`, `CLAUDE.md`, `README.md`, `LICENSE`,
`docs/**`), so a doc fix riding the bump PR still counts as a bump. Real
content, a script, config or CSS runs every loop. Lock:
`e2e/cms-recursion-churn.test.js`.

Two more skips narrow the host loop and the media round trip, the only loops that pass
the gate a `heavy-job`:

- **No publish-path change.** A bump whose platform diff, between the old and new
  `platform_ref`, touches nothing on the publish path skips the host loop too
  (`e2e/publish-path.js`; lock `e2e/publish-path.test.js`).
- **A scheduled run after a recent green one.** A scheduled run skips when the same loop's
  heavy job passed on `main` in the last 20 hours against the same code
  (`e2e/loop-recent-green.js`; lock `e2e/loop-recent-green.test.js`). The fleet
  scheduler's dispatch (`asd-fleet-workflow-scheduler[bot]`) counts as scheduled; a
  person's or agent's dispatch always runs. A skipped run is not evidence, so skips
  never chain. The window is 20 hours, not 24: while the loops ran daily (until 2026-12-28;
  weekly since), at 24 each run found the previous
  day's scheduled pass and skipped, so the loop ran every other day.

Until 2026-12-11 the rule skipped all three, on the theory that the bump PR's
e2e and deploy validated it. Those run on the preview build, never production's
admin host or publish chain, so v0.1.96 (#382), v0.1.99 (#386) and v0.1.215
(adamdaniel.ai #5456) each broke production publishing and nothing noticed until
the next day's scheduled loop, which no one was watching. Do not go back to
skipping every loop on a bump.

## Workflow interpolation sinks: `run:` AND `with.script` (#261)

`e2e/workflow-injection-lint.test.js` is the standing guard. The invariant:
**a `${{ … }}` expression must never be expanded into text that is later
PARSED as code**: neither a `run:` shell body nor an `actions/github-script`
`with.script` JS body. The runner substitutes the value into the command text
before bash or the script eval parses it. The fix is an `env:` binding read as
`"$NAME"` or `process.env.NAME`, which leaves the command text byte-identical
whatever the value. (#259 fixed one expression; this lint fixes the shape.)

### Two corrections to the permanent record

Issue #261's body is wrong on two counts, refuted by a parser scan:

1. `with.script` sinks DID exist (`deploy-preview.yml` "Post preview URL
   comment", `deploy-production.yml` "Update GitHub Deployment status").
   `e2e/deploy-preview-cms-slug.test.js` checks only the slug output.
2. "Six residual `${{ github.event.* }}`" was one file. Repo-wide there were 13
   sinks (run + `with.script`); all are bound and the lint holds the tree at zero.

### What the lint scans, and what it deliberately does not

- **Arm 1, `run:` bodies:** red on any interpolation that references
  `github.event`, `github.head_ref` or `github.base_ref` in **any spelling**,
  matched on lexed path SEGMENTS, so `github.event_name` (a closed enum) stays
  unflagged in every spelling.
- **Arm 2, `with.script` bodies:** red on ANY interpolation, no allowlist.
  Every value a script needs is reachable through `process.env` or `context`.
- **Not scanned:** `if:`, `env:` and other `with:` keys. The value never
  becomes code there, and binding there IS the fix
  (`deploy-production.yml`'s `if: always() && steps.deploy-start.outputs.deployment_id`
  must stay as it is).
- **`steps.*.outputs.*` and `inputs.*` are excluded from arm 1 per site, not
  because they are safe.** Each current site was traced to a closed value space
  (`parity-preview.yml`'s `steps.select.outputs.specs` from
  `PARITY_PREVIEW_SPECS`; `scripts/cms-preview-slug.sh` sanitizes to
  `[a-z0-9-]`). A new site owes that trace. **Do not delete
  `e2e/deploy-preview-cms-slug.test.js` as redundant**: it is the only coverage
  for the slug output and would reopen #259.

### The waiver, and why it matches ABSOLUTE file lines

An occurrence is allowed only with `# injection-allow: <reason>` on its own
line or the line immediately above (a bare marker grants nothing). The window
uses **absolute file lines**, so a one-line `run:` scalar can be waived from
above the `run:` key, and it anchors to the line the `${{` OPENS on. A marker
above an interior line of a split span, or a marker split across lines, grants
nothing: splitting can only lose a waiver. An `env:` binding read back as
`"$NAME"` needs no waiver; read back as `"${{ env.NAME }}"` it is flagged
(next section).

### Where the guarantee ends: the root set is a NAME SET, not dataflow

The real danger is dataflow; this lint does not do dataflow. Placement
(parsed bodies), spelling (lexed segments) and span boundary (lexed end) are
general by construction. **The root set is a list of names**, so a dangerous
value laundered through a root outside it is not caught. Deliberately outside:
`github.run_id`, `github.repository`, `needs.*`, `inputs.*`,
`steps.*.outputs.*` (traced per site; a new site owes the trace).

**`env.*` and `matrix.*` ARE in the set (#264).** Reading a binding back as an
expression puts the value in the command text again:

```yaml
env:
  BASE: ${{ github.event.pull_request.base.ref }}
run: git fetch --no-tags origin "$BASE"          # the fix — silent
run: git fetch --no-tags origin "${{ env.BASE }}" # the sink again — flagged
```

actionlint passes the second form (it has no dataflow rule), so it is no
backstop. Adding both roots changed no verdict on the tree; `env`/`matrix`
appear only under `env:`/`with:`/`name:`, which are not scanned. Widening the
set further is legitimate; claiming it complete is not.

### Five shapes that made the lint itself fail

Each has a canary case that goes red when its guard is removed.

- **One `test()` per FILE, never per offender.** Per-offender emits zero tests
  on a clean tree, and Playwright exits 1 on `No tests found`.
- **Match over the WHOLE parsed body, not per line.** `${{` and `}}` may sit on
  different lines; the runner reads one expression. Hits anchor to the line
  `${{` opens on. Do not "optimize" back to a per-line loop.
- **Lex expression paths; never regex the text.** Index syntax, insignificant
  whitespace (spaces and tabs) and case-insensitive names make
  `github['event']['pull_request']['base']['ref']`,
  `github . event . pull_request . base . ref` and
  `GitHub.Event.Pull_Request.Base.Ref` the same value, and actionlint flags
  `base.ref` in none of them. `contextPaths()` lexes; folded SEGMENTS are
  compared. Load-bearing properties:
  - segments are folded to lower case (index literals too; folding only adds
    hits);
  - an ANCESTOR of an unsafe root is unsafe (`toJSON(github.event)`,
    `${{ github }}`);
  - an unresolvable segment (dynamic index, function, `*`) matches any name;
  - `-` is a name character and `'` the only string delimiter (`a-b` is one
    segment; a `"`-quoted index is a lexer error and flags harmlessly).

  Do not text-rewrite `['x']` to `.x` and substring-test: it misses the case
  and `toJSON` forms.
- **Find the span END by lexing.** A `}}` inside a `'…'` literal is data, so
  `/\$\{\{[\s\S]*?\}\}/` hid everything after it
  (`"${{ '}}' != '' && github.event.pull_request.base.ref }}"`).
  `interpolations()` skips literals (and `''` escapes) via `endOfString()` and
  resumes at the span END (resuming at `open + 3` false-positives on a quoted
  `${{`). **Default-deny at the boundary:** a span whose literal never closes,
  that never reaches `}}`, or that steps over a character outside `LEXABLE` (the
  reference lexer's token-start charset, plus `-` and `\t`/`\n`/`\r`) is marked
  UNREADABLE and flagged in both arms. That last count closes spans cut short by
  `"`, backticks or a nested `${{`, without relying on actionlint.
- **The `with.script` extractor is STRUCTURAL** (`githubScriptBlocks()` in
  `e2e/workflow-yaml-utils.js`): it finds a step whose `uses:` matches an
  anchored `/^actions\/github-script@/` and reads `with.script` off that same
  mapping, never matching bodies by content.

The lexer (`interpolations`, `contextPaths`) lives in
`e2e/gha-expression-lexer.js` (#536), shared with the trust-boundary lint.

### What this bought, stated honestly

None of the 13 sinks was anonymously exploitable: PR numbers, SHAs,
`deployment_id` and `user.login` carry no shell metacharacters. The one
charset-injectable value, `github.event.pull_request.base.ref`, needs a branch
in the base repo (write access), and every current caller pins `base.ref` to
`main` with `branches: [main]`, a property of the consumer's caller, not the
reusable. The value is the lint blocking the next sink, plus defense-in-depth
on `user.login` under `pull_request_target`. Validate edits to
`deploy-preview.yml`/`deploy-production.yml` with the prod-mutate loop, not the
lint's exit code.

### Two things the lint cannot see

- **A half-applied fix.** Dropping a `${{ }}` without adding the `env:` key
  leaves `$NAME` empty and the lint green. A new binding in a block without
  `set -u` owes `set -euo pipefail` or an explicit non-empty assertion.
- **Consumers.** The spec is in `PLATFORM_META_SPECS` (registration is
  mandatory; the #16 guard reds otherwise), so consumer lanes skip it, like
  `e2e/workflow-shell-glob-lint.test.js`. A consumer caller that grows a sink is
  not caught here.

## The contributor trust boundary: fork code never meets a secret (#536)

A preview receives the editor's token, so the workflows that build PR code must
never run it with secrets or a write token. `e2e/contributor-trust-boundary-lint.test.js`
(platform, registered) and `e2e/consumer-contributor-trust-boundary-lint.test.js`
(consumer, deliberately unregistered) hold it: no `pull_request_target`; under
`workflow_run`, `issue_comment` and the other privileged contributor-fireable
triggers a read-only token, no head checkout, no head data passed to a
reusable, no artifact download; no `secrets: inherit` on a PR-reachable job; a
declared `permissions:` map; PR-head checkouts pinned to `head.sha`. A reusable
is judged under its callers' triggers. Policy and the fork trace:
`docs/ADMIN-AUTH-SECURITY.md` § "Outside contributors and previews".

## Editorial-workflow label audit (v0.1.6; self-heal + label-at-creation v0.1.48)

Decap re-runs its label migration (the persistent "Decap CMS is adding labels
to N of your Editorial Workflow entries" dialog) on **every** `/admin` load
while any open `cms/*` PR lacks its
`decap-cms/<draft|pending_review|pending_publish>` label. It is repo-wide, so
it shows on prod and every preview. Guards:

- `e2e/cms-editorial-label-migration.spec.js`: the dialog is absent, or gone
  after dismiss + 30s + reload.
- `scripts/audit-editorial-labels.js`: flags such PRs. With `--fix` (the
  reusable's default since v0.1.48) it SELF-HEALS: `decap-cms/pending_publish`
  when the PR carries `cms/ready`, else `decap-cms/draft`, and exits non-zero
  only when a fix did not stick. Detect-only was the wrong contract because a
  red scheduled run is invisible (it sat red for a week while the dialog was on
  prod).
- `.github/workflows/editorial-label-audit.yml`: reusable, called daily by
  consumers, sparse-checks out the script. The caller MUST pass
  `--repo ${{ github.repository }}` (v0.1.16; no git repo in the workspace) and
  grant `pull-requests: write` (reusable permissions are capped by the caller;
  with `read` the fix 403s and fails loud). Lint:
  `e2e/editorial-label-audit-repo.test.js`.
- **Label at creation (v0.1.48):** every non-Decap writer of a `cms/*` PR
  applies `decap-cms/pending_publish` with `cms/ready`: the
  publish-via-auto-merge shim's delete-recovery PRs, `e2e/cms-fixture-pr.js`
  seed/remove PRs, and `sweep-stale-cms-prs.yml`'s cleanup PRs. Decap labels its
  own.

## A consumer's own post-build verifier runs through `site-verify.yml` (#377)

jodidaniel.com's `scripts/verify-build-artifacts.rb` (~190 assertions over the
BUILT site) was cited as a guard and run by nothing, so a `pdf_public: true`
with no file reached prod. A consumer cannot own the workflow (workflow-SET
parity flags a caller absent from `examples/site/` as EXTRA), so it is a
platform seam: the `site-verify.yml` reusable plus a dictated thin caller that
`platform-bump` seeds (#315). Context: `site-verify / site-verify`. Lint:
`e2e/site-verify.test.js`.

- **Convention, not configuration.** No inputs or secrets. If the caller has
  `scripts/verify-build-artifacts.rb`, the reusable builds the site
  (`JEKYLL_ENV=production`) and runs it; otherwise a `::notice::` and success.
  Separately it runs `scripts/test-verify-build-artifacts.rb` with
  `bundle exec ruby` before building, if present (adamdaniel.ai has it).
- **A content-only PR skips the SELF-TESTS only** (they took over three of
  seven minutes per publish). The build, the verifier and the escaping lint
  always run; they are a content PR's gate in place of the browser matrix
  (`docs/CONTENT-PUBLISH-LATENCY.md` § "What shipped"). The sparse checkout
  fetches `e2e/content-route.js` and its modules; `e2e/site-verify.test.js`
  holds that list and the `if:`. The verifier step sets
  `SITE_VERIFY_SELF_TESTS_HANDLED=true` so a verifier that also runs its
  self-tests by default can skip them here.
- **No two files may share an address** (issue 1061).
  `scripts/destination-conflicts.rb` runs through the site's bundle on every
  route: it groups `Site#each_site_file` by `destination` (Jekyll only warns,
  then silently drops one file). It must load the site as `jekyll build` does,
  including `Jekyll::PluginManager.require_from_bundler`, or it misses the
  theme gem's generated pages. Files a post-write hook copies (the theme's
  `admin/`) are out of scope. Test: `theme/spec/destination_conflicts_test.rb`.
- **No post or page body may hold `${{`** (issue 1061).
  `scripts/liquid-expressions-in-content.rb` fails naming file and line; the
  author's fix is `{% raw %}` … `{% endraw %}`. It checks every collection
  document and every page under `pages/`, before Liquid, and only `${{` (a bare
  `{{ … }}` can be deliberate). Test:
  `theme/spec/liquid_expressions_in_content_test.rb`.
- **Work/gate split.** `verify` carries the wall; `site-verify` is the gate
  (`needs:` + `if: always()`, no `timeout-minutes`, no `concurrency`), checked
  via `cancellationHazards()`.
- **The caller has NO `paths-ignore`.** The verifier globs `**/*.pdf` over the
  whole tree, and a filter on a required check arms the missing-check trap.
- **Required only AFTER both consumers published it** (#371). Order: release,
  `platform-bump` seeds the caller, both consumers report green, then the
  `repo-settings.yml` entry and the nudge template's `required_contexts`.

## Liquid output is encoded where it prints: `liquid-escape-lint.rb`

The owner's rule (_agent-guidance#467): escape or encode untrusted data for
each output context, with a well-established library or built-in, just before
it is placed there; rejecting input is not a substitute. In Jekyll the
built-ins are Liquid's filters, so `scripts/liquid-escape-lint.rb` parses every
tracked `.html`/`.xml` template with the `liquid` gem and refuses any
`{{ ... }}` that does not END in an encoder for its context (table in the
file's header). It runs in three places:

- **Pre-commit** on staged files (`scripts/liquid-escape-lint.sh`, wired into
  `.githooks/pre-commit` and `.gitconfig-fragment`, delivered to consumers by
  `dev-hooks-sync.yml`). Skips with a notice without Ruby or the gem.
- **`site-verify.yml`** on consumers: fetches the platform's copy at
  `job.workflow_sha` (#424) and runs `--all .` with the site's bundle.
- **`ruby-theme-specs`** here: `theme/spec/liquid_escape_lint_test.rb` pins the
  rules and runs `--all` over this repo.

Two non-obvious decisions:

- **Inside `<script>`, only a number or script-safe JSON prints**:
  `| jsonify | replace: "<", "\u003c"` (a capture built from `jsonify`'d values
  may stand in for the `jsonify`). Anything else goes on a `data-` attribute
  with `| escape`, read via `document.currentScript.dataset`, as
  `theme/_includes/analytics/cloudwatch-rum.html` does. `<style>` and CDATA take
  numbers only.
- **Deliberate markup is an allowlist entry with a reason** in the repo's
  `.liquid-escape-allowlist.txt` (`<path> | <markup> | <reason>`), never a
  filter that only looks like an encoder. A stale entry fails the run.

## An excerpt in a listing prints through `listing_excerpt` (#1067)

A listing prints many posts' excerpts into one page, so a raw excerpt let one
post break or run code on every listing (a script tag merely mentioned in an
Excerpt field cut the home page to 1 row of 7), with every check green.
`{{ post | listing_excerpt }}` (`theme/lib/cms-platform-theme/listing_excerpt.rb`)
is the one way to print it:

- **A typed excerpt is text.** A `:site, :post_read` hook sets
  `excerpt_typed: true` when front matter set `excerpt:`; the filter
  HTML-escapes it.
- **An excerpt cut from the body is reduced to an allowlist by the Sanitize
  gem** (paragraphs, block quotes, emphasis, inline code, links and images with
  an http, https, mailto or relative address), parsed with Nokogiri's HTML5
  parser. The theme gemspec pins `sanitize` AND `nokogiri` exactly; a site must
  not declare either, and a version moves only through the gemspec
  (`theme/spec/gemspec_pins_test.rb`).
- The filter takes the POST, not `post.excerpt`. The wrapper stays
  `<p class="post-excerpt">` (changing it restyles every listing). A site with
  its own excerpt templates (adamdaniel.ai's `index.html`, `blog/index.html`)
  switches to the filter in the bump PR and narrows its allowlist. Lock:
  `theme/spec/listing_excerpt_test.rb`.

The post's OWN page is contained by CSS (an author's HTML is a feature there):
`.post-content` and `.page-content` clear floats and cap children and media at
the column width (`e2e/theme-body-containment-css.test.js`). A post's own
`<style>`, script or fixed element on its own page is not stopped, by design.

**A site with its own templates or stylesheet gets neither for free.** The
escaping lint refuses a raw `{{ post.excerpt }}` unless allowlisted, which is
the cue to use the filter. A site serving its own stylesheet (jodidaniel.com)
must carry the three containment rules for any body it renders; it has no
posts today (`cms.base_collections: []`).

## A built page loads nothing from another site: `outside-resources.rb`

The owner's rule: a page loads no script, frame, plugin, video, stylesheet,
font or image from another host. A browser policy blocks silently, so
`site-verify.yml` runs `scripts/outside-resources.rb` over the built site on
every PR and both routes, failing with the page and the address.

- **It reads built pages with Nokogiri's HTML5 parser** (via the theme gem's
  `sanitize` dependency), never source or regex. A tag in a comment or code
  sample is not a finding.
- **A load is what the browser fetches by itself**: the script's `LOADS`
  table, and a `<link>` whose `rel` fetches. A clickable link is not one.
- **This site** is a relative address or the `_config.yml` `url:` host.
  `data:` passes on images only. Protocol-relative `//host` is always a
  finding: write the path.
- **A `<base>` element is always a finding**, as is a
  `<meta http-equiv=refresh>` that leaves the site.
- **`admin/` and `assets/tools/` are not read** (the editor has its own policy;
  embedded tools are vendored apps that may fetch live data).

Locks: `theme/spec/outside_resources_test.rb`, `e2e/site-verify.test.js`.

## JavaScript HTML sinks take escaped values only: `eslint.html-sinks.config.mjs` (#982)

`eslint-plugin-no-unsanitized` refuses any `innerHTML`/`outerHTML` assignment
and any `insertAdjacentHTML`, `document.write` or similar call whose value is
not a literal or a declared escaper. `e2e/eslint.html-sinks.config.mjs` enables
only that, over browser code: `theme/**/*.js`, inline scripts in
`theme/**/*.html` (`eslint-plugin-html`), and `scaffold/**/*.js`. Toolchain in
`e2e/package.json`. Runs in pre-commit (`scripts/lint-staged.sh`, after
`cd e2e && npm ci`; consumers skip it) and in `node-unit-lints` via
`e2e/html-sink-lint.test.js` (in `PLATFORM_META_SPECS`).

- **An escaper is a name in `ESCAPERS`, and the spec runs each definition**:
  it must encode all of `& < > " '` (a `textContent`/`innerHTML` round trip
  encodes neither quote).
- **A sink the plugin cannot follow takes an inline disable with a reason**
  (`// eslint-disable-next-line no-unsanitized/property -- <why>`); a bare one
  fails, and `reportUnusedDisableDirectives` fails a stale one.
- Node-only scripts and test files are out of scope.

## A consumer's fleet `agent-checks` runner runs through `site-agent-checks.yml` (_agent-guidance#313)

Both consumers carry the fleet's `.githooks/agent-checks` runner, but the
fleet's own `agent-checks.yml` would be a `workflow-set: EXTRA` there. Same
remedy as `site-verify.yml`: the `site-agent-checks.yml` reusable plus the
dictated caller `examples/site/.github/workflows/agent-checks.yml`, seeded by
`platform-bump` (#315). Lock: `e2e/site-agent-checks.test.js`.

- **The reusable is not named `agent-checks.yml`**: that name is this repo's own
  fleet-template workflow. The caller keeps the fleet's file name and job id,
  so the context is `agent-checks / agent-checks` (work job `checks`, gate job
  `agent-checks`: the #285/#289 shape).
- **The caller fires on `edited`** (the runner's pr-tldr rule reads the PR
  description). Nothing in the pair carries an `if:` except the gate's
  `always()` (#222: a job SKIPPED on `edited`), and the caller is in
  `e2e/workflow-retarget-edited.test.js`'s `EDITED_REQUIRED`.
- **Decap and bot PRs only warn.** A head branch starting `cms/` (the prefix
  `label-non-decap-prs.yml` derives from `e2e/cms-fixture-pr.js`'s
  `FIXTURE_BRANCH_PREFIX`) or a `Bot` author turns a refusal into a
  `::warning` and exit 0. A nuisance filter, not a security boundary.
- **Required on `consumer-main`**, added in the #371 order (callers green on
  both consumers first, then `repo-settings.yml` and the nudge template's
  `required_contexts`). A consumer's nudge list follows on its next bump (#315;
  GitHub's merge refusal covers the gap, #284).
- **The privacy denylist is its one secret** (_agent-guidance#653): the caller
  passes `PRIVACY_DENYLIST` as the optional `privacy_denylist`, read only by the
  runner step's `env:`. A fork PR, or a site without it, gets warn-and-skip.

## A consumer's privacy comment alert runs through `site-privacy-comment-alert.yml` (_agent-guidance#653)

The sync delivers `.githooks/privacy-comment-scan.py` but skips the fleet's
`privacy-comment-alert.yml` on a `platform.lock` repo (workflow-set parity). So
it is the `site-privacy-comment-alert.yml` reusable plus the dictated caller
`examples/site/.github/workflows/privacy-comment-alert.yml` (fleet file name,
so the sync sees it). Lock: `e2e/site-privacy-comment-alert.test.js`.

- **The job is the fleet template's, step for step**, plus a pinned
  `setup-python` (`e2e/workflow-runtime-pinned.test.js`). Keep them in step.
- **Nothing public may differ between a match and a clean text**: no `if:`
  reads the result and the alert step prints the same either way (the spec
  executes the steps to prove it).
- **The caller job is `privacy-comment-alert`, not `scan`** (`scan / scan` is
  the secrets scan's required context).
- **Not required, not path-filtered**: it runs on comment events against the
  default branch's caller.

## `secrets.*` is not allowed in a step-level `if:` (startup failure, not a flake)

GitHub rejects `if: secrets.X == ''` on a step at parse time
(`Unrecognized named-value: 'secrets'`). The run has **zero jobs** and
`conclusion: failure`; open the run page, where the parse error is printed.
Such an error can sit latent in a rarely-fired workflow until a new trigger
exposes it. Fix: hoist the secret into `env:` and test `env.X`, or compute a
presence flag in an earlier step. `publish-scheduled-posts.yml` and
`repo-settings-apply.yml` do this; `e2e/repo-settings-apply.test.js` and
`e2e/publish-scheduled-posts-flow.test.js` lock it.

## A `pull_request` workflow runs the file from the PR's MERGE context, so a stale base keeps old pins

A `pull_request` run uses `.github/workflows/*` from the merge of the head into
its **base branch**. A `cms/*` PR targeting a branch cut before a platform bump
keeps running the OLD pinned reusable. Before diagnosing "the fix didn't work"
on a preview, merge `main` into the PR's base, let `deploy-preview` settle, and
confirm what ran:

```bash
gh api repos/<owner>/<repo>/actions/runs/<run_id> --jq '.referenced_workflows'
```

## Browser output in Actions logs ([#539](https://github.com/Adam-S-Daniel/cms-platform/issues/539))

Playwright's list reporter prints titles, errors, console output and page
content, so the reusable browser workflows send all its output to their
`/tmp/*.log` files. They request list, HTML and JSON reporters, and
`e2e/summarize-playwright.js` prints only validated pass/fail/flaky/skip/fatal
counts from the JSON (missing or malformed JSON prints one fixed "summary
unavailable; inspect artifacts" line). The step keeps Playwright's exit code.
**Do not add failing titles or error excerpts to that summary**: titles can
carry page content.

CI retries a failed test once, so a test that passes on retry leaves the leg
green with only "N flaky" in the counts. The summary adds one `::warning
title=Flaky test (passed on retry)::` per flaky test, naming its spec file, line
and project (never its title or error). A flaky warning is a bug to fix.

Each failed test gets one `::error title=Failed test::` line with the same
location and the kind of failure: `test timeout`, `failed check`, `timed-out
wait`, a Chromium `net::ERR_…` code, `HTTP 4xx`/`5xx`, or `other error`. The kind
is matched against fixed patterns (`failureKind`), so no error text is printed;
the error itself is in the results artifact.

A run that passes `--max-failures=N` stops at its Nth failed test, and Playwright
records that as an `errors[]` entry. The summary does not count that entry as a
fatal error: it prints "Stopped early after N failed tests (the failure cap);
tests not reached are counted as skipped" (a `::notice` in Actions), with only
the number taken from the message. Any other `errors[]` entry is still a fatal
error.

Every completed run uploads the raw log, JSON and HTML reports and test results
to its diagnostics artifact. Those can hold page data, and a public repo's
artifacts are public (7- or 14-day retention). The PR failure-summary comment is
separate. `e2e/playwright-log-privacy.test.js` (offline, in
`PLATFORM_META_SPECS`) checks the workflow structure and runs the shell steps
with a stub `npx`.

## Publish watchdog: a stuck publish raises an issue

**The rule: a stuck Decap publish opens a GitHub issue** (the notification is
the alert; `agent-ready` queues it for the fleet worker), on the timing below.
Before this, the only net was the daily `scheduled-run-health` audit, and a
real post sat unpublished for a day (adamdaniel.ai PR 5001).

**Signal, then sweep.**

- **Signal:** `publish-watchdog-signal.yml` (thin caller
  `examples/site/.github/workflows/publish-watchdog-knock.yml`) runs on
  `workflow_run` when, on a same-repository `cms/` PR, a gating workflow fails,
  times out, fails to start or is cancelled, or the editorial workflow
  completes (the moment Publish is pressed); and when the production deploy
  succeeds. It mints a CMS automation App token (`contents: write`, this repo)
  and sends a payload-less `repository_dispatch` `publish-watchdog`.
  **It sends nothing when a sweep is already waiting to start**: just before
  the POST it lists the sweep's recent runs with the job's read-only token, and
  `scripts/publish-watchdog-knock-gate.js` counts those that are `pending`,
  `queued`, `requested` or `waiting`, were started by a dispatch or the
  schedule, and are under 45 minutes old. A run that has not started reads
  state after this event, so the knock would only cancel it (the group holds
  one pending run; before the gate, 53 of 113 sweep runs on the two consumers
  ended `cancelled` with no job). `in_progress` never counts, and **every
  doubt knocks**: a failed read (a `::notice::` with the HTTP status), a
  missing script, an answer that is not exactly `false <n>`.
- **Sweep:** `publish-watchdog.yml` (caller of the same name) runs on that
  dispatch and every 6 hours (dispatched from the site's `.github/scheduler.yml`), reads every open `cms/` PR through
  `scripts/publish-watchdog.js`, and opens or closes issues. While an armed
  publish is in flight it re-checks at 5 and 16 minutes (`follow_up_minutes`:
  at most four values, none above 25; never on `--dry-run`), which catches
  "green but no merge" without the cron. The caller's single `publish-watchdog`
  concurrency group queues later knocks; every pass re-reads every PR, so
  nothing is lost. The 60-minute stall rule is not covered by follow-ups.

**Identify the finished workflow by its FILE, never its run name.**
`github.event.workflow_run.name` is the run's display title (a `run-name`, or
author-chosen text on a PR). v0.1.182 compared it with workflow names and the
"Publish pressed" and "deploy succeeded" signals never fired. The condition
compares `github.event.workflow.path`; tests evaluate the `if` against
realistic events, including a PR titled "CMS Editorial Workflow".

**The condition lives in the reusable; the caller has no `if`.** A bump re-pins
an existing caller but never rewrites its body, and `structuralShape()` ignores
`if:`, so a wrong caller condition can never be fixed by a release. (The
v0.1.182 caller was renamed `publish-watchdog-signal.yml` →
`publish-watchdog-knock.yml` so the bump would retire it and seed the new one.)
**Rule for any thin caller: logic that may ever need fixing belongs in the
reusable.**

**The caller's `branches:` filter only saves run records.** It keeps `main` and
`cms/**`, minus `cms/e2e/**` and `cms/e2e-fixture/**`, so GitHub creates no run
for a branch the `if` always skips. Measured over 2026-12-22 to 28, that is 922
of adamdaniel.ai's 1,658 skipped runs and 227 of jodidaniel.com's 872. The rest
stay: a green check on a real `cms/` PR, because `workflow_run` cannot filter on
the conclusion and dropping a workflow would drop its failure alert; and
`Secrets scan` on `main`, because one filter covers every listed workflow. A
release does not carry a trigger change to a site that already has the caller,
so if the `if` ever accepts another branch, widen the filter in the template and
in a pull request on each site. `e2e/publish-watchdog.test.js` fails if the
filter drops a branch the `if` fires on.

**When it alerts**

| Situation | Alert |
|---|---|
| A required check fails (or the required list is unreadable and every check has finished) on an armed PR | Next sweep, normally a minute or two after the run; up to ~11 minutes if a sweep is mid-follow-up |
| A required check is cancelled | After 3 minutes still cancelled (a concurrency group replaces a run a moment after cancelling it): at the 5- or 16-minute pass |
| Publish pressed on a PR whose checks already failed | A minute or two (the editorial workflow's completion signals) |
| Every check green but no merge | First pass ≥3 minutes after the last check finished: ~6 minutes after Publish for checks under 3 minutes, ~17 for up to 13; slower ones at a later sweep |
| A check waiting or running over an hour (including a visual review approval) | Next sweep after the hour: next signal or the 6-hourly cron (up to ~6 hours plus cron lag) |
| GitHub not caught up (branch tip ≠ `head.sha`, or a partial check-run list) for over an hour | Same as above |
| A site without the App credential | Every alert at the scheduled cadence (a `::notice::` names the two knobs) |

**Why two hops.** `workflow_run` is privileged, and the trust boundary
(`e2e/contributor-trust-boundary-rules.js`) forbids a write-capable
`GITHUB_TOKEN` there. The App (`CMS_AUTOMATION_APP_ID` +
`CMS_AUTOMATION_APP_PRIVATE_KEY`) has no `issues` permission, so it can only
knock; a PAT-authored issue would not notify its author. If the App gains
`issues: write`, the hops can merge. Cron alone lags by hours.

**Why no `pull_request` trigger.** It would be a check run on the head, and the
editor (`theme/admin/publish-progress.js`, `theme/admin/posts-list-enhance.js`)
counts a cancelled or pending check against the publish ("Needs attention").
Neither workflow runs on `pull_request` or polls.

**What counts as stuck.** An open, non-draft `cms/` PR that is armed
(auto-merge, `cms/ready` or `decap-cms/pending_publish`), when:

- a newest-per-name check run failed, timed out, needed action or failed to
  start AND is a required context. With an unreadable or empty required list,
  any failure counts, but only once nothing is running. `cancelled` counts
  after the grace period. A required context may be a check run OR a commit
  status (needs `statuses: read` in the reusable AND every caller; without it,
  a warning and check runs only);
- a check has been unfinished for 60 minutes (`--stall-minutes`; aged from the
  PR's last update when it has no start time). The issue says per check
  whether it awaits approval, has not started, or runs too long;
- every check finished 3 minutes ago (`--grace-minutes`, the editor's stall
  grace) and it has not merged.

A branch tip that differs from `head.sha`, or an incomplete check-run list,
is in flight, and stuck only after the stall window untouched. An unknown or an
unparseable timestamp never alerts.

**Lifecycle.**

- One issue per PR and head commit, first line
  `<!-- publish-watchdog:pr=<n> sha=<head sha> -->`, authored by
  `github-actions[bot]` (others are ignored). The sweep reads every open
  labeled issue and closed ones updated in the last 14 days.
- When the sweep closes an issue it rewrites the marker
  (`publish-watchdog-resolved:`), so only a human-closed issue suppresses a new
  alert for the same commit. Among duplicates, the open one wins, else the
  lowest-numbered reopened one.
- An issue stays open while the PR is open and armed, and closes with a comment
  at the next sweep after the PR merges, closes or is disarmed (a failed
  deploy is `scheduled-run-health`'s to report).
- A PR that could not be read keeps its issues; the run goes red only if every
  PR failed to read. A create retries without the work label and assignees only
  on HTTP 422. `PUBLISH_ALERT_ASSIGNEES` (repo variable) optionally assigns
  (`docs/CONSUMER-PROVISIONING.md`).

**Email (optional).** With the `SELF_ALERT_APP_PRIVATE_KEY` secret and the
`SELF_ALERT_APP_ID` and `SELF_ALERT_REPO` variables, each newly opened issue
also dispatches `send-self-alert.yml` in that repository, which emails its
owner (`docs/CONSUMER-PROVISIONING.md` § "Stuck-publish email"). Locked rules:

- **One email per new issue**, after the issue exists. None on a dry run, an
  existing issue, a failed create or a close.
- **Its own GitHub App**, not the job token or a PAT. The key is an optional
  named secret mapped by name (never `secrets: inherit`), reaches only the
  sweep step's environment, and the script removes it from its environment
  after reading it.
- **Minted late and narrow:** `scripts/mint-app-token.js` runs only when an
  email is due, at most once per run (no retry), for that one repo and
  `actions: write`. The token is used for exactly two calls (read the default
  branch, dispatch), masked, and its file removed.
- **No PR-controlled code near it:** the sweep runs on `repository_dispatch`,
  `schedule` and `workflow_dispatch`, checks out no site content, and runs the
  script at the caller's pinned platform commit.
- **Fixed public text:** repo name, PR number, issue number, two links.
- **Fail-open:** a missing value is a `::notice::`; a malformed repo value
  (`.`/`..` segments refused) or a refused mint/dispatch is a status-only
  `::warning::` (plus an issue comment for the latter). Never fails the sweep;
  the minter's log is never forwarded.

**Ignored:** test fixtures (every changed file under `_e2e/`, named `e2e-*`, or
an e2e-slug post under `_posts/`; an unreadable or empty file list is not "all
fixtures"), `on-hold` and `automated-test` PRs, drafts and unarmed PRs (before
any per-PR call).

**The issue omits the PR title and branch name** (author-chosen text that a
notification would mail out): only the number, API-built URLs and our own check
names. `e2e/publish-watchdog.test.js` locks all of this.

## A loop that executed zero tests is a failure (#1068)

`cms-publish-loop-host`, `cms-publish-loop-prod`, `cms-scheduled-publish-loop`
and `cms-media-roundtrip` run `e2e/summarize-playwright.js --require-ran` on the
JSON report. Playwright exits 0 when every spec self-skips, so a single-page
site read green having published nothing. With `--require-ran`, passed + failed
+ flaky = 0, or a missing or malformed report, fails the step with
`::error title=Loop published nothing::<owner/repo>: ...`. An empty
`CMS_E2E_PAT` is exempt only on a Dependabot (`GITHUB_ACTOR`) or fork
(`CMS_E2E_FORK`) run, where specs self-skip by design (notice, exit 0);
anywhere else it is a missing secret and fails.

| Loop | adamdaniel.ai | jodidaniel.com |
| --- | --- | --- |
| `cms-publish-loop-host` | real: the `e2e` canary collection, plus the `posts` unpublish/tags specs | real: `cms-publish-loop-single-page.spec.js` (below); the four canary specs self-skip |
| `cms-publish-loop-prod` / `cms-scheduled-publish-loop` | real (the `posts` collection) | skipped by design: an early `Detect single-page site` step reads `cms.base_collections`, prints a notice pointing at the host loop, and gates every heavy step; the job still reports success |
| `cms-media-roundtrip` | real: `cms-media-roundtrip.spec.js` (a throw-away post) | real: `cms-media-roundtrip-single-page.spec.js` (below); the same detector routes the run step to it, and no step is gated on the site kind |

### The single-page loop (#1068)

A site with `cms.base_collections: []` has no `posts` or `e2e` collections, so
`e2e/cms-publish-loop-single-page.spec.js` publishes through the site's own
collections, from the host loop only. It self-skips unless
`RUN_HOST_REPO_PUBLISH_LOOP=1` and `isSinglePageConsumer`
(`e2e/site-capabilities.js`) agree.

- **Leg A, a `media` folder entry:** create in the editor (title
  `E2E publish loop <runId>`, `date_display` `December 2099`, an
  `https://example.com/...` URL, weight 0), stamped `test_fixture: true` by a
  Decap `preSave` listener (`markEphemeralEntry`) before the first Save;
  publish, merge, deploy; then delete the same way. While `site_live` is false,
  `/media/<slug>/` must serve the coming-soon shell with none of the item's
  copy, and 4xx after the delete.
- **Leg B, a data file:** edit `marker` in `_data/e2e_publish_loop.yml`, publish,
  wait for the merge commit's `deploy-production` success, see the edited value
  on the fixture's own page, `/e2e/data/e2e-publish-loop/`, then type the
  original back and publish again. No layout of the site reads that file
  ([the rule](#a-prod-test-is-invisible-to-the-public-1367)). The loop refuses to
  start if `cms/e2e_fixture/publish_loop` is already open.
- **No API back doors in the spec body.** Writes go through the editor UI; the
  API only reads merged state. The `afterAll` repairs a run that died mid-flow
  (a removal PR for a leftover `_media/` item, a restore PR with the original
  bytes), both through `cms/ready`.
- **Resting state:** no `_media/*e2e-publish-loop-*` file, no open PR, the
  marker back to `idle`. Decap re-serializes a data file it saves, so the loop
  compares parsed data (`sameData`), never bytes.
- **Locks:** `e2e/single-page-loop-fixture.test.js`,
  `e2e/single-page-detect.test.js`, `e2e/single-page-loop-gating.test.js`. The
  host loop's branch cleanup covers those items' and the entry's branches, and
  `e2e/cms-recursion-churn.js` lists `_media/0-e2e-publish-loop-*.md` as host-loop
  self-churn.
- **The two skipped loops keep their required-check shape:** step-level
  detector and gates only; no job or workflow `if`, no new `concurrency`
  group, the `prod-mutating-loop` lane untouched.

### The single-page media round trip (#1068)

`cms-media-roundtrip.yml` runs `e2e/cms-media-roundtrip-single-page.spec.js`
on a single-page site: its `Detect single-page site` step passes
`SINGLE_PAGE_SPEC`, and the run step picks the spec from the detector's output
(read through `env`, never interpolated). No step, job or workflow `if` reads
the site kind, the `prod-mutating-loop` lane and `--require-ran` are as for the
posts spec.

- **The field:** the image field of the loops' hidden entry,
  `_data/e2e_publish_loop.yml`, read from the seam
  (`e2e/single-page-media-fixture.js`), so a test picture is never one the site
  shows or shares ([the rule](#a-prod-test-is-invisible-to-the-public-1367)).
- **The cycle:** upload `e2e-media-roundtrip-<runId>.png` through the field's
  media library, publish, wait for the merge, the image URL serves 200 with
  bytes; re-open the entry, choose the original picture back in the library
  ("Remove image" when the field was empty), publish, wait for the merge and
  its `deploy-production`; the parsed file equals the original; delete the upload in the "Images & files" modal, the URL 404s.
- **Refuses to start** when `cms/<collection>/<entry>` already has an open PR
  (an editor's draft), or when the original value is not a file in
  `/assets/images/uploads/` that the library can choose back.
- **No API back doors in the spec body.** The `afterAll` closes this run's own
  PRs (their diff names the upload), opens a restore PR with the original
  bytes if main still names the upload, and removes a leftover upload only
  once nothing on main names it; an upload left behind a restore in flight is
  reaped by `sweep-stale-cms-prs.yml`'s `e2e-media-roundtrip-*.png` sweep.
- **Comments do not survive.** Decap re-serializes the file it saves, so the
  first run drops any YAML comments from the fixture file. Keep notes about it in
  the docs, not in the file.
- **Locks:** `e2e/single-page-media-fixture.test.js`,
  `e2e/single-page-loop-gating.test.js` (routing, ungated steps, the spec's
  self-skips), `e2e/single-page-detect.test.js` (the routing notice).

## A prod test is invisible to the public (#1367)

A test that runs against a production site changes only content that no public
page renders, whether or not the site is live. jodidaniel.com's loop once edited
the real Contact heading every day; only the coming-soon page hid it.

**What a prod test may change** is the list in `e2e/prod-fixture-paths.js`:
dated `_posts/*-e2e-*.md`, `_e2e/*.md`, `_tags/e2e-*.md`, `_media/` items named
`e2e-` (a number may come first), `_data/e2e_*.yml` (or `e2e-`), and uploads
named `e2e-`. Never a real section, setting or picture, even one put back.

**What every such item carries**, from
`theme/lib/cms-platform-theme/exclude_e2e_posts.rb`, at any `site_live`:

- `noindex,nofollow`, added to the built page when its layout prints no robots
  tag;
- `sitemap: false` and `feed_exclude: true`. A listing a site builds itself must
  skip `feed_exclude` items, as the theme's do;
- no cross-post (`scripts/cross_post`).
- `X-Robots-Tag: noindex, nofollow` on its URL, its uploads included, from the
  bootstrap stack's `TestItemRobotsFunction`. It goes by the URL (an `e2e` or
  `e2e-` path segment), so an item known only by `test_fixture: true` has just
  the page's own tag. A release does not deploy it: run the site's
  `infrastructure/bootstrap/deploy.sh`.

An item counts by its name or by `test_fixture: true`, in every collection.

**A site's fixture data file.** A single-page site carries
`_data/e2e_publish_loop.yml` (`test_fixture: true`, `marker: idle`,
`image: ""`) and, in `admin/collections.site.yml`, a file collection
`e2e_fixture` with `hide: true`, so the editor's sidebar does not list it. The
theme prints each `_data/e2e_*.yml` on a page of its own, `/e2e/data/<name>/`,
where a loop sees its edit arrive. `e2e/fixture-site-singlepage` is the example.

**Guards:**

- `e2e/prod-mutation-targets-lint.test.js` parses every spec that a workflow in
  the `prod-mutating-loop` group (or with `PROD_PLAYGROUND_MODE`) runs, and the
  modules it loads. It fails on a content path outside the list, resolving
  constants, templates, `+` and `path.join`, and on a spec that does not check
  the next point. A path known only at run time goes through
  `assertTestOnlyPath`; the lint does not judge `index.html` or a path whose
  directory it cannot resolve.
- While its item is live, each prod spec asserts
  `hiddenFixtureProblems({ … })` is `[]` (`e2e/public-surface-check.js`): the
  run's marker is on no page the sitemap lists, in no sitemap, feed or section
  page, and the item's own page says `noindex,nofollow`.
- `e2e/single-page-live-invisible.spec.js` asks the same of a local build with
  `site_live` false and true, in `self-fixture-e2e.yml` and on a single-page
  site's own pull requests.
- `theme/spec/exclude_e2e_items_build_test.rb` builds one item of each kind.

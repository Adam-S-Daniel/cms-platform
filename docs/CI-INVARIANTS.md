# CI invariants: loops, required checks, and self-healing automation

What this is: hard-won operational rules for the platform's CI machinery —
the Dependabot batch-strand re-arm sweep, the scheduled-run health audit
(silent-failure alerting), the local e2e `webServer` readiness/crash-resilience
rules, why a cancelled required check permanently blocks a merge, the ported
e2e workflow matrix (including the prod-loop deploy-lane diagnostic,
ephemeral canary branch hygiene, and the bump-push recursion-gate tolerance),
and the workflow-interpolation-sink invariant (`run:` + `with.script`).
Read this before touching `dependabot-rearm-sweep.yml`,
`scheduled-run-health.yml`, `e2e/playwright.config.js`'s local `webServer`
config, any job that produces a required status context, any of the three
real-prod loop workflows, or any `run:` / `actions/github-script` body that
wants to read a `${{ … }}` expression. See also the `ci-watcher-loops`,
`cms-stuck-pr-triage`, and `browser-testing` skills.

## Dependabot batch-strand re-arm sweep (#118-122 postmortem)

`self-dependabot-auto-merge.yml` (→ the reusable `dependabot-auto-merge.yml`)
only fires on `pull_request`, so it arms native GitHub auto-merge
(`gh pr merge --auto --squash`) exactly once per PR, the moment Dependabot
opens it. That is enough for a SINGLE Dependabot PR, but not for a BATCH: when
Dependabot opens several PRs against the same base in one run (observed live,
2026-06-30: cms-platform #118-#122), the first PR(s) merge and advance `main`,
and GitHub responds by AUTO-DISABLING auto-merge on every remaining PR in the
batch (PR #121's timeline: `auto_merge_disabled` by `github-actions[bot]` at
19:06:03, 46 seconds after `auto_merge_enabled` fired). Nothing re-arms
them — no further `pull_request` event ever arrives for a PR nobody pushes to
again — so a green, conflict-free, fully-mergeable PR strands indefinitely.
#121 and #122 sat `CLEAN` for 6 days until merged by hand.

**Fix — a scheduled re-arm sweep**, mirroring the `sweep-stale-cms-prs.yml` /
`regression-review-reaper.yml` shape (pure-`gh`-API scheduled job, no
per-PR checkout):

- **`dependabot-rearm-sweep.yml`** (reusable, `workflow_call`) lists every OPEN
  `dependabot[bot]` PR (`gh pr list --author app/dependabot`); for each with
  ALL checks green (`statusCheckRollup` non-empty, no non-SUCCESS/NEUTRAL/
  SKIPPED entry) and `mergeable == MERGEABLE`, it re-validates the SAME
  manifest-path allowlist `dependabot-auto-merge.yml` enforces, then merges
  **directly** (`gh pr merge --squash`, no `--auto`) as the FIRST attempt —
  which also avoids re-entering the auto-disable race — with `--auto --squash`
  kept as recovery only.

  **v0.1.76 correction — the sweep reached NEITHER branch, and the recorded
  reason was wrong.** It used to gate the direct merge on `mergeStateStatus ==
  CLEAN`, which read `BLOCKED` to the sweep's own token while all three required
  contexts (`actionlint`, `ruby-theme-specs`, `node-unit-lints`) were SUCCESS on
  #194 and #179, the `main` ruleset requires 0 approving reviews, and
  `bypass_actors` is empty. So the direct-merge branch was UNREACHABLE and had
  never once executed, and every run fell through to `--auto` — which GitHub
  refuses **from the SCHEDULE context** ("GraphQL: Pull request refusing to allow a GitHub App to create or
  update workflow `.github/workflows/deploy-preview.yml` without `workflows`
  permission (enablePullRequestAutoMerge)", job 93416787884, after that run had
  already passed the mergeable gate, `checks_ok` and the manifest re-check for
  both PRs). **#458 correction — the discriminator is `behind_by > 0` on a
  workflow-file diff, not event context.** #182's successful merge was of an
  UP-TO-DATE PR (`behind_by=0`), and #458 (PR #450, runs 35868793028 /
  36006683129) reproduced the identical "without `workflows` permission"
  refusal on `updatePullRequestBranch`, not just `enablePullRequestAutoMerge` —
  so it is not the schedule event that's refused, it's any GITHUB_TOKEN write
  that would have to synthesize `.github/workflows/*` content GitHub can't find
  in a commit Dependabot pushed. The old header's premise — that `GITHUB_TOKEN`
  cannot merge workflow-file PRs — is **FALSE and must not be re-derived**: PR
  #182 merged 31 changed files, ALL under `.github/workflows/`, by
  `github-actions[bot]` 3 s after its last required check went green (native
  auto-merge armed from the `pull_request` event); PR #193 is a second
  instance. **Counters + exit code:** a failed merge
  or re-arm used to increment NOTHING, so the 2026-08-10 run printed
  `merged=0 re-armed=0 skipped=0` after failing twice, and a month of
  `skipped=2 / merged=0` read as success. A PR that can be neither merged nor
  re-armed now counts as **FAILED** and the run exits non-zero (a run that
  cannot resolve a PR's state counts as UNDETERMINED rather than a silent skip;
  `mergeable == UNKNOWN` is RETRIED, since job 93223897818 skipped both PRs on
  UNKNOWN and the next day both read MERGEABLE) — the same "red means a human is
  needed" contract as `audit-editorial-labels.js --fix`.

  **The batch strand has TWO compounding causes, and the second one was missed
  for the whole life of this feature.** Beyond GitHub auto-disabling auto-merge,
  every merge ADVANCES the base, so each PR still open in the batch goes OUT OF
  DATE with it — and a stale branch is genuinely un-mergeable here, which
  re-arming auto-merge can never fix. Measured live 2026-08-10: #194
  `behind_by=31` and #179 `behind_by=41`, both `mergeable_state: blocked`, versus
  a fresh PR #228 at `behind_by=0`, `clean`, under identical protection with the
  same checks green. Staleness is the ONLY structural difference, so `BLOCKED`
  was substantively TRUE on those two — **this is a correction: the field was not
  merely viewer-scoped noise.** Gating on it was still wrong, because `BLOCKED`
  conflates "out of date" (fixable) with "unmergeable for any other reason",
  giving the sweep one bit it cannot act on; the sweep now asks the compare API
  the precise question (`.behind_by`) and, when the direct merge is refused on a
  behind branch, runs `gh pr update-branch` — which `allow_update_branch: true`
  exists to permit. A refreshed PR deliberately does NOT then get `--auto`: the
  refresh invalidates the checks this run verified, so it lands on the NEXT
  sweep, and `UPDATED` is a success outcome that never trips the non-zero exit.
  (**#458 correction:** it is NOT classic branch protection — there is none.
  `GET /repos/.../branches/main/protection` returns 404 "Branch not protected"
  to an ADMIN token, not the earlier-assumed 403. An admin viewer reads #450
  `mergeable_state: clean` at `behind_by=35` the same moment the sweep's
  GITHUB_TOKEN reads `blocked` on the identical PR — BLOCKED really is
  viewer-scoped, but by CAPABILITY: resolving a behind workflow-file PR would
  write content GitHub can't find in a Dependabot commit, which it refuses to
  any identity without `workflows` permission. GITHUB_TOKEN never holds it; an
  admin token does, so it reads `clean`.) This also explains the ORIGINAL
  #121/#122 six-day strand better than "auto-merge was disabled" alone ever
  did.

  **A stale workflow-file PR needs a `workflows`-capable identity (#458).**
  The mechanism above means NO GITHUB_TOKEN path — direct merge, branch
  refresh, or auto-merge re-arm — can ever resolve a BEHIND PR that touches
  `.github/workflows/`: every one of them would have to write workflow-file
  content Dependabot never pushed, and GITHUB_TOKEN can never hold the
  `workflows` permission that write requires. `dependabot-rearm-sweep.yml`
  therefore mints a short-lived CMS automation App token
  (`scripts/mint-app-token.js`, scoped to exactly
  `contents=write,pull_requests=write,workflows=write`) and uses it — ONLY for
  `gh pr update-branch`, never for the merge path (see "Why the sweep
  deliberately KEEPS `github.token`" below: an App-attributed merge would fire
  push workflows, including the prod loops, that a branch push cannot reach).
  Without the App configured (`vars.CMS_AUTOMATION_APP_ID` +
  `secrets.app_private_key`, wired from the caller's
  `secrets.CMS_AUTOMATION_APP_PRIVATE_KEY`), the refresh still runs on
  GITHUB_TOKEN — degraded, not skipped — but a GITHUB_TOKEN-pushed refresh
  fires **no** workflow runs at all (GITHUB_TOKEN-authored pushes don't
  trigger new runs), so the refreshed head's required checks may never report
  and the PR sits `UPDATED` indefinitely; a `::warning::` says so every time.
  The FAILED path for a still-unresolvable behind + workflow-file PR names the
  human action: comment `` @dependabot rebase `` on the PR (Dependabot pushes a
  fresh head; the `pull_request`-context auto-merge job re-arms on it and it
  lands on green). The sweep does not post that comment itself —
  `@dependabot rebase` from `github-actions[bot]` is rejected by Dependabot
  ("only users with push access"), so it can only be named in the warning for
  a human to type. Both this repo's own caller (`self-dependabot-rearm.yml`)
  and the consumer thin-caller template
  (`examples/site/.github/workflows/dependabot-rearm-sweep.yml`) pass
  `secrets.app_private_key` from `secrets.CMS_AUTOMATION_APP_PRIVATE_KEY`, and
  an existing consumer caller gains it in the platform-bump commit (see the
  runbook below).

  **Rollout runbook (consumer template -> consumers).**
  `check-platform-pin-consistency.js` compares each consumer caller's
  `secrets:` map against the template AT THE CONSUMER'S PINNED REF, so a
  template change must ride the bump that moves the pin. Since v0.1.118
  (cms-platform#491) `platform-bump.yml` does that itself: it runs
  `scripts/reconcile-caller-secrets.js` over every caller the consumer already
  has, in the same commit as the pin rewrite (`docs/PIN-CONSISTENCY.md`,
  "`platform-bump` reconciles `secrets:` maps in the bump commit"). This
  template change was the case that motivated it: the v0.1.114 bump PRs failed
  `workflow-content: DRIFT` until the map was hand-added, and both consumers
  have passed `app_private_key` since. So: (a) cut a release containing the
  template change; (b) let platform-bump open each consumer's bump PR and read
  its body — a `:warning:` naming a `MANUAL` result means the reconciler left
  that caller alone (flow-style job, anchored or aliased map), and only then is
  a hand-edit needed, in that PR; (c) the consumer needs
  `vars.CMS_AUTOMATION_APP_ID` plus the secret `CMS_AUTOMATION_APP_PRIVATE_KEY`
  (both current consumers have them); without them the sweep prints a
  `::notice::` and behaves as before, never a failure.

  **Why the sweep deliberately KEEPS `github.token` on the merge path.** A
  `GITHUB_TOKEN`-attributed merge fires **no push workflows** here — verified:
  neither #182's nor #193's merge commit produced a self-ci push run, and 0 of
  the last 40 self-ci push runs carry a `build(deps)` head commit. An App- or
  PAT-attributed merge WOULD, and a Dependabot bump touching
  `cms-publish-loop-prod.yml` + `cms-publish-loop-host.yml` +
  `cms-media-roundtrip.yml` would then fire all three prod loops onto the shared
  `prod-mutating-loop` group, which DROPS a co-arriving sibling. That is the
  recorded trigger-consequence CHOICE: keep `github.token` on the merge path;
  teaching `isBumpOnlyPush` to classify a Dependabot action-SHA-only workflow
  diff was NOT needed and was not implemented.

  **Pin-comment drift was structural, so the comment was retired rather than
  repaired (2026-08-20).** Dependabot rewrites a pin comment ONLY when the
  comment matches the version it is bumping FROM — #194 bumps 6.2.2 → 6.2.3
  while its comment says `v6.1.1`, so it can never self-repair and each bump
  widens the gap; #179 carries setup-node v7.0.0's SHA behind
  `# v6.4.0 (2026-04-20)` across 18 files. Same trap as #220's frozen
  `platform_ref` (a `CUR`->`LATEST` rewrite, whether the old global replace or
  `scripts/rewrite-platform-pins.js`, cannot match an already-drifted value). The account first tried to keep the comment honest
  with a sync workflow; the measured verdict is that a label which goes stale
  silently and then LIES is worse than no label, because it is read and
  believed. So `dependabot-comment-sync.yml`, its self-caller and
  `scripts/sync-action-pin-comments.sh` are DELETED, and EVERY `uses:` line
  carries its ref and nothing after it — `@<sha>` for a third-party action,
  `@<tag>` for a cms-platform reusable or composite (the composite was the last
  shape keeping a comment, as its pin-consistency gate; it takes the tag now).
  Resolve the version when you
  actually need it (`git ls-remote <url> | grep <sha>`, or the Dependabot PR
  title). Do not reintroduce a comment-writing job — it would silently revert
  the fleet.

  **The standing gate:** repairing this removes the last human gate on
  third-party action SHAs entering 18 reusables both production sites execute,
  so `.github/dependabot.yml` enforces a minimum package age on BOTH of
  cms-platform's ecosystems (`github-actions` AND the `/e2e` `npm` harness),
  but not the same shape: `github-actions` carries a flat
  `cooldown: {default-days: 7}`, while the `/e2e` `npm` harness carries a
  **graduated** `cooldown: {default-days: 7, semver-major-days: 30}`. GitHub
  does not support per-SemVer-tier cooldown on `github-actions` at all —
  adding `semver-major-days` there is a schema error that disables the whole
  `updates[]` entry, not a silently-ignored key
  (https://github.com/Adam-S-Daniel/claude-memory-map/runs/93574227209), which
  is why the majors-only wait lives on the `npm` entry alone. `default-days: 7`
  mechanises the repo's existing cooling-off convention (GitHub's own default is
  3 days, so 7 is a deliberate RAISE, not a floor from zero); majors wait 30 on
  `npm` because a major is the class that has actually needed reverting here
  (setup-node 6→7 in #179 is the incident that surfaced the need, even though
  that action lives on `github-actions` and so could only ever get the flat 7
  days; the Decap bundle kept revertible on purpose at v0.1.66→v0.1.67).
  `semver-minor` / `semver-patch` are left undefined on the `npm` entry on
  purpose (`github-actions` cannot carry any of the three) — GitHub's
  documented precedence falls an undefined `semver-*-days` back to
  `default-days`, so spelling them out would only invite the three to drift.
  Cooldown applies to **version** updates only: a security advisory bypasses it
  by GitHub's spec and still opens (and auto-merges) immediately.

  **Deliberately NOT applied to a CONSUMER's `github-actions` ecosystem — but
  not for the reason first recorded here.** The original wording said a consumer
  cooldown "would delay the platform-pin bumps and slow release adoption"; that
  mechanism is wrong. Release adoption is landed by `platform-bump.yml`, which
  opens the bump PR itself (the last five releases all arrived as
  `platform/bump-vX.Y.Z`, not as Dependabot PRs), so a Dependabot cooldown is not
  on that path at all. The real reason is simpler and verified: **neither consumer
  pins a single third-party action** — every `uses:` in both repos targets
  `Adam-S-Daniel/cms-platform/.github/workflows/*.yml` — so a consumer's
  `github-actions` cooldown has no supply-chain surface to hold and would be an
  inert setting that reads as policy. (Before #244, Dependabot was still a
  weaker second reason — it could backstop-bump a platform pin when
  `platform-bump` hadn't run, and cooling THAT off would delay our own
  release, which is what the old wording was groping at. #244 closed that:
  Dependabot now `ignore`s every `Adam-S-Daniel/cms-platform/*` ref outright,
  so there is no backstop left to reason about — see `docs/SYNC.md`.)
- **The manifest-path allowlist is factored into `scripts/check-dependabot-
  manifest-paths.sh`**, the single source both `dependabot-auto-merge.yml`
  (the per-PR `pull_request` gate) and `dependabot-rearm-sweep.yml` (the
  sweep) call — keep the two call sites in lockstep; a change to the
  allowlist changes behaviour identically for both. It allows npm and bundler
  manifests and lockfiles, pip `requirements*.txt` (added for
  jodidaniel.com#430's security bump), all in any directory, and workflow YAML
  under `.github/workflows/`.
- **`self-dependabot-rearm.yml`** dogfoods the sweep on cms-platform's own
  Dependabot PRs (daily cron + `workflow_dispatch`), same pattern as
  `self-secrets-scan.yml` / `self-dependabot-auto-merge.yml`. A consuming site
  adopts it via the thin caller
  `examples/site/.github/workflows/dependabot-rearm-sweep.yml` — the same
  batch-strand exposure applies to every consumer that calls
  `dependabot-auto-merge.yml`.

**github-actions minor+patch updates are grouped (2026-09).** The batch is the
normal case for github-actions, not a rarity: in 8 of the 11 weekly Dependabot
runs since 2026-06-03 it opened 2-4 PRs at once (2026-06-30: 4; 2026-09-22:
`ruby/setup-ruby` + `aws-actions/configure-aws-credentials`), and every later
PR is behind `main` once the first merges. `.github/dependabot.yml` therefore
declares an `actions-minor-patch` group (`applies-to: version-updates`,
`update-types: [minor, patch]`), so one PR carries the batch and nothing is left
to strand. **Majors stay individual PRs** so a bad one is revertible alone (the
setup-node 6->7 revert, #179); never add `major` to that group.
`cooldown.default-days: 7` is untouched and unaffected: each release still waits
its own 7 days, and the group only collects what has cleared it.
`e2e/dependabot-groups.test.js` pins the group's shape (not its `patterns`).
The App-token refresh in cms-platform#467 remains the mitigation for a PR that
still ends up behind.

## Silent-failure alerting: the scheduled-run health audit (v0.1.57, push lane #279)

Two lanes fail SILENTLY — neither an `event=schedule` failure nor a
default-branch `event=push` failure has a PR to go red on, and neither fires a
notification. Observed live (the 2026-07 audit that
motivated this): adamdaniel.ai's daily editorial-label-audit was red 24/30
days for three weeks unnoticed; jodidaniel.com's sweep-stale-cms-prs
startup-failed 30/30 for a month (a dropped `secrets:` map). The alerting
layer:

- **`.github/workflows/scheduled-run-health.yml`** (reusable) — daily scan of
  the CALLER repo's last `window_hours` (default **48h**) of BOTH
  schedule-event runs AND default-branch push-event runs, for `failure` /
  `startup_failure` / `timed_out` (NOT `cancelled` — the loops cancel
  superseded runs by design, and push runs are cancelled by concurrency groups
  the same way). The push lane is on by default and opts out with
  `push_scan: false`; it was added after a `.gitleaks.toml` change passed its
  PR check and then failed EIGHT consecutive pushes to adamdaniel.ai's `main`
  — each one a blocked editorial publish — with nothing surfacing it (#279).
  The two lanes render as SEPARATE sections rather than one merged list,
  because `secrets-scan.yml` fires on both and the signal that mattered was
  "scheduled green, push on fire". Findings land on **one** tracking
  issue (label `ci`, found via a hidden `<!-- scheduled-run-health-audit -->`
  marker): opened on first failure (the issue notification IS the alert),
  NEW runs commented with run-id dedupe (a hidden `<!-- run-ids: … -->`
  block keeps the dedupe exact past the 5-links-per-workflow display cap),
  auto-closed once a full window passes clean. Zero changes to the existing
  scheduled callers — it watches them all from the outside. Logic lives in
  `scripts/audit-scheduled-runs.js` (requireable; pure helpers exported),
  sparse-checked-out by the reusable, which passes
  `--repo ${{ github.repository }}` explicitly (no git repo in the workspace
  — the editorial-label-audit v0.1.16 trap).
- **The fleet's one detector, and a work queue (2026-10-31).** A third lane
  (`other_scan`, default on) scans default-branch runs of `workflow_dispatch`,
  `workflow_run`, `repository_dispatch` and `dynamic`: skills-evals'
  dispatch-only `routine-eval-fire.yml` failed where no lane looked. The
  reusable's `work_label` input (default `agent-ready`) labels the tracking
  issue for the fleet worker, an hourly routine in `_agent-guidance`
  (`docs/routines/fleet-worker.md`) that turns `agent-ready` issues into fix
  PRs. It is added when the issue opens, and when new findings land on an open
  issue that carries no `agent-ready`, `agent-working`, `agent-blocked` or
  `on-hold` label. The body and each comment end in a `## To check` list, one
  item per workflow, which is the scope the worker works. A fix PR that says
  `Closes #n` closes the issue while its runs are still in the window, so
  before opening a new issue the audit drops whatever a tracking issue closed
  inside the window already reported. This replaced a separate daily routine
  that read every workflow's latest run fleet-wide and opened fix PRs itself;
  detection now lives in one place and every fix goes through an issue.
- **Cron cadence is best-effort, so never depend on it.** A spec, timeout or
  budget must not assume a cron backstop fires soon (the measured lag is in the
  next bullet); anything that has to happen within minutes needs an
  event-triggered path.
- **Why 48h for a daily audit:** GitHub throttles crons on these repos
  (measured: `*/5` fires every 45-90 min; daily crons run 4-5h late), so two
  consecutive daily audit runs can be ~29h apart — a 24-25h window would
  leave a blind gap. The overlap can't double-report thanks to the run-id
  dedupe.
- **Runner-starvation carve-out (v0.1.76).** GitHub reports the RUN as
  `failure` when its job(s) were **cancelled before a runner was ever
  assigned**, and `filterAlertRuns` only ever tested the RUN conclusion — so
  pure infrastructure noise opened the tracking issue. `BAD_CONCLUSIONS`
  already excludes `cancelled`, but that exclusion is RUN-level and could not
  see this shape. A run is now suppressed only when ALL five hold: (1) it HAS
  jobs, (2) it is not itself a `startup_failure`, (3) no job failed or timed
  out, (4) at least one job was cancelled WITHOUT a runner, and (5) every job
  is `cancelled` or `skipped`. **Clause (1) is first and load-bearing:** a
  `startup_failure` run has ZERO jobs and `[].every()` is vacuously TRUE, so
  without it the audit would silence the exact class it exists for. The
  starvation test applies to **cancelled jobs only** — a SKIPPED job carries
  `runner_id: null` while a starved cancelled job carries `runner_id: 0` (and
  `runner_name: ""`), an asymmetry the fixtures pin. The jobs fetch paginates
  at an explicit `per_page=100`, is issued only for runs that are ALREADY
  alertable, and **fails SOFT** — a fetch error keeps the run alertable,
  because silently dropping a real failure is the worse outcome. A `::notice::`
  tallies the suppressed runs and names their workflows, so a systemic runner
  outage stays visible instead of becoming invisible. **Verified live over a
  168h window with the real module, on BOTH consumers — the class was never
  jodidaniel-only:** jodidaniel.com 5 alertable → 1 (the genuine #220
  `cms-scheduled-publish-loop` failure still alerts), adamdaniel.ai 6 → 2 (both
  real `cms-publish-loop-host` failures, the ones #215 addresses, still alert).
- **Absence is not health — dead scheduled workflows (#258).** The audit
  alerted only on runs that EXIST and concluded badly, so a workflow GitHub
  auto-disabled for inactivity — which emits **no runs at all** — was
  indistinguishable from a repo with no schedules: `filterAlertRuns([])` is
  `[]`, the `failures.length === 0` branch printed *"All scheduled workflows
  healthy"*, and if a tracking issue was open it posted a "clean window"
  comment and `PATCH state=closed`. A repo whose crons went dark mid-incident
  had its own alert **actively closed**. The signal is one field:
  `GET /repos/{repo}/actions/workflows` returns `state` ∈ `active | deleted |
  disabled_fork | disabled_inactivity | disabled_manually`. Dead cron-bearing
  workflows now feed the SAME finding set and the SAME open/comment/close
  lifecycle — only the *input set* widened (bad runs → bad runs + dead
  workflows). Four things are load-bearing and must not be undone:
  - **`DEAD_WORKFLOW_STATES` is `disabled_inactivity` + `disabled_manually`
    only.** `deleted` (file removed on purpose) and `disabled_fork` (a
    fork-only state) are deliberate exclusions — alerting on either is noise.
  - **Public repos only.** GitHub's 60-day auto-disable applies to public
    repos; `repo-settings` is private and carries crons that are off by
    intent. `isPublicRepo` / `isPrivateRepo` both demand a STRICT boolean
    `private`, so an ambiguous answer is neither — it becomes a probe failure,
    never a silent skip.
  - **An UNKNOWN answer never reads as "no findings."** A failed
    visibility/workflows probe sets `deadProbeFailed`, which **suppresses the
    auto-close** (the issue stays open with a `::notice::` saying a clean
    window is unproven) and reds the run. That is the #258 bug's exact shape,
    so it is guarded rather than trusted. The per-workflow schedule probe
    itself **fails SOFT** in the other direction — an unreadable workflow
    stays REPORTED, matching `partitionStarvedRuns`. That fail-soft path is
    now reachable for `disabled_manually` only (see the next bullet), which is
    why `e2e/scheduled-run-health.test.js`'s "the schedule probe fails SOFT"
    fixtures are `disabled_manually`: measured, with `disabled_inactivity`
    fixtures that test passes having called the probe **zero** times — a
    vacuous green. Do not change them back.
  - **Scoped by a runs probe for `disabled_manually` ONLY;
    `disabled_inactivity` short-circuits it.** The YAML route is still
    rejected — the reusable sparse-checks-out only the audit script, so no
    consumer workflow file exists on disk; the runtime is bare Node with no
    YAML parser (regex-scanning YAML is banned house-wide); and the file on
    the default branch may no longer carry `on: schedule` while the disabled
    workflow entry persists, so a YAML read can answer "no cron" about a
    workflow GitHub disabled precisely *because* it had one. But
    `workflowScheduledRunsEndpoint`
    (`…/workflows/{id}/runs?event=schedule&per_page=1`) answers from run
    RECORDS, and **"no records" is byte-identical for "never a cron" and "the
    records are gone"** — so a "no" there drops the workflow from the finding
    set silently. That is #258 deferred, not fixed. For `disabled_inactivity`
    the probe is therefore redundant *and* lossy: GitHub sets that state from
    exactly one mechanism, the 60-day auto-disable, which targets scheduled
    workflows in public repos — the state already proves the cron. **That
    premise is GitHub's documented behaviour, not measured here** — a 60-day
    auto-disable cannot be induced in a test and there is no live specimen
    (measured 2026-08-17: all 111 workflows across cms-platform 44/44,
    adamdaniel.ai 34/34 and jodidaniel.com 33/33 are `state=active`) — so if
    it is ever wrong the blast radius is one extra reported line, once per
    tracking issue, about a workflow that genuinely IS disabled.
    `SELF_EVIDENCING_CRON_STATES` short-circuits the probe for it (one fewer
    API call per dead workflow). Earlier text here called "did this ever fire
    on a cron?" *the sharper question for this detector*; that is now false
    for `disabled_inactivity`, where `state` is the sharper signal and the
    probe could only overrule it with a weaker one. **This is NOT a
    retention race** — measured 2026-08-17 on adamdaniel.ai, 531 schedule-event
    run records survive from >90 days ago and 241 from >124 days (none before
    the repo's own creation), so run RECORDS are not pruned on the documented
    90-day clock, which governs artifacts and logs. The reachable path is
    manual run deletion (`DELETE /actions/runs/{id}` or the Actions tab); the
    fix is justified by the probe being redundant and lossy on a
    silent-failure-detection path, not by a clock. `disabled_manually` KEEPS
    the probe: nothing about that state implies a cron, and reporting every
    hand-disabled workflow would make `dead.length > 0` permanent — the close
    branch is gated on `dead.length === 0`, so the tracking issue could never
    auto-close again. Dead workflows dedupe on a parallel hidden
    `<!-- dead-workflows: … -->` block keyed by file basename, kept strictly
    separate from `<!-- run-ids: … -->` so the two channels cannot clobber
    each other; each is reported **once** per tracking issue.
  - **A TRUNCATED listing is UNKNOWN too, not "fewer failures" (#425).**
    Collecting fewer schedule/push runs than the API's own `total_count` —
    this loop's page cap, or the runs API's own 1,000-result cap, or the page
    cap being exhausted with no `total_count` at all to check against — reds
    the run and suppresses the auto-close through the same `done()` gate as
    `deadProbeFailed`, plus an `::error::` naming the lane and both counts.
- **Exit-code contract:** the audit run stays GREEN when it successfully
  files/updates the alert (the issue is the channel); red means the audit
  ITSELF is broken (API/permission failure) — same "red needs a human"
  contract as `audit-editorial-labels.js --fix`. The audit is itself a
  scheduled workflow, so its own failed run is reported by the NEXT day's run.
  The starvation carve-out does NOT change this contract. The dead-workflow
  probe does not change it either — it OBEYS it: a probe that could not answer
  is the audit failing at its job, so it reds the run (while the run-based
  alert it already filed still stands, the probe having its own try/catch).
- **Callers:** `self-scheduled-run-health.yml` dogfoods it on cms-platform
  (cron `47 8 * * *` + dispatch); consumers get
  `examples/site/.github/workflows/scheduled-run-health.yml` (auto-seeded by
  `platform-bump` since v0.1.55). Callers must grant `actions: read` +
  `issues: write`, and declare the dispatch `dry_run` as `type: string` +
  `fromJSON`-coerced (typed booleans startup-fail the handoff — the exact
  failure class this audit exists to catch). Lint-locked by
  `e2e/scheduled-run-health.test.js` (workflow shapes + the script's pure
  helpers; registered in `PLATFORM_META_SPECS`).

### The no-recent-success lane (#313)

Both lanes above key off a run CONCLUSION, and that leaves a whole failure class
structurally invisible. `repo-settings-apply.yml` fired its daily cron for
eleven days and converged nothing: twelve runs concluded `cancelled`, and
`cancelled` is deliberately absent from `BAD_CONCLUSIONS` because the
runner-starvation carve-out is itself a cancelled shape. The audit reported the
repo healthy throughout while both consumers' branch protection sat unconverged.

The third lane never reads a conclusion at all — it asks only whether a workflow
has SUCCEEDED lately, which is what lets it coexist with that exclusion rather
than fight it. `cancelled`, `failure`, `startup_failure`, runner starvation and a
wedged approval gate all reach it through the same door.

- **Candidates are the workflows already present in the scheduled runs the audit
  fetched for the first lane.** No extra listing call — and, the part that
  matters, no cadence false positive: a workflow is only ever judged on a day it
  actually fired, so a weekly cron is never scored against a daily threshold.
- **Two branches, and the first is the sharp one.** No success anywhere in the
  workflow's last `STALE_SCAN_RUNS` (20) scheduled runs, with at least
  `STALE_MIN_RUNS` (3) on record so a brand-new cron is not a streak — this is
  cadence-independent and would have fired on day three here. Or: a success
  exists but is older than `--stale-days` (default 14, wired from the reusable's
  `stale_days` input), which is the slow case.
- **A probe error is UNKNOWN, deliberately the OPPOSITE fail-soft direction from
  `partitionStarvedRuns` and `filterDeadScheduledWorkflows`.** Those keep
  reporting on error because dropping a real failure is worse; here, asserting
  staleness from a history that could not be read would be a false alert. It sets
  `staleProbeFailed`, which suppresses the auto-close and reds the audit — the
  #258 "could not tell is never health" contract, routed to the honest side.
- Findings dedupe through a THIRD hidden channel
  (`<!-- stale-workflows: … -->`), kept strictly separate from the run-id and
  dead-workflow ones, and are reported once per tracking issue. The close gate
  now requires all four lanes clean.
- **A success already in the audit's own 48h window listing decides the
  verdict without ever calling the per-workflow history endpoint; a history
  listing that omits a window run newer than its own oldest run is a stale
  snapshot and scores UNKNOWN (`probeFailed`), never stale.** The history call
  runs strictly after the window listing, so it can only ever hold MORE recent
  runs than the window already returned — never fewer — and twice in
  production it came back an old snapshot instead, contradicting a success the
  window listing already held: false stale findings on jodidaniel.com#264 and
  on adamdaniel.ai (2026-09-10).

### A later success does not clear a failure (2026-09-15)

The close rule is "a full window passes clean", deliberately. It was replayed
against 30 days of real runs from the audit's callers
(`docs/HEALTH-AUDIT-CLOSE-RULE.md`, evidence in `docs/health-audit-close-rule/`)
and three alternatives were measured:

- **Let a later success of the same lane clear a failure.** Issues close a day
  sooner (median 31h, against 55h), but 28 failures are never reported, and 31
  if the audit starts at 15:30 instead of 13:00. That includes #279's own
  incident: 3 of 8 reported at 13:00, none at 15:30.
- **Let a later success only relax the close.** This files duplicates, because
  `findTrackingIssue` reads open issues only: 19 issues against 13.
- **Report everything and close on recovery.** Hides nothing (16 issues, 29h),
  and was not adopted.

Read that doc before touching the close gate.

### Dependabot config health is deliberately NOT a lane here (#429)

A broken `.github/dependabot.yml` is invisible to this audit, and it stays that
way on purpose. Four repos' Dependabot was dead for 36 days (2026-08-10 to
2026-09-15) and nothing alerted. GitHub's verdict on the file is a **check run
from the `dependabot` app**, not a workflow run, and it lives only on the commit
that brought the change onto the default branch — nothing this audit reads.

The detector lives in `_agent-guidance` instead: a daily sweep over both owners
that files an issue in the affected repo. Why not a lane in
`audit-scheduled-runs.js`:

- **Reach.** A lane here reaches only callers that get bumped. #424 measured
  seven of the nine callers stale, and only 10 of the 21 repos under the two
  owners run this audit at all.
- **Silence alone scores the wrong answer.** An invalid config that REPLACES a
  valid one does not stop update jobs: this repo's own config was invalid from
  `149755b` (2026-08-10) to `acc5df3` (2026-08-19), and Dependabot update jobs
  still ran on 08-11 and 08-18, all `success`. A "no recent Dependabot job" lane
  in the #313 shape would have scored that whole window healthy. The check run is
  the first signal; silence is the second.
- **The check sits on the merge commit.** For a merge-commit PR the `dependabot`
  check lands on the merge commit, not on the commit `commits?path=` returns
  (`9e44154` carries none; its merge `8ab5799` does), so a lookup that reads only
  the path commit reports "missing" on a healthy repo.
- **Pre-merge schema validation does not catch it either.** SchemaStore's
  `dependabot-2.0.json` allows `cooldown.semver-major-days` for every ecosystem,
  so it passes the files GitHub rejected.

The decision, threshold and credential are recorded on #429
(https://github.com/Adam-S-Daniel/cms-platform/issues/429#issuecomment-5687542401).
Re-read it before adding a Dependabot lane to this audit.

## An UNAPPROVED environment gate must not hold a concurrency group (#313)

`repo-settings-apply.yml` applied nothing for eleven days. Twelve consecutive
runs concluded `cancelled`; both consumers' live `main` rulesets still read
`updated_at: 2026-08-16`, matching the last success. The obvious suspect was the
`concurrency` block, and reaching for it without evidence would have produced a
fix that looked right. **Read the JOBS, not the YAML** — that is what settles it:

- run #9's two `apply` legs were created `2026-08-17T11:00:09Z` and carry
  `completed_at: 2026-08-27T21:27:48Z`. Ten days parked at an unapproved gate,
  and a run parked there is not finished, so it holds its group the whole time.
- runs #10–#21 each return `total_count: 0` from `/actions/runs/<id>/jobs`. Not
  one allocated a single job — the signature of a run cancelled while PENDING on
  the group, never of one that started and was killed.
- each cancelled run's `updated_at` sits within ~1s of the next run's
  `created_at`. `cancel-in-progress: false` does not mean "queue them all":
  GitHub keeps the holder plus only the LATEST pending run and cancels the rest.
- run #22 was created `20:43:54` and allocated its first job at `21:27:49` — one
  second after #9 was rejected and released the group.

That last line also refutes the refutation that had stalled the diagnosis: #22
was read as sitting at the gate with its own `pending_deployments` WHILE #9 was
parked, which would have ruled out head-of-line blocking. It had no jobs at all
until #9 completed, so it cannot have been at the gate. **A run pending on
concurrency and a run waiting on a gate look alike from the outside; only the
jobs list tells them apart.** Check it before believing either.

The invariant: **a job that can WAIT ON A HUMAN gets no workflow-level
concurrency group.** Scope the group to the job that actually writes, PER
INDEPENDENT UNIT OF WORK, and let newest win.

That middle clause was missing for four days and cost a second outage — see
"The sequel: a constant group across a matrix" below. Read both halves before
touching this block.

- `plan` is read-only and carries no group. Un-grouping it is what makes a wedged
  gate VISIBLE — every run plans and publishes its summary instead of dying
  job-less.
- `apply` keeps the group with `cancel-in-progress: true`. What that cancels is,
  in every ordinary case, a job parked at a gate having written nothing, and
  superseding it is the point: the newer run planned against newer `main`, which
  is exactly why #9 was ultimately rejected as stale rather than approved. It
  also makes two overlapping applies impossible rather than merely unlikely, so
  the mutual exclusion is STRONGER than the `false` it replaced.
- The residual is the ~10s a live apply takes (measured: #22's apply step ran
  `21:53:35`→`21:53:44`), in which a second approval could interrupt it. The
  script converges and `fail-fast: false` already accepts a partly-applied
  matrix, so the next run finishes the job. A bounded ~10s window against a
  demonstrated eleven-day outage.
- This is a deliberate reversal of the v0.1.27 half-apply lesson, and
  `e2e/repo-settings-apply.test.js` INVERTS the assertion that encoded it rather
  than deleting it, with the measurement attached so it is not "restored" by a
  later reading of v0.1.27.

Note this is NOT the same rule as "a required status check gets no `concurrency`
group" — `repo-settings-apply` publishes no required context. The shared lesson
is narrower and worse: `cancel-in-progress: false` retains exactly one pending
run, so anything that can occupy a group indefinitely converts every later run
into a silent, job-less cancellation.

### The sequel: a constant group across a MATRIX is the same bug, renamed

The fix above moved the group off the workflow and onto `apply` — and left the
group name a CONSTANT. `apply` is a two-leg matrix (one per owner, because an
installation token is per owner), and **a job-level `concurrency` block applies
to each matrix leg separately**, so both legs joined one group and
`cancel-in-progress: true` had one kill the other within a second. Every run.
Winner non-deterministic.

Measured over the four runs after the #313 fix landed:

| run | `Adam-S-Daniel` leg | `jodidaniel` leg |
|---|---|---|
| [33123351877](https://github.com/Adam-S-Daniel/cms-platform/actions/runs/33123351877) | parked at the gate ~22h, reaped by the next run | killed in <1s |
| [33259840589](https://github.com/Adam-S-Daniel/cms-platform/actions/runs/33259840589) | parked at the gate ~23h, reaped by the next run | killed in <1s |
| [33318291358](https://github.com/Adam-S-Daniel/cms-platform/actions/runs/33318291358) | killed in <1s | approved → `Fix plan: EMPTY` |
| [33420951576](https://github.com/Adam-S-Daniel/cms-platform/actions/runs/33420951576) | killed in <1s | approved → `Fix plan: EMPTY` |

The fleet's only real drift — adamdaniel.ai's `main` ruleset missing
`prerelease-guard / prerelease-guard`, [#310](https://github.com/Adam-S-Daniel/cms-platform/issues/310)
— lives on the `Adam-S-Daniel` leg. It was never applied once across those four
days, so the daily plan found it again every morning and asked again. **A human
approved, twice, and both approvals landed on the leg with nothing to do.**

Two things generalise past this workflow:

- **A constant `concurrency.group` on a matrix job serialises the matrix.** If
  the legs are independent work — and a per-owner credential leg is about as
  independent as work gets — interpolate the axis: `group: <name>-${{ matrix.owner }}`.
- **The run CONCLUSION lies about it.** Run 33420951576 concluded `cancelled`
  though its approved leg succeeded, which is also why
  [#319](https://github.com/Adam-S-Daniel/cms-platform/issues/319) reported
  "no successful run in its last 15 scheduled runs" — true, and for a reason the
  conclusion could not name. Read the JOBS, again.

`e2e/repo-settings-apply.test.js` now asserts the group interpolates
`matrix.owner` on BOTH lanes, and that assertion was proven red by restoring the
constant.

### The third layer: a gate nobody can refuse is not a control

The four approvals above are the real lesson, and it is not about concurrency.
A gate that fires every morning on routine, already-reviewed tightenings trains
the reviewer to click, and a reviewer who clicks is not reviewing. The
indistinguishability is the damage: the one request that mattered looked exactly
like the ninety that did not.

So the gate was narrowed to the writes where a human's judgement can change the
outcome. `scripts/repo-settings-write-risk.js` classifies every planned write:

- **Applied unattended** (cannot reduce protection): a required status check
  ADDED, a merge method DISABLED, `sha_pinning_required` turned on, a fork-PR
  approval policy made MORE restrictive, a ruleset created (GitHub enforces the
  union, so a new one only adds), an environment created from the manifest.
- **Sent to a human**: a required check removed, a bypass actor added,
  enforcement relaxed, ref conditions moved, a rule dropped, any `pull_request`
  parameter change (`required_approving_review_count` and `allowed_merge_methods`
  both have a weakening direction and neither is modelled), and — the property
  the design rests on — **anything unrecognised**. It is an ALLOWLIST. A ruleset
  key GitHub adds next year is gated, not blessed.

Two properties make that safe, and both are load-bearing:

1. **Fail closed, always.** A false GATED costs one click. A false SAFE is an
   unattended admin write that weakened a production repo. The module is written
   as though only the second exists.
2. **Enforced at WRITE time, not routing time.** The ungated lane passes
   `--refuse-weakening`, which re-derives the verdict from the plan it is about
   to apply and refuses the whole plan if anything is gated-class. A wrong
   workflow `if:` therefore costs a red job, never an unattended weakening
   write. Same shape as the read/write token split: incapable, not trusted.

**And when a human IS needed, they are told.** An `environment:` gate is
invisible unless you are watching the Actions tab — part of why #313's run #9
sat unapproved for ten days. The plan job now opens an assigned tracking issue
naming the run, the approval URL, the configured reviewers and the specific
writes that need a look; it is closed again the moment the gate resolves, and a
later run that needs no approval closes a stale one as a backstop. A superseded
run cannot retract the live request — the issue carries a `<!-- run:N -->`
marker and `close` refuses to act on an issue that names a different run. See
`scripts/gate-approval-issue.js`.

**And what they are told is a diff, not a body.** The first shape of that
issue (#396) said `1 bypass actor(s) added` and then printed two full ruleset
bodies under "The full plan" — a request to re-derive by eye the delta the
plan job had already computed. The audit now writes its plan as a structured
document (`--plan-json`: every write with its write-risk verdict, its reason,
and the facet-level `changes` it carries — for a ruleset PUT, the same
per-facet findings `diffRuleset` produced, plus the ruleset's id, settings
URL and the refs it governs), the gated reason says what the actor IS
(`RepositoryRole 5 = admin (bypass: always)` — GitHub's fixed ids are
maintain 2, write 4, admin 5; the REST reference does not list them, the
terraform provider's `repository_ruleset` docs do), and the issue and the job
summary render each write as a ```` ```diff ```` fence — arrays by element, so
an added bypass actor is one annotated `+` line — under a line that links the
ruleset and names its refs, with gated writes first, the non-weakening ones
that ride along on approval second, and the full audit output collapsed under
`<details>`. The first review of #397 asked exactly those two questions
("What is RepositoryRole#5?", "what ruleset is cms-feature-branches?"), which
is why an id and a bare name are not enough. The `render` subcommand is the same rendering to stdout, which is
how the run's own summary page shows it.

### Read-only ruleset plans cannot verify bypass actors

The plan job deliberately mints `administration=read`. GitHub's
[`GET /repos/{owner}/{repo}/rulesets/{ruleset_id}`](https://docs.github.com/en/rest/repos/rules#get-a-repository-ruleset)
omits `bypass_actors` unless the caller has repository-ruleset write access, so
an absent field is unknown — it is not an empty actor list. Treating it as `[]`
fabricated a daily `[] -> admin` drift on both consumer feature rulesets even
though their live admin bypasses had not changed.

The read-only audit reports the ruleset and field as `UNVERIFIABLE` and never
plans a bypass-only write from that absence. It still plans other visible drift
on the same ruleset. Because a ruleset `PUT` replaces the full body, the
write-risk classifier gates that plan with `cannot verify live bypass_actors`
only when the manifest's list for that ruleset is non-empty or omitted (it could
add an actor). A declared empty list (`bypass_actors: []`) can only remove
actors, so such a `PUT` is classified on its other deltas and applies unattended
when they are safe (cms-platform's `main` gaining a required check, run
37265875259).
The approved apply mints a write-scoped token and replans before writing.
Approval does not expand the earlier planner token or grant lasting credential
scope, so bypass-only drift cannot be detected by the scheduled read-only scan.
The existing write-time `--refuse-weakening` check remains the enforcement for
the unattended lane.

For an admin-visible check without applying anything, use plan-only mode (omit
`--yes`):

```bash
node scripts/audit-repo-settings.js --fix
```

### Two clean-merging PRs made the classifier fail OPEN, six minutes apart

The write-risk classifier merged 2026-08-31 20:31. `securityWrites` — the
Dependabot vulnerability-alerts / automated-security-fixes surface (#355) —
merged at 20:25, six minutes earlier, on a branch cut before it. Git merged
both cleanly (different regions of `audit-repo-settings.js`), self-CI was green
on each, and the result was a hole in the one module whose entire contract is
failing closed:

`planWrites()` iterated a HARDCODED list of plan buckets, so security writes
were invisible to it. Two consequences, and the second is the bad one:

- a plan of ONLY security writes counted `writes=0`, took the "no applicable
  writes" path, exited 0, and never applied — silently, with the daily audit
  left reporting drift nothing would ever converge;
- a plan mixing one safe ruleset write with a security **DELETE** counted
  `gated=0` and routed to the **ungated** lane, which would have disabled a
  repo's security alerts with nobody asked.

The manifest declares both keys `true` (enabling), so nothing was actually
weakened — the exposure was the shape, not an incident.

**The generalisable part is not "remember securityWrites."** It is that an
allowlist over a data structure someone else owns fails open by default, and
that neither PR could have caught it alone: each was correct against the tree
it was written on. Two things now hold the line, and both are in
`e2e/repo-settings-audit.test.js`:

- **A cross-check that PARSES `buildFixPlan`'s own `plan.push({...})`** (acorn,
  per the house AST rule — the subject is which properties an object literal
  carries) and fails if any key is one `repo-settings-write-risk.js` has not
  been taught. Proven by reverting the classifier to its pre-fix state: the
  test reds. A new managed surface now cannot land without either a
  `classifyWrite` case or an explicit entry on the unfixable/metadata lists.
- **An unrecognised bucket classifies as GATED at runtime**, and counts as a
  write, so even a surface added without running these lints routes to a human
  instead of vanishing. An EMPTY unknown bucket is still not a write — content
  is what gates, or every plan would need an approval forever.

### A plan can be non-empty and have nothing to apply

Separate defect, same "asked a human for nothing" family. `buildFixPlan` emits an
entry when a repo has ANY finding, including the four kinds `--fix --yes`
refuses to write: a manual-only key (`default_branch`), a fix-skipped ruleset
(lossy PUT, below), an unmanaged live ruleset, a fix-forbidden environment. That
exited 2 — "changes pending" — which asked for an approval that could not
accomplish anything, and then went red on the post-apply re-audit when the
finding was, necessarily, still there.

Plan-only now exits 0 when there are no applicable WRITES, printing what needs
manual reconciliation; and the post-apply re-audit separates a finding the plan
meant to write (a real apply failure) from one this tool declines to write
(already reported, already tracked).

### The second layer: a lossy PUT is refused, and that is correct

Even a run that reached the gate and WAS approved failed. Run #22's apply legs
exited 2 with `SKIPPED ruleset "main" — its live body carries an unknown
non-allowlisted field`. The field is
`require_extra_approval_for_unattributed_changes`, a `pull_request` rule
parameter GitHub started returning after the manifest was written, measured
`true` on all five rulesets across all three repos (2026-08-27). A
manifest-built PUT replaces the rule body wholesale, so applying would have
silently turned a real protection off. **The engine was right to refuse; the
manifest had gone incomplete underneath it.** `repo-settings.yml` now declares
the live value, which changes nothing live and only lets the PUT carry it.

The diagnostic gap is worth the same attention as the bug: the `rule-param-extra`
informational named the KEY and stopped, and whether the fix is "declare it" or
"declare it as `false`" turns entirely on the VALUE. It now prints the value and
says plainly that the parameter fix-skips the ruleset.

## E2E local webServer: decap readiness + :4000 crash resilience

`e2e/playwright.config.js`'s local lane (`TARGET=local`) starts two webServers;
both are lint-locked by `e2e/webserver-readiness.test.js` (AST, not regex).

- **decap-server (:8081) waits on `port: 8081` (TCP), NOT a `url:` probe.** A
  `url: "http://localhost:8081/"` probe can never go ready — decap-server
  returns 404 for every GET route (/, /api/v1, /health) and Playwright's
  webServer readiness only accepts HTTP 200-403, so the whole local lane times
  out at the 60s webServer budget. (An earlier note here claimed the opposite;
  the `url:` form was tried and reverted — TCP is the only mechanism that works.)
- **The :4000 static server is `e2e/static-serve.js`, NOT bare `serve` (#1815).**
  Bare `serve@14`/`serve-handler` pipes the file ReadStream to the response with
  no `'error'` listener, so a racy post-open ENOENT (a TOCTOU on a `_site/admin/*`
  gem asset under the write-heavy admin lane) emits an UNHANDLED `'error'`,
  crashes the single shared :4000 process, and ERR_CONNECTION_REFUSED-es every
  later `@admin` spec — an 85-failure cascade that fails the canary cms/* PR's
  required `e2e / e2e`, blocks auto-merge, and wedges the prod loops. `static-
  serve.js` uses the SAME engine (serve-handler) + serve@14 config but overrides
  `createReadStream` to attach an `'error'` listener (so a post-open read error
  is handled, not fatal) plus an `uncaughtException` backstop. Never reintroduce
  bare `serve … -l 4000`.

## A cancelled required check blocks the merge (#1815)

If a canary cms/* PR shows every required check green + auto-merge armed yet sits
`mergeStateStatus: BLOCKED` and never lands — and an explicit
`gh api -X PUT repos/<r>/pulls/<n>/merge` returns
`405: Required status check "<ctx>" is cancelled` — the cause is a **cancelled
check-run for a required context shadowing the success on the same head sha**. No
merge mechanism (native auto-merge, explicit `pulls.merge`, or the nudge) can
override a cancelled required check, and GitHub picks **non-deterministically**
between a cancelled and a success run for the same context+sha (so the loop is
flaky, not consistently broken).

The source on these repos is a job with a `concurrency` group that fires
**multiple runs on the SAME head sha** — the canary loop flips labels
(`cms/draft`→`cms/ready`→`decap-cms/*`) without changing the sha, so an `on:
[opened, synchronize, labeled]` workflow fires a same-sha BURST of runs. The fix
is to give the required-check job **NO `concurrency` block at all** so every
same-sha run completes success. **Beware:** `cancel-in-progress: false` is NOT
enough — GitHub keeps the running run + only the LATEST pending run and CANCELS
the other pending dups in the group (documented behaviour), so a 4-run burst
still leaves ~2 cancelled (this defeated the first fix attempt at v0.1.27; the
real fix removed the concurrency entirely at v0.1.28). `cms-editorial-workflow.yml`'s
`validate-content` was the offender. **Rule:** any job that produces a REQUIRED
status context AND can be triggered more than once on the same sha
(label/multi-event triggers) must have NO `concurrency` group — a cancelled
required run is a hard, non-deterministic merge block. Locked by
`workflow-graph.test.js` for `validate-content`, and, since #285, for EVERY
required context by `e2e/required-context-cancellable.test.js` (platform tree +
the `examples/site` templates) and its CONSUMER-mode sibling
`e2e/consumer-required-context-cancellable.test.js` (a consumer's own callers
plus the reusables in its `.cms-platform/` checkout).

**The `push`/`synchronize` carve-out was withdrawn at #285.** This paragraph used
to end "(Workflows triggered only by `push`/`synchronize` — each a new sha — are
safe to cancel; `secrets-scan` + `visual-regression` keep `cancel-in-progress:
true` for that reason.)" Its premise is false, measured on adamdaniel.ai PR #3006
(2026-08-09): the PR opened at 01:57:10Z, a force-push moved the head at
01:57:38Z, and visual-regression runs 31289327061 (cancelled) and 31289327099
(skipped) were BOTH created at 01:57:41Z carrying head_sha `68d7c777` — webhook
delivery latency dispatches the `opened` run after the force-push has already
advanced the ref, so the two land on one sha. That time the cancelled check-run
was the non-required `visual-regression / generate`, so it was a near-miss. And
`opened`/`synchronize` cannot be narrowed away — without them the required
context never reports — so **no trigger set makes a shared key collision-free**.

`secrets-scan.yml`, `visual-regression.yml` and `self-ci.yml` therefore carry NO
`concurrency:` block at all as of #285. The cost is accepted knowingly:
superseded runs finish instead of being cancelled, so a rapidly-pushed PR burns
several full runs of each lane. Runner minutes are recoverable; a wedged required
check has no operator remedy.

Note also **where** each half of the fix can travel. `concurrency` lives in the
PLATFORM reusable, so a `platform_ref` bump carries its removal to both consumers
automatically. A `pull_request.types` narrowing would NOT have: `platform-bump.yml`
seeds only a wholly-MISSING caller and leaves an existing one alone even when it
has drifted, and `check-platform-pin-consistency.js`'s `structuralShape()`
compares `permissions` + `jobs.*` with `on:` deliberately excluded. A
template-only trigger change reaches neither live site, while a lint reading
`examples/site/` reports green forever.

### A `timeout-minutes` is the SECOND route to a cancelled required check (#289)

Everything above is about `concurrency`, and it is still true. It is also only
half the hazard, and naming the guard after that half is what let the other half
ship. **A job GitHub kills at its `timeout-minutes` wall reports conclusion
`cancelled`, not `timed_out`** — so it lands on the same unblockable
`405 Required status check "<ctx>" is cancelled` as a group-cancelled run, by a
completely different mechanism.

v0.1.87 removed every `concurrency` group from every required-context publisher.
Four days later, three required contexts on adamdaniel.ai concluded `cancelled`
anyway, each sitting exactly on a 30-minute wall with no group within reach:

| PR | context | window | duration |
| --- | --- | --- | --- |
| #3217 | `preview-media / preview-media` | 15:22:25Z → 15:52:45Z | 30m20s |
| #3217 | `parity / parity` | 15:22:19Z → 15:52:45Z | 30m26s |
| #3202 | `parity / parity` | 04:40:11Z → 05:10:27Z | 30m16s |

**Scope it honestly.** Neither PR was all-green-but-unmergeable — both also
carried `e2e / e2e: failure`, so both were blocked for an ordinary reason too.
What is demonstrated is the MECHANISM, not the wedge. The wedge is what the
mechanism produces the first time it lands on an otherwise-green PR.

**Aggravating:** deleting the groups increases runner QUEUEING, and queueing is
charged against the same wall. The #285 fix plausibly makes this route MORE
likely, not less.

**The fix, and why it is not a bigger number.** A larger wall moves the number
and keeps the failure mode. Instead the wall moves onto a job whose conclusion no
ruleset requires, and the required context is published by a gate that cannot be
killed at a wall:

- `parity-preview.yml` — work job `parity-probe` (keeps `timeout-minutes: 30`),
  gate job `parity` (`needs: parity-probe`, `if: ${{ always() }}`, no timeout)
  which exits non-zero unless `needs.parity-probe.result == 'success'`.
- `preview-media.yml` — the same split as `media-probe` + `preview-media`.

This is not a new pattern: `e2e-tests.yml` already publishes `e2e / e2e` from an
`if: always()` job over its `project` matrix, and `visual-regression.yml`
publishes `visual-regression / approve-regression` the same way. Both live in the
PLATFORM reusable, so a `platform_ref` bump carries the fix to both consumers —
the same travel property the `concurrency` removal has.

**The guard was renamed, not just widened.** `required-context-concurrency*` →
`required-context-cancellable*` (and its shared
`required-context-cancellable-utils.js`), because the property that matters is
the OUTCOME: **no required context may end `cancelled`**. Its
`cancellationHazards()` now reports four structural causes — a `concurrency`
declaration at any of the four governing sites, a `timeout-minutes` on the
publishing job, `strategy.fail-fast` not explicitly `false` on a matrix
publisher, and a publisher with `needs:` whose `if:` never says `always()` (the
twin failure, where the gate SKIPS instead of reddening).

**What no static lint over workflow text can see, stated so nobody infers
coverage:** a human pressing Cancel, `gh run cancel`, GitHub's 6-hour job and
35-day run ceilings, a runner evicted mid-job, an org-level cancellation policy.

**Do not fix this by adding `cancelled` to `audit-scheduled-runs.js`'s
`BAD_CONCLUSIONS`.** That list excludes `cancelled` necessarily: the
runner-starvation carve-out that audit depends on is itself a cancelled-jobs
shape, so admitting `cancelled` would make that suppression meaningless. A
detector for "a context named in a live ruleset ended cancelled" would also be
looking at the wrong lane — that audit scans `event=schedule` and `event=push` on
the default branch, and this failure happens on `event=pull_request`.

## E2E workflow matrix (ported)

The full e2e/Playwright matrix is ported. Two shapes:

- **Reusable + thin caller** (caller in `examples/site/.github/workflows/`):
  `e2e-tests`, `cms-publish-loop-preview`, `cms-delete-published-preview`,
  `cms-preview-loops` (workflow_dispatch); `canary-prod` (schedule + dispatch);
  `warm-e2e-apt-cache` (schedule + dispatch; seeds the apt `.deb` cache the
  e2e lanes restore — default-branch-only saves, see docs/E2E-PARALLELISM.md);
  `parity-preview`, `preview-media` (pull_request, always-run + early-skip — the
  reusable's selector/salient-detector IS the skip, so the caller has NO `paths:`
  to avoid the required-check missing-check trap). Each checks the platform out
  into `.cms-platform/` and references composites by `./.cms-platform/.github/actions/`.
- **Full workflow in `.github/workflows/`** (pinned to that shape by platform
  lints, run in the platform's dogfooding context, reference composites by local
  `./.github/actions/`): the three real-prod loops `cms-publish-loop-prod` /
  `cms-media-roundtrip` / `cms-publish-loop-host` (lint:
  `e2e/workflow-prod-loop-serialized.test.js` — shared `prod-mutating-loop`
  concurrency lane on each loop job, byte-identical [HARD mutual exclusion];
  `recursion-gate` job + `await-prod-deploy` gate; PLUS the three example
  callers' push triggers are PAIRWISE-DISJOINT — prod OWNS the shared infra
  paths (`admin/**`, `playwright.config.js`, `package*.json`, `_config.yml`,
  `_layouts/post.html`) on push, media/host cover them via their daily cron — so
  a single push can't fire two loops and co-arrival-evict one in the shared lane
  (#70). The shared concurrency group still serializes any cron/dispatch/push
  TIME-overlap by queuing; disjoint triggers remove the same-push co-arrival.
  **The lane is REPOSITORY-scoped — it serialises the three loops WITHIN one
  consumer and does NOT serialise two consumers against each other.** That is a
  GitHub fact, not a choice: Actions has no cross-repo concurrency, and the group
  is evaluated in the CALLER's repository even though the reusable lives here. So
  adamdaniel.ai and jodidaniel.com CAN run their prod loops simultaneously, and
  should — separate buckets, distributions and canaries, nothing to serialise.
  Verified rather than assumed: adamdaniel.ai host-loop run 31179432081 and
  jodidaniel.com host-loop run 31181497216 overlapped 2026-08-07
  13:11:48-13:13:08Z and both succeeded, one of 4 such cross-consumer overlaps in
  4 days. Do NOT "fix" the bare literal group by adding
  `${{ github.repository }}` — it would be a no-op that only makes the
  byte-identity lint harder to satisfy.)
  and `visual-regression` (lints:
  `e2e/visual-regression-content-skip.test.js` + `-skip-review.test.js` — the
  `paths:` content-skip list, the `visually-different` output, the conditional
  `regression-review` environment).

Composites ported: `.github/actions/await-prod-deploy` (commit-json-url now
derives from a `prod-url` input; no hardcoded site URL), `.github/actions/cms-recursion-gate`
(resolves `cms-recursion-churn.js` from the workspace or `.cms-platform/`).

**Deliberately NOT ported / simplified** (adamdaniel-only infra — see each
workflow's "PLATFORM PORT NOTES" header): the GHCR `ci-runner-image` prebaked
Jekyll/Ruby image + the `build-image` jobs + `container:` blocks (deps install
inline instead); the preview-loop `if: ${{ false }}` operational disable (an
adamdaniel dispatcher incident, not a platform invariant). (The stuck-PR
diagnostic and the newline auto-resolver ARE both shipped — see "Remaining
work" below: `scripts/diagnose-stuck-pr.js`, wired via
`e2e/with-stuck-pr-diagnostic.js`, and `scripts/auto-resolve-newline-conflict.js`;
also see the `cms-stuck-pr-triage` skill.) The prod-loop serialization lint was
updated to expect the two-job (no build-image) inline-deps shape while keeping
every load-bearing invariant. `visual-regression` still needs the consuming repo
to ship a buildable Jekyll site + Gemfile, AWS OIDC/S3/CloudFront, and a
`regression-review` Environment; baselines regenerate per-site.

### Prod-loop deploy-lane diagnostic — judge on the spec's OWN deploy (#21)

The prod-mutate / media-roundtrip loops watch the chain
**Decap → cms PR → auto-merge → deploy-production → URL reflects**. When the
URL never reflects, `e2e/deploy-pill.js#waitForChangeReflected` asks the
`makeDeployQueueExtender` callback (`e2e/github-actions-poll.js`) whether to keep
waiting (backlog draining) or give up (real miss).

**The DELETE leg (v0.1.17, #45):** the loops also DELETE the canary via the
editor and wait for `/blog/<slug>/` to 404. A "Delete published entry" goes
through the git data API (`POST …/git/trees`), but the old call site
had no proof the dispatch fired, so a silent no-op surfaced 900s later as the
SAME "no deploy fired" symptom as a reflect miss. `confirmEditorDelete`
(`e2e/cms-editor-ui.js`) now arms + awaits that `POST /git/trees` as
dispatch-proof. Distinguish the two: a CREATE/reflect miss vs a DELETE no-op —
see the `browser-testing` skill ("Native window.confirm()" → dispatch proof).

That git data path is the only route the UI takes; it never calls
`DELETE /repos/.../contents/<path>`. `POST /git/trees` and `POST /git/commits`
succeed, but the main-branch ruleset rejects the final
`PATCH /git/refs/heads/main` with 422. The delete-ref matcher in
`theme/admin/publish-via-auto-merge.js` catches that 422, opens a `cms/` PR at
the deletion commit labeled `cms/ready`, and auto-merge lands it once the
required checks pass. The older `DELETE /contents` intercept and
`delete-via-pr.yml` were removed. So `cms-delete-published.spec.js` exercises
the shim's delete-ref recovery as part of the user-facing contract (the URL
404s).

**The #21 finding (triple-verified — trust it):** the 2099 e2e canary's OWN
`/blog/<slug>/` page **builds correctly** and is correctly excluded from public
aggregations — the `exclude_e2e_posts` theme plugin only stamps
`sitemap:false`/`feed_exclude:true`, it NEVER suppresses the page. So #21 ("URL
never reflects") is **NOT a theme/build defect** — do not touch
`exclude_e2e_posts`. The failure is in the deploy → serve → poll chain (S3 sync /
CloudFront / cache), and the **diagnostic itself mis-reported it**: the extender
judged the lane on a sliding ~5-min wall-clock window anchored to "now"
(`recentWindowMs`), so once the per-spec URL-reflect budget elapsed >5 min after
the spec's own deploy completed, the lane read "quiescent" and the extender
declared a REAL MISS ("deploy-production lane is QUIESCENT") even though the
deploy DID fire + complete — a **false negative**.

**The fix (shipped):** `deployLaneActivity` + `makeDeployQueueExtender` now anchor
on the create PR's `merged_at` (threaded from the specs via
`getMergedAt: () => getPullRequest(...).merged_at`, since the merge lands DURING
the reflect wait). They count `deploy-production` runs with
`run.created_at >= mergedAt`. A **completed** such run is CONCLUSIVE — the deploy
fired + finished, so the chain is healthy and the failure is **URL-not-served**;
the extender stops with `verdict.kind = 'deploy-completed-url-missing'`
(`realMiss:false`). **No** run `created_at>=mergedAt` + an idle lane is the
genuine miss (`verdict.kind = 'no-deploy-fired'`, `realMiss:true`). A prior
unrelated deploy (`created_at<mergedAt`) does NOT count. `deploy-pill.js` reads
`onBudgetExhausted.verdict` and self-reports the true leg: *"your deploy run DID
complete but the URL never served the marker (S3 sync / CloudFront / cache)"* vs
*"NO deploy-production run fired for your merge (trigger problem)"*. Without a
`mergedAt` the legacy wall-clock heuristic still drives the verdict (back-compat).
This makes the loop **self-diagnosing**; the actual URL-reflection fix is
downstream and needs a live run with the new output. Locked by
`e2e/github-actions-poll.test.js` (mergedAt-anchored cases) +
`e2e/deploy-pill.test.js` (the two self-reporting messages).

**The #1815 budget alignment (media-roundtrip):** the diagnosis above is only
trustworthy if the per-leg URL-REFLECT budget is WIDE enough to span the real
auto-merge latency BEFORE the extender's idle/give-up logic can fire. A live
media-roundtrip run failed at ~907s/15min reporting *"NO deploy-production run
fired"* while the canary auto-merge was simply SLOW — the merge hadn't landed
yet, so `getMergedAt` returned null (unanchored), the lane was legitimately
quiescent (nothing can deploy before the merge), and the extender mis-called it a
real miss. The prod-mutate twin failed the SAME way on its delete leg (run
26989348549). **The fix:** `cms-media-roundtrip.spec.js` raises each
`waitForChangeReflected` leg's `urlTimeoutMs` from 15 → **30 min**
(`REFLECT_TIMEOUT_MS`), matching its `waitForMerge` 30-min budget
(`MERGE_TIMEOUT_MS`), so the INITIAL reflect window alone spans the ~30-min
auto-merge latency; `TEST_TIMEOUT_MS` 100 → **130 min** and the
`cms-media-roundtrip.yml` job `timeout-minutes` 110 → **150** to fit. **Do NOT
shrink these back under the auto-merge latency** — `e2e/cms-loop-budget-alignment.test.js`
(a PLATFORM_META_SPEC pure-fs lint) locks: media's MIN reflect leg `>=`
prod-mutate's AND `>=` the 30-min floor, media's `waitForMerge` `>=` prod-mutate's,
media's `TEST_TIMEOUT_MS` `>=` prod-mutate's, and the spec timeout fits the job
`timeout-minutes`. The publish mechanism + canaries are unchanged — only budgets.

**Ask whether the PR MERGED before blaming the chain (#215, v0.1.76).** The
#1815 budget widening bought time, but the verdict itself was still wrong in the
same window: before the merge lands the deploy lane is idle for a **completely
innocent** reason — nothing can deploy yet — and the extender read that as "the
chain never fired". Observed live, not hypothetical: adamdaniel.ai run
31107474927 (2026-08-06 host-loop) killed `cms-tags-lifecycle` at *"Waited 908s
and NO deploy-production run fired for your merge — the chain never fired"* with
in-flight 0 / queued 0, while the auto-merge was merely PENDING (908 s is well
inside the documented ~30-min latency). Same class in runs 30915982319 and
30822288078; the other two host-loop specs passed in that run, so the diagnostic
— not the chain — failed the third.

**The scope was wider than the issue:** **13 of the 15**
`makeDeployQueueExtender` call sites called it BARE, hence unanchored, hence
could never reach the conclusive `deploy-completed-url-missing` verdict at all —
the #21 fix only ever applied to **2** legs. The extender now takes an optional
`getPr`, and where `no-deploy-fired` would be emitted it first asks whether the
PR has merged. Unmerged ⇒ `pr-awaiting-required-check` or
`pr-required-check-red` (both `realMiss:false`, naming the check; check-run STATE
alone separates awaiting from red), plus a bounded extension so the loop waits
the merge out. **`no-deploy-fired` stays REACHABLE and remains `realMiss:true`**
when the PR IS merged, or when no PR info was supplied — a unit test locks that
reachability, because making a real miss unreachable would turn a failure into
silence, the opposite of what #215 asks for. The extension is **double-bounded**:
`maxTotalExtendMs` inside the extender and `maxExtensions` in
`waitForChangeReflected`.

**Six forward/create legs are threaded** (including the exact one that failed
live); **nine stay BARE on purpose**, each because no PR for that leg is in scope
— the delete legs discover their recovered PR inside a poll loop without
capturing it, and `cms-unpublish-republish` never opens a tracked PR at all. Bare
is the unchanged pre-#215 path, so those legs keep today's behaviour. **Deliberate
deviation from the issue text** (recorded in-comment): it proposes threading a
`requiredContexts` list, and there is **no single source** of those in this repo —
the harness default is the bare `["validate-content"]`, adamdaniel's nudge caller
lists 6, jodidaniel's 1, and `examples/site`'s template still ships a stale
9-context list matching no real check-run name. Importing that divergence would
make the verdict wrong in a NEW way, and `headChecksTrulyGreen` throws on an
empty list — while the list-free question "has the PR merged?" needs none of it.

### Ephemeral canary branch hygiene (#22)

The prod loops force-push EPHEMERAL per-run branches that orphan when a cycle
cancels/fails (~35 piled up on adamdaniel): `cms/posts/2099-12-31-e2e-prod-mutate-<runId>`,
`cms/posts/2099-12-31-e2e-media-roundtrip-<runId>` (Decap, runId = `Date.now()`),
and the host loop's `cms/e2e/canary-*` + `cms/e2e-fixture/*`. Two defences:

- **Per-loop `if: always()` cleanup step** in each loop reusable
  (`cms-publish-loop-prod.yml`, `cms-media-roundtrip.yml`,
  `cms-publish-loop-host.yml`, `cms-scheduled-publish-loop.yml`), each calling
  the `prune-ephemeral-branches` composite with its own `prefixes` (one per
  line, each starting `cms/`): runs on success/failure/cancel,
  `continue-on-error: true` + every delete `|| echo`-guarded (**FAIL-OPEN** — a
  cleanup hiccup never fails the loop). Since runId is `Date.now()`, it
  **pattern-deletes** every branch on the loop's OWN prefix that has **no open
  PR** (a live cycle's branch always carries its in-flight cms/* PR). Auth via
  `CMS_E2E_PAT` (the workflow grants only `contents:read`).
- **`sweep-stale-cms-prs.yml`** extends `TEST_ONLY_PATTERNS` with the two
  `cms/posts/2099-12-31-e2e-{prod-mutate,media-roundtrip}-` prefixes so the daily
  age-gated, no-open-PR, `[sweep-keep]`-opt-out Tier 1 close + Tier 3 branch prune
  now reaps those orphans too. Safe to safelist because the 2099 + `e2e-` loop
  signature is NEVER human-authored (unlike a bare `cms/posts/<slug>` draft).

Locked by `e2e/workflow-loop-branch-cleanup.test.js` (parses with the `yaml`
lib). If you add a new ephemeral loop branch prefix, add it to the loop's
`prefixes` AND extend that lint + the sweep safelist.

The sweep's PR-listing steps send their READS through `gh_read`, which retries
a transient 5xx or network error twice (5s, 15s) before failing with gh's own
message: one GraphQL 504 turned the daily run red (adamdaniel.ai run
46265393992). Writes (`pr close --comment`, ref deletes) are not retried, since
a timed-out write that landed would double-comment. Locked by
`e2e/workflow-loop-branch-cleanup.test.js`.

### A bump push fires ALL THREE loops, so the bump-skip must not be brittle

The `recursion-gate`'s bump-skip (#57) is what stops a platform-version bump from
re-firing the prod loops, and it is load-bearing for a reason #70's
disjoint-push-triggers fix cannot cover: **a bump rewrites the `uses:@<ref>` pin
in EVERY loop's own workflow file**, which is each loop's own trigger path — so a
bump always fires all three at once. They share the `prod-mutating-loop`
concurrency group, which holds an in-flight run but **drops a co-arriving
sibling**, so without the skip a bump costs you a CANCELLED loop.

Observed live on adamdaniel.ai (2026-08-07): the gate required EVERY changed path
to be a version pin, and a single `AGENTS.md` commit landed on the bump PR — the
natural place for a doc correction that goes with the bump — was enough to fail
that test. All three loops fired; `media-roundtrip`'s heavy job was cancelled
outright (run 31185014802) while `host-loop`'s survived. So `isBumpOnlyPush` now
also tolerates paths that **cannot change the built site** (`AGENTS.md`,
`CLAUDE.md`, `README.md`, `LICENSE`, `docs/**` — exactly what the deploy
workflows already `paths-ignore`). A bump carrying real content, a script, a
config, or CSS still fails it and correctly RUNS. Both directions are locked by
`e2e/cms-recursion-churn.test.js`.

## Workflow interpolation sinks: `run:` AND `with.script` (#261)

`e2e/workflow-injection-lint.test.js` is the standing guard. The invariant:
**a `${{ … }}` expression must never be expanded into text that is later
PARSED as code** — neither a `run:` shell body nor an `actions/github-script`
`with.script` JS body. The runner substitutes the value into the command text
*before* bash (or the github-script eval) parses it, so the value arrives as
source, not data. `env:` binding (`"$NAME"`) and `process.env.NAME` are the
fix, and they work because they leave the command text byte-identical
whatever the value is.

This generalises #259, which fixed exactly one expression (the cms slug) at
its six call sites. The lint fixes the *shape*.

### Two corrections to the permanent record

Issue #261's body carried two claims that a parser scan refutes. Both are
recorded here because the issue text will outlive anyone's memory of it:

1. **"the lint also does not cover `with.script` on `actions/github-script`,
   the same substitution sink (no such use exists today, verified by
   parser)" — REFUTED.** Two such uses existed when #261 was written:
   `deploy-preview.yml`'s "Post preview URL comment" (`head.sha`) and
   `deploy-production.yml`'s "Update GitHub Deployment status"
   (`deployment_id`). The "verified by parser" was true only of the *slug*
   expression — `e2e/deploy-preview-cms-slug.test.js` checks
   `steps.cms_slug.outputs.slug` and nothing else. Generalised to "no such
   use exists", it was wrong.
2. **"six residual `${{ github.event.* }}` in `run:` bodies" is scoped, not
   repo-wide.** Six is `deploy-preview.yml`'s own deploy + teardown jobs
   (`number` ×5 + `head.sha` ×1). Repo-wide the run-body count was **11**,
   and the full category (run + `with.script`) was **13**. All 13 are now
   bound; the lint holds the tree at zero.

### What the lint scans, and what it deliberately does not

**Arm 1 — `run:` bodies.** Red on any interpolation that REFERENCES
`github.event`, `github.head_ref` or `github.base_ref` — in **any spelling**.
The match is on lexed expression **paths**, not on expression text (see "A
regex over expression TEXT is blind to a RESPELLING" below).
`github.event_name` is a closed enum the runner sets, used today in
`repo-settings-audit.yml` and the loop workflows, and must stay
unflagged; comparing SEGMENTS is what keeps it unflagged in every spelling —
`github['event_name']` and `GITHUB.EVENT_NAME` included — rather than the
trailing dot of a substring match.

**Arm 2 — `with.script` bodies.** Red on ANY interpolation, with no
allowlist. A github-script body is JS handed to an eval and every dynamic
value it needs is already reachable through `process.env` or `context` —
which is how 18 of the repo's 20 github-script steps, and all of the
composite actions, already read theirs. No value class needs to arrive as
source text, so the shape itself is the defect.

**Scope stops at `run:` and `with.script`.** `if:`, `env:`, and every other
`with:` key are runner-EXPRESSION contexts where the value never becomes
code. Binding a value there is the fix, not the bug — scanning them would
make the fix un-expressible. `deploy-production.yml`'s
`if: always() && steps.deploy-start.outputs.deployment_id` gate is the
standing example: it reads the output directly and must stay that way.

**`steps.*.outputs.*` and `inputs.*` are excluded from arm 1 — per-site, not
categorically.** This is NOT a claim that either class is inherently safe: a
step output is only ever as closed as the step that produced it, and
`e2e/select-specs.js` demonstrably does `specs.add(f)` on a changed *file
name*. Each current site was traced to a closed value space individually
(`parity-preview.yml`'s `steps.select.outputs.specs` draws from the closed
`PARITY_PREVIEW_SPECS` constant; `cms-preview-slug.sh` sanitises to
`[a-z0-9-]` since #259). A new step-output site owes that trace again.
**`e2e/deploy-preview-cms-slug.test.js` is NOT subsumed by this lint** — it
is the only coverage for the slug-output class, and deleting it as
"redundant" would silently re-open #259.

### The waiver, and why it matches ABSOLUTE file lines

Default-deny with an inline escape hatch: an occurrence is permitted only
when `# injection-allow: <reason>` sits on its own source line or the line
immediately above. A bare marker with no reason does not grant.

The window is matched against **absolute file lines, not the extracted body
array** — measured, and not a detail. A one-line plain `run:` scalar puts its
interpolation at body offset 0, so a body-relative "line above" check cannot
see a comment at the only place it fits (above the `run:` key), and the
waiver silently fails to apply. An `env:` binding **read back as a shell
variable** needs no waiver at all: `"$NAME"` removes the `${{ }}` from the
body entirely, into a map this lint does not scan. Reading it back as an
**expression** — `"${{ env.NAME }}"` — does *not*, and is flagged; see "the
root set is a NAME SET" below. This sentence previously said a binding needs
no waiver full stop, which was **false** whenever the body read it back.

**The waiver has no split-across-lines evasion of its own** — checked when
the split-expression hole below was closed, because a permission that could
be smuggled would have re-opened it by another route. Two properties hold it
shut, both locked by the canary. The window anchors to the line the `${{`
OPENS on, so a marker sitting above the closing `}}` — an interior line of
the span, the tempting placement — grants nothing. And a marker cannot
itself be split: a YAML (or shell) comment does not span lines, and `WAIVER`
is matched per raw source line, so `# injection-` / `# allow: …` on two
lines grants nothing either. Splitting can only ever LOSE a waiver, never
gain one.

### Where the guarantee ends: the root set is a NAME SET, not dataflow

Read this before trusting arm 1. The runner's real danger property is *"an
expression result is substituted into text that is then parsed as code"* —
a **dataflow** question. This lint does not do dataflow and is not going to.
Four adversarial rounds closed *where* the expression sits (parsed bodies),
*how* it is spelled (lexed path segments) and *where* it ends (a lexed
occurrence boundary); each of those three is now general by construction.
**The root set is the one axis that stays an approximation** — it is a list
of names, and it stays a list of names however many are added.

So, plainly: **a dangerous value laundered through a root outside the set
will not be caught.** Deliberately outside it: `github.run_id`,
`github.repository`, `needs.*`, `inputs.*`, `steps.*.outputs.*`. Those have
live, individually-traced sites (see the `steps.*.outputs.*` paragraph
above); a *new* site under any of them owes that trace again, and this lint
will not ask for it.

**`env.*` and `matrix.*` ARE in the set (#264 round 5)** — the two
laundering contexts. `env` is there because it is **the fix this lint
recommends**, and the fix is the `env:` *key*, not the `env` *context*:

```yaml
env:
  BASE: ${{ github.event.pull_request.base.ref }}
run: git fetch --no-tags origin "$BASE"          # the fix — silent
run: git fetch --no-tags origin "${{ env.BASE }}" # the sink again — flagged
```

Both halves of the second form look individually blessed (the binding is the
HOWTO; reading it back is "just a variable"), and the runner substitutes the
branch name into the command TEXT either way. Measured in
`visual-regression.yml`'s `Fetch base ref`: before this change the second
form passed this lint (`hits: []`) **and** actionlint v1.7.7, both **exit
0**. And actionlint is no backstop here either, measured on a field on its
*own* untrusted-input list in that same step — direct
`${{ github.event.pull_request.title }}` in `run:` exits **1** (*"is
potentially untrusted"*), while binding it and reading `${{ env.T }}` exits
**0** and says nothing. It models `env` as a live resolvable context
(`${{ env.ANY }}` type-checks at exit 0); it simply has no dataflow rule.
`matrix` is the same laundering shape without the irony (a dynamic
`fromJSON(needs.…)` matrix can carry anything) and is the weaker of the two
additions — included because it is free, not because a sink exists.

**Free, measured, not assumed:** 42 files, 149 code bodies, 21
interpolations, root heads `github.event_name` ×2, `github.repository` ×2,
`github.run_id` ×2, `inputs.*` ×7, `needs.generate` ×4, `steps.*` ×5 —
**zero** `env.*`, **zero** `matrix.*`; and 0 of the 30 pre-existing canary
cases change verdict. Both contexts *do* appear elsewhere in the tree
(`e2e-tests.yml`'s `PW_PROJECT: ${{ matrix.project }}`,
`repo-settings-apply.yml`'s `OWNER: ${{ matrix.owner }}`) but only under
`env:` / `with:` / `name:`, which this lint does not scan — so the fix stays
expressible. Every `env.` inside a code body is JavaScript `process.env.X`,
never a `${{ }}` span.

Why these two and not the other five is a **cost call, not a principle**:
these cost nothing today and `env` is where the file's own HOWTO puts the
dangerous value. Widening further is legitimate. Claiming the list is
complete is not.

### Five shapes that made the lint itself fail

- **One `test()` per FILE, never one per OFFENDER.** A test-per-offender
  design emits ZERO tests once the tree is clean, and Playwright exits 1 on
  `No tests found` — so the lint's own success state fails its own verifier
  (measured: `EXIT = 1`). It exits 0 only when co-run with a sibling that
  emits tests, so the self-CI glob would mask it while a targeted run of just
  this spec went red. Per-file keeps file+line in the failure message and
  always emits one test per workflow (42 today), plus the canary below.
- **A per-line scan is BLIND to a SPLIT expression.** `${{` and `}}` may sit
  on different source lines. The runner reads that span as one expression and
  substitutes it exactly as if it had been written on one line — actionlint's
  expression parser agrees, resolving contexts *inside* the span — but the
  first version of this lint matched per body line and so saw neither half.
  Measured: `base.ref` reinstated into `visual-regression.yml`'s
  `Fetch base ref` as

  ```yaml
  run: |
    git fetch --no-tags origin "${{
      github.event.pull_request.base.ref
    }}"
  ```

  passed this lint **and** actionlint, both **exit 0** — the repo's one
  charset-injectable sink straight back through the gate, with nothing going
  red. `scan()` therefore matches over the WHOLE parsed body, where the
  parser has handed the expression back contiguous and where the runner does
  its substituting, and anchors each hit to the line its `${{` OPENS on. Do
  not "optimise" it back to a per-line loop.
- **A regex over expression TEXT is blind to a RESPELLING.** Closing the
  split-expression hole above fixed *where* the expression sits and left *how
  it is spelled* untouched: `scan()` read the parsed body, but arm 1 still
  substring-tested the expression with `/github\.event\./`. An Actions
  expression has its own grammar — index syntax is interchangeable with
  property dereference, whitespace (spaces **and tabs**) is insignificant, and
  names are **case-insensitive** — so all five of

  ```text
  github.event.pull_request.base.ref
  github['event']['pull_request']['base']['ref']
  github.event['pull_request'].base['ref']
  github . event . pull_request . base . ref
  GitHub.Event.Pull_Request.Base.Ref
  ```

  read the same branch name at runtime, and that regex saw only the first.
  Measured: the index form reinstated into the same `Fetch base ref` step
  passed this lint **and** actionlint, both **exit 0** — the identical
  charset-injectable sink through the gate again, respelled. Verified against
  actionlint v1.7.7's own expression parser, which normalises every spelling
  above back to the dot path.

  **actionlint is no backstop for this value.** It does normalise the
  spellings, but `base.ref` is not on its untrusted-input list in *any* of
  them: all five, plus `toJSON(github.event)` and `toJSON(github['event'])`,
  pass it at **exit 0** in a `run:` body (measured on all 42 workflows). For
  the repo's one charset-injectable value, this lint is the only net.

  Arm 1 therefore LEXES each interpolation into context paths
  (`contextPaths()`) and compares folded SEGMENTS (`onUnsafeBranch()`) — the
  house "parser, not regex, for code structure" rule applied one layer below
  the YAML, since an expression path *is* code structure. Four properties are
  load-bearing, and each has a canary case that goes RED when it is removed
  (measured, one mutation at a time):

  - **Segments are compared, and folded to lower case.** Folding is what
    catches `GitHub.Event.…`; a draft that closed only index/mixed/spaced
    still passed it. Comparing segments rather than substrings is what keeps
    `github.event_name` unflagged in *every* spelling without a special case
    (`event_name` is simply not the segment `event`). Index literals are
    folded too — one step beyond what is provable here, because actionlint
    treats them as case-*sensitive* (it rejects `github['EVENT']`) and the
    runner's behaviour cannot be measured offline. Folding can only add hits,
    never drop one, so the conservative branch is the right one.
  - **Both directions on the branch count.** A reference to an *ancestor* of
    an unsafe root is unsafe too: `toJSON(github.event)`, `toJSON(github)` and
    a bare `${{ github }}` serialise the whole attacker payload into the body,
    and the old trailing dot passed all three at exit 0. A deliberate
    widening, not a side effect — and free: it changes the verdict on none of
    the tree's 21 live `run:` interpolations (measured, old matcher vs new,
    zero disagreements).
  - **An unresolvable segment matches any name.** A dynamic index
    (`github[inputs.k]`), a function-computed one (`github[format(…)]`) and a
    star filter all become `ANY` and flag. A star's *position* matters and is
    why this cannot be left to a text prefix: `github.event.…*.ref` keeps the
    literal `github.event.` in front of it and the old regex caught it by
    accident, while `github.*.pull_request.base.ref` erased the only thing
    that regex could see. Zero such forms exist in the tree (measured: 149
    code bodies, 21 interpolations), so closing the shape costs nothing.
  - **`-` is a name character, and `'` is the only string delimiter.** The
    grammar has no subtraction operator, so `a-b` lexes as one segment —
    actionlint reports `github.event-name` as *property "event-name" is not
    defined* and rejects `github.run_number - 1` as a lex error. Dropping `-`
    from the name charset would split `github.base_ref-ish` into a FALSE
    POSITIVE on `github.base_ref`. A *double*-quoted index is a lexer error,
    not a second spelling (actionlint rejects `github["event"]`, and its error
    enumerates the legal charset with `"` absent); it lexes as `ANY` here and
    flags, harmlessly, since it can never run.

  The **tempting shortcut is text-rewriting** `['x']` to `.x` and then
  substring-testing. Do not: measured, it closes only the index spelling and
  still passes both `GitHub.Event.Pull_Request.Base.Ref` and
  `toJSON(github.event)`. (A related claim — that the rewrite would red the
  `github.event_name` users such as `repo-settings-audit.yml` — is **false**
  as long as the substring keeps its trailing dot: `github.event_name` does
  not contain `github.event.`. The shortcut's real defect is the spellings it
  misses, not a false positive it creates.)
- **A regex over expression text is also blind to where the expression
  ENDS.** Fixing *where* the expression sits and *how it is spelled* still
  left the OCCURRENCE BOUNDARY as a regex, `/\$\{\{[\s\S]*?\}\}/g`, which
  stops at the first `}}`. The runner's lexer does not: a `}}` inside a
  single-quoted literal is **data**, so writing one first hides everything
  behind it. Measured, reinstated into the same `Fetch base ref` step:

  ```yaml
  run: git fetch --no-tags origin "${{ '}}' != '' && github.event.pull_request.base.ref }}"
  ```

  the regex extracted `"${{ '}}"`, which lexes to **no paths at all**, so
  arm 1 saw nothing and the spec passed at **exit 0** — the same
  charset-injectable sink through the gate a third time, alongside
  `${{ format('{1}', '}}', …) }}` and `${{ '}}' == '' && 'x' || … }}`, and
  composing with the line-break split. actionlint passed the first and third
  at exit 0. (**Correction, re-measured:** it exits **1** on the `format`
  one — but on an unrelated *arity* finding, *format string "{1}" does not
  contain placeholder {0}*, not on the injection. The well-formed respelling
  `format('{0}{1}', '}}', …)` exits **0**, so the evasion class is real and
  only the old blanket sentence was wrong.) The span is genuinely readable,
  not a lex error: swapping in
  the untrusted-listed `.title` makes actionlint report at **column 50**,
  *past* the in-literal `}}`, and on a truly unterminated literal it says
  `unexpected EOF while lexing end of string literal` — which it does not
  say here.

  `interpolations()` therefore finds a span's end by **lexing**, skipping
  `'…'` literals (and their `''` escape) via the same `endOfString()` the
  path lexer uses, and resumes scanning at the END of each span so a `${{`
  written inside a literal opens nothing. Two properties are load-bearing
  beyond the literal-skip itself, each with its own canary witness: a
  truncated span does not merely under-report but can vanish entirely (the
  regex's resync lands mid-expression), and resuming at `open + 3` instead
  of at the span end FALSE-POSITIVES on a quoted `${{`.

  **Default-deny extends to the boundary**, on **three** counts. A span
  whose literal never closes, one that never reaches `}}` at all, and one
  that steps over a character the expression lexer cannot lex are all spans
  the grammar cannot read — so `interpolations()` marks each UNREADABLE
  *itself*, in both arms, without consulting the path matcher. The old
  regex emitted no occurrence at all for the second shape, which is
  silent-skip in its purest form. Verdict-neutral on the tree: 149 code
  bodies, 21 interpolations, **zero** unterminated spans and **zero**
  old-vs-new disagreements.

  The third count (`LEXABLE`) closes the last boundary residual, and the
  reason it is done locally rather than left to actionlint is the point. A
  span terminating at a `}}` sitting inside a construct the lexer does NOT
  model — `"…"`, backticks, a nested `${{` — comes back SHORT, with no
  paths and nothing unterminated, and was silently skipped:

  ```yaml
  run: echo "${{ "}}" && github.event.pull_request.base.ref }}"
  #                ^^ span cut here; everything behind it invisible
  ```

  That was benign only because those characters are actionlint lex errors —
  an **external dependency** on a tool this same section proves twice over
  is no backstop (it is silent on `base.ref` in every spelling, and silent
  on `pull_request.title` one `env:` hop away — a field on its *own*
  untrusted list). `LEXABLE` is read off the reference lexer's own error,
  which enumerates the legal token-start charset verbatim: *expecting
  'a'..'z', 'A'..'Z', '_', '0'..'9', ''', '}', '(', ')', '[', ']', '.',
  '!', '<', '>', '=', '&', '|', '*', ',', ' '*. Two members are added, each
  measured: `-`, a name *continuation* rather than a token start
  (`github.event-name` lexes as ONE token), and `\t`/`\n`/`\r`, which that
  message's `' '` stands in for (a tab inside a span and a span straddling
  a line break both exit 0). It cannot false-positive on a workflow that
  parses — by the grammar, and literal *content* is skipped before the
  test — and it does not on this tree: across all 21 live spans the
  distinct characters stepped over outside literals are
  `" &()-.=JNOS_a-z|"`, of which **zero** are out of charset. This is
  deliberately **not** "flag any span containing a quote"; `'` is legal and
  its contents are data, and the canary's safe-brace control pins that
  direction shut.
- **The `with.script` extractor is STRUCTURAL** (`githubScriptBlocks()` in
  `e2e/workflow-yaml-utils.js`): it walks to a step mapping carrying a
  `uses:`, matches it against an **anchored** `/^actions\/github-script@/`
  so a lookalike fork is not trusted, and only then reads `with.script` off
  that same mapping. Matching bodies by content would misattribute two
  github-script steps that share a body.

### What this bought, stated honestly

**Zero of the 13 were anonymously exploitable.** A PR `number` is a
GitHub-assigned integer; a `head.sha` is 40 hex; a `deployment_id` comes from
the workflow's own prior API call; a `user.login` is `[A-Za-z0-9-]` (plus
`[bot]`) and carries no shell metacharacter. The one charset-injectable sink
was `github.event.pull_request.base.ref` — `git check-ref-format` permits
`$( )`, backticks, `;`, `|` and `&` in a branch name, and `${IFS}`
substitutes for the space that IS rejected — but poisoning it needs a branch
in the base repo, i.e. write access, which already lets the attacker edit the
workflow. Every current caller also triggers on `pull_request` with
`branches: [main]`, which pins `base.ref` to `main`; that is a property of
the CONSUMER's caller, not of the reusable, so a future permissive caller
restores reachability.

So the value is in the **lint** — blocking the next sink, which may not be a
hex string — plus defense-in-depth on `user.login`, the one genuinely
adversary-supplied value reaching a body under the privileged
`pull_request_target` trigger. Treat the `deploy-preview.yml` /
`deploy-production.yml` edits as live-deploy-chain changes and validate them
with the prod-mutate loop, not with the lint's exit code.

### Two things the lint cannot see

- **It cannot tell a complete fix from a half-applied one.** Dropping a
  `${{ }}` *without* adding the `env:` key leaves `$BASE_REF` undefined and
  the lint stays green. The case that taught this was the (since-deleted)
  `dependabot-comment-sync.yml` skip block, which needed `set -euo pipefail`
  — without `set -u` it would emit an empty author forever, silently. Any new
  binding in a block lacking `set -u` owes the same hardening, or an explicit
  non-empty assertion.
- **Consumers get no enforcement from it.** The spec is registered in
  `PLATFORM_META_SPECS`, which `testIgnore`s it on every CONSUMER e2e lane —
  the same posture as `workflow-shell-glob-lint.test.js`. Registration is
  mandatory (the #16 recurrence guard reds otherwise, measured), and it costs
  nothing today: `adamdaniel.ai`, `jodidaniel.com` and `examples/site` scan
  **0 sinks each** across 32 workflows apiece. A consumer thin caller that
  grows one is not caught here.

The expression lexer (`interpolations`, `contextPaths`) lives in
`e2e/gha-expression-lexer.js` since #536, shared with the trust-boundary lint
below; the canaries in this lint still exercise it.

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

Decap re-runs its editorial-workflow label migration on **every** `/admin` load
(the persistent "Decap CMS is adding labels to N of your Editorial Workflow
entries" dialog) when an open editorial PR (a `cms/*` branch) is **missing** its
`decap-cms/<draft|pending_review|pending_publish>` label — repo-wide, so it
shows on prod AND every preview deploy. Guards:

- `e2e/cms-editorial-label-migration.spec.js` — drives the in-browser test-repo
  backend; asserts the dialog is ABSENT, or gone after dismiss + 30s + reload
  (never survives that cycle).
- `scripts/audit-editorial-labels.js` — flags open `cms/*` PRs missing a
  `decap-cms/<status>` label; exits non-zero with `::error::` annotations.
  With `--fix` (the reusable's default since v0.1.48) it SELF-HEALS instead:
  applies `decap-cms/pending_publish` when the PR carries `cms/ready` (it is
  literally queued to publish), else `decap-cms/draft`, and only exits
  non-zero when a fix didn't stick — a red audit now means "needs a human".
  Motivation: the flag-only audit went red daily for a week (PR #2387,
  2026-07) while the "adding labels…" dialog sat on prod — scheduled-run
  failures are invisible, so detect-only was the wrong contract.
- `.github/workflows/editorial-label-audit.yml` — reusable; consumers wire a
  daily-cron caller (sparse-checks out just the audit script from the platform). It
  MUST pass `--repo ${{ github.repository }}` (v0.1.16): the sparse checkout
  leaves no git repo in `github.workspace`, so a bare `gh pr list` fails
  `not a git repository`. Self-heal needs `pull-requests: write` from the
  CALLER (reusable permissions are capped by the caller's grant); with only
  `read` the fix 403s and falls back to failing loud. Lint-locked by
  `e2e/editorial-label-audit-repo.test.js`.
- **Label at creation (v0.1.48):** every non-Decap writer that opens a `cms/*`
  PR applies `decap-cms/pending_publish` alongside `cms/ready` so the
  migration never has a target in the first place — the publish-via-auto-merge
  shim's delete-recovery PRs, `cms-fixture-pr.js` seed/remove fixture PRs, and
  `sweep-stale-cms-prs.yml`'s two cleanup PRs. (Decap-created editorial PRs
  label themselves.) The pre-v0.1.48 "`cms/e2e-fixture/remove-*` PRs
  transiently red the audit — expected churn" caveat is obsolete: those PRs
  are labelled at creation now, and the audit heals any stragglers.

## A consumer's own post-build verifier runs through `site-verify.yml` (#377)

jodidaniel.com ships `scripts/verify-build-artifacts.rb` — ~190 assertions
over the BUILT site (media links resolve, the category triangle agrees, the
admin seam's anchors match built section ids, no PDF bytes are committed, the
`pdf_public` gate withholds and publishes). Its docs cited it in six places as
the guard for those; no workflow ran it, which is how a `pdf_public: true`
with no file in `_site` — row 2 of the verifier's own table — reached prod.
The consumer cannot own the workflow: workflow-SET parity flags any caller
absent from `examples/site/` as EXTRA on a required check. So it is a platform
seam: the `site-verify.yml` reusable plus a dictated thin caller of the same
name, which `platform-bump` seeds into both consumers on the next bump (#315).

Six decisions in it that are not obvious from the YAML:

- **Convention, not configuration.** No inputs, no secrets. If the caller's
  tree has `scripts/verify-build-artifacts.rb` the reusable builds the site
  (`JEKYLL_ENV=production`, the deploy's build, on deploy-preview's default
  Ruby) and runs it; otherwise it prints a `::notice::` and succeeds.
  Independently, it runs the fixed self-test list
  (`scripts/test-verify-build-artifacts.rb`) with `bundle exec ruby` before
  building, using the same Ruby and cached bundle. Ruby setup runs when either
  the verifier or self-tests exist; absent self-tests produce a notice and
  succeed. Both consumers have verifiers, and adamdaniel.ai has self-tests.
  Generalizing to a non-Ruby verifier waits for a second case.
- **A content-only pull request skips the SELF-TESTS, and only those.** The
  self-tests prove the verifier still tells good edits from real defects by
  rebuilding scratch copies of the site; a post cannot change the verifier,
  a layout or the theme. On adamdaniel.ai they were over three of the job's
  seven minutes on every publish. The build, the verifier and the escaping
  lint always run: they are the gate a content pull request has in place of
  the browser matrix (`CONTENT-PUBLISH-LATENCY.md` § What shipped). The job
  fetches `e2e/content-route.js`, the modules it requires and the composite
  in its sparse checkout; `e2e/site-verify.test.js` holds that list and the
  one `if:`. The verifier step sets `SITE_VERIFY_SELF_TESTS_HANDLED=true`, so
  a verifier whose default entrypoint also runs its self-tests for a bare
  local run can leave them alone here instead of running them a second time
  (adamdaniel.ai's does once
  [adamdaniel.ai PR 5008](https://github.com/Adam-S-Daniel/adamdaniel.ai/pull/5008)
  is merged; until then it ignores the variable and nothing is saved there).
- **No two files may share an address.** After the verifier, the job runs the
  platform's `scripts/destination-conflicts.rb` through the site's bundle, on
  every site and every route. Two source files that claim one URL build with
  only a warning, and one of them is silently not published: a page saved with
  permalink `/tags/` replaced the tags index, and a second post with an older
  post's slug took its URL, with every check green (issue 1061). The script
  groups everything Jekyll itself writes (`Site#each_site_file`) by
  `destination`, the enumeration Jekyll's own warning uses, and reads the
  result, not the build log, so `quiet: true` cannot hide it. It must load the
  site as `jekyll build` does, which includes
  `Jekyll::PluginManager.require_from_bundler`: a bare `Jekyll::Site.new`
  does not load the Gemfile's `:jekyll_plugins` group, where a consumer gets
  the theme gem, and the first version therefore missed a page taking over a
  generated tag page and reported a false collision for a post the CMS saved
  with `slug: ""` (found by the release's independent review, before it
  shipped). Files a plugin copies into `_site` from a post-write hook, such as
  the theme's `admin/`, are outside what it sees.
  `theme/spec/destination_conflicts_test.rb` runs it over real site
  directories, one of them with a plugin gem loaded only through that group.
- **No post or page body may hold `${{`.** After the address check, the job
  runs `scripts/liquid-expressions-in-content.rb`. Jekyll runs Liquid over a
  body, so a post quoting GitHub Actions syntax (`${{ secrets.X }}`) builds
  green and prints `$` (issue 1061). The author's text is never rewritten:
  the step fails naming the file and line, and the fix is `{% raw %}` ...
  `{% endraw %}` in the Markdown (a token inside a raw block passes). It reads
  every collection document and every page under `pages/` before Liquid, and
  only `${{`: a bare `{{ site.title }}` in a post can be deliberate. Locked by
  `theme/spec/liquid_expressions_in_content_test.rb`. The other half of that
  issue, an unclosed tag in a first paragraph copied raw into an excerpt, was
  closed by `listing_excerpt` (#1067, below).
- **Work/gate split.** `verify` carries the wall; `site-verify` is the gate
  (`needs:` + `if: always()`, no `timeout-minutes`, no `concurrency`) — the
  #285/#289 shape, held by `e2e/site-verify.test.js` through
  `cancellationHazards()`. The context is `site-verify / site-verify`.
- **The caller has NO `paths-ignore`, deliberately.** The verifier globs
  `**/*.pdf` over the whole tree, so a docs-only PR can break it exactly as a
  layout PR can; a filter would blind the check for the ignored paths, and
  would arm the missing-check trap the moment the context is required (the
  `prerelease-guard` caller carries no filter for the same reason).
- **It became required only AFTER both consumers published it.** Adding a
  context to `consumer-main` before its publisher exists blocks every consumer
  PR on a context that never arrives (#371). So the order was: v0.1.98 release
  → `platform-bump` seeded the caller (jodidaniel.com#236, adamdaniel.ai#3464,
  both reported `site-verify / site-verify` green on 2026-09-01) → only then
  the manifest entry plus the nudge template's `required_contexts` line, and
  `e2e/site-verify.test.js`'s SEQUENCING guard flipped to its positive twin.
  Each consumer's own nudge list catches up on its next `platform-bump`, which
  reconciles it from the manifest (#315); until then the list is one context
  short, which GitHub's own merge refusal covers (#284's one-release window).

Measured before shipping: at jodidaniel.com `main`, `bundle exec jekyll build`
+ the script gives 192 `ok`, 0 `FAIL`, exit 0, identical under `JEKYLL_ENV=
production`; 9 `note` lines are assertion groups that do not arm while
`site_live: false`, so coverage roughly doubles at go-live (jodidaniel#26).

## Liquid output is encoded where it prints: `liquid-escape-lint.rb`

The owner's rule (_agent-guidance#467): untrusted data is escaped or encoded,
with a well-established library or built-in, in the manner each output context
needs, just before it is placed there; rejecting input is not a substitute.
In a Jekyll template the built-ins are Liquid's filters, so
`scripts/liquid-escape-lint.rb` parses every tracked `.html`/`.xml` template
with the `liquid` gem and refuses any `{{ ... }}` that does not END in an
encoder for its context (the file's header has the table). Three places run it:

- **Pre-commit**, on staged files: `scripts/liquid-escape-lint.sh`, wired into
  `.githooks/pre-commit` and `.gitconfig-fragment`, and delivered to every
  consumer by `dev-hooks-sync.yml` with the other guards. It skips with a
  notice where Ruby or the gem is missing, like `lint-staged.sh`.
- **`site-verify.yml`**, the gate on consumers (`site-verify / site-verify` is
  required on consumer-main): it fetches the platform's copy at
  `job.workflow_sha` (the #424 shape) and runs `--all .` with the site's bundle.
- **This repo's `ruby-theme-specs` lane**: `theme/spec/liquid_escape_lint_test.rb`
  pins the rules and runs `--all` over this repo, so the theme gem's layouts,
  the e2e fixture sites and the scaffolder's seeds stay clean.

Two decisions that are not obvious from the code:

- **Inside `<script>`, only a number or JSON made script-safe prints.**
  `jsonify` alone leaves a closing script tag intact, so JSON must end in
  `| jsonify | replace: "<", "\u003c"` (a capture that builds JSON from
  `jsonify`'d values may stand in for the `jsonify`, as jodidaniel.com's
  JSON-LD does). Anything else goes on a `data-` attribute with `| escape` and
  the script reads `document.currentScript.dataset`, as
  `analytics/cloudwatch-rum.html` does. `<style>` and CDATA take numbers only.
- **Markup on purpose is an allowlist entry with a reason**, in the repo's
  own `.liquid-escape-allowlist.txt` (`<path> | <markup> | <reason>`), never a
  filter that only looks like an encoder. A stale entry fails the run.

## An excerpt in a listing prints through `listing_excerpt` (#1067)

A listing (the theme's tag archive, a site's home page and blog index) prints
many posts' excerpts into one page, so an excerpt is one post's content on a
page that is not that post's. Printed raw, it let a single post break or run
code on every listing: the editor's plain-text Excerpt field with a script or
style tag merely mentioned in it left the home page with 1 post row of 7 and
no footer, and a body that opened with a script, a style block or an embed put
that on every listing page. The build, the site verifier and the four parity
specs all stayed green.

`{{ post | listing_excerpt }}` (`theme/lib/cms-platform-theme/listing_excerpt.rb`)
is the one way to print it:

- **A typed excerpt is text.** A `:site, :post_read` hook marks a document
  whose front matter set `excerpt:` with `excerpt_typed: true`, and the filter
  HTML-escapes it.
- **An excerpt cut from the body is reduced to an allowlist by the Sanitize
  gem.** Sanitizing HTML is a library's job, never code written here (the
  owner's rule above), so the filter holds only the allowlist as Sanitize
  configuration: paragraphs, block quotes, emphasis, inline code, and
  links and images with an http, https, mailto or relative address. Sanitize
  parses with Nokogiri's HTML5 parser, the algorithm a browser uses, so what
  it judges is what the browser builds. The theme gemspec declares
  `sanitize` AND `nokogiri`, each pinned to one exact version, so every
  consumer gets both from the platform and locks the identical version;
  `platform-bump`'s conservative relock adds them. A site must not declare
  either in its own Gemfile, and a version moves only by changing the gemspec
  (`theme/spec/gemspec_pins_test.rb`).

The filter takes the POST, not `post.excerpt`: both kinds are strings by the
time Liquid sees them. The wrapper stays `<p class="post-excerpt">` on purpose;
changing it would restyle every existing listing. A site that prints excerpts
in its own templates (adamdaniel.ai's `index.html` and `blog/index.html`)
switches to the filter in the same pull request that bumps it to a release
carrying it, and narrows its `.liquid-escape-allowlist.txt` entries to match.
Locked by `theme/spec/listing_excerpt_test.rb` (the rule, and a real build of
the tag archive with hostile posts).

The post's OWN page is contained by CSS instead, because an author's HTML is a
feature there: `.post-content` and `.page-content` clear their own floats and
cap their children and replaced media at the column width
(`e2e/theme-body-containment-css.test.js`). What neither stops, by design: a
post's own `<style>`, script or fixed-position element on its own page.

**A site with its own templates or stylesheet gets neither for free.** The
filter ships in the gem, so it is available everywhere, but only a template
that calls it is protected: the escaping lint refuses a raw `{{ post.excerpt }}`
on any site unless that site allowlists it, which is the moment to use the
filter instead. The containment CSS lives in the theme's `main.css`; a site
that serves its own stylesheet (jodidaniel.com) must carry the same three
rules for any post or page body it renders. jodidaniel.com has no posts
today (`cms.base_collections: []`); if posts are added there, both apply.

## A built page loads nothing from another site: `outside-resources.rb`

The owner's rule: a page on these sites loads no script, frame, plugin,
video, stylesheet, font or image from another host. A browser policy that
enforces it blocks silently (the post publishes green and the embed is blank),
so `site-verify.yml` runs `scripts/outside-resources.rb` over the built site
on every pull request and on both routes: it fails with a line naming the page
and the address, where the author can still act on it.

- **It reads the built pages, parsed as a browser parses them** (Nokogiri's
  HTML5 parser, from the site's bundle through the theme gem's `sanitize`
  dependency), never the source and never a regex over markup. A tag inside a
  comment or a code sample loads nothing and is not a finding.
- **A load is something the browser fetches or submits to by itself**: the
  elements in the script's `LOADS` table, and a `<link>` whose `rel` fetches.
  A link the reader may click is not one.
- **This site is a relative address or the `url:` host in `_config.yml`.**
  `data:` passes only on images. A protocol-relative `//host` is a finding
  even for this host: write the path.
- **A `<base>` element is always a finding**, and a `<meta http-equiv=refresh>`
  that leaves the site: pasted into a post body, `<base>` sent every menu link
  on that page to another site with every check green.
- **`admin/` and `assets/tools/` are not read.** The editor has its own policy
  and loads Decap from a pinned CDN; a site's embedded tool apps are whole
  applications it vendors, and may fetch live data (adamdaniel.ai's evals
  explorer reads its results from GitHub).

The theme's own preview page loads `marked` from the gem's copy for the same
reason. Locked by `theme/spec/outside_resources_test.rb` (the rule as a table,
and the script run over real files) and `e2e/site-verify.test.js` (the step,
its place after the build, and the sparse fetch).

## JavaScript HTML sinks take escaped values only: `eslint.html-sinks.config.mjs` (#982)

The same rule for JavaScript that writes HTML. `eslint-plugin-no-unsanitized`
refuses any `innerHTML`/`outerHTML` assignment and any `insertAdjacentHTML`,
`document.write` or similar call whose value is not a literal or a call to a
declared escaper. Its config, `e2e/eslint.html-sinks.config.mjs`, turns on no
other rule and covers browser code only: `theme/**/*.js`, the inline scripts of
`theme/**/*.html` (through `eslint-plugin-html`) and `scaffold/**/*.js`. The
toolchain lives in `e2e/package.json`, since this repo has no root one. Two
places run it:

- **Pre-commit**, on staged files, from `scripts/lint-staged.sh`, once `cd e2e
  && npm ci` has installed it. A consumer has no `e2e/`, so its copy skips the
  step silently.
- **The required `node-unit-lints` lane**: `e2e/html-sink-lint.test.js` lints
  the whole set, and is in `PLATFORM_META_SPECS`.

Three decisions that are not obvious from the code:

- **An escaper is a name in `ESCAPERS`, and the spec runs each definition.**
  Every function with that name in the linted files must encode all five of
  `& < > " '`, because these helpers feed quoted attributes as well as text. A
  `textContent`/`innerHTML` round trip encodes neither quote, which is why the
  reviews dashboards' old `escapeHtml` was replaced.
- **A sink the plugin cannot follow takes an inline disable with a reason**
  (`// eslint-disable-next-line no-unsanitized/property -- <why>`); the spec
  fails on a bare one, and `reportUnusedDisableDirectives` fails a stale one.
- **Node-only scripts and test files are out of scope**: the first have no
  DOM, and the second build fixtures from literals and are served to no one.

## A consumer's fleet `agent-checks` runner runs through `site-agent-checks.yml` (_agent-guidance#313)

Both consumers carry the fleet's `.githooks/agent-checks` runner (delivered by
the `_agent-guidance` sync), and no CI workflow ran it: the sync's own
`agent-checks.yml` would be a `workflow-set: EXTRA` on a consumer
(adamdaniel.ai#4346). Same remedy as `site-verify.yml`: the
`site-agent-checks.yml` reusable plus a dictated thin caller,
`examples/site/.github/workflows/agent-checks.yml`, which `platform-bump`
seeds on the next bump (#315). Locked by `e2e/site-agent-checks.test.js`.

- **The reusable is not named `agent-checks.yml`** because this repo's own
  `.github/workflows/agent-checks.yml` is the platform's self workflow (the
  fleet template). The caller keeps the fleet's file name and job id, so the
  context is `agent-checks / agent-checks` (work job `checks`, gate job
  `agent-checks`: the #285/#289 shape).
- **The caller fires on `edited`**, the one consumer caller that does: the
  runner's pr-tldr rule reads the PR description from the event payload, so a
  description edit must re-run it. #222's hazard is a job SKIPPED on `edited`,
  so nothing in the pair carries an `if:` except the gate's `always()`, and
  the caller is in `e2e/workflow-retarget-edited.test.js`'s `EDITED_REQUIRED`.
- **Decap and bot PRs only warn.** Decap opens content PRs on a `cms/` head
  branch under a human account with no TLDR in the description, so the
  runner's own bot exemption misses them. A head branch starting `cms/` (the
  prefix `label-non-decap-prs.yml` derives from `e2e/cms-fixture-pr.js`'s
  `FIXTURE_BRANCH_PREFIX`) or an author of type `Bot` turns a refusal into a
  `::warning` and exits 0; the runner still runs. A human's other PRs keep the
  runner's exit code. It is a nuisance filter, not a security boundary.
- **Required on `consumer-main`** (#371 order, as `site-verify`): the v0.1.170
  release and bump landed the caller, `agent-checks / agent-checks` reported
  green on both consumers (the bumps adamdaniel.ai#4582 and jodidaniel.com#463,
  and the Decap PRs adamdaniel.ai#4585 through #4588), and only then did
  `repo-settings.yml`'s `consumer-main` required set and the nudge template's
  `required_contexts` add it. Each consumer's own nudge list follows at its next `platform-bump`
  (#315); until then GitHub's merge refusal covers the gap (#284).

- **The privacy denylist is the one secret it takes** (_agent-guidance#653):
  the caller passes `PRIVACY_DENYLIST` by name as the reusable's optional
  `privacy_denylist`, and only the runner step's `env:` reads it. A fork's
  pull request, or a site without the secret, gets the runner's
  warn-and-skip.

## A consumer's privacy comment alert runs through `site-privacy-comment-alert.yml` (_agent-guidance#653)

The sync delivers `.githooks/privacy-comment-scan.py` to both consumers but
skips the fleet's `privacy-comment-alert.yml` on a `platform.lock` repo, for
the same workflow-set reason as agent-checks. So it is the
`site-privacy-comment-alert.yml` reusable plus the dictated caller
`examples/site/.github/workflows/privacy-comment-alert.yml`, which keeps the
fleet's file name so the sync sees it as present. Locked by
`e2e/site-privacy-comment-alert.test.js`.

- **The job is the fleet template's, step for step**, plus a pinned
  `setup-python` (`e2e/workflow-runtime-pinned.test.js`). Keep the two in step.
- **Nothing a stranger can read may differ between a match and a clean
  text**: both sites are public, so no `if:` reads the result, and the alert
  step prints the same either way. The spec executes the steps to prove it.
- **The caller job is `privacy-comment-alert`, not the template's `scan`**:
  `scan / scan` is the secrets scan's required context.
- **Not required, not path-filtered**: it runs on comment events, never on a
  pull request's head, and always runs the default branch's caller.

## `secrets.*` is not allowed in a step-level `if:` (startup failure, not a flake)

GitHub rejects `if: secrets.X == ''` (and `!=`) on a step at parse time with
`Unrecognized named-value: 'secrets'`. A workflow that fails to parse produces a
run with **zero jobs** and `conclusion: failure`, which looks exactly like a
"phantom" `check_suite` run. When a workflow shows `event=push, jobs=0,
conclusion=failure` rows, open the run page first: the parse error is printed
there in plain text where the job list would be. A parse error can sit latent for
weeks in a workflow whose triggers rarely fire (adamdaniel.ai's since-removed
`dependabot-comment-sync.yml` had only `pull_request_target` and
`workflow_dispatch` until a `push:` trigger exposed it, adamdaniel.ai PRs #280
and #284), so adding a trigger can surface an old error.

The fix is to hoist the secret into an `env:` value (secrets ARE allowed in
`env:` at every scope) and test `env.X` in the `if:`, or compute a presence flag
in an earlier step and test its output. `publish-scheduled-posts.yml` and
`repo-settings-apply.yml` do this, and `e2e/repo-settings-apply.test.js` and
`e2e/publish-scheduled-posts-flow.test.js` lock it.

## A `pull_request` workflow runs the file from the PR's MERGE context, so a stale base keeps old pins

A `pull_request` workflow executes the `.github/workflows/*` as they exist in the
merge of the PR head into its **base branch**, not as they are on `main`. A
`cms/*` editorial PR that targets a long-lived feature or scratch branch created
before a platform bump therefore keeps running the OLD pinned reusable workflow
(observed in the 2026-07 audit: the run's `referenced_workflows` showed
`@v0.1.53` while `main` was on v0.1.54, which twice made a fix look like it had
not worked).

When testing platform-pinned behavior against a PR's preview environment, merge
`main` into the PR's base branch first and let `deploy-preview` settle, then
confirm which version actually ran before diagnosing "the fix didn't work":

```bash
gh api repos/<owner>/<repo>/actions/runs/<run_id> --jq '.referenced_workflows'
```

## Browser output in Actions logs ([#539](https://github.com/Adam-S-Daniel/cms-platform/issues/539))

Playwright's list reporter includes test titles, errors, browser console output,
and page content. The reusable browser workflows redirect all of its stdout and
stderr to their original `/tmp/*.log` paths. They request list, HTML, and JSON
reporters; `e2e/summarize-playwright.js` prints only validated pass, fail, flaky,
skip, and fatal-error counts from the JSON report. Missing or malformed JSON
produces one fixed “summary unavailable; inspect artifacts” line. The original
Playwright exit code remains the step result even when the summary is unavailable.
Do not add failing titles or error excerpts to that console summary: titles can
include rendered page content.

CI retries a failed test once (`retries: 1`), so a test that passes on retry
leaves the leg green with only "N flaky" in the counts. The summary therefore
adds one `::warning title=Flaky test (passed on retry)::` per flaky test, naming
its spec file, line and project (never its title or error); the JSON report in
the artifact has the rest. A flaky warning is a bug to fix, not noise to ignore.

Each completed run, successful or failed, uploads its raw log, JSON report, HTML
report, and test results to its existing diagnostics artifact (the preview-media
probe now has one). Those files can contain page data; public-repository Actions
artifacts are public and keep their existing 7- or 14-day retention. Loops that
previously attempted canceled-run uploads continue to do so. The existing PR
failure-summary comment behavior is separate and unchanged. The offline
`e2e/playwright-log-privacy.test.js` checks parsed workflow structure and runs
the shell steps with a local `npx` stub, so it belongs in the platform-only
`PLATFORM_META_SPECS` registry and needs no browser, network, or site secrets.

## Publish watchdog: a stuck publish raises an issue

On 2026-11-18 a real post's required check failed on adamdaniel.ai PR 5001 and
nothing alerted anyone; the post sat unpublished for a day, because the only net
was the daily `scheduled-run-health` audit, which reports a PR left red for 24
hours. **The rule: a Decap publish that is stuck opens a GitHub issue** (the
issue notification is the alert; `agent-ready` queues it for the fleet worker),
on the timing in the table below.

**Signal, then sweep.** The signal job's own `if`, not the thin caller, decides whether to act, and it reads the workflow FILE, never `workflow_run.name`. `publish-watchdog-signal.yml` (thin caller
`examples/site/.github/workflows/publish-watchdog-knock.yml`) runs on
`workflow_run` when, on a same-repository `cms/` pull request, a gating workflow
fails, times out, fails to start or is cancelled, or the editorial workflow
completes (it runs on every label, so that is the moment Publish is pressed); and
when the production deploy succeeds. It mints a token for the CMS automation App
scoped to this repository with `contents: write` and sends a `repository_dispatch`
with `event_type` `publish-watchdog` (no payload). The sweep `publish-watchdog.yml`
(caller `publish-watchdog.yml`) runs on that dispatch and every 6 hours, reads
every open `cms/` pull request through `scripts/publish-watchdog.js` and opens, or
closes, issues. While an armed publish is still in flight after a pass it looks
again at 5 and 16 minutes after the first pass (`follow_up_minutes`: at most
four values, none above 25, so three passes by default; never on `--dry-run`),
which is how "every check green but no merge" is caught without the cron. A
sweep waiting on a follow-up holds the one `publish-watchdog` concurrency
group, so a later knock runs after it; nothing is lost, because every pass
re-reads every pull request. The 60-minute stall rule is not covered by the
follow-ups.

**Which workflow finished is read from its file, never from the run's name.**
In a `workflow_run` event `github.event.workflow_run.name` is the triggering
run's display title: for a workflow that sets `run-name` it is that text ("PR
#12 — <title>", "push — main @<actor>"), not the workflow's name, and for a
pull request it is text the author chose. v0.1.182 compared it with `'CMS
Editorial Workflow'` and `'Deploy to Production'`, both of which set a
`run-name`, so the "Publish pressed" and "deploy succeeded" signals never
fired (adamdaniel.ai run 44589925006, skipped on the deploy right after the
bump; only the failure branch, which names no workflow, worked). The condition
now compares `github.event.workflow.path` with the workflow FILE. The tests
evaluate the `if` against events shaped like the real ones, display titles
included, and one row gives a pull request the title "CMS Editorial Workflow".

**The condition lives in the reusable, and the caller has no `if`.** That same
bug showed why: a bump re-pins an existing thin caller but never rewrites its
body, and `structuralShape()` does not compare `if:`, so a wrong condition in
a caller cannot be corrected by a release and no check notices it is stale.
The decision is therefore the reusable's job-level `if` (a called workflow
sees the caller's `github.event`; a job whose `if` is false is skipped before
a runner is allocated). To get the v0.1.182 caller, with its wrong `if`, off
both sites, the caller was RENAMED (`publish-watchdog-signal.yml` to
`publish-watchdog-knock.yml`): the bump retires a caller that left the
canonical set and seeds the new one. **Rule for any thin caller: logic that
may ever need fixing belongs in the reusable.**

**When it alerts**

| Situation | Alert |
|---|---|
| A required check fails (or the required list is unreadable and every check has finished) on an armed pull request | The next sweep: normally a minute or two after the failed run finishes. If a sweep is already waiting on a follow-up, at its next pass, so up to about 11 minutes |
| A required check is cancelled | Once it has stayed cancelled for the 3-minute grace window (a concurrency group replaces a run a moment after cancelling it): at the next pass, 5 or 16 minutes after the sweep began |
| Publish pressed on a pull request whose checks already failed | A minute or two: the editorial workflow's completion signals |
| Every check green but no merge | At the first pass that comes 3 minutes after the last check finished: about 6 minutes after Publish when the checks take under 3 (a content pull request's take about 2), about 17 when they take up to 13. Checks slower than that are judged by a later sweep |
| A check waiting or running for over an hour (including a visual review approval) | The next sweep after the hour: the next signal, or the 6-hourly schedule, so up to about 6 hours plus GitHub's cron lag |
| GitHub has not caught up with the pull request (branch tip differs from `head.sha`, or the check-run list is partial) for over an hour | Same as the line above |
| A site without the App credential | Every alert at the scheduled cadence (a `::notice::` names the two knobs) |

**Why two hops.** `workflow_run` is a privileged trigger, and the contributor
trust boundary (`e2e/contributor-trust-boundary-rules.js`) forbids a
write-capable `GITHUB_TOKEN` there: writes go through a named secret. The App
(`CMS_AUTOMATION_APP_ID` + `CMS_AUTOMATION_APP_PRIVATE_KEY`) has no `issues`
permission, so it can only knock; and a PAT-authored issue would not notify its
own author. If the App is ever granted `issues: write`, the two hops can become
one. **Why not cron alone:** these repos' crons lag by hours.

**Why no `pull_request` trigger.** A watcher on the pull request would be a check
run on its head. The editor (`theme/admin/publish-progress.js`,
`posts-list-enhance.js`) counts a cancelled or pending check run against the
publish, so a healthy publish would read "Needs attention". Neither workflow
runs on `pull_request` or polls, and neither is a check on the pull request.

**What counts as stuck.** An open, non-draft `cms/` PR that someone armed
(auto-merge set, or the `cms/ready` or `decap-cms/pending_publish` label) is
stuck when: a newest check run (newest by id per name) failed, timed out, needed
action or failed to start AND is a required context (any failure counts when the
required list is unreadable or empty, but then only once nothing is still
running; a `cancelled` run counts only after the grace period); or a check has
been unfinished for 60 minutes (`--stall-minutes`), aged from the pull request's
last update when it has no start time, and the issue says per check whether it is
waiting for someone to approve it, has not started, or has been running too long;
or every check finished 3 minutes (`--grace-minutes`, the editor's own stall
grace) ago and it has not merged.
While the branch tip differs from the PR's `head.sha` (GitHub updates it a moment
late) or the check-run list could not be read in full, it is in flight, and stuck
only once the pull request has been untouched for the stall window. An unknown
never alerts, and neither does an unparseable timestamp.

A required context counts as present when it is a check run OR a commit status on
the head commit (the statuses API). Reading statuses needs `statuses: read` in
the reusable AND in every caller (a reusable job asking for a permission its
caller does not grant fails to start); without it the read warns and only check
runs count. When two issues for one pull request and head commit are live (an
open one and a reopened resolved one), the open one wins; among several
reopened ones the lowest number is restored.

**Lifecycle.** One issue per PR and head commit. Its first line is a hidden
marker `<!-- publish-watchdog:pr=<n> sha=<head sha> -->`; only issues authored by
`github-actions[bot]` count. The sweep reads every open issue with the label,
however old, and the closed ones updated in the last 14 days. When the SWEEP
closes an issue it rewrites the marker (`publish-watchdog-resolved:`), so only
an issue a person closed keeps suppressing a new alert for the same commit: an
alert a human closed is respected until the pull request
gets a new commit. An open issue stays open while the PR is open and armed, stuck
or not, and closes with a comment at the next sweep after the pull request merges,
closes or is no longer armed. That sweep is prompt when the production deploy
succeeds; if the deploy fails the issue still closes at the next sweep, because the
pull request did merge, and the failed deploy is reported by `scheduled-run-health`,
not here. A PR whose state could not be read in a run keeps its issues; the run
goes red only if every PR failed to read. An issue create retries without the work
label (and without assignees) only on HTTP 422. The repository variable
`PUBLISH_ALERT_ASSIGNEES` optionally assigns the alert
(`docs/CONSUMER-PROVISIONING.md`).

**Email (optional).** With the `SELF_ALERT_APP_PRIVATE_KEY` secret and the
`SELF_ALERT_APP_ID` and `SELF_ALERT_REPO` variables, each newly opened issue
also dispatches `send-self-alert.yml` in that repository, which emails its
owner (`docs/CONSUMER-PROVISIONING.md` § "Stuck-publish email"). The rules the
tests lock:

- **One email per new issue**, sent after the issue exists (the email links to
  it). None on a dry run, for an existing issue, on a failed create, or on a
  close.
- **A GitHub App of its own, not the job's token and not a PAT.** The reusable
  declares the key as an optional named secret; the caller maps it by name
  (never `secrets: inherit`); it reaches only the sweep step's environment,
  never an argument. The script reads it once and removes it from its
  environment, so no `gh` call inherits it.
- **Minted late and narrow.** `scripts/mint-app-token.js` runs as a child only
  when an email is due, at most once per run whether it succeeds or fails (a
  failed mint is not retried for the next issue: each try can wait out a
  30-second timeout inside a 30-minute job), for that one repository and
  `actions: write`. The token goes to exactly two calls (the read of that
  repository's default branch, and the dispatch); every other call keeps the
  job's token. It is masked before any later line is printed, and the private
  file the minter writes it to is removed.
- **No pull-request-controlled code near it.** The sweep runs on
  `repository_dispatch`, `schedule` and `workflow_dispatch`, checks out no site
  content, and runs the script at the platform commit the caller pinned.
- **The email text is public and fixed**: site repository name, pull request
  number, issue number, two links. Nothing a pull request author chooses.
- **Fail-open.** A value missing is a `::notice::`; a malformed repository
  value (it becomes an API path, so `.`/`..` segments are refused) is a
  `::warning::`; a refused mint or dispatch is a status-only `::warning::` plus
  a comment on the issue. None of them fails the sweep, and the minter's own
  log is never forwarded.

**Test fixtures are ignored** (every changed file under `_e2e/`, named `e2e-*`,
or an e2e-slug post under `_posts/`; an unreadable or empty file list is not
"all fixtures"), as are `on-hold` and `automated-test` PRs, drafts and unarmed
ones (skipped before any per-PR API call): the e2e loops publish canaries all day
and most are expected to be abandoned.

**The issue omits the PR title and branch name**: anyone who can push a branch
chooses them, and an issue notification mails them out. It carries only the
number, API-built URLs and check names from our own workflows.
`e2e/publish-watchdog.test.js` locks all of this.

## A loop that executed zero tests is a failure (#1068)

`cms-publish-loop-host`, `cms-publish-loop-prod`, `cms-scheduled-publish-loop`
and `cms-media-roundtrip` run `summarize-playwright.js --require-ran` on the
JSON report. Playwright counts a self-skipped spec as skipped and exits 0, so a
site with `cms.base_collections: []` (jodidaniel.com, a single-page consumer)
used to read green having published nothing (run 44576678143: 0 passed, 4
skipped, no pull request). With `--require-ran`, passed + failed + flaky equal
to 0, or a missing or malformed report, fails the step with an
`::error title=Loop published nothing::<owner/repo>: ...` annotation.

An empty `CMS_E2E_PAT` is exempt only on a Dependabot (`GITHUB_ACTOR`) or fork
(`CMS_E2E_FORK`) run, where the specs self-skip by design: the CLI prints a notice
and exits 0. Anywhere else it is a missing secret and fails.

Which loops are real on which site:

| Loop | adamdaniel.ai | jodidaniel.com |
| --- | --- | --- |
| `cms-publish-loop-host` | real: the `e2e` canary collection, plus the `posts` unpublish/tags specs | real: `cms-publish-loop-single-page.spec.js` through the site's own `media` folder collection and `_data/contact.yml` (below); the four canary specs self-skip |
| `cms-publish-loop-prod` / `cms-scheduled-publish-loop` / `cms-media-roundtrip` | real (the `posts` collection) | skipped by design: an early `Detect single-page site` step reads `cms.base_collections`, prints a notice naming the site and pointing at the host loop, and every heavy step is gated on it; the job still reports success |

### The single-page loop (#1068)

A site with `cms.base_collections: []` has no `posts` collection and no `e2e`
canaries, so `e2e/cms-publish-loop-single-page.spec.js` publishes through the
site's own collections instead, and only the host loop runs it (one real
publish pair per day on such a site, not four). It self-skips unless
`RUN_HOST_REPO_PUBLISH_LOOP=1` and `isSinglePageConsumer` (from
`site-capabilities.js`) agree, so a full site never runs it.

- **Leg A, a `media` folder entry:** create through the editor (title `E2E
  publish loop <runId>`, plain ASCII, a `date_display` of `December 2099`,
  category, source, an `https://example.com/...` article URL, weight 0),
  stamped `test_fixture: true` before the first Save by a Decap `preSave`
  listener (`markEphemeralEntry`), Status Ready, Publish now, merge, deploy;
  then wait for the real merge, re-open as a published entry, Delete, merge,
  deploy. While `site_live` is false the item's page `/media/<slug>/` must
  serve the coming-soon shell and none of the item's copy, and after the delete
  it must 4xx.
- **Leg B, a data-file section:** edit `heading` in `_data/contact.yml` through
  the editor, publish, wait for the merge and for the merge commit's
  `deploy-production` run to succeed, re-open, type the original back,
  publish, wait for the merge and deploy. The heading is not rendered while
  the site is gated, so the deploy run (not a URL) is the proof; the loop
  refuses to start if an editor already has `cms/site_contact/contact` open.
- **No API back doors in the spec body.** Every write is the editor UI. The
  API reads merged state (a file on main, a PR's merge, a run's conclusion),
  and the `afterAll` repairs a run that died mid-flow: a removal PR for a
  leftover `_media/` item, a restore PR (the original bytes) when main still
  carries the edit, both through `cms/ready` and skipped when there is nothing
  to repair.
- **Resting state:** no `_media/0-e2e-publish-loop-*` file, no open PR, and
  the contact heading as it was. Decap re-serializes a data file it saves
  (flow lists become block lists), so the first run may change the file's
  bytes; the loop judges the parsed data (`sameData`), never the bytes.
- **Locks:** `single-page-loop-fixture.test.js` (the pure builders and the
  `preSave` stamp), `single-page-detect.test.js` (the detector) and
  `single-page-loop-gating.test.js` (parses the three gated workflows, the
  host loop and the spec's own skip calls). The branch cleanup in the host loop
  covers `cms/media/0-e2e-publish-loop-*`, and `cms-recursion-churn.js` lists
  `_media/0-e2e-publish-loop-*.md` as the host loop's self-churn.
- **The three skipped loops keep their required-check shape:** the detector
  step and the gates are step-level only; no job or workflow `if`, no new
  `concurrency` group, and the `prod-mutating-loop` lane block is untouched.

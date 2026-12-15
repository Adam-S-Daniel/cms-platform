#!/usr/bin/env node
"use strict";
/*
 * audit-scheduled-runs.js — the workflow-run health audit: make silent
 * scheduled-workflow AND default-branch-push failures LOUD.
 *
 * THE PROBLEM (observed live, 2026-07 audit): scheduled workflows fail
 * silently — no PR goes red, no notification fires. adamdaniel.ai's daily
 * editorial-label-audit was red 24 of 30 days for three straight weeks
 * unnoticed; jodidaniel.com's sweep-stale-cms-prs failed 30/30 for a month
 * (a `startup_failure` from a dropped `secrets:` map) before anyone looked.
 *
 * THE FIX: scan this repo's workflow runs from the last N hours (default 48)
 * for `event=schedule` conclusions of failure / startup_failure / timed_out,
 * and keep a SINGLE tracking issue (hidden HTML marker + label):
 *   - failures + no open issue → open it (the notification IS the alert);
 *   - failures + open issue → comment ONLY the runs not already reported
 *     (dedupe by run id, recorded in a hidden `<!-- run-ids: … -->` block so
 *     the visible report can stay capped);
 *   - no failures in the window + open issue → close it with a "clean window"
 *     comment.
 *
 * WHY A 48h WINDOW FOR A DAILY AUDIT: GitHub throttles crons on these repos —
 * measured 2026-11-25 to 2026-12-09, five-minute crons ran 4-26 HOURS apart
 * and two daily audit runs up to ~33h apart. 48h means lag can never skip a
 * failure; the run-id dedupe keeps the overlap from re-reporting.
 *
 * A LATER SUCCESS DOES NOT CLEAR A FAILURE: closing on recovery was replayed
 * against 30 days of real runs and rejected — docs/HEALTH-AUDIT-CLOSE-RULE.md.
 *
 * DEFAULT-BRANCH PUSH FAILURES ARE THE SAME BLIND SPOT (#279). Live incident,
 * 2026-08: a `.gitleaks.toml` change on adamdaniel.ai passed its PR check (the
 * PR lane scans `base..head`) but broke every `push`-to-`main` run of
 * `secrets-scan.yml` (the push lane scans full history) — 8 CONSECUTIVE pushes
 * failed, each a blocked Decap publish, and no issue was filed. The push lane
 * reuses every mechanism above (run-id dedupe, starvation suppression, the same
 * issue); only the query narrows to `event=push` on the default branch, read
 * from the SAME repo-metadata call the dead-workflow check makes (no hardcoded
 * `main`). It renders as its own section (`secrets-scan.yml` fires on BOTH
 * events; a merged list would bury "scheduled green, push on fire") but shares
 * one close gate: the issue closes only when EVERY lane is clean.
 *
 * ABSENCE IS NOT HEALTH (#258): GitHub auto-disables a scheduled workflow after
 * 60 days with no repository activity (PUBLIC repos only), and a disabled
 * workflow emits no runs — so the audit scored it healthy and CLOSED an open
 * issue on that silence. `GET /actions/workflows` returns `state` ∈ `active |
 * deleted | disabled_fork | disabled_inactivity | disabled_manually`; dead
 * cron-bearing workflows join the SAME finding set and lifecycle. The check is
 * public-repos-only (a private repo's disabled cron is off by intent), and an
 * UNKNOWN answer — a failed probe, an ambiguous visibility — never counts as
 * "no findings": it suppresses the auto-close and reds the audit.
 *
 * RUNNER STARVATION IS NOT A FAILURE (suppressed): GitHub reports the RUN as
 * `failure` when its jobs were CANCELLED before a runner was assigned —
 * `runner_id: 0`, empty `runner_name`, no steps (observed live on
 * jodidaniel.com runs 31118167966 and 31120011930). An otherwise-alertable run
 * has its JOBS fetched and is suppressed when every job is cancelled-without-
 * a-runner (or skipped). The count + workflow names still go out as a
 * `::notice::`, so a systemic runner outage stays visible.
 *
 * OTHER DEFAULT-BRANCH RUNS ARE THE SAME BLIND SPOT AGAIN (2026-10-31): a
 * `workflow_dispatch`, `workflow_run`, `repository_dispatch` or `dynamic` run
 * on the default branch has no PR either (skills-evals' routine-eval-fire.yml
 * runs only by dispatch, so its failures reached no lane). The other-event
 * lane reports them in their own section, through the same dedupe, starvation
 * suppression and close gate. It replaced a separate fleet-wide daily routine.
 * `release` is left out on purpose: its runs carry the tag, not a branch.
 *
 * PULL REQUESTS NOBODY IS WORKING ON (2026-11-10). A Dependabot PR, a bot's PR
 * or a PR whose session ended can sit red for days. The PR lane lists
 * `event=pull_request` runs from the last window + `--pr-red-hours` (default
 * 24) hours, takes each PR's newest head, and reports the PR when the newest
 * run of some workflow on that head ended in a BAD_CONCLUSIONS conclusion at
 * least that many hours ago. A closed, draft or `on-hold` PR is skipped (one
 * GET per reported PR, through the issues API, so `issues: write` covers it
 * and no `pull-requests: read` is needed). Same dedupe, suppression and close
 * gate as every lane. Fork PRs carry no `pull_requests` on their runs and are
 * not reported. `--no-pr-scan` turns the lane off.
 *
 * THE ISSUE IS ALSO A WORK ITEM (2026-10-31). With `--work-label agent-ready`
 * the issue carries that label too, so the fleet worker (an hourly routine in
 * _agent-guidance) turns it into a fix PR, scoped by the issue's "To check"
 * items (one per failing workflow). The label is added on open, and when new
 * findings land on an open issue carrying no work-state label yet
 * (`agent-ready`, `agent-working`, `agent-blocked` or `on-hold`), so an issue
 * already being worked or held is never re-queued.
 *
 * A FIX PR CLOSES THE ISSUE, SO A NEW ISSUE SKIPS WHAT IT REPORTED. A worker
 * PR saying `Closes #n` closes the issue while the failures it fixed are still
 * in the window, so before opening an issue the audit reads the tracking
 * issues closed inside the window and drops every run id, dead workflow and
 * stale workflow they reported. A still-broken workflow fails again under a
 * new run id and is reported then.
 *
 * THE FLEET'S WORKFLOW SCHEDULER'S RUNS ARE SCHEDULED RUNS (2026-12-15). The
 * scheduler in aws-estate (docs/scheduler.md there) dispatches a workflow on
 * its cron as the `asd-fleet-workflow-scheduler[bot]` App, in place of the
 * workflow's own `on: schedule`. Those runs are `workflow_dispatch` runs by
 * that bot, and every scheduled lane counts them as scheduled: the failure
 * lane, the staleness lane's candidates and history, and the dead-workflow
 * probe. The other-event lane leaves them out, so a failure is reported once.
 *
 * EXIT CODE CONTRACT: exit 0 when the audit COMPLETED (even with findings —
 * the issue is the alert channel); non-zero only when the audit itself could
 * not do its job. A red audit run means "the alerting layer is broken" — the
 * same "red means needs a human" contract as audit-editorial-labels.js --fix.
 *
 * Usage:
 *   node scripts/audit-scheduled-runs.js [--repo owner/name] \
 *     [--window-hours 48] [--label ci] [--dry-run] [--no-push-scan]
 *     [--stale-days 14] [--no-stale-scan] [--no-other-scan]
 *     [--work-label agent-ready] [--no-pr-scan] [--pr-red-hours 24]
 *
 * Requires gh auth with actions: read + issues: write. Pure helpers are
 * exported for e2e/scheduled-run-health.test.js; the require.main guard keeps
 * the CLI from running on import.
 */
const { execFileSync } = require("node:child_process");

// Hidden marker that identifies THE tracking issue among the label's issues —
// stable across releases; never change it or the audit will open a duplicate.
const MARKER = "<!-- scheduled-run-health-audit -->";
const ISSUE_TITLE = "Workflow runs are failing (automated health audit)";
// `cancelled` is deliberately EXCLUDED: the loop workflows cancel superseded
// runs by design (concurrency groups). `action_required` never occurs for
// schedule events. The exclusion is RUN-level only — see isRunnerStarvationRun.
//
// DO NOT ADD `cancelled` HERE, AND #289 IS THE REASON SOMEONE WILL WANT TO.
// A job GitHub kills at its `timeout-minutes` wall reports `cancelled`, NOT
// `timed_out` — so when three REQUIRED contexts on adamdaniel.ai (#3202,
// #3217) died on a 30-minute wall, this audit was silent. Two reasons it
// cannot be fixed here:
//   1. IT WOULD DISARM THE RUNNER-STARVATION CARVE-OUT, which is ITSELF a
//      cancelled-jobs shape (`runner_id: 0`, no runner name, no steps); the
//      alert would cry wolf on every runner outage.
//   2. IT IS THE WRONG LANE. A required context wedging a merge needs a
//      detector over open PRs' check rollups (`pull-requests: read` +
//      `checks: read`) that tells a cancelled run superseded by a later push
//      (routine) from one still on the PR's CURRENT head with no successful
//      sibling (the wedge) — a separate change with its own false-positive
//      tuning, not a one-word edit to this array.
// The cause is prevented at the source instead:
// `e2e/required-context-cancellable.test.js` and its CONSUMER-mode sibling
// reject a `timeout-minutes` on any job that publishes a required context, and
// `parity-preview.yml` / `preview-media.yml` carry the wall on a work job no
// ruleset names.
const BAD_CONCLUSIONS = ["failure", "startup_failure", "timed_out"];
// The fleet's workflow scheduler's App (file header). A workflow_dispatch run
// it started is a scheduled run.
const SCHEDULER_BOT = "asd-fleet-workflow-scheduler[bot]";
const SCHEDULED_EVENTS = ["schedule", "workflow_dispatch"];
// Cap the VISIBLE per-workflow run links (a */5 cron can fail dozens of times
// a day); every run id is still recorded in the hidden run-ids block, so the
// dedupe stays exact even for capped-away runs.
const MAX_LINKS_PER_WORKFLOW = 5;
// The non-PR events whose default-branch runs the other-event lane scans
// (see the file header). `push` and `schedule` have lanes of their own.
const OTHER_DEFAULT_BRANCH_EVENTS = ["workflow_dispatch", "workflow_run", "repository_dispatch", "dynamic"];
// Labels that mean the fleet worker has taken the issue, or must not. The
// work label is only added to an issue that carries none of them.
const WORK_STATE_LABELS = ["agent-ready", "agent-working", "agent-blocked", "on-hold"];
// Workflow `state` values that mean "this cron cannot fire any more".
// `deleted` (removed on purpose) and `disabled_fork` (fork-only) are
// deliberate EXCLUSIONS — pure noise. `disabled_manually` on a cron-bearing
// workflow is reported because it looks exactly like a cron someone turned off
// during an incident and forgot to turn back on.
const DEAD_WORKFLOW_STATES = ["disabled_inactivity", "disabled_manually"];
// `disabled_inactivity` is SELF-EVIDENCING: GitHub sets it only from the
// 60-day auto-disable, which targets SCHEDULED workflows, so the state proves
// a cron. THAT PREMISE IS GITHUB'S DOCUMENTED BEHAVIOR, NOT MEASURED HERE (it
// cannot be induced in a test; measured 2026-08-17, all 111 workflows across
// cms-platform, adamdaniel.ai and jodidaniel.com are `state=active`). If it is
// ever wrong, the blast radius is one extra line about a workflow that IS
// disabled. Re-deriving it from a runs probe can only LOSE information: the
// probe answers "no" alike for "never a cron" and "its run records were
// deleted", silently dropping the workflow — #258 verbatim, merely deferred.
// `disabled_manually` gets no such guarantee, so it keeps the probe.
const SELF_EVIDENCING_CRON_STATES = ["disabled_inactivity"];

// ── THE STALENESS LANE (#313) ───────────────────────────────────────────────
// The lanes above key off a RUN CONCLUSION, and `cancelled` stays out of
// BAD_CONCLUSIONS (the starvation carve-out is itself a cancelled shape),
// which left a whole failure class invisible. MEASURED (#313):
// `repo-settings-apply.yml` fired its daily cron for eleven consecutive days
// and converged NOTHING — twelve runs concluded `cancelled`, each evicted from
// a concurrency group held by a run parked at an unapproved environment gate,
// zero jobs each — and this audit reported the repo healthy throughout.
//
// This lane is CONCLUSION-AGNOSTIC: it asks only whether the workflow has
// SUCCEEDED lately, so `cancelled`, `failure`, starvation and a wedged gate all
// reach it by the same door while the carve-out stays untouched. Its candidates
// are the workflows in the scheduled runs ALREADY fetched — no extra listing,
// and no cadence false positive (a workflow is judged only on a day it fired).
//
// THE HISTORY CALL CAN LIE (found twice in production): the per-workflow
// listing (`fetchHistory`, fired after the window listing) came back a
// ~3-week-old snapshot while the window listing already held a recent success
// — jodidaniel.com#264, 2026-09-23 (`editorial-label-audit.yml` read "last
// succeeded 19 day(s) ago" while succeeding daily) and adamdaniel.ai,
// 2026-09-10 (`cms-automerge-nudge.yml` read "24 day(s) ago" while succeeding
// ~7x/day). Two rules close it, neither touching `staleVerdict`:
//   1. WINDOW SUCCESS SHORT-CIRCUITS: a recent success in the window listing
//      (ground truth, fetched moments earlier) means `fetchHistory` is never
//      called for that workflow.
//   2. A HISTORY THAT OMITS A WINDOW RUN NEWER THAN ITS OWN OLDEST RUN IS A
//      STALE SNAPSHOT, NOT EVIDENCE OF STALENESS (assertHistoryCoversWindow).
//      A violation throws into findStaleWorkflows' probeFailed path — "could
//      not tell", never "stale".
const STALE_SCAN_RUNS = 20;
// Fewer scheduled runs than this on record cannot establish a no-success
// streak — a brand-new cron whose first run is in flight is not stale.
const STALE_MIN_RUNS = 3;
// Generous on purpose: the no-success-in-N-runs branch is the sharp half
// (repo-settings-apply would have alerted on day three); the day threshold only
// catches the slow case without flagging a weekly cron that failed once.
const DEFAULT_STALE_DAYS = 14;
// The PR lane: how long a check must have stayed red on the PR's newest head
// before the PR is reported. A day keeps out a PR someone is fixing right now.
const DEFAULT_PR_RED_HOURS = 24;

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

function flag(name) {
  return process.argv.includes(`--${name}`);
}

// A positive integer `--name`, or null after logging the invalid value.
function posIntArg(name, def) {
  const raw = arg(name, String(def));
  const n = Number.parseInt(raw, 10);
  if (Number.isInteger(n) && n > 0) return n;
  console.error(`audit-scheduled-runs: invalid --${name} ${raw}`);
  return null;
}

// ── pure helpers (unit-tested) ──────────────────────────────────────────────

// ISO-8601 Z timestamp (second precision) for `now - windowHours`.
function sinceIso(nowMs, windowHours) {
  return new Date(nowMs - windowHours * 3600 * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
}

// A run that must be alerted on: a run of `event` (one name or a list) whose
// conclusion is a silent-failure class. The event filter is applied even
// though the API query already narrows by event — defense in depth against a
// query param being dropped.
function isAlertRun(run, event = "schedule") {
  const events = Array.isArray(event) ? event : [event];
  return !!run && events.includes(run.event) && BAD_CONCLUSIONS.includes(run.conclusion);
}

function filterAlertRuns(runs, since, event = "schedule") {
  return (runs || []).filter((r) => isAlertRun(r, event) && (!since || runTime(r) >= since));
}

// A workflow_dispatch run the fleet's workflow scheduler started. `actor` is
// the run's original actor, kept when a person re-runs it, so a re-run of a
// scheduled run still counts as scheduled.
function isSchedulerDispatch(run) {
  return (
    !!run && run.event === "workflow_dispatch" && !!run.actor && run.actor.login === SCHEDULER_BOT
  );
}


// A job cancelled before a runner ever picked it up (`runner_id: 0`, empty
// `runner_name`, no steps). A SKIPPED job carries `runner_id: null` instead,
// which is why the runner test applies to cancelled jobs only.
function isRunnerStarvedJob(job) {
  if (!job || job.conclusion !== "cancelled") return false;
  const name = job.runner_name;
  return job.runner_id === 0 || name === undefined || name === null || name === "";
}

// True when an otherwise-alertable run is really runner starvation, not a
// failure: the RUN reads `failure` while no job of it ever got a runner. All of
//   (i)   the run HAS jobs — FIRST, and never to be dropped: a `startup_failure`
//         run has ZERO jobs, and `[].every()` is vacuously TRUE, so an empty list
//         reaching clause (v) would silence the exact class this audit exists
//         for. Clause (iv)'s `some` also rejects it today, which makes this
//         defence in depth against a future reorder — not dead code;
//   (ii)  the run is not itself a `startup_failure`;
//   (iii) no job failed or timed out;
//   (iv)  at least one job was cancelled without a runner (the starvation mark);
//   (v)   every job is cancelled or skipped (a skipped job needs no runner test).
function isRunnerStarvationRun(run, jobs) {
  const list = Array.isArray(jobs) ? jobs : [];
  if (list.length === 0) return false;
  if (!run || run.conclusion === "startup_failure") return false;
  if (list.some((j) => j && (j.conclusion === "failure" || j.conclusion === "timed_out"))) {
    return false;
  }
  if (!list.some(isRunnerStarvedJob)) return false;
  return list.every((j) => j && (j.conclusion === "cancelled" || j.conclusion === "skipped"));
}

// Split alertable runs into alertable and suppressed-as-starvation.
// `fetchJobs(run)` is injected for tests; it FAILS SOFT — a jobs-fetch error
// keeps the run ALERTABLE, because dropping a real failure is the worse outcome.
function partitionStarvedRuns(runs, fetchJobs) {
  const alertable = [];
  const suppressed = [];
  for (const r of runs || []) {
    let jobs;
    try {
      jobs = fetchJobs(r);
    } catch (e) {
      console.error(`audit-scheduled-runs: could not read jobs for run ${r && r.id}: ${e.message}`);
      alertable.push(r);
      continue;
    }
    if (isRunnerStarvationRun(r, jobs)) suppressed.push(r);
    else alertable.push(r);
  }
  return { alertable, suppressed };
}

// DEPENDABOT SECURITY NO-OPS ARE NOT WORKFLOW FAILURES (2026-12-11). GitHub
// marks a Dependabot security-update job `failure` when it ends without a PR
// for a reason that needs no workflow fix: the vulnerable package is transitive
// and its parent pins it (`security_update_not_possible`), the advisory no
// longer applies (`security_update_not_needed`), or the PR is already open
// (`pull_request_exists_for_security_update`). From September to December 2026
// that was 34 failed `dynamic/dependabot` runs across the three CMS repos and
// three tracking issues (cms-platform #976, #1166, #1260) the fleet worker
// could only close as "nothing to fix here". The vulnerability itself stays on
// the repo's Dependabot alerts, which the daily security triage reads. Only a
// run whose error table lists those types and nothing else is suppressed: a
// config error (`dependency_file_not_found`, jodidaniel.com #667), an updater
// crash, or a log with no table stays alertable.
const DEPENDABOT_NOOP_ERROR_TYPES = new Set([
  "security_update_not_possible",
  "security_update_not_needed",
  "pull_request_exists_for_security_update",
]);

// The error types in a Dependabot job log's final error table (the first-column
// cells under its `| Type | Details |` header), or null when the log has no
// such table. Timestamps GitHub prefixes to each log line are stripped first.
function dependabotErrorTypes(logText) {
  const lines = String(logText || "")
    .split(/\r?\n/)
    .map((l) => l.replace(/^\d{4}-\d{2}-\d{2}T[0-9:.]+Z /, ""));
  const header = lines.findIndex((l) => /^\|\s*Type\s*\|\s*Details\s*\|/.test(l));
  if (header === -1) return null;
  const types = [];
  for (const line of lines.slice(header + 1)) {
    if (line.startsWith("+")) continue;
    if (!line.startsWith("|")) break;
    const first = line.split("|")[1].trim();
    if (first) types.push(first);
  }
  return types;
}

// True when every job of a failed `dynamic/dependabot` security run reported
// only no-op error types. Any job with no table, or any other type, keeps the
// run alertable.
function isDependabotSecurityNoOp(run, jobLogs) {
  if (!run || !String(run.path || "").startsWith("dynamic/dependabot/")) return false;
  if (run.conclusion !== "failure") return false;
  const logs = Array.isArray(jobLogs) ? jobLogs : [];
  if (logs.length === 0) return false;
  return logs.every((log) => {
    if (!/"command":"security"/.test(String(log || ""))) return false;
    const types = dependabotErrorTypes(log);
    return Array.isArray(types) && types.length > 0 && types.every((t) => DEPENDABOT_NOOP_ERROR_TYPES.has(t));
  });
}

// Split alertable runs into alertable and suppressed-as-Dependabot-no-op.
// `fetchJobLogs(run)` returns the run's job logs; it FAILS SOFT like
// partitionStarvedRuns: an error keeps the run alertable. Only dynamic
// Dependabot runs are read, so other lanes cost no extra request.
function partitionDependabotNoOps(runs, fetchJobLogs) {
  const alertable = [];
  const suppressed = [];
  for (const r of runs || []) {
    if (!String((r && r.path) || "").startsWith("dynamic/dependabot/")) {
      alertable.push(r);
      continue;
    }
    let logs;
    try {
      logs = fetchJobLogs(r);
    } catch (e) {
      console.error(`audit-scheduled-runs: could not read job logs for run ${r && r.id}: ${e.message}`);
      alertable.push(r);
      continue;
    }
    if (isDependabotSecurityNoOp(r, logs)) suppressed.push(r);
    else alertable.push(r);
  }
  return { alertable, suppressed };
}

// The dead-workflow check is public-only. Both predicates demand a STRICT
// boolean: a missing or non-boolean `private` is NEITHER, so an ambiguous
// answer becomes a probe failure, never a silent skip (#258).
function isPublicRepo(meta) {
  return !!meta && meta.private === false;
}

function isPrivateRepo(meta) {
  return !!meta && meta.private === true;
}

// A workflow whose cron can no longer fire (see DEAD_WORKFLOW_STATES).
function isDeadWorkflow(wf) {
  return !!wf && DEAD_WORKFLOW_STATES.includes(wf.state);
}

// A dead workflow whose STATE alone proves it carried a cron, so the runs
// probe has nothing to add (see SELF_EVIDENCING_CRON_STATES).
function stateImpliesCron(wf) {
  return !!wf && SELF_EVIDENCING_CRON_STATES.includes(wf.state);
}

// Dead workflows that actually carry a cron. `hadScheduledRuns(wf)` is
// injected for tests; it FAILS SOFT — a probe error keeps the workflow
// REPORTED (the catch deliberately has no `continue`), because dropping a
// possibly-dead cron is the worse outcome.
//
// WHY A RUNS PROBE AND NOT THE WORKFLOW FILE'S `on:` BLOCK: the reusable
// sparse-checks-out only this script, so no workflow file is on disk; bare
// Node has no YAML parser (regex-scanning YAML is banned house-wide); and the
// file may no longer carry `on: schedule` while the disabled entry persists.
//
// The probe scopes `disabled_manually` only: for `disabled_inactivity` it is
// redundant (SELF_EVIDENCING_CRON_STATES) and lossy (#258 deferred, see
// there). `disabled_manually` implies nothing about a cron, so it keeps the
// probe — reporting every hand-disabled workflow would make `dead.length > 0`
// permanent, and main()'s close branch is gated on `dead.length === 0`.
function filterDeadScheduledWorkflows(workflows, hadScheduledRuns) {
  const dead = [];
  for (const wf of workflows || []) {
    if (!isDeadWorkflow(wf)) continue;
    try {
      if (!stateImpliesCron(wf) && !hadScheduledRuns(wf)) continue;
    } catch (e) {
      console.error(
        `audit-scheduled-runs: could not read scheduled runs for workflow ${wf.path}: ${e.message}`,
      );
    }
    dead.push(wf);
  }
  return dead;
}

// Distinct workflows among a set of runs, projected onto the minimum shape
// workflowKey() needs. Deduped by workflow_id, not path (a rename mid-window
// would otherwise double-count).
function staleCandidates(runs) {
  const byId = new Map();
  for (const r of runs || []) {
    if (!r || !r.workflow_id || byId.has(r.workflow_id)) continue;
    byId.set(r.workflow_id, { workflow_id: r.workflow_id, path: r.path, name: r.name });
  }
  return [...byId.values()];
}

// Newest `success` timestamp in a run list, or null when none succeeded.
function lastSuccessAt(runs) {
  let newest = null;
  for (const r of runs || []) {
    if (!r || r.conclusion !== "success") continue;
    const at = runTime(r);
    if (at && (newest === null || at > newest)) newest = at;
  }
  return newest;
}

// Is this workflow's scheduled history healthy? Stale when:
//   - no success in the last STALE_SCAN_RUNS runs (and enough runs on record)
//     — cadence-independent, so it fires on day three of a daily cron;
//   - or the newest success is older than `staleDays` — the slow case.
// THROWS on a success whose timestamp will not parse: "we could not tell" is
// never scored as health.
function staleVerdict(history, nowMs, staleDays) {
  const runs = Array.isArray(history) ? history : [];
  if (runs.length === 0) return { stale: false, reason: "no scheduled runs on record" };
  const last = lastSuccessAt(runs);
  if (last === null) {
    if (runs.length < STALE_MIN_RUNS) return { stale: false, reason: "too few scheduled runs to judge" };
    return {
      stale: true,
      lastSuccessAt: null,
      runCount: runs.length,
      reason: `no successful run in its last ${runs.length} scheduled run(s)`,
    };
  }
  const t = Date.parse(last);
  if (!Number.isFinite(t)) throw new Error(`unparseable success timestamp ${JSON.stringify(last)}`);
  const ageDays = (nowMs - t) / 86400000;
  if (ageDays <= staleDays) return { stale: false, lastSuccessAt: last, reason: "succeeded recently" };
  return {
    stale: true,
    lastSuccessAt: last,
    runCount: runs.length,
    reason: `last succeeded ${Math.floor(ageDays)} day(s) ago (threshold ${staleDays})`,
  };
}

// The history listing is fetched strictly AFTER the window listing, so it can
// only hold MORE recent runs, never fewer: a window run at least as new as the
// history's OLDEST run must appear in it, or the history is a stale snapshot
// (jodidaniel.com#264, adamdaniel.ai 2026-09-10 — see the lane header). An
// older window run may legitimately be missing (a frequent cron can fire more
// than `STALE_SCAN_RUNS` times in the window). A no-op on an empty history,
// which `staleVerdict` already scores as non-stale.
function assertHistoryCoversWindow(history, windowRuns) {
  const list = Array.isArray(history) ? history : [];
  if (list.length === 0) return;
  const historyIds = new Set(list.map((r) => r && r.id));
  let oldestHistoryAt = null;
  for (const r of list) {
    const at = runTime(r);
    if (at && (oldestHistoryAt === null || at < oldestHistoryAt)) oldestHistoryAt = at;
  }
  for (const w of windowRuns || []) {
    const at = runTime(w);
    // Older than the history's own reach — legitimately absent.
    if (!at || (oldestHistoryAt !== null && at < oldestHistoryAt)) continue;
    if (!historyIds.has(w.id)) {
      throw new Error(
        `history listing omits scheduled run ${w.id} (${at}) that the window listing ` +
          "returned — a stale snapshot, not evidence of staleness",
      );
    }
  }
}

// Stale workflows among those that fired in the window (`fetchHistory`
// injected for tests). A probe error does NOT report the workflow — a stale
// finding asserted from an unreadable history would be a false alert — it sets
// probeFailed, which suppresses the auto-close and reds the audit. The two
// lane-header rules apply: a recent window success short-circuits, and the
// history must cover the window (a throw lands in the same catch).
function findStaleWorkflows(scheduledRuns, fetchHistory, nowMs, staleDays) {
  const stale = [];
  let probeFailed = false;
  const windowRunsByWorkflow = new Map();
  for (const r of scheduledRuns || []) if (r && r.workflow_id) pushTo(windowRunsByWorkflow, r.workflow_id, r);
  for (const candidate of staleCandidates(scheduledRuns)) {
    const windowRuns = windowRunsByWorkflow.get(candidate.workflow_id) || [];
    const windowSuccessAt = lastSuccessAt(windowRuns);
    if (windowSuccessAt !== null) {
      const ageDays = (nowMs - Date.parse(windowSuccessAt)) / 86400000;
      // Ground truth already says "not stale".
      if (Number.isFinite(ageDays) && ageDays <= staleDays) continue;
    }
    let verdict;
    try {
      const history = fetchHistory(candidate);
      assertHistoryCoversWindow(history, windowRuns);
      verdict = staleVerdict(history, nowMs, staleDays);
    } catch (e) {
      probeFailed = true;
      console.error(`audit-scheduled-runs: could not judge ${workflowKey(candidate)}: ${e.message}`);
      continue;
    }
    if (verdict.stale) stale.push({ ...candidate, ...verdict });
  }
  return { stale, probeFailed };
}

// The stable identity of the failing WORKFLOW: the workflow file's basename.
// NOT `run.name` — the runs API's `name` is the run's DISPLAY TITLE, which
// for this repo family is the evaluated dynamic `run-name:` (observed live:
// grouping by name produced a "scheduled — 0 12 * * *" header that never
// said WHICH workflow failed — the one thing the alert must say).
function workflowKey(r) {
  const base = String((r && r.path) || "").split("/").pop();
  return base || (r && r.name) || "(unknown workflow)";
}

function pushTo(map, key, value) {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(value);
}

// Map<workflowFileBasename, runs[]> — runs newest-first within each workflow,
// and workflows sorted by their newest failure (most recent breakage on top).
function groupByWorkflow(runs) {
  const byName = new Map();
  for (const r of runs || []) pushTo(byName, workflowKey(r), r);
  for (const list of byName.values()) list.sort((a, b) => runTime(b).localeCompare(runTime(a)));
  return new Map(
    [...byName.entries()].sort((a, b) =>
      String(b[1][0].run_started_at || "").localeCompare(String(a[1][0].run_started_at || "")),
    ),
  );
}

// Every run id already reported in the issue (body + comments): the hidden
// `<!-- run-ids: 1 2 3 -->` blocks are authoritative; run-URL matches are a
// belt-and-braces fallback (covers a hand-written comment linking a run).
function extractReportedRunIds(texts) {
  const ids = new Set();
  for (const t of texts || []) {
    if (typeof t !== "string") continue;
    for (const m of t.matchAll(/<!--\s*run-ids:([\d\s]+?)-->/g)) {
      for (const id of m[1].trim().split(/\s+/)) if (id) ids.add(id);
    }
    for (const m of t.matchAll(/\/actions\/runs\/(\d+)/g)) ids.add(m[1]);
  }
  return ids;
}

function hiddenRunIdsBlock(runs) {
  return `<!-- run-ids: ${(runs || []).map((r) => r.id).join(" ")} -->`;
}

// Dead and stale workflows have no run id to dedupe on, so each gets its own
// hidden block keyed by workflow FILE BASENAME (workflowKey — stable across
// renames of the display `name:`); without one every daily audit re-comments
// the same corpse. The channels stay strictly separate so none can clobber
// another.
function hiddenWorkflowsBlock(tag, workflows) {
  return `<!-- ${tag}: ${(workflows || []).map(workflowKey).join(" ")} -->`;
}

function extractReportedWorkflows(tag, texts) {
  const names = new Set();
  for (const t of texts || []) {
    if (typeof t !== "string") continue;
    for (const m of t.matchAll(new RegExp(`<!--\\s*${tag}:([^\\n]*?)-->`, "g"))) {
      for (const name of m[1].trim().split(/\s+/)) if (name) names.add(name);
    }
  }
  return names;
}

const hiddenDeadWorkflowsBlock = (workflows) => hiddenWorkflowsBlock("dead-workflows", workflows);
const extractReportedDeadWorkflows = (texts) => extractReportedWorkflows("dead-workflows", texts);
const hiddenStaleWorkflowsBlock = (workflows) => hiddenWorkflowsBlock("stale-workflows", workflows);
const extractReportedStaleWorkflows = (texts) => extractReportedWorkflows("stale-workflows", texts);

// One line per stale workflow, with WHY ("no success in its last 15 runs" vs
// "last succeeded 20 days ago" — the distinction is the actionable half).
function renderStaleWorkflows(workflows) {
  return (workflows || []).map((w) => `- **${workflowKey(w)}** — ${w.reason}`).join("\n");
}

// One line per dead workflow, with the `state` that killed it (the actionable
// half: `disabled_inactivity` needs a re-enable plus a keep-alive story,
// `disabled_manually` someone to say whether it was deliberate).
function renderDeadWorkflows(workflows) {
  return (workflows || [])
    .map((wf) => `- **${workflowKey(wf)}** — \`${wf.state}\` (emits no scheduled runs at all)`)
    .join("\n");
}

// Grouped markdown findings: one section per failing workflow, newest runs
// first, links capped at MAX_LINKS_PER_WORKFLOW per workflow.
//
// `noun` names what the runs ARE: hardcoding "scheduled run" shipped the push
// lane saying "**secrets-scan.yml** — 8 failing SCHEDULED run(s)" under a
// "Failing default-branch PUSH runs" heading (adamdaniel.ai#3173, comment
// 5350014233). The test asserted the HEADING, never the line beneath it: a
// text assertion checks the characters you thought about, not the ones you
// did not.
function renderFindings(runs, noun = "scheduled run") {
  const lines = [];
  for (const [name, list] of groupByWorkflow(runs)) {
    lines.push(`**${name}** — ${list.length} failing ${noun}(s):`);
    for (const r of list.slice(0, MAX_LINKS_PER_WORKFLOW)) {
      lines.push(`- [${r.conclusion} — ${r.run_started_at || r.created_at}](${r.html_url})`);
    }
    if (list.length > MAX_LINKS_PER_WORKFLOW) {
      lines.push(`- …and ${list.length - MAX_LINKS_PER_WORKFLOW} more (see the Actions tab)`);
    }
    lines.push("");
  }
  return lines.join("\n").trimEnd();
}

// The full finding set. Each section appears only when it has content, so a
// report never claims findings it never saw; `defaultBranch` is only read when
// a default-branch section is rendered.
function renderSections(
  runs,
  dead,
  pushRuns,
  defaultBranch,
  stale,
  otherRuns,
  redPrs = [],
  repo = "",
  redHours = DEFAULT_PR_RED_HOURS,
) {
  const bad = `\`${BAD_CONCLUSIONS.join("` / `")}\``;
  const out = [];
  const section = (list, lines, render) => {
    if ((list || []).length === 0) return;
    if (out.length > 0) out.push("");
    out.push(...lines, "", render());
  };
  section(
    runs,
    [
      `**Failing scheduled runs** (\`event=schedule\`, or a \`workflow_dispatch\` by ` +
        `\`${SCHEDULER_BOT}\`, ending in ${bad}):`,
    ],
    () => renderFindings(runs),
  );
  section(
    pushRuns,
    [`**Failing default-branch push runs** (\`event=push\` on \`${defaultBranch}\` ending in ${bad}):`],
    () => renderFindings(pushRuns, "default-branch push run"),
  );
  section(
    otherRuns,
    [
      `**Failing default-branch runs of other events** (` +
        `\`${OTHER_DEFAULT_BRANCH_EVENTS.join("` / `")}\` on \`${defaultBranch}\` ending in ${bad}):`,
    ],
    () => renderFindings(otherRuns, "default-branch run"),
  );
  section(
    dead,
    [
      "**Scheduled workflows that can no longer fire.** These emit NO runs at",
      "all, so no run-level check can see them — GitHub auto-disables a cron",
      "after 60 days without repository activity (public repos only):",
    ],
    () => renderDeadWorkflows(dead),
  );
  section(
    stale,
    [
      "**Scheduled workflows that keep running but no longer SUCCEED.** These",
      "are invisible to the conclusion-based lanes above — a run evicted from a",
      "concurrency group concludes `cancelled`, which is deliberately not an",
      "alertable conclusion (it is also what runner starvation looks like). What",
      "is reported here is the absence of a recent success, whatever the runs",
      "concluded:",
    ],
    () => renderStaleWorkflows(stale),
  );
  section(
    redPrs,
    [
      `**Pull requests with a check red for ${redHours}h or more.** The newest run of`,
      "each workflow listed ran on the PR's newest head, ended in",
      `${bad}, and nothing has run it again since, so`,
      "nobody seems to be working on it:",
    ],
    () => renderRedPullRequests(redPrs, repo),
  );
  return out;
}

// The work list the fleet worker takes as its scope: one item per workflow
// with a finding, failing-run workflows first (newest breakage on top), then
// dead, then stale ones. A workflow in several lanes is listed once.
function renderToCheck(runs, dead, pushRuns, stale, otherRuns, redPrs = []) {
  const items = [];
  const seen = new Set();
  const add = (key, text) => {
    if (seen.has(key)) return;
    seen.add(key);
    items.push(`- [ ] ${text}`);
  };
  const failing = [...(runs || []), ...(pushRuns || []), ...(otherRuns || [])];
  for (const [name] of groupByWorkflow(failing)) {
    add(name, `\`${name}\`: find the root cause of its failing runs above and fix it.`);
  }
  for (const wf of dead || []) {
    const name = workflowKey(wf);
    add(name, `\`${name}\`: it can no longer fire (\`${wf.state}\`); re-enable it, or remove it if it is no longer wanted.`);
  }
  for (const wf of stale || []) {
    const name = workflowKey(wf);
    add(name, `\`${name}\`: find why it no longer succeeds and fix it.`);
  }
  for (const pr of redPrs || []) {
    const names = [...new Set(pr.runs.map(workflowKey))].map((n) => `\`${n}\``).join(", ");
    add(
      `pr#${pr.number}`,
      pr.dependabot
        ? `PR #${pr.number} (Dependabot): find why ${names} fails on it and fix the cause in a separate PR; never push to a Dependabot branch.`
        : `PR #${pr.number}: find why ${names} fails on it and fix it. Push to its branch only if an agent opened the PR; otherwise fix the cause in a separate PR, or say what the owner must do.`,
    );
  }
  return items;
}

// What an issue body and a comment share: the hidden dedupe blocks, then
// `intro`, the sections and the "To check" list.
function reportLines(
  { repo = "", runs, dead, pushRuns, defaultBranch, stale, otherRuns, redPrs, redHours = DEFAULT_PR_RED_HOURS },
  intro,
) {
  const [d, p, s, o, pr] = [dead, pushRuns, stale, otherRuns, redPrs].map((l) => l || []);
  const lines = [hiddenRunIdsBlock([...(runs || []), ...p, ...o, ...redPullRequestRuns(pr)])];
  if (d.length > 0) lines.push(hiddenDeadWorkflowsBlock(d));
  if (s.length > 0) lines.push(hiddenStaleWorkflowsBlock(s));
  lines.push(
    "",
    ...intro,
    "",
    ...renderSections(runs, d, p, defaultBranch, s, o, pr, repo, redHours),
    "",
    "## To check",
    "",
    ...renderToCheck(runs, d, p, s, o, pr),
  );
  return lines;
}

function buildIssueBody(o) {
  return [
    MARKER,
    ...reportLines(o, [
      "The daily **scheduled-run health audit** found workflow runs needing",
      `attention on \`${o.repo}\` (last ${o.windowHours}h, scanned at ${o.nowIso}).`,
      "",
      "Neither a scheduled run nor a default-branch run has a PR to go red on —",
      "this issue is the alert.",
    ]),
    "",
    "**What to do:** open the links and fix the root cause. When this issue is",
    "labeled `agent-ready`, the fleet worker turns it into a fix PR. The audit",
    "comments any NEW findings here while the issue is open, and closes it",
    `once a full ${o.windowHours}h window passes clean. A fix PR may close it`,
    "sooner; failures that come back are filed in a new issue.",
    "",
    "_Filed automatically by the `scheduled-run-health` workflow (cms-platform)._",
  ].join("\n");
}

function buildComment(o) {
  return reportLines(o, [`New findings in the last ${o.windowHours}h (scanned at ${o.nowIso}):`]).join("\n");
}

function buildCloseComment({ windowHours, nowIso }) {
  return (
    `No failing scheduled runs, no failing default-branch runs, no ` +
    `disabled scheduled workflows, no scheduled workflow without a recent ` +
    `success, and no pull request left red in the last ${windowHours}h ` +
    `(scanned at ${nowIso}) — closing. The ` +
    "audit will reopen a fresh tracking issue if any returns."
  );
}

// ── THE PR LANE ─────────────────────────────────────────────────────────────

// The same-repo PR numbers a run belongs to. GitHub fills `pull_requests` only
// for a PR whose head branch lives in this repo, so a fork PR yields none and
// is never reported (the fleet worker skips fork PRs too).
function pullRequestNumbers(run) {
  return ((run && run.pull_requests) || [])
    .map((pr) => pr && pr.number)
    .filter((n) => Number.isInteger(n) && n > 0);
}

function runTime(r) {
  return String((r && (r.run_started_at || r.created_at)) || "");
}

// The newest run first; a re-run keeps its id, so ties fall back to the id.
function newerRun(a, b) {
  const t = runTime(a).localeCompare(runTime(b));
  if (t !== 0) return t > 0 ? a : b;
  return Number(a.id) >= Number(b.id) ? a : b;
}

// PRs whose checks have stayed red: for each PR, take its NEWEST head (the
// head sha of its newest pull_request run) and, on that head, the newest run
// of each workflow. A PR is red when one of those runs completed with a
// BAD_CONCLUSIONS conclusion at least `redHours` before `nowMs` (its
// updated_at, which a re-run moves forward). A failure on an older head is
// history, not a red PR, and a workflow still running on the newest head is
// not red yet. Returns [{ number, headSha, dependabot, runs }] by PR number.
function findRedPullRequests(runs, nowMs, redHours = DEFAULT_PR_RED_HOURS) {
  const byPr = new Map();
  for (const r of runs || []) {
    if (r && r.event === "pull_request") for (const n of pullRequestNumbers(r)) pushTo(byPr, n, r);
  }
  const cutoff = nowMs - redHours * 3600 * 1000;
  const red = [];
  for (const [number, list] of byPr) {
    const newest = list.reduce(newerRun);
    const headSha = newest.head_sha;
    if (!headSha) continue;
    const latestByWorkflow = new Map();
    for (const r of list) {
      if (r.head_sha !== headSha) continue;
      const key = r.workflow_id != null ? `id:${r.workflow_id}` : workflowKey(r);
      const prev = latestByWorkflow.get(key);
      latestByWorkflow.set(key, prev ? newerRun(prev, r) : r);
    }
    const failing = [...latestByWorkflow.values()].filter((r) => {
      if (r.status !== "completed" || !BAD_CONCLUSIONS.includes(r.conclusion)) return false;
      const finished = Date.parse(r.updated_at || r.run_started_at || r.created_at || "");
      return Number.isFinite(finished) && finished <= cutoff;
    });
    if (failing.length === 0) continue;
    red.push({
      number,
      headSha,
      dependabot: String(newest.head_branch || "").startsWith("dependabot/"),
      runs: failing,
    });
  }
  return red.sort((a, b) => a.number - b.number);
}

// What the issues API says about one reported PR: "open" (report it),
// "closed", "draft" or "on-hold" (skip it), or "unknown" (the answer is not a
// PR at all, or carries no state: the lane could not tell).
function redPullRequestState(issue) {
  if (!issue || !issue.pull_request || typeof issue.state !== "string") return "unknown";
  if (issue.state !== "open") return "closed";
  if (issue.draft === true) return "draft";
  const names = (issue.labels || []).map((l) => (typeof l === "string" ? l : l && l.name));
  if (names.includes("on-hold")) return "on-hold";
  return "open";
}

function redPullRequestRuns(prs) {
  return (prs || []).flatMap((pr) => pr.runs);
}

// Keep, per PR, only the runs not in `reported`; drop a PR left with none.
function dropReportedRedPullRequests(prs, reported) {
  return (prs || [])
    .map((pr) => ({ ...pr, runs: pr.runs.filter((r) => !reported.has(String(r.id))) }))
    .filter((pr) => pr.runs.length > 0);
}

// One line per red PR: the PR, then each red workflow's run. Only the PR
// number, the workflow file name and API-built URLs reach the issue; the PR
// title and branch name are left out because anyone who can push a branch
// chooses them.
function renderRedPullRequests(prs, repo) {
  return (prs || [])
    .map((pr) => {
      const runs = pr.runs
        .map((r) => `[\`${workflowKey(r)}\` ${r.conclusion}](${r.html_url})`)
        .join(", ");
      const who = pr.dependabot ? " (Dependabot)" : "";
      return `- [#${pr.number}](https://github.com/${repo}/pull/${pr.number})${who}: ${runs}`;
    })
    .join("\n");
}

// ── LISTING TRUNCATION (#425) ────────────────────────────────────────────────
//
// Pages through `fetchPage(page)` (1-indexed, injected for tests), collecting
// `itemsKey` from each and stopping at a short page or `maxPages`. Also
// surfaces the listing's own `total_count` (the last numeric one seen),
// because a short or empty final page is NOT proof a listing is complete: the
// runs-list API caps a FILTERED query at 1,000 results (observed live:
// adamdaniel.ai's push lane reported total_count 1411, returned 1,000, and
// page 11 came back EMPTY). `capExhausted` is TRUE only when every one of the
// `maxPages` pages was full — the page cap, not the data, stopped it.
function pageThroughListing(fetchPage, itemsKey, maxPages = 10) {
  const items = [];
  let totalCount = null;
  let sawShortPage = false;
  for (let page = 1; page <= maxPages; page++) {
    const res = fetchPage(page) || {};
    const batch = res[itemsKey] || [];
    items.push(...batch);
    if (typeof res.total_count === "number") totalCount = res.total_count;
    if (batch.length < 100) {
      sawShortPage = true;
      break;
    }
  }
  return { items, totalCount, capExhausted: !sawShortPage };
}

// Pure: did a listing collect fewer items than the API's own total_count? A
// NUMERIC total_count always wins (an exact match is NOT truncated). Without
// one (the real API always sends it), the listing is truncated only when the
// page cap was ALSO exhausted — full pages all the way with nothing to check
// against is "could not tell" (#258), never "fewer failures".
function isListingTruncated(collectedCount, totalCount, capExhausted = false) {
  if (typeof totalCount === "number") return collectedCount < totalCount;
  return !!capExhausted;
}

// ── gh-backed plumbing ──────────────────────────────────────────────────────

function ghApi(endpoint, { method, fields } = {}) {
  const args = ["api", endpoint];
  if (method) args.push("-X", method);
  for (const f of fields || []) args.push("-f", f);
  return execFileSync("gh", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

// One page of the runs-for-an-event listing. `extraQuery` is an already-`&`-
// prefixed fragment (e.g. `&branch=main`). `until`, when given, bounds the
// window on both ends (`created=A..B`, inclusive) for the window split (#966);
// without it the query is the open-ended `>=since`.
function runsForEventEndpoint(repo, event, since, page, extraQuery = "", until = null) {
  const created = until ? `${since}..${until}` : ">=" + since;
  return (
    `repos/${repo}/actions/runs?event=${encodeURIComponent(event)}&created=` +
    `${encodeURIComponent(created)}${extraQuery}&per_page=100&page=${page}`
  );
}

// The runs-list API returns at most 1,000 results for a filtered query, so a
// busy repo (skills-evals: 2,500 default-branch workflow_run runs in 48h)
// read as TRUNCATED every day (#966). A listing short of its total_count has
// its created window split in half, recursing until each piece fits or is one
// second wide. `listRange(sinceIso, untilIso)` (injected for tests) returns
// { items, totalCount, capExhausted } for one inclusive window. The halves are
// [a, mid] and [mid+1s, b]; ids are deduplicated anyway. `truncated` is TRUE
// when any piece that could not be split further was still truncated.
const SPLIT_MAX_DEPTH = 12;
function listWindowSplitting(listRange, sinceMs, untilMs, depth = 0) {
  const { items, totalCount, capExhausted } = listRange(sinceIso(sinceMs, 0), sinceIso(untilMs, 0));
  const truncated = isListingTruncated(items.length, totalCount, capExhausted);
  if (!truncated || untilMs - sinceMs < 2000 || depth >= SPLIT_MAX_DEPTH) {
    return { items, totalCount, truncated };
  }
  const mid = sinceMs + Math.floor((untilMs - sinceMs) / 2000) * 1000;
  const left = listWindowSplitting(listRange, sinceMs, mid, depth + 1);
  const right = listWindowSplitting(listRange, mid + 1000, untilMs, depth + 1);
  const seen = new Set();
  const merged = [];
  for (const item of [...left.items, ...right.items]) {
    const key = item && item.id != null ? item.id : item;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(item);
  }
  return {
    items: merged,
    totalCount: (Number(left.totalCount) || 0) + (Number(right.totalCount) || 0),
    truncated: left.truncated || right.truncated,
  };
}

// All runs of `event` created since `since` (optionally narrowed by
// `extraQuery`), as { runs, totalCount, truncated } (#425; see
// pageThroughListing and isListingTruncated). Manual page loop (not
// --paginate) so each page is a clean JSON document. The first query is the
// open-ended `>=since` one; only when it is truncated is the window [since,
// now] split (#966). `opts.fetchPage(endpoint)` and `opts.nowMs` are
// injectable for tests.
function listRunsForEvent(repo, event, since, extraQuery = "", opts = {}) {
  const fetchPage = opts.fetchPage || ((endpoint) => JSON.parse(ghApi(endpoint)));
  const nowMs = opts.nowMs != null ? opts.nowMs : Date.now();
  const listRange = (a, b) =>
    pageThroughListing(
      (page) => fetchPage(runsForEventEndpoint(repo, event, a, page, extraQuery, b)),
      "workflow_runs",
    );
  const first = listRange(since, null);
  if (!isListingTruncated(first.items.length, first.totalCount, first.capExhausted)) {
    return { runs: first.items, totalCount: first.totalCount, truncated: false };
  }
  const split = listWindowSplitting(listRange, Date.parse(since), nowMs);
  return {
    runs: split.items,
    totalCount: Math.max(Number(first.totalCount) || 0, split.items.length),
    truncated: split.truncated,
  };
}

// The API's `actor` filter narrows the dispatch listing; isSchedulerDispatch
// is applied again to what comes back.
const SCHEDULER_ACTOR_QUERY = `&actor=${encodeURIComponent(SCHEDULER_BOT)}`;

// GitHub's cron runs plus the scheduler's dispatches (file header), as one
// listing: truncated when either part is.
function listScheduledRuns(repo, since, listFn = listRunsForEvent) {
  const cron = listFn(repo, "schedule", since);
  const dispatched = listFn(repo, "workflow_dispatch", since, SCHEDULER_ACTOR_QUERY);
  return {
    runs: [...cron.runs, ...dispatched.runs.filter(isSchedulerDispatch)],
    totalCount: (Number(cron.totalCount) || 0) + (Number(dispatched.totalCount) || 0),
    truncated: cron.truncated || dispatched.truncated,
  };
}

// Default branch only (#279): a push to a feature branch has a PR watching it.
function listPushRuns(repo, defaultBranch, since) {
  return listRunsForEvent(repo, "push", since, `&branch=${encodeURIComponent(defaultBranch)}`);
}

// Default-branch runs of every event in OTHER_DEFAULT_BRANCH_EVENTS created
// since `since`, one listing per event (a branch-only listing would also
// return every scheduled run and hit the 1,000-result cap on a busy repo).
// `truncated` is TRUE when ANY event's listing was truncated.
function listOtherDefaultBranchRuns(repo, defaultBranch, since, listFn = listRunsForEvent) {
  const runs = [];
  let truncated = false;
  let totalCount = 0;
  for (const event of OTHER_DEFAULT_BRANCH_EVENTS) {
    const listing = listFn(repo, event, since, `&branch=${encodeURIComponent(defaultBranch)}`);
    runs.push(...listing.runs);
    totalCount += Number(listing.totalCount) || 0;
    truncated = truncated || listing.truncated;
  }
  return { runs, totalCount, truncated };
}

// One page of a run's jobs. EXPLICITLY paginated: a bare /jobs returns 30, so
// a big matrix would have the starvation predicate judge a PARTIAL job set.
function runJobsEndpoint(repo, runId, page) {
  return `repos/${repo}/actions/runs/${runId}/jobs?per_page=100&page=${page}`;
}

// Every item of a paged listing (no total_count guard: see the callers).
function listAll(endpointFor, itemsKey) {
  return pageThroughListing((page) => JSON.parse(ghApi(endpointFor(page))), itemsKey).items;
}

// All jobs of one run (latest attempt), fetched only for ALREADY-alertable
// runs. No total_count guard (#425): GitHub caps a matrix at 256 jobs per run,
// far below the 1,000-result cap.
function listRunJobs(repo, runId) {
  return listAll((page) => runJobsEndpoint(repo, runId, page), "jobs");
}

// The plain-text logs of every job of one run; needs `actions: read`.
function listRunJobLogs(repo, runId) {
  return listRunJobs(repo, runId).map((job) => ghApi(`repos/${repo}/actions/jobs/${job.id}/logs`));
}

// Repo metadata (`private`, `default_branch`); needs only `contents: read`.
function getRepoMeta(repo) {
  return JSON.parse(ghApi(`repos/${repo}`));
}

// Every workflow with its `state` (`actions: read`). No total_count guard
// (#425): measured 2026-08-17, all three repos in this family carry 111
// workflows combined.
function listWorkflows(repo) {
  return listAll((page) => `repos/${repo}/actions/workflows?per_page=100&page=${page}`, "workflows");
}

// "Has this workflow ever fired on a cron?" — one run answers it.
function workflowScheduledRunsEndpoint(repo, workflowId) {
  return `repos/${repo}/actions/workflows/${workflowId}/runs?event=schedule&per_page=1`;
}

function workflowSchedulerRunsEndpoint(repo, workflowId, perPage) {
  return (
    `repos/${repo}/actions/workflows/${workflowId}/runs?event=workflow_dispatch` +
    `${SCHEDULER_ACTOR_QUERY}&per_page=${perPage}`
  );
}

function hasScheduledRuns(repo, workflowId) {
  const res = JSON.parse(ghApi(workflowScheduledRunsEndpoint(repo, workflowId)));
  if ((res.workflow_runs || []).length > 0) return true;
  const dispatched = JSON.parse(ghApi(workflowSchedulerRunsEndpoint(repo, workflowId, 1)));
  return (dispatched.workflow_runs || []).some(isSchedulerDispatch);
}

// One workflow's recent SCHEDULED history — the staleness lane's only call.
function workflowRunHistoryEndpoint(repo, workflowId, perPage = STALE_SCAN_RUNS) {
  return `repos/${repo}/actions/workflows/${workflowId}/runs?event=schedule&per_page=${perPage}`;
}

// The newest `limit` runs of two histories, newest first (each listing comes
// back newest first, but the merge must not rely on it).
function mergeRunHistories(a, b, limit = STALE_SCAN_RUNS) {
  return [...(a || []), ...(b || [])]
    .sort((x, y) => String(runTime(y) || "").localeCompare(String(runTime(x) || "")))
    .slice(0, limit);
}

function listWorkflowRunHistory(repo, workflowId) {
  const cron = JSON.parse(ghApi(workflowRunHistoryEndpoint(repo, workflowId))).workflow_runs || [];
  const dispatched = (
    JSON.parse(ghApi(workflowSchedulerRunsEndpoint(repo, workflowId, STALE_SCAN_RUNS))).workflow_runs || []
  ).filter(isSchedulerDispatch);
  return mergeRunHistories(cron, dispatched);
}

// Tracking issues matching `query` carrying the label and MARKER (the /issues
// listing includes PRs — filtered out).
function trackingIssues(repo, query) {
  const res = JSON.parse(ghApi(`repos/${repo}/issues?${query}`));
  return (Array.isArray(res) ? res : []).filter(
    (i) => !i.pull_request && typeof i.body === "string" && i.body.includes(MARKER),
  );
}

// The single open tracking issue.
function findTrackingIssue(repo, label) {
  return trackingIssues(repo, `state=open&labels=${encodeURIComponent(label)}&per_page=100`)[0] || null;
}

// Tracking issues CLOSED (by a clean window or a fix PR) since `since` — whose
// findings a NEW issue must not repeat. `since` filters on updated_at, which a
// close always bumps.
function findRecentlyClosedTrackingIssues(repo, label, since) {
  return trackingIssues(
    repo,
    `state=closed&labels=${encodeURIComponent(label)}&since=${encodeURIComponent(since)}&per_page=100`,
  );
}

// Whether to queue `issue` for the fleet worker: a work label is set and the
// issue carries none of WORK_STATE_LABELS (nor the work label itself).
function needsWorkLabel(issue, workLabel) {
  if (!workLabel) return false;
  const names = ((issue && issue.labels) || []).map((l) => (typeof l === "string" ? l : l && l.name));
  return !names.some((n) => n === workLabel || WORK_STATE_LABELS.includes(n));
}

function listIssueComments(repo, number) {
  return pageThroughListing(
    (page) => ({ items: JSON.parse(ghApi(`repos/${repo}/issues/${number}/comments?per_page=100&page=${page}`)) }),
    "items",
  ).items;
}

// Best-effort: POST the label so issue creation can attach it. 422 (already
// exists) is the normal case after day one — swallow every failure; the issue
// POST auto-creates missing labels anyway when the token has push access.
function ensureLabel(
  repo,
  label,
  description = "Automated CI health tracking (scheduled-run health audit)",
  color = "d93f0b",
) {
  try {
    ghApi(`repos/${repo}/labels`, {
      fields: [`name=${label}`, `color=${color}`, `description=${description}`],
    });
  } catch {
    /* already exists / races are fine */
  }
}

// ── main ────────────────────────────────────────────────────────────────────

function main() {
  // Explicit --repo wins; otherwise GITHUB_REPOSITORY (the caller's repo). The
  // reusable only SPARSE-checks-out this script, so there is no git repo to
  // infer from.
  const repo = arg("repo", "") || process.env.GITHUB_REPOSITORY || "";
  if (!repo) {
    console.error("audit-scheduled-runs: no repo — pass --repo owner/name or set GITHUB_REPOSITORY");
    return 2;
  }
  const windowHours = posIntArg("window-hours", 48);
  if (windowHours === null) return 2;
  const label = arg("label", "ci");
  // Empty = do not queue the issue for the fleet worker (the CLI default, so a
  // hand run never labels anything); the reusable passes `agent-ready`.
  const workLabel = arg("work-label", "");
  const dryRun = flag("dry-run");
  // Every lane is opt-out only: an opt-in-off default would leave exactly the
  // repos that need it uncovered. A deliberate opt-out is not an unknown
  // answer: it never sets a lane's ProbeFailed.
  const pushScanDisabled = flag("no-push-scan");
  const staleScanDisabled = flag("no-stale-scan");
  const otherScanDisabled = flag("no-other-scan");
  const prScanDisabled = flag("no-pr-scan");
  const prRedHours = posIntArg("pr-red-hours", DEFAULT_PR_RED_HOURS);
  if (prRedHours === null) return 2;
  const staleDays = posIntArg("stale-days", DEFAULT_STALE_DAYS);
  if (staleDays === null) return 2;
  const nowMs = Date.now();
  const since = sinceIso(nowMs, windowHours);
  const nowIso = sinceIso(nowMs, 0);
  // Dependabot security no-ops found in any lane, reported as one notice.
  const dependabotNoOps = [];
  const splitStarved = (runs, event) => {
    const split = partitionStarvedRuns(filterAlertRuns(runs, since, event), (r) => listRunJobs(repo, r.id));
    const dep = partitionDependabotNoOps(split.alertable, (r) => listRunJobLogs(repo, r.id));
    dependabotNoOps.push(...dep.suppressed);
    return { alertable: dep.alertable, suppressed: split.suppressed };
  };

  // Repo metadata feeds the push and other lanes' default branch and the
  // dead-workflow check. Its OWN inner try, inside the scan's try, so a
  // metadata hiccup skips only the lanes that depend on it and never loses the
  // schedule-run alert already computed. A missing/non-string default_branch
  // is "could not tell", never "no push runs to report".
  let meta = null;
  let metaProbeFailed = false;
  let defaultBranch = null;

  let failures, starved, issue;
  let pushFailures = [];
  let pushStarved = [];
  let otherFailures = [];
  let otherStarved = [];
  let scheduledRuns = [];
  let stale = [];
  let staleProbeFailed = false;
  // #425: TRUE when a lane's collected runs fell short of the API's own
  // total_count — the same "could not tell" contract as every ProbeFailed flag.
  let scheduleListingTruncated = false;
  let pushListingTruncated = false;
  let otherListingTruncated = false;
  try {
    // The staleness lane derives its candidates from this SAME list.
    const scheduleListing = listScheduledRuns(repo, since);
    scheduledRuns = scheduleListing.runs;
    scheduleListingTruncated = scheduleListing.truncated;
    if (scheduleListingTruncated) {
      console.error(
        `::error title=Scheduled-run health::${repo} schedule-run listing is TRUNCATED — ` +
          `collected ${scheduledRuns.length} of total_count ${scheduleListing.totalCount} run(s) ` +
          "in the window. Treating the result as UNKNOWN, not as healthy.",
      );
    }
    ({ alertable: failures, suppressed: starved } = splitStarved(scheduledRuns, SCHEDULED_EVENTS));

    try {
      meta = getRepoMeta(repo);
    } catch (e) {
      metaProbeFailed = true;
      console.error(`audit-scheduled-runs: could not read repo metadata for ${repo}: ${e.message}`);
    }
    if (meta && typeof meta.default_branch === "string" && meta.default_branch) {
      defaultBranch = meta.default_branch;
    }
    if (!pushScanDisabled && defaultBranch) {
      const pushListing = listPushRuns(repo, defaultBranch, since);
      pushListingTruncated = pushListing.truncated;
      if (pushListingTruncated) {
        console.error(
          `::error title=Scheduled-run health::${repo} push-run listing (event=push on ` +
            `\`${defaultBranch}\`) is TRUNCATED — collected ${pushListing.runs.length} of ` +
            `total_count ${pushListing.totalCount} run(s) in the window. Treating the result as ` +
            "UNKNOWN, not as healthy.",
        );
      }
      ({ alertable: pushFailures, suppressed: pushStarved } = splitStarved(pushListing.runs, "push"));
    }
    if (!otherScanDisabled && defaultBranch) {
      const otherListing = listOtherDefaultBranchRuns(repo, defaultBranch, since);
      otherListingTruncated = otherListing.truncated;
      if (otherListingTruncated) {
        console.error(
          `::error title=Scheduled-run health::${repo} other-event run listing on ` +
            `\`${defaultBranch}\` is TRUNCATED. Treating the result as UNKNOWN, not as healthy.`,
        );
      }
      // The scheduler's dispatches are the scheduled lane's (file header).
      ({ alertable: otherFailures, suppressed: otherStarved } = splitStarved(
        otherListing.runs.filter((r) => !isSchedulerDispatch(r)),
        OTHER_DEFAULT_BRANCH_EVENTS,
      ));
    }

    issue = findTrackingIssue(repo, label);
  } catch (e) {
    console.error(`audit-scheduled-runs: failed to scan ${repo}: ${e.message}`);
    return 1;
  }
  // UNKNOWN, not "zero failures" — a probe that never ran must not read as a
  // clean lane (#258); a deliberate opt-out is the one exception.
  const pushProbeFailed = !pushScanDisabled && (metaProbeFailed || !defaultBranch);
  const otherProbeFailed = !otherScanDisabled && (metaProbeFailed || !defaultBranch);

  // Pull requests nobody is working on (the PR lane, file header). Its own
  // try: a failure is "could not tell" for this lane only.
  let redPrs = [];
  let prProbeFailed = false;
  let prListingTruncated = false;
  if (!prScanDisabled) {
    try {
      // windowHours + prRedHours: a run must be prRedHours old to count, and
      // the full window past that keeps the other lanes' lag margin.
      const prListing = listRunsForEvent(repo, "pull_request", sinceIso(nowMs, windowHours + prRedHours));
      prListingTruncated = prListing.truncated;
      if (prListingTruncated) {
        console.error(
          `::error title=Scheduled-run health::${repo} pull_request run listing is TRUNCATED. ` +
            "Treating the result as UNKNOWN, not as healthy.",
        );
      }
      const skipped = [];
      for (const pr of findRedPullRequests(prListing.runs, nowMs, prRedHours)) {
        const split = partitionStarvedRuns(pr.runs, (r) => listRunJobs(repo, r.id));
        if (split.alertable.length === 0) continue;
        const state = redPullRequestState(JSON.parse(ghApi(`repos/${repo}/issues/${pr.number}`)));
        if (state === "unknown") throw new Error(`could not read the state of PR #${pr.number}`);
        if (state === "open") redPrs.push({ ...pr, runs: split.alertable });
        else skipped.push(`#${pr.number} (${state})`);
      }
      if (skipped.length > 0) {
        console.log(
          `::notice title=Scheduled-run health::Not reporting red pull request(s) that are ` +
            `closed, draft or on hold: ${skipped.join(", ")}.`,
        );
      }
    } catch (e) {
      redPrs = [];
      prProbeFailed = true;
      console.error(
        `::error title=Scheduled-run health::Could not check ${repo} for pull requests left red: ` +
          `${e.message}. Treating the result as UNKNOWN, not as healthy.`,
      );
    }
  }

  // Dead cron-bearing workflows, from the SAME metadata read. An unknown
  // answer sets deadProbeFailed: no auto-close, red run.
  let dead = [];
  let deadProbeFailed = false;
  const deadUnknown = (why) => {
    deadProbeFailed = true;
    console.error(
      `::error title=Scheduled-run health::Could not check ${repo} for disabled scheduled ` +
        `workflows: ${why}. Treating the result as UNKNOWN, not as healthy.`,
    );
  };
  if (metaProbeFailed) {
    deadUnknown("repo metadata probe failed");
  } else if (isPrivateRepo(meta)) {
    console.log(
      "::notice title=Scheduled-run health::Private repo — GitHub's 60-day cron " +
        "auto-disable applies to public repos only; skipping the dead-workflow check.",
    );
  } else if (isPublicRepo(meta)) {
    try {
      dead = filterDeadScheduledWorkflows(listWorkflows(repo), (wf) => hasScheduledRuns(repo, wf.id));
    } catch (e) {
      deadUnknown(e.message);
    }
  } else {
    deadUnknown("repo metadata carried no boolean `private` field");
  }

  // Scheduled workflows that keep firing but no longer succeed (the STALENESS
  // LANE note at the top); candidates are exactly the workflows in the window.
  if (!staleScanDisabled) {
    ({ stale, probeFailed: staleProbeFailed } = findStaleWorkflows(
      scheduledRuns,
      (wf) => listWorkflowRunHistory(repo, wf.workflow_id),
      nowMs,
      staleDays,
    ));
    if (staleProbeFailed) {
      console.error(
        `::error title=Scheduled-run health::Could not judge every scheduled workflow on ${repo} ` +
          "for a recent success. Treating the result as UNKNOWN, not as healthy.",
      );
    }
  }

  if (stale.length > 0) {
    console.log(
      `::notice title=Scheduled-run health::${stale.length} scheduled workflow(s) without a ` +
        `recent success: ${stale.map((w) => `${workflowKey(w)} (${w.reason})`).join(", ")}.`,
    );
  }

  // Every check that did not complete. An UNKNOWN answer must not read as
  // success: the audit could not do its job ("red means needs a human"),
  // applied to the success paths only — a real error returns its own code.
  const unknownParts = [
    [deadProbeFailed, "the dead-workflow check"],
    [pushProbeFailed, "the push-run check"],
    [staleProbeFailed, "the no-recent-success check"],
    [scheduleListingTruncated, "the schedule-run listing (truncated)"],
    [pushListingTruncated, "the push-run listing (truncated)"],
    [otherProbeFailed, "the other default-branch run check"],
    [otherListingTruncated, "the other default-branch run listing (truncated)"],
    [prProbeFailed, "the red pull request check"],
    [prListingTruncated, "the pull_request run listing (truncated)"],
  ]
    .filter(([failed]) => failed)
    .map(([, what]) => what);
  const done = (code) => (code === 0 && unknownParts.length > 0 ? 1 : code);

  // Suppressed runs are not alerted on, but a systemic runner outage must not
  // become invisible — say how many, and which workflows they belong to.
  for (const [list, noun] of [
    [starved, "scheduled run(s)"],
    [pushStarved, "push run(s)"],
    [otherStarved, "default-branch run(s)"],
  ]) {
    if (list.length === 0) continue;
    const workflows = [...new Set(list.map(workflowKey))].join(", ");
    console.log(
      `::notice title=Scheduled-run health::Suppressed ${list.length} ${noun} that never got a runner (cancelled before assignment): ${workflows}.`,
    );
  }

  if (dependabotNoOps.length > 0) {
    console.log(
      `::notice title=Scheduled-run health::Suppressed ${dependabotNoOps.length} Dependabot ` +
        "security-update run(s) that only reported a fix Dependabot cannot make, does not need, " +
        "or already opened; the vulnerability stays on the Dependabot alerts tab: " +
        `${dependabotNoOps.map((r) => r.id).join(", ")}.`,
    );
  }

  if (dead.length > 0) {
    console.log(
      `::notice title=Scheduled-run health::${dead.length} scheduled workflow(s) can no longer ` +
        `fire: ${dead.map((w) => `${workflowKey(w)} (${w.state})`).join(", ")}.`,
    );
  }

  // Defensive early warning only — NOT a display cap. Measured volume is ~96
  // push runs/48h on the busiest repo; this flags if that is ever wrong by an
  // order of magnitude.
  if (pushFailures.length > 100) {
    console.log(
      `::notice title=Scheduled-run health::${pushFailures.length} failing push run(s) in one ` +
        `scan on ${repo} — high enough that a display cap may become necessary.`,
    );
  }

  const summary =
    `${failures.length} failing scheduled run(s) + ${pushFailures.length} failing push run(s) ` +
    `+ ${otherFailures.length} failing other default-branch run(s) ` +
    `in the last ${windowHours}h on ${repo}` +
    (dead.length > 0 ? ` + ${dead.length} disabled scheduled workflow(s)` : "") +
    (stale.length > 0 ? ` + ${stale.length} workflow(s) with no recent success` : "") +
    (redPrs.length > 0 ? ` + ${redPrs.length} pull request(s) red for ${prRedHours}h+` : "");
  const allEmpty = (...lists) => lists.every((l) => l.length === 0);
  const findings = (runs, d, pushRuns, s, otherRuns, prs) => ({
    repo,
    windowHours,
    runs,
    dead: d,
    pushRuns,
    defaultBranch,
    stale: s,
    otherRuns,
    redPrs: prs,
    redHours: prRedHours,
    nowIso,
  });
  const sections = (f) =>
    renderSections(f.runs, f.dead, f.pushRuns, defaultBranch, f.stale, f.otherRuns, f.redPrs, repo, prRedHours)
      .join("\n");

  if (allEmpty(failures, dead, pushFailures, otherFailures, stale, redPrs)) {
    // NEVER close on an unknown answer — that is the #258 bug exactly.
    if (issue && unknownParts.length > 0) {
      console.log(
        `::notice title=Scheduled-run health::Leaving tracking issue #${issue.number} OPEN — ` +
          `no failing runs, but ${unknownParts.join(" and ")} did not complete, so a clean ` +
          "window is unproven.",
      );
      return done(0);
    }
    if (issue) {
      console.log(
        `::notice title=Scheduled-run health::Clean window — closing tracking issue #${issue.number}.`,
      );
      if (!dryRun) {
        try {
          ghApi(`repos/${repo}/issues/${issue.number}/comments`, {
            fields: [`body=${buildCloseComment({ windowHours, nowIso })}`],
          });
          ghApi(`repos/${repo}/issues/${issue.number}`, {
            method: "PATCH",
            fields: ["state=closed", "state_reason=completed"],
          });
        } catch (e) {
          console.error(`audit-scheduled-runs: failed to close issue #${issue.number}: ${e.message}`);
          return 1;
        }
      }
    }
    console.log(`OK — ${summary}. All scheduled and default-branch workflows healthy.`);
    return done(0);
  }

  // The findings not already reported in `texts` (run ids, dead-workflow and
  // stale-workflow keys, each through its own hidden channel).
  const freshFindings = (texts) => {
    const runIds = extractReportedRunIds(texts);
    const deadKeys = extractReportedDeadWorkflows(texts);
    const staleKeys = extractReportedStaleWorkflows(texts);
    const freshRuns = (list) => list.filter((r) => !runIds.has(String(r.id)));
    return findings(
      freshRuns(failures),
      dead.filter((w) => !deadKeys.has(workflowKey(w))),
      freshRuns(pushFailures),
      stale.filter((w) => !staleKeys.has(workflowKey(w))),
      freshRuns(otherFailures),
      dropReportedRedPullRequests(redPrs, runIds),
    );
  };
  const isEmpty = (f) => allEmpty(f.runs, f.dead, f.pushRuns, f.otherRuns, f.stale, f.redPrs);

  // Findings: the ISSUE is the alert; this run stays green once it is filed.
  if (!issue) {
    // Drop what a tracking issue closed inside the window already reported
    // (see the file header): a fix PR closes the issue while the runs it
    // fixed are still in the window.
    let f;
    try {
      const texts = [];
      for (const closed of findRecentlyClosedTrackingIssues(repo, label, since)) {
        texts.push(closed.body, ...listIssueComments(repo, closed.number).map((c) => c.body));
      }
      f = freshFindings(texts);
    } catch (e) {
      console.error(`audit-scheduled-runs: failed to read recently closed tracking issues: ${e.message}`);
      return 1;
    }
    if (isEmpty(f)) {
      console.log(
        `OK — ${summary}; all already reported on a tracking issue closed in the last ` +
          `${windowHours}h. Nothing new.`,
      );
      return done(0);
    }
    console.log(`::notice title=Scheduled-run health::${summary} — opening the tracking issue.`);
    if (!dryRun) {
      ensureLabel(repo, label);
      if (workLabel) ensureLabel(repo, workLabel, "Ready for the fleet worker to pick up", "0e8a16");
      try {
        const created = JSON.parse(
          ghApi(`repos/${repo}/issues`, {
            fields: [
              `title=${ISSUE_TITLE}`,
              `body=${buildIssueBody(f)}`,
              `labels[]=${label}`,
              ...(workLabel ? [`labels[]=${workLabel}`] : []),
            ],
          }),
        );
        console.log(`Opened tracking issue #${created.number}: ${created.html_url}`);
      } catch (e) {
        console.error(`audit-scheduled-runs: failed to open the tracking issue: ${e.message}`);
        return 1;
      }
    } else {
      console.log(
        `(dry-run) would open "${ISSUE_TITLE}" [${label}${workLabel ? `, ${workLabel}` : ""}] with:\n` +
          sections(f),
      );
    }
    console.log(`ALERT FILED — ${summary}.`);
    return done(0);
  }

  // Every lane dedupes against the issue: runs through the shared run-id
  // channel (a red PR's new failing push is a new run, reported then), and a
  // dead or stale workflow ONCE per tracking issue — re-commenting it daily
  // would make the alert the noise it exists to cut through.
  let f;
  try {
    f = freshFindings([issue.body, ...listIssueComments(repo, issue.number).map((c) => c.body)]);
  } catch (e) {
    console.error(`audit-scheduled-runs: failed to read issue #${issue.number}: ${e.message}`);
    return 1;
  }
  if (isEmpty(f)) {
    console.log(
      `OK — ${summary}; all already reported on tracking issue #${issue.number}. Nothing new.`,
    );
    return done(0);
  }
  const newCount = [f.runs, f.dead, f.pushRuns, f.otherRuns, f.stale, f.redPrs].reduce(
    (n, l) => n + l.length,
    0,
  );
  console.log(
    `::notice title=Scheduled-run health::${summary} — ${newCount} new; ` +
      `commenting on issue #${issue.number}.`,
  );
  if (!dryRun) {
    try {
      ghApi(`repos/${repo}/issues/${issue.number}/comments`, { fields: [`body=${buildComment(f)}`] });
      // Queue it for the fleet worker unless it is already queued, being
      // worked, blocked or held (see the file header).
      if (needsWorkLabel(issue, workLabel)) {
        ensureLabel(repo, workLabel, "Ready for the fleet worker to pick up", "0e8a16");
        ghApi(`repos/${repo}/issues/${issue.number}/labels`, { fields: [`labels[]=${workLabel}`] });
      }
    } catch (e) {
      console.error(`audit-scheduled-runs: failed to comment on issue #${issue.number}: ${e.message}`);
      return 1;
    }
  } else {
    console.log(`(dry-run) would comment:\n${sections(f)}`);
  }
  console.log(`ALERT UPDATED — ${summary} (${newCount} newly reported).`);
  return done(0);
}

if (require.main === module) {
  process.exit(main());
}

module.exports = {
  MARKER,
  DEPENDABOT_NOOP_ERROR_TYPES,
  dependabotErrorTypes,
  isDependabotSecurityNoOp,
  partitionDependabotNoOps,
  ISSUE_TITLE,
  BAD_CONCLUSIONS,
  OTHER_DEFAULT_BRANCH_EVENTS,
  WORK_STATE_LABELS,
  MAX_LINKS_PER_WORKFLOW,
  DEAD_WORKFLOW_STATES,
  SELF_EVIDENCING_CRON_STATES,
  STALE_SCAN_RUNS,
  STALE_MIN_RUNS,
  DEFAULT_STALE_DAYS,
  DEFAULT_PR_RED_HOURS,
  pullRequestNumbers,
  findRedPullRequests,
  redPullRequestState,
  dropReportedRedPullRequests,
  renderRedPullRequests,
  staleCandidates,
  lastSuccessAt,
  staleVerdict,
  assertHistoryCoversWindow,
  findStaleWorkflows,
  workflowRunHistoryEndpoint,
  hiddenStaleWorkflowsBlock,
  extractReportedStaleWorkflows,
  renderStaleWorkflows,
  sinceIso,
  isAlertRun,
  filterAlertRuns,
  isPublicRepo,
  isPrivateRepo,
  isDeadWorkflow,
  stateImpliesCron,
  filterDeadScheduledWorkflows,
  workflowScheduledRunsEndpoint,
  runsForEventEndpoint,
  listRunsForEvent,
  listWindowSplitting,
  listScheduledRuns,
  SCHEDULER_BOT,
  isSchedulerDispatch,
  workflowSchedulerRunsEndpoint,
  mergeRunHistories,
  listPushRuns,
  listOtherDefaultBranchRuns,
  findRecentlyClosedTrackingIssues,
  needsWorkLabel,
  renderToCheck,
  pageThroughListing,
  isListingTruncated,
  hiddenDeadWorkflowsBlock,
  extractReportedDeadWorkflows,
  renderDeadWorkflows,
  renderSections,
  isRunnerStarvedJob,
  isRunnerStarvationRun,
  partitionStarvedRuns,
  runJobsEndpoint,
  workflowKey,
  groupByWorkflow,
  extractReportedRunIds,
  hiddenRunIdsBlock,
  renderFindings,
  buildIssueBody,
  buildComment,
  buildCloseComment,
};

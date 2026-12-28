// @lane: local — decision logic is pure; the CLI at the bottom reads the API and git
/*
 * Skip a SCHEDULED real-prod loop run when the same loop already passed on
 * this site in the last 20 hours, against the same code.
 *
 * Why: a scheduled run that follows a green run of the same code publishes to
 * production again to learn nothing new (Dec 18 2026 decision; about 84 of
 * 426 prod deploys over Dec 10-17 were such repeats). The scheduled run still
 * catches outside drift (GitHub, Decap's CDN, AWS) because a skip needs a
 * green run inside the window, so a skipped weekly run was tested less than a
 * day earlier.
 *
 * The window is 20 hours, not 24, so a scheduled run never skips on the
 * strength of the previous day's scheduled run. The loops ran daily until
 * Dec 28 2026 (weekly since); at 24 hours each daily run
 * found yesterday's pass inside the window and skipped, and the next day had
 * no recent pass (a skip is no evidence) and ran: the loop ran every other
 * day. Only an extra run (a bump, a merge, a manual dispatch) in the 20 hours
 * before a scheduled one can stand in for it.
 *
 * Only a scheduled run can skip. Since Dec 16 the aws-estate scheduler starts
 * scheduled runs as `workflow_dispatch` by asd-fleet-workflow-scheduler[bot]
 * (the site's .github/scheduler.yml), so that actor counts as scheduled; a
 * person's or agent's dispatch always runs.
 *
 * A run counts as green only when its HEAVY job (the one that publishes)
 * concluded `success`. A run whose heavy job was skipped (the recursion gate,
 * or this very skip) is not evidence, so skips never chain. A red, cancelled
 * or still-running run never counts.
 *
 * "Same code": the site diff from the green run's commit to this run's commit
 * holds only (a) any loop's own canary churn or (b) CMS-managed content, as
 * content-route.js routes it. A workflow, a pin, a layout, a script or
 * anything unreadable means different code, and the loop runs. The platform
 * version is pinned in the site's workflow files and platform.lock, so a bump
 * between the two runs is always "different code".
 */
"use strict";

const { SELF_CHURN, isSelfChurn } = require("./cms-recursion-churn");
const { routeChange } = require("./content-route");

const SCHEDULER_ACTOR = "asd-fleet-workflow-scheduler[bot]";
const WINDOW_HOURS = 20;

// Is this run a scheduled one (eligible to skip)?
function isScheduledRun(eventName, triggeringActor) {
  if (eventName === "schedule") return true;
  return eventName === "workflow_dispatch" && triggeringActor === SCHEDULER_ACTOR;
}

// Runs (GitHub API `workflow_runs` items) to look at, newest first: completed
// (any conclusion), on main, a different run, created inside the window.
// `now` is a Date; times are ISO strings.
function candidateRuns(runs, { currentRunId, now, windowHours = WINDOW_HOURS }) {
  if (!Array.isArray(runs)) return [];
  const floor = now.getTime() - windowHours * 3600 * 1000;
  return runs
    .filter(
      (r) =>
        r &&
        String(r.id) !== String(currentRunId) &&
        r.status === "completed" &&
        r.head_branch === "main" &&
        typeof r.head_sha === "string" &&
        /^[0-9a-f]{40}$/.test(r.head_sha) &&
        Date.parse(r.created_at) >= floor,
    )
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
}

// What one completed run says about the loop: "passed" (its heavy job ran and
// every copy of it concluded success), "red" (the heavy job failed, timed out
// or was cancelled mid-run, or the run failed without a passing heavy job),
// or "none" (the heavy job was skipped or absent: the recursion gate or this
// skip). A heavy job cancelled while still queued in the shared lane counts
// as red: it cannot be told from one cancelled mid-run, and red only costs a run.
// Job names under a reusable are "<caller job> / <reusable job>"; the heavy
// job is matched on its last segment.
const QUIET_RUN = new Set(["success", "cancelled", "skipped", "neutral"]);
function runVerdict(run, jobs, heavyJob) {
  const matches = (Array.isArray(jobs) ? jobs : []).filter((j) => {
    const name = String((j && j.name) || "");
    return name === heavyJob || name.endsWith(` / ${heavyJob}`);
  });
  const ran = matches.filter((j) => j.conclusion !== "skipped");
  if (ran.length > 0 && ran.length === matches.length && ran.every((j) => j.status === "completed" && j.conclusion === "success")) {
    return "passed";
  }
  if (ran.length > 0) return "red";
  return QUIET_RUN.has(run && run.conclusion) ? "none" : "red";
}

// Is every changed path between the two commits a loop's churn or CMS content?
// `records` are content-route.js raw-diff records. An empty diff is the same
// code. `seamYamlText` is admin/collections.site.yml at the CURRENT commit.
function sameCode(records, { seamYamlText = null, configYamlText = null, YAML = null } = {}) {
  if (!Array.isArray(records)) return { same: false, reason: "the diff could not be read" };
  const loops = Object.keys(SELF_CHURN);
  const rest = records.filter((r) => !(r && typeof r.path === "string" && loops.some((l) => isSelfChurn(l, r.path))));
  if (rest.length === 0) return { same: true, reason: "only loop canary churn changed" };
  const routed = routeChange(rest, { fromCms: true, seamYamlText, configYamlText, YAML });
  if (routed.route === "content") return { same: true, reason: "only loop churn and CMS content changed" };
  return { same: false, reason: routed.reason };
}

module.exports = {
  SCHEDULER_ACTOR,
  WINDOW_HOURS,
  isScheduledRun,
  candidateRuns,
  runVerdict,
  sameCode,
};

// CLI, run by .github/actions/cms-recursion-gate on a non-push event:
//   node loop-recent-green.js
// Env: GH_TOKEN, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_SHA, RG_EVENT,
// RG_ACTOR, RG_HEAVY_JOB, RG_WORKFLOW_REF (github.workflow_ref, the CALLER's
// workflow). Prints `skip` or `run` on stdout and one reason line on stderr.
// Exits 0 always; every error prints `run` (fail open: a wrong run costs one
// loop, a wrong skip hides a break).
async function main() {
  const env = process.env;
  const say = (verdict, reason) => {
    process.stderr.write(`${verdict}: ${reason}\n`);
    process.stdout.write(verdict);
  };
  if (!isScheduledRun(env.RG_EVENT, env.RG_ACTOR)) return say("run", "not a scheduled run");
  if (!env.RG_HEAVY_JOB) return say("run", "no heavy job named");
  const repo = env.GITHUB_REPOSITORY || "";
  const m = /^[^/]+\/[^/]+\/(\.github\/workflows\/[^@]+)@/.exec(env.RG_WORKFLOW_REF || "");
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !m) return say("run", "workflow or repository could not be read");
  const workflowFile = m[1].split("/").pop();
  const current = env.GITHUB_SHA || "";
  if (!/^[0-9a-f]{40}$/.test(current)) return say("run", "current commit could not be read");

  const { execFile } = require("node:child_process");
  const { promisify } = require("node:util");
  // gh, not fetch: it honors the runner's proxy and GH_TOKEN the same way the
  // other platform scripts do. A failure throws without its stderr (no body).
  const api = async (p) => {
    try {
      const { stdout } = await promisify(execFile)("gh", ["api", "--method", "GET", p], {
        encoding: "utf8",
        maxBuffer: 20 << 20,
        timeout: 60_000,
      });
      return JSON.parse(stdout);
    } catch {
      throw new Error("GitHub read failed");
    }
  };
  const now = new Date();
  const since = new Date(now.getTime() - WINDOW_HOURS * 3600 * 1000).toISOString();
  const runs = await api(
    `repos/${repo}/actions/workflows/${encodeURIComponent(workflowFile)}/runs?branch=main&per_page=50&created=${encodeURIComponent(">=" + since)}`,
  );
  const candidates = candidateRuns(runs.workflow_runs, { currentRunId: env.GITHUB_RUN_ID, now });
  if (candidates.length === 0) return say("run", `no finished ${workflowFile} run on main in the last ${WINDOW_HOURS}h`);

  const { spawnSync } = require("node:child_process");
  const git = (args) => spawnSync("git", args, { encoding: "utf8", maxBuffer: 16 << 20 });
  const { parseNulRaw } = require("./content-route");
  const { loadTrustedYaml } = require("./trusted-yaml");
  const show = (p) => {
    const r = git(["show", `${current}:${p}`]);
    return r.status === 0 ? r.stdout : null;
  };

  // Newest first. Runs whose heavy job never ran are passed over; the first
  // run whose heavy job ran decides. A red run newer than a green one means
  // run: the red is the latest word on this loop.
  for (const run of candidates.slice(0, 10)) {
    const jobs = await api(`repos/${repo}/actions/runs/${run.id}/jobs?per_page=100`);
    const state = runVerdict(run, jobs.jobs, env.RG_HEAVY_JOB);
    if (state === "none") continue;
    if (state === "red") return say("run", `the newest run that tested this loop, ${run.id}, did not pass`);
    if (git(["cat-file", "-e", `${run.head_sha}^{commit}`]).status !== 0) {
      git(["fetch", "--no-tags", "--depth=1", "origin", run.head_sha]);
    }
    const diff = git(["diff", "--raw", "-z", "--no-renames", "--no-abbrev", run.head_sha, current]);
    if (diff.status !== 0) return say("run", `could not diff against green run ${run.id}`);
    const verdict = sameCode(parseNulRaw(diff.stdout), {
      seamYamlText: show("admin/collections.site.yml"),
      configYamlText: show("_config.yml"),
      YAML: loadTrustedYaml(),
    });
    if (verdict.same) {
      return say("skip", `run ${run.id} (${run.created_at}) passed ${env.RG_HEAVY_JOB} on ${run.head_sha.slice(0, 12)}; ${verdict.reason}`);
    }
    return say("run", `newest green run ${run.id} tested different code: ${verdict.reason}`);
  }
  return say("run", `no run in the last ${WINDOW_HOURS}h passed ${env.RG_HEAVY_JOB}`);
}

if (require.main === module) {
  main().catch((err) => {
    process.stderr.write(`run: recent-green check failed (${(err && err.name) || "error"}: ${(err && err.message) === "GitHub read failed" ? err.message : "details withheld"})\n`);
    process.stdout.write("run");
  });
}

#!/usr/bin/env node
"use strict";
// site-bump-when-quiet.yml: dispatch each consumer's platform-bump once the
// platform pipe is quiet, so several releases cut close together reach the
// sites as ONE bump and one round of real-prod loops (Dec 18 2026 decision).
//
// Each release still tags and validates on its own candidate drafts; only the
// site bump waits. "Quiet" means, for QUIET_MS in a row:
//   * no release.yml run here is unfinished (a bump merging while a release
//     validates fails that release: docs/OPERATIONS.md, "One release at a
//     time"), and
//   * no open, non-draft pull request here has a check still running on its
//     head (a PR that may be about to merge). Armed auto-merge alone does not
//     count: an agents-md-sync PR sat armed and unmerged for up to 12.5 days
//     (PRs 1131, 1095, 1263, 1349), which would have held every bump at the cap.
// After CAP_MS the pull-request condition is dropped (a PR armed but stuck
// must not hold the sites back forever); an unfinished release always holds
// the bump, because bumping under it fails that release. BUMP_NOW skips the
// wait for pull requests and the quiet streak (a fix that cannot wait).
//
// It stops without dispatching when every site is already on the latest
// release or already has an open bump PR for it (an earlier waiter or a
// bump-now got there first). platform-bump resolves releases/latest itself,
// so one dispatch carries every release cut so far.
//
// Reads run on GH_TOKEN (this repo's token; both consumers are public). The
// dispatch runs on each consumer's own BUMP_DISPATCH token, fail-open as the
// old release.yml fan-out was: a missing token or a failed dispatch is a
// warning naming the command to run by hand.
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

const SITES = [
  { repo: "Adam-S-Daniel/adamdaniel.ai", tokenEnv: "TOKEN_ADAMDANIEL_AI" },
  { repo: "jodidaniel/jodidaniel.com", tokenEnv: "TOKEN_JODIDANIEL_COM" },
];
const UNFINISHED = new Set(["queued", "in_progress", "waiting", "requested", "pending"]);
const TAG = /^v[0-9]+\.[0-9]+\.[0-9]+$/;

// Is any release.yml run unfinished? `runs` is the API's workflow_runs.
function releaseInFlight(runs, currentRunId = null) {
  return (Array.isArray(runs) ? runs : []).some(
    (r) => r && UNFINISHED.has(r.status) && String(r.id) !== String(currentRunId),
  );
}

// Is this open pull request about to merge? `checkRuns` are its head's check
// runs. A draft never is; otherwise only while a check is still running, since
// an armed PR whose checks have all finished is stuck, not merging.
function prAboutToMerge(pr, checkRuns) {
  if (!pr || pr.draft) return false;
  return (Array.isArray(checkRuns) ? checkRuns : []).some((c) => c && c.status !== "completed");
}

// platform_ref from a platform.lock's text, or null.
function lockRef(text) {
  const m = /^platform_ref:[ \t]*([^\s#]+)/m.exec(String(text || ""));
  return m ? m[1] : null;
}

// Does this site still need a bump to `latest`? Not when it is already pinned
// to it or a bump PR for it is open.
function siteNeedsBump({ ref, openBumpPr }, latest) {
  return ref !== latest && !openBumpPr;
}

// One poll's decision. `state` carries quietSince (ms or null) between polls.
// Returns { action: "wait" | "dispatch", reason, quietSince }.
function decide({ releaseBusy, busyPrs, now, startedAt, quietSince, bumpNow, quietMs, capMs }) {
  if (releaseBusy) return { action: "wait", reason: "a release.yml run is unfinished", quietSince: null };
  if (bumpNow) return { action: "dispatch", reason: "bump-now requested", quietSince };
  const capped = now - startedAt >= capMs;
  if (busyPrs.length > 0 && !capped) {
    return { action: "wait", reason: `pull request(s) about to merge: #${busyPrs.join(", #")}`, quietSince: null };
  }
  if (capped) return { action: "dispatch", reason: `reached the ${Math.round(capMs / 60000)}-minute cap`, quietSince };
  const since = quietSince ?? now;
  if (now - since >= quietMs) return { action: "dispatch", reason: `quiet for ${Math.round(quietMs / 60000)} minutes`, quietSince: since };
  return { action: "wait", reason: "quiet, waiting out the settle window", quietSince: since };
}

module.exports = { SITES, releaseInFlight, prAboutToMerge, lockRef, siteNeedsBump, decide };

const exec = promisify(execFile);
async function gh(args, token) {
  const { stdout } = await exec("gh", args, {
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
    timeout: 60_000,
    env: { ...process.env, GH_TOKEN: token || process.env.GH_TOKEN },
  });
  return stdout;
}
const get = async (endpoint) => JSON.parse(await gh(["api", "--method", "GET", endpoint]));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function latestRelease(repo) {
  const tag = (await get(`repos/${repo}/releases/latest`)).tag_name;
  if (!TAG.test(String(tag))) throw new Error("latest release tag unreadable");
  return tag;
}

async function siteState(repo, latest) {
  let ref = null;
  try {
    const lock = await get(`repos/${repo}/contents/platform.lock?ref=main`);
    ref = lockRef(Buffer.from(String(lock.content || ""), "base64").toString("utf8"));
  } catch {
    ref = null; // unreadable: treat as behind, so it is bumped
  }
  const owner = repo.split("/")[0];
  const prs = await get(`repos/${repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:platform/bump-${latest}`)}`);
  return { ref, openBumpPr: Array.isArray(prs) && prs.length > 0 };
}

async function busyPullRequests(repo) {
  const prs = await get(`repos/${repo}/pulls?state=open&per_page=100`);
  const busy = [];
  for (const pr of prs) {
    if (pr.draft) continue;
    const checks = (await get(`repos/${repo}/commits/${pr.head.sha}/check-runs?per_page=100`)).check_runs;
    if (prAboutToMerge(pr, checks)) busy.push(pr.number);
  }
  return busy;
}

const MAX_FAILED_POLLS = 5;

// One poll's reads: the latest release, the sites that still need it, and
// whether the pipe is busy.
async function poll(repo, bumpNow) {
  const latest = await latestRelease(repo);
  const pending = [];
  for (const site of SITES) {
    if (siteNeedsBump(await siteState(site.repo, latest), latest)) pending.push(site);
  }
  if (pending.length === 0) return { latest, pending, releaseBusy: false, busyPrs: [] };
  const runs = (await get(`repos/${repo}/actions/workflows/release.yml/runs?per_page=30`)).workflow_runs;
  const releaseBusy = releaseInFlight(runs);
  const busyPrs = releaseBusy || bumpNow ? [] : await busyPullRequests(repo);
  return { latest, pending, releaseBusy, busyPrs };
}

async function main() {
  const env = process.env;
  const repo = env.GH_REPO;
  const bumpNow = env.BUMP_NOW === "true";
  const pollMs = Number(env.POLL_SECONDS || 120) * 1000;
  const quietMs = Number(env.QUIET_MINUTES || 15) * 60000;
  const capMs = Number(env.CAP_MINUTES || 240) * 60000;
  const giveUpMs = Number(env.GIVE_UP_MINUTES || 330) * 60000;
  const startedAt = Date.now();
  let quietSince = null;
  let lastReason = "";
  let failedPolls = 0;

  for (;;) {
    // A read error ends one poll, not the wait: one 502 or rate limit over
    // hours of polling must not drop the bump. MAX_FAILED_POLLS in a row does.
    let latest;
    let pending;
    let releaseBusy;
    let busyPrs;
    try {
      ({ latest, pending, releaseBusy, busyPrs } = await poll(repo, bumpNow));
      failedPolls = 0;
    } catch (err) {
      failedPolls += 1;
      console.log(`${new Date().toISOString()} poll failed (${(err && err.name) || "error"}), ${failedPolls} in a row`);
      if (failedPolls >= MAX_FAILED_POLLS) throw err;
      await sleep(pollMs);
      continue;
    }
    if (pending.length === 0) {
      console.log(`::notice::Every site is on ${latest} or has a bump PR open for it; nothing to dispatch.`);
      return;
    }
    const now = Date.now();
    const d = decide({ releaseBusy, busyPrs, now, startedAt, quietSince, bumpNow, quietMs, capMs });
    quietSince = d.quietSince;
    if (d.reason !== lastReason) console.log(`${new Date(now).toISOString()} ${d.action}: ${d.reason}`);
    lastReason = d.reason;
    if (d.action === "dispatch") {
      for (const site of pending) {
        const token = env[site.tokenEnv];
        if (!token) {
          console.log(`::warning::no bump-dispatch token for ${site.repo}; it is NOT bumped to ${latest}. Dispatch by hand: gh workflow run platform-bump.yml -R ${site.repo}`);
          continue;
        }
        try {
          await gh(["workflow", "run", "platform-bump.yml", "-R", site.repo], token);
          console.log(`::notice::dispatched platform-bump in ${site.repo} for ${latest} (${d.reason}).`);
        } catch {
          console.log(`::warning::platform-bump dispatch failed for ${site.repo}; it is NOT bumped to ${latest}. Re-dispatch by hand: gh workflow run platform-bump.yml -R ${site.repo}`);
        }
      }
      return;
    }
    if (now - startedAt >= giveUpMs) {
      console.log(`::error::Gave up after ${Math.round(giveUpMs / 60000)} minutes without bumping to ${latest} (${d.reason}). Once it clears: gh workflow run site-bump-when-quiet.yml -R ${repo} -f bump_now=true`);
      process.exitCode = 1;
      return;
    }
    await sleep(pollMs);
  }
}

if (require.main === module) {
  main().catch((err) => {
    // execFile's message can carry gh's stderr (an API body): log the type only.
    console.log(`::error::site bump waiter failed (${(err && err.name) || "error"}); no bump was dispatched. Run: gh workflow run site-bump-when-quiet.yml -f bump_now=true`);
    process.exitCode = 1;
  });
}

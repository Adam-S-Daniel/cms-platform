#!/usr/bin/env node
/*
 * Delete preview prefixes whose pull request is no longer open.
 *
 * deploy-preview.yml's teardown job removes `pr-<N>/` and `cms-<slug>/` when
 * a pull request closes. That depends on the close event starting a run, and
 * it does not always: on Dec 6 2026 the two preview buckets held 7.8 GiB under
 * 683 prefixes of closed pull requests and old e2e runs (release-candidate drafts closed by
 * the bump, among others, never got a teardown run). So every teardown also
 * sweeps: whatever the bucket holds for a pull request that is not open goes.
 *
 * What is kept:
 *   - anything that is not a `pr-<N>/` or `cms-<slug>/` top-level prefix
 *     (root files such as 404.html and preview-404.html);
 *   - `pr-<N>/` for an open pull request;
 *   - `cms-<slug>/` where <slug> is scripts/cms-preview-slug.sh of an open
 *     pull request's head branch;
 *   - `cms-<slug>/` holding `launch-preview.json`, the stamp
 *     deploy-production.yml's launch-preview job writes into every build it
 *     publishes there. That preview has no pull request behind it;
 *   - everything, when the open pull requests cannot be read.
 *
 * Prefixes are listed BEFORE the open pull requests, and the open pull
 * requests are read again right before each delete, so a pull request that
 * opens or reopens mid-sweep keeps its prefix. The list must fit one page
 * (fewer than 100 open pull requests), else nothing is deleted. At most
 * MAX_DELETE prefixes go per run; the rest wait for the next teardown.
 *
 * Usage: PREVIEW_BUCKET=b GITHUB_REPOSITORY=o/r GITHUB_TOKEN=... \
 *   node sweep-orphaned-previews.js
 * Exit 0: swept (or nothing to do). Exit 2: could not run; deleted nothing
 * after the failure.
 */
"use strict";

const path = require("node:path");
const { execFileSync } = require("node:child_process");

const PR_RE = /^pr-([0-9]+)\/$/;
const CMS_RE = /^cms-([a-z0-9]([a-z0-9-]*[a-z0-9])?)\/$/;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const BUCKET_RE = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const LAUNCH_STAMP = "launch-preview.json";
const DEFAULT_MAX_DELETE = 100;
const SLUG_SCRIPT = path.join(__dirname, "cms-preview-slug.sh");

// Which top-level prefixes belong to no open pull request. `slugOf` maps a
// head branch to its cms slug ('' for a non-cms branch). Returns the prefixes
// to keep and the candidates to delete, both sorted. A `cms-` candidate still
// needs the launch-stamp check before it goes.
function planSweep({ prefixes, openPrs, slugOf }) {
  const openNumbers = new Set(openPrs.map((p) => String(p.number)));
  const openSlugs = new Set(openPrs.map((p) => slugOf(p.headRef)).filter((s) => s !== ""));
  const keep = [];
  const candidates = [];
  for (const prefix of [...new Set(prefixes)].sort()) {
    const pr = PR_RE.exec(prefix);
    const cms = CMS_RE.exec(prefix);
    if (pr) (openNumbers.has(pr[1]) ? keep : candidates).push(prefix);
    else if (cms) (openSlugs.has(cms[1]) ? keep : candidates).push(prefix);
    else keep.push(prefix);
  }
  return { keep, candidates };
}

function slugOf(headRef) {
  return execFileSync("bash", [SLUG_SCRIPT, headRef], { encoding: "utf8" }).trim();
}

function aws(args) {
  return execFileSync("aws", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function listPrefixes(bucket) {
  const out = aws(["s3api", "list-objects-v2", "--bucket", bucket, "--delimiter", "/",
    "--query", "CommonPrefixes[].Prefix", "--output", "json"]);
  const parsed = JSON.parse(out);
  return Array.isArray(parsed) ? parsed.filter((p) => typeof p === "string") : [];
}

// true: the stamp is there. false: S3 said 404. Anything else throws, and the
// caller keeps the prefix.
function hasLaunchStamp(bucket, prefix) {
  try {
    aws(["s3api", "head-object", "--bucket", bucket, "--key", `${prefix}${LAUNCH_STAMP}`]);
    return true;
  } catch (err) {
    const stderr = err && err.stderr ? String(err.stderr) : "";
    if (/\(404\)|Not Found/.test(stderr)) return false;
    throw new Error("head-object failed");
  }
}

// One page only: GitHub pages by position, so a close between two page reads
// shifts an open pull request across the boundary and it is never returned.
// With 100 or more open pull requests the sweep refuses rather than guess.
async function listOpenPrs({ repo, token, fetchImpl = fetch }) {
  const res = await fetchImpl(`https://api.github.com/repos/${repo}/pulls?state=open&per_page=100`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
  });
  if (!res.ok) throw new Error(`listing open pull requests returned HTTP ${res.status}`);
  const batch = await res.json();
  if (!Array.isArray(batch)) throw new Error("listing open pull requests returned a non-list");
  if (batch.length >= 100) throw new Error("100 or more open pull requests, more than one page");
  return batch.map((p) => {
    if (!p || !Number.isInteger(p.number) || !p.head || typeof p.head.ref !== "string") {
      throw new Error("an open pull request had no number or head branch");
    }
    return { number: p.number, headRef: p.head.ref };
  });
}

const realDeps = (env) => ({
  listPrefixes,
  listOpen: () => listOpenPrs({ repo: env.GITHUB_REPOSITORY, token: env.GITHUB_TOKEN }),
  slugOf,
  hasLaunchStamp,
  remove: (bucket, prefix) => aws(["s3", "rm", `s3://${bucket}/${prefix}`, "--recursive", "--only-show-errors"]),
  log: (line) => console.log(line),
});

async function main(env = process.env, deps = realDeps(env)) {
  const { log } = deps;
  const bucket = env.PREVIEW_BUCKET || "";
  const repo = env.GITHUB_REPOSITORY || "";
  if (!BUCKET_RE.test(bucket) || !REPO_RE.test(repo) || !env.GITHUB_TOKEN) {
    log("::error::PREVIEW_BUCKET, GITHUB_REPOSITORY and GITHUB_TOKEN are all needed.");
    return 2;
  }
  const maxDelete = Number.parseInt(env.MAX_DELETE || "", 10) > 0
    ? Number.parseInt(env.MAX_DELETE, 10) : DEFAULT_MAX_DELETE;

  let plan;
  try {
    const prefixes = deps.listPrefixes(bucket);
    plan = planSweep({ prefixes, openPrs: await deps.listOpen(), slugOf: deps.slugOf });
  } catch (err) {
    log(`::warning::Preview sweep skipped: ${err && err.message ? err.message : "error"}.`);
    return 2;
  }
  const { keep, candidates } = plan;

  let deleted = 0;
  for (const prefix of candidates) {
    if (deleted >= maxDelete) {
      log(`::notice::Preview sweep stopped at ${maxDelete} prefixes; the next teardown continues.`);
      break;
    }
    try {
      if (CMS_RE.test(prefix) && deps.hasLaunchStamp(bucket, prefix)) {
        keep.push(prefix);
        continue;
      }
      // Read the open pull requests again right before each delete: a pull
      // request reopened, or a new Decap one on a reused cms/ branch, since
      // the first read owns this prefix again.
      const fresh = planSweep({ prefixes: [prefix], openPrs: await deps.listOpen(), slugOf: deps.slugOf });
      if (fresh.candidates.length === 0) {
        keep.push(prefix);
        continue;
      }
      deps.remove(bucket, prefix);
      deleted++;
      log(`removed ${prefix}`);
    } catch (err) {
      log(`::warning::Preview sweep stopped at ${prefix}: ${err && err.message ? err.message.split("\n")[0] : "error"}.`);
      return 2;
    }
  }
  log(`Preview sweep: kept ${keep.length} prefixes, removed ${deleted}.`);
  return 0;
}

module.exports = { planSweep, listOpenPrs, main, PR_RE, CMS_RE };

if (require.main === module) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      console.log(`::warning::Preview sweep failed: ${err && err.name ? err.name : "error"}`);
      process.exit(2);
    },
  );
}

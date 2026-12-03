#!/usr/bin/env node
/*
 * Is the launch preview showing the commit production last deployed?
 *
 * deploy-production.yml's `launch-preview` job republishes the site with
 * coming-soon mode off after every production deploy, and it cannot fail the
 * run (`continue-on-error`). So a failure that repeats on every deploy leaves
 * https://preview-cms-<slug>.<apex>/ frozen on an old commit behind green
 * runs. This is the check that notices: page-frame-live.yml runs it daily, and
 * a stale preview FAILS that scheduled run, which the scheduled-run health
 * audit turns into an issue.
 *
 * What it compares:
 *   - the commit in the preview's own stamp, /launch-preview.json, which the
 *     job writes into every build it publishes; with
 *   - the head commit of the newest successful deploy-production.yml run on
 *     the default branch.
 * They may differ for a while after a deploy (the preview job runs second), so
 * a deploy still running, or one that finished inside the grace period, is
 * "pending" and passes.
 *
 * A site opts in by setting `launch_preview_slug` on its deploy-production
 * caller and declaring `cms.site_gate` in `_config.yml`; a site with neither
 * has no launch preview and passes with a note.
 *
 * Everything read from the network is untrusted: the stamp is size-bounded,
 * parsed as JSON and its `sha` must be 40 hex characters; nothing from it is
 * printed except that validated sha. Errors print a status or an error name,
 * never a response body.
 *
 * Usage (in the site checkout, with the yaml package installed outside it):
 *   CMS_PLATFORM_YAML_PACKAGE=<abs dir> GITHUB_TOKEN=... GITHUB_REPOSITORY=o/r \
 *     DEFAULT_BRANCH=main node launch-preview-freshness.js
 * Exit 0: fresh, pending or not applicable. Exit 1: stale or unreadable.
 * Exit 2: the check itself could not run.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const SLUG_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;
const APEX_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const SHA_RE = /^[0-9a-f]{40}$/;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const REUSABLE_RE = /\/\.github\/workflows\/deploy-production\.yml@/;
const MAX_SLUG = 51;
const MAX_STAMP_BYTES = 4096;
const GRACE_MS = 60 * 60 * 1000;

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

// The launch preview this site publishes, from its parsed deploy-production
// caller and parsed _config.yml: { slug, apex }, null when it has none, or
// { error } when it opted in with values this check cannot turn into a URL.
function previewTarget(callerDoc, configDoc) {
  if (!isObject(callerDoc) || !isObject(callerDoc.jobs)) return null;
  for (const job of Object.values(callerDoc.jobs)) {
    if (!isObject(job) || typeof job.uses !== "string" || !REUSABLE_RE.test(job.uses)) continue;
    const w = isObject(job.with) ? job.with : {};
    const slug = w.launch_preview_slug;
    if (slug === undefined || slug === null || slug === "") continue;
    const gate = isObject(configDoc) && isObject(configDoc.cms) ? configDoc.cms.site_gate : null;
    if (!isObject(gate) || typeof gate.path !== "string" || typeof gate.field !== "string") return null;
    if (typeof slug !== "string" || !SLUG_RE.test(slug) || slug.length > MAX_SLUG) {
      return { error: "launch_preview_slug is not a valid slug" };
    }
    if (typeof w.apex_domain !== "string" || !APEX_RE.test(w.apex_domain)) {
      return { error: "apex_domain is not a valid host name" };
    }
    return { slug, apex: w.apex_domain };
  }
  return null;
}

// The stamp's sha, or null: only a 40-hex `sha` from a JSON object counts.
function stampSha(text) {
  if (typeof text !== "string" || Buffer.byteLength(text, "utf8") > MAX_STAMP_BYTES) return null;
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (err) {
    if (err instanceof SyntaxError) return null;
    throw err;
  }
  return isObject(doc) && typeof doc.sha === "string" && SHA_RE.test(doc.sha) ? doc.sha : null;
}

// Pure verdict. `runs` are deploy-production runs on the default branch,
// newest first, each { status, conclusion, head_sha, updated_at }.
// `previewSha` is the validated stamp sha, or null when the stamp could not
// be read. Returns { verdict: fresh | pending | none | stale | unreadable, detail }.
function decide({ runs, previewSha, now, graceMs = GRACE_MS }) {
  const list = Array.isArray(runs) ? runs.filter(isObject) : [];
  const inFlight = list.some((r) => r.status !== "completed");
  const deployed = list.find(
    (r) => r.status === "completed" && r.conclusion === "success" && typeof r.head_sha === "string" && SHA_RE.test(r.head_sha),
  );
  if (!deployed) return { verdict: "none", detail: "no successful production deploy to compare with" };
  if (previewSha === deployed.head_sha) return { verdict: "fresh", detail: `preview and production are both at ${deployed.head_sha}` };
  const finished = Date.parse(deployed.updated_at);
  const recent = Number.isFinite(finished) && now - finished < graceMs;
  if (inFlight || recent) {
    return { verdict: "pending", detail: "a production deploy is running or just finished; the preview may not have caught up yet" };
  }
  if (previewSha === null) {
    return { verdict: "unreadable", detail: `the preview has no readable build stamp; production is at ${deployed.head_sha}` };
  }
  return { verdict: "stale", detail: `the preview shows ${previewSha}; production deployed ${deployed.head_sha}` };
}

async function readStamp(url, fetchImpl = fetch) {
  try {
    const res = await fetchImpl(url, { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(15000) });
    if (!res.ok) {
      console.log(`stamp: HTTP ${res.status}`);
      return null;
    }
    return stampSha(await res.text());
  } catch (err) {
    console.log(`stamp: ${err && err.name ? err.name : "error"}`);
    return null;
  }
}

async function listRuns({ repo, branch, token, fetchImpl = fetch }) {
  const url =
    `https://api.github.com/repos/${repo}/actions/workflows/deploy-production.yml/runs` +
    `?branch=${encodeURIComponent(branch)}&per_page=30`;
  const res = await fetchImpl(url, {
    headers: { accept: "application/vnd.github+json", authorization: `Bearer ${token}`, "x-github-api-version": "2022-11-28" },
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`listing deploy-production runs: HTTP ${res.status}`);
  const body = await res.json();
  return isObject(body) && Array.isArray(body.workflow_runs) ? body.workflow_runs : [];
}

async function main(env = process.env) {
  const { loadTrustedYaml } = require(path.join(__dirname, "..", "e2e", "trusted-yaml.js"));
  const yaml = loadTrustedYaml(env);
  if (!yaml) {
    console.log("::error::no YAML parser: set CMS_PLATFORM_YAML_PACKAGE to the yaml package's absolute directory, outside the workspace.");
    return 2;
  }
  const read = (file) => {
    try {
      return yaml.parse(fs.readFileSync(file, "utf8"));
    } catch (err) {
      console.log(`${file}: not readable as YAML (${err && err.name ? err.name : "error"})`);
      return null;
    }
  };
  const target = previewTarget(read(".github/workflows/deploy-production.yml"), read("_config.yml"));
  if (target === null) {
    console.log("::notice::This site publishes no launch preview (no launch_preview_slug, or no cms.site_gate); nothing to check.");
    return 0;
  }
  if (target.error) {
    console.log(`::error::${target.error}.`);
    return 2;
  }
  const repo = env.GITHUB_REPOSITORY || "";
  const branch = env.DEFAULT_BRANCH || env.GITHUB_REF_NAME || "";
  if (!REPO_RE.test(repo) || branch === "" || !env.GITHUB_TOKEN) {
    console.log("::error::GITHUB_REPOSITORY, DEFAULT_BRANCH and GITHUB_TOKEN are all needed.");
    return 2;
  }
  const previewUrl = `https://preview-cms-${target.slug}.${target.apex}/`;
  let runs;
  try {
    runs = await listRuns({ repo, branch, token: env.GITHUB_TOKEN });
  } catch (err) {
    console.log(`::error::${err && err.message ? err.message : "could not list production deploys"}.`);
    return 2;
  }
  const previewSha = await readStamp(`${previewUrl}launch-preview.json`);
  const { verdict, detail } = decide({ runs, previewSha, now: Date.now() });
  if (verdict === "stale" || verdict === "unreadable") {
    console.log(`::error::Launch preview ${previewUrl} is out of date: ${detail}. Open the latest deploy-production run and read its launch-preview job.`);
    return 1;
  }
  console.log(`::notice::Launch preview ${previewUrl}: ${verdict} (${detail}).`);
  return 0;
}

module.exports = { previewTarget, stampSha, decide, readStamp, GRACE_MS };

if (require.main === module) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      console.log(`::error::launch-preview-freshness failed: ${err && err.name ? err.name : "error"}`);
      process.exit(2);
    },
  );
}

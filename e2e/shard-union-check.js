#!/usr/bin/env node
"use strict";
/*
 * shard-union-check — proves the admin shard jobs of one e2e run, between
 * them, ran every spec file of their project exactly once (#1197).
 *
 * WHY: each admin shard job lists its project's tests on its OWN runner
 * (`playwright test --list`) and packs the files into bins
 * (ci-matrix.js --shard-specs). Nothing compared those lists across jobs. If
 * two runners ever listed differently (a spec that loads only under some
 * condition, a race, a different checkout), a spec could land in no bin and
 * the required `e2e` check would still be green, having never run it.
 *
 * INPUT: a directory holding one sub-directory per shard job (the
 * `e2e-shard-<slot>` artifacts), each with three files the job wrote:
 *   project    the Playwright project name
 *   shard      "<i>/<n>"
 *   files.txt  every spec file of the project, as this job listed them
 *   bin.txt    the files this job ran
 *
 * CHECKS, per project: every shard 1..n reported, once; every job listed the
 * same files; the bins are disjoint; their union is the listed files. Exits 1
 * with the reasons on any failure, 0 otherwise. A directory with no shard
 * reports (a content-route run, or a run with no admin project) passes.
 *
 * No dependencies: the e2e gate job runs it from a sparse checkout.
 */
const fs = require("node:fs");
const path = require("node:path");

function readLines(file) {
  if (!fs.existsSync(file)) return null;
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

function readReports(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      const at = path.join(dir, d.name);
      const one = (f) => (readLines(path.join(at, f)) || [])[0] || "";
      return {
        name: d.name,
        project: one("project"),
        shard: one("shard"),
        files: readLines(path.join(at, "files.txt")),
        bin: readLines(path.join(at, "bin.txt")),
      };
    });
}

function checkShards(reports) {
  const problems = [];
  const byProject = new Map();
  for (const r of reports) {
    if (!r.project) {
      problems.push(`${r.name}: no project name`);
      continue;
    }
    if (!byProject.has(r.project)) byProject.set(r.project, []);
    byProject.get(r.project).push(r);
  }
  for (const [project, rs] of byProject) {
    const totals = new Set();
    const seen = new Map();
    for (const r of rs) {
      const m = /^(\d+)\/(\d+)$/.exec(r.shard);
      if (!m) {
        problems.push(`${project}: ${r.name} has shard ${JSON.stringify(r.shard)}, not <i>/<n>`);
        continue;
      }
      totals.add(Number(m[2]));
      const i = Number(m[1]);
      if (seen.has(i)) problems.push(`${project}: shard ${i} reported twice`);
      seen.set(i, r);
      if (r.files === null) problems.push(`${project}: shard ${i} wrote no files.txt`);
      if (r.bin === null) problems.push(`${project}: shard ${i} wrote no bin.txt`);
    }
    if (totals.size !== 1) {
      problems.push(`${project}: shards disagree on the shard count (${[...totals].join(", ")})`);
      continue;
    }
    const n = [...totals][0];
    for (let i = 1; i <= n; i++) {
      if (!seen.has(i)) problems.push(`${project}: shard ${i}/${n} never reported`);
    }
    const complete = [...seen.values()].filter((r) => r.files && r.bin);
    if (complete.length === 0) continue;
    const listed = [...complete[0].files].sort();
    for (const r of complete.slice(1)) {
      const other = [...r.files].sort();
      if (other.join("\n") !== listed.join("\n")) {
        problems.push(`${project}: shard ${r.shard} listed different spec files than shard ${complete[0].shard}`);
      }
    }
    const ran = new Map();
    for (const r of complete) {
      for (const f of r.bin) {
        if (ran.has(f)) problems.push(`${project}: ${f} is in shard ${ran.get(f)} and shard ${r.shard}`);
        else ran.set(f, r.shard);
      }
    }
    for (const f of listed) {
      if (!ran.has(f)) problems.push(`${project}: ${f} ran in no shard`);
    }
    for (const f of ran.keys()) {
      if (!listed.includes(f)) problems.push(`${project}: ${f} ran but was never listed`);
    }
  }
  return { problems, projects: [...byProject.keys()] };
}

module.exports = { checkShards, readReports };

if (require.main === module) {
  const dir = process.argv[2];
  if (!dir) {
    console.error("usage: shard-union-check.js <dir of shard reports>");
    process.exit(2);
  }
  const { problems, projects } = checkShards(readReports(dir));
  if (problems.length) {
    for (const p of problems) console.log(`::error::e2e shards: ${p}`);
    process.exit(1);
  }
  console.log(
    projects.length
      ? `Every spec file ran in exactly one shard (${projects.join(", ")}).`
      : "No sharded project reported; nothing to check.",
  );
}

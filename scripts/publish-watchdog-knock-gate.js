#!/usr/bin/env node
"use strict";
// publish-watchdog-signal.yml's knock gate: is a sweep already waiting to
// start? If one is, this knock adds nothing, and sending it would only cancel
// that waiting run.
//
// WHY. The sweep's caller runs in one `publish-watchdog` concurrency group
// with `cancel-in-progress: false`: one run in progress, at most one pending.
// A dispatch that arrives while one is pending CANCELS the pending one and
// takes its place. The editorial workflow completes once per label, so one
// Publish sends several knocks seconds apart, and 53 of 113 sweep runs on the
// two consumers in the 2026-12-13/14 window ended `cancelled` with no job
// (35 of 61 on jodidaniel.com, 18 of 52 on adamdaniel.ai). Nothing was lost
// (every sweep re-reads every pull request) but the run list read as a
// workflow that fails a third to a half of the time.
//
// WHY IT IS SAFE TO SKIP. A run that has not started has read nothing yet, so
// it will see whatever state this knock was about. That holds only for:
//   * a status that means "not started": `in_progress` NEVER counts (that
//     sweep may already have read state older than this event);
//   * an event whose sweep writes: `repository_dispatch` and `schedule`. A
//     manual `workflow_dispatch` may be a dry run, which opens no issue;
//   * a recent run. One stuck pending forever must not mute every knock, so a
//     run older than MAX_AGE_MS does not count. 45 minutes is past the 30
//     minutes a sweep job may hold the group (its `timeout-minutes`).
//
// FAIL OPEN. Every doubt answers "knock": an unreadable file, a listing that
// is not the expected shape, a run with no usable timestamp. A knock too many
// costs one cancelled run; a knock too few could delay an alert to the next
// scheduled sweep.
//
// Usage: node publish-watchdog-knock-gate.js <runs.json> [--now <ISO time>]
//   <runs.json> is the body of
//   GET /repos/{owner}/{repo}/actions/workflows/publish-watchdog.yml/runs.
// Prints ONE line, `<knock> <waiting>`: `true 0` to send the dispatch, or
// `false <n>` when <n> sweeps are waiting. Always exits 0. It prints nothing
// from the file.
const fs = require("node:fs");

const NOT_STARTED = new Set(["pending", "queued", "requested", "waiting"]);
const WRITING_EVENTS = new Set(["repository_dispatch", "schedule"]);
const MAX_AGE_MS = 45 * 60000;
const KNOCK = Object.freeze({ knock: true, waiting: 0 });

function decide({ runs, nowMs, maxAgeMs = MAX_AGE_MS } = {}) {
  if (!Array.isArray(runs) || !Number.isFinite(nowMs) || !Number.isFinite(maxAgeMs)) return { ...KNOCK };
  let waiting = 0;
  for (const run of runs) {
    if (!run || typeof run !== "object") continue;
    if (!NOT_STARTED.has(run.status) || !WRITING_EVENTS.has(run.event)) continue;
    if (typeof run.created_at !== "string") continue;
    const created = Date.parse(run.created_at);
    // Either direction: a timestamp far in the future is as unusable as an old one.
    if (!Number.isFinite(created) || Math.abs(nowMs - created) > maxAgeMs) continue;
    waiting += 1;
  }
  return { knock: waiting === 0, waiting };
}

function main(argv) {
  let verdict = { ...KNOCK };
  try {
    const at = argv.indexOf("--now");
    const nowMs = at === -1 ? Date.now() : Date.parse(String(argv[at + 1]));
    const body = JSON.parse(fs.readFileSync(argv[0], "utf8"));
    verdict = decide({ runs: body && body.workflow_runs, nowMs });
  } catch (error) {
    // Fail open, and name only the error's kind: a JSON SyntaxError's message
    // can quote the text it could not parse.
    const kind = (error && (error.code || error.name)) || "error";
    console.error(`knock gate: could not read the run list (${kind}); answering knock.`);
  }
  console.log(`${verdict.knock} ${verdict.waiting}`);
}

module.exports = { decide, MAX_AGE_MS, NOT_STARTED, WRITING_EVENTS };
if (require.main === module) main(process.argv.slice(2));

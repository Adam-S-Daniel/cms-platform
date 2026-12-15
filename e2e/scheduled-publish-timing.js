/*
 * Timing for e2e/cms-scheduled-publish-loop.spec.js, kept in its own module
 * so e2e/publish-scheduled-posts-flow.test.js can check the arithmetic by
 * requiring the real values instead of reading the spec's source.
 *
 * THE TWO LEGS (cms-platform issue 1274, backlog item 2). The loop used to
 * seed one `publish_date` about 42 minutes ahead and then sleep until it
 * arrived. That date was written before the seed pull request merged, so the
 * window had to cover the worst-case seed merge, and every run slept out
 * most of it: about 40 of a 49-minute run. Now the two dates are written by
 * two pull requests:
 *
 *   1. Not before: the seed carries a `publish_date` NOT_BEFORE_LEAD_MS
 *      (a day) ahead. No merge budget comes near a day, so the pre-deadline
 *      scheduler run is pre-deadline however slowly the seed merges.
 *   2. At or after: a second fixture pull request rewrites `publish_date` to
 *      DUE_BACKDATE_MS before the moment it is written. It is already past
 *      when that pull request merges, and stays past through any clock skew
 *      between this harness and the runner, so the next scheduler run must
 *      publish the post. Nothing waits on a wall clock.
 */
const { DISPATCH_WORST_CASE_MS } = require("./github-actions-poll");

const MINUTE_MS = 60 * 1000;

// Fixture pull request merges ride the labelled-PR auto-merge path. Since the
// content route (v0.1.181) they merge in about 2 minutes (issue 1274 item 4:
// p95 114 s over 23 days); the budgets keep the old 25-minute seed ceiling and
// give the later merges 20.
const SEED_MERGE_TIMEOUT_MS = 25 * MINUTE_MS;
const DUE_MERGE_TIMEOUT_MS = 20 * MINUTE_MS;
const PUBLISH_MERGE_TIMEOUT_MS = 20 * MINUTE_MS;
const REMOVE_MERGE_TIMEOUT_MS = 20 * MINUTE_MS;
// One publish-scheduled-posts run: two checkouts, a python scan and at most a
// branch push and a pull request. 10 minutes absorbs runner queue depth.
const SCHEDULER_RUN_TIMEOUT_MS = 10 * MINUTE_MS;
// The at-or-after run opens its pull request before it completes; this only
// absorbs list-API lag.
const PR_APPEAR_TIMEOUT_MS = 5 * MINUTE_MS;
// After a merge is confirmed: deploy-production plus the CDN.
const REFLECT_TIMEOUT_MS = 15 * MINUTE_MS;

// Leg 1's `publish_date` lead. Must exceed everything that can happen between
// writing it and the not-before run finishing (checked below and in the test).
const NOT_BEFORE_LEAD_MS = 24 * 60 * MINUTE_MS;
// Leg 2 writes a `publish_date` this far in the past.
const DUE_BACKDATE_MS = 5 * MINUTE_MS;

// Worst case from writing leg 1's date to the end of the not-before run: the
// seed merge, the dispatch's 5xx retries, and the scheduler run.
const NOT_BEFORE_WORST_CASE_MS = SEED_MERGE_TIMEOUT_MS + DISPATCH_WORST_CASE_MS + SCHEDULER_RUN_TIMEOUT_MS;

// Sum of every budget the test body can spend, in order.
const WORST_CASE_TOTAL_MS =
  SEED_MERGE_TIMEOUT_MS +
  (DISPATCH_WORST_CASE_MS + SCHEDULER_RUN_TIMEOUT_MS) + // not-before run
  DUE_MERGE_TIMEOUT_MS +
  (DISPATCH_WORST_CASE_MS + SCHEDULER_RUN_TIMEOUT_MS) + // at-or-after run
  PR_APPEAR_TIMEOUT_MS +
  PUBLISH_MERGE_TIMEOUT_MS +
  REFLECT_TIMEOUT_MS +
  REMOVE_MERGE_TIMEOUT_MS +
  REFLECT_TIMEOUT_MS;

// Playwright's per-test timeout: the worst case rounded up to the next 5
// minutes, plus 5 for the poll intervals each wait can run past its budget.
// Must stay at or under the loop job's timeout-minutes (165).
const TEST_TIMEOUT_MS = (Math.ceil(WORST_CASE_TOTAL_MS / (5 * MINUTE_MS)) + 1) * 5 * MINUTE_MS;

if (NOT_BEFORE_WORST_CASE_MS >= NOT_BEFORE_LEAD_MS) {
  throw new Error("scheduled-publish-timing: NOT_BEFORE_LEAD_MS no longer covers the not-before leg");
}

function notBeforePublishDateMs(nowMs) {
  return nowMs + NOT_BEFORE_LEAD_MS;
}

function duePublishDateMs(nowMs) {
  return nowMs - DUE_BACKDATE_MS;
}

// `publish_date` in the format publish_scheduled_posts.py parses first
// ("%Y-%m-%d %H:%M:%S %z"), always UTC.
function formatPublishDate(epochMs) {
  const d = new Date(epochMs);
  const p = (n) => String(n).padStart(2, "0");
  return (
    `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ` +
    `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} +0000`
  );
}

module.exports = {
  SEED_MERGE_TIMEOUT_MS,
  DUE_MERGE_TIMEOUT_MS,
  PUBLISH_MERGE_TIMEOUT_MS,
  REMOVE_MERGE_TIMEOUT_MS,
  SCHEDULER_RUN_TIMEOUT_MS,
  PR_APPEAR_TIMEOUT_MS,
  REFLECT_TIMEOUT_MS,
  NOT_BEFORE_LEAD_MS,
  DUE_BACKDATE_MS,
  NOT_BEFORE_WORST_CASE_MS,
  WORST_CASE_TOTAL_MS,
  TEST_TIMEOUT_MS,
  notBeforePublishDateMs,
  duePublishDateMs,
  formatPublishDate,
};

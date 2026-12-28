// @lane: local — pure unit test for the scheduled-run "already green" skip
/*
 * Locks e2e/loop-recent-green.js: a scheduled loop run skips only when the
 * newest run whose publishing job actually ran passed, inside 20 hours, on
 * code that differs only by loop churn or CMS content. A red run never counts
 * as green, a skipped heavy job is never evidence (so skips cannot chain), and
 * a person's or agent's dispatch always runs.
 */
const { test, expect } = require("./base");
const {
  SCHEDULER_ACTOR,
  WINDOW_HOURS,
  isScheduledRun,
  candidateRuns,
  runVerdict,
  sameCode,
} = require("./loop-recent-green");

const NOW = new Date("2026-12-18T12:00:00Z");
const SHA = (c) => c.repeat(40);
const run = (id, hoursAgo, extra = {}) => ({
  id,
  status: "completed",
  conclusion: "success",
  head_branch: "main",
  head_sha: SHA("a"),
  created_at: new Date(NOW.getTime() - hoursAgo * 3600 * 1000).toISOString(),
  ...extra,
});
const rec = (path, status = "M") => ({
  status,
  path,
  oldMode: status === "A" ? "000000" : "100644",
  newMode: status === "D" ? "000000" : "100644",
});

test.describe("scheduled loop skip when already green", () => {
  test("only the scheduler's dispatch or a cron counts as scheduled", () => {
    expect(isScheduledRun("workflow_dispatch", SCHEDULER_ACTOR)).toBe(true);
    expect(isScheduledRun("schedule", "anyone")).toBe(true);
    expect(isScheduledRun("workflow_dispatch", "Adam-S-Daniel")).toBe(false);
    expect(isScheduledRun("push", SCHEDULER_ACTOR)).toBe(false);
  });

  test("candidates: finished, on main, inside 20h, not this run, newest first", () => {
    const runs = [
      run(1, 30),
      run(2, 2),
      run(3, 1, { status: "in_progress", conclusion: null }),
      run(4, 3, { head_branch: "feature" }),
      run(5, 0.5),
      run(6, 5, { conclusion: "failure" }),
    ];
    const ids = candidateRuns(runs, { currentRunId: 5, now: NOW }).map((r) => r.id);
    expect(ids).toEqual([2, 6]);
  });

  test("yesterday's scheduled pass never stands in for today's run", () => {
    // A site may schedule a loop daily (both did until 2026-12-28); those runs
    // are about 24h apart, a little early or late. With a
    // 24h window every other day skipped on the previous day's pass.
    expect(WINDOW_HOURS).toBe(20);
    for (const hoursAgo of [20.5, 22, 23.5, 24, 25]) {
      expect(candidateRuns([run(1, hoursAgo)], { currentRunId: 9, now: NOW }), String(hoursAgo)).toEqual([]);
    }
    // An extra run earlier the same day still counts.
    expect(candidateRuns([run(1, 6)], { currentRunId: 9, now: NOW }).map((r) => r.id)).toEqual([1]);
  });

  test("a passed heavy job is green; skipped or absent is no evidence", () => {
    const passed = [
      { name: "host-loop / recursion-gate", status: "completed", conclusion: "success" },
      { name: "host-loop / host-loop", status: "completed", conclusion: "success" },
    ];
    expect(runVerdict(run(1, 1), passed, "host-loop")).toBe("passed");
    const skipped = [
      { name: "host-loop / recursion-gate", status: "completed", conclusion: "success" },
      { name: "host-loop / host-loop", status: "completed", conclusion: "skipped" },
    ];
    expect(runVerdict(run(1, 1), skipped, "host-loop")).toBe("none");
    expect(runVerdict(run(1, 1, { conclusion: "cancelled" }), [], "host-loop")).toBe("none");
  });

  test("a red run is never green", () => {
    for (const c of ["failure", "cancelled", "timed_out"]) {
      const jobs = [{ name: "host-loop / host-loop", status: "completed", conclusion: c }];
      expect(runVerdict(run(1, 1, { conclusion: c }), jobs, "host-loop"), c).toBe("red");
    }
    // The run failed before its heavy job started: red, not "no evidence".
    const gateFailed = [
      { name: "host-loop / recursion-gate", status: "completed", conclusion: "failure" },
      { name: "host-loop / host-loop", status: "completed", conclusion: "skipped" },
    ];
    expect(runVerdict(run(1, 1, { conclusion: "failure" }), gateFailed, "host-loop")).toBe("red");
    // A name that only CONTAINS the heavy job's name is a different job.
    const other = [{ name: "x / not-host-loop", status: "completed", conclusion: "success" }];
    expect(runVerdict(run(1, 1), other, "host-loop")).toBe("none");
  });

  test("same code: loop churn and CMS content only", () => {
    expect(sameCode([]).same).toBe(true);
    expect(sameCode([rec("_e2e/canary-post.md"), rec("_posts/2099-12-31-e2e-media-roundtrip-1.md", "A")]).same).toBe(true);
    expect(sameCode([rec("_posts/2026-12-17-a-real-post.md", "A")]).same).toBe(true);
  });

  test("different code: a pin, a workflow, a layout or an unreadable diff", () => {
    expect(sameCode([rec("platform.lock")]).same).toBe(false);
    expect(sameCode([rec(".github/workflows/cms-publish-loop-host.yml")]).same).toBe(false);
    expect(sameCode([rec("_layouts/default.html")]).same).toBe(false);
    expect(sameCode([rec("_e2e/canary-post.md"), rec("Gemfile.lock")]).same).toBe(false);
    expect(sameCode(null).same).toBe(false);
  });
});

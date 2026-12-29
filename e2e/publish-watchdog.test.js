// @lane: local — pure-Node unit tests of scripts/publish-watchdog.js plus a stub-`gh`
// CLI run and a parse of the two workflow files. No browser, no network, no clock.
// Platform-internal (reads ../scripts and the workflow definitions) — registered in
// playwright.config.js PLATFORM_META_SPECS.
/*
 * REGRESSION GUARD for the publish watchdog (adamdaniel.ai PR 5001, 2026-11-18):
 * a real post's required check failed and nothing told anyone for a day. The
 * watchdog opens one issue per stuck `cms/` pull request. These tests lock the
 * classification, the issue text (no title, no branch name), the sweep plan,
 * the CLI's write behavior and the shape of the two workflows.
 */
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const acorn = require("acorn");
const { spawnSync } = require("node:child_process");
const { test, expect } = require("./base");
const { parseYaml, runScripts, exampleSchedulerCrons } = require("./workflow-yaml-utils");
const { pathsMatch } = require("./deploy-paths");
const { writeStubs, runStep } = require("./workflow-step-harness");

const ROOT = path.resolve(__dirname, "..");
const SCRIPT = path.join(ROOT, "scripts/publish-watchdog.js");
const REUSABLE = path.join(ROOT, ".github/workflows/publish-watchdog.yml");
const CALLER_DIR = path.join(ROOT, "examples/site/.github/workflows");
const CALLER = path.join(CALLER_DIR, "publish-watchdog.yml");
const GATE_SCRIPT = path.join(ROOT, "scripts/publish-watchdog-knock-gate.js");
const { decide: decideKnock, MAX_AGE_MS: KNOCK_MAX_AGE_MS } = require(GATE_SCRIPT);
const {
  classifyPublish,
  issueMarker,
  renderIssue,
  planSweep,
  sweepWithFollowUps,
  renderSelfAlert,
  readSelfAlertConfig,
} = require(SCRIPT);

const NOW = Date.parse("2026-11-19T12:00:00Z");
const iso = (minutesAgo) => new Date(NOW - minutesAgo * 60000).toISOString();
const SHA = "a".repeat(40);
const REAL_POST = "_posts/2026-11-18-real-post.md";

function makePr(over = {}) {
  return {
    number: 7, state: "open", draft: false, labels: [], auto_merge: { merge_method: "merge" },
    head: { ref: "cms/posts/hello", sha: SHA, repo: { full_name: "o/r" } },
    base: { repo: { full_name: "o/r" } },
    updated_at: iso(60),
    html_url: "https://github.com/o/r/pull/7",
    ...over,
  };
}
const head = (ref, sha = "b", fullName = "o/r") => ({ head: { ref, sha, repo: fullName === null ? null : { full_name: fullName } } });
let nextId = 1;
function run(name, status, conclusion, over = {}) {
  return {
    id: nextId++, name, status, conclusion,
    started_at: iso(30),
    completed_at: status === "completed" ? iso(20) : null,
    html_url: `https://github.com/o/r/runs/${name}`,
    ...over,
  };
}
// The `build` check, finished with `conclusion` or still `status`.
const build = (conclusion, over) => run("build", "completed", conclusion, over);
const pending = (status = "in_progress", over) => run("build", status, null, over);
const minutesOfWait = (name, status, minutes, url) => run(name, status, null, { started_at: iso(minutes), html_url: url });

function classify(over = {}) {
  return classifyPublish({ pr: makePr(), checkRuns: [], requiredContexts: ["build"], files: [REAL_POST], nowMs: NOW, graceMinutes: 15, ...over });
}
const issueBody = (verdict) => renderIssue({ repo: "o/r", pr: makePr(), verdict }).body;
// An issue as the issues list returns it; authored by the Actions bot unless `login` says otherwise.
const bot = (number, body, state = "open", login = "github-actions[bot]") => ({ number, body, state, user: { login } });
// A planSweep entry for PR #n, armed and stuck on a failed required check.
const stuckEntry = (n = 7, pr = makePr({ number: n })) => ({ pr, checkRuns: [build("failure")], requiredContexts: ["build"], files: [REAL_POST] });

test.describe("classifyPublish", () => {
  const CASES = [
    ["PR closed", { pr: makePr({ state: "closed" }) }, "ignored"],
    ["draft", { pr: makePr({ draft: true }) }, "ignored"],
    ["fork head", { pr: makePr(head("cms/x", "b", "fork/r")) }, "ignored"],
    ["head repo missing", { pr: makePr(head("cms/x", "b", null)) }, "ignored"],
    ["not a cms/ branch", { pr: makePr(head("feat/x")) }, "ignored"],
    ["on-hold label", { pr: makePr({ labels: [{ name: "on-hold" }] }) }, "ignored"],
    ["automated-test label", { pr: makePr({ labels: [{ name: "automated-test" }] }) }, "ignored"],
    ["unarmed", { pr: makePr({ auto_merge: null }) }, "ignored"],
    ["armed by cms/ready label", { pr: makePr({ auto_merge: null, labels: [{ name: "cms/ready" }] }), checkRuns: [pending()] }, "in-flight"],
    ["armed by decap-cms/pending_publish label", { pr: makePr({ auto_merge: null, labels: [{ name: "decap-cms/pending_publish" }] }), checkRuns: [pending("queued")] }, "in-flight"],
    ["fixture-only PR (_e2e dir)", { files: ["_e2e/a.md"] }, "ignored"],
    ["fixture-only PR (e2e- basename)", { files: ["assets/img/e2e-photo.png"] }, "ignored"],
    ["fixture-only PR (e2e post slug)", { files: ["_posts/2099-12-31-e2e-media-1.md"] }, "ignored"],
    ["fixture mixed with a real post", { files: ["_posts/2099-12-31-e2e-media-1.md", REAL_POST], checkRuns: [build("failure")] }, "stuck"],
    ["an e2e-looking slug outside _posts is not a fixture", { files: ["pages/2099-12-31-e2e-thing.md"], checkRuns: [build("failure")] }, "stuck"],
    ["files null is not all-fixtures", { files: null, checkRuns: [build("failure")] }, "stuck"],
    ["files empty is not all-fixtures", { files: [], checkRuns: [build("failure")] }, "stuck"],
    ["required failure is stuck at once even with others pending", { checkRuns: [build("failure"), run("slow", "in_progress", null)] }, "stuck"],
    ...["failure", "cancelled", "timed_out", "action_required", "startup_failure"].map((c) => [`required ${c}`, { checkRuns: [build(c)] }, "stuck"]),
    // A cancelled run is usually a concurrency group about to replace it, so
    // it only counts once it has stayed the newest run for the grace window;
    // a real failure counts the moment it lands.
    ["required cancelled a minute ago: not a failure yet", { checkRuns: [build("cancelled", { completed_at: iso(1) }), run("slow", "in_progress", null)] }, "in-flight"],
    ["required cancelled, alone, a minute ago: still waiting", { checkRuns: [build("cancelled", { completed_at: iso(1) })] }, "in-flight"],
    ["required cancelled with an unreadable time: never stuck by itself", { checkRuns: [build("cancelled", { completed_at: "nonsense" }), run("slow", "in_progress", null)] }, "in-flight"],
    ["required failure a minute ago: stuck at once", { checkRuns: [build("failure", { completed_at: iso(1) })] }, "stuck"],
    ["failing NON-required check while others pend", { checkRuns: [run("optional", "completed", "failure"), pending()] }, "in-flight"],
    ["requiredContexts null: any failure counts once nothing is still running", { requiredContexts: null, checkRuns: [run("optional", "completed", "failure"), build("success", { completed_at: iso(1) })] }, "stuck"],
    ["requiredContexts null: a failure does not alert while another check still runs", { requiredContexts: null, checkRuns: [run("optional", "completed", "failure"), pending()] }, "in-flight"],
    ["requiredContexts readable: a required failure alerts at once while others run", { requiredContexts: ["optional"], checkRuns: [run("optional", "completed", "failure"), pending()] }, "stuck"],
    ["a neutral or skipped conclusion is not failing", { checkRuns: [build("skipped", { completed_at: iso(1) })] }, "in-flight"],
    ["all green and older than grace", { checkRuns: [build("success", { completed_at: iso(16) })] }, "stuck"],
    ["all green exactly at grace", { checkRuns: [build("success", { completed_at: iso(15) })] }, "stuck"],
    ["all green inside grace", { checkRuns: [build("success", { completed_at: iso(5) })] }, "in-flight"],
    ["earlier failed attempt then a passing re-run", { checkRuns: [build("failure", { started_at: iso(40), completed_at: iso(35) }), build("success", { started_at: iso(10), completed_at: iso(5) })] }, "in-flight"],
    [
      "same start time: the larger id wins",
      { checkRuns: [build("success", { id: 900, started_at: iso(10), completed_at: iso(5) }), build("failure", { id: 100, started_at: iso(10), completed_at: iso(5) })] },
      "in-flight",
    ],
    ["newer attempt failing after an older pass", { checkRuns: [build("success", { started_at: iso(40), completed_at: iso(35) }), build("failure", { started_at: iso(10), completed_at: iso(5) })] }, "stuck"],
    ["no checks and PR updated long ago", { checkRuns: [], pr: makePr({ updated_at: iso(120) }) }, "stuck"],
    ["no checks and PR just updated", { checkRuns: [], pr: makePr({ updated_at: iso(2) }) }, "in-flight"],
    ["unparseable completed_at never makes stuck", { checkRuns: [build("success", { completed_at: "garbage" })] }, "in-flight"],
    ["unparseable updated_at with no checks never makes stuck", { checkRuns: [], pr: makePr({ updated_at: "garbage" }) }, "in-flight"],
    ["unparseable started_at on a pass does not make stuck inside grace", { checkRuns: [build("success", { started_at: "x", completed_at: iso(1) })] }, "in-flight"],
  ];
  for (const [name, over, state] of CASES) {
    test(`${name} -> ${state}`, () => {
      const v = classify(over);
      expect(v.state).toBe(state);
      expect(typeof v.reason).toBe("string");
      expect(Array.isArray(v.failing)).toBe(true);
    });
  }

  test("failing lists name, conclusion and url of the newest failing runs only", () => {
    const v = classify({ checkRuns: [build("failure", { html_url: "https://example.com/b" }), run("lint", "completed", "success")] });
    expect(v.failing).toEqual([{ name: "build", conclusion: "failure", url: "https://example.com/b" }]);
  });

  test("graceMinutes defaults to 15", () => {
    const runs = [build("success", { completed_at: iso(16) })];
    expect(classify({ checkRuns: runs, graceMinutes: undefined }).state).toBe("stuck");
    expect(classify({ checkRuns: runs, graceMinutes: 30 }).state).toBe("in-flight");
  });
});

test.describe("classifyPublish: branch tip, stalls, partial lists, ids", () => {
  const failed = () => [build("failure")];
  const tip = "f".repeat(40);
  const CASES = [
    ["branch tip differs: in flight even with a required failure on the old head", { pr: makePr({ updated_at: iso(5) }), branchSha: tip, checkRuns: failed() }, "in-flight"],
    ["branch tip equals head: normal rules apply", { branchSha: SHA, checkRuns: failed() }, "stuck"],
    ["branch tip null: normal rules apply", { branchSha: null, checkRuns: failed() }, "stuck"],
    ["branch tip undefined: normal rules apply", { branchSha: undefined, checkRuns: failed() }, "stuck"],
    ["stalled in flight: oldest unfinished run older than stallMinutes", { checkRuns: [pending("in_progress", { started_at: iso(61) })] }, "stuck"],
    ["in flight but younger than stallMinutes", { checkRuns: [pending("in_progress", { started_at: iso(59) })] }, "in-flight"],
    ["stall measured from the OLDEST unfinished run", { checkRuns: [run("a", "in_progress", null, { started_at: iso(5) }), run("b", "queued", null, { started_at: iso(90) })] }, "stuck"],
    ["a custom stallMinutes", { stallMinutes: 10, checkRuns: [pending("in_progress", { started_at: iso(11) })] }, "stuck"],
    ["a waiting run older than the stall window", { checkRuns: [run("gate", "waiting", null, { started_at: iso(120) })] }, "stuck"],
    ["a waiting run younger than the stall window", { checkRuns: [run("gate", "waiting", null, { started_at: iso(5) })] }, "in-flight"],
    ["unfinished run with an unparseable started_at: aged from a recent pr.updated_at, in flight", { checkRuns: [pending("in_progress", { started_at: "garbage" })], pr: makePr({ updated_at: iso(5) }) }, "in-flight"],
    ["unfinished run with no started_at: aged from an old pr.updated_at, stuck", { checkRuns: [pending("queued", { started_at: null })], pr: makePr({ updated_at: iso(500) }) }, "stuck"],
    ["unfinished run with no usable start AND no usable updated_at never alerts", { checkRuns: [pending("queued", { started_at: null })], pr: makePr({ updated_at: "garbage" }) }, "in-flight"],
    ["requiredContexts [] behaves as null: any failure counts", { requiredContexts: [], checkRuns: [run("optional", "completed", "failure")] }, "stuck"],
    ["partial check-run list is in flight", { pr: makePr({ updated_at: iso(5) }), incomplete: true, checkRuns: [build("success", { completed_at: iso(60) })] }, "in-flight"],
    ["partial list and a PR untouched for the stall window: stuck, GitHub has not caught up", { pr: makePr({ updated_at: iso(61) }), incomplete: true, checkRuns: [] }, "stuck"],
    ["branch tip differs and a PR untouched for the stall window: stuck", { pr: makePr({ updated_at: iso(61) }), branchSha: tip, checkRuns: [] }, "stuck"],
    ["branch tip differs with an unparseable updated_at: in flight", { pr: makePr({ updated_at: "x" }), branchSha: tip, checkRuns: [] }, "in-flight"],
    ["newest by id: a queued re-run with no started_at beats the old failure", { pr: makePr({ updated_at: iso(5) }), checkRuns: [build("failure", { id: 10, started_at: iso(40) }), pending("queued", { id: 11, started_at: null })] }, "in-flight"],
    ["newest by id: the larger id wins even with an older started_at", { checkRuns: [build("failure", { id: 20, started_at: iso(50), completed_at: iso(45) }), build("success", { id: 5, started_at: iso(10), completed_at: iso(1) })] }, "stuck"],
  ];
  for (const [name, over, state] of CASES) {
    test(`${name} -> ${state}`, () => {
      expect(classify(over).state).toBe(state);
    });
  }

  const waitingGate = () => [minutesOfWait("gate", "waiting", 120, "https://example.com/g")];

  test("a stalled verdict lists the waiting runs and says how long", () => {
    const v = classify({ checkRuns: waitingGate() });
    expect(v.waiting).toEqual([{ name: "gate", status: "waiting", url: "https://example.com/g" }]);
    expect(v.reason).toBe("A check has been waiting for more than 60 minutes.");
  });

  test("a waiting verdict renders the approval wording and no 'red check' sentence", () => {
    const body = issueBody(classify({ checkRuns: waitingGate() }));
    expect(body).toContain("waiting for someone to approve it");
    expect(body).toContain("[gate](https://example.com/g)");
    expect(body).not.toContain("red check");
    expect(body.startsWith(issueMarker(7, SHA))).toBe(true);
  });

  test("each stalled run is described by its status", () => {
    const body = issueBody(
      classify({
        checkRuns: [
          ...waitingGate(),
          minutesOfWait("slow", "queued", 90, "https://example.com/s"),
          minutesOfWait("long", "in_progress", 80, "https://example.com/l"),
        ],
      }),
    );
    expect(body).toContain("[gate](https://example.com/g): waiting for someone to approve it");
    expect(body).toContain("[slow](https://example.com/s): has not started");
    expect(body).toContain("[long](https://example.com/l): has been running for more than 60 minutes");
    expect(body).not.toContain("red check");
  });

  test("a lagging verdict has a neutral body and no red-check sentence", () => {
    const v = classify({ pr: makePr({ updated_at: iso(61) }), incomplete: true, checkRuns: [] });
    expect(v.reason).toBe("GitHub has not caught up with this pull request for more than 60 minutes.");
    const body = issueBody(v);
    expect(body).toContain("GitHub has not caught up with this pull request for more than 60 minutes.");
    expect(body).not.toContain("red check");
  });
});

test.describe("renderIssue and issueMarker", () => {
  test("marker shape", () => {
    expect(issueMarker(42)).toBe("<!-- publish-watchdog:pr=42 -->");
  });

  test("failing checks render as links; the body carries the marker", () => {
    const verdict = { state: "stuck", reason: "x", failing: [{ name: "build", conclusion: "failure", url: "https://example.com/r/1" }] };
    const { title, body } = renderIssue({ repo: "o/r", pr: makePr(), verdict });
    expect(title).toBe("Publish stuck: pull request #7 has not gone live");
    expect(body.startsWith(issueMarker(7, SHA))).toBe(true);
    for (const part of ["https://github.com/o/r/pull/7", "[build](https://example.com/r/1)", "failure", "closes by itself"]) {
      expect(body).toContain(part);
    }
  });

  test("with no failing checks it says every check finished", () => {
    expect(issueBody({ state: "stuck", reason: "x", failing: [] })).toContain("Every check finished");
  });

  test("a hostile title and branch name never reach the issue", () => {
    const pr = makePr({ title: "EVIL-TITLE\n::error::boom", ...head("cms/EVIL-BRANCH\n::error::boom", "a") });
    const { title, body } = renderIssue({ repo: "o/r", pr, verdict: { state: "stuck", reason: "x", failing: [] } });
    for (const text of [title, body]) {
      for (const bad of ["EVIL-TITLE", "EVIL-BRANCH", "::error::"]) expect(text).not.toContain(bad);
    }
  });
});

test.describe("planSweep", () => {
  const inFlightEntry = (n) => ({ ...stuckEntry(n), checkRuns: [pending()] });
  const sweep = (over) => planSweep({ prs: [], issues: [], nowMs: NOW, graceMinutes: 15, ...over });
  const openedPrs = (plan) => plan.open.map((o) => o.pr.number);

  test("opens one issue for a stuck PR with no issue", () => {
    const plan = sweep({ prs: [stuckEntry(7)] });
    expect(openedPrs(plan)).toEqual([7]);
    expect(plan.open[0].verdict.state).toBe("stuck");
    expect(plan.close).toEqual([]);
    expect(plan.pending).toBe(0);
  });

  test("no duplicate when an open issue carries the marker", () => {
    const plan = sweep({ prs: [stuckEntry(7)], issues: [bot(50, `${issueMarker(7, SHA)}\nx\n`)] });
    expect(plan.open).toEqual([]);
    expect(plan.close).toEqual([]);
  });

  test("a marker without a sha matches any head commit", () => {
    expect(sweep({ prs: [stuckEntry(7)], issues: [bot(50, issueMarker(7))] }).open).toEqual([]);
  });

  test("a CLOSED issue for the same pull request and head sha is respected (no new issue)", () => {
    const plan = sweep({ prs: [stuckEntry(7)], issues: [bot(50, issueMarker(7, SHA), "closed")] });
    expect(plan.open).toEqual([]);
    expect(plan.close).toEqual([]);
  });

  test("a closed issue for an OLDER head sha does not block a new alert for the new commit", () => {
    expect(openedPrs(sweep({ prs: [stuckEntry(7)], issues: [bot(50, issueMarker(7, "b".repeat(40)), "closed")] }))).toEqual([7]);
  });

  test("closed issues are never closed again", () => {
    expect(sweep({ issues: [bot(50, issueMarker(9, SHA), "closed")] }).close).toEqual([]);
  });

  test("marker text in an issue not authored by the Actions bot is ignored", () => {
    const plan = sweep({ prs: [stuckEntry(7)], issues: [bot(50, issueMarker(7, SHA), "open", "someone-else"), { number: 51, body: issueMarker(7, SHA) }] });
    expect(openedPrs(plan)).toEqual([7]);
    expect(plan.close).toEqual([]);
  });

  test("a marker anywhere in a bot-authored body counts", () => {
    expect(sweep({ prs: [stuckEntry(7)], issues: [bot(50, `Some text\n${issueMarker(7, SHA)}\n`)] }).open).toEqual([]);
  });

  test("an unmarked issue is left alone", () => {
    expect(sweep({ issues: [bot(50, "unrelated"), bot(51, null)] }).close).toEqual([]);
  });

  test("closes when the PR is merged or closed, gone from the list, or no longer armed; not while it is in flight", () => {
    const plan = sweep({
      prs: [inFlightEntry(7), stuckEntry(8, makePr({ number: 8, state: "closed" })), stuckEntry(10, makePr({ number: 10, auto_merge: null, labels: [] }))],
      issues: [bot(50, issueMarker(7)), bot(51, issueMarker(8)), bot(52, issueMarker(9)), bot(53, issueMarker(10))],
    });
    expect(plan.open).toEqual([]);
    expect(plan.close).toEqual([
      { issueNumber: 51, prNumber: 8 },
      { issueNumber: 52, prNumber: 9 },
      { issueNumber: 53, prNumber: 10 },
    ]);
  });

  test("a skipped PR's issue is left open and no duplicate is opened for it", () => {
    expect(sweep({ issues: [bot(50, issueMarker(7))], skipped: new Set([7]) }).close).toEqual([]);
    expect(sweep({ issues: [bot(50, issueMarker(7))] }).close).toEqual([{ issueNumber: 50, prNumber: 7 }]);
    expect(sweep({ prs: [stuckEntry(7)], skipped: [7] }).open).toEqual([]);
  });

  test("an issue stays open while its PR is open and armed, even when not stuck", () => {
    const plan = sweep({ prs: [inFlightEntry(7)], issues: [bot(50, issueMarker(7))] });
    expect(plan.close).toEqual([]);
    expect(plan.pending).toBe(1);
  });

  test("pending counts only in-flight armed PRs", () => {
    expect(sweep({ prs: [inFlightEntry(7), stuckEntry(8), stuckEntry(9, makePr({ number: 9, draft: true }))] }).pending).toBe(1);
  });

  test("one issue per PR across several stuck PRs", () => {
    expect(openedPrs(sweep({ prs: [stuckEntry(7), stuckEntry(8)], issues: [bot(50, issueMarker(8))] }))).toEqual([7]);
  });
});

// sweepWithFollowUps on a fake clock starting at `start`; sleep() advances it.
// `runOnce(clockMs)` answers each pass.
async function onFakeClock(start, followUpMinutes, runOnce) {
  let clock = start;
  const slept = [];
  const result = await sweepWithFollowUps({
    now: () => clock,
    sleep: async (ms) => {
      slept.push(ms);
      clock += ms;
    },
    followUpMinutes,
    runOnce: async () => runOnce(clock),
  });
  return { result, slept };
}
const min = (n) => n * 60000;

test.describe("sweepWithFollowUps", () => {
  // `script` is the sequence of runOnce results (a number is { pending }, an
  // Error is thrown); the last repeats.
  function go(script, followUpMinutes = [5, 16]) {
    let i = 0;
    return onFakeClock(0, followUpMinutes, () => {
      const r = script[Math.min(i++, script.length - 1)];
      if (r instanceof Error) throw r;
      return { pending: r };
    });
  }

  test("nothing pending: one pass, zero sleeps", async () => {
    expect(await go([0])).toEqual({ result: { passes: 1, failures: 0 }, slept: [] });
  });

  test("pending, resolved at the first follow-up: two passes", async () => {
    expect(await go([1, 0])).toEqual({ result: { passes: 2, failures: 0 }, slept: [min(5)] });
  });

  test("pending throughout: exactly three passes and 16 minutes of sleep", async () => {
    const h = await go([2]);
    expect(h).toEqual({ result: { passes: 3, failures: 0 }, slept: [min(5), min(11)] });
    expect(h.slept.reduce((a, b) => a + b, 0)).toBe(min(16));
  });

  test("an empty follow-up list is one pass", async () => {
    expect(await go([3], [])).toEqual({ result: { passes: 1, failures: 0 }, slept: [] });
  });

  test("a pass that throws does not cancel the remaining follow-ups, and is reported", async () => {
    expect(await go([new Error("boom"), 0])).toEqual({ result: { passes: 2, failures: 1 }, slept: [min(5)] });
    expect((await go([new Error("boom")])).result).toEqual({ passes: 3, failures: 3 });
  });
});

// A publish pressed at T0 whose one required check goes green at
// `checksGreenAtMinute`; the signal's sweep starts 90 seconds after Publish,
// with the default follow-ups. `withRetry` forwards the plan's retry time.
const T0 = Date.parse("2026-11-19T12:00:00Z");
const at = (minutes) => new Date(T0 + minutes * 60000).toISOString();
async function driveSlowPublish(checksGreenAtMinute, withRetry) {
  const passes = [];
  await onFakeClock(T0 + 1.5 * 60000, undefined, (clock) => {
    const minute = (clock - T0) / 60000;
    const done = minute >= checksGreenAtMinute;
    const check = run("build", done ? "completed" : "in_progress", done ? "success" : null, {
      started_at: at(0.2),
      completed_at: done ? at(checksGreenAtMinute) : null,
    });
    const plan = planSweep({
      prs: [{ pr: makePr({ updated_at: at(0) }), checkRuns: [check], requiredContexts: ["build"], files: [REAL_POST] }],
      issues: [],
      nowMs: clock,
    });
    passes.push({ minute, opened: plan.open.length, pending: plan.pending });
    return withRetry ? { pending: plan.pending, retryAtMs: plan.retryAtMs } : { pending: plan.pending };
  });
  return passes;
}

// The reviewer's scenario for the old 15-minute grace: Save and Publish
// together, so the sweep starts while the checks are still running; they go
// green a few minutes later and the pull request never merges. Every pass
// must be judged against the DEFAULT grace, and the follow-up that comes
// three settled minutes after the last check must alert.
test.describe("green but never merged, with checks finishing after the first pass", () => {
  test("checks green 3.2 minutes after Publish: alerted at the first follow-up, 6.5 minutes in", async () => {
    const passes = await driveSlowPublish(3.2);
    expect(passes.map((p) => p.minute)).toEqual([1.5, 6.5]);
    expect(passes[0]).toMatchObject({ opened: 0, pending: 1 });
    expect(passes[1]).toMatchObject({ opened: 1, pending: 0 });
  });

  test("checks green 10 minutes after Publish: alerted at the second follow-up, 17.5 minutes in", async () => {
    const passes = await driveSlowPublish(10);
    expect(passes.map((p) => p.minute)).toEqual([1.5, 6.5, 17.5]);
    expect(passes.map((p) => p.opened)).toEqual([0, 0, 1]);
  });

  test("checks still running at the last follow-up: no alert from this sweep (the stall rule's job)", async () => {
    const passes = await driveSlowPublish(30);
    expect(passes.map((p) => p.minute)).toEqual([1.5, 6.5, 17.5]);
    expect(passes.map((p) => p.opened)).toEqual([0, 0, 0]);
  });
});

// Item 1 of #1064: a check that is already finished at the last fixed follow-up
// (16 minutes) but whose grace has not elapsed gets one more pass at its finish
// plus the grace, up to 25 minutes. A check still running at that follow-up is
// left to the next sweep (the next signal or the 6-hourly schedule).
test.describe("a slow publish that goes green late", () => {
  test("a check finishing at 15 minutes alerts at 18 minutes, not at the next sweep", async () => {
    const passes = await driveSlowPublish(15, true);
    expect(passes.map((p) => p.minute)).toEqual([1.5, 6.5, 17.5, 18]);
    expect(passes.map((p) => p.opened)).toEqual([0, 0, 0, 1]);
  });

  // The cap is exercised with a stubbed runOnce: a real grace of 3 minutes
  // cannot reach it from a finished check with the default follow-ups.
  async function passMinutes(retryAtMs) {
    const seen = [];
    const { result } = await onFakeClock(0, [5], (clock) => {
      seen.push(clock / 60000);
      return { pending: 1, retryAtMs };
    });
    return { seen, result };
  }

  test("a retry inside the 25-minute cap gets its pass", async () => {
    expect((await passMinutes(min(24))).seen).toEqual([0, 5, 24]);
  });

  test("a retry past the 25-minute cap gets no pass", async () => {
    expect((await passMinutes(min(26))).seen).toEqual([0, 5]);
  });

  test("a retry that is not in the future is ignored", async () => {
    const { seen, result } = await passMinutes(-1);
    expect(result).toEqual({ passes: 2, failures: 0 });
    expect(seen).toHaveLength(2);
  });

  test("classifyPublish names the pass that will see the grace elapse", () => {
    const v = classify({ graceMinutes: 3, pr: makePr({ updated_at: iso(0) }), checkRuns: [build("success", { completed_at: iso(1) })] });
    expect(v.state).toBe("in-flight");
    expect(v.nextPassAtMs).toBe(NOW - 60000 + 3 * 60000);
  });
});

// Item 2 of #1064: a required context with no check run is not "finished".
test.describe("a required context with no check run", () => {
  const greenBuild = () => build("success", { completed_at: iso(30) });
  const twoRequired = (updatedMinutesAgo, over) =>
    classify({ requiredContexts: ["build", "e2e"], graceMinutes: 3, pr: makePr({ updated_at: iso(updatedMinutesAgo) }), checkRuns: [greenBuild()], ...over });

  test("is in flight while the pull request is young, and names the retry time", () => {
    const v = twoRequired(5);
    expect(v.state).toBe("in-flight");
    expect(v.nextPassAtMs).toBe(NOW - 5 * 60000 + 10 * 60000);
  });

  test("is stuck once the wait is over, and the issue names it", () => {
    const v = twoRequired(11);
    expect(v.state).toBe("stuck");
    expect(v.missing).toEqual(["e2e"]);
    const body = issueBody(v);
    expect(body).toContain("These required checks never started");
    expect(body).toContain("- e2e");
  });

  test("a required context reported as a commit status, not a check run, is not missing", () => {
    const v = twoRequired(11, { statusContexts: ["e2e"] });
    expect(v.missing).toBeUndefined();
    expect(v.reason).not.toBe("A required check never started.");
  });

  test("a required list that every context satisfies is unchanged", () => {
    const v = classify({ requiredContexts: ["build"], pr: makePr({ updated_at: iso(60) }), checkRuns: [greenBuild()] });
    expect(v.state).toBe("stuck");
    expect(v.missing).toBeUndefined();
  });
});

// Item 3 of #1064: a person reopening an issue the sweep closed.
test.describe("a reopened resolved issue", () => {
  const resolvedMarker = (sha = SHA) => `<!-- publish-watchdog-resolved:pr=7 sha=${sha} -->`;
  const resolved = (state) => bot(50, `${resolvedMarker()}\nbody`, state);
  const sweep = (...issues) => planSweep({ prs: [stuckEntry(7, makePr({ updated_at: iso(60) }))], issues, nowMs: NOW });

  test("open, with its pull request stuck: marker restored, no second issue", () => {
    const plan = sweep(resolved("open"));
    expect(plan.open).toEqual([]);
    expect(plan.restore).toEqual([{ issueNumber: 50, prNumber: 7 }]);
  });

  test("closed: still does not suppress a new alert", () => {
    const plan = sweep(resolved("closed"));
    expect(plan.open).toHaveLength(1);
    expect(plan.restore).toEqual([]);
  });

  test("open, but for an older commit: a new issue opens and nothing is restored", () => {
    const plan = sweep({ ...resolved("open"), body: resolvedMarker("b".repeat(40)) });
    expect(plan.open).toHaveLength(1);
    expect(plan.restore).toEqual([]);
  });

  test("a live alert and a reopened one for the same pull request: only the live one stays", () => {
    const plan = sweep(resolved("open"), bot(60, `<!-- publish-watchdog:pr=7 sha=${SHA} -->\nbody`));
    expect(plan.open).toEqual([]);
    expect(plan.restore).toEqual([]);
    expect(plan.close).toEqual([]);
  });

  test("two reopened issues for one pull request: exactly one, the lowest number, is restored", () => {
    const plan = sweep(resolved("open"), { ...resolved("open"), number: 49 });
    expect(plan.open).toEqual([]);
    expect(plan.restore).toEqual([{ issueNumber: 49, prNumber: 7 }]);
  });

  test("an issue not authored by the Actions bot is never restored", () => {
    expect(sweep({ ...resolved("open"), user: { login: "someone" } }).restore).toEqual([]);
  });
});

test.describe("CLI with a stub gh", () => {
  const SHA_D = "d".repeat(40);
  const pr9 = () => makePr({ number: 9, ...head("cms/posts/other", SHA_D) });

  // `fixtures` maps a file name under fix/ to JSON (or a string for a raw file).
  const made = [];
  test.afterAll(() => {
    for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  function setup({ pulls = stuckPulls(), openIssues = [], fixtures = {} } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "watchdog-"));
    made.push(dir);
    const fix = path.join(dir, "fix");
    const log = path.join(dir, "log");
    fs.mkdirSync(fix);
    fs.mkdirSync(log);
    const put = (name, value) => fs.writeFileSync(path.join(fix, name), typeof value === "string" ? value : JSON.stringify(value));
    put("pulls.json", pulls);
    put("repo.json", { default_branch: "main" });
    put("rules.json", [{ type: "required_status_checks", parameters: { required_status_checks: [{ context: "build" }] } }]);
    put("checks.json", { total_count: 1, check_runs: [build("failure")] });
    put("files.json", [{ filename: REAL_POST }]);
    put("issues.json", openIssues);
    for (const [name, value] of Object.entries(fixtures)) put(name, value);
    const bin = path.join(dir, "bin");
    writeStubs(bin, {
      gh: `
echo "$*" >> "${log}/argv.log"
ep="$2"
echo "\${GH_TOKEN:-none}|key=\${SELF_ALERT_APP_PRIVATE_KEY:+present}\${APP_PRIVATE_KEY:+present}|$ep" >> "${log}/tokens.log"
n=$(ls "${log}" | grep -c '^body-' || true)
body=""
case "$*" in *--input*) body=$(cat) ;; esac
if [ -n "$body" ]; then printf '%s' "$body" > "${log}/body-$((n+1)).json"; fi
fail() { echo "SECRET-RESPONSE-BODY"; echo "gh: HTTP $1 SECRET-RESPONSE-BODY" >&2; exit 1; }
case "$ep" in
  repos/o/r/pulls\\?*)
    if [ -f "${fix}/fail-pulls" ]; then fail 500; fi
    cat "${fix}/pulls.json" ;;
  repos/o/r/pulls/*/files*) cat "${fix}/files.json" ;;
  repos/o/r/commits/*/check-runs*)
    sha=\${ep#repos/o/r/commits/}; sha=\${sha%%/*}
    page=\${ep##*page=}
    if [ -f "${fix}/checks-$sha-fail" ]; then fail 502; fi
    if [ -f "${fix}/checks-$sha-$page.json" ]; then cat "${fix}/checks-$sha-$page.json"
    elif [ -f "${fix}/checks-$sha-1.json" ]; then echo '{"total_count": 0, "check_runs": []}'
    else cat "${fix}/checks.json"; fi ;;
  repos/o/r/commits/*/status*)
    if [ -f "${fix}/statuses.json" ]; then cat "${fix}/statuses.json"; else echo '{"statuses": []}'; fi ;;
  repos/o/r/git/ref/heads/*other*) echo '{"object": {"sha": "${SHA_D}"}}' ;;
  repos/o/r/git/ref/heads/*)
    if [ -f "${fix}/ref.json" ]; then cat "${fix}/ref.json"; else echo '{"object": {"sha": "${SHA}"}}'; fi ;;
  repos/o/r/rules/branches/*) cat "${fix}/rules.json" ;;
  repos/o/r/issues\\?*) cat "${fix}/issues.json" ;;
  repos/o/r/issues/*/comments)
    if [ -f "${fix}/comment-fail" ]; then fail 403; fi
    echo '{}' ;;
  repos/o/r/issues/*) echo '{}' ;;
  repos/o/r/issues)
    if [ -f "${fix}/issue-fail" ]; then fail "$(cat "${fix}/issue-fail")"; fi
    if [ -f "${fix}/issue-fail-assigned" ]; then
      case "$body" in *assignees*) echo "gh: HTTP 422" >&2; exit 1 ;; esac
    fi
    if [ -f "${fix}/issue-fail-labelled" ]; then
      case "$body" in *agent-ready*) echo "gh: HTTP 422" >&2; exit 1 ;; esac
    fi
    echo '{"number": 99}' ;;
  repos/o/r) cat "${fix}/repo.json" ;;
  repos/a/alerts)
    if [ -f "${fix}/alert-repo-fail" ]; then fail 404; fi
    if [ -f "${fix}/alert-repo.json" ]; then cat "${fix}/alert-repo.json"; else echo '{"default_branch": "trunk"}'; fi ;;
  repos/a/alerts/actions/workflows/send-self-alert.yml/dispatches)
    if [ -f "${fix}/dispatch-fail" ]; then fail 401; fi ;;
  *) echo "unexpected endpoint" >&2; exit 1 ;;
esac`,
    });
    return { dir, bin, log };
  }

  function runCli(env, extra = [], extraEnv = {}) {
    return spawnSync(
      process.execPath,
      [SCRIPT, "--repo", "o/r", "--now", "2026-11-19T12:00:00Z", ...extra, "--follow-up-minutes", ""],
      { encoding: "utf8", timeout: 20000, env: { PATH: `${env.bin}:${process.env.PATH}`, HOME: env.dir, ...extraEnv } },
    );
  }
  // setup + runCli, asserting the given exit status.
  function sweepWith(setupOpts, extra, extraEnv, status = 0) {
    const env = setup(setupOpts);
    const r = runCli(env, extra, extraEnv);
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(status);
    return { env, r };
  }
  // Two tests that assert different things about the SAME default run share it.
  const memo = new Map();
  const once = (key, make) => (memo.has(key) ? memo.get(key) : memo.set(key, make()).get(key));

  const logged = (env, file) => (fs.existsSync(path.join(env.log, file)) ? fs.readFileSync(path.join(env.log, file), "utf8") : "");
  const body = (env, n) => JSON.parse(logged(env, `body-${n}.json`));
  const argv = (env) => logged(env, "argv.log").split("\n");
  const writes = (env) => argv(env).filter((l) => /-X (POST|PATCH)/.test(l));
  const creates = (env) => writes(env).filter((l) => /repos\/o\/r\/issues( |$)/.test(l));
  const sweeps = (env) => argv(env).filter((l) => l.includes("repos/o/r/pulls?state=open"));
  const leaksNothing = (r) => expect(r.stdout + r.stderr).not.toContain("SECRET-RESPONSE-BODY");
  function stuckPulls() {
    return [makePr(), makePr({ number: 8, ...head("feat/other", "c".repeat(40)) })];
  }
  const inFlight = { pulls: [makePr({ updated_at: iso(5) })], fixtures: { "checks.json": { total_count: 1, check_runs: [pending()] } } };

  test("--dry-run prints the plan and writes nothing", () => {
    const { env, r } = once("dry", () => sweepWith({}, ["--dry-run"]));
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("stuck: #7");
    expect(r.stdout).toContain("build");
    expect(r.stdout).toContain("Dry run");
    expect(writes(env)).toEqual([]);
  });

  test("a stuck PR produces exactly one issue-create call whose body has the marker", () => {
    const { env } = once("default", () => sweepWith());
    expect(creates(env)).toHaveLength(1);
    expect(writes(env)).toHaveLength(1);
    const sent = body(env, 1);
    expect(sent.body.startsWith(`<!-- publish-watchdog:pr=7 sha=${SHA} -->`)).toBe(true);
    expect(sent.labels).toEqual(["publish-stuck", "agent-ready"]);
    expect(sent.title).not.toContain("cms/");
  });

  test("an existing marked issue means no new issue; a stale marked issue is commented then closed", () => {
    const { env } = sweepWith({ openIssues: [bot(50, "<!-- publish-watchdog:pr=7 -->"), bot(51, "<!-- publish-watchdog:pr=3 -->")] });
    const w = writes(env);
    expect(w).toHaveLength(2);
    expect(w[0]).toContain("issues/51/comments");
    expect(w[1]).toContain("-X PATCH");
    expect(w[1]).toContain("issues/51");
    expect(logged(env, "body-1.json")).toContain("no longer waiting to publish");
    // The close rewrites the marker, so an issue the SWEEP closed does not
    // suppress a later alert for the same commit; only a person's close does.
    expect(body(env, 2)).toMatchObject({ state: "closed", body: "<!-- publish-watchdog-resolved:pr=3 -->" });
  });

  test("an issue the sweep closed itself does not suppress a new alert for the same commit", () => {
    // What the close above leaves behind: a closed issue with the resolved marker.
    const { env } = sweepWith({ openIssues: [bot(50, `<!-- publish-watchdog-resolved:pr=7 sha=${SHA} -->`, "closed")] });
    expect(creates(env)).toHaveLength(1);
  });

  test("a reopened resolved issue on a stuck pull request gets its marker back and no second issue opens", () => {
    const { env } = sweepWith({ openIssues: [bot(50, `<!-- publish-watchdog-resolved:pr=7 sha=${SHA} -->\nbody`)] });
    expect(creates(env)).toHaveLength(0);
    expect(writes(env).filter((l) => l.includes("repos/o/r/issues/50"))).toHaveLength(1);
    expect(body(env, 1).body).toBe(`<!-- publish-watchdog:pr=7 sha=${SHA} -->\nbody`);
  });

  test("a 422 on create retries once without the work label", () => {
    const { env } = sweepWith({ fixtures: { "issue-fail-labelled": "" } });
    expect(creates(env)).toHaveLength(2);
    expect(body(env, 2).labels).toEqual(["publish-stuck"]);
  });

  test("a 502 on create makes exactly ONE create call and exits 1 without echoing the body", () => {
    const { env, r } = sweepWith({ fixtures: { "issue-fail": "502" } }, [], {}, 1);
    expect(creates(env)).toHaveLength(1);
    expect(r.stderr).toContain("::error::");
    expect(r.stderr).toContain("502");
    leaksNothing(r);
  });

  test("check runs are read across pages", () => {
    const page1 = { total_count: 101, check_runs: Array.from({ length: 100 }, (_, i) => run(`ok-${i}`, "completed", "success", { completed_at: iso(1) })) };
    const page2 = { total_count: 101, check_runs: [build("failure")] };
    const { env } = sweepWith({ fixtures: { [`checks-${SHA}-1.json`]: page1, [`checks-${SHA}-2.json`]: page2 } });
    expect(argv(env).some((l) => l.includes("page=2"))).toBe(true);
    expect(creates(env)).toHaveLength(1);
  });

  test("a partial check-run list is in flight, never 'every check finished'", () => {
    const page1 = { total_count: 150, check_runs: Array.from({ length: 100 }, (_, i) => run(`ok-${i}`, "completed", "success", { completed_at: iso(60) })) };
    const { env } = sweepWith({ pulls: [makePr({ updated_at: iso(5) })], fixtures: { [`checks-${SHA}-1.json`]: page1 } });
    expect(writes(env)).toEqual([]);
  });

  test("a branch tip that differs from the PR head is in flight (no false alert)", () => {
    const { env } = sweepWith({ pulls: [makePr({ updated_at: iso(5) })], fixtures: { "ref.json": { object: { sha: "e".repeat(40) } } } });
    expect(writes(env)).toEqual([]);
  });

  test("the branch ref is read with each path segment URL-encoded", () => {
    const env = setup({ pulls: [makePr(head("cms/a b#c", SHA))] });
    runCli(env, ["--dry-run"]);
    expect(argv(env).some((l) => l.includes("git/ref/heads/cms/a%20b%23c"))).toBe(true);
  });

  test("one PR's check-run read failing still opens the issue for another stuck PR, and spares the skipped PR's issue", () => {
    const { env, r } = sweepWith({
      pulls: [makePr(), pr9()],
      openIssues: [bot(50, "<!-- publish-watchdog:pr=7 -->")],
      fixtures: { [`checks-${SHA}-fail`]: "" },
    });
    expect(r.stdout).toContain("::warning::skipping pull request #7");
    expect(creates(env)).toHaveLength(1);
    expect(body(env, 1).body).toContain("pr=9");
    expect(writes(env).some((l) => l.includes("issues/50"))).toBe(false);
    leaksNothing(r);
  });

  test("every armed PR failing to read exits 1", () => {
    const { env } = sweepWith({ pulls: [makePr(), pr9()], fixtures: { [`checks-${SHA}-fail`]: "", [`checks-${SHA_D}-fail`]: "" } }, [], {}, 1);
    expect(writes(env)).toEqual([]);
  });

  // Each `extra` is a usage error (exit 2) that reaches no gh call.
  function usageErrors(extras) {
    const env = setup();
    for (const extra of extras) expect(runCli(env, extra).status, extra.join(" ")).toBe(2);
    return env;
  }

  test("an empty or non-numeric --grace-minutes or --stall-minutes is a usage error (exit 2)", () => {
    const env = usageErrors([["--grace-minutes", ""], ["--grace-minutes", "abc"], ["--stall-minutes", ""], ["--stall-minutes", "-5"], ["--stall-minutes"]]);
    expect(writes(env)).toEqual([]);
  });

  test("held, test, draft and unarmed PRs cost no per-PR API call", () => {
    const mk = (n, over) => makePr({ number: n, ...head(`cms/p${n}`, String(n).repeat(40).slice(0, 40)), ...over });
    const pulls = [mk(1, { labels: [{ name: "on-hold" }] }), mk(2, { labels: [{ name: "automated-test" }] }), mk(3, { draft: true }), mk(4, { auto_merge: null })];
    const { env } = sweepWith({ pulls });
    const calls = argv(env).filter(Boolean);
    expect(calls.filter((l) => /check-runs|git\/ref|\/files|rules\/branches|api repos\/o\/r$/.test(l))).toEqual([]);
    expect(calls).toHaveLength(3);
    expect(calls[0]).toContain("repos/o/r/pulls?state=open");
    expect(calls[1]).toContain("repos/o/r/issues?state=open");
    expect(calls[2]).toContain("repos/o/r/issues?state=closed");
  });

  test("every open issue is listed however old; closed ones only from the last 14 days", () => {
    // An alert on a pull request stuck for weeks must still be found, or the
    // sweep opens a duplicate and never closes the original.
    const { env } = once("dry", () => sweepWith({}, ["--dry-run"]));
    const calls = argv(env).filter((l) => l.includes("repos/o/r/issues?"));
    expect(calls).toHaveLength(2);
    const open = calls.find((l) => l.includes("state=open"));
    const closed = calls.find((l) => l.includes("state=closed"));
    expect(open).toContain("labels=publish-stuck");
    expect(open).not.toContain("since=");
    expect(closed).toContain("labels=publish-stuck");
    expect(closed).toContain("since=2026-11-05T12%3A00%3A00.000Z");
  });

  test("--follow-up-minutes is bounded so it cannot outlast the job", () => {
    usageErrors([["--dry-run", "--follow-up-minutes", "1,2,3,4,5"], ["--dry-run", "--follow-up-minutes", "5,26"]]);
    sweepWith({}, ["--dry-run", "--follow-up-minutes", "5,16,25"]);
  });

  test("assignees typed with spaces are accepted", () => {
    expect(body(sweepWith({}, ["--assignees", "alice, bob"]).env, 1).assignees).toEqual(["alice", "bob"]);
  });

  test("a closed issue for the same head sha means no new issue", () => {
    const { env } = sweepWith({ openIssues: [bot(50, `<!-- publish-watchdog:pr=7 sha=${SHA} -->`, "closed")] });
    expect(writes(env)).toEqual([]);
  });

  test("assignees are sent on create when valid", () => {
    expect(body(sweepWith({}, ["--assignees", "octo-cat,hubot"]).env, 1).assignees).toEqual(["octo-cat", "hubot"]);
  });

  test("invalid assignees are a warning and no assignees, never a failed alert", () => {
    const { env, r } = sweepWith({}, ["--assignees", "bad login,$(x)"]);
    expect(r.stdout).toContain("::warning::");
    expect(body(env, 1).assignees).toBeUndefined();
    expect(creates(env)).toHaveLength(1);
  });

  test("a 422 with assignees retries once without assignees and KEEPS the work label", () => {
    const { env } = sweepWith({ fixtures: { "issue-fail-assigned": "" } }, ["--assignees", "nobody-here"]);
    expect(creates(env)).toHaveLength(2);
    expect(body(env, 2).assignees).toBeUndefined();
    expect(body(env, 2).labels).toEqual(["publish-stuck", "agent-ready"]);
  });

  test("a 422 that survives dropping the assignees then drops the work label too", () => {
    const { env } = sweepWith({ fixtures: { "issue-fail-assigned": "", "issue-fail-labelled": "" } }, ["--assignees", "nobody-here"]);
    expect(creates(env)).toHaveLength(3);
    expect(body(env, 2).labels).toEqual(["publish-stuck", "agent-ready"]);
    expect(body(env, 3).labels).toEqual(["publish-stuck"]);
  });

  test("follow-ups re-run the sweep while a publish is in flight (0,0 means two extra passes, no real wait)", () => {
    expect(sweeps(sweepWith(inFlight, ["--follow-up-minutes", "0,0"]).env)).toHaveLength(3);
  });

  test("nothing in flight: one pass even with follow-ups configured", () => {
    const env = setup();
    runCli(env, ["--follow-up-minutes", "0,0"]);
    expect(sweeps(env)).toHaveLength(1);
  });

  test("--dry-run never sleeps: one pass even while in flight", () => {
    expect(sweeps(sweepWith(inFlight, ["--dry-run", "--follow-up-minutes", "5,16"]).env)).toHaveLength(1);
  });

  test("a non-numeric --follow-up-minutes is a usage error (exit 2)", () => {
    const env = usageErrors([["--follow-up-minutes", "5,abc"], ["--follow-up-minutes", "-1"], ["--follow-up-minutes"]]);
    expect(argv(env).filter(Boolean)).toEqual([]);
  });

  test("a list failure exits 1 without echoing the response body", () => {
    const { env, r } = sweepWith({ fixtures: { "fail-pulls": "" } }, [], {}, 1);
    expect(r.stderr).toContain("::error::");
    expect(r.stderr).toContain("500");
    leaksNothing(r);
    expect(writes(env)).toEqual([]);
  });

  test.describe("CLI self-alert email with a stub gh and a stub GitHub App mint", () => {
    const MINTED = "minted-token-for-tests";
    const KEY = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" });
    const KEY_LINE = KEY.split("\n")[1];
    const DISPATCH = "repos/a/alerts/actions/workflows/send-self-alert.yml/dispatches";
    const ISSUE_99_COMMENT = ["job-token", "key=", "repos/o/r/issues/99/comments"];

    // The mint (scripts/mint-app-token.js, run as a child) calls `fetch`; a
    // preload replaces it, logs each request, and answers like GitHub. A
    // `mint-fail` fixture holds the status to refuse with. Like sweepWith, with
    // the email configured (`over` overrides its env) and the stub preloaded.
    function withEmail(setupOpts = {}, extra = [], over = {}, status = 0) {
      const env = setup(setupOpts);
      const preload = path.join(env.dir, "stub-fetch.js");
      const tmp = path.join(env.dir, "tmp");
      fs.mkdirSync(tmp, { recursive: true });
      fs.writeFileSync(
        preload,
        `const fs = require("node:fs");
globalThis.fetch = async (url, init = {}) => {
  const auth = String((init.headers || {}).authorization || "");
  const jwt = /^Bearer ([\\w-]+)\\.([\\w-]+)\\.([\\w-]+)$/.exec(auth);
  fs.appendFileSync(${JSON.stringify(path.join(env.log, "fetch.log"))}, JSON.stringify({
    url: String(url),
    method: init.method || "GET",
    body: init.body ? JSON.parse(init.body) : null,
    iss: jwt ? JSON.parse(Buffer.from(jwt[2], "base64url").toString()).iss : null,
  }) + "\\n");
  const fail = ${JSON.stringify(path.join(env.dir, "fix", "mint-fail"))};
  if (fs.existsSync(fail)) return new Response("SECRET-RESPONSE-BODY", { status: Number(fs.readFileSync(fail, "utf8")) });
  return /access_tokens/.test(String(url))
    ? new Response(JSON.stringify({ token: ${JSON.stringify(MINTED)} }), { status: 201 })
    : new Response('{"id":42}', { status: 200 });
};\n`,
      );
      const r = runCli(env, extra, {
        GH_TOKEN: "job-token",
        SELF_ALERT_APP_ID: "Iv1.test",
        SELF_ALERT_APP_PRIVATE_KEY: KEY,
        SELF_ALERT_REPO: "a/alerts",
        GITHUB_API_URL: "https://api.example.com",
        NODE_OPTIONS: `--require ${preload}`,
        TMPDIR: tmp,
        ...over,
      });
      expect(r.status, `${r.stdout}${r.stderr}`).toBe(status);
      return { env, r };
    }
    const lines = (env, file) => logged(env, file).split("\n").filter(Boolean);
    const calls = (env) => lines(env, "tokens.log").map((l) => l.split("|"));
    const alertCalls = (env) => calls(env).filter(([, , ep]) => ep.startsWith("repos/a/"));
    const alertEndpoints = (env) => alertCalls(env).map(([, , ep]) => ep);
    const mints = (env) => lines(env, "fetch.log").map((l) => JSON.parse(l));
    const bodies = (env) =>
      fs
        .readdirSync(env.log)
        .filter((f) => f.startsWith("body-"))
        .sort((a, b) => Number(a.slice(5, -5)) - Number(b.slice(5, -5)))
        .map((f) => JSON.parse(fs.readFileSync(path.join(env.log, f), "utf8")));
    const notSentNotes = (env) => bodies(env).filter((b) => typeof b.body === "string" && b.body.includes("was not sent"));
    const tmpIsEmpty = (env) => expect(fs.readdirSync(path.join(env.dir, "tmp"))).toEqual([]);
    const noSecrets = (r) => {
      const out = r.stdout + r.stderr;
      expect(out).not.toContain(KEY_LINE);
      expect(out).not.toContain("SECRET-RESPONSE-BODY");
      expect(out.split(MINTED).length - 1).toBeLessThanOrEqual(1);
    };
    // The issue opened and no email went out.
    const openedWithoutEmail = (env, mintCount = 0) => {
      expect(creates(env)).toHaveLength(1);
      expect(mints(env)).toHaveLength(mintCount);
    };
    const defaultEmailRun = () => once("email", () => withEmail());

    test("a new issue mints one narrowed token, reads the default branch, then dispatches the workflow with the fixed text", () => {
      const { env, r } = defaultEmailRun();
      expect(creates(env)).toHaveLength(1);
      expect(mints(env)).toEqual([
        { url: "https://api.example.com/repos/a/alerts/installation", method: "GET", body: null, iss: "Iv1.test" },
        {
          url: "https://api.example.com/app/installations/42/access_tokens",
          method: "POST",
          body: { permissions: { actions: "write" }, repositories: ["alerts"] },
          iss: "Iv1.test",
        },
      ]);
      expect(alertEndpoints(env)).toEqual(["repos/a/alerts", DISPATCH]);
      expect(argv(env).filter((l) => l.includes(DISPATCH))).toEqual([`api ${DISPATCH} -X POST --input -`]);
      expect(bodies(env).find((b) => b.inputs)).toEqual({ ref: "trunk", inputs: renderSelfAlert({ repo: "o/r", prNumber: 7, issueNumber: 99 }) });
      expect(r.stdout).toContain("self-alert email requested for pull request #7");
      // The issue comes first: the email links to it.
      const order = calls(env).map(([, , ep]) => ep);
      expect(order.indexOf("repos/o/r/issues")).toBeLessThan(order.indexOf("repos/a/alerts"));
      // The private file the mint wrote the token to is gone.
      tmpIsEmpty(env);
    });

    test("the minted token is used for the two alert calls only, masked once, and the key reaches no gh call", () => {
      const { env, r } = defaultEmailRun();
      const all = calls(env);
      expect(all.length).toBeGreaterThan(4);
      for (const [token, key, ep] of all) {
        expect(token, ep).toBe(ep.startsWith("repos/a/") ? MINTED : "job-token");
        expect(key, ep).toBe("key=");
      }
      // Once, and only as the runner's mask command, before the dispatch line.
      expect(r.stdout.split(MINTED)).toHaveLength(2);
      expect(r.stdout).toContain(`::add-mask::${MINTED}\n`);
      expect(r.stdout.indexOf("::add-mask::")).toBeLessThan(r.stdout.indexOf("self-alert email requested"));
      expect(r.stderr).not.toContain(MINTED);
      expect(logged(env, "argv.log")).not.toContain(MINTED);
      expect(logged(env, "argv.log")).not.toContain(KEY_LINE);
      noSecrets(r);
    });

    test("the email text carries nothing the pull request author chose", () => {
      const hostile = makePr({ title: "TITLE-FROM-AUTHOR", ...head("cms/posts/BRANCH-FROM-AUTHOR", SHA) });
      const sent = JSON.stringify(bodies(withEmail({ pulls: [hostile] }).env).find((b) => b.inputs));
      expect(sent).toContain("pull request #7");
      for (const bad of ["TITLE-FROM-AUTHOR", "BRANCH-FROM-AUTHOR", "build"]) expect(sent).not.toContain(bad);
    });

    test("--dry-run, an issue that already exists, and a failed issue create mint nothing and send no email", () => {
      const dry = withEmail({}, ["--dry-run"]).env;
      const existing = withEmail({ openIssues: [bot(50, `<!-- publish-watchdog:pr=7 sha=${SHA} -->`)] }).env;
      expect(creates(existing)).toEqual([]);
      const failed = withEmail({ fixtures: { "issue-fail": "502" } }, [], {}, 1).env;
      for (const env of [dry, existing, failed]) {
        expect(mints(env)).toEqual([]);
        expect(alertCalls(env)).toEqual([]);
      }
    });

    test("with any of the three values missing the issue still opens, nothing is minted, and one notice says why", () => {
      for (const missing of ["SELF_ALERT_APP_ID", "SELF_ALERT_APP_PRIVATE_KEY", "SELF_ALERT_REPO"]) {
        const { env, r } = withEmail({}, [], { [missing]: "" });
        openedWithoutEmail(env);
        expect(alertCalls(env)).toEqual([]);
        expect(r.stdout.match(/::notice::Self-alert email is off/g), missing).toHaveLength(1);
        noSecrets(r);
      }
    });

    test("with no configuration at all the run says nothing about email", () => {
      const { env, r } = once("default", () => sweepWith());
      expect(creates(env)).toHaveLength(1);
      expect(alertCalls(env)).toEqual([]);
      expect(r.stdout + r.stderr).not.toMatch(/self-alert/i);
    });

    test("a malformed repository value is a warning, no mint and no alert call", () => {
      const { env, r } = withEmail({}, [], { SELF_ALERT_REPO: "a/alerts/../../o/r" });
      openedWithoutEmail(env);
      expect(calls(env).every(([token]) => token === "job-token")).toBe(true);
      expect(r.stdout).toContain("::warning::SELF_ALERT_REPO is not an <owner>/<name> repository");
    });

    test("a refused mint (the App is not installed there) never fails the sweep: a status-only warning and a comment on the issue", () => {
      const { env, r } = withEmail({ fixtures: { "mint-fail": "404" } });
      openedWithoutEmail(env, 1);
      expect(alertCalls(env)).toEqual([]);
      expect(r.stdout).toContain("::warning::The self-alert email for pull request #7 was not sent: minting the email token failed (status 404).");
      expect(r.stdout).not.toContain("::error::");
      expect(notSentNotes(env)[0].body).toContain("minting the email token failed (status 404)");
      expect(calls(env).filter(([, , ep]) => ep === "repos/o/r/issues/99/comments")).toEqual([ISSUE_99_COMMENT]);
      tmpIsEmpty(env);
      noSecrets(r);
    });

    test("a key that is not a key is the same soft failure, and its text is never printed", () => {
      const { env, r } = withEmail({}, [], { SELF_ALERT_APP_PRIVATE_KEY: "NOT-A-PEM-BUT-PRIVATE" });
      openedWithoutEmail(env);
      expect(r.stdout).toContain("minting the email token failed (status unknown)");
      expect(r.stdout + r.stderr).not.toContain("NOT-A-PEM-BUT-PRIVATE");
      expect(JSON.stringify(bodies(env))).not.toContain("NOT-A-PEM-BUT-PRIVATE");
    });

    test("a rejected dispatch never fails the sweep: a status-only warning, and a comment on the issue with the job's own token", () => {
      const { env, r } = withEmail({ fixtures: { "dispatch-fail": "" } });
      expect(creates(env)).toHaveLength(1);
      expect(r.stdout).toContain("::warning::The self-alert email for pull request #7 was not sent: requesting the self-alert email failed (status 401");
      expect(calls(env).filter(([, , ep]) => ep === "repos/o/r/issues/99/comments")).toEqual([ISSUE_99_COMMENT]);
      const note = notSentNotes(env)[0];
      expect(note.body).toContain("status 401");
      expect(note.body).not.toContain("SECRET-RESPONSE-BODY");
      expect(note.body).not.toContain(MINTED);
      noSecrets(r);
    });

    test("an unreadable alert repository, or one with no default branch, sends nothing and still exits 0", () => {
      for (const [fixtures, says] of [[{ "alert-repo-fail": "" }, "status 404"], [{ "alert-repo.json": {} }, "has no default branch"]]) {
        const { env, r } = withEmail({ fixtures });
        expect(alertEndpoints(env)).toEqual(["repos/a/alerts"]);
        expect(r.stdout).toContain(says);
      }
    });

    test("when the comment about an unsent email also fails, the sweep still exits 0", () => {
      const { r } = withEmail({ fixtures: { "dispatch-fail": "", "comment-fail": "" } });
      expect(r.stdout.match(/::warning::/g)).toHaveLength(2);
      noSecrets(r);
    });

    test("a refused mint is not tried again for the next issue in the same run: one attempt, two warnings, two comments", () => {
      const { env, r } = withEmail({ pulls: [makePr(), pr9()], fixtures: { "mint-fail": "503" } });
      expect(creates(env)).toHaveLength(2);
      expect(mints(env)).toHaveLength(1);
      expect(alertCalls(env)).toEqual([]);
      expect(r.stdout.match(/was not sent: minting the email token failed \(status 503\)\./g)).toHaveLength(2);
      expect(notSentNotes(env)).toHaveLength(2);
      noSecrets(r);
    });

    test("two new issues in one run: one mint, two emails", () => {
      const { env, r } = withEmail({ pulls: [makePr(), pr9()] });
      expect(creates(env)).toHaveLength(2);
      expect(mints(env)).toHaveLength(2);
      expect(alertCalls(env).filter(([, , ep]) => ep === DISPATCH)).toHaveLength(2);
      const numbers = bodies(env).filter((b) => b.inputs).map((b) => /pull request #(\d+)/.exec(b.inputs.subject)[1]);
      expect(numbers.sort()).toEqual(["7", "9"]);
      noSecrets(r);
    });
  });
});

test.describe("renderSelfAlert and readSelfAlertConfig", () => {
  test("the subject names the site and pull request and ends with the routine and the issue link", () => {
    const { subject, body } = renderSelfAlert({ repo: "o/r", prNumber: 7, issueNumber: 99 });
    expect(subject).toBe('Publish stuck on o/r: pull request #7 has not gone live, via "Publish watchdog" https://github.com/o/r/issues/99');
    expect(subject).not.toContain("\n");
    expect(body).toContain("https://github.com/o/r/issues/99");
    expect(body).toContain("https://github.com/o/r/pull/7");
    expect(body.length).toBeLessThan(4000);
  });

  test("a repository name too long for the 200-character cap falls back to a subject that still fits and still links", () => {
    const repo = `${"o".repeat(39)}/${"r".repeat(60)}`;
    const { subject } = renderSelfAlert({ repo, prNumber: 123456, issueNumber: 123457 });
    expect(subject.length).toBeLessThanOrEqual(200);
    expect(subject).toBe(`Publish stuck: pull request #123456, via "Publish watchdog" https://github.com/${repo}/issues/123457`);
  });

  test("the longest repository name GitHub allows still gets a subject that fits; the links stay in the body", () => {
    const repo = `${"o".repeat(39)}/${"r".repeat(100)}`;
    const { subject, body } = renderSelfAlert({ repo, prNumber: 123456, issueNumber: 123457 });
    expect(subject).toBe('Publish stuck: pull request #123456, via "Publish watchdog"');
    expect(body).toContain(`https://github.com/${repo}/issues/123457`);
    expect(body).toContain(`https://github.com/${repo}/pull/123456`);
    expect(body.length).toBeLessThan(4000);
  });

  test("the script's --repo still accepts what it accepted before the email step (an owner with a dot or underscore)", () => {
    // Past the --repo check (exit 1) and on to the next usage error (exit 2).
    expect(spawnSync(process.execPath, [SCRIPT, "--repo", "a_b.c/r", "--grace-minutes", "x"], { encoding: "utf8" }).status).toBe(2);
  });

  test("the email is on only with all three values, and the key leaves the environment either way", () => {
    const all = { SELF_ALERT_APP_ID: " Iv1.x ", SELF_ALERT_APP_PRIVATE_KEY: "KEY-TEXT", SELF_ALERT_REPO: " a/alerts " };
    expect(readSelfAlertConfig({ ...all })).toEqual({ selfAlert: { appId: "Iv1.x", privateKey: "KEY-TEXT", repo: "a/alerts" }, note: null });
    const env = { ...all };
    readSelfAlertConfig(env);
    expect(env.SELF_ALERT_APP_PRIVATE_KEY).toBeUndefined();

    expect(readSelfAlertConfig({})).toEqual({ selfAlert: null, note: null });
    for (const missing of Object.keys(all)) {
      for (const partial of [{ ...all, [missing]: "" }, { [missing]: all[missing] }]) {
        const got = readSelfAlertConfig(partial);
        expect(got.selfAlert, missing).toBeNull();
        expect(got.note, missing).toMatch(/^::notice::Self-alert email is off/);
        expect(got.note).not.toContain("KEY-TEXT");
        expect(partial.SELF_ALERT_APP_PRIVATE_KEY).toBeUndefined();
      }
    }
    // A managed user's login carries an underscore; dots are fine in a name.
    for (const repo of ["a_b/alerts", "a-b/al.er_ts", "A/.github"]) {
      expect(readSelfAlertConfig({ ...all, SELF_ALERT_REPO: repo }).selfAlert.repo, repo).toBe(repo);
    }
    for (const repo of ["alerts", "a/alerts/x", "a/al erts", "https://github.com/a/alerts", "a/alerts?x=1", "../a", "a/..", "a/.", "-a/alerts", "_a/alerts"]) {
      const got = readSelfAlertConfig({ ...all, SELF_ALERT_REPO: repo });
      expect(got.selfAlert, repo).toBeNull();
      expect(got.note, repo).toMatch(/^::warning::/);
    }
  });
});

test.describe("knock gate: is a sweep already waiting to start", () => {
  const sweepRun = (status, minutesAgo = 1, event = "repository_dispatch") => ({ status, event, created_at: iso(minutesAgo) });
  const ask = (runs, over = {}) => decideKnock({ runs, nowMs: NOW, ...over });

  const TABLE = [
    ["no runs", [], true, 0],
    ["a recent pending sweep", [sweepRun("pending")], false, 1],
    ["a recent queued sweep", [sweepRun("queued")], false, 1],
    ["a recent requested sweep", [sweepRun("requested")], false, 1],
    ["a recent waiting sweep", [sweepRun("waiting")], false, 1],
    ["a pending scheduled sweep", [sweepRun("pending", 1, "schedule")], false, 1],
    ["two waiting sweeps", [sweepRun("pending"), sweepRun("queued", 3)], false, 2],
    ["a waiting sweep behind one in progress", [sweepRun("in_progress", 6), sweepRun("pending", 2)], false, 1],
    ["a pending sweep exactly 45 minutes old", [sweepRun("pending", 45)], false, 1],
    ["a pending sweep older than 45 minutes", [sweepRun("pending", 46)], true, 0],
    ["a pending sweep dated far in the future", [sweepRun("pending", -46)], true, 0],
    ["only a sweep in progress", [sweepRun("in_progress")], true, 0],
    ["only completed sweeps", [sweepRun("completed"), sweepRun("completed", 9)], true, 0],
    ["a pending manual sweep, which may be a dry run", [sweepRun("pending", 1, "workflow_dispatch")], true, 0],
    ["a pending run with no event", [{ status: "pending", created_at: iso(1) }], true, 0],
    ["a pending run with no timestamp", [{ status: "pending", event: "schedule" }], true, 0],
    ["a pending run with an unparseable timestamp", [{ status: "pending", event: "schedule", created_at: "soon" }], true, 0],
    ["a pending run with a numeric timestamp", [{ status: "pending", event: "schedule", created_at: NOW }], true, 0],
    ["entries that are not objects", [null, "pending", 7], true, 0],
  ];
  for (const [label, runs, knock, waiting] of TABLE) {
    test(`${label} -> knock ${knock}`, () => {
      expect(ask(runs)).toEqual({ knock, waiting });
    });
  }

  test("anything that is not a list of runs, or no usable clock, answers knock", () => {
    for (const runs of [undefined, null, {}, "pending", 3]) expect(ask(runs)).toEqual({ knock: true, waiting: 0 });
    expect(ask([sweepRun("pending")], { nowMs: NaN })).toEqual({ knock: true, waiting: 0 });
    expect(ask([sweepRun("pending")], { nowMs: undefined })).toEqual({ knock: true, waiting: 0 });
    expect(decideKnock()).toEqual({ knock: true, waiting: 0 });
  });

  test("the age bound is 45 minutes, past the 30 a sweep job may hold the group, and can be passed", () => {
    expect(KNOCK_MAX_AGE_MS).toBe(45 * 60000);
    const sweepReusable = parseYaml(fs.readFileSync(REUSABLE, "utf8"));
    expect(KNOCK_MAX_AGE_MS).toBeGreaterThan(sweepReusable.jobs.sweep["timeout-minutes"] * 60000);
    expect(ask([sweepRun("pending", 10)], { maxAgeMs: 5 * 60000 })).toEqual({ knock: true, waiting: 0 });
  });

  function cli(content, args = ["--now", new Date(NOW).toISOString()]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "knock-gate-"));
    const file = path.join(dir, "runs.json");
    if (content !== null) fs.writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
    const r = spawnSync(process.execPath, [GATE_SCRIPT, file, ...args], { encoding: "utf8" });
    fs.rmSync(dir, { recursive: true, force: true });
    return r;
  }

  test("the CLI prints one line, `<knock> <waiting>`, and always exits 0", () => {
    const waiting = cli({ total_count: 2, workflow_runs: [sweepRun("pending"), sweepRun("in_progress", 4)] });
    expect([waiting.status, waiting.stdout]).toEqual([0, "false 1\n"]);
    const none = cli({ total_count: 1, workflow_runs: [sweepRun("in_progress")] });
    expect([none.status, none.stdout]).toEqual([0, "true 0\n"]);
  });

  test("the CLI answers knock on a missing file, bad JSON, an error body or an unparseable --now, and prints nothing from the file", () => {
    for (const r of [
      cli(null),
      cli('{"workflow_runs": [SECRET-RESPONSE-BODY'),
      cli({ message: "SECRET-RESPONSE-BODY" }),
      cli({ workflow_runs: [sweepRun("pending")] }, ["--now", "SECRET-RESPONSE-BODY"]),
      cli({ workflow_runs: [sweepRun("pending")] }, ["--now"]),
    ]) {
      expect([r.status, r.stdout]).toEqual([0, "true 0\n"]);
      expect(r.stdout + r.stderr).not.toContain("SECRET-RESPONSE-BODY");
    }
  });
});

test.describe("workflow files", () => {
  const SIGNAL_REUSABLE = path.join(ROOT, ".github/workflows/publish-watchdog-signal.yml");
  // Named `-knock`, not `-signal`: the rename is how the bump retires the
  // v0.1.182 caller (whose body held a wrong `if`) and seeds this one.
  const SIGNAL_CALLER = path.join(CALLER_DIR, "publish-watchdog-knock.yml");
  const read = (f) => fs.readFileSync(f, "utf8");
  const sweepReusable = parseYaml(read(REUSABLE));
  const sweepCaller = parseYaml(read(CALLER));
  const signalReusableText = read(SIGNAL_REUSABLE);
  const signalReusable = parseYaml(signalReusableText);
  const signalCallerText = read(SIGNAL_CALLER);
  const signalCaller = parseYaml(signalCallerText);
  const checkoutsOf = (job) => job.steps.filter((st) => String(st.uses || "").startsWith("actions/checkout"));
  const RELEASE_PIN = (file) => new RegExp(`^Adam-S-Daniel/cms-platform/\\.github/workflows/${file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}@v\\d+\\.\\d+\\.\\d+$`);

  test("neither sweep file declares pull_request or workflow_run", () => {
    for (const w of [sweepCaller, sweepReusable]) {
      expect(Object.keys(w.on)).not.toContain("pull_request");
      expect(Object.keys(w.on)).not.toContain("workflow_run");
    }
  });

  test("sweep caller triggers are exactly repository_dispatch and workflow_dispatch, its cron in scheduler.yml", () => {
    expect(Object.keys(sweepCaller.on).sort()).toEqual(["repository_dispatch", "workflow_dispatch"]);
    expect(sweepCaller.on.repository_dispatch.types).toEqual(["publish-watchdog"]);
    expect(exampleSchedulerCrons("publish-watchdog.yml")[0]).toMatch(/^([1-9]|[1-5][0-9]) \*\/6 \* \* \*$/);
    expect(sweepCaller.on.workflow_dispatch.inputs.dry_run.type).toBe("string");
    expect(sweepCaller.jobs.sweep.with.dry_run).toContain("fromJSON(inputs.dry_run)");
    expect(sweepCaller["run-name"]).toContain("github.event_name");
  });

  test("sweep caller passes the assignees variable and no site-specific literal", () => {
    expect(sweepCaller.jobs.sweep.with.assignees).toBe("${{ vars.PUBLISH_ALERT_ASSIGNEES }}");
  });

  test("the email App key is optional, passed by name, and reaches only the sweep step's environment", () => {
    expect(sweepReusable.on.workflow_call.secrets).toEqual({ self_alert_app_private_key: { required: false } });
    // By name, never `secrets: inherit` (a string), and from one site secret.
    expect(sweepCaller.jobs.sweep.secrets).toEqual({ self_alert_app_private_key: "${{ secrets.SELF_ALERT_APP_PRIVATE_KEY }}" });
    const holders = sweepReusable.jobs.sweep.steps.filter((st) => JSON.stringify(st).includes("secrets."));
    expect(holders.map((st) => st.name)).toEqual(["Look for stuck publishes"]);
    // The job's own token stays the default credential; the script mints and
    // uses the App token itself. No value is ever an argument.
    expect(holders[0].env).toMatchObject({
      SELF_ALERT_APP_PRIVATE_KEY: "${{ secrets.self_alert_app_private_key }}",
      SELF_ALERT_APP_ID: "${{ vars.SELF_ALERT_APP_ID }}",
      SELF_ALERT_REPO: "${{ vars.SELF_ALERT_REPO }}",
      GH_TOKEN: "${{ github.token }}",
    });
    expect(holders[0].run).not.toContain("SELF_ALERT");
    // Exactly one reference in the whole job, and none at job or workflow level.
    expect(JSON.stringify(sweepReusable.jobs).match(/secrets\./g)).toHaveLength(1);
    expect(sweepReusable.jobs.sweep.env).toBeUndefined();
    expect(sweepReusable.env).toBeUndefined();
    // The script runs the platform's minter as a child, so both are fetched.
    expect(checkoutsOf(sweepReusable.jobs.sweep)[0].with["sparse-checkout"].trim().split("\n").sort()).toEqual([
      "e2e/public-content.js",
      "scripts/mint-app-token.js",
      "scripts/publish-watchdog.js",
    ]);
    expect(fs.existsSync(path.join(ROOT, "scripts/mint-app-token.js"))).toBe(true);
  });

  test("sweep caller serializes sweeps and never cancels one mid-write", () => {
    expect(sweepCaller.concurrency).toEqual({ group: "publish-watchdog", "cancel-in-progress": false });
    expect(sweepCaller.jobs.sweep.if).toBeUndefined();
  });

  test("sweep caller calls the reusable at a release tag and its permissions cover the reusable's", () => {
    expect(sweepCaller.jobs.sweep.uses).toMatch(RELEASE_PIN("publish-watchdog.yml"));
    expect(sweepCaller.permissions).toEqual(sweepReusable.permissions);
  });

  test("sweep reusable: five permissions, one job named sweep, no mode or watch inputs, persist-credentials false", () => {
    expect(sweepReusable.permissions).toEqual({ contents: "read", "pull-requests": "read", checks: "read", statuses: "read", issues: "write" });
    expect(Object.keys(sweepReusable.on)).toEqual(["workflow_call"]);
    expect(Object.keys(sweepReusable.jobs)).toEqual(["sweep"]);
    expect(sweepReusable.jobs.sweep["timeout-minutes"]).toBe(30);
    const i = sweepReusable.on.workflow_call.inputs;
    expect(Object.keys(i).sort()).toEqual(["assignees", "dry_run", "follow_up_minutes", "grace_minutes", "issue_label", "stall_minutes", "work_label"]);
    const defaults = Object.fromEntries(Object.entries(i).map(([k, v]) => [k, v.default]));
    expect(defaults).toMatchObject({ grace_minutes: "3", stall_minutes: "60", follow_up_minutes: "5,16", assignees: "", issue_label: "publish-stuck", work_label: "agent-ready" });
    expect(i.dry_run.type).toBe("boolean");
    expect(checkoutsOf(sweepReusable.jobs.sweep)[0].with["persist-credentials"]).toBe(false);
  });

  test("signal caller declares only workflow_run, names real examples/site callers, read-only token, one named secret", () => {
    expect(Object.keys(signalCaller.on)).toEqual(["workflow_run"]);
    expect(signalCaller.on.workflow_run.types).toEqual(["completed"]);
    const byName = new Map();
    for (const f of fs.readdirSync(CALLER_DIR)) {
      const doc = parseYaml(read(path.join(CALLER_DIR, f)));
      byName.set(doc.name, doc);
    }
    const names = signalCaller.on.workflow_run.workflows;
    for (const n of names) expect(byName.has(n), `no examples/site caller is named ${n}`).toBe(true);
    for (const n of names.filter((x) => x !== "Deploy to Production")) {
      expect(Object.keys(byName.get(n).on), `${n} must trigger on pull_request`).toContain("pull_request");
    }
    expect(names).toContain("Deploy to Production");
    expect(names.length).toBeGreaterThanOrEqual(10);
    expect(signalCaller.permissions).toEqual({ contents: "read" });
    const job = signalCaller.jobs.signal;
    expect(job.with).toBeUndefined();
    expect(job.secrets).toEqual({ app_private_key: "${{ secrets.CMS_AUTOMATION_APP_PRIVATE_KEY }}" });
    expect(signalCallerText).not.toContain("secrets: inherit");
    expect(job.uses).toMatch(RELEASE_PIN("publish-watchdog-signal.yml"));
  });

  test("the decision lives in the reusable, not the caller: a release can correct it only there", () => {
    // A bump re-pins an existing caller and never rewrites its body.
    expect(signalCaller.jobs.signal.if, "the thin caller has no `if`").toBeUndefined();
    expect(fs.existsSync(path.join(CALLER_DIR, "publish-watchdog-signal.yml")), "the v0.1.182 caller name is retired").toBe(false);
    const cond = String(signalReusable.jobs.signal.if);
    for (const part of [
      "github.event_name == 'workflow_run'",
      "head_repository.full_name == github.repository",
      "workflow_run.event == 'pull_request'",
      "startsWith(github.event.workflow_run.head_branch, 'cms/')",
      ...["failure", "timed_out", "startup_failure", "cancelled"].map((c) => `"${c}"`),
      "github.event.workflow.path == '.github/workflows/deploy-production.yml'",
      "conclusion == 'success'",
    ]) {
      expect(cond).toContain(part);
    }
    // `workflow_run.name` is the run's DISPLAY TITLE (the workflow's
    // `run-name`), not the workflow's name; comparing it shipped two dead
    // branches in v0.1.182. Nothing here may read it, the run-name included.
    expect(cond).not.toContain("workflow_run.name");
    expect(String(signalCaller["run-name"])).not.toContain("workflow_run.name");
  });

  test("signal reusable: no issues or pull-requests write, persist-credentials false, sparse list exactly the two scripts it runs, contents=write narrowed to the repository", () => {
    expect(signalReusable.permissions).toEqual({ contents: "read" });
    expect(signalReusableText).not.toContain("issues: write");
    expect(signalReusableText).not.toContain("pull-requests: write");
    expect(Object.keys(signalReusable.jobs)).toEqual(["signal"]);
    expect(signalReusable.jobs.signal["timeout-minutes"]).toBe(5);
    const checkouts = checkoutsOf(signalReusable.jobs.signal);
    expect(checkouts).toHaveLength(1);
    expect(checkouts[0].with["persist-credentials"]).toBe(false);
    const sparse = checkouts[0].with["sparse-checkout"].trim().split("\n").map((l) => l.trim());
    expect(sparse).toEqual(["scripts/mint-app-token.js", "scripts/publish-watchdog-knock-gate.js"]);
    for (const file of sparse) expect(fs.existsSync(path.join(ROOT, file)), `${file} exists`).toBe(true);
    const mint = signalReusable.jobs.signal.steps.find((st) => st.id === "app");
    expect(mint.run).toContain("--permissions contents=write");
    expect(mint.run).toContain("--repositories");
    expect(mint.run).not.toMatch(/contents=write,/);
  });

  // The knock step calls `gh` twice: a GET of the sweep's recent runs with the
  // job's read-only token, then the POST with the App token. The stub answers
  // the GET from `list` (the JSON body) or `listStub` (a /bin/sh body, to fail
  // it), runs `extraStub` on the POST, and logs each call's arguments, token
  // and order. `date` is a stub too, so the gate's clock is fixed.
  const GATE_COPY = ".cms-platform/scripts/publish-watchdog-knock-gate.js";
  function runSend(extraStub = "", { list = { workflow_runs: [] }, listStub, withScript = true } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "watchdog-signal-"));
    const bin = path.join(dir, "bin");
    const log = path.join(dir, "argv.log");
    const listLog = path.join(dir, "list.log");
    const listBody = path.join(dir, "list.json");
    const calls = path.join(dir, "calls.log");
    fs.writeFileSync(listBody, typeof list === "string" ? list : JSON.stringify(list));
    if (withScript) {
      fs.mkdirSync(path.dirname(path.join(dir, GATE_COPY)), { recursive: true });
      fs.copyFileSync(GATE_SCRIPT, path.join(dir, GATE_COPY));
    }
    writeStubs(bin, {
      gh: `case " $* " in
  *" POST "*)
    echo "post \${GH_TOKEN:-none}" >> "${calls}"
    for a in "$@"; do printf '%s\\n' "$a" >> "${log}"; done
    ${extraStub}
    ;;
  *)
    echo "list \${GH_TOKEN:-none}" >> "${calls}"
    for a in "$@"; do printf '%s\\n' "$a" >> "${listLog}"; done
    ${listStub ?? `cat "${listBody}"`}
    ;;
esac`,
      date: `echo "${new Date(NOW).toISOString()}"`,
    });
    const step = signalReusable.jobs.signal.steps.find((st) => st.name === "Knock the publish watchdog sweep");
    const r = runStep(step, {
      cwd: dir,
      scratch: path.join(dir, "scratch"),
      env: { PATH: `${bin}:${process.env.PATH}`, GITHUB_REPOSITORY: "o/r", HOME: dir },
      stepEnv: { GH_TOKEN: "stub-token", READ_TOKEN: "read-token" },
    });
    const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean) : []);
    return { r, args: lines(log), listArgs: lines(listLog), calls: lines(calls) };
  }
  let sent;
  const cleanSend = () => (sent ??= runSend());

  test("the signal's send step EXECUTES with exactly one event_type field, no client_payload, POST to /dispatches", () => {
    const { r, args } = cleanSend();
    expect(r.status).toBe(0);
    expect(args.slice(0, 4)).toEqual(["api", "-X", "POST", "repos/o/r/dispatches"]);
    expect(args.filter((a) => a.startsWith("event_type="))).toEqual(["event_type=publish-watchdog"]);
    expect(args.join(" ")).not.toContain("client_payload");
    expect(args).toEqual(["api", "-X", "POST", "repos/o/r/dispatches", "-f", "event_type=publish-watchdog"]);
  });

  test("a failed dispatch is a status-only ::error:: and exit 1, never the response body", () => {
    const { r } = runSend('echo "SECRET-RESPONSE-BODY"; echo "gh: HTTP 422 SECRET-RESPONSE-BODY" >&2; exit 1');
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("::error::");
    expect(r.stdout).toContain("HTTP 422");
    expect(r.stdout + r.stderr).not.toContain("SECRET-RESPONSE-BODY");
  });

  test("the event_type the signal sends equals the types the sweep caller listens for", () => {
    const type = cleanSend().args.find((a) => a.startsWith("event_type=")).slice("event_type=".length);
    expect(sweepCaller.on.repository_dispatch.types).toEqual([type]);
  });

  // THE KNOCK GATE, executed. Each test lists the sweep's runs through the
  // stub and reads what the step then did.
  const waitingRun = (over = {}) => ({ status: "pending", event: "repository_dispatch", created_at: iso(1), ...over });
  const SENT = ["api", "-X", "POST", "repos/o/r/dispatches", "-f", "event_type=publish-watchdog"];

  test("the knock reads the sweep's runs with the job's read-only token first, then sends with the App token", () => {
    const { r, listArgs, calls } = cleanSend();
    expect(r.status).toBe(0);
    expect(calls).toEqual(["list read-token", "post stub-token"]);
    // The file it asks about is the sweep caller's own file name.
    expect(listArgs).toEqual(["api", `repos/o/r/actions/workflows/${path.basename(CALLER)}/runs?per_page=20`]);
    expect(r.stdout.trim()).toBe("Sent the publish-watchdog dispatch.");
  });

  test("a sweep already waiting to start: no dispatch, exit 0, and one line with the count and nothing else", () => {
    const { r, args, calls } = runSend("", { list: { workflow_runs: [waitingRun(), waitingRun({ status: "queued", event: "schedule" }), waitingRun({ status: "in_progress" })] } });
    expect(r.status).toBe(0);
    expect(args).toEqual([]);
    expect(calls).toEqual(["list read-token"]);
    expect(r.stdout.trim()).toBe("Skipped the publish-watchdog dispatch: 2 sweep run(s) already waiting to start.");
  });

  const STILL_KNOCKS = [
    ["only a sweep in progress (it may already have read older state)", { list: { workflow_runs: [waitingRun({ status: "in_progress" }), waitingRun({ status: "completed" })] } }],
    ["a pending sweep older than 45 minutes (one stuck run must not mute every knock)", { list: { workflow_runs: [waitingRun({ created_at: iso(46) })] } }],
    ["a pending manual sweep (it may be a dry run)", { list: { workflow_runs: [waitingRun({ event: "workflow_dispatch" })] } }],
    ["a listing that is not JSON", { list: "<html>not json" }],
    ["a listing with no workflow_runs", { list: { message: "Not Found" } }],
    ["a missing gate script, even with a sweep waiting", { list: { workflow_runs: [waitingRun()] }, withScript: false }],
  ];
  for (const [label, options] of STILL_KNOCKS) {
    test(`the knock is still sent with ${label}`, () => {
      const { r, args } = runSend("", options);
      expect(r.status).toBe(0);
      expect(args).toEqual(SENT);
      expect(r.stdout).toContain("Sent the publish-watchdog dispatch.");
    });
  }

  test("a failed read of the sweep's runs still knocks, logs the status only, and never parses the error body", () => {
    // `gh api` prints the error body to STDOUT on failure. This one is shaped
    // like a listing with a waiting sweep: parsing it would skip the knock.
    const body = JSON.stringify({ workflow_runs: [waitingRun()], message: "SECRET-RESPONSE-BODY" });
    const { r, args, calls } = runSend("", { listStub: `echo '${body}'; echo "gh: HTTP 403 SECRET-RESPONSE-BODY" >&2; exit 1` });
    expect(r.status).toBe(0);
    expect(calls).toEqual(["list read-token", "post stub-token"]);
    expect(args).toEqual(SENT);
    expect(r.stdout).toContain("::notice::Could not list the sweep's runs (HTTP 403); knocking without the gate.");
    expect(r.stdout + r.stderr).not.toContain("SECRET-RESPONSE-BODY");
  });

  test("the gate runs in the step that sends, the job's last, and the read token is the job's own", () => {
    // Knocks arrive seconds apart: a read taken before the checkout and the
    // token mint would be stale by the time of the POST.
    const steps = signalReusable.jobs.signal.steps;
    const knock = steps.at(-1);
    expect(knock.name).toBe("Knock the publish watchdog sweep");
    expect(knock.env).toEqual({ GH_TOKEN: "${{ steps.app.outputs.token }}", READ_TOKEN: "${{ github.token }}" });
    // Nothing widened for it: the workflow grant is unchanged and no job sets its own.
    expect(signalReusable.permissions).toEqual({ contents: "read" });
    expect(signalReusable.jobs.signal.permissions).toBeUndefined();
    expect(steps.filter((st) => JSON.stringify(st).includes("github.token"))).toEqual([knock]);
  });

  // Evaluate the signal caller's job `if` the way GitHub does, with a fake
  // `github` context shaped like a real `workflow_run` event: `workflow` is the
  // workflow FILE (name and path), and `workflow_run.name` is that run's
  // display title, which for a workflow with a `run-name` is NOT its name.
  const PR_TITLE = "PR #7 — Update Post “hello”";
  const WORKFLOWS = {
    editorial: { name: "CMS Editorial Workflow", path: ".github/workflows/cms-editorial-workflow.yml", title: PR_TITLE },
    e2e: { name: "E2E Tests", path: ".github/workflows/e2e-tests.yml", title: PR_TITLE },
    verify: { name: "Site verify", path: ".github/workflows/site-verify.yml", title: PR_TITLE },
    scan: { name: "Secrets scan", path: ".github/workflows/secrets-scan.yml", title: "Secrets scan" },
    deploy: { name: "Deploy to Production", path: ".github/workflows/deploy-production.yml", title: "push — main @someone" },
  };
  function signalFires({ wf, title, event = "pull_request", branch = "cms/posts/x", conclusion, head: headRepo = "o/r", workflowObject, runPath }) {
    const expression = String(signalReusable.jobs.signal.if).trim();
    const ast = acorn.parse(`(${expression})`, { ecmaVersion: "latest" });
    expect(ast.body).toHaveLength(1);
    const w = WORKFLOWS[wf];
    const context = {
      github: {
        repository: "o/r",
        event_name: "workflow_run",
        event: {
          workflow: workflowObject === undefined ? { name: w.name, path: w.path } : workflowObject,
          workflow_run: {
            name: title === undefined ? w.title : title,
            path: runPath === undefined ? w.path : runPath,
            event,
            head_branch: branch,
            conclusion,
            head_repository: { full_name: headRepo },
          },
        },
      },
      startsWith: (a, b) => String(a).startsWith(String(b)),
      contains: (a, b) => (Array.isArray(a) ? a.includes(b) : String(a).includes(String(b))),
      fromJSON: (x) => JSON.parse(x),
    };
    return Boolean(vm.runInNewContext(`(${expression})`, context, { timeout: 1000 }));
  }

  const MAIN_PUSH = { event: "push", branch: "main" };
  const FIRE = [
    ["a failure on a cms PR", { wf: "e2e", conclusion: "failure" }, true],
    ["a timeout on a cms PR", { wf: "e2e", conclusion: "timed_out" }, true],
    ["a startup failure on a cms PR", { wf: "verify", conclusion: "startup_failure" }, true],
    ["a cancellation on a cms PR", { wf: "e2e", conclusion: "cancelled" }, true],
    ["a success of a non-editorial gating workflow on a cms PR", { wf: "e2e", conclusion: "success" }, false],
    ["a skipped non-editorial gating workflow on a cms PR", { wf: "e2e", conclusion: "skipped" }, false],
    ["a success of the editorial workflow on a cms PR (Publish pressed)", { wf: "editorial", conclusion: "success" }, true],
    ["a failure of the editorial workflow on a cms PR", { wf: "editorial", conclusion: "failure" }, true],
    ["a skipped editorial workflow on a cms PR", { wf: "editorial", conclusion: "skipped" }, true],
    ["a failure on a non-cms branch", { wf: "e2e", conclusion: "failure", branch: "feat/x" }, false],
    ["the editorial workflow on a non-cms branch", { wf: "editorial", conclusion: "success", branch: "feat/x" }, false],
    ["a failure from a fork head repository", { wf: "e2e", conclusion: "failure", head: "fork/r" }, false],
    ["the editorial workflow from a fork head repository", { wf: "editorial", conclusion: "success", head: "fork/r" }, false],
    ["a failure on a push (not a pull_request run)", { wf: "e2e", conclusion: "failure", event: "push" }, false],
    ["the editorial workflow on a loop fixture branch (cms/e2e-fixture/)", { wf: "editorial", conclusion: "success", branch: "cms/e2e-fixture/seed-x-123" }, false],
    ["a failure on a loop fixture branch (cms/e2e-fixture/)", { wf: "e2e", conclusion: "failure", branch: "cms/e2e-fixture/seed-x-123" }, false],
    ["a failure on a loop fixture branch (cms/e2e/)", { wf: "e2e", conclusion: "failure", branch: "cms/e2e/some-slug" }, false],
    ["a real post whose slug merely starts with e2e", { wf: "e2e", conclusion: "failure", branch: "cms/posts/e2e-notes" }, true],
    ["a production deploy success", { wf: "deploy", conclusion: "success", ...MAIN_PUSH }, true],
    ["a production deploy failure", { wf: "deploy", conclusion: "failure", ...MAIN_PUSH }, false],
    // A display title is author-chosen text: a pull request TITLED like a
    // workflow must not be taken for that workflow.
    ["a green gating run whose title spells the editorial workflow's name", { wf: "e2e", title: "CMS Editorial Workflow", conclusion: "success" }, false],
    ["a green gating run on main whose title spells the deploy workflow's name", { wf: "scan", title: "Deploy to Production", conclusion: "success", ...MAIN_PUSH }, false],
    // The path is accepted from either object, so one missing or oddly
    // shaped field cannot silence a branch again.
    ["a deploy success when the event carries no workflow path", { wf: "deploy", conclusion: "success", ...MAIN_PUSH, workflowObject: {} }, true],
    ["a deploy success when the run's path carries a ref suffix", { wf: "deploy", conclusion: "success", ...MAIN_PUSH, runPath: ".github/workflows/deploy-production.yml@main" }, true],
    ["Publish pressed when the event carries no workflow path", { wf: "editorial", conclusion: "success", workflowObject: {} }, true],
    ["a deploy success when neither object names the deploy file", { wf: "deploy", conclusion: "success", ...MAIN_PUSH, workflowObject: {}, runPath: "dynamic/pages" }, false],
  ];
  for (const [label, ev, expected] of FIRE) {
    test(`signal if: ${label} -> ${expected}`, () => {
      expect(signalFires(ev)).toBe(expected);
    });
  }

  // The caller's `branches` filter only saves GitHub from creating a run the
  // `if` would skip, so it may never drop an event the `if` accepts.
  // Branch filters and path filters share one glob syntax and the
  // last-match-wins rule, hence `pathsMatch`.
  const triggers = (branch) => pathsMatch(branch, signalCaller.on.workflow_run.branches);

  test("the signal caller's branch filter admits every branch the reusable's if fires on", () => {
    const firing = FIRE.filter(([, , expected]) => expected);
    expect(firing.length).toBeGreaterThan(5);
    for (const [label, { branch = "cms/posts/x" }] of firing) expect(triggers(branch), label).toBe(true);
    for (const branch of ["main", "cms/ready", "cms/posts/2026-12-09-a-post", "cms/pages/about", "cms/_e2e/publish-loop"]) {
      expect(triggers(branch), branch).toBe(true);
    }
  });

  test("the signal caller's branch filter starts no run for a branch the if always skips", () => {
    for (const branch of ["feat/x", "dependabot/bundler/jekyll-4.4.2", "platform/bump-v0.1.252", "cms/e2e/some-slug", "cms/e2e-fixture/seed-x-123"]) {
      expect(triggers(branch), branch).toBe(false);
      for (const conclusion of ["success", "failure", "cancelled"]) {
        expect(signalFires({ wf: "editorial", branch, conclusion }), `${branch} ${conclusion}`).toBe(false);
      }
    }
  });

  test("the workflow files the signal's if names exist, and they are the two with a dynamic run-name", () => {
    // Each file is named twice, once per object the path is read from.
    const named = [...String(signalReusable.jobs.signal.if).matchAll(/'\.github\/workflows\/([^']+)'/g)].map((m) => m[1]);
    expect(named).toHaveLength(4);
    const paths = [...new Set(named)];
    expect(paths.sort()).toEqual(["cms-editorial-workflow.yml", "deploy-production.yml"]);
    for (const file of paths) {
      const caller = parseYaml(read(path.join(CALLER_DIR, file)));
      expect(signalCaller.on.workflow_run.workflows, `${file} is one of the workflows the signal listens to`).toContain(caller.name);
      // The reason a name comparison cannot work for them.
      expect(typeof caller["run-name"], `${file} sets a run-name`).toBe("string");
    }
  });

  test("the signal's missing-credentials path is a notice and success", () => {
    const gate = signalReusable.jobs.signal.steps.find((st) => st.id === "gate");
    for (const part of ["::notice::", "CMS_AUTOMATION_APP_ID", "CMS_AUTOMATION_APP_PRIVATE_KEY"]) expect(gate.run).toContain(part);
    expect(gate.run).not.toContain("exit 1");
  });

  test("no `${{` inside any run: block of the four files", () => {
    for (const file of [REUSABLE, CALLER, SIGNAL_REUSABLE, SIGNAL_CALLER]) {
      for (const { script, line } of runScripts(read(file))) {
        expect(script, `${path.basename(file)}:${line}`).not.toContain("${{");
      }
    }
  });
});

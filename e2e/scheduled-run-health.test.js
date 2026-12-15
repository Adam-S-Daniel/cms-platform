// @lane: local — pure-fs lint of the scheduled-run-health reusable + pure-Node
// unit tests for scripts/audit-scheduled-runs.js helpers. No browser, no network.
// Platform-internal (reads ../scripts + the platform workflow DEFINITIONS +
// examples/site templates) — registered in playwright.config.js
// PLATFORM_META_SPECS and testIgnore'd on consumer lanes.
/*
 * REGRESSION GUARD for the scheduled-run alerting layer (2026-07 audit):
 * scheduled workflows fail SILENTLY (adamdaniel's editorial-label-audit red
 * 24/30 days unnoticed; jodidaniel's sweep-stale-cms-prs 30/30 for a month).
 * The scheduled-run-health reusable scans the caller's last-48h schedule-event
 * runs and files/updates ONE tracking issue. These lints lock the shapes that
 * made previous scheduled workflows silently break:
 *   - the reusable must pass --repo ${{ github.repository }} (sparse checkout
 *     leaves no git repo — the editorial-label-audit v0.1.16 trap);
 *   - callers must declare the dispatch dry_run input as `type: string` +
 *     fromJSON-coerce it (typed booleans startup-fail the workflow_call
 *     handoff — the exact failure class this audit exists to catch);
 *   - callers must grant actions: read + issues: write (reusable permissions
 *     are capped by the caller's grant).
 * Plus unit tests of the audit script's pure helpers, exported via the
 * require.main guard so importing never runs the CLI.
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { test, expect } = require("./base");
const { readWorkflow, parseYaml, events } = require("./workflow-yaml-utils");

const SCRIPT_PATH = path.resolve(__dirname, "../scripts/audit-scheduled-runs.js");
const EXAMPLE_CALLER = path.resolve(
  __dirname,
  "../examples/site/.github/workflows/scheduled-run-health.yml",
);
const {
  sinceIso, filterAlertRuns, BAD_CONCLUSIONS, isAlertRun, runsForEventEndpoint, groupByWorkflow,
  workflowKey, buildIssueBody, buildComment, buildCloseComment, extractReportedRunIds,
  MAX_LINKS_PER_WORKFLOW, MARKER, renderFindings, renderSections, isListingTruncated,
  pageThroughListing, listRunsForEvent, listWindowSplitting, isRunnerStarvationRun,
  isRunnerStarvedJob, runJobsEndpoint, partitionStarvedRuns, filterDeadScheduledWorkflows,
  DEAD_WORKFLOW_STATES, stateImpliesCron, SELF_EVIDENCING_CRON_STATES,
  workflowScheduledRunsEndpoint, isPublicRepo, isPrivateRepo, extractReportedDeadWorkflows,
  staleVerdict, STALE_MIN_RUNS, staleCandidates, findStaleWorkflows, renderStaleWorkflows,
  hiddenStaleWorkflowsBlock, hiddenDeadWorkflowsBlock, extractReportedStaleWorkflows,
  OTHER_DEFAULT_BRANCH_EVENTS, listOtherDefaultBranchRuns, renderToCheck, needsWorkLabel,
  findRedPullRequests, DEFAULT_PR_RED_HOURS, redPullRequestState, dropReportedRedPullRequests,
  dependabotErrorTypes, isDependabotSecurityNoOp, partitionDependabotNoOps, DEPENDABOT_NOOP_ERROR_TYPES,
  SCHEDULER_BOT, isSchedulerDispatch, listScheduledRuns, workflowSchedulerRunsEndpoint, mergeRunHistories,
} = require(SCRIPT_PATH);

function run(overrides = {}) {
  return {
    id: 1, name: "Some workflow", path: ".github/workflows/some.yml", event: "schedule", conclusion: "failure",
    html_url: "https://github.com/o/r/actions/runs/1",
    run_started_at: "2026-07-05T09:00:00Z",
    created_at: "2026-07-05T09:00:00Z",
    ...overrides,
  };
}
const runs = (count, firstId) =>
  Array.from({ length: count }, (_, i) =>
    run({ id: firstId + i, html_url: `https://github.com/o/r/actions/runs/${firstId + i}` }),
  );

// A job of a run, shaped like the API's /jobs entries. Defaults are a NORMAL
// job (a real runner picked it up) so each test overrides only what it means.
function job(overrides = {}) {
  return {
    name: "some / some", status: "completed", conclusion: "success",
    runner_id: 1000003871, runner_name: "GitHub Actions 1000003871", steps: [{ number: 1 }],
    ...overrides,
  };
}
// A job cancelled before any runner picked it up (`runner_id: 0`).
const starvedJob = (overrides = {}) =>
  job({ conclusion: "cancelled", runner_id: 0, runner_name: "", steps: [], ...overrides });

// `${{ <expr> }}`, tolerant of inner whitespace.
const exprRe = (expr) => new RegExp(`\\$\\{\\{\\s*${expr.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\}\\}`);

test.describe("scheduled-run-health.yml (reusable) — workflow shape", () => {
  const doc = parseYaml(readWorkflow("scheduled-run-health.yml"));
  const inputs = doc.on.workflow_call.inputs;

  test("is workflow_call-only with the (reusable) name suffix", () => {
    expect(events(doc.on)).toEqual(["workflow_call"]);
    expect(doc.name).toMatch(/\(reusable\)$/);
  });

  // Every assertion below reads the PARSED step (its `env` map and `run` body),
  // not the raw file text. Text-matching the interpolation is how the push_scan
  // bug shipped WITH coverage: the literal `inputs.push_scan && '' ||
  // '--no-push-scan'` was present — while meaning the opposite of what was
  // intended. A spelling check is not a behavior check.
  const auditStep = doc.jobs.audit.steps.find((s) => /audit-scheduled-runs\.js/.test(s.run || ""));

  test("the audit step passes the caller's repo, via env not inline", () => {
    // The reusable SPARSE-checks-out only the audit script — github.workspace
    // is not a git repo, so gh cannot infer the repo from a local remote.
    expect(auditStep, "no step invokes audit-scheduled-runs.js").toBeTruthy();
    expect(auditStep.env.AUDIT_REPO).toMatch(exprRe("github.repository"));
    expect(auditStep.run).toMatch(/--repo\s+"\$AUDIT_REPO"/);
  });

  test("declares actions: read + issues: write (list runs / file the alert)", () => {
    expect(doc.permissions).toMatchObject({ actions: "read", issues: "write" });
  });

  test("dry_run input (boolean, default false) adds --dry-run only when true", () => {
    expect(inputs.dry_run).toMatchObject({ type: "boolean", default: false });
    expect(auditStep.env.AUDIT_DRY_RUN).toMatch(exprRe("inputs.dry_run"));
    // OPT-IN: the flag is added when the env value IS "true".
    expect(auditStep.run).toMatch(/if\s+\[\[\s+"\$AUDIT_DRY_RUN"\s+==\s+"true"\s+\]\];\s*then\s+args\+=\(--dry-run\)/);
  });

  test("push_scan (boolean, default TRUE) adds --no-push-scan only when NOT true (#279)", () => {
    // Default true is deliberate (see the reusable's header): an opt-in-off
    // flag would leave exactly the repos that need this uncovered.
    expect(inputs.push_scan).toMatchObject({ type: "boolean", default: true });
    expect(auditStep.env.AUDIT_PUSH_SCAN).toMatch(exprRe("inputs.push_scan"));
    // OPT-OUT, and the polarity is the point: `!=` not `==`. Measured on run
    // 32280743541, the old inline form emitted --no-push-scan unconditionally,
    // so push_scan=true silently skipped the push scan and still reported
    // "0 failing push run(s)" from a static default.
    expect(auditStep.run).toMatch(/if\s+\[\[\s+"\$AUDIT_PUSH_SCAN"\s+!=\s+"true"\s+\]\];\s*then\s+args\+=\(--no-push-scan\)/);
    // And it must never be emitted unconditionally again.
    expect(auditStep.run).not.toMatch(/^\s*args\+=\(--no-push-scan\)\s*$/m);
  });

  test("window_hours and issue_label pass through to the script", () => {
    // Strings, so thin callers can wire dispatch inputs straight through.
    expect(inputs.window_hours).toMatchObject({ type: "string", default: "48" });
    expect(inputs.issue_label).toMatchObject({ type: "string", default: "ci" });
    expect(auditStep.env.AUDIT_WINDOW_HOURS).toMatch(exprRe("inputs.window_hours"));
    expect(auditStep.env.AUDIT_LABEL).toMatch(exprRe("inputs.issue_label"));
    expect(auditStep.run).toMatch(/--window-hours\s+"\$AUDIT_WINDOW_HOURS"/);
    expect(auditStep.run).toMatch(/--label\s+"\$AUDIT_LABEL"/);
  });
});

// Both thin callers (the platform self-caller + the examples/site template a
// consumer seeds) must carry the same non-negotiable caller-side shapes.
// The platform self-caller's cron lives in .github/scheduler.yml, which the
// fleet's workflow scheduler reads to dispatch it; the consumer template still
// carries its own `on: schedule`.
const SCHEDULER_FILE = path.resolve(__dirname, "../.github/scheduler.yml");
const CALLERS = [
  {
    label: "self-scheduled-run-health.yml (platform self-caller)",
    text: () => readWorkflow("self-scheduled-run-health.yml"),
    crons: () =>
      parseYaml(fs.readFileSync(SCHEDULER_FILE, "utf8"))["self-scheduled-run-health.yml"].schedules.map((s) => s.cron),
  },
  {
    label: "examples/site scheduled-run-health.yml (consumer template)",
    text: () => fs.readFileSync(EXAMPLE_CALLER, "utf8"),
    crons: () =>
      parseYaml(fs.readFileSync(path.resolve(__dirname, "../examples/site/.github/scheduler.yml"), "utf8"))[
        "scheduled-run-health.yml"
      ].schedules.map((s) => s.cron),
  },
];

for (const { label, text, crons: schedulerCrons } of CALLERS) {
  test.describe(`${label} — caller shape`, () => {
    const doc = parseYaml(text());

    test("schedules daily and allows manual dispatch", () => {
      const evs = events(doc.on);
      // Exactly one schedule source: two would fire twice.
      expect(evs.includes("schedule")).toBe(!schedulerCrons);
      expect(evs).toContain("workflow_dispatch");
      const crons = schedulerCrons ? schedulerCrons() : doc.on.schedule.map((s) => s.cron);
      expect(crons.length).toBeGreaterThan(0);
      // Daily cadence: the 48h scan window assumes ~daily runs; a weekly cron
      // would open a blind gap even with the overlap.
      expect(crons[0]).toMatch(/^\d{1,2} \d{1,2} \* \* \*$/);
    });

    test("dispatch dry_run is type: string and fromJSON-coerced (startup-failure trap)", () => {
      // workflow_dispatch hands typed booleans to a reusable's `with:` as
      // strings; the reusable's boolean input rejects them and the run
      // STARTUP-FAILS — invisibly, the failure class this audit exists to
      // surface. Never regress the caller to type: boolean.
      const input = doc.on.workflow_dispatch.inputs.dry_run;
      expect(input.type).toBe("string");
      expect(input.default).toBe("false");
      // Read from the parsed `with:` of the job that calls the reusable.
      expect(doc.jobs.audit.with.dry_run).toMatch(
        /^\$\{\{\s*github\.event_name\s*==\s*'workflow_dispatch'\s*&&\s*fromJSON\(inputs\.dry_run\)\s*\|\|\s*false\s*\}\}$/,
      );
    });

    test("grants the reusable's needed permissions (caller caps the token)", () => {
      expect(doc.permissions).toMatchObject({ actions: "read", issues: "write" });
    });

    test("calls the scheduled-run-health reusable", () => {
      expect(doc.jobs.audit.uses).toMatch(/\.github\/workflows\/scheduled-run-health\.yml/);
    });
  });
}

test.describe("audit-scheduled-runs.js — pure helpers", () => {
  test("importing never runs the CLI (require.main guard)", () => {
    // Would throw/exit if the CLI ran (no gh auth in the lint lane).
    expect(() => require(SCRIPT_PATH)).not.toThrow();
  });

  test("sinceIso subtracts the window in hours (second precision, Z)", () => {
    const now = Date.parse("2026-07-06T10:00:00.000Z");
    expect(sinceIso(now, 48)).toBe("2026-07-04T10:00:00Z");
    expect(sinceIso(now, 0)).toBe("2026-07-06T10:00:00Z");
  });

  test("filterAlertRuns keeps only completed schedule-event failure classes", () => {
    expect(BAD_CONCLUSIONS).toEqual(["failure", "startup_failure", "timed_out"]);
    const all = [
      run({ id: 1, conclusion: "failure" }),
      run({ id: 2, conclusion: "startup_failure" }),
      run({ id: 3, conclusion: "timed_out" }),
      run({ id: 4, conclusion: "success" }),
      // Cancelled is by-design (loop concurrency supersession) — not a health signal.
      run({ id: 5, conclusion: "cancelled" }),
      run({ id: 6, conclusion: null }), // still running
      // Not a scheduled run — a dispatch failure has an actor watching it.
      run({ id: 7, event: "workflow_dispatch", conclusion: "failure" }),
    ];
    expect(filterAlertRuns(all).map((r) => r.id)).toEqual([1, 2, 3]);
  });

  test("filterAlertRuns applies the since cutoff client-side (defense in depth)", () => {
    const all = [run({ id: 1, run_started_at: "2026-07-05T09:00:00Z" }), run({ id: 2, run_started_at: "2026-07-01T09:00:00Z" })];
    expect(filterAlertRuns(all, "2026-07-04T10:00:00Z").map((r) => r.id)).toEqual([1]);
  });

  test("isAlertRun / filterAlertRuns generalize to event=push via default params (#279)", () => {
    // Every call site that omits `event` must keep seeing ONLY schedule runs;
    // the push lane is the first caller to pass "push" explicitly.
    const scheduled = run({ id: 1, event: "schedule", conclusion: "failure" });
    const pushed = run({ id: 2, event: "push", conclusion: "failure" });
    expect(isAlertRun(scheduled)).toBe(true);
    expect(isAlertRun(pushed)).toBe(false);
    expect(isAlertRun(pushed, "push")).toBe(true);
    expect(isAlertRun(scheduled, "push")).toBe(false);
    expect(filterAlertRuns([scheduled, pushed]).map((r) => r.id)).toEqual([1]);
    expect(filterAlertRuns([scheduled, pushed], undefined, "push").map((r) => r.id)).toEqual([2]);
  });

  const created = (q) => `created=${encodeURIComponent(q)}`;

  test("runsForEventEndpoint: the schedule shape is byte-identical to the pre-#279 endpoint", () => {
    expect(runsForEventEndpoint("o/r", "schedule", "2026-07-04T10:00:00Z", 1)).toBe(
      `repos/o/r/actions/runs?event=schedule&${created(">=2026-07-04T10:00:00Z")}&per_page=100&page=1`,
    );
  });

  test("runsForEventEndpoint: the push lane scopes to event=push + branch=<default_branch> (#279)", () => {
    expect(runsForEventEndpoint("o/r", "push", "2026-07-04T10:00:00Z", 2, "&branch=main")).toBe(
      `repos/o/r/actions/runs?event=push&${created(">=2026-07-04T10:00:00Z")}&branch=main&per_page=100&page=2`,
    );
  });

  test("groupByWorkflow groups by workflow FILE basename (never run.name), newest run first", () => {
    // run.name is the run's DISPLAY TITLE — the evaluated dynamic `run-name:`
    // (e.g. "scheduled — 0 12 * * *"), which never says WHICH workflow failed.
    const grouped = groupByWorkflow([
      run({ id: 1, name: "scheduled — 0 12 * * *", path: ".github/workflows/a.yml", run_started_at: "2026-07-05T01:00:00Z" }),
      run({ id: 2, name: "scheduled — 0 13 * * *", path: ".github/workflows/b.yml", run_started_at: "2026-07-05T03:00:00Z" }),
      run({ id: 3, name: "manual — @someone", path: ".github/workflows/a.yml", run_started_at: "2026-07-05T02:00:00Z" }),
    ]);
    expect([...grouped.keys()]).toEqual(["b.yml", "a.yml"]); // most recent breakage first
    expect(grouped.get("a.yml").map((r) => r.id)).toEqual([3, 1]);
    // Fallback when the API omits path entirely.
    expect(workflowKey({ name: "X" })).toBe("X");
    expect(workflowKey({})).toBe("(unknown workflow)");
  });

  test("run-id dedupe roundtrip: every reported run id is recoverable, even past the visible cap", () => {
    // More failures than the visible link cap: the hidden run-ids block must
    // still record ALL of them, or tomorrow's audit re-reports the rest forever.
    const many = runs(MAX_LINKS_PER_WORKFLOW + 3, 100);
    const nowIso = "2026-07-06T10:00:00Z";
    for (const text of [buildIssueBody({ repo: "o/r", windowHours: 48, runs: many, nowIso }), buildComment({ windowHours: 48, runs: many, nowIso })]) {
      const ids = extractReportedRunIds([text]);
      for (const r of many) expect(ids.has(String(r.id))).toBe(true);
    }
  });

  test("extractReportedRunIds also falls back to run URLs (hand-written comments)", () => {
    const ids = extractReportedRunIds(["see https://github.com/o/r/actions/runs/4242 for the fix", null, "<!-- run-ids: 7 8 -->"]);
    for (const id of ["4242", "7", "8"]) expect(ids.has(id)).toBe(true);
  });

  test("the issue body carries the stable marker the next scan finds it by", () => {
    const body = buildIssueBody({ repo: "o/r", windowHours: 48, runs: [run()], nowIso: "2026-07-06T10:00:00Z" });
    expect(MARKER).toBe("<!-- scheduled-run-health-audit -->");
    expect(body.startsWith(MARKER)).toBe(true);
    expect(body).toContain("https://github.com/o/r/actions/runs/1");
  });

  test("renderFindings caps visible links per workflow and says how many were elided", () => {
    const md = renderFindings(runs(MAX_LINKS_PER_WORKFLOW + 4, 200));
    expect((md.match(/\/actions\/runs\/\d+/g) || []).length).toBe(MAX_LINKS_PER_WORKFLOW);
    expect(md).toContain("and 4 more");
  });
});

// ── LISTING TRUNCATION (#425) ───────────────────────────────────────────────
// A short (or empty) final page used to read as "we got everything" — but the
// runs-list API caps a FILTERED query at 1,000 results independently of this
// loop's own 10-page limit, and returns a short page there too (observed live:
// adamdaniel.ai's push lane reported total_count 1411, returned 1,000, page 11
// came back EMPTY — a bigger page limit alone would not have fixed it).
// `fetchPage` is injected, so every fixture is a plain object.
test.describe("audit-scheduled-runs.js — listing truncation (#425)", () => {
  const page = (runCount, totalCount) => ({
    workflow_runs: Array.from({ length: runCount }, (_, i) => run({ id: i + 1 })),
    total_count: totalCount,
  });

  test("isListingTruncated is a pure predicate: only a NUMERIC shortfall counts", () => {
    expect(isListingTruncated(5, 5)).toBe(false);
    expect(isListingTruncated(5, 6)).toBe(true);
    // A non-numeric total_count is "we don't know", never a shortfall.
    expect(isListingTruncated(5, "6")).toBe(false);
    expect(isListingTruncated(5, null)).toBe(false);
  });

  test("isListingTruncated: capExhausted is defence in depth for a MISSING total_count only", () => {
    // The page cap was exhausted with no total_count to check against — that
    // IS "could not tell" (#258), not "fewer failures".
    expect(isListingTruncated(1000, null, true)).toBe(true);
    expect(isListingTruncated(1000, undefined, true)).toBe(true);
    // A NUMERIC total_count always wins: an exact match is NOT truncated.
    expect(isListingTruncated(1000, 1000, true)).toBe(false);
  });

  // [title, fetchPage, maxPages, expected fields, pass capExhausted to the predicate, truncated]
  const LISTINGS = [
    ["collected count equals total_count — NOT truncated", () => page(3, 3), undefined, { items: 3 }, false, false],
    // Every allowed page comes back FULL — the loop never sees a short page, so
    // only total_count catches this; a bigger page cap alone would not.
    ["hits the 10-page cap while total_count says more than 1,000 — TRUNCATED", () => page(100, 1500), undefined, { items: 1000, totalCount: 1500 }, false, true],
    // The exact #425 observation. maxPages 11 only to exercise page 11;
    // production's loop caps at 10 regardless.
    [
      "the API's OWN 1,000 cap returns an EMPTY page 11 while total_count says more — TRUNCATED (observed live)",
      (n) => (n <= 10 ? page(100, 1411) : page(0, 1411)), 11, { items: 1000, totalCount: 1411 }, false, true,
    ],
    [
      "a total_count-less fixture (every pre-#425 runs-lane test in this file) is NOT scored as truncated",
      () => ({ workflow_runs: [run()] }), undefined, { totalCount: null }, false, false,
    ],
    // The page cap, not a short page, stopped the loop: "could not tell", not healthy.
    [
      "pageThroughListing: 10 full pages with NO total_count field — capExhausted true, TRUNCATED",
      () => ({ workflow_runs: page(100).workflow_runs }), undefined, { items: 1000, totalCount: null, capExhausted: true }, true, true,
    ],
    [
      "pageThroughListing: 10 full pages with total_count 1000 — NOT truncated even with the cap exhausted",
      () => page(100, 1000), undefined, { items: 1000, totalCount: 1000, capExhausted: true }, true, false,
    ],
  ];
  for (const [title, fetchPage, maxPages, want, withCap, truncated] of LISTINGS) {
    test(title, () => {
      const res = pageThroughListing(fetchPage, "workflow_runs", maxPages);
      if ("items" in want) expect(res.items.length).toBe(want.items);
      if ("totalCount" in want) expect(res.totalCount).toBe(want.totalCount);
      if ("capExhausted" in want) expect(res.capExhausted).toBe(want.capExhausted);
      const args = withCap ? [res.capExhausted] : [];
      expect(isListingTruncated(res.items.length, res.totalCount, ...args)).toBe(truncated);
    });
  }
});

// #966: skills-evals has ~2,500 default-branch workflow_run runs in 48h, so the
// API's 1,000-result cap made that listing TRUNCATED every day. The fake API
// applies the same cap: it filters by the `created` query, returns at most
// 1,000 of the matches, and reports the true total_count.
test.describe("audit-scheduled-runs.js — window split past the 1,000-result cap (#966)", () => {
  const SINCE = "2026-11-02T00:00:00Z";
  const NOW = Date.parse("2026-11-04T00:00:00Z");
  function fakeApi(count) {
    const start = Date.parse(SINCE);
    const span = NOW - start;
    const all = Array.from({ length: count }, (_, i) =>
      run({ id: i + 1, created_at: new Date(start + Math.floor((i * span) / count)).toISOString() }),
    );
    const calls = [];
    const fetchPage = (endpoint) => {
      calls.push(endpoint);
      const q = new URL(`https://api.example.com/${endpoint}`).searchParams;
      const range = q.get("created");
      const n = Number(q.get("page"));
      let lo;
      let hi = Infinity;
      if (range.startsWith(">=")) lo = Date.parse(range.slice(2));
      else {
        const [a, b] = range.split("..");
        lo = Date.parse(a);
        hi = Date.parse(b) + 999; // both ends inclusive, to the second
      }
      const matches = all.filter((r) => Date.parse(r.created_at) >= lo && Date.parse(r.created_at) <= hi);
      const capped = matches.slice(0, 1000);
      return { workflow_runs: capped.slice((n - 1) * 100, n * 100), total_count: matches.length };
    };
    const list = () => listRunsForEvent("o/r", "workflow_run", SINCE, "&branch=main", { fetchPage, nowMs: NOW });
    return { list, calls };
  }

  test("a listing under the cap makes one query, unsplit", () => {
    const api = fakeApi(250);
    const res = api.list();
    expect(res.runs).toHaveLength(250);
    expect(res.truncated).toBe(false);
    expect(api.calls.every((c) => c.includes(encodeURIComponent(">=" + SINCE)))).toBe(true);
  });

  test("2,500 runs in the window are all collected once, and the listing is not truncated", () => {
    const api = fakeApi(2500);
    const res = api.list();
    expect(res.truncated).toBe(false);
    expect(res.runs).toHaveLength(2500);
    expect(new Set(res.runs.map((r) => r.id)).size).toBe(2500);
    expect(res.totalCount).toBe(2500);
    expect(api.calls.some((c) => c.includes(encodeURIComponent("..")))).toBe(true);
    expect(api.calls.every((c) => c.includes("&branch=main"))).toBe(true);
  });

  test("a one-second window still over the cap stays TRUNCATED, never healthy", () => {
    const listRange = () => ({ items: Array.from({ length: 1000 }, (_, i) => ({ id: i })), totalCount: 1200, capExhausted: true });
    const t = Date.parse(SINCE);
    expect(listWindowSplitting(listRange, t, t + 1000).truncated).toBe(true);
  });

  test("the bounded endpoint uses an inclusive created range; the open one is unchanged", () => {
    expect(runsForEventEndpoint("o/r", "push", SINCE, 1, "&branch=main", "2026-11-03T00:00:00Z")).toBe(
      "repos/o/r/actions/runs?event=push&created=" +
        encodeURIComponent(`${SINCE}..2026-11-03T00:00:00Z`) +
        "&branch=main&per_page=100&page=1",
    );
    expect(runsForEventEndpoint("o/r", "push", SINCE, 1, "&branch=main")).toBe(
      `repos/o/r/actions/runs?event=push&created=${encodeURIComponent(">=" + SINCE)}&branch=main&per_page=100&page=1`,
    );
  });
});

/*
 * RUNNER STARVATION: GitHub reports the RUN as `failure` when its job(s) were
 * cancelled before a runner was ever assigned, so BAD_CONCLUSIONS (a RUN-level
 * test) alerted on pure infrastructure noise. Every fixture below is a VERIFIED
 * live shape from jodidaniel/jodidaniel.com — including the asymmetry that a
 * starved CANCELLED job carries `runner_id: 0` while a SKIPPED job carries
 * `runner_id: null`.
 */
test.describe("audit-scheduled-runs.js — runner-starvation suppression", () => {
  test("suppresses a run whose only job was cancelled with no runner (run 31118167966)", () => {
    const r = run({
      id: 31118167966,
      path: ".github/workflows/publish-scheduled-posts.yml",
      created_at: "2026-08-06T15:59:06Z",
      run_started_at: "2026-08-06T15:59:06Z",
    });
    expect(isRunnerStarvationRun(r, [starvedJob({ name: "publish / publish" })])).toBe(true);
  });

  test("suppresses cancelled-starved + skipped, whose runner_id is null not 0 (run 31120011930)", () => {
    // The skipped job must be tolerated by clause (v) WITHOUT a runner test —
    // keying starvation on `runner_id == null` would mis-classify skipped jobs.
    const r = run({ id: 31120011930, path: ".github/workflows/cms-media-roundtrip.yml" });
    const gate = starvedJob({ name: "media-roundtrip / recursion-gate" });
    const heavy = job({ name: "media-roundtrip / media-roundtrip", conclusion: "skipped", runner_id: null, runner_name: null, steps: [] });
    expect(isRunnerStarvedJob(gate)).toBe(true);
    expect(isRunnerStarvedJob(heavy)).toBe(false);
    expect(isRunnerStarvationRun(r, [gate, heavy])).toBe(true);
  });

  test("NEGATIVE: a job that genuinely FAILED on a real runner still alerts (run 31242320695)", () => {
    const r = run({ id: 31242320695, path: ".github/workflows/cms-scheduled-publish-loop.yml" });
    const steps = Array.from({ length: 16 }, (_, i) => ({ number: i + 1 }));
    expect(isRunnerStarvationRun(r, [job({ conclusion: "failure", steps })])).toBe(false);
  });

  test("NEGATIVE: a zero-job startup_failure still alerts (clause (i) — the regression that matters most)", () => {
    // `[].every()` is vacuously true, so an empty job list reaching clause (v)
    // would silence the exact class this audit exists for (jodidaniel's sweep
    // startup-failed 30/30 for a month). Both guards: no jobs at all, and a
    // startup_failure that somehow reports a starved job.
    const r = run({ id: 42, conclusion: "startup_failure" });
    expect(isRunnerStarvationRun(r, [])).toBe(false);
    expect(isRunnerStarvationRun(run({ id: 43, conclusion: "failure" }), [])).toBe(false);
    expect(isRunnerStarvationRun(r, [job({ conclusion: "cancelled", runner_id: 0, runner_name: "" })])).toBe(false);
  });

  test("NEGATIVE: a job cancelled MID-RUN on a real runner still alerts", () => {
    // Superseded-by-concurrency is the run-level `cancelled` BAD_CONCLUSIONS
    // already drops; a real-runner cancellation inside a `failure` run is a
    // genuine signal the starvation carve-out must not swallow.
    expect(isRunnerStarvationRun(run({ conclusion: "failure" }), [job({ conclusion: "cancelled" })])).toBe(false);
  });

  test("the jobs request is EXPLICITLY paginated at per_page=100 (a bare /jobs returns 30)", () => {
    // A partial job set would mis-classify a big-matrix run.
    expect(runJobsEndpoint("o/r", 31118167966, 1)).toBe("repos/o/r/actions/runs/31118167966/jobs?per_page=100&page=1");
    expect(runJobsEndpoint("o/r", 7, 3)).toContain("per_page=100&page=3");
  });

  test("partitionStarvedRuns fails SOFT: a jobs-fetch error keeps the run alertable", () => {
    const { alertable, suppressed } = partitionStarvedRuns([run({ id: 1 }), run({ id: 2 })], (r) => {
      if (r.id === 2) throw new Error("gh: 502 Bad Gateway");
      return [starvedJob()];
    });
    expect(suppressed.map((r) => r.id)).toEqual([1]);
    expect(alertable.map((r) => r.id)).toEqual([2]);
  });
});

/*
 * DEAD SCHEDULED WORKFLOWS (#258): the audit alerted only on runs that EXIST
 * and concluded badly. A workflow GitHub auto-disabled for inactivity emits NO
 * runs, so `filterAlertRuns` returned `[]` — identical to a repo with no
 * schedules — and the clean branch printed "All scheduled workflows healthy"
 * AND closed any open tracking issue: a repo whose crons went dark mid-incident
 * had its own alert actively closed.
 *
 * The signal is GET /actions/workflows' `state` (active | deleted |
 * disabled_fork | disabled_inactivity | disabled_manually). These lock the
 * widened finding set and the two properties that keep it from re-introducing
 * the bug: the public-repos-only exemption, and never scoring an UNKNOWN
 * answer as health.
 */
test.describe("audit-scheduled-runs.js — dead scheduled workflows (#258)", () => {
  // A workflow entry as GET /actions/workflows returns it.
  const wf = (overrides = {}) => ({ id: 1001, name: "Some workflow", path: ".github/workflows/some.yml", state: "active", ...overrides });
  const deadIds = (all, probe) => filterDeadScheduledWorkflows(all, probe).map((w) => w.id);

  test("THE BUG: zero runs + a disabled_inactivity cron workflow is a finding, not health", () => {
    // `filterAlertRuns([])` is `[]` and always will be — absence is not a
    // conclusion. The finding set must stop being sourced from runs alone.
    expect(filterAlertRuns([], "2026-08-14T00:00:00Z")).toEqual([]);
    const dead = filterDeadScheduledWorkflows(
      [wf({ id: 7, path: ".github/workflows/propagation.yml", state: "disabled_inactivity" })],
      () => true,
    );
    expect(dead.map((w) => w.path)).toEqual([".github/workflows/propagation.yml"]);
  });

  test("flags disabled_inactivity + disabled_manually; skips active/deleted/fork", () => {
    // `deleted` was removed on purpose (its file is gone), and disabled_fork is
    // a fork-only state, not a broken cron. Alerting on either is pure noise.
    expect(DEAD_WORKFLOW_STATES).toEqual(["disabled_inactivity", "disabled_manually"]);
    const states = ["active", "disabled_inactivity", "disabled_manually", "deleted", "disabled_fork"];
    const all = states.map((state, i) => wf({ id: i + 1, path: `.github/workflows/${"abcde"[i]}.yml`, state }));
    expect(deadIds(all, () => true)).toEqual([2, 3]);
  });

  test("a disabled workflow that never fired a cron is NOT reported", () => {
    // A manually-disabled workflow that never had a schedule-event run is not
    // this audit's business.
    const all = [
      wf({ id: 2, path: ".github/workflows/cron.yml", state: "disabled_inactivity" }),
      wf({ id: 3, path: ".github/workflows/manual.yml", state: "disabled_manually" }),
    ];
    expect(deadIds(all, (w) => w.id === 2)).toEqual([2]);
  });

  test("the schedule probe fails SOFT: an unreadable workflow stays REPORTED", () => {
    // Same direction as partitionStarvedRuns: silently dropping a possibly dead
    // cron is the worse outcome, so an errored probe reports.
    //
    // THE STATE MATTERS: `disabled_inactivity` short-circuits the probe, so only
    // `disabled_manually` still reaches the try/catch. Measured: with
    // disabled_inactivity fixtures this passed with ZERO probe calls and
    // asserted nothing about fail-soft. Do not change them back.
    const all = [
      wf({ id: 2, path: ".github/workflows/ok.yml", state: "disabled_manually" }),
      wf({ id: 3, path: ".github/workflows/boom.yml", state: "disabled_manually" }),
    ];
    const probe = (w) => {
      if (w.id === 3) throw new Error("gh: 502 Bad Gateway");
      return true;
    };
    expect(deadIds(all, probe)).toEqual([2, 3]);
  });

  test("a dead cron whose run RECORDS are gone is STILL a finding (#258 deferred)", () => {
    // The probe answers "no runs" identically for "never a cron" and "the run
    // records were deleted". For disabled_inactivity the state already proves
    // the workflow is cron-bearing, so the probe must not get a vote — a "no"
    // would drop it silently, which is #258 all over again.
    expect(deadIds([wf({ id: 99, path: ".github/workflows/sweep.yml", state: "disabled_inactivity" })], () => false)).toEqual([99]);
  });

  test("a self-evidencing state never CALLS the probe (one fewer API call)", () => {
    expect(SELF_EVIDENCING_CRON_STATES).toEqual(["disabled_inactivity"]);
    expect(stateImpliesCron({ state: "disabled_inactivity" })).toBe(true);
    expect(stateImpliesCron({ state: "disabled_manually" })).toBe(false);
    let calls = 0;
    filterDeadScheduledWorkflows([wf({ id: 99, state: "disabled_inactivity" })], () => ++calls);
    expect(calls).toBe(0);
  });

  test("disabled_manually KEEPS the probe: no scheduled runs, not reported", () => {
    // THE NOISE BOUNDARY: guards widening SELF_EVIDENCING_CRON_STATES to
    // "disabled_manually". That would report every hand-disabled workflow,
    // making dead.length > 0 permanent — and main()'s close branch is gated on
    // `failures.length === 0 && dead.length === 0`, so the issue could never
    // auto-close again.
    expect(filterDeadScheduledWorkflows([wf({ id: 98, state: "disabled_manually" })], () => false)).toEqual([]);
    expect(deadIds([wf({ id: 98, state: "disabled_manually" })], () => true)).toEqual([98]);
  });

  test("the schedule probe is a per_page=1 schedule-event runs query", () => {
    expect(workflowScheduledRunsEndpoint("o/r", 1001)).toBe("repos/o/r/actions/workflows/1001/runs?event=schedule&per_page=1");
  });

  test("visibility: public runs the check, private is exempt, UNKNOWN is neither", () => {
    // GitHub auto-disables scheduled workflows in PUBLIC repos only, and
    // `repo-settings` is private with crons off by intent. A missing or
    // non-boolean `private` must read as NEITHER — an ambiguous answer is a
    // probe failure, never a silent skip (absence-as-health in a new costume).
    expect(isPublicRepo({ private: false })).toBe(true);
    expect(isPrivateRepo({ private: false })).toBe(false);
    expect(isPublicRepo({ private: true })).toBe(false);
    expect(isPrivateRepo({ private: true })).toBe(true);
    for (const meta of [null, undefined, {}, { private: "false" }, { visibility: "public" }]) {
      expect(isPublicRepo(meta)).toBe(false);
      expect(isPrivateRepo(meta)).toBe(false);
    }
  });

  test("dead workflows reach the issue body, with their own dedupe block", () => {
    // A dead workflow has no run id to key on, so it needs a parallel hidden
    // block or every daily audit re-comments the same corpse forever.
    const dead = [{ id: 7, name: "Propagation", path: ".github/workflows/propagation.yml", state: "disabled_inactivity" }];
    const body = buildIssueBody({ repo: "o/r", windowHours: 48, runs: [], dead, nowIso: "2026-08-16T10:00:00Z" });
    expect(body.startsWith(MARKER)).toBe(true);
    expect(body).toContain("propagation.yml");
    expect(body).toContain("disabled_inactivity");
    expect(extractReportedDeadWorkflows([body]).has("propagation.yml")).toBe(true);
  });

  test("dead workflows dedupe through a comment too, and survive a mixed report", () => {
    const dead = [
      { id: 7, path: ".github/workflows/sweep.yml", state: "disabled_manually" },
      { id: 8, path: ".github/workflows/eval.yml", state: "disabled_inactivity" },
    ];
    const comment = buildComment({ windowHours: 48, runs: [run({ id: 4242 })], dead, nowIso: "2026-08-16T10:00:00Z" });
    const names = extractReportedDeadWorkflows([comment]);
    expect(names.has("sweep.yml")).toBe(true);
    expect(names.has("eval.yml")).toBe(true);
    // The two dedupe channels must not clobber each other.
    expect(extractReportedRunIds([comment]).has("4242")).toBe(true);
    expect(extractReportedDeadWorkflows(["<!-- run-ids: 1 2 -->"]).size).toBe(0);
  });

  test("omitting `dead` keeps the runs-only body byte-identical (back-compat)", () => {
    const base = { repo: "o/r", windowHours: 48, runs: [run()], nowIso: "2026-08-16T10:00:00Z" };
    expect(buildIssueBody({ ...base, dead: [] })).toBe(buildIssueBody(base));
  });
});

/*
 * DEFAULT-BRANCH PUSH FAILURES (#279): a `push`-to-default-branch failure is as
 * silent as a scheduled one — no PR to go red on. Live incident, 2026-08: a
 * `.gitleaks.toml` change on adamdaniel.ai passed its PR check but broke
 * `secrets-scan.yml`'s push-to-`main` run for 8 CONSECUTIVE pushes, each a
 * blocked Decap publish, with no tracking issue filed. The push lane reuses
 * every scheduled-lane mechanism (the `event` param, the run-id dedupe channel,
 * runner-starvation suppression) and renders as its OWN section — never merged,
 * because `secrets-scan.yml` fires on BOTH events and a merged list would bury
 * exactly the signal the incident needed: "scheduled green, push on fire".
 */
test.describe("audit-scheduled-runs.js — default-branch push lane (#279)", () => {
  const pushRun = (overrides = {}) =>
    run({ id: 601, event: "push", path: ".github/workflows/secrets-scan.yml", html_url: "https://github.com/o/r/actions/runs/601", ...overrides });
  const rendered = (scheduled, pushed) => renderSections(scheduled, [], pushed, "main").join("\n");

  test("renderSections renders the push lane as its OWN section, never merged with scheduled", () => {
    const text = rendered([run({ id: 1, path: ".github/workflows/a.yml" })], [pushRun()]);
    expect(text).toContain("**Failing scheduled runs**");
    expect(text).toContain(
      "**Failing default-branch push runs** (`event=push` on `main` ending in " +
        "`failure` / `startup_failure` / `timed_out`):",
    );
    expect(text).toContain("secrets-scan.yml");
    expect(text).toContain("https://github.com/o/r/actions/runs/601");
    // Two DISTINCT sections, in order — not one interleaved list.
    const scheduledIdx = text.indexOf("**Failing scheduled runs**");
    expect(scheduledIdx).toBeGreaterThanOrEqual(0);
    expect(text.indexOf("**Failing default-branch push runs**")).toBeGreaterThan(scheduledIdx);
  });

  // `renderFindings` serves both lanes and used to hardcode "scheduled run", so
  // the push section said "**secrets-scan.yml** — 8 failing SCHEDULED run(s)"
  // under a PUSH heading. Observed live on adamdaniel.ai#3173 (comment
  // 5350014233); the test above asserted only the HEADING, so this asserts the
  // line beneath, per lane.
  test("each lane's per-workflow line names its OWN lane, not the other's", () => {
    const text = rendered([run({ id: 1, path: ".github/workflows/a.yml" })], [pushRun()]);
    expect(text).toContain("**a.yml** — 1 failing scheduled run(s):");
    expect(text).toContain("**secrets-scan.yml** — 1 failing default-branch push run(s):");
    // No line under the push heading may call its runs "scheduled".
    expect(text.slice(text.indexOf("**Failing default-branch push runs**"))).not.toContain("failing scheduled run(s)");
  });

  test("renderSections omits the push section entirely when pushRuns is empty", () => {
    expect(rendered([run({ id: 1 })], [])).not.toContain("push run");
  });

  test("omitting `pushRuns` keeps the body byte-identical (back-compat)", () => {
    const commentBase = { windowHours: 48, runs: [run()], nowIso: "2026-08-16T10:00:00Z" };
    const base = { repo: "o/r", ...commentBase };
    expect(buildIssueBody({ ...base, pushRuns: [] })).toBe(buildIssueBody(base));
    expect(buildComment({ ...commentBase, pushRuns: [] })).toBe(buildComment(commentBase));
  });

  test("run-id dedupe roundtrip: a push run recorded once is filtered out of the next scan's fresh set", () => {
    // Push runs have REAL ids, so they dedupe through the SAME hidden run-ids
    // channel as scheduled runs. This is main()'s `freshPush` computation.
    const pushed = pushRun();
    const body = buildIssueBody({
      repo: "o/r", windowHours: 48, runs: [run({ id: 501 })], pushRuns: [pushed], defaultBranch: "main", nowIso: "2026-08-16T10:00:00Z",
    });
    const reported = extractReportedRunIds([body]);
    expect(reported.has("501")).toBe(true);
    expect(reported.has("601")).toBe(true);
    // Next scan: 601 is STILL failing, plus a genuinely new push run 602.
    const freshPush = [pushed, pushRun({ id: 602 })].filter((r) => !reported.has(String(r.id)));
    expect(freshPush.map((r) => r.id)).toEqual([602]);
  });
});

// ── main() lifecycle: the issue is never closed on an incomplete answer ───────
//
// THE #258 BUG LIVED IN main(), AND NOWHERE ELSE. Every pure helper above can
// be correct while the audit still closes a live alert, because the decision to
// close is two conditions in the lifecycle — `dead.length === 0` and
// `!deadProbeFailed`. Revert either and the bug is back with all the helper
// tests still green, which is how it shipped the first time. These tests drive
// the real CLI end to end so that can't happen twice.
//
// `ghApi` shells out through execFileSync. Most cases preload a canned answer
// at that boundary, avoiding a fresh Node interpreter for every gh response.
// Some cases also keep an executable gh stub on PATH, using the same route
// handler. Every audit still runs as a real Node CLI: require.main, argv,
// stdout/stderr and process.exit are all authentic.

// A `gh` that answers from a canned endpoint table and records every call.
// Routes are tried in order: ["has", substring, body] or ["eq", endpoint, body]
// (`eq` for `repos/o/r`, which is a substring of every other endpoint). A body
// of null forces a non-zero exit. An UNMATCHED endpoint also exits non-zero
// rather than returning something plausible — a silent wrong answer here would
// be indistinguishable from the bug under test.
function ghStubDir(routes) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gh-stub-"));
  const log = path.join(dir, "calls.jsonl");
  const routesFile = path.join(dir, "routes.json");
  fs.writeFileSync(routesFile, JSON.stringify(routes));
  const handler = path.join(dir, "route.cjs");
  fs.writeFileSync(
    handler,
    `
const fs = require("node:fs");
const routes = JSON.parse(fs.readFileSync(${JSON.stringify(routesFile)}, "utf8"));
exports.execFileSync = (command, argv, options) => {
if (command !== "gh" || options.encoding !== "utf8" || options.maxBuffer !== 64 * 1024 * 1024) {
  throw new Error("unexpected subprocess interface in audit fixture");
}
// Logged BEFORE routing, so a call this table refuses to answer is still
// recorded — an attempted close must be visible even when it then fails.
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(argv) + "\\n");
const endpoint = argv[0] === "api" ? argv[1] : "";
let failure = "gh stub: no route for " + endpoint;
for (const [kind, pattern, body] of routes) {
  if (kind === "eq" ? endpoint !== pattern : !endpoint.includes(pattern)) continue;
  if (body === null) {
    failure = "gh stub: forced failure for " + endpoint;
    break;
  }
  return body;
}
// Match the failed execFileSync interface, including its encoded output.
const stderr = failure + "\\n";
throw Object.assign(new Error("Command failed: gh " + argv.join(" ") + "\\n" + stderr), {
  status: 1, signal: null, stdout: "", stderr, output: [null, "", stderr],
});
};
`,
  );
  fs.writeFileSync(path.join(dir, "preload.cjs"),
    'require("node:child_process").execFileSync = require("./route.cjs").execFileSync;\n');
  const bin = path.join(dir, "gh");
  fs.writeFileSync(bin, `#!/usr/bin/env node
try {
  process.stdout.write(require("./route.cjs").execFileSync("gh", process.argv.slice(2), {
    encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
  }));
} catch (error) {
  process.stderr.write(error.stderr || error.message);
  process.exit(error.status || 1);
}
`);
  fs.chmodSync(bin, 0o755);
  return { dir, log };
}

function callsOf(log) {
  if (!fs.existsSync(log)) return [];
  return fs.readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

// The one call that must not happen on the paths that keep the issue open.
const closeCalls = (log) => callsOf(log).filter((argv) => argv.includes("PATCH") && argv.includes("state=closed"));
// Writes (anything not an explicit GET) to exactly `endpoint`.
const posts = (log, endpoint) => callsOf(log).filter((argv) => argv[1] === endpoint && !argv.includes("GET"));
// Whether a comment with a body containing `needle` was posted to issue #7.
// The body is a `-f body=...` argv element, never console output.
const commentedOn7 = (log, needle = "") =>
  callsOf(log).some(
    (argv) => argv[1] === "repos/o/r/issues/7/comments" && argv.some((a) => a.startsWith("body=") && a.includes(needle)),
  );

function runAudit(stubDir, { spawnGh = false, args = [] } = {}) {
  const preload = spawnGh ? [] : ["--require", path.join(stubDir, "preload.cjs")];
  const res = spawnSync(process.execPath, [...preload, SCRIPT_PATH, "--repo", "o/r", ...args], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${stubDir}${path.delimiter}${process.env.PATH}` },
  });
  return { code: res.status, out: `${res.stdout || ""}${res.stderr || ""}` };
}

// Route builders shared by every lifecycle test.
const listing = (event, runList = [], extra) =>
  ["has", `actions/runs?event=${event}`, JSON.stringify({ workflow_runs: runList, ...extra })];
// The other-event lane (workflow_dispatch / workflow_run / repository_dispatch
// / dynamic on the default branch) and the PR lane (pull_request) answer empty
// in every lifecycle test that is about another lane.
const EMPTY_OTHER_EVENT_ROUTES = ["workflow_dispatch", "workflow_run", "repository_dispatch", "dynamic", "pull_request"].map(
  (event) => listing(event, [], { total_count: 0 }),
);
const NO_WORKFLOWS = ["has", "actions/workflows?per_page", JSON.stringify({ workflows: [] })];
// The workflow scheduler's dispatches, for a test whose other-event routes are
// absent on purpose.
const NO_SCHEDULER_DISPATCHES = ["has", "actor=asd-fleet-workflow-scheduler%5Bbot%5D", JSON.stringify({ workflow_runs: [], total_count: 0 })];
const PUBLIC_MAIN = ["eq", "repos/o/r", JSON.stringify({ private: false, default_branch: "main" })];
const openIssues = (list) => ["has", "issues?state=open&labels=", JSON.stringify(list)];
const issue7 = (body = "previous alert", extra) => ({ number: 7, body: `${MARKER}\n${body}`, ...extra });
const ISSUE_7_COMMENTS = [["has", "issues/7/comments?per_page", "[]"], ["has", "issues/7/comments", "{}"]];
// No open or recently closed issue: the audit creates #9.
const NEW_ISSUE = (htmlUrl = "https://github.com/o/r/issues/9") => [
  ["has", "issues?state=open&labels=", "[]"],
  ["has", "issues?state=closed&labels=", "[]"],
  ["eq", "repos/o/r/labels", "{}"],
  ["eq", "repos/o/r/issues", JSON.stringify({ number: 9, html_url: htmlUrl })],
];
const DEAD_WORKFLOW = { id: 99, name: "Sweep stale CMS PRs", path: ".github/workflows/sweep.yml", state: "disabled_inactivity" };
const hoursAgoLive = (h) => new Date(Date.now() - h * 3600_000).toISOString();

test.describe("audit-scheduled-runs.js — main() lifecycle (#258 regression)", () => {
  // Everything but the dead-workflow probe route, identical in both tests.
  const deadRoutes = (probeRoute, closeRoutes = []) => [
    probeRoute,
    ["has", "actions/workflows?per_page", JSON.stringify({ workflows: [DEAD_WORKFLOW] })],
    // Zero failing scheduled runs — the state that used to read as "healthy,
    // close the alert". Zero push runs (#279) keep that lane out of it.
    listing("schedule"),
    listing("push"),
    ...EMPTY_OTHER_EVENT_ROUTES,
    openIssues([issue7()]),
    ...ISSUE_7_COMMENTS,
    ...closeRoutes,
    PUBLIC_MAIN,
  ];

  test("a DEAD workflow with zero failing runs must NOT close the tracking issue", () => {
    // The probe route is DELIBERATELY UNUSED: DEAD_WORKFLOW is
    // `disabled_inactivity`, a self-evidencing state that short-circuits the
    // probe (measured: 1 -> 0 probe calls when the short-circuit landed; total
    // gh calls 7 -> 6). It stays as a tripwire — if a change re-routes a
    // disabled_inactivity workflow through the probe, this answer keeps THIS
    // test honest instead of a stub-miss red hiding which behavior changed.
    const { dir, log } = ghStubDir(
      deadRoutes(["has", "actions/workflows/99/runs?event=schedule", JSON.stringify({ workflow_runs: [{ id: 5 }] })]),
    );
    const { code, out } = runAudit(dir, { spawnGh: true });
    expect(closeCalls(log), `THE #258 BUG: closed the alert with a dead workflow outstanding:\n${out}`).toEqual([]);
    // Not closing because it did nothing would be a different bug.
    expect(commentedOn7(log), `expected the dead workflow to be reported on issue #7:\n${out}`).toBe(true);
    expect(out).toContain("sweep.yml");
    expect(code, out).toBe(0);
  });

  test("a dead cron whose run records are GONE must NOT close the tracking issue", () => {
    // The probe answers EMPTY on purpose. Omitting the route would make the
    // stub exit non-zero, and the probe fails SOFT on a THROW — so the test
    // would go green without the fix, for the wrong reason.
    //
    // The close is ROUTED so that, unfixed, the run exits 0 — the bug's real
    // signature is a GREEN audit that closed a live alert. It does NOT make the
    // test discriminate: closeCalls reads the log, appended BEFORE routing, so
    // it fails pre-fix with or without this route (measured). The route only
    // buys a clean pre-fix signature instead of a misleading stub-miss error.
    const { dir, log } = ghStubDir(
      deadRoutes(["has", "actions/workflows/99/runs?event=schedule", JSON.stringify({ workflow_runs: [] })], [
        ["eq", "repos/o/r/issues/7", JSON.stringify({ number: 7, state: "closed" })],
        // Nor any of the workflow scheduler's dispatches: answered, not thrown.
        ["has", "actions/workflows/99/runs?event=workflow_dispatch", JSON.stringify({ workflow_runs: [] })],
      ]),
    );
    const { code, out } = runAudit(dir);
    expect(closeCalls(log), `#258 DEFERRED: closed the alert because the dead cron's run records were gone:\n${out}`).toEqual([]);
    // The body must name `sweep.yml`: a bare "some comment was posted" check
    // does NOT discriminate — measured, it passes pre-fix too, because the
    // close path posts its own close comment to the same endpoint.
    expect(commentedOn7(log, "sweep.yml"), `expected the dead workflow to be reported on issue #7:\n${out}`).toBe(true);
    expect(out).toContain("sweep.yml");
    expect(code, out).toBe(0);
  });

  test("an UNKNOWN dead-workflow answer must NOT close the tracking issue either", () => {
    // The visibility probe fails, so the dead-workflow answer is UNKNOWN — not
    // "none". A clean window is unproven and must not be acted on.
    const { dir, log } = ghStubDir([listing("schedule"), NO_SCHEDULER_DISPATCHES, openIssues([issue7()]), ["eq", "repos/o/r", null]]);
    const { code, out } = runAudit(dir, { spawnGh: true });
    expect(closeCalls(log), `THE #258 BUG: closed the alert on an UNKNOWN dead-workflow answer:\n${out}`).toEqual([]);
    expect(out).toContain("Leaving tracking issue #7 OPEN");
    // An audit that could not do its job must go RED, never report health.
    expect(code, out).toBe(1);
  });

  // ── push lane (#279): the SAME close-gate discipline, for the SAME reason ──
  // #279 adds `pushFailures.length === 0` to the close gate and folds
  // `pushProbeFailed` into its unknown-answer check. Drop the new term and
  // every OTHER test still passes while the audit closes a live alert with a
  // push failure outstanding — the #258 failure mode in a new lane.
  //
  // The `run()` default timestamp is far outside the real 48h window the CLI
  // computes from the wall clock, so filterAlertRuns would drop it and every
  // push-lane assertion would pass for the wrong reason. An offset from
  // `Date.now()` keeps it inside the window whenever this suite runs.
  const PUSH_RUN = run({
    id: 601,
    event: "push",
    path: ".github/workflows/secrets-scan.yml",
    html_url: "https://github.com/o/r/actions/runs/601",
    run_started_at: hoursAgoLive(1),
    created_at: hoursAgoLive(1),
  });
  const pushRoutes = (issueRoutes) => [
    listing("schedule"),
    listing("push", [PUSH_RUN]),
    ...EMPTY_OTHER_EVENT_ROUTES,
    ["has", "actions/runs/601/jobs", JSON.stringify({ jobs: [job()] })],
    NO_WORKFLOWS,
    ...issueRoutes,
    PUBLIC_MAIN,
  ];

  test("schedule lane clean but push has a FRESH failure — issue must NOT close (#279 close-gate)", () => {
    const { dir, log } = ghStubDir(pushRoutes([openIssues([issue7()]), ...ISSUE_7_COMMENTS]));
    const { code, out } = runAudit(dir);
    expect(closeCalls(log), `#279: closed the alert with a live push-lane failure outstanding:\n${out}`).toEqual([]);
    expect(commentedOn7(log, "secrets-scan.yml"), `expected the push failure to be reported on issue #7:\n${out}`).toBe(true);
    expect(code, out).toBe(0);
  });

  test("both the schedule and push lanes clean, and no dead workflows — issue closes", () => {
    const { dir, log } = ghStubDir([
      listing("schedule"),
      listing("push"),
      ...EMPTY_OTHER_EVENT_ROUTES,
      NO_WORKFLOWS,
      openIssues([issue7()]),
      ["eq", "repos/o/r/issues/7/comments", "{}"],
      ["eq", "repos/o/r/issues/7", JSON.stringify({ number: 7, state: "closed" })],
      PUBLIC_MAIN,
    ]);
    const { code, out } = runAudit(dir);
    expect(closeCalls(log).length, `expected the issue to close on a fully clean window (both lanes):\n${out}`).toBe(1);
    expect(out).toContain("Clean window");
    expect(code, out).toBe(0);
  });

  test("a repo-metadata probe failure SKIPS the push lane (never attempts it) — issue stays open, exit reflects unknown", () => {
    // No route for the push listing or actions/workflows: were either lane
    // attempted anyway, its call would be logged, so its absence below is the
    // discriminating assertion, not a convenience.
    const { dir, log } = ghStubDir([listing("schedule"), NO_SCHEDULER_DISPATCHES, openIssues([issue7()]), ["eq", "repos/o/r", null]]);
    const { code, out } = runAudit(dir);
    expect(closeCalls(log), `closed the alert on an UNKNOWN repo-metadata answer:\n${out}`).toEqual([]);
    const attemptedPush = callsOf(log).some(
      (argv) => argv[0] === "api" && typeof argv[1] === "string" && argv[1].includes("event=push"),
    );
    expect(attemptedPush, `the push lane must be SKIPPED, not attempted, when repo metadata is unknown:\n${out}`).toBe(false);
    expect(out).toContain("Leaving tracking issue #7 OPEN");
    expect(out).toContain("the push-run check");
    // An audit that could not do its job must go RED, never report health.
    expect(code, out).toBe(1);
  });

  test("a push run already recorded on the issue is never re-reported (run-id dedupe, main() lifecycle)", () => {
    // The issue ALREADY carries run 601 in its hidden run-ids block. No route
    // for posting a comment: a regression is still caught by the logged call,
    // and the missing route makes it loud.
    const { dir, log } = ghStubDir(
      pushRoutes([openIssues([issue7("<!-- run-ids: 601 -->\nprevious alert")]), ["has", "issues/7/comments?per_page", "[]"]]),
    );
    const { code, out } = runAudit(dir);
    expect(commentedOn7(log), `re-reported a push run already recorded in the hidden run-ids block:\n${out}`).toBe(false);
    expect(out).toContain("Nothing new");
    expect(code, out).toBe(0);
  });

  // ── listing truncation (#425): SAME close-gate discipline, a THIRD reason ──
  // The decision to close lives in main()'s gate, not in isListingTruncated, so
  // only the real CLI catches the gate compiling without the new term.
  test("a TRUNCATED schedule-run listing must NOT close the tracking issue, and must red the audit (#425)", () => {
    const { dir, log } = ghStubDir([
      // The stub matches by substring, so every page gets this same empty page;
      // total_count says 5 exist, so 0 collected is UNKNOWN, not clean.
      listing("schedule", [], { total_count: 5 }),
      // Push stays genuinely clean, isolating the schedule-lane truncation.
      listing("push", [], { total_count: 0 }),
      ...EMPTY_OTHER_EVENT_ROUTES,
      NO_WORKFLOWS,
      openIssues([issue7()]),
      PUBLIC_MAIN,
    ]);
    const { code, out } = runAudit(dir);
    expect(closeCalls(log), `THE #425 BUG: closed the alert on a TRUNCATED schedule-run listing:\n${out}`).toEqual([]);
    expect(out).toContain("Leaving tracking issue #7 OPEN");
    expect(out).toMatch(/schedule-run listing is TRUNCATED/);
    expect(out).toContain("the schedule-run listing (truncated)");
    // "Could not tell" is never health, as for every other ProbeFailed flag.
    expect(code, out).toBe(1);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// THE STALENESS LANE (#313).
//
// `repo-settings-apply.yml` fired its daily cron for eleven days and converged
// nothing: twelve runs concluded `cancelled` — evicted from a concurrency group
// held by a run parked at an unapproved environment gate — and every one
// allocated ZERO jobs. `cancelled` is deliberately absent from BAD_CONCLUSIONS
// (the runner-starvation carve-out is itself a cancelled shape), so the audit
// reported the repo healthy throughout. This lane closes that blind spot
// WITHOUT touching the carve-out: it never reads a conclusion as bad, only the
// absence of a recent `success`.
// ─────────────────────────────────────────────────────────────────────────────
test.describe("audit-scheduled-runs.js — no-recent-success lane (#313)", () => {
  const NOW = Date.parse("2026-08-27T22:00:00Z");
  const DAY = 86400000;

  function run(conclusion, daysAgo, extra = {}) {
    return {
      id: `${conclusion}-${daysAgo}`, conclusion, run_started_at: new Date(NOW - daysAgo * DAY).toISOString(),
      workflow_id: 333034951, path: ".github/workflows/repo-settings-apply.yml",
      ...extra,
    };
  }
  // The measured shape: 15 scheduled runs, not one of them a success.
  const wedgedHistory = () => Array.from({ length: 15 }, (_, i) => run(i % 5 === 0 ? "failure" : "cancelled", i));
  // findStaleWorkflows with a history fetch that counts its calls.
  function findCounting(window, history, staleDays = 14) {
    let calls = 0;
    const r = findStaleWorkflows(window, () => (calls++, history), NOW, staleDays);
    return { ...r, calls };
  }

  test("a workflow that keeps firing and never succeeds is STALE — the #313 shape", () => {
    const v = staleVerdict(wedgedHistory(), NOW, 14);
    expect(v.stale, "eleven days of cancelled runs must not read as healthy").toBe(true);
    expect(v.lastSuccessAt).toBeNull();
    expect(v.runCount).toBe(15);
    expect(v.reason).toMatch(/no successful run/);
  });

  test("it fires on the no-success branch WITHOUT waiting out --stale-days", () => {
    // A daily cron alerts in days, not weeks: every run is 0-2 days old.
    const young = [run("cancelled", 0), run("cancelled", 1), run("cancelled", 2)];
    expect(young.length).toBe(STALE_MIN_RUNS);
    expect(staleVerdict(young, NOW, 14).stale).toBe(true);
  });

  test("it is CONCLUSION-AGNOSTIC — `cancelled` is never treated as a bad conclusion", () => {
    // Adding `cancelled` to BAD_CONCLUSIONS was the tempting fix and is
    // explicitly forbidden (it breaks the runner-starvation carve-out).
    expect(BAD_CONCLUSIONS).not.toContain("cancelled");
    expect(isAlertRun({ event: "schedule", conclusion: "cancelled" })).toBe(false);
  });

  test("a success inside the threshold is healthy, whatever the newest run concluded", () => {
    // A weekly cron that failed once. Cadence must not manufacture an alert.
    const v = staleVerdict([run("failure", 1), run("success", 8)], NOW, 14);
    expect(v.stale, "one failure after a recent success is not staleness").toBe(false);
  });

  test("a success OLDER than the threshold is stale", () => {
    const v = staleVerdict([run("cancelled", 1), run("success", 20)], NOW, 14);
    expect(v.stale).toBe(true);
    expect(v.reason).toMatch(/last succeeded 20 day\(s\) ago/);
  });

  test("a brand-new cron below STALE_MIN_RUNS is never stale", () => {
    const young = Array.from({ length: STALE_MIN_RUNS - 1 }, (_, i) => run("cancelled", i));
    expect(staleVerdict(young, NOW, 14).stale, "a first run still in flight is not a streak").toBe(false);
    expect(staleVerdict([], NOW, 14).stale).toBe(false);
  });

  test("candidates come from the runs ALREADY fetched, deduped by workflow_id", () => {
    // No extra listing call, and a workflow is judged only on a day it fired,
    // so a weekly cron is never scored against a daily threshold.
    const got = staleCandidates([
      run("cancelled", 0),
      run("cancelled", 1),
      run("success", 2, { workflow_id: 999, path: ".github/workflows/other.yml" }),
      { conclusion: "success", run_started_at: "x" }, // no workflow_id — ignored
    ]);
    expect(got.map((c) => c.workflow_id).sort()).toEqual([333034951, 999]);
  });

  test("a probe error is UNKNOWN — never a finding, never health", () => {
    // The opposite fail-soft direction from partitionStarvedRuns: staleness
    // from an unread history would be a FALSE alert. probeFailed instead reds
    // the run and blocks the auto-close (the #258 contract).
    const r = findStaleWorkflows(wedgedHistory(), () => { throw new Error("API down"); }, NOW, 14);
    expect(r.stale, "an unreadable history must not become a finding").toEqual([]);
    expect(r.probeFailed, "…but it must not read as healthy either").toBe(true);
  });

  test("findings carry the workflow FILE BASENAME, not the run display title", () => {
    const { stale } = findStaleWorkflows(wedgedHistory(), () => wedgedHistory(), NOW, 14);
    expect(stale).toHaveLength(1);
    expect(renderStaleWorkflows(stale)).toContain("**repo-settings-apply.yml**");
  });

  test("the dedupe channel is separate from the run-id and dead-workflow ones", () => {
    const block = hiddenStaleWorkflowsBlock([{ path: ".github/workflows/a.yml" }]);
    expect(extractReportedStaleWorkflows([block])).toEqual(new Set(["a.yml"]));
    // …and it must not bleed into either sibling channel.
    expect(extractReportedDeadWorkflows([block]).size).toBe(0);
    expect(extractReportedRunIds([block]).size).toBe(0);
    expect(extractReportedStaleWorkflows([hiddenDeadWorkflowsBlock([{ path: ".github/workflows/b.yml" }])]).size).toBe(0);
  });

  test("the issue body renders a stale section, and the close comment mentions it", () => {
    const body = buildIssueBody({
      repo: "o/r", windowHours: 48, runs: [], dead: [], pushRuns: [], defaultBranch: "main",
      stale: [{ path: ".github/workflows/repo-settings-apply.yml", reason: "no successful run" }],
      nowIso: "2026-08-27T22:00:00Z",
    });
    expect(body).toContain("no longer SUCCEED");
    expect(body).toContain("repo-settings-apply.yml");
    expect(body).toContain("<!-- stale-workflows: repo-settings-apply.yml -->");
    expect(buildCloseComment({ windowHours: 48, nowIso: "x" })).toMatch(/recent\s+success/);
  });

  test("the reusable wires --stale-days from an input, built in SHELL from env", () => {
    // The `a && b || c` trap (run 32280743541): an EMPTY STRING is falsy, so
    // the flag emitted its opt-out unconditionally and the lane silently
    // no-op'd. Flags are built in shell from env, never inline in an expression.
    const doc = parseYaml(readWorkflow("scheduled-run-health.yml"));
    const inputs = doc.on.workflow_call.inputs;
    expect(inputs.stale_days.type, "string, so a dispatch input wires through uncoerced").toBe("string");
    expect(inputs.stale_scan.default, "on by default, like push_scan").toBe(true);
    const step = (doc.jobs.audit.steps || []).find((s) => String(s.run || "").includes("args="));
    expect(step, "no step builds the argv").toBeTruthy();
    expect(step.env.AUDIT_STALE_DAYS).toContain("inputs.stale_days");
    expect(step.run).toContain('args+=(--stale-days "$AUDIT_STALE_DAYS")');
    expect(step.run).toMatch(/if \[\[ "\$AUDIT_STALE_SCAN" != "true" \]\]; then args\+=\(--no-stale-scan\); fi/);
  });

  // THE HISTORY LISTING CAN LIE. Twice the per-workflow `fetchHistory` call,
  // fired seconds after the window listing, returned a stale snapshot that
  // contradicted a recent success the window already held: jodidaniel.com#264,
  // 2026-09-23 (`editorial-label-audit.yml`, "last succeeded 19 day(s) ago"
  // while succeeding daily) and adamdaniel.ai, 2026-09-10
  // (`cms-automerge-nudge.yml`, "24 day(s) ago" while succeeding ~7x/day).
  // Two rules close it: a window success decides the verdict without calling
  // fetchHistory, and a history that omits a window run newer than its own
  // oldest run is UNKNOWN, not stale.

  test("REGRESSION jodidaniel.com#264 — a recent WINDOW success decides the verdict; fetchHistory is never called", () => {
    // The measured shape: a ~3-week-old history snapshot (19..38 days), none
    // of it overlapping the recent success the window listing holds.
    const staleHistory = Array.from({ length: 20 }, (_, i) => run("success", 19 + i, { id: `stale-history-${i}` }));
    const r = findCounting([run("success", 1, { id: "window-success" })], staleHistory);
    expect(r.stale, "a recent window success must never be overridden by a stale history").toEqual([]);
    expect(r.probeFailed).toBe(false);
    expect(r.calls, "the window listing is ground truth — nothing left for a second call to usefully contradict").toBe(0);
  });

  test("a history that omits a window run newer than its own oldest run is a stale snapshot — UNKNOWN, never stale", () => {
    // No window success, so fetchHistory is consulted. History is older than
    // both window runs and shares none of their ids — a wedged snapshot, not a
    // frequent cron outrunning STALE_SCAN_RUNS.
    const window = [run("cancelled", 0, { id: "window-0" }), run("cancelled", 1, { id: "window-1" })];
    const history = Array.from({ length: 18 }, (_, i) => run("cancelled", 3 + i, { id: `history-${i}` }));
    const r = findStaleWorkflows(window, () => history, NOW, 14);
    expect(r.stale, "an inconsistent snapshot must never become a finding").toEqual([]);
    expect(r.probeFailed, "…but it must not read as healthy either").toBe(true);
  });

  test("a frequent cron outrunning STALE_SCAN_RUNS does not trip the consistency check", () => {
    // 30 window runs in 48h, newest first; history keeps the newest 20 (same
    // ids) — what a */90m cron does against a 20-run history call. The 10
    // absent runs are OLDER than history's oldest, so their absence is legit.
    const window = Array.from({ length: 30 }, (_, i) => run("cancelled", (i * 1.9) / 29, { id: `cron-${i}` }));
    const r = findStaleWorkflows(window, () => window.slice(0, 20), NOW, 14);
    expect(r.probeFailed, "an outrun history must not read as UNKNOWN").toBe(false);
    expect(r.stale, "20 cancelled runs with no success is still a genuine stale finding").toHaveLength(1);
  });

  test("a window success OLDER than --stale-days does not short-circuit — the verdict still comes from history", () => {
    const windowSuccess = run("success", 1.5, { id: "window-success-old" });
    const history = [windowSuccess, run("cancelled", 0.5, { id: "history-cancelled-0" }), run("cancelled", 0.2, { id: "history-cancelled-1" })];
    const r = findCounting([windowSuccess], history, 1);
    expect(r.calls, "a window success outside --stale-days is not ground truth for health — history still decides").toBe(1);
    expect(r.probeFailed).toBe(false);
    expect(r.stale).toHaveLength(1);
    expect(r.stale[0].reason).toMatch(/last succeeded 1 day\(s\) ago/);
  });
});

// ── The audit as the fleet's one detector (2026-10-31) ──────────────────────
// It replaced a daily routine that read every workflow's latest run in every
// repo and opened fix PRs itself. These lock what took over that routine's
// job: the other-event lane, the work label that queues the issue for the
// fleet worker, and the closed-issue dedupe that keeps a merged fix from being
// re-filed as new work.
test.describe("audit-scheduled-runs.js — detection that feeds the fleet worker", () => {
  const DISPATCH_RUN = () =>
    run({
      id: 701,
      event: "workflow_dispatch",
      path: ".github/workflows/routine-eval-fire.yml",
      html_url: "https://github.com/o/r/actions/runs/701",
      run_started_at: hoursAgoLive(1),
      created_at: hoursAgoLive(1),
    });
  // A failing dispatch run, every other lane clean, plus the given issue routes.
  const stub = (issueRoutes) =>
    ghStubDir([
      listing("schedule", [], { total_count: 0 }),
      listing("push", [], { total_count: 0 }),
      listing("workflow_dispatch", [DISPATCH_RUN()], { total_count: 1 }),
      ...EMPTY_OTHER_EVENT_ROUTES,
      ["has", "actions/runs/701/jobs", JSON.stringify({ jobs: [job()] })],
      NO_WORKFLOWS,
      ...issueRoutes,
      PUBLIC_MAIN,
    ]);
  const WORK_LABEL = { args: ["--work-label", "agent-ready"] };

  test("isAlertRun takes a list of events for the other-event lane", () => {
    expect(OTHER_DEFAULT_BRANCH_EVENTS).toEqual(["workflow_dispatch", "workflow_run", "repository_dispatch", "dynamic"]);
    expect(isAlertRun(run({ event: "workflow_dispatch" }), OTHER_DEFAULT_BRANCH_EVENTS)).toBe(true);
    expect(isAlertRun(run({ event: "push" }), OTHER_DEFAULT_BRANCH_EVENTS)).toBe(false);
    expect(isAlertRun(run({ event: "pull_request" }), OTHER_DEFAULT_BRANCH_EVENTS)).toBe(false);
    expect(isAlertRun(run({ event: "schedule" }))).toBe(true);
    expect(filterAlertRuns([run({ event: "dynamic" }), run({ event: "release" })], "", OTHER_DEFAULT_BRANCH_EVENTS)).toHaveLength(1);
  });

  test("the other-event listing asks for each event on the default branch and ORs truncation", () => {
    const calls = [];
    const res = listOtherDefaultBranchRuns("o/r", "main", "2026-10-30T00:00:00Z", (repo, event, since, extra) => {
      calls.push([event, extra]);
      return { runs: [run({ event })], totalCount: 1, truncated: event === "dynamic" };
    });
    expect(calls).toEqual(["workflow_dispatch", "workflow_run", "repository_dispatch", "dynamic"].map((e) => [e, "&branch=main"]));
    expect(res.runs).toHaveLength(4);
    expect(res.truncated).toBe(true);
  });

  test("the To check list has one item per workflow, across every lane", () => {
    const items = renderToCheck(
      [run({ id: 1, path: ".github/workflows/a.yml" }), run({ id: 2, path: ".github/workflows/a.yml" })],
      [{ path: ".github/workflows/d.yml", state: "disabled_inactivity" }],
      [run({ id: 3, event: "push", path: ".github/workflows/a.yml" })],
      [{ path: ".github/workflows/s.yml", reason: "no successful run" }],
      [run({ id: 4, event: "workflow_dispatch", path: ".github/workflows/o.yml" })],
    );
    expect(items).toHaveLength(4);
    expect(items.every((i) => i.startsWith("- [ ] `"))).toBe(true);
    const text = items.join("\n");
    expect(text).toMatch(/a\.yml.*\n.*o\.yml|o\.yml.*\n.*a\.yml/);
    expect(text).toContain("`d.yml`: it can no longer fire (`disabled_inactivity`)");
    expect(text).toContain("`s.yml`: find why it no longer succeeds");
  });

  test("needsWorkLabel queues only an issue nothing has claimed or held", () => {
    const issue = (...names) => ({ labels: names.map((name) => ({ name })) });
    expect(needsWorkLabel(issue("ci"), "agent-ready")).toBe(true);
    for (const held of ["agent-ready", "agent-working", "agent-blocked", "on-hold"]) {
      expect(needsWorkLabel(issue("ci", held), "agent-ready"), held).toBe(false);
    }
    expect(needsWorkLabel(issue("ci"), "")).toBe(false);
  });

  test("a failing dispatch run on the default branch opens the issue, labeled for the worker, with To check", () => {
    const { dir, log } = stub(NEW_ISSUE());
    const { code, out } = runAudit(dir, WORK_LABEL);
    expect(code, out).toBe(0);
    const opened = posts(log, "repos/o/r/issues");
    expect(opened, out).toHaveLength(1);
    expect(opened[0]).toContain("labels[]=ci");
    expect(opened[0]).toContain("labels[]=agent-ready");
    const body = opened[0].find((a) => a.startsWith("body="));
    for (const part of [MARKER, "Failing default-branch runs of other events", "## To check", "- [ ] `routine-eval-fire.yml`", "<!-- run-ids: 701 -->"]) {
      expect(body).toContain(part);
    }
  });

  test("without --work-label the opened issue carries only the audit label", () => {
    const { dir, log } = stub(NEW_ISSUE("x"));
    const { code, out } = runAudit(dir);
    expect(code, out).toBe(0);
    expect(posts(log, "repos/o/r/issues")[0].filter((a) => a.startsWith("labels[]="))).toEqual(["labels[]=ci"]);
  });

  test("runs a recently CLOSED tracking issue reported are not filed again", () => {
    const { dir, log } = stub([
      ["has", "issues?state=open&labels=", "[]"],
      ["has", "issues?state=closed&labels=", JSON.stringify([{ number: 5, body: `${MARKER}\nfixed alert` }])],
      // The run was reported in a COMMENT on the closed issue, not its body.
      ["has", "issues/5/comments?per_page", JSON.stringify([{ body: "<!-- run-ids: 701 -->" }])],
    ]);
    const { code, out } = runAudit(dir, WORK_LABEL);
    expect(code, out).toBe(0);
    expect(posts(log, "repos/o/r/issues"), out).toHaveLength(0);
    expect(out).toContain("closed in the last 48h");
  });

  test("new findings on an unclaimed open issue add the work label; on a claimed one they do not", () => {
    for (const [labels, expectLabel] of [
      [[{ name: "ci" }], true],
      [[{ name: "ci" }, { name: "agent-working" }], false],
      [[{ name: "ci" }, { name: "on-hold" }], false],
    ]) {
      const { dir, log } = stub([
        openIssues([issue7("previous alert", { labels })]),
        ...ISSUE_7_COMMENTS,
        ["has", "issues/7/labels", "[]"],
        ["eq", "repos/o/r/labels", "{}"],
      ]);
      const { code, out } = runAudit(dir, WORK_LABEL);
      expect(code, out).toBe(0);
      const comment = posts(log, "repos/o/r/issues/7/comments").find((a) => a.some((x) => x.startsWith("body=")));
      expect(comment, out).toBeTruthy();
      expect(comment.find((x) => x.startsWith("body="))).toContain("## To check");
      const labelled = posts(log, "repos/o/r/issues/7/labels");
      expect(labelled.length > 0, `${JSON.stringify(labels)}\n${out}`).toBe(expectLabel);
      if (expectLabel) expect(labelled[0]).toContain("labels[]=agent-ready");
    }
  });

  test("an other-event listing that fails to resolve the default branch keeps the issue OPEN and reds the audit", () => {
    const { dir, log } = ghStubDir([
      listing("schedule", [], { total_count: 0 }),
      NO_SCHEDULER_DISPATCHES,
      NO_WORKFLOWS,
      openIssues([issue7("x")]),
      ["eq", "repos/o/r", JSON.stringify({ private: false })],
    ]);
    const { code, out } = runAudit(dir);
    expect(closeCalls(log), out).toEqual([]);
    expect(out).toContain("the other default-branch run check");
    expect(code, out).toBe(1);
  });

  test("the reusable wires other_scan and work_label from inputs, built in SHELL from env", () => {
    const doc = parseYaml(readWorkflow("scheduled-run-health.yml"));
    const inputs = doc.on.workflow_call.inputs;
    expect(inputs.other_scan).toEqual({ type: "boolean", default: true });
    expect(inputs.work_label).toEqual({ type: "string", default: "agent-ready" });
    const step = doc.jobs.audit.steps.find((s) => s.name === "Audit scheduled-run health");
    expect(step.env.AUDIT_OTHER_SCAN).toBe("${{ inputs.other_scan }}");
    expect(step.env.AUDIT_WORK_LABEL).toBe("${{ inputs.work_label }}");
    expect(step.run).toContain('if [[ "$AUDIT_OTHER_SCAN" != "true" ]]; then args+=(--no-other-scan); fi');
    expect(step.run).toContain('if [[ -n "$AUDIT_WORK_LABEL" ]]; then args+=(--work-label "$AUDIT_WORK_LABEL"); fi');
  });
});

// ── The PR lane (2026-11-10) ────────────────────────────────────────────────
// A red check on a PR nobody is looking at (a Dependabot PR, a bot's PR, a PR
// whose session ended) used to be flagged only by a daily routine that was
// retired. These lock what replaced it: which PRs count as red, which are
// skipped, and that the lane rides the same issue, dedupe and close gate.
test.describe("audit-scheduled-runs.js — pull requests left red", () => {
  const NOW = Date.parse("2026-11-10T12:00:00Z");
  const hoursAgo = (h) => new Date(NOW - h * 3600_000).toISOString();
  // started/created `h` hours ago, updated an hour later.
  const at = (h, ago = hoursAgo) => ({ run_started_at: ago(h), created_at: ago(h), updated_at: ago(h - 1) });
  const prRun = (overrides = {}) =>
    run({
      id: 900, event: "pull_request", status: "completed", workflow_id: 11, path: ".github/workflows/ci.yml",
      head_sha: "bbb", head_branch: "feature", pull_requests: [{ number: 12 }],
      ...at(30),
      html_url: "https://github.com/o/r/actions/runs/900",
      ...overrides,
    });
  const red = (list, ...rest) => findRedPullRequests(list, NOW, ...rest);
  const LINT = { workflow_id: 12, path: ".github/workflows/lint.yml" };

  test("a workflow whose newest run on the PR's newest head failed a day ago makes the PR red", () => {
    expect(DEFAULT_PR_RED_HOURS).toBe(24);
    const found = red([prRun()]);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ number: 12, headSha: "bbb", dependabot: false });
    expect(found[0].runs.map((r) => r.id)).toEqual([900]);
  });

  test("a failure younger than the threshold, or still running, is not red yet", () => {
    expect(red([prRun({ updated_at: hoursAgo(23) })])).toEqual([]);
    expect(red([prRun({ updated_at: hoursAgo(23) })], 12)).toHaveLength(1);
    // A re-run still in progress on the same head supersedes the failure.
    const rerun = prRun({ id: 901, status: "in_progress", conclusion: null, run_started_at: hoursAgo(2), created_at: hoursAgo(2) });
    expect(red([prRun(), rerun])).toEqual([]);
  });

  test("a newer success of the same workflow on the same head clears it; another workflow does not", () => {
    const success = (overrides) => prRun({ id: 902, conclusion: "success", ...at(26), ...overrides });
    expect(red([prRun(), success()])).toEqual([]);
    const found = red([prRun(), success(LINT)]);
    expect(found).toHaveLength(1);
    expect(found[0].runs.map((r) => r.id)).toEqual([900]);
  });

  test("a failure on an older head is history once the PR has a newer head", () => {
    expect(red([prRun(), prRun({ id: 903, head_sha: "ccc", conclusion: "success", ...LINT, ...at(28) })])).toEqual([]);
  });

  test("fork PRs, other events and BAD_CONCLUSIONS outsiders are never red", () => {
    expect(red([prRun({ pull_requests: [] })])).toEqual([]);
    expect(red([prRun({ event: "push" })])).toEqual([]);
    expect(red([prRun({ conclusion: "cancelled" })])).toEqual([]);
    expect(red([prRun({ conclusion: "timed_out" })])).toHaveLength(1);
  });

  test("a Dependabot branch is marked, and its To check item says to fix it elsewhere", () => {
    const found = red([prRun({ head_branch: "dependabot/npm_and_yarn/x-1.2.3" })]);
    expect(found[0].dependabot).toBe(true);
    const [item] = renderToCheck([], [], [], [], [], found);
    expect(item).toBe(
      "- [ ] PR #12 (Dependabot): find why `ci.yml` fails on it and fix the cause in a separate PR; never push to a Dependabot branch.",
    );
    const [plain] = renderToCheck([], [], [], [], [], red([prRun()]));
    expect(plain).toMatch(/^- \[ \] PR #12: find why `ci\.yml` fails on it and fix it\. Push to its branch only if an agent opened the PR/);
  });

  test("redPullRequestState reads open, closed, draft, on-hold, or unknown", () => {
    const pr = (o) => ({ pull_request: {}, state: "open", labels: [], ...o });
    expect(redPullRequestState(pr())).toBe("open");
    expect(redPullRequestState(pr({ state: "closed" }))).toBe("closed");
    expect(redPullRequestState(pr({ draft: true }))).toBe("draft");
    expect(redPullRequestState(pr({ labels: [{ name: "on-hold" }] }))).toBe("on-hold");
    expect(redPullRequestState({ state: "open" })).toBe("unknown");
    expect(redPullRequestState(pr({ state: undefined }))).toBe("unknown");
    expect(redPullRequestState(null)).toBe("unknown");
  });

  test("the rendered section names the PR and the workflow, never its title or branch", () => {
    const found = red([prRun({ head_branch: "x`](https://example.com)", display_title: "evil" })]);
    const text = renderSections([], [], [], "main", [], [], found, "o/r", 24).join("\n");
    expect(text).toContain("**Pull requests with a check red for 24h or more.**");
    expect(text).toContain("- [#12](https://github.com/o/r/pull/12): [`ci.yml` failure](https://github.com/o/r/actions/runs/900)");
    expect(text).not.toContain("example.com");
    expect(text).not.toContain("evil");
    // No PR findings: the sections are exactly what they were before the lane.
    expect(renderSections([run()], [], [], "main")).toEqual(renderSections([run()], [], [], "main", [], [], [], "o/r"));
  });

  test("dropReportedRedPullRequests keeps only runs not yet reported", () => {
    const prs = [{ number: 1, runs: [{ id: 5 }, { id: 6 }] }, { number: 2, runs: [{ id: 7 }] }];
    expect(dropReportedRedPullRequests(prs, new Set(["5", "7"]))).toEqual([{ number: 1, runs: [{ id: 6 }] }]);
  });

  // Lifecycle: the real CLI against the gh stub. Times are relative to the
  // wall clock the CLI reads, but only as "about 30 hours ago": the threshold
  // is 24h, so the result does not depend on when the test runs.
  const OPEN_PR = JSON.stringify({ pull_request: {}, state: "open", labels: [] });
  // A red PR #12 whose state answers `prState` (null = unreadable), plus the issue routes.
  const stub = (prState, issueRoutes, runList = [prRun(at(30, hoursAgoLive))]) =>
    ghStubDir([
      listing("schedule", [], { total_count: 0 }),
      listing("push", [], { total_count: 0 }),
      ...(prState === undefined ? [] : [listing("pull_request", runList, { total_count: runList.length }), ["eq", "repos/o/r/issues/12", prState]]),
      ...EMPTY_OTHER_EVENT_ROUTES,
      ["has", "actions/runs/900/jobs", JSON.stringify({ jobs: [job({ conclusion: "failure" })] })],
      NO_WORKFLOWS,
      ...issueRoutes,
      PUBLIC_MAIN,
    ]);

  test("a PR red for a day opens the tracking issue with its run, section and To check item", () => {
    const { dir, log } = stub(OPEN_PR, NEW_ISSUE());
    const { code, out } = runAudit(dir, { args: ["--work-label", "agent-ready"] });
    expect(code, out).toBe(0);
    // The listing reaches back windowHours + pr-red-hours (72h by default).
    const prListing = callsOf(log).find((argv) => String(argv[1]).includes("event=pull_request"));
    const created = decodeURIComponent(String(prListing[1]).match(/created=([^&]+)/)[1]);
    const since = Date.parse(created.replace(/^>=/, ""));
    expect(Math.abs(Date.now() - 72 * 3600_000 - since), created).toBeLessThan(10 * 60_000);
    const opened = posts(log, "repos/o/r/issues");
    expect(opened, out).toHaveLength(1);
    const body = opened[0].find((a) => a.startsWith("body="));
    for (const part of [MARKER, "<!-- run-ids: 900 -->", "Pull requests with a check red for 24h or more", "- [ ] PR #12: find why `ci.yml` fails on it"]) {
      expect(body).toContain(part);
    }
    expect(out).toContain("1 pull request(s) red for 24h+");
  });

  test("a closed, draft or on-hold PR is not reported, and a clean issue still closes", () => {
    for (const answer of [
      { pull_request: {}, state: "closed", labels: [] },
      { pull_request: {}, state: "open", draft: true, labels: [] },
      { pull_request: {}, state: "open", labels: [{ name: "on-hold" }] },
    ]) {
      const { dir, log } = stub(JSON.stringify(answer), [
        openIssues([issue7("old")]),
        ["has", "issues/7/comments", "{}"],
        ["eq", "repos/o/r/issues/7", "{}"],
      ]);
      const { code, out } = runAudit(dir);
      expect(code, `${JSON.stringify(answer)}\n${out}`).toBe(0);
      expect(closeCalls(log), out).toHaveLength(1);
      expect(out).toContain("Not reporting red pull request(s)");
    }
  });

  test("a PR state that cannot be read keeps the issue OPEN, reds the audit, and keeps the other lanes", () => {
    const { dir, log } = stub(null, [openIssues([issue7("old")])]);
    const { code, out } = runAudit(dir);
    expect(closeCalls(log), out).toEqual([]);
    expect(out).toContain("Could not check o/r for pull requests left red");
    expect(out).toContain("the red pull request check");
    expect(code, out).toBe(1);
  });

  test("a PR already reported on the open issue is not commented again", () => {
    const { dir, log } = stub(OPEN_PR, [openIssues([issue7("<!-- run-ids: 900 -->")]), ["has", "issues/7/comments?per_page", "[]"]]);
    const { code, out } = runAudit(dir);
    expect(code, out).toBe(0);
    expect(posts(log, "repos/o/r/issues/7/comments"), out).toEqual([]);
    expect(closeCalls(log), out).toEqual([]);
    expect(out).toContain("Nothing new");
  });

  test("a red PR a recently CLOSED tracking issue reported is not filed again", () => {
    const { dir, log } = stub(OPEN_PR, [
      ["has", "issues?state=open&labels=", "[]"],
      ["has", "issues?state=closed&labels=", JSON.stringify([{ number: 5, body: `${MARKER}\n<!-- run-ids: 900 -->` }])],
      ["has", "issues/5/comments?per_page", "[]"],
    ]);
    const { code, out } = runAudit(dir);
    expect(code, out).toBe(0);
    expect(posts(log, "repos/o/r/issues"), out).toEqual([]);
    expect(out).toContain("closed in the last 48h");
  });

  test("--no-pr-scan never lists pull_request runs, and --pr-red-hours must be a positive integer", () => {
    const { dir, log } = stub(undefined, [["has", "issues?state=open&labels=", "[]"]]);
    const { code, out } = runAudit(dir, { args: ["--no-pr-scan"] });
    expect(code, out).toBe(0);
    expect(callsOf(log).some((argv) => String(argv[1]).includes("event=pull_request"))).toBe(false);
    expect(runAudit(dir, { args: ["--pr-red-hours", "0"] }).code).toBe(2);
  });
});

// ── Dependabot security no-ops (2026-12-11) ─────────────────────────────────
// 34 failed `dynamic/dependabot` runs from September to December 2026 were
// security updates Dependabot could not make (a transitive package its parent
// pins), no longer needed, or had already opened. Each opened or fed a tracking
// issue the fleet worker could only close as "nothing to fix". The alert itself
// lives on the Dependabot alerts tab. A config error must stay alertable.
test.describe("audit-scheduled-runs.js — Dependabot security no-ops", () => {
  // The shape of a real updater log (timestamps, the job definition line, the
  // final error table), with example names only.
  const depLog = (command, types) => [
    `2026-12-10T20:40:13.1Z updater | INFO <job_1> Job definition: {"job":{"command":"${command}","allowed-updates":[]}}`,
    "2026-12-10T20:40:21.7Z   proxy | POST /update_jobs/1/record_update_job_error",
    "2026-12-10T20:40:22.0Z Dependabot encountered '1' error(s) during execution, please check the logs for more details.",
    "2026-12-10T20:40:22.0Z +------------------------------+---------+",
    "2026-12-10T20:40:22.0Z | Type                         | Details |",
    "2026-12-10T20:40:22.0Z +------------------------------+---------+",
    ...types.flatMap((t) => [
      `2026-12-10T20:40:22.0Z | ${t} | {       |`,
      '2026-12-10T20:40:22.0Z |                              |   "dependency-name": "example-pkg" |',
      "2026-12-10T20:40:22.0Z |                              | }       |",
    ]),
    "2026-12-10T20:40:22.0Z +------------------------------+---------+",
    "2026-12-10T20:40:22.1Z Post job cleanup.",
  ].join("\n");
  const depRun = (overrides = {}) => run({ id: 801, event: "dynamic", path: "dynamic/dependabot/dependabot-updates", ...overrides });

  test("reads the error types from the final table only", () => {
    expect(dependabotErrorTypes(depLog("security", ["security_update_not_possible", "security_update_not_needed"])))
      .toEqual(["security_update_not_possible", "security_update_not_needed"]);
    expect(dependabotErrorTypes("no table here")).toBeNull();
    expect([...DEPENDABOT_NOOP_ERROR_TYPES].sort()).toEqual([
      "pull_request_exists_for_security_update", "security_update_not_needed", "security_update_not_possible"]);
  });

  test("suppresses a security run that only reported no-op types, nothing else", () => {
    for (const t of DEPENDABOT_NOOP_ERROR_TYPES) {
      expect(isDependabotSecurityNoOp(depRun(), [depLog("security", [t])]), t).toBe(true);
    }
    // A config error (jodidaniel.com #667), a version update, a mixed table,
    // a log with no table, a workflow that is not Dependabot's, no logs at all:
    // all stay alertable.
    expect(isDependabotSecurityNoOp(depRun(), [depLog("version", ["dependency_file_not_found"])])).toBe(false);
    expect(isDependabotSecurityNoOp(depRun(), [depLog("security", ["dependency_file_not_found"])])).toBe(false);
    expect(isDependabotSecurityNoOp(depRun(), [depLog("version", ["security_update_not_possible"])])).toBe(false);
    expect(isDependabotSecurityNoOp(depRun(), [depLog("security", ["security_update_not_possible", "unknown_error"])])).toBe(false);
    expect(isDependabotSecurityNoOp(depRun(), ['{"command":"security"} crashed'])).toBe(false);
    expect(isDependabotSecurityNoOp(depRun(), [])).toBe(false);
    expect(isDependabotSecurityNoOp(depRun({ path: ".github/workflows/x.yml" }), [depLog("security", ["security_update_not_possible"])])).toBe(false);
    expect(isDependabotSecurityNoOp(depRun({ conclusion: "startup_failure" }), [depLog("security", ["security_update_not_possible"])])).toBe(false);
    // Every job must be a no-op.
    expect(isDependabotSecurityNoOp(depRun(), [depLog("security", ["security_update_not_possible"]), "crash"])).toBe(false);
  });

  test("partition reads only Dependabot runs and fails SOFT on a log-fetch error", () => {
    const read = [];
    const { alertable, suppressed } = partitionDependabotNoOps(
      [depRun({ id: 1 }), depRun({ id: 2 }), run({ id: 3, path: ".github/workflows/x.yml" })],
      (r) => {
        read.push(r.id);
        if (r.id === 2) throw new Error("gh: 502 Bad Gateway");
        return [depLog("security", ["security_update_not_possible"])];
      },
    );
    expect(read).toEqual([1, 2]);
    expect(suppressed.map((r) => r.id)).toEqual([1]);
    expect(alertable.map((r) => r.id)).toEqual([2, 3]);
  });

  const stub = (types, command = "security") =>
    ghStubDir([
      listing("schedule", [], { total_count: 0 }),
      listing("push", [], { total_count: 0 }),
      listing("dynamic", [depRun({ run_started_at: hoursAgoLive(1), created_at: hoursAgoLive(1) })], { total_count: 1 }),
      ...EMPTY_OTHER_EVENT_ROUTES,
      ["has", "actions/runs/801/jobs", JSON.stringify({ jobs: [job({ id: 9001, conclusion: "failure" })] })],
      ["has", "actions/jobs/9001/logs", depLog(command, types)],
      NO_WORKFLOWS,
      ...NEW_ISSUE(),
      PUBLIC_MAIN,
    ]);

  test("main(): a no-op security run opens no issue and is named in a notice", () => {
    const { dir, log } = stub(["security_update_not_possible"]);
    try {
      const { code, out } = runAudit(dir);
      expect(code, out).toBe(0);
      expect(posts(log, "repos/o/r/issues"), out).toHaveLength(0);
      expect(out).toMatch(/Suppressed 1 Dependabot security-update run\(s\).*801/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("main(): a Dependabot config error still opens the issue", () => {
    const { dir, log } = stub(["dependency_file_not_found"], "version");
    try {
      const { code, out } = runAudit(dir);
      expect(code, out).toBe(0);
      expect(posts(log, "repos/o/r/issues"), out).toHaveLength(1);
      expect(out).not.toMatch(/Suppressed 1 Dependabot/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

/*
 * THE FLEET'S WORKFLOW SCHEDULER (2026-12-15). A workflow moved onto the
 * scheduler in aws-estate has no `on: schedule`; the scheduler dispatches it
 * as `asd-fleet-workflow-scheduler[bot]`. Its runs are scheduled runs to every
 * scheduled lane, and the other-event lane leaves them out.
 */
test.describe("audit-scheduled-runs.js — the workflow scheduler's dispatches", () => {
  const BOT = { login: "asd-fleet-workflow-scheduler[bot]" };
  const PERSON = { login: "octocat" };

  test("only a workflow_dispatch whose original actor is the scheduler's App counts", () => {
    expect(SCHEDULER_BOT).toBe("asd-fleet-workflow-scheduler[bot]");
    expect(isSchedulerDispatch(run({ event: "workflow_dispatch", actor: BOT }))).toBe(true);
    // A person's re-run of a scheduled run keeps the original actor.
    expect(isSchedulerDispatch(run({ event: "workflow_dispatch", actor: BOT, triggering_actor: PERSON }))).toBe(true);
    expect(isSchedulerDispatch(run({ event: "workflow_dispatch", actor: PERSON, triggering_actor: BOT }))).toBe(false);
    expect(isSchedulerDispatch(run({ event: "workflow_dispatch", actor: PERSON }))).toBe(false);
    expect(isSchedulerDispatch(run({ event: "workflow_dispatch" }))).toBe(false);
    expect(isSchedulerDispatch(run({ event: "schedule", actor: BOT }))).toBe(false);
    expect(isSchedulerDispatch(null)).toBe(false);
  });

  test("the scheduled listing adds the App's dispatches to the cron runs and ORs truncation", () => {
    const calls = [];
    const res = listScheduledRuns("o/r", "2026-12-13T00:00:00Z", (repo, event, since, extra = "") => {
      calls.push([event, extra]);
      if (event === "schedule") return { runs: [run({ id: 1 })], totalCount: 1, truncated: false };
      return {
        // The API's actor filter is not trusted alone.
        runs: [run({ id: 2, event, actor: BOT }), run({ id: 3, event, actor: PERSON })],
        totalCount: 2,
        truncated: true,
      };
    });
    expect(calls).toEqual([
      ["schedule", ""],
      ["workflow_dispatch", "&actor=asd-fleet-workflow-scheduler%5Bbot%5D"],
    ]);
    expect(res.runs.map((r) => r.id)).toEqual([1, 2]);
    expect(res.totalCount).toBe(3);
    expect(res.truncated).toBe(true);
  });

  test("a workflow's scheduled history merges both kinds, newest first, capped", () => {
    expect(workflowSchedulerRunsEndpoint("o/r", 42, 20)).toBe(
      "repos/o/r/actions/workflows/42/runs?event=workflow_dispatch&actor=asd-fleet-workflow-scheduler%5Bbot%5D&per_page=20",
    );
    const at = (id, iso) => run({ id, run_started_at: iso, created_at: iso });
    const merged = mergeRunHistories(
      [at(1, "2026-12-10T00:00:00Z"), at(2, "2026-12-12T00:00:00Z")],
      [at(3, "2026-12-14T00:00:00Z"), at(4, "2026-12-11T00:00:00Z")],
      3,
    );
    expect(merged.map((r) => r.id)).toEqual([3, 2, 4]);
  });

  test("the scheduled section names the scheduler's dispatches", () => {
    const text = renderSections([run({ event: "workflow_dispatch", actor: BOT })], [], [], "main").join("\n");
    expect(text).toContain("**Failing scheduled runs**");
    expect(text).toContain("`asd-fleet-workflow-scheduler[bot]`");
  });

  // A live-window failure of a migrated workflow: the real API returns it to
  // the actor-filtered dispatch listing AND to the other-event lane's
  // default-branch listing.
  const BOT_RUN = run({
    id: 701,
    event: "workflow_dispatch",
    actor: BOT,
    path: ".github/workflows/nightly.yml",
    html_url: "https://github.com/o/r/actions/runs/701",
    run_started_at: hoursAgoLive(1),
    created_at: hoursAgoLive(1),
  });
  const botRoutes = (dispatchedToOtherLane) => [
    listing("schedule"),
    ["has", "actor=asd-fleet-workflow-scheduler%5Bbot%5D", JSON.stringify({ workflow_runs: [BOT_RUN], total_count: 1 })],
    listing("push"),
    listing("workflow_dispatch", dispatchedToOtherLane, { total_count: dispatchedToOtherLane.length }),
    ...["workflow_run", "repository_dispatch", "dynamic", "pull_request"].map((e) => listing(e, [], { total_count: 0 })),
    ["has", "actions/runs/701/jobs", JSON.stringify({ jobs: [job({ conclusion: "failure" })] })],
    NO_WORKFLOWS,
    openIssues([issue7()]),
    ...ISSUE_7_COMMENTS,
    PUBLIC_MAIN,
  ];
  const commentBody = (log) =>
    callsOf(log)
      .filter((argv) => argv[1] === "repos/o/r/issues/7/comments")
      .flatMap((argv) => argv.filter((a) => a.startsWith("body=")))
      .join("\n");

  test("a failing scheduler dispatch is reported once, as a scheduled run", () => {
    const { dir, log } = ghStubDir(botRoutes([BOT_RUN]));
    const { code, out } = runAudit(dir);
    const body = commentBody(log);
    expect(body, out).toContain("**Failing scheduled runs**");
    expect(body, out).toContain("nightly.yml");
    expect(body, out).not.toContain("**Failing default-branch runs of other events**");
    expect(closeCalls(log)).toEqual([]);
    expect(code, out).toBe(0);
  });

  test("a person's failing dispatch stays in the other-event lane", () => {
    const manual = { ...BOT_RUN, id: 702, actor: PERSON, html_url: "https://github.com/o/r/actions/runs/702" };
    const { dir, log } = ghStubDir([
      ["has", "actions/runs/702/jobs", JSON.stringify({ jobs: [job({ conclusion: "failure" })] })],
      ...botRoutes([BOT_RUN, manual]),
    ]);
    const { code, out } = runAudit(dir);
    const body = commentBody(log);
    expect(body, out).toContain("**Failing default-branch runs of other events**");
    expect(body, out).toContain("actions/runs/702");
    expect(code, out).toBe(0);
  });

  test("a hand-disabled workflow the scheduler dispatched is reported dead", () => {
    const wf = { id: 98, path: ".github/workflows/nightly.yml", state: "disabled_manually" };
    const { dir, log } = ghStubDir([
      ["has", "actions/workflows/98/runs?event=schedule", JSON.stringify({ workflow_runs: [] })],
      [
        "has",
        "actions/workflows/98/runs?event=workflow_dispatch&actor=asd-fleet-workflow-scheduler%5Bbot%5D&per_page=1",
        JSON.stringify({ workflow_runs: [run({ id: 5, event: "workflow_dispatch", actor: BOT })] }),
      ],
      ["has", "actions/workflows?per_page", JSON.stringify({ workflows: [wf] })],
      listing("schedule"),
      listing("push"),
      ...EMPTY_OTHER_EVENT_ROUTES,
      openIssues([issue7()]),
      ...ISSUE_7_COMMENTS,
      PUBLIC_MAIN,
    ]);
    const { code, out } = runAudit(dir);
    expect(commentedOn7(log, "nightly.yml"), out).toBe(true);
    expect(closeCalls(log)).toEqual([]);
    expect(code, out).toBe(0);
  });
});

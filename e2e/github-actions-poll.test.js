// @lane: local — unit test for gh()'s bounded transient-retry (#1771 step 1).
//
// Exercises the retry wrapper without touching the network: global.fetch
// is monkey-patched to return a scripted sequence of responses, and the
// sleep is injected as a no-op (`_sleep`) so the test runs instantly and
// asserts nothing about wall-clock backoff except the value passed to the
// injected sleep (for the Retry-After case).
const { test, expect } = require("./base");
const {
  addLabel,
  describeError,
  DISPATCH_WORST_CASE_MS,
  dispatchWorkflow,
  gh,
  getFileTextAtRef,
  getLatestPrForBranch,
  makeDeployQueueExtender,
  deployLaneActivity,
  headChecksTrulyGreen,
  makePreviewCanaryRecoverer,
  waitForCmsPullRequest,
} = require("./github-actions-poll");

const MIN = 60 * 1000;

// Minimal fetch Response stand-in. `headers.get(name)` is case-insensitive
// to match the real Headers contract gh() relies on for Retry-After.
function fakeResponse({ status = 200, body = "", json = undefined, headers = {} } = {}) {
  const lower = {};
  for (const [k, v] of Object.entries(headers)) lower[k.toLowerCase()] = v;
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: `STATUS_${status}`,
    headers: { get: (name) => (name == null ? null : (lower[name.toLowerCase()] ?? null)) },
    text: async () => body,
    json: async () => (json !== undefined ? json : JSON.parse(body || "null")),
  };
}

// A fetch double that returns each queued response in order (repeating the
// last) and counts its calls. `install` puts it on globalThis.
function scriptFetch(responses, install = true) {
  const calls = { count: 0 };
  const fn = async () => responses[Math.min(calls.count++, responses.length - 1)];
  if (install) globalThis.fetch = fn;
  return { fn, calls };
}

// A recording sleep to inject as `_sleep`.
function sleeper() {
  const sleeps = [];
  return { sleeps, _sleep: async (ms) => { sleeps.push(ms); } };
}

// The rejection of `promise`, or undefined when it resolves.
const rejection = (promise) => promise.then(() => undefined, (e) => e);

// Restores globalThis.fetch after every test of the enclosing describe. Those
// describes run serial so the global swap can't race a sibling under
// fullyParallel.
function restoresFetch() {
  test.describe.configure({ mode: "serial" });
  let originalFetch;
  test.beforeEach(() => { originalFetch = globalThis.fetch; });
  test.afterEach(() => { globalThis.fetch = originalFetch; });
}

// Math.random pinned to 1 (the top of each jitter range, so backoff ceilings
// show) for the duration of `fn`.
async function withMaxJitter(fn) {
  const originalRandom = Math.random;
  Math.random = () => 1;
  try {
    return await fn();
  } finally {
    Math.random = originalRandom;
  }
}

test.describe("gh() bounded transient-retry (#1771 step 1)", () => {
  restoresFetch();

  test("(a) retries a 500 then resolves with the 200 body", async () => {
    const { calls } = scriptFetch([
      fakeResponse({ status: 500, body: "upstream boom" }),
      fakeResponse({ status: 200, json: { ok: true, n: 42 } }),
    ]);
    const { sleeps, _sleep } = sleeper();
    expect(await gh("/repos/x/y", { retries: 5, _sleep })).toEqual({ ok: true, n: 42 });
    expect(calls.count).toBe(2); // one failed attempt + one success
    expect(sleeps.length).toBe(1); // slept exactly once between the two
  });

  // Non-transient, or no retries left: throws on the first response.
  for (const [title, status, body, options] of [
    ["(b) retries:0 throws on the first 500 (no retry)", 500, "boom", { retries: 0 }],
    ["(c) a 404 is NOT retried even with retries:5 (throws immediately)", 404, "Not Found",
      { retries: 5, _sleep: async () => {} }],
  ]) {
    test(title, async () => {
      const { calls } = scriptFetch([fakeResponse({ status, body }), fakeResponse({ status: 200, json: { ok: true } })]);
      const thrown = await rejection(gh("/repos/x/y", options));
      expect(thrown).toBeTruthy();
      expect(thrown.status).toBe(status);
      expect(calls.count).toBe(1);
    });
  }

  test("(d) honours a numeric Retry-After header (seconds → ms)", async () => {
    scriptFetch([
      fakeResponse({ status: 429, body: "rate limited", headers: { "Retry-After": "3" } }),
      fakeResponse({ status: 200, json: { ok: true } }),
    ]);
    const { sleeps, _sleep } = sleeper();
    expect(await gh("/repos/x/y", { retries: 5, _sleep })).toEqual({ ok: true });
    // Retry-After: 3 (seconds) ⇒ 3000ms passed to the injected sleep.
    expect(sleeps).toEqual([3000]);
  });

  test("(e) a 403 secondary-rate-limit body IS retried; a plain 403 is not", async () => {
    const ok = fakeResponse({ status: 200, json: { ok: true } });
    // Secondary rate limit → transient → retried to a 200.
    const rl = scriptFetch([
      fakeResponse({ status: 403, body: "You have exceeded a secondary rate limit. Please wait..." }),
      ok,
    ]);
    expect(await gh("/repos/x/y", { retries: 5, _sleep: async () => {} })).toEqual({ ok: true });
    expect(rl.calls.count).toBe(2);

    // Plain permission-denied 403 → NOT transient → throws on first try.
    const denied = scriptFetch([
      fakeResponse({ status: 403, body: "Resource not accessible by personal access token" }),
      ok,
    ]);
    const thrown = await rejection(gh("/repos/x/y", { retries: 5, _sleep: async () => {} }));
    expect(thrown).toBeTruthy();
    expect(thrown.status).toBe(403);
    expect(denied.calls.count).toBe(1);
  });

  test("(f) exhausting retries throws the last error with err.status", async () => {
    // Always 503: every attempt is transient, so it retries exactly
    // `retries` times then throws the last 503.
    const { calls } = scriptFetch([fakeResponse({ status: 503, body: "still down" })]);
    const thrown = await rejection(gh("/repos/x/y", { retries: 3, _sleep: async () => {} }));
    expect(thrown).toBeTruthy();
    expect(thrown.status).toBe(503);
    expect(calls.count).toBe(4); // 1 initial + 3 retries
  });

  test("(g) happy path on first try never sleeps (default retries:0)", async () => {
    const { calls } = scriptFetch([fakeResponse({ status: 200, json: { ok: true } })]);
    const { sleeps, _sleep } = sleeper();
    expect(await gh("/repos/x/y", { _sleep })).toEqual({ ok: true });
    expect(calls.count).toBe(1);
    expect(sleeps).toEqual([]);
  });
});

// ── #1130 item 4: a workflow dispatch rides out a longer 5xx burst ─────
//
// adamdaniel.ai run 45642923359 lost its scheduler dispatch to three 500s
// in a row under retries:2 on the default 1s/2s backoff. dispatchWorkflow
// retries four times on a 5s base capped at 30s per attempt.
test.describe("dispatchWorkflow retries a 5xx burst (#1130 item 4)", () => {
  restoresFetch();

  // The real endpoint answers 204 with an empty body, so res.json() throws.
  const accepted204 = () => ({
    ok: true,
    status: 204,
    statusText: "No Content",
    headers: { get: () => null },
    text: async () => "",
    json: async () => {
      throw new SyntaxError("Unexpected end of JSON input");
    },
  });

  test("three 500s then a 204 resolves, with backoff ceilings of 5s, 10s, 20s", async () => {
    const requests = [];
    const boom = fakeResponse({ status: 500, body: "boom" });
    const responses = [boom, boom, boom, accepted204()];
    globalThis.fetch = async (url, init) => {
      requests.push({ url: String(url), init });
      return responses[requests.length - 1];
    };
    const { sleeps, _sleep } = sleeper();
    await withMaxJitter(() => dispatchWorkflow({ repo: "o/r", workflow: "publish-scheduled-posts.yml", ref: "main", _sleep }));
    expect(requests).toHaveLength(4);
    expect(sleeps).toEqual([5000, 10_000, 20_000]);
    expect(requests[0].url).toMatch(/\/repos\/o\/r\/actions\/workflows\/publish-scheduled-posts\.yml\/dispatches$/);
    expect(requests[0].init.method).toBe("POST");
    expect(JSON.parse(requests[0].init.body)).toEqual({ ref: "main" });
  });

  test("gives up after four retries (five attempts), with the 30s cap on the last", async () => {
    const { calls } = scriptFetch([fakeResponse({ status: 503, body: "no healthy upstream" })]);
    const { sleeps, _sleep } = sleeper();
    const threw = await withMaxJitter(() => rejection(dispatchWorkflow({ repo: "o/r", workflow: "w.yml", _sleep })));
    expect(threw && threw.status).toBe(503);
    expect(calls.count).toBe(5);
    expect(sleeps).toEqual([5000, 10_000, 20_000, 30_000]);
  });

  test("DISPATCH_WORST_CASE_MS covers the backoff ceilings (65s) plus request time", () => {
    expect(DISPATCH_WORST_CASE_MS).toBe(65_000 + 60_000);
  });

  test("a 404 is not retried", async () => {
    const { calls } = scriptFetch([fakeResponse({ status: 404, body: "Not Found" })]);
    const threw = await rejection(dispatchWorkflow({ repo: "o/r", workflow: "w.yml", _sleep: async () => {} }));
    expect(threw && threw.status).toBe(404);
    expect(calls.count).toBe(1);
  });

  test("passes inputs through when given", async () => {
    let sent;
    globalThis.fetch = async (_url, init) => {
      sent = JSON.parse(init.body);
      return accepted204();
    };
    await dispatchWorkflow({ repo: "o/r", workflow: "w.yml", ref: "main", inputs: { dry: "true" } });
    expect(sent).toEqual({ ref: "main", inputs: { dry: "true" } });
  });
});

// ── #1130 item 3: find a Decap PR by branch so a timeout can say "unmerged" ──
test.describe("getLatestPrForBranch (#1130 item 3)", () => {
  const listAndGet = (list) => {
    const paths = [];
    const fn = async (pathname) => {
      paths.push(pathname);
      if (pathname.includes("/pulls?")) return list;
      const n = Number(pathname.split("/pulls/")[1]);
      return { number: n, merged: false, merged_at: null, head: { sha: `sha-${n}` } };
    };
    return { fn, paths };
  };

  test("returns the newest PR created after the leg started, as the single-PR GET", async () => {
    const { fn, paths } = listAndGet([
      { number: 12, created_at: "2026-11-20T10:05:00Z" },
      { number: 11, created_at: "2026-11-20T09:00:00Z" },
    ]);
    const branch = "cms/posts/2024-01-02-e2e-unpublish-canary";
    const pr = await getLatestPrForBranch({ repo: "o/r", branch, createdAfter: "2026-11-20T10:00:00Z", _gh: fn });
    expect(pr.number).toBe(12);
    expect(paths[0]).toContain(`head=${encodeURIComponent(`o:${branch}`)}`);
    expect(paths[0]).toContain("state=all");
    expect(paths[1]).toBe("/repos/o/r/pulls/12");
  });

  test("a PR older than the leg (an earlier run's) is not this leg's: null", async () => {
    const { fn, paths } = listAndGet([{ number: 11, created_at: "2026-11-20T09:00:00Z" }]);
    const createdAfter = Date.parse("2026-11-20T10:00:00Z");
    expect(await getLatestPrForBranch({ repo: "o/r", branch: "cms/posts/x", createdAfter, _gh: fn })).toBeNull();
    expect(paths).toHaveLength(1);
  });

  test("no PR on the branch: null", async () => {
    const { fn } = listAndGet([]);
    expect(await getLatestPrForBranch({ repo: "o/r", branch: "cms/posts/x", createdAfter: 0, _gh: fn })).toBeNull();
  });
});

// The deploy-production lane with nothing in flight and no run for the merge.
const idleLane = async () => ({ inFlight: 0, recent: 0, deployCompletedSinceMerge: false, runsSinceMerge: 0 });

// Runs one extender round at 20 minutes in; returns the extender and its grant.
async function extendOnce(options, round = { elapsedMs: 20 * MIN, extensionCount: 0 }) {
  const ext = makeDeployQueueExtender(options);
  return { ext, grant: await ext(round) };
}

// ── #21: the deploy-lane extender judged against the SPEC'S OWN deploy ──
//
// The pre-#21 extender judged the deploy lane on a sliding ~5-min wall-clock
// window anchored to "now" (recentWindowMs). When the spec's URL-reflect
// budget elapsed >5min AFTER the spec's own deploy completed, the lane read
// "quiescent" and the extender declared a REAL MISS even though the deploy
// DID fire + complete — a FALSE NEGATIVE that mis-diagnosed the true failure
// (URL never served).
//
// #21 anchors the judgment on the create PR's `mergedAt`: count
// deploy-production runs with `run.created_at >= mergedAt`. A completed such
// run is CONCLUSIVE — the chain is healthy and the failure is URL-not-served
// (S3/CloudFront). "No run created_at>=mergedAt AND lane idle" is the genuine
// real-miss.
test.describe("makeDeployQueueExtender anchored on the spec's own merge (#21)", () => {
  // A deployLaneActivity stand-in from an explicit verdict object, so these
  // tests don't depend on the wall-clock-window internals.
  const laneActivity = ({ inFlight = 0, recent = 0, deployCompletedSinceMerge = false, runsSinceMerge = 0 } = {}) =>
    async () => ({ inFlight, recent, deployCompletedSinceMerge, runsSinceMerge });

  test("(a) a deploy-production run created_at>=mergedAt that COMPLETED is conclusive (not a real miss) even >5min after merge", async () => {
    // The URL-reflect budget elapsed at T0+20min (>> the old 5-min recent
    // window); the pre-#21 logic would call the lane QUIESCENT → real miss.
    const { ext, grant } = await extendOnce({
      mergedAt: 0,
      activity: laneActivity({ deployCompletedSinceMerge: true, runsSinceMerge: 1 }),
    });
    expect(grant, "a completed deploy for THIS merge ⇒ stop extending (no point waiting longer)").toBe(0);
    // The high-value self-diagnosis: the deploy completed but the URL never
    // served (S3/CloudFront), NOT a chain-never-fired miss.
    expect(ext.verdict, "extender must expose a verdict for the diagnostic message").toBeTruthy();
    expect(ext.verdict.kind).toBe("deploy-completed-url-missing");
    expect(ext.verdict.realMiss, "a completed deploy is NOT a real miss").toBe(false);
  });

  // (c): the lane may show recent activity, but none of it is FOR this merge
  // (runsSinceMerge 0, nothing completed since), so a prior deploy must not
  // rescue the judgment into "deploy completed".
  for (const title of [
    "(b) no deploy run created_at>=mergedAt AND idle lane ⇒ genuine real-miss",
    "(c) a deploy run created_at<mergedAt (a PRIOR unrelated deploy) does NOT count",
  ]) {
    test(title, async () => {
      const { ext, grant } = await extendOnce({ mergedAt: 0, activity: laneActivity() });
      expect(grant, "no deploy for the merge + idle lane ⇒ give up (real miss)").toBe(0);
      expect(ext.verdict.kind).toBe("no-deploy-fired");
      expect(ext.verdict.realMiss, "the chain never fired ⇒ a real miss").toBe(true);
    });
  }

  test("an in-flight/queued deploy for the merge still EXTENDS (backlog draining)", async () => {
    const { grant } = await extendOnce(
      {
        mergedAt: 0,
        perDeployMs: 60_000,
        minExtendMs: 180_000,
        maxTotalExtendMs: 1_000_000,
        activity: laneActivity({ inFlight: 1, recent: 1, runsSinceMerge: 1 }),
      },
      { elapsedMs: 5 * MIN, extensionCount: 0 },
    );
    expect(grant, "deploy queued/in-flight for the merge ⇒ keep waiting").toBeGreaterThan(0);
  });

  test("back-compat: with no mergedAt the wall-clock-window heuristic still drives the verdict", async () => {
    // No mergedAt ⇒ the legacy inFlight/recent logic (a recently-active lane
    // extends; a quiescent one gives up), which deploy-pill.test.js relies on.
    const idle = makeDeployQueueExtender({ activity: async () => ({ inFlight: 0, recent: 0 }) });
    expect(await idle({ elapsedMs: 1000, extensionCount: 0 })).toBe(0);
    const active = makeDeployQueueExtender({
      activity: async () => ({ inFlight: 0, recent: 2 }),
      perDeployMs: 60_000,
      minExtendMs: 180_000,
      maxTotalExtendMs: 1_000_000,
    });
    expect(await active({})).toBe(180_000);
  });
});

// ── #215: an UNMERGED PR is not a deploy-chain miss ───────────────────
//
// Verdict (3) ("no-deploy-fired") reads "the chain never fired" from an idle
// deploy lane — but the lane is LEGITIMATELY idle for as long as the cms PR
// hasn't merged. That mis-diagnosed a live media-roundtrip run at ~907s as
// "NO deploy-production run fired" when the canary auto-merge was merely slow.
// With `getPr` supplied the extender asks the weaker, list-free question "has
// it merged?" first, and check-run STATE alone distinguishes "awaiting" from
// "red" — no requiredContexts list.
test.describe("makeDeployQueueExtender PR-state verdicts (#215)", () => {
  // gh() double for the head-sha check-runs read the extender does.
  const checkRunsGh = (checkRuns) => async (pathname) => {
    if (String(pathname).includes("/check-runs")) return { check_runs: checkRuns };
    throw new Error(`unexpected gh path ${pathname}`);
  };
  const getPr = async () => ({ number: 4242, merged: false, merged_at: null, head: { sha: "head-sha-1" } });
  const unmerged = (checkRuns, extra = {}) =>
    extendOnce({ getPr, activity: idleLane, _gh: checkRunsGh(checkRuns), ...extra });

  test("(1) BACK-COMPAT: with no getPr an idle lane still yields no-deploy-fired", async () => {
    // The 13 bare call sites must keep today's verdicts byte-for-behaviour.
    const { ext, grant } = await extendOnce({ mergedAt: 0, activity: idleLane });
    expect(grant).toBe(0);
    expect(ext.verdict.kind).toBe("no-deploy-fired");
    expect(ext.verdict.realMiss).toBe(true);
  });

  test("(2) unmerged PR + a not-completed check ⇒ pr-awaiting-required-check + a POSITIVE extension", async () => {
    const { ext, grant } = await unmerged(
      [{ name: "editorial / validate-content", status: "in_progress" }],
      { minExtendMs: 3 * MIN, maxTotalExtendMs: 30 * MIN },
    );
    expect(grant, "keep waiting through a slow auto-merge").toBe(3 * MIN);
    expect(ext.verdict.kind).toBe("pr-awaiting-required-check");
    expect(ext.verdict.realMiss, "an unmerged PR is NOT a deploy-chain miss").toBe(false);
    expect(ext.verdict.prNumber).toBe(4242);
    expect(ext.verdict.why).toMatch(/validate-content/);
    expect(ext.verdict.why).toMatch(/in_progress/);
  });

  test("(3) unmerged PR + a completed FAILING check ⇒ pr-required-check-red", async () => {
    const { ext } = await unmerged([
      { name: "e2e / e2e", status: "completed", conclusion: "failure" },
      { name: "scan / scan", status: "completed", conclusion: "success" },
    ]);
    expect(ext.verdict.kind).toBe("pr-required-check-red");
    expect(ext.verdict.realMiss).toBe(false);
    expect(ext.verdict.why).toMatch(/e2e \/ e2e/);
    expect(ext.verdict.why).toMatch(/failure/);
  });

  test("(4) unmerged PR + all checks green ⇒ pr-awaiting-required-check (awaiting the merge mechanism)", async () => {
    const { ext } = await unmerged([
      { name: "editorial / validate-content", status: "completed", conclusion: "success" },
      { name: "e2e / e2e", status: "completed", conclusion: "skipped" },
    ]);
    expect(ext.verdict.kind).toBe("pr-awaiting-required-check");
    expect(ext.verdict.realMiss).toBe(false);
    expect(ext.verdict.why).toMatch(/awaiting the merge mechanism/i);
  });

  test("(5) REACHABILITY LOCK: a MERGED PR + idle lane is STILL no-deploy-fired (realMiss true)", async () => {
    // Load-bearing: if 'no-deploy-fired' became unreachable, a genuine chain
    // miss would turn into silence — the opposite of #215's intent.
    const { ext, grant } = await extendOnce({
      getPr: async () => ({ number: 99, merged: true, merged_at: "2026-08-08T00:00:00Z", head: { sha: "s" } }),
      activity: idleLane,
      _gh: checkRunsGh([]),
    });
    expect(grant, "a merged PR with no deploy is a real miss ⇒ give up").toBe(0);
    expect(ext.verdict.kind).toBe("no-deploy-fired");
    expect(ext.verdict.realMiss).toBe(true);
    // #1130 item 3: a merge was seen, so the message may say "your merge".
    expect(ext.verdict.mergeConfirmed).toBe(true);
  });

  test("(5b) #1130: no merge seen (bare call site) ⇒ no-deploy-fired with mergeConfirmed false", async () => {
    const { ext, grant } = await extendOnce({ activity: idleLane });
    expect(grant).toBe(0);
    expect(ext.verdict.kind).toBe("no-deploy-fired");
    expect(ext.verdict.mergeConfirmed).toBe(false);
  });

  test("(5c) #1130: getPr finds no PR ⇒ mergeConfirmed false", async () => {
    const { ext } = await extendOnce({ getPr: async () => null, activity: idleLane, _gh: checkRunsGh([]) });
    expect(ext.verdict.kind).toBe("no-deploy-fired");
    expect(ext.verdict.mergeConfirmed).toBe(false);
  });

  test("(5d) #1130: at the extension ceiling, mergeConfirmed still reflects the merge", async () => {
    const merged = await extendOnce({ mergedAt: "2026-08-08T00:00:00Z", maxTotalExtendMs: 0, activity: idleLane });
    expect(merged.grant).toBe(0);
    expect(merged.ext.verdict).toMatchObject({ kind: "no-deploy-fired", mergeConfirmed: true });
    const unknown = await extendOnce({ maxTotalExtendMs: 0, activity: idleLane });
    expect(unknown.ext.verdict).toMatchObject({ kind: "no-deploy-fired", mergeConfirmed: false });
  });

  test("(6) a check-run probe error never upgrades to a real miss", async () => {
    const { ext, grant } = await extendOnce({
      getPr,
      activity: idleLane,
      _gh: async () => {
        throw new Error("api 502");
      },
    });
    expect(grant).toBeGreaterThan(0);
    expect(ext.verdict.kind).toBe("pr-awaiting-required-check");
    expect(ext.verdict.realMiss).toBe(false);
    expect(ext.verdict.why).toMatch(/probe failed/i);
  });

  test("(7) BOUND: repeated unmerged-PR rounds cannot exceed maxTotalExtendMs", async () => {
    const ext = makeDeployQueueExtender({
      getPr,
      activity: idleLane,
      minExtendMs: 3 * MIN,
      maxTotalExtendMs: 10 * MIN,
      _gh: checkRunsGh([{ name: "editorial / validate-content", status: "queued" }]),
    });
    let total = 0;
    for (let i = 0; i < 20; i++) {
      const g = await ext({ elapsedMs: 20 * MIN, extensionCount: i });
      total += g;
      if (g === 0) break;
    }
    expect(total, "the extender can never extend past its own ceiling").toBeLessThanOrEqual(10 * MIN);
    expect(await ext({ elapsedMs: 40 * MIN, extensionCount: 99 })).toBe(0);
  });
});

// ── #21: deployLaneActivity counts runs against mergedAt ───────────────
test.describe("deployLaneActivity anchored on mergedAt (#21)", () => {
  restoresFetch();
  const mergedAt = Date.parse("2026-06-04T02:44:59Z");

  // globalThis.fetch returns a fixed deploy-production runs page for the
  // per_page list call, and none for the in_progress/queued count calls.
  async function activityFor(runs) {
    globalThis.fetch = async (url) => {
      const u = String(url);
      const counting = u.includes("status=in_progress") || u.includes("status=queued");
      return fakeResponse({ body: JSON.stringify({ workflow_runs: counting ? [] : runs }) });
    };
    return deployLaneActivity({ mergedAt });
  }

  test("counts only runs created_at>=mergedAt and flags a completed one", async () => {
    const act = await activityFor([
      // FOR this merge: created after merge, completed success.
      { created_at: "2026-06-04T02:45:02Z", status: "completed", conclusion: "success" },
      // PRIOR unrelated deploy: created BEFORE the merge — must not count.
      { created_at: "2026-06-04T02:30:00Z", status: "completed", conclusion: "success" },
    ]);
    expect(act.runsSinceMerge, "only the post-merge run counts").toBe(1);
    expect(act.deployCompletedSinceMerge, "the post-merge run completed").toBe(true);
  });

  test("a prior-only deploy page yields runsSinceMerge 0, not completed", async () => {
    const act = await activityFor([{ created_at: "2026-06-04T02:30:00Z", status: "completed", conclusion: "success" }]);
    expect(act.runsSinceMerge).toBe(0);
    expect(act.deployCompletedSinceMerge).toBe(false);
  });

  test("a post-merge run still in_progress is counted but not 'completed'", async () => {
    const act = await activityFor([{ created_at: "2026-06-04T02:45:02Z", status: "in_progress", conclusion: null }]);
    expect(act.runsSinceMerge).toBe(1);
    expect(act.deployCompletedSinceMerge).toBe(false);
  });
});

// ── FIX 1 (#82): headChecksTrulyGreen + makePreviewCanaryRecoverer ──────
//
// Pure-injection unit tests (inject `_gh` / `_headChecksTrulyGreen`); no
// network, no globalThis.fetch swap. headChecksTrulyGreen is the
// feature-branch port of the nudge's headIsTrulyGreen; the recoverer is the
// in-spec preview canary recovery wired onto deploy-pill's onBudgetExhausted
// seam.
test.describe("headChecksTrulyGreen (#82 feature-branch port)", () => {
  // Runs headChecksTrulyGreen for the bare `validate-content` context against
  // a gh() double serving `checkRuns` for `/check-runs` and `statuses` for
  // `/status`.
  const greenFor = ({ checkRuns = [], statuses = [] }, requiredContexts = ["validate-content"]) =>
    headChecksTrulyGreen({
      sha: "abc",
      requiredContexts,
      _gh: async (pathname) => {
        if (pathname.includes("/check-runs")) return { check_runs: checkRuns };
        if (pathname.endsWith("/status")) return { statuses };
        throw new Error(`unexpected gh path ${pathname}`);
      },
    });
  const run = (conclusion, started = "2026-01-01T00:00:00Z", name = "validate-content") =>
    ({ name, status: "completed", conclusion, started_at: started });

  for (const [title, checks, ok, why, message] of [
    ["(a) all required green ⇒ ok", { checkRuns: [run("success")] }, true],
    ["CORRECTION #1: a prefixed `editorial / validate-content` run satisfies the bare context",
      { checkRuns: [run("success", undefined, "editorial / validate-content")] }, true, null,
      "the suffix-tolerant match must find the workflow/job-prefixed check-run"],
    ["CORRECTION #1: tolerant match also applies to a legacy commit status context",
      { statuses: [{ context: "editorial / validate-content", state: "success" }] }, true],
    ["(b) a required run still in_progress ⇒ not ok (stub hazard)",
      { checkRuns: [{ name: "validate-content", status: "in_progress", conclusion: null }] }, false, /still in_progress/],
    ["(c) a cancelled run + a later success (same name) ⇒ ok (decisive = success)",
      { checkRuns: [run("cancelled"), run("success", "2026-01-01T00:05:00Z")] }, true],
    ["(d) all runs cancelled ⇒ not ok", { checkRuns: [run("cancelled")] }, false, /all runs cancelled/],
    ["(e) missing context (no run, no status) ⇒ not ok",
      { checkRuns: [run("success", undefined, "some-unrelated-check")] }, false, /missing on head sha/],
    ["(f) a red required run ⇒ not ok", { checkRuns: [run("failure")] }, false, /validate-content=failure/],
  ]) {
    test(title, async () => {
      const res = await greenFor(checks);
      expect(res.ok, message).toBe(ok);
      if (why) expect(res.why).toMatch(why);
    });
  }

  test("an empty requiredContexts throws (guards against an all-pass no-op)", async () => {
    expect(await rejection(greenFor({}, []))).toBeTruthy();
  });
});

// Scripted gh() double for the recoverer: GET `/pulls/{n}` returns `pr`,
// PUT `/pulls/{n}/merge` runs mergeImpl (default success). Records call
// counts + the merge init so the test can assert the squash PUT shape.
function recovererGhDouble({ pr, mergeImpl } = {}) {
  const calls = { get: 0, merge: 0, mergeInits: [] };
  const fn = async (pathname, init) => {
    if (/\/merge$/.test(pathname)) {
      calls.merge += 1;
      calls.mergeInits.push(init);
      if (typeof mergeImpl === "function") return mergeImpl();
      return { merged: true };
    }
    calls.get += 1;
    return pr;
  };
  fn.calls = calls;
  return fn;
}

const OUR_CANARY = (overrides = {}) => ({
  state: "open",
  head: { ref: "cms/posts/x", sha: "sha-1" },
  base: { ref: "feat/preview-branch" },
  labels: [{ name: "automated-test" }],
  ...overrides,
});

// A recoverer for PR #7 on feat/preview-branch whose head checks are green
// unless overridden; `_gh` serves `pr` and runs `mergeImpl` on a merge PUT.
function recoverer({ pr = OUR_CANARY(), mergeImpl, ...options } = {}) {
  const _gh = recovererGhDouble({ pr, mergeImpl });
  const rec = makePreviewCanaryRecoverer({
    base: "feat/preview-branch",
    getPrNumber: () => 7,
    _gh,
    _headChecksTrulyGreen: async () => ({ ok: true }),
    ...options,
  });
  return { rec, calls: _gh.calls };
}

test.describe("makePreviewCanaryRecoverer (#82 in-spec recovery)", () => {
  test("(a) an already-merged PR ⇒ extends (>0), never issues a merge PUT", async () => {
    const { rec, calls } = recoverer({ pr: { merged: true } });
    expect(await rec()).toBeGreaterThan(0);
    expect(calls.merge).toBe(0);
    expect(rec.verdict.kind).toBe("merged-awaiting-deploy");
  });

  test("(b) a closed (unmerged) canary ⇒ gives up (0), verdict canary-closed", async () => {
    const { rec, calls } = recoverer({ pr: { state: "closed" } });
    expect(await rec()).toBe(0);
    expect(calls.merge).toBe(0);
    expect(rec.verdict.kind).toBe("canary-closed");
  });

  test("(c) base mismatch / missing label / non-cms head ⇒ no merge PUT, verdict not-our-canary", async () => {
    for (const [what, overrides] of [
      ["base mismatch", { base: { ref: "main" } }],
      ["missing label", { labels: [] }],
      ["non-cms head", { head: { ref: "feature/foo", sha: "s" } }],
    ]) {
      const { rec, calls } = recoverer({ pr: OUR_CANARY(overrides) });
      await rec();
      expect(calls.merge, `${what} must not merge`).toBe(0);
      expect(rec.verdict.kind).toBe("not-our-canary");
    }
  });

  test("(d) checks not green ⇒ no merge PUT, extends (>0)", async () => {
    const { rec, calls } = recoverer({
      _headChecksTrulyGreen: async () => ({ ok: false, why: "validate-content=failure" }),
    });
    expect(await rec()).toBeGreaterThan(0);
    expect(calls.merge).toBe(0);
    expect(rec.verdict.kind).toBe("checks-not-green");
  });

  test("(e) green + open + our canary ⇒ exactly one squash merge PUT, verdict recovery-merged", async () => {
    const { rec, calls } = recoverer();
    expect(await rec()).toBeGreaterThan(0);
    expect(calls.merge).toBe(1);
    expect(calls.mergeInits[0].method).toBe("PUT");
    expect(JSON.parse(calls.mergeInits[0].body)).toEqual({ merge_method: "squash" });
    expect(rec.verdict.kind).toBe("recovery-merged");
  });

  test("(f) merge throws 'already merged' ⇒ verdict merged-awaiting-deploy, extends (>0)", async () => {
    const { rec, calls } = recoverer({
      mergeImpl: () => {
        throw new Error("GitHub API 405 Method Not Allowed: Pull Request is already merged");
      },
    });
    expect(await rec()).toBeGreaterThan(0);
    expect(calls.merge).toBe(1);
    expect(rec.verdict.kind).toBe("merged-awaiting-deploy");
  });

  test("(g) the maxTotalExtendMs ceiling is enforced ⇒ eventually returns 0 (no-deploy-fired)", async () => {
    const { rec } = recoverer({ perDeployMs: 5 * MIN, minExtendMs: 3 * MIN, maxTotalExtendMs: 6 * MIN });
    let last;
    for (let i = 0; i < 5; i++) last = await rec();
    expect(last, "once the extension budget is spent the recoverer gives up").toBe(0);
    expect(rec.verdict.kind).toBe("no-deploy-fired");
    expect(rec.verdict.realMiss).toBe(true);
  });

  test("no PR yet (getPrNumber resolves null) ⇒ no merge PUT, extends (>0)", async () => {
    const { rec, calls } = recoverer({ getPrNumber: () => null });
    expect(await rec()).toBeGreaterThan(0);
    expect(calls.get, "no PR ⇒ never even fetch the PR").toBe(0);
    expect(calls.merge).toBe(0);
    expect(rec.verdict.kind).toBe("no-pr-yet");
  });

  test("constructor guards: missing base or getPrNumber throw", () => {
    expect(() => makePreviewCanaryRecoverer({ getPrNumber: () => 1 })).toThrow(/requires base/);
    expect(() => makePreviewCanaryRecoverer({ base: "feat/x" })).toThrow(/requires getPrNumber/);
  });
});

test.describe("getFileTextAtRef (#531)", () => {
  restoresFetch();

  test("reads the file at the given ref, decoding base64 and encoding the path and ref", async () => {
    const urls = [];
    globalThis.fetch = async (url) => {
      urls.push(String(url));
      return fakeResponse({
        json: { encoding: "base64", content: Buffer.from("---\ntitle: Ünï\n---\n", "utf8").toString("base64") },
      });
    };
    const text = await getFileTextAtRef({ repo: "o/r", filePath: "_posts/2099-12-31-e2e a.md", ref: "feat/x y" });
    expect(text).toBe("---\ntitle: Ünï\n---\n");
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain("/repos/o/r/contents/_posts/2099-12-31-e2e%20a.md?ref=feat%2Fx%20y");
  });

  test("requires a file path and a ref, and rejects a non-file response", async () => {
    await expect(getFileTextAtRef({ filePath: "a.md" })).rejects.toThrow(/needs a filePath and a ref/);
    await expect(getFileTextAtRef({ ref: "abc" })).rejects.toThrow(/needs a filePath and a ref/);
    globalThis.fetch = async () => fakeResponse({ json: [{ name: "a.md" }] });
    await expect(getFileTextAtRef({ repo: "o/r", filePath: "a.md", ref: "abc" })).rejects.toThrow(/base64 file/);
  });
});

// ── API response bodies stay out of public output ───────────────────────
//
// This harness runs in the public CI of consumer repos: console output lands
// in the job log, an uncaught error's message in the `list` reporter, the
// live-failure PR comment and the media-roundtrip artifact. gh() keeps the
// raw response body in err.responseBody only, and every harness site that
// logs or rethrows a caught error goes through describeError(). Each case
// drives the REAL gh() against a fetch double whose body carries a marker.
test.describe("API response bodies never reach logs or thrown messages", () => {
  restoresFetch();

  const MARKER = "SECRET-BODY-MARKER-7c1e";
  const BODY = JSON.stringify({
    message: "Resource not accessible",
    detail: MARKER,
    documentation_url: "https://example.com/docs",
  });
  const denied = () => fakeResponse({ status: 403, body: BODY });

  let originalWarn;
  let logged;
  test.beforeEach(() => {
    originalWarn = console.warn;
    logged = [];
    console.warn = (...args) => logged.push(args.join(" "));
  });
  test.afterEach(() => {
    console.warn = originalWarn;
  });

  // The warnings logged so far contain `expected` and not the body marker.
  const expectWarned = (expected) => {
    const out = logged.join("\n");
    expect(out).toContain(expected);
    expect(out).not.toContain(MARKER);
  };

  async function ghError() {
    globalThis.fetch = async () => denied();
    const err = await rejection(gh("https://api.example.com/repos/o/r/pulls/7/merge"));
    if (!err) throw new Error("expected gh() to throw");
    return err;
  }

  test("gh()'s thrown message carries the status but not the body; responseBody keeps it", async () => {
    const err = await ghError();
    expect(err.status).toBe(403);
    expect(err.message).toContain("403");
    expect(err.message).not.toContain(MARKER);
    expect(err.message).not.toContain("example.com/docs");
    expect(err.responseBody).toContain(MARKER);
  });

  test("a 2xx whose body is not JSON throws a body-free SyntaxError carrying the status", async () => {
    // A real Response, so res.json() throws V8's own SyntaxError, which
    // quotes a body this short in full.
    const short = "leak.example.com";
    globalThis.fetch = async () => new Response(short, { status: 200 });
    const err = await gh("https://api.example.com/repos/o/r/pulls").catch((e) => e);
    expect(err.message).not.toContain(short);
    expect(err).toBeInstanceOf(SyntaxError);
    expect(err.status).toBe(200);
    expect(describeError(err)).toBe("HTTP 200 SyntaxError");
    // An empty 204 (POST .../dispatches) still rejects as a SyntaxError,
    // which cms-scheduled-publish-loop.spec.js treats as success.
    globalThis.fetch = async () => new Response(null, { status: 204 });
    await expect(gh("https://api.example.com/x/dispatches")).rejects.toBeInstanceOf(SyntaxError);
  });

  test("describeError gives `HTTP <status> <type>` or just the type", async () => {
    expect(describeError(await ghError())).toBe("HTTP 403 Error");
    expect(describeError(new TypeError(`fetch failed: ${MARKER}`))).toBe("TypeError");
    expect(describeError(new SyntaxError(`Unexpected token in "${MARKER}"`))).toBe("SyntaxError");
    expect(describeError("plain string")).toBe("String");
    expect(describeError(undefined)).toBe("undefined");
  });

  test("addLabel's failed pre-read warns with the status only", async () => {
    let issueReads = 0;
    globalThis.fetch = async (url, init = {}) => {
      if ((init.method || "GET") === "POST") return fakeResponse({ json: [] });
      issueReads += 1;
      return issueReads === 1 ? denied() : fakeResponse({ json: { labels: [{ name: "cms/ready" }] } });
    };
    await addLabel({ repo: "o/r", prNumber: 7, label: "cms/ready", verifyDelayMs: 0 });
    expectWarned("pre-read of #7 labels failed (HTTP 403 Error)");
  });

  test("waitForCmsPullRequest's failed auto-label warns with the status only", async () => {
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.includes("/pulls?")) return fakeResponse({ json: [{ number: 7, head: { ref: "cms/posts/x" } }] });
      if (u.includes("/pulls/7/files")) {
        return fakeResponse({ json: [{ filename: "_posts/x.md", patch: "+marker-run-1" }] });
      }
      if ((init.method || "GET") === "POST") return denied();
      throw new Error(`unexpected request ${u}`);
    };
    const pr = await waitForCmsPullRequest({
      repo: "o/r",
      base: "main",
      filePath: "_posts/x.md",
      canaryMarker: "marker-run-1",
    });
    expect(pr.number).toBe(7);
    expectWarned("could not label PR #7 automated-test: HTTP 403 Error");
  });

  test("the deploy-queue extender's failed lane probe warns with the status only", async () => {
    globalThis.fetch = async () => denied();
    const extend = makeDeployQueueExtender({ repo: "o/r", mergedAt: "2099-01-01T00:00:00Z" });
    expect(await extend({ elapsedMs: 1000, extensionCount: 0 })).toBeGreaterThan(0);
    expectWarned("could not probe the deploy-production.yml lane (HTTP 403 Error)");
  });

  test("a failed check-run probe puts only the status in the verdict that reaches the timeout error", async () => {
    globalThis.fetch = async () => denied();
    const extend = makeDeployQueueExtender({
      repo: "o/r",
      maxTotalExtendMs: 0,
      getPr: async () => ({ number: 7, merged: false, head: { sha: "abc" }, labels: [] }),
    });
    expect(await extend({ elapsedMs: 1000 })).toBe(0);
    expect(extend.verdict.kind).toBe("pr-awaiting-required-check");
    expect(extend.verdict.why).toContain("check-run probe failed (HTTP 403 Error)");
    expect(extend.verdict.why).not.toContain(MARKER);
  });

  test("the canary recoverer reads `already merged` from the body and records only the status otherwise", async () => {
    const already = new Error("GitHub API 405 Method Not Allowed on https://api.example.com/x");
    already.status = 405;
    already.responseBody = JSON.stringify({ message: "Pull Request is already merged" });
    const throwing = (err) => recoverer({ mergeImpl: () => { throw err; } }).rec;
    let rec = throwing(already);
    await rec();
    expect(rec.verdict.kind).toBe("merged-awaiting-deploy");

    rec = throwing(await ghError());
    await rec();
    expect(rec.verdict.kind).toBe("merge-retry");
    expect(rec.verdict.why).toBe("HTTP 403 Error");
  });
});

// ── Dispatch grace: a merge seconds old with no deploy run YET ─────────
//
// GitHub creates the push-triggered deploy-production run asynchronously.
// adamdaniel.ai run 39299445166: the delete PR merged at 18:24:58, the
// spec's URL budget expired at 18:26:10 with no deploy run for the merge,
// and the extender called it "no-deploy-fired" — the run appeared at
// 18:27:02. A merge younger than `dispatchGraceMs` must extend instead.
test.describe("makeDeployQueueExtender dispatch grace after a fresh merge", () => {
  const NOW = Date.parse("2026-10-19T18:26:10Z");
  const mergedPr = (mergedAt) => async () => ({ number: 4323, merged: true, merged_at: mergedAt, head: { sha: "s" } });
  const at12 = { elapsedMs: 12 * MIN, extensionCount: 0 };
  const graceExtend = (options) => extendOnce({ activity: idleLane, _now: () => NOW, ...options }, at12);

  test("a merge 72s old with no deploy run yet EXTENDS (not a real miss)", async () => {
    const { ext, grant } = await graceExtend({
      getPr: mergedPr("2026-10-19T18:24:58Z"),
      minExtendMs: 3 * MIN,
      maxTotalExtendMs: 30 * MIN,
    });
    expect(grant).toBe(3 * MIN);
    expect(ext.verdict.kind).toBe("merged-awaiting-deploy-dispatch");
    expect(ext.verdict.realMiss).toBe(false);
  });

  test("the same works anchored on a plain mergedAt (no getPr)", async () => {
    const { ext, grant } = await graceExtend({ mergedAt: NOW - 30_000 });
    expect(grant).toBeGreaterThan(0);
    expect(ext.verdict.kind).toBe("merged-awaiting-deploy-dispatch");
  });

  test("past the grace window a merged PR + idle lane is STILL no-deploy-fired", async () => {
    const { ext, grant } = await graceExtend({
      getPr: mergedPr(new Date(NOW - 6 * MIN).toISOString()),
      dispatchGraceMs: 5 * MIN,
    });
    expect(grant).toBe(0);
    expect(ext.verdict.kind).toBe("no-deploy-fired");
    expect(ext.verdict.realMiss).toBe(true);
  });

  test("unanchored (no mergedAt, no getPr) keeps the legacy quiescent verdict", async () => {
    const { ext, grant } = await graceExtend({});
    expect(grant).toBe(0);
    expect(ext.verdict.kind).toBe("no-deploy-fired");
  });

  test("the grace is bounded by maxTotalExtendMs", async () => {
    const ext = makeDeployQueueExtender({
      getPr: mergedPr(new Date(NOW - 10_000).toISOString()),
      activity: idleLane,
      minExtendMs: 3 * MIN,
      maxTotalExtendMs: 4 * MIN,
      _now: () => NOW,
    });
    const grants = [];
    for (let i = 0; i < 5; i++) grants.push(await ext({ elapsedMs: 12 * MIN, extensionCount: i }));
    expect(grants.reduce((a, b) => a + b, 0)).toBe(4 * MIN);
    expect(grants[grants.length - 1]).toBe(0);
  });
});

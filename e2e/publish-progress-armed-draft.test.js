// @lane: local — pure-Node behavioral test for publish-progress.js (vm sandbox, scripted fetch)
/*
 * Publishing a draft whose checks finished long before the press.
 *
 * jodidaniel.com#651 (2026-12-04): the draft was saved at 16:53, every check
 * was green by 17:00, and Publish was pressed at 17:29:53. The bar read
 * "Going live… (taking a little longer than usual)" at once, because the ETA
 * clock started at the first check (36 minutes earlier), and it said "All N
 * automatic safety checks passed" before the checks the arming label starts
 * (17:30:00) turned up as "1 of N checks to finish".
 *
 * The clock now starts at the arm, and finished checks from before the arm
 * are not reported as this publish's pass. No timers, no network.
 */
const { test, expect } = require("./base");
const { API, loadProgress } = require("./publish-progress-harness");
const { loadEntryStatusModel } = require("./test-support");

const BRANCH = "cms/media/hhs-announces-new-ocr-director";
const HASH = "#/collections/media/entries/hhs-announces-new-ocr-director";
const SHA = "af36f60015233013209ff3ed01a59057ef51472b";
const SAVED = "2026-12-04T16:53:34Z";
const ARMED = "2026-12-04T17:29:53Z";
const PRESS_READ = Date.parse("2026-12-04T17:29:55Z");

const done = (name, started) => ({ name, status: "completed", conclusion: "success", started_at: started });
const running = (name, started) => ({ name, status: "in_progress", conclusion: null, started_at: started });

const DRAFT_RUNS = [
  done("e2e / e2e", "2026-12-04T16:59:59Z"),
  done("editorial / validate-content", SAVED),
  done("site-verify / verify", "2026-12-04T16:55:41Z"),
  done("scan / scan", "2026-12-04T16:56:33Z"),
];

const EVENTS = [
  { event: "labeled", label: { name: "decap-cms/pending_review" }, created_at: "2026-12-04T16:53:31Z" },
  { event: "labeled", label: { name: "cms/draft" }, created_at: "2026-12-04T16:58:22Z" },
  { event: "labeled", label: { name: "cms/ready" }, created_at: ARMED },
  { event: "auto_squash_enabled", created_at: "2026-12-04T17:30:06Z" },
];

function routes(runs, events = EVENTS) {
  return {
    [`${API}/pulls?state=open&per_page=100`]: [
      {
        number: 651,
        html_url: "https://github.com/owner/repo/pull/651",
        updated_at: ARMED,
        head: { ref: BRANCH, sha: SHA },
        base: { ref: "main", repo: { default_branch: "main" } },
        labels: [{ name: "cms/draft" }, { name: "cms/ready" }],
        auto_merge: null,
      },
    ],
    [`${API}/git/ref/heads/${BRANCH}`]: { object: { sha: SHA } },
    [`${API}/commits/${SHA}/check-runs?per_page=100`]: { check_runs: runs },
    [`${API}/pulls/651`]: { mergeable: true },
    [`${API}/actions/runs?head_sha=${SHA}&per_page=20`]: { workflow_runs: [] },
    [`${API}/issues/651/events?per_page=100`]: events,
    [`${API}/pulls/651/files?per_page=100`]: [],
  };
}

function words(facts, now) {
  return loadEntryStatusModel().derive(facts, {
    now,
    currentHostname: "example.com",
    canonicalHostname: "example.com",
  });
}

test.describe("publish-progress.js — publishing a draft whose checks already ran (jodidaniel.com#651)", () => {
  test("right after the press: the estimate starts at the arm, and no pass is claimed yet", async () => {
    const { api } = loadProgress(routes(DRAFT_RUNS), { now: PRESS_READ, hash: HASH });
    await api.refresh();
    const facts = api.get().facts;
    expect(facts.armed).toBe(true);
    expect(facts.armedAt).toBe(Date.parse(ARMED));
    expect(facts.startedAt, "the clock starts at the press, not at the save").toBe(Date.parse(ARMED));
    expect(facts.checks).toEqual({ total: 0, pending: [] });

    const got = words(facts, PRESS_READ);
    expect(got.label).toBe("Going live… (about 5 minutes left)");
    expect(got.label).not.toMatch(/longer than usual/);
    expect(got.detail).not.toMatch(/passed/);
    expect(got.waitingOn).toBe("the automatic safety checks to start");
  });

  test("once the arm's own checks start, they are counted as usual", async () => {
    const runs = DRAFT_RUNS.concat([
      running("editorial / validate-content", "2026-12-04T17:30:00Z"),
      running("editorial / auto-merge-when-ready", "2026-12-04T17:30:01Z"),
    ]);
    const now = Date.parse("2026-12-04T17:30:10Z");
    const { api } = loadProgress(routes(runs), { now, hash: HASH });
    await api.refresh();
    const facts = api.get().facts;
    expect(facts.checks).toEqual({ total: 4, pending: ["editorial"] });
    expect(facts.startedAt).toBe(Date.parse(ARMED));
    expect(words(facts, now).label).toBe("Going live… (about 5 minutes left)");
  });

  test("after they pass, the pass is reported", async () => {
    const runs = DRAFT_RUNS.concat([done("editorial / auto-merge-when-ready", "2026-12-04T17:30:01Z")]);
    const now = Date.parse("2026-12-04T17:30:20Z");
    const { api } = loadProgress(routes(runs), { now, hash: HASH });
    await api.refresh();
    const facts = api.get().facts;
    expect(facts.checks).toEqual({ total: 4, pending: [] });
    expect(words(facts, now).detail).toMatch(/All 4 automatic safety checks passed/);
  });

  test("a failed events read falls back to the checks' own clock (no worse than before)", async () => {
    const r = routes(DRAFT_RUNS);
    delete r[`${API}/issues/651/events?per_page=100`];
    const { api } = loadProgress(r, { now: PRESS_READ, hash: HASH });
    await api.refresh();
    const facts = api.get().facts;
    expect(facts.armedAt).toBeNull();
    expect(facts.startedAt).toBe(Date.parse(SAVED));
    expect(facts.checks.total).toBe(4);
  });

  test("the stall timer still runs while the arm's checks have not started", async () => {
    const { api } = loadProgress(routes(DRAFT_RUNS), { now: PRESS_READ, hash: HASH });
    await api.refresh();
    expect(api.get().facts.settledSince).toBe(PRESS_READ);
  });
});

test.describe("publish-progress.js readArmedAt()", () => {
  const { raw } = loadProgress({}, { hash: HASH });

  test("the latest add of an arming label the PR carries, never the auto-merge that follows it", () => {
    const events = EVENTS.concat([
      { event: "unlabeled", label: { name: "cms/ready" }, created_at: "2026-12-04T17:40:00Z" },
      { event: "labeled", label: { name: "cms/ready" }, created_at: "2026-12-04T17:40:01Z" },
      { event: "auto_squash_enabled", created_at: "2026-12-04T17:40:09Z" },
    ]);
    expect(raw.readArmedAt(events, ["cms/ready"])).toBe(Date.parse("2026-12-04T17:40:01Z"));
  });

  test("a PR armed only by native auto-merge uses the auto-merge event", () => {
    expect(raw.readArmedAt(EVENTS, ["cms/draft"])).toBe(Date.parse("2026-12-04T17:30:06Z"));
  });

  test("no matching event, or no list, is unknown", () => {
    expect(raw.readArmedAt([], ["cms/ready"])).toBeNull();
    expect(raw.readArmedAt(null, ["cms/ready"])).toBeNull();
  });
});

// After the merge the clock must not jump back to the save: the merged head's
// checks are the draft's old ones, since arming pushes no commit.
test.describe("publish-progress.js — the press-not-save clock holds after the merge (jodidaniel.com#651)", () => {
  const CLOSED = `${API}/pulls?state=closed&head=owner%3A${encodeURIComponent(BRANCH)}&per_page=5`;
  const MERGE_SHA = "00a40e688190c4b7870465c43289b152ac00e3af";
  const MERGED_AT = "2026-12-04T17:30:43Z";
  const now = Date.parse("2026-12-04T17:30:50Z");

  function mergedRoutes(events) {
    return {
      [`${API}/pulls?state=open&per_page=100`]: [],
      [CLOSED]: [
        {
          number: 651,
          head: { ref: BRANCH, sha: SHA },
          base: { ref: "main", repo: { default_branch: "main" } },
          labels: [{ name: "cms/draft" }, { name: "cms/ready" }],
          merged_at: MERGED_AT,
          merge_commit_sha: MERGE_SHA,
        },
      ],
      [`${API}/commits/${SHA}/check-runs?per_page=100`]: { check_runs: DRAFT_RUNS },
      [`${API}/issues/651/events?per_page=100`]: events,
      [`${API}/pulls/651/files?per_page=100`]: [],
      [`${API}/deployments?environment=production&per_page=1`]: [
        { id: 9, sha: MERGE_SHA, created_at: "2026-12-04T17:30:45Z" },
      ],
      [`${API}/deployments/9/statuses?per_page=1`]: [{ state: "in_progress" }],
    };
  }

  test("the trip is timed from the arm, so the deploy reads about 1 minute, not longer than usual", async () => {
    const { api } = loadProgress(mergedRoutes(EVENTS), { now, hash: HASH });
    await api.refresh();
    const facts = api.get().facts;
    expect(facts.merged).toBe(true);
    expect(facts.checksStartedAt).toBe(Date.parse(ARMED));
    const label = words(facts, now).label;
    expect(label).toBe("Going live… (about 1 minute left)");
  });

  test("a failed events read falls back to the merged head's checks (no worse than before)", async () => {
    const { api } = loadProgress(mergedRoutes(null), { now, hash: HASH });
    await api.refresh();
    expect(api.get().facts.checksStartedAt).toBe(Date.parse(SAVED));
  });
});

// @lane: local — pure unit test for the quiet-pipe site bump (no network)
/*
 * Locks scripts/bump-when-quiet.js, which site-bump-when-quiet.yml runs after
 * each stable release: the sites are bumped once no release is unfinished and
 * no platform pull request is about to merge for the settle window, or at the
 * cap; an unfinished release always holds the bump, even past the cap and
 * under bump-now, because a bump merging under it fails that release.
 */
const fs = require("node:fs");
const path = require("node:path");
const { test, expect } = require("./base");
const { parseYaml } = require("./workflow-yaml-utils");
const { releaseInFlight, prAboutToMerge, lockRef, siteNeedsBump, decide } = require("../scripts/bump-when-quiet");

const MIN = 60_000;
const base = { releaseBusy: false, busyPrs: [], startedAt: 0, quietSince: null, bumpNow: false, quietMs: 15 * MIN, capMs: 240 * MIN };

test.describe("quiet-pipe site bump", () => {
  test("an unfinished release.yml run is in flight; finished ones are not", () => {
    expect(releaseInFlight([{ id: 1, status: "completed" }, { id: 2, status: "in_progress" }])).toBe(true);
    expect(releaseInFlight([{ id: 3, status: "waiting" }])).toBe(true);
    expect(releaseInFlight([{ id: 1, status: "completed" }])).toBe(false);
    expect(releaseInFlight(undefined)).toBe(false);
  });

  test("a pull request is about to merge while a check is running; never as a draft, and not for armed auto-merge alone", () => {
    // Armed with every check finished is stuck (agents-md-sync PR 1349 sat like this for a day).
    expect(prAboutToMerge({ draft: false, auto_merge: { merge_method: "squash" } }, [{ status: "completed" }])).toBe(false);
    expect(prAboutToMerge({ draft: false, auto_merge: { merge_method: "squash" } }, [{ status: "queued" }])).toBe(true);
    expect(prAboutToMerge({ draft: false, auto_merge: null }, [{ status: "in_progress" }])).toBe(true);
    expect(prAboutToMerge({ draft: false, auto_merge: null }, [{ status: "completed" }])).toBe(false);
    expect(prAboutToMerge({ draft: true, auto_merge: {} }, [{ status: "queued" }])).toBe(false);
  });

  test("a site on the latest release, or with its bump PR open, needs no bump", () => {
    const lock = "# comment\nplatform_repo: Adam-S-Daniel/cms-platform\nplatform_ref: v0.1.240\n";
    expect(lockRef(lock)).toBe("v0.1.240");
    expect(lockRef("nothing")).toBe(null);
    expect(siteNeedsBump({ ref: "v0.1.240", openBumpPr: false }, "v0.1.240")).toBe(false);
    expect(siteNeedsBump({ ref: "v0.1.239", openBumpPr: true }, "v0.1.240")).toBe(false);
    expect(siteNeedsBump({ ref: "v0.1.239", openBumpPr: false }, "v0.1.240")).toBe(true);
    expect(siteNeedsBump({ ref: null, openBumpPr: false }, "v0.1.240")).toBe(true);
  });

  test("dispatches only after the settle window of quiet", () => {
    const first = decide({ ...base, now: 10 * MIN });
    expect(first.action).toBe("wait");
    expect(decide({ ...base, now: 20 * MIN, quietSince: first.quietSince }).action).toBe("wait");
    expect(decide({ ...base, now: 25 * MIN, quietSince: first.quietSince }).action).toBe("dispatch");
  });

  test("activity resets the settle window", () => {
    const busy = decide({ ...base, now: 30 * MIN, quietSince: 10 * MIN, busyPrs: [7] });
    expect(busy.action).toBe("wait");
    expect(busy.quietSince).toBe(null);
  });

  test("the cap drops the pull-request condition but never an unfinished release", () => {
    expect(decide({ ...base, now: 240 * MIN, busyPrs: [7] }).action).toBe("dispatch");
    expect(decide({ ...base, now: 300 * MIN, releaseBusy: true }).action).toBe("wait");
  });

  test("bump-now skips the pull-request wait and the settle window, not an unfinished release", () => {
    expect(decide({ ...base, now: 1, bumpNow: true, busyPrs: [7] }).action).toBe("dispatch");
    expect(decide({ ...base, now: 1, bumpNow: true, releaseBusy: true }).action).toBe("wait");
  });

  test("release.yml hands every stable release to the waiter, and the waiter has one running copy", () => {
    const root = path.join(__dirname, "..");
    const release = parseYaml(fs.readFileSync(path.join(root, ".github/workflows/release.yml"), "utf8"));
    expect(release.on.workflow_dispatch.inputs.bump_now.type).toBe("boolean");
    expect(release.jobs.release.permissions.actions).toBe("write");
    const steps = release.jobs.release.steps;
    const handoff = steps.find((s) => typeof s.run === "string" && s.run.includes("gh workflow run site-bump-when-quiet.yml"));
    // always(): a failed release still restarts the waiter, so an earlier release's bump is not lost.
    expect(handoff.if).toBe("${{ always() && inputs.prerelease != true }}");
    // The old immediate fan-out is gone: nothing in release.yml dispatches platform-bump.
    for (const s of steps) expect(String(s.run || "")).not.toContain("gh workflow run platform-bump.yml");

    const waiter = parseYaml(fs.readFileSync(path.join(root, ".github/workflows/site-bump-when-quiet.yml"), "utf8"));
    expect(Object.keys(waiter.on)).toEqual(["workflow_dispatch"]);
    expect(waiter.concurrency["cancel-in-progress"]).toBe(false);
    const job = waiter.jobs["bump-when-quiet"];
    expect(job.steps.some((s) => s.run === "node scripts/bump-when-quiet.js")).toBe(true);
    const env = job.steps.find((s) => s.run === "node scripts/bump-when-quiet.js").env;
    // The give-up point leaves the job time to report before the wall.
    expect(Number(env.GIVE_UP_MINUTES)).toBeLessThan(job["timeout-minutes"]);
    expect(Number(env.CAP_MINUTES)).toBeLessThan(Number(env.GIVE_UP_MINUTES));
  });
});

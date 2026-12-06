// @lane: local — PURE-FS lint on the preview-bucket sweep
/*
 * deploy-preview.yml's teardown removes a closed pull request's preview, but
 * only when the close starts a run; on Dec 6 2026 the preview buckets held
 * 7 GiB for pull requests that were long closed. scripts/sweep-orphaned-previews.js
 * runs in every teardown and removes those. This holds:
 *   - the keep/delete rule, on fixed inputs (no AWS, no network);
 *   - that an unreadable open-pull-request list throws, so nothing is deleted;
 *   - the step's place and shape in the teardown job.
 */
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { test, expect } = require("./base");
const { loadWorkflow } = require("./workflow-yaml-utils");
const { planSweep, listOpenPrs, main } = require("../scripts/sweep-orphaned-previews.js");

const SLUG_SCRIPT = path.join(__dirname, "..", "scripts", "cms-preview-slug.sh");
const realSlug = (ref) => execFileSync("bash", [SLUG_SCRIPT, ref], { encoding: "utf8" }).trim();

test.describe("preview sweep: what is kept", () => {
  const prefixes = [
    "pr-12/", "pr-13/", "pr-0012/", "cms-posts-hello/", "cms-posts-gone/",
    "cms-launch/", "assets/", "pr-x/", "cms-/", "cms-Bad/",
  ];
  const openPrs = [
    { number: 12, headRef: "feature/a" },
    { number: 40, headRef: "cms/posts/hello" },
  ];

  test("open pull requests keep their pr- and cms- prefixes; closed ones are candidates", () => {
    const { keep, candidates } = planSweep({ prefixes, openPrs, slugOf: realSlug });
    expect(keep).toEqual(expect.arrayContaining(["pr-12/", "cms-posts-hello/"]));
    expect(candidates).toEqual(expect.arrayContaining(["pr-13/", "pr-0012/", "cms-posts-gone/"]));
  });

  test("a cms- prefix with no open pull request is only a candidate; the launch stamp decides later", () => {
    const { candidates } = planSweep({ prefixes, openPrs, slugOf: realSlug });
    expect(candidates).toContain("cms-launch/");
  });

  test("anything not shaped like a preview prefix is never a candidate", () => {
    const { keep, candidates } = planSweep({ prefixes, openPrs, slugOf: realSlug });
    for (const p of ["assets/", "pr-x/", "cms-/", "cms-Bad/"]) {
      expect(keep).toContain(p);
      expect(candidates).not.toContain(p);
    }
  });

  test("a long cms branch matches by the same bounded slug the deploy used", () => {
    const ref = `cms/posts/${"a-very-long-entry-title-".repeat(4)}end`;
    const slug = realSlug(ref);
    const { keep } = planSweep({ prefixes: [`cms-${slug}/`], openPrs: [{ number: 1, headRef: ref }], slugOf: realSlug });
    expect(keep).toEqual([`cms-${slug}/`]);
  });
});

test.describe("preview sweep: the open pull request list", () => {
  const page = (n, start = 0) => Array.from({ length: n }, (_, i) => ({ number: start + i + 1, head: { ref: `b${start + i}` } }));
  const fake = (pages) => {
    let i = 0;
    return async () => ({ ok: true, status: 200, json: async () => pages[i++] || [] });
  };

  test("reads one page of open pull requests", async () => {
    const prs = await listOpenPrs({ repo: "o/r", token: "t", fetchImpl: fake([page(99)]) });
    expect(prs).toHaveLength(99);
  });

  test("100 or more open pull requests throws: paging by position can skip one", async () => {
    await expect(listOpenPrs({ repo: "o/r", token: "t", fetchImpl: fake([page(100)]) })).rejects.toThrow("one page");
  });

  test("an HTTP error throws, so the sweep deletes nothing", async () => {
    const fetchImpl = async () => ({ ok: false, status: 502, json: async () => ({}) });
    await expect(listOpenPrs({ repo: "o/r", token: "t", fetchImpl })).rejects.toThrow("502");
  });

  test("a malformed entry throws rather than being skipped", async () => {
    await expect(listOpenPrs({ repo: "o/r", token: "t", fetchImpl: fake([[{ number: 1 }]]) })).rejects.toThrow();
  });
});

test.describe("preview sweep: the teardown step", () => {
  const steps = () => loadWorkflow("deploy-preview.yml").jobs["teardown-preview"].steps;
  const isSweep = (s) => typeof s.run === "string" && s.run.includes("sweep-orphaned-previews.js");
  const sweep = () => steps().find(isSweep);

  test("runs in the teardown job after both prefix deletes, and cannot fail it", () => {
    const all = steps();
    const at = all.findIndex(isSweep);
    expect(at, "teardown has a sweep step").toBeGreaterThan(-1);
    const s = all[at];
    const lastRm = Math.max(...all.map((x, i) => (typeof x.run === "string" && x.run.includes("aws s3 rm") ? i : -1)));
    expect(at).toBeGreaterThan(lastRm);
    expect(s["continue-on-error"]).toBe(true);
  });

  test("passes the token through env, not the run body", () => {
    const s = sweep();
    expect(s.run).not.toContain("${{");
    expect(s.env && s.env.GITHUB_TOKEN).toBe("${{ github.token }}");
  });
});

test.describe("preview sweep: the delete loop", () => {
  const ENV = { PREVIEW_BUCKET: "site-previews", GITHUB_REPOSITORY: "o/r", GITHUB_TOKEN: "t" };
  const deps = (over = {}) => {
    const removed = [];
    const lines = [];
    return {
      removed,
      lines,
      d: {
        listPrefixes: () => ["pr-1/", "pr-2/", "pr-3/", "cms-launch/", "cms-posts-old/", "404.html"],
        listOpen: async () => [{ number: 1, headRef: "feature/x" }],
        slugOf: realSlug,
        hasLaunchStamp: (_b, p) => p === "cms-launch/",
        remove: (_b, p) => removed.push(p),
        log: (l) => lines.push(l),
        ...over,
      },
    };
  };

  test("removes closed pull requests' prefixes and keeps the open one and the launch preview", async () => {
    const t = deps();
    expect(await main(ENV, t.d)).toBe(0);
    expect(t.removed.sort()).toEqual(["cms-posts-old/", "pr-2/", "pr-3/"]);
  });

  test("a pull request that reopens mid-sweep keeps its prefix", async () => {
    let reads = 0;
    const t = deps({
      listOpen: async () => (reads++ === 0 ? [{ number: 1, headRef: "a" }] : [{ number: 1, headRef: "a" }, { number: 2, headRef: "b" }]),
    });
    expect(await main(ENV, t.d)).toBe(0);
    expect(t.removed).not.toContain("pr-2/");
  });

  test("stops at MAX_DELETE", async () => {
    const t = deps();
    expect(await main({ ...ENV, MAX_DELETE: "1" }, t.d)).toBe(0);
    expect(t.removed).toHaveLength(1);
  });

  test("an unreadable pull-request list deletes nothing", async () => {
    const t = deps({ listOpen: async () => { throw new Error("HTTP 502"); } });
    expect(await main(ENV, t.d)).toBe(2);
    expect(t.removed).toEqual([]);
  });

  test("a failed delete stops the sweep", async () => {
    const t = deps({ remove: () => { throw new Error("AccessDenied"); } });
    expect(await main(ENV, t.d)).toBe(2);
    expect(t.lines.join("\n")).toContain("stopped at");
  });

  test("an unreadable launch stamp stops the sweep before that prefix goes", async () => {
    const t = deps({ hasLaunchStamp: () => { throw new Error("head-object failed"); } });
    expect(await main(ENV, t.d)).toBe(2);
    expect(t.removed.some((p) => p.startsWith("cms-"))).toBe(false);
  });
});

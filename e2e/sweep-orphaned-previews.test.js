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
const { planSweep, listOpenPrs } = require("../scripts/sweep-orphaned-previews.js");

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

  test("reads every page", async () => {
    const prs = await listOpenPrs({ repo: "o/r", token: "t", fetchImpl: fake([page(100), page(3, 100)]) });
    expect(prs).toHaveLength(103);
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

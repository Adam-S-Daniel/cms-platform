// @lane: local — PURE-FS lint on the launch preview freshness check
/*
 * deploy-production.yml's `launch-preview` job cannot fail its run, so a
 * failure that repeats leaves the preview frozen behind green runs.
 * scripts/launch-preview-freshness.js is the daily check that notices, run by
 * the `launch-preview-freshness` job in page-frame-live.yml. This holds:
 *   - the verdict rule, on fixed inputs (no clock, no network);
 *   - which sites have a launch preview, from a parsed caller and config;
 *   - that only a well-formed stamp yields a commit;
 *   - the job's shape: daily and manual runs only, read-only, and no
 *     expression inside a `run:` body.
 */
const { test, expect } = require("./base");
const { readWorkflow, parseYaml } = require("./workflow-yaml-utils");
const { previewTarget, stampSha, decide, readStamp, GRACE_MS } = require("../scripts/launch-preview-freshness.js");

const A = "a".repeat(40);
const B = "b".repeat(40);
const NOW = Date.parse("2026-12-03T12:00:00Z");
const ago = (ms) => new Date(NOW - ms).toISOString();
const done = (sha, ms, conclusion = "success") => ({ status: "completed", conclusion, head_sha: sha, updated_at: ago(ms) });
const DAY = 24 * 60 * 60 * 1000;

test.describe("launch preview freshness: the verdict", () => {
  test("the same commit as the newest successful deploy is fresh", () => {
    expect(decide({ runs: [done(A, DAY)], previewSha: A, now: NOW }).verdict).toBe("fresh");
  });

  test("an older commit, long after the deploy, is stale and names both commits", () => {
    const got = decide({ runs: [done(B, DAY), done(A, 2 * DAY)], previewSha: A, now: NOW });
    expect(got.verdict).toBe("stale");
    expect(got.detail).toContain(A);
    expect(got.detail).toContain(B);
  });

  test("a failed or cancelled deploy is not what production holds", () => {
    const runs = [done(B, DAY, "failure"), done(B, DAY, "cancelled"), done(A, 2 * DAY)];
    expect(decide({ runs, previewSha: A, now: NOW }).verdict).toBe("fresh");
  });

  test("a deploy still running, or one inside the grace period, is pending", () => {
    const running = [{ status: "in_progress", conclusion: null, head_sha: B, updated_at: ago(1000) }, done(A, 2 * DAY)];
    expect(decide({ runs: [done(B, DAY), ...running], previewSha: A, now: NOW }).verdict).toBe("pending");
    expect(decide({ runs: [done(B, GRACE_MS - 1)], previewSha: A, now: NOW }).verdict).toBe("pending");
    expect(decide({ runs: [done(B, GRACE_MS)], previewSha: A, now: NOW }).verdict).toBe("stale");
  });

  test("no readable stamp is unreadable once the grace period has passed", () => {
    expect(decide({ runs: [done(B, DAY)], previewSha: null, now: NOW }).verdict).toBe("unreadable");
    expect(decide({ runs: [done(B, 1000)], previewSha: null, now: NOW }).verdict).toBe("pending");
  });

  test("no successful deploy at all gives nothing to compare with", () => {
    expect(decide({ runs: [], previewSha: null, now: NOW }).verdict).toBe("none");
    expect(decide({ runs: [done(B, DAY, "failure")], previewSha: A, now: NOW }).verdict).toBe("none");
    expect(decide({ runs: "nope", previewSha: A, now: NOW }).verdict).toBe("none");
  });
});

test.describe("launch preview freshness: which sites have one", () => {
  const caller = (withKeys) => ({
    jobs: { deploy: { uses: "Adam-S-Daniel/cms-platform/.github/workflows/deploy-production.yml@v0.1.0", with: withKeys } },
  });
  const CONFIG = { cms: { site_gate: { path: "_data/settings.yml", field: "site_live" } } };

  test("a slug, an apex and a cms.site_gate name the preview", () => {
    expect(previewTarget(caller({ launch_preview_slug: "launch", apex_domain: "example.com" }), CONFIG)).toEqual({
      slug: "launch",
      apex: "example.com",
    });
  });

  test("no slug, no cms.site_gate, or no such caller means no launch preview", () => {
    expect(previewTarget(caller({ apex_domain: "example.com" }), CONFIG)).toBeNull();
    expect(previewTarget(caller({ launch_preview_slug: "", apex_domain: "example.com" }), CONFIG)).toBeNull();
    expect(previewTarget(caller({ launch_preview_slug: "launch", apex_domain: "example.com" }), { cms: {} })).toBeNull();
    expect(previewTarget({ jobs: { x: { uses: "o/r/.github/workflows/other.yml@v1", with: { launch_preview_slug: "launch" } } } }, CONFIG)).toBeNull();
    expect(previewTarget(null, CONFIG)).toBeNull();
  });

  test("a slug or apex that cannot be a host name is an error, never a URL", () => {
    for (const slug of ["Launch", "-x", "a.b", "a/b", "x".repeat(52), 7]) {
      expect(previewTarget(caller({ launch_preview_slug: slug, apex_domain: "example.com" }), CONFIG).error, String(slug)).toBeTruthy();
    }
    for (const apex of ["example", "example.com/x", "exa mple.com", "", undefined]) {
      expect(previewTarget(caller({ launch_preview_slug: "launch", apex_domain: apex }), CONFIG).error, String(apex)).toBeTruthy();
    }
  });
});

test.describe("launch preview freshness: the stamp", () => {
  test("only a 40-hex sha in a JSON object counts", () => {
    expect(stampSha(JSON.stringify({ sha: A, deployed_at: "2026-12-03T00:00:00Z" }))).toBe(A);
    for (const bad of ["", "<html>", "null", "[]", JSON.stringify({ sha: "abc" }), JSON.stringify({ sha: A.toUpperCase() }), JSON.stringify({ sha: [A] })]) {
      expect(stampSha(bad), bad).toBeNull();
    }
    expect(stampSha(JSON.stringify({ sha: A, pad: "x".repeat(5000) }))).toBeNull();
    expect(stampSha(undefined)).toBeNull();
  });

  test("a failed or thrown fetch reads as no stamp", async () => {
    const quiet = console.log;
    console.log = () => {};
    try {
      expect(await readStamp("https://preview-cms-launch.example.com/launch-preview.json", async () => ({ ok: false, status: 404 }))).toBeNull();
      expect(
        await readStamp("https://preview-cms-launch.example.com/launch-preview.json", async () => {
          throw new TypeError("offline");
        }),
      ).toBeNull();
      expect(
        await readStamp("https://preview-cms-launch.example.com/launch-preview.json", async () => ({
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ sha: B }),
        })),
      ).toBe(B);
    } finally {
      console.log = quiet;
    }
  });
});

test.describe("page-frame-live.yml: the launch-preview-freshness job", () => {
  const job = parseYaml(readWorkflow("page-frame-live.yml")).jobs["launch-preview-freshness"];

  test("runs on daily and manual runs only, read-only and time-bounded", () => {
    expect(job).toBeTruthy();
    // A push run's conclusion is what cross-post.yml waits on; this job must
    // never be part of it.
    expect(job.if).toBe("inputs.check_all");
    expect(job.permissions).toEqual({ contents: "read", actions: "read" });
    expect(job["timeout-minutes"]).toBeGreaterThan(0);
    expect(job["continue-on-error"]).toBeUndefined();
    expect(job.needs).toBeUndefined();
  });

  test("no run body carries an expression, and the script runs from the platform checkout", () => {
    for (const step of job.steps) {
      expect(String(step.run || ""), step.name).not.toContain("${{");
    }
    const last = job.steps[job.steps.length - 1];
    expect(last.run).toBe("node ./.cms-platform/scripts/launch-preview-freshness.js");
    expect(last.env.CMS_PLATFORM_YAML_PACKAGE).toBe("${{ steps.yaml.outputs.package }}");
    const install = job.steps.find((s) => s.id === "yaml");
    expect(install.run).toContain('"$RUNNER_TEMP/launch-preview-tools"');
    expect(install.run).toContain("--ignore-scripts");
  });
});

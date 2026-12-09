// @lane: local — pure-fs lint on the reusable visual-regression workflow
const fs = require("node:fs");
const path = require("node:path");
const { test, expect } = require("./base");
const { parseYaml } = require("./workflow-yaml-utils");

const WORKFLOW = path.join(__dirname, "..", ".github", "workflows", "visual-regression.yml");
const wf = () => parseYaml(fs.readFileSync(WORKFLOW, "utf8"));

// The page universe: "Detect changed pages" takes it from a scan of the built
// site — the only discovery mode that sees SITE-OWNED collections (e.g.
// adamdaniel.ai's /tools/ pages). When detection ran before the build, the
// scan found no _site and fell back to a hardcoded collection list, silently
// dropping those pages from the regression gate on every PR (the gap that let
// the Tools-section PR auto-pass without its new pages ever being
// screenshotted). The build now happens in `build-head`, so `generate` must
// depend on it and fetch its output before detecting.
test.describe("visual-regression workflow: the build precedes page detection", () => {
  test("generate fetches build-head's site before it detects changed pages", () => {
    const w = wf();
    expect(w.jobs["build-head"].steps.some((s) => /build jekyll site/i.test(s.name || ""))).toBe(true);
    expect([].concat(w.jobs.generate.needs)).toContain("build-head");
    expect(w.jobs.generate.if).toContain("needs.build-head.result == 'success'");
    const names = w.jobs.generate.steps.map((s) => s.name || "");
    const fetch = names.indexOf("Fetch the pull request's build");
    const detect = names.findIndex((n) => /detect changed pages/i.test(n));
    expect(fetch).toBeGreaterThanOrEqual(0);
    expect(w.jobs.generate.steps[fetch].with.path, "detect-changed-pages scans SITE_ROOT/_site").toBe("site/_site");
    expect(fetch).toBeLessThan(detect);
  });
});

// The byte-identical prefilter rewrites page-changes.json, so it must run
// after "Detect changed pages" writes it and before the screenshot step
// reads it (e2e/build-identical-pages.js). It must also fail open: an error
// there may cost time, never the regression check.
test.describe("visual-regression workflow: byte-identical prefilter", () => {
  test("runs between detection and the screenshots, and cannot fail the job", () => {
    const steps = wf().jobs.generate.steps || [];
    const names = steps.map((s) => s.name || "");
    const detect = names.findIndex((n) => /detect changed pages/i.test(n));
    const prefilter = steps.findIndex((s) => /build-identical-pages\.js/.test(s.run || ""));
    const shots = names.findIndex((n) => /run regression video screenshots/i.test(n));
    expect(prefilter, "generate must run e2e/build-identical-pages.js").toBeGreaterThan(detect);
    expect(prefilter).toBeLessThan(shots);
    expect(steps[prefilter]["continue-on-error"]).toBe(true);
  });
});

// #1197: the pull request's own code (Gemfile, _plugins, pinned gems) runs
// only in build-head. The job whose output decides the required gate must not
// run it, restore a cache that job could have written, or let a committed
// node_modules/ sit on its module path.
test.describe("visual-regression workflow: pull request code never runs where the verdict is made", () => {
  test("only build-head builds the pull request; generate runs no Ruby and restores no cache", () => {
    const w = wf();
    for (const job of ["generate", "build-base"]) {
      for (const s of w.jobs[job].steps) {
        expect(String(s.uses || ""), `${job}: ${s.name}`).not.toMatch(/^actions\/cache@/);
        if (String(s.uses || "").startsWith("ruby/setup-ruby@")) {
          expect(s.with["bundler-cache"], `${job} must not restore a bundle build-head could write`).toBe(false);
        }
        if (String(s.uses || "").startsWith("actions/setup-node@")) {
          expect((s.with || {}).cache, `${job} must not restore an npm cache`).toBeUndefined();
        }
      }
    }
    const gen = w.jobs.generate;
    expect(gen.steps.some((s) => String(s.uses || "").startsWith("ruby/setup-ruby@"))).toBe(false);
    expect(gen.steps.some((s) => /\b(bundle|jekyll)\b/.test(String(s.run || "")))).toBe(false);
    const siteCheckout = gen.steps.find((s) => s.name === "Checkout");
    expect(siteCheckout.with.path, "the site tree stays off the platform scripts' module path").toBe("site");
    expect(gen.env.SITE_ROOT).toBe("${{ github.workspace }}/site");
    // build-base builds the merge base (main's own code), never the head.
    const base = w.jobs["build-base"].steps.find((s) => String(s.uses || "").startsWith("actions/checkout@"));
    expect(base.with.ref).toBe("${{ needs.detect.outputs.base-sha }}");
    // build-head holds nothing worth stealing.
    const head = w.jobs["build-head"];
    expect(head.permissions).toEqual({ contents: "read" });
    expect(JSON.stringify(head)).not.toMatch(/secrets\.|aws-actions|id-token/);
  });

  test("a missing, empty or comparison-free diffs.json fails instead of reading as zero", () => {
    const compute = wf().jobs.generate.steps.find((s) => s.id === "compute");
    expect(compute.run).not.toMatch(/treating as 0/);
    expect(compute.run).toContain("was not written; the regression result is unknown");
    expect(compute.run).toContain("is empty; the regression result is unknown");
    expect(compute.run).toContain("the capture failed");
    expect(compute["continue-on-error"]).toBeFalsy();
  });

  test("approve-regression fails when the head build failed or generate never ran after it", () => {
    const run = wf().jobs["approve-regression"].steps[0].run;
    expect(run).toContain('"$HEAD_RESULT" = "failure"');
    expect(run).toContain('[ "$HEAD_RESULT" = "success" ] && [ "$GENERATE_RESULT" != "success" ]');
  });
});

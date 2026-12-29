// @lane: local — pure-fs lint of four reusable workflows. Platform-internal
// (reads .github/workflows) — registered in playwright.config.js PLATFORM_META_SPECS.
//
// Owner decision, 2026-12-28 (docs/CI-INVARIANTS.md, "No npm cache in the pull
// request harness jobs"): these jobs install the harness with no npm cache. A
// job running pull request code shares the pull request's cache scope with
// them, so a restored cache could overwrite what they run.
const fs = require("node:fs");
const path = require("node:path");
const { test, expect } = require("./base");
const { parseYaml } = require("./workflow-yaml-utils");

const JOBS = [
  ["e2e-tests.yml", "project"],
  ["visual-regression.yml", "generate"],
  ["preview-media.yml", "media-probe"],
  ["parity-preview.yml", "parity-probe"],
];

for (const [file, name] of JOBS) {
  test(`${file} ${name}: npm ci runs with no npm cache`, () => {
    const doc = parseYaml(fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", file), "utf8"));
    const steps = doc.jobs[name].steps;
    expect(steps.some((s) => /\bnpm ci\b/.test(String(s.run || ""))), "this job still installs the harness").toBe(true);
    const node = steps.filter((s) => String(s.uses || "").startsWith("actions/setup-node@"));
    expect(node).toHaveLength(1);
    expect((node[0].with || {}).cache).toBeUndefined();
    expect(steps.filter((s) => /^actions\/cache(\/restore)?@/.test(String(s.uses || "")))).toEqual([]);
  });
}

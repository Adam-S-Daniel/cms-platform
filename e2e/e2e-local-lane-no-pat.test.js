// @lane: local — pure-fs lint of the platform's e2e reusable (#1197).
//
// The local lane builds the pull request's own tree: playwright.config.js's
// webServer runs `bundle exec jekyll build` inside the "Run Playwright suite"
// step, so the PR's Gemfile and _plugins/*.rb run there with that step's env.
// CMS_E2E_PAT can approve the `regression-review` gate and start workflows, so
// it must never reach a step of the local lane. Every env value naming the
// secret must therefore be one of the two guarded forms below, which resolve to
// '' (and to the job's own GITHUB_TOKEN) when `inputs.target` is `local`.
//
// The preview jobs run no pull request code but restore the apt cache, which
// pull request code could plant (docs/CI-INVARIANTS.md, "The apt cache stays
// on"), so no job of theirs may name the secret at all.
//
// Platform-internal (reads .github/workflows), so it is in PLATFORM_META_SPECS.
const { test, expect } = require("@playwright/test");
const { parseYaml, readWorkflow } = require("./workflow-yaml-utils");

const GUARDED = new Set([
  "${{ inputs.target != 'local' && secrets.CMS_E2E_PAT || '' }}",
  "${{ inputs.target != 'local' && secrets.CMS_E2E_PAT || secrets.GITHUB_TOKEN }}",
]);

function* envValues(wf) {
  for (const [jobName, job] of Object.entries(wf.jobs || {})) {
    for (const [k, v] of Object.entries(job.env || {})) yield { where: `${jobName}.env.${k}`, v };
    for (const step of job.steps || []) {
      for (const [k, v] of Object.entries(step.env || {})) yield { where: `${jobName}/${step.name || step.id}.env.${k}`, v };
      for (const [k, v] of Object.entries(step.with || {})) yield { where: `${jobName}/${step.name || step.id}.with.${k}`, v };
    }
  }
}

test("no step of the e2e reusable can hand CMS_E2E_PAT to the local lane", () => {
  const wf = parseYaml(readWorkflow("e2e-tests.yml"));
  const naming = [...envValues(wf)].filter(({ v }) => typeof v === "string" && /secrets\s*\.\s*CMS_E2E_PAT/i.test(v));
  expect(naming.length, "the PAT is still wired somewhere, or this lint reads nothing").toBeGreaterThan(0);
  for (const { where, v } of naming) {
    expect(GUARDED.has(v.trim()), `${where} = ${v}: not guarded against target=local`).toBe(true);
  }
  // Nothing passes the whole secrets context on.
  expect(readWorkflow("e2e-tests.yml")).not.toMatch(/toJSON\(\s*secrets\s*\)/i);
});

for (const file of ["parity-preview.yml", "preview-media.yml", "visual-regression.yml"]) {
  test(`no job of ${file} names CMS_E2E_PAT`, () => {
    const jobs = JSON.stringify(parseYaml(readWorkflow(file)).jobs);
    expect(jobs).toContain("install-playwright-browsers");
    expect(jobs).not.toMatch(/secrets\s*\.\s*CMS_E2E_PAT/i);
    expect(jobs).not.toMatch(/toJSON\(\s*secrets\s*\)/i);
  });
}

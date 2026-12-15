const fs = require("node:fs");
const path = require("node:path");
const { test, expect } = require("./base");
const { parseYaml } = require("./workflow-yaml-utils");
const { requiredContexts, reusableBasename, workflowOn } = require("./required-context-cancellable-utils");

// One required context, one publisher, and no path filter on its trigger.
//
// The consumers' REQUIRED `e2e / e2e` used to have two publishers: the heavy
// lane (`e2e-tests.yml`, trigger-level `paths-ignore`) and a companion stub
// (`e2e-stub.yml`, the same list as `paths`) that reported a synthetic success
// with the same check name. The two filters are not complements. `paths` fires
// when ANY changed file matches; `paths-ignore` skips only when EVERY changed
// file matches. A pull request that changes `AGENTS.md` and one other file
// fires both, and the stub's success arrives minutes before the real lane's
// `e2e` gate job even exists as a check run. In the two weeks from 2026-11-30
// the stub ran 50 times and the real lane ran on the same head commit for 46
// of them; adamdaniel.ai pull request 5374 and jodidaniel.com pull request 719
// both auto-merged inside that gap on 2026-12-08, before the real check run
// started.
//
// So the salience decision lives INSIDE the one workflow (the `paths_ignore`
// input of e2e-tests.yml, decided by .github/actions/content-route), the
// trigger stays broad, and the job reports either way. This lint parses the
// canonical thin callers and the reusables they call, and fails on either
// half of the old shape: a second publisher of a required context, or a
// `paths` / `paths-ignore` filter on the trigger of the one that publishes it.
//
// SCOPE: the templates under examples/site, absent from a consumed checkout
// (every test here skips there). A consumer's own copies are covered by
// e2e/consumer-required-check-mirrors.test.js.

const REPO_ROOT = path.resolve(__dirname, "..");
const MANIFEST = path.join(REPO_ROOT, "repo-settings.yml");
const CALLER_DIR = path.join(REPO_ROOT, "examples", "site", ".github", "workflows");
const REUSABLE_DIR = path.join(REPO_ROOT, ".github", "workflows");
const HAVE_TEMPLATES = fs.existsSync(CALLER_DIR) && fs.existsSync(MANIFEST);
const SKIP = "examples/site callers or repo-settings.yml absent (consumed checkout)";
const CONSUMER_RULESET = "consumer-main";

const isMapping = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

// Every status context the workflows in `callerDir` can publish, as
// `{ context, file, job }`. A job that calls a reusable publishes
// `<caller job> / <reusable job>`; any other job publishes its own name. A
// name built from an expression (a matrix leg) is kept as written: it can
// never equal a ruleset's literal context, which is all this is compared to.
function publishedContexts(callerDir, reusableDir) {
  const published = [];
  const unreadable = [];
  let parsed = 0;
  for (const file of fs.readdirSync(callerDir).filter((f) => /\.ya?ml$/.test(f)).sort()) {
    const doc = parseYaml(fs.readFileSync(path.join(callerDir, file), "utf8"));
    if (!isMapping(doc) || !isMapping(doc.jobs)) {
      unreadable.push(`${file}: no jobs mapping`);
      continue;
    }
    parsed += 1;
    for (const [jobId, job] of Object.entries(doc.jobs)) {
      if (!isMapping(job)) continue;
      const callerName = String(job.name != null ? job.name : jobId);
      if (job.uses == null) {
        published.push({ context: callerName, file, job: jobId });
        continue;
      }
      const base = reusableBasename(job.uses);
      const reusablePath = base ? path.join(reusableDir, base) : null;
      if (!reusablePath || !fs.existsSync(reusablePath)) {
        unreadable.push(`${file}: job ${jobId} uses ${String(job.uses)}`);
        continue;
      }
      const reusable = parseYaml(fs.readFileSync(reusablePath, "utf8"));
      if (!isMapping(reusable) || !isMapping(reusable.jobs)) {
        unreadable.push(`${file}: ${base} has no jobs mapping`);
        continue;
      }
      for (const [calledId, called] of Object.entries(reusable.jobs)) {
        const calledName = String(isMapping(called) && called.name != null ? called.name : calledId);
        published.push({ context: `${callerName} / ${calledName}`, file, job: jobId });
      }
    }
  }
  return { published, unreadable, parsed };
}

function requiredConsumerContexts() {
  return requiredContexts(parseYaml(fs.readFileSync(MANIFEST, "utf8")) || {}, CONSUMER_RULESET);
}

test.describe("a required consumer context has one publisher and no path-filtered trigger", () => {
  test("the scan read the callers, the reusables and the required set", () => {
    test.skip(!HAVE_TEMPLATES, SKIP);
    const { published, unreadable, parsed } = publishedContexts(CALLER_DIR, REUSABLE_DIR);
    expect(parsed, "no canonical caller parsed: every assertion below would be vacuous").toBeGreaterThan(0);
    expect(unreadable, "a caller or the reusable it calls could not be read").toEqual([]);
    const required = requiredConsumerContexts();
    expect(required, `${CONSUMER_RULESET} must require at least one context`).not.toEqual([]);
    expect(required, "the context this lint exists for must still be required").toContain("e2e / e2e");
    expect(published.map((p) => p.context)).toContain("e2e / e2e");
  });

  test("every required context is published by exactly one canonical caller job", () => {
    test.skip(!HAVE_TEMPLATES, SKIP);
    const { published } = publishedContexts(CALLER_DIR, REUSABLE_DIR);
    const wrong = [];
    for (const context of requiredConsumerContexts()) {
      const by = published.filter((p) => p.context === context).map((p) => `${p.file} (job ${p.job})`);
      if (by.length !== 1) wrong.push(`${context}: ${by.length} publishers [${by.join(", ")}]`);
    }
    expect(
      wrong,
      "A required context needs exactly ONE publisher. Zero deadlocks every pull request. Two " +
        "(a real lane plus a same-named stub behind the inverse path filter) both fire on a mixed " +
        "changeset, and the stub's success satisfies the ruleset before the real lane has " +
        "reported. Decide salience inside the one workflow instead.",
    ).toEqual([]);
  });

  test("the caller that publishes `e2e / e2e` has no `paths` or `paths-ignore` on its trigger", () => {
    test.skip(!HAVE_TEMPLATES, SKIP);
    const { published } = publishedContexts(CALLER_DIR, REUSABLE_DIR);
    const files = [...new Set(published.filter((p) => p.context === "e2e / e2e").map((p) => p.file))];
    expect(files.length, "no caller publishes e2e / e2e").toBeGreaterThan(0);
    for (const file of files) {
      const on = workflowOn(parseYaml(fs.readFileSync(path.join(CALLER_DIR, file), "utf8")));
      expect(isMapping(on), `${file}: \`on:\` must parse as a mapping`).toBe(true);
      const pr = on.pull_request;
      expect(isMapping(pr), `${file}: must declare an \`on.pull_request:\` block`).toBe(true);
      for (const key of ["paths", "paths-ignore"]) {
        expect(
          pr[key],
          `${file}: \`on.pull_request.${key}\` skips the whole workflow, so the REQUIRED e2e / e2e ` +
            "is never reported and the pull request waits forever. Keep the trigger broad and " +
            "pass the list as the `paths_ignore` input: the job then reports success without " +
            "running a test when every changed path is on it.",
        ).toBeUndefined();
      }
    }
  });

  test("the caller hands the reusable a `paths_ignore` list the route can read", () => {
    test.skip(!HAVE_TEMPLATES, SKIP);
    const doc = parseYaml(fs.readFileSync(path.join(CALLER_DIR, "e2e-tests.yml"), "utf8"));
    const list = (((doc.jobs || {}).e2e || {}).with || {}).paths_ignore;
    expect(typeof list, "examples/site e2e-tests.yml must pass `paths_ignore` as a block string").toBe("string");
    const { parsePatterns } = require("./paths-ignore-route");
    expect(parsePatterns(list).length).toBeGreaterThan(0);
    const reusable = parseYaml(fs.readFileSync(path.join(REUSABLE_DIR, "e2e-tests.yml"), "utf8"));
    const inputs = (workflowOn(reusable).workflow_call || {}).inputs || {};
    expect(isMapping(inputs.paths_ignore), "the reusable must declare the `paths_ignore` input").toBe(true);
    const route = reusable.jobs.project.steps.find((s) => s.id === "route");
    expect(route.with["paths-ignore"]).toBe("${{ inputs.paths_ignore }}");
  });

  test("the AGENTS.md sync's changeset routes ignored on the template list (#1276)", () => {
    // Owner decision 2026-12-14: the synced contributor-rules file is prose the
    // suite cannot observe, so a sync wave must not run the browser matrix.
    test.skip(!HAVE_TEMPLATES, SKIP);
    const doc = parseYaml(fs.readFileSync(path.join(CALLER_DIR, "e2e-tests.yml"), "utf8"));
    const list = doc.jobs.e2e.with.paths_ignore;
    const { routePaths } = require("./paths-ignore-route");
    expect(routePaths(["AGENTS.md", ".github/fleet-contributor-rules.md"], list).route).toBe("ignored");
  });
});

module.exports = { publishedContexts };

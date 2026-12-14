const fs = require("node:fs");
const path = require("node:path");
const YAML = require("yaml");
const { test, expect } = require("./base");
const { parsePatterns, matcherFor } = require("./paths-ignore-route");

// CONSUMER-mode twin of e2e/required-context-single-publisher.test.js: the
// same shape, checked on the workflows a site actually ships.
//
// The file keeps its old name (it is quoted, unregistered on purpose, in
// playwright.config.js and cited by sibling consumer lints). It used to lock
// a PAIR: `e2e-tests.yml` with a trigger-level `paths-ignore`, and
// `e2e-stub.yml` reporting the same REQUIRED `e2e / e2e` behind the mirrored
// `paths`. The pair was never a partition. `paths` fires when ANY changed file
// matches; `paths-ignore` skips only when EVERY changed file matches, so a
// mixed pull request fired both and the stub's success arrived minutes before
// the real lane's gate job existed. adamdaniel.ai pull request 5374 and
// jodidaniel.com pull request 719 auto-merged in that gap on 2026-12-08.
//
// The shape now: ONE workflow publishes `e2e / e2e`. Its trigger has no path
// filter, so it always reports; the paths the suite cannot observe go in the
// `paths_ignore` input, and the job succeeds without running a test when every
// changed path is on that list.
//
// WHY THIS RUNS ON THE CONSUMER, AND WHAT A RED HERE MEANS. `platform-bump`
// re-pins a site's callers and deletes `e2e-stub.yml` (it left the canonical
// set), but it does not rewrite a caller that already exists. A site whose
// `e2e-tests.yml` still carries `paths-ignore` after that bump would publish
// `e2e / e2e` from NOTHING on a docs-only pull request, which then waits
// forever. This lint runs in the site's own e2e lane, on the bump or candidate
// pull request itself (it changes workflow files, so the lane runs), and keeps
// that pull request red until the caller is converted:
//
//   1. delete the `paths-ignore:` block under `on.pull_request` in
//      .github/workflows/e2e-tests.yml;
//   2. add the same entries, one per line, as `paths_ignore: |` under the `e2e`
//      job's `with:` (see examples/site/.github/workflows/e2e-tests.yml);
//   3. make sure .github/workflows/e2e-stub.yml is gone.
//
// Deliberately absent from PLATFORM_META_SPECS, like its siblings: registering
// it would testIgnore it on every consumer lane, the only place it has a
// subject. With SITE_ROOT unset (platform self-CI) every test skips.

const CONSUMER = !!process.env.SITE_ROOT;
const WORKFLOWS_DIR = CONSUMER ? path.join(process.env.SITE_ROOT, ".github", "workflows") : null;
const HEAVY = "e2e-tests.yml";
const STUB = "e2e-stub.yml";

const SKIP_REASON =
  "SITE_ROOT is unset (platform self-CI): a consumer's own .github/workflows tree is not present " +
  "here; e2e/required-context-single-publisher.test.js covers the examples templates.";

const isMapping = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

function readWorkflowFile(name) {
  const file = path.join(WORKFLOWS_DIR, name);
  expect(fs.existsSync(file), `${file} does not exist: nothing would publish the required e2e / e2e`).toBe(true);
  const doc = YAML.parse(fs.readFileSync(file, "utf8"));
  expect(isMapping(doc), `${name} must parse to a YAML mapping`).toBe(true);
  return doc;
}

// The `e2e` caller job of the consumer's e2e-tests.yml, ASSERTED to be the job
// that publishes `e2e / e2e` through the platform's e2e-tests.yml reusable.
function heavyJob() {
  const doc = readWorkflowFile(HEAVY);
  const job = (isMapping(doc.jobs) ? doc.jobs : {}).e2e;
  expect(isMapping(job), `${HEAVY} must define a job with the id \`e2e\` (the context's first half)`).toBe(true);
  expect(job.name === undefined || job.name === "e2e", `${HEAVY}: the \`e2e\` job must not be renamed`).toBe(true);
  expect(String(job.uses || ""), `${HEAVY}: the \`e2e\` job must call the platform's e2e-tests.yml reusable`).toMatch(
    /\/\.github\/workflows\/e2e-tests\.yml@/,
  );
  return { doc, job };
}

test.describe("consumer `e2e / e2e`: one publisher, and its trigger has no path filter", () => {
  test("the trigger of e2e-tests.yml has no `paths` or `paths-ignore`", () => {
    test.skip(!CONSUMER, SKIP_REASON);
    const { doc } = heavyJob();
    const on = doc.on;
    expect(
      isMapping(on),
      `${HEAVY}: the \`on:\` block must parse as a mapping of trigger names (got ${JSON.stringify(on)})`,
    ).toBe(true);
    const pr = on.pull_request;
    expect(isMapping(pr), `${HEAVY}: must declare an \`on.pull_request:\` block`).toBe(true);
    for (const key of ["paths", "paths-ignore"]) {
      expect(
        pr[key],
        `${HEAVY}: \`on.pull_request.${key}\` skips the whole workflow, so the REQUIRED e2e / e2e is ` +
          "never reported on the pull requests it filters out and they wait forever (there is no " +
          "stub any more). Delete the block and pass the same entries as the `paths_ignore` input " +
          "under the `e2e` job's `with:`.",
      ).toBeUndefined();
    }
  });

  test("no second workflow publishes an `e2e / ...` context", () => {
    test.skip(!CONSUMER, SKIP_REASON);
    heavyJob();
    expect(
      fs.existsSync(path.join(WORKFLOWS_DIR, STUB)),
      `${STUB} must be deleted: it reports the same e2e / e2e as the real lane, fires alongside it ` +
        "on any pull request that touches one listed path, and goes green first.",
    ).toBe(false);
    const others = [];
    let parsed = 0;
    for (const name of fs.readdirSync(WORKFLOWS_DIR).filter((f) => /\.ya?ml$/.test(f)).sort()) {
      const doc = YAML.parse(fs.readFileSync(path.join(WORKFLOWS_DIR, name), "utf8"));
      if (!isMapping(doc) || !isMapping(doc.jobs)) continue;
      parsed += 1;
      if (name === HEAVY) continue;
      for (const [jobId, job] of Object.entries(doc.jobs)) {
        if (!isMapping(job) || job.uses == null) continue;
        if (String(job.name != null ? job.name : jobId) === "e2e") others.push(`${name} (job ${jobId})`);
      }
    }
    expect(parsed, "this lint must examine a non-zero number of workflow files").toBeGreaterThan(0);
    expect(
      others,
      "a caller job named `e2e` in another workflow publishes `e2e / <job>` contexts next to the " +
        "real lane's. Rename that job.",
    ).toEqual([]);
  });

  test("a `paths_ignore` list, when the caller passes one, is one the route can read", () => {
    test.skip(!CONSUMER, SKIP_REASON);
    const { job } = heavyJob();
    const list = (isMapping(job.with) ? job.with : {}).paths_ignore;
    // No list is a valid choice: the suite then runs on every pull request.
    test.skip(list === undefined, `${HEAVY} passes no paths_ignore: the suite runs on every pull request`);
    expect(typeof list, `${HEAVY}: \`paths_ignore\` must be a block string, one pattern per line`).toBe("string");
    const patterns = parsePatterns(list);
    expect(patterns.length, `${HEAVY}: \`paths_ignore\` is set but lists nothing`).toBeGreaterThan(0);
    const unknown = patterns.filter((p) => {
      try {
        matcherFor(p);
        return false;
      } catch (err) {
        // The throw IS the answer: this pattern's shape is not supported.
        return err instanceof Error;
      }
    });
    expect(
      unknown,
      "e2e/paths-ignore-route.js reads an exact path or `dir/**` and refuses the WHOLE list on " +
        "anything else, so one such entry silently turns the skip off for every pull request.",
    ).toEqual([]);
  });
});

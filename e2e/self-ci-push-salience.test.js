// @lane: local — runs scripts/self-ci-push-salience.sh in throwaway git repos
// and parses the platform's own self-ci.yml; no network.
//
// Post-merge (push to main) runs of five self-CI lanes skip their work when the
// push changed nothing the lane reads (cms-platform#1271 decision 1 and the
// fleet audit's "limit the post-merge runs", 2026-12-14). Pull requests always
// run in full: the six lanes publish REQUIRED contexts, and decision 2 is no
// change to required checks. Every doubt runs the lane.
const { test, expect } = require("./base");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { readWorkflow, parseYaml } = require("./workflow-yaml-utils");
const { createSandbox } = require("./git-fixture");

const SCRIPT = path.resolve(__dirname, "..", "scripts", "self-ci-push-salience.sh");
const GATED = ["actionlint", "ruby-theme-specs", "plugin-validate", "cfn-lint", "python-unit-tests"];

test.describe("self-ci-push-salience.sh: decisions", () => {
  let sb;
  test.afterEach(() => sb && sb.cleanup());

  function decide(lane, eventName, payload, repo) {
    const eventPath = path.join(sb.root, `event-${Math.random().toString(36).slice(2)}.json`);
    fs.writeFileSync(eventPath, JSON.stringify(payload));
    const out = execFileSync("bash", [SCRIPT, lane], {
      cwd: repo,
      env: { ...sb.env, GITHUB_EVENT_NAME: eventName, GITHUB_EVENT_PATH: eventPath },
      encoding: "utf8",
    });
    const lines = out.split("\n").filter(Boolean);
    expect(lines, `exactly one output line, got: ${JSON.stringify(out)}`).toHaveLength(1);
    const m = /^run=(true|false)$/.exec(lines[0]);
    expect(m, lines[0]).toBeTruthy();
    return m[1] === "true";
  }

  function pushOf(files) {
    sb = createSandbox("self-ci-salience-");
    const repo = sb.initRepo("site");
    const before = sb.commit(repo, { "seed.txt": "base\n" }, "base");
    const after = sb.commit(repo, files, "change");
    return { repo, before, after };
  }

  test("a pull request always runs, whatever it changes", () => {
    const { repo, before, after } = pushOf({ "docs/a.md": "x\n" });
    const payload = { pull_request: { base: { sha: before }, head: { sha: after } }, before, after };
    for (const lane of GATED) expect(decide(lane, "pull_request", payload, repo)).toBe(true);
  });

  const CASES = [
    // [changed files, lanes that must run]
    [{ "docs/a.md": "x\n" }, []],
    [{ "README.md": "x\n", LICENSE: "x\n" }, []],
    [{ ".github/workflows/deploy.yml": "x\n" }, ["actionlint", "python-unit-tests"]],
    [{ "examples/site/.github/workflows/e2e-tests.yml": "x\n" }, ["actionlint", "ruby-theme-specs", "python-unit-tests"]],
    [{ "theme/_layouts/post.html": "x\n" }, ["ruby-theme-specs"]],
    [{ "infrastructure/rum/template.yaml": "x\n" }, ["cfn-lint"]],
    // scripts/analytics_stacks' pytest suite reads these (#1331).
    [{ "infrastructure/analytics/template.yaml": "x\n" }, ["cfn-lint", "python-unit-tests"]],
    [{ "oauth-proxy/lambda.py": "x\n" }, ["cfn-lint", "python-unit-tests"]],
    [{ "analytics-api/lambda.py": "x\n" }, ["cfn-lint", "python-unit-tests"]],
    [{ "skills/x/SKILL.md": "x\n" }, ["plugin-validate", "python-unit-tests"]],
    [{ "plugin.json": "{}\n" }, ["plugin-validate"]],
    [{ "scripts/cross_post/cross_post.py": "x\n" }, ["ruby-theme-specs", "python-unit-tests"]],
    [{ "docs/skill-impact.md": "x\n" }, ["python-unit-tests"]],
    [{ "e2e/some.test.js": "x\n" }, []],
    // The workflow itself and this script make every lane salient.
    [{ ".github/workflows/self-ci.yml": "x\n" }, GATED],
    [{ "scripts/self-ci-push-salience.sh": "x\n" }, GATED],
    [{ ".github/actions/content-route/action.yml": "x\n" }, GATED],
  ];

  for (const [files, want] of CASES) {
    test(`push touching ${Object.keys(files).join(" + ")} runs: ${want.join(", ") || "none"}`, () => {
      const { repo, before, after } = pushOf(files);
      for (const lane of GATED) {
        expect(decide(lane, "push", { ref: "refs/heads/main", before, after }, repo), lane).toBe(want.includes(lane));
      }
    });
  }

  test("several commits in one push: any salient file runs the lane", () => {
    sb = createSandbox("self-ci-salience-");
    const repo = sb.initRepo("site");
    const a = sb.commit(repo, { "seed.txt": "base\n" }, "base");
    sb.commit(repo, { "docs/a.md": "x\n" }, "docs");
    const c = sb.commit(repo, { "theme/_includes/x.html": "x\n" }, "theme");
    expect(decide("ruby-theme-specs", "push", { before: a, after: c }, repo)).toBe(true);
    expect(decide("cfn-lint", "push", { before: a, after: c }, repo)).toBe(false);
  });

  test("every doubt runs the lane (fail-safe)", () => {
    const { repo, before, after } = pushOf({ "docs/a.md": "x\n" });
    const zero = "0".repeat(40);
    const runs = (lane, payload) => decide(lane, "push", payload, repo);
    expect(runs("cfn-lint", {})).toBe(true);
    expect(runs("cfn-lint", { before: zero, after })).toBe(true);
    expect(runs("cfn-lint", { before, after: zero })).toBe(true);
    expect(runs("cfn-lint", { before: "not-a-sha", after })).toBe(true);
    // A commit this repo does not have, and no origin to fetch it from.
    expect(runs("cfn-lint", { before: "1".repeat(40), after })).toBe(true);
    // An empty diff.
    expect(runs("cfn-lint", { before: after, after })).toBe(true);
    // An unknown lane, and node-unit-lints, which is never gated.
    expect(runs("no-such-lane", { before, after })).toBe(true);
    expect(runs("node-unit-lints", { before, after })).toBe(true);
    // The same push is skipped when nothing is in doubt.
    expect(runs("cfn-lint", { before, after })).toBe(false);
  });
});

test.describe("self-ci.yml: the push gate's wiring", () => {
  const wf = parseYaml(readWorkflow("self-ci.yml"));

  test("the trigger keeps no path filter and the jobs keep no job-level if", () => {
    for (const ev of ["pull_request", "push"]) {
      const t = (wf.on || wf[true])[ev] || {};
      expect(t.paths, ev).toBeUndefined();
      expect(t["paths-ignore"], ev).toBeUndefined();
    }
    for (const [name, job] of Object.entries(wf.jobs)) expect(job.if, name).toBeUndefined();
  });

  for (const lane of GATED) {
    test(`${lane}: salience right after checkout, every later step gated or pull-request only`, () => {
      const steps = wf.jobs[lane].steps;
      expect(steps[0].name).toBe("Checkout");
      expect(steps[1].id).toBe("salience");
      expect(steps[1].run).toContain(`scripts/self-ci-push-salience.sh ${lane}`);
      // The step can never fail the job: a non-zero script still writes run=true.
      expect(steps[1].run).toMatch(/\|\|\s*echo "run=true" >> "\$GITHUB_OUTPUT"/);
      for (const s of steps.slice(2)) {
        const cond = String(s.if || "");
        const gated = cond.includes("steps.salience.outputs.run != 'false'");
        const prOnly = cond.includes("github.event_name == 'pull_request'");
        expect(gated || prOnly, `step "${s.name}" must be gated`).toBe(true);
      }
    });
  }

  test("node-unit-lints is never gated: its lints read the whole tree", () => {
    const steps = wf.jobs["node-unit-lints"].steps;
    expect(steps.some((s) => s.id === "salience")).toBe(false);
  });
});

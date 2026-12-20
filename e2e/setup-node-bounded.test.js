// @lane: local — pure-fs workflow lint; no browser, no build, no network.
//
// Lint: every `actions/setup-node` step carries its own step-level
// `timeout-minutes`, small enough to fire before the job's wall.
//
// WHY THIS EXISTS (#1375, measured 2026-12-18; the full write-up is in
// docs/CI-INVARIANTS.md, "A step that downloads Node carries its own wall").
// The ubuntu-26.04 image does not carry Node 20 (its tool cache holds 22, 24
// and 26), so every setup-node step then DOWNLOADED it (the workflows ask for
// 24 since v0.1.244, a cache hit). Five consumer jobs stalled
// in that step in one evening. In four (adamdaniel.ai jobs 155438332073,
// 155447600926 and 155455024885, jodidaniel.com job 155433783190) the first
// download request hung until the action's own "Request timeout" six minutes
// later, its retry succeeded within 20 seconds, the step printed
// `node: v20.20.2`, and then the step NEVER EXITED: one sat 38 minutes more,
// until the e2e project job's 45-minute wall ended it `cancelled`.
// `prerelease-guard`, a required check, has no job wall at all, so only
// GitHub's 360-minute default stood behind it. A healthy step takes seconds:
// 571 of them over this repo's 400 runs to 2026-12-19 ran 3 s to 62 s (median
// 5 s, p99 11 s; the 62 s one was a slow download that finished).
//
// A job killed at its JOB wall ends `cancelled`, the conclusion no required
// context may have (docs/CI-INVARIANTS.md, "A cancelled required check blocks
// the merge"). A step killed at its STEP wall is a failed step, so the job
// and its check run end `failure`, minutes after the stall began (measured,
// cms-platform run 50568359880: a one-minute step wall gave step, job and
// check run `failure`; a one-minute job wall gave `cancelled`). No larger
// number rescues a stalled step, because it hangs after its work is done;
// five minutes is about five times the slowest healthy step measured, and
// under the action's own six-minute request timeout.
//
// Two shapes a bare "has a timeout" check would miss:
//   - A job wall no larger than the step wall fires FIRST, and the job ends
//     `cancelled` after all: the fifth job (adamdaniel.ai 155474434811) met
//     its 5-minute job wall 4 min 56 s into the step. Jobs walled at 5
//     minutes or less use 2.
//   - A composite action's step cannot carry `timeout-minutes`: the runner's
//     action schema has no such key. A composite that runs setup-node is safe
//     only when each calling job has already run a bounded setup-node for the
//     same version, so the composite's copy is served from the runner's tool
//     cache and downloads nothing (cms-platform job 154719757138: "Found in
//     cache @ /opt/hostedtoolcache/node/20.20.2/x64").
//
// Platform-internal: reads the platform's own workflow and action definitions.
const { test, expect } = require("@playwright/test");
const fs = require("node:fs");
const path = require("node:path");
const { listWorkflows, parseYaml } = require("./workflow-yaml-utils");

const ROOT = path.resolve(__dirname, "..");
const ACTIONS_DIR = path.join(ROOT, ".github", "actions");
const TEMPLATE_WORKFLOW_DIR = path.join(ROOT, "examples", "site", ".github", "workflows");

// The largest step wall this lint accepts. See the header for the numbers.
const MAX_STEP_WALL_MINUTES = 5;

// The Node every setup-node step asks for: one the hosted ubuntu-24.04 and
// ubuntu-26.04 images both keep in their tool cache, so the step downloads
// nothing (#1375; docs/CI-INVARIANTS.md, "Node 24 since v0.1.244").
const CACHED_NODE = "24";

// What is wrong with one setup-node step's version, or "" when it is CACHED_NODE.
function versionProblem(step) {
  const v = (step.with || {})["node-version"];
  if (String(v) === CACHED_NODE) return "";
  return `asks for Node ${JSON.stringify(v === undefined ? null : v)}; ask for "${CACHED_NODE}", which the runner image already holds, so the step fetches nothing`;
}

// Owner and repository names are case-insensitive to GitHub.
const isSetupNode = (step) => /^actions\/setup-node@/i.test(String((step && step.uses) || ""));
const stepLabel = (step, index) => `step ${JSON.stringify((step && step.name) || `#${index + 1}`)}`;
const isWholeMinutes = (v) => typeof v === "number" && Number.isInteger(v) && v >= 1;

// What is wrong with one setup-node step's wall, or "" when it is sound.
// A literal is required: an expression cannot be compared with the job wall,
// and "could not tell" is not "bounded".
function stepWallProblem(step, job) {
  const wall = step["timeout-minutes"];
  if (wall === undefined) {
    return "has no step-level `timeout-minutes`, so a stalled download holds the job until its job wall ends it `cancelled`";
  }
  if (!isWholeMinutes(wall) || wall > MAX_STEP_WALL_MINUTES) {
    return `has \`timeout-minutes: ${JSON.stringify(wall)}\`; it must be a literal whole number from 1 to ${MAX_STEP_WALL_MINUTES}`;
  }
  const jobWall = job["timeout-minutes"];
  if (jobWall === undefined) return "";
  if (!isWholeMinutes(jobWall)) {
    return `sits in a job whose \`timeout-minutes\` is ${JSON.stringify(jobWall)}, which cannot be compared with the step's ${wall}`;
  }
  if (wall >= jobWall) {
    return `has \`timeout-minutes: ${wall}\` in a job walled at ${jobWall}: the job wall fires first and ends the job \`cancelled\``;
  }
  return "";
}

// Every setup-node step of one parsed workflow as { where, problem }.
function setupNodeSteps(file, wf) {
  const found = [];
  for (const [jobName, job] of Object.entries((wf && wf.jobs) || {})) {
    ((job && job.steps) || []).forEach((step, index) => {
      if (!isSetupNode(step)) return;
      found.push({
        where: `${file} :: ${jobName} :: ${stepLabel(step, index)}`,
        problem: stepWallProblem(step, job),
        version: versionProblem(step),
      });
    });
  }
  return found;
}

const wallFindings = (file, wf) =>
  setupNodeSteps(file, wf)
    .filter((s) => s.problem)
    .map((s) => `${s.where} ${s.problem}`);

// A composite action's own setup-node steps, and what is wrong with the
// action file itself.
function compositeSetupNode(actionName, action) {
  const steps = ((action && action.runs && action.runs.steps) || []).filter(isSetupNode);
  const findings = steps
    .filter((s) => s["timeout-minutes"] !== undefined)
    .map(
      () =>
        `${actionName}/action.yml puts \`timeout-minutes\` on a composite step; the runner rejects that key there, ` +
        "so bound setup-node in the calling job instead",
    );
  return { steps, findings };
}

// A calling job is covered when, before the composite, it runs a soundly
// bounded setup-node for the same version that cannot be skipped apart from
// the composite step.
function compositeCallerFindings(file, wf, actionName, innerSteps) {
  const findings = [];
  const callsIt = (step) =>
    new RegExp(`/\\.github/actions/${actionName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(@|$)`).test(
      String((step && step.uses) || ""),
    );
  for (const [jobName, job] of Object.entries((wf && wf.jobs) || {})) {
    const steps = (job && job.steps) || [];
    steps.forEach((call, index) => {
      if (!callsIt(call)) return;
      for (const inner of innerSteps) {
        const version = String((inner.with || {})["node-version"]);
        const covered = steps
          .slice(0, index)
          .some(
            (s) =>
              isSetupNode(s) &&
              stepWallProblem(s, job) === "" &&
              String((s.with || {})["node-version"]) === version &&
              s["continue-on-error"] === undefined &&
              (s.if === undefined || s.if === call.if),
          );
        if (!covered) {
          findings.push(
            `${file} :: ${jobName} :: ${stepLabel(call, index)} calls the ${actionName} composite, which runs ` +
              `setup-node for Node ${version} in a step that cannot carry a wall; run a bounded setup-node for ` +
              "that version earlier in this job so the composite's copy comes from the tool cache",
          );
        }
      }
    });
  }
  return findings;
}

function workflowFiles() {
  const templates = fs.existsSync(TEMPLATE_WORKFLOW_DIR)
    ? fs
        .readdirSync(TEMPLATE_WORKFLOW_DIR)
        .filter((f) => /\.ya?ml$/.test(f))
        .map((f) => path.join(TEMPLATE_WORKFLOW_DIR, f))
    : [];
  return [...listWorkflows(), ...templates].map((file) => ({
    file: path.relative(ROOT, file).split(path.sep).join("/"),
    wf: parseYaml(fs.readFileSync(file, "utf8")) || {},
  }));
}

function compositeActions() {
  if (!fs.existsSync(ACTIONS_DIR)) return [];
  const found = [];
  for (const name of fs.readdirSync(ACTIONS_DIR)) {
    const file = ["action.yml", "action.yaml"].map((f) => path.join(ACTIONS_DIR, name, f)).find((f) => fs.existsSync(f));
    if (file) found.push({ name, action: parseYaml(fs.readFileSync(file, "utf8")) || {} });
  }
  return found;
}

const REMEDY =
  `Give the step \`timeout-minutes: ${MAX_STEP_WALL_MINUTES}\` (2 in a job walled at 5 minutes or less). ` +
  "A stalled setup-node must fail its job within minutes; a job-level wall ends the job `cancelled` instead, " +
  "which wedges a required check (docs/CI-INVARIANTS.md, \"A step that downloads Node carries its own wall\").";

test.describe("the tree", () => {
  const files = workflowFiles();

  test("the lint still sees the setup-node steps it polices", () => {
    // A renamed directory or a changed `uses:` shape must fail loudly, not pass
    // with nothing to check. The two reusables are the ones behind the
    // consumers' required `e2e / e2e` and `prerelease-guard / prerelease-guard`.
    const all = files.flatMap(({ file, wf }) => setupNodeSteps(file, wf));
    expect(all.length, "setup-node steps found across the workflows").toBeGreaterThan(30);
    for (const name of ["e2e-tests.yml", "platform-prerelease-guard.yml"]) {
      expect(
        all.filter((s) => s.where.startsWith(`.github/workflows/${name} ::`)).length,
        `${name} no longer has a setup-node step this lint can see`,
      ).toBeGreaterThan(0);
    }
  });

  test("every setup-node step has its own wall, below its job's wall", () => {
    expect(
      files.flatMap(({ file, wf }) => wallFindings(file, wf)),
      REMEDY,
    ).toEqual([]);
  });

  test("every setup-node step asks for the Node the runner image caches", () => {
    const findings = files.flatMap(({ file, wf }) =>
      setupNodeSteps(file, wf)
        .filter((s) => s.version)
        .map((s) => `${s.where} ${s.version}`),
    );
    for (const { name, action } of compositeActions()) {
      for (const step of compositeSetupNode(name, action).steps) {
        const problem = versionProblem(step);
        if (problem) findings.push(`${name}/action.yml setup-node ${problem}`);
      }
    }
    expect(findings).toEqual([]);
  });

  test("a composite that runs setup-node is only called after a bounded one for the same version", () => {
    const findings = [];
    for (const { name, action } of compositeActions()) {
      const inner = compositeSetupNode(name, action);
      findings.push(...inner.findings);
      if (inner.steps.length === 0) continue;
      for (const { file, wf } of files) findings.push(...compositeCallerFindings(file, wf, name, inner.steps));
    }
    expect(findings, REMEDY).toEqual([]);
  });
});

// The rules, on synthetic workflows: what the tree test above cannot show
// while the tree is clean.
test.describe("the rules", () => {
  const USES = "actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce";
  const wfWith = (step, job = {}) => ({ jobs: { build: { "runs-on": "ubuntu-latest", ...job, steps: [{ run: "true" }, step] } } });
  const findings = (step, job) => wallFindings(".github/workflows/x.yml", wfWith(step, job));

  test("only the cached Node version passes the version rule", () => {
    expect(versionProblem({ uses: USES, with: { "node-version": "24" } })).toBe("");
    expect(versionProblem({ uses: USES, with: { "node-version": 24 } })).toBe("");
    expect(versionProblem({ uses: USES, with: { "node-version": "20" } })).toContain('asks for Node "20"');
    expect(versionProblem({ uses: USES })).toContain("asks for Node null");
  });

  test("a step with no wall is a finding that names the file, the job and the step", () => {
    const got = findings({ name: "Setup Node", uses: USES, with: { "node-version": "20" } });
    expect(got).toHaveLength(1);
    expect(got[0]).toContain('.github/workflows/x.yml :: build :: step "Setup Node"');
    expect(got[0]).toContain("no step-level `timeout-minutes`");
    // An unnamed step is located by position.
    expect(findings({ uses: USES })[0]).toContain('build :: step "#2"');
  });

  test("a bounded step is clean, with or without a larger job wall", () => {
    expect(findings({ uses: USES, "timeout-minutes": 5 })).toEqual([]);
    expect(findings({ uses: USES, "timeout-minutes": 5 }, { "timeout-minutes": 45 })).toEqual([]);
    expect(findings({ uses: USES, "timeout-minutes": 2 }, { "timeout-minutes": 3 })).toEqual([]);
  });

  test("the JOB's wall does not count as the step's", () => {
    expect(findings({ uses: USES }, { "timeout-minutes": 10 })).toHaveLength(1);
  });

  test("only a literal whole number from 1 to the cap counts", () => {
    for (const v of [0, -1, 1.5, 6, 360, "5", "${{ inputs.wall }}", null, true]) {
      expect(findings({ uses: USES, "timeout-minutes": v }), `timeout-minutes: ${JSON.stringify(v)}`).toHaveLength(1);
    }
  });

  test("a job wall that would fire first is a finding", () => {
    expect(findings({ uses: USES, "timeout-minutes": 5 }, { "timeout-minutes": 5 })[0]).toContain("fires first");
    expect(findings({ uses: USES, "timeout-minutes": 5 }, { "timeout-minutes": 3 })).toHaveLength(1);
    // A job wall the lint cannot evaluate is reported, not waved through.
    expect(findings({ uses: USES, "timeout-minutes": 5 }, { "timeout-minutes": "${{ inputs.budget }}" })).toHaveLength(1);
  });

  test("the action is matched whatever its case or ref, and nothing else is", () => {
    expect(findings({ uses: "Actions/Setup-Node@v6" })).toHaveLength(1);
    expect(findings({ uses: "actions/setup-python@v6" })).toEqual([]);
    expect(findings({ run: "echo uses: actions/setup-node@v6" })).toEqual([]);
  });

  test("a composite's setup-node cannot carry a wall of its own", () => {
    const bare = { runs: { using: "composite", steps: [{ uses: USES, with: { "node-version": "20" } }] } };
    expect(compositeSetupNode("converge", bare).findings).toEqual([]);
    expect(compositeSetupNode("converge", bare).steps).toHaveLength(1);
    const walled = { runs: { using: "composite", steps: [{ uses: USES, "timeout-minutes": 5 }] } };
    expect(compositeSetupNode("converge", walled).findings).toHaveLength(1);
  });

  test("a composite's caller needs a bounded setup-node for the same version first", () => {
    const inner = [{ uses: USES, with: { "node-version": "20" } }];
    const call = { uses: "./.github/actions/converge" };
    const node = (extra = {}) => ({ uses: USES, "timeout-minutes": 5, with: { "node-version": "20" }, ...extra });
    const check = (steps) =>
      compositeCallerFindings(".github/workflows/x.yml", { jobs: { apply: { steps } } }, "converge", inner);

    expect(check([node(), call])).toEqual([]);
    // The same action reached through a consumer's platform checkout, or by tag.
    expect(check([node(), { uses: "./.cms-platform/.github/actions/converge" }])).toEqual([]);
    expect(check([{ uses: "Adam-S-Daniel/cms-platform/.github/actions/converge@v0.1.0" }])).toHaveLength(1);

    expect(check([call])[0]).toContain("calls the converge composite");
    expect(check([call, node()]), "after the call is too late").toHaveLength(1);
    expect(check([node({ "timeout-minutes": undefined }), call]), "an unbounded one does not cover it").toHaveLength(1);
    expect(check([node({ with: { "node-version": "24" } }), call]), "another version leaves a download").toHaveLength(1);
    expect(check([node({ if: "steps.x.outputs.y == 'true'" }), call]), "a skippable one may not have run").toHaveLength(1);
    expect(check([node({ "continue-on-error": true }), call]), "a soft one may have failed").toHaveLength(1);
    // A different composite is not this one.
    expect(check([{ uses: "./.github/actions/converge-other" }])).toEqual([]);
  });
});

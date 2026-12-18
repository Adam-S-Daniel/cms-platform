// @lane: local — deterministic consumer API matrices; no network or servers.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { test, expect } = require("./base");
const { parseYaml } = require("./workflow-yaml-utils");
// Each gate() run parses four Gemfiles through a `ruby` Ripper spawn
// (parseCandidateGemfile), which was most of this file's time. Ripper's output
// is a pure function of its input, so the modules loaded here get an
// execFileSync that memoizes exactly that call by its input: every distinct
// Gemfile is still parsed by real Ruby, once. Fresh module instances capture
// the wrapper; the global is restored at once.
const childProcess = require("node:child_process");
const { gate, gateWithRetries, MAX_MOVED_RETRIES, evaluate, pages, gemPin, bounded, READ_CONCURRENCY, api, READ_TIMEOUT_MS, classify, wait, describe, GATE_REFRESH_MS } = (() => {
  const real = childProcess.execFileSync;
  const parsed = new Map();
  const RIPPER = "puts JSON.generate(Ripper.sexp(STDIN.read))";
  const modules = ["../scripts/check-platform-pin-consistency", "../scripts/release-candidate-gate", "../scripts/release-candidate-wait"];
  for (const name of modules) delete require.cache[require.resolve(name)];
  childProcess.execFileSync = function (cmd, args, options) {
    if (cmd !== "ruby" || !args?.includes(RIPPER) || typeof options?.input !== "string") return real.apply(this, arguments);
    if (!parsed.has(options.input)) parsed.set(options.input, real.apply(this, arguments));
    return parsed.get(options.input);
  };
  try {
    return { ...require("../scripts/release-candidate-gate"), ...require("../scripts/release-candidate-wait") };
  } finally { childProcess.execFileSync = real; }
})();
const ROOT = path.resolve(__dirname, "..");
const ACTIONS_APP = 15368;
const platform = "Adam-S-Daniel/cms-platform";
const candidate = "a".repeat(40), head = "b".repeat(40), main = "c".repeat(40), old = "d".repeat(40);
const manifest = parseYaml(fs.readFileSync(path.join(ROOT, "repo-settings.yml"), "utf8"));
const repos = Object.keys(manifest.repos).filter((repo) => manifest.repos[repo].rulesets.main === "consumer-main");
const declared = manifest.ruleset_library["consumer-main"].rules.find((rule) => rule.type === "required_status_checks").parameters.required_status_checks;
const matrix = fs.readFileSync(path.join(ROOT, ".github/workflows/e2e-tests.yml"), "utf8");
const slots = parseYaml(matrix).jobs.project.strategy.matrix.include;
const file = (content) => ({ encoding: "base64", content: Buffer.from(content).toString("base64") });
const lock = (ref) => `platform_repo: ${platform}\nplatform_ref: ${ref}\n`;
const gem = (ref = candidate) => `GIT\n  remote: https://github.com/${platform}.git\n  revision: ${ref}\n  ref: ${ref}\n  specs:\n    cms-platform-theme (0.1.160)\n\nGEM\n  remote: https://rubygems.org/\n`;
function fixture(change = () => {}) {
  const data = {};
  data[`repos/${platform}/contents/.github/workflows/e2e-tests.yml?ref=${candidate}`] = file(matrix);
  data[`repos/${platform}/commits/v0.1.159`] = { sha: old };
  for (const repo of repos) {
    data[`repos/${repo}/pulls/1`] = { state: "open", draft: true, head: { sha: head, repo: { full_name: repo } }, base: { ref: "main", repo: { full_name: repo } } };
    data[`repos/${repo}/commits/main`] = { sha: main };
    data[`repos/${repo}/contents/platform.lock?ref=${main}`] = file(lock("v0.1.159"));
    data[`repos/${repo}/contents/platform.lock?ref=${head}`] = file(lock(candidate));
    data[`repos/${repo}/contents/Gemfile.lock?ref=${head}`] = file(gem());
    data[`repos/${repo}/contents/Gemfile.lock?ref=${main}`] = file(gem(old).replace(`ref: ${old}`, "tag: v0.1.159"));
    data[`repos/${repo}/contents/Gemfile?ref=${head}`] = file(`source "https://rubygems.org"\ngem "cms-platform-theme", git: "https://github.com/${platform}", ref: "${candidate}"\n`);
    data[`repos/${repo}/contents/Gemfile?ref=${main}`] = file(`gem "cms-platform-theme", git: "https://github.com/${platform}", tag: "v0.1.159"\n`);
    const paths = [".github/workflows/e2e-tests.yml", ".github/workflows/site-verify.yml"];
    data[`repos/${repo}/contents/.github/workflows?ref=${head}`] = paths.map((p) => ({ path: p }));
    data[`repos/${repo}/contents/${paths[0]}?ref=${head}`] = file(`jobs:\n  e2e:\n    uses: ${platform}/.github/workflows/e2e-tests.yml@${candidate}\n    with:\n      platform_ref: ${candidate}\n      target: local\n      browser: all\n`);
    data[`repos/${repo}/contents/${paths[1]}?ref=${head}`] = file(`jobs:\n  site-verify:\n    uses: ${platform}/.github/workflows/site-verify.yml@${candidate}\n`);
    data[`repos/${repo}/contents/.github/workflows?ref=${main}`] = paths.map((p) => ({ path: p }));
    for (const rel of paths) data[`repos/${repo}/contents/${rel}?ref=${main}`] = file(
      Buffer.from(data[`repos/${repo}/contents/${rel}?ref=${head}`].content, "base64").toString().replaceAll(candidate, "v0.1.159"));
    data[`repos/${repo}/rules/branches/main`] = [{ type: "required_status_checks", parameters: { required_status_checks: [{ context: "live-extra", integration_id: ACTIONS_APP }] } }];
    const names = [...declared.map((item) => item.context), "live-extra", ...slots.map((slot) => `e2e / project (${slot.slot})`), "site-verify / verify"];
    data[`repos/${repo}/commits/${head}/check-runs?filter=all&per_page=100&page=1`] = { check_runs: names.map((name, index) => ({ id: index + 1, name, head_sha: head, app: { id: ACTIONS_APP }, status: "completed", conclusion: "success", details_url: `https://github.com/${repo}/actions/runs/1/job/${index + 1}` })) };
    data[`repos/${repo}/commits/${head}/statuses?per_page=100&page=1`] = [];
    data[`repos/${repo}/contents/scripts?ref=${head}`] = repo === repos[1]
      ? [{ path: "scripts/verify-build-artifacts.rb", type: "file" }] : [];
    for (const check of data[`repos/${repo}/commits/${head}/check-runs?filter=all&per_page=100&page=1`].check_runs) {
      data[`repos/${repo}/actions/jobs/${check.id}`] = { id: check.id, run_id: 1, head_sha: head,
        name: check.name, status: "completed", conclusion: "success", steps:
          (check.name === "site-verify / verify" ? ["Detect the site's verifier and self-tests", "Run the site's verifier self-tests", "Build the site", "Run the site's verifier"] : ["Run Playwright suite"])
            .map((name) => ({ name, status: "completed", conclusion: name === "Build the site" || name === "Run the site's verifier" ? (repo === repos[1] ? "success" : "skipped") : "success" })) };
    }
  }
  change(data);
  return { data, args: { candidate, platform, version: "v0.1.160", manifest, prs: Object.fromEntries(repos.map((r) => [r, "1"])), read: async (_, endpoint) => {
    if (!(endpoint in data)) throw new Error("Mock endpoint missing");
    return structuredClone(data[endpoint]);
  } } };
}
const checksKey = (repo = repos[0]) => `repos/${repo}/commits/${head}/check-runs?filter=all&per_page=100&page=1`;

test("both consumers' exact candidate matrices pass", async () => {
  const result = await gate(fixture().args);
  expect(result.ok).toBe(true);
  expect(result.consumers.map((c) => c.repo)).toEqual(repos);
  expect(result.consumers.every((c) => c.results.length === declared.length + 1 + slots.length + 1)).toBe(true);
});
for (const conclusion of ["failure", "cancelled", "skipped", "neutral", null]) {
  test(`required ${conclusion} result refuses promotion`, async () => {
    const { args } = fixture((data) => { data[checksKey()].check_runs[0].conclusion = conclusion; });
    await expect(gate(args)).rejects.toThrow();
  });
}
test("pending, missing, and wrong-head validations refuse promotion", async () => {
  for (const alter of [
    (checks) => { checks[0].status = "in_progress"; },
    (checks) => { checks.shift(); },
    (checks) => { checks[0].head_sha = old; },
  ]) {
    await expect(gate(fixture((data) => alter(data[checksKey()].check_runs)).args)).rejects.toThrow();
  }
});
test("live integration binding cannot be satisfied by a different app", async () => {
  await expect(gate(fixture((data) => { data[checksKey()].check_runs.find((c) => c.name === "live-extra").app.id = 5; }).args)).rejects.toThrow(/missing/);
});
test("same-name results cannot hide a different app failure or pending legacy status", async () => {
  const success = { id: 2, name: "required", head_sha: head, app: { id: ACTIONS_APP }, status: "completed", conclusion: "success" };
  expect(() => evaluate([success, { ...success, id: 1, app: { id: 5 }, conclusion: "failure" }], [], [{ context: "required" }], head)).toThrow();
  expect(() => evaluate([success], [{ id: 3, context: "required", state: "pending" }], [{ context: "required" }], head)).toThrow();
});
test("legacy statuses participate and latest results supersede older attempts", async () => {
  const { args } = fixture((data) => {
    const check = data[checksKey()].check_runs.shift();
    data[`repos/${repos[0]}/commits/${head}/statuses?per_page=100&page=1`] = [
      { id: 1, context: check.name, state: "failure" }, { id: 2, context: check.name, state: "success" },
    ];
    const latest = data[checksKey()].check_runs[0];
    data[checksKey()].check_runs.push({ ...latest, id: 0, conclusion: "failure" });
  });
  expect((await gate(args)).ok).toBe(true);
});
// One read at a time made the gate 46-95 s per run (~240 GETs); it runs twice
// per release. Both consumers and their independent reads now overlap, capped.
test("the gate reads both consumers at once, never more than the cap in flight", async () => {
  const { args } = fixture();
  const read = args.read;
  const active = new Map();
  let max = 0, overlap = false;
  args.read = async (repo, endpoint) => {
    active.set(repo, (active.get(repo) || 0) + 1);
    const total = [...active.values()].reduce((a, b) => a + b, 0);
    max = Math.max(max, total);
    if (repos.every((r) => active.get(r) > 0)) overlap = true;
    await new Promise((done) => setImmediate(done));
    try { return await read(repo, endpoint); } finally { active.set(repo, active.get(repo) - 1); }
  };
  expect((await gate(args)).ok).toBe(true);
  expect(max).toBe(READ_CONCURRENCY);
  expect(overlap).toBe(true);
});
test("bounded reads keep order, cap concurrency and pass refusals through", async () => {
  let active = 0, max = 0;
  const limited = bounded(async (value) => {
    active++; max = Math.max(max, active);
    await new Promise((done) => setImmediate(done));
    active--;
    if (value === "bad") throw new Error("refused");
    return value * 2;
  }, 3);
  expect(await Promise.all([1, 2, 3, 4, 5, 6, 7].map((v) => limited(v)))).toEqual([2, 4, 6, 8, 10, 12, 14]);
  expect(max).toBe(3);
  await expect(limited("bad")).rejects.toThrow("refused");
  expect(await limited(8)).toBe(16);
});
test("all check and legacy-status pages are read", async () => {
  for (const key of ["check_runs", null]) {
    const requested = [];
    const values = await pages(async (_, endpoint) => {
      requested.push(endpoint);
      const batch = endpoint.endsWith("page=1") ? Array.from({ length: 100 }, (_, id) => ({ id })) : [{ id: 101 }];
      return key ? { [key]: batch } : batch;
    }, repos[0], "results", key);
    expect(values).toHaveLength(101);
    expect(requested).toEqual(["results?per_page=100&page=1", "results?per_page=100&page=2"]);
  }
});
test("old lock, workflow pin, input pin, and theme revision refuse promotion", async () => {
  for (const rel of ["platform.lock", "Gemfile", "Gemfile.lock", ".github/workflows/e2e-tests.yml"]) {
    const { args } = fixture((data) => {
      const key = `repos/${repos[0]}/contents/${rel}?ref=${head}`;
      data[key] = file(Buffer.from(data[key].content, "base64").toString().replace(candidate, old));
    });
    await expect(gate(args)).rejects.toThrow();
  }
  expect(() => gemPin(gem().replace(`ref: ${candidate}`, `ref: ${old}`), platform, candidate)).toThrow();
  const { args } = fixture((data) => {
    const key = `repos/${repos[0]}/contents/.github/workflows/e2e-tests.yml?ref=${head}`;
    data[key] = file(Buffer.from(data[key].content, "base64").toString().replace(`platform_ref: ${candidate}`, `platform_ref: ${old}`));
  });
  await expect(gate(args)).rejects.toThrow();
});
test("both consumers are mandatory and unsafe PR identities refuse promotion", async () => {
  const missing = fixture().args; delete missing.prs[repos[1]];
  await expect(gate(missing)).rejects.toThrow();
  for (const field of ["draft", "state", "fork", "base", "head"]) {
    const { args } = fixture((data) => {
      const pull = data[`repos/${repos[1]}/pulls/1`];
      if (field === "draft") pull.draft = false;
      if (field === "state") pull.state = "closed";
      if (field === "fork") pull.head.repo.full_name = "example/fork";
      if (field === "base") pull.base.ref = "other";
      if (field === "head") pull.head.sha = "short";
    });
    await expect(gate(args)).rejects.toThrow();
  }
});
test("production tag resolving candidate and drifting revisions refuse promotion", async () => {
  await expect(gate(fixture((data) => { data[`repos/${platform}/commits/v0.1.159`].sha = candidate; }).args)).rejects.toThrow(/production/);
  for (const endpoint of [`repos/${repos[0]}/pulls/1`, `repos/${repos[0]}/commits/main`]) {
    const { args } = fixture(); const read = args.read; let count = 0;
    args.read = async (repo, route) => {
      const value = await read(repo, route);
      if (route === endpoint && ++count === 3) { if (value.head) value.head.sha = old; else value.sha = old; }
      return value;
    };
    await expect(gate(args)).rejects.toThrow(/changed/);
  }
});
test("production pins cannot partially adopt the candidate before promotion", async () => {
  for (const rel of ["Gemfile", "Gemfile.lock", ".github/workflows/e2e-tests.yml"]) {
    const { args } = fixture((data) => {
      data[`repos/${repos[0]}/contents/${rel}?ref=${main}`] = data[`repos/${repos[0]}/contents/${rel}?ref=${head}`];
    });
    await expect(gate(args)).rejects.toThrow();
  }
});
test("green aggregate cannot hide incomplete or skipped work", async () => {
  for (const name of ["site-verify / verify", `e2e / project (${slots[0].slot})`]) {
    for (const conclusion of ["missing", "skipped"]) {
      const { args } = fixture((data) => {
        const checks = data[checksKey()].check_runs;
        if (conclusion === "missing") data[checksKey()].check_runs = checks.filter((c) => c.name !== name);
        else checks.find((c) => c.name === name).conclusion = conclusion;
      });
      await expect(gate(args)).rejects.toThrow();
    }
  }
});
test("successful work jobs require their actual validation steps", async () => {
  for (const name of [`e2e / project (${slots[0].slot})`, "site-verify / verify"]) {
    for (const conclusion of ["missing", "skipped", "failure", "cancelled"]) {
      const { args } = fixture((data) => {
        const check = data[checksKey(repos[1])].check_runs.find((c) => c.name === name);
        const job = data[`repos/${repos[1]}/actions/jobs/${check.id}`];
        const stepName = name.startsWith("e2e") ? "Run Playwright suite" : "Run the site's verifier";
        if (conclusion === "missing") job.steps = job.steps.filter((step) => step.name !== stepName);
        else job.steps.find((step) => step.name === stepName).conclusion = conclusion;
      });
      await expect(gate(args)).rejects.toThrow(/step/);
    }
  }
});
test("work validation cannot be spoofed by statuses, another app, or another head's job", async () => {
  for (const change of [
    (data, check) => { check.app.id = 5; },
    (data, check) => { data[`repos/${repos[0]}/actions/jobs/${check.id}`].head_sha = old; },
    (data, check) => { check.details_url = "https://example.com/job/1"; },
    (data, check) => { check.details_url = `https://github.com/${repos[1]}/actions/runs/1/job/1`; },
  ]) await expect(gate(fixture((data) => change(data,
    data[checksKey()].check_runs.find((c) => c.name.startsWith("e2e / project")))).args)).rejects.toThrow();
});
test("candidate harness input cannot default to main or another repository", async () => {
  for (const replacement of ["", `platform_ref: ${old}`, `platform_ref: ${candidate}\n      platform_repo: example/other`]) {
    await expect(gate(fixture((data) => {
      const key = `repos/${repos[0]}/contents/.github/workflows/e2e-tests.yml?ref=${head}`;
      data[key] = file(Buffer.from(data[key].content, "base64").toString().replace(`platform_ref: ${candidate}`, replacement));
    }).args)).rejects.toThrow();
  }
});
test("theme source must contain unique exact revision and ref fields", () => {
  for (const text of [gem().replace("  specs:", `  ref: ${candidate}\n  specs:`),
    gem().replace("  specs:", `  tag: ${old}\n  specs:`), gem().replace("  specs:", `  branch: main\n  specs:`)]) {
    expect(() => gemPin(text, platform, candidate)).toThrow();
  }
});
test("optional actuator skips are allowed but optional failures are refused", async () => {
  for (const conclusion of ["skipped", "failure", "cancelled"]) {
    const { args } = fixture((data) => { data[checksKey()].check_runs.push({ id: 100, name: "optional actuator", head_sha: head, app: { id: ACTIONS_APP }, status: "completed", conclusion }); });
    if (conclusion === "skipped") expect((await gate(args)).ok).toBe(true);
    else await expect(gate(args)).rejects.toThrow();
  }
});
test("malformed rules, file data, and local validation callers fail closed", async () => {
  for (const modify of [
    (data) => { data[`repos/${repos[0]}/rules/branches/main`] = []; },
    (data) => { data[`repos/${repos[0]}/contents/platform.lock?ref=${head}`] = {}; },
    (data) => {
      const key = `repos/${repos[0]}/contents/.github/workflows/e2e-tests.yml?ref=${head}`;
      data[key] = file(Buffer.from(data[key].content, "base64").toString().replace("target: local", "target: prod"));
    },
  ]) await expect(gate(fixture(modify).args)).rejects.toThrow();
});
test("stable tag creation follows validation and report upload; prereleases bypass both gates and fanout", () => {
  const workflow = parseYaml(fs.readFileSync(path.join(ROOT, ".github/workflows/release.yml"), "utf8"));
  expect(workflow.jobs.release["continue-on-error"]).toBeUndefined();
  const steps = workflow.jobs.release.steps;
  const gateIndex = steps.findIndex((s) => s.run === "node scripts/release-candidate-gate.js");
  const uploadIndex = steps.findIndex((s) => s.with?.name === "release-candidate-results");
  const tagIndex = steps.findIndex((s) => s.name === "Create the release");
  expect(gateIndex).toBeGreaterThan(0);
  expect(uploadIndex).toBeGreaterThan(gateIndex);
  expect(tagIndex).toBeGreaterThan(uploadIndex);
  expect(steps[gateIndex].if).toBe("${{ inputs.prerelease != true }}");
  expect(steps[gateIndex]["continue-on-error"]).toBeUndefined();
  expect(steps[tagIndex].if).toBeUndefined();
  expect(steps[uploadIndex].if).toBe("${{ always() && inputs.prerelease != true }}");
  expect(steps[uploadIndex].with["if-no-files-found"]).toBe("error");
  const handoff = steps.findIndex((s) => s.name === "Hand the site bumps to the quiet-pipe waiter");
  expect(handoff).toBeGreaterThan(tagIndex);
  expect(steps[handoff].if).toBe("${{ always() && inputs.prerelease != true }}");
  expect(steps[handoff].run).toContain("gh workflow run site-bump-when-quiet.yml");
});
// v0.1.213's first run passed both candidates and then failed at the create with
// a bare HTTP 403 (run 48412475496). The step now says how far main moved past
// the tagged commit, from two validated integers and never a response body.
test("a failed release create says how far main moved, and prints no API body", () => {
  const { runStep, writeStubs } = require("./workflow-step-harness");
  const workflow = parseYaml(fs.readFileSync(path.join(ROOT, ".github/workflows/release.yml"), "utf8"));
  const step = workflow.jobs.release.steps.find((s) => s.name === "Create the release");
  const sha = "a".repeat(40);
  const run = (create, compare) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "release-create-"));
    try {
      const calls = path.join(dir, "calls");
      const bin = writeStubs(path.join(dir, "bin"), {
        gh: [
          `printf '%s\\n' "$*" >> "${calls}"`,
          'case "$1 $2" in',
          '  "release view") exit 1 ;;',
          '  "release create") [ "$STUB_CREATE" = ok ] && exit 0; echo "HTTP 403: stub" >&2; exit 1 ;;',
          "esac",
          '[ "$1" = api ] || exit 98',
          // gh prints the raw error body on stdout when --jq meets an HTTP error.
          'if [ "$STUB_COMPARE" = http-error ]; then echo sensitive-response-body; exit 1; fi',
          'printf \'%b\\n\' "$STUB_COMPARE"',
        ].join("\n"),
      });
      const r = runStep(step, {
        cwd: dir,
        scratch: path.join(dir, "scratch"),
        env: { PATH: `${bin}${path.delimiter}${process.env.PATH}`, STUB_CREATE: create, STUB_COMPARE: compare },
        stepEnv: { GH_TOKEN: "stub", GH_REPO: "example/platform", VERSION: "v9.9.9-rc.1", PRERELEASE: "true",
          TARGET: sha, GH_REF: "refs/heads/main", TAG_TOKEN_SOURCE: "app" },
      });
      return { ...r, calls: fs.readFileSync(calls, "utf8").trim().split("\n") };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  const ok = run("ok", "http-error");
  expect(ok.status, ok.stderr).toBe(0);
  expect(ok.calls.filter((c) => c.startsWith("api"))).toEqual([]);
  expect(ok.stdout).not.toContain("::error");

  const moved = run("fail", "3\\t1");
  expect(moved.status).toBe(1);
  expect(moved.calls.filter((c) => c.startsWith("api"))).toHaveLength(1);
  expect(moved.calls.find((c) => c.startsWith("api"))).toContain(`repos/example/platform/compare/${sha}...main`);
  const errors = moved.stdout.split("\n").filter((l) => l.startsWith("::error"));
  expect(errors).toHaveLength(1);
  expect(errors[0]).toContain("main is now 3 commit(s) past that commit, with 1 changed file(s) under .github/workflows/");
  expect(errors[0]).toContain("dispatch again from current main");

  // An unreadable compare, or anything that is not two integers, prints the
  // fixed line and none of what the API returned.
  for (const compare of ["http-error", "sensitive-response-body", "3\\tsensitive-response-body", "3"]) {
    const unread = run("fail", compare);
    expect(unread.status, compare).toBe(1);
    expect(unread.stdout + unread.stderr, compare).not.toContain("sensitive-response-body");
    const lines = unread.stdout.split("\n").filter((l) => l.startsWith("::error"));
    expect(lines, compare).toHaveLength(1);
    expect(lines[0], compare).toContain("how far main has moved since could not be read");
  }
});
// The CLI tests' `gh`: a /bin/sh stub (one node start per API read made these
// the slowest tests in the lane) that answers only `gh api --method GET
// <endpoint>`, from a file per mocked endpoint under $MOCK_DATA, and prints a
// stand-in API body on stderr for an endpoint it does not have.
const GH_STUB = `#!/bin/sh
[ "$1" = api ] && [ "$2" = --method ] && [ "$3" = GET ] || exit 98
if [ ! -f "$MOCK_DATA/$4" ]; then echo sensitive-response-body >&2; exit 1; fi
exec cat "$MOCK_DATA/$4"
`;
function serve(dir, data) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  for (const [endpoint, value] of Object.entries(data)) {
    const target = path.join(dir, endpoint);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, JSON.stringify(value));
  }
}
function cliSandbox(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.writeFileSync(path.join(dir, "gh"), GH_STUB, { mode: 0o755 });
  const [first, ...rest] = process.env.PATH.split(path.delimiter);
  const env = { ...process.env, PATH: [first, dir, ...rest].join(path.delimiter), GH_TOKEN: "", TOKEN_ADAMDANIEL_AI: "", TOKEN_JODIDANIEL_COM: "", GH_REPO: platform, CANDIDATE_SHA: candidate, VERSION: "v0.1.160", CANDIDATE_ADAMDANIEL_AI_PR: "1", CANDIDATE_JODIDANIEL_COM_PR: "1", MOCK_DATA: path.join(dir, "data"), CANDIDATE_REPORT: path.join(dir, "report.json") };
  return { dir, env, reportPath: env.CANDIDATE_REPORT, serve: (data) => serve(env.MOCK_DATA, data) };
}
test("CLI reads only mocked GET endpoints and writes a sanitized report on pass and failure", () => {
  const { dir, env, reportPath, serve: mock } = cliSandbox("candidate-cli-");
  try {
    mock(fixture().data);
    const pass = spawnSync(process.execPath, ["scripts/release-candidate-gate.js"], { cwd: ROOT, env, encoding: "utf8" });
    expect(pass.status).toBe(0);
    expect(JSON.parse(fs.readFileSync(reportPath)).ok).toBe(true);
    mock({});
    const fail = spawnSync(process.execPath, ["scripts/release-candidate-gate.js"], { cwd: ROOT, env, encoding: "utf8" });
    expect(fail.status).toBe(1);
    expect(fail.stderr).not.toContain("sensitive-response-body");
    expect(JSON.parse(fs.readFileSync(reportPath)).ok).toBe(false);
    const badReport = spawnSync(process.execPath, ["scripts/release-candidate-gate.js"], { cwd: ROOT, env: { ...env, CANDIDATE_REPORT: path.join(dir, "missing/report.json") }, encoding: "utf8" });
    expect(badReport.status).toBe(1);
    expect(badReport.stderr).toContain("Could not write");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// scripts/release-candidate-wait.js: release.yml's one-dispatch mode (#898).
// A fake clock: sleep advances it and applies the next fixture change, so each
// poll sees the consumers one step further along. No real waiting.
function clocked(steps = []) {
  let t = 0;
  const slept = [];
  return { slept, now: () => t, sleep: async (ms) => { slept.push(ms); t += ms; (steps.shift() || (() => {}))(); } };
}
function waitRun({ change, steps, timeoutMs = 10_000, intervalMs = 1_000, refreshMs } = {}) {
  const { data, args } = fixture(change);
  let gateRuns = 0;
  const read = args.read;
  const counted = { ...args, read: async (repo, endpoint) => {
    if (endpoint.endsWith("/rules/branches/main")) gateRuns++;
    return read(repo, endpoint);
  } };
  const clock = clocked((steps || []).map((step) => () => step(data)));
  return wait({ args: counted, timeoutMs, intervalMs, refreshMs, ...clock }).then((result) => ({ ...result, slept: clock.slept, gateRuns: () => gateRuns }));
}
const runsOf = (data, repo = repos[0]) => data[checksKey(repo)].check_runs;

test("wait: both candidates already green pass at once, through the real gate", async () => {
  const { verdict, report, slept } = await waitRun();
  expect(verdict.state).toBe("pass");
  expect(report.ok).toBe(true);
  expect(slept).toEqual([]);
});
test("wait: a check still running keeps polling without running the full gate, then passes", async () => {
  let runs;
  const result = await waitRun({
    change: (data) => { runs = runsOf(data); runs[0].status = "in_progress"; runs[0].conclusion = null; },
    steps: [() => {}, () => { runs[0].status = "completed"; runs[0].conclusion = "success"; }],
  });
  expect(result.verdict.state).toBe("pass");
  expect(result.slept).toEqual([1_000, 1_000]);
  // Two polls saw the running check; only the third, settled one ran the gate.
  expect(result.gateRuns()).toBe(repos.length);
});
test("wait: a context with no result yet is waited for, even once every visible check completed", async () => {
  let missing;
  const result = await waitRun({
    change: (data) => { missing = runsOf(data).pop(); },
    steps: [(data) => { runsOf(data).push(missing); }],
  });
  expect(result.verdict.state).toBe("pass");
  expect(result.slept).toEqual([1_000]);
});
// Each full gate run is ~120 reads per consumer token (5,000/hour). Run on
// every 20 s poll while a required context is missing, it would exhaust the
// token in ~17 minutes and fail as "GitHub read failed" instead of naming it.
test("wait: a required context missing for the whole 90 minutes re-runs the gate every five minutes, not every poll", async () => {
  const result = await waitRun({ timeoutMs: 5_400_000, intervalMs: 20_000,
    change: (data) => { for (const repo of repos) data[checksKey(repo)].check_runs = runsOf(data, repo).filter((c) => c.name !== "live-extra"); } });
  expect(result.verdict.state).toBe("timeout");
  expect(result.verdict.waiting).toContainEqual(expect.objectContaining({ repo: repos[0], context: "live-extra", conclusions: ["missing"] }));
  expect(result.slept).toHaveLength(270);
  // Every consumer reads its rules once per gate run.
  const gateRuns = result.gateRuns() / repos.length;
  expect(GATE_REFRESH_MS).toBe(300_000);
  expect(gateRuns).toBe(19);
});
test("wait: a newly posted check re-runs the gate on the next poll, not after the five-minute fallback", async () => {
  let missing;
  const result = await waitRun({ intervalMs: 20_000, timeoutMs: 600_000,
    change: (data) => { missing = runsOf(data).find((c) => c.name === "live-extra"); data[checksKey()].check_runs = runsOf(data).filter((c) => c !== missing); },
    steps: [() => {}, (data) => { runsOf(data).push(missing); }] });
  expect(result.verdict.state).toBe("pass");
  // t=0 pending gate, t=20 s unchanged (no gate), t=40 s the check appeared: gate passes.
  expect(result.slept).toEqual([20_000, 20_000]);
  expect(result.gateRuns() / repos.length).toBe(2);
});
test("api: a hung gh is cut off after the timeout and refuses like any failed read", async () => {
  const calls = [];
  const hung = async (cmd, args, options) => {
    calls.push(options);
    const error = new Error("Command failed: gh api (secret body)"); error.killed = true; error.signal = "SIGTERM";
    throw error;
  };
  await expect(api(repos[0], "repos/x/y/pulls/1", hung)).rejects.toThrow(/^GitHub read failed or returned invalid data$/);
  expect(calls[0].timeout).toBe(READ_TIMEOUT_MS);
  expect(READ_TIMEOUT_MS).toBe(60_000);
  expect(await api(repos[0], "repos/x/y/pulls/1", async () => ({ stdout: "{\"ok\":1}" }))).toEqual({ ok: 1 });
});
test("wait: a failure on one consumer stops at once while the other is still running, naming the context", async () => {
  const result = await waitRun({ change: (data) => {
    runsOf(data, repos[0])[0].conclusion = "failure";
    runsOf(data, repos[1])[0].status = "in_progress";
  } });
  expect(result.verdict.state).toBe("fail");
  expect(result.slept).toEqual([]);
  expect(result.report.ok).not.toBe(true);
  const failed = runsOf(fixture().data, repos[0])[0].name;
  expect(result.verdict.failing).toContainEqual(expect.objectContaining({ repo: repos[0], pr: 1, context: failed, conclusions: ["failure"] }));
  expect(describe(result.verdict.failing.find((f) => f.context === failed))).toContain(`${repos[0]}#1: "${failed}" is failure`);
});
for (const conclusion of ["skipped", "neutral", "cancelled"]) {
  test(`wait: a required ${conclusion} result is final, not waited on`, async () => {
    const result = await waitRun({ change: (data) => { runsOf(data)[0].conclusion = conclusion; } });
    expect(result.verdict.state).toBe("fail");
    expect(result.slept).toEqual([]);
  });
}
test("wait: an optional failure is final too, and says why", async () => {
  const result = await waitRun({ change: (data) => {
    runsOf(data).push({ ...runsOf(data)[0], id: 999, name: "optional-extra", conclusion: "failure" });
  } });
  expect(result.verdict.state).toBe("fail");
  expect(result.verdict.failing).toContainEqual({ repo: repos[0], pr: 1, error: "A consumer result failed or was cancelled or names a different head" });
});
test("wait: a structural refusal (a draft not pinned to the candidate) is final", async () => {
  const result = await waitRun({ change: (data) => {
    data[`repos/${repos[1]}/contents/platform.lock?ref=${head}`] = file(lock(old));
  } });
  expect(result.verdict.state).toBe("fail");
  expect(result.verdict.failing).toEqual([{ repo: repos[1], pr: 1, error: "Consumer lock does not pin the exact candidate" }]);
});
test("wait: at the deadline the gate runs once more and the run times out naming what it waited on", async () => {
  const result = await waitRun({ timeoutMs: 3_000, change: (data) => { runsOf(data)[0].status = "queued"; runsOf(data)[0].conclusion = null; } });
  expect(result.verdict.state).toBe("timeout");
  expect(result.slept).toEqual([1_000, 1_000, 1_000]);
  expect(result.gateRuns()).toBe(repos.length);
  expect(result.report.ok).toBe(false);
  expect(result.verdict.waiting).toContainEqual(expect.objectContaining({ repo: repos[0], pr: 1, context: runsOf(fixture().data)[0].name, conclusions: ["pending"] }));
});
test("classify: no consumer entry to explain a refusal is final", () => {
  expect(classify({ ok: false, error: "Invalid candidate identity" })).toEqual({ state: "fail", failing: [{ error: "Invalid candidate identity" }], waiting: [], moved: false });
  const moved = classify({ ok: false, error: "Candidate or production changed during validation", consumers: [{ repo: repos[0], results: [] }] });
  expect(moved.state).toBe("fail");
  expect(moved.moved).toBe(true);
});

// A consumer's main moving while one gate run reads it (a publish loop's canary
// merge, an editor's publish) says nothing about the candidate. Both v0.1.181
// dispatches failed on it (#1063) and were simply dispatched again.
// `moveMain(n)` makes repos[0]'s main read differently from the n-th read on,
// for the next `times` gate runs, the way a merge landing mid-read does.
function movingMain(args, times) {
  const read = args.read;
  let reads = 0, moves = 0;
  return { ...args, read: async (repo, endpoint) => {
    const value = await read(repo, endpoint);
    if (repo === repos[0] && endpoint === `repos/${repo}/commits/main`) {
      reads += 1;
      // Each gate run reads repos[0]'s main twice in its consumer pass, then
      // once in the final re-read: the second read of a moved run differs.
      if (reads % 3 === 2 && moves < times) { moves += 1; value.sha = old; }
    }
    return value;
  } };
}
test("gateWithRetries: a main that moved mid-read is asked again and passes; anything else is final", async () => {
  const lines = [];
  const slept = [];
  const sleep = async (ms) => { slept.push(ms); };
  const report = await gateWithRetries(movingMain(fixture().args, 2), { sleep, log: (l) => lines.push(l) });
  expect(report.ok).toBe(true);
  expect(slept).toHaveLength(2);
  expect(lines.join("\n")).toContain("asking again (2/3)");
  // A move on every run fails after the last retry, naming the move.
  await expect(gateWithRetries(movingMain(fixture().args, 99), { sleep })).rejects.toThrow(/changed during validation/);
  // A refusal that is not a move is not retried.
  slept.length = 0;
  const notPinned = fixture((data) => { data[`repos/${repos[1]}/contents/platform.lock?ref=${head}`] = file(lock(old)); }).args;
  await expect(gateWithRetries(notPinned, { sleep })).rejects.toThrow(/does not pin the exact candidate/);
  expect(slept).toEqual([]);
  expect(MAX_MOVED_RETRIES).toBe(3);
});
test("wait: a main that moved mid-read is asked again, not failed; one that keeps moving fails", async () => {
  const once = clocked();
  const passed = await wait({ args: movingMain(fixture().args, 1), timeoutMs: 10_000, intervalMs: 1_000, ...once });
  expect(passed.verdict.state).toBe("pass");
  expect(once.slept).toEqual([1_000]);
  const always = clocked();
  const failed = await wait({ args: movingMain(fixture().args, 99), timeoutMs: 60_000, intervalMs: 1_000, ...always });
  expect(failed.verdict.state).toBe("fail");
  expect(failed.verdict.moved).toBe(true);
  for (const item of failed.verdict.failing) expect(item.error).toMatch(/changed during validation$/);
  expect(always.slept).toHaveLength(MAX_MOVED_RETRIES);
});
test("describe: a context name cannot end the annotation and start another workflow command", () => {
  const line = describe({ repo: repos[0], pr: 1, context: "evil\n::warning::x%", conclusions: ["failure"] });
  expect(line).not.toContain("\n");
  expect(line).toContain("evil%0A::warning::x%25");
});
test("wait CLI: a failed candidate exits 1 naming it, writes the report and never echoes an API body", () => {
  const { dir, env: base, reportPath, serve: mock } = cliSandbox("candidate-wait-cli-");
  const env = { ...base, POLL_SECONDS: "0", POLL_INTERVAL: "1" };
  try {
    mock(fixture().data);
    const pass = spawnSync(process.execPath, ["scripts/release-candidate-wait.js"], { cwd: ROOT, env, encoding: "utf8" });
    expect(pass.status, pass.stderr).toBe(0);
    expect(JSON.parse(fs.readFileSync(reportPath)).ok).toBe(true);
    const { data } = fixture((d) => { d[checksKey()].check_runs[0].conclusion = "failure"; });
    mock(data);
    const fail = spawnSync(process.execPath, ["scripts/release-candidate-wait.js"], { cwd: ROOT, env, encoding: "utf8" });
    expect(fail.status).toBe(1);
    expect(fail.stderr).toContain(`::error::${repos[0]}#1: "${data[checksKey()].check_runs[0].name}" is failure`);
    expect(JSON.parse(fs.readFileSync(reportPath)).ok).toBe(false);
    mock({});
    const unreadable = spawnSync(process.execPath, ["scripts/release-candidate-wait.js"], { cwd: ROOT, env, encoding: "utf8" });
    expect(unreadable.status).toBe(1);
    expect(unreadable.stderr).not.toContain("sensitive-response-body");
    const badPoll = spawnSync(process.execPath, ["scripts/release-candidate-wait.js"], { cwd: ROOT, env: { ...env, POLL_INTERVAL: "x" }, encoding: "utf8" });
    expect(badPoll.status).toBe(1);
    expect(badPoll.stderr).toContain("POLL_SECONDS and POLL_INTERVAL must be numbers");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

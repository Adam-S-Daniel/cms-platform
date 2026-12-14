// @lane: local — PURE-FS lint of self-fixture-e2e.yml, plus its shell steps run
// offline against real throwaway git repos and synthetic Playwright reports.
// PLATFORM-INTERNAL: reads the platform's own workflow definition.
//
// cms-platform#527: self-fixture-e2e.yml is the one platform lane that runs
// `*.spec.js` in a browser (the `@lane: local` specs on the two admin projects
// against e2e/fixture-site, and since #702 on one public project against both
// fixtures). Its value rests on a few things that each break silently:
//
//   - the GATE: `fixture-e2e` is a REQUIRED context, so it must report on every
//     PR (always(), no wall, no concurrency) and must actually translate the
//     matrix result, or it is a check that can never go red;
//   - the PLACEMENT: the harness must run from INSIDE the fixture with SITE_ROOT
//     on the fixture, or the specs read the platform root as "the site";
//   - the LANE FILTER: `@lane: real` specs must be excluded, because
//     admin-bundle-parity.spec.js fetches production unconditionally;
//   - SALIENCE: a docs-only PR may skip the work, but anything unknown runs it;
//   - NON-VACUITY: each leg's proof test must have PASSED (the archived-PDF
//     test on the admin legs), so a future skip cannot read green.
//
// The shape checks parse the YAML (workflow-yaml-utils); the behavior checks
// execute the workflow's own `run:` scripts (workflow-step-harness), so they
// test what the steps DO rather than what they look like.
const { test, expect } = require("./base");
const fs = require("node:fs");
const path = require("node:path");
const { parseYaml, readWorkflow } = require("./workflow-yaml-utils");
const { runStep, writeStubs } = require("./workflow-step-harness");
const { createSandbox } = require("./git-fixture");
const { filterByLane } = require("./select-specs");
const vm = require("node:vm");
const { parse, calleeName } = require("./spec-ast");
const walk = require("acorn-walk");

const FILE = "self-fixture-e2e.yml";
const WORK = "fixture-e2e-project";
const GATE = "fixture-e2e";
const HARNESS = __dirname;
const REPO_ROOT = path.resolve(__dirname, "..");

// Parsed once per worker; tests read it and copy any step they edit.
let parsed;
function workflow() {
  parsed ??= parseYaml(readWorkflow(FILE));
  return parsed;
}

function job(id) {
  const j = (workflow().jobs || {})[id];
  expect(j, `${FILE} must keep its \`${id}\` job`).toBeTruthy();
  return j;
}

function step(jobId, name) {
  const s = (job(jobId).steps || []).find((st) => st && st.name === name);
  expect(s, `${FILE} job \`${jobId}\` must keep its step "${name}"`).toBeTruthy();
  return s;
}

function stepWithId(jobId, id) {
  const s = (job(jobId).steps || []).find((st) => st && st.id === id);
  expect(s, `${FILE} job \`${jobId}\` must keep a step with id \`${id}\``).toBeTruthy();
  return s;
}

function required() {
  const m = parseYaml(fs.readFileSync(path.join(REPO_ROOT, "repo-settings.yml"), "utf8"));
  const out = [];
  for (const rule of m.ruleset_library["platform-main"].rules || []) {
    if (rule.type !== "required_status_checks") continue;
    for (const c of rule.parameters.required_status_checks || []) out.push(c.context);
  }
  return out;
}

test.describe("self-fixture-e2e.yml: the required gate (#527)", () => {
  test("`fixture-e2e` is required by platform-main; the matrix legs are not", () => {
    const ctx = required();
    expect(ctx).toContain(GATE);
    expect(ctx.filter((c) => c.startsWith(WORK))).toEqual([]);
  });

  test("the gate always reports: needs the work, always(), no wall, no concurrency", () => {
    const wf = workflow();
    expect(wf.concurrency, "no workflow-level concurrency on a required context").toBeUndefined();
    const gate = job(GATE);
    expect(String(gate.needs)).toBe(WORK);
    expect(String(gate.if).replace(/\s+/g, "")).toBe("${{always()}}");
    expect("timeout-minutes" in gate, "a gate killed at a wall reports `cancelled` (#289)").toBe(false);
    expect("concurrency" in gate).toBe(false);
    expect("continue-on-error" in gate).toBe(false);
    expect(gate.name, "the context is the bare job id").toBeUndefined();
  });

  test("the gate translates the matrix result: red unless `success`", () => {
    const gateStep = job(GATE).steps[0];
    expect(String(gateStep.env.PROJECTS_RESULT)).toContain(`needs.${WORK}.result`);
    const sb = createSandbox("fixture-e2e-gate-");
    try {
      for (const [result, status] of [
        ["success", 0],
        ["failure", 1],
        ["cancelled", 1],
        ["skipped", 1],
        ["", 1],
      ]) {
        const r = runStep(gateStep, {
          cwd: sb.root,
          scratch: path.join(sb.root, `gate-${result || "empty"}`),
          env: sb.env,
          stepEnv: { PROJECTS_RESULT: result },
        });
        expect(r.status, `PROJECTS_RESULT=${JSON.stringify(result)}`).toBe(status);
      }
    } finally {
      sb.cleanup();
    }
  });

  test("triggers match self-ci.yml: every PR to main, push to main, no path filter", () => {
    const on = workflow().on;
    expect(on.pull_request).toEqual({ types: ["opened", "synchronize", "reopened"] });
    expect(on.push).toEqual({ branches: ["main"] });
    expect(Object.keys(on).sort()).toEqual(["pull_request", "push"]);
    expect(workflow().permissions).toEqual({ contents: "read" });
  });
});

test.describe("self-fixture-e2e.yml: the work job (#527)", () => {
  test("runs the two admin projects on the full fixture and one public project on both (#702)", () => {
    const w = job(WORK);
    const legs = w.strategy.matrix.include.map((l) => `${l.slot} @ ${l.fixture}`);
    expect(legs).toEqual([
      "chromium-desktop-3k-shard-1-of-3 @ fixture-site",
      "chromium-desktop-3k-shard-2-of-3 @ fixture-site",
      "chromium-desktop-3k-shard-3-of-3 @ fixture-site",
      "webkit-iphone16-shard-1-of-3 @ fixture-site",
      "webkit-iphone16-shard-2-of-3 @ fixture-site",
      "webkit-iphone16-shard-3-of-3 @ fixture-site",
      "chromium-desktop-1080 @ fixture-site",
      "chromium-desktop-1080 @ fixture-site-singlepage",
    ]);
    expect(Object.keys(w.strategy.matrix), "legs come only from `include`").toEqual(["include"]);
    expect(w.strategy["fail-fast"]).toBe(false);
    expect(w["timeout-minutes"]).toBeGreaterThan(0);
    expect(w.name, "job names stay unique per shard").toBe(
      "fixture-e2e-project (${{ matrix.slot }}, ${{ matrix.fixture }})",
    );
    expect(w.env.PW_PROJECT).toBe("${{ matrix.project }}");
    expect(w.env.PW_SHARD).toBe("${{ matrix.shard }}");
    expect(w.env.FIXTURE).toBe("${{ matrix.fixture }}");
    expect(w.env.TARGET).toBe("local");
  });

  // Admin projects carry a `grep` (ADMIN_TAGS_*); public ones a `grepInvert`.
  function isAdminProject(name) {
    const p = require("./playwright.config").projects.find((x) => x.name === name);
    expect(p, `${name} is a playwright.config.js project`).toBeTruthy();
    return p.grep !== undefined;
  }

  // 2026-10-22: the admin legs are sharded exactly as e2e-tests.yml shards
  // them for consumers (ci-matrix.js's ADMIN_SHARDS). A dropped, duplicated or
  // renumbered shard silently stops running part of a project, so the
  // expected set is DERIVED, not copied.
  test("every admin leg runs as ADMIN_SHARDS shards, each exactly once; public legs are whole", () => {
    const { ADMIN_SHARDS } = require("./ci-matrix");
    expect(ADMIN_SHARDS).toBeGreaterThan(1);
    const legs = job(WORK).strategy.matrix.include;
    const byProject = new Map();
    for (const leg of legs) {
      const key = `${leg.project} @ ${leg.fixture}`;
      if (!byProject.has(key)) byProject.set(key, []);
      byProject.get(key).push(leg);
    }
    const adminKeys = [...byProject.keys()].filter((k) => isAdminProject(k.split(" @ ")[0]));
    expect(adminKeys.sort()).toEqual(["chromium-desktop-3k @ fixture-site", "webkit-iphone16 @ fixture-site"]);
    for (const [key, group] of byProject) {
      const project = key.split(" @ ")[0];
      if (isAdminProject(project)) {
        const want = Array.from({ length: ADMIN_SHARDS }, (_, i) => `${i + 1}/${ADMIN_SHARDS}`);
        expect(group.map((l) => l.shard), `${key}: one leg per shard`).toEqual(want);
        for (const leg of group) {
          const [i, n] = leg.shard.split("/");
          expect(leg.slot).toBe(`${project}-shard-${i}-of-${n}`);
        }
      } else {
        expect(group.map((l) => l.shard), `${key} runs unsharded`).toEqual([""]);
        expect(group[0].slot).toBe(project);
      }
    }
    const names = legs.map((l) => `${l.slot} @ ${l.fixture}`);
    expect(new Set(names).size, "slot + fixture names every job and artifact uniquely").toBe(names.length);
  });

  test("admin legs run on the full fixture; the public legs cover both home shapes", () => {
    const cap = require("./site-capabilities");
    const theme = cap.themeLayoutsDirCandidates()[0];
    const shapes = [];
    for (const leg of job(WORK).strategy.matrix.include) {
      expect(fs.existsSync(path.join(HARNESS, leg.fixture, "_config.yml")), leg.fixture).toBe(true);
      if (isAdminProject(leg.project)) {
        expect(leg.fixture, `${leg.project} is an admin leg`).toBe("fixture-site");
      } else {
        shapes.push(cap.homeUsesThemeLayout(path.join(HARNESS, leg.fixture), theme));
      }
    }
    // One public leg whose `/` is the theme's default layout, one whose `/` is
    // a site-owned layout (jodidaniel.com's shape, the #702 incident).
    expect(shapes.sort()).toEqual([false, true]);
  });

  test("every leg's proof test exists by that title in the spec it names", () => {
    for (const leg of job(WORK).strategy.matrix.include) {
      const src = fs.readFileSync(path.join(HARNESS, leg.proof_spec), "utf8");
      expect(src, `${leg.project} @ ${leg.fixture}: ${leg.proof_spec}`).toContain(
        JSON.stringify(leg.proof_title),
      );
    }
  });

  test("every step after salience is gated on it, so a skip still reports success", () => {
    const steps = job(WORK).steps;
    const at = steps.findIndex((s) => s.id === "salient");
    expect(at, "the salience step must exist and run before the work").toBeGreaterThan(0);
    for (const s of steps.slice(at + 1)) {
      expect(String(s.if), `step "${s.name}" must be gated on the salience output`).toContain(
        "steps.salient.outputs.salient == 'true'",
      );
    }
  });

  test("the harness is placed INSIDE the fixture and SITE_ROOT points at the fixture", () => {
    const place = step(WORK, "Place the harness inside the fixture");
    expect(place.run).toMatch(/rsync\b[^\n]*\\\n\s*e2e\/ "e2e\/\$\{FIXTURE\}\/e2e\/"/);
    for (const ex of ["fixture-site", "fixture-site-singlepage", "node_modules"]) {
      expect(place.run).toContain(`--exclude ${ex}`);
    }
    const run = step(WORK, "Run the local-lane specs against the fixture");
    expect(run["working-directory"]).toBe("e2e/${{ matrix.fixture }}/e2e");
    expect(run.env.SITE_ROOT).toBe("${{ github.workspace }}/e2e/${{ matrix.fixture }}");
    expect(stepWithId(WORK, "select")["working-directory"]).toBe("e2e/${{ matrix.fixture }}/e2e");
    const ruby = step(WORK, "Setup Ruby + Bundler");
    expect(ruby.with["working-directory"]).toBe("e2e/${{ matrix.fixture }}");
    expect(ruby.with["bundler-cache"]).toBe(true);
  });

  // What the run step hands Playwright, with a stub `npx` recording each call.
  function runInvocations(shard, specs = "a.spec.js\nb.spec.js") {
    const sb = createSandbox("fixture-e2e-run-");
    try {
      const s = { ...step(WORK, "Run the local-lane specs against the fixture") };
      const log = path.join(sb.root, "fixture-e2e.log");
      s.run = s.run.replaceAll("/tmp/fixture-e2e.log", log);
      fs.copyFileSync(path.join(HARNESS, "summarize-playwright.js"), path.join(sb.root, "summarize-playwright.js"));
      const calls = path.join(sb.root, "calls");
      const bin = writeStubs(path.join(sb.root, "bin"), {
        npx: `printf '%s ' "$@" >> "${calls}"; printf '\\n' >> "${calls}"; exit 0`,
      });
      const r = runStep(s, {
        cwd: sb.root,
        scratch: path.join(sb.root, "run"),
        env: { ...sb.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, PW_PROJECT: "webkit-iphone16", PW_SHARD: shard },
        stepEnv: { SITE_ROOT: sb.root, PW_SPECS: specs, PW_WORKERS: "6", DISABLE_PER_TEST_VIDEOS: "1" },
      });
      expect(r.status, r.stderr).toBe(0);
      if (!fs.existsSync(calls)) return { calls: [], stdout: r.stdout };
      return { calls: fs.readFileSync(calls, "utf8").trim().split("\n").map((l) => l.trim()), stdout: r.stdout };
    } finally {
      sb.cleanup();
    }
  }

  // 2026-10-22: a green leg uploads the HTML + JSON report only; a failed leg
  // also uploads `test-results`. Artifact names stay unique per shard.
  test("a green leg drops test-results before the upload; a failed leg keeps it", () => {
    const steps = job(WORK).steps;
    const DROP = "Drop test-results from a green leg's upload";
    const drop = step(WORK, DROP);
    const upload = steps.find((s) => String(s.uses || "").startsWith("actions/upload-artifact@"));
    expect(steps.findIndex((s) => s.name === DROP), "drop runs before the upload").toBe(steps.indexOf(upload) - 1);
    expect(upload.with.name).toBe("fixture-e2e-report-${{ matrix.slot }}-${{ matrix.fixture }}");
    const paths = String(upload.with.path).split("\n").map((p) => p.trim()).filter(Boolean);
    for (const p of ["e2e/${{ matrix.fixture }}/e2e/playwright-report", "/tmp/fixture-e2e.log.json", "/tmp/fixture-e2e.log.shards"]) {
      expect(paths).toContain(p);
    }
    const expression = String(drop.if).slice(3, -2).trim();
    parse(expression);
    const runs = (ok, salient) =>
      Boolean(vm.runInNewContext(expression, {
        success: () => ok, failure: () => !ok, cancelled: () => false, always: () => true, steps: { salient: { outputs: { salient } } },
      }, { timeout: 1000 }));
    expect(runs(true, "true")).toBe(true);
    expect(runs(false, "true"), "a failed leg keeps test-results").toBe(false);
    expect(runs(true, "false")).toBe(false);

    const sb = createSandbox("fixture-e2e-drop-");
    try {
      const dirs = ["e2e/test-results", "e2e/fixture-site/e2e/test-results", "e2e/fixture-site/e2e/playwright-report", "e2e/playwright-report"];
      for (const d of dirs) {
        fs.mkdirSync(path.join(sb.root, d), { recursive: true });
        fs.writeFileSync(path.join(sb.root, d, "x.png"), "x");
      }
      const r = runStep(drop, { cwd: sb.root, scratch: path.join(sb.root, "drop"), env: { ...sb.env, FIXTURE: "fixture-site" } });
      expect(r.status, r.stderr).toBe(0);
      expect(dirs.map((d) => fs.existsSync(path.join(sb.root, d)))).toEqual([false, false, true, true]);
    } finally {
      sb.cleanup();
    }
  });

  test("a leg runs exactly the files select picked; an empty bin runs nothing", () => {
    expect(runInvocations("2/3").calls).toEqual([
      "playwright test --project=webkit-iphone16 --max-failures=10 --reporter=list,html,json a.spec.js b.spec.js",
    ]);
    expect(runInvocations("").calls).toEqual([
      "playwright test --project=webkit-iphone16 --max-failures=10 --reporter=list,html,json a.spec.js b.spec.js",
    ]);
    // No file arguments would make Playwright run EVERY spec: skip, green.
    const empty = runInvocations("3/3", "");
    expect(empty.calls).toEqual([]);
    expect(empty.stdout).toContain("::notice::");
  });

  // The select step on an admin shard leg: one `--list` (stubbed), then the
  // duration bins of ci-matrix.js, every bin written for the proof assertion.
  test("a shard leg selects its duration bin from ONE --list, and the bins partition the project", () => {
    const sb = createSandbox("fixture-e2e-bin-");
    try {
      const { shardSpecs } = require("./ci-matrix");
      const local = filterByLane(fs.readdirSync(HARNESS).filter((f) => f.endsWith(".spec.js")), "local", { repoRoot: HARNESS });
      const project = "webkit-iphone16";
      const inProject = local.filter((_, i) => i % 2 === 0);
      const report = {
        suites: local.map((file, i) => ({
          title: file, file, specs: [{ title: "t", tests: [{ projectName: inProject.includes(file) ? project : "x" }] }],
        })),
      };
      fs.writeFileSync(path.join(sb.root, "report.json"), JSON.stringify(report));
      const calls = path.join(sb.root, "calls");
      const bin = writeStubs(path.join(sb.root, "bin"), {
        npx: `echo "$*" >> "${calls}"; cp "${sb.root}/report.json" "$PLAYWRIGHT_JSON_OUTPUT_FILE"`,
      });
      const dir = path.join(sb.root, "shards");
      const s = { ...stepWithId(WORK, "select") };
      s.run = s.run.replaceAll("/tmp/fixture-e2e.log.shards", dir);
      const picked = [];
      for (const i of [1, 2, 3]) {
        const r = runStep(s, {
          cwd: HARNESS,
          scratch: path.join(sb.root, `select-${i}`),
          env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, PW_PROJECT: project, PW_SHARD: `${i}/3` },
          stepEnv: { SITE_ROOT: sb.root },
        });
        expect(r.status, r.stderr).toBe(0);
        const m = /^specs<<(\w+)\n([\s\S]*?)^\1$/m.exec(r.output);
        const files = m[2].split("\n").filter(Boolean);
        expect(files).toEqual(shardSpecs(project, inProject, i, 3));
        expect(fs.readFileSync(path.join(dir, `${i}.txt`), "utf8").split("\n").filter(Boolean)).toEqual(files);
        picked.push(...files);
      }
      expect(picked.sort()).toEqual([...inProject].sort());
      const lines = fs.readFileSync(calls, "utf8").trim().split("\n");
      expect(lines, "one --list per leg").toHaveLength(3);
      for (const l of lines) expect(l).toBe(`playwright test --list --project=${project} --reporter=json ${local.join(" ")}`);
    } finally {
      sb.cleanup();
    }
  });

  test("each fixture's Gemfile.lock is committed, not ignored (frozen install)", () => {
    for (const fixture of new Set(job(WORK).strategy.matrix.include.map((l) => l.fixture))) {
      const lock = path.join(HARNESS, fixture, "Gemfile.lock");
      expect(fs.existsSync(lock), `e2e/${fixture}/Gemfile.lock must be tracked`).toBe(true);
      const src = fs.readFileSync(lock, "utf8");
      expect(src).toContain("PATH\n  remote: ../../theme\n");
      for (const ignore of [path.join(REPO_ROOT, ".gitignore"), path.join(HARNESS, fixture, ".gitignore")]) {
        if (!fs.existsSync(ignore)) continue;
        const lines = fs.readFileSync(ignore, "utf8").split("\n").map((l) => l.trim());
        expect(lines.filter((l) => /(^|\/)Gemfile\.lock$/.test(l)), ignore).toEqual([]);
      }
    }
  });
});

test.describe("self-fixture-e2e.yml: the lane filter excludes `@lane: real` (#527)", () => {
  test("the select step picks every local spec and no real one", () => {
    const sb = createSandbox("fixture-e2e-select-");
    try {
      const r = runStep(stepWithId(WORK, "select"), {
        cwd: HARNESS,
        scratch: path.join(sb.root, "select"),
        env: { ...process.env, PW_PROJECT: "chromium-desktop-3k", PW_SHARD: "" },
        stepEnv: { SITE_ROOT: sb.root },
      });
      expect(r.status, r.stderr).toBe(0);
      const m = /^specs<<(\w+)\n([\s\S]*?)^\1\n/m.exec(r.output);
      expect(m, r.output).toBeTruthy();
      const out = Object.fromEntries(
        r.output.slice(m.index + m[0].length).trim().split("\n").map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
      );
      const picked = m[2].split("\n").filter(Boolean).sort();
      const all = fs.readdirSync(HARNESS).filter((f) => f.endsWith(".spec.js"));
      const real = filterByLane(all, "real", { repoRoot: HARNESS });
      expect(real.length, "the real-lane set this filter must exclude").toBeGreaterThan(0);
      expect(real).toContain("admin-bundle-parity.spec.js");
      expect(picked).toEqual(filterByLane(all, "local", { repoRoot: HARNESS }).sort());
      expect(picked).toContain("cms-editorial-workflow.spec.js");
      for (const s of real) expect(picked, `${s} is @lane: real`).not.toContain(s);
      expect(Number(out.count)).toBe(picked.length);
      expect(out.workers, "ci-matrix.js --workers (a count or a percentage)").toMatch(/^\d+%?$/);
    } finally {
      sb.cleanup();
    }
  });
});

test.describe("self-fixture-e2e.yml: salience is a fail-safe deny-list (#527)", () => {
  let sb;
  test.afterEach(() => sb && sb.cleanup());

  function salient(eventName, payload, repo) {
    const scratch = path.join(sb.root, `run-${Math.random().toString(36).slice(2)}`);
    fs.mkdirSync(scratch, { recursive: true });
    const eventPath = path.join(scratch, "event.json");
    fs.writeFileSync(eventPath, JSON.stringify(payload));
    const r = runStep(stepWithId(WORK, "salient"), {
      cwd: repo,
      scratch,
      env: { ...sb.env, GITHUB_EVENT_NAME: eventName, GITHUB_EVENT_PATH: eventPath },
    });
    expect(r.status, r.stderr).toBe(0);
    const m = /^salient=(true|false)$/m.exec(r.output);
    expect(m, `step output: ${r.output}`).toBeTruthy();
    return m[1] === "true";
  }

  const CASES = [
    { files: { "docs/CONTRIBUTING.md": "x\n" }, salient: false },
    { files: { "README.md": "x\n", "theme/README.md": "x\n" }, salient: false },
    { files: { "infrastructure/rum/template.yaml": "x\n", LICENSE: "x\n" }, salient: false },
    { files: { "oauth-proxy/lambda.py": "x\n", "scripts/cross_post/cross_post.py": "x\n" }, salient: false },
    { files: { "scripts/media_discovery/fetch.py": "x\n" }, salient: false },
    { files: { "docs/x.md": "x\n", "theme/_layouts/post.html": "x\n" }, salient: true },
    { files: { "e2e/fixture-site/_posts/2026-01-01-new.md": "x\n" }, salient: true },
    { files: { "e2e/fixture-site-singlepage/_notes/welcome.md": "x\n" }, salient: true },
    { files: { "e2e/cms-editorial-workflow.spec.js": "x\n" }, salient: true },
    { files: { ".github/workflows/self-fixture-e2e.yml": "x\n" }, salient: true },
    { files: { "theme/admin/café.js": "x\n" }, salient: true },
    // Synced tooling the fixture never reads (#1271 backlog D).
    { files: { ".githooks/dated-phrasing.js": "x\n", "skills.lock": "x\n" }, salient: false },
    { files: { "scripts/skill_gates/check_skill_gates.py": "x\n" }, salient: false },
    { files: { "skills.lock": "x\n", "theme/_layouts/post.html": "x\n" }, salient: true },
    { files: { ".github/workflows/agent-checks.yml": "x\n" }, salient: true },
  ];

  for (const { files, salient: want } of CASES) {
    test(`PR touching ${Object.keys(files).join(" + ")} -> salient=${want}`, () => {
      sb = createSandbox("fixture-e2e-salient-");
      const repo = sb.initRepo("site");
      const base = sb.commit(repo, { "seed.txt": "base\n" }, "base");
      const head = sb.commit(repo, files, "change");
      const payload = { pull_request: { base: { sha: base }, head: { sha: head } } };
      expect(salient("pull_request", payload, repo)).toBe(want);
    });
  }

  test("a moved salient file counts at its SOURCE path too (--no-renames)", () => {
    sb = createSandbox("fixture-e2e-salient-");
    const repo = sb.initRepo("site");
    const body = "a layout body long enough for rename detection to pair it\n".repeat(20);
    const base = sb.commit(repo, { "theme/_layouts/post.html": body }, "base");
    const head = sb.commit(repo, { "theme/_layouts/post.html": null, "docs/post.md": body }, "move");
    const payload = { pull_request: { base: { sha: base }, head: { sha: head } } };
    expect(salient("pull_request", payload, repo)).toBe(true);
  });

  test("a push diffs before..after (#1271 backlog E)", () => {
    sb = createSandbox("fixture-e2e-salient-");
    const repo = sb.initRepo("site");
    const a = sb.commit(repo, { "seed.txt": "base\n" }, "base");
    const b = sb.commit(repo, { "docs/a.md": "x\n", "skills.lock": "x\n" }, "docs and lock");
    const c = sb.commit(repo, { "theme/_layouts/post.html": "x\n" }, "layout");
    expect(salient("push", { ref: "refs/heads/main", before: a, after: b }, repo)).toBe(false);
    expect(salient("push", { ref: "refs/heads/main", before: b, after: c }, repo)).toBe(true);
    // Several commits in one push: any salient one runs the suite.
    expect(salient("push", { ref: "refs/heads/main", before: a, after: c }, repo)).toBe(true);
  });

  test("a push runs in full on an all-zero, missing, unknown or empty range (fail-safe)", () => {
    sb = createSandbox("fixture-e2e-salient-");
    const repo = sb.initRepo("site");
    const a = sb.commit(repo, { "docs/a.md": "x\n" }, "only docs");
    expect(salient("push", { ref: "refs/heads/main" }, repo)).toBe(true);
    expect(salient("push", { before: "0".repeat(40), after: a }, repo)).toBe(true);
    expect(salient("push", { before: a, after: "0".repeat(40) }, repo)).toBe(true);
    expect(salient("push", { before: "1".repeat(40), after: a }, repo)).toBe(true);
    expect(salient("push", { before: a, after: a }, repo)).toBe(true);
    expect(salient("push", { before: "not-a-sha", after: a }, repo)).toBe(true);
  });

  test("an uncomputable PR diff runs (fail-safe)", () => {
    sb = createSandbox("fixture-e2e-salient-");
    const repo = sb.initRepo("site");
    sb.commit(repo, { "docs/a.md": "x\n" }, "only docs");
    const missing = { pull_request: { base: { sha: "0".repeat(40) }, head: { sha: "1".repeat(40) } } };
    expect(salient("pull_request", missing, repo)).toBe(true);
    expect(salient("pull_request", {}, repo)).toBe(true);
  });
});

test.describe("self-fixture-e2e.yml: each leg's proof test must have PASSED (#527, #702)", () => {
  const TITLE = "opted-in archived PDF fields render host-specific copy and stay private by default";
  const SPEC = "cms-editorial-workflow.spec.js";

  function report(tests) {
    return {
      suites: [
        {
          title: SPEC,
          file: SPEC,
          specs: [],
          suites: [
            {
              title: "editorial workflow",
              file: SPEC,
              specs: [{ title: TITLE, file: SPEC, tests }],
            },
          ],
        },
      ],
    };
  }

  // Sharded legs only: `list` is the project's `--list` report (list.json),
  // `bins` maps a bin index to its spec files (<i>.txt); either may be a string
  // written verbatim, and a bin left out has no file.
  function assertStep(json, { shard = "", list, bins = {} } = {}) {
    const s = step(WORK, "Assert the leg's proof test passed");
    expect(s.env.REQUIRED_SPEC_FILE).toBe("${{ matrix.proof_spec }}");
    expect(s.env.REQUIRED_TEST_TITLE).toBe("${{ matrix.proof_title }}");
    const sb = createSandbox("fixture-e2e-assert-");
    try {
      const file = path.join(sb.root, "results.json");
      const put = (f, v) => fs.writeFileSync(f, typeof v === "string" ? v : JSON.stringify(v));
      if (json !== undefined) put(file, json);
      const listsDir = path.join(sb.root, "shards");
      fs.mkdirSync(listsDir);
      if (list !== undefined) put(path.join(listsDir, "list.json"), list);
      for (const [i, files] of Object.entries(bins)) {
        fs.writeFileSync(path.join(listsDir, `${i}.txt`), typeof files === "string" ? files : files.map((f) => `${f}\n`).join(""));
      }
      return runStep(s, {
        cwd: sb.root,
        scratch: path.join(sb.root, "assert"),
        env: { ...sb.env, PW_PROJECT: "webkit-iphone16", PW_SHARD: shard },
        stepEnv: {
          PLAYWRIGHT_JSON_OUTPUT_FILE: file,
          SHARD_LISTS_DIR: listsDir,
          REQUIRED_SPEC_FILE: SPEC,
          REQUIRED_TEST_TITLE: TITLE,
        },
      });
    } finally {
      sb.cleanup();
    }
  }

  const passed = { projectName: "webkit-iphone16", status: "expected", results: [{ status: "passed" }] };

  test("every admin shard leg still proves the archived-PDF test (#527)", () => {
    const { ADMIN_SHARDS } = require("./ci-matrix");
    const admin = job(WORK).strategy.matrix.include.filter((l) =>
      ["chromium-desktop-3k", "webkit-iphone16"].includes(l.project),
    );
    expect(admin.length).toBe(2 * ADMIN_SHARDS);
    for (const leg of admin) {
      expect([leg.proof_spec, leg.proof_title]).toEqual([SPEC, TITLE]);
    }
  });

  // The project's `--list` holds the test with no results; bin 2 holds its spec.
  const list = report([{ projectName: "webkit-iphone16", status: "skipped", results: [] }]);
  const bins = { 1: ["other.spec.js"], 2: ["a.spec.js", SPEC], 3: [] };

  test("a shard leg asserts the proof test only where its bin puts it", () => {
    // The owning shard asserts it passed (also after a retry).
    expect(assertStep(report([passed]), { shard: "2/3", list, bins }).status).toBe(0);
    const flaky = { ...passed, status: "flaky", results: [{ status: "failed" }, { status: "passed" }] };
    expect(assertStep(report([flaky]), { shard: "2/3", list, bins }).status).toBe(0);
    // Another shard owns it: this one passes without its own report holding it
    // (or any report at all: an empty bin runs nothing).
    expect(assertStep(report([]), { shard: "1/3", list, bins }).status).toBe(0);
    expect(assertStep(undefined, { shard: "3/3", list, bins }).status).toBe(0);
  });

  test("a shard leg fails when the owner did not pass, no shard owns it, or a list is missing", () => {
    const failed = { ...passed, status: "unexpected", results: [{ status: "failed" }] };
    expect(assertStep(report([failed]), { shard: "2/3", list, bins }).status).toBe(1);
    const skipped = { ...passed, status: "skipped", results: [{ status: "skipped" }] };
    expect(assertStep(report([skipped]), { shard: "2/3", list, bins }).status).toBe(1);
    expect(assertStep(report([]), { shard: "2/3", list, bins }).status).toBe(1);
    expect(assertStep(undefined, { shard: "2/3", list, bins }).status).toBe(1);
    // In NO bin, or not in the project's list: every shard goes red, so the
    // gate cannot read green.
    const nowhere = { 1: ["other.spec.js"], 2: ["a.spec.js"], 3: [] };
    const otherProject = report([{ projectName: "chromium-desktop-3k", status: "skipped", results: [] }]);
    for (const shard of ["1/3", "2/3", "3/3"]) {
      expect(assertStep(report([passed]), { shard, list, bins: nowhere }).status).toBe(1);
      expect(assertStep(report([passed]), { shard, list: otherProject, bins }).status).toBe(1);
      expect(assertStep(report([passed]), { shard, list: { suites: [] }, bins }).status).toBe(1);
    }
    // In two bins, or a bin list or the project list missing/unreadable.
    expect(assertStep(report([passed]), { shard: "2/3", list, bins: { ...bins, 1: [SPEC] } }).status).toBe(1);
    expect(assertStep(report([passed]), { shard: "1/3", list, bins: { 1: bins[1], 2: bins[2] } }).status).toBe(1);
    expect(assertStep(report([passed]), { shard: "1/3", bins }).status).toBe(1);
    expect(assertStep(report([passed]), { shard: "1/3", list: "{not json", bins }).status).toBe(1);
    const lists = { list, bins };
    for (const shard of ["2", "0/3", "4/3", "x/y"]) {
      expect(assertStep(report([passed]), { shard, ...lists }).status, shard).toBe(1);
    }
  });

  test("passes when the test passed on this project (also after a retry)", () => {
    expect(assertStep(report([passed])).status).toBe(0);
    const flaky = { ...passed, status: "flaky", results: [{ status: "failed" }, { status: "passed" }] };
    expect(assertStep(report([flaky])).status).toBe(0);
  });

  test("fails on a skip, a failure, another project only, or no report", () => {
    const skipped = { ...passed, status: "skipped", results: [{ status: "skipped" }] };
    expect(assertStep(report([skipped])).status).toBe(1);
    const failed = { ...passed, status: "unexpected", results: [{ status: "failed" }] };
    expect(assertStep(report([failed])).status).toBe(1);
    expect(assertStep(report([{ ...passed, projectName: "chromium-desktop-3k" }])).status).toBe(1);
    expect(assertStep(report([])).status).toBe(1);
    expect(assertStep({ suites: [] }).status).toBe(1);
    expect(assertStep("{not json").status).toBe(1);
    expect(assertStep(undefined).status).toBe(1);
  });
});

test.describe("self-fixture-e2e.yml: offline caret diagnostic (#755)", () => {
  const PREPARE = "Prepare the pinned Decap caret diagnostic";
  const RUN = "Run the offline Decap caret diagnostic";
  const PROOF = "Assert every caret diagnostic case passed";

  test("the diagnostic and its proof run on exactly one salient Chromium leg", () => {
    const work = job(WORK);
    const steps = work.steps;
    const install = steps.findIndex((s) => s.name === "Install Playwright browser + system deps");
    const prepare = step(WORK, PREPARE);
    const run = step(WORK, RUN);
    const proof = step(WORK, PROOF);
    const prepareAt = steps.findIndex((s) => s.name === PREPARE);
    const runAt = steps.findIndex((s) => s.name === RUN);
    expect(prepareAt).toBeGreaterThan(install);
    expect(runAt).toBeGreaterThan(prepareAt);
    expect(steps.findIndex((s) => s.name === PROOF)).toBeGreaterThan(runAt);
    for (const s of [prepare, run, proof]) {
      expect(s["continue-on-error"]).toBeUndefined();
      const expression = s.if.slice(3, -2).trim();
      parse(expression);
      for (const salient of ["false", "true"]) {
        const selected = work.strategy.matrix.include.filter((matrix) =>
          vm.runInNewContext(expression, {
            matrix, steps: { salient: { outputs: { salient } } },
          }, { timeout: 1000 }),
        );
        // 2026-10-22: moved off the (now sharded) 3k admin leg to the
        // UNSHARDED full-fixture 1080 leg, so it runs exactly once per run.
        expect(selected.map((l) => `${l.slot} @ ${l.fixture}`)).toEqual(
          salient === "true" ? ["chromium-desktop-1080 @ fixture-site"] : [],
        );
        for (const leg of selected) {
          expect(leg.shard, "the diagnostic leg must not be sharded").toBe("");
          // The leg installs Chromium, the engine playwright.caret.config.js pins.
          expect(require("./ci-matrix").engineFor(leg.project)).toBe("chromium");
        }
      }
    }
    expect(prepare["working-directory"]).toBe("e2e");
    expect(prepare.run).toContain('ln -s "${FIXTURE}/e2e/node_modules" node_modules');
    expect(prepare.run).toContain("node prepare-decap-caret.js");
    expect(run["working-directory"]).toBe("e2e");
    expect(run.env.DECAP_DIAGNOSTIC_BUNDLE).toBe("${{ github.workspace }}/e2e/node_modules/.cache/decap-caret/decap-cms.js");
    expect(run.run).toContain("--config=playwright.caret.config.js");
    expect(job(GATE).needs).toBe(WORK);
  });

  test("the dedicated config selects the diagnostic; normal config excludes it", () => {
    const diagnostic = "decap-caret-selection.spec.js";
    const ast = parse(fs.readFileSync(path.join(HARNESS, "playwright.caret.config.js"), "utf8"));
    const configs = [];
    walk.simple(ast, { CallExpression(node) {
      if (calleeName(node.callee) === "defineConfig") configs.push(node.arguments[0]);
    } });
    expect(configs).toHaveLength(1);
    expect(configs[0].type).toBe("ObjectExpression");
    const properties = Object.fromEntries(configs[0].properties.map((p) => [p.key.name || p.key.value, p.value]));
    expect(properties.testMatch.type).toBe("CallExpression");
    expect(calleeName(properties.testMatch.callee)).toBe("path.join");
    expect(properties.testMatch.arguments.map((argument) => argument.type)).toEqual(["Identifier", "Literal"]);
    expect(properties.testMatch.arguments[0].name).toBe("__dirname");
    expect(properties.testMatch.arguments[1].value).toBe(diagnostic);
    expect(properties.testIgnore).toBeUndefined();
    expect(properties.webServer).toBeUndefined();
    // It pins its own browser, viewport and single worker, so the leg that
    // hosts it (and that leg's project) cannot change what it measures.
    expect(properties.workers).toMatchObject({ type: "Literal", value: 1 });
    expect(properties.projects).toBeUndefined();
    expect(properties.use.type).toBe("ObjectExpression");
    const use = Object.fromEntries(properties.use.properties.map((p) => [p.key.name || p.key.value, p.value]));
    expect(use.browserName).toMatchObject({ type: "Literal", value: "chromium" });
    expect(use.viewport.type).toBe("ObjectExpression");
    const ignored = require("./playwright.config").testIgnore;
    expect([].concat(ignored).some((pattern) => pattern.test(diagnostic))).toBe(true);
  });

  test("the diagnostic proof rejects skips, missing cases, failures, and absent reports", () => {
    const sb = createSandbox("caret-proof-");
    try {
      const file = path.join(sb.root, "report.json");
      const proof = { ...step(WORK, PROOF) };
      proof.run = proof.run.replaceAll("/tmp/decap-caret.log.json", file);
      function verify(report) {
        if (report === undefined) fs.rmSync(file, { force: true });
        else fs.writeFileSync(file, JSON.stringify(report));
        return runStep(proof, { cwd: sb.root, scratch: path.join(sb.root, "assert"), env: sb.env }).status;
      }
      const passed = { expectedStatus: "passed", results: [{ status: "passed" }] };
      const green = {
        stats: { expected: 8, unexpected: 0, flaky: 0, skipped: 0 }, errors: [],
        suites: [{ specs: [{ file: "decap-caret-selection.spec.js", tests: Array.from({ length: 8 }, () => passed) }] }],
      };
      expect(verify(green)).toBe(0);
      for (const stats of [
        { ...green.stats, expected: 0, skipped: 8 },
        { ...green.stats, expected: 7 },
        { ...green.stats, unexpected: 1 },
        { ...green.stats, flaky: 1 },
      ]) expect(verify({ ...green, stats })).toBe(1);
      expect(verify({ ...green, errors: [{}] })).toBe(1);
      const expectedFailure = {
        ...green, suites: [{ specs: [{ file: "decap-caret-selection.spec.js", tests: [
          ...Array.from({ length: 7 }, () => passed),
          { expectedStatus: "failed", results: [{ status: "failed" }] },
        ] }] }],
      };
      expect(verify(expectedFailure)).toBe(1);
      expect(verify(undefined)).toBe(1);
    } finally {
      sb.cleanup();
    }
  });
});

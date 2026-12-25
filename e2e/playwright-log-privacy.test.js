// @lane: local — offline workflow lint and stubbed shell execution. No browser or network.
// PLATFORM-INTERNAL: the workflow definitions exist only in cms-platform.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { spawnSync } = require("node:child_process");
const acorn = require("acorn");
const { test, expect } = require("./base");
const { readWorkflow, listWorkflows, parseYaml } = require("./workflow-yaml-utils");
const { summarize, summarizeFile, failureKind, nothingRan, UNAVAILABLE } = require("./summarize-playwright");

const RUNS = new Map([
  ["e2e-tests.yml", "playwright-output"],
  ["canary-prod.yml", "canary-output"],
  ["cms-scheduled-publish-loop.yml", "scheduled-publish-loop"],
  ["cms-publish-loop-host.yml", "host-loop"],
  ["preview-media.yml", "preview-media"],
  ["cms-publish-loop-prod.yml", "prod-mutate"],
  ["parity-preview.yml", "parity-preview"],
  ["page-frame-live.yml", "page-frame-live"],
  ["cms-media-roundtrip.yml", "media-roundtrip"],
  ["visual-regression.yml", "visual-regression"],
  ["self-fixture-e2e.yml", ["fixture-e2e", "decap-caret"]],
]);
// These lanes already attempted an artifact upload when their job was canceled.
const CANCELED_UPLOADS = new Set([
  "cms-scheduled-publish-loop.yml",
  "cms-publish-loop-host.yml",
  "cms-publish-loop-prod.yml",
  "cms-media-roundtrip.yml",
]);
const HOSTILE = "page content example.com ::error:: PRIVATE-PAGE-MARKER";
const JSON_REPORT = JSON.stringify({
  stats: { expected: 2, unexpected: 1, flaky: 0, skipped: 3 },
  errors: [{ message: HOSTILE }],
  suites: [{ title: HOSTILE }],
});

// A step that starts a browser run. `npx playwright test --list` (how an admin
// shard picks its bin) only lists tests: no browser, no page output.
function runsBrowser(step) {
  return /npx playwright test(?! --list)/.test(String(step.run || ""));
}

function browserAndUpload(workflow, stem) {
  const steps = Object.values(parseYaml(readWorkflow(workflow)).jobs)
    .flatMap((job) => job.steps || []);
  const runs = steps.filter(runsBrowser);
  // The upload that carries this run's log: a workflow may also upload other
  // artifacts (a shard's spec list, a build handed to the next job).
  const uploads = steps.filter((step) =>
    String(step.uses || "").startsWith("actions/upload-artifact@") &&
    String((step.with || {}).path || "").split("\n").map((l) => l.trim()).includes(`/tmp/${stem}.log`));
  expect(runs, workflow).toHaveLength([].concat(RUNS.get(workflow)).length);
  expect(uploads, workflow).toHaveLength(1);
  const selected = runs.filter((step) => String(step.run).includes(`/tmp/${stem}.log`));
  expect(selected, `${workflow}: ${stem} must have exactly one captured invocation`).toHaveLength(1);
  return { run: selected[0], upload: uploads[0] };
}

function uploadRunsFor(condition, { canceled, failed }) {
  const source = String(condition).trim();
  expect(source.startsWith("${{") && source.endsWith("}}")).toBe(true);
  const expression = source.slice(3, -2).trim();
  const ast = acorn.parse(expression, { ecmaVersion: "latest" });
  expect(ast.body).toHaveLength(1);
  expect(ast.body[0].type).toBe("ExpressionStatement");
  const context = {
    cancelled: () => canceled,
    always: () => true,
    failure: () => failed,
    success: () => !canceled && !failed,
    vars: { PROD_PLAYGROUND_MODE: "true" },
    steps: {
      salient: { outputs: { salient: "true" }, outcome: "success" },
      select: { outputs: { count: "1" } },
      preview: { outputs: { reachable: "true" } },
      // e2e-tests.yml's content route: a `full` run is the one that has a
      // report to upload.
      route: { outputs: { route: "full" } },
      // The loop reusables' single-page detector (#1068): a full site runs.
      site_kind: { outputs: { single_page: "false" } },
    },
  };
  return Boolean(vm.runInNewContext(expression, context, { timeout: 1000 }));
}

function runWithStub(script, originalLog, mode, exitCode) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "playwright-log-privacy-"));
  try {
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    fs.copyFileSync(path.join(__dirname, "summarize-playwright.js"),
      path.join(dir, "summarize-playwright.js"));
    const claudeCalls = path.join(dir, "claude-calls");
    fs.writeFileSync(claudeCalls, "");
    fs.writeFileSync(path.join(bin, "claude"), [
      "#!/usr/bin/env bash",
      "printf 'claude invoked\\n' >> \"$PW_STUB_CLAUDE_LOG\"",
      "exit 97",
      "",
    ].join("\n"), { mode: 0o755 });
    const stub = path.join(bin, "npx");
    fs.writeFileSync(stub, [
      "#!/usr/bin/env bash",
      "printf '%s\\n' \"$PW_STUB_OUT\"",
      "printf '%s\\n' \"$PW_STUB_ERR\" >&2",
      "if [ \"$PW_STUB_JSON\" = valid ]; then",
      "  printf '%s' \"$PW_STUB_REPORT\" > \"$PLAYWRIGHT_JSON_OUTPUT_FILE\"",
      "elif [ \"$PW_STUB_JSON\" = malformed ]; then",
      "  printf '%s' '{invalid-json' > \"$PLAYWRIGHT_JSON_OUTPUT_FILE\"",
      "fi",
      "printf '%s\\0' \"$@\" > \"$PW_STUB_ARGS\"",
      "mkdir -p playwright-report test-results",
      "printf '%s' \"$PW_STUB_OUT\" > playwright-report/index.html",
      "printf '%s' \"$PW_STUB_ERR\" > test-results/trace.txt",
      "exit \"$PW_STUB_EXIT\"",
      "",
    ].join("\n"), { mode: 0o755 });
    const log = path.join(dir, "browser.log");
    // Only the absolute destination changes in memory. The parsed workflow's
    // original log path is asserted separately and never edited on disk.
    const localScript = script.replaceAll(originalLog, log);
    const env = { ...process.env,
      // Both offline npx and the fail-closed claude sentinel live in bin.
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      WORKERS_INPUT: "4", PW_PROJECT: "chromium-light", PW_SHARD: "1/3",
      PW_SPECS: "first.spec.js second.spec.js",
      PW_STUB_OUT: `stdout ${HOSTILE}`,
      PW_STUB_ERR: `stderr ${HOSTILE}`,
      PW_STUB_JSON: mode,
      PW_STUB_REPORT: JSON_REPORT,
      PW_STUB_EXIT: String(exitCode),
      PW_STUB_ARGS: path.join(dir, "args"),
      PW_STUB_CLAUDE_LOG: claudeCalls,
    };
    delete env.FORCE_COLOR;
    delete env.NO_COLOR;
    const result = spawnSync("bash", ["--noprofile", "--norc", "-e", "-o", "pipefail", "-c", localScript], {
      cwd: dir, env, encoding: "utf8", timeout: 10000,
    });
    return {
      result,
      raw: fs.readFileSync(log, "utf8"),
      json: fs.existsSync(`${log}.json`) ? fs.readFileSync(`${log}.json`, "utf8") : null,
      args: fs.readFileSync(path.join(dir, "args"), "utf8").split("\0").filter(Boolean),
      report: fs.readFileSync(path.join(dir, "playwright-report/index.html"), "utf8"),
      trace: fs.readFileSync(path.join(dir, "test-results/trace.txt"), "utf8"),
      claudeCalls: fs.readFileSync(claudeCalls, "utf8"),
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("Playwright summary validates every count and hides root error values", () => {
  expect(summarize(JSON.parse(JSON_REPORT))).toBe(
    "Playwright: 2 passed, 1 failed, 0 flaky, 3 skipped, 1 fatal errors.");
  expect(summarize({ stats: { expected: 0, unexpected: 0, flaky: 0, skipped: 0 },
    errors: [{ message: HOSTILE }] })).toContain("1 fatal errors");
  for (const bad of [
    { expected: "2", unexpected: 0, flaky: 0, skipped: 0 },
    { expected: 2, unexpected: -1, flaky: 0, skipped: 0 },
    { expected: 2, unexpected: 0, flaky: 0, skipped: Number.MAX_SAFE_INTEGER + 1 },
    { expected: 2, unexpected: 0, flaky: 0 },
  ]) expect(summarize({ stats: bad, errors: [] })).toBe(UNAVAILABLE);
  expect(summarize({ stats: { expected: 0, unexpected: 0, flaky: 0, skipped: 0 },
    errors: HOSTILE })).toBe(UNAVAILABLE);
});

// A retry that passes hides the unstable test behind "1 flaky"; name where it
// lives (file, line, project), never its title or error, which can hold page data.
test("summary names each flaky test by location and neutralizes hostile values", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flaky-summary-"));
  try {
    const file = path.join(dir, "r.json");
    const out = (report, annotate) => {
      fs.writeFileSync(file, JSON.stringify(report));
      return summarizeFile(file, annotate);
    };
    const stats = { expected: 3, unexpected: 0, flaky: 1, skipped: 0 };
    const passed = { title: HOSTILE, file: "a.spec.js", line: 3, specs: [{ title: HOSTILE,
      file: "a.spec.js", line: 3, tests: [{ projectName: "webkit", status: "expected",
        results: [{ status: "passed" }] }] }] };
    expect(out({ stats: { ...stats, flaky: 0 }, errors: [], suites: [passed] }, true))
      .toBe("Playwright: 3 passed, 0 failed, 0 flaky, 0 skipped, 0 fatal errors.");
    const flaky = (specFile) => ({ title: "a.spec.js", file: specFile, suites: [{ title: HOSTILE,
      specs: [{ title: HOSTILE, file: specFile, line: 42, tests: [{ projectName: "webkit-iphone16",
        status: "flaky", results: [
          { status: "failed", error: { message: HOSTILE } },
          { status: "passed" }] }] }] }] });
    const summary = "Playwright: 3 passed, 0 failed, 1 flaky, 0 skipped, 0 fatal errors.";
    expect(out({ stats, errors: [], suites: [flaky("a.spec.js")] }, true)).toBe(`${summary}\n` +
      "::warning title=Flaky test (passed on retry)::a.spec.js:42 [webkit-iphone16] failed 1 " +
      "attempt(s), then passed on retry; fix it, do not ignore it");
    expect(out({ stats, errors: [], suites: [flaky("a.spec.js")] }, false).split("\n")[1])
      .toMatch(/^Flaky test \(passed on retry\): a\.spec\.js:42 \[webkit-iphone16\]/);
    const hostile = out({ stats, errors: [], suites: [flaky("x%\r\n::error::y.spec.js")] }, true);
    expect(hostile).not.toContain(HOSTILE);
    expect(hostile).not.toContain("\r");
    expect(hostile.split("\n")).toHaveLength(2);
    expect(hostile.split("\n").filter((l) => l.startsWith("::error"))).toEqual([]);
    expect(hostile).toContain("x%25%0D%0A::error::y.spec.js:42");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// A red scheduled loop said only "1 failed" in its public log, so finding WHICH
// spec failed meant downloading the artifact (adamdaniel.ai #4800, #5114). Name
// each failed test and each fatal error by location, never by title or error.
test("summary names each failed test and fatal error by location only", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "failed-summary-"));
  try {
    const file = path.join(dir, "r.json");
    const out = (report, annotate) => {
      fs.writeFileSync(file, JSON.stringify(report));
      return summarizeFile(file, annotate);
    };
    const failed = (specFile) => ({ title: "a.spec.js", file: specFile, suites: [{ title: HOSTILE,
      specs: [{ title: HOSTILE, file: specFile, line: 7, tests: [{ projectName: "chromium-desktop-3k",
        status: "unexpected", results: [
          { status: "failed", error: { message: HOSTILE } },
          { status: "timedOut", error: { message: HOSTILE } }] }] }] }] });
    const stats = { expected: 2, unexpected: 1, flaky: 0, skipped: 0 };
    const fatal = { message: HOSTILE, stack: HOSTILE, location: { file: "b.spec.js", line: 12, column: 3 } };
    const report = { stats, errors: [fatal, { message: HOSTILE }], suites: [failed("a.spec.js")] };
    const lines = out(report, true).split("\n");
    expect(lines).toEqual([
      "Playwright: 2 passed, 1 failed, 0 flaky, 0 skipped, 2 fatal errors.",
      "::error title=Failed test::a.spec.js:7 [chromium-desktop-3k] failed 2 attempt(s) " +
        "(other error, test timeout); the error is in this run's results artifact",
      "::error title=Fatal error outside a test::b.spec.js:12; the error is in this run's results artifact",
      "::error title=Fatal error outside a test::no location; the error is in this run's results artifact",
    ]);
    expect(out(report, false).split("\n")[1])
      .toMatch(/^Failed test: a\.spec\.js:7 \[chromium-desktop-3k\] failed 2 attempt/);
    const hostile = out({ stats, errors: [], suites: [failed("x%\r\n::warning::y.spec.js")] }, true);
    expect(hostile).not.toContain(HOSTILE);
    expect(hostile).not.toContain("\r");
    expect(hostile.split("\n")).toHaveLength(2);
    expect(hostile).toContain("x%25%0D%0A::warning::y.spec.js:7");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Issue 1274 item 3: a red loop's public line says what kind of failure it was,
// from a fixed vocabulary, whatever text surrounds the token it matched.
test("a failed test's kind is a fixed word, a net:: code or a status, never error text", () => {
  const kind = (message, extra = {}) => failureKind({ status: "failed", error: { message }, ...extra });
  const RED = "\u001b[31m", OFF = "\u001b[39m";
  for (const [message, want] of [
    ["page.goto: net::ERR_FAILED at https://admin.example.com/admin/", "net::ERR_FAILED"],
    ["page.goto: net::ERR_HTTP2_PROTOCOL_ERROR at https://example.com/", "net::ERR_HTTP2_PROTOCOL_ERROR"],
    [`Error: seed failed: gh: HTTP 403 ${HOSTILE}`, "HTTP 403"],
    [`${RED}Test timeout of 30000ms exceeded.${OFF}`, "test timeout"],
    [`Error: ${RED}expect(${OFF}locator${RED}).${OFF}toBeVisible() failed\nTimeout: 5000ms`, "failed check"],
    ["Error: expect.poll: Timeout 60000ms exceeded while waiting on the predicate", "failed check"],
    [`Error: Timed out waiting for PR #7 to merge ${HOSTILE}`, "timed-out wait"],
    ["locator.click: Timeout 30000ms exceeded.", "timed-out wait"],
    [HOSTILE, "other error"],
    [`HTTP 200 net::err_failed ${HOSTILE}`, "other error"],
  ]) expect(kind(message), message).toBe(want);
  // The network error is the cause, whichever error reports it.
  expect(failureKind({ status: "timedOut", errors: [
    { message: "Test timeout of 1ms exceeded." }, { message: "net::ERR_CONNECTION_RESET" }] })).toBe("net::ERR_CONNECTION_RESET");
  expect(failureKind({ status: "timedOut" })).toBe("test timeout");
  for (const odd of [undefined, null, {}, { error: null }, { errors: [null, { message: 7 }] }]) {
    expect(failureKind(odd)).toBe("other error");
  }
});

// `--max-failures` ends a run early and Playwright says so through `errors[]`.
// Counted as a fatal error, a capped run read "1 fatal errors" plus "Fatal
// error outside a test: no location" when its only problem was failed tests.
test("summary names the failure cap instead of counting it as a fatal error", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cap-summary-"));
  try {
    const file = path.join(dir, "r.json");
    const out = (errors, annotate) => {
      fs.writeFileSync(file, JSON.stringify({
        stats: { expected: 4, unexpected: 10, flaky: 0, skipped: 30 }, errors, suites: [] }));
      return summarizeFile(file, annotate).split("\n");
    };
    const counts = (n) => `Playwright: 4 passed, 10 failed, 0 flaky, 30 skipped, ${n} fatal errors.`;
    const CAP_TEXT = "Stopped early after 10 failed tests (the failure cap); " +
      "tests not reached are counted as skipped";
    const FATAL = "::error title=Fatal error outside a test::no location; " +
      "the error is in this run's results artifact";
    // What Playwright 1.65 writes: the message wrapped in red.
    const cap = { message: "\u001b[31mTesting stopped early after 10 maximum allowed failures.\u001b[39m" };
    expect(out([cap], true)).toEqual([counts(0), `::notice title=Failure cap reached::${CAP_TEXT}`]);
    expect(out([cap], false)).toEqual([counts(0), CAP_TEXT]);
    expect(out([{ message: "Testing stopped early after 10 maximum allowed failures." }], true))
      .toEqual([counts(0), `::notice title=Failure cap reached::${CAP_TEXT}`]);
    // A real fatal error beside the cap is still counted and still named.
    expect(out([cap, { message: HOSTILE }], true))
      .toEqual([counts(1), `::notice title=Failure cap reached::${CAP_TEXT}`, FATAL]);
    // A look-alike is a fatal error: nothing but the exact message is the cap,
    // and none of its text is printed.
    for (const message of [
      `Testing stopped early after 10 maximum allowed failures. ${HOSTILE}`,
      `${HOSTILE} Testing stopped early after 10 maximum allowed failures.`,
      "Testing stopped early after 10 maximum allowed failures.\n::error::x",
      "Testing stopped early after ten maximum allowed failures.",
      `Testing stopped early after ${"9".repeat(40)} maximum allowed failures.`,
    ]) {
      const lines = out([{ message }], true);
      expect(lines, message).toEqual([counts(1), FATAL]);
      expect(lines.join("\n")).not.toContain(HOSTILE);
    }
    for (const notAString of [{ message: 10 }, { message: null }, {}, null, "Testing stopped early"]) {
      expect(out([notAString], true)).toEqual([counts(1), FATAL]);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// #1068: jodidaniel.com's loops self-skipped every spec and went green.
test("a loop that executed zero tests is not a pass", () => {
  const stats = (expected, unexpected, flaky, skipped) =>
    ({ stats: { expected, unexpected, flaky, skipped }, errors: [] });
  expect(nothingRan(stats(0, 0, 0, 4))).toContain("executed 0 tests (4 skipped)");
  expect(nothingRan(stats(0, 0, 0, 0))).toContain("executed 0 tests");
  expect(nothingRan({ stats: { expected: "x" }, errors: [] })).toContain("unavailable");
  expect(nothingRan(stats(1, 0, 0, 3))).toBeNull();
  expect(nothingRan(stats(0, 1, 0, 0))).toBeNull();
  expect(nothingRan(stats(0, 0, 1, 0))).toBeNull();
});

test("--require-ran fails the CLI on zero executed tests and names the site", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "require-ran-"));
  try {
    const run = (report) => {
      const file = path.join(dir, "r.json");
      fs.writeFileSync(file, JSON.stringify(report));
      return require("node:child_process").spawnSync(process.execPath,
        [path.join(__dirname, "summarize-playwright.js"), "--require-ran", file],
        { encoding: "utf8", env: { ...process.env, GITHUB_REPOSITORY: "example/site", GITHUB_ACTOR: "someone", CMS_E2E_FORK: "false", CMS_E2E_PAT: pat, ...extra } });
    };
    let pat = "x-present";
    let extra = {};
    const skipped = run({ stats: { expected: 0, unexpected: 0, flaky: 0, skipped: 4 }, errors: [] });
    expect(skipped.status).toBe(1);
    expect(skipped.stdout).toContain("0 passed, 0 failed, 0 flaky, 4 skipped");
    expect(skipped.stdout).toContain("::error title=Loop published nothing::example/site:");
    const ran = run({ stats: { expected: 1, unexpected: 0, flaky: 0, skipped: 3 }, errors: [] });
    expect(ran.status).toBe(0);
    const none = { stats: { expected: 0, unexpected: 0, flaky: 0, skipped: 4 }, errors: [] };
    // Empty secret on a normal run is a missing secret: still a failure, named.
    pat = "";
    const missing = run(none);
    expect(missing.status).toBe(1);
    expect(missing.stdout).toContain("CMS_E2E_PAT is missing or empty");
    // Empty secret is tolerated only for Dependabot or a fork.
    extra = { GITHUB_ACTOR: "dependabot[bot]" };
    const dependabot = run(none);
    expect(dependabot.status).toBe(0);
    expect(dependabot.stdout).toContain("::notice::no CMS_E2E_PAT");
    expect(dependabot.stdout).not.toContain("::error");
    extra = { CMS_E2E_FORK: "true" };
    expect(run(none).status).toBe(0);
    // A fork flag never excuses a present secret that ran nothing.
    pat = "x-present";
    expect(run(none).status).toBe(1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("every real publish loop workflow passes --require-ran", () => {
  for (const name of ["cms-publish-loop-host", "cms-publish-loop-prod",
    "cms-scheduled-publish-loop", "cms-media-roundtrip"]) {
    const text = fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", `${name}.yml`), "utf8");
    expect(text).toContain("summarize-playwright.js --require-ran");
    // The step that runs --require-ran carries the secret and the fork flag in its own env.
    const steps = Object.values(parseYaml(text).jobs).flatMap((job) => job.steps || []);
    const step = steps.find((st) => String(st.run || "").includes("summarize-playwright.js --require-ran"));
    expect(step, name).toBeTruthy();
    expect(step.env.CMS_E2E_PAT, name).toBe("${{ secrets.CMS_E2E_PAT }}");
    expect(step.env.CMS_E2E_FORK, name).toBe("${{ github.event.repository.fork }}");
  }
});

test("workflow inventory covers every browser Playwright invocation", () => {
  const actual = [];
  for (const file of listWorkflows()) {
    const workflow = path.basename(file);
    const steps = Object.values(parseYaml(fs.readFileSync(file, "utf8")).jobs || {})
      .flatMap((job) => job.steps || []);
    for (const step of steps) {
      if (runsBrowser(step)) {
        if (workflow === "self-ci.yml") {
          expect(step.name).toBe("Run pure-fs harness lints");
        } else actual.push(workflow);
      }
    }
  }
  const expected = [...RUNS].flatMap(([workflow, stems]) => [].concat(stems).map(() => workflow));
  expect(actual.sort()).toEqual(expected.sort());
});

const CAPTURES = [...RUNS].flatMap(([workflow, stems]) => [].concat(stems).map((stem) => [workflow, stem]));
for (const [workflow, stem] of CAPTURES) {
  test(`${workflow} (${stem}) captures browser output and uploads diagnostics on completed runs`, () => {
    const { run, upload } = browserAndUpload(workflow, stem);
    const log = `/tmp/${stem}.log`;
    const script = run.run;
    const paths = String(upload.with.path).split("\n").map((item) => item.trim());
    expect(paths).toContain(log);
    expect(paths).toContain(`${log}.json`);
    expect(paths.some((item) => item.includes("playwright-report"))).toBe(true);
    expect(paths.some((item) => item.includes("test-results"))).toBe(true);
    expect(uploadRunsFor(upload.if, { canceled: false, failed: false })).toBe(true);
    expect(uploadRunsFor(upload.if, { canceled: false, failed: true })).toBe(true);
    expect(uploadRunsFor(upload.if, { canceled: true, failed: false })).toBe(
      CANCELED_UPLOADS.has(workflow));

    for (const [mode, code] of [["valid", 0], ["valid", 7], ["missing", 9], ["malformed", 11]]) {
      const out = runWithStub(script, log, mode, code);
      expect(out.result.error).toBeUndefined();
      expect(out.claudeCalls).toBe("");
      expect(out.result.status).toBe(code);
      expect(out.result.stdout).not.toContain(HOSTILE);
      expect(out.result.stderr).not.toContain(HOSTILE);
      expect(out.raw).toContain(`stdout ${HOSTILE}`);
      expect(out.raw).toContain(`stderr ${HOSTILE}`);
      expect(out.report).toContain(HOSTILE);
      expect(out.trace).toContain(HOSTILE);
      expect(out.args).toContain("--reporter=list,html,json");
      if (mode === "valid") {
        expect(out.json).toBe(JSON_REPORT);
        expect(out.result.stdout).toContain("1 fatal errors");
      } else {
        if (mode === "missing") expect(out.json).toBeNull();
        else expect(out.json).toBe("{invalid-json");
        expect(out.result.stdout).toContain(UNAVAILABLE);
      }
    }
  });
}

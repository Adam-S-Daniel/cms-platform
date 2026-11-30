// @lane: local — pure-fs lint + behavioural test of the secrets-scan allowlist
// canary. No network.
//
// PLATFORM-INTERNAL: reads .github/workflows/secrets-scan.yml (a reusable
// DEFINITION); a consumer ships only a thin caller. Registered in
// playwright.config.js PLATFORM_META_SPECS.
//
// WHAT IS BEING GUARDED (issue #260)
//
// A `paths` entry in a gitleaks allowlist is NOT a finding filter — it makes
// gitleaks skip the file ENTIRELY, before any rule runs. Measured on the pinned
// 8.30.1 against this repo's own config: the three fixture `paths` entries
// removed 29,326 bytes (four files) from every scan while suppressing nothing.
// A real credential pasted into any of them would not have been reported, in a
// public repo.
//
// Narrowing such an entry does not work: `regexTarget = "secret"` only names
// the allowlist's DEFAULT target, and gitleaks SILENTLY IGNORES unknown TOML
// keys, so a `condition = "AND"` is dropped without warning. A config can look
// correct, load cleanly, and change nothing — hence measured, not reviewed.
//
// THE METHODOLOGY TRAP, locked below: gitleaks auto-loads `.gitleaks.toml` FROM
// THE SCAN TARGET, so a "no config" control silently loads the config under
// test. Every scan must pass `--config` explicitly, and the bare control config
// must live OUTSIDE the scanned tree. The first measurement in #260 was invalid
// for precisely this reason.
//
// THE PAIR INVARIANT, also locked below. An allowlist can blind ONE RULE at a
// path instead of removing the file — `[[rules.allowlists]].paths`, the
// singular `[rules.allowlist].paths`, a global `[[allowlists]]` with
// `targetRules`, or a global `regexes` entry with `regexTarget = "match"`. The
// file then STILL reports: measured on 8.30.1, a plant with `github-pat` blinded
// comes back under `generic-api-key`. So the canary compares (file, RuleID)
// PAIRS, never files — collecting those entries while still comparing files was
// built and measured, and still printed OK over a live blind spot. A bare `ghp_`
// token in prose vanishes entirely, because `generic-api-key` never matched it.
//
// The behavioural half runs the EXACT python the workflow ships (extracted from
// the step's heredoc). It needs the gitleaks binary, which self-CI's
// node-unit-lints lane lacks, so it skips there; the structural half always runs.
const { test, expect } = require("./base");
const { execFileSync, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { readWorkflow, parseYaml } = require("./workflow-yaml-utils");
const { interpolations } = require("./gha-expression-lexer");

// Share workflow/AST facts and the probe batch in one worker even when the
// overall lane is fullyParallel. Default mode keeps failures independent;
// serial mode would skip the remaining cases after a failure.
test.describe.configure({ mode: "default" });

const WORKFLOW = "secrets-scan.yml";
const CANARY_STEP = "Allowlist canary";
let workflowSteps;
let extractedProbe;
let extractedFacts;
let factResult;

// The scan job's steps, from the real YAML parser (anchors/aliases resolved).
function steps() {
  if (!workflowSteps) {
    const doc = parseYaml(readWorkflow(WORKFLOW));
    workflowSteps = ((doc && doc.jobs && doc.jobs.scan && doc.jobs.scan.steps) || []).map((s) => ({
      name: String(s.name || ""),
      run: String(s.run || ""),
    }));
  }
  return workflowSteps;
}

const canaryStep = () => steps().find((s) => s.name === CANARY_STEP);

// The python body between the `<<'PYEOF'` heredoc markers. The delimiter is a
// lexical token inside an already-parsed shell string, not code structure, so
// locating it by marker is appropriate here.
function probeSource() {
  if (extractedProbe !== undefined) return extractedProbe;
  const step = canaryStep();
  if (!step) return null;
  const open = step.run.indexOf("<<'PYEOF'\n");
  if (open < 0) return null;
  const body = step.run.slice(open + "<<'PYEOF'\n".length);
  const close = body.lastIndexOf("\nPYEOF");
  extractedProbe = close < 0 ? null : body.slice(0, close);
  return extractedProbe;
}

// Every `${{ … }}` span in a run body, bounded by the expression lexer rather
// than a `[^}]*` regex, which never matched a span holding a `}` in a literal
// (`${{ format('{0}', …) }}`) and so read it as no interpolation at all.
const interpolationSpans = (run) => interpolations(run).map((o) => o.text);

// HOUSE RULE: reason about the probe's STRUCTURE with a parser, never a regex.
// The probe is PYTHON, so python's own `ast` is the instrument; `python3` is
// already a hard dependency of this always-run lane.
const FACTS_PY = `
import ast, json, sys

tree = ast.parse(sys.stdin.read())

def strings(node):
    return [e.value for e in getattr(node, "elts", [])
            if isinstance(e, ast.Constant) and isinstance(e.value, str)]

def named(name):
    for n in tree.body:
        if isinstance(n, ast.FunctionDef) and n.name == name:
            return n
    return None

seen_add = []
scan = named("scan")
for n in (ast.walk(scan) if scan else []):
    if not (isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute)):
        continue
    if n.func.attr != "add" or not isinstance(n.func.value, ast.Name):
        continue
    if n.func.value.id != "seen":
        continue
    arg = n.args[0] if n.args else None
    seen_add.append({"type": type(arg).__name__,
                     "len": len(arg.elts) if isinstance(arg, ast.Tuple) else None})

argv = []
for n in ast.walk(tree):
    if not (isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute)):
        continue
    if n.func.attr != "run" or not isinstance(n.func.value, ast.Name):
        continue
    if n.func.value.id != "subprocess" or not n.args:
        continue
    if not isinstance(n.args[0], ast.List):
        continue
    consts = strings(n.args[0])
    if consts[:1] == ["gitleaks"]:
        argv.append(consts)

json.dump({
    "funcs": [n.name for n in tree.body if isinstance(n, ast.FunctionDef)],
    "called": sorted({n.func.id for n in ast.walk(tree)
                      if isinstance(n, ast.Call) and isinstance(n.func, ast.Name)}),
    "seenAdd": seen_add,
    "gitleaksArgv": argv,
}, sys.stdout)
`;

// Module-level function names, the names actually called, the shape of the
// `seen.add(...)` argument inside scan(), and every gitleaks argv — as facts.
function probeFactResult() {
  if (!factResult) factResult = spawnSync("python3", ["-c", FACTS_PY], { input: probeSource(), encoding: "utf8" });
  return factResult;
}

function probeFacts() {
  const res = probeFactResult();
  if (res.status !== 0) throw new Error(`probe fact extraction failed:\n${res.stderr}`);
  if (!extractedFacts) extractedFacts = JSON.parse(res.stdout);
  return extractedFacts;
}

function hasBinary(bin) {
  try {
    execFileSync("sh", ["-c", `command -v ${bin}`], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

const HAVE_GITLEAKS = hasBinary("gitleaks");

// ── fixture plumbing ──────────────────────────────────────────────────────────

// A throwaway git repo: the canary materialises allowlist patterns against
// `git ls-files`, so it needs real tracked paths. Staged-only is enough.
function fixtureRepo(files, config) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "canary-fixture-"));
  for (const [rel, content] of Object.entries(files)) {
    const dest = path.join(dir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, content);
  }
  if (config !== null && config !== undefined) fs.writeFileSync(path.join(dir, ".gitleaks.toml"), config);
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["add", "-A"], { cwd: dir });
  return dir;
}

// Run the shipped probe against a fixture workspace. `extraEnv` is applied last
// so a test can shadow PATH (see blindGitleaksDir).
function runProbe(workspace, extraEnv = {}) {
  const script = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "canary-probe-")), "probe.py");
  fs.writeFileSync(script, `${probeSource()}\n`);
  const runnerTemp = fs.mkdtempSync(path.join(os.tmpdir(), "canary-temp-"));
  const res = spawnSync("python3", [script], {
    encoding: "utf8",
    env: { ...process.env, GITHUB_WORKSPACE: workspace, RUNNER_TEMP: runnerTemp, ...extraEnv },
  });
  return { code: res.status, out: `${res.stdout || ""}${res.stderr || ""}` };
}

// A `gitleaks` that reports NOTHING, prepended to PATH: the ONE condition the
// probe's self-check exists for (the default ruleset no longer matching the
// planted credential's shape). No caller config can produce it — the bare
// control scan runs the `useDefault` config in $RUNNER_TEMP — so the binary is
// what has to be replaced.
function blindGitleaksDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "canary-stub-"));
  const bin = path.join(dir, "gitleaks");
  fs.writeFileSync(
    bin,
    `#!/bin/sh
# Write an empty report to --report-path, exit 0: "scanned, found nothing".
while [ $# -gt 0 ]; do
  case "$1" in
    --report-path) shift; printf '[]' > "$1" ;;
  esac
  shift
done
exit 0
`,
  );
  fs.chmodSync(bin, 0o755);
  return dir;
}

// Inert content: the canary plants its OWN credential.
const FIXTURE_FILES = { "oauth-proxy/test_lambda.py": 'client_id = "test_client_id"\n' };

const EXTEND = "[extend]\nuseDefault = true\n";
const LAMBDA_PATHS = "paths = ['''oauth-proxy/test_lambda\\.py''']";
const DIR_PATHS = "paths = ['''oauth-proxy/''']";
const LATENT_PATHS = "paths = ['''scripts/nonexistent-file\\.js''']";
// A global `[allowlist]` block carrying `line`.
const globalAllowlist = (line) => `${EXTEND}[allowlist]\ndescription = "fixture"\n${line}\n`;
// A `[[rules]]` stanza for default rule `id` with allowlist `table` carrying `line`.
const ruleStanza = (id, table, line) => `\n[[rules]]\nid = "${id}"\n${table}\n${line}\n`;

const BLANKET = globalAllowlist(LAMBDA_PATHS);
const NARROWED = globalAllowlist("regexes = ['''test_client_(id|secret)''']");
const LATENT_GLOBAL = globalAllowlist(LATENT_PATHS);
const SWALLOW = globalAllowlist("regexes = ['''ghp_[A-Za-z0-9]{36}''']");

// ── rule-scoped allowlists ────────────────────────────────────────────────────
// Each removes ONE RULE from a file, and every one printed `OK` before the
// (file, RuleID) comparison landed. Rule ids MUST be REAL default ids: measured,
// a `[[rules]]` id that matches no rule fails the config LOAD.
const PER_RULE_PLURAL = EXTEND + ruleStanza("github-pat", "[[rules.allowlists]]", LAMBDA_PATHS);
const PER_RULE_SINGULAR = EXTEND + ruleStanza("github-pat", "[rules.allowlist]", LAMBDA_PATHS);
const PER_RULE_DIRECTORY = EXTEND + ruleStanza("github-pat", "[[rules.allowlists]]", DIR_PATHS);
const PER_RULE_BOTH =
  EXTEND +
  ruleStanza("github-pat", "[[rules.allowlists]]", DIR_PATHS) +
  ruleStanza("generic-api-key", "[[rules.allowlists]]", DIR_PATHS);
const PER_RULE_UNRELATED = EXTEND + ruleStanza("aws-access-token", "[[rules.allowlists]]", DIR_PATHS);
const PER_RULE_LATENT = EXTEND + ruleStanza("github-pat", "[[rules.allowlists]]", LATENT_PATHS);
// A GLOBAL block naming `targetRules` — the construct the canary already
// claimed to cover, blinding one rule at a path while the file still reports.
const GLOBAL_TARGET_RULES = `${EXTEND}\n[[allowlists]]\ntargetRules = ["github-pat"]\n${LAMBDA_PATHS}\n`;
// A GLOBAL `regexes` entry narrow enough to look responsible and broad enough to
// swallow one rule's match everywhere — the old failure message's own remedy
// advice taken too literally.
const GLOBAL_MATCH_REGEXES = `${EXTEND}[allowlist]\nregexTarget = "match"\nregexes = ['''^ghp_[A-Za-z0-9]{36}$''']\n`;
// A per-rule allowlist with NO `paths` entry: `stopwords` blinds the rule
// wherever its secret contains the word, so the failure must fall back to a
// generic origin rather than invent an entry.
const PER_RULE_NO_PATHS = EXTEND + ruleStanza("github-pat", "[[rules.allowlists]]", "stopwords = ['''ghp_''']");
// Loads-nowhere: `[[rules]]` with an id no rule has is fatal to gitleaks.
const UNLOADABLE = EXTEND + ruleStanza("githbu-pat", "[[rules.allowlists]]", DIR_PATHS);
const MALFORMED = "[allowlist\nthis is not toml = = =\n";

// The remaining cases share one worker/process, but execute the shipped probe
// separately for every config. Only identical BARE scans are reused; each
// caller scan still invokes the real gitleaks CLI. The standalone blanket and
// no-config cases below also keep Python's real process-exit contracts.
const BATCH_CONFIGS = [
  NARROWED, LATENT_GLOBAL, SWALLOW, PER_RULE_PLURAL, PER_RULE_SINGULAR,
  PER_RULE_DIRECTORY, PER_RULE_BOTH, PER_RULE_UNRELATED, PER_RULE_LATENT,
  GLOBAL_TARGET_RULES, GLOBAL_MATCH_REGEXES, PER_RULE_NO_PATHS, UNLOADABLE,
  MALFORMED,
];
let batchResults;
const BATCH_PY = `
import contextlib, io, itertools, json, os, pathlib, secrets, shutil, string, subprocess, sys

payload = json.load(sys.stdin)
source = compile(payload["source"], "shipped-canary.py", "exec")
workspace = pathlib.Path(os.environ["GITHUB_WORKSPACE"])
runner_temp = pathlib.Path(os.environ["RUNNER_TEMP"])
real_run, real_choice = subprocess.run, secrets.choice
bare_cache = {}

def run(argv, *args, **kwargs):
    config = pathlib.Path(argv[argv.index("--config") + 1]) if argv[0] == "gitleaks" else None
    if config != runner_temp / "gitleaks-canary-bare.toml":
        return real_run(argv, *args, **kwargs)
    report = pathlib.Path(argv[argv.index("--report-path") + 1])
    tree = pathlib.Path(argv[-1])
    executable = pathlib.Path(shutil.which(argv[0])).resolve()
    stat = executable.stat()
    # Full argv, executable identity, config and tree BYTES, cwd, environment,
    # and subprocess options must match. Nothing caller-scoped is cached.
    key = (tuple(argv), str(executable), stat.st_dev, stat.st_ino, stat.st_size,
           stat.st_mtime_ns, config.read_bytes(), os.getcwd(),
           tuple(sorted(os.environ.items())), repr(args), repr(sorted(kwargs.items())),
           tuple((str(p.relative_to(tree)), p.read_bytes())
                 for p in sorted(tree.rglob("*")) if p.is_file()))
    if key not in bare_cache:
        result = real_run(argv, *args, **kwargs)
        bare_cache[key] = (result, report.read_bytes() if report.exists() else None)
    else:
        result, data = bare_cache[key]
        if data is None:
            report.unlink(missing_ok=True)
        else:
            report.write_bytes(data)
    return bare_cache[key][0]

results = []
try:
    subprocess.run = run
    for config in payload["configs"]:
        (workspace / ".gitleaks.toml").write_text(config, encoding="utf-8")
        # Every original run had a fresh RUNNER_TEMP. In particular, an
        # unloadable config must not read the preceding caller's report.
        for entry in runner_temp.iterdir():
            if entry.is_dir():
                shutil.rmtree(entry)
            else:
                entry.unlink()
        # Thirty-six distinct characters give the fallback rule stable entropy.
        # Build only the body at runtime; no credential literal is committed.
        # Reset per case so equal planted trees really are byte-identical.
        alphabet = string.ascii_letters + string.digits
        letters = itertools.cycle("".join(alphabet[(17 * i + 11) % len(alphabet)]
                                        for i in range(36)))
        def choice(alphabet):
            assert alphabet == string.ascii_letters + string.digits
            return next(letters)
        secrets.choice = choice
        out, err, code = io.StringIO(), io.StringIO(), 0
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            try:
                exec(source, {"__name__": "__main__"})
            except SystemExit as exc:
                code = exc.code if exc.code is not None else 0
        results.append({"code": code, "out": out.getvalue() + err.getvalue()})
finally:
    subprocess.run, secrets.choice = real_run, real_choice
json.dump(results, sys.stdout)
`;

function runBatchedProbe(config) {
  if (!batchResults) {
    const repo = fixtureRepo(FIXTURE_FILES, NARROWED);
    const runnerTemp = fs.mkdtempSync(path.join(os.tmpdir(), "canary-batch-"));
    try {
      const res = spawnSync("python3", ["-c", BATCH_PY], {
        input: JSON.stringify({ source: probeSource(), configs: BATCH_CONFIGS }),
        encoding: "utf8",
        env: { ...process.env, GITHUB_WORKSPACE: repo, RUNNER_TEMP: runnerTemp },
      });
      if (res.status !== 0) throw new Error(`batched probe failed:\n${res.stderr}`);
      const results = JSON.parse(res.stdout);
      if (results.length !== BATCH_CONFIGS.length) throw new Error("batched probe lost a case");
      batchResults = new Map(BATCH_CONFIGS.map((entry, i) => [entry, results[i]]));
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
      fs.rmSync(runnerTemp, { recursive: true, force: true });
    }
  }
  if (!batchResults.has(config)) throw new Error("config missing from probe batch");
  return batchResults.get(config);
}

// Asserts a batched config's exit code and that its output contains every
// `has` string and none of the `lacks` [string, message] pairs.
function expectProbe(config, code, why, has = [], lacks = []) {
  const res = runBatchedProbe(config);
  expect(res.code, `${why}:\n${res.out}`).toBe(code);
  for (const s of has) expect(res.out).toContain(s);
  for (const [s, msg] of lacks) expect(res.out, msg).not.toContain(s);
  return res.out;
}
const NOT_WHOLE_FILE = (what) => ["skipped ENTIRELY", `the ${what} is still scanned by other rules`];

// ── structural lints (always run) ─────────────────────────────────────────────

test.describe("secrets-scan allowlist canary: shape", () => {
  test("runs after gitleaks is installed and before the real scan", () => {
    const names = steps().map((s) => s.name);
    const canary = names.indexOf(CANARY_STEP);
    const install = names.indexOf("Install gitleaks");
    const scan = names.indexOf("Scan for secrets");
    expect(canary, `${WORKFLOW} has no "${CANARY_STEP}" step`).toBeGreaterThan(-1);
    expect(install, "no `Install gitleaks` step to order against").toBeGreaterThan(-1);
    expect(scan, "no `Scan for secrets` step to order against").toBeGreaterThan(-1);
    expect(canary, "canary must run after gitleaks is installed").toBeGreaterThan(install);
    expect(canary, "canary must run before the real scan, so a blind spot is").toBeLessThan(scan);
  });

  test("the probe body extracts and is valid python", () => {
    expect(probeSource(), "could not extract the `<<'PYEOF'` heredoc — keep the delimiter").toBeTruthy();
    const res = probeFactResult();
    expect(res.status, `probe body is not valid python:\n${res.stderr}`).toBe(0);
  });

  test("no ${{ }} interpolation in the canary run body", () => {
    // House rule: a rendered `run:` is echoed to a public log. The canary needs
    // only $RUNNER_TEMP / $GITHUB_WORKSPACE, which are plain env vars.
    const step = canaryStep();
    expect(step, `${WORKFLOW} has no "${CANARY_STEP}" step`).toBeTruthy();
    expect(interpolationSpans(step.run), "canary run body interpolates").toEqual([]);
  });

  test("the interpolation check sees a span with a brace inside a literal", () => {
    expect(interpolationSpans("echo \"${{ format('{0}', github.run_id) }}\"")).toEqual([
      "${{ format('{0}', github.run_id) }}",
    ]);
  });

  test("every gitleaks invocation passes --config explicitly", () => {
    // THE #260 METHODOLOGY TRAP: an invocation without --config silently loads
    // the config under test and the control measures nothing. Every argv is
    // checked: the old detector regex-scanned the python and asserted a count
    // of exactly 1, so it broke on a second scan and on a long argv.
    const argvs = probeFacts().gitleaksArgv;
    expect(argvs.length, "found no gitleaks argv in the probe — detector broken").toBeGreaterThan(0);
    for (const argv of argvs) expect(argv, "gitleaks argv omits --config").toContain("--config");
  });

  test("the probe collects PER-RULE allowlists, not just global ones", () => {
    // The shipped check collected only global blocks, so it planted nothing at
    // a per-rule path and reported "0 at allowlisted path(s)" — blind by
    // OMISSION, printing OK over a live blind spot.
    const facts = probeFacts();
    expect(facts.funcs, "probe lost its per-rule allowlist collector").toContain("rule_allowlists");
    expect(facts.called, "rule_allowlists is defined but never called").toContain("rule_allowlists");
  });

  test("the blind-spot comparison is over (file, RuleID) PAIRS, not files", () => {
    // THE load-bearing half, and on a lane with no gitleaks binary the only
    // automated defence. Do not weaken this as "redundant with the behavioural
    // tests" — those skip wherever gitleaks is absent.
    const adds = probeFacts().seenAdd;
    expect(adds.length, "found no `seen.add(...)` inside scan() — detector broken").toBe(1);
    expect(adds[0].type, "scan() records bare files, not (file, RuleID) pairs").toBe("Tuple");
    expect(adds[0].len, "the recorded pair must carry exactly the file and the RuleID").toBe(2);
  });

  test("the bare control config is written outside the scanned tree", () => {
    // A config INSIDE the canary dir would be auto-discovered as that tree's
    // own .gitleaks.toml, re-introducing the trap the control exists to avoid.
    const src = probeSource();
    expect(src, "bare control config is not rooted at runner_temp").toContain(
      'bare = runner_temp / "gitleaks-canary-bare.toml"',
    );
    expect(src, "canary tree and bare config must not share a directory").toContain(
      'canary = runner_temp / "gitleaks-allowlist-canary"',
    );
  });
});

// ── behavioural proof (needs the gitleaks binary) ─────────────────────────────

test.describe("secrets-scan allowlist canary: behaviour", () => {
  test.skip(!HAVE_GITLEAKS, "gitleaks binary not on PATH — pure-fs lanes skip the live proof");
  const BLIND_LAMBDA = "rule 'github-pat' reports nothing at oauth-proxy/test_lambda.py";
  const BLIND_CONTROL = "rule 'github-pat' reports nothing at __gitleaks_canary_control__/control.txt";

  test("FAILS on a config with a blanket `paths` entry", () => {
    const { code, out } = runProbe(fixtureRepo(FIXTURE_FILES, BLANKET));
    expect(code, `canary passed a blanket paths entry:\n${out}`).toBe(1);
    expect(out).toContain("allowlist blind spot: oauth-proxy/test_lambda.py");
    // The message must name the entry to fix, not just the file.
    expect(out).toContain("paths entry");
  });

  test("PASSES on the same fixture with the entry narrowed to `regexes`", () => {
    expectProbe(NARROWED, 0, "canary failed a config with no path exclusions", ["allowlist canary: OK"]);
  });

  test("PASSES for a caller with no .gitleaks.toml at all", () => {
    // Sites may ship no allowlist; the canary must never fail them.
    const { code, out } = runProbe(fixtureRepo(FIXTURE_FILES, null));
    expect(code, `canary failed a caller with no allowlist:\n${out}`).toBe(0);
    expect(out).toContain("no allowlist to canary");
  });

  test("PASSES, with a warning, on an unparseable .gitleaks.toml", () => {
    // The real scan step reports the config error; one broken config must not
    // become two confusing failures.
    expectProbe(MALFORMED, 0, "canary hard-failed on a malformed config", ["::warning::"]);
  });

  test("PASSES on a `paths` entry that matches no tracked file", () => {
    // Both consumer sites inherited the platform's entries but ship none of the
    // matching files: no LIVE blind spot. A latent entry must not red their CI —
    // it activates, and fails, the moment a matching file appears.
    expectProbe(LATENT_GLOBAL, 0, "canary failed on a latent (unmatched) paths entry", ["allowlist canary: OK"]);
  });

  test("a config that swallows the plant is a blind spot at the CONTROL path", () => {
    // Swallowing every ghp_ token blinds the caller's scan everywhere, including
    // the control plant — the sharpest evidence. It does NOT blind the canary:
    // the bare control scan's config is in $RUNNER_TEMP, out of the caller's
    // reach, so the verdict must never be "the canary broke".
    const out = expectProbe(SWALLOW, 1, "a config swallowing every PAT should fail", [
      "allowlist blind spot: __gitleaks_canary_control__/control.txt",
    ]);
    expect(out, "the blind spot must be attributed to the control path").toContain("the control path");
    expect(out, "the canary is healthy here — only the caller's config is blind").not.toContain("canary is BROKEN");
  });

  // ── rule-scoped blind spots ────────────────────────────────────────────────
  // The shipped check passed every failing case below. Measured on 8.30.1: with
  // `github-pat` blinded at a path, the plant is STILL reported there by
  // `generic-api-key`, so only a (file, RuleID) comparison can see the loss.

  test("FAILS on a per-rule `[[rules.allowlists]]` paths entry", () => {
    // Name the entry AND the rule, so the blast radius is judged in seconds.
    const out = expectProbe(PER_RULE_PLURAL, 1, "canary passed a per-rule paths entry", [BLIND_LAMBDA]);
    expect(out, "the failure must name the per-rule entry it came from").toContain("per-rule");
    expect(out, "a rule-scoped blind spot is not a whole-file one").not.toContain("skipped ENTIRELY");
  });

  test("FAILS on the singular `[rules.allowlist]` spelling too", () => {
    // Measured, both spellings silence the rule identically.
    expectProbe(PER_RULE_SINGULAR, 1, "canary passed the singular per-rule spelling", [BLIND_LAMBDA]);
  });

  test("FAILS on an id-only rule stanza covering a whole directory", () => {
    // The minimal real-world shape: three lines attached to an INHERITED rule.
    const out = expectProbe(PER_RULE_DIRECTORY, 1, "canary passed an id-only directory-wide entry", [BLIND_LAMBDA]);
    expect(out, "the entry, not just the rule, must be named").toContain("'oauth-proxy/'");
  });

  test("FAILS, as a WHOLE-FILE blind spot, when every rule that sees the plant is blinded", () => {
    // Measured: with both rules blinded the file produces ZERO findings, so the
    // whole-file wording is true here. Not sufficient coverage on its own — a
    // file-level comparison catches it too; the three tests above discriminate.
    expectProbe(
      PER_RULE_BOTH,
      1,
      "canary passed two entries blinding every rule",
      ["oauth-proxy/test_lambda.py is skipped ENTIRELY"],
      [["Other rules still scan", "no rule reports this file — do not claim others still scan it"]],
    );
  });

  test("PASSES, with a not-measurable note, on an entry for an unrelated rule", () => {
    // The false-positive bound. gitleaks DEDUPES: the bare baseline attributes
    // the plant to exactly one rule, so an entry on another rule cannot be
    // measured here — and says so instead of guessing.
    const out = expectProbe(PER_RULE_UNRELATED, 0, "canary failed an entry on a rule the plant never triggers", [
      "NOT measurable by this check",
    ]);
    expect(out, "the note must name the rule it could not measure").toContain("aws-access-token");
    expect(out, "an unmeasurable entry is not a blind spot").not.toContain("allowlist blind spot");
  });

  test("PASSES on a per-rule entry that matches no tracked file", () => {
    expectProbe(PER_RULE_LATENT, 0, "canary failed on a latent per-rule entry", ["allowlist canary: OK"]);
  });

  test("FAILS on a GLOBAL `[[allowlists]]` that names `targetRules`", () => {
    // Global, squarely inside the scope this check claimed, and it passed
    // anyway. `targetRules` is load-validated, so it is a first-class construct.
    const out = expectProbe(GLOBAL_TARGET_RULES, 1, "canary passed a global targetRules entry", [BLIND_LAMBDA]);
    expect(out, "the failure must name the construct that caused it").toContain("targetRules");
    expect(out, "the file is still scanned by other rules").not.toContain("skipped ENTIRELY");
  });

  test('FAILS on a global `regexTarget = "match"` entry that blinds one rule', () => {
    // Matching the credential SHAPE silences `github-pat` everywhere, including
    // the control path, while `generic-api-key` keeps reporting.
    const out = expectProbe(GLOBAL_MATCH_REGEXES, 1, "canary passed a match-target regexes entry", [BLIND_CONTROL], [
      NOT_WHOLE_FILE("control file"),
    ]);
    // The remedy must not be the thing they already did.
    expect(out, "advice must not tell a regexTarget author to add regexTarget").toContain("literal text");
  });

  test("FALLS BACK to a generic origin when no collected entry explains the blind rule", () => {
    // The `origin = "an entry in .gitleaks.toml"` arm — the ONLY one left after
    // the unreachable `None in scopes` guess was dropped; nothing asserted its
    // text, so poisoning it left the suite green. Attributing this to a `paths`
    // entry would send the reader to delete a line that is not there.
    //
    // Measured on 8.30.1: this per-rule `stopwords` entry, a per-rule `regexes`
    // + `regexTarget = "match"` entry, and `[extend] disabledRules =
    // ["github-pat"]` all land here identically — exit 1 at the control path
    // with `generic-api-key` still reporting it. `stopwords` is an ALLOWLIST
    // construct, i.e. squarely in scope.
    const out = expectProbe(PER_RULE_NO_PATHS, 1, "canary passed a stopwords entry blinding one rule", [BLIND_CONTROL], [
      ["paths entry", "no `paths` entry was collected — the canary must not name one"],
      NOT_WHOLE_FILE("control file"),
    ]);
    expect(out, "the generic fallback origin must survive verbatim").toContain("an entry in .gitleaks.toml");
  });

  test("PASSES, with a warning, on a config gitleaks cannot LOAD", () => {
    // Measured, an unloadable config writes NO report and exits non-zero, which
    // the old code read as a blind spot at the control path.
    expectProbe(
      UNLOADABLE,
      0,
      "canary hard-failed on a config gitleaks cannot load",
      ["::warning::", "could not load"],
      [["allowlist blind spot", "a config-load failure is not an allowlist blind spot"]],
    );
  });
});

// ── the canary's own self-check (stubbed binary, no real gitleaks needed) ─────

test.describe("secrets-scan allowlist canary: self-check", () => {
  test("blames ITSELF, not the caller, when the bare ruleset cannot see the plant", () => {
    // The probe's `CONTROL not in bare_found` branch: a canary whose token shape
    // went stale must never be reported as a caller's blind spot, sending someone
    // to edit an innocent .gitleaks.toml on the day the check stopped proving
    // anything. The caller config is the GOOD one (NARROWED).
    const stub = blindGitleaksDir();
    const { code, out } = runProbe(fixtureRepo(FIXTURE_FILES, NARROWED), {
      PATH: `${stub}${path.delimiter}${process.env.PATH}`,
    });
    expect(code, `a blind bare control scan must fail the canary:\n${out}`).toBe(1);
    expect(out).toContain("allowlist canary is BROKEN, not the config");
    expect(out, "a stale canary must never be reported as the caller's blind spot").not.toContain(
      "allowlist blind spot",
    );
  });
});

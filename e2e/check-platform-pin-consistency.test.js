// @lane: local — pure-Node unit tests for scripts/check-platform-pin-consistency.js (#29)
/*
 * scripts/check-platform-pin-consistency.js is the platform-owned anti-skew
 * guard (issue #29). A consuming repo references the platform version in many
 * places — every reusable-workflow `uses: …/.github/workflows/<n>.yml@<ref>`,
 * every cross-repo composite `uses: …/.github/actions/<n>@<ref>`, the `Gemfile`
 * gem `tag:`, the `Gemfile.lock` git-source `tag:`, and
 * `platform.lock`'s `platform_ref` — and Dependabot/platform-bump land bumps
 * piecemeal, so a consumer drifts (observed live: adamdaniel.ai pinned @v0.1.0
 * loop/deploy callers, gem @v0.1.5, others @v0.1.3/@v0.1.6 at once). This guard
 * derives the CANONICAL version from platform.lock `platform_ref` and fails
 * (exit non-zero) with a per-file diff if any reference disagrees.
 *
 * These tests drive the CLI against synthetic CONSUMER fixtures in a temp dir
 * (hermetic, no browser/build: the self-CI node-unit-lints lane), pointing it
 * at them via --root and at a fixture owner/repo via --owner/--repo so the
 * checker stays site-agnostic. Every fixture lives under one per-worker temp
 * dir, removed after the file's tests. The checker only reads its trees, so a
 * fixture built once is shared read-only; a test that mutates one copies it.
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const YAML = require("yaml");
const { test, expect } = require("./base");

const SCRIPT = path.resolve(__dirname, "../scripts/check-platform-pin-consistency.js");
const STALE_SCANNER = path.resolve(__dirname, "../scripts/stale-platform-refs.js");
const OWNER = "Acme-Org";
const REPO = "cms-platform";
const SLUG = `${OWNER}/${REPO}`;

// A 40-hex placeholder SHA. Composites are TAG-pinned now, so this stands in
// for the WRONG shape — a SHA where a tag belongs.
const SHA = "0123456789abcdef0123456789abcdef01234567";
const OTHER_SHA = "abcdef0123456789abcdef0123456789abcdef01";

// The preview-media probe sentinel (#84) — checkMediaProbeSentinel() asserts
// every consumer carries this, so every fixture that expects exit 0 includes
// it (a missing sentinel is its own test group below). Its CANONICAL bytes
// come straight from e2e/fixtures/tiny-pixel.png rather than a re-embedded
// copy: every "exits 0 when byte-identical" case then proves that the SCRIPT's
// embedded PROBE_MEDIA_PNG_BASE64/PROBE_MEDIA_SHA1 still accept the canonical
// PNG, so a sentinel-byte update that misses the script constant turns them
// RED here instead of on a consumer's next platform_ref bump (#84). The script
// keeps its constant embedded (sparse-checkout); this self-test always runs in
// the full platform tree, so it can read the fixture directly.
const SENTINEL_REL = "assets/images/uploads/e2e-preview-media-probe.png";
const SENTINEL_PNG = fs.readFileSync(path.join(__dirname, "fixtures", "tiny-pixel.png"));

// The per-worker temp root, created on first use and removed after this
// file's tests in that worker (with every fixture cached under it).
let tmpRoot;
const cached = new Map();
test.afterAll(() => {
  if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
  tmpRoot = undefined;
  cached.clear();
});
function mkTemp(prefix) {
  tmpRoot ??= fs.mkdtempSync(path.join(os.tmpdir(), "cms29-pin-tests-"));
  return fs.mkdtempSync(path.join(tmpRoot, prefix));
}
// `build()`'s result, built once per worker and then shared read-only.
function once(key, build) {
  if (!cached.has(key)) cached.set(key, build());
  return cached.get(key);
}

// Write a file, creating parent dirs.
function write(root, rel, content) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
}
function writeAll(root, files) {
  for (const [rel, content] of Object.entries(files)) write(root, rel, content);
  return root;
}

// A consumer: platform.lock at `ref` (none when null), `files`, and the
// canonical sentinel unless `sentinel` is false.
function consumer(ref, files = {}, { sentinel = true } = {}) {
  const root = mkTemp("consumer-");
  if (ref !== null) write(root, "platform.lock", platformLock(ref));
  if (sentinel) write(root, SENTINEL_REL, SENTINEL_PNG);
  return writeAll(root, files);
}
// A canonical workflow dir holding `files` (basename -> content).
const canonical = (files) => writeAll(mkTemp("canon-"), files);

function run(root, ...extra) {
  return spawnSync(process.execPath, [SCRIPT, "--root", root, "--owner", OWNER, "--repo", REPO, ...extra], {
    encoding: "utf8",
  });
}
const out = (res) => `${res.stdout}${res.stderr}`;
const detail = (res) => `stdout:\n${res.stdout}\nstderr:\n${res.stderr}`;
// Exit 0, and none of `absent` anywhere in the output.
function expectPass(res, ...absent) {
  expect(res.status, detail(res)).toBe(0);
  for (const p of absent) expect(out(res)).not.toMatch(p);
}
// A non-zero exit whose output matches every one of `patterns`.
function expectFail(res, ...patterns) {
  expect(res.status, detail(res)).not.toBe(0);
  for (const p of patterns) expect(out(res)).toMatch(p);
}

function platformLock(ref) {
  return ["# cms-platform lock", `platform_repo: ${SLUG}`, `platform_ref: ${ref}`, ""].join("\n");
}

const wf = (basename) => `.github/workflows/${basename}`;
const stem = (basename) => basename.replace(/\.ya?ml$/, "");

// A reusable-workflow caller pinned to `ref`.
function reusableCaller(name, ref) {
  return [
    `name: ${name}`,
    "on: { pull_request: {} }",
    "jobs:",
    "  call:",
    `    uses: ${SLUG}/.github/workflows/${name}.yml@${ref}`,
    `    with: { platform_ref: ${ref} }`,
    "",
  ].join("\n");
}
// basename -> reusableCaller for each of `names` at `ref`, keyed by `key`.
const callers = (names, ref, key = (n) => n) =>
  Object.fromEntries(names.map((n) => [key(n), reusableCaller(stem(n), ref)]));
const consumerCallers = (names, ref) => callers(names, ref, wf);

// A workflow running steps `uses` (and nothing else).
function stepsWorkflow(name, uses) {
  return [
    `name: ${name}`,
    "on: { pull_request: {} }",
    "jobs:",
    "  j:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    ...uses.map((u) => `      - uses: ${u}`),
    "",
  ].join("\n");
}

// A workflow pinning a cross-repo composite action. Like a reusable, it is
// TAG-pinned and the `@ref` IS its version. It used to be SHA-pinned with the
// version in a trailing `# vX.Y.Z` comment; that comment was retired fleet-wide
// on 2026-08-20 (it drifted silently, and Dependabot rewrote it inconsistently),
// so the tag is now the gate and there is no comment to parse.
const compositeCaller = (name, ref) => stepsWorkflow(name, [`${SLUG}/.github/actions/post-failure-comment@${ref}`]);

function gemfile(tag) {
  return [
    'source "https://rubygems.org"',
    "group :jekyll_plugins do",
    `  gem "cms-platform-theme", git: "https://github.com/${SLUG}", glob: "theme/*.gemspec", tag: "${tag}"`,
    "end",
    "",
  ].join("\n");
}

function gemfileLock(tag) {
  return [
    "GIT",
    `  remote: https://github.com/${SLUG}`,
    "  revision: a442f54daa3a2896051dca02371364dc1e71a2b7",
    `  tag: ${tag}`,
    "  glob: theme/*.gemspec",
    "  specs:",
    "    cms-platform-theme (0.1.4)",
    "",
    "PLATFORMS",
    "  ruby",
    "",
  ].join("\n");
}

test.describe("check-platform-pin-consistency.js — exact candidate SHAs (#526)", () => {
  const declaration = (options = `git: "https://github.com/${SLUG}", ref: "${SHA}"`) =>
    `gem "cms-platform-theme", ${options}\n`;
  const lock = (ref = SHA, revision = SHA) => [
    "GIT", `  remote: https://github.com/${SLUG}`, `  revision: ${revision}`,
    `  ref: ${ref}`, "  specs:", "    cms-platform-theme (0.1.4)", "", "PLATFORMS", "  ruby", "",
  ].join("\n");
  const candidate = (gem = declaration(), locked = lock(), canonicalRef = SHA) =>
    run(consumer(canonicalRef, {
      [wf("deploy.yml")]: reusableCaller("deploy", canonicalRef),
      Gemfile: gem,
      "Gemfile.lock": locked,
    }));

  // The entire dictated caller set, including its secrets and inputs, so a
  // candidate is not accepted through the degraded single-caller scan: the
  // canonical set is examples/site re-owned to SLUG, and the consumer is the
  // same set pinned to SHA. Built once; a mutating test copies the consumer.
  const candidateSet = () => once("candidate-set", () => {
    const sourceDir = path.join(__dirname, "..", "examples", "site", ".github", "workflows");
    const sourceSlug = "Adam-S-Daniel/cms-platform";
    function rewriteCall(call, candidateRef) {
      if (typeof call.uses === "string" && call.uses.startsWith(`${sourceSlug}/`)) {
        const at = call.uses.lastIndexOf("@");
        call.uses = `${SLUG}${call.uses.slice(sourceSlug.length, at)}@${candidateRef || call.uses.slice(at + 1)}`;
      }
      if (candidateRef && call.with && Object.hasOwn(call.with, "platform_ref")) {
        call.with.platform_ref = candidateRef;
      }
    }
    const canonicalFiles = {};
    const consumerFiles = { Gemfile: declaration(), "Gemfile.lock": lock() };
    for (const name of fs.readdirSync(sourceDir).filter((n) => /\.ya?ml$/.test(n)).sort()) {
      const canonicalDoc = YAML.parse(fs.readFileSync(path.join(sourceDir, name), "utf8"));
      const consumerDoc = structuredClone(canonicalDoc);
      for (const [doc, ref] of [[canonicalDoc, null], [consumerDoc, SHA]]) {
        for (const job of Object.values(doc.jobs || {})) {
          rewriteCall(job, ref);
          for (const step of job.steps || []) rewriteCall(step, ref);
        }
      }
      canonicalFiles[name] = YAML.stringify(canonicalDoc);
      consumerFiles[wf(name)] = YAML.stringify(consumerDoc);
    }
    return { canonicalDir: canonical(canonicalFiles), root: consumer(SHA, consumerFiles) };
  });
  const runCandidateSet = (root) =>
    run(root, "--canonical-workflows", candidateSet().canonicalDir, "--require-canonical");

  test("accepts a full canonical candidate set with verified workflow parity", () => {
    const result = runCandidateSet(candidateSet().root);
    expect(result.status, out(result)).toBe(0);
    expect(result.stdout).toContain("Pins are consistent.");
    expect(out(result)).not.toMatch(/NOT VERIFIED|parity skipped|workflow-content: DRIFT/);
  });

  for (const [name, mutate, diagnostic] of [
    ["wrong target path", (job) => { job.uses = `${SLUG}/.github/workflows/other.yml@${SHA}`; }, "workflow-content: DRIFT"],
    ["wrong repository", (job) => { job.uses = `Acme-Org/other/.github/workflows/deploy-production.yml@${SHA}`; }, "workflow-content: DRIFT"],
    ["missing required secret", (job) => { delete job.secrets.AWS_ROLE_ARN; }, "workflow-content: DRIFT"],
    ["wrong candidate ref", (job) => { job.uses = `${SLUG}/.github/workflows/deploy-production.yml@${OTHER_SHA}`; }, OTHER_SHA],
  ]) {
    test(`rejects a full canonical candidate set with ${name}`, () => {
      const root = mkTemp("candidate-copy-");
      fs.cpSync(candidateSet().root, root, { recursive: true });
      const file = path.join(root, wf("deploy-production.yml"));
      const doc = YAML.parse(fs.readFileSync(file, "utf8"));
      mutate(doc.jobs.deploy);
      fs.writeFileSync(file, YAML.stringify(doc));
      const result = runCandidateSet(root);
      expect(result.status, out(result)).toBe(1);
      expect(result.stderr).toContain(diagnostic);
    });
  }

  for (const [name, gem] of [
    ["literal ref", declaration()],
    ["multiline literal ref", `gem "cms-platform-theme",\n  git: "https://github.com/${SLUG}",\n  ref: "${SHA}"\n`],
    ["parenthesized call", `gem("cms-platform-theme", git: "https://github.com/${SLUG}.git", ref: "${SHA}")\n`],
    ["explicit options hash", `gem "cms-platform-theme", {git: "https://github.com/${SLUG}", ref: "${SHA}"}\n`],
  ]) {
    test(`accepts an exact candidate SHA with ${name}`, () => {
      const result = candidate(gem);
      expect(result.status, result.stderr).toBe(0);
    });
  }

  for (const [name, gem] of [
    ["wrong ref", declaration(`git: "https://github.com/${SLUG}", ref: "${OTHER_SHA}"`)],
    ["computed ref", `candidate = "${SHA}"\n${declaration(`git: "https://github.com/${SLUG}", ref: candidate`)}`],
    ["interpolated ref", declaration(`git: "https://github.com/${SLUG}", ref: "#{'${SHA}'}"`)],
    ["comment-only declaration", `# ${declaration()}`],
    ["duplicate declarations", declaration() + declaration()],
    ["duplicate ref options", declaration(`git: "https://github.com/${SLUG}", ref: "${OTHER_SHA}", ref: "${SHA}"`)],
    ["missing ref", declaration(`git: "https://github.com/${SLUG}"`)],
    ["tag pin", declaration(`git: "https://github.com/${SLUG}", tag: "${SHA}"`)],
    ["branch alongside ref", declaration(`git: "https://github.com/${SLUG}", ref: "${SHA}", branch: "main"`)],
    ["untrusted remote", declaration(`git: "https://example.com/${SLUG}", ref: "${SHA}"`)],
    ["computed options", `options = {git: "https://github.com/${SLUG}", ref: "${SHA}"}\ngem "cms-platform-theme", **options\n`],
    ["computed positional constraint", `constraint = ">= 0"\ngem "cms-platform-theme", constraint, git: "https://github.com/${SLUG}", ref: "${SHA}"\n`],
    ["invalid Ruby syntax", `${declaration()}end\n`],
  ]) {
    test(`rejects candidate Gemfile with ${name}`, () => {
      const result = candidate(gem);
      expect(result.status, result.stdout).toBe(1);
      expect(result.stderr).toContain("Gemfile");
    });
  }

  for (const [name, locked] of [
    ["wrong ref", lock(OTHER_SHA)],
    ["wrong resolved revision", lock(SHA, OTHER_SHA)],
    ["missing ref", lock().replace(`  ref: ${SHA}\n`, "")],
    ["missing revision", lock().replace(`  revision: ${SHA}\n`, "")],
    ["duplicate revision", lock().replace("  specs:", `  revision: ${SHA}\n  specs:`)],
    ["duplicate source", lock() + lock()],
    ["tag alongside ref", lock().replace("  specs:", `  tag: ${SHA}\n  specs:`)],
    ["missing platform source", lock().replace(SLUG, "Acme-Org/other")],
    ["untrusted remote", lock().replace("https://github.com/", "https://example.com/")],
  ]) {
    test(`rejects candidate lockfile with ${name}`, () => {
      const result = candidate(declaration(), locked);
      expect(result.status, result.stdout).toBe(1);
      expect(result.stderr).toContain("Gemfile.lock");
    });
  }

  test("keeps stable releases tag-pinned rather than accepting a ref pin", () => {
    const result = candidate(declaration(), lock(), "v0.1.7");
    expect(result.status, result.stdout).toBe(1);
    expect(result.stderr).toContain("no tag:");
  });

  test("fails closed when Ruby cannot parse the candidate Gemfile", () => {
    const { parseCandidateGemfile } = require(SCRIPT);
    const rubyBin = mkTemp("ruby-bin-");
    write(rubyBin, "ruby", "#!/bin/sh\nexit 97\n");
    fs.chmodSync(path.join(rubyBin, "ruby"), 0o755);
    const previous = process.env.PATH;
    // Keep the run's claude sentinel ahead of the fixture executable.
    const [sentinel, ...remaining] = previous.split(path.delimiter);
    process.env.PATH = [sentinel, rubyBin, ...remaining].join(path.delimiter);
    try {
      expect(() => parseCandidateGemfile(declaration(), SLUG)).toThrow("requires Ruby with Ripper");
    } finally {
      process.env.PATH = previous;
    }
  });

  test("requires Ruby setup in both jobs running the candidate parser", () => {
    for (const [file, job] of [
      ["platform-pin-consistency.yml", "pin-consistency"], ["self-ci.yml", "node-unit-lints"],
    ]) {
      const workflow = YAML.parse(fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", file), "utf8"));
      const steps = workflow.jobs[job].steps;
      const ruby = steps.find((step) => step.uses?.startsWith("ruby/setup-ruby@"));
      expect(ruby, `${file}/${job}`).toBeTruthy();
      expect(ruby.with["ruby-version"]).toBe("3.2");
      expect(steps.indexOf(ruby)).toBeLessThan(steps.findIndex((step) =>
        typeof step.run === "string" && (step.run.includes("check-platform-pin-consistency.js") || step.run.includes("playwright test"))));
    }
  });
});

test.describe("check-platform-pin-consistency.js — CONSISTENT fixture (#29)", () => {
  const V = "v0.1.7";

  test("exits 0 with an OK summary when every reference == platform_ref", () => {
    const res = run(consumer(V, {
      ...consumerCallers(["deploy.yml", "e2e-tests.yml"], V),
      [wf("code-quality.yml")]: compositeCaller("code-quality", V),
      Gemfile: gemfile(V),
      "Gemfile.lock": gemfileLock(V),
    }));
    expectPass(res);
    expect(out(res)).toMatch(new RegExp(`\\b${V.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`));
    // Concise OK summary, not a violation dump.
    expect(out(res)).toMatch(/consistent|all agree|OK/i);
  });

  test("tolerates a consumer with no Gemfile (gem-less consumer) — still 0", () => {
    expectPass(run(consumer(V, consumerCallers(["deploy.yml"], V))));
  });

  test("ignores non-cms-platform `uses:` refs (e.g. actions/checkout@v4)", () => {
    expectPass(run(consumer(V, {
      [wf("x.yml")]: stepsWorkflow("x", [
        "actions/checkout@v4",
        "actions/setup-node@v9.9.9  # some other repo",
        `${SLUG}/.github/actions/post-failure-comment@${V}`,
      ]),
    })));
  });
});

test.describe("check-platform-pin-consistency.js — SKEWED fixture (#29)", () => {
  test("exits non-zero AND names each offending file + found/expected value", () => {
    const res = run(consumer("v0.1.7", {
      // (a) a reusable caller pinned to an OLDER ref
      [wf("deploy.yml")]: reusableCaller("deploy", "v0.1.0"),
      // a second reusable caller that DOES agree (must not be reported)
      [wf("e2e-tests.yml")]: reusableCaller("e2e-tests", "v0.1.7"),
      // (b) a composite action pinned to a MISMATCHED tag
      [wf("code-quality.yml")]: compositeCaller("code-quality", "v0.1.3"),
      // (c) the gem @newer than platform_ref
      Gemfile: gemfile("v0.1.8"),
      "Gemfile.lock": gemfileLock("v0.1.8"),
    }, { sentinel: false }));
    expectFail(
      res,
      /v0\.1\.7/, // the canonical version, as the expectation
      // each offending FILE…
      /\.github\/workflows\/deploy\.yml/,
      /\.github\/workflows\/code-quality\.yml/,
      /Gemfile\.lock/,
      /Gemfile(?!\.lock)/, // the bare Gemfile too
      // …and each offending VALUE
      /v0\.1\.0/, // the skewed reusable ref
      /v0\.1\.3/, // the skewed composite tag
      /v0\.1\.8/, // the skewed gem tag
    );
    // The CONSISTENT caller is NOT reported as a violation.
    expect(out(res)).not.toMatch(/e2e-tests\.yml/);
  });

  // The retired-comment policy, asserted directly (2026-08-20). Before it, a
  // SHA-pinned composite carrying a CURRENT `# vX.Y.Z` comment was house style
  // and passed. Now the tag IS the gate, so the SHA is the violation and a
  // still-current comment does not rescue it — otherwise the fleet change would
  // silently half-apply.
  test("fails a composite pinned by SHA, even with a CURRENT version comment", () => {
    const res = run(consumer("v0.1.7", {
      [wf("code-quality.yml")]: stepsWorkflow("code-quality", [
        `${SLUG}/.github/actions/post-failure-comment@${SHA}  # v0.1.7 (2026-05-29)`,
      ]),
    }));
    expectFail(res, /code-quality\.yml/, new RegExp(SHA));
  });

  test("fails clearly when platform.lock is missing", () => {
    const res = run(consumer(null, { [wf("deploy.yml")]: reusableCaller("deploy", "v0.1.0") }, { sentinel: false }));
    expectFail(res, /platform\.lock/);
  });

  test("fails clearly when platform.lock has no platform_ref", () => {
    expectFail(run(consumer(null, { "platform.lock": `platform_repo: ${SLUG}\n` }, { sentinel: false })), /platform_ref/);
  });
});

// ── The `platform_ref` INPUT (#220). The reusable's platform checkout does
// `ref: ${{ inputs.platform_ref }}`, so THIS value — not the `uses:@` pin —
// decides which platform tree the job actually runs. It's canonical by
// definition, NOT a site-specific `with:` value, which is why the
// workflow-CONTENT parity check (it masks `with:` VALUES) can't see it. Live:
// jodidaniel.com's cms-scheduled-publish-loop shipped `uses:@v0.1.72` with
// `platform_ref: v0.1.59` for 14 releases — the checkout predated the v0.1.70
// install-playwright-browsers composite, so the step failed "Can't find
// 'action.yml'" while every other pin check reported consistent.
test.describe("check-platform-pin-consistency.js — stale platform_ref INPUT (#220)", () => {
  const CANON = "v0.1.73";
  // A consumer whose one caller's `uses:@` pin and `platform_ref` input can disagree.
  const splitCaller = (name, platformRefValue) => consumer(CANON, {
    [wf(`${name}.yml`)]: [
      `name: ${name}`,
      "on: { workflow_dispatch: {} }",
      "jobs:",
      "  call:",
      `    uses: ${SLUG}/.github/workflows/${name}.yml@${CANON}`,
      "    with:",
      "      # Pin to the SAME ref as the `uses:` pin above so the harness matches.",
      `      platform_ref: ${platformRefValue}`,
      "",
    ].join("\n"),
  });

  test("FAILS when uses:@ is current but the platform_ref input is stale", () => {
    expectFail(
      run(splitCaller("cms-scheduled-publish-loop", "v0.1.59")),
      /cms-scheduled-publish-loop\.yml/,
      /platform_ref/,
      /v0\.1\.59/, // the stale INPUT value is named
      /v0\.1\.73/, // …against the canonical expectation
    );
  });

  test("exits 0 when the platform_ref input agrees with platform.lock", () => {
    expectPass(run(splitCaller("cms-scheduled-publish-loop", CANON)));
  });

  test("ignores a `${{ … }}` expression value (a forwarded parameter, not a pin)", () => {
    expectPass(run(splitCaller("forwarder", "${{ inputs.platform_ref }}")));
  });

  test("ignores an input DECLARATION (`platform_ref: { type: string, default: main }`)", () => {
    // The shape every platform reusable uses to DECLARE the input — a map value,
    // not a pin. `default: main` must not be read as a stale version.
    expectPass(run(consumer(CANON, {
      [wf("declares-it.yml")]: [
        "name: declares-it",
        "on:",
        "  workflow_call:",
        "    inputs:",
        "      platform_ref: { type: string, default: main }",
        "jobs:",
        "  j:",
        "    runs-on: ubuntu-latest",
        "    steps:",
        "      - uses: actions/checkout@v4",
        "",
      ].join("\n"),
    })));
  });
});

// ── Preview-media probe sentinel (#84): a consumer must carry
// assets/images/uploads/e2e-preview-media-probe.png byte-identical to the
// canonical 1x1 PNG (git-blob sha1 62a5f8f47fec02344e5bf9061888262f677cf5d6).
// preview-media.yml's salient-change gate fetches this exact path on the
// deployed preview (e2e/preview-media-resolves.spec.js PROBE_PATH); a
// missing/wrong sentinel must fail HERE at PR time, not intermittently on a
// later media-salient change.
test.describe("check-platform-pin-consistency.js — preview-media sentinel (#84)", () => {
  test("FAILS with MISSING when the sentinel is absent", () => {
    expectFail(
      run(consumer("v0.1.7", {}, { sentinel: false })),
      /preview-media sentinel: MISSING/,
      /assets\/images\/uploads\/e2e-preview-media-probe\.png/,
    );
  });

  test("FAILS with WRONG-BYTES when the sentinel doesn't match the canonical bytes", () => {
    const res = run(consumer("v0.1.7", { [SENTINEL_REL]: "not the right bytes" }, { sentinel: false }));
    expectFail(res, /preview-media sentinel: WRONG-BYTES/);
  });

  test("exits 0 when the sentinel is byte-identical to the canonical PNG", () => {
    expectPass(run(consumer("v0.1.7")));
  });
});

// ── Workflow-set parity: consumer's .github/workflows SET must EQUAL the
// platform's canonical examples/site set (the platform-dictated set) at the
// pinned ref — no MISSING, no EXTRA. The canonical set is supplied via
// --canonical-workflows (the reusable points it at the .cms-platform checkout).
// Canonical content is the SAME reusableCaller shape the consumer uses, so the
// companion CONTENT-parity check passes for shared files and these assertions
// stay isolated to the set comparison.
test.describe("check-platform-pin-consistency.js — workflow-set parity", () => {
  const V = "v0.1.20";
  const runSets = (consumerNames, canonicalNames) => run(
    consumer(V, consumerCallers(consumerNames, V)),
    "--canonical-workflows", canonical(callers(canonicalNames, V)),
  );

  test("exits 0 when the consumer set EQUALS the canonical set", () => {
    const names = ["deploy-production.yml", "e2e-tests.yml", "secrets-scan.yml"];
    expectPass(runSets(names, names), /workflow-set/);
  });

  test("FAILS with MISSING when a platform-dictated workflow is absent", () => {
    const res = runSets(
      ["deploy-production.yml", "e2e-tests.yml"],
      ["deploy-production.yml", "e2e-tests.yml", "regression-review-reaper.yml"],
    );
    expectFail(res, /workflow-set: MISSING/, /regression-review-reaper\.yml/);
  });

  test("FAILS with EXTRA when the consumer carries a non-dictated workflow", () => {
    const res = runSets(
      ["deploy-production.yml", "e2e-tests.yml", "regenerate-manual.yml"],
      ["deploy-production.yml", "e2e-tests.yml"],
    );
    expectFail(res, /workflow-set: EXTRA/, /regenerate-manual\.yml/);
  });

  test("skips parity (still exits 0) when no canonical set is available", () => {
    // no --canonical-workflows, no .cms-platform
    const res = run(consumer(V, consumerCallers(["deploy-production.yml"], V)));
    expect(res.status).toBe(0);
    expect(out(res)).toMatch(/workflow-set parity skipped/);
  });
});

// ── Workflow-CONTENT (call-interface) parity: a consumer's thin caller must
// match the canonical template's uses target + with KEYS + secrets map +
// permissions — modulo version refs, site-specific with VALUES, and site-tuned
// on: triggers. Catches the sweep `startup_failure` class (dropped required
// secret) WITHOUT false-positiving on legit site differences.
test.describe("check-platform-pin-consistency.js — workflow-content (call-interface) parity", () => {
  const V = "v0.1.24";
  // A sweep-style caller; each option drifts exactly one facet.
  function sweepCaller({
    secrets = true,
    withKeys = ["dry_run", "threshold_hours"],
    apex = "example.com",
    cron = "0 4 * * *",
    paths = ["admin/**"],
  } = {}) {
    return [
      "name: Sweep",
      "on:",
      "  schedule:",
      `    - cron: '${cron}'`,
      "  push:",
      "    paths:",
      ...paths.map((p) => `      - ${p}`),
      "permissions:",
      "  contents: write",
      "  pull-requests: write",
      "jobs:",
      "  sweep:",
      `    uses: ${SLUG}/.github/workflows/sweep-stale-cms-prs.yml@${V}`,
      ...(secrets ? ["    secrets:", "      CMS_E2E_PAT: ${{ secrets.CMS_E2E_PAT }}"] : []),
      "    with:",
      ...(withKeys.includes("dry_run") ? ["      dry_run: false"] : []),
      ...(withKeys.includes("threshold_hours") ? ["      threshold_hours: 6"] : []),
      ...(withKeys.includes("apex") ? [`      apex: ${apex}`] : []),
      `      platform_ref: ${V}`,
      "",
    ].join("\n");
  }
  const runSweep = (canonicalOptions, consumerOptions) => run(
    consumer(V, { [wf("sweep-stale-cms-prs.yml")]: sweepCaller(consumerOptions) }),
    "--canonical-workflows", canonical({ "sweep-stale-cms-prs.yml": sweepCaller(canonicalOptions) }),
  );

  test("exits 0 when the call interface matches (despite site-tuned on: + with VALUES)", () => {
    // Same uses/with-keys/secrets, but a DIFFERENT schedule, push paths, and apex value.
    const res = runSweep(
      { apex: "example.com", cron: "0 4 * * *", paths: ["admin/**"] },
      { apex: "jodidaniel.com", cron: "0 7 * * *", paths: ["_layouts/**"] },
    );
    expectPass(res, /workflow-content/);
  });

  test("FAILS when the caller drops the required secrets: map (the sweep startup_failure)", () => {
    const res = runSweep({ secrets: true }, { secrets: false });
    expectFail(res, /workflow-content: DRIFT/, /sweep-stale-cms-prs\.yml/, /secrets: map/);
  });

  test("FAILS when a required with: key is missing", () => {
    // dropped threshold_hours
    expectFail(runSweep({ withKeys: ["dry_run", "threshold_hours"] }, { withKeys: ["dry_run"] }), /with: keys/);
  });
});

test.describe("workflow-content parity — a PRERELEASE pin is the same version shape", () => {
  // A consumer PR validating a platform fix pins a PRERELEASE (`v0.1.89-rc.1`)
  // while the canonical examples/site template — checked out at that same ref —
  // still pins the last full release. Version normalization has to swallow the
  // whole version INCLUDING its suffix, or the two shapes differ only by the
  // suffix and parity reports the RC pin as content DRIFT. That failure made an
  // RC unusable for the one job it exists to do.
  const { structuralShape } = require(SCRIPT);
  const PLATFORM = "Adam-S-Daniel/cms-platform";
  const caller = (ref, slug = PLATFORM) =>
    [
      "permissions:",
      "  contents: read",
      "jobs:",
      "  x:",
      `    uses: ${slug}/.github/workflows/e2e-tests.yml@${ref}`,
      "    with:",
      `      platform_ref: ${ref}`,
      "",
    ].join("\n");
  const shape = (ref, slug) => structuralShape(caller(ref, slug));

  test("a prerelease pin normalizes to the same shape as a release pin", () => {
    expect(shape("v0.1.89-rc.1")).toEqual(shape("v0.1.88"));
  });

  test("suffix shapes other than -rc.N normalize too", () => {
    for (const ref of ["v0.1.89-rc1", "v0.1.89-beta.2", "v0.2.0-alpha"]) {
      expect(shape(ref), `${ref} should normalize like a release pin`).toEqual(shape("v0.1.88"));
    }
  });

  test("a full candidate SHA normalizes to the same shape as a release pin", () => {
    for (const slug of [PLATFORM, "ADAM-S-DANIEL/CMS-PLATFORM"]) {
      expect(shape(SHA, slug)).toEqual(shape("v0.1.88", slug));
    }
  });

  test("external repository refs retain their exact shape", () => {
    expect(shape(SHA, "Acme-Org/other")).not.toEqual(shape("v0.1.88", "Acme-Org/other"));
    expect(shape("v0.1.89-rc.1", "Acme-Org/other")).not.toEqual(shape("v0.1.88", "Acme-Org/other"));
  });

  test("hash-looking permissions and secrets retain their exact values", () => {
    const baseline = YAML.parse(caller("v0.1.88"));
    expect(SHA).toHaveLength(40);
    expect(OTHER_SHA).toHaveLength(40);
    baseline.permissions.contents = SHA;
    baseline.jobs.x.permissions = { contents: SHA };
    baseline.jobs.x.secrets = { FIXTURE_VALUE: SHA };
    for (const mutate of [
      (doc) => { doc.permissions.contents = OTHER_SHA; },
      (doc) => { doc.jobs.x.permissions.contents = OTHER_SHA; },
      (doc) => { doc.jobs.x.secrets.FIXTURE_VALUE = OTHER_SHA; },
    ]) {
      const drifted = structuredClone(baseline);
      mutate(drifted);
      expect(structuralShape(YAML.stringify(drifted))).not.toEqual(structuralShape(YAML.stringify(baseline)));
    }
  });

  test("normalization is version-only — a real call-interface drift still differs", () => {
    const drifted = caller("v0.1.89-rc.1").replace("contents: read", "contents: write");
    expect(structuralShape(drifted)).not.toEqual(shape("v0.1.88"));
  });
});

// ── The guard must not SILENTLY DEGRADE. Run without a resolvable canonical set
// the checker drops from 96 checks to 61 — losing exactly the workflow-SET and
// workflow-CONTENT parity checks that police a consumer's `secrets:` map — and it
// used to still print "Pins are consistent." A report that cannot distinguish
// "verified" from "did not look" is the same defect class fixed in the re-arm
// sweep's 0/0/0 summary, the scheduled-run health audit, and
// `audit-repo-settings.js`'s unqualified OK line (whose
// `unverifiableKeys`/`repoOkLine`/`cleanScanSummary` vocabulary `okSummary`
// mirrors). Locked in BOTH directions, because the quiet half is the one a
// refactor regresses: with parity VERIFIED the wording must stay byte-identical.
test.describe("check-platform-pin-consistency.js — degraded-scan wording + --require-canonical", () => {
  const { okSummary } = require(SCRIPT);
  const V = "v0.1.76";
  const NAMES = ["deploy-production.yml", "e2e-tests.yml"];
  // A consumer carrying EXACTLY the canonical set with identical call
  // interfaces, so both parity checks RUN and PASS (the verified branch).
  // Both trees are read-only, so they are built once and shared.
  const shared = () => once("degraded", () => ({
    root: consumer(V, consumerCallers(NAMES, V)),
    canon: canonical(callers(NAMES, V)),
  }));
  // `--root <tmpdir>` makes the reported root deterministic (`rel(ROOT)` is "" →
  // "."), so the summary line can be compared verbatim.
  function summaryLine(text) {
    const line = text.split("\n").find((l) => l.startsWith("platform-pin-consistency: OK —"));
    expect(line, `no OK summary in:\n${text}`).toBeTruthy();
    return line;
  }
  const summary = (checked, parityVerified) =>
    okSummary({ checked, root: ".", platformRef: V, lockRel: "platform.lock", parityVerified });
  const checkedIn = (line) => Number(line.match(/all (\d+) platform-consistency/)[1]);

  test("canonical PRESENT → summary is BYTE-IDENTICAL to today's wording", () => {
    // (a) the pure helper's verified wording, asserted on the literal — this is
    // what stops a later refactor quietly rephrasing the clean-scan sentence.
    expect(summary(96, true)).toBe(
      "platform-pin-consistency: OK — all 96 platform-consistency check(s) in . " +
        `pass for platform_ref ${V} (canonical, from platform.lock). Pins are consistent.`,
    );

    // (b) the CLI emits exactly what the helper produces for its own check count.
    const res = run(shared().root, "--canonical-workflows", shared().canon);
    expectPass(res);
    const line = summaryLine(res.stdout);
    expect(line).toBe(summary(checkedIn(line), true));
    expect(line).toContain("Pins are consistent.");
    expect(res.stdout).not.toMatch(/workflow-set parity skipped/);
  });

  test("canonical MISSING → summary is QUALIFIED, never claims consistency, exit still 0", () => {
    // no --canonical-workflows, no .cms-platform. Exit code UNCHANGED so no
    // existing caller breaks — only the wording moves.
    const res = run(shared().root);
    expectPass(res);
    const line = summaryLine(res.stdout);
    expect(line).not.toContain("Pins are consistent");
    expect(line).toMatch(/NOT VERIFIED/);
    expect(line).toMatch(/[Ww]orkflow-SET and workflow-CONTENT parity/);
    // It must name what to pass to actually verify them.
    expect(line).toMatch(/--canonical-workflows/);
    expect(line).toMatch(/--require-canonical/);
    // …and the pure helper agrees with the CLI on the degraded branch too.
    expect(line).toBe(summary(checkedIn(line), false));
  });

  test("canonical MISSING + --require-canonical → exit NON-ZERO, naming the flag + reason", () => {
    const res = run(shared().root, "--require-canonical");
    expectFail(
      res,
      /::error/, // annotation, emitted regardless of CI
      /--require-canonical/, // the flag that made it fatal
      /NOT VERIFIED/, // the reason
      /--canonical-workflows/, // how to fix it
    );
    // A hard failure must never also print the OK line.
    expect(out(res)).not.toContain("Pins are consistent");
  });

  test("--require-canonical is SATISFIED (exit 0) once the canonical set resolves", () => {
    const res = run(shared().root, "--require-canonical", "--canonical-workflows", shared().canon);
    expectPass(res);
    expect(summaryLine(res.stdout)).toContain("Pins are consistent.");
  });
});

// ── The reusable ALWAYS checks examples/site out into `.cms-platform/`, so a
// parity SKIP there can only mean that checkout broke — it must therefore demand
// --require-canonical rather than accept the 61-check degraded scan. Parsed with
// the real YAML parser (workflow-yaml-utils), never a regex over the file.
test.describe("platform-pin-consistency.yml reusable — demands --require-canonical", () => {
  const { readWorkflow, parseYaml, jobs, runScripts, allStrings } = require("./workflow-yaml-utils");
  const text = readWorkflow("platform-pin-consistency.yml");

  test("the checker invocation passes --require-canonical", () => {
    const invocations = runScripts(text)
      .map((b) => b.script)
      .filter((s) => s.includes("check-platform-pin-consistency.js"));
    expect(invocations.length, "no checker invocation found in the reusable").toBe(1);
    expect(invocations[0]).toMatch(/--require-canonical\b/);
  });

  test("it still checks the canonical workflow SET out (what the flag demands)", () => {
    expect(Object.keys(jobs(text)).length).toBeGreaterThan(0);
    expect(
      allStrings(parseYaml(text)).some((s) => s.includes("examples/site/.github/workflows")),
      "the reusable must sparse-checkout examples/site/.github/workflows, or " +
        "--require-canonical would fail every run",
    ).toBe(true);
  });
});

// ── scripts/verify-consumer-pins.sh — ONE command whose EXIT CODE is the
// definition of done for a consumer pin bump. It exists because the v0.1.76 bump
// was delegated with the gate named in the spec and neither subagent ran it (one
// left 58 stale refs and described the work as near-done). Driven end-to-end here
// HERMETICALLY: a synthetic platform dir (real checker + an authored canonical
// set + a symlink to the harness's own `yaml`) and a synthetic consumer.
test.describe("scripts/verify-consumer-pins.sh — the consumer-bump gate", () => {
  const VERIFIER = path.resolve(__dirname, "../scripts/verify-consumer-pins.sh");
  const V = "v0.1.76";
  const NAMES = ["deploy-production.yml", "e2e-tests.yml"];

  test("exists, is executable, and is `bash -n` clean", () => {
    expect(fs.existsSync(VERIFIER)).toBe(true);
    // eslint-disable-next-line no-bitwise
    expect((fs.statSync(VERIFIER).mode & 0o111) !== 0, "must be executable").toBe(true);
    const res = spawnSync("bash", ["-n", VERIFIER], { encoding: "utf8" });
    expect(res.status, `bash -n:\n${res.stderr}`).toBe(0);
  });

  test("structure: strict mode, demands --require-canonical, never swallows a check", () => {
    const src = fs.readFileSync(VERIFIER, "utf8");
    expect(src).toMatch(/^set -euo pipefail$/m);
    expect(src).toMatch(/--require-canonical/);
    expect(src).toMatch(/--canonical-workflows/);
    // A check that cannot fail is the bug this script exists to prevent, so it
    // must never `|| true` / `|| :` its way past one.
    expect(src).not.toMatch(/\|\|\s*true\b/);
    expect(src).not.toMatch(/\|\|\s*:\s*$/m);
    // A missing node / yaml lib is a hard FAIL, never a skip.
    expect(src).toMatch(/must not be skipped/);
  });

  // A synthetic platform tree: the REAL checker + an authored canonical set +
  // the harness's own `yaml` (symlinked, so this stays hermetic and offline).
  // The verifier only reads it, so one is built and shared.
  const platform = () => once("verify-platform", () => {
    const dir = mkTemp("verify-plat-");
    // The verifier's stale-pin check (2) runs the shared scanner — the same
    // module e2e/template-pin-rules.js applies to examples/site, which is what
    // makes the two impossible to split. A platform dir without it is a hard
    // FAIL by design, so the synthetic one has to carry it.
    for (const file of [SCRIPT, STALE_SCANNER]) write(dir, `scripts/${path.basename(file)}`, fs.readFileSync(file));
    writeAll(dir, callers(NAMES, V, (n) => `examples/site/.github/workflows/${n}`));
    fs.mkdirSync(path.join(dir, "e2e", "node_modules"), { recursive: true });
    fs.symlinkSync(path.resolve(__dirname, "node_modules", "yaml"), path.join(dir, "e2e", "node_modules", "yaml"), "dir");
    return dir;
  });
  // The verifier's combined output on a consumer with NAMES at V (each
  // overridable via `refs`) plus `extra` files.
  function verify(refs = {}, extra = {}) {
    const files = Object.fromEntries(NAMES.map((n) => [wf(n), reusableCaller(stem(n), refs[n] || V)]));
    const root = consumer(V, { ...files, ...extra });
    const res = spawnSync("bash", [VERIFIER, "--platform-dir", platform()], { cwd: root, encoding: "utf8" });
    return { res, text: out(res) };
  }

  test("PASSES on a consistent consumer (exit 0, PASS verdict)", () => {
    const { res, text } = verify();
    expect(res.status, text).toBe(0);
    expect(text).toMatch(/verify-consumer-pins: PASS/);
    expect(text).toMatch(/--require-canonical/); // parity really was verified
  });

  test("FAILS red on a consumer carrying ONE stale pin, naming that file", () => {
    // the exact shape of the v0.1.76 incident
    const { res, text } = verify({ "e2e-tests.yml": "v0.1.75" });
    expect(res.status, text).not.toBe(0);
    expect(text).toMatch(/e2e-tests\.yml/); // the offending FILE is named
    expect(text).toMatch(/v0\.1\.75/); // …and the stale value
    expect(text).toMatch(/verify-consumer-pins: FAIL \(\d+ problem\(s\)\)/);
    expect(text).not.toMatch(/verify-consumer-pins: PASS/);
  });

  test("does NOT trip on an unrelated version string (third-party pin / prose)", () => {
    // The benign 35-vs-34 class: a stray `# v6.0.2` third-party pin comment and
    // a prose "since v0.1.4" header line must not read as a stale platform ref.
    // House style carries no version comment on a pin any more, but a leftover
    // one in a consumer must still not false-fire this check.
    const { text } = verify({}, {
      [wf("noise.yml")]: [
        "# This caller has shipped since v0.1.4 (prose, not a pin).",
        stepsWorkflow("noise", ["actions/checkout@0123456789abcdef0123456789abcdef01234567  # v6.0.2 (2026-01-09)"]),
      ].join("\n"),
    });
    // `noise.yml` is not platform-dictated, so workflow-SET parity flags it —
    // scope this assertion to the STALE-REF check, which must stay silent.
    expect(text).toMatch(/ok: no stale platform ref/);
    expect(text).not.toMatch(/v6\.0\.2 \(expected/);
    expect(text).not.toMatch(/v0\.1\.4 \(expected/);
  });

  test("FAILS when a workflow does not parse as YAML", () => {
    const { res, text } = verify({}, {
      [wf("broken.yml")]: "name: broken\non: { pull_request: {} }\njobs:\n  - [oops\n",
    });
    expect(res.status, text).not.toBe(0);
    expect(text).toMatch(/broken\.yml/);
    expect(text).toMatch(/does not parse/);
  });
});

// ── media_archive_bucket / platform_ref opt-in (deploy-production.yml,
// deploy-preview.yml). The canonical examples/site template ships these two
// `with:` inputs COMMENTED OUT — the private media archive is a per-site
// decision (docs/MEDIA-ARCHIVE.md) — so uncommenting them used to gain a
// `with:` key the canonical set doesn't have and trip
// `workflow-content: DRIFT` on every consumer that adopted the docs'
// step 5 (jodidaniel.com had to revert its wiring — commit 07e5c4b).
// `OPTIONAL_WITH_KEYS` strips both keys from the key-set compare for these
// two basenames; `checkOptionalInputPairing()` then re-asserts, directly,
// the one thing the key-set compare used to enforce as a side effect: a
// production caller that sets `media_archive_bucket` must also set
// `platform_ref` (its reusable's `platform_ref` input defaults to `main`,
// so without it the publish script runs from an unpinned checkout).
test.describe("check-platform-pin-consistency.js — media_archive_bucket / platform_ref opt-in (#deploy-*)", () => {
  const V = "v0.1.94";

  // A realistic thin caller for deploy-production.yml / deploy-preview.yml:
  // `uses:@V`, the real per-file `secrets:` map (mirrors
  // examples/site/.github/workflows/deploy-*.yml), and the given `with:` keys.
  // `name` is the basename without `.yml` (also the reusable's own name).
  function deployCaller(name, keys) {
    const cloudfront = name === "deploy-production" ? "PRODUCTION_CLOUDFRONT_ID" : "PREVIEW_CLOUDFRONT_ID";
    const secrets = { AWS_ROLE_ARN: "${{ secrets.AWS_ROLE_ARN }}", [cloudfront]: `\${{ secrets.${cloudfront} }}` };
    return [
      `name: ${name}`,
      "on: { workflow_dispatch: {} }",
      "jobs:",
      "  job:",
      `    uses: ${SLUG}/.github/workflows/${name}.yml@${V}`,
      "    with:",
      ...Object.entries(keys).map(([k, v]) => `      ${k}: ${v}`),
      "    secrets:",
      ...Object.entries(secrets).map(([k, v]) => `      ${k}: ${v}`),
      "",
    ].join("\n");
  }
  // The checker's output with `name`'s caller at `consumerKeys` against a
  // canonical one at `canonicalKeys`.
  const runDeploy = (name, canonicalKeys, consumerKeys) => run(
    consumer(V, { [wf(`${name}.yml`)]: deployCaller(name, consumerKeys) }),
    "--canonical-workflows", canonical({ [`${name}.yml`]: deployCaller(name, canonicalKeys) }),
  );

  const PROD_BASE = { apex_domain: "example.com", prod_bucket: "example-com-production" };
  const PREVIEW_BASE = {
    apex_domain: "example.com",
    preview_bucket: "example-com-previews",
    bot_marker: "example-com-preview-bot",
    platform_ref: V,
  };
  const ARCHIVE = { media_archive_bucket: "example-com-media-archive" };

  test("deploy-production.yml: consumer has BOTH keys, canonical has NEITHER -> exit 0, no workflow-content", () => {
    // The exact shape of the documented opt-in (docs/MEDIA-ARCHIVE.md step 5) —
    // this is the case the whole change exists to unblock.
    expectPass(runDeploy("deploy-production", PROD_BASE, { ...PROD_BASE, ...ARCHIVE, platform_ref: V }), /workflow-content/);
  });

  test("deploy-production.yml: consumer has NEITHER key, canonical has NEITHER -> exit 0", () => {
    // The unadopted default: a site that never touches the archive keeps
    // deploying exactly as before.
    expectPass(runDeploy("deploy-production", PROD_BASE, PROD_BASE));
  });

  test("deploy-production.yml: media_archive_bucket WITHOUT platform_ref -> non-zero, names the pairing kind", () => {
    // Removing platform_ref from the key-set compare removed the only thing
    // that used to force its presence — this is the check that replaces it.
    // Without it, the caller would fetch publish-opted-in-pdfs.sh from an
    // unpinned `main` (the reusable's platform_ref input defaults to main).
    expectFail(runDeploy("deploy-production", PROD_BASE, { ...PROD_BASE, ...ARCHIVE }), /media_archive_bucket without platform_ref/);
  });

  test("deploy-production.yml: consumer opts into the sign-off preview (canonical doesn't) -> exit 0", () => {
    // jodidaniel.com's sign-off URL: signoff_preview_slug + preview_bucket are
    // per-site opt-ins the template ships commented out, like the archive keys.
    const SIGNOFF = { signoff_preview_slug: "signoff", preview_bucket: "example-com-previews", platform_ref: V };
    expectPass(runDeploy("deploy-production", PROD_BASE, { ...PROD_BASE, ...SIGNOFF }), /workflow-content/);
  });

  test("deploy-production.yml: signoff_preview_slug WITHOUT platform_ref -> non-zero, names the pairing kind", () => {
    // The job checks the platform out at platform_ref for preview-robots.txt;
    // the reusable's default is unpinned `main`.
    const SIGNOFF = { signoff_preview_slug: "signoff", preview_bucket: "example-com-previews" };
    expectFail(runDeploy("deploy-production", PROD_BASE, { ...PROD_BASE, ...SIGNOFF }), /signoff_preview_slug without platform_ref/);
  });

  test("deploy-production.yml: an UNRELATED extra key still fails the key-set compare (negative control)", () => {
    // Proves the exemption is scoped to exactly the named opt-in keys, not a
    // blanket disable of the key-set compare for this basename.
    expectFail(runDeploy("deploy-production", PROD_BASE, { ...PROD_BASE, bogus_key: "1" }), /with: keys/);
  });

  test("deploy-preview.yml: consumer adds media_archive_bucket (canonical doesn't), both keep platform_ref -> exit 0", () => {
    // platform_ref is NOT optional on the preview caller (it already checks
    // the platform out unconditionally) — only media_archive_bucket is.
    expectPass(runDeploy("deploy-preview", PREVIEW_BASE, { ...PREVIEW_BASE, ...ARCHIVE }), /workflow-content/);
  });
});

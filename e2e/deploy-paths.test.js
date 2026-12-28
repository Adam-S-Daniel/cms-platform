// @lane: local — unit tests of e2e/deploy-paths.js, the examples/site deploy
// callers against the scaffolder's `_config.yml`, and platform-bump's wiring;
// pure fs on platform files.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const YAML = require("yaml");
const { test, expect } = require("./base");
const { deployPaths, pathsMatch, triggerOf, rewriteCaller, auditSite, CALLERS, BUILD_INPUTS } = require("./deploy-paths");
const { compareBuilds, trackedFiles, canBuild } = require("./deploy-paths-build");
const { configYml } = require("../scaffold/create-site.js");
const { readWorkflow, parseYaml } = require("./workflow-yaml-utils");

const EXAMPLES = path.join(__dirname, "..", "examples", "site", ".github", "workflows");
const CLI = path.join(__dirname, "deploy-paths.js");
const PROD = "deploy-production.yml";
const deploys = (config, file, caller = PROD) => pathsMatch(file, deployPaths(config, caller));

test.describe("which files deploy", () => {
  const config = { exclude: ["Gemfile", "Gemfile.lock", "platform.lock", "skills.lock", "docs", "admin/README.md", "*.sh", ".cms-platform", "recordings/"] };

  test("published files, page sources and unknown files deploy", () => {
    for (const f of ["index.html", "_posts/2026-01-01-a.md", "_layouts/post.html", "_config.yml", "assets/css/a.css", "admin/collections.site.yml", "something-new.xyz", "docs.html", "a/docs/x.md"]) {
      expect(deploys(config, f), f).toBe(true);
    }
  });

  test("excluded files and dotfiles do not", () => {
    for (const f of ["skills.lock", "docs/a.md", "docs/deep/b.png", "admin/README.md", "x.sh", "assets/x.sh", "recordings/a.webm", ".editorconfig", ".claude/hooks/a.sh", ".github/scheduler.yml", ".github/workflows/agent-checks.yml"]) {
      expect(deploys(config, f), f).toBe(false);
    }
  });

  test("what the build reads deploys although it is excluded or a dotfile", () => {
    for (const f of BUILD_INPUTS) expect(deploys(config, f), f).toBe(true);
  });

  test("a caller deploys for itself and not for the other one", () => {
    expect(deploys(config, `.github/workflows/${PROD}`)).toBe(true);
    expect(deploys(config, ".github/workflows/deploy-preview.yml")).toBe(false);
    expect(deploys(config, ".github/workflows/deploy-preview.yml", "deploy-preview.yml")).toBe(true);
  });

  test("a dot path the site includes on purpose deploys", () => {
    const site = { ...config, include: [".well-known"] };
    expect(deploys(config, ".well-known/x.txt")).toBe(false);
    expect(deploys(site, ".well-known/x.txt")).toBe(true);
  });

  test("an exclude entry of an unknown shape skips nothing, and no config skips only dotfiles", () => {
    for (const entry of ["a?b", "[ab]", "a/*/b", "../x", "!keep", 7, null]) {
      expect(deployPaths({ exclude: [entry] }, PROD).filter((p) => p.startsWith("!")), String(entry)).toEqual(["!.*", "!.*/**"]);
    }
    expect(deploys(null, "README.md")).toBe(true);
    expect(deploys(null, ".gitignore")).toBe(false);
  });

  test("the last matching pattern decides, as GitHub documents for `paths`", () => {
    expect(pathsMatch("a/b/c.md", ["**", "!a/**", "a/b/**"])).toBe(true);
    expect(pathsMatch("a/c.md", ["**", "!a/**", "a/b/**"])).toBe(false);
    expect(pathsMatch("a/b.md", ["*"])).toBe(false);
    expect(pathsMatch("README.md", ["**/README.md"])).toBe(true);
    expect(pathsMatch("x", [])).toBe(false);
  });
});

test.describe("examples/site callers", () => {
  const config = YAML.parse(configYml({ title: "T", domain: "example.com", author: "A", owner: "o", repo: "r" }));
  for (const [name, event] of Object.entries(CALLERS)) {
    test(`${name} carries the list a scaffolded site's _config.yml generates`, () => {
      const trigger = triggerOf(parseYaml(fs.readFileSync(path.join(EXAMPLES, name), "utf8")), event);
      expect(trigger.paths).toEqual(deployPaths(config, name));
      expect(trigger["paths-ignore"]).toBeUndefined();
    });
  }

  test("a scaffolded site publishes none of its maintainer files", () => {
    for (const f of ["docs/a.md", "AGENTS.md", "CLAUDE.md", "README.md", "skills.lock"]) expect(deploys(config, f), f).toBe(false);
  });
});

test.describe("deploy-paths.js --write", () => {
  let root;
  const caller = (name) => path.join(root, ".github", "workflows", name);
  const cli = (...args) => spawnSync(process.execPath, [CLI, ...args, "--site", root], { encoding: "utf8" });

  test.beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "deploy-paths-cli-"));
    fs.mkdirSync(path.join(root, ".github", "workflows"), { recursive: true });
    fs.writeFileSync(path.join(root, "_config.yml"), "exclude:\n  - docs\n  - notes.md\n");
    fs.writeFileSync(caller(PROD), "name: P\non:\n  push:\n    branches: [main]\n    # why\n    paths-ignore:\n      - 'docs/**'\n  workflow_dispatch: # keep\njobs: {}\n");
    fs.writeFileSync(caller("deploy-preview.yml"), "on:\n  pull_request:\n    paths:\n    - 'x'\n    types: [opened]\njobs: {}\n");
  });
  test.afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  test("a check names each stale caller and exits 1; --write fixes both and leaves the rest alone", () => {
    const before = cli();
    expect([before.status, before.stdout]).toEqual([1, "STALE deploy-production.yml\nSTALE deploy-preview.yml\n"]);
    const wrote = cli("--write");
    expect([wrote.status, wrote.stdout]).toEqual([0, "UPDATED deploy-production.yml\nUPDATED deploy-preview.yml\n"]);
    expect([cli().status, cli("--write").stdout]).toEqual([0, ""]);
    const text = fs.readFileSync(caller(PROD), "utf8");
    expect(text).toMatch(/^name: P\non:\n {2}push:\n {4}branches: \[main\]\n {4}# why\n {4}paths:\n {6}- '\*\*'\n/);
    expect(text).toMatch(/\n {2}workflow_dispatch: # keep\njobs: \{\}\n$/);
    expect(YAML.parse(fs.readFileSync(caller("deploy-preview.yml"), "utf8")).on.pull_request.types).toEqual(["opened"]);
    // A later exclude entry makes the callers stale again: the lists cannot drift.
    fs.appendFileSync(path.join(root, "_config.yml"), "  - later.txt\n");
    expect(auditSite(root)[0].expected).toContain("!later.txt");
    expect(cli().status).toBe(1);
  });

  test("a caller with no filter is refused, not guessed at", () => {
    expect(() => rewriteCaller("on:\n  push:\n    branches: [main]\n", "push", ["**"])).toThrow(/no on\.push\.paths/);
    expect(() => rewriteCaller("on: push\n", "push", ["**"])).toThrow(/no on\.push\.paths/);
  });
});

test("platform-bump regenerates the lists with the new release's rule, before the commit", () => {
  const run = parseYaml(readWorkflow("platform-bump.yml")).jobs.bump.steps.find((s) => s.id === "bump").run;
  expect(run).toContain("contents/e2e/deploy-paths.js?ref=$LATEST");
  const at = run.indexOf('node "$PATHS_TOOLS/e2e/deploy-paths.js" --write --site .');
  expect(at).toBeGreaterThan(-1);
  expect(at).toBeLessThan(run.indexOf("git commit"));
  expect(run).toContain("${PATHS_NOTE}");
});

test("the two-build comparison sees a build input that was left out", async () => {
  const fixture = path.join(__dirname, "fixture-site");
  test.skip(!canBuild(fixture), "the fixture's gems are not installed here");
  test.setTimeout(180_000);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "deploy-paths-build-"));
  try {
    // The fixture's Gemfile names the theme by a path beside it, so build from
    // copies but resolve gems from the fixture itself (compareBuilds does).
    const files = trackedFiles(fixture);
    const some = files.filter((f) => f !== "index.html" && f !== "README.md");
    const { differing } = await compareBuilds(fixture, files, some, tmp);
    expect(differing).toContain("index.html");
    expect(differing).not.toContain("README.md");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

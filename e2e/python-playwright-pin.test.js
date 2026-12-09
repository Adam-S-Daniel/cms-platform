// @lane: local — pure-fs lint. Every Python `playwright==X` a platform
// workflow installs looks for the same Chromium build the e2e harness's
// playwright-core installs.
//
// WHY: a job that drives Chromium from Python (the pdf-archive capture in
// publish-scheduled-posts.yml, the headless retry in media-discovery.yml)
// installs the BROWSER through .github/actions/install-playwright-browsers,
// which runs `npx playwright install` from e2e/node_modules. Each Playwright
// driver looks for exactly one Chromium build (its browsers.json revision), so
// the Python package finds the browser only when its bundled driver wants the
// build npm installed. On 2026-12-08 the npm lock was on 1.65.1 (build 1255)
// while both workflows pinned Python 1.64.1 (build 1248): the browser never
// started and jodidaniel.com's first pdf-archive run saved no web page.
//
// The VERSION NUMBERS are not the rule: a PyPI release can bundle an older
// driver. PyPI playwright 1.65.1 bundles driver 1.65.0 (build 1254); PyPI
// 1.65.2 bundles 1.65.1 (build 1255). So this lint compares builds.
//
// The Python side cannot be read offline, so PYTHON_WHEEL_CHROMIUM records
// each pinned wheel's build. To add a version, read it from the wheel:
//
//   python3 -m pip download --no-deps --only-binary=:all: playwright==X -d /tmp/pw
//   unzip -p /tmp/pw/playwright-X-*manylinux*x86_64.whl \
//     playwright/driver/package/browsers.json
//
// and record the `chromium-headless-shell` revision. A pin missing from the
// table fails, so a bump cannot skip the check.
//
// PLATFORM-INTERNAL: reads this repo's own .github/workflows/ and e2e
// harness; registered in PLATFORM_META_SPECS.
const { test, expect } = require("./base");
const fs = require("node:fs");
const path = require("node:path");
const { listWorkflows, runScripts } = require("./workflow-yaml-utils");

// PyPI playwright version → the Chromium build its bundled driver looks for.
const PYTHON_WHEEL_CHROMIUM = {
  "1.65.2": "1255",
};

const CORE = path.resolve(__dirname, "node_modules", "playwright-core");

// The build `npx playwright install` puts in ~/.cache/ms-playwright, after
// checking the installed playwright-core is the one the lock pins.
function npmChromiumBuild() {
  const lock = JSON.parse(fs.readFileSync(path.resolve(__dirname, "package-lock.json"), "utf8"));
  const locked = lock.packages["node_modules/playwright-core"].version;
  const installed = JSON.parse(fs.readFileSync(path.join(CORE, "package.json"), "utf8")).version;
  expect(installed, "e2e/node_modules is stale; run npm ci in e2e/").toBe(locked);
  const browsers = JSON.parse(fs.readFileSync(path.join(CORE, "browsers.json"), "utf8")).browsers;
  return browsers.find((b) => b.name === "chromium-headless-shell").revision;
}

// Every `playwright==<version>` token in any workflow's run: scripts, and in
// any hashed requirements file under scripts/requirements/ that a workflow
// installs with `--require-hashes -r` (#1197), as { file, line, version }. A
// lexical token, so a regex is the right tool. A requirements file counts as
// the workflow that installs it.
const REQ_DIR = path.join(__dirname, "..", "scripts", "requirements");
function pythonPins() {
  const out = [];
  for (const file of listWorkflows()) {
    const text = fs.readFileSync(file, "utf8");
    for (const { script, line } of runScripts(text)) {
      for (const m of script.matchAll(/(?<![\w-])playwright==([^\s'"]+)/g)) {
        out.push({ file: path.basename(file), line, version: m[1] });
      }
      for (const m of script.matchAll(/scripts\/requirements\/([\w.-]+\.txt)/g)) {
        const req = fs.readFileSync(path.join(REQ_DIR, m[1]), "utf8");
        for (const p of req.matchAll(/^playwright==([^\s\\]+)/gm)) {
          out.push({ file: path.basename(file), line, version: p[1], via: m[1] });
        }
      }
    }
  }
  return out;
}

test("every Python playwright pin looks for the Chromium build the e2e harness installs", () => {
  const want = npmChromiumBuild();
  const pins = pythonPins();
  // Not vacuous: both known Python Chromium jobs are seen.
  expect(pins.map((p) => p.file)).toEqual(
    expect.arrayContaining(["media-discovery.yml", "publish-scheduled-posts.yml"]),
  );
  const wrong = pins
    .map((p) => ({ ...p, build: PYTHON_WHEEL_CHROMIUM[p.version] ?? "not recorded" }))
    .filter((p) => p.build !== want);
  expect(
    wrong,
    `each pin's wheel must look for Chromium build ${want}; record a new pin's build in PYTHON_WHEEL_CHROMIUM`,
  ).toEqual([]);
});

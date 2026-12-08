// @lane: local — pure-fs lint. Every Python `playwright==X` a platform
// workflow installs equals the @playwright/test version e2e/package-lock.json
// pins.
//
// WHY: a job that drives Chromium from Python (the pdf-archive capture in
// publish-scheduled-posts.yml, the headless retry in media-discovery.yml)
// installs the BROWSER through .github/actions/install-playwright-browsers,
// which runs `npx playwright install` from e2e/node_modules. Each Playwright
// release looks for exactly one Chromium build, so the Python package finds
// the browser only when it is the same release as the npm one. On 2026-12-08
// Dependabot had moved the npm lock to 1.65.1 (chromium-1255) while both
// workflows still pinned Python playwright 1.64.1 (chromium-1248): the browser
// never started, and jodidaniel.com's first pdf-archive run saved no page at
// all. Bump both together.
//
// PLATFORM-INTERNAL: reads this repo's own .github/workflows/ and e2e lock;
// registered in PLATFORM_META_SPECS.
const { test, expect } = require("./base");
const fs = require("node:fs");
const path = require("node:path");
const { listWorkflows, runScripts } = require("./workflow-yaml-utils");

const LOCK = path.resolve(__dirname, "package-lock.json");

function npmPlaywright() {
  const lock = JSON.parse(fs.readFileSync(LOCK, "utf8"));
  return lock.packages["node_modules/@playwright/test"].version;
}

// Every `playwright==<version>` token in any workflow's run: scripts, as
// { file, line, version }. A lexical token, so a regex is the right tool.
function pythonPins() {
  const out = [];
  for (const file of listWorkflows()) {
    const text = fs.readFileSync(file, "utf8");
    for (const { script, line } of runScripts(text)) {
      for (const m of script.matchAll(/(?<![\w-])playwright==([^\s'"]+)/g)) {
        out.push({ file: path.basename(file), line, version: m[1] });
      }
    }
  }
  return out;
}

test("every Python playwright pin matches the npm lock's @playwright/test", () => {
  const want = npmPlaywright();
  const pins = pythonPins();
  // Not vacuous: both known Python Chromium jobs are seen.
  expect(pins.map((p) => p.file).sort()).toEqual(
    expect.arrayContaining(["media-discovery.yml", "publish-scheduled-posts.yml"]),
  );
  const wrong = pins.filter((p) => p.version !== want);
  expect(wrong, `pin Python playwright==${want}, the e2e lock's version`).toEqual([]);
});

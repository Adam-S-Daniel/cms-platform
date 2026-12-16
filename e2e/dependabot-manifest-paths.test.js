// @lane: local — behavioural test of the Dependabot manifest-path allowlist
// against throwaway git repos. No network.
//
// PLATFORM-INTERNAL: runs scripts/check-dependabot-manifest-paths.sh, which a
// consumer does not have. Registered in playwright.config.js
// PLATFORM_META_SPECS.
//
// Locks the allowlist's verdict per changed path, including the pip
// requirements files added for jodidaniel.com#430 and the neighbors that must
// stay refused (pyproject.toml, build scripts, stray .txt files).
const path = require("path");
const { spawnSync } = require("child_process");
const { test, expect } = require("./base");
const { createSandbox } = require("./git-fixture");

const SCRIPT = path.resolve(__dirname, "..", "scripts", "check-dependabot-manifest-paths.sh");

// Commit a base file on main, then commit `files` on a branch; return the
// script's exit status for main...HEAD. The sandbox ignores the user's git
// config, so no commit-signing program or hook runs per commit.
function runAllowlist(files) {
  const sb = createSandbox("dependabot-paths-");
  try {
    const dir = sb.initRepo("site");
    sb.commit(dir, { "base.md": "base\n" }, "base");
    sb.git(dir, ["checkout", "-q", "-b", "bump"]);
    sb.commit(dir, Object.fromEntries(files.map((f) => [f, "changed\n"])), "bump");
    return spawnSync("bash", [SCRIPT, "main", "HEAD"], { cwd: dir, encoding: "utf8", env: sb.env }).status;
  } finally {
    sb.cleanup();
  }
}

const ACCEPTED = [
  "scripts/requirements-fonts.txt",
  "requirements.txt",
  "Gemfile.lock",
  "e2e/package-lock.json",
  ".github/workflows/ci.yml",
  "scripts/analytics_modules/goaccess/Dockerfile",
];
const REJECTED = [
  "scripts/build.py",
  "pyproject.toml",
  "requirements.txt.bak",
  "docs/notes.txt",
  "scripts/requirements-hooks/run.txt",
  "Dockerfile",
  "scripts/analytics_modules/Dockerfile",
  "scripts/analytics_modules/goaccess/run.sh",
];

for (const f of ACCEPTED) {
  test(`allowlist accepts ${f}`, () => {
    expect(runAllowlist([f])).toBe(0);
  });
}

for (const f of REJECTED) {
  test(`allowlist rejects ${f}`, () => {
    expect(runAllowlist([f])).toBe(1);
  });
}

test("allowlist rejects a diff mixing an accepted and a refused path", () => {
  expect(runAllowlist(["requirements.txt", "scripts/build.py"])).toBe(1);
});

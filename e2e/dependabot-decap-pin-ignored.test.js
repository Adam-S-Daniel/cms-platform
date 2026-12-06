// @lane: local — pure-fs, PLATFORM lint (parses with the `yaml` library,
// never a regex) on THIS repo's OWN `.github/dependabot.yml`.
//
// The e2e harness pins decap-cms and decap-cms-core, and
// cms-ui-front-matter.test.js requires the pinned decap-cms to equal the
// release the admin shell loads (a script URL with an SRI hash). Dependabot
// bumps one side only, so a bump PR is red by construction (cms-platform#1163,
// health issue #1200). The /e2e npm entry must therefore ignore both names.
//
// PLATFORM-ONLY: reads this repo's own dependabot.yml by literal path.
// Registered in PLATFORM_META_SPECS (playwright.config.js).
const fs = require("node:fs");
const path = require("node:path");
const { test, expect } = require("./base");
const YAML = require("yaml");

const TARGET_PATH = path.join(path.resolve(__dirname, ".."), ".github", "dependabot.yml");

test("the /e2e npm entry ignores decap-cms and decap-cms-core (the shell pins them)", () => {
  const doc = YAML.parse(fs.readFileSync(TARGET_PATH, "utf8"));
  const entry = doc.updates.find((u) => u["package-ecosystem"] === "npm" && u.directory === "/e2e");
  expect(entry, "an npm entry for /e2e").toBeTruthy();
  const ignored = (entry.ignore || [])
    .filter((rule) => rule["dependency-name"] && !rule.versions && !rule["update-types"])
    .map((rule) => rule["dependency-name"]);
  for (const name of ["decap-cms", "decap-cms-core"]) {
    expect(ignored, `${name} must carry an unscoped ignore in the /e2e npm entry`).toContain(name);
  }
});

test("the e2e Decap pins are the ones the admin shell test expects", () => {
  // An ignore is only safe while the pins are exact: a range would let
  // `npm install` move one side without Dependabot.
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "package.json"), "utf8"));
  for (const name of ["decap-cms", "decap-cms-core"]) {
    expect(manifest.devDependencies[name], `${name} is pinned exactly`).toMatch(/^\d+\.\d+\.\d+$/);
  }
});

// @lane: local — runs one shell script against temp directories; no browser,
// no build, no network, no sudo (the temp root is writable).
//
// Some ubuntu-26.04 runners on image 20261207.23.1 boot with an EMPTY
// /etc/apt/sources.list.d/ubuntu.sources (actions/runner-images#15501). apt then
// reads only packages.microsoft.com, `apt-get update` succeeds, and every Ubuntu
// package is "Unable to locate package". On 2026-12-10 that failed the webkit
// install in a release-candidate e2e job twice and refused v0.1.217 and
// v0.1.218 until re-run (cms-platform runs 48636928068, 48649391544).
//
// The install-playwright-browsers composite runs repair-ubuntu-apt-source.sh
// before any apt work. These tests run it against a fake root
// (APT_REPAIR_ROOT) and pin: it repairs an empty source, it ignores the
// Microsoft source that the image always has, it leaves an intact source
// alone, and the composite calls it before the install step.
//
// Platform-internal: reads the platform's own composite action.
const { test, expect } = require("@playwright/test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { parseYaml } = require("./workflow-yaml-utils");

const ACTION_DIR = path.join(__dirname, "..", ".github", "actions", "install-playwright-browsers");
const SCRIPT = path.join(ACTION_DIR, "repair-ubuntu-apt-source.sh");

const UBUNTU_OS_RELEASE = 'NAME="Ubuntu"\nID=ubuntu\nVERSION_ID="26.04"\nVERSION_CODENAME=resolute\n';
const MICROSOFT_LIST = "deb [arch=amd64] https://packages.microsoft.com/ubuntu/26.04/prod resolute main\n";
const INTACT_SOURCES =
  "Types: deb\nURIs: mirror+file:/etc/apt/apt-mirrors.txt\nSuites: resolute resolute-updates\n" +
  "Components: main universe\n";

function fakeRoot({ osRelease = UBUNTU_OS_RELEASE, ubuntuSources = "", mirrors = null, keyring = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "apt-repair-"));
  const dir = path.join(root, "etc", "apt", "sources.list.d");
  fs.mkdirSync(dir, { recursive: true });
  if (osRelease !== null) fs.writeFileSync(path.join(root, "etc", "os-release"), osRelease);
  if (ubuntuSources !== null) fs.writeFileSync(path.join(dir, "ubuntu.sources"), ubuntuSources);
  fs.writeFileSync(path.join(dir, "microsoft-prod.list"), MICROSOFT_LIST);
  if (mirrors !== null) fs.writeFileSync(path.join(root, "etc", "apt", "apt-mirrors.txt"), mirrors);
  if (keyring) {
    const k = path.join(root, "usr", "share", "keyrings");
    fs.mkdirSync(k, { recursive: true });
    fs.writeFileSync(path.join(k, "ubuntu-archive-keyring.gpg"), "");
  }
  return root;
}

function run(root) {
  const r = spawnSync("bash", [SCRIPT], {
    env: { PATH: process.env.PATH, APT_REPAIR_ROOT: root },
    encoding: "utf8",
  });
  const sourcesPath = path.join(root, "etc", "apt", "sources.list.d", "ubuntu.sources");
  const sources = fs.existsSync(sourcesPath) ? fs.readFileSync(sourcesPath, "utf8") : null;
  return { status: r.status, out: `${r.stdout}${r.stderr}`, sources };
}

test("an empty ubuntu.sources is rewritten for the running release, keeping the runner's mirror list", () => {
  const r = run(fakeRoot({ mirrors: "http://azure.archive.ubuntu.com/ubuntu/\tpriority:1\n" }));
  expect(r.status).toBe(0);
  expect(r.out).toContain("::warning::");
  expect(r.out).toContain("runner-images#15501");
  expect(r.sources).toContain("URIs: mirror+file:/etc/apt/apt-mirrors.txt");
  expect(r.sources).toContain("Suites: resolute resolute-updates resolute-backports");
  expect(r.sources).toContain("Suites: resolute-security");
  expect(r.sources).toContain("Components: main restricted universe multiverse");
  expect(r.sources).toContain("Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg");
});

test("a missing ubuntu.sources and no mirror list falls back to the public archive", () => {
  const r = run(fakeRoot({ ubuntuSources: null, keyring: false }));
  expect(r.status).toBe(0);
  expect(r.sources).toContain("URIs: http://archive.ubuntu.com/ubuntu/");
  expect(r.sources).not.toContain("Signed-By");
});

test("the Microsoft source alone does not count as an Ubuntu archive", () => {
  // The failing runners had exactly this: packages.microsoft.com/ubuntu/... and
  // nothing else. A match on the word "ubuntu" would have skipped the repair.
  const r = run(fakeRoot({ ubuntuSources: "# only a comment\n\n" }));
  expect(r.sources).toContain("Types: deb");
});

test("an intact Ubuntu source is left byte-for-byte alone", () => {
  const r = run(fakeRoot({ ubuntuSources: INTACT_SOURCES, mirrors: "http://x.example.com/ubuntu/\n" }));
  expect(r.status).toBe(0);
  expect(r.out).not.toContain("::warning::");
  expect(r.sources).toBe(INTACT_SOURCES);
});

test("a one-line archive entry in sources.list counts as intact", () => {
  const root = fakeRoot();
  fs.writeFileSync(
    path.join(root, "etc", "apt", "sources.list"),
    "deb http://archive.ubuntu.com/ubuntu resolute main\n",
  );
  expect(run(root).sources).toBe("");
});

test("a non-Ubuntu runner is left alone and the step still succeeds", () => {
  const r = run(fakeRoot({ osRelease: "ID=debian\nVERSION_CODENAME=trixie\n" }));
  expect(r.status).toBe(0);
  expect(r.sources).toBe("");
});

test("the composite runs the repair before the install step, on every path", () => {
  const action = parseYaml(fs.readFileSync(path.join(ACTION_DIR, "action.yml"), "utf8"));
  const steps = action.runs.steps;
  const repair = steps.findIndex((s) => String(s.run || "").includes("repair-ubuntu-apt-source.sh"));
  const install = steps.findIndex((s) => /^Install Playwright system deps/.test(String(s.name || "")));
  expect(repair, "no step runs repair-ubuntu-apt-source.sh").toBeGreaterThanOrEqual(0);
  expect(install).toBeGreaterThan(repair);
  expect(steps[repair].if, "the repair must not be skipped on the offline path").toBeUndefined();
  expect(fs.statSync(SCRIPT).mode & 0o111, "the script must stay executable").not.toBe(0);
});

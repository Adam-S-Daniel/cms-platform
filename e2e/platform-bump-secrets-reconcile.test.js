// @lane: local — pure-Node unit tests for scripts/reconcile-caller-secrets.js
//
// WHY THIS EXISTS. platform-bump moved pins, seeded new callers, retired old
// ones and reconciled `required_contexts` — but never a thin caller's
// `secrets:` map. v0.1.113 (#467) added
//     secrets:
//       app_private_key: ${{ secrets.CMS_AUTOMATION_APP_PRIVATE_KEY }}
// to examples/site/.github/workflows/dependabot-rearm-sweep.yml; neither
// consumer received it, and both v0.1.114 bump PRs (adamdaniel.ai#3891,
// jodidaniel.com#281) failed `pin-consistency / pin-consistency` with
//     workflow-content: DRIFT ... job rearm secrets: map (canonical {...} vs null)
// until the map was hand-added. check-platform-pin-consistency.js compares the
// map WHOLE and SYMMETRICALLY against the template at the consumer's own
// platform_ref, so the reconcile has to ride the bump commit.
//
// These tests drive the reconciler against a synthetic consumer, then run the
// REAL pin-consistency checker over the result — "passes pin-consistency alone"
// is the acceptance criterion, so it is what gets asserted.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { test, expect } = require("./base");
const { readWorkflow, parseYaml } = require("./workflow-yaml-utils");

const RECONCILE = path.resolve(__dirname, "../scripts/reconcile-caller-secrets.js");
const CHECKER = path.resolve(__dirname, "../scripts/check-platform-pin-consistency.js");
const SENTINEL_REL = "assets/images/uploads/e2e-preview-media-probe.png";
const SENTINEL_SRC = path.join(__dirname, "fixtures", "tiny-pixel.png");
const V = "v0.1.114";
const OWNER = "Adam-S-Daniel";
const REPO = "cms-platform";
const SLUG = `${OWNER}/${REPO}`;

// The canonical rearm-sweep caller as it shipped in v0.1.113/v0.1.114 — the
// incident's template, verbatim in shape.
const CANON_REARM = `name: Dependabot re-arm sweep
on:
  schedule:
    - cron: '17 8 * * *'
  workflow_dispatch:

permissions:
  contents: write
  pull-requests: write

jobs:
  rearm:
    uses: ${SLUG}/.github/workflows/dependabot-rearm-sweep.yml@${V}
    with:
      dry_run: false
      platform_ref: ${V}
    secrets:
      # Optional. The CMS automation App's private key.
      app_private_key: \${{ secrets.CMS_AUTOMATION_APP_PRIVATE_KEY }}
`;

// The consumer as both sites had it: no secrets map, plus site-owned tuning
// (a different cron, a site comment) that the reconcile must not touch.
const CONSUMER_REARM = `name: Dependabot re-arm sweep
on:
  schedule:
    # Site-tuned: runs after our nightly deploy.
    - cron: '42 9 * * *'
  workflow_dispatch:

permissions:
  contents: write
  pull-requests: write

jobs:
  rearm:
    uses: ${SLUG}/.github/workflows/dependabot-rearm-sweep.yml@${V}
    with:
      # Site note: keep the dry run off.
      dry_run: false
      platform_ref: ${V}
`;

function write(root, rel, content) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
}

const SCRATCH = [];
test.afterAll(() => {
  for (const dir of SCRATCH.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

// A consumer + canonical dir holding the given { name: [canonical, consumer] }.
// A null side means "that side has no such file".
function fixture(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cms-secrets-consumer-"));
  const canon = fs.mkdtempSync(path.join(os.tmpdir(), "cms-secrets-canon-"));
  SCRATCH.push(root, canon);
  write(root, "platform.lock", `platform_repo: ${SLUG}\nplatform_ref: ${V}\n`);
  write(root, SENTINEL_REL, fs.readFileSync(SENTINEL_SRC));
  for (const [name, [c, s]] of Object.entries(files)) {
    if (c !== null) write(canon, name, c);
    if (s !== null) write(root, `.github/workflows/${name}`, s);
  }
  const wf = (name) => path.join(root, ".github/workflows", name);
  return { root, canon, wf, read: (name) => fs.readFileSync(wf(name), "utf8") };
}

const node = (args) => spawnSync(process.execPath, args, { encoding: "utf8" });
const reconcile = ({ root, canon }) => node([RECONCILE, "--canonical-dir", canon, "--workflows-dir", path.join(root, ".github/workflows")]);
const checker = ({ root, canon }) =>
  node([CHECKER, "--root", root, "--owner", OWNER, "--repo", REPO, "--canonical-workflows", canon, "--require-canonical"]);
const out = (r) => `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`;

// Assert the pin-consistency checker passes (`ok`) or fails on `fx`.
function expectChecker(fx, ok, stderrMatch) {
  const r = checker(fx);
  if (ok) expect(r.status, out(r)).toBe(0);
  else expect(r.status, out(r)).not.toBe(0);
  if (stderrMatch) expect(r.stderr).toMatch(stderrMatch);
}

// Reconcile caller `name` from `consumer` toward `canonical`, asserting the exit
// status; returns the fixture, the run and the caller's text afterwards.
function reconcileOne(name, canonical, consumer, status = 0) {
  const fx = fixture({ [name]: [canonical, consumer] });
  const r = reconcile(fx);
  expect(r.status, out(r)).toBe(status);
  return { fx, r, text: fx.read(name) };
}

// A second run changes nothing.
function expectIdempotent(fx, name, text) {
  const again = reconcile(fx);
  expect(again.status, out(again)).toBe(0);
  expect(again.stdout).not.toMatch(/^UPDATED/m);
  expect(fx.read(name)).toBe(text);
}

test.describe("reconcile-caller-secrets.js — the v0.1.113 incident", () => {
  test("a caller missing a secrets key the template gained is reconciled, and pin-consistency then passes", () => {
    const fx = fixture({ "dependabot-rearm-sweep.yml": [CANON_REARM, CONSUMER_REARM] });
    // RED baseline: exactly the incident's failure.
    expectChecker(fx, false, /job `rearm` secrets: map \(canonical .*app_private_key.* vs null\)/);
    const r = reconcile(fx);
    expect(r.status, out(r)).toBe(0);
    expect(r.stdout).toMatch(/^UPDATED dependabot-rearm-sweep\.yml job rearm: added app_private_key$/m);
    expectChecker(fx, true);
    // The consumer's own tuning and comments survive; the template's comment
    // for the new key comes with it.
    const text = fx.read("dependabot-rearm-sweep.yml");
    expect(text).toContain("    # Site-tuned: runs after our nightly deploy.\n    - cron: '42 9 * * *'\n");
    expect(text).toContain("      # Site note: keep the dry run off.\n");
    expect(text).toContain(
      "    secrets:\n      # Optional. The CMS automation App's private key.\n" +
        "      app_private_key: ${{ secrets.CMS_AUTOMATION_APP_PRIVATE_KEY }}\n",
    );
    // Only lines were ADDED — every original line is still there, in order.
    expect(text.startsWith(CONSUMER_REARM)).toBe(true);
  });

  test("running it twice is a no-op the second time", () => {
    const { fx, text } = reconcileOne("dependabot-rearm-sweep.yml", CANON_REARM, CONSUMER_REARM);
    expectIdempotent(fx, "dependabot-rearm-sweep.yml", text);
  });
});

test.describe("reconcile-caller-secrets.js — add, drop, change, and leave alone", () => {
  const caller = (secretsBlock) => `name: Bump
on:
  schedule:
    - cron: '0 6 * * 1'
jobs:
  bump:
    uses: ${SLUG}/.github/workflows/platform-bump.yml@${V}
${secretsBlock}`;

  test("a key the template DROPPED is removed, the kept key and its site comment stay byte-identical", () => {
    // The v0.1.103 shape: `gh_token` left the reusable's interface.
    const kept =
      "    secrets:\n      # Site: the App key lives in the org secret store.\n" +
      "      app_private_key: ${{ secrets.CMS_AUTOMATION_APP_PRIVATE_KEY }}\n";
    const canonical = caller("    secrets:\n      app_private_key: ${{ secrets.CMS_AUTOMATION_APP_PRIVATE_KEY }}\n");
    const consumer = caller(`${kept}      # Old PAT fallback.\n      gh_token: \${{ secrets.CMS_PLATFORM_PAT }}\n`);
    const { fx, r, text } = reconcileOne("platform-bump.yml", canonical, consumer);
    expect(r.stdout).toMatch(/^UPDATED platform-bump\.yml job bump: removed gh_token$/m);
    expect(text).toBe(caller(kept));
    expectChecker(fx, true);
  });

  test("a key whose value the template CHANGED takes the template's value", () => {
    const canonical = caller("    secrets:\n      token: ${{ secrets.NEW_NAME }}\n");
    const { r, text } = reconcileOne("platform-bump.yml", canonical, caller("    secrets:\n      token: ${{ secrets.OLD_NAME }}\n"));
    expect(r.stdout).toMatch(/^UPDATED platform-bump\.yml job bump: changed token$/m);
    expect(text).toBe(canonical);
  });

  test("a whole secrets map the template no longer has is removed", () => {
    const consumer = caller("    secrets:\n      gh_token: ${{ secrets.CMS_PLATFORM_PAT }}\n");
    expect(reconcileOne("platform-bump.yml", caller(""), consumer).text).toBe(caller(""));
  });

  test("`secrets: inherit` is replaced by the template's explicit map", () => {
    const canonical = caller("    secrets:\n      app_private_key: ${{ secrets.K }}\n");
    expect(reconcileOne("platform-bump.yml", canonical, caller("    secrets: inherit\n")).text).toBe(canonical);
  });

  test("a new map is inserted after the key it follows in the template, not dumped at the end", () => {
    const canonical = `jobs:
  bump:
    uses: ${SLUG}/.github/workflows/platform-bump.yml@${V}
    secrets:
      k: \${{ secrets.K }}
    with:
      platform_ref: ${V}
`;
    const consumer = `jobs:
  bump:
    uses: ${SLUG}/.github/workflows/platform-bump.yml@${V}
    with:
      platform_ref: ${V}
`;
    expect(reconcileOne("platform-bump.yml", canonical, consumer).text).toBe(canonical);
  });

  test("the consumer's indentation wins over the template's", () => {
    const canonical = `jobs:
  bump:
    uses: ${SLUG}/.github/workflows/platform-bump.yml@${V}
    secrets:
      k: \${{ secrets.K }}
`;
    const consumer = `jobs:
    bump:
        uses: ${SLUG}/.github/workflows/platform-bump.yml@${V}
`;
    expect(reconcileOne("platform-bump.yml", canonical, consumer).text).toBe(consumer + "        secrets:\n            k: ${{ secrets.K }}\n");
  });

  test("a matching caller, a site-authored workflow, and a caller the consumer lacks are all untouched", () => {
    const same = caller("    secrets:\n      k: ${{ secrets.K }}\n");
    const siteOwn = "name: Mine\non: push\njobs:\n  x:\n    runs-on: ubuntu-latest\n    steps: [{ run: 'true' }]\n";
    const fx = fixture({
      "platform-bump.yml": [same, same],
      "site-own.yml": [null, siteOwn],
      "seeded-elsewhere.yml": [same, null],
    });
    const r = reconcile(fx);
    expect(r.status, out(r)).toBe(0);
    expect(r.stdout).not.toMatch(/^UPDATED/m);
    expect(fx.read("platform-bump.yml")).toBe(same);
    expect(fx.read("site-own.yml")).toBe(siteOwn);
    expect(fs.existsSync(fx.wf("seeded-elsewhere.yml"))).toBe(false);
  });

  test("a flow-style secrets map is swapped for the template's block map", () => {
    const canonical = caller("    secrets:\n      a: ${{ secrets.A }}\n      b: ${{ secrets.B }}\n");
    expect(reconcileOne("platform-bump.yml", canonical, caller("    secrets: { a: '${{ secrets.A }}' }\n")).text).toBe(canonical);
  });

  test("a flow-style JOB it cannot splice safely is reported MANUAL and left unchanged", () => {
    const canonical = caller("    secrets:\n      a: ${{ secrets.A }}\n");
    const consumer = `jobs:\n  bump: { uses: '${SLUG}/.github/workflows/platform-bump.yml@${V}' }\n`;
    const { r, text } = reconcileOne("platform-bump.yml", canonical, consumer, 3);
    expect(r.stdout).toMatch(/^MANUAL platform-bump\.yml: job bump is not a block map — left unchanged$/m);
    expect(text).toBe(consumer);
  });
});

test.describe("reconcile-caller-secrets.js — `with:` keys and workflow_dispatch inputs", () => {
  // pin-consistency compares each job's `with:` KEY set too, so a forwarded
  // input the template gains (platform-bump's `candidate_sha`, release
  // candidates) reddens the first bump PR unless the reconcile adds it, along
  // with the dispatch input its value reads.
  const BUMP_OLD = `name: Platform bump
on:
  # Site note: dispatched by the release fanout.
  workflow_dispatch:
permissions:
  contents: write
  pull-requests: write
jobs:
  bump:
    uses: ${SLUG}/.github/workflows/platform-bump.yml@${V}
    secrets:
      # Site note: the App key.
      app_private_key: \${{ secrets.CMS_AUTOMATION_APP_PRIVATE_KEY }}
`;
  const BUMP_NEW = `name: Platform bump
on:
  workflow_dispatch:
    inputs:
      # Empty: the normal bump.
      candidate_sha:
        description: 'Release candidate only.'
        type: string
        required: false
        default: ''
permissions:
  contents: write
  pull-requests: write
jobs:
  bump:
    uses: ${SLUG}/.github/workflows/platform-bump.yml@${V}
    with:
      candidate_sha: \${{ inputs.candidate_sha }}
    secrets:
      app_private_key: \${{ secrets.CMS_AUTOMATION_APP_PRIVATE_KEY }}
`;

  test("a caller lacking candidate_sha gets the dispatch input AND the with: line, and pin-consistency passes", () => {
    const fx = fixture({ "platform-bump.yml": [BUMP_NEW, BUMP_OLD] });
    expectChecker(fx, false, /job `bump` with: keys \(canonical \[candidate_sha\] vs \[\]\)/);
    const r = reconcile(fx);
    expect(r.status, out(r)).toBe(0);
    expect(r.stdout).toMatch(/^UPDATED platform-bump\.yml job bump with: added candidate_sha$/m);
    expect(r.stdout).toMatch(/^UPDATED platform-bump\.yml workflow_dispatch inputs: added candidate_sha$/m);
    const text = fx.read("platform-bump.yml");
    // Template text and comments arrive; the consumer's two site comments stay.
    expect(text).toBe(
      BUMP_NEW.replace("on:\n", "on:\n  # Site note: dispatched by the release fanout.\n").replace(
        "    secrets:\n",
        "    secrets:\n      # Site note: the App key.\n",
      ),
    );
    expectChecker(fx, true);
    expectIdempotent(fx, "platform-bump.yml", text);
  });

  test("the real examples/site platform-bump caller, as consumers have it, becomes the template byte for byte", () => {
    const template = fs.readFileSync(path.join(__dirname, "..", "examples", "site", ".github", "workflows", "platform-bump.yml"), "utf8");
    // The consumer shape before candidate mode: no dispatch inputs, no with:.
    const doc = require("yaml").parseDocument(template);
    doc.get("on").set("workflow_dispatch", null);
    doc.get("jobs").get("bump").delete("with");
    const consumer = template
      .split("\n")
      .filter((l, i, all) => {
        const start = all.findIndex((x) => x === "    inputs:");
        const end = all.findIndex((x) => x === "permissions:");
        return !(i >= start && i < end) && l !== "    with:" && l !== "      candidate_sha: ${{ inputs.candidate_sha }}";
      })
      .join("\n");
    expect(require("yaml").parse(consumer)).toEqual(doc.toJS());
    expect(reconcileOne("platform-bump.yml", template, consumer).text).toBe(template);
  });

  test("a stale with: key the template dropped is removed with its comment; kept keys and comments stay", () => {
    const WITH = "    with:\n      candidate_sha: ${{ inputs.candidate_sha }}\n";
    const kept = "    with:\n      # Site note: forwarded.\n      candidate_sha: ${{ inputs.candidate_sha }}\n";
    const consumer = BUMP_NEW.replace(WITH, `${kept}      # Retired in a later release.\n      stale_key: true\n`);
    const { fx, r, text } = reconcileOne("platform-bump.yml", BUMP_NEW, consumer);
    expect(r.stdout).toMatch(/^UPDATED platform-bump\.yml job bump with: removed stale_key$/m);
    expect(text).toBe(BUMP_NEW.replace(WITH, kept));
    expectChecker(fx, true);
  });

  test("a with: map that only held stale keys goes away whole, and a stale dispatch input is dropped", () => {
    const consumer = BUMP_OLD.replace("  workflow_dispatch:\n", "  workflow_dispatch:\n    inputs:\n      old_flag:\n        type: boolean\n")
      .replace("    secrets:\n", "    with:\n      stale_key: true\n    secrets:\n");
    expect(reconcileOne("platform-bump.yml", BUMP_OLD, consumer).text).toBe(BUMP_OLD);
  });

  test("a caller already matching is byte-identical, with optional keys (deploy-production) left alone", () => {
    const template = fs.readFileSync(path.join(__dirname, "..", "examples", "site", ".github", "workflows", "deploy-production.yml"), "utf8");
    // A site that opted in to the commented-out optional keys.
    const consumer = template.replace(/^(\s*)# (media_archive_bucket: .*)$/m, "$1$2");
    expect(consumer).not.toBe(template);
    const fx = fixture({ "platform-bump.yml": [BUMP_NEW, BUMP_NEW], "deploy-production.yml": [template, consumer] });
    const r = reconcile(fx);
    expect(r.status, out(r)).toBe(0);
    expect(r.stdout).not.toMatch(/^UPDATED/m);
    expect(fx.read("platform-bump.yml")).toBe(BUMP_NEW);
    expect(fx.read("deploy-production.yml")).toBe(consumer);
  });

  test("an added platform_ref takes the job's own uses: ref; a site-identity placeholder is MANUAL", () => {
    const tpl = (withBlock) => `on:\n  workflow_dispatch:\njobs:\n  probe:\n    uses: ${SLUG}/.github/workflows/canary-prod.yml@${V}\n${withBlock}`;
    const pinned = "0123456789abcdef0123456789abcdef01234567";
    const canonical = tpl(`    with:\n      apex: example.com\n      platform_ref: ${V}\n`);
    const consumerRef = tpl("    with:\n      apex: site.test\n").replace(`@${V}`, `@${pinned}`);
    expect(reconcileOne("canary-prod.yml", canonical, consumerRef).text).toBe(
      tpl(`    with:\n      apex: site.test\n      platform_ref: ${pinned}\n`).replace(`@${V}`, `@${pinned}`),
    );

    const lacking = tpl("    with:\n      platform_ref: v0.1.114\n");
    const { r, text } = reconcileOne("canary-prod.yml", canonical, lacking, 3);
    expect(r.stdout).toMatch(/^MANUAL canary-prod\.yml: job probe: the template's `with: apex` is a site-identity placeholder; set it by hand — left unchanged$/m);
    expect(text).toBe(lacking);
  });
});

test.describe("platform-bump reusable — wires the secrets reconcile into the bump commit", () => {
  const run = parseYaml(readWorkflow("platform-bump.yml")).jobs.bump.steps.find((s) => s.id === "bump").run;

  test("fetches the reconciler and the checker it reuses at the NEW ref, with the yaml parser", () => {
    expect(run).toMatch(/contents\/scripts\/reconcile-caller-secrets\.js\?ref=\$LATEST/);
    expect(run).toMatch(/contents\/scripts\/check-platform-pin-consistency\.js\?ref=\$LATEST/);
    expect(run).toMatch(/npm install --prefix "\$SECRETS_TOOLS" --no-save --no-package-lock yaml@2\.9\.1/);
  });

  test("reads each canonical caller at $LATEST and runs before the commit", () => {
    expect(run).toMatch(/examples\/site\/\.github\/workflows\/\$name\?ref=\$LATEST/);
    const at = run.indexOf('node "$SECRETS_TOOLS/scripts/reconcile-caller-secrets.js"');
    expect(at, "the bump step must run the reconciler").toBeGreaterThan(-1);
    expect(at).toBeLessThan(run.indexOf("git commit"));
  });

  test("every outcome reaches the PR body", () => {
    expect(run).toMatch(/SECRETS_NOTE=/);
    expect(run).toMatch(/SEED_NOTE="\$\{SEED_NOTE\}\$\{CONTEXT_NOTE\}\$\{SECRETS_NOTE\}[^"]*"/);
  });
});

// A release can add a key to a caller's top-level `permissions:` (cms-platform
// #1114 added `statuses: read` to the publish-watchdog caller, because a
// reusable job asking for a permission its caller does not grant fails to
// start). pin-consistency compares the block against the template at the
// consumer's OWN pinned ref, so it can only land on the bump commit.
test.describe("reconcile-caller-secrets.js — top-level permissions", () => {
  const withPerms = (perms, tail = "") =>
    `name: Publish watchdog
on:
  workflow_dispatch:

permissions:
${perms}
jobs:
  sweep:
    uses: ${SLUG}/.github/workflows/publish-watchdog.yml@${V}
${tail}`;
  const CANON = withPerms("  contents: read\n  checks: read\n  statuses: read\n  issues: write\n");
  const NAME = "publish-watchdog.yml";

  test("a permission the template gained is added, site comments stay, and pin-consistency then passes", () => {
    const consumer = withPerms("  contents: read\n  # Site note: checks stay read-only.\n  checks: read\n  issues: write\n");
    const fx = fixture({ [NAME]: [CANON, consumer] });
    expectChecker(fx, false, /top-level `permissions`/);
    const r = reconcile(fx);
    expect(r.status, out(r)).toBe(0);
    expect(r.stdout).toMatch(/^UPDATED publish-watchdog\.yml permissions: added statuses$/m);
    expectChecker(fx, true);
    expect(fx.read(NAME)).toContain("  # Site note: checks stay read-only.\n  checks: read\n  statuses: read\n  issues: write\n");
  });

  test("a permission whose level the template changed takes the template's, and a second run is a no-op", () => {
    const consumer = withPerms("  contents: read\n  checks: read\n  statuses: write\n  issues: write\n");
    const { fx, text } = reconcileOne(NAME, CANON, consumer);
    expect(text).toBe(CANON);
    expectIdempotent(fx, NAME, text);
  });

  test("a permission the template dropped is removed", () => {
    const consumer = withPerms("  contents: read\n  checks: read\n  statuses: read\n  issues: write\n  actions: write\n");
    expect(reconcileOne(NAME, CANON, consumer).text).toBe(CANON);
  });
});

// @lane: local — pure-Node unit tests of scripts/audit-repo-settings.js helpers
// against live-captured fixtures; no browser, no network.
// Platform-internal (reads ../scripts + the root repo-settings.yml + the
// e2e/fixtures/repo-settings fixtures by literal path) — registered in
// playwright.config.js PLATFORM_META_SPECS and testIgnore'd on consumer lanes.
/*
 * REGRESSION GUARD for the repo-settings drift audit (#109). The fixtures under
 * e2e/fixtures/repo-settings/ are REAL API responses captured 2026-07-10 (gh api
 * repos/<r> and .../rulesets/<id>; ruleset ids 17169281, 13985217, 15756474,
 * 17032014, 17032043) EXCEPT these, moved to the desired state:
 *   - cms-platform.repo.json: delete_branch_on_merge flipped true;
 *   - BOTH consumers' *.ruleset-feature.json: the #371 required context flipped
 *     from the unpublishable `validate-content` to `editorial / validate-content`
 *     (as-found captures kept as *.ruleset-feature.DRIFTED-as-found-2026-07-10.json,
 *     see test (g));
 *   - jodidaniel.ruleset-main.json: the phase-2 CONVERGED consumer-main shape
 *     (2026-07-22, #172 phase 2; as-found kept as
 *     jodidaniel.ruleset-main.DRIFTED-as-found-2026-07-10.json);
 *   - cms-platform.ruleset-main.json: the required contexts `plugin-validate`
 *     (v0.1.83), `python-unit-tests`, `cfn-lint` and `scan / scan` (#525),
 *     `fixture-e2e` (#527) and `release-review-gate` (#526);
 *   - BOTH consumers' *.ruleset-main.json: `site-verify / site-verify`
 *     (2026-09-01, #377 sequencing step 3 — added only after both consumers
 *     published it on their v0.1.98 bump PRs).
 * Each is the manifest-ahead-of-live shape: live stays BEHIND until a human runs
 * `--fix --yes`. So the anchor test locks the shipped manifest to "zero drift
 * against the phase-2 desired-converged fixtures", and the normalization tests
 * lock the anti-flap rules that keep a daily audit from crying wolf:
 *   - server-assigned keys / rule order / check order never count as drift;
 *   - jodidaniel's org-repo default dismissal_restriction is stripped (a
 *     NON-default value stays drift);
 *   - required_status_checks[].integration_id is allowlist-dropped;
 *   - live-only rule params are informational; unknown top-level ruleset
 *     fields are informational AND flag the ruleset fix-skip (the lossy-PUT
 *     guard);
 *   - the drift fingerprint is order-stable (persistent drift = ONE issue
 *     comment, the run-ids-dedupe analog).
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const acorn = require("acorn");
const walk = require("acorn-walk");
const { test, expect } = require("./base");

// Reuse immutable parsed inputs across cases without serial failure skipping.
test.describe.configure({ mode: "default" });

const SCRIPT_PATH = path.resolve(__dirname, "../scripts/audit-repo-settings.js");
const RISK_PATH = path.resolve(__dirname, "../scripts/repo-settings-write-risk.js");
const MANIFEST_PATH = path.resolve(__dirname, "../repo-settings.yml");
const FIXTURES_DIR = path.join(__dirname, "fixtures", "repo-settings");

const loadScript = () => require(SCRIPT_PATH);
const script = loadScript();
const risk = require(RISK_PATH);

// Only the shipped manifest is immutable across this file. Parse and validate
// it with the real loader once per worker, then clone for each mutation case.
// Temporary manifests below still call script.loadManifest directly.
let shippedManifest;
function loadManifest() {
  shippedManifest ||= script.loadManifest(MANIFEST_PATH);
  return structuredClone(shippedManifest);
}

const fixture = (name) => JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, name), "utf8"));
function fixtureWithout(name, key) {
  const f = fixture(name);
  delete f[key];
  return f;
}

const PLATFORM = "Adam-S-Daniel/cms-platform";
const ADAM = "Adam-S-Daniel/adamdaniel.ai";
const JODI = "jodidaniel/jodidaniel.com";

// repo -> its captured live fixtures.
const LIVE = {
  [PLATFORM]: {
    repo: "cms-platform.repo.json",
    rulesets: [
      "cms-platform.ruleset-main.json",
      // Desired state, not a live capture (security pass 2026-11-30): replace
      // it with one once an operator's `--fix --yes` has created the ruleset.
      "cms-platform.ruleset-release-tags.json",
      // Desired state too (issue 1331 follow-up), until a live capture.
      "cms-platform.ruleset-release-tag-creation.json",
    ],
  },
  [ADAM]: {
    repo: "adamdaniel.repo.json",
    rulesets: ["adamdaniel.ruleset-main.json", "adamdaniel.ruleset-feature.json"],
  },
  [JODI]: {
    repo: "jodidaniel.repo.json",
    rulesets: [
      "jodidaniel.ruleset-main.json",
      "jodidaniel.ruleset-feature.json",
      // Desired converged state, not a live capture: replace it with one once
      // an operator's `--fix --yes` has created the ruleset.
      "jodidaniel.ruleset-persistent.json",
    ],
  },
};

// The platform's release-tags ruleset as the manifest declares it, for the
// cases below that build cms-platform's live ruleset list by hand.
const platformTags = () => fixture("cms-platform.ruleset-release-tags.json");
const platformTagCreation = () => fixture("cms-platform.ruleset-release-tag-creation.json");

// repo -> its captured live Actions-permissions fixtures (GET
// actions/permissions + GET .../fork-pr-contributor-approval, 2026-07-13;
// GET .../actions/permissions/workflow, 2026-10-23 for #868 — CONVERGED,
// unlike the two as-found 2026-07-13 captures).
function actionsFixtures(repo) {
  const p = LIVE[repo].repo.replace(/\.repo\.json$/, "");
  return {
    permissions: `${p}.actions-permissions.json`,
    fork: `${p}.fork-pr-approval.json`,
    workflow: `${p}.workflow-permissions.json`,
  };
}

// The repo MERGE-SETTING keys GitHub gates behind the CONTENTS permission
// (read+write) — ENTIRELY ABSENT from the repo object a correctly read-only
// Administration:Read PAT returns (verified empirically). The degraded-path
// tests remove exactly these to simulate a CI read token.
const CONTENTS_GATED_KEYS = [
  "delete_branch_on_merge",
  "allow_squash_merge",
  "allow_merge_commit",
  "allow_rebase_merge",
  "allow_auto_merge",
  "allow_update_branch",
  "use_squash_pr_title_as_default",
  "squash_merge_commit_title",
  "squash_merge_commit_message",
  "merge_commit_title",
  "merge_commit_message",
];
function degradedRepo(extra = {}) {
  const r = { ...fixture("cms-platform.repo.json"), ...extra };
  for (const k of CONTENTS_GATED_KEYS) delete r[k];
  return r;
}

// A fake `ghApi(endpoint, opts)` for the fetch-PATH tests (fetchLive /
// fetchActionsPermissions take an injectable `api`, defaulting to the real
// gh-backed one). `routes` maps an EXACT endpoint string to a JS value
// (JSON-stringified back, mirroring gh's stdout) or to a function whose return
// value is used VERBATIM (an empty string simulates a 204) or that THROWS.
function fakeApi(routes) {
  return (endpoint) => {
    if (!(endpoint in routes)) throw new Error(`fakeApi: unrouted endpoint ${endpoint}`);
    const resp = routes[endpoint];
    if (typeof resp === "function") return resp(); // negative cases throw here
    return JSON.stringify(resp);
  };
}
// A route that fails the way gh does: .message/.stderr mimic an HTTP failure.
const ghError = (message, stderr) => () => {
  const e = new Error(message);
  if (stderr !== undefined) e.stderr = stderr;
  throw e;
};
const HTTP_403 = "gh: HTTP 403 Resource not accessible by personal access token";

// The three Actions-permissions GET routes, from a repo's captures...
function actionsRoutes(repo) {
  const f = actionsFixtures(repo);
  return {
    [`repos/${repo}/actions/permissions`]: fixture(f.permissions),
    [`repos/${repo}/actions/permissions/fork-pr-contributor-approval`]: fixture(f.fork),
    [`repos/${repo}/actions/permissions/workflow`]: fixture(f.workflow),
  };
}
// ...plus the repo object and an empty ruleset list: every route fetchLive needs.
const fetchLiveRoutes = (repo) => ({
  [`repos/${repo}`]: fixture(LIVE[repo].repo),
  [`repos/${repo}/rulesets?per_page=100`]: [],
  ...actionsRoutes(repo),
});

// Runs fn, asserting it does not throw, and returns its result.
function noThrow(fn) {
  let out;
  expect(() => {
    out = fn();
  }).not.toThrow();
  return out;
}

// console.log lines printed while fn runs.
function captureLog(fn) {
  const lines = [];
  const orig = console.log;
  console.log = (...args) => lines.push(args.join(" "));
  try {
    fn();
  } finally {
    console.log = orig;
  }
  return lines;
}

// Build the fetchLive-shaped { permissions, forkApproval, workflow } bundle
// from the captures; `mutate.permissions` / `mutate.forkApproval` /
// `mutate.workflow` override for the negative cases (e.g. a {skipped:true}
// private-repo fork endpoint).
function liveActions(repo, mutate = {}) {
  const f = actionsFixtures(repo);
  return {
    permissions: { ...fixture(f.permissions), ...(mutate.permissions || {}) },
    forkApproval: mutate.forkApproval || fixture(f.fork),
    workflow: { ...fixture(f.workflow), ...(mutate.workflow || {}) },
  };
}
// The actions bundle already at the desired baseline.
const convergedActions = (repo) =>
  liveActions(repo, {
    forkApproval: { approval_policy: "all_external_contributors" },
    permissions: { sha_pinning_required: true },
  });

function diffAgainstFixtures(manifest, repo, mutate = {}) {
  const live = LIVE[repo];
  const liveRepo = { ...fixture(live.repo), ...(mutate.repo || {}) };
  const liveRulesets = (mutate.rulesets || live.rulesets.map(fixture)).map((r) =>
    structuredClone(r),
  );
  return {
    repo,
    ...diffRepo(manifest, repo, liveRepo, liveRulesets),
    liveRepo,
    liveRulesets,
  };
}
function diffRepo(manifest, repo, liveRepo, liveRulesets) {
  return script.diffRepo({
    repo,
    desiredSettings: script.effectiveSettings(manifest, repo),
    desiredRulesets: script.desiredRulesets(manifest, repo),
    liveRepo,
    liveRulesets,
  });
}

// diffRuleset of a live ruleset body against a manifest ruleset_library entry.
function diffLibraryRuleset(manifest, repo, name, libraryKey, live) {
  const { projected } = script.normalizeRuleset(live);
  const desired = script.sortRuleset({ name, ...manifest.ruleset_library[libraryKey] });
  const findings = [];
  const informational = [];
  script.diffRuleset(repo, name, projected, desired, findings, informational);
  return { findings, informational };
}

// diffActionsPermissions into fresh arrays; `desired` defaults to the manifest's.
function diffActions(manifest, repo, live, desired) {
  const findings = [];
  const informational = [];
  desired ??= script.effectiveActionsPermissions(manifest, repo);
  script.diffActionsPermissions(repo, desired, live, findings, informational);
  return { findings, informational };
}

// diffEnvironments into fresh arrays.
function diffEnv(repo, desired, liveEnvs) {
  const findings = [];
  const informational = [];
  script.diffEnvironments(repo, desired, liveEnvs, findings, informational);
  return { findings, informational };
}

// diffSecurityAnalysis into fresh arrays.
function diffSecurity(repo, desired, live) {
  const findings = [];
  const informational = [];
  script.diffSecurityAnalysis(repo, desired, live, findings, informational);
  return { findings, informational };
}

// buildFixPlan over ONE scan; unset scan fields default to empty.
const planOne = (manifest, scan) =>
  script.buildFixPlan(manifest, [
    { informational: [], liveRepo: {}, liveRulesets: [], ...scan },
  ]);

// A temporary manifest file with these lines (plus a trailing newline).
function writeManifest(lines) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cms-env-manifest-"));
  const file = path.join(dir, "repo-settings.yml");
  fs.writeFileSync(file, [...lines, ""].join("\n"));
  return file;
}
const ENV_HEAD = ["version: 1", "repos:", "  Owner/Repo:", "    environments:", "      staging:"];

test.describe("audit-repo-settings.js — pure helpers vs live-captured fixtures", () => {
  test("importing never runs the CLI (require.main guard)", () => {
    // Would exec gh / process.exit if the CLI ran (no gh auth in the lint lane).
    expect(() => loadScript()).not.toThrow();
  });

  test("per-owner read-token env names (owner slug: non-alnum -> _)", () => {
    const { ownerSlug, tokenEnvName } = script;
    expect(ownerSlug("Adam-S-Daniel")).toBe("ADAM_S_DANIEL");
    expect(ownerSlug("jodidaniel")).toBe("JODIDANIEL");
    expect(tokenEnvName("Adam-S-Daniel")).toBe("REPO_SETTINGS_READ_ADAM_S_DANIEL");
    expect(tokenEnvName("jodidaniel")).toBe("REPO_SETTINGS_READ_JODIDANIEL");
  });

  test("ANCHOR: the shipped manifest is ZERO-drift against the fixtures (2026-07-22 phase-2 desired state)", () => {
    // Since #172 phase 2 (2026-07-22) the manifest + fixtures encode the
    // DESIRED CONVERGED state, not a pure as-found capture (the as-found
    // DRIFTED jodidaniel main capture is diffed in test (d)). If this fails,
    // the manifest or the fixtures/normalization regressed — NOT the live
    // repos (this is a fixture-vs-manifest lock, not a live comparison).
    const manifest = loadManifest();
    for (const repo of Object.keys(LIVE)) {
      const { findings, informational } = diffAgainstFixtures(manifest, repo);
      expect(findings, `${repo}: expected zero drift, got ${JSON.stringify(findings)}`).toEqual(
        [],
      );
      expect(
        informational,
        `${repo}: expected zero informational lines (anti-flap normalization ` +
          `should absorb ALL live noise), got ${JSON.stringify(informational)}`,
      ).toEqual([]);
    }
  });

  test("READ-ONLY RULESETS: omitted bypass_actors on every fixture repo is UNVERIFIABLE, never fabricated drift or a write", () => {
    const manifest = loadManifest();
    const scans = Object.entries(LIVE).map(([repo, live]) =>
      diffAgainstFixtures(manifest, repo, {
        rulesets: live.rulesets.map((f) => fixtureWithout(f, "bypass_actors")),
      }),
    );

    expect(scans.flatMap((scan) => scan.findings)).toEqual([]);
    const informationals = scans.flatMap((scan) => scan.informational);
    // One per fixture ruleset: the count follows LIVE rather than a literal.
    expect(informationals).toHaveLength(Object.values(LIVE).flatMap((live) => live.rulesets).length);
    expect(
      informationals.every(
        (item) =>
          item.kind === "ruleset-field-not-visible" &&
          item.field === "bypass_actors" &&
          item.fixSkip !== true,
      ),
    ).toBe(true);

    const plan = script.buildFixPlan(manifest, scans);
    const classification = risk.classifyPlan(plan);
    expect(plan).toEqual([]);
    expect(classification.writes).toEqual([]);
    expect(classification.gated).toEqual([]);
  });

  test("READ-ONLY RULESETS: hidden bypass plus a visible required-check delta plans that delta and gates the full PUT as unverifiable", () => {
    const manifest = loadManifest();
    const feature = fixtureWithout("adamdaniel.ruleset-feature.json", "bypass_actors");
    feature.rules.find(
      (rule) => rule.type === "required_status_checks",
    ).parameters.required_status_checks = [];

    const scan = diffAgainstFixtures(manifest, ADAM, {
      rulesets: [fixture("adamdaniel.ruleset-main.json"), feature],
    });
    expect(scan.findings.map((finding) => finding.facet)).toEqual([
      "rule:required_status_checks.required_status_checks",
    ]);
    expect(scan.informational).toContainEqual(
      expect.objectContaining({
        repo: ADAM,
        kind: "ruleset-field-not-visible",
        ruleset: "cms-feature-branches",
        field: "bypass_actors",
      }),
    );

    const plan = script.buildFixPlan(manifest, [scan]);
    expect(plan[0].skipped).toEqual([]);
    expect(plan[0].puts).toHaveLength(1);
    expect(plan[0].puts[0].changes).toEqual([
      {
        facet: "rule:required_status_checks.required_status_checks",
        live: [],
        desired: [{ context: "editorial / validate-content" }],
      },
    ]);
    expect(plan[0].puts[0].live).not.toHaveProperty("bypass_actors");

    const classification = risk.classifyPlan(plan);
    expect(classification.writes).toHaveLength(1);
    expect(classification.gated).toHaveLength(1);
    expect(classification.gated[0].reason).toContain("cannot verify live bypass_actors");
  });

  test("READ-ONLY RULESETS: null bypass_actors is malformed and remains unknown", () => {
    const main = fixture("cms-platform.ruleset-main.json");
    main.bypass_actors = null;
    const scan = diffAgainstFixtures(loadManifest(), PLATFORM, {
      rulesets: [main, ...LIVE[PLATFORM].rulesets.slice(1).map(fixture)],
    });

    expect(scan.findings).toEqual([]);
    expect(scan.informational).toContainEqual(
      expect.objectContaining({
        repo: PLATFORM,
        kind: "ruleset-field-not-visible",
        ruleset: "main",
        field: "bypass_actors",
      }),
    );
    expect(script.normalizeRuleset(main).projected.bypass_actors).toBeNull();
  });

  test("(a) jodidaniel feature ruleset vs the SHARED library entry is clean (default dismissal_restriction stripped)", () => {
    const live = fixture("jodidaniel.ruleset-feature.json");
    // The org-repo-only decoration is present in the capture...
    const pr = live.rules.find((r) => r.type === "pull_request");
    expect(pr.parameters.dismissal_restriction).toEqual({ enabled: false, allowed_actors: [] });
    // ...and both consumers resolve the SAME library entry cleanly.
    expect(script.normalizeRuleset(live).unknownKeys).toEqual([]);
    const { findings, informational } = diffLibraryRuleset(
      loadManifest(),
      JODI,
      "cms-feature-branches",
      "cms-feature-branches",
      live,
    );
    expect(findings).toEqual([]);
    expect(informational).toEqual([]);
  });

  test("(b) rule order / check order / server keys never count as drift", () => {
    const shuffled = fixture("adamdaniel.ruleset-main.json");
    shuffled.rules.reverse();
    const rsc = shuffled.rules.find((r) => r.type === "required_status_checks");
    rsc.parameters.required_status_checks.reverse();
    shuffled.updated_at = "2099-01-01T00:00:00Z"; // server keys are stripped
    shuffled.current_user_can_bypass = "always";
    const { findings, informational } = diffAgainstFixtures(loadManifest(), ADAM, {
      rulesets: [shuffled, fixture("adamdaniel.ruleset-feature.json")],
    });
    expect(findings).toEqual([]);
    expect(informational).toEqual([]);
  });

  test("(c) a delete_branch_on_merge flip IS detected (the motivating incident)", () => {
    // Since #172 phase 2 (2026-07-22) the manifest desires true (the fleet
    // default the platform repo now inherits, having dropped its false
    // override) — so the flip this test locks is a live regression BACK to
    // false, not the other direction.
    const { findings } = diffAgainstFixtures(loadManifest(), PLATFORM, {
      repo: { delete_branch_on_merge: false }, // manifest says true (phase-2 desired)
    });
    expect(findings).toEqual([
      {
        repo: PLATFORM,
        kind: "flag-drift",
        key: "delete_branch_on_merge",
        live: false,
        desired: true,
        manualOnly: false,
      },
    ]);
  });

  test("(d) jodidaniel main vs consumer-main = EXACTLY the 5 known skew findings", () => {
    // The historical drift corpus locking the skew detection: missing
    // required_status_checks, missing non_fast_forward, admin bypass. #172
    // phase 2 (2026-07-22) converged jodidaniel main onto consumer-main and
    // deleted the DRIFTED library entry, but this test still diffs the
    // AS-FOUND capture (now DRIFTED-as-found-2026-07-10.json) against the
    // surviving manifest.ruleset_library["consumer-main"] entry, so the
    // regression lock stands unchanged.
    //
    // `rule:pull_request` is the FOURTH, and it is the corpus doing its job
    // rather than a regression: the 2026-07-10 capture predates dropping
    // `rebase` from consumer-main's allowed_merge_methods. The as-found file is
    // deliberately NOT re-captured — an as-found corpus that gets edited every
    // time desired state moves stops being evidence.
    //
    // `…require_extra_approval_for_unattributed_changes` is the FIFTH, by that
    // same rule (#313). GitHub added that pull_request parameter after this
    // capture was taken, and it is now `true` live on all five rulesets across
    // all three repos (measured 2026-08-27), so the manifest declares it —
    // leaving it UNDECLARED is what made every PUT lossy and got the `main`
    // ruleset fix-skipped for eleven days. The CURRENT fixtures were
    // re-captured for that field; this one was not.
    const { findings } = diffLibraryRuleset(
      loadManifest(),
      JODI,
      "main",
      "consumer-main",
      fixture("jodidaniel.ruleset-main.DRIFTED-as-found-2026-07-10.json"),
    );
    expect(findings.map((f) => f.facet).sort()).toEqual([
      "bypass_actors",
      "rule:non_fast_forward",
      "rule:pull_request.allowed_merge_methods",
      "rule:pull_request.require_extra_approval_for_unattributed_changes",
      "rule:required_status_checks",
    ]);
    expect(findings.length).toBe(5);
  });

  // #371. The as-found captures are the EVIDENCE that the defect was live on
  // both consumers, not merely latent in the manifest — so they are kept, and
  // diffed, rather than quietly overwritten (same rule as (d)).
  //
  // What they show: `cms-feature-branches` required the context
  // `validate-content`, which nothing publishes. A consumer's thin caller
  // declares job id `editorial` and `uses:` the platform reusable whose job id
  // is `validate-content`, so GitHub reports `editorial / validate-content`. A
  // required context that never reports never goes green and a branch ruleset
  // does not time out, so every PR onto `cms/**`, `claude/**`, `feat/**`, … was
  // permanently `mergeable_state: blocked` — an editor publishing from a
  // PR-preview admin got every success signal and no merge, ever. Measured on
  // jodidaniel.com#233. Only an admin's `bypass_actors` entry ever moved one,
  // which is why it went unnoticed.
  test("(g) the as-found feature rulesets carry EXACTLY the #371 required-context skew", () => {
    const manifest = loadManifest();
    for (const [repo, file] of [
      [ADAM, "adamdaniel.ruleset-feature.DRIFTED-as-found-2026-07-10.json"],
      [JODI, "jodidaniel.ruleset-feature.DRIFTED-as-found-2026-07-10.json"],
    ]) {
      const asFound = fixture(file);
      expect(
        asFound.rules.find((r) => r.type === "required_status_checks").parameters
          .required_status_checks,
        `${file} must preserve the unpublishable context as captured`,
      ).toEqual([{ context: "validate-content" }]);
      const name = "cms-feature-branches";
      const { findings } = diffLibraryRuleset(manifest, repo, name, name, asFound);
      expect(
        findings.map((f) => f.facet),
        `${repo}: the as-found capture must differ from the fixed manifest in exactly one facet`,
      ).toEqual(["rule:required_status_checks.required_status_checks"]);
    }
  });

  test("(e) an unmanaged live ruleset is detected (and never auto-deleted)", () => {
    const manifest = loadManifest();
    const stray = fixture("adamdaniel.ruleset-feature.json"); // not declared for the platform repo
    const { findings, liveRepo, liveRulesets } = diffAgainstFixtures(manifest, PLATFORM, {
      rulesets: [fixture("cms-platform.ruleset-main.json"), platformTags(), platformTagCreation(), stray],
    });
    expect(findings).toEqual([
      { repo: PLATFORM, kind: "ruleset-unmanaged", ruleset: "cms-feature-branches", id: stray.id },
    ]);
    // ...and --fix's plan only ever REPORTS it — no delete call is planned.
    const plan = planOne(manifest, { repo: PLATFORM, findings, liveRepo, liveRulesets });
    expect(plan[0].unmanaged).toEqual(["cms-feature-branches"]);
    expect(plan[0].puts).toEqual([]);
    expect(plan[0].posts).toEqual([]);
  });

  test("(f) a live-only rule-parameter key is INFORMATIONAL, not drift", () => {
    const live = fixture("adamdaniel.ruleset-main.json");
    live.rules.find((r) => r.type === "pull_request").parameters.some_future_param = 7;
    const { findings, informational } = diffAgainstFixtures(loadManifest(), ADAM, {
      rulesets: [live, fixture("adamdaniel.ruleset-feature.json")],
    });
    expect(findings).toEqual([]);
    expect(informational).toEqual([
      {
        repo: ADAM,
        kind: "rule-param-extra",
        ruleset: "main",
        rule: "pull_request",
        key: "some_future_param",
        // #313: the VALUE rides along. Naming only the KEY is what forced a
        // hand-read of the live ruleset to find out whether the undeclared
        // parameter was a real protection or GitHub's inert default.
        value: 7,
        fixSkip: true,
      },
    ]);
  });

  test("a NON-default dismissal_restriction is drift (only the default is noise)", () => {
    const live = fixture("jodidaniel.ruleset-main.json");
    live.rules.find((r) => r.type === "pull_request").parameters.dismissal_restriction = {
      enabled: true,
      allowed_actors: [{ actor_id: 5, actor_type: "RepositoryRole" }],
    };
    const { findings } = diffAgainstFixtures(loadManifest(), JODI, {
      rulesets: [live, fixture("jodidaniel.ruleset-feature.json")],
    });
    expect(findings.map((f) => f.facet)).toEqual(["rule:pull_request.dismissal_restriction"]);
  });

  test("(g) the drift fingerprint is order-stable and change-sensitive", () => {
    const { fingerprint } = script;
    const f1 = { repo: "o/r", kind: "flag-drift", key: "has_wiki", live: true, desired: false };
    const f2 = { repo: "o/r", kind: "ruleset-unmanaged", ruleset: "stray" };
    expect(fingerprint([f1, f2])).toBe(fingerprint([f2, f1]));
    expect(fingerprint([f1, f2])).not.toBe(fingerprint([f1]));
    expect(fingerprint([f1])).not.toBe(fingerprint([{ ...f1, live: false, desired: true }]));
    expect(fingerprint([])).toBe(fingerprint([]));
  });

  test("(h) an unknown non-allowlisted ruleset field -> ruleset-unknown-field + fix-skip (the lossy-PUT guard)", () => {
    const manifest = loadManifest();
    const live = fixture("cms-platform.ruleset-main.json");
    live.push_allowances = ["something-the-api-grew"]; // unknown top-level field
    live.enforcement = "disabled"; // AND a real drift on the same ruleset
    const scan = diffAgainstFixtures(manifest, PLATFORM, { rulesets: [live] });
    expect(scan.informational).toEqual([
      {
        repo: PLATFORM,
        kind: "ruleset-unknown-field",
        ruleset: "main",
        key: "push_allowances",
        fixSkip: true,
      },
    ]);
    expect(scan.findings.map((f) => f.facet)).toEqual(["enforcement"]);
    // --fix must SKIP the ruleset: a manifest-built PUT would drop the field.
    const plan = script.buildFixPlan(manifest, [scan]);
    expect(plan[0].skipped).toEqual(["main"]);
    expect(plan[0].puts).toEqual([]);
  });

  test("buildFixPlan: drifted keys only, manual-only keys refused, PUT carries the full library body", () => {
    const manifest = loadManifest();
    const scan = diffAgainstFixtures(manifest, PLATFORM, {
      // manifest desires true (phase-2 converged) — mutate live to false so
      // this still exercises a real delete_branch_on_merge drift.
      repo: { delete_branch_on_merge: false, default_branch: "master" },
      rulesets: [{ ...fixture("cms-platform.ruleset-main.json"), enforcement: "evaluate" }],
    });
    const plan = script.buildFixPlan(manifest, [scan]);
    expect(plan.length).toBe(1);
    // Only the drifted, non-forbidden key is PATCHed — never the full flag set.
    expect(plan[0].patchBody).toEqual({ delete_branch_on_merge: true });
    // default_branch drift is audited but NEVER PATCHed (FIX_FORBIDDEN_KEYS).
    expect(script.FIX_FORBIDDEN_KEYS).toContain("default_branch");
    expect(plan[0].manualOnly).toEqual(["default_branch"]);
    // The drifted ruleset is PUT by live id with the full manifest body.
    expect(plan[0].puts.length).toBe(1);
    expect(plan[0].puts[0].id).toBe(17169281);
    expect(plan[0].puts[0].body.name).toBe("main");
    expect(plan[0].puts[0].body.enforcement).toBe("active");
    expect(plan[0].puts[0].body.rules.length).toBe(4);
  });

  test("buildFixPlan is EMPTY on a clean scan (the --fix plan-mode proof)", () => {
    const manifest = loadManifest();
    const results = Object.keys(LIVE).map((repo) => diffAgainstFixtures(manifest, repo));
    expect(script.buildFixPlan(manifest, results)).toEqual([]);
  });

  test("issue plumbing: stable marker, fingerprint block roundtrip, ratify-or-revert playbook", () => {
    const findings = [
      { repo: "o/r", kind: "flag-drift", key: "has_wiki", live: true, desired: false, manualOnly: false },
    ];
    const reported = (text) =>
      script.extractReportedFingerprints([text]).has(script.fingerprint(findings));
    const args = { findings, informational: [], nowIso: "2026-07-11T00:00:00Z" };
    expect(script.MARKER).toBe("<!-- repo-settings-drift-audit -->");
    const body = script.buildIssueBody(args);
    expect(body.startsWith(script.MARKER)).toBe(true);
    expect(reported(body)).toBe(true);
    expect(body).toMatch(/RATIFY/);
    expect(body).toMatch(/REVERT/);
    expect(body).toMatch(/--fix/);
    expect(reported(script.buildComment(args))).toBe(true);
    // A hand-edited comment without a block never poisons the dedupe.
    expect(script.extractReportedFingerprints(["no block here", null]).size).toBe(0);
  });

  test("CLI refuses --issue + --repo (a clean subset must never auto-close the global alert)", () => {
    // runIssueLifecycle treats findings.length===0 as a GLOBALLY-clean scan and
    // closes the tracking issue; scoping the scan with --repo would let a clean
    // subset retire the alert while another managed repo is still drifted. The
    // guard fires on args alone — before any manifest load / gh call — so this
    // asserts exit!=0 + the precise message with no network.
    const res = spawnSync(process.execPath, [SCRIPT_PATH, "--issue", "--repo", PLATFORM], {
      encoding: "utf8",
    });
    expect(res.status, `stdout:\n${res.stdout}\nstderr:\n${res.stderr}`).not.toBe(0);
    expect(res.stderr).toMatch(/--issue audits ALL managed repos/);
    expect(res.stderr).toMatch(/drop --repo/);
  });

  // ── Actions-permissions surface (#109 extension) ──────────────────────────
  // A THIRD managed surface (two standalone GET/PUT endpoints, NOT
  // repos/{owner}/{repo}) — sha_pinning_required + fork-PR approval_policy.
  // Unlike the flags/rulesets ANCHOR, the desired baseline INTENTIONALLY
  // differs from the 2026-07-13 captures: enforcing it is the whole point, so
  // these tests lock the EXACT as-found drift a `--fix` will correct.
  test("(i) actions permissions drift EXACTLY to the desired baseline on every repo", () => {
    const manifest = loadManifest();
    // cms-platform: sha_pinning false->true AND fork first_time->all_external.
    // consumers: sha already true, only the fork policy drifts.
    const expectByRepo = {
      [PLATFORM]: ["approval_policy", "sha_pinning_required"],
      [ADAM]: ["approval_policy"],
      [JODI]: ["approval_policy"],
    };
    for (const repo of Object.keys(LIVE)) {
      const { findings, informational } = diffActions(manifest, repo, liveActions(repo));
      expect(findings.map((f) => f.key).sort(), `${repo}: ${JSON.stringify(findings)}`).toEqual(
        expectByRepo[repo],
      );
      expect(findings.every((f) => f.kind === "actions-permission-drift")).toBe(true);
      expect(informational).toEqual([]);
    }
  });

  test("(j) sha_pinning_required drift is endpoint-tagged (the actions/permissions surface)", () => {
    const { findings } = diffActions(loadManifest(), PLATFORM, liveActions(PLATFORM));
    expect(findings.find((f) => f.key === "sha_pinning_required")).toEqual({
      repo: PLATFORM,
      kind: "actions-permission-drift",
      key: "sha_pinning_required",
      endpoint: "actions/permissions",
      live: false,
      desired: true,
    });
    expect(findings.find((f) => f.key === "approval_policy").endpoint).toBe(
      "actions/permissions/fork-pr-contributor-approval",
    );
  });

  test("(k) a private-repo fork-approval 422 is an operational SKIP, never drift", () => {
    // GUARD: the fork endpoint 422s on a PRIVATE repo. fetchLive marks it
    // {skipped:true}; the diff must emit an informational line and NO
    // approval_policy finding, while sha_pinning_required still diffs normally.
    const live = liveActions(ADAM, {
      permissions: { sha_pinning_required: false }, // force a sha drift too
      forkApproval: { skipped: true, reason: "private-repo 422" },
    });
    const { findings, informational } = diffActions(loadManifest(), ADAM, live);
    expect(findings.map((f) => f.key)).toEqual(["sha_pinning_required"]);
    expect(informational).toEqual([
      {
        repo: ADAM,
        kind: "actions-permission-skipped",
        key: "approval_policy",
        endpoint: "actions/permissions/fork-pr-contributor-approval",
        reason: "private-repo 422",
        fixSkip: true,
      },
    ]);
  });

  test("(l) buildFixPlan: sha PUT ECHOES enabled+allowed_actions; fork PUT sets approval_policy", () => {
    const manifest = loadManifest();
    const liveAP = liveActions(PLATFORM); // sha:false, fork:first_time_contributors
    const plan = planOne(manifest, {
      repo: PLATFORM,
      ...diffActions(manifest, PLATFORM, liveAP),
      liveRepo: fixture("cms-platform.repo.json"),
      liveRulesets: [fixture("cms-platform.ruleset-main.json")],
      liveActionsPermissions: liveAP,
    });
    expect(plan.length).toBe(1);
    // Actions PUTs never leak into the flag PATCH body (separate surface).
    expect(plan[0].patchBody).toEqual({});
    const sha = plan[0].actionsPuts.find((p) => p.key === "sha_pinning_required");
    expect(sha.endpoint).toBe(`repos/${PLATFORM}/actions/permissions`);
    // The live enabled + allowed_actions are echoed back so the PUT can't
    // disable Actions or narrow the allowed-actions policy.
    expect(sha.body).toEqual({ enabled: true, allowed_actions: "all", sha_pinning_required: true });
    const fork = plan[0].actionsPuts.find((p) => p.key === "approval_policy");
    expect(fork.endpoint).toBe(
      `repos/${PLATFORM}/actions/permissions/fork-pr-contributor-approval`,
    );
    expect(fork.body).toEqual({ approval_policy: "all_external_contributors" });
  });

  test("(m) a repo already at the desired actions baseline yields NO actions findings", () => {
    // Prove the diff is genuinely two-sided: feed live values that equal the
    // manifest and expect zero drift (the anti-false-positive proof).
    const { findings, informational } = diffActions(loadManifest(), ADAM, convergedActions(ADAM));
    expect(findings).toEqual([]);
    expect(informational).toEqual([]);
  });

  // ── GITHUB_TOKEN workflow defaults (#868) ─────────────────────────────────
  // default_workflow_permissions + can_approve_pull_request_reviews share ONE
  // endpoint (actions/permissions/workflow). Unlike the two 2026-07-13
  // captures above, these fixtures are CONVERGED (read/false on all three).
  const WORKFLOW_KEYS = ["can_approve_pull_request_reviews", "default_workflow_permissions"];
  const BOTH_WORKFLOW_DRIFTED = {
    workflow: { default_workflow_permissions: "write", can_approve_pull_request_reviews: true },
  };
  function workflowFindings(manifest, repo, mutate) {
    const { findings, informational } = diffActions(manifest, repo, liveActions(repo, mutate));
    return {
      findings: findings.filter((f) => WORKFLOW_KEYS.includes(f.key)),
      all: findings,
      informational,
    };
  }

  test("(m2) workflow permissions: the converged captures show ZERO drift on all three repos", () => {
    const manifest = loadManifest();
    for (const repo of Object.keys(LIVE)) {
      const { findings, informational } = workflowFindings(manifest, repo);
      expect(findings, `${repo}: ${JSON.stringify(findings)}`).toEqual([]);
      expect(informational).toEqual([]);
    }
  });

  test("(m3) workflow permissions: `write` / `true` live is drift, endpoint-tagged, on every repo", () => {
    const manifest = loadManifest();
    const drift = (repo, key, live, desired) => ({
      repo,
      kind: "actions-permission-drift",
      key,
      endpoint: "actions/permissions/workflow",
      live,
      desired,
    });
    for (const repo of Object.keys(LIVE)) {
      expect(workflowFindings(manifest, repo, BOTH_WORKFLOW_DRIFTED).findings).toEqual([
        drift(repo, "default_workflow_permissions", "write", "read"),
        drift(repo, "can_approve_pull_request_reviews", true, false),
      ]);
    }
    // Each key is diffed on its own: drifting only one reports only that one.
    for (const [key, value] of [
      ["can_approve_pull_request_reviews", true],
      ["default_workflow_permissions", "write"],
    ]) {
      expect(
        workflowFindings(manifest, ADAM, { workflow: { [key]: value } }).findings.map((f) => f.key),
      ).toEqual([key]);
    }
  });

  // Every actionsPut of a fix plan over these findings.
  function actionsPuts(manifest, repo, findings, liveAP) {
    const plan = planOne(manifest, {
      repo,
      findings,
      liveRepo: fixture(LIVE[repo].repo),
      liveRulesets: LIVE[repo].rulesets.map(fixture),
      liveActionsPermissions: liveAP,
    });
    expect(plan.length).toBe(1);
    return plan[0].actionsPuts;
  }
  // ...only the workflow-endpoint ones, over this mutation's findings.
  const workflowPlan = (manifest, repo, mutate) => {
    const { all, informational } = workflowFindings(manifest, repo, mutate);
    expect(informational).toEqual([]);
    return actionsPuts(manifest, repo, all, liveActions(repo, mutate)).filter((p) =>
      p.endpoint.endsWith("/actions/permissions/workflow"),
    );
  };

  test("(m4) --fix plan: ONE workflow PUT carrying BOTH fields, echoing the live value of the undrifted one", () => {
    const manifest = loadManifest();
    const repo = JODI;
    const onlyApprovePut = (echoed) => [
      {
        endpoint: `repos/${repo}/actions/permissions/workflow`,
        keys: ["can_approve_pull_request_reviews"],
        liveByKey: { can_approve_pull_request_reviews: true },
        body: {
          default_workflow_permissions: echoed, // echoed live
          can_approve_pull_request_reviews: false, // desired
        },
      },
    ];
    // Only can_approve drifts; default_workflow_permissions is echoed.
    expect(
      workflowPlan(manifest, repo, { workflow: { can_approve_pull_request_reviews: true } }),
    ).toEqual(onlyApprovePut("read"));

    // The echo is the LIVE value, not the manifest's: desired here names only
    // can_approve, so an undiffed live `write` must travel back as `write`.
    const liveAP = liveActions(repo, BOTH_WORKFLOW_DRIFTED);
    const { findings } = diffActions(manifest, repo, liveAP, {
      can_approve_pull_request_reviews: false,
    });
    expect(actionsPuts(manifest, repo, findings, liveAP)).toEqual(onlyApprovePut("write"));

    // Both drifted: still ONE PUT, both desired values.
    const both = workflowPlan(manifest, repo, BOTH_WORKFLOW_DRIFTED);
    expect(both.length).toBe(1);
    expect(both[0].keys).toEqual(["default_workflow_permissions", "can_approve_pull_request_reviews"]);
    expect(both[0].body).toEqual({
      default_workflow_permissions: "read",
      can_approve_pull_request_reviews: false,
    });

    // Converged: no workflow PUT at all.
    expect(workflowPlan(manifest, repo)).toEqual([]);
  });

  test("(m5) the write-risk classifier sees one write per DRIFTED workflow key, never the echoed one, and fails closed on them", () => {
    const c = risk.classifyPlan([
      {
        repo: "o/r",
        actionsPuts: [
          {
            endpoint: "repos/o/r/actions/permissions/workflow",
            keys: ["can_approve_pull_request_reviews"],
            liveByKey: { can_approve_pull_request_reviews: true },
            body: { default_workflow_permissions: "read", can_approve_pull_request_reviews: false },
          },
        ],
      },
    ]);
    expect(c.writes).toEqual([
      {
        repo: "o/r",
        kind: "actions-permission",
        key: "can_approve_pull_request_reviews",
        live: true,
        desired: false,
      },
    ]);
    // Not on the non-weakening allowlist, so a human approves it.
    expect(c.gated.map((w) => w.key)).toEqual(["can_approve_pull_request_reviews"]);
  });

  test("(m6) fetchActionsPermissions: a malformed workflow-permissions response is an OPERATIONAL failure, never drift", () => {
    const repo = PLATFORM;
    const endpoint = `repos/${repo}/actions/permissions/workflow`;
    const fetchWith = (route) =>
      script.fetchActionsPermissions(repo, null, fakeApi({ ...actionsRoutes(repo), [endpoint]: route }));
    const malformed = [
      { message: "Not Found" },
      { default_workflow_permissions: "read" },
      { can_approve_pull_request_reviews: false },
      { default_workflow_permissions: 1, can_approve_pull_request_reviews: false },
      { default_workflow_permissions: "read", can_approve_pull_request_reviews: "false" },
      null,
    ];
    for (const body of malformed) {
      expect(() => fetchWith(body), JSON.stringify(body)).toThrow(
        /actions\/permissions\/workflow response lacks/,
      );
    }
    // A hard error on the endpoint propagates (no skip case here).
    expect(() => fetchWith(ghError("gh: HTTP 403 Resource not accessible", "HTTP 403"))).toThrow(
      /403/,
    );
    // The well-formed capture passes through untouched.
    expect(fetchWith(fixture("cms-platform.workflow-permissions.json")).workflow).toEqual({
      default_workflow_permissions: "read",
      can_approve_pull_request_reviews: false,
    });
  });

  // ── READ-ONLY DEGRADED path (the Contents-gating fix) ─────────────────────
  // A read-only Administration:Read CI token gets a repo object with the
  // merge-setting keys ENTIRELY ABSENT (GitHub gates them behind Contents
  // read+WRITE). The audit must NOT abort (the removed delete_branch_on_merge
  // canary), must NOT count the absent keys as drift, and must still diff the
  // visible flags + rulesets + actions-permissions surface.
  test("(n) DEGRADED: fetchLive never throws on a read-only token; absent merge flags are flag-not-visible informationals, not drift; visible flags + rulesets + actions still diff", () => {
    const manifest = loadManifest();
    const repo = PLATFORM;
    const rulesetBody = fixture("cms-platform.ruleset-main.json");
    const tagsBody = { ...platformTags(), id: 1 };
    const creationBody = { ...platformTagCreation(), id: 2 };
    const api = fakeApi({
      // Simulate the read-only capture: the Contents-gated keys are gone.
      [`repos/${repo}`]: degradedRepo(),
      [`repos/${repo}/rulesets?per_page=100`]: [
        { id: rulesetBody.id, source_type: "Repository" },
        { id: tagsBody.id, source_type: "Repository" },
        { id: creationBody.id, source_type: "Repository" },
      ],
      [`repos/${repo}/rulesets/${rulesetBody.id}`]: rulesetBody,
      [`repos/${repo}/rulesets/${tagsBody.id}`]: tagsBody,
      [`repos/${repo}/rulesets/${creationBody.id}`]: creationBody,
      // actions/permissions IS readable (Administration:Read) — THE gate
      // passes; public repo -> the fork endpoint returns a value (no 422 here).
      ...actionsRoutes(repo),
    });

    // The removed canary must NOT abort a correctly read-only token.
    const live = noThrow(() => script.fetchLive(repo, null, api));

    // Diff exactly as scanRepos does (flags/rulesets, then actions-permissions).
    const diff = diffRepo(manifest, repo, live.liveRepo, live.liveRulesets);
    script.diffActionsPermissions(
      repo,
      script.effectiveActionsPermissions(manifest, repo),
      live.liveActionsPermissions,
      diff.findings,
      diff.informational,
    );

    // Every absent Contents-gated key is INFORMATIONAL flag-not-visible.
    const notVisible = diff.informational.filter((i) => i.kind === "flag-not-visible");
    expect(notVisible.map((i) => i.key).sort()).toEqual([...CONTENTS_GATED_KEYS].sort());
    for (const i of notVisible) {
      expect(i.repo).toBe(repo);
      expect(i.fixSkip).toBe(true);
      expect(i.reason).toMatch(/Contents/);
    }
    // NONE of the skipped keys became a flag-drift finding (no bogus drift).
    expect(diff.findings.filter((f) => f.kind === "flag-drift")).toEqual([]);
    // The VISIBLE flags (has_*/default_branch) and the ruleset still diffed —
    // and matched (zero ruleset findings).
    expect(diff.findings.filter((f) => String(f.kind).startsWith("ruleset"))).toEqual([]);
    // Actions-permissions STILL diffs on the degraded token — the as-found
    // drift (sha false->true, fork first_time->all_external) is intact.
    expect(
      diff.findings
        .filter((f) => f.kind === "actions-permission-drift")
        .map((f) => f.key)
        .sort(),
    ).toEqual(["approval_policy", "sha_pinning_required"]);

    // --fix is driven off FINDINGS, so an absent (skipped) key is naturally
    // excluded from the flag PATCH body — buildFixPlan never PATCHes it.
    const plan = planOne(manifest, {
      repo,
      findings: diff.findings,
      informational: diff.informational,
      liveRepo: live.liveRepo,
      liveRulesets: live.liveRulesets,
      liveActionsPermissions: live.liveActionsPermissions,
    });
    expect(plan.length).toBe(1);
    expect(plan[0].patchBody).toEqual({}); // no Contents-gated key PATCHed
    for (const k of CONTENTS_GATED_KEYS) expect(plan[0].patchBody).not.toHaveProperty(k);
  });

  test("(o) DEGRADED describe: a flag-not-visible line renders as an informational notice, never a drift finding", () => {
    // A visible-flag drift on the same degraded read still surfaces as a real
    // finding — proving flag-not-visible does not mask genuine drift.
    const { findings, informational } = diffRepo(
      loadManifest(),
      PLATFORM,
      degradedRepo({ has_wiki: true }), // manifest: false
      [fixture("cms-platform.ruleset-main.json")],
    );
    // The visible has_wiki flip is a real flag-drift; the absent merge keys are not.
    expect(findings.filter((f) => f.kind === "flag-drift").map((f) => f.key)).toEqual(["has_wiki"]);
    expect(informational.filter((i) => i.kind === "flag-not-visible").length).toBe(
      CONTENTS_GATED_KEYS.length,
    );
  });

  test("(p) THE GATE SURVIVES: a token lacking Administration:Read (actions/permissions has no `enabled`, or 403) STILL fails loud — never silent drift", () => {
    const fetchWith = (route) =>
      script.fetchActionsPermissions(
        PLATFORM,
        null,
        fakeApi({ [`repos/${PLATFORM}/actions/permissions`]: route }),
      );
    // `enabled` missing -> the exact "lacks Administration: Read" operational throw.
    expect(() => fetchWith({ message: "Not Found" })).toThrow(/Administration: Read/);
    // A hard 403 from gh propagates as an operational failure (not swallowed).
    expect(() => fetchWith(ghError(HTTP_403, "HTTP 403"))).toThrow(/403/);
  });

  test("(q) fetchActionsPermissions maps a fork-approval HTTP 422 to an operational SKIP (private repo), not a throw", () => {
    const repo = PLATFORM;
    const api = fakeApi({
      [`repos/${repo}/actions/permissions`]: {
        enabled: true,
        allowed_actions: "all",
        sha_pinning_required: true,
      },
      [`repos/${repo}/actions/permissions/fork-pr-contributor-approval`]: ghError(
        "gh: HTTP 422 not allowed for private repositories",
        "not allowed for private repositories (HTTP 422)",
      ),
      [`repos/${repo}/actions/permissions/workflow`]: {
        default_workflow_permissions: "read",
        can_approve_pull_request_reviews: false,
      },
    });
    const out = noThrow(() => script.fetchActionsPermissions(repo, null, api));
    expect(out.permissions.enabled).toBe(true);
    expect(out.forkApproval.skipped).toBe(true);
    expect(out.forkApproval.reason).toMatch(/422|private/i);
  });

  // The report used to claim an unqualified match even when `flag-not-visible`
  // entries proved some flags were never SEEN — so the daily audit printed "OK —
  // live settings match … on every scanned repo." over 11 unchecked keys. It now
  // surfaces an UNVERIFIABLE tally (still read-only, still exit 0).
  const OK_LINE =
    "== Adam-S-Daniel/cms-platform: OK (flags + 1 ruleset(s) + actions permissions match)";
  const CLEAN_SUMMARY = "OK — live settings match repo-settings.yml on every scanned repo.";

  test("(r) UNVERIFIABLE: the per-repo OK line + the final summary are QUALIFIED when flags were not visible", () => {
    // The same degraded read-only capture tests (n)/(o) simulate.
    const { findings, informational } = diffRepo(loadManifest(), PLATFORM, degradedRepo(), [
      fixture("cms-platform.ruleset-main.json"),
      platformTags(),
      platformTagCreation(),
    ]);
    expect(findings).toEqual([]); // clean scan — nothing is drift here
    expect(script.unverifiableKeys(informational).sort()).toEqual([...CONTENTS_GATED_KEYS].sort());

    expect(script.repoOkLine(PLATFORM, 1, informational)).toContain(
      `${CONTENTS_GATED_KEYS.length} flag(s) UNVERIFIABLE (need Contents)`,
    );

    const summary = script.cleanScanSummary(informational);
    expect(summary).not.toBe(CLEAN_SUMMARY);
    expect(summary).toMatch(/UNVERIFIABLE/);
    expect(summary).toContain(`${CONTENTS_GATED_KEYS.length} flag(s)`);
    expect(summary).toMatch(/read-only PAT cannot see/);
    expect(summary).toMatch(/not drift/);

    // ONE collapsed notice, naming every key (it was one notice per key).
    const notice = script.describeUnverifiable(script.unverifiableKeys(informational));
    for (const k of CONTENTS_GATED_KEYS) expect(notice).toContain(k);

    // Unverifiable is NOT drift: the exit code is unchanged (a clean scan).
    expect(findings.length).toBe(0);
  });

  test("(s) VERIFIED: with nothing unverifiable both lines are BYTE-IDENTICAL to today's wording", () => {
    // The complete-payload half of (r): this is what stops a future refactor
    // from quietly reverting to the overstating text, so assert the EXACT
    // strings, not a substring.
    const { findings, informational } = diffAgainstFixtures(loadManifest(), PLATFORM);
    expect(findings).toEqual([]);
    expect(script.unverifiableKeys(informational)).toEqual([]);

    expect(script.repoOkLine(PLATFORM, 1, informational)).toBe(OK_LINE);
    expect(script.cleanScanSummary(informational)).toBe(CLEAN_SUMMARY);
    expect(captureLog(() => script.printFixPlan([], informational))).toEqual([
      "Fix plan: EMPTY — live settings already match the manifest. Nothing to apply.",
    ]);
    // A ruleset-unknown-field informational is NOT a flag visibility problem —
    // it must not qualify either line.
    const unknownField = [
      { repo: PLATFORM, kind: "ruleset-unknown-field", ruleset: "main", key: "x", fixSkip: true },
    ];
    expect(script.repoOkLine(PLATFORM, 1, unknownField)).toBe(OK_LINE);
    expect(script.cleanScanSummary(unknownField)).toBe(CLEAN_SUMMARY);
  });

  test("UNVERIFIABLE summaries and notices name hidden ruleset fields alongside hidden flags", () => {
    const repo = PLATFORM;
    const ruleset = fixtureWithout("cms-platform.ruleset-main.json", "bypass_actors");
    const scan = {
      repo,
      ...diffRepo(
        loadManifest(),
        repo,
        fixtureWithout("cms-platform.repo.json", "delete_branch_on_merge"),
        [ruleset, platformTags(), platformTagCreation()],
      ),
      liveRulesets: [ruleset],
    };
    expect(scan.findings).toEqual([]);

    const okLine = script.repoOkLine(repo, 1, scan.informational);
    expect(okLine).toContain("1 flag(s) UNVERIFIABLE (need Contents)");
    expect(okLine).toContain("main.bypass_actors");
    expect(okLine).toMatch(/ruleset write access/);

    const summary = script.cleanScanSummary(scan.informational);
    expect(summary).toContain(`${repo}/main.bypass_actors`);
    expect(summary).toMatch(/UNVERIFIABLE/);
    expect(summary).not.toContain("match repo-settings.yml on every scanned repo.");

    const lines = captureLog(() => {
      script.printReport([scan]);
      script.printFixPlan([], scan.informational);
    });
    const bypassNotice = lines.find(
      (line) =>
        line.startsWith("::notice") && line.includes("main") && line.includes("bypass_actors"),
    );
    expect(bypassNotice).toContain("UNVERIFIABLE");
    expect(bypassNotice).toContain("ruleset write access");
    expect(lines.some((line) => line.includes("ruleset-field-not-visible"))).toBe(false);
    expect(lines).toContain(
      "Fix plan: EMPTY — no verifiable drift found; 2 field(s) UNVERIFIABLE. Nothing to apply.",
    );
  });

  // ── Environments surface (a FOURTH managed surface: GET/PUT
  // repos/{owner}/{repo}/environments/{name}, declared per repo with NO
  // shared defaults). No live GET of a real GitHub environment could be
  // captured from this sandbox (no gh/network access), so these fixtures are
  // HAND-CONSTRUCTED against GitHub's documented environments response shape
  // (protection_rules[] with required_reviewers / wait_timer rule types) —
  // unlike the repo/ruleset/actions-permissions fixtures above. ────────────
  const liveEnv = (reviewer, wait_timer, prevent_self_review) => ({
    name: "repo-settings",
    protection_rules: [
      {
        id: 1,
        node_id: "env-rule-reviewers",
        type: "required_reviewers",
        prevent_self_review,
        reviewers: [{ type: "User", reviewer: { ...reviewer, type: "User" } }],
      },
      { id: 2, node_id: "env-rule-wait", type: "wait_timer", wait_timer },
    ],
  });
  // Matches the shipped manifest's `repo-settings` environment exactly
  // (reviewer 4205216, wait_timer 0, prevent_self_review false).
  const LIVE_ENV_MATCHED = liveEnv({ id: 4205216, login: "Adam-S-Daniel" }, 0, false);
  // Every leaf drifted: a different reviewer, a non-zero wait_timer,
  // prevent_self_review flipped true.
  const LIVE_ENV_DRIFTED = liveEnv({ id: 999999, login: "someone-else" }, 30, true);
  // The platform's reviewer-less, main-only `release` environment, converged
  // (release.yml's tag App key). Present by default so these cases stay about
  // the environment each one names.
  const LIVE_ENV_RELEASE = {
    name: "release",
    protection_rules: [],
    deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
    branch_policies: [{ name: "main", type: "branch" }],
  };
  const platformEnvDiff = (liveEnvs) =>
    diffEnv(PLATFORM, script.desiredEnvironments(loadManifest(), PLATFORM), {
      release: LIVE_ENV_RELEASE,
      ...liveEnvs,
    });
  const ENV_DEFAULTS = {
    reviewers: [],
    wait_timer: 0,
    prevent_self_review: false,
    deployment_branches: null,
  };

  test("normalizeEnvironment projects live protection_rules to {reviewers,wait_timer,prevent_self_review}", () => {
    expect(script.normalizeEnvironment(LIVE_ENV_MATCHED)).toEqual({
      reviewers: [{ type: "User", id: 4205216 }],
      wait_timer: 0,
      prevent_self_review: false,
      deployment_branches: null,
    });
  });

  test("normalizeEnvironment: an ABSENT required_reviewers/wait_timer rule normalizes to GitHub's own defaults (never drift against nothing)", () => {
    expect(script.normalizeEnvironment({ name: "x", protection_rules: [] })).toEqual(ENV_DEFAULTS);
    expect(script.normalizeEnvironment({})).toEqual(ENV_DEFAULTS);
  });

  test("sortReviewers + normalizeEnvironment: reviewer ORDER never counts as drift (both sides sorted by type,id)", () => {
    const live = {
      protection_rules: [
        {
          type: "required_reviewers",
          prevent_self_review: false,
          reviewers: [
            { type: "Team", reviewer: { id: 20 } },
            { type: "User", reviewer: { id: 4205216 } },
          ],
        },
      ],
    };
    const desired = {
      env: {
        reviewers: [
          { type: "User", id: 4205216 },
          { type: "Team", id: 20 },
        ],
      },
    };
    expect(diffEnv("o/r", desired, { env: live }).findings).toEqual([]);
  });

  test("diffEnvironments: a repo already at the desired baseline yields NO findings", () => {
    const { findings, informational } = platformEnvDiff({ "repo-settings": LIVE_ENV_MATCHED });
    expect(findings).toEqual([]);
    expect(informational).toEqual([]);
  });

  test("diffEnvironments: an EXISTING-BUT-DRIFTED environment emits one environment-drift finding PER drifted key", () => {
    const { findings } = platformEnvDiff({ "repo-settings": LIVE_ENV_DRIFTED });
    expect(findings.map((f) => f.key).sort()).toEqual([
      "prevent_self_review",
      "reviewers",
      "wait_timer",
    ]);
    expect(findings.every((f) => f.kind === "environment-drift")).toBe(true);
    expect(
      findings.every((f) => f.repo === PLATFORM && f.environment === "repo-settings"),
    ).toBe(true);
    const reviewersFinding = findings.find((f) => f.key === "reviewers");
    expect(reviewersFinding.live).toEqual([{ type: "User", id: 999999 }]);
    expect(reviewersFinding.desired).toEqual([{ type: "User", id: 4205216 }]);
  });

  test("diffEnvironments: a declared-but-ABSENT environment (404) emits environment-absent findings, not an operational skip", () => {
    const { findings, informational } = platformEnvDiff({ "repo-settings": { absent: true } });
    expect(findings.length).toBeGreaterThan(0);
    expect(findings.every((f) => f.kind === "environment-absent")).toBe(true);
    expect(findings.every((f) => f.live === null)).toBe(true);
    expect(informational).toEqual([]); // absent is DRIFT, never an operational skip
  });

  // ── fetchEnvironments (the 404 -> {absent:true} contract) ─────────────────
  const fetchEnv = (route) =>
    script.fetchEnvironments(
      PLATFORM,
      ["repo-settings"],
      null,
      fakeApi({ [`repos/${PLATFORM}/environments/repo-settings`]: route }),
    );

  test("fetchEnvironments: 200 returns the live body verbatim", () => {
    expect(fetchEnv(LIVE_ENV_MATCHED)).toEqual({ "repo-settings": LIVE_ENV_MATCHED });
  });

  test("fetchEnvironments: 404 maps to {absent:true} — DRIFT, never a throw", () => {
    const out = noThrow(() => fetchEnv(ghError("gh: HTTP 404 Not Found", "Not Found (HTTP 404)")));
    expect(out).toEqual({ "repo-settings": { absent: true } });
  });

  test("fetchEnvironments: any OTHER error (e.g. 403) propagates as an operational failure, never swallowed", () => {
    expect(() => fetchEnv(ghError(HTTP_403, "HTTP 403"))).toThrow(/403/);
  });

  test("fetchLive: NO environments call is made when the repo declares none (no wasted calls)", () => {
    // Called with no declared environment names (as for a repo whose
    // manifest entry declares none). There is deliberately NO route for an environments endpoint — if fetchLive
    // called one anyway, fakeApi's "unrouted endpoint" throw catches it.
    const live = noThrow(() => script.fetchLive(ADAM, null, fakeApi(fetchLiveRoutes(ADAM)), []));
    expect(live.liveEnvironments).toEqual({});
  });

  test("fetchLive: WITH declared environment names, the environments endpoint is called and bundled as liveEnvironments", () => {
    const api = fakeApi({
      ...fetchLiveRoutes(PLATFORM),
      [`repos/${PLATFORM}/environments/repo-settings`]: LIVE_ENV_MATCHED,
    });
    const live = script.fetchLive(PLATFORM, null, api, ["repo-settings"]);
    expect(live.liveEnvironments).toEqual({ "repo-settings": LIVE_ENV_MATCHED });
  });

  // ── ENV_FIX_FORBIDDEN — the self-gating escalation guard ──────────────────
  test("ENV_FIX_FORBIDDEN names exactly `repo-settings` (the environment that gates repo-settings-apply.yml)", () => {
    expect(script.ENV_FIX_FORBIDDEN).toEqual(["repo-settings"]);
  });

  test("(t) drift on the fix-forbidden `repo-settings` environment IS a finding (reaches the tracking issue)", () => {
    const { findings } = platformEnvDiff({ "repo-settings": LIVE_ENV_DRIFTED });
    expect(findings.length).toBeGreaterThan(0);
    expect(findings.every((f) => f.fixForbidden === true)).toBe(true);
  });

  // ── ENV_FIX_FORBIDDEN is CREATE-ONLY (the security asymmetry) ─────────────
  // ABSENT may be created: the body comes from the manifest, so the only
  // reachable outcome is the declared protected state. EXISTS-BUT-DRIFTED may
  // not: an approved apply holds administration:write and could otherwise strip
  // its own required reviewer, making every future apply unattended.
  function forbiddenEnvPlan(liveEnvs) {
    const manifest = loadManifest();
    const { findings } = diffEnv(
      PLATFORM,
      script.desiredEnvironments(manifest, PLATFORM),
      { release: LIVE_ENV_RELEASE, ...liveEnvs },
    );
    const plan = planOne(manifest, {
      repo: PLATFORM,
      findings,
      liveRepo: fixture("cms-platform.repo.json"),
      liveRulesets: [fixture("cms-platform.ruleset-main.json")],
      liveActionsPermissions: convergedActions(PLATFORM),
    });
    return { findings, plan };
  }

  test("(u) buildFixPlan NEVER puts a fix-forbidden environment — drifted case: no PUT, reported as envManualOnly", () => {
    const { plan } = forbiddenEnvPlan({ "repo-settings": LIVE_ENV_DRIFTED });
    expect(plan.length).toBe(1);
    expect(plan[0].envPuts).toEqual([]);
    // envManualOnly is the structured signal buildFixPlan reports for a
    // fix-forbidden environment; printFixPlan renders it into the
    // "FIX-FORBIDDEN environment ... reconcile by hand" plan line.
    expect(plan[0].envManualOnly).toEqual(["repo-settings"]);
  });

  // (v) INVERTED, deliberately, in the same change as the behavior it guarded.
  // It asserted the ORIGINAL strict rule — ENV_FIX_FORBIDDEN means --fix never
  // writes the environment at ANY drift state, so its first creation had to be a
  // click-through in the settings UI. That was stricter than the threat requires
  // and it left the as-code story with a manual hole. The rule is now CREATE-ONLY
  // (see ENV_FIX_FORBIDDEN in the script): creating from the manifest can only
  // produce the declared protected state, while UPDATING an existing one is the
  // real escalation path. The contract is covered by (w1)/(w2)/(w3) below —
  // absent-creates, exists-drifted-refuses, matches-no-op. Do NOT restore the
  // old assertion without re-arguing the threat model.

  test("(w1) a forbidden environment that is ABSENT is CREATED — bootstrap without a UI click", () => {
    const { findings, plan } = forbiddenEnvPlan({ "repo-settings": { absent: true } });
    expect(findings.some((f) => f.kind === "environment-absent")).toBe(true);
    expect(
      (plan[0].envPuts || []).map((p) => p.environment),
      "an absent gating environment must be creatable by --fix (create cannot weaken it)",
    ).toEqual(["repo-settings"]);
    expect(plan[0].envManualOnly || []).toEqual([]);
  });

  test("(w2) a forbidden environment that EXISTS but drifted is NEVER written", () => {
    // Present, but the required reviewer has been stripped — precisely the state
    // an apply must not be able to "converge" for its own gate.
    const { findings, plan } = forbiddenEnvPlan({
      "repo-settings": { protection_rules: [{ type: "wait_timer", wait_timer: 0 }] },
    });
    expect(
      findings.some((f) => f.kind === "environment-drift"),
      "a stripped reviewer must still be reported as drift",
    ).toBe(true);
    expect(
      (plan[0].envPuts || []).map((p) => p.environment),
      "an EXISTING forbidden environment must never be PUT — that is the escalation path",
    ).toEqual([]);
    expect(plan[0].envManualOnly || []).toEqual(["repo-settings"]);
  });

  test("(w4) the fix-forbidden suffix tells the TRUTH about each state", () => {
    // Regression: the suffix used to say "--fix will not create or write it" for
    // BOTH states, so an operator was told the opposite of what `--fix --yes`
    // then did to an ABSENT environment. Observed live on 2026-08-12.
    const reviewers = [{ type: "User", id: 4205216 }];
    const describeEnv = (finding) =>
      script.describeFinding({ environment: "repo-settings", key: "reviewers", ...finding });
    const absent = describeEnv({ kind: "environment-absent", desired: reviewers, fixForbidden: true });
    expect(absent, "an ABSENT forbidden env must NOT claim --fix refuses to create it").not.toMatch(
      /will not create/i,
    );
    expect(absent).toMatch(/WILL create it/);

    const exists = describeEnv({
      kind: "environment-drift",
      live: [],
      desired: reviewers,
      fixForbidden: true,
    });
    expect(exists).toMatch(/will NOT write it/);
    expect(exists).toMatch(/reconcile by hand/);

    // A non-forbidden environment carries no suffix at all.
    const plain = describeEnv({
      kind: "environment-absent",
      environment: "staging",
      desired: [],
      fixForbidden: false,
    });
    expect(plain).not.toMatch(/fix-forbidden/);
  });

  test("(w3) a forbidden environment that MATCHES yields no finding and no write", () => {
    const { findings, plan } = forbiddenEnvPlan({
      "repo-settings": {
        protection_rules: [
          {
            type: "required_reviewers",
            prevent_self_review: false,
            reviewers: [{ type: "User", reviewer: { id: 4205216, login: "Adam-S-Daniel" } }],
          },
          { type: "wait_timer", wait_timer: 0 },
        ],
      },
    });
    expect(findings.filter((f) => String(f.kind).startsWith("environment-"))).toEqual([]);
    expect(plan.length === 0 || (plan[0].envPuts || []).length === 0).toBe(true);
  });

  test("(w) buildFixPlan DOES put a NON-forbidden drifted/absent environment (the general path proof)", () => {
    const manifest = script.loadManifest(
      writeManifest([
        ...ENV_HEAD,
        "        reviewers:",
        "          - { type: User, id: 42 }",
        "        wait_timer: 5",
        "        prevent_self_review: true",
      ]),
    );
    const repo = "Owner/Repo";
    const { findings } = diffEnv(repo, script.desiredEnvironments(manifest, repo), {
      staging: { absent: true },
    });
    expect(findings.every((f) => f.fixForbidden === false)).toBe(true);
    const plan = planOne(manifest, { repo, findings });
    expect(plan.length).toBe(1);
    expect(plan[0].envManualOnly).toEqual([]);
    expect(plan[0].envPuts).toEqual([
      {
        environment: "staging",
        endpoint: "repos/Owner/Repo/environments/staging",
        body: { reviewers: [{ type: "User", id: 42 }], wait_timer: 5, prevent_self_review: true },
        create: true,
      },
    ]);
  });

  // ── deployment_branches (#1331): the environment's branch policy ──────────
  const BRANCH_ENV = [
    ...ENV_HEAD,
    "        reviewers:",
    "          - { type: User, id: 42 }",
    "        deployment_branches: [main]",
  ];
  const liveWithBranches = (dbp, policies) => ({
    protection_rules: [
      { type: "required_reviewers", prevent_self_review: false, reviewers: [{ type: "User", reviewer: { id: 42 } }] },
    ],
    deployment_branch_policy: dbp,
    branch_policies: policies,
  });
  const CUSTOM = { protected_branches: false, custom_branch_policies: true };

  test("normalizeEnvironment: deployment_branches is null (any branch), 'protected', or the sorted custom names", () => {
    expect(script.normalizeEnvironment(liveWithBranches(null)).deployment_branches).toBe(null);
    expect(
      script.normalizeEnvironment(liveWithBranches({ protected_branches: true, custom_branch_policies: false }))
        .deployment_branches,
    ).toBe("protected");
    expect(
      script.normalizeEnvironment(
        liveWithBranches(CUSTOM, [
          { id: 2, name: "release", type: "branch" },
          { id: 1, name: "main", type: "branch" },
          { id: 3, name: "main", type: "tag" },
        ]),
      ).deployment_branches,
    ).toEqual(["main", "release", "tag:main"]);
  });

  test("diffEnvironments: deployment_branches drift is a finding; exactly [main] is not", () => {
    const manifest = script.loadManifest(writeManifest(BRANCH_ENV));
    const desired = script.desiredEnvironments(manifest, "Owner/Repo");
    const ok = diffEnv("Owner/Repo", desired, {
      staging: liveWithBranches(CUSTOM, [{ id: 1, name: "main", type: "branch" }]),
    });
    expect(ok.findings).toEqual([]);
    for (const live of [
      liveWithBranches(null),
      liveWithBranches({ protected_branches: true, custom_branch_policies: false }),
      liveWithBranches(CUSTOM, []),
      liveWithBranches(CUSTOM, [{ id: 1, name: "main", type: "branch" }, { id: 2, name: "dev", type: "branch" }]),
    ]) {
      const { findings } = diffEnv("Owner/Repo", desired, { staging: live });
      expect(findings.map((f) => f.key)).toEqual(["deployment_branches"]);
    }
  });

  test("fetchEnvironments reads the custom branch policies only when the environment uses them", () => {
    const base = "repos/Owner/Repo/environments/staging";
    const out = script.fetchEnvironments(
      "Owner/Repo",
      ["staging"],
      null,
      fakeApi({
        [base]: { deployment_branch_policy: CUSTOM, protection_rules: [] },
        [`${base}/deployment-branch-policies?per_page=100`]: {
          total_count: 1,
          branch_policies: [{ id: 7, name: "main", type: "branch" }],
        },
      }),
    );
    expect(out.staging.branch_policies).toEqual([{ id: 7, name: "main", type: "branch" }]);
    // No route for the policies endpoint: a non-custom environment must not call it.
    expect(() =>
      script.fetchEnvironments("Owner/Repo", ["staging"], null, fakeApi({ [base]: { deployment_branch_policy: null } })),
    ).not.toThrow();
  });

  test("buildFixPlan: deployment_branches becomes the custom-policy PUT body plus the branch list", () => {
    const manifest = script.loadManifest(writeManifest(BRANCH_ENV));
    const { findings } = diffEnv("Owner/Repo", script.desiredEnvironments(manifest, "Owner/Repo"), {
      staging: { absent: true },
    });
    const [p] = planOne(manifest, { repo: "Owner/Repo", findings });
    expect(p.envPuts).toEqual([
      {
        environment: "staging",
        endpoint: "repos/Owner/Repo/environments/staging",
        body: { reviewers: [{ type: "User", id: 42 }], deployment_branch_policy: CUSTOM },
        create: true,
        deployment_branches: ["main"],
      },
    ]);
    // An existing environment that drifted is an update, not a create.
    const drifted = diffEnv("Owner/Repo", script.desiredEnvironments(manifest, "Owner/Repo"), {
      staging: liveWithBranches(null),
    });
    expect(planOne(manifest, { repo: "Owner/Repo", findings: drifted.findings })[0].envPuts[0].create).toBe(false);
  });

  test("applyEnvironmentBranches: POSTs a missing branch first, then DELETEs extras and tag policies", () => {
    const writes = [];
    const api = fakeApi({
      "repos/O/R/environments/aws/deployment-branch-policies?per_page=100": {
        branch_policies: [
          { id: 5, name: "dev", type: "branch" },
          { id: 6, name: "main", type: "tag" },
        ],
      },
    });
    script.applyEnvironmentBranches(
      { endpoint: "repos/O/R/environments/aws", deployment_branches: ["main"] },
      api,
      (endpoint, method, body) => writes.push([method, endpoint, body]),
    );
    expect(writes).toEqual([
      ["POST", "repos/O/R/environments/aws/deployment-branch-policies", { name: "main", type: "branch" }],
      ["DELETE", "repos/O/R/environments/aws/deployment-branch-policies/5", undefined],
      ["DELETE", "repos/O/R/environments/aws/deployment-branch-policies/6", undefined],
    ]);
  });

  test("the shipped manifest gives both sites an `aws` environment: Adam reviews, main only, self-review allowed", () => {
    const manifest = loadManifest();
    for (const repo of ["Adam-S-Daniel/adamdaniel.ai", "jodidaniel/jodidaniel.com"]) {
      expect(script.desiredEnvironments(manifest, repo).aws).toEqual({
        reviewers: [{ type: "User", id: 4205216 }],
        wait_timer: 0,
        prevent_self_review: false,
        deployment_branches: ["main"],
      });
    }
  });

  // ── manifest validation hard-fails (mirrors the MANAGED_REPO_KEY /
  // MANAGED_ACTIONS_PERMISSION_KEY hard-fail posture — loadManifest() must
  // reject an undeclared key or a malformed value before anything reaches a
  // live PUT). ─────────────────────────────────────────────────────────────
  const MANIFEST_HARD_FAILS = [
    {
      name: "loadManifest hard-fails on an environment key that is not a MANAGED_ENVIRONMENT_KEY",
      lines: [...ENV_HEAD, "        bogus_field: true"],
      error:
        /repos\.Owner\/Repo\.environments\.staging\.bogus_field is not a MANAGED_ENVIRONMENT_KEY/,
    },
    {
      name: "loadManifest hard-fails on a reviewer entry missing `type`",
      lines: [...ENV_HEAD, "        reviewers:", "          - { id: 42 }"],
      error: /repos\.Owner\/Repo\.environments\.staging\.reviewers entry is missing "type"/,
    },
    {
      name: "loadManifest hard-fails on a reviewer entry with a non-numeric `id`",
      lines: [...ENV_HEAD, "        reviewers:", '          - { type: User, id: "42" }'],
      error: /repos\.Owner\/Repo\.environments\.staging\.reviewers entry has a non-numeric "id"/,
    },
    {
      // The Dependabot endpoints are enable/disable only (PUT vs. DELETE with
      // no body), so a typo like `"true"` (a truthy STRING) must fail loudly at
      // load time rather than silently reach buildFixPlan's `f.desired ? "PUT"
      // : "DELETE"` truthiness check and coerce to the same outcome by accident.
      name: "loadManifest hard-fails on a non-boolean security_analysis_defaults value",
      lines: [
        "version: 1",
        "repos:",
        "  Owner/Repo: {}",
        "security_analysis_defaults:",
        '  vulnerability_alerts: "true"',
      ],
      error: /security_analysis_defaults\.vulnerability_alerts must be a boolean/,
    },
    {
      name: "loadManifest hard-fails on an undeclared repos.<repo>.security_analysis key",
      lines: [
        "version: 1",
        "repos:",
        "  Owner/Repo:",
        "    security_analysis:",
        "      grouped_security_updates: true",
      ],
      error:
        /repos\.Owner\/Repo\.security_analysis\.grouped_security_updates is not a MANAGED_SECURITY_ANALYSIS_KEY/,
    },
  ];
  for (const c of MANIFEST_HARD_FAILS) {
    test(c.name, () => {
      expect(() => script.loadManifest(writeManifest(c.lines))).toThrow(c.error);
    });
  }

  test("loadManifest accepts a well-formed environments block (the positive control for the three hard-fails above)", () => {
    const file = writeManifest([
      ...ENV_HEAD,
      "        reviewers:",
      "          - { type: User, id: 42 }",
      "          - { type: Team, id: 7 }",
      "        wait_timer: 5",
      "        prevent_self_review: true",
    ]);
    const manifest = noThrow(() => script.loadManifest(file));
    expect(script.desiredEnvironments(manifest, "Owner/Repo")).toEqual({
      staging: {
        reviewers: [
          { type: "User", id: 42 },
          { type: "Team", id: 7 },
        ],
        wait_timer: 5,
        prevent_self_review: true,
      },
    });
  });

  test("the shipped manifest's `repo-settings` environment resolves cleanly and is itself fix-forbidden", () => {
    // Locks the repo-settings.yml content addition: the real manifest must
    // declare exactly reviewer 4205216, and that name must be the one
    // ENV_FIX_FORBIDDEN protects.
    const desired = script.desiredEnvironments(loadManifest(), PLATFORM);
    expect(Object.keys(desired)).toEqual(["repo-settings", "release"]);
    expect(desired["repo-settings"]).toEqual({
      reviewers: [{ type: "User", id: 4205216 }],
      wait_timer: 0,
      prevent_self_review: false,
    });
    expect(script.ENV_FIX_FORBIDDEN).toContain("repo-settings");
    // release.yml's tag App key: main-only, no reviewer.
    expect(desired.release).toEqual({
      wait_timer: 0,
      deployment_branches: ["main"],
    });
  });

  test("no manifest environment sets prevent_self_review without reviewers (GitHub answers 422)", () => {
    // The first apply of the `release` environment failed this way: GitHub
    // refuses prevent_self_review on an environment with no required reviewers.
    const manifest = loadManifest();
    for (const repo of Object.keys(manifest.repos)) {
      for (const [name, env] of Object.entries(script.desiredEnvironments(manifest, repo))) {
        if (!("prevent_self_review" in env)) continue;
        expect((env.reviewers || []).length, `${repo} environment ${name}`).toBeGreaterThan(0);
      }
    }
  });

  // ── Security-analysis surface (a FIFTH managed surface: Dependabot alerts +
  // Dependabot security updates, own GET/PUT/DELETE endpoint PER KEY where the
  // HTTP METHOD — not the request body — carries the enable/disable value;
  // added 2026-08-31). No live capture of these endpoints was possible from
  // this sandbox, so the fetch-path tests drive `fetchSecurityAnalysis` through
  // `fakeApi` against the documented response shapes (204-empty / 404 / 403 /
  // the 200-JSON {enabled,paused} form). ─────────────────────────────────────
  const VULN = `repos/${PLATFORM}/vulnerability-alerts`;
  const fetchSecurity = (vulnRoute, asfRoute = () => "") =>
    script.fetchSecurityAnalysis(
      PLATFORM,
      null,
      fakeApi({ [VULN]: vulnRoute, [`repos/${PLATFORM}/automated-security-fixes`]: asfRoute }),
    );

  test("fetchSecurityAnalysis: an empty (204) body on both endpoints maps to {enabled:true}", () => {
    // The vulnerability-alerts endpoint's documented "enabled" response has NO
    // JSON body at all — an HTTP 204; a function route returns "" verbatim.
    const out = fetchSecurity(() => "");
    expect(out.vulnerabilityAlerts).toEqual({ enabled: true });
    expect(out.automatedSecurityFixes).toEqual({ enabled: true });
  });

  test("fetchSecurityAnalysis: automated-security-fixes' 200 JSON {enabled,paused} shape maps to {enabled} (paused is read but never carried through)", () => {
    const out = fetchSecurity(() => "", { enabled: false, paused: false });
    expect(out.automatedSecurityFixes).toEqual({ enabled: false });
  });

  test("fetchSecurityAnalysis: a 404 on vulnerability-alerts maps to {enabled:false} — DRIFT, never a throw", () => {
    const out = noThrow(() => fetchSecurity(ghError("gh: HTTP 404 Not Found", "HTTP 404")));
    expect(out.vulnerabilityAlerts).toEqual({ enabled: false });
  });

  test("fetchSecurityAnalysis: a 403 on vulnerability-alerts is an operational SKIP, not a throw", () => {
    // GUARD: this is the departure from "a GitHub 404 means not authorized" —
    // see fetchSecurityAnalysisKey's header comment for why a 404 here is safe
    // to read as "genuinely disabled" (fetchActionsPermissions has already
    // proven Administration:Read on this token/repo earlier in the same
    // fetchLive call). A 403 gets the informational-skip treatment: the
    // read-only PATs predate this surface, so a scope gap is expected on day
    // one and must not take the whole scan down.
    const out = noThrow(() => fetchSecurity(ghError(HTTP_403, "HTTP 403")));
    expect(out.vulnerabilityAlerts.skipped).toBe(true);
    expect(out.vulnerabilityAlerts.reason).toMatch(/vulnerability-alerts/);
    expect(out.vulnerabilityAlerts.reason).toMatch(/403/);
  });

  test("fetchSecurityAnalysis: a non-empty non-JSON body is a guarded operational error, not a raw SyntaxError", () => {
    // Locks the JSON.parse guard: a malformed body must name the endpoint in a
    // clear error, never bubble up a bare "Unexpected token".
    let threw;
    try {
      fetchSecurity(() => "not json");
    } catch (e) {
      threw = e;
    }
    expect(threw).toBeInstanceOf(Error);
    expect(threw).not.toBeInstanceOf(SyntaxError);
    expect(threw.message).toContain("vulnerability-alerts");
  });

  const SECURITY_FETCH_THROWS = [
    {
      name: "fetchSecurityAnalysis: any OTHER error (e.g. HTTP 500) propagates unchanged, never swallowed",
      route: ghError("gh: HTTP 500 Internal Server Error", "HTTP 500"),
      error: /500/,
    },
    {
      // The {enabled:true} default is legitimate ONLY for the empty/204 shape
      // (handled before JSON.parse ever runs) — a body that DID parse but
      // carries no boolean `enabled` is an unexpected shape and must fail loud.
      name: "fetchSecurityAnalysis: a parsed JSON body with no boolean `enabled` is an operational failure, never a silent {enabled:true} default",
      route: { some: "unexpected shape" },
      error: /vulnerability-alerts/,
    },
    {
      // REGRESSION GUARD. The unexpected-shape error interpolates the raw body
      // into its message, and the catch below it status-matches on
      // /HTTP 404|Not Found/i. Untagged, a success body merely CONTAINING that
      // text would be caught by this function's OWN error and silently
      // downgraded to `{enabled:false}` — reporting "Dependabot alerts are off"
      // for a repo whose alerts were never read. The shapeError tag keeps a
      // failure this module raised out of the transport-status matching.
      name: 'fetchSecurityAnalysis: a self-raised shape error whose BODY contains "Not Found" still throws — it is never re-read as {enabled:false}',
      route: { message: "Not Found" },
      error: /unexpected JSON shape/,
    },
  ];
  for (const c of SECURITY_FETCH_THROWS) {
    test(c.name, () => {
      expect(() => fetchSecurity(c.route)).toThrow(c.error);
    });
  }

  const BOTH_SECURITY_ON = { vulnerability_alerts: true, automated_security_fixes: true };
  const SKIP_REASON = "vulnerability-alerts returned HTTP 403 — the read token lacks this surface";
  const SECURITY_ENDPOINT = {
    vulnerability_alerts: script.VULNERABILITY_ALERTS_ENDPOINT,
    automated_security_fixes: script.AUTOMATED_SECURITY_FIXES_ENDPOINT,
    codeql_default_setup: script.CODEQL_DEFAULT_SETUP_ENDPOINT,
  };
  const securityDrift = (key, live, desired, endpoint = SECURITY_ENDPOINT[key]) => ({
    repo: PLATFORM,
    kind: "security-analysis-drift",
    key,
    endpoint,
    live,
    desired,
  });

  test("diffSecurityAnalysis: a repo already at the desired baseline yields NO findings and NO informationals", () => {
    const { findings, informational } = diffSecurity(PLATFORM, BOTH_SECURITY_ON, {
      vulnerabilityAlerts: { enabled: true },
      automatedSecurityFixes: { enabled: true },
    });
    expect(findings).toEqual([]);
    expect(informational).toEqual([]);
  });

  test("diffSecurityAnalysis: a live false against desired true is exactly one endpoint-tagged security-analysis-drift finding", () => {
    const { findings, informational } = diffSecurity(PLATFORM, BOTH_SECURITY_ON, {
      vulnerabilityAlerts: { enabled: false },
      automatedSecurityFixes: { enabled: true },
    });
    expect(findings).toEqual([
      {
        repo: PLATFORM,
        kind: "security-analysis-drift",
        key: "vulnerability_alerts",
        endpoint: script.VULNERABILITY_ALERTS_ENDPOINT,
        live: false,
        desired: true,
      },
    ]);
    expect(informational).toEqual([]);
  });

  test("diffSecurityAnalysis: a {skipped:true} live entry is ONE security-analysis-skipped informational and ZERO findings", () => {
    const { findings, informational } = diffSecurity(PLATFORM, BOTH_SECURITY_ON, {
      vulnerabilityAlerts: { skipped: true, reason: SKIP_REASON },
      automatedSecurityFixes: { enabled: true },
    });
    expect(findings).toEqual([]);
    expect(informational).toEqual([
      {
        repo: PLATFORM,
        kind: "security-analysis-skipped",
        key: "vulnerability_alerts",
        endpoint: script.VULNERABILITY_ALERTS_ENDPOINT,
        reason: SKIP_REASON,
        fixSkip: true,
      },
    ]);
  });

  // buildFixPlan ordering + methods — THE DEPENDENCY-ORDER REGRESSION GUARD:
  // Dependabot security updates require Dependabot alerts to already be on,
  // so an ENABLE must land vulnerability_alerts BEFORE automated_security_
  // fixes, and a DISABLE must land automated_security_fixes BEFORE
  // vulnerability_alerts (undo the dependent feature first). Both cases feed
  // the findings in the OPPOSITE order from what buildFixPlan must emit, so a
  // regression that just preserved input order would fail.
  const SECURITY_PATH = {
    vulnerability_alerts: "vulnerability-alerts",
    automated_security_fixes: "automated-security-fixes",
  };
  for (const c of [
    {
      name: "buildFixPlan: security-analysis ENABLE order is vulnerability_alerts THEN automated_security_fixes (the dependency-order regression guard)",
      desired: true,
      method: "PUT",
      emitted: ["vulnerability_alerts", "automated_security_fixes"],
    },
    {
      name: "buildFixPlan: security-analysis DISABLE order is automated_security_fixes THEN vulnerability_alerts (the dependency-order regression guard, reversed)",
      desired: false,
      method: "DELETE",
      emitted: ["automated_security_fixes", "vulnerability_alerts"],
    },
  ]) {
    test(c.name, () => {
      const findings = [...c.emitted]
        .reverse()
        .map((key) => securityDrift(key, !c.desired, c.desired));
      const plan = planOne(loadManifest(), { repo: PLATFORM, findings });
      expect(plan.length).toBe(1);
      expect(plan[0].securityWrites).toEqual(
        c.emitted.map((key) => ({
          endpoint: `repos/${PLATFORM}/${SECURITY_PATH[key]}`,
          method: c.method,
          key,
          desired: c.desired,
        })),
      );
    });
  }

  // codeql_default_setup (2026-10-26): GET/PATCH code-scanning/default-setup
  // with a JSON body, unlike the two bodiless Dependabot keys.
  const OWNER_REPO = "Owner/Repo";
  const DEPENDABOT_ON_ROUTES = {
    [`repos/${OWNER_REPO}/vulnerability-alerts`]: () => "",
    [`repos/${OWNER_REPO}/automated-security-fixes`]: { enabled: true },
  };
  const fetchOwnerRepoSecurity = (extra, keys) =>
    script.fetchSecurityAnalysis(
      OWNER_REPO,
      null,
      fakeApi({ ...DEPENDABOT_ON_ROUTES, ...extra }),
      keys,
    );
  const CODEQL = `repos/${OWNER_REPO}/code-scanning/default-setup`;

  test("fetchSecurityAnalysis: codeql_default_setup is read only when declared, as state === configured", () => {
    expect(fetchOwnerRepoSecurity({})).toEqual({
      vulnerabilityAlerts: { enabled: true },
      automatedSecurityFixes: { enabled: true },
    });
    const codeql = (body) =>
      fetchOwnerRepoSecurity({ [CODEQL]: body }, ["codeql_default_setup"]).codeqlDefaultSetup;
    expect(codeql({ state: "configured", languages: ["actions"] })).toEqual({ enabled: true });
    expect(codeql({ state: "not-configured" })).toEqual({ enabled: false });
  });

  test("fetchSecurityAnalysis: a 403 or 404 on code-scanning/default-setup is a skip, never 'off'", () => {
    for (const status of ["403", "404"]) {
      const live = fetchOwnerRepoSecurity(
        { [CODEQL]: ghError(`gh: Not Found (HTTP ${status})`) },
        ["codeql_default_setup"],
      );
      expect(live.codeqlDefaultSetup.skipped).toBe(true);
      expect(live.codeqlDefaultSetup.reason).toMatch(new RegExp(`HTTP ${status}`));
    }
  });

  test("buildFixPlan: codeql_default_setup drift is one PATCH with a {state} body, after the Dependabot enables", () => {
    const plan = planOne(loadManifest(), {
      repo: PLATFORM,
      findings: [
        securityDrift("codeql_default_setup", false, true),
        securityDrift("vulnerability_alerts", false, true),
      ],
    });
    expect(plan[0].securityWrites).toEqual([
      {
        endpoint: `repos/${PLATFORM}/vulnerability-alerts`,
        method: "PUT",
        key: "vulnerability_alerts",
        desired: true,
      },
      {
        endpoint: `repos/${PLATFORM}/code-scanning/default-setup`,
        method: "PATCH",
        key: "codeql_default_setup",
        desired: true,
        body: { state: "configured" },
      },
    ]);
  });

  // secret_scanning / secret_scanning_push_protection (2026-10-26, parity
  // with Adam-S-Daniel/repo-settings): read from security_and_analysis on the
  // repo itself, written as a PATCH of it.
  test("fetchSecurityAnalysis: secret scanning keys read security_and_analysis; an absent key is a skip", () => {
    const live = fetchOwnerRepoSecurity(
      {
        [`repos/${OWNER_REPO}`]: {
          security_and_analysis: { secret_scanning: { status: "enabled" } },
        },
      },
      ["secret_scanning", "secret_scanning_push_protection"],
    );
    expect(live.secretScanning).toEqual({ enabled: true });
    expect(live.secretScanningPushProtection.skipped).toBe(true);
  });

  test("buildFixPlan: secret scanning is enabled before push protection, each as a security_and_analysis PATCH", () => {
    const findings = ["secret_scanning_push_protection", "secret_scanning"].map((key) =>
      securityDrift(key, false, true, "security_and_analysis"),
    );
    const plan = planOne(loadManifest(), { repo: PLATFORM, findings });
    expect(plan[0].securityWrites).toEqual(
      ["secret_scanning", "secret_scanning_push_protection"].map((key) => ({
        endpoint: `repos/${PLATFORM}`,
        method: "PATCH",
        key,
        desired: true,
        body: { security_and_analysis: { [key]: { status: "enabled" } } },
      })),
    );
  });

  test("describeFinding: security-analysis-drift names the key and the endpoint", () => {
    const line = script.describeFinding({
      ...securityDrift("vulnerability_alerts", false, true),
      repo: "o/r",
    });
    expect(line).toContain("vulnerability_alerts");
    expect(line).toContain(script.VULNERABILITY_ALERTS_ENDPOINT);
    expect(line).toContain("false");
    expect(line).toContain("true");
  });

  test("describeInformational: security-analysis-skipped reads as an OPERATIONAL skip, never as drift", () => {
    const line = script.describeInformational({
      repo: "o/r",
      kind: "security-analysis-skipped",
      key: "vulnerability_alerts",
      endpoint: script.VULNERABILITY_ALERTS_ENDPOINT,
      reason: SKIP_REASON,
      fixSkip: true,
    });
    expect(line).toMatch(/SKIPPED/);
    expect(line).toMatch(/OPERATIONAL skip/);
    expect(line).toMatch(/NOT drift/);
    // A real drift line always carries the live -> desired arrow; the skip
    // line must not, or it would read as an (unresolved) drift finding.
    expect(line).not.toContain("->");
  });

  // ── fetchLive gating (mirrors the environments-gating tests above): a NEW
  // positional arg defaulting to [] must never break an existing 3- or 4-arg
  // fetchLive call, so fakeApi's closed route map (throws "unrouted endpoint"
  // on anything not listed) proves the fetch is genuinely conditional and not
  // merely "usually empty". ─────────────────────────────────────────────────
  test("fetchLive: NO security-analysis call is made when desiredSecurityKeys is omitted/empty (no wasted calls, no break on old call sites)", () => {
    // Deliberately NO route for vulnerability-alerts / automated-security-fixes.
    const live = noThrow(() => script.fetchLive(ADAM, null, fakeApi(fetchLiveRoutes(ADAM)), []));
    expect(live.liveSecurityAnalysis).toEqual({});
  });

  test("fetchLive: WITH desiredSecurityKeys, both endpoints are called and bundled as liveSecurityAnalysis", () => {
    const api = fakeApi({
      ...fetchLiveRoutes(PLATFORM),
      [VULN]: () => "",
      [`repos/${PLATFORM}/automated-security-fixes`]: { enabled: true },
    });
    const live = script.fetchLive(PLATFORM, null, api, [], [
      "vulnerability_alerts",
      "automated_security_fixes",
    ]);
    expect(live.liveSecurityAnalysis).toEqual({
      vulnerabilityAlerts: { enabled: true },
      automatedSecurityFixes: { enabled: true },
    });
  });
});

// ── write-risk classification (the gate narrowing) ──────────────────────────
//
// scripts/repo-settings-write-risk.js decides which convergences a human must
// approve. Getting it wrong in one direction costs a click; getting it wrong
// in the other performs an unattended admin write that reduced protection on a
// production repo. So every case below is written from the second direction:
// the question each asks is "could this write leave the repo with FEWER
// constraints than it has now?", and anything the classifier cannot answer
// must come back GATED.

// A ruleset body carrying one required_status_checks rule with `contexts`.
function rsc(contexts, extraParams = {}) {
  return {
    name: "main",
    target: "branch",
    enforcement: "active",
    conditions: { ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] } },
    bypass_actors: [],
    rules: [
      {
        type: "required_status_checks",
        parameters: {
          strict_required_status_checks_policy: true,
          do_not_enforce_on_create: false,
          required_status_checks: contexts.map((context) => ({ context })),
          ...extraParams,
        },
      },
    ],
  };
}
const verdict = (w) => risk.classifyWrite(w).verdict;
// The ruleset-put write of `main` from `live` to `desired`.
const rulesetPut = (live, desired) => ({ kind: "ruleset-put", name: "main", live, desired });
const actor = (actor_id, actor_type) => ({ actor_id, actor_type, bypass_mode: "always" });

test.describe("repo-settings write-risk classification", () => {
  // The plan token cannot see live bypass_actors, so `live` below omits the
  // key. Only a DECLARED EMPTY desired list is provable without it (removal
  // only); everything else about the PUT is still classified normally.
  const unobservedLive = (contexts) => {
    const live = rsc(contexts);
    delete live.bypass_actors;
    return live;
  };
  const putWith = (live, desired) => risk.classifyWrite(rulesetPut(live, desired));
  const CANNOT_VERIFY = "cannot verify live bypass_actors";

  test("unobserved live bypass_actors + desired [] + only an added required check is safe", () => {
    const result = putWith(unobservedLive([]), { ...rsc(["a / a"]), bypass_actors: [] });
    expect(result.verdict).toBe("safe");
    expect(result.reason).toContain("removal-only");
    expect(result.reason).toContain("required check(s) added");
  });

  const desiredWithout = () => {
    const desired = rsc(["a / a"]);
    delete desired.bypass_actors;
    return desired;
  };
  for (const c of [
    { name: "unobserved live bypass_actors + desired omitted stays gated", desired: desiredWithout },
    {
      name: "unobserved live bypass_actors + desired non-empty stays gated",
      desired: () => ({
        ...rsc(["a / a"]),
        bypass_actors: [actor(5, "RepositoryRole")],
      }),
    },
  ]) {
    test(c.name, () => {
      const result = putWith(unobservedLive([]), c.desired());
      expect(result.verdict).toBe("gated");
      expect(result.reason).toContain(CANNOT_VERIFY);
    });
  }

  test("unobserved live bypass_actors + desired [] still gates a removed required check, for that reason", () => {
    const result = putWith(unobservedLive(["a / a", "b / b"]), {
      ...rsc(["a / a"]),
      bypass_actors: [],
    });
    expect(result.verdict).toBe("gated");
    expect(result.reason).not.toContain(CANNOT_VERIFY);
    expect(result.reason).toContain("b / b");
  });

  test("malformed (null) live bypass_actors stays gated even when desired is []", () => {
    const malformed = rsc([]);
    malformed.bypass_actors = null;
    for (const desired of [rsc(["a / a"]), { ...rsc(["a / a"]), bypass_actors: [] }]) {
      const result = putWith(malformed, desired);
      expect(result.verdict).toBe("gated");
      expect(result.reason).toContain(CANNOT_VERIFY);
    }
  });

  test("visible empty bypass_actors remains a real actor-add delta, and visible removal stays safe", () => {
    const base = rsc(["a / a"]);
    const withActor = { ...base, bypass_actors: [actor(5, "RepositoryRole")] };

    const added = putWith(base, withActor);
    expect(added.verdict).toBe("gated");
    expect(added.reason).toContain("RepositoryRole 5 = admin");

    const removed = putWith(withActor, base);
    expect(removed.verdict).toBe("safe");
    expect(removed.reason).toContain("bypass actor(s) removed");
  });

  // adamdaniel.ai's `main` required contexts as of #310, less the one missing.
  const SIX = [
    "e2e / e2e",
    "editorial / validate-content",
    "parity / parity",
    "preview-media / preview-media",
    "scan / scan",
    "visual-regression / approve-regression",
  ];
  const PRERELEASE = "prerelease-guard / prerelease-guard";

  test("the REAL outstanding drift (#310) classifies SAFE, so it applies unattended", () => {
    // adamdaniel.ai's `main` ruleset is missing `prerelease-guard /
    // prerelease-guard`; the manifest has it. That single item was pending
    // from 2026-08-27 to 2026-08-31 while four runs asked a human to approve
    // it. Adding a required check cannot reduce protection — this is exactly
    // the case the narrowing exists for, so it is asserted on the real values
    // rather than on a synthetic pair.
    const c = putWith(rsc(SIX), rsc([...SIX.slice(0, 3), PRERELEASE, ...SIX.slice(3)]));
    expect(c.verdict).toBe("safe");
    expect(c.reason).toContain(PRERELEASE);
  });

  test("REMOVING a required check is gated, and that is the same diff backwards", () => {
    // The mirror of the test above, and the one that matters: if the
    // classifier is direction-blind, both read the same and an unattended run
    // strips a repo's required checks.
    const c = putWith(rsc([...SIX, PRERELEASE]), rsc(SIX));
    expect(c.verdict).toBe("gated");
    expect(c.reason).toMatch(/required check\(s\) removed/);
  });

  test("relaxing enforcement, adding a bypass actor, or moving conditions is gated", () => {
    const base = rsc(["a / a"]);
    const withActor = { ...base, bypass_actors: [actor(5, "Integration")] };
    expect(verdict(rulesetPut(base, { ...base, enforcement: "disabled" }))).toBe("gated");
    expect(verdict(rulesetPut(base, withActor))).toBe("gated");
    // …and removing one is fine: fewer ways around the rules.
    expect(verdict(rulesetPut(withActor, base))).toBe("safe");
    const moved = { ref_name: { include: ["refs/heads/nothing"], exclude: [] } };
    expect(verdict(rulesetPut(base, { ...base, conditions: moved }))).toBe("gated");
  });

  test("dropping a whole rule is gated; adding one is safe", () => {
    const withChecks = rsc(["a / a"]);
    const withDeletion = { ...withChecks, rules: [...withChecks.rules, { type: "deletion" }] };
    expect(verdict(rulesetPut(withChecks, withDeletion))).toBe("safe");
    expect(verdict(rulesetPut(withDeletion, withChecks))).toBe("gated");
  });

  test("a pull_request rule's parameters are ALWAYS gated — direction is not modelled there", () => {
    // `required_approving_review_count`, the dismiss-stale flags and
    // `allowed_merge_methods` all live here and all have a weakening
    // direction. Rather than model five more orderings, the classifier
    // declines to reason about the rule at all. That is deliberate, and this
    // test is what stops someone "completing" it casually.
    const pr = (count) => ({
      ...rsc([]),
      rules: [{ type: "pull_request", parameters: { required_approving_review_count: count } }],
    });
    expect(verdict(rulesetPut(pr(1), pr(2)))).toBe("gated");
    expect(verdict(rulesetPut(pr(2), pr(1)))).toBe("gated");
  });

  test("it FAILS CLOSED on anything it has never seen", () => {
    // The property the whole design rests on: this is an allowlist. A ruleset
    // key GitHub adds next year, a required_status_checks parameter nobody has
    // modelled, an unknown write kind — every one of them must reach a human,
    // not the ungated lane.
    const base = rsc(["a / a"]);
    expect(verdict(rulesetPut(base, { ...base, some_future_github_key: true }))).toBe("gated");
    expect(verdict(rulesetPut(rsc(["a / a"]), rsc(["a / a"], { some_future_param: 3 })))).toBe(
      "gated",
    );
    expect(verdict({ kind: "who-knows", key: "x" })).toBe("gated");
    expect(verdict(null)).toBe("gated");
    // A context entry that is more than a bare `context` is a different
    // assertion (an integration_id pin), so it is not covered by "additions
    // only are safe".
    const pinned = rsc(["a / a"]);
    pinned.rules[0].parameters.required_status_checks = [
      { context: "a / a" },
      { context: "b / b", integration_id: 15368 },
    ];
    expect(verdict(rulesetPut(rsc(["a / a"]), pinned))).toBe("gated");
  });

  // [kind, key, live, desired, expected verdict]
  const flagOrPermission = (rows) =>
    rows.forEach(([kind, key, live, desired, expected]) =>
      expect(verdict({ kind, key, live, desired }), `${kind} ${key}: ${live} -> ${desired}`).toBe(
        expected,
      ),
    );

  test("repo flags are allowlisted by VALUE, not by key", () => {
    // Disabling a merge method removes a way to land code; enabling one adds
    // one. Same key, opposite verdicts. Cosmetic keys are deliberately absent
    // from the list — unmodelled means gated, which costs a click and never a
    // surprise.
    flagOrPermission([
      ["flag", "allow_rebase_merge", true, false, "safe"],
      ["flag", "allow_rebase_merge", false, true, "gated"],
      ["flag", "delete_branch_on_merge", false, true, "safe"],
      ["flag", "squash_merge_commit_title", "COMMIT_OR_PR_TITLE", "PR_TITLE", "gated"],
    ]);
  });

  test("Actions permissions follow the same direction rule", () => {
    const AP = "actions-permission";
    const FIRST = "first_time_contributors";
    const ALL = "all_external_contributors";
    flagOrPermission([
      [AP, "sha_pinning_required", false, true, "safe"],
      [AP, "sha_pinning_required", true, false, "gated"],
      [AP, "approval_policy", FIRST, ALL, "safe"],
      [AP, "approval_policy", ALL, FIRST, "gated"],
      // An unknown live value means the DIRECTION is unknown, not that the
      // move is fine.
      [AP, "approval_policy", null, ALL, "gated"],
    ]);
  });

  test("creating a ruleset or an environment only ever adds", () => {
    // GitHub enforces the UNION of a repo's rulesets, so one that does not
    // exist yet cannot be relaxing anything by coming into existence; and
    // an environment PUT on the CREATE path carries the manifest's own body.
    expect(verdict({ kind: "ruleset-post", name: "new", desired: rsc(["a / a"]) })).toBe("safe");
    expect(
      verdict({ kind: "environment-put", name: "repo-settings", create: true, desired: { reviewers: [] } }),
    ).toBe("safe");
  });

  test("updating an existing environment is gated: it could remove a reviewer or widen its branches (#1331)", () => {
    expect(verdict({ kind: "environment-put", name: "aws", create: false, desired: { reviewers: [] } })).toBe("gated");
    expect(verdict({ kind: "environment-put", name: "aws", desired: { reviewers: [] } })).toBe("gated");
  });

  test("classifyPlan aggregates, and one gated write gates the whole plan", () => {
    const flagPlan = (repo, live) => ({
      repo,
      patchBody: { allow_rebase_merge: !live },
      flagLive: { allow_rebase_merge: live },
      puts: [],
      posts: [],
      actionsPuts: [],
      envPuts: [],
    });
    const c = risk.classifyPlan([flagPlan("o/r", true), flagPlan("o/r2", false)]);
    expect(c.writes.length).toBe(2);
    expect(c.safe.length).toBe(1);
    expect(c.gated.length).toBe(1);
    expect(c.gated[0].repo).toBe("o/r2");
  });

  test("planUnfixables names what no approval can fix", () => {
    // The other half of the noise problem: a plan can be non-empty and contain
    // nothing this tool will write. Asking a human to approve THAT is asking
    // for something they cannot give through this workflow.
    const un = risk.planUnfixables([
      {
        repo: "o/r",
        manualOnly: ["default_branch"],
        skipped: ["odd"],
        unmanaged: ["stray"],
        envManualOnly: ["repo-settings"],
      },
    ]);
    expect(un.length).toBe(4);
    expect(un.join("\n")).toContain("default_branch");
    expect(un.join("\n")).toContain("repo-settings");
    expect(risk.classifyPlan([{ repo: "o/r", manualOnly: ["default_branch"] }]).writes.length).toBe(
      0,
    );
  });
});

// ── the classifier must know every bucket the plan can carry ────────────────
//
// This is the guard that was missing, and its absence was measured rather than
// imagined. `scripts/repo-settings-write-risk.js` merged on 2026-08-31 at
// 20:31; `securityWrites` (#355, Dependabot vulnerability alerts + automated
// security fixes) merged at 20:25 — six minutes earlier, on a branch cut before
// it. Both files merged CLEAN because they touch different regions, and every
// lint stayed green. But planWrites() iterated a hardcoded list of buckets, so
// security writes were invisible to it, which meant:
//
//   - a plan of ONLY security writes counted writes=0, took the "no applicable
//     writes" path, exited 0, and never applied — silently; and
//   - a plan mixing one safe ruleset write with a security DELETE counted
//     gated=0 and routed to the UNGATED lane, which would have disabled a
//     repo's security alerts with nobody asked.
//
// The second is a fail-OPEN in the module whose entire contract is failing
// closed. So the fix is not just "teach it about securityWrites" — it is this
// test, which reads buildFixPlan's OWN plan.push() and fails the moment a new
// bucket appears that the classifier has not been taught.
//
// AST, not regex (the house rule): the subject is which properties a specific
// object literal carries, which is a question about code STRUCTURE.
test.describe("write-risk classifier vs. the real fix plan", () => {
  function planPushKeys() {
    const ast = acorn.parse(fs.readFileSync(SCRIPT_PATH, "utf8"), { ecmaVersion: "latest" });
    const found = [];
    walk.simple(ast, {
      CallExpression(n) {
        const c = n.callee;
        if (
          c.type === "MemberExpression" &&
          c.object?.name === "plan" &&
          c.property?.name === "push" &&
          n.arguments[0]?.type === "ObjectExpression"
        ) {
          for (const p of n.arguments[0].properties) {
            const k = p.key && (p.key.name || p.key.value);
            if (k) found.push(k);
          }
        }
      },
    });
    return found;
  }

  test("every key buildFixPlan emits is one the classifier knows", () => {
    const keys = planPushKeys();
    // Non-vacuity: if the AST walk stops finding the call, this test would
    // otherwise pass over an empty list forever.
    expect(
      keys.length,
      "found no plan.push({...}) in audit-repo-settings.js — the walk is broken, " +
        "not the code under test",
    ).toBeGreaterThan(5);
    const unknown = keys.filter((k) => !risk.PLAN_KNOWN_KEYS.has(k));
    expect(
      unknown,
      `buildFixPlan emits ${JSON.stringify(unknown)}, which scripts/repo-settings-write-risk.js ` +
        "has never been taught. A bucket the classifier cannot see is a write the UNGATED " +
        "lane would apply unexamined. Add it to PLAN_WRITE_KEYS (and a classifyWrite case) " +
        "or to the unfixable/metadata lists, in the SAME PR that adds the surface.",
    ).toEqual([]);
  });

  test("an unrecognised bucket is GATED, not skipped", () => {
    // The structural half: even with the cross-check above, a bucket added
    // without running these lints must still fail closed at runtime.
    const c = risk.classifyPlan([{ repo: "o/r", someFutureSurface: [{ x: 1 }] }]);
    expect(c.writes.length, "an unknown bucket must COUNT as a write").toBe(1);
    expect(c.gated.length).toBe(1);
    expect(c.gated[0].reason).toMatch(/not known to the write-risk classifier/);
    // …but an EMPTY unknown bucket is not a write and must not gate anything,
    // or every plan would need a human forever.
    expect(risk.classifyPlan([{ repo: "o/r", someFutureSurface: [] }]).writes.length).toBe(0);
  });

  const securityPlan = (writes, extra = {}) =>
    risk.classifyPlan([{ repo: "o/r", ...extra, securityWrites: writes }]);

  test("security analysis: enabling is safe, DISABLING needs a human", () => {
    const enable = securityPlan([
      { key: "vulnerability_alerts", desired: true, method: "PUT" },
      { key: "automated_security_fixes", desired: true, method: "PUT" },
    ]);
    expect(enable.gated).toEqual([]);
    expect(enable.safe.length).toBe(2);

    const disable = securityPlan([{ key: "vulnerability_alerts", desired: false, method: "DELETE" }]);
    expect(disable.safe).toEqual([]);
    expect(disable.gated.length).toBe(1);
    expect(disable.gated[0].reason).toMatch(/DISABLED/);
  });

  test("a security write mixed with a safe write still gates the whole plan", () => {
    // The exact shape that would have slipped through: one write the
    // classifier likes, one it never saw.
    const c = securityPlan([{ key: "automated_security_fixes", desired: false, method: "DELETE" }], {
      patchBody: { allow_rebase_merge: false },
      flagLive: { allow_rebase_merge: true },
    });
    expect(c.writes.length).toBe(2);
    expect(c.safe.length).toBe(1);
    expect(c.gated.length).toBe(1);
  });
});

// The live state of adamdaniel.ai with the bypass actor removed from its
// feature ruleset — so the manifest is ADDING one — and its fix plan.
function bypassActorScan(manifest, feature = fixture("adamdaniel.ruleset-feature.json")) {
  return diffAgainstFixtures(manifest, ADAM, {
    rulesets: [fixture("adamdaniel.ruleset-main.json"), { ...feature, bypass_actors: [] }],
  });
}
function bypassActorPlan(feature) {
  const manifest = loadManifest();
  return script.buildFixPlan(manifest, [bypassActorScan(manifest, feature)]);
}

// ── the classifier must compare like with like ─────────────────────────────
//
// MEASURED on the first real run of the ungated lane
// (https://github.com/Adam-S-Daniel/cms-platform/actions/runs/33437449511):
// `cms-feature-branches` came back NEEDS-REVIEW on BOTH consumers with the
// reason "`conditions` differs" — on two repos whose conditions were
// identical. The real delta was a bypass actor.
//
// Cause: normalizeRuleset SORTS the live side (rules by type, contexts by
// context, bypass actors, and the ref_name globs), while the manifest lists
// them in whatever order a human wrote them — and repo-settings.yml writes
// this ruleset's include list as cms, claude, feat, fix, chore, test, ci,
// docs. Comparing sorted against unsorted makes array ORDER read as a
// difference, so the walk hits `conditions` first and returns before it ever
// reaches the key that actually changed.
//
// It failed CLOSED, so nothing was waved through. But a classifier that gates
// ordinary tightenings on array order recreates the daily-approval habit this
// whole mechanism exists to end, and it reports the wrong reason while doing
// it. buildFixPlan therefore hands the classifier `desiredSorted` — the
// manifest body under the same normalization the live side already went
// through — and `body` stays raw because that is what gets PUT.
test.describe("write-risk classification is not fooled by array order", () => {
  test("a bypass-actor add is named as such, not as a `conditions` diff", () => {
    // The real incident, reproduced: `cms-feature-branches` is the one library
    // entry that declares a bypass actor, and live carries none — so the
    // manifest is ADDING one. (Live-has / manifest-hasn't is the mirror case
    // and is safe: fewer ways around the rules.)
    const plan = bypassActorPlan();
    expect(plan.length).toBe(1);
    expect(plan[0].puts.length).toBe(1);
    expect(plan[0].puts[0].name).toBe("cms-feature-branches");
    // The seam itself: the classifier's desired side must be normalized the
    // same way the live side is.
    expect(
      plan[0].puts[0].desiredSorted,
      "buildFixPlan must hand the classifier a normalized desired body",
    ).toEqual(script.sortRuleset(plan[0].puts[0].body));

    const c = risk.classifyPlan(plan);
    expect(c.gated.length, "removing a bypass actor is safe; ADDING one is not").toBe(1);
    expect(
      c.gated[0].reason,
      "the reason must name the key that actually changed — a wrong reason sends a " +
        "human to look at the wrong thing",
    ).toMatch(/bypass actor/);
    expect(c.gated[0].reason).not.toMatch(/`conditions` differs/);
  });

  test("array order alone is never a delta", () => {
    // The direct form of the same property, at the level the bug lived.
    const sorted = rsc(["a / a"]);
    sorted.conditions.ref_name.include = ["refs/heads/a/**", "refs/heads/b/**"];
    sorted.rules.unshift({ type: "deletion" });
    // Same ruleset, human-written order, plus ONE added required check.
    const scrambled = structuredClone(sorted);
    scrambled.conditions.ref_name.include = ["refs/heads/b/**", "refs/heads/a/**"];
    scrambled.rules.reverse();
    scrambled.rules.find(
      (r) => r.type === "required_status_checks",
    ).parameters.required_status_checks = [{ context: "b / b" }, { context: "a / a" }];

    const c = risk.classifyPlan([
      {
        repo: "o/r",
        puts: [
          {
            name: "main",
            live: sorted,
            body: scrambled,
            desiredSorted: script.sortRuleset(scrambled),
          },
        ],
      },
    ]);
    expect(c.gated, "only the ADDED check differs; order must not gate").toEqual([]);
    expect(c.safe.length).toBe(1);
    expect(c.safe[0].reason).toMatch(/required check\(s\) added — b \/ b/);
  });
});

// A gated write must arrive at the reviewer as a DIFF, not as a full manifest
// body. #396: the approval issue said "1 bypass actor(s) added" and then
// printed two 1.2 kB ruleset bodies under "The full plan", with no way to see
// WHICH actor or WHAT else the PUT would move. The plan now carries the
// per-facet delta the audit already computed, and the gated reason names the
// actor.
test.describe("the plan carries a concise per-write diff (#396)", () => {
  test("a ruleset PUT carries `changes`: only the facets that differ, live -> desired", () => {
    expect(bypassActorPlan()[0].puts[0].changes).toEqual([
      { facet: "bypass_actors", live: [], desired: [actor(5, "RepositoryRole")] },
    ]);
  });

  test("the gated reason NAMES the added actor, not just a count", () => {
    const c = risk.classifyPlan(bypassActorPlan());
    expect(c.gated.length).toBe(1);
    expect(c.gated[0].reason).toMatch(
      /bypass actor\(s\) added: RepositoryRole 5 = admin \(bypass: always\)/,
    );
  });

  test("planDocument renders every write with its verdict, reason and changes", () => {
    const plan = bypassActorPlan();
    const doc = script.planDocument(plan, risk.classifyPlan(plan));
    expect(doc.writes.length).toBe(1);
    expect(doc.writes[0]).toMatchObject({
      repo: ADAM,
      kind: "ruleset-put",
      name: "cms-feature-branches",
      verdict: "gated",
    });
    expect(doc.writes[0].changes).toEqual(plan[0].puts[0].changes);
    expect(doc.unfixables).toEqual([]);
    // The document is what crosses the job boundary as JSON; it must survive it.
    expect(JSON.parse(JSON.stringify(doc))).toEqual(doc);
  });

  test("planDocument: a flag, an actions permission and a security write each carry a one-facet change", () => {
    const plan = [
      {
        repo: "o/r",
        patchBody: { allow_rebase_merge: false },
        flagLive: { allow_rebase_merge: true },
        actionsPuts: [
          {
            endpoint: "repos/o/r/actions/permissions",
            key: "sha_pinning_required",
            live: false,
            body: { enabled: true, allowed_actions: "all", sha_pinning_required: true },
          },
        ],
        securityWrites: [
          {
            endpoint: "repos/o/r/vulnerability-alerts",
            method: "PUT",
            key: "vulnerability_alerts",
            desired: true,
          },
        ],
      },
    ];
    const doc = script.planDocument(plan, risk.classifyPlan(plan));
    expect(doc.writes.map((w) => w.changes)).toEqual([
      [{ facet: "allow_rebase_merge", live: true, desired: false }],
      [{ facet: "sha_pinning_required", live: false, desired: true }],
      [{ facet: "vulnerability_alerts", live: null, desired: true }],
    ]);
    expect(doc.writes.every((w) => w.verdict === "safe")).toBe(true);
  });

  test("printFixPlan prints the changes ABOVE the full body, so the log reads the same way the issue does", () => {
    const plan = bypassActorPlan();
    const lines = captureLog(() => script.printFixPlan(plan));
    const put = lines.findIndex((l) =>
      /^ {3}PUT repos\/Adam-S-Daniel\/adamdaniel\.ai\/rulesets\//.test(l),
    );
    expect(put).toBeGreaterThan(-1);
    expect(lines[put + 1]).toMatch(/^ {5}bypass_actors: \[\] -> \[\{"actor_id":5/);
    expect(lines[put + 2]).toMatch(/^ {5}full body: \{"name":"cms-feature-branches"/);
  });
});

// Follow-up on #397: the first diff said `RepositoryRole#5 (always)` and the
// reviewer's reply was "What is RepositoryRole#5? And I'd like to see what
// ruleset cms-feature-branches is". An id is not an answer; neither is a name
// with nothing to click.
test.describe("the plan says WHAT the actor and the ruleset are (#397 review)", () => {
  test("describeActor decodes GitHub's fixed RepositoryRole ids", () => {
    const { describeActor } = risk;
    for (const [input, expected] of [
      [actor(5, "RepositoryRole"), "RepositoryRole 5 = admin (bypass: always)"],
      [
        { actor_id: 4, actor_type: "RepositoryRole", bypass_mode: "pull_request" },
        "RepositoryRole 4 = write (bypass: pull_request)",
      ],
      [{ actor_id: 2, actor_type: "RepositoryRole" }, "RepositoryRole 2 = maintain"],
      // An id this table does not know is shown raw, never guessed.
      [{ actor_id: 9, actor_type: "RepositoryRole" }, "RepositoryRole 9"],
      [actor(1, "OrganizationAdmin"), "OrganizationAdmin (bypass: always)"],
      [{ actor_id: 123, actor_type: "Team" }, "Team 123"],
    ]) {
      expect(describeActor(input)).toBe(expected);
    }
  });

  const RULES_URL = "https://github.com/Adam-S-Daniel/adamdaniel.ai/rules/15756474";

  test("a ruleset PUT carries `context`: the live ruleset's id, its settings URL and the refs it covers", () => {
    const plan = bypassActorPlan();
    const put = plan[0].puts[0];
    expect(put.context).toEqual({
      id: 15756474,
      url: RULES_URL,
      target: "branch",
      refs: ["chore", "ci", "claude", "cms", "docs", "feat", "fix", "test"].map(
        (b) => `refs/heads/${b}/**`,
      ),
    });
    // …and it reaches the document the issue renders from.
    const doc = script.planDocument(plan, risk.classifyPlan(plan));
    expect(doc.writes[0].context).toEqual(put.context);
  });

  test("the URL is derived when the live body carries no _links (older captures, other callers)", () => {
    const put = bypassActorPlan(fixtureWithout("adamdaniel.ruleset-feature.json", "_links"))[0]
      .puts[0];
    expect(put.context.url).toBe(RULES_URL);
  });
});

// ── tracking-issue lifecycle vs an in-flight apply (#954) ────────────────────
// runIssueLifecycle takes an injectable `api` (default: the gh-backed one), so
// the whole lifecycle runs here against a recording fake with no network.
test.describe("audit-repo-settings.js — issue lifecycle and the apply workflow (#954)", () => {
  const s = script;
  const NOW = "2026-11-03T09:17:00Z";
  const ISSUE_ENDPOINT = `repos/${s.ISSUE_REPO}/issues?state=open&labels=ci&per_page=100`;
  const RUNS = (status) =>
    `repos/${s.ISSUE_REPO}/actions/workflows/${s.APPLY_WORKFLOW_FILE}/runs?status=${status}&per_page=100`;
  const FINDING = [{ repo: "o/r", kind: "flag-drift", key: "has_wiki", live: true, desired: false }];
  const IN_PROGRESS = { in_progress: [{ html_url: "https://github.com/o/r/actions/runs/1" }] };

  // Recording fake: routes GETs by exact endpoint, records every write.
  function lifecycleApi({ issue = null, applyRuns = {}, applyThrows = false } = {}) {
    const calls = [];
    const api = (endpoint, opts = {}) => {
      calls.push({
        endpoint,
        method: opts.method || (opts.fields ? "POST" : "GET"),
        fields: opts.fields,
      });
      if (endpoint === ISSUE_ENDPOINT) return JSON.stringify(issue ? [issue] : []);
      for (const status of ["in_progress", "queued"]) {
        if (endpoint === RUNS(status)) {
          if (applyThrows) throw new Error("HTTP 403: Resource not accessible");
          return JSON.stringify({ workflow_runs: applyRuns[status] || [] });
        }
      }
      if (endpoint.endsWith("/comments?per_page=100&page=1")) return JSON.stringify([]);
      return JSON.stringify({ number: 99, html_url: "https://github.com/o/r/issues/99" });
    };
    return { api, calls };
  }
  const writes = (calls) => calls.filter((c) => c.method !== "GET");
  const quiet = (fn) => {
    const log = console.log;
    const err = console.error;
    console.log = () => {};
    console.error = () => {};
    try {
      return fn();
    } finally {
      console.log = log;
      console.error = err;
    }
  };
  const open = () => ({ number: 949, body: `${s.MARKER}\nold body` });
  const run = (api, over = {}) =>
    quiet(() =>
      s.runIssueLifecycle({
        findings: FINDING,
        informational: [],
        label: "ci",
        dryRun: false,
        nowIso: NOW,
        api,
        env: {},
        ...over,
      }),
    );

  test("drift with an apply run in progress files NOTHING (the #949 shape)", () => {
    const { api, calls } = lifecycleApi({ applyRuns: IN_PROGRESS });
    expect(run(api)).toBe(0);
    expect(writes(calls)).toEqual([]);
  });

  test("a QUEUED apply run defers too; a run parked at the reviewer gate (status `waiting`) is never asked about", () => {
    const queued = lifecycleApi({
      applyRuns: { queued: [{ html_url: "https://github.com/o/r/actions/runs/2" }] },
    });
    expect(run(queued.api)).toBe(0);
    expect(writes(queued.calls)).toEqual([]);
    expect(s.findApplyRunsInFlight(queued.api)).toEqual(["https://github.com/o/r/actions/runs/2"]);
    // `waiting` can last for days; deferring on it would mute the alert.
    expect(queued.calls.some((c) => c.endpoint.includes("status=waiting"))).toBe(false);
  });

  test("drift with an existing issue and an apply in flight does not comment either", () => {
    const { api, calls } = lifecycleApi({ issue: open(), applyRuns: IN_PROGRESS });
    expect(run(api)).toBe(0);
    expect(writes(calls)).toEqual([]);
  });

  test("drift with no apply in flight still opens the tracking issue", () => {
    const { api, calls } = lifecycleApi();
    expect(run(api)).toBe(0);
    const w = writes(calls);
    expect(w).toHaveLength(2); // label create + issue create
    expect(w[1].endpoint).toBe(`repos/${s.ISSUE_REPO}/issues`);
  });

  test("an unreadable apply-run list fails OPEN: the alert is still filed", () => {
    const { api, calls } = lifecycleApi({ applyThrows: true });
    expect(run(api)).toBe(0);
    expect(writes(calls).some((c) => c.endpoint === `repos/${s.ISSUE_REPO}/issues`)).toBe(true);
  });

  test("a clean scan comments (linking the clean run) and closes the open tracking issue, even with an apply in flight", () => {
    const { api, calls } = lifecycleApi({ issue: open(), applyRuns: IN_PROGRESS });
    const env = {
      GITHUB_SERVER_URL: "https://github.com",
      GITHUB_REPOSITORY: "Adam-S-Daniel/cms-platform",
      GITHUB_RUN_ID: "123456",
    };
    expect(run(api, { findings: [], env })).toBe(0);
    const w = writes(calls);
    expect(w.map((c) => c.endpoint)).toEqual([
      `repos/${s.ISSUE_REPO}/issues/949/comments`,
      `repos/${s.ISSUE_REPO}/issues/949`,
    ]);
    expect(w[0].fields[0]).toContain(
      "clean run: https://github.com/Adam-S-Daniel/cms-platform/actions/runs/123456",
    );
    expect(w[1]).toMatchObject({ method: "PATCH", fields: ["state=closed", "state_reason=completed"] });
  });

  test("--dry-run closes and files nothing", () => {
    const open949 = lifecycleApi({ issue: open() });
    expect(run(open949.api, { findings: [], dryRun: true })).toBe(0);
    expect(writes(open949.calls)).toEqual([]);
  });

  test("buildCloseComment omits the run link outside Actions; runUrlFromEnv needs all three vars", () => {
    expect(s.buildCloseComment({ nowIso: NOW })).not.toContain("clean run");
    expect(s.runUrlFromEnv({})).toBe("");
    expect(
      s.runUrlFromEnv({ GITHUB_SERVER_URL: "https://github.com", GITHUB_REPOSITORY: "o/r" }),
    ).toBe("");
  });

  test("the audit workflow can read the apply workflow's runs and has no write-credential trigger", () => {
    const { parseYaml, events } = require("./workflow-yaml-utils");
    const workflows = path.resolve(__dirname, "../.github/workflows");
    const doc = parseYaml(fs.readFileSync(path.join(workflows, "repo-settings-audit.yml"), "utf8"));
    expect(doc.permissions).toMatchObject({ contents: "read", issues: "write", actions: "read" });
    // `issues: write` under workflow_run breaks the trust-boundary lint.
    expect(events(doc.on)).not.toContain("workflow_run");
    expect(fs.existsSync(path.join(workflows, s.APPLY_WORKFLOW_FILE))).toBe(true);
  });
});

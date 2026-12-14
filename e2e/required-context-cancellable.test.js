// @lane: local — PURE-FS lint over repo-settings.yml, every workflow in this
// repo, AND every thin caller under examples/site/.github/workflows; no browser,
// no build, no network. Runs in self-ci.yml's node-unit-lints lane.
//
// PLATFORM-INTERNAL: it reads the root repo-settings.yml and the platform's OWN
// workflow DEFINITIONS, which no consumer ships, so it is in PLATFORM_META_SPECS
// and testIgnore'd on every CONSUMER lane. That makes it only HALF the coverage:
// its CONSUMER-mode sibling `e2e/consumer-required-context-cancellable.test.js`
// (deliberately absent from the registry; reads `<SITE_ROOT>/.github/workflows/`
// and the consumer's `.cms-platform/` checkout) covers what a site actually
// ships. Neither substitutes for the other.
//
// ── THE INVARIANT: NO REQUIRED CONTEXT MAY END `cancelled` ───────────────
//
// A cancelled required check is an UNBLOCKABLE merge block. GitHub's merge API
// answers
//
//     405 Required status check "<ctx>" is cancelled
//
// and NOTHING overrides it — not auto-merge, an explicit merge call, a nudge
// bot or an admin. The PR reads all-green and never lands; the cause is one
// line three screens away, often in another repository.
//
// ── WHY THE INVARIANT IS STATED AS AN OUTCOME, NOT AS A FORBIDDEN KEY ────
//
// This file used to be `required-context-concurrency.test.js` and enforced ONE
// cause: a `concurrency` declaration governing the publishing job
// (cms-platform#285), still enforced below. Naming the guard after one cause let
// a SECOND ship underneath it. v0.1.87 deleted every `concurrency` group from
// every required-context publisher; four days later, on adamdaniel.ai PRs #3202
// and #3217, three required contexts concluded `cancelled` anyway:
//
//     #3217  preview-media / preview-media  cancelled  15:22:25Z → 15:52:45Z  30m20s
//     #3217  parity / parity                cancelled  15:22:19Z → 15:52:45Z  30m26s
//     #3202  parity / parity                cancelled  04:40:11Z → 05:10:27Z  30m16s
//
// Every one sat on a 30-minute wall: `timeout-minutes` was the cause. A JOB
// KILLED AT ITS `timeout-minutes` WALL REPORTS CONCLUSION `cancelled`, NOT
// `timed_out` (`timed_out` is already alertable in scripts/audit-scheduled-runs.js's
// BAD_CONCLUSIONS). cms-platform#289.
//
// SCOPE, STATED HONESTLY: both PRs also carried `e2e / e2e: failure`. What is
// DEMONSTRATED is the MECHANISM; the wedge-with-everything-else-green case has
// not been observed. AGGRAVATING: deleting the groups in v0.1.87 increases runner
// QUEUEING, which is charged against the same wall, so the #285 fix may make the
// #289 route MORE likely.
//
// ── WHAT THIS LINT CAN SEE, AND WHAT IT CANNOT ──────────────────────────
//
// `cancellationHazards()` in required-context-cancellable-utils.js reports four
// structural causes, each read off parsed workflow YAML:
//
//   1. `concurrency` at any of the four sites that can govern the job (#285).
//   2. `timeout-minutes` ON THE PUBLISHING JOB (#289).
//   3. `strategy.fail-fast` not explicitly false on a MATRIX publisher.
//   4. `needs:` without `always()` — the gate SKIPS instead of reporting.
//
// IT CANNOT SEE: a human pressing Cancel, `gh run cancel`, GitHub's 6-hour job
// and 35-day run ceilings, an evicted runner, an org-level cancellation policy.
//
// ── WHY THE #285 CARVE-OUT WAS DROPPED (cause 1) ────────────────────────
//
// AGENTS.md's headline rule says a job publishing a REQUIRED context that can
// fire more than once on one head sha gets no `concurrency` block at all; a
// later bullet reads as a carve-out for `push` / `synchronize`-only jobs. An
// earlier version implemented the carve-out; two findings killed it:
//
//   1. THE PREMISE IS FALSE, MEASURED IN PRODUCTION. adamdaniel.ai PR #3006
//      (2026-08-09): opened 01:57:10Z, head_ref_force_pushed 01:57:38Z, and
//      visual-regression runs 31289327061 (cancelled) and 31289327099 (skipped)
//      BOTH created 01:57:41Z carrying head_sha 68d7c777. Webhook latency lands
//      the `opened` run on the force-pushed SHA, and `opened`/`synchronize`
//      cannot be dropped or the context never reports. NO trigger set makes a
//      shared key collision-free.
//   2. THE TRIGGER FIX CANNOT REACH PRODUCTION; THE REUSABLE-SIDE FIX CAN.
//      `concurrency` and `timeout-minutes` live in the PLATFORM reusable, carried
//      by a `platform_ref` bump. `pull_request.types` lives in the CONSUMER's
//      caller, which nothing propagates: `platform-bump.yml` seeds only a
//      WHOLLY-MISSING caller and `check-platform-pin-consistency.js`'s
//      `structuralShape()` excludes `on:`. A template-only `types:` change would
//      have reached neither site while THIS lint reported green forever.
//
// So neither rule has exemptions, and a bigger wall only moves the number. THE
// COST IS ACCEPTED: superseded runs finish instead of being cancelled, and a
// runaway job is bounded by a wall on a job nobody requires. Runner minutes are
// recoverable; a wedged required check has no operator remedy.
//
// ── WHY THIS PARSES YAML AND NEVER GREPS IT ──────────────────────────────
//
// A regex reads clean on structure it cannot see (an aliased `types:` list, a
// flow-style `on: [pull_request, push]`, a `concurrency:` or `timeout-minutes:`
// inherited through a merge key), and a BARE `on:` key can parse as the BOOLEAN
// `true` under YAML 1.1, hence `workflowOn()` rather than `doc.on`.
const fs = require("node:fs");
const path = require("node:path");
const { test, expect } = require("./base");
const { listWorkflows, readWorkflow, parseYaml, jobs, events } = require("./workflow-yaml-utils");
const {
  publishKind,
  concurrencyDeclarations,
  timeoutDeclarations,
  failFastDeclarations,
  gateShapeDeclarations,
  cancellationHazards,
  reusableBasename,
  splitContext,
  requiredContexts,
  workflowOn,
  describeConcurrency,
  dynamicNameSkeleton,
  stripMatrixSuffix,
  FIX_ADVICE,
} = require("./required-context-cancellable-utils");

const REPO_ROOT = path.resolve(__dirname, "..");
const MANIFEST_PATH = path.join(REPO_ROOT, "repo-settings.yml");
const PLATFORM_WORKFLOW_DIR = path.join(REPO_ROOT, ".github", "workflows");
const PLATFORM_LABEL = path.join(".github", "workflows");
const CALLER_DIR = path.join(REPO_ROOT, "examples", "site", ".github", "workflows");
const CALLER_LABEL = path.join("examples", "site", ".github", "workflows");
const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

// The ruleset protecting THIS repo's default branch: its required_status_checks
// are the SSOT, so a fifth required context automatically comes under the guard.
const PLATFORM_RULESET = "platform-main";
// The ruleset protecting BOTH consumers' default branch, published by the thin
// callers this repo ships.
const CONSUMER_RULESET = "consumer-main";

// SCOPE LIMIT. repo-settings.yml's THIRD ruleset, `cms-feature-branches`
// (both consumers, refs/heads/{cms,claude,feat,fix,chore,test,ci,docs}/**),
// requires one BARE context, `validate-content`, which no caller job is named
// (the callers publish `editorial / validate-content` under consumer-main), so
// scanning it would fail `assertResolved` on a repo-settings question, not a
// cancellation one. No live exposure: cms-editorial-workflow.yml's
// `validate-content` is already guarded via consumer-main and clean against all
// four causes. Resolve the bare-context question first; only then add it here.

const contextsOf = (rulesetName) => requiredContexts(parseYaml(fs.readFileSync(MANIFEST_PATH, "utf8")) || {}, rulesetName);

// `{ doc, jobList }`, or null when unreadable or not a mapping. A YAML syntax
// error returns null too — actionlint owns YAML validity.
function loadWorkflow(file) {
  let raw, doc;
  try {
    raw = fs.readFileSync(file, "utf8");
    doc = parseYaml(raw);
  } catch {
    return null;
  }
  if (!doc || typeof doc !== "object") return null;
  return { doc, jobList: jobs(raw) };
}

// ── THE ONE SCANNER BOTH PASSES USE ──────────────────────────────────────
//
// For every required context, find the job(s) that publish it and report every
// hazard governing them. A context is BARE (`node-unit-lints`) or
// CALLER/REUSABLE-shaped (`scan / scan`). The bare arm also follows a `uses:`:
// a group on the reusable's workflow level governs the run that produces the
// caller's check-run, and NOT following it is the miss (M3) that let a required
// platform context published through a reusable pass green.
//
// `resolved` counts (file, job) matches per context — zero is a hard failure
// upstream: a required context nothing publishes deadlocks every PR, and a lint
// that matches nothing asserts nothing.
function scanCallers({ contexts, callerFiles, callerLabel, reusableDir }) {
  const offenders = [];
  const unreadable = [];
  const resolved = new Map(contexts.map((c) => [c, 0]));
  let examined = 0;

  for (const callerFile of callerFiles) {
    const caller = loadWorkflow(callerFile);
    if (!caller) continue;
    examined += 1;
    const triggers = events(workflowOn(caller.doc)).join(", ") || "(no `on:`)";
    const label = path.join(callerLabel, path.basename(callerFile));

    for (const callerJob of caller.jobList) {
      for (const context of contexts) {
        const { callerHalf, reusableHalf } = splitContext(context);
        const how = publishKind(callerJob.name, callerJob.value, callerHalf);
        if (!how) continue;

        const uses = (callerJob.value || {}).uses;
        const basename = reusableBasename(uses);
        const reusablePath = basename ? path.join(reusableDir, basename) : null;
        const reusable = reusablePath && fs.existsSync(reusablePath) ? loadWorkflow(reusablePath) : null;
        // One offender line per hazard, with `detail` naming how it was matched.
        const report = (hazards, detail) => {
          for (const { where, what, fix } of hazards) {
            offenders.push(`${label} → required context \`${context}\` (${detail}) — ${where} ${what}. ${fix}`);
          }
        };

        if (reusableHalf == null) {
          // Bare context: the caller job reports it directly.
          resolved.set(context, resolved.get(context) + 1);
          report(
            cancellationHazards({ callerDoc: caller.doc, callerJob: callerJob.value, reusableDoc: reusable ? reusable.doc : null }),
            `job \`${callerJob.name}\` matched by ${how}${basename ? `; calls reusable ${basename}` : ""}; triggers: ${triggers}`,
          );
          continue;
        }

        // Two-part context: it exists ONLY if the caller job calls a reusable
        // this repo owns with a job matching the second half. A caller job with
        // NO `uses:` publishes the BARE `<job>`, so it owes nothing here.
        if (uses == null) continue;

        // THE REUSABLE IS UNREADABLE — report, never skip. A `continue` here
        // used to discard the CALLER-side declarations too: lowercasing the
        // owner in a caller's `uses:` (which GitHub resolves identically) turned
        // a real cancelling group from 1 failed into 15 passed. The owner match
        // is case-insensitive now, but a renamed reusable or a stale pinned
        // `.cms-platform` checkout is the same class, so the blind spot itself
        // is reported.
        if (!reusable) {
          unreadable.push(
            `${label} job \`${callerJob.name}\` publishes the first half of required ` +
              `context \`${context}\` through \`uses: ${uses}\`, which ` +
              `does not resolve to a readable workflow under ${reusableDir}. This lint cannot ` +
              `see whether that reusable declares a \`concurrency:\` block, so the rule is ` +
              `UNENFORCED for this context.`,
          );
          report(
            cancellationHazards({ callerDoc: caller.doc, callerJob: callerJob.value }),
            `caller job \`${callerJob.name}\` matched by ${how}; reusable \`${uses}\` UNREADABLE, so ` +
              `only the caller side was checked; triggers: ${triggers}`,
          );
          continue;
        }
        for (const reusableJob of reusable.jobList) {
          if (!publishKind(reusableJob.name, reusableJob.value, reusableHalf)) continue;
          resolved.set(context, resolved.get(context) + 1);
          report(
            cancellationHazards({
              callerDoc: caller.doc,
              callerJob: callerJob.value,
              reusableDoc: reusable.doc,
              reusableJob: reusableJob.value,
            }),
            `caller job \`${callerJob.name}\` matched by ${how}; reusable ${basename} job ` +
              `\`${reusableJob.name}\`; caller triggers: ${triggers}`,
          );
        }
      }
    }
  }

  return { offenders, unreadable, resolved, examined };
}

// Scan, then assert: something parsed, nothing unreadable, every context
// resolved, no offenders.
//
// An unreadable reusable gets its OWN assertion rather than riding on
// `resolved`, which is keyed per CONTEXT across all files: a context with TWO
// publishers (`e2e / e2e` had e2e-stub.yml and e2e-tests.yml until v0.1.222,
// docs/CI-INVARIANTS.md "A required context has one publisher") leaves the
// counter at 1 when one goes unresolvable — the case the live bypass
// reproduced on.
function assertNeverCancellable({ rulesetName, callerFiles, callerLabel, nothingParsed }) {
  const { offenders, unreadable, resolved, examined } = scanCallers({
    contexts: contextsOf(rulesetName),
    callerFiles,
    callerLabel,
    reusableDir: PLATFORM_WORKFLOW_DIR,
  });
  expect(examined, nothingParsed).toBeGreaterThan(0);
  expect(
    unreadable,
    `a caller under ${callerLabel} publishes a required context through a reusable this lint ` +
      `cannot read, so the never-cancelled invariant is UNENFORCED there. Fix the \`uses:\` (or ` +
      `the checkout that should have supplied the reusable) — do not widen this lint to ignore it.`,
  ).toEqual([]);
  expect(
    [...resolved.entries()].filter(([, n]) => n === 0).map(([ctx]) => ctx),
    `these \`${rulesetName}\` required contexts resolve to NO job under ${callerLabel} — a ` +
      `required context nothing publishes deadlocks every PR on that ruleset, and a lint that ` +
      `matches nothing asserts nothing. Either a job was renamed (fix the ruleset or the job) ` +
      `or this lint stopped looking (fix the lint).`,
  ).toEqual([]);
  expect(offenders, `${FIX_ADVICE}Offenders:\n  ` + offenders.join("\n  ")).toEqual([]);
}

test.describe("a required status context can never end `cancelled`", () => {
  test("required_status_checks parses out of repo-settings.yml", () => {
    // A required set that silently empties makes the gates below vacuous.
    for (const [ruleset, gate] of [
      [PLATFORM_RULESET, "platform"],
      [CONSUMER_RULESET, "consumer"],
    ]) {
      expect(
        contextsOf(ruleset),
        `ruleset_library.${ruleset}.rules[required_status_checks] must yield at least ` +
          `one context — an empty set makes the ${gate} gate below vacuous`,
      ).not.toEqual([]);
    }
  });

  // ── PASS 1: the PLATFORM's own required contexts ────────────────────────
  //
  // `platform-main` requires six BARE contexts published by self-ci.yml, plus
  // `scan / scan` (#525) through self-secrets-scan.yml's LOCAL `uses:
  // ./.github/workflows/secrets-scan.yml`, which `reusableBasename` resolves.
  // self-ci.yml carried `group: self-ci-<event>-<pr|ref>` with
  // `cancel-in-progress: true` until #285; this pass keeps it gone, and keeps the
  // six free of `timeout-minutes` (#289).
  test("no platform required-context job can be cancelled structurally", () => {
    const files = listWorkflows();
    // `listWorkflows()` returns ABSOLUTE paths while `readWorkflow()` takes a
    // BASENAME — passing the former made an earlier lint here throw ENOENT on
    // every file, which a blanket try/catch swallowed, so it examined zero files
    // and passed. Hence the counters.
    expect(files.length, "listWorkflows() returned nothing — this lint would pass vacuously").toBeGreaterThan(0);
    assertNeverCancellable({
      rulesetName: PLATFORM_RULESET,
      callerFiles: files,
      callerLabel: PLATFORM_LABEL,
      nothingParsed: "no workflow parsed — this lint would pass vacuously",
    });
  });

  // ── PASS 2: the CONSUMER contexts, as this repo TEMPLATES them ──────────
  //
  // The `consumer-main` contexts are published as `<caller job> / <reusable
  // job>` by the thin callers under `examples/site/.github/workflows/`, never by
  // the `workflow_call` reusables alone, so Pass 1 cannot see them — #285, a
  // consumer-side incident, would sail past it.
  //
  // The second half resolves against the WORKING TREE's reusables, not the tag
  // the templates pin: deliberately a PRE-RELEASE gate, catching a group added in
  // this PR before a tag carries it. The CONSUMER-mode sibling covers the pinned
  // tag and the site's drifted copy.
  test("no consumer required context can be cancelled, as templated here", () => {
    // Read OUTSIDE any try: an absent or emptied caller directory must fail
    // loudly rather than read as "nothing to check".
    const callerFiles = fs
      .readdirSync(CALLER_DIR)
      .filter((f) => /\.ya?ml$/.test(f))
      .sort()
      .map((f) => path.join(CALLER_DIR, f));
    expect(
      callerFiles.length,
      `${CALLER_LABEL} listed no workflows — the consumer-template pass would assert nothing`,
    ).toBeGreaterThan(0);
    assertNeverCancellable({
      rulesetName: CONSUMER_RULESET,
      callerFiles,
      callerLabel: CALLER_LABEL,
      nothingParsed: "no caller parsed — this lint would pass vacuously",
    });
  });
});

// The detector must fire on every shape a future edit could ship, and on none of
// the innocent ones, or the gate above regresses to a green no-op.
test.describe("publishKind — a job's context is its `name:`, falling back to its id", () => {
  test("matches on the job id when no `name:` is set", () => {
    expect(publishKind("node-unit-lints", {}, "node-unit-lints")).toContain("job id");
    expect(publishKind("node-unit-lints", {}, "actionlint")).toBe(null);
  });

  test("matches a plain `name:` that differs from the job id", () => {
    // An id-only matcher sails straight past this REQUIRED context.
    expect(publishKind("foo", { name: "node-unit-lints" }, "node-unit-lints")).toContain("name:");
  });

  test("still matches the id when a `name:` is set — a deliberate superset", () => {
    expect(publishKind("node-unit-lints", { name: "Lints" }, "node-unit-lints")).toContain("job id");
  });

  test("a DYNAMIC `name:` matches only what its literal skeleton can expand to", () => {
    // The real one in this repo: repo-settings-pat-verify.yml's `verify` job.
    const dynamic = { name: "verify ${{ matrix.owner }} PAT" };
    expect(publishKind("verify", dynamic, "node-unit-lints")).toBe(null);
    expect(publishKind("verify", dynamic, "verify Adam-S-Daniel PAT")).toContain("skeleton");
    // …and one that CAN expand to a required context is caught conservatively.
    expect(publishKind("x", { name: "${{ matrix.k }}-unit-lints" }, "node-unit-lints")).toContain("skeleton");
    expect(dynamicNameSkeleton("verify ${{ matrix.owner }} PAT").test("verify x PAT")).toBe(true);
  });

  // A matrix job publishes `<name> (<matrix values>)`, never the bare name.
  test("a MATRIX job matches the expanded `<name> (…)` form of a required context", () => {
    const matrixJob = { strategy: { matrix: { os: ["ubuntu-latest"] } } };
    expect(publishKind("check", matrixJob, "check (ubuntu-latest)")).toContain("matrix expansion");
    // One level deep and anchored at the END: an unrelated context is not swept in.
    expect(publishKind("check", matrixJob, "other (ubuntu-latest)")).toBe(null);
    // Without `strategy.matrix` the suffix is NOT stripped.
    expect(publishKind("check", {}, "check (ubuntu-latest)")).toBe(null);
    expect(stripMatrixSuffix("check (ubuntu-latest, 20)")).toBe("check");
  });
});

// Including on the REUSABLE, where BOTH live consumer offenders hid theirs.
test.describe("cause 1 — concurrencyDeclarations: all four sites, presence not value", () => {
  test("reports all four declaration sites, and none when there are none", () => {
    expect(concurrencyDeclarations({ callerDoc: {}, callerJob: {} })).toEqual([]);
    const all = concurrencyDeclarations({
      callerDoc: { concurrency: { group: "a" } },
      callerJob: { concurrency: "b" },
      reusableDoc: { concurrency: { group: "c" } },
      reusableJob: { concurrency: { group: "d" } },
    });
    expect(all).toHaveLength(4);
    expect(all.map((d) => d.where).join(" | ")).toContain("REUSABLE workflow's");
    expect(all.map((d) => d.where).join(" | ")).toContain("REUSABLE job's");
    expect(all.map((d) => d.what).join(" | ")).toContain("group `a`");
  });

  // PRESENCE is the finding: treating a valueless or groupless declaration as
  // "none" would be a silent exemption, what the carve-out version got wrong.
  test("a valueless `concurrency:` and a groupless map both count", () => {
    expect(concurrencyDeclarations({ callerDoc: { concurrency: null } })).toHaveLength(1);
    const groupless = concurrencyDeclarations({ callerDoc: { concurrency: { "cancel-in-progress": true } } });
    expect(groupless).toHaveLength(1);
    expect(groupless[0].what).toContain("no usable");
    // Even a per-RUN key counts: blessing it would reopen an exemption a static
    // group could be smuggled through (a literal `deploy-<run-id>-lane` looked
    // per-run to the carve-out version's substring test).
    expect(concurrencyDeclarations({ callerDoc: { concurrency: { group: "g-${{ github.run_id }}" } } })).toHaveLength(1);
    expect(describeConcurrency(undefined)).toContain("no value");
  });
});

// ── CAUSE 2, the one #285's name hid ────────────────────────────────────
// PRESENCE ON THE PUBLISHING JOB is the finding. These cases stop the arm being
// narrowed to "a timeout larger than N" or "on the reusable only", either of
// which re-opens #289 with the pass green.
test.describe("cause 2 — timeoutDeclarations: a wall on the PUBLISHER", () => {
  test("fires on the publishing job at either site, and on neither when absent", () => {
    expect(timeoutDeclarations({ callerJob: {}, reusableJob: {} })).toEqual([]);
    const both = timeoutDeclarations({ callerJob: { "timeout-minutes": 10 }, reusableJob: { "timeout-minutes": 30 } });
    expect(both).toHaveLength(2);
    expect(both[0].where).toContain("publishing job's own");
    expect(both[1].where).toContain("REUSABLE publishing job's");
    expect(both[1].what).toContain("timeout-minutes: 30");
    // The remedy names the SHAPE, not a bigger number.
    expect(both[1].fix).toContain("always()");
    expect(both[1].fix).not.toMatch(/increase|raise|larger/i);
  });

  // There is no safe VALUE: a 30-minute wall cancelled `parity / parity` twice
  // in one week.
  test("any value counts — 1 minute, 30, or a `${{ }}` expression", () => {
    for (const v of [1, 30, 360, "${{ inputs.budget }}"]) {
      expect(timeoutDeclarations({ reusableJob: { "timeout-minutes": v } })).toHaveLength(1);
    }
  });

  // A STEP-level wall fails the step, so the job concludes `failure` — the
  // outcome this invariant wants. Flagging it would push authors to remove it.
  test("a STEP-level `timeout-minutes` is not a finding", () => {
    expect(timeoutDeclarations({ reusableJob: { steps: [{ run: "x", "timeout-minutes": 5 }] } })).toEqual([]);
  });
});

// ── CAUSE 3: fail-fast over a matrix ────────────────────────────────────
// No publisher has a matrix today, so this arm is exercised ONLY here.
test.describe("cause 3 — failFastDeclarations: a matrix publisher that cancels siblings", () => {
  test("only an EXPLICIT `fail-fast: false` is clean", () => {
    const matrix = { os: ["ubuntu-latest"] };
    const ff = (value) => failFastDeclarations({ callerJob: { strategy: { matrix, ...value } } });
    expect(ff({ "fail-fast": false })).toEqual([]);
    expect(failFastDeclarations({ callerJob: { strategy: { matrix } } })).toHaveLength(1);
    expect(ff({ "fail-fast": true })).toHaveLength(1);
    // An unevaluable expression is reported: "could not tell" is not "clean".
    expect(ff({ "fail-fast": "${{ inputs.ff }}" })).toHaveLength(1);
  });

  test("a job with no matrix is never a fail-fast finding", () => {
    expect(failFastDeclarations({ callerJob: { strategy: { "fail-fast": true } } })).toEqual([]);
    expect(failFastDeclarations({ callerJob: {} })).toEqual([]);
  });
});

// ── CAUSE 4: the twin failure the cause-2 FIX can introduce ─────────────
// Without `always()` a gate SKIPS the moment its work job fails or is
// cancelled, and the required context hangs on "Waiting for status to be
// reported" or reports a `skipped` conclusion that never reddens.
test.describe("cause 4 — gateShapeDeclarations: `needs:` without `always()`", () => {
  test("a publisher with `needs:` must reference always(); one without owes nothing", () => {
    const gate = (callerJob) => gateShapeDeclarations({ callerJob });
    expect(gate({ needs: "work", if: "${{ always() }}" })).toEqual([]);
    expect(gate({ needs: ["a", "b"], if: "always()" })).toEqual([]);
    expect(gate({ needs: "work" })).toHaveLength(1);
    expect(gate({ needs: "w", if: "success()" })).toHaveLength(1);
    // No `needs:` — nothing upstream can skip it, so its `if:` is no business here.
    expect(gate({ if: "github.event_name == 'push'" })).toEqual([]);
  });

  // THE FLOOR, on record: the arm is textual on `if:` and evaluates nothing.
  test("it is a substring test, and does not pretend to evaluate the expression", () => {
    expect(
      gateShapeDeclarations({ callerJob: { needs: "work", if: "always() && github.event_name == 'push'" } }),
      "documented floor: an always() that is ANDed with a falsifiable clause still passes",
    ).toEqual([]);
  });
});

// One entry point, so the two specs cannot drift on WHICH causes they check.
// Each hazard carries its OWN remedy: the live causes have opposite fixes.
test.describe("cancellationHazards — one call, every cause, each with its own fix", () => {
  test("aggregates all four causes and is empty on a clean job", () => {
    expect(cancellationHazards({ callerDoc: {}, callerJob: {} })).toEqual([]);
    const all = cancellationHazards({
      callerDoc: { concurrency: { group: "g" } },
      callerJob: { "timeout-minutes": 30, needs: "work", strategy: { matrix: { os: ["ubuntu-latest"] } } },
    });
    expect(all).toHaveLength(4);
    expect(all.every((h) => h.where && h.what && h.fix)).toBe(true);
    const fixes = all.map((h) => h.fix).join(" | ");
    for (const s of ["DELETE that block", "fail-fast: false", "always()"]) expect(fixes).toContain(s);
  });

  test("the shared preamble states the OUTCOME and names both live causes", () => {
    for (const s of ["NO REQUIRED STATUS CONTEXT MAY END `cancelled`", "concurrency", "timeout-minutes", "cms-platform#289"]) {
      expect(FIX_ADVICE).toContain(s);
    }
  });
});

// The required set is derived, not hardcoded — prove the derivation reaches
// the expected contexts, and that the splitter handles both shapes.
test.describe("required-context derivation", () => {
  test("yields the self-ci.yml job ids and `scan / scan` the platform-main ruleset requires", () => {
    const contexts = contextsOf(PLATFORM_RULESET);
    for (const id of [
      "actionlint",
      "ruby-theme-specs",
      "node-unit-lints",
      "plugin-validate",
      "python-unit-tests",
      "cfn-lint",
      "scan / scan",
    ]) {
      expect(
        contexts,
        `repo-settings.yml ruleset_library.${PLATFORM_RULESET} must require \`${id}\` — this ` +
          `lint keys off the ruleset, so a context dropped there silently drops the guard`,
      ).toContain(id);
    }
  });

  test("yields the six caller/reusable-shaped consumer-main contexts", () => {
    const contexts = contextsOf(CONSUMER_RULESET);
    for (const ctx of [
      "editorial / validate-content",
      "scan / scan",
      "parity / parity",
      "preview-media / preview-media",
      "e2e / e2e",
      "visual-regression / approve-regression",
    ]) {
      expect(contexts, `ruleset_library.${CONSUMER_RULESET} must require \`${ctx}\``).toContain(ctx);
    }
  });

  // A BARE context in a caller/reusable ruleset used to make the consumer pass
  // UNSATISFIABLE (the old code `continue`d on it, so it never resolved).
  // `cms-feature-branches` already requires a bare `validate-content`.
  test("splitContext handles both a bare context and a caller/reusable one", () => {
    expect(splitContext("node-unit-lints")).toEqual({ callerHalf: "node-unit-lints", reusableHalf: null });
    expect(splitContext("visual-regression / approve-regression")).toEqual({
      callerHalf: "visual-regression",
      reusableHalf: "approve-regression",
    });
  });

  test("reusableBasename resolves both `uses:` spellings and rejects the rest", () => {
    expect(reusableBasename("Adam-S-Daniel/cms-platform/.github/workflows/secrets-scan.yml@v0.1.86")).toBe(
      "secrets-scan.yml",
    );
    expect(reusableBasename("./.github/workflows/secrets-scan.yml")).toBe("secrets-scan.yml");
    expect(reusableBasename("actions/checkout@v4")).toBe(null);
    expect(reusableBasename(undefined)).toBe(null);
  });

  // GitHub resolves owner and repo case-INSENSITIVELY. While the matcher was
  // case-sensitive it returned null here, an unreadable reusable meant "report
  // nothing", and a real cancelling group went from 1 failed to 15 passed on one
  // character. The BASENAME stays case-sensitive — it is a path on disk.
  test("reusableBasename matches the owner/repo case-insensitively", () => {
    for (const owner of ["adam-s-daniel/cms-platform", "ADAM-S-DANIEL/CMS-PLATFORM"]) {
      expect(reusableBasename(`${owner}/.github/workflows/secrets-scan.yml@v0.1.86`)).toBe("secrets-scan.yml");
    }
    expect(reusableBasename("someone-else/cms-platform/.github/workflows/x.yml@v1")).toBe(null);
  });

  // `yaml` v2 leaves `<<` as a literal key unless `merge: true` is passed, which
  // both parse seams set; asserted through the SHARED parser the scanner uses.
  test("a `concurrency:` arriving through a YAML merge key is visible to the parser", () => {
    const merged = parseYaml(
      "x-defaults: &d\n  concurrency:\n    group: g\n    cancel-in-progress: true\n" +
        "jobs:\n  scan:\n    <<: *d\n    uses: ./.github/workflows/secrets-scan.yml\n",
    );
    expect(
      hasOwn(merged.jobs.scan, "concurrency"),
      "a merge key must resolve — otherwise `<<` survives as a literal key and every " +
        "presence-based workflow lint in this repo reads the job as clean",
    ).toBe(true);
    expect(concurrencyDeclarations({ callerJob: merged.jobs.scan })).toHaveLength(1);
  });

  // The workflows #285 stripped, by NAME, so a re-added block reds with the
  // file in the message even if the scanner were narrowed (`readWorkflow`
  // throws on a missing file). self-secrets-scan.yml joined in #525: it is the
  // CALLER publishing the platform's `scan / scan`.
  test("self-ci, self-secrets-scan, secrets-scan and visual-regression declare no `concurrency:` at all", () => {
    for (const name of ["self-ci.yml", "self-secrets-scan.yml", "secrets-scan.yml", "visual-regression.yml"]) {
      expect(
        hasOwn(parseYaml(readWorkflow(name)) || {}, "concurrency"),
        `${name} publishes a REQUIRED status context, so it must declare NO workflow-level ` +
          `\`concurrency:\` (cms-platform#285). Re-adding one re-opens a hard merge block that ` +
          `no merge mechanism can override.`,
      ).toBe(false);
    }
  });

  // ── The #289 SPLIT, locked by name ───────────────────────────────────────
  // The non-redundant half is the positive side: the work job still carries a
  // wall (else an unbounded job replaces a bounded one), and the gate still
  // translates (else the context goes permanently pass). Neither is a
  // cancellation-cause question, and both are one careless edit away.
  test("parity-preview and preview-media publish their required context from a gate", () => {
    for (const { file, gate, probe } of [
      { file: "parity-preview.yml", gate: "parity", probe: "parity-probe" },
      { file: "preview-media.yml", gate: "preview-media", probe: "media-probe" },
    ]) {
      const doc = parseYaml(readWorkflow(file)) || {};
      const gateJob = (doc.jobs || {})[gate];
      const probeJob = (doc.jobs || {})[probe];
      expect(probeJob, `${file} must keep its \`${probe}\` WORK job — it is what carries the wall clock`).toBeTruthy();
      expect(
        gateJob,
        `${file} must keep its \`${gate}\` job: it publishes the required context ` +
          `\`${gate} / ${gate}\` that both consumers' main ruleset names. Renaming it makes ` +
          `that context unreportable, which hangs every PR on "Waiting for status".`,
      ).toBeTruthy();

      // PRESENCE first and separately: `toBeGreaterThan` on an absent key is a
      // MATCHER ERROR that swallows the custom message.
      expect(
        hasOwn(probeJob, "timeout-minutes"),
        `${file} job \`${probe}\` must keep a \`timeout-minutes\` — the wall is not being ` +
          `removed by #289, only moved onto a job whose conclusion no ruleset requires`,
      ).toBe(true);
      expect(probeJob["timeout-minutes"]).toBeGreaterThan(0);
      expect(
        hasOwn(gateJob, "timeout-minutes"),
        `${file} job \`${gate}\` publishes a REQUIRED context and must carry NO ` +
          `\`timeout-minutes\`: GitHub reports a job killed at its wall as \`cancelled\`, and ` +
          `a cancelled required context cannot be merged past by any mechanism ` +
          `(cms-platform#289).`,
      ).toBe(false);

      // The gate must TRANSLATE: depend on the probe, run anyway, and read its
      // rolled-up `result`, or it is a required check that can never go red.
      expect(String(gateJob.needs)).toContain(probe);
      expect(String(gateJob.if)).toContain("always()");
      const body = JSON.stringify(gateJob.steps || []);
      expect(
        body,
        `${file} job \`${gate}\` must READ \`needs.${probe}.result\` and exit non-zero unless ` +
          `it is \`success\`. A gate that never inspects the job it needs is a required check ` +
          `that can never fail.`,
      ).toContain(`needs.${probe}.result`);
      expect(body).toContain("success");
      expect(body).toContain("exit 1");
    }
  });
});

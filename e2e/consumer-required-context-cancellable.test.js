// @lane: local — pure-fs, CONSUMER-ONLY lint (parses with the `yaml` library,
// never regex) asserting that no job publishing one of a consumer's REQUIRED
// status contexts can end up `cancelled`.
//
// WHY THIS EXISTS: `e2e/required-context-cancellable.test.js` enforces the same
// invariant on the PLATFORM tree and the examples/ thin-caller TEMPLATES, so it
// is in PLATFORM_META_SPECS and testIgnored on a CONSUMER lane: it never runs on
// adamdaniel.ai or jodidaniel.com, the only repos where this bug wedges a PR. A
// template lint proves what a site COPIED FROM; only a consumer-mode lint proves
// what a site SHIPS. So this file is deliberately NOT in PLATFORM_META_SPECS and
// reads only trees a consumer has: <SITE_ROOT>/.github/workflows/ (its OWN thin
// callers) and <SITE_ROOT>/.cms-platform/ (the FULL platform checkout the e2e
// job makes at the pinned `platform_ref`; `e2e-tests.yml` exports
// `SITE_ROOT: ${{ github.workspace }}`, the consumer root, in both lanes).
//
// THE INVARIANT: NO REQUIRED STATUS CONTEXT MAY END `cancelled`. The API answers
// `405 Required status check "<ctx>" is cancelled`, which nothing overrides (not
// auto-merge, a merge call, a nudge bot or an admin): the PR reads all-green and
// never lands. TWO CAUSES HAVE SHIPPED, the second why this file is no longer
// named after the first:
//
//   1. A `concurrency` group governing the publishing job (cms-platform#285).
//      Measured on adamdaniel.ai PR #3006 (2026-08-09): opened 01:57:10Z,
//      head_ref_force_pushed 01:57:38Z, and two visual-regression runs BOTH
//      created 01:57:41Z on head_sha 68d7c777 — webhook latency dispatches the
//      `opened` run after the force-push has already advanced the ref. `opened`
//      and `synchronize` cannot be removed (the required context would never
//      report), so no trigger set is collision-free.
//   2. A `timeout-minutes` ON the publishing job (cms-platform#289). v0.1.87
//      deleted every group from every required-context publisher; four days
//      later three required contexts on adamdaniel.ai still concluded
//      `cancelled` — `parity / parity` at 30m26s (#3217) and 30m16s (#3202),
//      `preview-media / preview-media` at 30m20s (#3217) — all on a 30-minute
//      wall with no group anywhere near them. GitHub reports a job it killed at
//      its wall as `cancelled`, NOT `timed_out`, which is exactly why nothing
//      alerted: `timed_out` is already in audit-scheduled-runs.js's
//      BAD_CONCLUSIONS and `cancelled` necessarily is not.
//
// `cancellationHazards()` also reports two shapes never shipped here (`fail-fast`
// on a matrix publisher, a `needs:` gate with no `always()`): a guard named
// after one cause does not grow a second on its own. NOT SEEN: a human Cancel,
// `gh run cancel`, GitHub's 6-hour job / 35-day run ceilings, an evicted runner.
//
// ORACLE CAVEAT: the required contexts come from the `.cms-platform/` copy of
// `repo-settings.yml` at the pinned `platform_ref`, so a context ADDED to
// `consumer-main` later is invisible until the bump: this lags FALSE-GREEN (it
// can miss a context, never invent one), the safe direction, and the platform
// sibling covers it at once. The REUSABLES do not lag: `platform-bump.yml` moves
// `uses:@ref` and `platform_ref:` atomically and
// `scripts/check-platform-pin-consistency.js` fails on disagreement.
//
// Parsed with the `yaml` library, never regex, but NOT via
// `e2e/workflow-yaml-utils.js`: the meta-spec registry treats requiring it as an
// UNCONDITIONAL platform-internal signal, which would force this file into
// PLATFORM_META_SPECS. The shared MATCHER lives in
// `e2e/required-context-cancellable-utils.js`, which names no path (same shape
// as `e2e/dependabot-config-utils.js`).
//
// Skip semantics: `test.skip()` fires ONLY when SITE_ROOT is unset (platform
// self-CI, covered by the sibling). A SITE_ROOT run missing `.cms-platform/`
// FAILS: that is a broken harness, not "nothing to guard here".
const fs = require("node:fs");
const path = require("node:path");
const YAML = require("yaml");
const { test, expect } = require("./base");
const {
  publishKind,
  cancellationHazards,
  reusableBasename,
  splitContext,
  requiredContexts,
  workflowOn,
  FIX_ADVICE,
} = require("./required-context-cancellable-utils");

const CONSUMER = !!process.env.SITE_ROOT;
const SITE_ROOT = process.env.SITE_ROOT || null;

// Every `.github`/`workflows` join names SITE_ROOT directly, never through an
// intermediate constant: the #244 carve-out in
// e2e/platform-meta-spec-registry.test.js suppresses the `workflows-def` signal
// only for a join whose OWN ARGUMENTS contain `SITE_ROOT`, so hoisting would
// re-flag this file as platform-internal and testIgnore it where it matters.
const CALLER_DIR = CONSUMER ? path.join(SITE_ROOT, ".github", "workflows") : null;
const REUSABLE_DIR = CONSUMER ? path.join(SITE_ROOT, ".cms-platform", ".github", "workflows") : null;
const MANIFEST_PATH = CONSUMER ? path.join(SITE_ROOT, ".cms-platform", "repo-settings.yml") : null;

// The ruleset protecting a consumer's default branch: its contexts may never
// sit in a cancellable job.
const CONSUMER_RULESET = "consumer-main";

// SCOPE LIMIT: `cms-feature-branches` also requires the BARE context
// `validate-content`, deliberately not scanned: no caller job carries that name
// (they publish `editorial / validate-content`), and the underlying job is
// already covered through consumer-main — a ruleset-coverage gap, not a job one.

const SKIP_REASON =
  "SITE_ROOT is unset (platform self-CI) — a consumer's own .github/workflows tree and its " +
  ".cms-platform checkout are not present here; see e2e/required-context-cancellable.test.js " +
  "for the platform-mode coverage of this same rule against the platform tree and the " +
  "canonical thin-caller templates.";

// Read + parse one workflow. The read sits OUTSIDE the try, so an ENOENT
// surfaces as itself; a YAML SYNTAX error returns null (the consumer's own
// `actionlint` owns validity). `merge: true` mirrors
// workflow-yaml-utils.parseYaml(): without it a `concurrency:` arriving through
// a `<<: *defaults` merge key is INVISIBLE to the presence check.
function loadWorkflow(file) {
  const raw = fs.readFileSync(file, "utf8");
  let doc;
  try {
    doc = YAML.parse(raw, { merge: true });
  } catch {
    return null;
  }
  if (!doc || typeof doc !== "object") return null;
  const jobsObj = (doc.jobs && typeof doc.jobs === "object" && doc.jobs) || {};
  return { doc, jobList: Object.keys(jobsObj).map((name) => ({ name, value: jobsObj[name] })) };
}

// Assert the trees this lint reads are really there, and return the caller
// basenames. An empty or absent directory is a FAILURE, never a skip: a lint that
// examines zero files looks exactly like one that found nothing wrong.
function callerFiles() {
  expect(
    fs.existsSync(CALLER_DIR),
    `${CALLER_DIR} does not exist. A consumer with no workflow directory publishes none of the ` +
      `required contexts its main ruleset demands, so every PR would hang on "Waiting for ` +
      `status to be reported".`,
  ).toBe(true);
  expect(
    fs.existsSync(REUSABLE_DIR),
    `${REUSABLE_DIR} does not exist. The consumer e2e job checks the platform out there ` +
      `(e2e-tests.yml, "Checkout platform"), and without it the reusable half of every ` +
      `<caller job> / <reusable job> context is unreadable — this lint would silently resolve ` +
      `nothing and pass.`,
  ).toBe(true);
  expect(
    fs.existsSync(MANIFEST_PATH),
    `${MANIFEST_PATH} does not exist. It is the SSOT for which contexts are required; without ` +
      `it this lint has no oracle and would sweep every workflow looking for nothing.`,
  ).toBe(true);

  const files = fs.readdirSync(CALLER_DIR).filter((f) => /\.ya?ml$/.test(f)).sort();
  expect(
    files.length,
    `${CALLER_DIR} listed no workflows — this lint must examine a non-zero number of callers`,
  ).toBeGreaterThan(0);
  return files;
}

function consumerContexts() {
  const manifest = YAML.parse(fs.readFileSync(MANIFEST_PATH, "utf8"), { merge: true }) || {};
  const contexts = requiredContexts(manifest, CONSUMER_RULESET);
  expect(
    contexts,
    `ruleset_library.${CONSUMER_RULESET}.rules[required_status_checks] yielded no contexts — ` +
      `an empty required set makes every assertion below vacuous`,
  ).not.toEqual([]);
  return contexts;
}

// Scan the consumer's callers for required contexts that can end cancelled.
// Mirrors scanCallers() in the platform sibling (same matcher module, same ONE
// `cancellationHazards()`, so a cause added there arms this lane in the same
// commit), differing only in which trees it reads.
function scan() {
  // callerFiles() FIRST: its messages name a missing tree, where reading the
  // manifest first would surface a bare ENOENT.
  const files = callerFiles();
  const contexts = consumerContexts();
  const offenders = [];
  const unreadable = [];
  const resolved = new Map(contexts.map((c) => [c, 0]));
  let examined = 0;
  const report = (callerName, context, detail, hazards) => {
    for (const { where, what, fix } of hazards) {
      offenders.push(`${callerName} → required context \`${context}\` (${detail}) — ${where} ${what}. ${fix}`);
    }
  };

  for (const callerName of files) {
    const caller = loadWorkflow(path.join(CALLER_DIR, callerName));
    if (!caller) continue;
    examined += 1;

    for (const callerJob of caller.jobList) {
      for (const context of contexts) {
        const { callerHalf, reusableHalf } = splitContext(context);
        const how = publishKind(callerJob.name, callerJob.value, callerHalf);
        if (!how) continue;

        const basename = reusableBasename((callerJob.value || {}).uses);
        const reusablePath = basename ? path.join(REUSABLE_DIR, basename) : null;
        const reusable =
          reusablePath && fs.existsSync(reusablePath) ? loadWorkflow(reusablePath) : null;

        if (reusableHalf != null) {
          // No `uses:` -> this job publishes the BARE context, not this one.
          if ((callerJob.value || {}).uses == null) continue;

          // UNREADABLE REUSABLE: report the caller side anyway and record the
          // hole. Skipping was a live bypass in the platform sibling: an
          // unresolvable `uses:` (a lowercased owner, a reusable renamed
          // upstream, a checkout pinned before the file existed) discarded the
          // caller's OWN declarations — and the consumer's caller is the one
          // site a `platform_ref` bump can never correct.
          const uses = (callerJob.value || {}).uses;
          if (!reusable) {
            unreadable.push(
              `${callerName} job \`${callerJob.name}\` publishes the first half of required ` +
                `context \`${context}\` through \`uses: ${uses}\`, which ` +
                `does not resolve under ${REUSABLE_DIR}. The never-cancelled invariant is ` +
                `UNENFORCED for this context.`,
            );
            report(
              callerName,
              context,
              `caller job \`${callerJob.name}\` matched by ${how}; reusable \`${uses}\` UNREADABLE, so only the caller side was checked`,
              cancellationHazards({ callerDoc: caller.doc, callerJob: callerJob.value }),
            );
            continue;
          }
          for (const reusableJob of reusable.jobList) {
            if (!publishKind(reusableJob.name, reusableJob.value, reusableHalf)) continue;
            resolved.set(context, resolved.get(context) + 1);
            report(
              callerName,
              context,
              `caller job \`${callerJob.name}\` matched by ${how}; reusable ${basename} job \`${reusableJob.name}\``,
              cancellationHazards({
                callerDoc: caller.doc,
                callerJob: callerJob.value,
                reusableDoc: reusable.doc,
                reusableJob: reusableJob.value,
              }),
            );
          }
          continue;
        }

        resolved.set(context, resolved.get(context) + 1);
        report(
          callerName,
          context,
          `job \`${callerJob.name}\` matched by ${how}`,
          cancellationHazards({ callerDoc: caller.doc, callerJob: callerJob.value, reusableDoc: reusable ? reusable.doc : null }),
        );
      }
    }
  }

  return { contexts, offenders, unreadable, resolved, examined };
}

test.describe("this consumer's required contexts can never end `cancelled`", () => {
  // Fail-on-zero, asserted before the rule itself so a harness that reads nothing
  // is distinguishable from a tree that is clean.
  test("this consumer's callers, reusables and ruleset manifest were all read", () => {
    test.skip(!CONSUMER, SKIP_REASON);

    const { contexts, unreadable, resolved, examined } = scan();
    expect(examined, "this lint must parse a non-zero number of caller workflows").toBeGreaterThan(0);
    expect(contexts.length, "consumer-main must declare required contexts").toBeGreaterThan(0);

    // Every required context must resolve to a real job in THIS consumer's tree:
    // one resolving to nothing is a renamed caller (every PR deadlocks) or this
    // lint quietly not looking. `check-platform-pin-consistency.js` already fails
    // on a MISSING dictated caller, so it is a real defect either way.
    const unresolved = [...resolved.entries()].filter(([, n]) => n === 0).map(([ctx]) => ctx);
    expect(
      unresolved,
      `these consumer-main required contexts resolve to NO job in this consumer's ` +
        `.github/workflows — a required context nothing publishes hangs every PR on "Waiting ` +
        `for status to be reported", and a lint that matches nothing asserts nothing`,
    ).toEqual([]);

    // A reusable this lint cannot read is a HOLE that reads like compliance.
    // Asserted apart from the per-CONTEXT counter above, which a second
    // publisher keeps non-zero while one silently stops being checked.
    expect(
      unreadable,
      `a caller in this consumer publishes a required context through a reusable this lint ` +
        `cannot read under .cms-platform/, so the never-cancelled invariant is UNENFORCED for ` +
        `it. ` +
        `Either the caller's \`uses:\` drifted off the pinned platform or the \`.cms-platform\` ` +
        `checkout is incomplete — fix that, do not widen this lint.`,
    ).toEqual([]);
  });

  test("no job publishing a required context can be cancelled structurally", () => {
    test.skip(!CONSUMER, SKIP_REASON);

    const { offenders } = scan();
    expect(offenders, `${FIX_ADVICE}Offenders:\n  ` + offenders.join("\n  ")).toEqual([]);
  });
});

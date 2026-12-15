// @lane: local — AST anti-drift lint for cms-automerge-nudge.yml (#1815)
//
// "AST always, not regex" (spec-ast.js / AGENTS.md Conventions): the nudge's
// logic is the reusable's `actions/github-script` body, so we take that JS out
// of the PARSED workflow YAML, parse it with acorn and assert on AST facts.
//
// What this locks:
//   - the REUSABLE shape: workflow_call-only, a REQUIRED set DERIVED from the
//     `required_contexts` input (NOT a hard-coded site-identity list), the
//     `automated-test` label gate, the "never act unless auto-merge already
//     armed" guard, and the #1815 recovery behavior (no mergeStateStatus gate,
//     a fresh head-sha re-query that rejects pending/stub greens, and an
//     explicit `pulls.merge({ merge_method: 'squash' })`);
//   - the CALLER wiring: schedule-driven (no pull_request/push), passes a
//     non-empty `required_contexts`, forwards CMS_E2E_PAT;
//   - the TEMPLATE caller's `required_contexts` as a SET against the
//     AUTHORITATIVE declaration of a consumer's required checks: this repo's
//     `repo-settings.yml`, `ruleset_library.consumer-main` (what
//     `scripts/audit-repo-settings.js --fix --yes` PUTs live).
//
// This header once claimed a consumer keeps its own copy of this spec pointed
// at its `.github/rulesets/main.json`. False: consumers track no `e2e/` tree,
// jodidaniel.com has no `.github/rulesets/`, and adamdaniel.ai's is a vestige
// nothing reads (it even declares a ruleset that does not exist live). Until
// this lock the template's list, hand-copied from one site "as of v0.1.79",
// was checked against nothing.
//
// The lock is on the TEMPLATE only. It once justified that with jodidaniel.com
// "deliberately" passing only `editorial / validate-content`: an unrevisited
// seed value (every commit to that file between the seeding and the fix was a
// `chore: bump cms-platform to vX`), fixed by jodidaniel.com#156. A site's
// `required_contexts` should equal ITS OWN ruleset's set: `repos:` maps both
// consumers to `consumer-main` today; a site mapped elsewhere owes that entry.
//
// The failure has TWO directions:
//   - a WRONG entry makes the nudge wait forever for a context nothing reports,
//     silently disabling stuck-PR recovery;
//   - a SHORT list makes it ask to merge on incomplete evidence (jodidaniel.com#156:
//     one green context of six would have fired `pulls.merge()`; safe only
//     because the ruleset answered 405, i.e. by accident).
//
// #284 — WHY THERE IS STILL NO CONSUMER-MODE VERSION OF THIS LOCK. Nothing would
// red today, and the mechanism exists: `e2e-tests.yml`'s `project` job checks
// the WHOLE platform out to `.cms-platform` and exports `SITE_ROOT` and
// `CMS_REPO`, so `<SITE_ROOT>/.cms-platform/repo-settings.yml` is readable and
// `repos:` is keyed by `owner/repo` (`admin-spec-source-read-lint.test.js` scans
// only `*.spec.js`, so it would not object). It is NOT built because of the
// ORACLE: the manifest a consumer reads is pinned at its `platform_ref` and lags
// in the false-GREEN direction (the live ruleset needs `gh api`, and this suite
// has no network); and a freshly scaffolded site is absent from `repos:`, so the
// lint needs a soft skip on exactly the least-reviewed sites. A pinned-manifest
// check WOULD have caught jodidaniel.com#156 (the manifest moved jodidaniel onto
// `consumer-main` on 2026-07-22, months before the caller was fixed), so the
// objection is to this shape, not to the idea.

const { test, expect } = require("./base");
const fs = require("node:fs");
const { exampleSchedulerCrons } = require("./workflow-yaml-utils");
const path = require("node:path");
const walk = require("acorn-walk");
const { readWorkflow, parseYaml, events } = require("./workflow-yaml-utils");
const { parse, analyzeSpec, calleeName, stringValue } = require("./spec-ast");

const REPO_ROOT = path.resolve(__dirname, "..");
const MANIFEST_PATH = path.join(REPO_ROOT, "repo-settings.yml");
const CONSUMER_RULESET = "consumer-main";
const NUDGE_CALLER_PATH = path.join(REPO_ROOT, "examples/site/.github/workflows/cms-automerge-nudge.yml");

const reusableDoc = () => parseYaml(readWorkflow("cms-automerge-nudge.yml"));
const callerDoc = () => parseYaml(fs.readFileSync(NUDGE_CALLER_PATH, "utf8"));
const contextLines = (block) =>
  String(block || "")
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);

// The reusable's `actions/github-script` step, found by NAVIGATING the parsed YAML.
function scriptStep() {
  const doc = reusableDoc();
  const steps = (doc.jobs && doc.jobs.nudge && doc.jobs.nudge.steps) || [];
  const gh = steps.find((s) => typeof s.uses === "string" && s.uses.includes("actions/github-script"));
  if (!gh || !gh.with || !gh.with.script) {
    throw new Error("could not find the actions/github-script step in cms-automerge-nudge.yml");
  }
  return gh;
}

// github-script bodies use top-level `await` AND top-level `return`; neither
// acorn sourceType alone accepts both, so wrap the body in an async IIFE.
const wrapped = () => `(async () => {\n${scriptStep().with.script}\n})()`;
const nudgeAst = () => parse(wrapped());
const nudgeFacts = () => analyzeSpec(wrapped());

// Does any node in `ast` satisfy `pred`?
function someNode(ast, pred) {
  let found = false;
  walk.full(ast, (n) => {
    if (!found && pred(n)) found = true;
  });
  return found;
}

const memberTail = (s) => (s && s.type === "MemberExpression" && s.property && s.property.name) || null;
const negates = (s, pred) => s.type === "UnaryExpression" && s.operator === "!" && !!s.argument && pred(s.argument);

// Does a BinaryExpression `operator` compare a `…idTail` reference to `literal`?
function hasComparison(ast, { idTail, operator, literal }) {
  const refsId = (side) => memberTail(side) === idTail || (side.type === "Identifier" && side.name === idTail);
  const isLit = (side) => stringValue(side) === literal;
  return someNode(
    ast,
    (n) =>
      n.type === "BinaryExpression" &&
      n.operator === operator &&
      ((refsId(n.left) && isLit(n.right)) || (refsId(n.right) && isLit(n.left))),
  );
}

// The first CallExpression whose dotted callee name ends with `suffix`.
function findCall(ast, suffix) {
  let hit = null;
  walk.full(ast, (n) => {
    if (hit || n.type !== "CallExpression") return;
    const name = calleeName(n.callee) || "";
    if (name === suffix || name.endsWith(`.${suffix}`)) hit = n;
  });
  return hit;
}

test.describe("cms-automerge-nudge reusable — shape lint (#1815)", () => {
  test("reusable is workflow_call-only (the caller owns schedule/dispatch)", () => {
    expect(
      events(reusableDoc().on),
      "the platform nudge must be a workflow_call-only reusable — the " +
        "schedule + workflow_dispatch triggers live on the site's thin caller",
    ).toEqual(["workflow_call"]);
  });

  test("reusable declares a required `required_contexts` input and the CMS_E2E_PAT secret", () => {
    const wc = reusableDoc().on.workflow_call;
    expect(wc, "reusable must declare on.workflow_call").toBeTruthy();
    expect(
      wc.inputs && wc.inputs.required_contexts,
      "reusable must expose a `required_contexts` input so each site passes its own required-status-check list",
    ).toBeTruthy();
    expect(wc.inputs.required_contexts.required).toBe(true);
    expect(wc.inputs.required_contexts.type).toBe("string");
    expect(
      wc.secrets && wc.secrets.CMS_E2E_PAT,
      "reusable must accept the CMS_E2E_PAT secret (the recovered merge " +
        "must push to main as a non-bot identity so deploy-production fires)",
    ).toBeTruthy();
    // The github-script step authenticates with that secret.
    expect(scriptStep().with["github-token"]).toBe("${{ secrets.CMS_E2E_PAT }}");
  });

  test("reusable derives REQUIRED from the input — no hard-coded site-identity list [AST]", () => {
    expect(
      nudgeFacts().memberProps.has("REQUIRED_CONTEXTS"),
      "REQUIRED must be parsed from process.env.REQUIRED_CONTEXTS so the reusable carries no hard-coded site identity",
    ).toBe(true);
    expect(scriptStep().env.REQUIRED_CONTEXTS).toBe("${{ inputs.required_contexts }}");
    // A regression that re-hard-codes the list as `new Set([...])` of string
    // literals (the upstream pre-extraction shape).
    const hardCoded = someNode(
      nudgeAst(),
      (n) =>
        n.type === "NewExpression" &&
        calleeName(n.callee) === "Set" &&
        n.arguments[0] &&
        n.arguments[0].type === "ArrayExpression" &&
        n.arguments[0].elements.some((e) => e && e.type === "Literal" && typeof e.value === "string"),
    );
    expect(
      hardCoded,
      "REQUIRED must not be a hard-coded `new Set([ '...' ])` literal — that " +
        "re-introduces a site-specific identity the platform forbids",
    ).toBe(false);
  });

  test("reusable filters to PRs carrying the `automated-test` label [AST]", () => {
    // The label gate lives in the GraphQL query string; without it the nudge
    // could touch arbitrary PRs.
    expect(
      nudgeFacts().strings.some((s) => /labels:\s*\[\s*"automated-test"\s*\]/.test(s)),
      'the GraphQL query must filter `labels:["automated-test"]` so the nudge never touches a human-authored PR',
    ).toBe(true);
  });

  test("reusable only acts on PRs that already have auto-merge, OR a preview-only base that can never arm it [AST]", () => {
    // Guard: `if (!pr.autoMergeRequest && !basePreviewOnly) continue;`. Never
    // touch a main-based PR whose auto-merge a human left/disabled, but still
    // evaluate a preview-only PR, which can NEVER get auto-merge armed (see
    // cms-editorial-workflow.yml's "clean status" / "unstable status" errors,
    // e.g. PR #2466 / run 28758624761, base `audit/preview-exercise`).
    const found = someNode(nudgeAst(), (n) => {
      const t = n.type === "IfStatement" && n.test;
      if (!t || t.type !== "LogicalExpression" || t.operator !== "&&") return false;
      const sides = [t.left, t.right];
      const c = n.consequent;
      const continues =
        (c && c.type === "ContinueStatement") ||
        (c && c.type === "BlockStatement" && c.body.some((s) => s.type === "ContinueStatement"));
      return (
        sides.some((s) => negates(s, (a) => memberTail(a) === "autoMergeRequest")) &&
        sides.some((s) => negates(s, (a) => a.type === "Identifier" && a.name === "basePreviewOnly")) &&
        continues
      );
    });
    expect(
      found,
      "the nudge must early-`continue` only when BOTH `!pr.autoMergeRequest` " +
        "AND `!basePreviewOnly` hold (never skip a preview-only PR just because " +
        "its auto-merge could never be armed in the first place)",
    ).toBe(true);
  });

  test("derives basePreviewOnly from baseRefName !== 'main', and the query fetches baseRefName [AST]", () => {
    expect(
      hasComparison(nudgeAst(), { idTail: "baseRefName", operator: "!==", literal: "main" }),
      "basePreviewOnly must be derived by comparing `baseRefName !== 'main'`",
    ).toBe(true);
    const facts = nudgeFacts();
    expect(facts.memberProps.has("baseRefName"), "the script must reference `.baseRefName` on the PR node").toBe(true);
    expect(
      facts.strings.some((s) => s.includes("baseRefName")),
      "the GraphQL query string itself must request the `baseRefName` field (not just reference it elsewhere)",
    ).toBe(true);
  });
});

test.describe("cms-automerge-nudge reusable — recovery behavior (#1815) [AST]", () => {
  test("does NOT gate on mergeStateStatus (so UNKNOWN-state stuck PRs get recovered)", () => {
    // The bulk GraphQL returns mergeStateStatus=UNKNOWN for un-evaluated PRs;
    // the old `if (pr.mergeStateStatus !== 'BLOCKED') continue;` skipped every
    // one — why stuck-green canaries (#1812/#1815) were never recovered.
    expect(
      hasComparison(nudgeAst(), { idTail: "mergeStateStatus", operator: "!==", literal: "BLOCKED" }),
      "the nudge must NOT compare `mergeStateStatus !== 'BLOCKED'` — that drops " +
        "UNKNOWN-state stuck PRs; gate on the fresh check state instead",
    ).toBe(false);
  });

  test("re-queries the head sha's check-runs fresh and rejects pending/stub greens", () => {
    const facts = nudgeFacts();
    // A fresh `checks.listForRef` on the head commit `oid`: the bulk rollup lags.
    expect(
      facts.memberProps.has("listForRef"),
      "the nudge must re-query the head sha's check-runs (checks.listForRef) before merging — the bulk rollup can lag",
    ).toBe(true);
    expect(facts.memberProps.has("oid"), "the fresh re-query must be anchored on the head commit oid").toBe(true);
    // Stub hazard (adamdaniel-automerge-fires-on-stub-checks): a context with a
    // non-completed run is NOT green, so a `… !== 'completed'` must exist.
    const rejectsPending = someNode(
      nudgeAst(),
      (n) =>
        n.type === "BinaryExpression" &&
        n.operator === "!==" &&
        (stringValue(n.left) === "completed" || stringValue(n.right) === "completed"),
    );
    expect(
      rejectsPending,
      "the nudge must treat a queued/in-progress required run as NOT green " +
        "(never merge on a stub-green while the real check is still pending)",
    ).toBe(true);
  });

  test("preview-only PRs are judged by the base-aware self-consistent predicate, not required_contexts (PR #2484 / run 28768313594)", () => {
    // A site's `required_contexts` mirror its MAIN-branch ruleset, most of whose
    // workflows never run on a feature-base PR, so the REQUIRED-keyed gates
    // rejected every `basePreviewOnly` PR forever (adamdaniel PR #2484 sat
    // green with cms/ready + cms/preview-only while nudge run 28768313594
    // logged "Found 1 … Recovered 0"). Hence a SELF-consistent predicate, the
    // lockstep twin of cms-editorial-workflow.yml's unstable-status fallback.
    const ast = nudgeAst();
    const facts = nudgeFacts();

    // (a) The predicate exists as a named function AND is actually invoked.
    expect(
      someNode(ast, (n) => n.type === "FunctionDeclaration" && n.id && n.id.name === "headIsSelfConsistentGreen"),
      "the nudge must declare headIsSelfConsistentGreen — the base-aware readiness predicate for preview-only PRs",
    ).toBe(true);
    expect(
      findCall(ast, "headIsSelfConsistentGreen"),
      "headIsSelfConsistentGreen must actually be called (a declared-but-dead " +
        "predicate means preview-only PRs are still gated on required_contexts)",
    ).toBeTruthy();

    // (b) auto-merge-when-ready job-class runs are excluded via a regex literal:
    // an in-flight sibling editorial poll must not read as "pending" (#135).
    expect(
      someNode(ast, (n) => n.type === "Literal" && n.regex && n.regex.pattern.includes("auto-merge-when-ready")),
      "the predicate must exclude auto-merge-when-ready job-class check runs " +
        "(regex literal) — counting an in-flight editorial poll as pending " +
        "re-creates the #135 self-deadlock through the nudge",
    ).toBe(true);

    // (c) Legacy combined status, with empty-set-OK semantics (GitHub reports
    // total_count 0 as state:"pending").
    expect(
      facts.memberProps.has("getCombinedStatusForRef"),
      "the predicate must consult the combined commit status (deploy-preview.yml posts a real deploy/preview status)",
    ).toBe(true);
    expect(
      facts.memberProps.has("total_count"),
      'the combined-status check must special-case total_count (an EMPTY status set reads state:"pending")',
    ).toBe(true);

    // (c2) Zero runs right after a force-push must read NOT-ready, never
    // vacuous green: lock the predicate's own "no runs" reason string.
    expect(
      facts.strings.some((s) => /no non-self check runs/.test(s)),
      "the predicate must treat ZERO non-self check runs as not-ready (a " +
        "just-force-pushed head with no runs created yet must never merge)",
    ).toBe(true);

    // (d) Conflict guard on a fresh pulls.get: `… .mergeable === false`.
    const mergeableGuard = someNode(ast, (n) => {
      if (n.type !== "BinaryExpression" || n.operator !== "===") return false;
      const sides = [n.left, n.right];
      return sides.some((s) => memberTail(s) === "mergeable") && sides.some((s) => s.type === "Literal" && s.value === false);
    });
    expect(
      mergeableGuard,
      "the preview-only path must skip on a computed conflict (`freshPr.mergeable === false` from a fresh pulls.get)",
    ).toBe(true);

    // (e) Head-moved guard: a Decap re-save force-push between the bulk query
    // and the merge can never land an unvetted head.
    const headMovedGuard = someNode(ast, (n) => {
      if (n.type !== "BinaryExpression" || n.operator !== "!==") return false;
      const tails = [memberTail(n.left), memberTail(n.right)];
      return tails.includes("sha") && tails.includes("oid");
    });
    expect(
      headMovedGuard,
      "the preview-only path must re-check the head is UNCHANGED (`freshPr.head.sha !== commit.oid`) before merging",
    ).toBe(true);
  });

  test("recovery is an EXPLICIT squash merge, not just a no-op re-enable", () => {
    // An explicit `pulls.merge` forces a fresh mergeability evaluation,
    // dislodging the stale BLOCKED snapshot a re-enable does NOT clear (#1965
    // stayed open 6+ h after a re-enable).
    const mergeCall = findCall(nudgeAst(), "pulls.merge");
    expect(mergeCall, "recovery must call pulls.merge (explicit merge)").toBeTruthy();
    const arg = mergeCall.arguments[0];
    expect(arg && arg.type === "ObjectExpression", "pulls.merge must take an options object").toBe(true);
    const prop = arg.properties.find((p) => p.key && (p.key.name === "merge_method" || p.key.value === "merge_method"));
    expect(prop && stringValue(prop.value), "the recovery merge must use merge_method: 'squash'").toBe("squash");
  });
});

test.describe("cms-automerge-nudge caller — wiring lint (#1815)", () => {
  test("caller exists and is schedule-driven (no pull_request / push triggers — by design)", () => {
    const evs = events(callerDoc().on);
    // Its cron lives in examples/site/.github/scheduler.yml (the fleet
    // workflow scheduler dispatches it), so the caller needs dispatch.
    expect(evs, "the scheduler starts it by workflow_dispatch").toContain("workflow_dispatch");
    expect(evs, "no on.schedule: the scheduler owns the cron").not.toContain("schedule");
    expect(exampleSchedulerCrons("cms-automerge-nudge.yml").length, "caller must be schedule-driven").toBeGreaterThan(0);
    // pull_request/push would make it pointless (it can't help a PR's own
    // checks) and trip the workflow-path-audit skill's filter requirement.
    expect(evs).not.toContain("pull_request");
    expect(evs).not.toContain("push");
  });

  test("caller calls the platform reusable and forwards required_contexts + CMS_E2E_PAT", () => {
    const job = callerDoc().jobs && callerDoc().jobs.nudge;
    expect(job, "caller must declare a `nudge` job").toBeTruthy();
    expect(job.uses, "caller's nudge job must `uses:` the platform reusable").toMatch(
      /cms-platform\/\.github\/workflows\/cms-automerge-nudge\.yml@/,
    );
    // Passed and non-empty (the values are the site's; the example mirrors the canonical list).
    const required = job.with && job.with.required_contexts;
    expect(required, "caller must pass `required_contexts`").toBeTruthy();
    expect(contextLines(required).length, "caller's required_contexts must list at least one context").toBeGreaterThan(0);
    expect(job.secrets && job.secrets.CMS_E2E_PAT).toBe("${{ secrets.CMS_E2E_PAT }}");
  });

  test("caller's required_contexts SET equals repo-settings.yml's consumer-main ruleset", () => {
    // Both sides PARSED: the contexts sit inside a `rules` ARRAY keyed by `type`.
    const manifest = parseYaml(fs.readFileSync(MANIFEST_PATH, "utf8")) || {};
    const ruleset = (manifest.ruleset_library || {})[CONSUMER_RULESET];
    expect(
      ruleset,
      `repo-settings.yml must declare ruleset_library.${CONSUMER_RULESET} — it is the ` +
        `authoritative statement of what a consumer's main branch requires, and what ` +
        `scripts/audit-repo-settings.js PUTs live.`,
    ).toBeTruthy();
    const rule = (ruleset.rules || []).find((r) => r && r.type === "required_status_checks");
    expect(
      rule,
      `ruleset_library.${CONSUMER_RULESET} must carry a required_status_checks rule — with ` +
        `none, a consumer's main is gated on nothing and this lock would mean nothing either.`,
    ).toBeTruthy();
    const declared = ((rule.parameters || {}).required_status_checks || []).map((c) => String(c && c.context));
    expect(declared.length, `ruleset_library.${CONSUMER_RULESET}'s required_status_checks list must be non-empty`).toBeGreaterThan(0);

    const passed = contextLines((callerDoc().jobs.nudge.with || {}).required_contexts);
    expect(passed.length, "the template caller must pass a non-empty required_contexts block").toBeGreaterThan(0);

    // SET, not sequence: neither the ruleset nor the nudge's suffix-tolerant
    // matcher cares about order. Duplicates fail: a hand-edit accident.
    expect(
      [...passed].sort(),
      `the TEMPLATE caller's required_contexts must equal ruleset_library.${CONSUMER_RULESET}'s ` +
        `required_status_checks contexts (as a set) — that is the shape a canonical consumer's ` +
        `main branch actually enforces. An entry here that no run ever reports makes the nudge ` +
        `wait on it forever and silently disables stuck-PR recovery; a MISSING entry lets the ` +
        `nudge merge a PR its branch protection has not cleared. Change repo-settings.yml and ` +
        `this template together.`,
    ).toEqual([...declared].sort());
    expect(new Set(passed).size, "the template caller's required_contexts must list each context exactly once").toBe(passed.length);
  });
});

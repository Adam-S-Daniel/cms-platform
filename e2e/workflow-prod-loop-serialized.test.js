// @lane: local — pure-fs lint of workflow YAML; no browser, no network
/*
 * Regression guard for #1101 + #1178 + the changed-files recursion gate. The
 * three real-prod-mutating loop workflows must (a) put ONE shared concurrency
 * lane on each heavy loop job — NOT the workflow (#1178) — so the loops never
 * run concurrently (a parallel pair races deploy-production and blows each
 * other's URL-reflect budgets — observed on merge 3dbade7) while the cheap
 * `recursion-gate` job, with no concurrency, runs OUTSIDE the lane; (b) gate on
 * the await-prod-deploy composite so a post-merge push never drives a stale
 * prod site; and (c) gate on the cms-recursion-gate composite via that
 * `recursion-gate` job so the loop never re-fires on its own Decap auto-merge
 * (run 26108485428 — the old `publish: ` head-commit guard could not see
 * Decap's `Update Post "…"` squash template). Same ethos as #1053's ALWAYS_RUN
 * guard: fail loud at CI time, not silently months later.
 *
 * PLATFORM PORT NOTES: the loops are `workflow_call` reusables, so each job
 * checks the platform out into `.cms-platform/` and references its composites
 * by that local path. adamdaniel.ai's third `build-image` job (a prebaked GHCR
 * `container.image:`, adamdaniel-only infra) was DROPPED in favor of inline
 * deps (`npm ci`, as e2e-tests.yml does), so each workflow has exactly TWO jobs
 * (recursion-gate + the heavy loop job) and no `container:`. Every
 * load-bearing invariant the original guarded is preserved.
 */
const fs = require("node:fs");
const path = require("node:path");
const { test, expect } = require("./base");
const { readWorkflow, parseYaml, jobSubBlock } = require("./workflow-yaml-utils");

const REPO_ROOT = path.resolve(__dirname, "..");

// workflow → its heavy loop job name + the recursion-gate `loop:` input.
const LOOPS = {
  "cms-publish-loop-prod.yml": { job: "prod-mutate", loop: "prod" },
  "cms-media-roundtrip.yml": { job: "media-roundtrip", loop: "media" },
  "cms-publish-loop-host.yml": { job: "host-loop", loop: "host" },
};
const LOOP_WORKFLOWS = Object.keys(LOOPS);
const SHARED_GROUP = "prod-mutating-loop";
const AWAIT_ACTION = "./.cms-platform/.github/actions/await-prod-deploy";
const GATE_ACTION = "./.cms-platform/.github/actions/cms-recursion-gate";
const GATE_JOB = "recursion-gate";
const GATE_IF = "${{ needs." + GATE_JOB + ".outputs.run == 'true' }}";

const asArray = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
// Each loop workflow parsed, with its loop job's name and node.
const loops = () =>
  LOOP_WORKFLOWS.map((wf) => {
    const doc = parseYaml(readWorkflow(wf));
    return { wf, doc, name: LOOPS[wf].job, job: doc.jobs[LOOPS[wf].job] };
  });
// A composite action under .github/actions/, asserted to exist.
function compositeAction(name) {
  const actionPath = path.join(REPO_ROOT, ".github", "actions", name, "action.yml");
  expect(fs.existsSync(actionPath), `${actionPath} must exist (referenced by the loop workflows)`).toBe(true);
  return parseYaml(fs.readFileSync(actionPath, "utf8"));
}
// Every `run:` of the await-prod-deploy composite, joined.
const awaitShell = () =>
  ((compositeAction("await-prod-deploy").runs || {}).steps || []).map((s) => String((s && s.run) || "")).join("\n");

test.describe("real-prod loop workflows are serialized + deploy-gated (#1101)", () => {
  test("each loop JOB shares ONE concurrency group, cancel-in-progress:false (no workflow-level lane — #1178)", () => {
    for (const { wf, doc, name, job } of loops()) {
      // #1178: the lane lives on the heavy loop job, so the cheap
      // recursion-gate job runs outside it and a skipped loop never enters it.
      expect(
        doc.concurrency,
        `${wf} must NOT declare workflow-level concurrency — the lane belongs on the ${name} job so recursion-gate runs outside it (#1178)`,
      ).toBeFalsy();
      expect(job && job.concurrency, `${wf}: the ${name} job must declare job-level concurrency (#1178)`).toBeTruthy();
      expect(
        job.concurrency.group,
        `${wf}: ${name} concurrency.group must be the shared lane so the three real-prod loops are mutually exclusive (#1101)`,
      ).toBe(SHARED_GROUP);
      expect(
        job.concurrency["cancel-in-progress"],
        `${wf}: ${name} must NOT cancel-in-progress — a real-prod loop killed mid-flow can leave the canary dirty; queue instead (#1101)`,
      ).toBe(false);
      // The gate job stays OUT of the lane so its skip decision is instant.
      const gateJob = doc.jobs[GATE_JOB];
      expect(
        gateJob && gateJob.concurrency,
        `${wf}: ${GATE_JOB} must NOT declare concurrency — it runs outside the lane so the skip decision is computed immediately (#1178)`,
      ).toBeFalsy();
    }
  });

  test("the loop job's concurrency block is byte-identical across the three (drift guard)", () => {
    // Byte-identical job-level `concurrency:` sub-blocks keep a partial edit
    // (flipping cancel-in-progress in one, or a comment) from desynchronizing the lane.
    const [first, ...rest] = LOOP_WORKFLOWS.map((wf) => ({
      wf,
      block: jobSubBlock(readWorkflow(wf), LOOPS[wf].job, "concurrency").trim(),
    }));
    expect(first.block, "cms-publish-loop-prod.yml prod-mutate job must declare a concurrency block (#1178)").toBeTruthy();
    for (const { wf, block } of rest) {
      expect(
        block,
        `${wf} ${LOOPS[wf].job} job concurrency block drifted from cms-publish-loop-prod.yml's prod-mutate — keep them byte-identical (#1101/#1178)`,
      ).toBe(first.block);
    }
  });

  test("each workflow has exactly the recursion-gate + loop jobs (no build-image — platform port)", () => {
    for (const { wf, doc, name } of loops()) {
      expect(Object.keys(doc.jobs).sort(), `${wf} must have exactly two jobs: ${GATE_JOB} + ${name}`).toEqual(
        [GATE_JOB, name].sort(),
      );
    }
  });

  test("each loop job installs deps inline (no GHCR container — platform port)", () => {
    for (const { wf, name, job } of loops()) {
      expect(
        job.container,
        `${wf}: ${name} must NOT declare a container (GHCR ci-runner image dropped in the platform port)`,
      ).toBeFalsy();
      const npmCi = (job.steps || []).find((s) => s && typeof s.run === "string" && /npm ci/.test(s.run));
      expect(npmCi, `${wf}: ${name} must install harness deps inline with \`npm ci\` (replacing the prebaked image)`).toBeTruthy();
    }
  });

  test("each loop job awaits the prod deploy on push, gated to push events", () => {
    for (const { wf, doc, name, job } of loops()) {
      // `actions: read` is required for the gate's REST query of the Deploy to Production run.
      expect(doc.permissions && doc.permissions.actions, `${wf} must grant 'actions: read' for the await-prod-deploy gate`).toBe(
        "read",
      );
      expect(job, `${wf} must define job ${name}`).toBeTruthy();
      const steps = job.steps || [];
      const gate = steps.find((s) => s && s.uses === AWAIT_ACTION);
      expect(gate, `${wf}'s loop job must invoke ${AWAIT_ACTION} so it never tests a not-yet-deployed prod (#1101)`).toBeTruthy();
      expect(
        String(gate.if || ""),
        `${wf}'s await-prod-deploy step must be gated to push events (workflow_dispatch/schedule have no associated merge)`,
      ).toContain("github.event_name == 'push'");
      // The gate must precede the step that drives prod.
      const specIdx = steps.findIndex((s) => JSON.stringify(s || {}).match(/playwright test|RUN_PROD_MUTATE|RUN_HOST_REPO/i));
      if (specIdx !== -1) {
        expect(steps.indexOf(gate), `${wf}: await-prod-deploy must run BEFORE the loop spec step`).toBeLessThan(specIdx);
      }
    }
  });

  test("the await-prod-deploy composite action exists and is composite", () => {
    const action = compositeAction("await-prod-deploy");
    expect(action.runs && action.runs.using).toBe("composite");
  });

  test("await-prod-deploy tolerates prod being AHEAD of the merge (descendant) — #1714", () => {
    // A lane-serialized loop can reach its CDN-reflect check after prod has
    // advanced past the triggering SHA (a sibling/canary merge deployed during
    // the lane wait): prod is a DESCENDANT, ahead not stale, so the gate must
    // proceed (run 26473129148 timed out 600s on an exact-SHA match while prod
    // sat 15 commits ahead).
    const shell = awaitShell();
    expect(shell, "await-prod-deploy must define a run step").toBeTruthy();
    expect(shell, "await-prod-deploy must keep the exact-SHA reflect fast path").toContain('"$live" = "$AD_SHA"');
    // The compare API (base=merge, head=live), proceeding on status 'ahead'.
    expect(shell, "await-prod-deploy must query the compare API to detect prod-ahead (#1714)").toMatch(
      /compare\/\$AD_SHA\.\.\.\$live/,
    );
    expect(
      shell,
      "await-prod-deploy must proceed when prod is a descendant of the merge (compare status 'ahead') — #1714",
    ).toContain('"$rel" = "ahead"');
  });

  test("await-prod-deploy step 2 defers a superseded/non-success deploy conclusion to ground truth (#1723 Cat 3)", () => {
    // The `production` lane is `cancel-in-progress: false`, so a deploy QUEUED
    // for this merge can be superseded ('cancelled') by a newer deploy that
    // carries this merge's tree forward: prod ends up AHEAD (healthy) while the
    // merge's OWN run shows non-success. Step 2 used to hard-fail there (#1723
    // Cat 3, left open after #1714/#1715 fixed step 3); it must DEFER to the
    // step-3 ground-truth (descendant) check, which stays the sole loud failure.
    const shell = awaitShell();
    expect(shell, "step 2 must no longer hard-fail on a non-success conclusion (#1723 Cat 3)").not.toContain(
      "not driving prod off a bad/superseded deploy",
    );
    expect(
      shell,
      "step 2 must defer a non-success/superseded conclusion to the step-3 ground-truth check (#1723 Cat 3)",
    ).toMatch(/Deferring to ground truth/i);
    expect(
      shell,
      "step 3 must keep its loud failure when prod never reaches the merge SHA or a newer descendant",
    ).toMatch(/never served \$AD_SHA or a newer descendant/);
  });
});

test.describe("changed-files recursion gate wiring (run 26108485428)", () => {
  test("each workflow has a recursion-gate job using the composite + fetch-depth:2", () => {
    for (const { wf, doc } of loops()) {
      const gateJob = doc.jobs[GATE_JOB];
      expect(gateJob, `${wf} must define the ${GATE_JOB} job`).toBeTruthy();
      // `run` is a job output so the loop job's `if:` can read it.
      expect(
        String((gateJob.outputs && gateJob.outputs.run) || ""),
        `${wf}: ${GATE_JOB}.outputs.run must map to the composite step output`,
      ).toContain("steps.");
      const steps = gateJob.steps || [];
      const gateStep = steps.find((s) => s && s.uses === GATE_ACTION);
      expect(gateStep, `${wf}: ${GATE_JOB} must invoke ${GATE_ACTION}`).toBeTruthy();
      expect(gateStep.id, `${wf}: the ${GATE_ACTION} step must have an id so outputs.run can reference it`).toBeTruthy();
      expect(gateStep.with && gateStep.with.loop, `${wf}: ${GATE_ACTION} must be called with the correct loop key`).toBe(
        LOOPS[wf].loop,
      );
      // fetch-depth: 2 is load-bearing — without it `git diff <before> <sha>`
      // can't resolve and the gate always fails OPEN, silently defeating the skip.
      const checkout = steps.find((s) => s && typeof s.uses === "string" && s.uses.startsWith("actions/checkout@"));
      expect(checkout, `${wf}: ${GATE_JOB} must check the repo out (for git diff)`).toBeTruthy();
      expect(
        checkout.with && Number(checkout.with["fetch-depth"]),
        `${wf}: ${GATE_JOB} checkout must set fetch-depth: 2 (git diff <before> <sha> needs the parent commit)`,
      ).toBe(2);
    }
  });

  test("each loop job needs the gate and is gated on its output", () => {
    for (const { wf, name, job } of loops()) {
      expect(asArray(job.needs), `${wf}: ${name} must \`needs: ${GATE_JOB}\``).toContain(GATE_JOB);
      expect(
        String(job.if || "").trim(),
        `${wf}: ${name}.if must be exactly "${GATE_IF}" (the old head_ref/publish: guard must be gone)`,
      ).toBe(GATE_IF);
      expect(
        JSON.stringify(job),
        `${wf}: ${name} still references the retired publish:/head_ref recursion guard`,
      ).not.toMatch(/head_commit\.message|github\.head_ref/);
    }
  });

  test("the cms-recursion-gate composite exists, is composite, no transitive uses", () => {
    const action = compositeAction("cms-recursion-gate");
    expect(action.runs && action.runs.using).toBe("composite");
    // Bash + node only — no nested `uses:` (the SHA-pin convention, as await-prod-deploy).
    for (const step of action.runs.steps || []) {
      expect(step.uses, `cms-recursion-gate must not nest external actions (found uses: ${step.uses})`).toBeUndefined();
    }
  });

  test("the recursion-churn module covers every loop key the workflows use", () => {
    // A workflow asking for an unknown loop key would fail OPEN forever.
    const { SELF_CHURN } = require("./cms-recursion-churn");
    for (const wf of LOOP_WORKFLOWS) {
      const key = LOOPS[wf].loop;
      expect(
        Object.prototype.hasOwnProperty.call(SELF_CHURN, key),
        `cms-recursion-churn.SELF_CHURN is missing the '${key}' key used by ${wf}`,
      ).toBe(true);
      expect(SELF_CHURN[key].length, `cms-recursion-churn.SELF_CHURN.${key} must be non-empty`).toBeGreaterThan(0);
    }
  });
});

// #70 — the three real-prod loops must have PAIRWISE-DISJOINT push triggers so
// a single push never fires two of them and co-arrives in the shared
// `prod-mutating-loop` lane (where GitHub keeps running + latest-pending and
// CANCEL-evicts the rest, leaving a spurious cancelled "latest" run). The
// shared concurrency group stays the HARD backstop for cron/dispatch overlap.
// The canonical EXAMPLE callers (examples/site) model the trigger shape; a
// caller's own workflow-file path is unique by construction and excluded.
test.describe("real-prod loop push triggers are pairwise-disjoint (#70 — no co-arrival eviction)", () => {
  const CALLER_DIR = path.join(REPO_ROOT, "examples", "site", ".github", "workflows");

  function pushPaths(wf) {
    const doc = parseYaml(fs.readFileSync(path.join(CALLER_DIR, wf), "utf8"));
    // YAML parses the `on:` key as boolean true in some loaders; support both.
    const on = doc.on || doc[true] || {};
    return asArray((on.push || {}).paths)
      .map(String)
      .filter((p) => !p.startsWith(".github/workflows/"));
  }

  test("each loop caller declares push paths", () => {
    for (const wf of LOOP_WORKFLOWS) {
      expect(
        pushPaths(wf).length,
        `${wf} (examples/site) must declare push paths beyond its own workflow file`,
      ).toBeGreaterThanOrEqual(wf === "cms-media-roundtrip.yml" ? 0 : 1);
    }
  });

  test("no salient push path is shared by two loops (prod OWNS the shared infra paths)", () => {
    const sets = LOOP_WORKFLOWS.map((wf) => ({ wf, paths: new Set(pushPaths(wf)) }));
    for (let i = 0; i < sets.length; i++) {
      for (let j = i + 1; j < sets.length; j++) {
        const shared = [...sets[i].paths].filter((p) => sets[j].paths.has(p));
        expect(
          shared,
          `${sets[i].wf} and ${sets[j].wf} share push path(s) [${shared}] — a single push to those fires BOTH loops and co-arrival-evicts one in the shared prod-mutating-loop lane (#70). Give the path to exactly ONE loop (prod owns the shared infra paths; media/host cover them via their weekly cron).`,
        ).toEqual([]);
      }
    }
  });

  test("prod owns the shared infra paths on push; media/host do NOT carry them", () => {
    const SHARED_INFRA = ["admin/**", "playwright.config.js", "package.json", "package-lock.json", "_config.yml"];
    const prod = new Set(pushPaths("cms-publish-loop-prod.yml"));
    for (const p of SHARED_INFRA) {
      expect(prod.has(p), `cms-publish-loop-prod.yml must own shared-infra push path ${p}`).toBe(true);
    }
    for (const wf of ["cms-media-roundtrip.yml", "cms-publish-loop-host.yml"]) {
      const s = new Set(pushPaths(wf));
      for (const p of SHARED_INFRA) {
        expect(s.has(p), `${wf} must NOT carry shared-infra push path ${p} (prod owns it; this loop covers it via cron) — #70`).toBe(false);
      }
    }
  });
});

// Each scheduled loop run publishes to production several times, so a loop runs
// weekly, on its own weekday (owner decision, 2026-12-28).
test("the example site schedules each prod loop once a week, on its own weekday", () => {
  const sched = parseYaml(fs.readFileSync(path.join(REPO_ROOT, "examples", "site", ".github", "scheduler.yml"), "utf8"));
  const days = ["cms-publish-loop-host.yml", "cms-scheduled-publish-loop.yml", "cms-media-roundtrip.yml"].map((wf) => {
    const crons = sched[wf].schedules.map((s) => s.cron);
    expect(crons, wf).toHaveLength(1);
    expect(crons[0], `${wf} must run weekly`).toMatch(/^\d+ \d+ \* \* [0-6]$/);
    return crons[0].split(" ")[4];
  });
  expect(new Set(days).size, `weekdays ${days}`).toBe(days.length);
});

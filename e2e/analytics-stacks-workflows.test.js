// @lane: local — pure-fs: parses the analytics-stacks.yml and
// analytics-rollup.yml reusables and their examples/site thin callers. No
// browser, no build, no network.
//
// THE GAP (#1331): a release can carry analytics scripts that need a newer
// analytics stack than the one deployed. analytics-stacks.yml deploys the
// stacks on the bump merge (routine changes unattended, the rest behind the
// `aws` environment), and analytics-rollup.yml's `currency` job gates the
// optional modules on the stacks being current. scripts/analytics_stacks/'s
// pytest suite covers the logic; this file locks the workflow SHAPES that
// logic depends on, from the parsed YAML (never a regex over the file):
//   - the job that waits on a person has no concurrency group, and neither
//     does the workflow (#313); `deploy` has a job-level group that never
//     cancels;
//   - the jobs hand on `state`, `route` and `change_sets`;
//   - every platform checkout uses the job context's commit, never
//     inputs.platform_ref (#283, #424), and analytics-rollup's callers no
//     longer pass platform_ref;
//   - `modules` waits on `currency` and `rollup` waits on nothing;
//   - the caller is in examples/site, so platform-bump's dictated set seeds
//     it (#315), and triggers on the platform.lock push and on dispatch.
//
// PLATFORM-INTERNAL, registered in PLATFORM_META_SPECS: it reads this repo's
// workflow definitions and examples/site, which a consumer does not ship.
const fs = require("node:fs");
const path = require("node:path");
const { test, expect } = require("./base");
const { loadWorkflow, parseYaml } = require("./workflow-yaml-utils");

const EXAMPLES = path.resolve(__dirname, "..", "examples", "site", ".github", "workflows");
const example = (name) => parseYaml(fs.readFileSync(path.join(EXAMPLES, name), "utf8"));
const stacks = loadWorkflow("analytics-stacks.yml");
const rollup = loadWorkflow("analytics-rollup.yml");

const steps = (job) => job.steps || [];
const platformCheckouts = (job) =>
  steps(job).filter(
    (s) => String(s.uses || "").startsWith("actions/checkout@") && s.with && s.with.path === ".cms-platform",
  );

test.describe("analytics-stacks.yml (#1331)", () => {
  test("is a reusable with the allow_destructive input and the two role secrets", () => {
    const call = stacks.on.workflow_call;
    expect(call.inputs.allow_destructive).toMatchObject({ type: "boolean", default: false });
    expect(Object.keys(call.secrets).sort()).toEqual(["check_role_arn", "deploy_role_arn"]);
    expect(stacks.permissions).toEqual({ contents: "read" });
  });

  test("no workflow-level concurrency; deploy-approved waits on a person with no group (#313)", () => {
    expect(stacks.concurrency).toBeUndefined();
    const approved = stacks.jobs["deploy-approved"];
    expect(approved.environment).toBe("aws");
    expect(approved.concurrency).toBeUndefined();
    expect(approved.needs).toEqual(["check", "deploy"]);
    expect(approved.if).toBe("needs.deploy.outputs.route == 'approval'");
  });

  test("deploy has a job-level group that never cancels, and no environment", () => {
    const deploy = stacks.jobs.deploy;
    expect(deploy.concurrency).toEqual({ group: "analytics-stacks-deploy", "cancel-in-progress": false });
    expect(deploy.environment).toBeUndefined();
    expect(deploy.needs).toBe("check");
    expect(deploy.if).toBe("needs.check.outputs.state == 'stale'");
  });

  test("the jobs hand on state, route and change_sets", () => {
    expect(Object.keys(stacks.jobs.check.outputs)).toContain("state");
    expect(stacks.jobs.deploy.outputs).toEqual({
      route: "${{ steps.prepare.outputs.route }}",
      change_sets: "${{ steps.prepare.outputs.change_sets }}",
    });
  });

  test("only the check job assumes the check role; the deploy jobs assume the deploy role", () => {
    const roles = (job) =>
      steps(job)
        .filter((s) => String(s.uses || "").startsWith("aws-actions/configure-aws-credentials@"))
        .map((s) => [s.with["role-to-assume"], s.with["mask-aws-account-id"]]);
    expect(roles(stacks.jobs.check)).toEqual([["${{ secrets.check_role_arn }}", true]]);
    expect(roles(stacks.jobs.deploy)).toEqual([["${{ secrets.deploy_role_arn }}", true]]);
    expect(roles(stacks.jobs["deploy-approved"])).toEqual([["${{ secrets.deploy_role_arn }}", true]]);
  });

  test("the aws environment is verified before deploy-approved can name it", () => {
    const verify = steps(stacks.jobs.deploy).find((s) =>
      String(s.run || "").includes("verify-repo-settings-environment.js"),
    );
    expect(verify).toBeTruthy();
    expect(verify.if).toBe("steps.prepare.outputs.route == 'approval'");
    expect(verify.run).toContain("--environment aws --require-reviewers");
  });

  test("both deploy jobs read platform.lock on main before they run anything; deploy again before execute", () => {
    const isLockRead = (s) => String(s.run || "").includes("analytics_stacks.deploy superseded");
    const runsStacks = (s) => /analytics_stacks\.deploy (prepare|execute)\b/.test(String(s.run || ""));
    for (const name of ["deploy", "deploy-approved"]) {
      const st = steps(stacks.jobs[name]);
      const firstLock = st.findIndex(isLockRead);
      const firstCreds = st.findIndex((s) => String(s.uses || "").startsWith("aws-actions/configure-aws-credentials@"));
      expect(firstLock, `${name} reads platform.lock`).toBeGreaterThanOrEqual(0);
      expect(firstLock, `${name} reads it before assuming the role`).toBeLessThan(firstCreds);
      for (const s of st.filter(runsStacks)) expect(String(s.if), `${s.name} is gated on the lock`).toContain("superseded == 'false'");
    }
    const st = steps(stacks.jobs.deploy);
    const exec = st.findIndex((s) => String(s.run || "").includes("analytics_stacks.deploy execute"));
    const relock = st.findIndex((s, i) => i > st.findIndex((x) => String(x.run || "").includes("deploy prepare")) && isLockRead(s));
    expect(relock).toBeGreaterThan(0);
    expect(relock).toBeLessThan(exec);
    expect(String(st[exec].if)).toContain(`steps.${st[relock].id}.outputs.superseded == 'false'`);
  });

  test("deploy deletes its change sets on a failure or a cancel (a timeout cancels)", () => {
    const cleanup = steps(stacks.jobs.deploy).find(
      (s) => String(s.run || "").includes("deploy discard") && String(s.if || "").includes("failure()"),
    );
    expect(cleanup, "a failure step running `deploy discard`").toBeTruthy();
    expect(String(cleanup.if)).toContain("failure()");
    expect(String(cleanup.if)).toContain("cancelled()");
  });

  test("every job checks the platform out at the job context's commit", () => {
    for (const [name, job] of Object.entries(stacks.jobs)) {
      const checkouts = platformCheckouts(job);
      expect(checkouts.length, name).toBe(1);
      expect(checkouts[0].with.ref, name).toBe("${{ steps.self.outputs.sha }}");
      expect(steps(job)[0].env.JOB_CONTEXT, name).toBe("${{ toJSON(job) }}");
    }
  });

  test("nothing from inputs or secrets is interpolated into a run: body", () => {
    for (const job of Object.values(stacks.jobs)) {
      for (const s of steps(job)) {
        expect(String(s.run || "")).not.toMatch(/\$\{\{\s*(inputs|secrets|vars)\./);
      }
    }
  });
});

test.describe("examples/site analytics-stacks.yml caller (#1331)", () => {
  const caller = example("analytics-stacks.yml");

  test("is in the dictated set, so platform-bump seeds it on the bump that ships it (#315)", () => {
    expect(fs.existsSync(path.join(EXAMPLES, "analytics-stacks.yml"))).toBe(true);
  });

  test("runs on the bump merge and on dispatch, with no concurrency group", () => {
    expect(caller.on.push).toEqual({ branches: ["main"], paths: ["platform.lock"] });
    expect(caller.on.workflow_dispatch.inputs.allow_destructive).toMatchObject({ type: "boolean", default: false });
    expect(caller.concurrency).toBeUndefined();
    expect(caller.permissions).toEqual({ contents: "read", "id-token": "write" });
  });

  test("calls the reusable at a release tag with both secrets", () => {
    const job = caller.jobs.stacks;
    expect(job.uses).toMatch(/^Adam-S-Daniel\/cms-platform\/\.github\/workflows\/analytics-stacks\.yml@v\d+\.\d+\.\d+$/);
    expect(job.secrets).toEqual({
      check_role_arn: "${{ secrets.ANALYTICS_STACKS_CHECK_ROLE_ARN }}",
      deploy_role_arn: "${{ secrets.ANALYTICS_STACKS_DEPLOY_ROLE_ARN }}",
    });
    expect(job.concurrency).toBeUndefined();
  });
});

test.describe("analytics-rollup.yml currency gate (#1331)", () => {
  test("modules wait on currency; rollup waits on nothing", () => {
    expect(rollup.jobs.modules.needs).toBe("currency");
    expect(rollup.jobs.modules.if).toBe(
      "needs.currency.outputs.state == 'current' || needs.currency.outputs.state == 'unknown'",
    );
    expect(rollup.jobs.rollup.needs).toBeUndefined();
    expect(Object.keys(rollup.jobs.currency.outputs)).toEqual(["state"]);
  });

  test("currency runs the check in the rollup context with the check role", () => {
    const job = rollup.jobs.currency;
    const check = steps(job).find((s) => String(s.run || "").includes("analytics_stacks.check"));
    expect(check.run).toContain("--context rollup");
    const assume = steps(job).find((s) => String(s.uses || "").startsWith("aws-actions/configure-aws-credentials@"));
    expect(assume.with["role-to-assume"]).toBe("${{ secrets.check_role_arn }}");
    expect(rollup.on.workflow_call.secrets.check_role_arn.required).toBe(false);
  });

  test("every platform checkout uses the job context's commit, never inputs.platform_ref (#283)", () => {
    for (const [name, job] of Object.entries(rollup.jobs)) {
      const checkouts = platformCheckouts(job);
      expect(checkouts.length, name).toBe(1);
      expect(checkouts[0].with.ref, name).toBe("${{ steps.self.outputs.sha }}");
      expect(checkouts[0].with.repository, name).toBe("${{ steps.self.outputs.repository }}");
    }
    const input = rollup.on.workflow_call.inputs.platform_ref;
    expect(input.required).toBe(false);
  });

  test("the report cleanup fails on a refused listing unless stack currency is unknown", () => {
    const cleanup = steps(rollup.jobs.modules).find((s) => /remove reports left/.test(String(s.name || "")));
    expect(cleanup.run).not.toContain("cannot list reports/");
    expect(cleanup.run).toContain("listing the old reports failed");
    expect(cleanup.env.CURRENCY).toBe("${{ needs.currency.outputs.state }}");
    expect(cleanup.run).toContain('"$CURRENCY" == "unknown"');
  });

  test("trends run on their own name, after the archive, and clean up the same way", () => {
    const all = steps(rollup.jobs.modules);
    const at = (re) => all.findIndex((s) => re.test(String(s.name || "")));
    const query = all[at(/^Trends: query/)];
    expect(query.if).toContain("!cancelled()");
    expect(query.if).toContain("steps.settings.outputs.trends == 'athena'");
    expect(at(/^Trends: query/)).toBeGreaterThan(at(/^Archive: upload/));
    // Nothing is uploaded unless this run made an index.
    expect(all[at(/^Trends: upload/)].if).toContain("steps.trends.outputs.made == 'true'");
    const cleanup = all[at(/^Trends: remove/)];
    expect(cleanup.if).toContain("steps.settings.outputs.trends == ''");
    expect(cleanup.env.CURRENCY).toBe("${{ needs.currency.outputs.state }}");
    expect(cleanup.run).toContain('"$CURRENCY" == "unknown"');
    expect(rollup.jobs.rollup.steps.some((s) => /Trends/.test(String(s.name || "")))).toBe(false);
  });

  test("the example caller passes no platform_ref and does pass the check role", () => {
    const job = example("analytics-rollup.yml").jobs.rollup;
    expect(Object.keys(job.with || {})).not.toContain("platform_ref");
    expect(job.secrets.check_role_arn).toBe("${{ secrets.ANALYTICS_STACKS_CHECK_ROLE_ARN }}");
  });
});

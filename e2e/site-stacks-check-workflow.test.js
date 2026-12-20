// @lane: local — pure-fs: parses the site-stacks-check.yml reusable, its
// examples/site thin caller and the scheduler entry. No browser, no build, no
// network.
//
// THE DAILY FIVE-STACK CHECK (#1343). The reusable reads a site's five stacks
// through the describe-only check role and keeps ONE issue for the findings;
// it never deploys and never goes red for drift. This file locks the shapes
// that behaviour depends on, from the parsed YAML (never a regex over the
// file):
//   - least privilege: contents read at the top, and only the one job holds
//     id-token and issues write;
//   - it is dispatch-only and has no concurrency group (it is not a required
//     context, and one daily run does not race itself);
//   - the check role is the only AWS role it assumes, the account id is
//     masked, and an unassumable role does NOT fail the job (it is a finding);
//   - the check runs in the `daily` context and writes a report;
//   - the platform checkout is the job context's commit, never platform_ref;
//   - no `${{ inputs|secrets|github.event }}` is interpolated into a `run:`
//     body (the rendered command is echoed in a public log);
//   - the caller is in examples/site, pinned like its siblings, and the
//     scheduler has a daily entry for it.
//
// PLATFORM-INTERNAL, registered in PLATFORM_META_SPECS: it reads this repo's
// workflow definitions and examples/site, which a consumer does not ship.
const fs = require("node:fs");
const path = require("node:path");
const { test, expect } = require("./base");
const { loadWorkflow, parseYaml } = require("./workflow-yaml-utils");

const EXAMPLES = path.resolve(__dirname, "..", "examples", "site", ".github");
const example = (...p) => parseYaml(fs.readFileSync(path.join(EXAMPLES, ...p), "utf8"));
const reusable = loadWorkflow("site-stacks-check.yml");
const caller = example("workflows", "site-stacks-check.yml");
const scheduler = example("scheduler.yml");
const job = reusable.jobs.check;
const steps = job.steps || [];
const uses = (prefix) => steps.filter((s) => String(s.uses || "").startsWith(prefix));

test.describe("site-stacks-check.yml (#1343)", () => {
  test("is a reusable with one optional secret and no inputs", () => {
    const call = reusable.on.workflow_call;
    expect(Object.keys(call.secrets)).toEqual(["check_role_arn"]);
    expect(call.secrets.check_role_arn.required).toBe(false);
    expect(call.inputs).toBeUndefined();
  });

  test("least privilege: contents read workflow-wide, one job with id-token and issues", () => {
    expect(reusable.permissions).toEqual({ contents: "read" });
    expect(Object.keys(reusable.jobs)).toEqual(["check"]);
    expect(job.permissions).toEqual({ contents: "read", "id-token": "write", issues: "write" });
  });

  test("no concurrency group anywhere (not a required context; nothing waits on a person)", () => {
    expect(reusable.concurrency).toBeUndefined();
    expect(job.concurrency).toBeUndefined();
  });

  test("assumes only the check role, masks the account id, and an unassumable role is not a red run", () => {
    const assume = uses("aws-actions/configure-aws-credentials@");
    expect(assume).toHaveLength(1);
    expect(assume[0].with["role-to-assume"]).toBe("${{ secrets.check_role_arn }}");
    expect(assume[0].with["mask-aws-account-id"]).toBe(true);
    expect(assume[0]["continue-on-error"]).toBe(true);
    const unassumable = steps.find((s) => s.id === "unassumable");
    expect(unassumable.if).toContain("steps.assume.outcome != 'success'");
  });

  test("runs the check in the daily context with a report, and only when the assume step worked", () => {
    const check = steps.find((s) => s.id === "check");
    expect(check.if).toContain("steps.assume.outcome == 'success'");
    expect(check.run).toContain("analytics_stacks.check");
    expect(check.run).toContain("--context daily");
    expect(check.run).toContain("--report");
  });

  test("the platform checkout is the job context's commit, never platform_ref (#283, #424)", () => {
    const platform = uses("actions/checkout@").filter((s) => s.with && s.with.path === ".cms-platform");
    expect(platform).toHaveLength(1);
    expect(platform[0].with.ref).toBe("${{ steps.self.outputs.sha }}");
    expect(JSON.stringify(reusable)).not.toContain("platform_ref");
    const sparse = platform[0].with["sparse-checkout"].split("\n").filter(Boolean);
    for (const dir of ["scripts/analytics_stacks", "infrastructure/bootstrap", "infrastructure/rum", "infrastructure/analytics", "oauth-proxy", "analytics-api"]) {
      expect(sparse).toContain(dir);
    }
  });

  test("no inputs, secrets or event data is interpolated into a run: body", () => {
    for (const s of steps.filter((x) => typeof x.run === "string")) {
      expect(s.run, s.name).not.toMatch(/\$\{\{/);
    }
  });

  test("the issue step keeps one issue per site by label and marker, and uses the job's own token", () => {
    const issue = steps.find((s) => s.name === "Keep one issue for the findings");
    expect(issue.env.GH_TOKEN).toBe("${{ github.token }}");
    expect(issue.run).toContain("site-stacks-check");
    expect(issue.run).toContain("gh issue create");
    expect(issue.run).toContain("gh issue edit");
    expect(issue.run).toContain("gh issue close");
  });

  test("the thin caller is dispatch-only and pinned like its siblings", () => {
    expect(Object.keys(caller.on)).toEqual(["workflow_dispatch"]);
    expect(caller.permissions).toEqual({ contents: "read", "id-token": "write", issues: "write" });
    expect(caller.concurrency).toBeUndefined();
    const sibling = example("workflows", "analytics-stacks.yml").jobs.stacks.uses;
    const ref = sibling.split("@")[1];
    expect(caller.jobs.check.uses).toBe(`Adam-S-Daniel/cms-platform/.github/workflows/site-stacks-check.yml@${ref}`);
    expect(caller.jobs.check.secrets).toEqual({ check_role_arn: "${{ secrets.ANALYTICS_STACKS_CHECK_ROLE_ARN }}" });
  });

  test("the scheduler dispatches it once a day", () => {
    const entry = scheduler["site-stacks-check.yml"];
    expect(entry.schedules).toHaveLength(1);
    expect(entry.schedules[0].cron).toMatch(/^\d{1,2} \d{1,2} \* \* \*$/);
  });
});

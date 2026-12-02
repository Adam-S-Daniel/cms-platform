// @lane: local — PURE-FS lint on deploy-production.yml's ungated sign-off preview job
/*
 * jodidaniel.com sits behind a coming-soon gate (`cms.site_gate`), so neither
 * production nor a PR preview shows its owner the finished site as main has
 * it. The `ungated-preview` job rebuilds the deployed commit with the gate
 * open and publishes it to the preview bucket's `cms-<slug>/` prefix, served
 * at https://preview-cms-<slug>.<apex>/.
 *
 * What this holds, from the parsed workflow:
 *   - the job runs only when the opt-in input is set, and only after `deploy`;
 *   - it has no `timeout-minutes` and no `concurrency` (it must never be able
 *     to end `cancelled`; see AGENTS.md "A cancelled required check blocks
 *     the merge");
 *   - the slug is validated before any checkout or AWS step, and reaches the
 *     shell only through `env:`;
 *   - it never writes to the production bucket or invalidates production;
 *   - /admin is removed before the upload;
 *   - the new inputs default to empty, so a site that does not opt in deploys
 *     exactly as before.
 */
const { test, expect } = require("./base");
const { readWorkflow, parseYaml, awsCommands, allStrings } = require("./workflow-yaml-utils");

const wf = () => parseYaml(readWorkflow("deploy-production.yml"));

test.describe("deploy-production.yml: the ungated-preview job", () => {
  test("is opt-in, runs after deploy, and cannot be cancelled by a wall or a group", () => {
    const root = wf();
    const job = root.jobs["ungated-preview"];
    expect(job).toBeTruthy();
    expect(job.needs).toBe("deploy");
    expect(job.if).toBe("inputs.ungated_preview_slug != ''");
    expect(job["timeout-minutes"]).toBeUndefined();
    expect(job.concurrency).toBeUndefined();
    expect(job.permissions).toEqual({ contents: "read", "id-token": "write" });
  });

  test("its inputs default to empty strings", () => {
    const inputs = wf().on.workflow_call.inputs;
    for (const name of ["ungated_preview_slug", "preview_bucket"]) {
      expect(inputs[name]).toMatchObject({ required: false, type: "string", default: "" });
    }
  });

  test("validates the slug before any checkout or AWS step, and binds it via env", () => {
    const job = wf().jobs["ungated-preview"];
    expect(job.env.PREVIEW_SLUG).toBe("${{ inputs.ungated_preview_slug }}");
    const first = job.steps[0];
    expect(first.uses).toBeUndefined();
    expect(first.run).toContain('[[ ! "$PREVIEW_SLUG" =~ ^[a-z0-9-]+$ ]]');
    expect(first.run).toContain("exit 1");
    for (const step of job.steps) {
      expect(String(step.run || "")).not.toContain("${{");
    }
  });

  test("writes only to the preview bucket's cms-<slug>/ prefix and never touches production", () => {
    const job = wf().jobs["ungated-preview"];
    const aws = job.steps.flatMap((s) => awsCommands(s.run));
    expect(aws.map((w) => w.slice(0, 5))).toEqual([
      ["aws", "s3", "sync", "./_site", "s3://${PREVIEW_BUCKET}/cms-${PREVIEW_SLUG}/"],
    ]);
    const text = allStrings(job).join("\n");
    expect(text).not.toContain("PRODUCTION_BUCKET");
    expect(text).not.toContain("CLOUDFRONT");
  });

  test("opens the gate with a YAML library and drops /admin before the upload", () => {
    const steps = wf().jobs["ungated-preview"].steps;
    const gate = steps.findIndex((s) => s.id === "gate");
    expect(gate).toBeGreaterThan(-1);
    expect(steps[gate].run).toContain('require "yaml"');
    expect(steps[gate].run).toContain("YAML.safe_load_file");
    const build = steps.findIndex((s) => /bundle exec jekyll build/.test(String(s.run || "")));
    const drop = steps.findIndex((s) => /(^|\n)\s*rm -rf \.\/_site\/admin\s*(\n|$)/.test(String(s.run || "")));
    const sync = steps.findIndex((s) => awsCommands(s.run).length > 0);
    expect(gate).toBeLessThan(build);
    expect(build).toBeLessThan(drop);
    expect(drop).toBeLessThan(sync);
    for (const s of steps.slice(gate + 1)) {
      expect(String(s.if || "")).toContain("steps.gate.outputs.open == 'true'");
    }
  });
});

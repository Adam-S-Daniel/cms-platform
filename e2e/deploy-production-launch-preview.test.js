// @lane: local — PURE-FS lint on deploy-production.yml's launch preview job
/*
 * jodidaniel.com is in coming-soon mode (`cms.site_gate`), so neither
 * production nor a PR preview shows its owner the finished site as main has
 * it. The `launch-preview` job rebuilds the deployed commit with coming-soon
 * mode off and publishes it to the preview bucket's `cms-<slug>/` prefix, served
 * at https://preview-cms-<slug>.<apex>/.
 *
 * What this holds, from the parsed workflow:
 *   - the job runs only when the opt-in input is set, and only after `deploy`;
 *   - `continue-on-error: true`, so its failure leaves the run `success` (the
 *     publish loops and the watchdog read that conclusion as "production
 *     deployed"), step-level timeouts on the steps that can hang (a step
 *     timeout fails the step; a job timeout would end the run `cancelled`)
 *     under a job-level backstop; no job-level `concurrency`;
 *   - the slug is validated before any checkout or AWS step, and reaches the
 *     shell only through `env:`;
 *   - it never writes to the production bucket or invalidates production;
 *   - /admin is removed before the upload, and the build is stamped with its
 *     commit (/launch-preview.json);
 *   - every attempt, failed or not, is recorded as a GitHub Deployment in the
 *     `launch-preview` environment, the one signal a failed job gives;
 *   - the new inputs default to empty, so a site that does not opt in deploys
 *     exactly as before;
 *   - the step that turns coming-soon mode off, RUN against scratch trees:
 *     it turns the mode off, reports a site that declares none, and refuses a path outside the repository or a
 *     field the file lacks.
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { test, expect } = require("./base");
const { readWorkflow, parseYaml, awsCommands, allStrings } = require("./workflow-yaml-utils");

const wf = () => parseYaml(readWorkflow("deploy-production.yml"));

test.describe("deploy-production.yml: the launch-preview job", () => {
  test("is opt-in, runs after deploy, cannot fail the run, and is time-bounded", () => {
    const root = wf();
    const job = root.jobs["launch-preview"];
    expect(job).toBeTruthy();
    expect(job.needs).toBe("deploy");
    expect(job.if).toBe("inputs.launch_preview_slug != ''");
    expect(job["continue-on-error"]).toBe(true);
    expect(job["timeout-minutes"]).toBeGreaterThan(0);
    expect(job["timeout-minutes"]).toBeLessThanOrEqual(40);
    expect(job.concurrency).toBeUndefined();
    // A STEP timeout is a failure continue-on-error absorbs; a JOB timeout
    // ends the run cancelled. So the hang-prone steps carry their own.
    // Every step that waits on a network or runs a build: any one left out
    // can hang to the job wall and end a good production run `cancelled`.
    const waits = job.steps.filter((s) => s.uses || /bundle exec|aws |publish-opted-in-pdfs/.test(String(s.run || "")));
    expect(waits.length).toBeGreaterThanOrEqual(8);
    let total = 0;
    for (const step of waits) {
      expect(step["timeout-minutes"], step.name).toBeGreaterThan(0);
      total += step["timeout-minutes"];
    }
    // Together they must fit inside the job wall, or the wall can still win.
    expect(total).toBeLessThan(job["timeout-minutes"]);
    expect(job.permissions).toEqual({ contents: "read", "id-token": "write", deployments: "write" });
  });

  test("its inputs default to empty strings", () => {
    const inputs = wf().on.workflow_call.inputs;
    for (const name of ["launch_preview_slug", "preview_bucket"]) {
      expect(inputs[name]).toMatchObject({ required: false, type: "string", default: "" });
    }
  });

  test("validates the slug before any checkout or AWS step, and binds it via env", () => {
    const job = wf().jobs["launch-preview"];
    expect(job.env.PREVIEW_SLUG).toBe("${{ inputs.launch_preview_slug }}");
    expect(job.env.PREVIEW_BUCKET).toBe("${{ inputs.preview_bucket }}");
    expect(job.env.PRODUCTION_BUCKET_NAME).toBe("${{ inputs.prod_bucket }}");
    const first = job.steps[0];
    expect(first.uses).toBeUndefined();
    expect(first.run).toContain('[[ ! "$PREVIEW_SLUG" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?$ ]]');
    expect(first.run).toContain('[[ "$PREVIEW_BUCKET" == "$PRODUCTION_BUCKET_NAME" ]]');
    expect(first.run).toContain("exit 1");
    for (const step of job.steps) {
      expect(String(step.run || "")).not.toContain("${{");
    }
  });

  test("writes only to the preview bucket's cms-<slug>/ prefix and never touches production", () => {
    const job = wf().jobs["launch-preview"];
    const aws = job.steps.flatMap((s) => awsCommands(s.run));
    expect(aws.map((w) => w.slice(0, 5))).toEqual([
      ["aws", "s3", "sync", "./_site", "s3://${PREVIEW_BUCKET}/cms-${PREVIEW_SLUG}/"],
    ]);
    // The production bucket's name reaches the job once, for the validate
    // step's equality refusal; nothing after that step may read it.
    const rest = { ...job, env: { ...job.env, PRODUCTION_BUCKET_NAME: undefined }, steps: job.steps.slice(1) };
    const text = allStrings(rest).join("\n");
    expect(text).not.toContain("PRODUCTION_BUCKET");
    expect(text).not.toContain("CLOUDFRONT");
  });

  test("turns coming-soon mode off with a YAML library and drops /admin before the upload", () => {
    const steps = wf().jobs["launch-preview"].steps;
    const gate = steps.findIndex((s) => s.id === "coming_soon");
    expect(gate).toBeGreaterThan(-1);
    expect(steps[gate].run).toContain('require "yaml"');
    expect(steps[gate].run).toContain("YAML.safe_load_file");
    const build = steps.findIndex((s) => /bundle exec jekyll build/.test(String(s.run || "")));
    const drop = steps.findIndex((s) => /(^|\n)\s*rm -rf \.\/_site\/admin\s*(\n|$)/.test(String(s.run || "")));
    const sync = steps.findIndex((s) => awsCommands(s.run).length > 0);
    expect(gate).toBeLessThan(build);
    expect(build).toBeLessThan(drop);
    expect(drop).toBeLessThan(sync);
    const record = steps.findIndex((s) => s.name === "Record the launch preview deployment");
    expect(record).toBe(steps.length - 1);
    for (const s of steps.slice(gate + 1, record)) {
      expect(String(s.if || "")).toContain("steps.coming_soon.outputs.off == 'true'");
    }
  });

  test("the build is stamped, and every attempt is recorded as a deployment", () => {
    const steps = wf().jobs["launch-preview"].steps;
    const stamp = steps.find((s) => /launch-preview\.json/.test(String(s.run || "")));
    expect(stamp, "a step writes /launch-preview.json").toBeTruthy();
    expect(stamp.run).toContain('"$GITHUB_SHA"');
    const sync = steps.findIndex((s) => awsCommands(s.run).length > 0);
    expect(steps.indexOf(stamp)).toBeLessThan(sync);
    // The record runs after a failure too: that is the only signal a failed
    // job gives, since continue-on-error keeps the run green.
    const record = steps[steps.length - 1];
    expect(record.if).toBe("always() && steps.coming_soon.outputs.off != 'false'");
    expect(record.env).toEqual({ JOB_STATUS: "${{ job.status }}" });
    const script = record.with.script;
    expect(script).not.toContain("${{");
    expect(script).toContain("createDeployment(");
    expect(script).toContain("createDeploymentStatus(");
    expect(script).toContain("environment: 'launch-preview'");
    expect(script).toContain("ok ? 'success' : 'failure'");
  });

  test("the validate step accepts good slugs and refuses bad ones or the production bucket", () => {
    const script = wf().jobs["launch-preview"].steps[0].run;
    const runIt = (slug, bucket = "p", prod = "q") =>
      spawnSync("bash", ["-e", "-c", script], {
        env: { PATH: process.env.PATH, PREVIEW_SLUG: slug, PREVIEW_BUCKET: bucket, PRODUCTION_BUCKET_NAME: prod },
        encoding: "utf8",
      }).status;
    expect(runIt("launch")).toBe(0);
    expect(runIt("a-b9")).toBe(0);
    for (const bad of ["", "-x", "x-", "Launch", "a_b", "a.b", "x".repeat(52), "a'b"]) {
      expect(runIt(bad), JSON.stringify(bad)).toBe(1);
    }
    expect(runIt("launch", "")).toBe(1);
    expect(runIt("launch", "same", "same")).toBe(1);
  });

  test("the coming-soon step turns the mode off, skips a site without one, and refuses escapes", () => {
    const script = wf().jobs["launch-preview"].steps.find((s) => s.id === "coming_soon").run;
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "launch-preview-"));
    try {
      const runIn = (files) => {
        const dir = fs.mkdtempSync(path.join(scratch, "site-"));
        for (const [name, body] of Object.entries(files)) {
          fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
          fs.writeFileSync(path.join(dir, name), body);
        }
        const out = path.join(dir, "github-output");
        fs.writeFileSync(out, "");
        const r = spawnSync("bash", ["-e", "-c", script], {
          cwd: dir,
          env: { PATH: process.env.PATH, HOME: process.env.HOME || scratch, GITHUB_OUTPUT: out },
          encoding: "utf8",
        });
        return { status: r.status, output: fs.readFileSync(out, "utf8"), dir };
      };
      const gate = (p, field = "site_live") => `cms:\n  site_gate:\n    path: ${p}\n    field: ${field}\n`;
      // `smile` and `tag` are values Jekyll reads as plain strings and Psych
      // reads as Symbols; the step must keep them and not stop on them.
      const settings = "site_live: false\ntitle: \"Caf\u00e9 & \u00a9 2026\"\nsmile: :-)\ntag: :soon\nlist:\n  - a\n";

      const opened = runIn({ "_config.yml": gate("_data/settings.yml"), "_data/settings.yml": settings });
      expect(opened.status).toBe(0);
      expect(opened.output).toBe("off=true\n");
      const after = parseYaml(fs.readFileSync(path.join(opened.dir, "_data/settings.yml"), "utf8"));
      expect(after).toEqual({ site_live: true, title: "Caf\u00e9 & \u00a9 2026", smile: ":-)", tag: ":soon", list: ["a"] });

      const none = runIn({ "_config.yml": "title: x\n" });
      expect(none.status).toBe(0);
      expect(none.output).toBe("off=false\n");

      fs.writeFileSync(path.join(scratch, "outside.yml"), settings);
      const escape = runIn({ "_config.yml": gate("../outside.yml") });
      expect(escape.status).not.toBe(0);
      expect(fs.readFileSync(path.join(scratch, "outside.yml"), "utf8")).toBe(settings);

      const noField = runIn({ "_config.yml": gate("_data/settings.yml", "nope"), "_data/settings.yml": settings });
      expect(noField.status).not.toBe(0);
      expect(noField.output).toBe("");
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  });
});

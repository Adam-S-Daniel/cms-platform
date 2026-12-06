// @lane: local — pure-fs lint on the reusable visual-regression workflow
const fs = require("node:fs");
const path = require("node:path");
const { test, expect } = require("./base");
const { parseYaml } = require("./workflow-yaml-utils");

// The comparison video is off by default (the `comparison_video` input):
// reviewers get the before/after picture viewer only. The video steps are
// gated on the input; the PNG sync and the regression.json upload are not.

const WORKFLOW = path.join(__dirname, "..", ".github", "workflows", "visual-regression.yml");
const wf = parseYaml(fs.readFileSync(WORKFLOW, "utf8"));
const steps = wf.jobs.generate.steps || [];
const step = (name) => steps.find((s) => s.name === name);

test.describe("visual-regression workflow: comparison video flag", () => {
  test("comparison_video is a boolean input that defaults to false", () => {
    const input = wf.on.workflow_call.inputs.comparison_video;
    expect(input.type).toBe("boolean");
    expect(input.default).toBe(false);
    expect(input.required).toBe(false);
  });

  test("the thin caller does not need to pass it (default off)", () => {
    const caller = parseYaml(
      fs.readFileSync(
        path.join(__dirname, "..", "examples", "site", ".github", "workflows", "visual-regression.yml"),
        "utf8",
      ),
    );
    const withs = Object.values(caller.jobs).map((j) => j.with || {});
    for (const w of withs) expect(w.comparison_video).toBeUndefined();
  });

  test("ffmpeg and video generation run only when the input is true", () => {
    for (const name of ["Install ffmpeg", "Generate comparison video"]) {
      const s = step(name);
      expect(s, name).toBeTruthy();
      expect(String(s.if), name).toContain("inputs.comparison_video");
    }
  });

  test("the S3 step keeps the PNG sync and regression.json, and uploads the mp4 only if it exists", () => {
    const s = step("Upload video, screenshots and diffs JSON to S3");
    expect(s.run).toContain("aws s3 sync");
    expect(s.run).toContain("regression.json");
    const mp4 = s.run.split("\n").findIndex((l) => l.includes("comparison.mp4"));
    const guard = s.run.split("\n").findIndex((l) => l.includes("-f ") && l.includes("comparison.mp4"));
    expect(guard).toBeGreaterThanOrEqual(0);
    expect(mp4).toBeGreaterThanOrEqual(guard);
  });

  test("no step interpolates the input into run: text, and the job condition ignores it", () => {
    for (const s of steps) expect(String(s.run || "")).not.toContain("inputs.comparison_video");
    expect(String(wf.jobs.generate.if || "")).not.toContain("comparison_video");
  });

  test("the PR comment links the video only when diffs.json says video: true", () => {
    const script = step("Post regression video comment").with.script;
    expect(script).toContain("diffs.video === true");
    expect(script).toContain("hasVideo ?");
  });
});

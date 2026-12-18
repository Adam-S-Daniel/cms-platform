// @lane: local — pure-fs lint on the release + platform-bump workflows
const fs = require("node:fs");
const path = require("node:path");
const { test, expect } = require("./base");
const { parseYaml, allStrings } = require("./workflow-yaml-utils");

// Locks the release→bump chaining contract:
//
//   Cut release → start site-bump-when-quiet.yml (fail-open) → it dispatches
//   each consumer's platform-bump once the pipe is quiet (fail-open) → bump PR
//   enables auto-merge (fail-open) → site CI decides.
//
// The fail-open shape is the load-bearing part: a missing token, a failed
// dispatch, or a repo without auto-merge must degrade to the PRE-chaining
// behavior (human merge / hand dispatch) via ::warning after promotion. A
// dispatch outage must not invalidate a published release or fail the bump job.
// Stable promotion separately requires both consumers' candidate results.

const RELEASE = path.join(__dirname, "..", ".github", "workflows", "release.yml");
const BUMP = path.join(__dirname, "..", ".github", "workflows", "platform-bump.yml");
const WAITER = path.join(__dirname, "..", "scripts", "bump-when-quiet.js");

function strings(file) {
  return allStrings(parseYaml(fs.readFileSync(file, "utf8"))).join("\n");
}

test.describe("release → bump chaining", () => {
  test("release.yml starts the quiet-pipe waiter, which dispatches both consumers' platform-bump", () => {
    expect(strings(RELEASE)).toMatch(/gh workflow run site-bump-when-quiet\.yml/);
    const { SITES } = require("../scripts/bump-when-quiet");
    expect(SITES.map((s) => s.repo).sort()).toEqual(["Adam-S-Daniel/adamdaniel.ai", "jodidaniel/jodidaniel.com"]);
    expect(fs.readFileSync(WAITER, "utf8")).toContain('"workflow", "run", "platform-bump.yml", "-R", site.repo');
  });

  test("the hand-off and the fan-out are fail-open (warnings, not failures)", () => {
    expect(strings(RELEASE), "a failed hand-off must warn").toMatch(/::warning::could not start site-bump-when-quiet\.yml/);
    const w = fs.readFileSync(WAITER, "utf8");
    expect(w, "missing-token path must warn and continue").toMatch(/::warning::no bump-dispatch token/);
    expect(w, "failed-dispatch path must warn and continue").toMatch(/::warning::platform-bump dispatch failed/);
  });

  test("failed-dispatch warnings name the exact hand re-dispatch command", () => {
    const w = fs.readFileSync(WAITER, "utf8");
    expect(w, "warnings must give the hand-dispatch command (no cron backstop)").toMatch(
      /by hand: gh workflow run platform-bump\.yml -R \$\{site\.repo\}/,
    );
    expect(strings(RELEASE), "the hand-off warning names the bump-now command").toMatch(
      /gh workflow run site-bump-when-quiet\.yml -R \$\{GH_REPO\} -f bump_now=true/,
    );
    expect(strings(RELEASE), "no weekly-cron promise may remain").not.toMatch(/weekly/i);
  });

  test("the template platform-bump caller has no schedule, only workflow_dispatch", () => {
    const caller = parseYaml(
      fs.readFileSync(
        path.join(__dirname, "..", "examples", "site", ".github", "workflows", "platform-bump.yml"),
        "utf8",
      ),
    );
    // js-yaml/yaml may surface `on:` as the string key "on" or boolean true.
    const on = caller.on ?? caller[true];
    expect(on, "caller must have an on: block").toBeTruthy();
    expect(Object.keys(on)).toContain("workflow_dispatch");
    expect(Object.keys(on), "weekly backstop removed: releases dispatch it").not.toContain("schedule");
  });

  test("platform-bump enables auto-merge on the bump PR, fail-open", () => {
    const s = strings(BUMP);
    expect(s, "bump PR must enable auto-merge").toMatch(/gh pr merge --auto --squash/);
    expect(s, "auto-merge enablement must degrade to a warning").toMatch(
      /::warning::could not enable auto-merge/,
    );
  });
});

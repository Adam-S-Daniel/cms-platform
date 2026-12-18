// @lane: local — pure unit test for the bump loop's publish-path filter
/*
 * Locks e2e/publish-path.js: a platform bump whose every changed platform file
 * is off the publish path skips the host loop; anything else runs it. Every
 * doubt must resolve to "on path" (run), since a wrong skip ships an untested
 * publish break.
 */
const { test, expect } = require("./base");
const { isOffPublishPath, touchesPublishPath, siteBumpIsPinOnly } = require("./publish-path");

test.describe("publish-path filter for batched bumps", () => {
  test("release bookkeeping and prose are off the path", () => {
    const releaseOnly = [
      "AGENTS.md",
      "plugin.json",
      ".claude-plugin/plugin.json",
      "docs/VERSION-HISTORY.md",
      "examples/site/.github/workflows/cms-publish-loop-host.yml",
      "scaffold/create-site.js",
    ];
    expect(touchesPublishPath(releaseOnly)).toBe(false);
  });

  test("platform-only CI, unit lints, skills and undeployed infra are off the path", () => {
    for (const p of [
      ".github/workflows/self-ci.yml",
      ".github/workflows/release.yml",
      ".github/workflows/site-bump-when-quiet.yml",
      "e2e/cms-recursion-churn.test.js",
      "skills/browser-testing/SKILL.md",
      "scripts/cross_post/cross_post.py",
      "infrastructure/bootstrap/template.yaml",
      "oauth-proxy/lambda.py",
      "theme/spec/neutral_logo_test.rb",
    ]) {
      expect(isOffPublishPath(p), p).toBe(true);
    }
  });

  test("theme, admin, reusable loop workflows, actions, specs and helpers are on the path", () => {
    for (const p of [
      "theme/admin/publish-button.js",
      "theme/_layouts/default.html",
      "theme/README.md",
      ".github/workflows/cms-publish-loop-host.yml",
      ".github/workflows/deploy-production.yml",
      ".github/actions/await-prod-deploy/action.yml",
      "e2e/cms-publish-loop.spec.js",
      "e2e/cms-host.js",
      "e2e/fixture-site/README.md",
      "scripts/render-decap-config.rb",
      "Gemfile",
    ]) {
      expect(isOffPublishPath(p), p).toBe(false);
    }
  });

  test("one on-path file among many off-path ones runs the loop", () => {
    expect(touchesPublishPath(["docs/OPERATIONS.md", "theme/admin/publish-button.js"])).toBe(true);
  });

  test("an empty, missing or malformed file list runs the loop", () => {
    expect(touchesPublishPath([])).toBe(true);
    expect(touchesPublishPath(undefined)).toBe(true);
    expect(touchesPublishPath(["docs/../theme/admin/x.js"])).toBe(true);
    expect(touchesPublishPath([""])).toBe(true);
  });

  // The platform diff can be all off-path while the bump still changes the
  // site: a caller seeded or reconciled from examples/site, or nudge contexts
  // rebuilt from repo-settings.yml. Only a pins-only site diff may skip.
  test("the site side of a bump may skip only when it changes nothing but pins", () => {
    const files = {
      before: {
        "platform.lock": "platform_ref: v0.1.239\n",
        "Gemfile.lock": "  revision: " + "a".repeat(40) + "\n  tag: v0.1.239\n",
        ".github/workflows/cms-publish-loop-host.yml": "uses: o/r/.github/workflows/x.yml@v0.1.239\nwith:\n  platform_ref: v0.1.239\n",
        ".github/workflows/cms-automerge-nudge.yml": "required_contexts: a,b\nuses: x@v0.1.239\n",
        ".github/scheduler.yml": "x: 1\n",
      },
      after: {
        "platform.lock": "platform_ref: v0.1.241\n",
        "Gemfile.lock": "  revision: " + "b".repeat(40) + "\n  tag: v0.1.241\n",
        ".github/workflows/cms-publish-loop-host.yml": "uses: o/r/.github/workflows/x.yml@v0.1.241\nwith:\n  platform_ref: v0.1.241\n",
        ".github/workflows/cms-automerge-nudge.yml": "required_contexts: a,b,c\nuses: x@v0.1.241\n",
        ".github/workflows/new-caller.yml": "uses: x@v0.1.241\n",
        ".github/scheduler.yml": "x: 2\n",
      },
    };
    const show = (rev, p) => (p in files[rev] ? files[rev][p] : null);
    const pins = ["platform.lock", "Gemfile.lock", ".github/workflows/cms-publish-loop-host.yml", ".github/scheduler.yml", "docs/x.md"];
    expect(siteBumpIsPinOnly(pins, show, "before", "after")).toBe(true);
    expect(siteBumpIsPinOnly([...pins, ".github/workflows/cms-automerge-nudge.yml"], show, "before", "after")).toBe(false);
    expect(siteBumpIsPinOnly([...pins, ".github/workflows/new-caller.yml"], show, "before", "after")).toBe(false);
    expect(siteBumpIsPinOnly([], show, "before", "after")).toBe(false);
  });
});

// @lane: local — pure unit test for the bump loop's publish-path filter
/*
 * Locks e2e/publish-path.js: a platform bump whose every changed platform file
 * is off the publish path skips the host loop; anything else runs it. Every
 * doubt must resolve to "on path" (run), since a wrong skip ships an untested
 * publish break.
 */
const { test, expect } = require("./base");
const { isOffPublishPath, touchesPublishPath } = require("./publish-path");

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
});

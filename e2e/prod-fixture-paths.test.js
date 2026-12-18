// @lane: local — which paths a prod test may change (#1367); pure, no browser, no network
const { test, expect } = require("./base");
const { isTestOnlyPath, assertTestOnlyPath } = require("./prod-fixture-paths");

const TEST_ONLY = [
  "_posts/2099-12-31-e2e-prod-mutate-1790000000001.md",
  "_posts/2024-01-02-e2e-unpublish-canary.md",
  "_e2e/canary-page.md",
  "_tags/e2e-lifecycle-1790000000001.md",
  "_media/e2e-publish-loop-1790000000001.md",
  "_media/0-e2e-publish-loop-1790000000001.md",
  "_data/e2e_publish_loop.yml",
  "assets/images/uploads/e2e-media-roundtrip-1790000000001.png",
];
const REAL = [
  "_data/contact.yml",
  "_data/settings.yml",
  "_posts/2026-01-02-why-e2e-tests-matter.md",
  "_posts/e2e-undated.md",
  "_media/1-fda-amicus.md",
  "_media/e2e-x/../1-fda-amicus.md",
  "_tags/testing.md",
  "_data/e2e_x/../contact.yml",
  "assets/images/uploads/share-card.png",
  "index.html",
  "",
  undefined,
];

test("test fixtures are test-only paths, and the site's own content is not (#1367)", () => {
  for (const p of TEST_ONLY) {
    expect(isTestOnlyPath(p), p).toBe(true);
    expect(assertTestOnlyPath(p)).toBe(p);
  }
  for (const p of REAL) {
    expect(isTestOnlyPath(p), `${p}`).toBe(false);
    expect(() => assertTestOnlyPath(p), `${p}`).toThrow(/not a test-only path/);
  }
});

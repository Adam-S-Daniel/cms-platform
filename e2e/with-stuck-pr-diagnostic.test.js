// @lane: local — which repo the stuck-PR diagnostic reads (#1068); no browser, no network
const { test, expect } = require("./base");
const { diagnosticRepo } = require("./with-stuck-pr-diagnostic");

test.describe("stuck-PR diagnostic repo", () => {
  test("reads the site under test from CMS_REPO, not a hardcoded consumer", () => {
    expect(diagnosticRepo({ CMS_REPO: "example/site" })).toBe("example/site");
  });

  test("an explicit GH_REPO wins, then CMS_REPO, then GITHUB_REPOSITORY", () => {
    expect(diagnosticRepo({ GH_REPO: "a/one", CMS_REPO: "b/two", GITHUB_REPOSITORY: "c/three" })).toBe("a/one");
    expect(diagnosticRepo({ GITHUB_REPOSITORY: "c/three" })).toBe("c/three");
  });

  test("with no repo at all it names none, so the diagnostic says it skipped", () => {
    expect(diagnosticRepo({})).toBe("");
  });
});

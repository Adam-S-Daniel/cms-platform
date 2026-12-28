// @lane: local — reads the consumer's own `_config.yml` and deploy callers,
// and builds the consumer twice in a temp directory; no network, no browser.
//
// A site's deploy trigger and its "do not publish" list are one list
// (e2e/deploy-paths.js has the rule and why). This holds the consumer to it:
//
//   1. each deploy caller's `paths` is exactly what `_config.yml` generates;
//   2. the skipped files really cannot change the site: the site is built with
//      every tracked file and again with only the files that deploy, and the
//      two outputs must be byte-identical. That is what catches a plugin or a
//      theme release that starts reading a file nobody deploys for, which no
//      list comparison can see.
//
// Absent from PLATFORM_META_SPECS on purpose: registering it would testIgnore
// it on every consumer lane, the only place it has a subject. The rule itself
// is tested on the platform by e2e/deploy-paths.test.js.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test, expect } = require("./base");
const { auditSite, pathsMatch } = require("./deploy-paths");
const { trackedFiles, canBuild, compareBuilds } = require("./deploy-paths-build");

const SITE_ROOT = process.env.SITE_ROOT;
const SKIP_REASON = "SITE_ROOT is unset (platform self-CI); e2e/deploy-paths.test.js covers the platform side.";

const FIX =
  "The list is generated from `_config.yml` `exclude:`. Do not edit it by hand; run, with the platform " +
  "checked out at platform.lock's ref in .cms-platform/ (and `npm ci` in its e2e/):\n" +
  "  node .cms-platform/e2e/deploy-paths.js --write --site .";

test.describe("consumer deploy trigger follows _config.yml `exclude:`", () => {
  test("each deploy caller's `paths` list is the generated one", () => {
    test.skip(!SITE_ROOT, SKIP_REASON);
    for (const c of auditSite(SITE_ROOT)) {
      expect(c.stale, `${c.name}: on.${c.event}.paths-ignore is a second, hand-kept list. ${FIX}`).toBeUndefined();
      expect(c.actual, `${c.name}: on.${c.event}.paths. ${FIX}`).toEqual(c.expected);
    }
  });

  test("a file that does not trigger a deploy cannot change the built site", async () => {
    test.skip(!SITE_ROOT, SKIP_REASON);
    // The same answer in every browser project, so one project pays for it.
    test.skip(test.info().project.name !== "chromium-light", "runs once, in chromium-light");
    test.skip(!canBuild(SITE_ROOT), "this site's gems are not installed here");
    test.setTimeout(180_000);
    const { expected } = auditSite(SITE_ROOT).find((c) => c.name === "deploy-production.yml");
    const files = trackedFiles(SITE_ROOT);
    const deploying = files.filter((f) => pathsMatch(f, expected));
    expect(deploying.length, "some files must deploy").toBeGreaterThan(0);
    expect(deploying.length, "some files must be skipped, or this compares a build with itself").toBeLessThan(files.length);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "deploy-paths-"));
    try {
      const { differing, count } = await compareBuilds(SITE_ROOT, files, deploying, tmp);
      expect(count, "the full build must have produced pages").toBeGreaterThan(0);
      expect(
        differing,
        "These built files change when files that trigger no deploy are missing, so a merge touching only " +
          "those would leave the live site stale. Find the source file the build reads and add it to " +
          "BUILD_INPUTS in cms-platform's e2e/deploy-paths.js, or stop reading it.",
      ).toEqual([]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

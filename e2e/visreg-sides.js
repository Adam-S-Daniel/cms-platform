// What the visual-regression screenshots compare: the "after" side (this PR)
// and the "before" side.
//
// Preferred: both builds visual-regression.yml made (build-head, build-base),
// HEAD and the merge base, each served on the runner. Both sides then load
// from localhost: no CloudFront round trip per page (the network wait in
// wait-for-render.js is bounded at 20 s, and prod was always the slow side),
// no capture-timing flukes between a fast and a slow side, and nothing that
// main merged after this branch started can show up as this PR's change.
// Both builds use one `time:`, so build-time metadata cannot differ either.
//
// Fallback, when the prefilter did not finish (no `ready` marker): the
// regular `_site` build against production, as before 2026-12-08.
//
// Loaded by playwright.regression.config.js (to start the servers) and by
// regression-video.spec.js (to pick the URLs); both read the same env, so
// they agree.

const fs = require("node:fs");
const path = require("node:path");

const AFTER_PORT = 4000;
const BEFORE_PORT = 4001;

function prodOrigin(env) {
  return (
    env.PROD_BASE_URL ||
    (env.APEX_DOMAIN ? `https://${env.APEX_DOMAIN}` : "https://adamdaniel.ai")
  );
}

function captureSides(env = process.env) {
  const siteRoot = env.SITE_ROOT || env.GITHUB_WORKSPACE || path.resolve(__dirname, "..");
  const dir = env.VISREG_PREFILTER_DIR;
  const ready =
    Boolean(dir) &&
    fs.existsSync(path.join(dir, "ready")) &&
    fs.existsSync(path.join(dir, "head-site")) &&
    fs.existsSync(path.join(dir, "base-site"));
  if (ready) {
    return {
      afterDir: path.join(dir, "head-site"),
      beforeDir: path.join(dir, "base-site"),
      beforeOrigin: `http://localhost:${BEFORE_PORT}`,
      beforeIsLocal: true,
    };
  }
  return {
    afterDir: path.join(siteRoot, "_site"),
    beforeDir: null,
    beforeOrigin: prodOrigin(env),
    beforeIsLocal: false,
  };
}

module.exports = { AFTER_PORT, BEFORE_PORT, captureSides, prodOrigin };

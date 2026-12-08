// Empties the regression run's output before any worker starts. The spec's
// workers share state through append-only line files (different.txt,
// not-checked.txt, prod-missing.txt); left over from an earlier local run,
// five stale "different" lines would mark every page not-checked and the run
// would look clean. CI starts from a fresh checkout, but a local rerun does not.
const fs = require("node:fs");
const path = require("node:path");

module.exports = async function globalSetup() {
  const out = path.join(__dirname, "..", "screenshots", "regression");
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(path.join(out, "pr"), { recursive: true });
  fs.mkdirSync(path.join(out, "prod"), { recursive: true });
};

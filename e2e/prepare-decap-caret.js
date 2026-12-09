// Preparation only: the browser regression never fetches a bundle or falls back
// to the network. Use the exact index-local.html pin, read from the copy
// vendored in theme/admin (#1197), and verify its SRI first.
const fs = require("node:fs");
const path = require("node:path");
const { ADMIN, BUNDLE_CACHE, readShell, verifyBundle } = require("./decap-caret-diagnostic");

async function prepare() {
  const { pin } = await readShell();
  const bundle = verifyBundle(fs.readFileSync(path.join(ADMIN, pin.src)), pin.integrity);
  fs.mkdirSync(path.dirname(BUNDLE_CACHE), { recursive: true });
  fs.writeFileSync(BUNDLE_CACHE, bundle);
  console.log("Prepared the pinned, SRI-verified Decap diagnostic bundle");
}

if (require.main === module) {
  prepare().catch((err) => {
    console.error(`Decap diagnostic preparation failed: ${err.message}`);
    process.exitCode = 1;
  });
}

module.exports = { prepare };

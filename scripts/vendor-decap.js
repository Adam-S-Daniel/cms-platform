#!/usr/bin/env node
// Copy the pinned Decap bundle into theme/admin/vendor/decap-cms-<version>/dist/
// so the admin serves it from its own origin and its Content-Security-Policy
// names no CDN (cms-platform#1197, Medium 3).
//
// Source: e2e/node_modules/decap-cms (installed by `cd e2e && npm ci`, which
// checks the tarball against e2e/package-lock.json). The version is
// e2e/package.json's exact `decap-cms` pin. Before writing anything this checks
// the bundle's sha384 against the integrity="..." the admin shells carry, so a
// vendored file can never differ from the reviewed pin.
//
// Copies the main bundle, its lazily loaded chunks (<n>.decap-cms.js), the
// WebAssembly files and the license notice; leaves out source maps and the
// second build (cms.js, <n>.cms.js), which nothing loads. Removes any other
// vendored decap-cms-* directory.
//
// Usage: node scripts/vendor-decap.js   (from the repo root or anywhere)
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const ADMIN = path.join(ROOT, "theme", "admin");
const VENDOR = path.join(ADMIN, "vendor");
const DIST = path.join(ROOT, "e2e", "node_modules", "decap-cms", "dist");

// The files of a decap-cms dist/ that the admin serves.
function isServedDistFile(name) {
  return (
    name === "decap-cms.js" ||
    name === "decap-cms.js.LICENSE.txt" ||
    /^\d+\.decap-cms\.js$/.test(name) ||
    /^[0-9a-f]+\.wasm$/.test(name)
  );
}

function sri(buf) {
  return "sha384-" + crypto.createHash("sha384").update(buf).digest("base64");
}

function main() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "e2e", "package.json"), "utf8"));
  const version = (pkg.dependencies || {})["decap-cms"] || (pkg.devDependencies || {})["decap-cms"];
  if (!/^\d+\.\d+\.\d+$/.test(version || "")) {
    throw new Error(`e2e/package.json must pin decap-cms to an exact X.Y.Z (found ${version})`);
  }
  const installed = JSON.parse(
    fs.readFileSync(path.join(DIST, "..", "package.json"), "utf8"),
  ).version;
  if (installed !== version) {
    throw new Error(`e2e/node_modules has decap-cms ${installed}, not ${version}: run npm ci in e2e/`);
  }

  const shell = fs.readFileSync(path.join(ADMIN, "index.html"), "utf8");
  const want = /<script\b[^>]*\bsrc="[^"]*decap-cms-[^"]*"[^>]*\bintegrity="([^"]+)"/.exec(shell);
  if (!want) throw new Error("theme/admin/index.html has no decap-cms script tag with integrity");
  const got = sri(fs.readFileSync(path.join(DIST, "decap-cms.js")));
  if (got !== want[1]) {
    throw new Error(`decap-cms.js is ${got}; the shells pin ${want[1]}. Update the pin first.`);
  }

  if (fs.existsSync(VENDOR)) {
    for (const d of fs.readdirSync(VENDOR)) {
      if (d.startsWith("decap-cms-")) fs.rmSync(path.join(VENDOR, d), { recursive: true, force: true });
    }
  }
  const out = path.join(VENDOR, `decap-cms-${version}`, "dist");
  fs.mkdirSync(out, { recursive: true });
  let n = 0;
  for (const name of fs.readdirSync(DIST).sort()) {
    if (!isServedDistFile(name)) continue;
    fs.copyFileSync(path.join(DIST, name), path.join(out, name));
    n += 1;
  }
  console.log(`vendor-decap: copied ${n} files to ${path.relative(ROOT, out)}`);
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error(`vendor-decap: ${err.message}`);
    process.exit(1);
  }
}

module.exports = { isServedDistFile, sri };

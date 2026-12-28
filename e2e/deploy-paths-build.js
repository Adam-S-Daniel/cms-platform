// Build a site twice, from two sets of its tracked files, and list what
// differs. The proof behind e2e/consumer-deploy-paths.test.js.
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { execFile, execFileSync } = require("node:child_process");
const { promisify } = require("node:util");

function trackedFiles(root) {
  return execFileSync("git", ["-C", root, "ls-files", "-z"], { encoding: "utf8", maxBuffer: 1 << 26 })
    .split("\0")
    .filter((f) => f && fs.existsSync(path.join(root, f)));
}

// The site's own bundle, whatever directory the build runs in.
function bundleEnv(root) {
  return { ...process.env, JEKYLL_ENV: "production", BUNDLE_GEMFILE: path.join(root, "Gemfile"), BUNDLE_APP_CONFIG: path.join(root, ".bundle") };
}

function canBuild(root) {
  try {
    execFileSync("bundle", ["check", "--dry-run"], { cwd: root, env: bundleEnv(root), stdio: "pipe" });
    return true;
  } catch {
    // The failure IS the answer: no bundler, or the gems are not installed.
    return false;
  }
}

function copyFiles(root, files, dest) {
  for (const f of files) {
    const to = path.join(dest, f);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    // Times kept: the sitemap and feeds print them.
    fs.cpSync(path.join(root, f), to, { preserveTimestamps: true, verbatimSymlinks: true });
  }
}

function listFiles(dir) {
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)))
    .sort();
}

// Build both sets under `tmp`, at one fixed clock, and return the output paths
// that are missing from one side or differ.
async function compareBuilds(root, allFiles, someFiles, tmp) {
  const run = promisify(execFile);
  const clock = path.join(tmp, "clock.yml");
  fs.writeFileSync(clock, "time: 2026-01-01 00:00:00 +0000\n");
  const build = async (name, files) => {
    const src = path.join(tmp, name);
    const out = path.join(tmp, `${name}-site`);
    copyFiles(root, files, src);
    const args = ["exec", "jekyll", "build", "--quiet", "--config", `${path.join(src, "_config.yml")},${clock}`, "-s", src, "-d", out];
    await run("bundle", args, { cwd: src, env: bundleEnv(root), maxBuffer: 1 << 26 });
    return out;
  };
  const [a, b] = await Promise.all([build("all", allFiles), build("deploying", someFiles)]);
  const names = [...new Set([...listFiles(a), ...listFiles(b)])].sort();
  const read = (dir, f) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f)) : null);
  const differing = names.filter((f) => {
    const [x, y] = [read(a, f), read(b, f)];
    return !x || !y || !x.equals(y);
  });
  return { differing, count: names.length };
}

module.exports = { trackedFiles, canBuild, compareBuilds };

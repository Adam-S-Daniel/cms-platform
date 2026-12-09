// Drops the pages a pull request cannot have changed from the screenshot run.
//
// Why: detect-changed-pages.js marks EVERY page changed when `_config.yml`, a
// layout, an include or the CSS changes, and lists every other page as
// "unchanged" — and regression-video.spec.js screenshots all three lists, PR
// side and production side. On jodidaniel.com (515 pages) that is about 25
// minutes, even for a pull request that changed only a PDF-capture key in
// `_config.yml` and rendered not one byte differently (jodidaniel.com PR 716,
// 2026-12-08). Screenshots exist to show what the PR changed; a page whose
// built HTML is byte-identical at the merge base cannot have been changed by
// it.
//
// How: visual-regression.yml builds the site twice (build-head, build-base) with one
// `time:` taken once (Jekyll's build time otherwise leaks into
// article:published_time and feed dates), once at HEAD and once at the merge
// base with the base's own Gemfile.lock, so a theme-gem bump is compared
// against the old gem. This module compares the two output trees:
//
//   - Any differing file that is not a page of its own (an index.html, or
//     404.html, which is never screenshotted), not under admin/ and not
//     .xml/.txt (feeds, sitemap, robots) is SHARED output (CSS, JS, a font,
//     an image, a JSON file a page script reads, an app.html a page embeds
//     in an iframe) that can change pages whose HTML did not. Then nothing
//     is dropped.
//   - Otherwise a changed/unchanged page whose index.html exists in the HEAD
//     build and is byte-identical in both builds moves to `buildIdentical`,
//     which the spec and compute-visual-diffs.js do not read.
//   - The admin pages (/admin/, /admin/reviews/) and `new` pages are never
//     dropped: the admin shells load gem JS from admin/, which this rule does
//     not attribute, and two pages are cheap.
//
// Any failure leaves page-changes.json untouched (written atomically), so the
// run falls back to capturing everything, as before this module existed.
//
// The two builds are also what the screenshots compare (see visreg-sides.js):
// the prefilter script writes `ready` beside them only after this module
// succeeds.

const fs = require("fs");
const path = require("path");
const { ALWAYS_INCLUDED_ADMIN_PAGES } = require("./detect-changed-pages");

const NOT_SHARED_EXTENSIONS = new Set([".xml", ".txt"]);

function listFiles(rootDir) {
  const out = [];
  const walk = (rel) => {
    for (const entry of fs.readdirSync(path.join(rootDir, rel), { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(childRel);
      else out.push(childRel);
    }
  };
  walk("");
  return out;
}

function sameBytes(a, b) {
  const sa = fs.statSync(a);
  const sb = fs.statSync(b);
  if (sa.size !== sb.size) return false;
  return fs.readFileSync(a).equals(fs.readFileSync(b));
}

// Every relative path that is present in only one tree, or whose bytes differ.
function diffTrees(headDir, baseDir) {
  const headFiles = listFiles(headDir);
  const baseFiles = new Set(listFiles(baseDir));
  const differing = new Set();
  for (const rel of headFiles) {
    if (!baseFiles.has(rel)) differing.add(rel);
    else if (!sameBytes(path.join(headDir, rel), path.join(baseDir, rel))) differing.add(rel);
    baseFiles.delete(rel);
  }
  for (const rel of baseFiles) differing.add(rel);
  return { differing, headFiles: new Set(headFiles) };
}

function pageIndexPath(pagePath) {
  const trimmed = pagePath.replace(/^\/+/, "");
  return trimmed === "" ? "index.html" : `${trimmed.replace(/\/?$/, "/")}index.html`;
}

function isSharedOutput(rel) {
  if (rel.startsWith("admin/")) return false;
  // A page of its own: a change to it shows only on that page. Any other
  // .html may be embedded or fetched by a page, so it counts as shared.
  if (rel === "index.html" || rel.endsWith("/index.html") || rel === "404.html") return false;
  return !NOT_SHARED_EXTENSIONS.has(path.extname(rel).toLowerCase());
}

// Pure: given detect-changed-pages.js's result and the two trees' diff, return
// the narrowed result plus what decided it. Every result also carries
// `htmlChanged`: the listed pages whose index.html differs, which
// visreg-capture-order.js uses to order the capture.
function partitionByBuild({ changes, differing, headFiles }) {
  const listed = [...(changes.changed || []), ...(changes.unchanged || [])];
  const htmlChanged = listed.filter((page) => differing.has(pageIndexPath(page)));
  const shared = [...differing].filter(isSharedOutput).sort();
  if (shared.length > 0) {
    return { changes: { ...changes, htmlChanged }, buildIdentical: [], sharedChanges: shared };
  }
  const buildIdentical = [];
  const keep = (page) => {
    if (ALWAYS_INCLUDED_ADMIN_PAGES.includes(page)) return true;
    const rel = pageIndexPath(page);
    if (!headFiles.has(rel) || differing.has(rel)) return true;
    buildIdentical.push(page);
    return false;
  };
  const narrowed = {
    ...changes,
    changed: (changes.changed || []).filter(keep),
    new: changes.new || [],
    unchanged: (changes.unchanged || []).filter(keep),
    buildIdentical,
    htmlChanged,
  };
  return { changes: narrowed, buildIdentical, sharedChanges: [] };
}

function run(changesPath, headDir, baseDir) {
  const changes = JSON.parse(fs.readFileSync(changesPath, "utf8"));
  const { differing, headFiles } = diffTrees(headDir, baseDir);
  const result = partitionByBuild({ changes, differing, headFiles });
  const tmp = `${changesPath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(result.changes, null, 2) + "\n");
  fs.renameSync(tmp, changesPath);
  if (result.sharedChanges.length > 0) {
    const sample = result.sharedChanges.slice(0, 5).join(", ");
    console.error(
      `[visreg-prefilter] shared output changed (${result.sharedChanges.length} file(s): ${sample}) — capturing every page`,
    );
    return result;
  }
  const kept =
    result.changes.changed.length + result.changes.new.length + result.changes.unchanged.length;
  console.error(
    `[visreg-prefilter] ${result.buildIdentical.length} page(s) build byte-identical to the merge base and are not screenshotted; ${kept} page(s) remain`,
  );
  return result;
}

module.exports = { diffTrees, isSharedOutput, pageIndexPath, partitionByBuild, run };

if (require.main === module) {
  const [, , changesPath, headDir, baseDir] = process.argv;
  if (!changesPath || !headDir || !baseDir) {
    console.error("usage: build-identical-pages.js <page-changes.json> <head-site> <base-site>");
    process.exit(2);
  }
  run(changesPath, headDir, baseDir);
}

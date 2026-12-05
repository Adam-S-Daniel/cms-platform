// Builds the page list the regression comparison video renders.
//
// generate-video.sh used to render a 3-second segment for EVERY page, so a
// platform bump on a 514-page site with zero visual differences spent 13-16
// minutes encoding "VISUALLY IDENTICAL" side-by-sides nobody watches. A
// reviewer only needs the pages whose screenshots actually differ (or are
// new). compute-visual-diffs.js has already classified every page by then, so
// this module drops the identical ones.
//
// Fail open: with no diffs file, or one that is unreadable/invalid, every
// page is kept (the old full video) and a warning says so.
const fs = require("node:fs");

/**
 * @param {{changed?: string[], new?: string[], unchanged?: string[]}} changes
 * @param {{pages?: Array<{path: string, status: string}>} | null | undefined} diffs
 *   parsed diffs.json, or null/undefined/non-conforming to keep every page
 * @returns {{rows: string[][], total: number, skippedIdentical: number}}
 */
function buildVideoPageList(changes, diffs) {
  const c = changes || {};
  const filtering = Boolean(diffs) && Array.isArray(diffs.pages);
  const visualByPath = new Map();
  if (filtering) {
    for (const p of diffs.pages) {
      if (p && typeof p.path === "string") visualByPath.set(p.path, p.status);
    }
  }
  const order = [
    ...(c.changed || []).map((p) => [p, "CHANGED"]),
    ...(c.new || []).map((p) => [p, "NEW"]),
    ...(c.unchanged || []).map((p) => [p, "UNCHANGED"]),
  ];
  const rows = [];
  let skippedIdentical = 0;
  for (const [p, kind] of order) {
    const visual = String(visualByPath.get(p) || (kind === "NEW" ? "new" : "identical")).toUpperCase();
    if (filtering && visual !== "DIFFERENT" && visual !== "NEW") {
      skippedIdentical += 1;
      continue;
    }
    rows.push([p, kind, visual]);
  }
  return { rows, total: order.length, skippedIdentical };
}

function main(argv) {
  const [changesFile, diffsFile] = argv;
  if (!changesFile) {
    process.stderr.write("usage: node video-page-list.js <changes.json> [diffs.json]\n");
    return 2;
  }
  const changes = JSON.parse(fs.readFileSync(changesFile, "utf-8"));
  let diffs = null;
  if (!diffsFile) {
    process.stderr.write("::warning::No diffs file given; rendering every page in the video.\n");
  } else {
    try {
      diffs = JSON.parse(fs.readFileSync(diffsFile, "utf-8"));
      if (!diffs || !Array.isArray(diffs.pages)) {
        process.stderr.write(
          "::warning::Diffs file has no pages array; rendering every page in the video.\n",
        );
        diffs = null;
      }
    } catch (err) {
      process.stderr.write(
        `::warning::Could not read diffs file (${err.code || err.name}); rendering every page in the video.\n`,
      );
      diffs = null;
    }
  }
  const { rows, total, skippedIdentical } = buildVideoPageList(changes, diffs);
  for (const r of rows) process.stdout.write(`${r.join("\t")}\n`);
  process.stderr.write(
    `video-page-list: total=${total} rendered=${rows.length} skippedIdentical=${skippedIdentical}\n`,
  );
  return 0;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));

module.exports = { buildVideoPageList };

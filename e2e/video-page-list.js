// Builds the page list the regression comparison video renders.
//
// generate-video.sh used to render a 3-second segment for EVERY page, so a
// platform bump on a 514-page site with zero visual differences spent 13-16
// minutes encoding "VISUALLY IDENTICAL" side-by-sides nobody watches. A
// reviewer only needs the pages whose screenshots actually differ.
// compute-visual-diffs.js has already classified every page by then, so this
// module drops the identical ones and the new ones (a page production
// answered 404/410 for has no production side to compare, and by owner decision 2026-12-05 it is not a
// regression, so it is neither review-gated nor in the video).
//
// Fail open: with no diffs file, or one that is unreadable/invalid, every
// page is kept (the old full video) and a warning says so.
const fs = require("node:fs");

/**
 * @param {{changed?: string[], new?: string[], unchanged?: string[]}} changes
 * @param {{pages?: Array<{path: string, status: string}>} | null | undefined} diffs
 *   parsed diffs.json, or null/undefined/non-conforming to keep every page
 * @returns {{rows: string[][], total: number, skippedIdentical: number, skippedOther: number, skippedNew: number}}
 *   skippedNew counts dropped new pages (nothing on production to compare);
 *   skippedOther counts the other dropped pages that were not compared at all
 *   (`no-baseline`: no production screenshot, or an unknown status)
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
  let skippedOther = 0;
  let skippedNew = 0;
  for (const [p, kind] of order) {
    // A mapper-new page is only "new" when production answered 404/410, which
    // compute-visual-diffs.js records in diffs.json; absent from a
    // real diffs file, nothing was compared, so it is dropped as no-baseline,
    // not as "new". With no diffs file nothing is dropped, so the label is moot.
    const fallback = kind === "NEW" && filtering ? "no-baseline" : "identical";
    const visual = String(visualByPath.get(p) || fallback).toUpperCase();
    if (filtering && visual !== "DIFFERENT") {
      if (visual === "IDENTICAL") skippedIdentical += 1;
      else if (visual === "NEW") skippedNew += 1;
      else skippedOther += 1;
      continue;
    }
    rows.push([p, kind, visual]);
  }
  return { rows, total: order.length, skippedIdentical, skippedOther, skippedNew };
}

/**
 * Text for the placeholder card generate-video.sh renders when it produced
 * no segments. `kept` pages that made no segment had a screenshot missing
 * (the capture step is continue-on-error), so they still need review: the
 * card must never claim "no differences" for them.
 * Pages dropped without a comparison (`no-baseline`, new) must not read as
 * "compared" either.
 * @param {number} kept rows the page list kept (DIFFERENT)
 * @param {number} skippedIdentical rows dropped as identical
 * @param {number} skippedOther rows dropped without a comparison
 * @param {number} total pages in the changeset
 * @param {number} [skippedNew] rows dropped as new (no production side)
 */
function placeholderText(kept, skippedIdentical, skippedOther, total, skippedNew = 0) {
  if (kept > 0) return `Differing pages have no screenshots (${kept}) - see the PR comment`;
  if (skippedOther > 0) return `Pages with no production screenshot (${skippedOther})`;
  if (skippedIdentical > 0) {
    return `No visual differences (${total - skippedNew} pages compared)`;
  }
  if (skippedNew > 0) return `New pages only (${skippedNew}) - nothing to compare`;
  return "No pages to compare";
}

function main(argv) {
  if (argv[0] === "--placeholder") {
    const [kept, identical, other, total, added] = argv
      .slice(1, 6)
      .map((v) => Number.parseInt(v, 10) || 0);
    process.stdout.write(`${placeholderText(kept, identical, other, total, added)}\n`);
    return 0;
  }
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
  const { rows, total, skippedIdentical, skippedOther, skippedNew } = buildVideoPageList(
    changes,
    diffs,
  );
  for (const r of rows) process.stdout.write(`${r.join("\t")}\n`);
  process.stderr.write(
    `video-page-list: total=${total} rendered=${rows.length} skippedIdentical=${skippedIdentical} skippedOther=${skippedOther} skippedNew=${skippedNew}\n`,
  );
  return 0;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));

module.exports = { buildVideoPageList, placeholderText };

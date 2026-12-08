// @lane: local — pure-fs unit tests for the visual-diff PNG comparison helper
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test, expect } = require("./base");
const { PNG } = require("pngjs");

const {
  pixelDiffRatio,
  classifyDiff,
  computeAll,
  safeFileName,
} = require("./compute-visual-diffs");
// The reviews dashboard's before/after viewer, which reads this script's output.
const { shotName, viewablePages, splitForReview, pageHref, MAX_COMPARISONS } = require("../theme/admin/reviews/compare.js");

// Pure unit tests for the visual-diff classification. Runs in any
// project (no browser needed) — Playwright launches it just because
// the file matches testDir, but the work is plain Node + pngjs.

function makePNG(width, height, fill /* [r,g,b,a] */) {
  const png = new PNG({ width, height });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i + 0] = fill[0];
    png.data[i + 1] = fill[1];
    png.data[i + 2] = fill[2];
    png.data[i + 3] = fill[3];
  }
  return png;
}

function writePNG(png, dir, name) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, PNG.sync.write(png));
  return file;
}

test.describe("compute-visual-diffs", () => {
  test("pixelDiffRatio: identical images report 0", () => {
    const a = makePNG(20, 20, [255, 255, 255, 255]);
    const b = makePNG(20, 20, [255, 255, 255, 255]);
    expect(pixelDiffRatio(a, b)).toBe(0);
  });

  test("pixelDiffRatio: 50% of pixels differ → ratio ≈ 0.5", () => {
    const w = 10,
      h = 10;
    const a = makePNG(w, h, [0, 0, 0, 255]);
    const b = makePNG(w, h, [0, 0, 0, 255]);
    // Flip half the pixels in `b` to white.
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w / 2; x++) {
        const i = (y * w + x) * 4;
        b.data[i + 0] = 255;
        b.data[i + 1] = 255;
        b.data[i + 2] = 255;
      }
    }
    expect(pixelDiffRatio(a, b)).toBeCloseTo(0.5, 2);
  });

  test("pixelDiffRatio: tiny channel-level deltas are absorbed by tolerance", () => {
    // Anti-aliasing noise: every pixel off by 5 on every channel — no
    // human would call this 'different', and the threshold should treat
    // it as 0.
    const a = makePNG(20, 20, [100, 100, 100, 255]);
    const b = makePNG(20, 20, [105, 102, 103, 255]);
    expect(pixelDiffRatio(a, b)).toBe(0);
  });

  test("classifyDiff: 0% → identical; 0.4% → identical; 1% → different", () => {
    expect(classifyDiff(0)).toBe("identical");
    expect(classifyDiff(0.004)).toBe("identical");
    expect(classifyDiff(0.01)).toBe("different");
    expect(classifyDiff(0.5)).toBe("different");
  });

  test("classifyDiff: NaN (missing image / mismatched size) → different", () => {
    expect(classifyDiff(Number.NaN)).toBe("different");
  });

  test("computeAll: writes a per-page summary JSON", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "regdiff-"));
    const prDir = path.join(tmp, "pr");
    const prodDir = path.join(tmp, "prod");

    const changes = {
      changed: ["/blog/post-a/", "/blog/post-b/"],
      new: ["/blog/post-c/"],
      unchanged: [],
    };

    // Same → identical
    writePNG(makePNG(8, 8, [0, 0, 0, 255]), prDir, `${safeFileName("/blog/post-a/")}.png`);
    writePNG(makePNG(8, 8, [0, 0, 0, 255]), prodDir, `${safeFileName("/blog/post-a/")}.png`);

    // Different → different
    writePNG(makePNG(8, 8, [0, 0, 0, 255]), prDir, `${safeFileName("/blog/post-b/")}.png`);
    writePNG(makePNG(8, 8, [255, 255, 255, 255]), prodDir, `${safeFileName("/blog/post-b/")}.png`);

    // Mapper-new page with no prod image and no prod-missing record: a missing
    // PNG is a possible transient capture gap, not proof of absence → "no-baseline"
    writePNG(makePNG(8, 8, [0, 0, 0, 255]), prDir, `${safeFileName("/blog/post-c/")}.png`);

    const out = path.join(tmp, "diffs.json");
    const summary = computeAll({
      changesPath: writeJSON(tmp, "changes.json", changes),
      prDir,
      prodDir,
      outPath: out,
    });

    expect(summary.pages.find((p) => p.path === "/blog/post-a/").status).toBe("identical");
    expect(summary.pages.find((p) => p.path === "/blog/post-b/").status).toBe("different");
    expect(summary.pages.find((p) => p.path === "/blog/post-c/").status).toBe("no-baseline");

    expect(summary.totals.identical).toBe(1);
    expect(summary.totals.different).toBe(1);
    expect(summary.totals.new).toBe(0);
    expect(summary.totals.visuallyDifferent).toBe(1); // different only; no-baseline does not count
    expect(summary.totals.potentiallyAffected).toBe(2); // changes.changed.length

    // Persisted to disk in the same shape
    const onDisk = JSON.parse(fs.readFileSync(out, "utf8"));
    expect(onDisk).toEqual(summary);
  });

  test("computeAll: missing PROD baseline → no-baseline, NOT counted as a regression", async () => {
    // A changed page whose PRODUCTION screenshot is absent (new to prod, or
    // a transient prod-capture gap — the class that left #1858 stuck). We
    // can't diff it, so it must auto-pass, never forcing the manual gate.
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "regdiff-nb-"));
    const prDir = path.join(tmp, "pr");
    const prodDir = path.join(tmp, "prod");

    const changes = { changed: ["/blog/post-a/", "/blog/post-b/"], new: [], unchanged: [] };

    // post-a: identical on both sides.
    writePNG(makePNG(8, 8, [0, 0, 0, 255]), prDir, `${safeFileName("/blog/post-a/")}.png`);
    writePNG(makePNG(8, 8, [0, 0, 0, 255]), prodDir, `${safeFileName("/blog/post-a/")}.png`);
    // post-b: PR rendered it, but the PROD baseline is MISSING.
    writePNG(makePNG(8, 8, [0, 0, 0, 255]), prDir, `${safeFileName("/blog/post-b/")}.png`);

    const summary = computeAll({
      changesPath: writeJSON(tmp, "changes.json", changes),
      prDir,
      prodDir,
      outPath: path.join(tmp, "diffs.json"),
    });

    expect(summary.pages.find((p) => p.path === "/blog/post-b/").status).toBe("no-baseline");
    expect(summary.totals.identical).toBe(1);
    expect(summary.totals.different).toBe(0);
    expect(summary.totals.visuallyDifferent).toBe(0); // auto-pass: no manual gate
  });

  test("computeAll: visible-text change escalates a pixel-identical page to different", async () => {
    // The sub-threshold nav-link case: pixels within tolerance, but the
    // page's visible text changed — human-meaningful, must hit the gate.
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "regdiff-txt-"));
    const prDir = path.join(tmp, "pr");
    const prodDir = path.join(tmp, "prod");

    const changes = { changed: ["/", "/pages/about/"], new: [], unchanged: [] };

    for (const p of changes.changed) {
      writePNG(makePNG(8, 8, [0, 0, 0, 255]), prDir, `${safeFileName(p)}.png`);
      writePNG(makePNG(8, 8, [0, 0, 0, 255]), prodDir, `${safeFileName(p)}.png`);
    }
    // "/": text changed (a nav link appeared). Whitespace differences
    // alone must NOT count — about page differs only in whitespace.
    fs.writeFileSync(path.join(prodDir, `${safeFileName("/")}.txt`), "Home Blog About");
    fs.writeFileSync(path.join(prDir, `${safeFileName("/")}.txt`), "Home Blog Tools About");
    fs.writeFileSync(path.join(prodDir, `${safeFileName("/pages/about/")}.txt`), "About  me\n");
    fs.writeFileSync(path.join(prDir, `${safeFileName("/pages/about/")}.txt`), "About me");

    const summary = computeAll({
      changesPath: writeJSON(tmp, "changes.json", changes),
      prDir,
      prodDir,
      outPath: path.join(tmp, "diffs.json"),
    });

    const home = summary.pages.find((p) => p.path === "/");
    expect(home.status).toBe("different");
    expect(home.textChanged).toBe(true);
    expect(home.textDiff.pr).toContain("Tools");
    const about = summary.pages.find((p) => p.path === "/pages/about/");
    expect(about.status).toBe("identical");
    expect(about.textChanged).toBeUndefined();
    expect(summary.totals.textChanged).toBe(1);
    expect(summary.totals.visuallyDifferent).toBe(1); // escalation feeds the gate
  });

  test("computeAll: missing text dump on either side skips the text check", async () => {
    // Placeholder prod sides and capture gaps write no .txt — tolerated,
    // same rationale as no-baseline.
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "regdiff-notxt-"));
    const prDir = path.join(tmp, "pr");
    const prodDir = path.join(tmp, "prod");

    const changes = { changed: ["/"], new: [], unchanged: [] };
    writePNG(makePNG(8, 8, [0, 0, 0, 255]), prDir, `${safeFileName("/")}.png`);
    writePNG(makePNG(8, 8, [0, 0, 0, 255]), prodDir, `${safeFileName("/")}.png`);
    fs.writeFileSync(path.join(prDir, `${safeFileName("/")}.txt`), "Home Blog Tools");

    const summary = computeAll({
      changesPath: writeJSON(tmp, "changes.json", changes),
      prDir,
      prodDir,
      outPath: path.join(tmp, "diffs.json"),
    });

    expect(summary.pages.find((p) => p.path === "/").status).toBe("identical");
    expect(summary.totals.textChanged).toBe(0);
    expect(summary.totals.visuallyDifferent).toBe(0);
  });

  test("computeAll: prod-missing.json (HTTP 404 at capture) scores the page as new but not as a regression", async () => {
    // Capture-time new-page detection: prod CONFIRMED the page absent, so
    // it is recorded as new even though the changed-file mapper never
    // classified it (unlike a missing prod PNG, a transient capture gap,
    // which stays no-baseline). New pages are not regressions (owner
    // decision 2026-12-05): they never reach visuallyDifferent.
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "regdiff-pm-"));
    const prDir = path.join(tmp, "pr");
    const prodDir = path.join(tmp, "prod");

    const changes = { changed: ["/tools/widget/"], new: [], unchanged: [] };
    writePNG(makePNG(8, 8, [0, 0, 0, 255]), prDir, `${safeFileName("/tools/widget/")}.png`);
    writePNG(makePNG(8, 8, [10, 10, 10, 255]), prodDir, `${safeFileName("/tools/widget/")}.png`);
    fs.writeFileSync(path.join(tmp, "prod-missing.json"), JSON.stringify(["/tools/widget/"]));

    const summary = computeAll({
      changesPath: writeJSON(tmp, "changes.json", changes),
      prDir,
      prodDir,
      outPath: path.join(tmp, "diffs.json"),
    });

    expect(summary.pages.find((p) => p.path === "/tools/widget/").status).toBe("new");
    expect(summary.totals.new).toBe(1);
    expect(summary.totals.visuallyDifferent).toBe(0);
  });

  test("computeAll: the parallel spec's line files mark new and not-checked pages", async () => {
    // regression-video.spec.js runs pages in parallel workers, which append
    // one path per line. A not-checked page (skipped by the early stop) has no
    // pictures; it must not score as different or no-baseline, and it is
    // outside every count but its own.
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "regdiff-lines-"));
    const prDir = path.join(tmp, "pr");
    const prodDir = path.join(tmp, "prod");
    const changes = { changed: ["/a/", "/b/", "/c/"], new: [], unchanged: [] };
    writePNG(makePNG(8, 8, [0, 0, 0, 255]), prDir, `${safeFileName("/a/")}.png`);
    writePNG(makePNG(8, 8, [255, 255, 255, 255]), prodDir, `${safeFileName("/a/")}.png`);
    writePNG(makePNG(8, 8, [0, 0, 0, 255]), prDir, `${safeFileName("/b/")}.png`);
    writePNG(makePNG(8, 8, [0, 0, 0, 255]), prodDir, `${safeFileName("/b/")}.png`);
    fs.writeFileSync(path.join(tmp, "prod-missing.txt"), "/b/\n");
    fs.writeFileSync(path.join(tmp, "not-checked.txt"), "/c/\n");

    const summary = computeAll({
      changesPath: writeJSON(tmp, "changes.json", changes),
      prDir,
      prodDir,
      outPath: path.join(tmp, "diffs.json"),
    });

    const status = (p) => summary.pages.find((x) => x.path === p).status;
    expect(status("/a/")).toBe("different");
    expect(status("/b/")).toBe("new");
    expect(status("/c/")).toBe("not-checked");
    expect(summary.totals.visuallyDifferent).toBe(1);
    expect(summary.totals.notChecked).toBe(1);
    expect(summary.totals.identical).toBe(0);
  });

  test("computeAll: only prod-missing pages are new; mapper-new pages with a prod screenshot are compared", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "regdiff-newzero-"));
    const prDir = path.join(tmp, "pr");
    const prodDir = path.join(tmp, "prod");
    const changes = { changed: ["/tools/widget/"], new: ["/blog/fresh/"], unchanged: [] };
    for (const p of ["/tools/widget/", "/blog/fresh/"]) {
      writePNG(makePNG(8, 8, [0, 0, 0, 255]), prDir, `${safeFileName(p)}.png`);
      writePNG(makePNG(8, 8, [255, 255, 255, 255]), prodDir, `${safeFileName(p)}.png`);
    }
    fs.writeFileSync(path.join(tmp, "prod-missing.json"), JSON.stringify(["/tools/widget/"]));

    const summary = computeAll({
      changesPath: writeJSON(tmp, "changes.json", changes),
      prDir,
      prodDir,
      outPath: path.join(tmp, "diffs.json"),
    });

    // /blog/fresh/ is in changes.new but prod serves it (a renamed file at a
    // live address): compared normally, so black vs white is a real difference.
    expect(summary.pages.map((p) => p.status)).toEqual(["new", "different"]);
    expect(summary.totals.new).toBe(1);
    expect(summary.totals.different).toBe(1);
    expect(summary.totals.visuallyDifferent).toBe(1);
  });

  test("computeAll: a mapper-new page whose prod PNG differs is different and counted", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "regdiff-mn-diff-"));
    const prDir = path.join(tmp, "pr");
    const prodDir = path.join(tmp, "prod");
    writePNG(makePNG(8, 8, [0, 0, 0, 255]), prDir, `${safeFileName("/blog/x/")}.png`);
    writePNG(makePNG(8, 8, [255, 255, 255, 255]), prodDir, `${safeFileName("/blog/x/")}.png`);
    const summary = computeAll({
      changesPath: writeJSON(tmp, "changes.json", { changed: [], new: ["/blog/x/"], unchanged: [] }),
      prDir,
      prodDir,
      outPath: path.join(tmp, "diffs.json"),
    });
    expect(summary.pages[0].status).toBe("different");
    expect(summary.totals.visuallyDifferent).toBe(1);
    expect(summary.totals.new).toBe(0);
  });

  test("computeAll: a mapper-new page whose prod PNG is identical is identical", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "regdiff-mn-same-"));
    const prDir = path.join(tmp, "pr");
    const prodDir = path.join(tmp, "prod");
    writePNG(makePNG(8, 8, [9, 9, 9, 255]), prDir, `${safeFileName("/blog/x/")}.png`);
    writePNG(makePNG(8, 8, [9, 9, 9, 255]), prodDir, `${safeFileName("/blog/x/")}.png`);
    const summary = computeAll({
      changesPath: writeJSON(tmp, "changes.json", { changed: [], new: ["/blog/x/"], unchanged: [] }),
      prDir,
      prodDir,
      outPath: path.join(tmp, "diffs.json"),
    });
    expect(summary.pages[0].status).toBe("identical");
    expect(summary.totals.identical).toBe(1);
    expect(summary.totals.new).toBe(0);
  });

  test("computeAll: a mapper-new page in prod-missing.json is new and not counted", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "regdiff-mn-missing-"));
    const prDir = path.join(tmp, "pr");
    const prodDir = path.join(tmp, "prod");
    writePNG(makePNG(8, 8, [0, 0, 0, 255]), prDir, `${safeFileName("/blog/x/")}.png`);
    writePNG(makePNG(8, 8, [255, 255, 255, 255]), prodDir, `${safeFileName("/blog/x/")}.png`);
    fs.writeFileSync(path.join(tmp, "prod-missing.json"), JSON.stringify(["/blog/x/"]));
    const summary = computeAll({
      changesPath: writeJSON(tmp, "changes.json", { changed: [], new: ["/blog/x/"], unchanged: [] }),
      prDir,
      prodDir,
      outPath: path.join(tmp, "diffs.json"),
    });
    expect(summary.pages[0].status).toBe("new");
    expect(summary.totals.new).toBe(1);
    expect(summary.totals.visuallyDifferent).toBe(0);
  });

  test("computeAll: a mapper-new page with no prod PNG and not in prod-missing is no-baseline", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "regdiff-mn-nobase-"));
    const prDir = path.join(tmp, "pr");
    const prodDir = path.join(tmp, "prod");
    writePNG(makePNG(8, 8, [0, 0, 0, 255]), prDir, `${safeFileName("/blog/x/")}.png`);
    const summary = computeAll({
      changesPath: writeJSON(tmp, "changes.json", { changed: [], new: ["/blog/x/"], unchanged: [] }),
      prDir,
      prodDir,
      outPath: path.join(tmp, "diffs.json"),
    });
    expect(summary.pages[0].status).toBe("no-baseline");
    expect(summary.totals.new).toBe(0);
    expect(summary.totals.visuallyDifferent).toBe(0);
  });

  test("computeAll: missing PR screenshot while prod exists → different (flag for review)", async () => {
    // The inverse: prod HAS the page but the PR failed to render it — a real
    // signal the PR may have broken the page, so it should be reviewed.
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "regdiff-pr-"));
    const prDir = path.join(tmp, "pr");
    const prodDir = path.join(tmp, "prod");

    const changes = { changed: ["/blog/post-a/"], new: [], unchanged: [] };
    writePNG(makePNG(8, 8, [0, 0, 0, 255]), prodDir, `${safeFileName("/blog/post-a/")}.png`);

    const summary = computeAll({
      changesPath: writeJSON(tmp, "changes.json", changes),
      prDir,
      prodDir,
      outPath: path.join(tmp, "diffs.json"),
    });

    expect(summary.pages.find((p) => p.path === "/blog/post-a/").status).toBe("different");
    expect(summary.totals.different).toBe(1);
    expect(summary.totals.visuallyDifferent).toBe(1);
    // One picture is not a pair: the viewer has nothing to switch between.
    expect(summary.pages[0].shots).toBeUndefined();
  });

  test("computeAll: marks a page with both pictures, and the viewer offers only the ones that differ, never a new page", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "regdiff-shots-"));
    const prDir = path.join(tmp, "pr");
    const prodDir = path.join(tmp, "prod");
    const black = [0, 0, 0, 255];
    const white = [255, 255, 255, 255];
    const shoot = (pagePath, prFill, prodFill) => {
      writePNG(makePNG(8, 8, prFill), prDir, `${safeFileName(pagePath)}.png`);
      writePNG(makePNG(8, 8, prodFill), prodDir, `${safeFileName(pagePath)}.png`);
    };
    shoot("/same/", black, black);
    shoot("/moved/", black, white);
    shoot("/added/", black, white); // prod side is the New Page placeholder
    // Production answered 404, which is what makes the page "new" (changes.new alone does not).
    fs.writeFileSync(path.join(tmp, "prod-missing.json"), JSON.stringify(["/added/"]));

    const summary = computeAll({
      changesPath: writeJSON(tmp, "changes.json", {
        changed: ["/same/", "/moved/"],
        new: ["/added/"],
        unchanged: [],
      }),
      prDir,
      prodDir,
      outPath: path.join(tmp, "diffs.json"),
    });

    expect(summary.pages.map((p) => p.shots)).toEqual([true, true, true]);
    expect(viewablePages(summary).map((p) => p.path)).toEqual(["/moved/"]);
    // A page marked by anything but a literal `true` is not offered.
    expect(viewablePages({ pages: [{ path: "/x/", status: "different", shots: "true" }] })).toEqual([]);
  });

  test("the viewer toggles at most five pages and lists the rest", () => {
    expect(MAX_COMPARISONS).toBe(5);
    const page = (n, extra) => ({ path: `/p${n}/`, status: "different", shots: true, ...extra });
    const pages = [1, 2, 3, 4, 5, 6, 7].map((n) => page(n));
    pages.splice(2, 0, { path: "/noshots/", status: "different" }, { path: "/same/", status: "identical", shots: true });
    pages.push({ path: "/added/", status: "new", shots: true });
    const { shown, more } = splitForReview({ pages });
    expect(shown.map((p) => p.path)).toEqual(["/p1/", "/p2/", "/p3/", "/p4/", "/p5/"]);
    expect(more.map((p) => p.path)).toEqual(["/noshots/", "/p6/", "/p7/"]);
    // A page that cannot be toggled is listed even when under the cap.
    const small = splitForReview({ pages: [page(1), { path: "/noshots/", status: "different" }] });
    expect(small.shown.map((p) => p.path)).toEqual(["/p1/"]);
    expect(small.more.map((p) => p.path)).toEqual(["/noshots/"]);
    expect(splitForReview(null)).toEqual({ shown: [], more: [] });
  });

  test("links to pages past the cap are http(s) on the given origin only", () => {
    expect(pageHref("https://preview-pr1.example.com/", "/blog/a/")).toBe("https://preview-pr1.example.com/blog/a/");
    expect(pageHref("https://preview-pr1.example.com/", "//evil.example.net/x")).toBe("");
    expect(pageHref("https://preview-pr1.example.com/", "https://evil.example.net/")).toBe("");
    expect(pageHref("javascript:alert(1)", "/x/")).toBe("");
    expect(pageHref("", "/x/")).toBe("");
  });

  test("the viewer names a picture the way the capture did", () => {
    for (const p of ["/", "/blog/", "/blog/a-post/", "/admin/reviews/", "/tools/x.y/", "no-slashes"]) {
      expect(shotName(p)).toBe(safeFileName(p));
    }
  });
});

function writeJSON(dir, name, obj) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, JSON.stringify(obj));
  return file;
}

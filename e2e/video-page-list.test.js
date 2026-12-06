// @lane: local — pure unit tests for the comparison video's page-list filter
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { test, expect } = require("./base");
const { buildVideoPageList, placeholderText } = require("./video-page-list");

const changes = {
  changed: ["/a/", "/b/"],
  new: ["/n/"],
  unchanged: ["/u1/", "/u2/"],
};
const diffs = (pages) => ({ pages });

test.describe("video-page-list", () => {
  test("drops identical and new pages, keeps different, and counts the drops", () => {
    const r = buildVideoPageList(
      changes,
      diffs([
        { path: "/a/", status: "different" },
        { path: "/b/", status: "identical" },
        { path: "/n/", status: "new" },
        { path: "/u1/", status: "identical" },
        { path: "/u2/", status: "different" },
      ]),
    );
    expect(r.rows).toEqual([
      ["/a/", "CHANGED", "DIFFERENT"],
      ["/u2/", "UNCHANGED", "DIFFERENT"],
    ]);
    expect(r.total).toBe(5);
    expect(r.skippedIdentical).toBe(2);
    expect(r.skippedNew).toBe(1);
    expect(r.skippedOther).toBe(0);
  });

  test("a page absent from diffs defaults to no-baseline for mapper-new pages and IDENTICAL otherwise", () => {
    const r = buildVideoPageList(changes, diffs([]));
    expect(r.rows).toEqual([]);
    expect(r.skippedNew).toBe(0);
    expect(r.skippedOther).toBe(1);
    expect(r.skippedIdentical).toBe(4);
  });

  test("keeps changed, then new, then unchanged ordering", () => {
    const all = ["/a/", "/b/", "/n/", "/u1/", "/u2/"].map((p) => ({ path: p, status: "different" }));
    expect(buildVideoPageList(changes, diffs(all)).rows.map((r) => r[0])).toEqual([
      "/a/",
      "/b/",
      "/n/",
      "/u1/",
      "/u2/",
    ]);
  });

  test("placeholder card never claims no differences while differing pages were kept", () => {
    // A differing page whose PR screenshot failed is kept but makes no segment.
    expect(placeholderText(1, 513, 0, 514)).toBe(
      "Differing pages have no screenshots (1) - see the PR comment",
    );
    expect(placeholderText(0, 514, 0, 514)).toBe("No visual differences (514 pages compared)");
    expect(placeholderText(0, 0, 0, 0)).toBe("No pages to compare");
  });

  test("placeholder card for new pages never claims they were compared", () => {
    // Only a new page: nothing was compared.
    expect(placeholderText(0, 0, 0, 1, 1)).toBe("New pages only (1) - nothing to compare");
    // Identical pages plus a new one: only the identical ones were compared.
    expect(placeholderText(0, 513, 0, 514, 1)).toBe("No visual differences (513 pages compared)");
    // A differing page missing screenshots still comes first.
    expect(placeholderText(1, 0, 0, 2, 1)).toBe(
      "Differing pages have no screenshots (1) - see the PR comment",
    );
    const r = buildVideoPageList(
      { new: ["/n/"] },
      diffs([{ path: "/n/", status: "new" }]),
    );
    expect(r.rows).toEqual([]);
    expect(placeholderText(0, r.skippedIdentical, r.skippedOther, r.total, r.skippedNew)).toBe(
      "New pages only (1) - nothing to compare",
    );
  });

  test("no-baseline pages are dropped but never counted as compared", () => {
    const r = buildVideoPageList(
      { changed: ["/a/"], unchanged: ["/b/", "/c/"] },
      diffs([
        { path: "/a/", status: "no-baseline" },
        { path: "/b/", status: "no-baseline" },
        { path: "/c/", status: "identical" },
      ]),
    );
    expect(r.rows).toEqual([]);
    expect(r.skippedIdentical).toBe(1);
    expect(r.skippedOther).toBe(2);
    expect(placeholderText(0, r.skippedIdentical, r.skippedOther, r.total)).toBe(
      "Pages with no production screenshot (2)",
    );
  });

  test("a mapper-new page absent from the diffs is no-baseline, never new", () => {
    const r = buildVideoPageList({ new: ["/n/"] }, diffs([]));
    expect(r.rows).toEqual([]);
    expect(r.skippedNew).toBe(0);
    expect(r.skippedOther).toBe(1);
  });

  test("no diffs keeps every page", () => {
    for (const d of [undefined, null]) {
      const r = buildVideoPageList(changes, d);
      expect(r.rows).toHaveLength(5);
      expect(r.skippedIdentical).toBe(0);
      expect(r.rows[2]).toEqual(["/n/", "NEW", "IDENTICAL"]);
      expect(r.rows[0]).toEqual(["/a/", "CHANGED", "IDENTICAL"]);
    }
  });

  test("diffs without a pages array keeps every page", () => {
    for (const d of [{}, { pages: "nope" }, { totals: {} }]) {
      expect(buildVideoPageList(changes, d).rows).toHaveLength(5);
    }
  });

  test("empty and missing lists", () => {
    expect(buildVideoPageList({}, diffs([]))).toEqual({
      rows: [],
      total: 0,
      skippedIdentical: 0,
      skippedOther: 0,
      skippedNew: 0,
    });
    expect(buildVideoPageList({ changed: [], new: [], unchanged: [] }, null)).toEqual({
      rows: [],
      total: 0,
      skippedIdentical: 0,
      skippedOther: 0,
      skippedNew: 0,
    });
  });

  test("CLI: malformed diffs file fails open with a warning", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vpl-"));
    try {
      const cf = path.join(dir, "c.json");
      const df = path.join(dir, "d.json");
      fs.writeFileSync(cf, JSON.stringify(changes));
      fs.writeFileSync(df, "{not json");
      const r = spawnSync(process.execPath, [path.join(__dirname, "video-page-list.js"), cf, df], {
        encoding: "utf-8",
      });
      expect(r.status).toBe(0);
      expect(r.stdout.trim().split("\n")).toHaveLength(5);
      expect(r.stderr).toContain("::warning::");
      expect(r.stderr).toContain("skippedIdentical=0");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("CLI: valid diffs file filters and reports the summary", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vpl-"));
    try {
      const cf = path.join(dir, "c.json");
      const df = path.join(dir, "d.json");
      fs.writeFileSync(cf, JSON.stringify(changes));
      fs.writeFileSync(df, JSON.stringify(diffs([{ path: "/a/", status: "different" }])));
      const r = spawnSync(process.execPath, [path.join(__dirname, "video-page-list.js"), cf, df], {
        encoding: "utf-8",
      });
      expect(r.status).toBe(0);
      expect(r.stdout).toBe("/a/\tCHANGED\tDIFFERENT\n");
      expect(r.stderr).toContain("total=5 rendered=1 skippedIdentical=3 skippedOther=1 skippedNew=0");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

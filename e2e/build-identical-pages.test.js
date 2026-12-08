// @lane: local — pure-Node unit tests for the byte-identical page prefilter
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test, expect } = require("./base");
const { isSharedOutput, pageIndexPath, partitionByBuild, run } = require("./build-identical-pages");

// The prefilter may only DROP a page when the PR provably did not change it.
// The cases that must keep a page (a changed index.html, a shared CSS/JS
// change, the admin shells, a new page, a page missing from the HEAD build)
// are the ones a future "simplification" would break silently: the
// screenshot run would get faster and miss a regression.

const CHANGES = {
  changed: ["/", "/admin/", "/admin/reviews/", "/media/a/", "/media/b/"],
  new: ["/media/new/"],
  unchanged: ["/media/c/", "/media/ghost/"],
};
const HEAD_FILES = new Set([
  "index.html",
  "media/a/index.html",
  "media/b/index.html",
  "media/c/index.html",
  "media/new/index.html",
  "assets/css/site.css",
]);

test.describe("pageIndexPath", () => {
  test("maps page URLs to their built file", () => {
    expect(pageIndexPath("/")).toBe("index.html");
    expect(pageIndexPath("/media/a/")).toBe("media/a/index.html");
    expect(pageIndexPath("/media/a")).toBe("media/a/index.html");
  });
});

test.describe("isSharedOutput", () => {
  test("CSS, JS, images and JSON are shared; pages, admin, feeds are not", () => {
    for (const rel of ["assets/css/site.css", "assets/js/a.js", "img/x.png", "data/list.json", "assets/tools/x/app.html"]) {
      expect(isSharedOutput(rel), rel).toBe(true);
    }
    for (const rel of ["index.html", "404.html", "media/a/index.html", "admin/config.yml", "feed.xml", "robots.txt"]) {
      expect(isSharedOutput(rel), rel).toBe(false);
    }
  });
});

test.describe("partitionByBuild", () => {
  test("drops only pages whose built HTML is byte-identical", () => {
    const r = partitionByBuild({
      changes: CHANGES,
      differing: new Set(["media/a/index.html", "feed.xml", "admin/main.js"]),
      headFiles: HEAD_FILES,
    });
    expect(r.sharedChanges).toEqual([]);
    expect(r.changes.changed).toEqual(["/admin/", "/admin/reviews/", "/media/a/"]);
    expect(r.changes.new).toEqual(["/media/new/"]);
    // /media/ghost/ has no file in the HEAD build: kept, never assumed equal.
    expect(r.changes.unchanged).toEqual(["/media/ghost/"]);
    expect(r.buildIdentical.sort()).toEqual(["/", "/media/b/", "/media/c/"]);
    expect(r.changes.buildIdentical.sort()).toEqual(["/", "/media/b/", "/media/c/"]);
    expect(r.changes.htmlChanged).toEqual(["/media/a/"]);
  });

  test("a shared file change keeps every page", () => {
    const r = partitionByBuild({
      changes: CHANGES,
      differing: new Set(["assets/css/site.css"]),
      headFiles: HEAD_FILES,
    });
    expect(r.sharedChanges).toEqual(["assets/css/site.css"]);
    expect(r.changes.changed).toEqual(CHANGES.changed);
    expect(r.changes.unchanged).toEqual(CHANGES.unchanged);
    expect(r.changes.htmlChanged).toEqual([]);
    expect(r.buildIdentical).toEqual([]);
  });

  test("a file only in the base build counts as a difference", () => {
    const r = partitionByBuild({
      changes: CHANGES,
      differing: new Set(["assets/js/removed.js"]),
      headFiles: HEAD_FILES,
    });
    expect(r.sharedChanges).toEqual(["assets/js/removed.js"]);
  });
});

test.describe("run", () => {
  function tree(root, files) {
    for (const [rel, body] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), body);
    }
  }

  function fixture(headExtra = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "visreg-prefilter-"));
    const common = {
      "index.html": "<p>home</p>",
      "media/b/index.html": "<p>b</p>",
      "assets/css/site.css": "body{}",
      "feed.xml": "<updated>1</updated>",
    };
    tree(path.join(dir, "base"), common);
    tree(path.join(dir, "head"), {
      ...common,
      "media/a/index.html": "<p>a</p>",
      "feed.xml": "<updated>2</updated>",
      ...headExtra,
    });
    tree(path.join(dir, "base"), { "media/a/index.html": "<p>old a</p>" });
    const changesPath = path.join(dir, "page-changes.json");
    fs.writeFileSync(
      changesPath,
      JSON.stringify({ changed: ["/", "/media/a/", "/media/b/"], new: [], unchanged: [] }),
    );
    return { dir, changesPath };
  }

  test("rewrites page-changes.json with the narrowed lists", () => {
    const { dir, changesPath } = fixture();
    run(changesPath, path.join(dir, "head"), path.join(dir, "base"));
    const out = JSON.parse(fs.readFileSync(changesPath, "utf8"));
    expect(out.changed).toEqual(["/media/a/"]);
    expect(out.buildIdentical.sort()).toEqual(["/", "/media/b/"]);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("drops nothing when shared output changed, but records the changed HTML", () => {
    const { dir, changesPath } = fixture({ "assets/css/site.css": "body{color:red}" });
    run(changesPath, path.join(dir, "head"), path.join(dir, "base"));
    const out = JSON.parse(fs.readFileSync(changesPath, "utf8"));
    expect(out.changed).toEqual(["/", "/media/a/", "/media/b/"]);
    expect(out.buildIdentical).toBeUndefined();
    expect(out.htmlChanged).toEqual(["/media/a/"]);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("throws, leaving the file untouched, when a build is missing", () => {
    const { dir, changesPath } = fixture();
    const before = fs.readFileSync(changesPath, "utf8");
    expect(() => run(changesPath, path.join(dir, "head"), path.join(dir, "nope"))).toThrow();
    expect(fs.readFileSync(changesPath, "utf8")).toBe(before);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

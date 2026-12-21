// @lane: local — pure-fs unit tests for the public link crawl (#1389); no browser, no server
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test, expect } = require("./base");
const { anchorHrefs, crawlSite } = require("./site-link-crawler");

// The page that failed adamdaniel.ai#5917: a self-contained tool whose script
// builds an anchor from a variable. Only the real anchor beside it is a link.
const TOOL_PAGE = `<!doctype html><html><head>
<style>a[href="/style-only/"]::after { content: '<a href="/style-text/">'; }</style>
</head><body>
<a href="/about/">About</a>
<a href="/missing-page/">Broken</a>
<!-- <a href="/commented-out/">old</a> -->
<textarea><a href="/textarea-text/"></textarea>
<template><a href="/stamped/">later</a></template>
<noscript><a href="/no-js/">no script</a></noscript>
<script>
  function row(Q) { return '<a href="' + esc(Q.url) + '" rel="noopener">' + Q.title + '</a>'; }
  const other = "<a href='/script-single/'>x</a>";
</script>
<script type="module">document.body.insertAdjacentHTML("beforeend", \`<a href="\${u}">\`);</script>
</body></html>`;

function fakeSite(files) {
  const site = fs.mkdtempSync(path.join(os.tmpdir(), "site-link-crawler-"));
  for (const [rel, body] of Object.entries(files)) {
    const full = path.join(site, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, body);
  }
  return site;
}

test.describe("anchorHrefs", () => {
  test("reads real anchors and nothing from script, style, comments or textarea text", () => {
    expect(anchorHrefs(TOOL_PAGE)).toEqual(["/about/", "/missing-page/", "/stamped/", "/no-js/"]);
  });

  test("decodes character references and keeps both quote styles", () => {
    expect(anchorHrefs(`<a href='/a/?x=1&amp;y=2'>a</a><A HREF="/b/">b</A><a name="n">no href</a>`)).toEqual([
      "/a/?x=1&y=2",
      "/b/",
    ]);
  });
});

test.describe("crawlSite", () => {
  test("a script that builds a link is not reported; a real broken anchor beside it is", () => {
    const site = fakeSite({
      "index.html": `<a href="/tools/map/">Map</a>`,
      "about/index.html": "<p>about</p>",
      "stamped/index.html": "<p>stamped</p>",
      "no-js/index.html": "<p>no script</p>",
      "tools/map/index.html": TOOL_PAGE,
    });
    try {
      const { pages, checked, broken } = crawlSite(site);
      expect(pages.length).toBe(5);
      expect(checked).toBe(5);
      expect(broken.map(({ page, href, why }) => [path.relative(site, page), href, why])).toEqual([
        [path.join("tools", "map", "index.html"), "/missing-page/", "no such file in the build"],
      ]);
    } finally {
      fs.rmSync(site, { recursive: true, force: true });
    }
  });

  test("skips the admin, strips the baseurl and catches a traversal out of _site", () => {
    const site = fakeSite({
      "index.html": `<a href="/blog/x/">x</a><a href="../../etc/passwd">up</a><a href="https://example.com/">ext</a>`,
      "x/index.html": "<p>x</p>",
      "admin/index.html": `<a href="/nowhere/">admin</a>`,
    });
    try {
      const { broken } = crawlSite(site, "/blog");
      expect(broken.map(({ href, why }) => [href, why])).toEqual([["../../etc/passwd", "resolves outside _site"]]);
    } finally {
      fs.rmSync(site, { recursive: true, force: true });
    }
  });

  test("an e2e- fixture post may link a missing tag archive; any other page may not", () => {
    const post = `<article class="post"><a href="/tags/e2e-only/">tag</a></article>`;
    const site = fakeSite({
      "blog/e2e-seed/index.html": post,
      "blog/real-post/index.html": post,
      "blog/e2e-not-a-post/index.html": `<a href="/tags/e2e-only/">tag</a>`,
    });
    try {
      const { broken } = crawlSite(site);
      expect(broken.map(({ page }) => path.relative(site, page)).sort()).toEqual([
        path.join("blog", "e2e-not-a-post", "index.html"),
        path.join("blog", "real-post", "index.html"),
      ]);
    } finally {
      fs.rmSync(site, { recursive: true, force: true });
    }
  });
});

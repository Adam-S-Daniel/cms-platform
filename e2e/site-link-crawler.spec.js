// @lane: local — pure-fs crawl of the BUILT _site; no browser, no server, no network.
const fs = require("node:fs");
const path = require("node:path");
const YAML = require("yaml");
const { test, expect } = require("./base");
const { crawlSite } = require("./site-link-crawler");

// Public-site internal link crawler.
//
// Walks every built HTML page under `_site/` (excluding the admin shell),
// harvests every `<a href>` that points back at this site, and asserts the
// target actually exists in the build. Catches the "a whole section's links
// point at pages the build never wrote" regression class.
//
// WHY THIS EXISTS
// e2e/cms-link-crawler.spec.js crawls the ADMIN only — it walks
// /admin/index-local.html for the five platform base collections and HEADs what
// the admin surfaces. Nothing crawled the PUBLIC pages, so a site could ship a
// page whose every link 404s and every lane stayed green.
//
// That is not hypothetical. jodidaniel.com's home page rendered its 16 media
// items as `{{ item.url }}`, intending the front-matter `url:` key holding each
// article's address. But for a Jekyll collection DOCUMENT, `url` is the
// document's OWN address: `Jekyll::Drops::DocumentDrop` defines `url`, and a
// Drop resolves its defined methods BEFORE falling back to front matter — so
// the front-matter value was unreachable from Liquid and every link rendered as
// `/media/<slug>/`. That collection was `output: false`, so those pages were
// never written and all 16 links 404'd. The build succeeded, every spec passed,
// and it surfaced only when a human clicked one on a preview deploy.
//
// The shadowing is site-authored and not the platform's to prevent. The MISSING
// TARGET is generic, cheap to detect from the build output alone, and is what
// this spec asserts.
//
// The crawl itself lives in site-link-crawler.js, which reads anchors from a
// real HTML parse so text inside <script> is never taken for a link (#1389).
//
// SCOPE — deliberately `<a href>` only. Navigation links are the bug class
// above; `<img src>` / `<link href>` assets are covered by the media sentinel
// (checkMediaProbeSentinel) and by the visual-regression lane, which SEE a
// broken asset. An anchor to a missing page is invisible to both.

const SITE_ROOT = process.env.SITE_ROOT || path.join(__dirname, "..");
const SITE = path.join(SITE_ROOT, "_site");

// Jekyll's `baseurl` prefixes every `relative_url` link. Strip it before
// resolving against `_site/`, which is written WITHOUT it.
function readBaseurl() {
  try {
    const cfg = YAML.parse(fs.readFileSync(path.join(SITE_ROOT, "_config.yml"), "utf8"));
    const b = cfg && typeof cfg.baseurl === "string" ? cfg.baseurl.trim() : "";
    return b.replace(/\/+$/, "");
  } catch {
    return "";
  }
}

test.describe("public site internal links", () => {
  test("every <a href> into this site resolves to a built file", () => {
    expect(
      fs.existsSync(SITE),
      `${SITE} does not exist — this spec runs in the lane that builds the site.`,
    ).toBe(true);

    const { pages, checked, broken } = crawlSite(SITE, readBaseurl());
    expect(pages.length, `no built HTML pages found under ${SITE}`).toBeGreaterThan(0);

    // Report EVERY broken link, not just the first — one root cause (a
    // collection left at `output: false`) breaks a whole section at once, and
    // seeing all of them is what makes that obvious.
    const detail = broken
      .map(
        ({ page, href, why }) => `  ${path.relative(SITE, page)}  ->  ${href}   (${why})`,
      )
      .join("\n");

    expect(
      broken.length,
      `${broken.length} of ${checked} internal link(s) in _site point at pages the build never wrote:\n${detail}\n\n` +
        `Each line is "<page that links> -> <href>". A whole section breaking at once usually means its\n` +
        `collection is \`output: false\` in _config.yml while the layout links to each item's page, or a\n` +
        `permalink changed without the linking layout following.`,
    ).toBe(0);
  });
});

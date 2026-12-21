/*
 * The public-site link crawl behind site-link-crawler.spec.js, kept apart from
 * the spec so a unit test can run it over a small fake `_site` (#1389).
 *
 * Links are read from a real HTML parse (parse5), not a pattern over the file's
 * text. A pattern matched text inside `<script>` too: a vendored tool page whose
 * script built `'<a href="' + esc(Q.url) + '">'` was reported as a link to a
 * page named `' + esc(Q.url) + '` and failed every e2e project on
 * adamdaniel.ai#5917. The parser treats script and style bodies, comments and
 * `<textarea>` text as text, the way a browser does, so only real anchors count.
 * A `<noscript>`'s anchors are checked as a browser without script shows them,
 * and a `<template>`'s anchors are still checked: they become live links when a
 * script stamps the template out.
 */
const fs = require("node:fs");
const path = require("node:path");
const parse5 = require("parse5");

function walkHtml(dir, skipDir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    // A directory that vanished or cannot be read has no pages to check; the
    // spec's "no built HTML pages" assertion catches a missing _site itself.
    if (err.code === "ENOENT" || err.code === "ENOTDIR" || err.code === "EACCES") return out;
    throw err;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (full === skipDir) continue;
      walkHtml(full, skipDir, out);
    } else if (e.isFile() && e.name.endsWith(".html")) {
      out.push(full);
    }
  }
  return out;
}

// The href of every `<a>` element the parser finds, in document order.
// Attribute values come back with character references decoded (`&amp;` is `&`).
function anchorHrefs(html) {
  const out = [];
  const visit = (node) => {
    if (node.nodeName === "a") {
      const href = (node.attrs || []).find((a) => a.name === "href");
      if (href) out.push(href.value);
    }
    for (const child of node.childNodes || []) visit(child);
    if (node.content) visit(node.content); // <template>
  };
  // scriptingEnabled: false parses <noscript> as markup: a visitor without
  // script sees its links, so they are checked too.
  visit(parse5.parse(String(html), { scriptingEnabled: false }));
  return out;
}

const SKIP_SCHEME = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

function isInternal(href) {
  if (!href) return false;
  if (href.startsWith("#")) return false; // same-page fragment
  if (SKIP_SCHEME.test(href)) return false; // mailto:, tel:, http(s):, //cdn
  return true;
}

// Resolve an internal href to the files `_site` may contain for it, or null
// when the href addresses the current page itself (a bare "?q" / "#frag").
function resolveTarget(href, pageFile, site, baseurl) {
  let p = href.split("#")[0].split("?")[0];
  if (p === "") return null;

  let abs;
  if (p.startsWith("/")) {
    if (baseurl && (p === baseurl || p.startsWith(`${baseurl}/`))) p = p.slice(baseurl.length) || "/";
    abs = path.join(site, p);
  } else {
    abs = path.resolve(path.dirname(pageFile), p);
  }

  // A trailing slash always means the directory's index.
  if (p.endsWith("/")) return [path.join(abs, "index.html")];
  // Otherwise accept the file itself, its index, or its .html sibling —
  // extensionless permalinks and `foo.html` links are both legal.
  return [abs, path.join(abs, "index.html"), `${abs}.html`];
}

// An e2e / test-fixture post (an `e2e-` slug: exclude_e2e_posts.rb's
// signature) still renders its tag pills, but auto_tag_pages.rb deliberately
// mints no /tags/<slug>/ archive from it ("it just doesn't surface in tag
// aggregation"). A pill from such a post to an archive that does not exist is
// that design, not a missing section; e2e/fixture-site's seed post carries one
// (#702). Only a POST page qualifies (the theme's post.html `<article
// class="post">`): any other page, a leaked /tags/e2e-*/ archive included,
// linking to a missing tag archive still fails.
function isFixturePostTagLink(pageFile, html, href, baseurl) {
  if (path.basename(pageFile) !== "index.html") return false;
  if (!path.basename(path.dirname(pageFile)).startsWith("e2e-")) return false;
  if (!/<article\b[^>]*\bclass="post"/.test(html)) return false;
  let p = href.split("#")[0].split("?")[0];
  if (baseurl && p.startsWith(`${baseurl}/`)) p = p.slice(baseurl.length);
  return p.startsWith("/tags/");
}

// Crawl every built page under `site` (but not `site/admin`, which has its own
// crawler) and return { pages, checked, broken }, broken as { page, href, why }.
function crawlSite(site, baseurl = "") {
  const pages = walkHtml(site, path.join(site, "admin"));
  const broken = [];
  let checked = 0;
  for (const pageFile of pages) {
    const html = fs.readFileSync(pageFile, "utf8");
    for (const href of anchorHrefs(html)) {
      if (!isInternal(href)) continue;
      const candidates = resolveTarget(href, pageFile, site, baseurl);
      if (candidates === null) continue;
      checked += 1;
      // Never let a traversal escape the build directory.
      if (!candidates.some((c) => c === site || c.startsWith(site + path.sep))) {
        broken.push({ page: pageFile, href, why: "resolves outside _site" });
        continue;
      }
      if (!candidates.some((c) => fs.existsSync(c) && fs.statSync(c).isFile())) {
        if (isFixturePostTagLink(pageFile, html, href, baseurl)) continue;
        broken.push({ page: pageFile, href, why: "no such file in the build" });
      }
    }
  }
  return { pages, checked, broken };
}

module.exports = { anchorHrefs, isInternal, resolveTarget, crawlSite };

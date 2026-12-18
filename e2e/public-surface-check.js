/*
 * "Can the public see this test item?" asked of a served site (#1367).
 *
 * While a prod loop's item is live, hiddenFixtureProblems fetches every page
 * the site offers the public and returns what is wrong, so a loop asserts
 * `toEqual([])`:
 *   - the run's marker appears on no public page: home, each section and
 *     listing page, every page the sitemap lists, the sitemap itself, and
 *     every feed those pages link;
 *   - the item's own page, when it has one, says noindex and nofollow.
 *
 * Read-only, plain fetch, no browser: the prod loops use it against the live
 * site and single-page-live-invisible.spec.js against a local build.
 */
const parse5 = require("parse5");

// Fetched on every site. One a site does not have answers 404 and is skipped.
const WELL_KNOWN = ["/blog/", "/tags/", "/projects/", "/media/", "/feed.xml", "/feed.json", "/atom.xml", "/rss.xml"];
// A site without these two is broken, or the host is wrong: never a pass.
const REQUIRED = ["/", "/sitemap.xml"];
const FEED_TYPES = /^application\/(?:atom\+xml|rss\+xml|feed\+json|json)$/i;
const CONCURRENCY = 8;
const ATTEMPTS = 3;

function elements(html, name) {
  const found = [];
  const visit = (node) => {
    if (node.nodeName === name) {
      found.push(Object.fromEntries((node.attrs || []).map((a) => [a.name.toLowerCase(), a.value])));
    }
    for (const child of node.childNodes || []) visit(child);
  };
  visit(parse5.parse(String(html)));
  return found;
}

// Does the page tell robots both noindex and nofollow?
function saysNoindexNofollow(html) {
  const said = elements(html, "meta")
    .filter((m) => (m.name || "").toLowerCase() === "robots")
    .flatMap((m) => (m.content || "").toLowerCase().split(",").map((d) => d.trim()));
  return said.includes("noindex") && said.includes("nofollow");
}

// Paths of the feeds a page links in its head. Only the path is kept: a local
// build's links name the site's production address, not the local host.
function linkedFeeds(html, base) {
  return elements(html, "link")
    .filter((l) => /\balternate\b/i.test(l.rel || "") && FEED_TYPES.test(l.type || "") && l.href)
    .map((l) => new URL(l.href, base).pathname);
}

// Paths of every address a sitemap (or a sitemap index) lists.
function sitemapPaths(xml) {
  return [...String(xml).matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)].map((m) => new URL(m[1].replace(/&amp;/g, "&")).pathname);
}

async function get(url, fetchImpl) {
  let last;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    try {
      const res = await fetchImpl(url, { cache: "no-store" });
      if (res.status < 500) return { status: res.status, text: res.ok ? await res.text() : "" };
      last = new Error(`HTTP ${res.status}`);
    } catch (e) {
      last = e;
    }
  }
  throw new Error(`could not read ${url}: ${last.message}`);
}

// Every public page of `host`, as { path, text }.
async function publicSurfaces({ host, fetchImpl = fetch }) {
  const seen = new Set();
  const surfaces = [];
  let queue = [...REQUIRED, ...WELL_KNOWN];
  while (queue.length > 0) {
    const batch = [...new Set(queue)].filter((p) => !seen.has(p)).slice(0, CONCURRENCY);
    batch.forEach((p) => seen.add(p));
    const found = await Promise.all(
      batch.map(async (path) => {
        const { status, text } = await get(`${host}${path}`, fetchImpl);
        if (status !== 200) {
          if (REQUIRED.includes(path)) throw new Error(`${host}${path} answered ${status}, not 200`);
          return [];
        }
        surfaces.push({ path, text });
        if (path.endsWith(".xml")) return /<(?:urlset|sitemapindex)\b/.test(text) ? sitemapPaths(text) : [];
        return path.endsWith(".json") ? [] : linkedFeeds(text, `${host}${path}`);
      }),
    );
    queue = [...queue, ...found.flat()].filter((p) => !seen.has(p));
  }
  return surfaces;
}

// What lets the public see the item; [] when nothing does. `markers` are
// strings only this item carries (its slug, the run id). `fixturePath` is the
// item's own page, or null when it has none.
async function hiddenFixtureProblems({ host, markers, fixturePath = null, fetchImpl = fetch }) {
  if (!Array.isArray(markers) || markers.length === 0 || markers.some((m) => `${m}`.length < 8)) {
    throw new Error("hiddenFixtureProblems needs markers of 8 or more characters, unique to the item.");
  }
  const problems = [];
  for (const { path, text } of await publicSurfaces({ host, fetchImpl })) {
    for (const marker of markers) {
      if (text.includes(`${marker}`)) problems.push(`${path} shows ${marker}`);
    }
  }
  if (fixturePath !== null) {
    const { status, text } = await get(`${host}${fixturePath}`, fetchImpl);
    if (status !== 200) problems.push(`${fixturePath} answered ${status}, so its robots tag was not checked`);
    else if (!saysNoindexNofollow(text)) problems.push(`${fixturePath} does not say noindex,nofollow`);
  }
  return problems.sort();
}

module.exports = { saysNoindexNofollow, linkedFeeds, sitemapPaths, publicSurfaces, hiddenFixtureProblems };

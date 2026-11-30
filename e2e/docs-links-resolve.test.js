// @lane: local — pure-fs lint. Every relative link in the platform's own
// Markdown (docs/, skills/, README.md) points at a file that exists, and every
// `#anchor` at a heading that exists in its target.
//
// Renaming a heading or moving a file breaks its inbound links silently: the
// docs are progressive-disclosure pointers ("read docs/X.md § Y"), so a dead
// anchor drops the reader at the top of a long file with no error anywhere.
//
// Markdown is parsed with markdown-it (a link inside a code fence is not a
// link), and anchors follow GitHub's heading-slug rule, duplicates included.
// External links are not fetched (no network in a lint), and a raw HTML
// `<a href>` is not checked: only Markdown links are.
//
// PLATFORM-INTERNAL: reads the platform's docs/ and skills/, which a consumer
// does not have. Registered in PLATFORM_META_SPECS for that reason.
const { test, expect } = require("./base");
const fs = require("node:fs");
const path = require("node:path");
const MarkdownIt = require("markdown-it");

const REPO_ROOT = path.resolve(__dirname, "..");
const ROOTS = ["docs", "skills", "README.md"];
const md = new MarkdownIt({ html: true });

function markdownFiles(rel) {
  const abs = path.join(REPO_ROOT, rel);
  if (!fs.existsSync(abs)) return [];
  if (fs.statSync(abs).isFile()) return rel.endsWith(".md") ? [rel] : [];
  return fs
    .readdirSync(abs, { withFileTypes: true })
    .flatMap((e) => markdownFiles(path.posix.join(rel, e.name)));
}

// GitHub's rule: lowercase, drop everything but letters, digits, `_`, `-` and
// spaces, then each space becomes a hyphen. A repeated slug gets -1, -2, ...
function slugger() {
  const seen = new Map();
  return (text) => {
    const base = text
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, "")
      .replace(/ /g, "-");
    const n = seen.get(base) || 0;
    seen.set(base, n + 1);
    return n ? `${base}-${n}` : base;
  };
}

const inlineText = (token) =>
  (token.children || [])
    .filter((c) => c.type === "text" || c.type === "code_inline")
    .map((c) => c.content)
    .join("");

// One parse per file: its anchors (heading slugs plus explicit id/name
// attributes in inline HTML) and its links with their source lines.
const parsed = new Map();
function parse(rel) {
  if (parsed.has(rel)) return parsed.get(rel);
  const tokens = md.parse(fs.readFileSync(path.join(REPO_ROOT, rel), "utf8"), {});
  const slug = slugger();
  const anchors = new Set();
  const links = [];
  const collectHtml = (html) => {
    for (const m of html.matchAll(/\s(?:id|name)="([^"]+)"/g)) anchors.add(m[1].toLowerCase());
  };
  tokens.forEach((t, i) => {
    if (t.type === "heading_open") anchors.add(slug(inlineText(tokens[i + 1])));
    if (t.type === "html_block") collectHtml(t.content);
    for (const c of t.children || []) {
      if (c.type === "html_inline") collectHtml(c.content);
      if (c.type === "link_open") links.push({ href: c.attrGet("href"), line: (t.map?.[0] ?? 0) + 1 });
    }
  });
  const out = { anchors, links };
  parsed.set(rel, out);
  return out;
}

function problems(rel) {
  const out = [];
  for (const { href, line } of parse(rel).links) {
    if (!href || /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("//")) continue;
    const where = `${rel}:${line}: [${href}]`;
    let rawPath, rawAnchor;
    try {
      [rawPath, rawAnchor] = href.split("#").map(decodeURIComponent);
    } catch {
      out.push(`${where} — malformed percent-escape`);
      continue;
    }
    const target = rawPath ? path.posix.normalize(path.posix.join(path.posix.dirname(rel), rawPath)) : rel;
    if (target.startsWith("..") || !fs.existsSync(path.join(REPO_ROOT, target))) {
      out.push(`${where} — no such file: ${target}`);
      continue;
    }
    if (!rawAnchor || !target.endsWith(".md")) continue;
    const anchor = rawAnchor.toLowerCase();
    if (!parse(target).anchors.has(anchor)) out.push(`${where} — no heading for #${anchor} in ${target}`);
  }
  return out;
}

const FILES = ROOTS.flatMap(markdownFiles).sort();

test("the lint sees the docs it is meant to guard", () => {
  expect(FILES).toContain("README.md");
  expect(FILES.filter((f) => f.startsWith("docs/")).length).toBeGreaterThan(10);
  expect(FILES.filter((f) => f.startsWith("skills/")).length).toBeGreaterThan(5);
});

test("heading slugs follow GitHub's rule", () => {
  const slug = slugger();
  expect(slug("A cancelled required check blocks the merge (#1815, #285)")).toBe(
    "a-cancelled-required-check-blocks-the-merge-1815-285",
  );
  expect(slug("`site-verify.yml` — the seam")).toBe("site-verifyyml--the-seam");
  expect(slug("Same")).toBe("same");
  expect(slug("Same")).toBe("same-1");
});

test("every relative link and #anchor in docs/, skills/ and README.md resolves", () => {
  expect(FILES.flatMap(problems)).toEqual([]);
});

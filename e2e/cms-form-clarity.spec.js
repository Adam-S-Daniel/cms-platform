// @lane: local — asserts form hint text from the rendered _site/admin/config.yml; drives the local /admin shell
/**
 * @file e2e/cms-form-clarity.spec.js
 *
 * Locks current form hint text against drift, and documents a deferred
 * redesign proposal:
 *
 * Today: posts have a `published` boolean + a `publish_date` datetime.
 * Editors get a label + hint, but the relationship is implicit:
 *   - "Published OFF + Publish Date set" = scheduled
 *   - "Published OFF + no Publish Date" = draft
 *   - "Published ON" = live (publish_date ignored)
 *
 * Proposed: replace the boolean with a `status` select (Draft / Scheduled /
 * Published). Make `publish_date` conditionally visible only when status =
 * Scheduled. Implementation deferred to a follow-up PR — this spec just
 * locks the current state so we know when to revisit the snapshot.
 */
const fs = require("node:fs");
const path = require("node:path");
const YAML = require("yaml");
const { test, expect } = require("./base");
const cap = require("./site-capabilities");

// SITE_ROOT-aware resolution. The field hints are read from the RENDERED
// Decap config the gem's render hook emits to `<site>/_site/admin/config.yml`
// during the local-lane build (the source `admin/config.yml` doesn't exist —
// only the `config.base.yml` template). config-local.yml / config-test.yml
// are platform-only test scaffolding (config-test.yml is never even
// rendered), so the local/test hint snapshots are dropped; the hint-text
// drift lock is kept against the rendered prod config.
const REPO_ROOT = path.join(__dirname, "..");
const SITE_ROOT = process.env.SITE_ROOT || REPO_ROOT;
const RENDERED_CONFIG = path.join(SITE_ROOT, "_site", "admin", "config.yml");

// ── Config readers ───────────────────────────────────────────────────
//
// The configs are parsed with the real YAML library, so a field's
// `hint:` is read as the value Decap actually shows — independent of
// quoting style, line length, or any future anchors — rather than
// scraped off the line by regex.

function parseConfig(file) {
  return YAML.parse(fs.readFileSync(file, "utf8")) || {};
}

function findCollection(cfg, name) {
  return ((cfg && cfg.collections) || []).find((c) => c && c.name === name) || null;
}

function findField(collection, fieldName) {
  return ((collection && collection.fields) || []).find((f) => f && f.name === fieldName) || null;
}

function hintFor(cfg, collectionName, fieldName) {
  const field = findField(findCollection(cfg, collectionName), fieldName);
  return field && field.hint != null ? String(field.hint) : null;
}

// ── Expected snapshots ───────────────────────────────────────────────
//
// One snapshot per config file. Every (collection, field) pair listed
// here MUST have its hint match the literal — and fields with an
// expected hint of `null` MUST NOT have a hint set. That second half is
// what catches "someone added a hint to config-test.yml without adding
// the matching prod hint to config.yml" drift.

const PROD_HINTS = {
  posts: {
    title: "The post headline — make it compelling",
    slug:
      "The post's address on {{CMS_CURRENT_HOST}}. Set from the title when you first save, so a later title change does not move the post. Changing it moves the post and breaks links people have saved.",
    excerpt: "A short summary shown in post lists and search results. Best under 160 characters.",
    featured_image: "Shown at the top of the post and when it is shared on social media.",
    featured_image_alt:
      "Describe the image for screen readers and search engines. Leave blank if it's purely decorative.",
    published:
      "Turn this on to keep the post off {{CMS_CURRENT_HOST}}, even after you publish, without deleting it. To show it automatically later, set a Publish Date below.",
    publish_date:
      "Optional. Choose a future date and time, in your computer's own time zone, to show this post on {{CMS_CURRENT_HOST}} automatically: Hidden turns on until then, and the post appears at the site's next scheduled check after that time, with this as its date. Turning Hidden off clears it.",
    body: "The post itself. Add images, code and formatting here; to embed a video or form, use the HTML Embed button in the toolbar.",
  },
  tags: {
    name: "The tag as shown on posts, for example “Machine Learning” or “Python”.",
    description: "A short description shown on the tag's own page.",
  },
  projects: {
    title: null,
    technology: "e.g. 'Python · LangChain · FastAPI' — shown as the accent label",
    url_link: "Live URL or GitHub repo link",
    featured: "Featured projects appear on the homepage",
    images: "Upload screenshots or demo images",
    description: "Full project description — supports Markdown",
  },
  pages: {
    title: "The page heading — also used as the browser tab title",
    permalink:
      "The page's address, unique to it, such as /pages/about/. Must start and end with a slash. New pages are not added to the site menu; link to them from the menu or another page.",
    published:
      "Turn this on to keep the page off {{CMS_CURRENT_HOST}}, even after you publish, without deleting it.",
    body: "Page content.",
  },
};

// The former LOCAL_HINTS / TEST_HINTS snapshots (for config-local.yml /
// config-test.yml) were removed: those configs are platform-only test
// scaffolding (config-test.yml is never rendered into `_site`, and
// config-local.yml only matters to the local-backend decap-server). A
// consumer ships only the rendered prod config, whose hint contract is
// PROD_HINTS above.

// Only the rendered prod config is asserted. The config-local.yml /
// config-test.yml fixtures (LOCAL_HINTS / TEST_HINTS) are dropped: they're
// platform-only test scaffolding (config-test.yml is never rendered, and the
// reduced local/test hint sets only matter to the local-backend
// decap-server). PROD_HINTS is the hint contract a consuming editor sees.
const FIXTURES = [
  {
    file: RENDERED_CONFIG,
    label: path.relative(SITE_ROOT, RENDERED_CONFIG),
    expected: PROD_HINTS,
  },
];

test.describe(
  "Decap CMS form-clarity hint snapshots",
  // Tagged @admin-read: drives local /admin shell, no GitHub writes —
  // runs on chromium-desktop-3k + webkit-iphone16 only. See
  // playwright.config.js for the matrix routing contract.
  { tag: ["@admin-read"] },
  () => {
    test.describe.configure({ mode: "serial" });

    // The rendered config only exists after the local Jekyll build + render
    // hook run; skip (rather than ENOENT-fail) when `_site` isn't built —
    // mirrors the sitemap.spec self-skip for the preview/prod lanes.
    test.beforeEach(() => {
      test.skip(
        !fs.existsSync(RENDERED_CONFIG),
        `${RENDERED_CONFIG} not built (run the local Jekyll build + render-decap-config.rb) — rendered-config hint snapshots only run in the local lane`,
      );
    });

    for (const { file, label, expected } of FIXTURES) {
      test(`${label}: every locked hint matches its expected literal`, () => {
        const cfg = parseConfig(file);
        // #33 — every key in PROD_HINTS is a base collection
        // (posts/tags/projects/pages). A single-page consumer that opts out via
        // cms.base_collections has those blocks STRIPPED from the rendered
        // config, so findCollection() returns null and every hint reads as
        // null → the literals would all mismatch and the test would FAIL. Assert
        // the hint contract only for the base collections this consumer actually
        // KEEPS (the rendered config is the ground truth, mirroring
        // cms-config.spec.js); skip ENTIRELY when it kept none. Never weakens the
        // check on a full consumer — all four present → all four asserted.
        const present = Object.keys(expected).filter((name) =>
          cap.hasAdminCollection(SITE_ROOT, name),
        );
        test.skip(
          present.length === 0,
          "consumer opts out of ALL base collections via cms.base_collections — no base-collection form hints to lock (#33)",
        );
        const mismatches = [];
        for (const collection of present) {
          const fields = expected[collection];
          for (const [field, expectedHint] of Object.entries(fields)) {
            const actual = hintFor(cfg, collection, field);
            if (actual !== expectedHint) {
              mismatches.push({
                path: `${collection}.${field}`,
                expected: expectedHint,
                actual,
              });
            }
          }
        }
        expect(
          mismatches,
          `Hint drift in ${label}:\n${mismatches
            .map(
              (m) =>
                `  - ${m.path}\n      expected: ${JSON.stringify(m.expected)}\n      actual:   ${JSON.stringify(m.actual)}`,
            )
            .join("\n")}`,
        ).toEqual([]);
      });
    }
  },
);

// @lane: local — pure-fs invariants on the RENDERED _site/admin/config.yml; no browser navigation
const fs = require("node:fs");
const path = require("node:path");
const YAML = require("yaml");
const { test, expect } = require("./base");
const cap = require("./site-capabilities");

// Locks in the editor-experience invariants of the Decap CMS configs.
// These properties together close the gaps documented in the content-workflow
// review: drafts go through PRs (not straight to main), the auto-overwritten
// reading_time field doesn't waste editor time, the precedence between
// `published` and `publish_date` is explicit, the Body hint leaves the
// real-layout preview to the Live Preview button, tags can be created inline, and the media
// path is flat + template-free so an uploaded file's on-disk path is
// byte-identical to the URL written into content (no broken images, no
// literal `{{year}}` in the standalone Media library's Copy Path).

// SITE_ROOT-aware config resolution. The gem's Decap render hook
// (scripts/render-decap-config.rb) emits the LIVE Decap config to
// `<site>/_site/admin/config.yml` during the local-lane build — there is no
// hand-authored source `admin/config.yml` (the platform ships only
// `admin/config.base.yml` templates). So assert the RENDERED config, the
// exact bytes Decap loads at runtime. In a consumer SITE_ROOT points at the
// site; in the platform's own self-CI it falls back to the harness's parent
// (which is the platform/site root — same invariant base.js's REPO_ROOT
// relies on). The config-local.yml / config-test.yml variants are
// platform-only test scaffolding (config-test.yml is never even rendered,
// and config-local.yml only matters to the local-backend decap-server), so
// the cross-config "shared verbatim across all three" parity checks are
// dropped here — only the production-config invariants against the rendered
// config remain.
const REPO_ROOT = path.join(__dirname, "..");
const SITE_ROOT = process.env.SITE_ROOT || REPO_ROOT;
const RENDERED_CONFIG = path.join(SITE_ROOT, "_site", "admin", "config.yml");
const CONFIGS = [RENDERED_CONFIG];

// Parse a Decap config file with the real YAML parser, so collections,
// fields, widgets, hints, and any future anchors are read as structure
// rather than scraped line-by-line.
function parseConfig(file) {
  return YAML.parse(fs.readFileSync(file, "utf8")) || {};
}

// A collection object by name (Decap `collections:` is a YAML list).
function findCollection(cfg, name) {
  return ((cfg && cfg.collections) || []).find((c) => c && c.name === name) || null;
}

// A field object by name within a collection (`fields:` is a YAML list).
function findField(collection, fieldName) {
  return ((collection && collection.fields) || []).find((f) => f && f.name === fieldName) || null;
}

// #33 — a single-page consumer that opts out of a base collection via
// `cms.base_collections` (v0.1.7) won't have it in the RENDERED admin config.
// These invariants assert the EDITOR EXPERIENCE of a collection, so they only
// make sense where the collection actually exists. Skip PRECISELY (keyed on
// the rendered config the gem emits) when it's genuinely absent — never on a
// full consumer (the platform fixture-site + adamdaniel.ai have every base
// collection, so these run unchanged there).
function skipUnlessCollection(name) {
  test.skip(
    !cap.hasAdminCollection(SITE_ROOT, name),
    `consumer opts out of the "${name}" collection via cms.base_collections — skipping its editor-experience invariants (#33)`,
  );
}

test.describe("Decap CMS config invariants", () => {
  test.describe.configure({ mode: "serial" });

  // The rendered config only exists after the local Jekyll build + the gem's
  // Decap render hook run. Skip (rather than ENOENT-fail) when `_site` isn't
  // built — mirrors the sitemap.spec self-skip so the preview/prod lanes
  // (which crawl deployed surfaces and never build `_site`) stay green.
  test.beforeEach(() => {
    test.skip(
      !fs.existsSync(RENDERED_CONFIG),
      `${RENDERED_CONFIG} not built (run the local Jekyll build + render-decap-config.rb) — rendered-config invariants only run in the local lane`,
    );
  });

  for (const configPath of CONFIGS) {
    const label = path.relative(SITE_ROOT, configPath);

    test(`${label}: media_folder/public_folder are flat, template-free, and consistent`, () => {
      // Decap appends ONLY the uploaded file's basename to
      // public_folder; it does not mirror any media_folder
      // subdirectory into the URL it writes into content. So the only
      // configuration where the committed file and its served URL
      // resolve to the same place — on every backend and from the
      // standalone Media library (which has no entry/date context) —
      // is a flat path with public_folder == "/" + media_folder.
      //
      // This replaces the old "media_folder contains {{year}}/{{month}}"
      // assertion. That assertion encoded a string-substitution
      // *assumption* (that the GitHub backend would expand the tokens
      // and that Jekyll would serve the file from a different path than
      // it was written to) that was never true end-to-end: it produced
      // broken images in posts and a literal `{{year}}` "Copy Path" in
      // the Media library. We verify the structural invariant that
      // actually makes uploads resolve, not a templated string.
      const cfg = parseConfig(configPath);
      expect(cfg.media_folder, "media_folder must be set").toBeTruthy();
      expect(cfg.public_folder, "public_folder must be set").toBeTruthy();
      const mediaFolder = String(cfg.media_folder);
      const publicFolder = String(cfg.public_folder);

      // No template tokens anywhere — they cannot be resolved by the
      // standalone Media library and desync the on-disk vs. URL path.
      expect(
        mediaFolder,
        "media_folder must not contain Decap template tokens (e.g. {{year}})",
      ).not.toMatch(/\{\{.*?\}\}/);
      expect(publicFolder, "public_folder must not contain Decap template tokens").not.toMatch(
        /\{\{.*?\}\}/,
      );

      // The exact path is pinned so a future edit can't quietly
      // reintroduce nesting.
      expect(mediaFolder).toBe("assets/images/uploads");

      // public_folder is the URL form of the SAME directory: a single
      // leading slash, then byte-identical to media_folder. This is
      // the property that guarantees `<media_folder>/<file>` on disk
      // is served at `<public_folder>/<file>`.
      expect(publicFolder).toBe(`/${mediaFolder}`);
    });

    test(`${label}: posts collection has no editor-facing reading_time field`, () => {
      skipUnlessCollection("posts");
      const posts = findCollection(parseConfig(configPath), "posts");
      expect(posts, "posts collection must exist").not.toBeNull();
      // reading_time is auto-calculated at build time; surfacing it in the
      // editor is misleading because any value is overwritten on deploy.
      expect(findField(posts, "reading_time")).toBeNull();
    });

    test(`${label}: posts.tags widget allows inline creation`, () => {
      skipUnlessCollection("posts");
      const posts = findCollection(parseConfig(configPath), "posts");
      const tags = findField(posts, "tags");
      expect(tags, "posts.tags field must exist").not.toBeNull();
      // Decap's relation widget only picks from existing entries —
      // inline creation requires the list-of-strings widget. The
      // auto_tag_pages plugin generates archive pages for any string
      // tag, so we don't need a curated `_tags/` entry up front.
      expect(tags.widget).toBe("list");
      expect(tags.widget).not.toBe("relation");
    });

    test(`${label}: posts Hidden and Publish Date hints say how the two work together`, () => {
      skipUnlessCollection("posts");
      const posts = findCollection(parseConfig(configPath), "posts");
      const published = findField(posts, "published");
      const publishDate = findField(posts, "publish_date");
      expect(published, "posts.published field must exist").not.toBeNull();
      expect(publishDate, "posts.publish_date field must exist").not.toBeNull();
      // Editors must be able to predict what each field does to the other.
      // Since 2026-12-09 they cannot disagree (publish-date-rules.js): the
      // switch's hint points to the Publish Date for scheduling, and the
      // date's hint says choosing one turns Hidden on and turning Hidden off
      // clears it. (Before, the switch had to be LEFT OFF for a date to fire,
      // and the hint said so: "leave it off and set a Publish Date below".)
      expect(String(published.hint || "").toLowerCase()).toMatch(/to show it automatically later.*publish date/);
      const dateHint = String(publishDate.hint || "").toLowerCase();
      expect(dateHint).toMatch(/hidden turns on until then/);
      expect(dateHint).toMatch(/turning hidden off clears it/);
    });

    test(`${label}: posts.body hint does not send writers to a raw /preview/ path`, () => {
      skipUnlessCollection("posts");
      const posts = findCollection(parseConfig(configPath), "posts");
      const body = findField(posts, "body");
      expect(body, "posts.body field must exist").not.toBeNull();
      // The floating Live Preview button opens /preview/ for the entry being
      // edited, and the preview fills from the editor on load (#646). A hint
      // telling writers to type the path into a second tab duplicated that
      // button with a raw URL, so it is gone and must stay gone.
      expect(String(body.hint || "")).not.toContain("/preview/");
    });
  }

  test("rendered admin/config.yml enables the editorial workflow", () => {
    const cfg = parseConfig(RENDERED_CONFIG);
    // Without this, every Save commits straight to main and bypasses the
    // PR-based draft → preview → visual-regression-approval pipeline that
    // the rest of the system (cms-editorial-workflow.yml, the cms/draft
    // and cms/ready labels, /admin/reviews/) is built around.
    expect(cfg.publish_mode).toBe("editorial_workflow");
  });

  // The former "admin/config-test.yml uses test-repo backend" assertion was
  // dropped: config-test.yml is platform-only test scaffolding (the
  // editorial-workflow spec's test-repo entrypoint) — the render hook never
  // emits it into `_site/admin/`, so a consumer has no rendered test config
  // to assert against. The editorial-workflow code path is still exercised
  // by cms-editorial-workflow.spec.js itself in the platform self-CI.

  // ── Editor capability invariants ─────────────────────────────────────
  //
  // These lock in *what an editor can do* per collection — create new
  // entries, delete existing ones, attach images, etc. If a future
  // config edit removes a capability by accident, these tests fail fast.

  for (const configPath of CONFIGS) {
    const label = path.relative(SITE_ROOT, configPath);

    test(`${label}: each content collection allows create + delete`, () => {
      const cfg = parseConfig(configPath);
      // Tags / Posts / Projects / Pages must all be folder collections
      // with create + delete explicitly true so editors get the full
      // CRUD affordances in the Decap UI. Spelling them out keeps the
      // intent visible in the YAML — defaults can shift between major
      // versions.
      //
      // #33 — a single-page consumer opts out of some/all base collections
      // via cms.base_collections. Assert the CRUD affordances only for the
      // base collections this consumer actually KEEPS (the rendered config
      // is the ground truth); skip entirely when it kept none. Never weakens
      // the check on a full consumer (all four present → all four asserted).
      const present = ["posts", "tags", "projects", "pages"].filter((name) =>
        cap.hasAdminCollection(SITE_ROOT, name),
      );
      test.skip(
        present.length === 0,
        "consumer opts out of ALL base collections via cms.base_collections — no base CRUD affordances to assert (#33)",
      );
      for (const name of present) {
        const chunk = findCollection(cfg, name);
        expect(chunk, `${name} collection must exist`).not.toBeNull();
        expect(chunk.folder, `${name} must be a folder collection`).toBeTruthy();
        expect(chunk.create, `${name} must set create: true`).toBe(true);
        expect(chunk.delete, `${name} must set delete: true`).toBe(true);
      }
    });

    test(`${label}: posts collection exposes title, date, body, tags, featured_image`, () => {
      skipUnlessCollection("posts");
      const posts = findCollection(parseConfig(configPath), "posts");
      const required = ["title", "date", "body", "tags", "featured_image", "featured_image_alt"];
      for (const f of [...required, "published"]) {
        expect(findField(posts, f), `posts.${f} field must exist`).not.toBeNull();
      }
      const featured = findField(posts, "featured_image");
      expect(featured.widget).toBe("image");
      // Opt-in alt text for the hero: optional, so a post without it keeps
      // the decorative alt="" (#657), and placed right under the image.
      const alt = findField(posts, "featured_image_alt");
      expect(alt.widget).toBe("string");
      expect(alt.required).toBe(false);
      const names = posts.fields.map((f) => f && f.name);
      expect(names.indexOf("featured_image_alt")).toBe(names.indexOf("featured_image") + 1);
    });

    test(`${label}: projects collection exposes a multi-image gallery`, () => {
      skipUnlessCollection("projects");
      const projects = findCollection(parseConfig(configPath), "projects");
      const images = findField(projects, "images");
      expect(images, "projects.images field must exist").not.toBeNull();
      // List widget with a nested image field — the standard Decap
      // recipe for "an ordered, repeatable image gallery" (drag-to-
      // reorder, individual remove). The nested field can be declared
      // singular (`field:`) or as a one-element `fields:` list.
      expect(images.widget).toBe("list");
      const nested = images.field ? [images.field] : images.fields || [];
      expect(
        nested.some((f) => f && f.widget === "image"),
        "projects.images must nest an image field",
      ).toBe(true);
    });

    test(`${label}: tags collection exposes name + description`, () => {
      skipUnlessCollection("tags");
      const tags = findCollection(parseConfig(configPath), "tags");
      expect(findField(tags, "name"), "tags.name must exist").not.toBeNull();
      expect(findField(tags, "description"), "tags.description must exist").not.toBeNull();
    });

    test(`${label}: pages collection exposes title, body, permalink, published`, () => {
      skipUnlessCollection("pages");
      const pages = findCollection(parseConfig(configPath), "pages");
      for (const f of ["title", "body", "permalink", "published"]) {
        expect(findField(pages, f), `pages.${f} must exist`).not.toBeNull();
      }
      // Permalink is now a string (editor-visible) rather than hidden,
      // since editors creating new pages need to set it.
      const permalink = findField(pages, "permalink");
      expect(permalink.widget).toBe("string");
    });

    // ── Audit finding #19: relation-widget creep ─────────────────────
    //
    // The Decap `relation` widget only picks from existing entries —
    // it disables inline creation and would break the auto_tag_pages
    // plugin's "manufacture an archive page for any string tag" loop.
    // We've never had a relation widget in this repo; the invariant
    // makes sure a future contributor doesn't slip one in (the
    // posts.tags-specific check above would only catch the tags
    // field).
    test(`${label}: no widget: relation appears anywhere in the config`, () => {
      const cfg = parseConfig(configPath);
      expect(
        JSON.stringify(cfg),
        "the relation widget is incompatible with the auto_tag_pages plugin (it requires every value to be a curated entry); use list/string instead",
      ).not.toContain('"widget":"relation"');
    });
  }

  // ── Audit finding #7: preview_path / permalink contract ─────────────
  //
  // Decap's "View on Live Site" button substitutes `{{slug}}` into the
  // collection's `preview_path` and opens the result. Jekyll renders
  // each entry at its `permalink:` template (`_config.yml`). When the
  // two diverge, the button 404s — invisible to a routine spec, very
  // visible to an editor mid-publish. This test rebuilds the URL Jekyll
  // would emit from `_config.yml` and asserts it matches preview_path
  // (with `{{slug}}` → a fixture slug).
  //
  // Pages are a special case: pages don't share a global Jekyll
  // permalink template (each entry sets its own front-matter
  // permalink). The contract is that pages.preview_path matches the
  // PER-ENTRY permalink convention enforced by admin/config.yml's
  // `pages.permalink.pattern` convention ("/pages/<slug>/"), with no default.

  function previewPathFor(cfg, collection) {
    const c = findCollection(cfg, collection);
    return c && c.preview_path != null ? String(c.preview_path) : null;
  }

  // The earlier "preview_path round-trips" test that lived here substituted
  // `{{slug}}` → "foo-bar" on Decap's side and `:slug` → "foo-bar" on
  // Jekyll's side and asserted equality. That passed tautologically because
  // it didn't model Decap's TWO-PASS expansion — for posts, the `slug:`
  // template runs first and fills `{{slug}}` in `preview_path` with the
  // FILE slug (`YYYY-MM-DD-foo-bar`), not the field slug. The real contract
  // (and the divergence between Decap and Jekyll for posts) is now modelled
  // properly in `e2e/cms-permalink-contract.spec.js`.

  test("pages.preview_path matches the permalink convention without a shared default", () => {
    skipUnlessCollection("pages");
    // Pages don't have a Jekyll-side global permalink template — each
    // page's front matter sets its own. The contract (#639): the field ships
    // NO shared default (it made every new page collide on one URL) and its
    // pattern rejects a bare "/pages/", while preview_path keeps the
    // /pages/<slug>/ convention so a path the pattern accepts and a
    // "View on Live Site" URL agree.
    const cfg = parseConfig(RENDERED_CONFIG);
    const previewPath = previewPathFor(cfg, "pages");
    expect(previewPath).not.toBeNull();

    const decapPreviewURL = previewPath.replace(/\{\{slug\}\}/g, "foo-bar");
    expect(decapPreviewURL).toBe("/pages/foo-bar/");

    const permalinkField = findField(findCollection(cfg, "pages"), "permalink");
    expect(permalinkField, "pages has a permalink field").toBeTruthy();
    expect(permalinkField.default, "a shared default collides new pages (#639)").toBeUndefined();
    const re = new RegExp(permalinkField.pattern[0]);
    expect(re.test("/pages/"), "bare /pages/ is rejected").toBe(false);
    expect(re.test(decapPreviewURL), "the preview URL shape is accepted").toBe(true);
  });
});

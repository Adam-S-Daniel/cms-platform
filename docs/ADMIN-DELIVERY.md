# Admin delivery: the gem-shipped Decap config

What this is: how the `/admin` Decap config is built — the gem-shipped
machinery under `theme/admin/`, the `:post_write` render hook that copies it
into `_site/admin` and renders `config.yml`, the site-owned collections seam,
the `base_collections` keep-list opt-out, and the `field_library` + `$ref`
reuse mechanism. Read this before touching `theme/admin/`, either render path
(`theme/lib/cms-platform-theme/decap_config_hook.rb` or
`scripts/render-decap-config.rb`), `theme/admin/field_library.yml`, or a
site's `admin/collections.site.yml` seam. See also the `admin-config-render`
skill.

This is also the doc that carries the two other gem-shipped-asset patterns
below — the favicon (#325) and the seeded 404 page (#326) — because it's the
one doc a change to `theme/**` is scoped to edit; neither is `/admin`
machinery, but both extend the same "gem ships a neutral, site-shadowable
default" pattern this file already documents for the logo.

## Admin delivery (gem-shipped, v0.1.4+) — the render hook, the seam, base_collections

The Decap admin (`/admin`) is the ~400-line invariant-heavy CMS config plus a
set of JS/HTML/CSS shells and the `reviews/` dashboards. Two facts drive the
whole design:

1. **The gem root is `theme/`** (the gemspec lives there). For the gem to ship
   the admin machinery, `admin/` had to live **under** the gem root, so it was
   relocated from the repo root to `theme/admin/` in **v0.1.4**. (RubyGems drops
   `..` paths and won't follow symlinks, so a sibling `admin/` couldn't be
   packaged.) The gemspec packages `admin/**/*` **minus** the site-owned seam and
   the build-generated files (`collections.site.yml`, `config.yml`,
   `config-local.yml`, `commit.json`) — via `Dir[] - Dir[]` array subtraction,
   because `Dir[]` has no `!` negation.

2. **Consumers stop vendoring `admin/`.** A consuming site deletes its vendored
   `admin/` and keeps **only** the seam `admin/collections.site.yml` (+
   `.example`). The down-sync path is a gem bump via `platform-bump` — since
   #242, Dependabot's `bundler` ecosystem carries an explicit `ignore` for the
   `cms-platform-theme` gem and never touches it (see `docs/SYNC.md`).
   `platform-drift-guard` was narrowed to **skills-only** when admin stopped
   being byte-guarded, and was deleted outright in v0.1.83 along with the skills
   mirror it was left guarding — nothing byte-compares a consumer's tree today.

**The render hook** (`theme/lib/cms-platform-theme/decap_config_hook.rb`, a
`:site, :post_write` Jekyll hook) does, at the end of every build:

- **Resolve machinery inputs from the gem** (`site.theme.root/admin`), falling
  back to a vendored `site.source/admin` (migration window + the platform's own
  e2e fixture). No-op if neither has a `config.base.yml`.
- **Copy the gem-resident machinery into `_site/admin`** — Jekyll won't, since
  the site tree no longer contains `admin/`. It copies depth-1 files + the
  `reviews/` subdir only (skipping `*.base.yml`, the seam, `README.md`). **If you
  add another subdirectory under `theme/admin/`, extend this copy AND its parity
  sibling `scripts/render-decap-config.rb`.**
- **Render `config.yml` AND `config-local.yml` from their `.base.yml`
  templates** by token-substituting the `window.CMS_*` identity
  (`{{CMS_REPO}}`, `{{CMS_OAUTH_BASE_URL}}`, `{{CMS_SITE_URL}}`,
  `{{CMS_DISPLAY_URL}}`, `{{CMS_LOGO_URL}}`) and **splicing the SITE-OWNED
  seam** `admin/collections.site.yml` at each template's own
  `# __SITE_COLLECTIONS__` marker — both `config.base.yml` and
  `config-local.base.yml` carry one, so a site's own collections reach LOCAL
  dev too, not just prod. The seam is read from the **SITE source**, never
  the gem. Before the splice, the seam's `$ref`s are expanded against the
  platform `field_library` (see "field_library + `$ref` reuse" below) — the
  base config itself stays TEXT and is spliced byte-for-byte as today.
- **Inject `window.CMS_*` globals** into the admin shells (`index*.html`) AND the
  reviews dashboards (`reviews/*.html`) AND the New mentions page
  (`media-search.html`, which reads `CMS_REPO`) — skipping a file only if it already
  *defines* the identity, not merely uses it.
  `CMS_REPO` / `CMS_SITE_ORIGIN` / `CMS_ADMIN_ORIGIN` (#517, `""` unless
  `cms.admin_origin` is set) / `CMS_APEX` / `CMS_OAUTH_BASE_URL` /
  `CMS_SITE_TITLE` are strings; **`CMS_SITE_GATE` (v0.1.96) is an OBJECT or
  `null`** — the site-level publish gate a site optionally declares as
  `cms.site_gate`, read by `admin/site-gate-banner.js`. It is the one global
  that must be serialised with `JSON.generate` rather than the `.inspect` the
  others use: Ruby's `Hash#inspect` emits `{"a"=>1}`, which is a JavaScript
  syntax error, and it lands *inside* the shell's `<script>` block — so
  getting it wrong takes the whole admin down rather than degrading. A site
  with no gate injects `null` and the banner is inert.
  **`CMS_PRODUCTION_BRANCH` (v0.1.107)** is a string again, but it is not
  read from `_config.yml`: it is `backend.branch` of the `config.yml` the
  render path has *just written*, read back with a real YAML parse — the
  branch the admin binds to when that file is served unpatched, i.e. from
  production. `deploy-preview.yml` later patches the SERVED copy to the PR
  head, and `admin/branch-binding-banner.js` compares the two to say, on a
  preview admin, which branch it is bound to (#412). Unreadable → `""`, and
  the banner stays inert rather than the build failing over an advisory
  value. Both paths `require "date"` explicitly for the parse's
  `permitted_classes` — Psych loads it lazily, and without the require the
  first call NameErrors into the rescue and injects `""` (measured on the
  CLI mirror while it was written).
- **Delete `*.base.yml`** from the output (the templates aren't published).

`scripts/render-decap-config.rb` is the **deploy-time CLI mirror** of the hook
(same copy + render + inject + cleanup; resolves the gem via
`Gem.loaded_specs['cms-platform-theme']`). The two are **parity-locked** by
`e2e/decap-config-render-parity.test.js` — keep the injected globals and the
`index*` / `reviews/*` / `media-search.html` globs **identical** in both, or the lint fails.

### In-editor content previews and Liquid (#726)

[preview-pane.js](../theme/admin/preview-pane.js) renders declared Markdown
fields through Decap's widget and safely renders allowed iframe blocks. It
does not evaluate Liquid or build the site. For a selected Markdown field
containing `{{` or `{%`, an in-flow note explains this limitation and directs
the editor to save and open the PR's deployed preview **when available** to
check the final page and site layout. Delimiters inside code examples also
show the note; this is a lexical reminder, not a Liquid parser.

The generic template for site-owned collections identifies itself as a
**content preview**: shared styling does not reproduce a consumer's actual
layout. The browser pane and the **Live Preview** button are not build-backed
Liquid previews. The existing build-backed route is the saved PR's deployed
preview, exposed through Decap's **Check for Preview** when a successful
`deploy/preview` status is available. The
[thin deploy-preview caller](../examples/site/.github/workflows/deploy-preview.yml)
builds PRs targeting `main`; a draft saved from a feature-branch preview admin
targets that feature branch and receives no separate deployment status (see
[Publishing UX, preview-only edits](PUBLISHING-UX.md#35-on-a-preview-the-website-is-the-wrong-noun)).
The note supplies no invented URL and promises no deployment for those drafts.

**Owner decision (2026-11-17):** this content preview is enough for Tools and
other site-owned collections; no build-backed in-editor preview is planned
([issue #726](https://github.com/Adam-S-Daniel/cms-platform/issues/726), closed).
The platform mitigation documents the boundary without executing Liquid in
the browser. [preview-pane.test.js](../e2e/preview-pane.test.js) covers neutral
Liquid variables and tags, renamed Markdown fields, unchanged widget input,
iframe rendering, and the generic-layout disclaimer in the required
`node-unit-lints` lane of [Self CI](../.github/workflows/self-ci.yml).

### Code block language initialization (#732)

The shipped Decap 3.15.1 bundle reproduces [the lost-language bug](https://github.com/Adam-S-Daniel/cms-platform/issues/732)
without platform scripts: a new Code Block starts with no language, choosing
Python colors the editor, but a Rich Text → Markdown → Rich Text round trip
writes a bare fence and restores Mode to `none`. The test-repo backend saves
the same bare fence. The upstream
[CodeControl initialization path](https://github.com/decaporg/decap-cms/blob/bc76c05a80ab70d6b5c7cdaafc7d10cf56939c02/packages/decap-cms-widget-code/src/CodeControl.js)
leaves `isLangInitialized` false when the initial language is empty; it then
mistakes the first user selection for initialization and suppresses `onChange`.

[code-block-language.js](../theme/admin/code-block-language.js), loaded after Decap in all three shells,
extends the stock code widget through `CMS.getWidget` / `CMS.registerWidget`.
It marks an empty-language editor component initialized after stock mounting,
so the first user selection reaches the unchanged Markdown serializer.
Standalone code fields and existing languages retain stock initialization;
preview, schema, map support and CodeMirror options remain intact. Registry
output keys `control` / `preview` must be removed before object registration,
because Decap spreads extra options over the derived component keys.
The platform-only [code-block-language.test.js](../e2e/code-block-language.test.js) runs in required
[Self CI](../.github/workflows/self-ci.yml)'s `node-unit-lints` lane. A pinned, offline test-repo browser
reproduction also verifies `python` survives both toggles and the saved file.
Recheck the stock reproduction when upgrading Decap before removing the shim.

The 34 pure-Node regressions can be rerun from `e2e/` without a site build or
server. The lifecycle model queues state updates as the pinned stock widget
does: mounting an existing language suppresses its initial notification, while
the fixed empty block emits its first user selection. A stock baseline test
reproduces the lost first selection. The tests also cover standalone fields and
widget metadata. An HTML parser checks active executable scripts and their
load order in every shell, with negative cases for comments, templates,
noscript, non-JavaScript types, disabled scripts, asynchronous loading and
unsafe deferred ordering. The offline pinned-bundle browser reproduction
separately checks the serializer and saved fence.

Before running the command, put the blocking sentinel executable first on
`PATH`; verify it recorded zero calls afterward:

```sh
unshare --user --map-current-user --pid --fork --mount-proc -- npx playwright test --config=playwright.unit.config.js code-block-language.test.js
```

**`write-commit-json.sh`** writes `_site/admin/commit.json` (the commit pill's
`fetch('commit.json')` resolves under `_site/admin/` now that admin is served
from there; CI deploys do this automatically — the script is for local dev).

### base_collections opt-out (v0.1.7)

`_config.yml` `cms.base_collections` is a **KEEP-LIST** of the platform's
built-in collections (`posts tags projects pages e2e`):

- **UNSET** → keep all (default, back-compat).
- `[]` → hide them all, so `/admin` shows ONLY the site's own collections.
- a subset → keep only those.

The renderers delete each unwanted top-level collection block by regex —
matched at **2-space indent**, through to the next top-level `- name:` or EOF;
nested fields are deeper-indented so they survive. **Spec-locked** by
`theme/spec/base_collections_filter_test.rb` (asserts nil keeps all, `[]` hides
all base collections but keeps site collections, partial keep works, survivors'
nested fields and a field literally named like a base collection are untouched,
output stays valid YAML). Used by single-page sites (jodidaniel.com).

### field_library + `$ref` reuse (#5 GOAL 2)

A site's seam `admin/collections.site.yml` can **reuse** platform-defined
field/widget defs instead of re-authoring them, by writing a `$ref` where a
field (or fields) would go:

```yaml
  - name: articles
    folder: _articles
    fields:
      - { name: title, label: Title, widget: string }   # inline still works
      - $ref: "#/field_library/body_markdown"            # → ONE field
      - $ref: "#/field_library/image_widget"             # → ONE field
      - $ref: "#/field_library/published_pair"           # → TWO fields (spliced)
```

- **The platform OWNS the library:** `theme/admin/field_library.yml` (ships in
  the gem next to `config.base.yml`, packaged by the `admin/**/*` glob). It
  defines `body_markdown` (markdown body, modes rich_text+raw), `published_pair`
  (the published + publish_date pair — a **list** of 2 fields), `date_widget`,
  `image_widget` (flat-public_folder contract), and `archived_pdf_fields`
  (private-archive file name + permission toggle + optional button label). The
  datetime `format:` token
  (`"YYYY-MM-DD HH:mm:ss ZZ"`) is copied **verbatim** from `config.base.yml`
  (the dayjs/INVALID-DATE cross-engine contract) — keep them in lockstep.
- **Resolved at RENDER time, in BOTH paths.** The shared resolver
  `theme/lib/cms-platform-theme/field_library.rb`
  (`CmsPlatformTheme::FieldLibrary`) is `require`d by **both** render paths and
  invoked identically — `expand_seam_text(raw, field_library_path)` — so they
  stay byte-in-lockstep. It parses the seam, replaces each
  `{"$ref" => "#/field_library/<name>"}` with a **deep copy** of the lib entry
  (single field → one item; list → spliced in place, 2-space list indent
  preserved), then re-emits YAML and splices at the marker. **Decap never sees a
  `$ref`** — it loads only fully-resolved field defs. An unknown / malformed
  `$ref` **fails HARD** (the render aborts; a `$ref` must never leak).
- **The base config stays TEXT.** This is a LOW-RISK increment: only the
  **seam** is YAML-round-tripped (and only when it actually contains a `$ref`).
  `config.base.yml` is byte-unchanged and still spliced verbatim, so every
  load-bearing comment + verbatim-asserted base line (posts.summary, the format
  token, media_folder/public_folder, preview_context) is preserved.
- **Backward-compatible.** A seam with **no** `$ref` (inline fields — the status
  quo, e.g. adamdaniel's notes, jodidaniel's collections) is returned UNCHANGED
  by `expand_seam_text` and spliced exactly as before — **byte-identical**
  renders. Proven by diffing the new vs origin/main render of jodidaniel's real
  inline `collections.site.yml`.
- **Spec-locked** by `theme/spec/field_library_resolution_test.rb` (the resolver:
  single + multi-field refs, deep-copy isolation, hard-fail on unknown/malformed)
  + `e2e/field-library-ref-render.test.js` (drives `render-decap-config.rb` on a
  `$ref` fixture → resolved output, no `$ref` leak, base unchanged, hard-fail,
  no-ref backward-compat). The `$ref`-render spec reads platform `scripts/` +
  `theme/` source, so it's registered in `PLATFORM_META_SPECS` (playwright.config.js).
- **OUT OF SCOPE / future work:** the full base-collection-override **deep-merge**
  (a site overriding/reordering a base collection's fields) is deferred. Today
  the seam is still **append-only** (collections are spliced after the base);
  `$ref` only delivers shared-field REUSE, not base override.

`archived_pdf_fields` is a list-valued ref, so a site opts in with one field
list item and receives `pdf_archive_file`, `pdf_public`, then `pdf_label` in
that order. The archive name stays optional and accepts only a `.pdf` suffix;
the publishing toggle stays optional and defaults to `false`. Its reusable copy
is deliberately site-neutral. The suffix pattern is written `[.]pdf$`,
equivalent to `\.pdf$` without carrying a backslash through the resolved seam's
replacement-string splice. `{{CMS_CURRENT_HOST}}` survives both render paths
inside labels and hints, then `site-hostname.js` replaces it with the
publishing destination (the host of the served config's `site_url`: the
canonical host on production from any access host, the preview host on a
preview, #533; see `theme/admin/README.md`) only inside Decap's own
`FieldLabel` and `ControlHint` nodes.
Authored content is outside that narrow mutation surface.

## Form-control ownership (Decap 3.15.1 source audit)

The three platform admin shells load Decap 3.15.1. Its
[published source map](https://unpkg.com/decap-cms@3.15.1/dist/decap-cms.js.map)
establishes these upstream owners:

- [`decap-cms-core/dist/esm/components/Editor/EditorControlPane/EditorControl.js`](https://unpkg.com/decap-cms@3.15.1/dist/decap-cms.js.map)
  generates the field ID and label's `htmlFor`; adjacent
  [`Widget.js`](https://unpkg.com/decap-cms@3.15.1/dist/decap-cms.js.map) passes
  `forID` to the widget.
- The posts `body` field uses `markdown` in
  [`theme/admin/config.base.yml`](../theme/admin/config.base.yml).
  [`decap-cms-widget-markdown/dist/esm/MarkdownControl/index.js`](https://unpkg.com/decap-cms@3.15.1/dist/decap-cms.js.map) renders
  `div.cms-editor-visual` without forwarding `forID`; its
  [`VisualEditor.js`](https://unpkg.com/decap-cms@3.15.1/dist/decap-cms.js.map)
  renders Slate's `Editable` without an ID or `aria-labelledby`. This explains
  the selected body label's missing target.
- [`node_modules/react-textarea-autosize/dist/react-textarea-autosize.browser.esm.js`](https://unpkg.com/decap-cms@3.15.1/dist/decap-cms.js.map)
  appends a hidden measurement textarea to `document.body`, with
  `tabindex="-1"` and `aria-hidden="true"`. It is a sizing helper, not an
  editor field.

This source audit does not reconstruct the owner's reported ten unmatched
labels or five anonymous textareas. The other nine label mappings and exact
helper count require the original DOM snapshot. Keep upstream fixes upstream;
do not patch the vendored bundle or add a generic label-repair observer.

The platform owns the rejection textarea in
[`theme/admin/reviews/index.html`](../theme/admin/reviews/index.html):
its visible label targets a unique per-run ID, it has `name="comment"`, and
only positive safe-integer run IDs enter the markup. The existing
[`e2e/reviews-dashboard-lint.test.js`](../e2e/reviews-dashboard-lint.test.js)
checks two simultaneous cards and malformed
IDs offline. The posts-list fixture checkbox in
[`theme/admin/posts-list-enhance.js`](../theme/admin/posts-list-enhance.js)
already has a native enclosing label.

## Draft media fallback: an unpublished upload still renders

`public_folder: /assets/images/uploads` is absolute, and Decap's
`isAbsolutePath` (`/^(?:[a-z]+:)?\/\/|^\//i`) hands an absolute value back
untouched, so right after an upload Decap renders
`<img src="/assets/images/uploads/<name>">` against the admin's own origin
instead of the draft blob it holds. Production does not have the file until the
post publishes: the Featured Image thumbnail, the preview pane and Live Preview
(`/preview/`, which renders the raw field and marked's raw body srcs) all showed
a broken image, while the preview-pr host, which serves the branch, did not.
The flat absolute path stays: it is the content contract above
`public_folder` in `config.base.yml`, locked by `e2e/cms-config.spec.js`.

`theme/admin/draft-media-fallback.js` repairs the image after it fails, never
before, so a published image costs nothing:

- **Detection.** A capture-phase `error` listener on `document`, and on each
  same-origin iframe's document (Decap's preview pane), attached from a
  capture-phase `load` listener. There is no DOM-walking MutationObserver (the
  Safari postmortem in `preview-bridge.js`). Only a same-origin `<img>` directly
  under the served config's `public_folder` is touched, once per original src
  (`data-draft-media-fallback`).
- **Source 1: the File this tab uploaded.** The script loads non-deferred
  before `decap-cms.js` in `index.html` and `index-local.html` and wraps
  `URL.createObjectURL`, which Decap's `AssetProxy` calls for every upload. A
  File matches when Decap's upload-name transform (`persistMedia`:
  `sanitizeSlug(file.name.toLowerCase(), config.slug)`, mirrored by
  `normalizeUploadName`) equals the image's basename. This covers an entry that
  was never saved.
- **Source 2: the entry's editorial branch.** `GET
  /repos/<repo>/contents/<media_folder>/<name>?ref=cms/<collection>/<slug>`
  (Decap's `branchFromContentKey`), `Accept: application/vnd.github.raw`, with
  the token Decap stores in `localStorage["decap-cms-user"]`; on a 404, the
  config's `backend.branch`. Collection and slug come from the editor route,
  or on `/preview/` from the bridge, whose payload now carries `slug` (re-sent
  once when a new entry's route gains it, because a new entry's `postSave`
  carries an empty slug). Skipped for `local_backend` and non-GitHub configs.
  The admin CSP already allows `connect-src https://api.github.com` and
  `img-src blob:`; `connect-src blob:` covers Decap's fetch of an uploaded image (#627).

Residual gap: with `slug.clean_accents: true` the name match strips accents with
Unicode NFD, where Decap uses the `diacritics` map, so letters NFD does not
decompose (ø, ß, ł) miss source 1 and fall through to source 2. Unit tests:
`e2e/draft-media-fallback.test.js` and `e2e/preview-bridge-payload.test.js`;
live: the pre-Save step in `e2e/cms-media-roundtrip.spec.js`. The other half of
the incident, a cached 404 outliving the publish, is in `docs/OPERATIONS.md`
§ "The production 404 page is never cacheable".

### The image picker is empty when the editor is the first route (#647)

Inside the editor, Decap's picker lists the DRAFT's copy of the media library
(`selectMediaFiles` reads `entryDraft.entry.mediaFiles`), filled from
`state.mediaLibrary.files` when the draft is built. On a tab whose first route
is `#/collections/<c>/new` or an entry with an open editorial draft, Decap
builds the draft before the library has loaded (`createEmptyDraft` reads state
before its own wait; `loadUnpublishedEntry` never waits), so the picker says
"No images found" until the tab visits the collection list. Re-loading the
library when the picker opens would not help: the picker never reads it.

`theme/admin/media-library-draft-sync.js` loads non-deferred before
`decap-cms.js` in all three shells and defines the Redux DevTools compose hook
Decap's store reads at bundle load. It holds a draft-creating action while the
library loads and adds the library's files to it, the way Decap's own
`loadEntry` waits. Unit tests: `e2e/media-library-draft-sync.test.js`; browser:
the #647 describe in `e2e/cms-editorial-workflow.spec.js`, which opens the
editor route directly.

## Media library tidy (#736): upload names, `.gitkeep`, and the image a deleted entry leaves

Three rough edges in Decap's media library, all in Decap core with no config
lever (decap-cms 3.15.1). Two are fixed by `theme/admin/media-library-tidy.js`
(non-deferred, before `decap-cms.js`, in `index.html` and `index-local.html`;
not in the stock-Decap rehearsal shell `index-test.html`); the third is a
decision, recorded here.

- **Trailing hyphen in an upload's name.** `Workshop Diagram (final).jpg` was
  stored as `workshop-diagram-final-.jpg`. `persistMedia` names the file
  `sanitizeSlug(file.name.toLowerCase(), config.slug)`; sanitizeSlug trims a
  leading or trailing replacement off the WHOLE string, which still ends in
  `.jpg`, so the `-` that `)` became is never seen. No `slug:` option helps
  (`sanitize_replacement: ""` also deletes the hyphens between words, and the
  options also name every post file). The shim trims leading and trailing
  non-letter/mark/digit characters off the part of the name before its last
  dot, on the File itself, in capture-phase `change` and `drop` listeners that
  run before Decap's `handlePersist`. It renames the File in place (an own
  `name` property), so `draft-media-fallback.js`, which matches uploads by File
  and Decap's name transform, sees the stored name. Existing files are not
  renamed.
- **`.gitkeep` as a tile.** Decap lists every blob in the media folder. The
  library is a virtualized grid, so hiding the tile in the DOM would leave a
  blank cell; the shim instead filters the listing in a `window.fetch` wrap: the
  GitHub `git/trees/<ref>:<dir>` answer (production) and decap-server's
  `getMedia` answer (`index-local.html`). Dotfiles are dropped; everything else
  passes through with the caller's own arguments.
- **A deleted entry's image stays in Media. Not fixed, on purpose.** An upload
  is not owned by an entry: the same file can be a featured image on two posts,
  an inline body image, a site hero or a Site Settings value, and Decap keeps no
  reference index. Deleting "the entry's images" with the entry would break any
  other page that uses one, with no undo short of a git revert. So there is no
  automatic delete. What the issue proposed as safe options are both feature
  work for the owner to schedule: a delete-time prompt that lists only images
  no other entry or data file references (needs a scan of every collection's
  content, not just the one entry), or an "unused" flag in the library built
  from the same scan. Until then an orphan costs repository bytes and a tile,
  and is removed by hand from the Media library (or by a PR). The delete-success
  toast is #649.

Tests: `e2e/media-library-tidy.test.js` (name trim through Decap's transform,
listing filters, the fetch wrap's pass-through, load order). The browser
behavior of the two listeners was also checked in Chromium (real `<input
type=file>` change and a synthetic drop); Firefox and WebKit were not.

## Admin focus after a route change, a Save or a Delete, and the skip link

Decap is hash-routed React: Enter on a list entry, Back, Save, Delete and a list
row's remove "x" unmount the element that had focus, so `document.activeElement`
becomes `<body>`. The next Tab then restarts near the top (after Back it landed on
"Search all"), and there was no skip link (UX round 3, ad-kbd K8 / jd-kbd F5; the
"Live Preview is last in Tab order" note, K10, is the same cause). `theme/admin/route-focus.js`
(all three shells, deferred, after `decap-cms.js`) adds a "Skip to content" link as the
first child of `<body>` and restores focus. Rules that keep it safe:

- **It acts only while focus is on `<body>` or null**, checked on every animation
  frame it polls and again right before it moves focus, so it never takes focus from
  another shim (the tags box refocuses its input; `validation-feedback.js` focuses the first
  invalid field three frames after a blocked Save, and route-focus waits six frames after a click).
  A key or pointer press cancels a pending move (the person took over); a click from script
  (`autosave-on-hide.js`) is ignored; a `#/search` route is left alone; nothing moves on page load.
- **Where focus goes** (verified on Decap 3.15.1): a list or other page, `main h1` (else `main`);
  a new entry, the first field in a `ControlContainer`; an existing entry, the toolbar's
  `ToolbarSectionBackLink` (the editor has no `main` or heading). The skip link goes to the
  first field of an existing entry instead. Emotion class-name substrings, same convention as
  `list-row-affordance.js`: a missing class means a silent no-op.
- **The skip link never follows its `href`** (a `#fragment` would change the route).

Tests: `e2e/route-focus.test.js` (vm sandbox, stubbed frames, in `PLATFORM_META_SPECS`),
`e2e/cms-route-focus.spec.js` (real Decap: Enter on an entry then Tab stays in the editor, Back
returns to the heading, the skip link, a keyboard Save), load order in `e2e/admin-shim-load-order.test.js`.

## Admin chrome stylesheets: one palette, one copy of each rule

Decap stays unthemed (`e2e/admin-theme-removed.test.js`); what the platform paints
over it, and its three standalone pages, share these files in `theme/admin/`
(shipped by the same whole-directory copy as the scripts, and byte-compared by
`e2e/admin-bundle-parity.js`):

| File | Linked from | Holds |
|---|---|---|
| `admin-tokens.css` | every shell and standalone page, first | the `--cms-ui-*` colors, type scale, spacing, radii and tap size, with a role table at the top. Dark values apply only under `html.cms-ui-page`, so the light-only Decap shells never darken. Scripts that still paint inline hex should move to these tokens. |
| `admin-chrome.css` | `index.html`, `index-local.html` | the floating Live Preview / Reviews links. Link it before `admin-mobile.css`, whose phone rules win on source order. |
| `admin-pages.css` | `media-search.html`, `reviews/*.html` | base type, buttons, cards, status pills, the dashboard frame, spinner and toast. The dashboards build cards from template strings, so their class names are a contract with the scripts and specs. |
| `admin-mobile.css`, `admin-notice-band.css` | the shells | the phone layer and the notice band, as below. |

A page keeps inline only its own layout. `e2e/admin-css-banned-patterns.test.js`
scans every `.css` here and every admin page's `<style>`, the dashboards included
(their old `body::before` glow was the banned fixed pseudo-element).

## Admin keyboard focus ring (UX round 3: ad-kbd K14, jd-kbd F11b)

Decap leaves buttons and links on the browser's default focus ring (computed
`outline: rgb(16,16,16) auto`), which vanishes on a dark fill such as "＋ Post",
and the collection sidebar's links are exactly as wide as their `overflow: auto`
`SidebarNavList`, so the ring was cut off at both sides. Section 0 of
`theme/admin/admin-mobile.css` (outside the `@media` block, so every width, and
already linked from all three shells and shipped in the gem to both consumers)
draws a two-tone `:focus-visible` ring under `#nc-root`: a white 2px outline with
a `#1d4ed8` shadow outside it, and for `SidebarNavList a` the same two tones kept
inside the link (outline offset -2px, inset shadow), since anything outside it is
clipped. Decap's dropdown menus (Publish now, Status, Account, Quick add) are
`overflow: hidden` with flush items, so `#nc-root [role="menuitem"]` gets the same
inside ring (UX round 4 triage package 2); it must stay after the general rule.
`:focus-visible` only, so a mouse click is unchanged. The floating links sit
outside `#nc-root` and get the same two tones from `admin-chrome.css`; the
standalone pages get a single 3px ring from `admin-pages.css`. Not covered: inputs
(Decap styles its own) and Decap's modal portals outside `#nc-root`. Test: `e2e/cms-admin-focus-ring.spec.js` (computed styles after
real Tab presses on a dark button, a sidebar link and the keyboard-opened Publish
menu's first item; a mouse click stays plain). It runs in CI on `chromium-desktop-3k`
(an `@admin-write` spec, selected by `self-fixture-e2e.yml`); no admin project uses
Firefox, so the Firefox pass is local only.

## Decap's toasts let taps through at 1100px and below (UX round 4 triage package 6: ad A4, jd F13)

Decap raises its toasts ("missed a required field", "Entry saved") in a react-toastify
container at `top-right`, fixed to the viewport, for 8 s. Since #766 pinned the phone
toolbar to the top, that container sat exactly on Publish and the avatar, so the retry
tap after a failed Publish landed on the toast. In the shipped 3.15.1 bundle no node sets
`pointer-events` (the container, toast, body and close button all compute `auto`), so
the last rule of `theme/admin/admin-mobile.css` sets `pointer-events: none` on
`[class*="Toastify__toast-container"]` at `max-width: 1100px` (inherited by the whole
subtree) and `auto` on its `[class*="Toastify__close-button"]`. A toast can then only be
dismissed by its close button or its timer; click-to-close and swipe-to-dismiss no longer
fire. Desktop is untouched. `validation-feedback.js` reads these nodes with
`querySelector` and closes a stale one with a script `.click()`, neither of which is
hit-tested. Not covered: Decap stacks a second identical toast on a second failure.
Test: `e2e/cms-admin-toast-passthrough.spec.js` (390x844: a hit test and a real click on
Publish and the avatar under a live toast, the close button still closes it, and the
rule is off above 1100px).

## Notices stay clear of Decap toasts ([#658](https://github.com/Adam-S-Daniel/cms-platform/issues/658))

On a page with a branch or coming-soon notice,
[notice-toast-clearance.js](../theme/admin/notice-toast-clearance.js)
measures the bottom of both in-flow notices as they appear, wrap, scroll, or
disappear. [admin-notice-band.css](../theme/admin/admin-notice-band.css) places Decap's
top-right toasts below that edge, with the existing halfway-down phone
position as a minimum; its 44px Dismiss target stays clear of the sticky
toolbar. The rule uses react-toastify names,
so an upstream rename leaves Decap's default layout in place.

Decap interpolates arbitrary save errors into one `ui.toast.onFailToPersist`
locale phrase. [validation-feedback.js](../theme/admin/validation-feedback.js)
therefore changes only the exact
English `Failed to persist entry: TypeError: Failed to fetch` toast body to
plain words. The message says the unsaved changes are still in the current
editor and asks for a connection check and retry before leaving; the fetch
error alone does not establish an image as the cause or promise recovery after
navigation. Other failures and locales retain Decap's copy. The change edits
only the body's text node, preserving its Dismiss button.

## The /admin logo is SITE-owned; the gem ships a neutral placeholder (#25)

The rule (issue #25): the /admin logo is SITE-OWNED and the gem ships only a
NEUTRAL placeholder. `theme/assets/images/logo.svg` is a wordless, brand-free
generic glyph — NEVER a specific site's mark (no "AD"/initials/wordmark). The
render hooks default `cms.logo_url` to `<url>/assets/images/logo.svg`, and a site
brands `/admin` by **shadowing** that gem asset with its own
`assets/images/logo.svg` (Jekyll site files win over same-path gem files) or by
setting `cms.logo_url`. The scaffolder seeds a "replace me" copy into every new
site. Locked by `theme/spec/neutral_logo_test.rb` (gem asset is wordless +
carries the override comment) and `e2e/scaffold-seeds-neutral-logo.test.js`
(scaffold output). Don't reintroduce a brand into the gem asset.

## Site favicon (gem-shipped, brand-free — issue #325)

The gem ships zero favicon references (no `<link rel="icon">` anywhere in
`theme/_layouts/`, no icon asset), so every consumer page carries no
declared icon and the browser falls back to an automatic same-origin
`GET /favicon.ico` — which 404s, on both consumers, on every page view.

**Same shadowing pattern as the `/admin` logo above**, applied to a page-level
asset instead of an admin-only one:

- **The gem ships a neutral, brand-free favicon**: `theme/assets/favicon.svg`
  — wordless, no initials/wordmark, carrying an override comment (mirrors
  `theme/assets/images/logo.svg`; locked by `theme/spec/neutral_favicon_test.rb`
  the same way `neutral_logo_test.rb` locks the logo).
- **A gem-owned, standalone include emits the `<link>` tag**:
  `theme/_includes/favicon.html`. It reads only `site.cms.favicon_url` (falls
  back to `<baseurl>/assets/favicon.svg` via `relative_url`, honoring an
  explicit override verbatim — same own-value-wins semantics as `cms.logo_url`
  in `decap_config_hook.rb`) and `site.baseurl`. Because it depends on nothing
  else `default.html` provides, it also works from a **site-owned layout with
  its own `<head>`** — just add:

  ```liquid
  {% include favicon.html %}
  ```

  inside that layout's `<head>`. This is the piece a single-page,
  custom-design consumer (jodidaniel.com's `home.html`) needs, since its
  layout never extends the gem's `default.html`.
- **`theme/_layouts/default.html`'s `<head>` includes it once**, which is
  sufficient coverage for every gem layout: `post.html`, `page.html`,
  `project.html`, `tag.html`, `canary.html`, and `preview.html` all declare
  `layout: default` in their own front matter, so they inherit it —
  `e2e/scaffold-seeds-favicon.test.js` asserts this is actually true (parses
  every non-`default.html` layout's front matter) rather than assuming it.
- **A site brands it by shadowing `assets/favicon.svg`** (Jekyll site files
  win over same-path gem files) or by setting `cms.favicon_url`. The
  scaffolder seeds a "replace me" copy at `assets/favicon.svg`, byte-derived
  from the gem asset so the two can't drift (`seedFavicon()` in
  `scaffold/create-site.js`, mirroring `seedLogo()`).
- **Fallback strategy, deliberately SVG-only**: once the `<link rel="icon">`
  tag is present, on-spec browsers stop the automatic `/favicon.ico` probe
  that was 404ing (that request only fires when the page declares no icon at
  all) — so the SVG-only asset already closes the reported gap for every
  currently-supported browser (Chromium/Firefox since ~2021, Safari 16.4+).
  We do NOT also ship an `.ico`/`.png` fallback, for the same reason the logo
  placeholder is SVG-only: it would be the only raster asset type the gem
  ships. A site that needs pre-2021-browser or platform-icon (e.g.
  `apple-touch-icon`) support can add those tags itself alongside the include.

**Locked by**: `theme/spec/neutral_favicon_test.rb` (gem asset is wordless,
square viewBox, carries the override comment) and
`e2e/scaffold-seeds-favicon.test.js` (scaffold output + neutrality + the
actual `<head>` emission — both the include's own content and its real
presence in `default.html`'s `<head>`, not just documented intent). Existing
consumers (adamdaniel.ai, jodidaniel.com) will not retroactively pick this
up — a `platform_ref` bump gets them the gem's `favicon.html` include and
`assets/favicon.svg` default automatically (nothing to change on their end for
the default to work), but the fix for jodidaniel.com's own `<head>`
(`_layouts/home.html`) is the one-line `{% include favicon.html %}` add above,
made in that repo.

## The scaffolder seeds `preview.md` + `404.html` (issue #23)

The scaffolder seeds both files, and it has to (issue #23). A consuming
site MUST expose `/preview/` (the admin "Live Preview" target) and a graceful
`404.html`, or the admin button dead-ends on a raw S3 404 and unknown URLs 404
ungracefully. The gem ships `theme/_layouts/preview.html` (the preview SHELL,
with the hidden post/page/project variants the admin `preview-bridge` streams
into; on load it posts `cms-preview-request` and the editor tab answers with
the entry it has open, so Live Preview renders a saved entry without another
Save, #646) + the admin scripts, but the consuming site must provide the `/preview/`
PAGE. `scaffold/create-site.js` seeds both (`SEED_PREVIEW` / `SEED_404`):
`preview.md` is **front-matter only** (`layout: preview`, `permalink: /preview/`,
`sitemap: false`) and carries **no front-matter `robots`** — the gem preview
layout HARDCODES `<meta name="robots" content="noindex, nofollow">`, so a
front-matter one would duplicate it (mirrors `adamdaniel.ai/preview.md`).
`404.html` rides the gem `default` layout (which DOES render `page.robots`), so
it carries `robots: "noindex,nofollow"` + `sitemap: false` + a home/blog link;
copy is generic (no site identity). The `e2e/fixture-site` carries both (it
represents a scaffolded site) and the platform lint
`e2e/scaffold-preview-and-404.test.js` asserts the contract: (a) scaffold
output, (b) fixture parity, (c) optional post-build proof that
`_site/preview/index.html` renders the `data-preview-root` shell +
`_site/404.html` exists (skips when no Jekyll toolchain — pure-fs self-CI
lanes). **Single-page-site caveat:** per-item *live* preview is limited for a
single-page bio (jodidaniel.com — no per-section route to drive the bridge);
the seeded `preview.md` still gives a working `/preview/` shell + the seeded
`404.html` a friendly not-found page.

## The admin host's own not-found page (#517)

`theme/admin/not-found.html` is not the site's 404. It is what a site that
serves its editor from its own origin (`AdminDomainName`, see
`docs/ADMIN-AUTH-SECURITY.md`) answers every miss on that host with, so it
shares an origin with the editor's tokens: plain HTML, no script, no style
attribute, one inline `<style>` that loads nothing (no `url()`, no `@import`), no
external resource, no layout or include, and no `window.CMS_*` injection (the
render paths only touch `index*.html`, `reviews/*.html` and `media-search.html`).
`theme/spec/admin_not_found_page_test.rb` parses it against an allowlist.

## Seeded 404 page: self-contained and neutral, not gem-styled (issue #326)

`404.html` is, and always was, **site-owned** — the scaffolder seeds it
(`SEED_404` in `scaffold/create-site.js`), but a consuming site's own repo
commits and can freely edit its own copy. What changed in #326 is the LOOK the
*seed* ships with.

**The problem the redesign fixes**: the old seed carried `layout: default`, so
its look came from the gem's `default` layout + `assets/css/main.css` — the
"Cobalt Thermal" dark, monospace-accented design that IS adamdaniel.ai's whole
site. That's invisible on adamdaniel.ai (it's the same look everywhere) and
jarring on a consumer with its own design system (jodidaniel.com's light
blue-gradient, Raleway/Source-Sans bio) whose 404 page was the ONLY gem-styled
surface left in a visitor's path — two independent testers flagged it
unprompted as reading like a different project. This is a **platform pattern
problem**: every future design-custom consumer inherits the same brand break
from the seed, not just this one site.

**The fix**: the seeded `404.html` now carries **no `layout:` field at all**.
It is its own complete, self-contained `<!DOCTYPE html>` document — no
dependence on `default.html`, no `{% include header.html %}` /
`{% include footer.html %}`, no `assets/css/main.css` — with its own minimal,
neutral, system-font inline `<style>`. Brandability is a SMALL, explicit
surface: a `:root { --nf-bg; --nf-fg; --nf-muted; --nf-accent; --nf-font; }`
block at the top of that `<style>` a site can retune (in its own committed
copy — there's no gem asset to shadow here, since 404.html was never
gem-owned) without needing to redesign the whole page. The defaults are
neutral enough to sit acceptably next to either the gem's own look or a fully
custom one.

**LOCKED regardless of any future restyle** (`e2e/scaffold-preview-and-404.test.js`
enforces every one of these):

- `permalink: /404.html` (the correct-HTTP-404 contract — unchanged),
- `robots: "noindex,nofollow"` + `sitemap: false` — and since no layout
  renders `page.robots` for this page anymore, it emits its own
  `<meta name="robots" content="{{ page.robots }}">` directly,
- a working link home (`{{ '/' | relative_url }}`),
- generic, site-agnostic copy (no site identity baked into the seed).

The lint also now asserts the *shape* of the redesign itself, not just the
locked bits: the seed has NO `layout:` field (self-contained), is a full
`<!DOCTYPE html>…</html>` document, does not reference
`assets/css/main.css` or the gem header/footer includes, and exposes at least
a few `--*` CSS custom properties. `e2e/fixture-site/404.html` is kept
byte-identical to the scaffolder's own output (assertion (b) in that spec).

As a byproduct, the redesign also dropped a dead "browse the blog" link the
old seed carried unconditionally — a single-page-bio consumer with no `_posts/`
had a 404 page linking to a blog index that itself 404s (the same class of bug
`header.html`'s conditional Blog nav link exists to avoid — see the comment
there).

**Existing consumers do not retroactively pick this up.** `404.html` is
site-owned and already committed in both adamdaniel.ai and jodidaniel.com; a
`platform_ref` bump changes nothing about it, because the scaffolder only runs
once, at site creation. A site that wants the new neutral shape has to copy
the new `SEED_404` template (or hand-author an equivalent) into its own
`404.html` itself. For jodidaniel.com specifically, this is a low-risk,
high-value adopt: replace its `404.html` body with the new self-contained
template (adjusting `--nf-*` to its own palette if desired) in a normal PR —
nothing else in the seeding contract changes, and the render-neutral check in
"Approving `regression-review` on a render-neutral PR" above does not apply
here (`404.html` is not under `theme/`, so that specific gate is irrelevant;
the PR will still go through the ordinary visual-regression lane like any
other content change).

## Words we use

A site owner meets the word "media" in three places, and it must mean one thing.
Three terms, each with one meaning:

| Say | It is | Where it comes from |
| --- | --- | --- |
| **Images & files** | The library of uploaded pictures and files: Decap's top-nav tab, the library window, the picker buttons. | Decap's built-in "Media", relabeled by `media-library-labels.js` (a locale override: it merges three phrases over `CMS.getLocale('en')` and re-registers it). |
| The site's own collection name | The site's articles, talks or press: its label in `admin/collections.site.yml` (for example "Press and talks"). | Each site repo. |
| **New mentions** | The page that finds new items about the owner on the web, to add to the site (`/admin/media-search.html`, kept as a file name and URL). | `media-search.html`, `media-search.js`, `media-search-nav-link.js`. |

The rule: no `label`, `label_singular` or `hint` in `config.base.yml` or
`collections.site.yml.example`, no visible text or `aria-label`, `title`,
`placeholder` or `alt` in `theme/admin/*.html`, and no label string in the nav-link and
relabel scripts, contains "media" as a standalone word ("social media" is the one
allowed phrase). File names, URLs, collection names and code identifiers keep
the word. `e2e/admin-plain-names.test.js` enforces it with
`e2e/plain-names-lint.js`, which a site repo can call on its own collections:

```js
const { checkCollectionsYaml } = require("./.cms-platform/e2e/plain-names-lint");
const bad = checkCollectionsYaml(fs.readFileSync("admin/collections.site.yml", "utf8"));
expect(bad, bad.join("\n")).toEqual([]);
```

## New mentions page (`/admin/media-search.html`)

The site owner's page for deciding which finds from the weekly search for new mentions go
on the site. `media-search.html` is the shell; `media-search.js` holds the logic
(pure functions on `window.MediaSearch`, unit-tested by
`e2e/media-search.test.js`); `media-search-nav-link.js` adds the header link
(production shell only). Results are read, and decisions written, through the
GitHub REST API with the editor's session token (`decap-cms-user`). Where they
live is the `DATA_SOURCE` block at the top of `media-search.js`: today
`findings.json` and `decisions.json` on the `persistent/media-search` branch of
`CMS_REPO`. "Add to site" opens the same draft `scripts/media_discovery/github_api.py`
`open_entry_pr` does (branch `cms/<collection>/<slug>`, `Create Media “slug”` pull
request, labels `decap-cms/pending_review` + `media-discovery`, the dedupe marker
first in the body), so it appears in the editor's Workflow list. Keep
`normalizeUrl` and `safeMd` in step with `domains.py` and `render.py`.

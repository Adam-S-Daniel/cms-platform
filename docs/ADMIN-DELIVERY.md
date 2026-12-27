# Admin delivery: the gem-shipped Decap config

How `/admin` is built: the gem-shipped machinery under `theme/admin/`, the
render paths that copy it into `_site/admin` and render `config.yml`, the
site-owned collections seam, the `base_collections` opt-out and
`field_library` `$ref` reuse. Read this before touching `theme/admin/`, either
render path (`theme/lib/cms-platform-theme/decap_config_hook.rb`,
`scripts/render-decap-config.rb`), `theme/admin/field_library.yml`, or a
site's `admin/collections.site.yml`. See also the `admin-config-render` skill.

It also holds the other "gem ships a neutral, site-shadowable default"
patterns: the logo (#25), the favicon (#325) and the seeded 404 page (#326).

Contents:

- [Admin delivery (gem-shipped, v0.1.4+)](#admin-delivery-gem-shipped-v014--the-render-hook-the-seam-base_collections)
- [Form-control ownership](#form-control-ownership-decap-3151-source-audit)
- [Draft media fallback](#draft-media-fallback-an-unpublished-upload-still-renders)
- [Media library tidy (#736)](#media-library-tidy-736-upload-names-gitkeep-and-the-image-a-deleted-entry-leaves)
- [Admin focus after a route change](#admin-focus-after-a-route-change-a-save-or-a-delete-and-the-skip-link)
- [Admin keyboard focus ring](#admin-keyboard-focus-ring-ux-round-3-ad-kbd-k14-jd-kbd-f11b)
- [Decap's toasts let taps through](#decaps-toasts-let-taps-through-at-1100px-and-below-ux-round-4-triage-package-6-ad-a4-jd-f13)
- [Notices stay clear of Decap toasts (#658)](#notices-stay-clear-of-decap-toasts-658)
- [The /admin logo (#25)](#the-admin-logo-is-site-owned-the-gem-ships-a-neutral-placeholder-25)
- [Site favicon (#325)](#site-favicon-gem-shipped-brand-free--issue-325)
- [The scaffolder seeds `preview.md` + `404.html` (#23)](#the-scaffolder-seeds-previewmd--404html-issue-23)
- [The admin host's own not-found page (#517)](#the-admin-hosts-own-not-found-page-517)
- [Seeded 404 page (#326)](#seeded-404-page-self-contained-and-neutral-not-gem-styled-issue-326)
- [Words we use](#words-we-use)
- [New mentions page](#new-mentions-page-adminmedia-searchhtml)

## Admin delivery (gem-shipped, v0.1.4+) — the render hook, the seam, base_collections

`/admin` is the invariant-heavy Decap config plus JS/HTML/CSS shells and the
`reviews/` dashboards.

- **The gem root is `theme/`**, so `admin/` lives at `theme/admin/` (RubyGems
  drops `..` paths and won't follow symlinks). The gemspec packages
  `admin/**/*` minus the seam and the build outputs (`collections.site.yml`,
  `config.yml`, `config-local.yml`, `commit.json`) by `Dir[] - Dir[]`
  subtraction, since `Dir[]` has no `!` negation.
- **Consumers do not vendor `admin/`.** A site keeps only
  `admin/collections.site.yml` (+ `.example`). Updates arrive as a gem bump
  through `platform-bump`; Dependabot `ignore`s the `cms-platform-theme` gem
  (#242, `docs/SYNC.md`). Nothing byte-compares a consumer's tree.

**The render hook** (`decap_config_hook.rb`, a `:site, :post_write` Jekyll
hook) does, after every build:

- **Resolve inputs from the gem** (`site.theme.root/admin`), falling back to a
  vendored `site.source/admin` (the platform's own e2e fixture). No-op if
  neither has a `config.base.yml`.
- **Copy the machinery into `_site/admin`**: depth-1 files plus the `reviews/`,
  `analytics/` (the analytics page, `docs/SITE-ANALYTICS.md`) and `vendor/` (the Decap
  bundle, #1197) subdirs only, skipping `*.base.yml`, the seam, its `.example` and
  `README.md`. **A new subdirectory under `theme/admin/` must be added to this
  copy AND to `scripts/render-decap-config.rb`.**
- **Render `config.yml` and `config-local.yml` from their `.base.yml`
  templates** by token substitution (`{{CMS_REPO}}`, `{{CMS_OAUTH_BASE_URL}}`,
  `{{CMS_SITE_URL}}`, `{{CMS_DISPLAY_URL}}`, `{{CMS_LOGO_URL}}`), splicing the
  site's seam at each template's `# __SITE_COLLECTIONS__` marker (both
  templates carry one, so site collections reach local dev too). The seam is
  read from the SITE source, never the gem; its `$ref`s are expanded first
  (see [field_library + `$ref` reuse](#field_library--ref-reuse-5-goal-2)).
  The base config stays text, spliced byte-for-byte.
- **Write `window.CMS_*` globals** to `admin/cms-globals.js`, which
  `index*.html`, `reviews/*.html` and `media-search.html` each load as their
  first `<script src>` (#1197; until then they were spliced into each shell as
  an inline `<script>`, which the admin Content-Security-Policy would block):
  - Strings, via `.inspect`: `CMS_REPO`, `CMS_SITE_ORIGIN`,
    `CMS_ADMIN_ORIGIN` (#517, `""` unless `cms.admin_origin` is set),
    `CMS_APEX`, `CMS_OAUTH_BASE_URL`, `CMS_SITE_TITLE`.
  - **`CMS_SITE_GATE`** (v0.1.96): the `cms.site_gate` object or `null`, read
    by `site-gate-banner.js`. **Serialize with `JSON.generate`, never
    `.inspect`**: `Hash#inspect` emits `{"a"=>1}`, a JavaScript syntax error
    inside the shell's `<script>`, which takes the whole admin down.
  - **`CMS_CROSS_POST`**: a JSON array of the keys of the site's top-level
    `cross_post.profiles` (`[]` when unset), read by
    `branch-binding-banner.js`.
  - **`CMS_MEDIA_SEARCH`**: `true` only when the site has
    `.github/media-discovery.yml` (it runs the weekly search,
    `docs/MEDIA-DISCOVERY.md`). The "New mentions" nav item
    (`media-search-nav-link.js`) and its page (`media-search.js`, which
    otherwise goes back to `/admin/`) appear only then.
  - **`CMS_MEDIA_ORDER_BY`** (#1178): the front matter key the site orders
    its media by, newest first, read from `collections.media.order_by` in
    `.github/media-discovery.yml` by `media_order.rb` (shared by both
    paths); `""` when unset, unreadable or not a plain key. When set,
    `media-search.js` adds a find with that date, no `weight`, a slug with
    no number prefix, and touches no other file.
  - **`CMS_PDF_ARCHIVE`**: `true` only when `cms.pdf_archive` in `_config.yml` is a
    mapping (automatic private PDF capture, `docs/MEDIA-ARCHIVE.md`, "Automatic
    capture"); `pdf-archive-status.js` shows its status line under the Archived PDF
    field only then.
  - **`CMS_ANALYTICS_API_URL`**: the origin in `cms.analytics.api_url`, or `""` when
    unset or not a bare https origin. `analytics-nav-link.js` shows the Analytics link
    only when it is set, and `analytics/analytics.js` calls it
    (`docs/SITE-ANALYTICS.md`).
  - **`CMS_PRODUCTION_BRANCH`** (v0.1.107): `backend.branch` read back, with a
    real YAML parse, from the `config.yml` just written, i.e. the branch
    production binds to. `deploy-preview.yml` patches the served copy to the
    PR head, and `branch-binding-banner.js` compares the two (#412).
    Unreadable gives `""` and an inert banner. Both paths `require "date"`
    explicitly for the parse's `permitted_classes`: Psych loads it lazily, and
    without it the first call NameErrors into the rescue and injects `""`.
- **Delete `*.base.yml`** from the output.

`scripts/render-decap-config.rb` is the **deploy-time CLI mirror** (same copy,
render, inject and cleanup; finds the gem via
`Gem.loaded_specs['cms-platform-theme']`). `e2e/decap-config-render-parity.test.js`
fails unless the injected globals, the `cms-globals.js` write and the
`vendor/` copy are **identical** in both.

### In-editor content previews and Liquid (#726)

[preview-pane.js](../theme/admin/preview-pane.js) renders declared Markdown
fields through Decap's widget and safely renders allowed iframe blocks. It
does not evaluate Liquid or build the site: a selected Markdown field
containing `{{` or `{%` (code examples included; a lexical check, not a
parser) shows a note sending the editor to the PR's deployed preview, **when
available**. The generic site-collection template calls itself a **content
preview**; neither it nor **Live Preview** reproduces a consumer's layout.

The build-backed route is the saved PR's deployed preview, via Decap's
**Check for Preview** once a successful `deploy/preview` status exists. The
[thin deploy-preview caller](../examples/site/.github/workflows/deploy-preview.yml)
builds PRs targeting `main` only, so a draft saved from a feature-branch
preview admin gets no deployment (see
[Publishing UX, preview-only edits](PUBLISHING-UX.md#35-on-a-preview-the-website-is-the-wrong-noun));
the note invents no URL for it.

**Owner decision (2026-11-17):** no build-backed in-editor preview is planned
([#726](https://github.com/Adam-S-Daniel/cms-platform/issues/726), closed).
[preview-pane.test.js](../e2e/preview-pane.test.js) covers Liquid variables
and tags, renamed Markdown fields, unchanged widget input, iframe rendering
and the disclaimer, in the required `node-unit-lints` lane of
[Self CI](../.github/workflows/self-ci.yml).

### Code block language initialization (#732)

Stock Decap 3.15.1 (audited on 3.15.1; shells now pin 3.17.3) loses a new Code Block's first language choice
([#732](https://github.com/Adam-S-Daniel/cms-platform/issues/732)): a
Rich Text → Markdown → Rich Text round trip writes a bare fence and resets
Mode to `none`. Upstream
[CodeControl](https://github.com/decaporg/decap-cms/blob/bc76c05a80ab70d6b5c7cdaafc7d10cf56939c02/packages/decap-cms-widget-code/src/CodeControl.js)
leaves `isLangInitialized` false for an empty language, then mistakes the
first user selection for initialization and suppresses `onChange`.

[code-block-language.js](../theme/admin/code-block-language.js), loaded after
Decap in all three shells, re-registers the stock code widget
(`CMS.getWidget` / `CMS.registerWidget`) and marks an empty-language editor
component initialized after mounting, so the first selection reaches the
serializer. Standalone code fields and existing languages keep stock
behavior. Strip the registry's `control` / `preview` keys before object
registration: Decap spreads extra options over the derived component keys.
**Re-check the stock reproduction when upgrading Decap before removing the
shim.**

[code-block-language.test.js](../e2e/code-block-language.test.js)
(platform-only, required `node-unit-lints`) is pure Node: a lifecycle model
of the stock widget (including a baseline that reproduces the bug),
standalone fields, widget metadata, and an HTML-parser check of script load
order in every shell. Run it from `e2e/` with a blocking sentinel first on
`PATH`, and confirm the sentinel recorded zero calls:

```sh
unshare --user --map-current-user --pid --fork --mount-proc -- npx playwright test --config=playwright.unit.config.js code-block-language.test.js
```

### Position in the list: the `position` widget (#1179)

A collection the site lists by `weight` used to ask the editor to type an
order number, which nothing kept unique and which meant nothing without the
neighbors' numbers
([#1179](https://github.com/Adam-S-Daniel/cms-platform/issues/1179)).
[position-widget.js](../theme/admin/position-widget.js), loaded after Decap
in all three shells, registers a `position` widget a site opts into from its
seam:

```yaml
- { name: weight, label: "Position in the list", widget: position, label_field: title }
```

- **What it shows.** The collection's other items in site order (weight,
  then file name; items with no number last), each by `label_field`, with
  the edited item highlighted and two 44 px buttons, Move up and Move down,
  labeled for screen readers ("Move up, now 3 of 7") and announced after a
  move. A new item starts at the bottom. Optional `group_field` limits the
  list to items sharing that field's value.
- **What it stores.** A number in the same key, so layouts keep
  `sort: 'weight'`. A move writes the midpoint between the new neighbors;
  the top, the first value minus 1; the bottom, the last plus 1. Only the
  edited file changes. Fractions round-trip through Decap's front-matter
  serializer (`weight: 2.5` saves and reopens in place).
- **No collisions.** `isValid` refuses a save while another item has the
  same number. Two neighbors sharing a number (old data or a hand edit) are
  skipped, with a plain note naming both, so a move lands on the nearest
  free place.
- **Where the list comes from.** Decap's own `query` prop (its entry list
  for the collection, from whichever backend is configured, `test-repo`
  included), never a GitHub request of its own. A failed load says "Could
  not load the list; the position is unchanged." and saves only the stored
  value.
- **Untrusted text.** Titles reach the page as React text children only;
  no HTML is built from them.
- **Limits.** The edited row shows the title as last loaded (or "This
  item" for a new one): the widget re-renders on its own value, not on
  keystrokes in the Title field. A site with no `position` field, or with
  `base_collections: []`, is unaffected: the script only registers the
  widget.

Tests: [position-widget.test.js](../e2e/position-widget.test.js)
(platform-only vm test of the math and the save gate, required
`node-unit-lints`), [cms-position-widget.spec.js](../e2e/cms-position-widget.spec.js)
(`@lane: local`, the real Decap bundle on `index-test.html` with a `ranked`
collection appended to the test config: move, save one file, rebuilt order,
fraction round trip, equal neighbors, a refused collision, a new item, a
failed load), and an iPhone-size check in
[cms-mobile-layout.spec.js](../e2e/cms-mobile-layout.spec.js) (no sideways
scroll at 393 px, 44 px buttons, nothing `position: fixed`).

**`scripts/write-commit-json.sh`** writes `_site/admin/commit.json`, which the
commit pill fetches. CI deploys do this; the script is for local dev.

### base_collections opt-out (v0.1.7)

`_config.yml` `cms.base_collections` is a **KEEP-LIST** of the built-in
collections (`posts tags projects pages e2e`): unset keeps all; `[]` hides
all (only site collections show; jodidaniel.com); a subset keeps those.

Both renderers delete each unwanted block by regex at **2-space indent**,
through to the next top-level `- name:` or EOF; deeper-indented nested fields
survive. Locked by `theme/spec/base_collections_filter_test.rb` (unset, `[]`,
partial, nested fields and a field named like a base collection untouched,
valid YAML out).

### field_library + `$ref` reuse (#5 GOAL 2)

A seam can reuse platform field defs by writing a `$ref` where a field goes:

```yaml
  - name: articles
    folder: _articles
    fields:
      - { name: title, label: Title, widget: string }   # inline still works
      - $ref: "#/field_library/body_markdown"            # → ONE field
      - $ref: "#/field_library/image_widget"             # → ONE field
      - $ref: "#/field_library/published_pair"           # → TWO fields (spliced)
```

- **The platform owns the library**, `theme/admin/field_library.yml`:
  `body_markdown` (modes rich_text+raw), `published_pair` (published +
  publish_date, a list of 2), `date_widget`, `image_widget` (flat
  `public_folder` contract) and `archived_pdf_fields`. The datetime `format:`
  (`"YYYY-MM-DD HH:mm:ss ZZ"`) is copied verbatim from `config.base.yml` (the
  dayjs/INVALID-DATE cross-engine contract); keep them in lockstep.
- **Resolved at render time, identically in both paths**:
  `CmsPlatformTheme::FieldLibrary.expand_seam_text(raw, field_library_path)`
  (`theme/lib/cms-platform-theme/field_library.rb`) replaces each `$ref` with
  a deep copy (a single def becomes one item, a list is spliced in place) and
  re-emits YAML. **Decap never sees a `$ref`**; an unknown or malformed one
  **fails the render**.
- **Only the seam is round-tripped**, and only when it contains a `$ref`. A
  seam without one is spliced byte-identically; `config.base.yml` is never
  parsed, so its load-bearing comments and verbatim-asserted lines survive.
- **Locked by** `theme/spec/field_library_resolution_test.rb` (the resolver)
  and `e2e/field-library-ref-render.test.js` (drives
  `render-decap-config.rb`: resolved output, no leak, base unchanged,
  hard-fail, no-ref compat; in `PLATFORM_META_SPECS` because it reads
  platform `scripts/` and `theme/`).
- **Not supported:** overriding or reordering a base collection's fields. The
  seam is append-only.

`archived_pdf_fields` is list-valued: one item yields `pdf_archive_file`,
`pdf_public`, `pdf_label`, in that order. The archive name is optional and
accepts only a `.pdf` suffix, written `[.]pdf$` so no backslash passes
through the splice's replacement string; the toggle is optional, default
`false`. `{{CMS_CURRENT_HOST}}` survives both render paths in labels and
hints; `site-hostname.js` replaces it with the host of the served config's
`site_url` (#533; `theme/admin/README.md`), only inside Decap's `FieldLabel`
and `ControlHint` nodes, never in authored content.

## Form-control ownership (Decap 3.15.1 source audit)

From Decap 3.15.1's (audited there; shells now pin 3.17.3)
[published source map](https://unpkg.com/decap-cms@3.15.1/dist/decap-cms.js.map):

- `decap-cms-core/.../EditorControlPane/EditorControl.js` generates the field
  ID and the label's `htmlFor`; `Widget.js` passes `forID` to the widget.
- The posts `body` field
  ([`config.base.yml`](../theme/admin/config.base.yml)) uses `markdown`, whose
  `MarkdownControl/index.js` renders `div.cms-editor-visual` without `forID`,
  and `VisualEditor.js` renders Slate's `Editable` with no ID or
  `aria-labelledby`: the body label has no target.
- `react-textarea-autosize` appends a hidden sizing textarea to
  `document.body` (`tabindex="-1"`, `aria-hidden="true"`), not an editor field.

The audit does not account for all ten unmatched labels or five anonymous
textareas the owner reported; that needs the original DOM snapshot. **Keep
upstream fixes upstream**: do not patch the vendored bundle or add a generic
label-repair observer.

Platform-owned controls: the rejection textarea in
[`theme/admin/reviews/index.html`](../theme/admin/reviews/index.html) has a
label targeting a unique per-run ID, `name="comment"`, and admits only
positive safe-integer run IDs
([`e2e/reviews-dashboard-lint.test.js`](../e2e/reviews-dashboard-lint.test.js));
the fixture checkbox in
[`theme/admin/posts-list-enhance.js`](../theme/admin/posts-list-enhance.js) has
a native enclosing label.

## Draft media fallback: an unpublished upload still renders

`public_folder: /assets/images/uploads` is absolute (the content contract,
locked by `e2e/cms-config.spec.js`; keep it), and Decap's `isAbsolutePath`
returns absolute values untouched, so a fresh upload renders as
`<img src="/assets/images/uploads/<name>">` against the admin origin. Until the
post publishes, production has no such file: the Featured Image thumbnail,
preview pane and Live Preview (`/preview/`) showed a broken image.

`theme/admin/draft-media-fallback.js` repairs an image only after it fails, so
a published image costs nothing:

- **Detection.** Capture-phase `error` listeners on `document` and on each
  same-origin iframe document (attached from a capture-phase `load`). No
  DOM-walking MutationObserver (the Safari postmortem in `preview-bridge.js`).
  Only a same-origin `<img>` directly under the served `public_folder` is
  touched, once per original src (`data-draft-media-fallback`).
- **Source 1: the File this tab uploaded.** Loaded non-deferred before
  `decap-cms.js` in `index.html` and `index-local.html`, it wraps
  `URL.createObjectURL` (Decap's `AssetProxy` calls it per upload). A File
  matches when Decap's upload-name transform
  (`sanitizeSlug(file.name.toLowerCase(), config.slug)`, mirrored by
  `normalizeUploadName`) equals the image's basename. Covers never-saved
  entries.
- **Source 2: the entry's editorial branch.** `GET
  /repos/<repo>/contents/<media_folder>/<name>?ref=cms/<collection>/<slug>`
  (`Accept: application/vnd.github.raw`, the token in
  `localStorage["decap-cms-user"]`), then `backend.branch` on a 404.
  Collection and slug come from the editor route, or on `/preview/` from the
  bridge payload's `slug` (re-sent once a new entry's route gains one).
  Skipped for `local_backend` and non-GitHub configs. Needs the admin CSP's
  `connect-src https://api.github.com`, `img-src blob:` and `connect-src
  blob:` (#627).

Known gap: with `slug.clean_accents: true`, NFD-based matching misses letters
NFD does not decompose (ø, ß, ł); those fall through to source 2. Tests:
`e2e/draft-media-fallback.test.js`, `e2e/preview-bridge-payload.test.js`, and
the pre-Save step of `e2e/cms-media-roundtrip.spec.js`. The cached-404 half of
the incident: `docs/OPERATIONS.md` § "The production 404 page is never
cacheable".

### The image picker is empty when the editor is the first route (#647)

Decap's picker lists the draft's copy of the library
(`entryDraft.entry.mediaFiles`), filled from `state.mediaLibrary.files` when
the draft is built. When a tab opens straight onto `#/collections/<c>/new` or
an entry with an open editorial draft, the draft is built before the library
loads, so the picker says "No images found". Reloading the library on open
would not help: the picker never reads it.

`theme/admin/media-library-draft-sync.js` (non-deferred, before
`decap-cms.js`, all three shells) defines the Redux DevTools compose hook
Decap's store reads at load, holds a draft-creating action until the library
loads, and adds its files, as Decap's own `loadEntry` does. Tests:
`e2e/media-library-draft-sync.test.js`; the #647 describe in
`e2e/cms-editorial-workflow.spec.js`.

## Media library tidy (#736): upload names, `.gitkeep`, and the image a deleted entry leaves

Three Decap 3.15.1 core issues with no config lever (audited on 3.15.1; shells now pin 3.17.3).
`theme/admin/media-library-tidy.js` (non-deferred, before `decap-cms.js`, in
`index.html` and `index-local.html`; not in `index-test.html`, the stock-Decap
rehearsal shell) fixes two; the third is a decision.

- **Trailing hyphen in an upload's name.** `Workshop Diagram (final).jpg` was
  stored as `workshop-diagram-final-.jpg`: `sanitizeSlug` trims replacements
  only at the ends of the whole string, which ends in `.jpg`. No `slug:`
  option helps (`sanitize_replacement: ""` also removes hyphens between words,
  and the options name every post file too). The shim trims leading and
  trailing non-letter/mark/digit characters off the name before its last dot,
  in capture-phase `change` and `drop` listeners that run before Decap's
  `handlePersist`, renaming the File in place (an own `name` property) so
  `draft-media-fallback.js` sees the stored name. Existing files are not
  renamed.
- **`.gitkeep` as a tile.** The library is a virtualized grid, so hiding a
  tile would leave a blank cell. The shim wraps `window.fetch` and drops
  dotfiles from the GitHub `git/trees/<ref>:<dir>` answer (production) and
  decap-server's `getMedia` answer (`index-local.html`); everything else
  passes through untouched.
- **A deleted entry's image stays in Media. Not fixed, on purpose.** An upload
  can be used by several posts, a body, a hero or Site Settings, and Decap
  keeps no reference index, so deleting it with an entry could break other
  pages with no undo short of a git revert. Safe options (a delete-time prompt
  listing only unreferenced images, or an "unused" flag) need a scan of all
  content and are feature work for the owner to schedule. Until then remove
  orphans by hand in the Media library or by PR. The delete-success toast is
  #649.

Tests: `e2e/media-library-tidy.test.js` (name trim through Decap's transform,
listing filters, fetch pass-through, load order). The listeners were checked
by hand in Chromium only.

## Admin focus after a route change, a Save or a Delete, and the skip link

Enter on a list entry, Back, Save, Delete and a row's remove "x" unmount the
focused element, dropping focus to `<body>`, so the next Tab restarted near
the top (UX round 3, ad-kbd K8 / jd-kbd F5 / K10). `theme/admin/route-focus.js`
(all three shells, deferred, after `decap-cms.js`) adds a "Skip to content"
link as `<body>`'s first child and restores focus:

- **It acts only while focus is on `<body>` or null**, checked every polled
  frame and again just before moving, so it never steals focus from another
  shim (`validation-feedback.js` focuses the first invalid field three frames
  after a blocked Save; route-focus waits six frames after a click). A key or
  pointer press cancels a pending move; a scripted click
  (`autosave-on-hide.js`) is ignored; `#/search` is left alone; nothing moves
  on page load.
- **Targets** (Decap 3.15.1, audited there; shells now pin 3.17.3): a list or other page, `main h1` (else `main`);
  a new entry, the first field in a `ControlContainer`; an existing entry, the
  toolbar's `ToolbarSectionBackLink`. The skip link goes to an existing
  entry's first field. Emotion class-name substrings, as in
  `list-row-affordance.js`: a missing class is a silent no-op.
- **The skip link never follows its `href`** (a `#fragment` would change the
  route).

Tests: `e2e/route-focus.test.js` (vm sandbox, in `PLATFORM_META_SPECS`),
`e2e/cms-route-focus.spec.js` (real Decap), load order in
`e2e/admin-shim-load-order.test.js`.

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

The browser's default ring vanished on dark fills ("＋ Post") and was clipped
on sidebar links (as wide as their `overflow: auto` `SidebarNavList`).
Section 0 of `theme/admin/admin-mobile.css` (outside the `@media` block, so
all widths) draws a two-tone `:focus-visible` ring under `#nc-root`: white 2px
outline plus a `#1d4ed8` shadow outside it; for `SidebarNavList a`, the same
tones inside the link (offset -2px, inset shadow). Decap's `overflow: hidden`
dropdowns get the inside ring via `#nc-root [role="menuitem"]` (UX round 4
package 2), **which must stay after the general rule**. Mouse clicks are
unchanged. The floating links sit outside `#nc-root` and get the same two
tones from `admin-chrome.css`; the standalone pages get a single 3px ring from
`admin-pages.css`. Not covered: inputs, modal portals outside `#nc-root`.

Test: `e2e/cms-admin-focus-ring.spec.js` (`@admin-write`, run in CI on
`chromium-desktop-3k` by `self-fixture-e2e.yml`; Firefox is checked locally
only, since no admin project uses it).

## Decap's toasts let taps through at 1100px and below (UX round 4 triage package 6: ad A4, jd F13)

Decap's react-toastify container is fixed `top-right` for 8 s; since #766
pinned the phone toolbar to the top, it covered Publish and the avatar, so a
retry tap hit the toast. The last rule of `theme/admin/admin-mobile.css` sets
`pointer-events: none` on `[class*="Toastify__toast-container"]` at
`max-width: 1100px` and `auto` on `[class*="Toastify__close-button"]`. A toast
then closes only by its button or timer (no click-to-close or swipe); desktop
is untouched. `validation-feedback.js`'s `querySelector` and scripted
`.click()` are not hit-tested, so still work. Not covered: a second identical
toast on a second failure.

Test: `e2e/cms-admin-toast-passthrough.spec.js` (390x844 hit tests and real
clicks under a live toast; the rule is off above 1100px).

## Notices stay clear of Decap toasts ([#658](https://github.com/Adam-S-Daniel/cms-platform/issues/658))

[notice-toast-clearance.js](../theme/admin/notice-toast-clearance.js) tracks
the bottom edge of the branch and coming-soon notices as they appear, wrap,
scroll or disappear, and
[admin-notice-band.css](../theme/admin/admin-notice-band.css) places Decap's
top-right toasts below it (the halfway-down phone position is the minimum),
keeping the 44px Dismiss target clear of the sticky toolbar. It keys on
react-toastify class names, so an upstream rename falls back to Decap's
layout.

[validation-feedback.js](../theme/admin/validation-feedback.js) rewrites only
the exact English `Failed to persist entry: TypeError: Failed to fetch` toast
text (Decap's `ui.toast.onFailToPersist` interpolates any error) into plain
words: the unsaved changes are still in this editor; check the connection and
retry before leaving. It names no cause and promises no recovery after
navigation. Other failures and locales keep Decap's copy; only the text node
changes, so Dismiss survives.

## The /admin logo is SITE-owned; the gem ships a neutral placeholder (#25)

`theme/assets/images/logo.svg` is a wordless, brand-free glyph, **never** a
site's mark (no initials or wordmark). The render paths default
`cms.logo_url` to `<url>/assets/images/logo.svg`; a site brands `/admin` by
shadowing that file with its own `assets/images/logo.svg` (site files win over
gem files) or by setting `cms.logo_url`. The scaffolder seeds a "replace me"
copy. Locked by `theme/spec/neutral_logo_test.rb` (wordless, carries the
override comment) and `e2e/scaffold-seeds-neutral-logo.test.js`.

## Site favicon (gem-shipped, brand-free — issue #325)

Without a declared icon, browsers request `/favicon.ico`, which 404'd on every
page of both consumers. Same shadowing pattern as the logo:

- **The gem ships** `theme/assets/favicon.svg`: wordless, with an override
  comment.
- **`theme/_includes/favicon.html` emits the `<link>`.** It reads only
  `site.cms.favicon_url` (an explicit value wins verbatim, as `cms.logo_url`
  does) else `<baseurl>/assets/favicon.svg` via `relative_url`, so it works in
  a site-owned layout with its own `<head>` (jodidaniel.com's
  `_layouts/home.html`): add `{% include favicon.html %}` there.
- **`theme/_layouts/default.html` includes it once**; every other gem layout
  declares `layout: default`, which `e2e/scaffold-seeds-favicon.test.js`
  verifies by parsing their front matter.
- **A site brands it** by shadowing `assets/favicon.svg` or setting
  `cms.favicon_url`. The scaffolder seeds a copy derived from the gem asset
  (`seedFavicon()` in `scaffold/create-site.js`, like `seedLogo()`).
- **SVG only, deliberately.** A declared icon stops the `/favicon.ico` probe in
  every supported browser (Chromium/Firefox since ~2021, Safari 16.4+), and an
  `.ico`/`.png` would be the gem's only raster asset. A site that ships its own
  `/favicon.ico` or `/apple-touch-icon.png` gets each linked automatically (the
  include checks `site.static_files`; no file, no tag), so it needs no
  `favicon.html` override (`theme/spec/public_theme_seams_build_test.rb`).
- **The admin pages link the site's `/apple-touch-icon.png` too**, for a page
  saved to an iPhone or iPad Home Screen. They are static files, so the link is
  written in each one and both render paths remove it when the built site has
  no such file (`theme/lib/cms-platform-theme/admin_touch_icon.rb`). On a
  separate admin host the request is redirected to the apex, which the admin
  Content-Security-Policy's `img-src` names. `admin/not-found.html` links
  nothing by design.

Locked by `theme/spec/neutral_favicon_test.rb` (wordless, square viewBox,
override comment) and `e2e/scaffold-seeds-favicon.test.js` (scaffold output,
neutrality, the include's content and its presence in `default.html`). A
`platform_ref` bump brings the default to existing consumers; a site-owned
layout still needs the one-line include.

## The scaffolder seeds `preview.md` + `404.html` (issue #23)

A site MUST expose `/preview/` (the admin "Live Preview" target) and a graceful
`404.html`, or the admin button dead-ends on a raw S3 404. The gem ships the
preview shell, `theme/_layouts/preview.html` (hidden post/page/project variants
that `preview-bridge` streams into; on load it posts `cms-preview-request` and
the editor tab answers with the open entry, so Live Preview renders without
another Save, #646), but the site must provide the page.
`scaffold/create-site.js` seeds both (`SEED_PREVIEW`, `SEED_404`):

- `preview.md` is front matter only (`layout: preview`, `permalink: /preview/`,
  `sitemap: false`) with **no `robots` key**: the preview layout hardcodes
  `<meta name="robots" content="noindex, nofollow">`.
- `404.html`: see [Seeded 404 page](#seeded-404-page-self-contained-and-neutral-not-gem-styled-issue-326).

`e2e/fixture-site` carries both, and `e2e/scaffold-preview-and-404.test.js`
asserts (a) scaffold output, (b) fixture parity, (c) when Jekyll is available,
that `_site/preview/index.html` has the `data-preview-root` shell and
`_site/404.html` exists. A single-page site (jodidaniel.com) has no
per-section route for live preview, but still gets a working `/preview/`
shell.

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

`404.html` is **site-owned**: the scaffolder seeds it once (`SEED_404`) and the
site edits its own copy. The old seed used `layout: default`, so every
custom-design consumer's 404 showed adamdaniel.ai's look. The seed now has
**no `layout:`**: it is a complete `<!DOCTYPE html>` document with a neutral,
system-font inline `<style>`, no `default.html`, no header/footer includes and
no `assets/css/main.css`. A site retunes it through the
`:root { --nf-bg; --nf-fg; --nf-muted; --nf-accent; --nf-font; }` block in its
own copy (there is no gem asset to shadow). It has no blog link, which
dead-ended on single-page sites.

**Locked by `e2e/scaffold-preview-and-404.test.js`**, whatever the styling:

- `permalink: /404.html`;
- `robots: "noindex,nofollow"` + `sitemap: false`, with the page emitting
  `<meta name="robots" content="{{ page.robots }}">` itself (no layout does);
- a link home (`{{ '/' | relative_url }}`);
- generic copy with no site identity;
- the shape: no `layout:`, a full `<!DOCTYPE html>…</html>`, no `main.css` or
  gem header/footer, at least a few `--*` custom properties;
- `e2e/fixture-site/404.html` byte-identical to the scaffold output;
- a `<main>` landmark holding the heading and the link home, a
  `<meta name="description" content="{{ page.description | escape }}">`, and
  `{% include favicon.html %}` in `<head>` (parsed with parse5; the built page
  must carry a `rel="icon"` link). Lighthouse on the built fixture 404 failed
  `landmark-one-main`, `meta-description` and `errors-in-console` (the browser's
  `/favicon.ico` probe, which 404s on a site that ships none) without them. Its
  `is-crawlable` failure is the intended `noindex`.

Existing consumers keep their committed `404.html`; a `platform_ref` bump does
not change it. To adopt the new shape, copy the `SEED_404` template into the
site's `404.html` in a normal PR (it goes through ordinary visual regression;
it is not under `theme/`).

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

Where the site owner decides which finds from the weekly new-mentions search go
on the site. `media-search.html` is the shell; `media-search.js` holds the
logic (pure functions on `window.MediaSearch`, tested by
`e2e/media-search.test.js`); `media-search-nav-link.js` adds the header link
(production shell only). Results are read and decisions written through the
GitHub REST API with the editor's session token (`decap-cms-user`). The
`DATA_SOURCE` block atop `media-search.js` says where: today `findings.json`
and `decisions.json` on the `persistent/media-search` branch of `CMS_REPO`.
Each card's type is a menu: another media type rewrites only the entry's
`category`, and switching to or from "Upcoming talk" re-renders the entry for
the other collection (`renderEntry`, a port of `render.py` `render_entry`; an
event needs a full date, so that option is offered only then). "Add and show
on site" and "Add, but keep it hidden" open the same pull request shape as
`scripts/media_discovery/github_api.py` `open_entry_pr` (branch
`cms/<collection>/<slug>`, a `Create Media “slug”` pull request, the dedupe
marker first in the body), but labeled `decap-cms/pending_publish` +
`cms/ready` + `media-discovery`, the labels the editor's own Publish leaves, so
the site's `auto-merge-when-ready` job merges it once the checks pass. The two
buttons differ only in the entry's `published` key, which a site shows as the
Hidden switch (`widget: hidden-switch`); a site that uses the hidden-draft button
needs that switch in its seam for each collection, or the editor cannot show
the item.
Keep `normalizeUrl`, `safeMd`, `slugify` and `renderEntry` in step with
`domains.py` and `render.py`.

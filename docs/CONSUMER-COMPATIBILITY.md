# Consumer compatibility: base_collections, OAuth, spec context, admin parity

What this is: the guard rails that keep the platform's shared e2e harness
correct for BOTH a full consumer and a `base_collections: []` single-page
consumer (jodidaniel.com's shape) — the `site-capabilities.js` predicates and
the two guard registries in `e2e/base-collections-guards.js`, the org
OAuth-App-restriction trap that blocks Decap saves on an org-owned consumer,
the `PLATFORM_META_SPECS` rule that keeps platform-internal specs out of
consumer e2e runs, and the bump-aware admin-bundle parity check. Read this
before adding a new e2e spec that depends on a base collection existing,
before touching `e2e/site-capabilities.js` / `e2e/base-collections-guards.js`
/ `playwright.config.js`'s `PLATFORM_META_SPECS`, or before changing
`e2e/admin-bundle-parity.js`. See also the `admin-config-render` and
`browser-testing` skills.

- [base_collections-aware spec skips for single-page consumers](#base_collections-aware-spec-skips-for-single-page-consumers-33-v019)
- [Org OAuth App approval — the "can log in but can't save" trap (#26)](#org-oauth-app-approval--the-can-log-in-but-cant-save-trap-26)
- [Consumer-context spec rule (v0.1.5)](#consumer-context-spec-rule-v015)
- [Admin-bundle parity is bump-aware (#14)](#admin-bundle-parity-is-bump-aware-14)

### base_collections-aware spec skips for single-page consumers (#33, v0.1.9+)

Many specs assume the generic collections (`posts/tags/projects/pages/e2e`) and
adamdaniel-shaped content (`_posts/`, `_e2e/canary-*.md`, `/blog/`, `/tags/`). A
`base_collections: []` consumer (jodidaniel.com) has none of it. Each such spec
**self-skips PRECISELY** where the consumer lacks that collection or content and
**runs fully** where it exists (`e2e/fixture-site`, adamdaniel.ai).

**`e2e/site-capabilities.js`** is the single source of truth for "does THIS site
have X?". Every predicate takes `siteRoot` (default `process.env.SITE_ROOT ||
<harness>/..`) and parses YAML with the real `yaml` lib.

| Predicate | Signal | Use in |
|---|---|---|
| `keepsBaseCollection(siteRoot, name)` | SOURCE: `_config.yml` `cms.base_collections` (build-independent) | **served-site** specs, which also run in the preview/prod `@parity` lanes where `_site` is not built |
| `hasAdminCollection(siteRoot, name)`, `adminCollections(siteRoot)` | RENDERED: `_site/admin/config.yml` (what Decap loads) | **fs specs that run only in the local lane** |
| `hasE2ECanaries`, `hasRenderedCanary(siteRoot, slug)`, `hasSourcePosts`, `isSinglePageConsumer` | canary and posts presence | content specs |
| `homeUsesThemeLayout(siteRoot)` | SOURCE: does `/` render through the THEME's `default.html`? | specs asserting theme markup on `/` |

`homeUsesThemeLayout()` follows the home page's front matter (or `_config.yml`
`defaults:`) through `_layouts/`, site before theme; a top-level page with
`permalink: /` wins over `index.*`. jodidaniel.com's site-owned `layout: home`
reads false, as does a site overriding `default.html`. Theme layouts resolve
from `<harness>/../theme` or `<site>/.cms-platform/theme` at the harness's
platform ref. Call it INSIDE a test: it throws when it needs missing theme
files, which at file load would empty a consumer's suite. **Never skip because
the rendered page lacks the markup**: that hides the regression on a site that
does use the theme.

`responsive-overflow.spec.js` checks containment on every layout, but only
`homeUsesThemeLayout()` promises the theme's proportional iframe sizing. So the
single-page fixture keeps legacy `max-width` iframe styling and a plain
border-box reset, catching the assumption that broke the
[v0.1.157 single-page consumer job](https://github.com/jodidaniel/jodidaniel.com/actions/runs/37577972501/job/112651017756).

**The skip pattern** (message names the collection, `cms.base_collections` and
`(#33)`):

```js
const cap = require("./site-capabilities");
test.skip(
  !cap.hasAdminCollection(SITE_ROOT, "posts"),  // fs/local-lane spec
  'consumer opts out of the "posts" collection via cms.base_collections — skipping <X> (#33)',
);
// served-site spec (also runs preview/prod @parity) → use keepsBaseCollection:
test.skip(!cap.keepsBaseCollection(SITE_ROOT, "tags"), "…opts out of tags… (#33)");
```

- **Never weaken assertions for full consumers**: skip, don't relax an
  `expect`. A full consumer that LOST its posts is a failure.
- Specs asserting ABSENCE (no draft or `_e2e` canary in the sitemap) are correct
  on an opted-out site and are NOT guarded.
- Content-reading specs read `_posts/`, `_e2e/`, `_site/` under `SITE_ROOT`, not
  `__dirname/..`.

**Group 1, inline self-skips (read-only, config, served content):** e.g.
`cms-config.spec.js`, `cms-preview-url.spec.js`, `cms-form-clarity.spec.js`,
`cms-permalink-contract.spec.js`, `cms-post-list-summary.spec.js`,
`canary-content.test.js`, `sitemap.spec.js`, `tags.spec.js`,
`feeds-and-share.spec.js`, `console-clean.spec.js`. Rendered-config readers skip
on `cap.hasAdminCollection`; served-content specs on `cap.keepsBaseCollection`.
In a spec that mixes collection-specific and agnostic checks, gate the
per-collection assertion, not the whole file.

> **THE UNIVERSAL RULE — every `.cms-platform/e2e` harness run MUST export
> `SITE_ROOT: ${{ github.workspace }}` (#1815, v0.1.22; #42 for
> `parity-preview`).** Without it the `SITE_ROOT || __dirname/..` fallback
> resolves to the **platform** checkout (all five collections), so no guard
> fires: jodidaniel.com's parity lane crawled `/blog/` and 404'd (#35), and its
> host loop timed out on a `/^Posts$/` sidebar link. `github.workspace` is the
> site-under-test checkout in every lane, a no-op on self-CI and on a full
> consumer, so an empty (`|| ''`) or platform-pointing value is always a bug.
> Locked by `e2e/loop-site-root-lint.test.js` (node-unit-lints; scans every
> workflow, so any new reusable with a `.cms-platform/e2e` run is covered) and
> `e2e/parity-preview-site-root.test.js`.

**Group 2, the registry (`e2e/base-collections-guards.js`):** consumer-running
specs that drive an admin shell whose config honors the keep-list
(`/admin/index-local.html`, the live prod/preview admin, or the production shell
`/admin/index.html`) and navigate or wait on a base collection. On an opted-out
consumer they would time out. Each is applied inline as
`test.skip(...guard(SITE_ROOT, "<basename>"))`. The registry is the list; do not
copy it here.

#### The two guard registries in `e2e/base-collections-guards.js` (#33 + #21)

`shouldSkip(siteRoot, basename)` dispatches on the entry shape. The two
registries are **disjoint**.

- **`ADMIN_WRITE_GUARDS`** (#33): per-collection keep-list guards on
  `keepsBaseCollection(siteRoot, name)` with `mode: "all"|"any"`.
- **`CAPABILITY_GUARDS`** (#21): coarse single-page guards on a named predicate
  in `CAPABILITY_PREDICATES` (`isSinglePage`, `hasE2ECanaries`). Members:
  `preview-shell`, `admin-reviews-health`, `admin-reviews-stats`
  (`isSinglePage`), and `cms-publish-loop`, `cms-publish-loop-preview`,
  `cms-preview-pr-self-contained` (`hasE2ECanaries`).

The reviews dashboards and `preview-shell` are de-identified (they read
`window.CMS_REPO`/`CMS_APEX` and `_config.yml` `title`), so every full consumer
runs them. `cms-media-roundtrip.spec.js` checks its `ADMIN_WRITE_GUARDS` entry
right after its workflow opt-in, before any browser, PAT, fixture or API work,
so it skips without a Jekyll build.

**Fixed-config shells are not guarded.** `/admin/index-test.html` loads the
fixed `config-test.yml`, which the keep-list never touches, so its specs keep
running. A file that mixes both (`cms-editorial-workflow.spec.js`: one
preview-hostname test on the production shell) guards PER TEST.

**`config-local.yml`** gets the same keep-list deletion as `config.yml`, and
both templates carry the `__SITE_COLLECTIONS__` marker, so a site's own
collections reach local dev (locked by
`theme/spec/decap_config_hook_render_test.rb`).

**The two fixtures:** `e2e/fixture-site` (FULL: every base collection, the 3
canonical canaries) and `e2e/fixture-site-singlepage` (OPTED-OUT:
`cms.base_collections: []`, one custom `notes` collection, no `_posts`/`_e2e`).
Three tests lock both paths:

1. `e2e/site-capabilities.test.js`: the predicates against both fixtures.
2. `e2e/base-collections-skip-meta.test.js`: builds both fixtures and runs the
   fs-guarded specs (opted-out SKIPS, full RUNS). Build-dependent, so it is on
   `node-unit-lints`' DENY list and in `PLATFORM_META_SPECS`: **no platform PR
   lane runs it**.
3. `e2e/base-collections-guard-registry.test.js`: the **pure-fs PR GATE**, and
   so the real protection. It checks (a) every registered spec's predicate
   (`shouldSkip(singlepage) === true`, `shouldSkip(full) === false`); (b) each
   registered spec imports the registry and calls `guard()`/`shouldSkip()` with
   its own basename; (c) **no silent drift**: its detector flags every
   consumer-running spec that depends on a base collection, and each must be
   guarded (registry or inline `cap.*` self-skip) or listed in `NON_GUARDED`
   with a reason.

   | Class | Signal |
   | --- | --- |
   | **A** | `page.goto(…index-local.html#/collections/<base>)` |
   | **B** | `getByRole("link",{name:/^<base>$/i})` in a file that loads `index-local` but NOT `index-test` |
   | **C** | reads the rendered `_site/admin/config.yml` AND asserts per base collection (`preview_path`, `hintFor`/`PROD_HINTS`, `findCollection(cfg,'<base>')`, `hasAdminCollection(…, '<base>')`) |
   | **D** (#21) | single-page surface: review data under `/admin/reviews`, `/preview/?collection=pages\|projects`, `@canary-readonly`/canary probes, a `_posts/*.md` draft asserted on `/blog/` |
   | **E** | the LIVE prod/preview admin plus a base sidebar wait or `#/collections/<base>` route (host loops) |
   | **F** | the production shell `/admin/index.html` plus a base sidebar wait or route, scope-local; checked PER TEST |

   Anchor tests keep the detector comprehensive (C: `cms-preview-url`,
   `cms-form-clarity`, the closed blind spot of #34; D; F:
   `cms-editorial-workflow`) and precise: it must NOT flag `glow-banding`
   (samples only the theme background on `/`; guarding it would hide a real
   regression on a single-page bio), `admin-reviews-auth` (drives `/admin/reviews/`
   but only the site-AGNOSTIC OAuth handshake, no review data) or
   `preview-bridge`. `NON_GUARDED` entries must stay genuinely
   flagged-but-unguarded (a stale-entry test enforces it).

**Adding a NEW generic-content spec:**

- **Read-only, served or fs spec**: self-skip on the matching predicate
  (`hasAdminCollection` for local-only fs specs, `keepsBaseCollection` for
  served specs) and add `/^e2e\/site-capabilities\.js$/` to its `SPEC_RULES`
  entry in `select-specs.js`. A CLASS C spec needs the inline
  `cap.hasAdminCollection(SITE_ROOT, "<name>")` self-skip (mirror
  `cms-config.spec.js`); no registry entry.
- **Spec driving a keep-list admin shell** into a base collection: (1) add an
  `ADMIN_WRITE_GUARDS` entry (collections, `mode`, a `(#33)` reason); (2) apply
  `test.skip(...guard(SITE_ROOT, "<basename>"))` at the top of the describe
  (`const { guard } = require("./base-collections-guards")`,
  `const SITE_ROOT = process.env.SITE_ROOT || path.resolve(__dirname, "..")`);
  (3) add `/^e2e\/site-capabilities\.js$/` and
  `/^e2e\/base-collections-guards\.js$/` to its `SPEC_RULES` entry. To leave it
  unguarded, add it to `NON_GUARDED` with a reason, or the lint stays RED.

> **Guard EVERY `test()` in a multi-test guarded spec, not just one (v0.1.23).**
> Guard presence anywhere in the file let `cms-publish-loop.spec.js` ship its
> main host-loop test unguarded; on jodidaniel.com it timed out waiting for
> `/e2e/canary-post/` (its route used a VARIABLE collection the detector never
> matched). **Rule:** every top-level `test()` block in a guarded spec carries its
> own `test.skip(...guard(SITE_ROOT, "<basename>"))`. Locked by
> `base-collections-guard-registry.test.js` ("every top-level test() block in a
> guarded spec carries the inline guard").

### Org OAuth App approval — the "can log in but can't save" trap (#26)

On an **org-owned** consumer, if the org has **OAuth App access restrictions**
enabled and the CMS OAuth App isn't approved for the org, Decap authenticates +
reads but every **persist fails** with `OAuth App access restrictions`. An org
owner approving the app fixes it (jodidaniel#27, resolved). **Spike result —
trust it:** there is **no public GitHub API** to ask "is OAuth App `<client_id>`
approved for org `<org>`?" (org OAuth-App authorizations aren't exposed like
GitHub App installations), and a **PAT write-probe FALSE-GREENS** (the
restriction targets the OAuth App's user-token flow, not a PAT). So **do NOT add
an API approval-check or a PAT probe.** The shipped, practicable subset:

- `theme/admin/oauth-app-restriction-detector.js` — admin shim that **observes
  Decap's notification DOM** (MutationObserver) for the restriction text and
  shows a **dismissible** banner pointing the org owner at *Settings →
  Third-party access → OAuth App policy*. It **must not** wrap `window.fetch`
  (publish-via-auto-merge.js already does — a second wrap risks the Safari
  loadEntries hang). It exposes pure helpers on
  `window.OAuthAppRestrictionDetector` (`isOAuthAppRestrictionError`,
  `orgFromRepo`, `orgOAuthPolicyUrl`) and is **requireable in Node** (DOM
  wiring guarded by `typeof window/document`). **Loaded PROD-ONLY** (in
  `theme/admin/index.html`, after `posts-list-enhance.js`) — only the real
  github backend can produce the error; it's inert elsewhere. It's
  **order-independent** of the `live-url-derive → banner → native-preview-href →
  posts-list-enhance` chain the load-order spec locks (`cms-posts-list-enhance.spec.js`).
- `scripts/preflight-oauth.js --repo OWNER/REPO` — org-owner go-live CLI;
  detects owner type via `gh`, prints org-approval guidance (org) or "no
  approval needed" (user); resilient when gh is absent. Pure helpers
  (`parseRepo`, `messageFor`) exported for tests.
- `scaffold/create-site.js` nextSteps carries a conditional org-OAuth reminder.

Tests: `e2e/oauth-app-restriction-detector.test.js` (pure helpers, Node) +
`e2e/oauth-app-restriction-detector.spec.js` (`@admin-read` runtime banner,
simulates the Decap error toast — no backend needed) +
`e2e/preflight-oauth.test.js`.


## Consumer-context spec rule (v0.1.5)

The e2e harness is **reused by consumers**. `e2e/playwright.config.js` runs in
CONSUMER mode when `process.env.SITE_ROOT` is set, and then `testIgnore`s
`PLATFORM_META_SPECS` (specs that assert the platform's OWN source tree).

**A spec that RUNS in consumer mode MUST NOT read admin from the platform SOURCE
tree (`theme/admin`)**: consumers have only the gem-rendered `_site/admin`. Read
the served bytes (`await (await page.request.get('/admin/<file>')).text()`) or
`path.join(SITE_ROOT, '_site', 'admin', '<file>')` (as `cms-config.spec.js`
does). `preview-bridge.spec.js` broke this in v0.1.5: green on self-CI, ENOENT
on every consumer. **Guarded** by `e2e/admin-spec-source-read-lint.test.js`: a
non-meta `.spec.js` reading `theme/admin` or legacy `../admin` fails; a truly
platform-only spec goes into `PLATFORM_META_SPECS` (the lint parses that list
from the config).

### A spec that reads a consumer's served content asserts only what no author can break

In consumer mode a spec loads the site's REAL posts as part of the required
`e2e / e2e` check on every publish, so asserting a value an editor controls
turns a legitimate edit into a blocked publish with no error in `/admin`
(`public-a11y-polish.spec.js` required `alt=""` on featured images and blocked
adamdaniel.ai PR 5001 once `featured_image_alt` was filled in).

- **Assert the theme's contract** (the attribute exists, the markup is there),
  never the author's value. Value-for-front-matter rules are build-level tests
  over synthetic posts (`theme/spec/`).
- **A new editor field lands with a fixture post that uses it**
  (`e2e/fixture-site/_posts/2026-01-15-hello-world.md` sets `featured_image` and
  `featured_image_alt`), so a mishandling spec fails `fixture-e2e` here, before a
  release.
- A rule about content itself (`image-alt-text.spec.js`: every inline image
  needs alt text) is a deliberate gate and names the page and the fix in its
  failure message.

### PLATFORM_META_SPECS registration is MANDATORY for platform-internal specs (#16)

A **platform-internal** spec reads (comments stripped) any of: `scripts/**`,
`scaffold/**`, the platform's OWN workflow definitions (`workflow-yaml-utils` /
`readWorkflow()`, or a path into `.github/workflows` or the `examples/site/.github`
templates), the `theme/**` source, or a fixture by literal path
(`fixture-site`, `fixture-site-singlepage`, not via `SITE_ROOT`). **Every** such
spec MUST be in `PLATFORM_META_SPECS`, or it runs on a consumer lane and fails
there. Self-CI runs `TARGET=prod`, never the consumer lane, so an unregistered
meta-spec ships green and fails on the next consumer (five did at the
adamdaniel.ai v0.1.10 reconciliation).

Keep genuine **SITE** specs OUT (sitemap, tags, feeds, console-clean,
cms-config, permalink, post summary, canary content invariants, the manual
walkthroughs, the real publish loops): they resolve through `SITE_ROOT` or
self-gate on `site-capabilities`, so they must run on a consumer. Some
consumer-lane lints are deliberately unregistered for the same reason (see
[below](#a-consumers-nudge-required_contexts-is-bound-to-its-own-ruleset-284)).

**Recurrence guard: `e2e/platform-meta-spec-registry.test.js`**
(node-unit-lints). It classifies every spec by the signals above and fails on
any unregistered platform-internal one. It keys on the `scripts/`, `scaffold/`,
`theme/` or `.github/workflows` SUBPATH literal whatever the prefix variable
(`REPO_ROOT`, `__dirname`, …). When it goes RED, register the spec, or, if it
only looked internal, make it read via `SITE_ROOT`.

### A consumer's nudge `required_contexts` is bound to its OWN ruleset (#284)

`required_contexts` is the auto-merge nudge's whole notion of "green": it gates
`pulls.merge()` on every member. A list SHORTER than the repo's required set asks
for a merge it has not established. jodidaniel.com passed ONE of six for months
(jodidaniel.com#156), safe only because `pulls.merge()` answered 405.

`e2e/consumer-automerge-nudge-contexts.test.js` checks it on the site whose
branch protection does the waiting. It reads
`<SITE_ROOT>/.cms-platform/repo-settings.yml` (every lane running this harness
against a site checks the WHOLE platform out), finds the site by `CMS_REPO`, and
asserts its `required_contexts` equals that repo's `rulesets.main` →
`ruleset_library[…]` → `required_status_checks`, non-empty and ` / `-shaped.

Decisions, not accidents:

- **It is deliberately NOT in `PLATFORM_META_SPECS`**: registering it would
  testIgnore it on the consumer lane it exists for (the #244 lesson that also
  keeps `consumer-required-check-mirrors.test.js` unregistered). It requires
  `yaml` DIRECTLY, not via `workflow-yaml-utils.js` (the registry treats that
  require as a platform signal), and its one `.github`/`workflows` path join is
  SITE_ROOT-rooted for the same reason.
- **The oracle is PINNED, not live**: the manifest at the site's own
  `platform_ref`, so it can lag one release toward false-GREEN. Accepted: a live
  read is a network call this suite forbids, and a pinned check would still have
  caught #156 by months.
- **A site absent from `repos:` FAILS, it does not skip.** Rulesets change only
  via a `repo-settings.yml` PR, so absence means no managed ruleset and a nudge
  anchored to nothing; a soft path would land on the least-reviewed sites.

The platform-side half is `e2e/cms-automerge-nudge.test.js` (the TEMPLATE's list
vs `ruleset_library.consumer-main`). Neither covers the other.

## Admin-bundle parity is bump-aware (#14)

`e2e/admin-bundle-parity.spec.js` byte-compares the SERVED admin bundle (prod and
the PR's preview) with the source `theme/admin` tree. A gem bump that changes the
bundle makes prod legitimately LAG until the bump PR deploys, so a hard
prod-vs-source check could never pass pre-merge. Two gates:

- **REQUIRED (hard):** the PR's own **preview** bundle byte-matches the source.
  Catches a broken preview build; no bump excuse.
- **PROD (bump-aware):** the version marker is the served `index.html`'s sha
  (it lists every admin module as `<script src>`, and pins `decap-cms@X.Y.Z`).
  Versions DIFFER (bump in flight) → a byte mismatch is INFORMATIONAL
  (`prod lags vX -> vY; reconciles on deploy`). Versions MATCH but bytes differ →
  real prod drift → **HARD FAIL**. Indeterminate marker (prod `index.html`
  unreadable, or local missing) → informational; the scheduled `canary-prod`
  lane catches drift there.

> **The walk EXCLUDES files the deploy never serves (#41, v0.1.14).** The marker
> cannot see non-script sidecars, so a source-only file in `theme/admin/` 404s on
> prod and preview and used to read as same-version drift, failing every consumer
> bump. `isExcludedAdminPath()` in `admin-bundle-parity.js` mirrors the deploy
> hook's skip list (`*.base.yml`, `collections.site.yml[.example]`, `README.md`,
> from `theme/lib/cms-platform-theme/decap_config_hook.rb` and
> `scripts/render-decap-config.rb`) plus per-deploy (`commit.json`),
> preview-mutated (`config*.yml`) and dev-only (`index-{local,test}.html`)
> exclusions. A drift-guard test parses the Ruby `skip = […]` arrays so the two
> cannot diverge.

The decision logic is the pure, network-free `e2e/admin-bundle-parity.js`
(unit-tested by `e2e/admin-bundle-parity.test.js`; the spec only fetches).
Contract: a gem-bump PR passes via preview-vs-source; same-version prod byte
drift fails.

### The injected shells are identity-NORMALIZED before the byte compare (#17)

The render hook (and its deploy mirror) injects a per-environment `window.CMS_*`
`<script>` block into `admin/index.html`, `admin/reviews/index.html` and
`admin/reviews/health.html` (its `index*.html` + `reviews/*.html` globs); the
source shells have none. A raw compare therefore always failed the REQUIRED gate
on those three shells.

`parityShaForFile()` / `normalizeInjectedIdentity()` in `admin-bundle-parity.js`
normalize an injected shell (classified by `isInjectedShell()`, which mirrors the
hook's globs exactly) on BOTH sides before hashing: (1) strip a `<script>` whose
body is ONLY `window.CMS_<KEY>=…;` assignments; (2) collapse any inline
`window.CMS_<KEY>=value` or `{{CMS_<KEY>}}` to a per-key placeholder. A real
machinery diff (a `<script src>` added, removed or renamed, a structural edit)
still fails. Non-injected files (enhancer `.js`, CSS) are never normalized. The
injected key SET is owned by `decap-config-render-parity.test.js`. **If you add
another `window.CMS_*` identity shell, or change the hook's inject globs, update
`isInjectedShell()` in lockstep.**

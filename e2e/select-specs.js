#!/usr/bin/env node
//
// Decide which e2e spec files actually need to run for a given diff.
//
// Why: the full matrix is 8 projects × ~20 specs. A typo fix in a
// single blog post shouldn't pay for cross-browser admin-CMS specs,
// preview-bridge specs, or CloudFront router specs — those tests
// can't possibly be affected. Visual regression already does this on
// a per-page basis; this script extends the same idea to the rest of
// the e2e suite.
//
// CLI:
//   node e2e/select-specs.js [--base <ref>]
//
// Output (stdout): JSON envelope
//   {
//     "scope": "all" | "skip" | "subset",
//     "files": ["e2e/foo.spec.js", ...],     // only when scope=subset
//     "reason": "human-readable explanation"
//   }
//
// Exit code: 0 for success in all scopes (including "skip" — that's
// not an error). A failed git diff warns on stderr and selects all tests.
//
// Always-run baseline (cheap, no browser): compute-visual-diffs.test.js,
// cms-config.spec.js, canary-content.test.js.
// If only those run, CI is essentially a no-op smoke check.
//
// Rules are intentionally over-eager on the "include" side: when in
// doubt, run the spec. Missing a relevant test is far more costly
// than running an irrelevant one.

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

// ── Probe ⊆ deploy invariant (#1815 follow-up) ───────────────────────
// A preview probe (parity-preview.yml's @parity-preview run, or
// preview-media.yml's media gate) is only meaningful when the PR
// changes the DEPLOYED preview site. deploy-preview.yml — the workflow
// that BUILDS preview-pr<N>.<apex> — uses a workflow-level
// `paths-ignore` (e2e/**, docs/**, package.json, …). A PR that touches
// ONLY paths-ignored files deploys NO preview, so any consumer that
// still decides to probe one hard-fails after a ~20-min timeout. That
// actually happened on a PR editing only e2e/sitemap.spec.js.
//
// `affectsDeployedPreview(file)` is the single source of truth for
// "would deploy-preview build for this file?" It is derived FROM
// deploy-preview.yml's own paths-ignore list (parsed at require-time)
// so it can't drift from the workflow it mirrors.
const { parseYaml } = require("./workflow-yaml-utils");

// PLATFORM PORT NOTE: deploy-preview.yml is a `workflow_call` reusable
// here, so the `on: pull_request` trigger + its `paths-ignore` list live
// on the THIN CALLER a site copies in
// (examples/site/.github/workflows/deploy-preview.yml). The reusable at
// .github/workflows/deploy-preview.yml has no `pull_request` trigger of
// its own, so we read the canonical caller — the file that actually
// carries the paths-ignore — directly. (Same convention as
// visual-regression-content-skip.test.js.)
//
// CONSUMER PORTABILITY: this harness runs in two layouts. In the PLATFORM
// checkout the caller lives at examples/site/.github/workflows/deploy-preview.yml.
// In a CONSUMER site the harness is placed at the SITE root, so the caller
// it copied in lives at .github/workflows/deploy-preview.yml relative to the
// site root (i.e. __dirname/../.github/...). Probe both; the FIRST that
// exists wins. If neither exists (bare platform fragment with no examples/,
// or an unexpected layout) we degrade gracefully — see
// loadDeployPreviewPathsIgnore.
const DEPLOY_PREVIEW_CALLER_CANDIDATES = [
  path.join(__dirname, "..", "examples", "site", ".github", "workflows", "deploy-preview.yml"), // platform layout
  path.join(__dirname, "..", ".github", "workflows", "deploy-preview.yml"), // consumer (harness at site root)
];

const resolveDeployPreviewCaller = () => DEPLOY_PREVIEW_CALLER_CANDIDATES.find((p) => fs.existsSync(p));

// Read deploy-preview.yml's `on.pull_request.paths-ignore` array: the globs
// that, when they account for EVERY changed file, make deploy-preview skip.
// No caller found → [] → affectsDeployedPreview() answers `true` for every
// file: the documented safe default (a probe might run when it needn't, but
// we never WRONGLY skip one a real deployed-content change requires).
function loadDeployPreviewPathsIgnore() {
  const caller = resolveDeployPreviewCaller();
  if (!caller) return [];
  const doc = parseYaml(fs.readFileSync(caller, "utf8"));
  // `on` is a reserved YAML word; the parser may surface the key as the
  // boolean `true` OR the string "on" depending on quoting. Check both.
  const on = (doc && (doc.on ?? doc.true)) || {};
  const ignore = (on.pull_request || {})["paths-ignore"] || [];
  return Array.isArray(ignore) ? ignore.slice() : [];
}

// One GitHub-Actions path glob → predicate, for the subset of fnmatch the
// paths-ignore uses: a trailing `/` or `/**` is a directory-prefix match;
// `*` matches within a segment (no `/`); `**` across segments; anything
// else is an exact path (e.g. `README.md`, a named workflow file).
function globToMatcher(glob) {
  const dirPrefix = glob.endsWith("/**") ? glob.slice(0, -3) : glob.endsWith("/") ? glob.slice(0, -1) : null;
  if (dirPrefix !== null) {
    return (file) => file === dirPrefix || file.startsWith(`${dirPrefix}/`);
  }
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") {
        re += ".*";
        i++;
      } else {
        re += "[^/]*";
      }
    } else {
      re += /[.+?^${}()|[\]\\]/.test(c) ? `\\${c}` : c;
    }
  }
  const rx = new RegExp(`^${re}$`);
  return (file) => rx.test(file);
}

// LAZY + memoized. Computing these at module scope made `require(
// './select-specs')` do eager file I/O at import time — which THREW in the
// consumer layout where the platform-relative examples/ path is absent,
// aborting every importer (select-specs.test.js and the three workflow
// callers). Deferring the read keeps require() side-effect-free.
let _deployPreviewPathsIgnore;
let _deployPreviewIgnoreMatchers;
const getDeployPreviewPathsIgnore = () => (_deployPreviewPathsIgnore ??= loadDeployPreviewPathsIgnore());

// True when deploy-preview.yml WOULD build a preview for a PR touching
// `file` — i.e. `file` is NOT covered by deploy-preview's paths-ignore.
// (GitHub's paths-ignore skips a workflow only when *every* changed file
// matches; per-file this answers "does this one file keep deploy-preview
// firing?", exactly the granularity the probe selectors need.)
function affectsDeployedPreview(file) {
  _deployPreviewIgnoreMatchers ??= getDeployPreviewPathsIgnore().map(globToMatcher);
  return !_deployPreviewIgnoreMatchers.some((m) => m(file));
}

const ALWAYS_RUN = [
  "e2e/compute-visual-diffs.test.js",
  "e2e/video-page-list.test.js",
  "e2e/cms-config.spec.js",
  "e2e/canary-content.test.js",
  // Pure ms-level fixture/helper invariant (#1053). Always-run so a
  // PR that flips a prod-loop canary back to `published: true`, or
  // breaks the shared force-baseline helper, fails visibly here — the
  // whole point of #1053 is that this regression was silent for ~10
  // days. @lane: local, no browser; mirrors canary-content.test.js.
  "e2e/fixture-baseline.test.js",
];

// Publish-loop browser specs that self-skip on PR runs because they're
// gated to RUN_HOST_REPO_PUBLISH_LOOP / RUN_PROD_MUTATE_PLAYGROUND. They
// do show up in the selector's `files` list (so the dedicated host-repo
// workflow can pick them up), but for shard-budget purposes they're
// no-ops on a normal PR — don't spin up a 4-way matrix for them.
const HEAVY = new Set([
  "e2e/cms-publish-loop.spec.js",
  "e2e/cms-publish-loop-preview.spec.js",
  "e2e/cms-publish-loop-prod-mutate.spec.js",
  // Single-page loop (#1068) — gated to RUN_HOST_REPO_PUBLISH_LOOP and to a
  // site with cms.base_collections: [].
  "e2e/cms-publish-loop-single-page.spec.js",
  // Single-page media round trip (#1068) — gated to RUN_PROD_MUTATE_PLAYGROUND
  // and to a site with cms.base_collections: [].
  "e2e/cms-media-roundtrip-single-page.spec.js",
  // Gated to RUN_SCHEDULED_PUBLISH_LOOP (only cms-scheduled-publish-loop.yml sets it).
  "e2e/cms-scheduled-publish-loop.spec.js",
  "e2e/cms-delete-published.spec.js",
  "e2e/cms-delete-published-preview.spec.js",
  // Issue #999 preview-parity loops — self-skip on PR runs (no PR_NUMBER),
  // exercised by the dedicated cms-preview-loops workflow.
  "e2e/cms-publish-loop-prod-mutate-preview.spec.js",
  "e2e/cms-unpublish-republish-preview.spec.js",
  "e2e/cms-tags-lifecycle-preview.spec.js",
]);

// Fanout files that change the DEPLOYED / RENDERED output — a change
// here can alter what any page looks like, so the full local matrix
// runs AND the parity-preview specs (which probe the deployed
// preview-pr<N> surface) apply.
//
// A NOTE ON "so a preview will exist": this list is chosen so none of these
// paths sits in the deploy-preview CALLER's `paths-ignore`, which is true and
// is the only thing path selection can guarantee. It is NOT a guarantee a
// preview exists — the deploy-preview REUSABLE also carries an actor guard
// (`github.actor != 'dependabot[bot]'`: no OIDC role secret for Dependabot,
// and the preview is for a human reviewer), so a Dependabot PR touching a
// path here gets no preview however salient the diff is. `/^Gemfile/` is
// exactly that case, and it is Dependabot's whole beat. Saying otherwise here
// is what let parity-preview wait 20 minutes for a host that was never coming
// and then hard-fail a REQUIRED context on adamdaniel.ai#3443 (#383);
// parity-preview.yml now mirrors that actor guard.
const RENDER_FANOUT_PATTERNS = [
  /^_layouts\//,
  /^_includes\//,
  /^_config\.yml$/,
  /^assets\/css\//,
  /^_plugins\//,
  /^Gemfile/,
  // Custom site-wide Atom feed source (replaces jekyll-feed's /feed.xml):
  // a change alters the deployed feed for every post.
  /^feed\.xml$/,
];

// Fanout files that change how the TEST SUITE runs but NOT the deployed
// site. The local e2e matrix must still re-run broadly on these — but the
// parity-preview selector must NOT: deploy-preview path-ignores every one
// of them, so it never produces a preview for a test/CI-only PR, and
// fanning parity-preview out on them demanded a preview that can't exist →
// a spurious `parity` hard-fail (#1723 follow-up: it blocked the Cat-2 PR,
// which only edited e2e-tests.yml + e2e/fixture-baseline*).
const TEST_INFRA_FANOUT_PATTERNS = [
  /^package(-lock)?\.json$/,
  /^playwright(\.regression)?\.config\.js$/,
  /^e2e\/base\.js$/,
  /^\.github\/workflows\/e2e-tests\.yml$/,
];

// The local e2e matrix fans out on BOTH sets. Order preserved so the
// "first fanout file" reason string is byte-identical.
const FANOUT_PATTERNS = [...RENDER_FANOUT_PATTERNS, ...TEST_INFRA_FANOUT_PATTERNS];

// Patterns SPEC_RULES repeats. #21/#33: a spec's base_collections /
// isSinglePage / hasE2ECanaries skip-guard is keyed on the capability helper
// (CAPS) + the guard registry, so an edit to either must re-select every
// guarded spec (GUARDED); the pure-fs base-collections-guard-registry.test.js
// is the PR gate that keeps that set honest.
const ADMIN = /^(theme\/)?admin\//;
const POSTS = /^_posts\//;
const CONFIG = /^_config\.yml$/;
const CAPS = /^e2e\/site-capabilities\.js$/;
const GUARDED = [CAPS, /^e2e\/base-collections-guards\.js$/];
const PATCH_PREVIEW = /^scripts\/patch-preview-config\.sh$/;
const EDITORIAL = /^\.github\/workflows\/cms-editorial-workflow\.yml$/;
const DEPLOY_PROD = /^\.github\/workflows\/deploy-production\.yml$/;
const DEPLOY_PREVIEW = /^\.github\/workflows\/deploy-preview\.yml$/;
const LOOP_HELPERS = /^e2e\/(decap-pat|github-actions-poll|cms-fixture-pr|cms-host)\.js$/;
const CANARY_LOOP_HELPERS = /^e2e\/(decap-pat|github-actions-poll|canary-content|cms-fixture-pr|cms-host)\.js$/;
const LOOP_LAYOUTS = /^_layouts\/(post|page|project|canary|default)\.html$/;
const POST_LAYOUTS = /^_layouts\/(post|default)\.html$/;
// The preview-loop infra shared by the three #999 preview-parity loops.
const PREVIEW_LOOP_INFRA = [
  PATCH_PREVIEW,
  EDITORIAL,
  DEPLOY_PREVIEW,
  /^\.github\/workflows\/cms-preview-loops\.yml$/,
  LOOP_HELPERS,
];

// Per-spec inclusion rules. Each entry says: "if any changed file
// matches one of these patterns, include this spec." A spec NOT named
// here is included only via fanout (or because its own file changed).
const SPEC_RULES = {
  "e2e/admin-reviews-auth.spec.js": [/^(theme\/)?admin\/reviews\//, /^oauth-proxy\//],
  // Live byte-parity probe: fetches every admin/ file from prod and from the
  // latest open PR's preview, compares ETag/sha256.
  "e2e/admin-bundle-parity.spec.js": [ADMIN],
  "e2e/admin-reviews-stats.spec.js": [
    /^(theme\/)?admin\/reviews\//,
    /^e2e\/compute-visual-diffs\.js$/,
    /^e2e\/generate-video\.sh$/,
    /^e2e\/video-page-list\.js$/,
    /^\.github\/workflows\/visual-regression\.yml$/,
    ...GUARDED,
  ],
  // #21 — the /admin/reviews/health.html QA dashboard spec; admin/reviews/ is
  // its DOM-under-test.
  "e2e/admin-reviews-health.spec.js": [/^(theme\/)?admin\/reviews\//, ...GUARDED],
  // Pure-node invariants on admin/index.html + admin/custom.css — guards the
  // cobalt theme + ?notheme kill-switch contract documented in AGENTS.md.
  "e2e/admin-theme-removed.test.js": [/^(theme\/)?admin\/(index\.html|custom\.css)$/],
  // Responsive-layout invariants for admin/admin-mobile.css (iPhone 16): the
  // stylesheet, the shells that link it, or a Decap version bump in
  // index*.html could each regress the mobile overlay.
  "e2e/cms-mobile-layout.spec.js": [ADMIN],
  // Cross-resolution occlusion guard for every admin screen; also re-selected
  // when the shared visibility helper changes.
  "e2e/admin-no-occlusion.spec.js": [ADMIN, /^e2e\/ui-visibility\.js$/],
  "e2e/detect-changed-pages.test.js": [/^e2e\/detect-changed-pages\.js$/],
  // #185 — HOST_REPO must stay env-derived (CMS_REPO / GITHUB_REPOSITORY),
  // never re-hardcoded to a single consumer's repo.
  "e2e/decap-pat.test.js": [/^e2e\/decap-pat\.js$/],
  // #33 — cms-smoke hard-asserts the full base sidebar.
  "e2e/cms-smoke.spec.js": [ADMIN, POSTS, /^_tags\//, /^_projects\//, /^pages\//, ...GUARDED],
  // #33 — the @admin-write/@admin-read/@admin-screenshots specs that drive
  // /admin/index-local.html base-collection routes. admin/ + the collection's
  // source dir are their other natural inputs.
  "e2e/cms-page-crud.spec.js": [ADMIN, /^pages\//, ...GUARDED],
  "e2e/cms-project-crud.spec.js": [ADMIN, /^_projects\//, ...GUARDED],
  "e2e/cms-project-gallery.spec.js": [ADMIN, /^_projects\//, ...GUARDED],
  "e2e/cms-featured-image-lifecycle.spec.js": [ADMIN, POSTS, ...GUARDED],
  "e2e/cms-html-embed.spec.js": [ADMIN, POSTS, ...GUARDED],
  "e2e/cms-image-upload.spec.js": [ADMIN, POSTS, ...GUARDED],
  "e2e/cms-inline-image.spec.js": [ADMIN, POSTS, ...GUARDED],
  "e2e/cms-link-crawler.spec.js": [ADMIN, POSTS, /^_tags\//, /^e2e\/public-content\.js$/, ...GUARDED],
  "e2e/cms-posts-list-runtime.spec.js": [ADMIN, ...GUARDED],
  "e2e/manual-walkthrough-contributor.spec.js": [ADMIN, POSTS, /^_tags\//, ...GUARDED],
  "e2e/manual-walkthrough-content-guide.spec.js": [ADMIN, POSTS, ...GUARDED],
  "e2e/manual-walkthrough-first-post.spec.js": [ADMIN, POSTS, ...GUARDED],
  "e2e/cms-editorial-workflow.spec.js": [ADMIN, POSTS],
  // Canary content invariants — fast, no browser. Cross-checks the _e2e/
  // collection wiring stays consistent across _config.yml, admin/config.yml,
  // and the canary source files. #33: its base_collections opt-out skip is
  // keyed on CAPS.
  "e2e/canary-content.test.js": [/^_e2e\//, ADMIN, CONFIG, /^_layouts\/canary\.html$/, CAPS],
  // #33 — the on-demand canary noindex/no-advertise contract; its content
  // inputs already hit the config/layout render-fanout, so this rule adds
  // only the helper dep.
  "e2e/canary-ondemand-noindex.test.js": [CAPS],
  // #33 — the rendered Decap config invariants and the rendered-config
  // form-hint drift lock; their per-collection base_collections opt-out
  // skips are keyed on CAPS. admin/ + _config.yml cover the rest.
  "e2e/cms-config.spec.js": [ADMIN, CONFIG, CAPS],
  "e2e/cms-post-list-summary.spec.js": [ADMIN, CONFIG, CAPS],
  "e2e/cms-permalink-contract.spec.js": [ADMIN, CONFIG, CAPS],
  "e2e/cms-form-clarity.spec.js": [ADMIN, CONFIG, CAPS],
  // #33 — the global Atom-feed shape test self-skips when the consumer opts
  // out of posts. (Other inputs hit the feed.xml / config / posts fanout.)
  "e2e/feeds-and-share.spec.js": [POSTS, /^_tags\//, CAPS],
  // Issue #1042 admin posts-UI invariants — fast, pure-fs, no browser:
  // live-URL banner wiring, posts-list-enhance.js augment/hide, the
  // INVALID-DATE / Automated-tests / test_fixture config and canary-marker
  // invariants, PLUS the preview/PR link relabel + "Check for Preview"
  // commit-status fix (deploy-preview.yml ↔ admin/config*.yml
  // preview_context contract).
  "e2e/cms-posts-list-enhance.spec.js": [ADMIN, POSTS, DEPLOY_PREVIEW],
  // Behavioral unit test for posts-list-enhance.js's reorderFixturesLast
  // fixed point — guards the ≥2-fixture infinite reorder loop that wedged
  // the admin main thread (worst at the 3K viewport).
  "e2e/posts-list-enhance-reorder.test.js": [/^(theme\/)?admin\/posts-list-enhance\.js$/],
  // Real-network publish-loop specs. Heavy and slow; run only when
  // something contributor-relevant changed.
  "e2e/cms-publish-loop.spec.js": [
    ADMIN,
    LOOP_LAYOUTS,
    /^_layouts\/preview\.html$/,
    /^_e2e\//,
    PATCH_PREVIEW,
    EDITORIAL,
    DEPLOY_PROD,
    DEPLOY_PREVIEW,
    CANARY_LOOP_HELPERS,
    ...GUARDED, // #21 — the @canary-readonly probe's hasE2ECanaries skip-guard
  ],
  // Delete-published-entry flow. Runs exclusively under the dedicated
  // cms-publish-loop-host workflow, but PR-time selection still refreshes
  // coverage when admin/, the canary fixtures or the deploy infra change.
  "e2e/cms-delete-published.spec.js": [
    ADMIN,
    /^_e2e\//,
    /^_layouts\/canary\.html$/,
    /^\.github\/workflows\/(cms-editorial-workflow|deploy-production|cms-publish-loop-host)\.yml$/,
    CANARY_LOOP_HELPERS,
  ],
  "e2e/cms-publish-loop-preview.spec.js": [
    ADMIN,
    LOOP_LAYOUTS,
    /^_e2e\//,
    PATCH_PREVIEW,
    EDITORIAL,
    DEPLOY_PREVIEW,
    /^e2e\/(decap-pat|github-actions-poll|canary-content|cms-host)\.js$/,
    ...GUARDED, // #21 — its hasE2ECanaries skip-guard
  ],
  // Preview-side delete-published-entry flow, against a per-PR preview env
  // (head ref, cms-feature-branches ruleset, deploy-preview); runs
  // exclusively under the dedicated cms-delete-published-preview workflow.
  "e2e/cms-delete-published-preview.spec.js": [
    ADMIN,
    /^_layouts\/canary\.html$/,
    /^_e2e\//,
    PATCH_PREVIEW,
    /^\.github\/workflows\/(cms-editorial-workflow|deploy-preview|cms-delete-published-preview)\.yml$/,
    /^e2e\/(decap-pat|github-actions-poll|cms-host|run-cms-loop)\.js$/,
  ],
  // Unit test for the shared run-cms-loop spine; listing the impl path keeps
  // the mapping explicit and survives a future rename of the test.
  "e2e/run-cms-loop.test.js": [/^e2e\/run-cms-loop\.js$/],
  // Structural + slug-derivation invariants for the per-CMS-slug preview alias.
  "e2e/deploy-preview-cms-slug.test.js": [/^scripts\/cms-preview-slug\.sh$/, DEPLOY_PREVIEW],
  // Locks that only deploy-production invalidates CloudFront. Reads every
  // workflow and composite action, the example callers and the bootstrap
  // template, plus itself.
  "e2e/cloudfront-invalidation-budget.test.js": [
    /^\.github\/(workflows|actions)\//,
    /^examples\/site\/\.github\/workflows\//,
    /^infrastructure\/bootstrap\/template\.yaml$/,
    /^e2e\/cloudfront-invalidation-budget\.test\.js$/,
  ],
  // Prod-mutation playground (G4). Skips itself unless CMS_E2E_PAT is set,
  // so PR runs exercise the skip path and a gating regression can't ride to
  // prod silently.
  "e2e/cms-publish-loop-prod-mutate.spec.js": [
    ADMIN,
    POST_LAYOUTS,
    // #1771 step 4: the persistent `_posts/2099-01-01-e2e-mutation-canary.md`
    // fixture was retired for an EPHEMERAL born-published per-run post built
    // from this module.
    /^e2e\/prod-mutate-fixture\.js$/,
    EDITORIAL,
    DEPLOY_PROD,
    /^\.github\/workflows\/cms-publish-loop-prod\.yml$/,
    LOOP_HELPERS,
  ],
  // Single-page publish loop (#1068). Self-skips on PR runs and on any site
  // that keeps `posts`.
  "e2e/cms-publish-loop-single-page.spec.js": [
    ADMIN,
    /^e2e\/(single-page-loop-fixture|cms-editor-ui|site-capabilities)\.js$/,
    EDITORIAL,
    DEPLOY_PROD,
    /^\.github\/workflows\/cms-publish-loop-host\.yml$/,
    LOOP_HELPERS,
  ],
  // Scheduled-publish PR-flow loop. Self-skips on PR runs (gated on
  // RUN_SCHEDULED_PUBLISH_LOOP, set only by cms-scheduled-publish-loop.yml).
  "e2e/cms-scheduled-publish-loop.spec.js": [
    /^\.github\/workflows\/publish-scheduled-posts\.yml$/,
    /^\.github\/workflows\/cms-scheduled-publish-loop\.yml$/,
    EDITORIAL,
    DEPLOY_PROD,
    /^scripts\/publish_scheduled_posts\.py$/,
    /^e2e\/(decap-pat|github-actions-poll|cms-fixture-pr|cms-host|prod-mutate-fixture|scheduled-publish-timing)\.js$/,
    ...GUARDED,
  ],
  // Issue #999 preview-parity loops: each is the preview-env counterpart of
  // a prod-only real-backend loop, driving the same Decap mutation through
  // `preview-pr<N>.adamdaniel.ai` against the PR head branch. Self-skipping
  // on PR runs (gated on PR_NUMBER); run end-to-end only by
  // .github/workflows/cms-preview-loops.yml.
  "e2e/cms-publish-loop-prod-mutate-preview.spec.js": [
    ADMIN,
    POST_LAYOUTS,
    // #1771 step 4 retired the persistent `_posts/2099-01-01-e2e-mutation-canary.md`
    // fixture this preview twin mirrored; with no committed fixture the spec
    // self-`fixme`s (dispatch-only, non-required). It stays selected by its
    // admin/helper/workflow rules so the gating/skip path keeps coverage.
    ...PREVIEW_LOOP_INFRA,
  ],
  "e2e/cms-unpublish-republish-preview.spec.js": [
    ADMIN,
    POST_LAYOUTS,
    /^_posts\/2024-01-02-e2e-unpublish-canary\.md$/,
    ...PREVIEW_LOOP_INFRA,
  ],
  "e2e/cms-tags-lifecycle-preview.spec.js": [
    ADMIN,
    /^_tags\//,
    /^_layouts\/tag\.html$/,
    /^_plugins\/auto_tag_pages\.rb$/,
    ...PREVIEW_LOOP_INFRA,
  ],
  // Lightweight read-only preview-surface media gate: anything that could
  // regress the flat media_folder path on the deployed build. @lane:real,
  // single HTTP GET — NOT in HEAVY. preview-media.yml makes it required.
  "e2e/preview-media-resolves.spec.js": [
    /^assets\/images\/uploads\//,
    /^(theme\/)?admin\/config(-local)?\.yml$/,
    CONFIG,
    /^_layouts\/(post|canary)\.html$/,
    PATCH_PREVIEW,
    /^e2e\/cms-host\.js$/,
  ],
  "e2e/cms-publish-flow.spec.js": [
    ADMIN,
    POSTS,
    POST_LAYOUTS,
    /^_includes\//,
    /^e2e\/sitemap-prune\.js$/, // prunes the smoke post's orphaned sitemap URLs
    ...GUARDED, // #33
  ],
  "e2e/sitemap-prune.test.js": [/^e2e\/sitemap-prune\.js$/],
  // #33 — the Posts preview_path assertion self-skips when the consumer opts
  // out of posts.
  "e2e/cms-preview-url.spec.js": [ADMIN, POSTS, CAPS],
  "e2e/blog-post.spec.js": [POSTS, /^blog\//],
  "e2e/tags.spec.js": [/^_tags\//, /^tags\//, CAPS],
  "e2e/not-found.spec.js": [/^404\.html$/],
  // Its `/` checks skip on a home page that bypasses the theme default layout,
  // read from the site's index front matter + _layouts by site-capabilities.js.
  "e2e/public-a11y-polish.spec.js": [
    /^_layouts\//,
    /^_includes\//,
    /^assets\/css\//,
    /^index\.(html|md|markdown)$/,
    CAPS,
  ],
  // @parity specs that hit Jekyll output through the deployed preview
  // surface (see PARITY_PREVIEW_SPECS / selectParityPreviewSpecs below). The
  // sitemap/feed/console-clean/image-alt specs ALSO read `_site/` locally,
  // so anything that can change the rendered tree selects them.
  //
  // The sitemap / console-clean / image-alt crawls share their
  // public-content enumeration + test-fixture exclusion via
  // e2e/public-content.js (#1771 Cat-2), so it re-selects all three. #33:
  // their base_collections skips are keyed on CAPS.
  "e2e/sitemap.spec.js": [
    POSTS,
    /^_projects\//,
    /^_tags\//,
    /^pages\//,
    CONFIG,
    /^_layouts\//,
    /^_plugins\//,
    /^e2e\/public-content\.js$/,
    CAPS,
  ],
  "e2e/console-clean.spec.js": [
    POSTS,
    /^_projects\//,
    /^pages\//,
    CONFIG,
    /^_layouts\//,
    /^_includes\//,
    /^_plugins\//,
    /^assets\/css\//,
    /^assets\/js\//,
    /^e2e\/public-content\.js$/,
    /^e2e\/console-allowlist\.js$/,
    CAPS,
  ],
  // cms-platform#1070: the page frame around a post (header, footer, share
  // row, no sideways scroll). Same render inputs as console-clean, plus the
  // tag archives it follows from a post.
  "e2e/page-frame.spec.js": [
    POSTS,
    /^_tags\//,
    /^pages\//,
    CONFIG,
    /^_layouts\//,
    /^_includes\//,
    /^_plugins\//,
    /^assets\/css\//,
    /^assets\/js\//,
    /^e2e\/page-frame-targets\.js$/,
    /^e2e\/console-allowlist\.js$/,
    /^e2e\/public-content\.js$/,
    CAPS,
  ],
  "e2e/draft-isolation.spec.js": [POSTS, /^_drafts\//, CONFIG, /^_layouts\//, /^_includes\//, ...GUARDED],
  // #21 — the preview-PR-mimicry harness (real-loop,
  // RUN_HOST_REPO_PUBLISH_LOOP-gated).
  "e2e/cms-preview-pr-self-contained.spec.js": [
    ADMIN,
    /^_e2e\//,
    /^_layouts\/canary\.html$/,
    /^\.github\/workflows\/(cms-editorial-workflow|deploy-production)\.yml$/,
    CANARY_LOOP_HELPERS,
    ...GUARDED,
  ],
  "e2e/image-alt-text.spec.js": [
    POSTS,
    /^_projects\//,
    /^pages\//,
    /^_layouts\//,
    /^_includes\//,
    /^assets\/images\//,
    /^e2e\/public-content\.js$/,
  ],
  // Pure-node unit test for the shared public-content crawl-set predicate;
  // also tracks prod-mutate-fixture.js since the predicate's `e2e-` slug
  // signature must keep matching the ephemeral-canary slugs it builds.
  "e2e/public-content.test.js": [/^e2e\/public-content\.js$/, /^e2e\/prod-mutate-fixture\.js$/],
  "e2e/glow-banding.spec.js": [
    // CSS-only spec; otherwise idle. Picks up via fanout.
  ],
  // Its no-preference control skips on a home page that bypasses the theme
  // default layout (site-capabilities.js homeUsesThemeLayout).
  "e2e/reduced-motion.spec.js": [/^(theme\/)?assets\/css\//, /^_layouts\//, /^index\.(html|md|markdown)$/, CAPS],
  "e2e/preview-bridge.spec.js": [/^(theme\/)?admin\/preview-bridge\.js$/, /^_layouts\/preview\.html$/, /^preview\.md$/],
  "e2e/preview-shell.spec.js": [
    /^_layouts\/preview\.html$/,
    /^(theme\/)?admin\/preview-bridge\.js$/,
    /^preview\.md$/,
    ...GUARDED, // #21 — its isSinglePage skip-guard
  ],
  "e2e/preview-config-patch.spec.js": [PATCH_PREVIEW, /^(theme\/)?admin\/(config\.yml|config-local\.yml)$/],
  "e2e/cloudfront-preview-router.spec.js": [/^infrastructure\//],
  "e2e/cloudfront-preview-location-fixer.spec.js": [/^infrastructure\//],
  // publish-via-auto-merge shim: pure-node matcher tests + browser-context
  // route-mocked tests, on the shim itself or the admin shell that loads it.
  "e2e/publish-via-auto-merge.test.js": [/^(theme\/)?admin\/publish-via-auto-merge\.js$/],
  "e2e/sign-in-renewal.test.js": [
    /^(theme\/)?admin\/(sign-in-renewal|publish-via-auto-merge|notice-toast-clearance)\.js$/,
    /^(theme\/)?admin\/index\.html$/,
  ],
  "e2e/publish-via-auto-merge-browser.spec.js": [
    /^(theme\/)?admin\/publish-via-auto-merge\.js$/,
    /^(theme\/)?admin\/index\.html$/,
  ],
  // #161 confirm-wrap + autosave shims. The load-order lint reads all three
  // shells + the confirm-wrap source; the confirm-wrap unit sandbox reads its
  // shim; the @admin-write e2e drives the real editorial toolbar (index-test).
  "e2e/admin-shim-load-order.test.js": [
    /^(theme\/)?admin\/(confirm-wrap-local-backup|autosave-on-hide)\.js$/,
    /^(theme\/)?admin\/index.*\.html$/,
  ],
  "e2e/confirm-wrap-local-backup.test.js": [/^(theme\/)?admin\/confirm-wrap-local-backup\.js$/],
  "e2e/autosave-on-hide.test.js": [/^(theme\/)?admin\/autosave-on-hide\.js$/],
  // Draft media fallback: the shim's unit sandbox also checks where the admin
  // shells and the Live Preview layout load it; the payload test reads the
  // preview bridge it depends on.
  "e2e/draft-media-fallback.test.js": [
    /^(theme\/)?admin\/draft-media-fallback\.js$/,
    /^(theme\/)?admin\/index.*\.html$/,
    /^(theme\/)?_layouts\/preview\.html$/,
  ],
  // #736: the tidy shim's sandbox tests also check where the shells load it.
  "e2e/media-library-tidy.test.js": [
    /^(theme\/)?admin\/media-library-tidy\.js$/,
    /^(theme\/)?admin\/index.*\.html$/,
    /^(theme\/)?admin\/draft-media-fallback\.js$/,
  ],
  // #647 media-library draft sync: the unit sandbox also checks where the
  // three admin shells load it.
  "e2e/media-library-draft-sync.test.js": [
    /^(theme\/)?admin\/media-library-draft-sync\.js$/,
    /^(theme\/)?admin\/index.*\.html$/,
  ],
  "e2e/preview-bridge-payload.test.js": [/^(theme\/)?admin\/preview-bridge\.js$/],
  "e2e/preview-pane.test.js": [
    /^(theme\/)?admin\/preview-pane\.js$/,
    /^(theme\/)?admin\/config\.base\.yml$/,
    /^(theme\/)?admin\/index.*\.html$/,
  ],
  "e2e/cms-autosave.spec.js": [
    /^(theme\/)?admin\/(confirm-wrap-local-backup|autosave-on-hide)\.js$/,
    /^(theme\/)?admin\/index-test\.html$/,
  ],
  // Master visual gate — always include when *anything* visual could have
  // shifted. Our fanout patterns cover that.
  "e2e/visual-regression.spec.js": [
    POSTS,
    /^_tags\//,
    /^_projects\//,
    /^pages\//,
    /^index\.html$/,
    /^blog\/index\.html$/,
    /^projects\/index\.html$/,
    /^tags\/index\.html$/,
  ],
  // #1101 regression guard. Pure-fs lint, but it MUST run whenever a
  // real-prod loop workflow or the await-prod-deploy gate is edited — that
  // is exactly when the shared-concurrency / deploy-await invariants could
  // silently regress (workflow-*.test.js otherwise only run on fanout or
  // their own change).
  "e2e/workflow-prod-loop-serialized.test.js": [
    /^\.github\/workflows\/cms-publish-loop-prod\.yml$/,
    /^\.github\/workflows\/cms-media-roundtrip\.yml$/,
    /^\.github\/workflows\/cms-publish-loop-host\.yml$/,
    /^\.github\/actions\/await-prod-deploy\//,
  ],
  // #84 — the preview-media probe sentinel lint: a scaffolder change, either
  // fixture's sentinel/media-uploads path, or the canonical bytes.
  "e2e/scaffold-seeds-media-probe.test.js": [
    /^scaffold\/create-site\.js$/,
    /^e2e\/fixture-site\/assets\/images\/uploads\//,
    /^e2e\/fixture-site-singlepage\/assets\/images\/uploads\//,
    /^e2e\/fixtures\/tiny-pixel\.png$/,
  ],
  // #242 — the consumer-side dependabot.yml guard; its entire subject IS
  // this file. #244 extended it to ALSO read this repo's own
  // `.github/workflows/` tree — it derives the exact set of
  // `Adam-S-Daniel/cms-platform/*` dependency names pinned there and asserts
  // the github-actions ignore covers every one (with a non-vacuity check that
  // fails outright if that tree yields zero cms-platform `uses:` refs), so a
  // workflow diff must re-select it too.
  "e2e/dependabot-theme-gem-ignored.test.js": [/^\.github\/dependabot\.yml$/, /^\.github\/workflows\//],
  // #242 — the template + scaffold-output half. #244 extended its subject to
  // `examples/site/.github/workflows/` (same non-vacuity check).
  "e2e/scaffold-seeds-dependabot-ignore.test.js": [
    /^examples\/site\/\.github\/dependabot\.yml$/,
    /^examples\/site\/\.github\/workflows\//,
    /^scaffold\//,
  ],
  // #145 — pure-fs lint, but it MUST run whenever any branches:[main]-filtered
  // canonical caller (or the two platform self-* callers) or the shared YAML
  // helper changes — exactly when the retarget-`edited` trigger + base-change
  // gate could regress.
  "e2e/workflow-retarget-edited.test.js": [
    /^examples\/site\/\.github\/workflows\/dependabot-auto-merge\.yml$/,
    /^examples\/site\/\.github\/workflows\/deploy-preview\.yml$/,
    /^examples\/site\/\.github\/workflows\/e2e-tests\.yml$/,
    /^examples\/site\/\.github\/workflows\/parity-preview\.yml$/,
    /^examples\/site\/\.github\/workflows\/platform-pin-consistency\.yml$/,
    /^examples\/site\/\.github\/workflows\/preview-media\.yml$/,
    /^examples\/site\/\.github\/workflows\/secrets-scan\.yml$/,
    /^examples\/site\/\.github\/workflows\/visual-regression\.yml$/,
    /^\.github\/workflows\/self-dependabot-auto-merge\.yml$/,
    /^\.github\/workflows\/self-secrets-scan\.yml$/,
    /^e2e\/workflow-yaml-utils\.js$/,
  ],
  // #109 — repo settings as code. The manifest lint locks repo-settings.yml
  // shape + the MANAGED_REPO_KEYS SSOT + the release.yml fan-out cross-lock;
  // the audit unit test locks the normalization/diff/fingerprint helpers
  // against the live-captured fixtures.
  "e2e/repo-settings-manifest.test.js": [
    /^repo-settings\.yml$/,
    /^scripts\/audit-repo-settings\.js$/,
    /^\.github\/workflows\/release\.yml$/,
  ],
  "e2e/repo-settings-audit.test.js": [
    /^repo-settings\.yml$/,
    /^scripts\/audit-repo-settings\.js$/,
    /^e2e\/fixtures\/repo-settings\//,
  ],
};

// `-z` + `--no-renames` (cms-platform#539): the default output quotes any
// path with a non-ASCII byte, a quote or a newline
// (`"_layouts/caf\303\251.html"`, leading quote included), which no
// SPEC_RULES pattern matches; and rename detection reports only the
// destination, hiding a file moved out of a path a rule watches. Git runs
// through an argv array, so a branch name cannot reach a shell.
function getChangedFiles(baseRef, cwd = process.cwd()) {
  // Status cannot replace a failed diff: committed changes would disappear.
  // Capture stderr too, so an API caller can handle failure without leaking it.
  return execFileSync("git", ["diff", "--name-only", "-z", "--no-renames", `${baseRef}...HEAD`], {
    encoding: "utf8", cwd, maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"],
  }).split("\0").filter(Boolean);
}

// Parse `// @<key>: <value>` directives from the first ~500 bytes of a spec
// (above the first import or in the leading comment block):
//   @select-skip-when-head-ref-prefix: a, b  → skipWhenHeadRefPrefix (comma-
//                                              separated, trimmed, empties dropped)
//   @lane: local|real                       → lane (first wins)
// Unknown keys are ignored so old selectors don't fail on newer headers.
// Errors swallow to {} so a missing/unreadable file never breaks the
// selector — directives are an additive opt-out, not a contract.
function parseSpecDirectives(absPath) {
  const directives = {};
  let head;
  try {
    const fd = fs.openSync(absPath, "r");
    try {
      const buf = Buffer.alloc(500);
      head = buf.slice(0, fs.readSync(fd, buf, 0, 500, 0)).toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return directives;
  }

  // Allows leading whitespace inside a `/* ... */` block (` * @key: value`)
  // so a JSDoc-style header can carry directives too.
  const re = /^[\s/*]*@([a-z][a-z0-9-]*):[ \t]*([^\n\r]*)/gim;
  let m;
  while ((m = re.exec(head)) !== null) {
    const key = m[1].toLowerCase();
    const rawValue = m[2].trim();
    if (key === "select-skip-when-head-ref-prefix") {
      const values = rawValue.split(",").map((v) => v.trim()).filter(Boolean);
      if (values.length > 0) {
        directives.skipWhenHeadRefPrefix = (directives.skipWhenHeadRefPrefix || []).concat(values);
      }
    } else if (key === "lane" && directives.lane === undefined) {
      // A trailing `// — explanation` is stripped so reviewers can leave a
      // one-liner beside the directive. Invalid values are treated as
      // absent → caller defaults to `local`.
      const cleaned = rawValue
        .split("//")[0]
        .split(/[\s,;—-]/)[0] // first whitespace/punct token
        .trim()
        .toLowerCase();
      if (cleaned === "local" || cleaned === "real") directives.lane = cleaned;
    }
  }
  return directives;
}

// A spec's `@lane:`, defaulting to `local` when absent or invalid: the
// hermetic matrix that has no opinions about real GitHub state.
function parseLaneDirective(absPath) {
  return parseSpecDirectives(absPath).lane === "real" ? "real" : "local";
}

const defaultRepoRoot = () => path.resolve(__dirname, "..");

// Keep the repo-root-relative (or absolute) spec paths whose `@lane:`
// matches `lane`. `repoRoot` lets callers point at a fixture tree.
function filterByLane(specs, lane, options = {}) {
  const repoRoot = options.repoRoot || defaultRepoRoot();
  const wanted = lane === "real" ? "real" : "local";
  return specs.filter((spec) => {
    const abs = path.isAbsolute(spec) ? spec : path.join(repoRoot, spec);
    return parseLaneDirective(abs) === wanted;
  });
}

function selectSpecs(changedFiles, options = {}) {
  const skip = (reason) => ({ scope: "skip", reason });
  if (changedFiles.length === 0) return skip("No changed files detected — running baseline only.");

  const specs = new Set(ALWAYS_RUN);
  const repoRoot = options.repoRoot || defaultRepoRoot();
  // Resolved up-front so the fanout branch honors it too: on a `real` lane
  // `scope: "all"` means "every @lane: real spec", not "every spec".
  const resolvedLane =
    (options.lane !== undefined ? options.lane : process.env.TEST_LANE || "local").toLowerCase() === "real"
      ? "real"
      : "local";

  const fanoutHit = changedFiles.find((f) => FANOUT_PATTERNS.some((rx) => rx.test(f)));
  if (fanoutHit) {
    if (resolvedLane === "local") {
      return { scope: "all", reason: `Fanout file changed: ${fanoutHit} — running full matrix.` };
    }
    // A non-default lane can't return scope="all": the workflow's "all"
    // path runs `npx playwright test` with no spec list, which would also
    // pick up every local-marked spec. List every real-lane spec instead.
    let allSpecs;
    try {
      allSpecs = fs
        .readdirSync(path.join(repoRoot, "e2e"))
        .filter((f) => /\.(spec|test)\.js$/.test(f))
        .map((f) => `e2e/${f}`);
    } catch {
      allSpecs = [];
    }
    const laneSpecs = allSpecs.filter((s) => parseLaneDirective(path.join(repoRoot, s)) === resolvedLane);
    if (laneSpecs.length === 0) {
      return skip(`Fanout file changed: ${fanoutHit}, but no spec matches lane=${resolvedLane}.`);
    }
    return {
      scope: "subset",
      files: laneSpecs.sort(),
      reason: `Fanout file changed: ${fanoutHit} — running every lane=${resolvedLane} spec.`,
    };
  }

  // Direct: a spec file's own change includes itself.
  for (const f of changedFiles) {
    if (/^e2e\/.*\.(spec|test)\.js$/.test(f)) specs.add(f);
  }
  // Indirect: rules from SPEC_RULES.
  for (const [spec, patterns] of Object.entries(SPEC_RULES)) {
    if (changedFiles.some((f) => patterns.some((rx) => rx.test(f)))) specs.add(spec);
  }

  // A rule-matched spec may opt OUT on certain branches via its
  // `// @select-skip-when-head-ref-prefix:` header. The ALWAYS_RUN baseline
  // is intentionally exempt (tiny, and self-documenting the change).
  const headRef = options.headRef !== undefined ? options.headRef : process.env.GITHUB_HEAD_REF || "";
  const skippedByDirective = [];
  if (headRef) {
    for (const spec of [...specs]) {
      if (ALWAYS_RUN.includes(spec)) continue;
      const prefixes = parseSpecDirectives(path.join(repoRoot, spec)).skipWhenHeadRefPrefix;
      if (Array.isArray(prefixes) && prefixes.some((p) => headRef.startsWith(p))) {
        specs.delete(spec);
        skippedByDirective.push(spec);
      }
    }
  }

  // Lane filtering, last. ALWAYS_RUN is filtered too — a `real`-only run
  // shouldn't pay for the local-only baseline (compute-visual-diffs reads `_site/`).
  const skippedByLane = [];
  for (const spec of [...specs]) {
    if (parseLaneDirective(path.join(repoRoot, spec)) !== resolvedLane) {
      specs.delete(spec);
      skippedByLane.push(spec);
    }
  }

  if (!options.disableSkip) {
    // Changes ONLY to docs / READMEs / AGENTS.md need no browser specs.
    if (changedFiles.every((f) => /^(README\.md|AGENTS\.md|docs\/|\.agents\/skills\/)/.test(f))) {
      return skip("Only documentation changed — running baseline only.");
    }
    // Lane filtering dropped every spec: collapse to skip so the workflow
    // doesn't launch an empty shard.
    if (specs.size === 0) {
      return skip(`${changedFiles.length} file(s) changed but no spec matches lane=${resolvedLane}.`);
    }
    // Only the always-run baselines survived: identical to skip, and
    // sharding 3 sub-second file-comparison tests is pure overhead.
    if (specs.size === ALWAYS_RUN.length && ALWAYS_RUN.every((s) => specs.has(s))) {
      return skip(`${changedFiles.length} file(s) changed but none affect a non-baseline spec.`);
    }
  }

  const result = {
    scope: "subset",
    files: [...specs].sort(),
    reason: `Matched ${specs.size} spec(s) from ${changedFiles.length} changed file(s).`,
  };
  if (skippedByDirective.length > 0) result.skippedByDirective = skippedByDirective.sort();
  if (skippedByLane.length > 0) result.skippedByLane = skippedByLane.sort();
  return result;
}

// How many parallel matrix shards the e2e job should fan out to. The full
// 4-way matrix exists for scope=all (every spec, three browsers, four
// viewports = ~80 test minutes); paying that bring-up cost for a 30-test
// subset is pure overhead. Heuristic, not measurement-driven. The required
// check is `e2e (1)`, so this MUST always include shard 1; the workflow
// turns shard_count=N into the matrix [1..N], which guarantees that.
function pickShardCount(scope, files) {
  if (scope === "skip") return 1;
  if (scope !== "subset") return 4; // "all", or unknown — fail safe to the full matrix
  const browser = (files || []).filter((f) => f.endsWith(".spec.js") && !HEAVY.has(f)).length;
  return browser <= 2 ? 1 : browser <= 6 ? 2 : 4;
}


// ── @parity-preview selector ─────────────────────────────────────────
// The @parity specs that hit the live preview-pr<N>.adamdaniel.ai
// surface (not /admin/index-local.html). Driven by .github/workflows/
// parity-preview.yml. The other three @parity-tagged specs
// (cms-link-crawler / manual-walkthrough-{contributor,content-guide})
// drive Decap's local_backend at /admin/index-local.html and self-skip
// on any non-local TARGET — they stay covered by the normal e2e matrix.
//
// A SELECTED SPEC MUST BE A RUNNABLE SPEC. parity-preview.yml runs only on
// consumers and sets SITE_ROOT, so playwright.config.js testIgnores every
// PLATFORM_META_SPECS entry for it — and it passes the selected paths straight
// to `npx playwright test <paths>`. Name a spec here that the config ignores
// there and Playwright collects nothing and exits 1 with "No tests found",
// reddening `parity / parity`, a REQUIRED context on both consumers.
// `e2e/admin-bundle-parity.spec.js` was that spec until 2026-09-04: it is
// registered PLATFORM_META (it reads the platform's own theme/admin tree, which
// admin-spec-source-read-lint and the #16 recurrence guard both insist on), so
// it never ran on a consumer — but SPEC_RULES maps `admin/**` to it, so an
// admin-only PR selected it ALONE and hard-failed on an empty run
// (jodidaniel.com#247). Removed from this list; the two lists are now held
// disjoint by e2e/parity-preview-runnable-on-consumer.test.js.
const PARITY_PREVIEW_SPECS = [
  "e2e/console-clean.spec.js",
  "e2e/draft-isolation.spec.js",
  "e2e/image-alt-text.spec.js",
  "e2e/page-frame.spec.js",
  "e2e/sitemap.spec.js",
];

// PROBE-LESS selector (#1815 follow-up): a preview probe is only
// meaningful when the PR changes the DEPLOYED preview site. So this
// selector NEVER fires for a file deploy-preview wouldn't deploy for —
// even if that file is a @parity-preview spec's own source or a shared
// test helper named in SPEC_RULES.
//
// Two probe-less rules, both anchored on affectsDeployedPreview:
//   1. NO "direct edit" branch. Bare-editing a @parity-preview spec
//      (e.g. e2e/sitemap.spec.js) deploys no preview, so demanding a
//      parity-preview probe for it hard-fails after ~20 min waiting for
//      a preview that never built (the real incident this fixes). The
//      edited spec STILL runs in the normal e2e matrix (against prod
//      for @parity) via selectSpecs' direct-edit rule — we only drop
//      its demand for a *preview* probe here.
//   2. Salience (RENDER_FANOUT + SPEC_RULES) is computed only over
//      changedFiles that affectsDeployedPreview. This keeps every
//      deployed-content trigger (_posts/, _layouts/, _config.yml,
//      assets/, admin/, …) — each of which also makes deploy-preview
//      build — while dropping test-code triggers like
//      e2e/public-content.js (a SPEC_RULES entry for sitemap/
//      console-clean/image-alt) that change no deployed output.
//
// RENDER-fanout-not-TEST-fanout (#1723) reasoning still holds: the
// local-matrix selector fans out on BOTH sets, but parity-preview must
// fan out only on RENDER changes — test/CI fanout (e2e-tests.yml,
// package-lock.json, playwright config, e2e/base.js) changes test
// execution, not the deployed site. affectsDeployedPreview is the
// belt-and-braces enforcement: every one of those test-infra files is
// also paths-ignored by deploy-preview, so the pre-filter drops them
// too.
function selectParityPreviewSpecs(changedFiles) {
  // Restrict to files deploy-preview would actually build a preview
  // for. Anything paths-ignored (e2e/**, docs/**, package.json, …)
  // can't make a preview exist, so it can't justify a preview probe.
  const deployAffecting = changedFiles.filter((f) => affectsDeployedPreview(f));
  if (deployAffecting.some((f) => RENDER_FANOUT_PATTERNS.some((p) => p.test(f)))) {
    return [...PARITY_PREVIEW_SPECS];
  }
  return PARITY_PREVIEW_SPECS.filter((spec) =>
    (SPEC_RULES[spec] || []).some((p) => deployAffecting.some((f) => p.test(f))),
  );
}

module.exports = {
  ALWAYS_RUN,
  FANOUT_PATTERNS,
  RENDER_FANOUT_PATTERNS,
  TEST_INFRA_FANOUT_PATTERNS,
  SPEC_RULES,
  HEAVY,
  PARITY_PREVIEW_SPECS,
  affectsDeployedPreview,
  selectSpecs,
  selectParityPreviewSpecs,
  getChangedFiles,
  parseSpecDirectives,
  parseLaneDirective,
  filterByLane,
  pickShardCount,
};

// The legacy `DEPLOY_PREVIEW_PATHS_IGNORE` export (once an eagerly-computed
// array) as a LAZY getter, so plain `require()` of this module performs no I/O.
Object.defineProperty(module.exports, "DEPLOY_PREVIEW_PATHS_IGNORE", {
  enumerable: true,
  get: getDeployPreviewPathsIgnore,
});

if (require.main === module) {
  const args = process.argv.slice(2);
  const baseIdx = args.indexOf("--base");
  const baseRef = baseIdx >= 0 ? args[baseIdx + 1] : "origin/main";
  const parity = args.includes("--parity-preview");
  const print = (result) => process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  let changed;
  try {
    changed = getChangedFiles(baseRef);
  } catch {
    const reason = "Could not determine changed files; running all applicable tests.";
    process.stderr.write(`Warning: ${reason}\n`);
    print(
      parity
        ? { scope: "subset", files: [...PARITY_PREVIEW_SPECS], reason }
        : { scope: "all", reason, shard_count: pickShardCount("all") },
    );
    process.exit(0);
  }
  // --parity-preview emits the @parity-preview subset for the
  // parity-preview workflow's salient detector, in the same JSON envelope
  // so the workflow can ${{ fromJSON(...) }} the file list directly.
  if (parity) {
    const files = selectParityPreviewSpecs(changed);
    print({
      scope: files.length ? "subset" : "skip",
      files,
      reason: files.length
        ? `Matched ${files.length} parity-preview spec(s) from ${changed.length} changed file(s).`
        : `${changed.length} file(s) changed; no parity-preview spec applies.`,
      changedFiles: changed,
    });
    process.exit(0);
  }
  // GITHUB_HEAD_REF is set by GHA on `pull_request` events; empty for
  // `schedule` / `workflow_dispatch` / `push`, which disables directive
  // filtering (every annotated spec stays selected).
  const result = selectSpecs(changed, { headRef: process.env.GITHUB_HEAD_REF || "" });
  result.changedFiles = changed; // traceability
  // Layer 2: a recommended shard count so the workflow can scale the matrix
  // to the subset's size; shard 1 (the required `e2e (1)`) is always in it.
  result.shard_count = pickShardCount(result.scope, result.files);
  print(result);
}

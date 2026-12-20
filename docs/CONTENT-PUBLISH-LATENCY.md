# Content publish latency: the content route

**Status: a content route shipped on 2026-11-19 (v0.1.181), simpler than the
2026-10 proposal the owner shelved on 2026-10-02.** "What shipped" is the
system as it is, "The 2026-12 migration question" is a standing decision, and
the rest is historical record.

Contents:

- [What shipped](#what-shipped)
- [The 2026-10 proposal (historical)](#the-2026-10-proposal-historical-shelved-2026-10-02-superseded-above)
- [Constraints a revival must respect](#constraints-a-revival-must-respect)
- [Defects found that outlive the shelving](#defects-found-that-outlive-the-shelving)
- [The 2026-12 migration question](#the-2026-12-migration-question-decided-2026-12-20-stay-on-git-and-decap)
- [Re-measuring](#re-measuring)

## What shipped

**Why.** adamdaniel.ai PR 5001 (2026-11-18): a three-line post whose featured
image had alt text failed eight e2e projects, because one spec still required
`alt=""`. Nothing was wrong with the post, but every publish had to pass the
whole machinery suite, so any brittle or content-sensitive test could block one.

**The rule.** A pull request that changes CMS content only is gated by the
checks about the content. `e2e/content-route.js` decides `content` or `full`
from the pull request's net diff; the composite `.github/actions/content-route`
gathers its inputs. On `content`:

| Check | On the content route |
|---|---|
| `e2e / e2e` | Every project job decides the route, skips its work and succeeds. No browser test runs. |
| `site-verify / site-verify` | Builds the site and runs the site's verifier and the escaping lint; skips only the verifier's self-tests. |
| `visual-regression / approve-regression` | Already skipped for folder collections; a CMS edit to a file collection (`file: _data/x.yml` in the seam) now skips the review too. |
| `parity / parity` | Unchanged. For a `_posts/` change `selectParityPreviewSpecs` runs `console-clean`, `draft-isolation`, `image-alt-text` and `sitemap` against the preview, so these CAN block a publish on the author's own content (an image with no alt, an embed that logs a console error). |
| Everything else | Unchanged: content guard, secrets scan, preview deploy and media probe, prerelease guard. |

**`content` is the narrow answer; every doubt is `full`.** `content` requires a
same-repository `cms/` branch, a checked-out merge commit that is that pull
request's, and every changed path to be:

- a plain add, edit or delete of a regular file (no symlink, submodule,
  executable bit or type change);
- CMS-managed content per `scripts/content-pr-guard.js` (base collections plus
  the seam), where a seam folder counts only if it is one top-level underscore
  directory that is not Jekyll machinery;
- a Markdown entry in a collection folder, or a plain media file in the uploads
  folder (`pages/home.html`, `uploads/sw.js` and an `.svg` are `full`);
- not salient to `e2e/visual-regression-salient.js` (a `_tools/` entry is
  `full`: its page embeds an app).

A file collection is `content` only when it is a data file under `_data/`,
edited (not added or deleted), and not the site's coming-soon mode file
(`cms.site_gate.path`): going live runs the whole suite and its visual review.
A file collection pointed at `_config.yml`, or a gate path not in normal form,
is `full`. The seam and `_config.yml` are read from the **base** commit, so a
pull request cannot widen its own route. No pull request, no merge commit, an
uncomputable diff or a throwing classifier: `full`. A wrong `full` costs
minutes; nothing may guess toward `content`.

**The classifier does not trust the tree it judges.** It runs from
`<workspace>/.cms-platform` inside the pull request's checkout, where a bare
`require("yaml")` would resolve a committed `<workspace>/node_modules/yaml`
and let the pull request print `content` for anything (found by independent
review, along with the same hole in the visual review classifier). Both load
the parser only from the absolute install directory outside the workspace
(`e2e/trusted-yaml.js`). **Keep it that way: a classifier that can skip tests
or a review requires its own files by relative path and nothing by name.**

**What the route does not check: front matter.** A page may set `permalink:`
or `layout:` to whatever its CMS fields allow, so "content cannot change the
machinery" is about files, not URLs. The site's post-build verifier, run on
every pull request of a site that has one (both consumers do), guards what the
built site serves. Base collections a site switched off
(`cms.base_collections`) still count as content, as in `content-pr-guard.js`.

**What a content pull request no longer gets, and what covers it.**

- The matrix's browser tests of the new page. The four parity specs above
  still look at it in a browser; the site's verifier gates the build (an
  assertion may fail only on a broken build, never on a legitimate authoring
  choice); the author sees the per-PR preview.
- **Two files on one address** (#1061): a page with permalink `/tags/`
  replaced the tags index, which Jekyll only warns about. `site-verify.yml` now
  fails it on both routes and both sites (`scripts/destination-conflicts.rb`
  asks Jekyll for every written file's destination). Still unchecked on both
  routes: an unclosed tag in a post's first paragraph copied raw into the
  excerpt, and an entry's `layout:`.
- Every pull request that is not content-only (release candidates, platform
  bumps, dependency and tooling PRs) still runs the suite against each site's
  real content. A spec a published post would fail (for example
  `image-alt-text.spec.js` on an inline image with no alt) fails there, where
  an engineer is already looking. Fix the spec or the content there.

**Why not the 2026-10 focused lane.** It needed a new browser lane, a router
with a gate truth table and a three-release caller migration. This keeps every
job name, required context and caller: the decision is one step inside each
existing job, so one release delivers it and constraint 1 below never applies,
and it reuses two existing path taxonomies (constraint 6). It supersedes
[Rejected: skipping tests per diff](E2E-PARALLELISM.md#rejected-skipping-tests-per-diff)
for content pull requests only.

**Measured.** Before (adamdaniel.ai, 76 merged `cms/*` PRs): open-to-merge
median 608 s (min 452, p90 746); the critical path was `site-verify` at 8-10
min (its self-tests rebuilt the site twice) and `e2e / e2e` at about 5.5 min.
After (11 real content PRs, all routed `content`):

| Site | Pull request | Open or push to merge | To deployed |
|---|---|---|---|
| adamdaniel.ai | [5011](https://github.com/Adam-S-Daniel/adamdaniel.ai/pull/5011), the post blocked on 2026-11-18 | 113 s | 149 s |
| adamdaniel.ai | 5013-5020, eight publishes through the real editor ([run 44576686618](https://github.com/Adam-S-Daniel/adamdaniel.ai/actions/runs/44576686618)) | 43-102 s (median 62 s) | not timed |
| jodidaniel.com | [542](https://github.com/jodidaniel/jodidaniel.com/pull/542), a folder collection entry | 81 s | 132 s |
| jodidaniel.com | [543](https://github.com/jodidaniel/jodidaniel.com/pull/543), `_data/about.yml`; visual generate skipped, approve passed | 71 s | 144 s |

On 5011, `e2e / e2e` finished at 35 s, `site-verify` at 41 s and
`parity / parity` at 110 s: the preview's parity probe is now the critical
path. A publish is roughly eight times faster than that morning. The
jodidaniel.com PRs were opened by hand because that site's publish loops run no
test without the base collections
([#1068](https://github.com/Adam-S-Daniel/cms-platform/issues/1068)).

**Tests.** `e2e/content-route.test.js`: the rule as a table; the composite
over a real merge commit with `npm` stubbed and the platform as a real
directory (a symlink would hide the `node_modules` hole); a committed `yaml`
module that must never run; every work step of `e2e-tests.yml` after the route
carrying exactly the route condition; the visual review skip.
`e2e/salience-git-paths.test.js` runs the visual review step on a data-file
edit; `e2e/site-verify.test.js` holds the verifier's half.

## The 2026-10 proposal (historical; shelved 2026-10-02, superseded above)

Measured and designed against v0.1.122 on 2026-10-01; nothing was built. Re-check
before relying on any of it.

**What it proposed.** Route consumer PRs by what they change: content-only PRs get
a focused check of the changed pages (phone, tablet, desktop: readable content,
working images and embeds, no horizontal scroll) instead of the full matrix.

**Baseline** ([adamdaniel.ai PR 3941](https://github.com/Adam-S-Daniel/adamdaniel.ai/pull/3941),
one 3-line post): all non-E2E checks green at 0m56s, `e2e / e2e` at 3m13s,
merged 3m18s, deployed 4m04s. Across 19 `cms/*` PRs, open-to-merge median
195 s. Per E2E job, 60-70 s passed before the first test (browser provisioning
31-45 s); a `fetch-depth: 0` checkout cost 14-20 s versus 2-3 s shallow.

**Design, in brief.** Select affected pages by diffing the base and head
`_site` builds (a build takes about a second), not by modeling slugs or
references. Read the net diff with
`git diff --name-status -z --no-renames HEAD^1 HEAD` on a `fetch-depth: 2`
merge ref; any machinery or unknown path is `full`, an error fails the gate.
Keep canaries on the content route. Keep `e2e` the only required job name, with
no `timeout-minutes` or `concurrency`; see
[Rejected: generating the matrix from a setup job](E2E-PARALLELISM.md#rejected-generating-the-matrix-from-a-setup-job).
Before gating, run the lane's assertions over every existing page of both
sites: `/` and `/blog/` change on every post.

## Constraints a revival must respect

1. **One release cannot migrate the callers.** A bump never edits an existing
   caller's `on:` block, so a caller's `paths-ignore` outlives the template that dropped
   it, and a docs-only PR then waits forever on `e2e / e2e` with pin-consistency green.
   The stub was dropped on 2026-12-14 for that reason's mirror image (it raced the real
   lane); `e2e/consumer-required-check-mirrors.test.js` keeps the bump pull request red
   until each site's caller drops `paths-ignore`, by hand, once per site. The rule and
   its incident: `docs/CI-INVARIANTS.md`, "A required context has one publisher".
2. **Paths must be NUL-delimited.** Default `git diff --name-only` quotes a
   non-ASCII path, so no `^_posts/` rule matches it. The salience readers use
   `-z` since v0.1.126.
3. **jodidaniel.com's gate is closed** (`site_live: false`): content edits
   change no public output. Verify content on a scratch build with
   `cms.site_gate` forced open.
4. **Builds are not byte-stable.** Two builds minutes apart differ in
   `feed.xml`, `sitemap.xml`, the canary page, the canary project, a canary
   tag's page and feed, and `tools/claude-memory-map`. Pin time or always include them.
5. **`_site/e2e/` is legitimate** (the canary collection's output): test source
   paths, not `_site` directory names.
6. **Three path taxonomies already exist**: `e2e/select-specs.js`,
   `e2e/visual-regression-salient.js` and `scripts/content-pr-guard.js`. Reuse
   one; do not add a fourth.
7. **`_tools/**`, `assets/tools/**`, `assets/widgets/**` and
   `_data/tool_sources/**` stay on `full`** with their visual-review policy.
8. **The required contexts do not change**, so no ruleset edit is involved.

## Defects found that outlive the shelving

Grouped under [cms-platform#529](https://github.com/Adam-S-Daniel/cms-platform/issues/529)
(reconciled 2026-11-03; parent completion waits on child evidence).

| Defect | Status | Tracker |
|---|---|---|
| Quoted paths reached the salience check (`visual-regression.yml` `detect`, `e2e/detect-changed-pages.js`, `preview-media.yml`, `e2e/select-specs.js`), so a non-ASCII salient name read as non-salient | Fixed in v0.1.126 ([#565](https://github.com/Adam-S-Daniel/cms-platform/pull/565)): NUL-delimited `git diff --name-only -z` | [#539](https://github.com/Adam-S-Daniel/cms-platform/issues/539), closed |
| jodidaniel.com's verifier skipped most groups with the gate closed | Fixed 2026-10-04 by [jodidaniel.com#313](https://github.com/jodidaniel/jodidaniel.com/pull/313) (verifies the open-gate build too) | [jodidaniel.com#306](https://github.com/jodidaniel/jodidaniel.com/issues/306), closed |
| adamdaniel.ai `site-verify` was a 7 s no-op (no verifier) | Fixed 2026-10-04 by [adamdaniel.ai#4006](https://github.com/Adam-S-Daniel/adamdaniel.ai/pull/4006) | [adamdaniel.ai#3970](https://github.com/Adam-S-Daniel/adamdaniel.ai/issues/3970), closed |
| No `table` or `iframe` rule in `theme/assets/css/main.css`: wide tables and fixed-width iframes scrolled the page on a phone | Rule in v0.1.126 ([#555](https://github.com/Adam-S-Daniel/cms-platform/pull/555)); proportional iframes (default 16:9, inline `aspect-ratio` override, undimensioned frames keep their height) in v0.1.157 ([#804](https://github.com/Adam-S-Daniel/cms-platform/pull/804)). Open: see [#540](#local-candidate-verification-for-responsive-content-540) | [#540](https://github.com/Adam-S-Daniel/cms-platform/issues/540), open |
| Full-history checkouts on the critical path (`visual-regression.yml` `detect`, `parity-preview.yml`, `preview-media.yml`) | Fixed in v0.1.126 ([#565](https://github.com/Adam-S-Daniel/cms-platform/pull/565)): `fetch-depth: 2` plus `e2e/ensure-merge-base.js`. See [#541](#second-consumer-checkout-evidence-541) | [#541](https://github.com/Adam-S-Daniel/cms-platform/issues/541) |

### Second-consumer checkout evidence (#541)

adamdaniel.ai medians, three `pull_request` runs before (v0.1.125) and after
(v0.1.126): `detect` 16 s → 9 s (checkout 10 s → 1 s,
[before](https://github.com/Adam-S-Daniel/adamdaniel.ai/actions/runs/37181483694/job/111374795291),
[after](https://github.com/Adam-S-Daniel/adamdaniel.ai/actions/runs/37185052769/job/111385134290));
`parity-probe` 28 s → 16 s (noisy;
[before](https://github.com/Adam-S-Daniel/adamdaniel.ai/actions/runs/37181483680/job/111374795567),
[after](https://github.com/Adam-S-Daniel/adamdaniel.ai/actions/runs/37185052742/job/111385134369));
`media-probe` 19 s → 13 s
([before](https://github.com/Adam-S-Daniel/adamdaniel.ai/actions/runs/37181483634/job/111374795274),
[after](https://github.com/Adam-S-Daniel/adamdaniel.ai/actions/runs/37185052774/job/111385134381)).

jodidaniel.com (audit of 2026-10-02 to 2026-10-05 runs, around
[jodidaniel.com#315](https://github.com/jodidaniel/jodidaniel.com/pull/315)):
its checkouts were already 1-2 s, so no speedup was established (the history
helper took 4 s in one bump `detect`). The sampled non-rendering and
release-bump pairs (e.g. `parity-probe`
[18 s](https://github.com/jodidaniel/jodidaniel.com/actions/runs/37178627528/job/111366428709)
→ [14 s](https://github.com/jodidaniel/jodidaniel.com/actions/runs/37201391537/job/111433641678))
all succeeded with the same skip outcomes, but differed in workload.

**Outcome equivalence, closed 2026-11-03** offline: salience, parity selection
and the media gate are pure functions of the diff list, so
[the comparison](evidence/2026-11-03-merge-base-full-vs-shallow.md) rebuilt
the merge commits of 181 merged PRs across both consumers plus 58
long-lived-branch cases, diffed each with full history and with the depth-2
checkout plus `ensure-merge-base.js`, and found zero differences.

### Local candidate verification for responsive content (#540)

`e2e/responsive-overflow.spec.js` runs in `chromium-desktop-1080` (the
required fixture public lane) and in consumers' `chromium-mobile`. It checks
four viewport widths, table scroll reachability and containment, and iframe
accessibility, and since 2026-11-03 the iframe ratios on **every** layout,
not only when `homeUsesThemeLayout()`: a site-owned layout does not load the
theme CSS, so it must carry the rules in its own stylesheet (the single-page
fixture does).

Evidence so far (all local or static, none against a live consumer page):

- Builds of both consumers' real layout shapes with neutral synthetic data and
  the candidate rules passed all eight overflow cases per layout; removing
  either the dimensioned-iframe or the table rule failed all eight.
- On 2026-11-03 a jodidaniel.com build passed 4 with
  [jodidaniel.com#470](https://github.com/jodidaniel/jodidaniel.com/pull/470)'s
  ratio rule and failed 3 (360, 390, 768 px) with its `main` stylesheet.
  **Merge that PR before the release carrying the spec.**
- On 2026-10-07, adamdaniel.ai's served `main.css` had the iframe and table
  rules; jodidaniel.com's served CSS lacked the dimensioned-iframe rule.

**Open:** the tracker needs a consumer page with a bare Markdown table and a
fixed-width iframe, or the
[owner's acceptance](https://github.com/Adam-S-Daniel/cms-platform/issues/540#issuecomment-5986221705)
of fixtures plus consumer CI instead.

## The 2026-12 migration question (decided 2026-12-20: stay on Git and Decap)

Asked on 2026-12-18: how much of a publish's wait comes from keeping content in
Git, and would a database remove it? Measured, weighed and decided by the owner
on 2026-12-20. The numbers and all four options:
[`docs/evidence/2026-12-20-git-or-database-publish-wait.md`](evidence/2026-12-20-git-or-database-publish-wait.md).

- **Publishing stays on Git and Decap.** No database behind the editor, no page
  rendered on request, and no save that goes live outside Git.
- **Content does not commit straight to `main`.** It would save about 75 s a
  publish, and it would cost the things that time buys: `consumer-main` has no
  bypass actor by design, the checks on a `cms/` pull request catch a bad edit
  before it merges, and drafts, previews and the `/admin` status words all
  rest on that pull request.
- **Why the wait is acceptable.** A content publish merges about 85 s after
  Save and is live about 45 to 55 s later. Since the 2026-12-18 loop trims
  none has taken over 5 minutes on either site. Both numbers come from
  test-loop publishes; no editor's publish fell in the sample.
- **Dropping the preview for content would not help** (a finding of the
  measurement, not an owner decision). The preview deploy finishes before the
  parity probe needs it, by 4 to 17 s on the pull requests measured.
- **The one change recommended out of it:** check for due scheduled posts
  every 15 minutes instead of once a day
  ([#1274](https://github.com/Adam-S-Daniel/cms-platform/issues/1274), item 5).
  A daily check was the largest wait and needs no migration to remove.
- **Deferred:** folding the skipped `e2e / project` jobs into one. See
  [Deferred: one detect job for content-only pull requests](E2E-PARALLELISM.md#deferred-one-detect-job-for-content-only-pull-requests-2026-12-20).

Reopen it only on one of the triggers in section 4 of the evidence file: slow
publishes return, an editor needs a save live in seconds, or real publishes
become frequent.

## Re-measuring

Job and step durations: see
[Re-measuring](E2E-PARALLELISM.md#re-measuring). Open-to-merge for content PRs:

```bash
gh pr list --repo <owner>/<repo> --state merged --limit 80 \
  --json number,createdAt,mergedAt,headRefName --jq '
  [.[] | select(.headRefName | startswith("cms/"))
       | ((.mergedAt | fromdateiso8601) - (.createdAt | fromdateiso8601))]
  | sort | {n: length, min: .[0], median: .[(length / 2 | floor)], max: .[-1]}'
```

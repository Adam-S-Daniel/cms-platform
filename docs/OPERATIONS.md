# Operations: running, diagnosing and approving things by hand

The how-tos AGENTS.md points at. Each guards a real cost: a wasted prod-mutating loop
run, an approval on the wrong evidence, a release that fails validation.

Contents:

- [Verify](#verify)
- [Environment gotchas (this machine / web)](#environment-gotchas-this-machine--web)
- [Approving `regression-review` on a render-neutral PR](#approving-regression-review-on-a-render-neutral-pr)
- [A validation dispatch tests the code that is REACHABLE, not the code you merged](#a-validation-dispatch-tests-the-code-that-is-reachable-not-the-code-you-merged)
- [Diagnose a failed loop run from its ARTIFACTS, not from the logs](#diagnose-a-failed-loop-run-from-its-artifacts-not-from-the-logs)
- [Pre-run the required lint lane locally](#pre-run-the-required-lint-lane-locally)
- [Install the e2e fixture's gems into the fixture, not the system gem path](#install-the-e2e-fixtures-gems-into-the-fixture-not-the-system-gem-path)
- [One release at a time, and nothing merges to a site while it validates](#one-release-at-a-time-and-nothing-merges-to-a-site-while-it-validates)
- [What makes a site deploy](#what-makes-a-site-deploy)
- [Pages and feeds revalidate; only assets cache for a day](#pages-and-feeds-revalidate-only-assets-cache-for-a-day)
- [The production 404 page is never cacheable](#the-production-404-page-is-never-cacheable)
- [CloudFront invalidation budget](#cloudfront-invalidation-budget)
- [Before deleting anything from a consumer, grep the PLATFORM too](#before-deleting-anything-from-a-consumer-grep-the-platform-too)

## Verify

Before claiming a change is done, run both generators against throwaway inputs and
syntax-check what you touched:

```bash
ruby scripts/render-decap-config.rb <site> <site>/_site   # Decap render
node scaffold/create-site.js /tmp/x --yes --domain d --repo d --owner o   # scaffolder
# workflows: parse with a YAML library + bash -n the run: blocks
```

Playwright clears its `outputDir` before a run: keep scratch configs, served fixtures,
mutation sources and stubs outside it, and give each scratch config its own output
directory, or a verifier deletes its own inputs.

## Environment gotchas (this machine / web)

- **The local checkout can be STALE/detached.** `git fetch`, confirm against
  `origin/main`, and branch off `origin/main`; an old checkout predates landed moves
  (e.g. `admin/` → `theme/admin`).
- The **web** GitHub MCP connector can't create repos (403); use `gh` locally.
- Background sessions: editing a non-cwd checkout trips a worktree-isolation prompt on
  Edit/Write; writing `.claude/settings.json` is blocked as self-modification.

### A live repo-settings check may be IMPOSSIBLE from the session (v0.1.76)

A sandboxed session's egress proxy returns **403 for `/actions/variables` and
`/actions/secrets`**, so it cannot verify whether a credential is provisioned. **Say so;
don't assert either way.** Design credential-dependent features to **fail SOFT**: a
missing credential produces a notice naming the EXACT knobs, never a crash or a silent
no-op, so "never onboarded" stays distinguishable from "misconfigured"
(`repo-settings-apply.yml` has this shape).

The exception: `platform-bump.yml` and `dev-hooks-sync.yml` cannot work on `GITHUB_TOKEN`,
so without the CMS automation App (`CMS_AUTOMATION_APP_ID` /
`CMS_AUTOMATION_APP_PRIVATE_KEY`, #238; no PAT fallback since v0.1.103, no
`GITHUB_TOKEN` fallback since #871) they fail with an `::error::` naming both knobs
(lint-locked by `e2e/app-token-platform-writers.test.js`). To tell whether a consumer
has the App, look for the `::notice::Minted …` line in a bump run's log.

## Approving `regression-review` on a render-neutral PR

`visual-regression` screenshots the PR against **production**, which lags `main`, so a
version-bump or delete-only PR routinely reports pre-existing drift and parks on the
manual `regression-review` gate.

- Do NOT re-run hoping it flips, and do NOT widen `e2e/detect-changed-pages.js` or the
  caller's `paths:` content-skip list: both are lint-locked
  (`e2e/visual-regression-content-skip.test.js`, `e2e/visual-regression-skip-review.test.js`)
  and widening either blinds the gate for every PR.
- `Visually different ≥ 1` with `Text changed: 0` is the false-positive signature
  (v0.1.73).
- Before approving, BOTH must hold: `git diff --stat <old-tag> <new-tag> -- theme/` is
  EMPTY, and every deleted asset is unreferenced across `_layouts/`, `_includes/`, the
  index page and `_config.yml`. If either fails, review the pixels; don't approve.
- Then approve: `gh api repos/<owner>/<repo>/actions/runs/<run-id>/pending_deployments`
  (read the environment id and `current_user_can_approve`), then
  `gh api -X POST .../pending_deployments -f state=approved -F "environment_ids[]=<id>"`.
  The approver must be a configured reviewer of the environment
  (`docs/CONSUMER-PROVISIONING.md`).

## A validation dispatch tests the code that is REACHABLE, not the code you merged

A host-loop run costs over an hour (`cms-publish-loop-host.yml`: five prod-mutating
specs at `--workers=1`, `timeout-minutes: 180`), so dispatching against the wrong bytes
burns a cycle:

- **The CDN still serves the old admin.** `deploy-production` fires
  `create-invalidation` without waiting for it, so a green deploy is not proof `/admin`
  changed. **Curl the served asset for the new symbol first:**
  `curl -s https://<apex>/admin/<file>.js | grep <new-symbol>`.
- **A stale branch.** `gh workflow run` on a dead feature branch runs that branch's
  code. Dispatch on current HEAD; delete merged branches.

For a gem-shipped `/admin` change: land the consumer bump, let `deploy-production`
finish, verify the served asset, then dispatch.

Watching such a run outlasts one watcher (background Bash stops at its `timeout`,
`Monitor` at 30 min). **Pass `timeout` explicitly and re-arm on the stop notice**,
checking `gh run view "$RUN" --json status,conclusion` first: a stop is not a
completion. See `skills/ci-watcher-loops/SKILL.md`.

## Check the live admin from your own signed-in browser

The e2e suite seeds a token and skips the real sign-in, so a green run is not
proof that the buttons work for an editor. `scripts/live-admin-smoke.js` is the
manual check: open the site's `/admin/`, sign in, paste the file into the
DevTools console. It is read-only and prints which layer is broken.

## Diagnose a failed loop run from its ARTIFACTS, not from the logs

`gh run download <run-id>`, then read `test-failed-1.png` and `error-context.md` BEFORE
theorizing. These specs catch Decap UI-state bugs (a Save button gone `disabled`, a toast
that already faded) that a log cannot show, and a wrong guess costs an hour-long cycle
(v0.1.36 was cracked by the screenshot after two wrong log-based root causes).

## Pre-run the required lint lane locally

`node-unit-lints` is REQUIRED and the cheapest to reproduce. From `e2e/`:

```bash
TARGET=prod PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 \
  npx playwright test --project=chromium-light --reporter=line ./*.test.js
```

Run the WHOLE set: the lints cross-reference each other. It passes on a fresh checkout
after `npm ci`, shallow clone included: a spec that needs a Jekyll build, gitleaks or
another absent tool skips itself. A red is a real failure, so do not write one off as the
environment.

## Install the e2e fixture's gems into the fixture, not the system gem path

With `GEM_HOME` unset, bundler targets an unwritable `/var/lib/gems`, which blocks every
lint needing the fixture's `bundle exec` (e.g. `e2e/base-collections-skip-meta.test.js`).
Once per fresh checkout (`.bundle/` is gitignored, so it doesn't travel):

```bash
cd e2e/fixture-site && bundle config set --local path vendor/bundle && bundle install
```

## One release at a time, and nothing merges to a site while it validates

`release.yml` records each consumer's `main` and each candidate PR's head when
validation starts, and refuses to tag if either moved ("Consumer revisions changed
during validation", "Candidate or production changed during validation";
`scripts/release-candidate-gate.js`). Any merge to a site's `main` in that window fails
the release: another release's bump, an editor's publish, a loop's fixture PR (v0.1.181
failed twice this way with two sessions releasing at once). It fails safe (no tag);
dispatch again.

A merge to THIS repo's `main` in that window can fail it too, at the very end: "Create
the release" gets `HTTP 403: Resource not accessible by integration`. This happened once,
to v0.1.213's first run ([48412475496](https://github.com/Adam-S-Daniel/cms-platform/actions/runs/48412475496)):
`main` took three pushes during the candidate wait, one of them Dependabot's action-pin
bump #1243 to a workflow file, and the same version dispatched again on the new `main`
tagged cleanly. The likely cause is that workflow-file change: the token can write
contents but not workflows, and the tagged commit's workflow files no longer matched
`main`'s. That was not isolated by a test, and the release-tag App that cuts the tag since
v0.1.235 also has Contents permission only, so treat any merge in the window as a risk. No
tag is made; dispatch again on the current `main`.
A failed create now ends with one `Release not created` error giving how many commits
`main` is past the dispatched commit and how many files under `.github/workflows/`
changed in between (0 and 0 means `main` did not move: read `gh`'s own message).

Before dispatching:

- No other `release.yml` run is in progress, no `site-bump-when-quiet.yml` run is about to
  dispatch (it checks for an unfinished release only every 2 minutes; `gh run list
  --workflow site-bump-when-quiet.yml`), and no site bump PR is open on either site
  (`gh pr list --repo <site> --search "head:platform/bump-"`). A release whose bump has
  not been dispatched yet does not block the next one: since Dec 18 2026 the site bump
  waits for a quiet pipe (below), so several releases reach the sites as one bump.
- Nothing is in flight on either site
  (`gh run list --repo <site> --json status --jq '[.[]|select(.status!="completed")]|length'`);
  a bump's push starts the real-prod loops, which merge fixture PRs for minutes after.
- Convert your own armed `cms/` PRs to drafts until the release finishes.
- No open pull request here that touches `.github/workflows/` is about to merge,
  Dependabot's auto-merged action bumps included
  (`gh api "repos/<owner>/cms-platform/pulls?state=open" --jq '.[]|"\(.number) \(.auto_merge != null) \(.title)"'`).
- If `main` carries a release PR whose dispatch failed and whose session went quiet, say
  so on that PR before taking it over, so two sessions don't dispatch one version.

### Site bumps wait for a quiet pipe

`release.yml` no longer dispatches each site's `platform-bump` itself. Its last step
starts `site-bump-when-quiet.yml`, which dispatches both bumps once, for 15 minutes in a
row, no `release.yml` run is unfinished and no open, non-draft pull request here has
checks running (armed auto-merge alone does not count: a stuck armed PR would hold
every bump to the cap). After 4 hours it stops waiting for pull requests;
it never bumps under an unfinished release, because a bump merging during validation
fails that release. A bump PR whose platform diff touches nothing on the publish path
(`e2e/publish-path.js`) skips the host loop too.

- **Bump now** when a fix can't wait: `gh workflow run site-bump-when-quiet.yml -f
  bump_now=true`, or dispatch `release.yml` with `bump_now` checked.
- **Before starting a real-prod loop by hand**, look at the loop's last run on that site
  (`gh run list --repo <site> --workflow <loop>.yml --branch main --limit 5`). If a green
  run already tested the code you care about, cite it instead of starting another. If
  your fix is released but not yet bumped, use bump-now rather than a manual loop: the
  bump's own loop tests it.
- Why (measurements and rejected options): `docs/evidence/2026-12-18-loop-volume-and-deploy-cost.md`.
- A scheduled host-loop or media-round-trip run skips itself after a recent green run; a
  dispatch by a person or an agent always runs. Mechanics: `docs/CI-INVARIANTS.md`, "A
  bump push fires ALL THREE loops".

## The release-tag App: only `release.yml` creates a `v*` tag

The analytics roles in aws-estate trust `analytics-*.yml@refs/tags/v*`, so whoever can
create a `v*` tag can choose the code those roles run. The `platform-release-tags`
rulesets therefore block every change to a `v*` tag: `platform-release-tags` blocks
updating and deleting, and `platform-release-tag-creation` blocks creating one, with
one bypass actor: a GitHub App that only `release.yml`'s `release` job can use. Its key
sits in the `release` environment, which only `main` can read (`repo-settings.yml`).

Set it up once (the owner, in the GitHub UI):

1. Create a GitHub App under your account (Settings → Developer settings → GitHub
   Apps → New): name it for its purpose (e.g. `cms-platform-release-tags`), webhook off,
   Repository permissions **Contents: Read and write** and nothing else, "Only on this
   account".
2. Install it on `cms-platform` only.
3. In `cms-platform` → Settings → Environments → `release` (the repo-settings apply
   creates it, main-only), add secret `RELEASE_TAG_APP_PRIVATE_KEY` (a private key
   generated on the App's page). Add repository variable `RELEASE_TAG_APP_CLIENT_ID`
   (the App's Client ID).
4. Done Dec 17, 2026: the App is `cms-platform-release-tags` (App ID 6274426), and
   `repo-settings.yml`'s `platform-release-tag-creation` ruleset makes it the only actor
   that may create a `v*` tag. A separate ruleset, because a bypass actor skips every
   rule in its ruleset.

If the App's key or Client ID goes missing, `release.yml` falls back to `github.token`
with a notice, and the `creation` rule refuses that token's tag: restore step 3.

## What makes a site deploy

A site keeps ONE list: `exclude:` in its `_config.yml`, the files Jekyll does not
publish. The `paths` filter of both deploy callers (`deploy-production.yml`,
`deploy-preview.yml`) is generated from it by `e2e/deploy-paths.js`:

- every path deploys, an unknown one included;
- except dotfiles and `exclude:` entries, which are never published;
- except that these unpublished files do deploy, because the build reads them:
  `BUILD_INPUTS` in that file (`Gemfile`, `Gemfile.lock`, `platform.lock`,
  `.gitattributes`, `.ruby-version`, `.github/media-discovery.yml`), the caller itself,
  and anything `include:` names.

To stop a file from being published and from deploying, add it to `exclude:`, then run
`node .cms-platform/e2e/deploy-paths.js --write --site .` and commit both files.
`platform-bump` runs the same command at the new release, so a changed rule reaches a
site in its bump commit.

`e2e/consumer-deploy-paths.test.js` fails a site pull request when a caller's list is not
the generated one, and when a file that triggers no deploy can change the site: it builds
the site from all its files and from only the deploying ones, and the two outputs must be
byte-identical. If that second test fails, a plugin or the theme reads an unpublished
file: add it to `BUILD_INPUTS`.

The filter stays on the trigger on purpose. A run that started and then decided to do
nothing would replace a queued deploy in the shared `production` concurrency group, and
that deploy's change would never go live.

After a merge that does not deploy, `/admin` keeps showing the last deployed commit, and
a publish loop started by that merge waits its grace period for a deploy run, finds none
and goes on (`.github/actions/await-prod-deploy`).

`exclude:` cannot reach files the theme gem brings (Jekyll copies all of the gem's
`assets/`). `theme/lib/cms-platform-theme/unpublished_assets.rb` drops those a site does
not need: the CloudWatch RUM client on a site without RUM, and files only the build or
this repository reads.

## Pages and feeds revalidate; only assets cache for a day

`deploy-production.yml` uploads in two passes (one `aws s3 sync` sets one
`Cache-Control`):

| Pass | What | Header |
|---|---|---|
| 1 | non-documents: images, CSS, scripts, fonts | `public, max-age=86400` |
| 2 | documents: `*.html`, `*.xml` (feeds, sitemap), `*.txt`, `*.json` | `public, max-age=0, s-maxage=86400, must-revalidate` |

Documents revalidate on every visit (a 304 until changed), so a feed reader or returning
visitor never keeps a day-old page. `s-maxage` is safe only because the deploy
invalidates `/*` afterwards. Check: `curl -sSI https://<apex>/feed.xml | grep -i cache-control`.

- A file keeps its old header until a deploy re-uploads it. Since v0.1.232 each sync
  uploads only changed files: `scripts/s3-sync-skip-unchanged.js` gives a file whose
  MD5 matches the object's ETag the object's time, so `aws s3 sync` skips it
  (`--delete` still prunes removed and renamed files). A change to the upload rules
  (that script or either deploy reusable; nothing about the runner) changes
  the fingerprint in `<prefix>.cms-platform/upload-policy`, and the next deploy to that
  prefix uploads every file once by itself; `force_full_upload` forces it by hand. An
  unchanged file keeps the Content-Type it was uploaded with: a runner that types an
  extension differently affects only new and changed files, until `force_full_upload`
  re-types them all.
  S3 PUTs were most of a site's deploy cost when every deploy uploaded the whole site
  (Dec 2026: jodidaniel.com, ~3x the files, cost ~3x adamdaniel.ai).
  Why no off-the-shelf sync tool replaces the helper, and what it saves:
  `docs/evidence/2026-12-18-loop-volume-and-deploy-cost.md`, section 4.
- Filters are case-sensitive: only lower-case `.html`, `.xml`, `.txt`, `.json` count as
  documents. `.htm`, `.atom`, `.rss` or a web manifest would get the day-long header
  (neither consumer publishes one).
- **Filter order in pass 2 is load-bearing** (last match wins): exclude `*`, include the
  document types, then exclude `404.html` and `admin/*`.
  `e2e/deploy-production-document-cache.test.js` evaluates both passes the way the CLI
  does.

## The production 404 page is never cacheable

CloudFront answers every missing production key with `/404.html`
(`CustomErrorResponses`, `ErrorCachingMinTTL: 0`) and passes through that object's
`Cache-Control`. A cacheable 404 kept an editor's draft image broken in their browser
after it went live. So the sync excludes `404.html` (also sparing it from `--delete`),
and the step "Upload 404 page (not cacheable)" copies it with `no-cache, must-revalidate`
when the site has one. A site that stops shipping `404.html` keeps the last copy until
someone removes it. Locked by `e2e/deploy-production-404-cache.test.js`; the live header
is checked by `e2e/cms-media-roundtrip.spec.js`. `deploy-preview.yml` uploads everything
no-cache.

## Previews turn AI crawlers away in robots.txt, and keep noindex

Every preview host serves its own build, and the site's robots.txt is written for
production (it names the production sitemap). Each upload into the preview bucket
therefore replaces the build's `robots.txt` with `scripts/preview-robots.txt` first:
`deploy-preview.yml` before both the `pr-<N>/` and `cms-<slug>/` syncs, and the
`launch-preview` job below. That file gives each named AI or training crawler
(GPTBot, ClaudeBot, CCBot, Google-Extended and others) `Disallow: /`, ends with
`User-agent: *` / `Allow: /`, and has no Sitemap line.
`ChatGPT-User` and `Claude-User` are left out on purpose: they fetch one page when a
person asks an assistant to read it, which is what a preview is for, and they are not
training crawlers.

Search crawlers are allowed on purpose. Keeping previews out of search results is the job
of the `X-Robots-Tag: noindex, nofollow` header the PreviewDistribution Function adds, and
a crawler only sees that header if it may fetch the page: a blanket `Disallow: /` would
let a linked preview URL be listed bare. AI crawlers follow robots.txt but treat noindex as
a search directive, so they are named. Production keeps the site's own file. Locked by
`e2e/preview-robots.test.js`, which reads the crawler list from the file itself. A preview
that has not redeployed since the release serves the old file until its next push.

## A fixed launch preview (`launch_preview_slug`)

A site in coming-soon mode (`cms.site_gate`) has no URL showing the finished site as
main has it. Setting `launch_preview_slug` (plus `preview_bucket`) on the
`deploy-production.yml` caller adds the `launch-preview` job: after each production
deploy it rebuilds the same commit with coming-soon mode turned off (the `cms.site_gate` field forced `true`), removes `/admin`,
serves the preview robots.txt and syncs to `cms-<slug>/` in the preview bucket,
served at `https://preview-cms-<slug>.<apex>/`, under the production deploy role
(`AWS_ROLE_ARN`, which may write the preview bucket's `cms-*` prefix:
`docs/CONSUMER-PROVISIONING.md` § "Deploy roles"). No other infrastructure change: the preview
CloudFront Function already routes that host shape and adds the noindex header, and no
invalidation is needed (CachingDisabled, above).

- **Pick a slug no Decap entry can produce.** A CMS alias is `<collection>-<entry>`, so a
  word with no hyphen that names no collection cannot collide; jodidaniel.com uses
  `launch`.
- A site with no `cms.site_gate` gets a notice and no upload: it has no coming-soon mode
  to turn off.
- The job has `continue-on-error: true`: a failure shows as a red job but leaves the run
  `success`, because the publish loops, the publish-watchdog signal and
  `diagnose-stuck-pr` read that conclusion as "production deployed". It is no required
  check (push and dispatch only). Every step that waits on a network or runs a build has its own `timeout-minutes`,
  because a step timeout is a failure continue-on-error absorbs, while a job timeout ends
  the job (and the run) `cancelled`; the job's 40-minute wall, which the step walls add up to less than, is only a backstop on how
  long it can hold the `production` concurrency group. It refuses a `preview_bucket` equal to
  `prod_bucket`.
- **Telling whether it is current.** A failed job leaves the run green, so the job
  records every attempt as a GitHub Deployment in the `launch-preview` environment
  (success with the URL, or failure), and each published build carries
  `/launch-preview.json` with its commit and publish time. Compare that `sha` with
  `main` before treating the page as what would launch.
- **A daily check does that comparison.** `page-frame-live.yml`'s
  `launch-preview-freshness` job (daily and manual runs, never a push) runs
  `scripts/launch-preview-freshness.js`: it reads the stamp and the newest successful
  `deploy-production.yml` run on the default branch, and fails when they differ more
  than an hour after that deploy finished. A failed scheduled run is what the
  scheduled-run health audit opens an issue for. A site with no `launch_preview_slug`
  or no `cms.site_gate` passes with a note. Locked by
  `e2e/launch-preview-freshness.test.js`.
- A repo writer pushing a `cms/launch` branch would get the same alias from
  deploy-preview (and its teardown would remove the prefix until the next production
  deploy). Decap never makes a one-segment branch, so only a hand-pushed branch can.
- It also needs `platform_ref` (pinned like the `uses:@` ref): the job checks the
  platform out there for `scripts/preview-robots.txt`. Pin consistency fails a caller
  that sets `launch_preview_slug` without it.
- Both keys are per-site opt-ins in `OPTIONAL_WITH_KEYS`
  (`scripts/check-platform-pin-consistency.js`), so uncommenting them in the caller is not
  `workflow-content: DRIFT`. Locked by `e2e/deploy-production-launch-preview.test.js`.

### A bucket of its own

S3 bills by bucket, so while the launch preview lives in the previews bucket the bill
cannot tell what a production deploy uploads from what pull-request previews upload.
`infrastructure/bootstrap/template.yaml` can give it a private bucket
(`LaunchPreviewBucketName`, convention `<prefix>-launch-preview`): Block Public Access
on, read only by the preview distribution through origin access control, same
`cms-<slug>/` prefix, same URL. `PreviewRouterFunction` selects that bucket for the
`LaunchPreviewSlug` host and does the index-document work the website endpoint does
elsewhere. No behavior change for a site that sets neither.

Move a site over in this order, so the URL never points at an empty bucket. The site's
`platform.lock` must already name a release that has these settings; an older one ignores
them without a word.

1. Deploy the bootstrap stack with `LAUNCH_PREVIEW_BUCKET=<prefix>-launch-preview`. This
   adds the bucket and the production role's grants on it; the URL is still served from
   the previews bucket.
2. Set `preview_bucket` on the site's `deploy-production.yml` caller to that bucket and
   let a production deploy run. The first upload is a full one: the new prefix holds no
   files and no upload-policy record.
3. Deploy the stack again with `LAUNCH_PREVIEW_SLUG=<launch_preview_slug>`, and check that
   `https://preview-cms-<slug>.<apex>/launch-preview.json` shows the new `sha` and that a
   missing path still shows the preview 404 page (if it shows S3's XML instead, go back as
   below: CloudFront looked for the page in the new bucket). Do this the same day: between steps 2
   and 3 the URL shows the last build from before the move, which the daily freshness
   check reports as stale.

`deploy.sh` refuses the slug until the deployed stack has the bucket. Later stack deploys
keep both values when the variables are unset. To go back, deploy the stack with
`LAUNCH_PREVIEW_SLUG=` (empty), which at once serves the old copy from the previews
bucket, then put that bucket back in the caller and let it deploy. If
`infrastructure/site-params.env` records the slug, change it there: the site's wrapper
reads that file after the command line. A path with no `/` whose last segment has a dot
(`/v1.2`) or that names a file with no extension gives a 404 here, where the website
endpoint would redirect to or serve it. The sweep below leaves the old `cms-<slug>/` copy in the
previews bucket alone, so delete it by hand once nobody needs the way back. Locked by
`e2e/launch-preview-bucket.test.js`.

## Preview bucket sweep

A pull request's teardown removes its `pr-<N>/` and `cms-<slug>/` prefixes, but only
when the close starts a deploy-preview run, and some never do (release-candidate drafts
closed by the bump, for one). On Dec 6 2026 the two preview buckets held 7.8 GiB of
previews for closed pull requests and old e2e runs, cleared by hand.

So every teardown also runs `scripts/sweep-orphaned-previews.js`: it removes each
`pr-<N>/` and `cms-<slug>/` prefix that belongs to no open pull request, up to 100 per
run. It keeps root files, anything not shaped like a preview prefix, and any
`cms-<slug>/` holding `launch-preview.json` (the launch preview above has no pull
request). It reads the open pull requests again before each delete, so one that
reopens mid-sweep keeps its prefix. If they cannot be read, or fill a page (100 or
more), it deletes nothing, and a failure never fails the teardown. It runs under the preview role, which already has the whole
preview bucket. Locked by `e2e/sweep-orphaned-previews.test.js`.

## CloudFront invalidation budget

The AWS free tier covers 1,000 invalidation paths per month per account, shared by every
site (a wildcard counts as one). October 2026 hit 100%, mostly preview deploy/teardown
and visual-regression paths, all wasted: the preview distribution uses CachingDisabled.

Only `deploy-production.yml` invalidates now: one `/*` per production deploy, enforced by
`e2e/cloudfront-invalidation-budget.test.js`. **Never add an invalidation of the preview
or admin distribution**; if one ever becomes cacheable, change its cache policy and the
test first.

## Before deleting anything from a consumer, grep the PLATFORM too

The platform's e2e specs reach into a consumer's tree by HARDCODED path, so "no
references in the consumer" is necessary, never sufficient. Example:
`assets/images/uploads/e2e-preview-media-probe.png` looked like a stray upload but is the
sentinel `e2e/preview-media-resolves.spec.js` fetches; deleting it reds the REQUIRED
`preview-media` check. (That one is now locked by `checkMediaProbeSentinel()` in
`scripts/check-platform-pin-consistency.js` and `e2e/scaffold-seeds-media-probe.test.js`;
the class of miss is not.) Grep **all three repos**, including `cms-platform/e2e` and
`cms-platform/scripts`.

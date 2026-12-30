# Version history

What this is: the full release-by-release changelog for cms-platform,
`v0.1.0` through the current release — every fix cluster, incident,
root-cause writeup, and the exact issue/run/PR numbers behind each. Read this
when you need to know whether something was already fixed, when a fix
shipped, or the full story behind a fact stated tersely elsewhere in
AGENTS.md (most "see version history" pointers resolve here). This is the
single biggest section moved out of AGENTS.md — read it when investigating
regressions, before re-deriving a root cause AGENTS.md warns not to
re-derive, or when reconciling a consumer to the latest release.

## Version history (v0.1.0 → v0.1.254)

All are tagged GitHub releases (release via `gh workflow run release.yml -f version=vX.Y.Z`).

**v0.1.254 — The bootstrap stack can create a create-only IAM user for archive uploads from a person's own computer.**
[#1433](https://github.com/Adam-S-Daniel/cms-platform/pull/1433). The daily `pdf-archive` job is turned away by bot walls that a person's own browser gets past, and a scheduled upload from that person's computer must not depend on an SSO sign-in that expires. `MEDIA_ARCHIVE_UPLOADER=true` on a bootstrap redeploy (only with the archive bucket) creates `<prefix>-media-archive-uploader`, whose only grant is the capture role's: a new object under `media-pdfs/`, and only with `If-None-Match: *`. That grant is now one managed policy, `MediaArchiveCreateOnlyPolicy`, attached to the role and the user, so the two cannot drift. The stack makes no access key; `docs/MEDIA-ARCHIVE.md` § "Uploads from a person's own browser" has the one command that makes one. `deploy.sh` keeps the deployed value when the variable is unset. The minified-template size alarm moves from 48,500 to 49,200 bytes (still 2,000 under the 51,200-byte limit). Also in this release: the privacy scan job's rename ([#1429](https://github.com/Adam-S-Daniel/cms-platform/pull/1429)). **Consumer effect:** a site with the archive bucket sees `Add MediaArchiveCreateOnlyPolicy` and `Modify MediaArchiveCaptureRole` on its next bootstrap redeploy, and the user only when it opts in (jodidaniel.com does, in its wrapper). A redeploy through `CFN_SERVICE_ROLE_ARN` needs `iam:CreateUser` and `iam:CreatePolicy`. No new input, secret, variable or permission for any workflow.

**v0.1.253 — The preview comparison job no longer gets `CMS_E2E_PAT`.**
[#1423](https://github.com/Adam-S-Daniel/cms-platform/pull/1423). `parity-preview.yml`'s `parity-probe` job restores the apt cache, which a pull request's code could plant, and its last step used `CMS_E2E_PAT`, which can push and approve the review gate. The step now uses the job's own token. `e2e/e2e-local-lane-no-pat.test.js` fails if a job in `parity-preview.yml`, `preview-media.yml` or `visual-regression.yml` names the secret. The decision to keep the apt cache, and what a planted one could reach, is in `docs/CI-INVARIANTS.md`. Also in this release: `markdown-it` 15.2.0 in `e2e/`, a test dependency ([#1425](https://github.com/Adam-S-Daniel/cms-platform/pull/1425)). **Consumer effect:** none to act on. The reusable still accepts the secret, so no caller changes. No new input, secret, variable or permission, and no stack deploy.

**v0.1.252 — The visual check waits for a page's animations to finish before it takes the pictures it compares.**
[#1421](https://github.com/Adam-S-Daniel/cms-platform/pull/1421). Two byte-identical pages went to review on [jodidaniel.com#1133](https://github.com/jodidaniel/jodidaniel.com/pull/1133) because one side was shot part-way through the load fade. `e2e/wait-for-render.js` now also waits, up to 5 s, for every CSS animation and transition that ends, and both sides are shot with Playwright's `animations: "disabled"`, so an endless animation is shown at rest and one longer than the wait in its final state. `e2e/steady-screenshot.spec.js` covers all four cases. Motion drawn by script is not covered. Also in this release: the site template's `publish-watchdog-knock.yml` starts only for `main` and real `cms/**` branches ([#1420](https://github.com/Adam-S-Daniel/cms-platform/pull/1420)). **Consumer effect:** fewer pages sent to visual review by mistake. A bump does not rewrite an existing caller's trigger, so each site got the watchdog filter in its own pull request ([adamdaniel.ai#6085](https://github.com/Adam-S-Daniel/adamdaniel.ai/pull/6085), [jodidaniel.com#1138](https://github.com/jodidaniel/jodidaniel.com/pull/1138)). No new input, secret, variable or permission, and no stack deploy.

**v0.1.251 — A site deploys only when a published file changes: each site's deploy trigger is generated from the `exclude:` list in its `_config.yml`.**
[#1418](https://github.com/Adam-S-Daniel/cms-platform/pull/1418). A merge that changed only `skills.lock` deployed both sites. `e2e/deploy-paths.js` now writes the `paths` of the two deploy callers from `exclude:`, re-including the few unpublished files the build reads; a file no rule knows still deploys. `e2e/consumer-deploy-paths.test.js` runs on each site: it fails when the two lists differ, and it builds the site with and without the files that do not deploy and compares every byte. `platform-bump` regenerates the lists in the bump commit. The gem stops publishing files nothing reads: the RUM client on a site with no `app_monitor_id`, `provenance.json`, the raw `/admin/collections.site.yml` and `/admin/field_library.yml`, and `assets/widgets/.gitkeep`. Also in this release: the analytics deploy and stack check accept only a site's own CloudFormation role and boundary ([#1413](https://github.com/Adam-S-Daniel/cms-platform/pull/1413)), 17 workflow jobs get a time limit ([#1411](https://github.com/Adam-S-Daniel/cms-platform/pull/1411)), a second auto-merge nudge waits for the running one and new sites get schedules on the fleet scheduler's tick ([#1412](https://github.com/Adam-S-Daniel/cms-platform/pull/1412)), and new sites run the production publishing tests weekly ([#1410](https://github.com/Adam-S-Daniel/cms-platform/pull/1410)). **Consumer effect:** the deploy callers need the generated `paths`; both sites already have them ([adamdaniel.ai#6074](https://github.com/Adam-S-Daniel/adamdaniel.ai/pull/6074), [jodidaniel.com#1131](https://github.com/jodidaniel/jodidaniel.com/pull/1131)). No new input, secret, variable or permission, and no stack deploy.

**v0.1.250 — The admin pages link the site's own Apple touch icon, so a page saved to an iPhone or iPad Home Screen gets it.**
[#1408](https://github.com/Adam-S-Daniel/cms-platform/pull/1408). Every page under `theme/admin/` except the inert `not-found.html` links `/apple-touch-icon.png`. The gem ships no such file, so both render paths remove the link when the built site has none (`theme/lib/cms-platform-theme/admin_touch_icon.rb`), as `_includes/favicon.html` already does for the public pages. On a separate admin host the request is redirected to the apex, which the admin Content-Security-Policy already allows; a test now locks that. Also in this release, [#1407](https://github.com/Adam-S-Daniel/cms-platform/pull/1407): the saved-entry preview test gives a slow WebKit answer more time. **Consumer effect:** none to prepare. Both sites already ship the icon. No new input, secret, variable or permission, and no stack deploy.

**v0.1.249 — PDF parsing moves to pypdf 7.4.0, which fixes excessive memory use on crafted PDFs; Playwright moves to 1.66.1 in npm and Python together; a red publish loop says what kind of failure it was.**
[#1398](https://github.com/Adam-S-Daniel/cms-platform/pull/1398), [#1400](https://github.com/Adam-S-Daniel/cms-platform/pull/1400), [#1405](https://github.com/Adam-S-Daniel/cms-platform/pull/1405), [#1401](https://github.com/Adam-S-Daniel/cms-platform/pull/1401), [#1397](https://github.com/Adam-S-Daniel/cms-platform/pull/1397), and the leftovers of [#1274](https://github.com/Adam-S-Daniel/cms-platform/issues/1274). `media-discovery.yml` and the `pdf-archive` job of `publish-scheduled-posts.yml` install `pypdf` 7.4.0 instead of 6.21.4 (GHSA-vxwm-8m4v-3m2w, high, fixed in 7.2.0; media discovery reads PDFs from the open web), and `hono` in the e2e lockfile moves to 4.13.27. `@playwright/test` and both Python `playwright` pins are 1.66.1, so both look for Chromium build 1260; `decap-server`, acorn, eslint, markdown-it and postcss take minor bumps. Each `Failed test` line that `e2e/summarize-playwright.js` prints now names the kind of failure from a fixed list (test timeout, failed check, a `net::ERR_…` code, an HTTP status), never the error's text. The `cms-stuck-pr-triage` skill is removed on its `retire` verdict; its procedure is now `docs/STUCK-PR-TRIAGE.md`. The workflows' `aws-actions/configure-aws-credentials` pin is bumped too. **Consumer effect:** none to prepare. No theme or admin change, and no new input, secret, variable or permission.

**v0.1.248 — The PDF-archive job keeps its one issue with the workflow's own token, so it can edit and close what it opens.**
[#1381](https://github.com/Adam-S-Daniel/cms-platform/issues/1381). v0.1.244 stopped filing duplicates, but the first runs after it failed with "Could not update the stopped-items issue" ([run](https://github.com/jodidaniel/jodidaniel.com/actions/runs/50817428715)): on jodidaniel.com `CMS_E2E_PAT` can open an issue but not edit, label or close one. The `pdf-archive` job now asks for `issues: write` and passes `github.token` as `MEDIA_ARCHIVE_ISSUES_TOKEN` for those calls alone; the PAT still writes the status branch and opens the PR. The thin caller grants `issues: write`, which `platform-bump` splices into each site in the bump commit. A refused issue call now logs its HTTP status and endpoint. Also in this release, [#1392](https://github.com/Adam-S-Daniel/cms-platform/pull/1392): media discovery asks `claude-opus-5-6` instead of `claude-opus-5-5` (same price) and discards an answer that ends with `stop_reason: "schema_enforcement_failed"`, with a note, like a refusal; the cross-post watcher's setup doc names Sonnet 5.6. [#1391](https://github.com/Adam-S-Daniel/cms-platform/pull/1391) syncs `.githooks/agent-checks` from _agent-guidance.

**v0.1.247 — The public link crawler reads links from a real HTML parse, so a link built inside a page's script no longer fails e2e.**
[#1389](https://github.com/Adam-S-Daniel/cms-platform/issues/1389). `e2e/site-link-crawler.spec.js` ran one pattern over each built page's text, so `'<a href="' + esc(Q.url) + '">'` inside a vendored tool page's `<script>` was reported as a link to a page named `' + esc(Q.url) + '`, and eight e2e projects failed on [adamdaniel.ai#5917](https://github.com/Adam-S-Daniel/adamdaniel.ai/pull/5917). The crawl moves to `e2e/site-link-crawler.js`, which collects `<a href>` from a parse5 tree: script and style bodies, comments and `<textarea>` text are text, as in a browser; a `<noscript>`'s anchors are checked as a browser without script shows them, and a `<template>`'s anchors still are. A real anchor to a missing page still fails. Locked by `e2e/site-link-crawler.test.js`. **Consumer effect:** none to prepare. No theme, admin or workflow change, and no new input, secret, variable or permission.

**v0.1.246 — The editor's status bar says what Publish does while "Hidden" is on.**
[#1386](https://github.com/Adam-S-Daniel/cms-platform/pull/1386). A draft with "Hidden" on sat under a Publish button the bar never mentioned. The bar and the "Publish it hidden?" question now say that publishing is not needed, that it would only change the entry from Draft to Hidden, and that showing the entry takes the switch, Save, then Publish. Words only: Publish still never moves the switch, and the takedown and scheduled sentences are unchanged.

**v0.1.245 — A daily read-only check covers all five of a site's hand-deployed AWS stacks, three more stacks carry a template stamp, and a bootstrap redeploy keeps the deployed values it was not told to change.**
[#1387](https://github.com/Adam-S-Daniel/cms-platform/pull/1387) ([#1343](https://github.com/Adam-S-Daniel/cms-platform/issues/1343)). The bootstrap, oauth-proxy and RUM stacks now record a `TemplateDigest` (and an informational `PlatformRelease`) the way the two analytics stacks already did, and `scripts/analytics_stacks` knows all five. The new `site-stacks-check.yml` reusable and its dispatch-only thin caller run the check daily at 09:31 UTC from the fleet scheduler: it reads each stack's digest, identity parameters and service role, and keeps one `site-stacks` issue per site that it closes once every stack is current. Before the check role can read a stack it reports `unreadable` in that issue rather than failing the run; the run goes red only when the script or `gh` fails. `deploy.py` passes the stack's current service role when it is the shared one or the site's own. `infrastructure/bootstrap/deploy.sh` keeps the deployed value of `HSTS_MAX_AGE_SECONDS`, `HSTS_SCOPE`, `CREATE_APEX_DNS_RECORDS`, `CREATE_OIDC_PROVIDER`, `GITHUB_ORG` and `ADMIN_DOMAIN` when the caller leaves them unset. Nothing deploys these stacks from GitHub. **Consumer effect:** the bump seeds `site-stacks-check.yml` and adds its entry to the site's `scheduler.yml`. It reads the existing `ANALYTICS_STACKS_CHECK_ROLE_ARN` secret and needs aws-estate PR 48's role changes deployed before it can read the three new stacks; until then its issue says `unreadable`. No new secret or variable.

**v0.1.244 — Scheduled posts can go out within 15 minutes, CI asks for the Node the runner already has, the PDF-archive job keeps one issue, and the AGENTS.md size test no longer blocks the guidance sync.**
[#1384](https://github.com/Adam-S-Daniel/cms-platform/pull/1384) ([#1274](https://github.com/Adam-S-Daniel/cms-platform/issues/1274) item 5, [#1375](https://github.com/Adam-S-Daniel/cms-platform/issues/1375), [#1381](https://github.com/Adam-S-Daniel/cms-platform/issues/1381), [#1382](https://github.com/Adam-S-Daniel/cms-platform/issues/1382)). `publish-scheduled-posts.yml` takes `only: posts`, which runs only the `publish` job (past events and PDF copies stay daily), and its `publish` job gets a queueing concurrency group so two overlapping runs cannot each open a PR. The thin caller gains a matching `only` dispatch input, and the template `scheduler.yml` adds posts-only runs at :02/:17/:32/:47 (minus 14:02, beside the 14:00 UTC full run). The Publish Date hint says "the site's next scheduled check". All 53 `setup-node` steps ask for Node 24, which ubuntu-24.04 and ubuntu-26.04 both cache, instead of downloading Node 20 (end of life April 2026); `e2e/setup-node-bounded.test.js` now also requires that version. `scripts/media_archive_capture/report.py` finds its issue by the marker that opens its body rather than by label (GitHub dropped the label on create on jodidaniel.com, so it filed a new issue daily), adds the label in its own call, and closes extra copies as duplicates of the oldest. `e2e/agents-md-size.test.js` budgets this repo's half of AGENTS.md (25 KiB) apart from the whole file's 31 KiB hard cap, so managed-block growth no longer fails a sync PR. **Consumer effect:** the bump adds the `only` input to each site's `publish-scheduled-posts.yml` caller. A site turns on the 15-minute check by adding the two posts-only entries to its own `.github/scheduler.yml` after the bump (adamdaniel.ai; jodidaniel.com has no posts and stays daily). No new secret, variable or permission.

**v0.1.243 — Every step that downloads Node has its own time limit, so a stalled download fails its job within minutes instead of leaving a required check cancelled.**
[#1378](https://github.com/Adam-S-Daniel/cms-platform/pull/1378) ([#1375](https://github.com/Adam-S-Daniel/cms-platform/issues/1375)), [#1374](https://github.com/Adam-S-Daniel/cms-platform/pull/1374). On 2026-12-18 five jobs on the two sites stalled in `actions/setup-node`: the Node 20 download hung and the step never exited, so a job with a wall ended `cancelled` and one without sat until its run was cancelled. 49 setup-node steps in 37 workflows (29 of them called by a site) gain a step-level `timeout-minutes`: 5, or 2 in the four jobs walled at 5 minutes or less, where the step limit has to fire first. The other three, in `deploy-preview.yml` and `deploy-production.yml`, already carried a 2-minute limit, so all 52 in 38 workflows are bounded. A step stopped at its own limit is a failed step, so the job and its check end `failure` and can be re-run; a healthy step takes 2 to 62 seconds. `e2e/setup-node-bounded.test.js` locks the rule (`docs/CI-INVARIANTS.md`, "A step that downloads Node carries its own wall"). `publish-scheduled-posts.yml`'s commit step reads the post count from `env:` and the run id from `GITHUB_RUN_ID`; the branch name and commit message it produces are unchanged. #1374 re-pins `skills.lock`, which no site reads. **Consumer effect:** none to prepare. No theme, admin or deploy change, no job renamed, and no new input, secret, variable or permission on a site.

**v0.1.242 — Tests on a live site change only content no visitor can see, test items carry an `X-Robots-Tag` header, and each scheduled loop runs daily again.**
[#1371](https://github.com/Adam-S-Daniel/cms-platform/pull/1371), [#1372](https://github.com/Adam-S-Daniel/cms-platform/pull/1372), [#1369](https://github.com/Adam-S-Daniel/cms-platform/pull/1369) ([#1367](https://github.com/Adam-S-Daniel/cms-platform/issues/1367)). The single-page loops edited jodidaniel.com's real Contact heading and link-preview picture, hidden only by its coming-soon page; they now edit a hidden entry, `_data/e2e_publish_loop.yml`, which the theme prints at `/e2e/data/e2e-publish-loop/`. `exclude_e2e_posts.rb` covers every collection and fixture data files, not just posts and tags, and adds `noindex,nofollow` to the built page whatever the layout prints. `TestItemRobotsFunction` in the bootstrap template sends `X-Robots-Tag: noindex, nofollow` for a URL with an `e2e` or `e2e-` path segment, uploads included. Guards: `e2e/prod-mutation-targets-lint.test.js` (what a prod test may write), `e2e/public-surface-check.js` (each prod run asserts its marker is on no public page, sitemap or feed), `e2e/single-page-live-invisible.spec.js` (the site built with `site_live` false and true). The daily sweep and the host loop's cleanup now cover the hidden entry's branches, so a killed run cannot block the next. #1372 shortens the scheduled-run skip window from 24 to 20 hours: a loop no longer skips on the previous day's pass. #1369 corrects stale docs and skills. **Consumer effect:** a single-page site needs the hidden entry and its `e2e_fixture` file collection before the bump (jodidaniel.com: [#970](https://github.com/jodidaniel/jodidaniel.com/pull/970)), else its loops fail naming the missing file. The header needs `infrastructure/bootstrap/deploy.sh` run on each site after the bump; until then test pages carry the meta tag alone. No new input, secret, variable or permission on a site.

**v0.1.241 — Site bumps wait for a quiet pipe, bumps and scheduled runs skip loops that would retest the same code, and the preview loops are gone.**
[#1364](https://github.com/Adam-S-Daniel/cms-platform/pull/1364), [#1363](https://github.com/Adam-S-Daniel/cms-platform/pull/1363), [#1365](https://github.com/Adam-S-Daniel/cms-platform/pull/1365). Test loops drove 335 of 426 production deploys over Dec 10-17 (`docs/evidence/2026-12-18-loop-volume-and-deploy-cost.md`). `release.yml` no longer dispatches each site's `platform-bump`; it starts `site-bump-when-quiet.yml` (`scripts/bump-when-quiet.js`), which dispatches both once no `release.yml` run is unfinished and no open pull request here has checks running, for 15 minutes in a row (cap 4 hours; never under an unfinished release; `bump_now` skips the pull-request wait). The release checklist now needs only that no bump PR is open, not that the previous bump merged (`docs/OPERATIONS.md`, "Site bumps wait for a quiet pipe"). `cms-recursion-gate` skips the host loop on a bump whose platform diff is off the publish path (`e2e/publish-path.js`) and whose site commit changes only version pins, and skips a scheduled host or media run (cron, or the fleet scheduler's dispatch) when the newest run whose heavy job ran passed on main in the last 24 hours on code differing only by loop churn or CMS content (`e2e/loop-recent-green.js`); a red run never counts and skips never chain. Deleted: `cms-publish-loop-preview`, `cms-preview-loops`, `cms-delete-published-preview`, their five specs and `e2e/run-cms-loop.js`; the feature-branch auto-merge handling stays. #1363 drops the content-type fingerprint from `scripts/s3-sync-skip-unchanged.js`. **Consumer effect:** the bump retires the three preview-loop callers; this bump's own host loop runs (the platform diff is on the publish path); each deploy prefix uploads every file once on its first deploy after the bump (#1363), then only changed files. No new input, secret, variable or permission on a site.

**v0.1.240 — A deploy on a different runner image or cloud no longer uploads the whole site again.**
[#1360](https://github.com/Adam-S-Daniel/cms-platform/pull/1360). The upload-rules fingerprint of `scripts/s3-sync-skip-unchanged.js` (v0.1.232) hashed the whole `aws --version` line, which holds the CLI release and the host's kernel. GitHub was serving two `ubuntu-latest` images, and one image on two clouds (`-aws` and `-azure` kernels), so a deploy that landed on another kind of runner than the one before it uploaded every file: 74 of the 146 production runs on both sites in the first day and a half (4 more did for a version bump or a first record). The fingerprint now covers the Content-Type each extension in `TYPED_EXTENSIONS` gets: its type in the runner's `mime.types` files, or else the exact version of the Python inside the CLI, plus the CLI's major version; the two deploy workflows and the script itself still count byte for byte. A file with an extension outside the list is always uploaded. Lock: `e2e/s3-sync-skip-unchanged.test.js`. **Consumer effect:** each prefix uploads every file once more on its first deploy after this bump, then only changed files. No input, secret, permission or stack change.

**v0.1.239 — A site's launch preview can live in a private bucket of its own, so the AWS bill separates production deploys from pull-request previews.**
[#1358](https://github.com/Adam-S-Daniel/cms-platform/pull/1358). `infrastructure/bootstrap/template.yaml` gains `LaunchPreviewBucketName` (a private, encrypted bucket read only by the preview distribution through origin access control, plus the production deploy role's `cms-*` grants on it) and `LaunchPreviewSlug` (`PreviewRouterFunction` then serves `preview-cms-<slug>.<apex>` from it, mapping index documents itself). Both default to empty. `deploy.sh` reads `LAUNCH_PREVIEW_BUCKET` and `LAUNCH_PREVIEW_SLUG`, keeps the deployed values when they are unset, and refuses the slug until the deployed stack has the bucket. The upload job is unchanged: the caller's `preview_bucket` names the bucket. Long parameter descriptions became comments to keep the minified template under its size limit. The move, in order, is in docs/OPERATIONS.md, "A bucket of its own". Locked by `e2e/launch-preview-bucket.test.js`. **Consumer effect:** none on the bump; a site moves only when its stack is deployed with the new settings. The next stack deploy of any site also updates the shared preview router's code.

**v0.1.238 — Analytics trends: `cms.analytics.modules.trends: athena` counts the whole scrambled-IP archive by month and shows it on `/admin/analytics/`.**
[#1355](https://github.com/Adam-S-Daniel/cms-platform/pull/1355). An optional module, off unless the site lists it; `trends: athena` without `log_archive: scrambled-ips` is refused. The analytics stack gains a Glue database, the `requests` table over the archive (partitioned by month, projected) and an Athena workgroup (`<prefix>-analytics`, 1 GB scan limit, results deleted after 7 days). Athena never reads the raw logs, so no real visitor address reaches it. The daily `analytics-rollup.yml` runs one query and classifies the groups with the reports' own code, then uploads monthly, page and referrer counts; a page or referring site seen fewer than 3 times in a month is counted only in `other`. The job fails if an archived day is missing from the result, or if a column is empty in every row. `analytics-api` serves the files at `/trends/{file}` behind the same GitHub check. docs/SITE-ANALYTICS.md covers the charts, ad-hoc SQL, cost and rollout. **Consumer effect:** the stacks gain these resources whether or not the module is on, so each site's `Analytics stacks` run waits at its `aws` environment for approval. Until it is approved, the nightly `currency` job is red and the log archive and reports pause; the next run after approval rebuilds the missed days from the raw logs, as long as their month's salt still exists (S3 deletes it 40 days after it was made), so approve within a month. The deploy needs aws-estate's `site-deploy-bootstrap` with [aws-estate#40](https://github.com/Adam-S-Daniel/aws-estate/pull/40) (redeployed 2026-12-18). Turning the module on is one `_config.yml` line, only after the bump: an older pin rejects the key.

**v0.1.237 — Every site publishes `/.well-known/security.txt`, pointing only at its repository's private vulnerability reporting form, with an Expires date each deploy renews.**
[#1353](https://github.com/Adam-S-Daniel/cms-platform/pull/1353). New theme generator `security_txt.rb` writes an RFC 9116 file from `url` and `cms.repository`: `Contact: https://github.com/<repo>/security/advisories/new` (no email address, so no "beg bounty" mail), `Expires` = the build's UTC date + 180 days, `Preferred-Languages: en`, `Canonical`. It stays out of the sitemap; `cms.security_txt: false` opts out, and a site-owned file wins. `deploy-production.yml` re-uploads it as `text/plain; charset=utf-8` (RFC 9116 §3) before the invalidation. `canary-prod.yml` runs `scripts/check-security-txt.js` against production every day, after the probe whatever its result, and files the `production-canary` issue on a missing or invalid file or an Expires under 60 days away (only possible after about four months with no production deploy). The admin host redirects the path to the apex like every public path. **Consumer effect:** the bump's production deploy publishes the file; each site repository must have private vulnerability reporting enabled (both consumers do since 2026-12-18; docs/CONSUMER-PROVISIONING.md). No secret, permission or stack change.

**v0.1.236 — The bootstrap stack's GitHub OIDC provider is kept on delete and on replacement; only the release-tag App may create a `v*` tag.**
[#1350](https://github.com/Adam-S-Daniel/cms-platform/pull/1350) ([#1343](https://github.com/Adam-S-Daniel/cms-platform/issues/1343) step 2). `infrastructure/bootstrap/template.yaml` gives `GitHubOIDCProvider` `DeletionPolicy: Retain` and `UpdateReplacePolicy: Retain`: the provider is account-wide and every GitHub-trusted role depends on it, so a site stack that drops it (`CreateOIDCProvider=false`, or a stack delete) must leave it in place. Locked by `e2e/bootstrap-deploy-roles.test.js`. In the platform's own account the provider moved on 2026-12-17 to aws-estate's `github-oidc-provider` stack ([aws-estate#39](https://github.com/Adam-S-Daniel/aws-estate/pull/39)), and both sites now deploy with `CreateOIDCProvider=false`. **Consumer effect:** none on the bump; the template change matters only to a stack that creates the provider. [#1351](https://github.com/Adam-S-Daniel/cms-platform/pull/1351): `repo-settings.yml` adds the `platform-release-tag-creation` ruleset, a `creation` rule on `refs/tags/v*` whose only bypass actor is the `cms-platform-release-tags` App (6274426), so no one else, admins included, can create a release tag. It is separate from `platform-release-tags` because a bypass actor skips every rule in its ruleset, and the App must not move or delete a tag. `docs/OPERATIONS.md` records the App and what happens when its key or Client ID is missing. **Consumer effect:** none.

**v0.1.235 — The full GoAccess report opens in a browser tab; release tags can be cut by a dedicated App; the routine analytics-deploy list names each stack and logical id.**
[#1345](https://github.com/Adam-S-Daniel/cms-platform/pull/1345). `/admin/analytics/`'s "Download the full report" becomes "Open the full report": the analytics API answers `GET /reports/<N>d-<segment>.link` (same sign-in check) with a pre-signed S3 address good for 10 minutes (`VIEW_LINK_SECONDS`) that serves the report `inline` as `text/html`, and `reports.js` opens it in a new tab (opened inside the click, `opener` dropped) on `<bucket>.s3.amazonaws.com`, so GoAccess's inline scripts never run on the admin origin. The privacy note says "Visitor IP addresses". It uses the existing `/reports/{file}` route and `s3:GetObject` grant. [#1342](https://github.com/Adam-S-Daniel/cms-platform/pull/1342) + [#1346](https://github.com/Adam-S-Daniel/cms-platform/pull/1346): `release.yml`'s `release` job runs in a new main-only `release` environment (no reviewer) and cuts the tag with a release-tag App's token when `vars.RELEASE_TAG_APP_CLIENT_ID` is set, falling back to `github.token` with a notice (docs/OPERATIONS.md, "The release-tag App"); a manifest test refuses `prevent_self_review` on a reviewer-less environment, which GitHub rejects with 422. [#1344](https://github.com/Adam-S-Daniel/cms-platform/pull/1344) (#1343 step 1): `scripts/analytics_stacks/changeset.py`'s routine list maps `(stack key, logical id)` to type and properties, so only the rollup role, the API role and the API function can change unattended, and only in their own stack; the RUM guest role takes its own `boundary-rum-guest-<prefix>` boundary. Also: `.agents-sync.yml` adds the `python` and `docker` sections ([#1340](https://github.com/Adam-S-Daniel/cms-platform/pull/1340)). **Consumer effect:** the bump's `Analytics stacks` run redeploys each site's `<prefix>-analytics-api` stack with the new function code, routine and unattended; until it does, "Open the full report" says the report could not be opened. The RUM guest boundary applies on each site's next hand RUM redeploy (docs/CONSUMER-PROVISIONING.md). No secret or permission change.

**v0.1.234 — The GoAccess image comes from actions/cache, so Docker Hub is asked once per GoAccess release.**
[#1336](https://github.com/Adam-S-Daniel/cms-platform/pull/1336). On 2026-12-16 Docker Hub refused the CI pull of the pinned GoAccess image (a rejected runner login, then `429 Too Many Requests`) and failed `python-unit-tests` on four runs in a row; #1335's no-login retry got past the login but still fetched from Docker Hub on every run and every nightly report. `report_goaccess pull --archive FILE` now loads a `docker save` of the image from FILE and uses it only if a container can be created from the pinned `name:tag@sha256:` reference with `--pull=never` (so a wrong, tampered or incomplete archive is rejected), and otherwise pulls in up to three rounds (stored login, then an empty `DOCKER_CONFIG`; 20 s and 60 s between rounds) and saves the image. `self-ci.yml` (python-unit-tests) and `analytics-rollup.yml` (report step) restore and save FILE through `actions/cache` under `goaccess-image-<os>-<arch>-<digest>`, fail-open. Docker stays: no pinned GoAccess binary exists outside the image, and the container is the report's sandbox. An independent review's fix (create a container rather than only inspect the name) is in the PR. **Consumer effect:** each site's first nightly report after this bump pulls once and caches the image in the site repository; later runs load it from the cache. No secret, permission or stack change. **Also in this tag:** [#1338](https://github.com/Adam-S-Daniel/cms-platform/pull/1338) (merged after the release PR, before the dispatch) fixes two over-strict rules in `scripts/analytics_stacks/changeset.py` that sent the first real stamp-only deploys to approval: a parameter-driven property's `Dynamic` `DirectModification` duplicate is skipped when it matches its `Static` `ParameterReference` detail exactly, and a `Static`, non-recreating change to exactly `/Metadata/SamResourceId` is skipped on any resource. Both sites' first v0.1.234 `Analytics stacks` runs then stamped all four stacks unattended.

**v0.1.233 — Analytics stacks stay current: each is stamped with a digest of its files, deployed on the bump merge, and the optional modules wait while one is stale.**
[#1331](https://github.com/Adam-S-Daniel/cms-platform/issues/1331), [#1333](https://github.com/Adam-S-Daniel/cms-platform/pull/1333). `scripts/analytics_stacks/` stamps `<prefix>-analytics` and `<prefix>-analytics-api` with a `TemplateDigest` (sha256 over each stack's files) and `PlatformRelease`, written to a resource property so the change set is never empty; both `deploy.sh` scripts stamp a hand deploy too. Its check reads `current`, `stale`, `blocked` or `drift` against the platform commit the reusable runs at (`job.workflow_sha`). New reusable `analytics-stacks.yml` (thin caller: push to `main` on `platform.lock`, plus dispatch with `allow_destructive`; not a required check) deploys a stale stack through `cfn-site-stacks`: a routine change set (in-place modifies of role permission policies/description and function code/environment, plus their CloudFormation reference knock-ons) applies unattended; anything else waits at the site's `aws` environment, and a removal or replacement also needs `allow_destructive`. A run superseded by a newer bump deletes its change sets and ends green. `analytics-rollup.yml` gains a `currency` job: `modules` runs only on `current` or `unknown`; `rollup` waits on nothing; every job checks out at `job.workflow_sha` and `platform_ref` is optional and unread (#283). `repo-settings.yml` adds an `aws` environment (Adam, main only) on both sites; `audit-repo-settings.js` manages `deployment_branches`, and an environment update is now gated. **Consumer effect:** the bump seeds `analytics-stacks.yml` and changes the rollup caller (drops `platform_ref`, passes `ANALYTICS_STACKS_CHECK_ROLE_ARN`). With the two `ANALYTICS_STACKS_*_ROLE_ARN` secrets unset, both end green with a notice and the modules run as before. Rollout: aws-estate's analytics roles ([aws-estate#35](https://github.com/Adam-S-Daniel/aws-estate/pull/35)) deployed under `admin`, `audit-repo-settings.js --fix --yes`, then the four secrets. Also: the GoAccess image pull (`report_goaccess pull`, used by self-ci and the rollup's report step) retries once with no stored registry login when Docker Hub refuses the runner's login for the public image ([#1335](https://github.com/Adam-S-Daniel/cms-platform/pull/1335)).

**v0.1.232 — Deploys upload only the files that changed; a change to the upload rules re-uploads everything once by itself.**
[#1323](https://github.com/Adam-S-Daniel/cms-platform/pull/1323). Every `aws s3 sync` in `deploy-production.yml` (root, `admin/`, launch preview) and `deploy-preview.yml` (`pr-<N>/`, `cms-<slug>/`) uploaded the whole build on every deploy, because a fresh build is newer than every object: in December 2026 about 525 uploads per production deploy and 600 per preview run on jodidaniel.com, most of both sites' AWS cost. New `scripts/s3-sync-skip-unchanged.js` runs before each sync: it lists the prefix and sets each file whose size and MD5 match the object's single-part ETag back to the object's time, so the sync skips it; every other file gets a time newer than any listed object. `--delete`, the filters, the cache headers and the `/*` invalidation are unchanged, so removed and renamed files are still pruned. A skipped object keeps the headers it was uploaded with, so after every sync to a prefix succeeds, `--commit` writes a fingerprint of the upload rules (SHA-256 of the helper, both deploy workflows, `aws --version` and the runner's `/etc/mime.types`) to `<prefix>.cms-platform/upload-policy`. A missing or different record (or unreadable rules) skips nothing, and the record is removed first, so a deploy that fails midway leaves none. Every sync excludes `.cms-platform/*` last. The helper is fail-soft: a failed listing, fingerprint, `setup-node`, fetch or `--commit` is a `::warning::` and a full upload. The production deploy job fetches it at the job context's `workflow_sha`; preview and launch preview use their `platform_ref` checkout. New `force_full_upload` input on both reusables, read in production also from the caller's dispatch event; the `examples/site` production caller's `workflow_dispatch` declares it (no `with:` key, so no call-interface drift). Lock: `e2e/s3-sync-skip-unchanged.test.js`. Two independent adversarial reviews; their fixes are in the PR. **Consumer effect:** each site's first deploy of each prefix after this bump finds no record and uploads every file once, as today; later deploys upload only changed files, and every new release or runner image that changes the rules uploads everything once more by itself. Nobody needs `force_full_upload`; to get its Run workflow box, a site copies the `examples/site` production caller's `workflow_dispatch` input (optional, not drift). No secret, permission or stack change: the deploy roles already have `s3:PutObject` and `s3:DeleteObject` on both buckets.

**v0.1.231 — The scrambled log archive finds the oldest log day from the dated keys.**
[#1327](https://github.com/Adam-S-Daniel/cms-platform/pull/1327). `analytics-rollup.yml`'s archive planning step ("Archive: plan the days and fetch the salts") took the oldest log day from a one-key listing of `logs/`; on the first v0.1.230 run on both sites that key was not a dated one, so the step printed "No logs yet; nothing to archive" and the GoAccess report, which reads the archive, had 0 days. It now lists the keys under `logs/`, takes the smallest `logs/YYYY/MM/DD/` key and prints "Oldest log day: …"; a failed listing stops the step with an `::error::` line and no AWS error text. The report cleanup's one-key listing uses `--max-keys 1 --no-paginate`. An independent review found no blockers at the final head; an earlier review's fixes are in the PR. **Consumer effect:** from this bump, the next modules run archives every missing day back to the oldest raw log (88 days at most), and the report fills from it; no stack redeploy is needed.

**v0.1.230 — Optional analytics modules: a scrambled long-term log archive and nightly GoAccess reports; scanner 404s leave the broken-links list.**
[#1324](https://github.com/Adam-S-Daniel/cms-platform/pull/1324). New `scripts/analytics_modules/`, turned on per site by name under `cms.analytics.modules` (`log_archive: scrambled-ips`, `report: goaccess`; `KINDS` lists them, `config.py` refuses unknown names), run in a new `modules` job of `analytics-rollup.yml` whose steps are each gated on their own module. `log_archive: scrambled-ips` writes `archive/scrambled-ips/v1/YYYY/MM/YYYY-MM-DD.jsonl.gz` once per day with each address replaced by an HMAC-SHA256 pseudonym in `fd00::/8` under a monthly salt the bucket deletes after 40 days; archive and salt writes are write-once (`If-None-Match`, enforced by the IAM policy); the first run archives every day from 88 to 2 days back. `report: goaccess` builds 7/30/90/365-day reports from the archive (7/30/60 from raw logs, scrambled in memory) for five segments (people, crawlers, tests, scanners, all) in an engine-neutral shape (`report_schema.py`) that `/admin/analytics/` draws in a new section beside the existing page, with GoAccess's own page as a download. GoAccess runs from `docker.io/allinurl/goaccess:1.13.1` pinned by digest in `scripts/analytics_modules/goaccess/Dockerfile` (Dependabot docker ecosystem, 7-day cooldown, exact path on the manifest allowlist; `self-ci` runs the end-to-end test against the pinned image) in a sandbox with no network, no capabilities and a read-only root; its HOSTS and REFERRERS panels are off. The analytics API serves `/reports/{file}`. `rollup.py`: 404s from a scanner client (one that asked for an attack path such as `.env`, or got 20 or more 404s in a day) and 404s for attack paths no longer fill "Pages not found"; old `/wp-content/` or `.php` links from real visitors stay listed. An independent adversarial review found no blockers; its fixes are in the PR. **Consumer effect:** none until a site redeploys its analytics stacks from this release (new grants, the salt lifecycle rule, the API route) and adds `modules:` to `_config.yml` (docs/SITE-ANALYTICS.md, Rollout step 7); the broken-links fix applies from the next nightly rollup.

**v0.1.229 — A bump that moves crons into `.github/scheduler.yml` is still a bump-only push.**
[#1320](https://github.com/Adam-S-Daniel/cms-platform/pull/1320). `e2e/cms-recursion-churn.js` `isBumpArtifact` counts `.github/scheduler.yml` (read by the fleet scheduler, never by the site build). jodidaniel.com's v0.1.228 bump (#853) added that file, so the recursion gate read the push as a real change and fired both push-triggered loops there (host and media round trip); the shared `prod-mutating-loop` lane cancelled the host loop and a queued media run (jodidaniel.com#843's). **Consumer effect:** the recursion gate runs from the caller's own pin, so from this bump on, a bump push runs only the host loop again, as before #1314; the other loops' gates skip.

**v0.1.228 — Delivers v0.1.227's move of the sites' crons to the fleet workflow scheduler.**
No machinery change. A site's bump runs the `platform-bump.yml` of the release the site is pinned to ("The bump runs the reusable pinned by the consumer", `docs/PIN-CONSISTENCY.md`), so the v0.1.227 bumps ran v0.1.226's bump, which has no schedule pass: they moved pins only, and v0.1.227's consumer-effect line below describes this release's bump instead. **Consumer effect:** each site's bump PR, run by v0.1.227's bump, adds `.github/scheduler.yml` and drops `on: schedule` from its platform callers (adamdaniel.ai 20, jodidaniel.com 18), keeping the site's cron values, with `dry_run: "false"` for `page-frame-live` and `cross-post` and a placeholder `post_path` for `cross-post`. The fleet workflow scheduler then dispatches them on time as `asd-fleet-workflow-scheduler[bot]`. No secret, permission or stack change.

**v0.1.227 — Sites' scheduled workflows move to the fleet workflow scheduler; the media round trip runs on a single-page site.**
[#1314](https://github.com/Adam-S-Daniel/cms-platform/pull/1314): the 20 `examples/site` callers lose `on: schedule`; their crons live in the new `examples/site/.github/scheduler.yml`, read by the fleet workflow scheduler (aws-estate), which dispatches them on time. New `scripts/reconcile-caller-schedules.js`, run as a platform-bump pass only when the target release has that file, moves each existing platform caller's crons (the site's own values) into the site's `.github/scheduler.yml`, adds `workflow_dispatch` where missing, and writes nothing for a caller whose result would differ from it minus `on.schedule` (a MANUAL line in the platform-bump run log, a warning in the bump PR body); it skips site-authored workflows and `scheduler: off`. Reusables treat the scheduler bot's dispatch as a scheduled run (`cross-post.yml`, the apt-cache save). Lock: `e2e/platform-bump-schedule-reconcile.test.js`.
[#1315](https://github.com/Adam-S-Daniel/cms-platform/pull/1315) ([#1068](https://github.com/Adam-S-Daniel/cms-platform/issues/1068)): `cms-media-roundtrip.yml` skipped every heavy step on a site with `cms.base_collections: []`. New `e2e/cms-media-roundtrip-single-page.spec.js` round-trips an image through the first image field of the file entry holding the site's coming-soon switch (`cms.site_gate.path`; on jodidaniel.com, Site Settings' "Link Preview Image", which only reaches og:image meta): upload through the field's media library, publish, the image URL serves 200, choose the original back, publish and wait for its deploy, the parsed file equals the original, delete the upload in the "Images & files" modal, the URL 404s. It refuses to start over an open draft of that entry. The reusable's run step picks the spec from the `Detect single-page site` output; no step or job is gated on the site kind. The single-page loops' `cms/` PR lookups move to `e2e/single-page-cms-prs.js`. Validated against jodidaniel.com production (run 49606575160).
Also: Dependabot bumps of `actions/setup-node` and `ruby/setup-ruby` (#1317) and `decap-server` in `e2e/` (#1316). **Consumer effect:** each site's bump PR adds `.github/scheduler.yml` and drops `on: schedule` from its platform callers (adamdaniel.ai 20, jodidaniel.com 18 in #1314's dry run). The site's `scheduler.yml` sets the dispatch inputs a scheduled run needs (`dry_run: "false"` for `page-frame-live` and `cross-post`, a placeholder `post_path` for `cross-post`). On jodidaniel.com the media round trip now publishes for real when run; its daily slot comes back with jodidaniel.com#843, reworked after the bump to add a `scheduler.yml` entry instead of `on: schedule`. The YAML comments in its `_data/settings.yml` were already removed by Decap's save during #1315's validation run (data unchanged); #843 moves those notes to `docs/CONTENT-MODEL.md`. The reusables run the newer `setup-node` and `setup-ruby`.

**v0.1.226 — This repo's own scheduled workflows run from the fleet workflow scheduler.**
[#1301](https://github.com/Adam-S-Daniel/cms-platform/pull/1301): the `schedule:` triggers of this repo's own workflows (`repo-settings-apply`, `repo-settings-audit`, `self-dependabot-rearm`, `self-scheduled-run-health`, `self-secrets-scan`) moved to `.github/scheduler.yml`, read by the fleet workflow scheduler in aws-estate, so GitHub no longer starts a second, hours-late run of each slot; `e2e/scheduled-run-health.test.js` reads the self-caller's cron from that file. [#1312](https://github.com/Adam-S-Daniel/cms-platform/pull/1312): the `.githooks/agent-checks` hook resynced from `_agent-guidance`. **Consumer effect:** none; no theme, reusable workflow, caller, secret or stack change. The bump only moves the pins.

**v0.1.225 — Media search trusts a group-blog post whose byline names the person.**
[#1308](https://github.com/Adam-S-Daniel/cms-platform/pull/1308). New `sources.byline_domains` in a site's `.github/media-discovery.yml`: a post on one of those hosts confirms with no second website, but only when its author metadata (the byline the digest prints as "By …") names the person. `authoritative_domains` trusts any page that names the person, which on a multi-author blog also trusts a post that mentions them only in a co-author bio. jodidaniel.com lists The Consult (Adam, 2026-12-15). Same host, redirect, title, year and exclusion rules as `authoritative_domains`. No caller, secret or stack change for the sites.

**v0.1.224 — The scheduled-publish loop stops sleeping out a 40-minute window; every site role takes a permissions boundary.**
[#1303](https://github.com/Adam-S-Daniel/cms-platform/pull/1303) ([#1274](https://github.com/Adam-S-Daniel/cms-platform/issues/1274) item 2). `e2e/cms-scheduled-publish-loop.spec.js` wrote one `publish_date` about 42 minutes ahead before its seed pull request merged, then slept until it arrived: about 40 of each 49-minute run. It now runs two legs: the seed carries a `publish_date` a day ahead (the not-before run must open no pull request, however slowly the seed merges), and a second fixture pull request moves it 5 minutes into the past (the at/after run must publish it). Nothing waits on a wall clock. Budgets and both dates live in `e2e/scheduled-publish-timing.js`, which `e2e/publish-scheduled-posts-flow.test.js` checks with 2, 12 and 25-minute seed merges; `TEST_TIMEOUT_MS` is 150 minutes under the job's unchanged 165. [#1298](https://github.com/Adam-S-Daniel/cms-platform/pull/1298): every IAM role in the bootstrap, RUM and OAuth proxy templates takes an optional `PermissionsBoundaryArn` (empty deploys what is deployed today), and their deploy scripts honor `CFN_SERVICE_ROLE_ARN` and `PERMISSIONS_BOUNDARY_ARN`, keeping a deployed boundary when the variable is unset (`docs/CONSUMER-PROVISIONING.md`, "Permissions boundary and the CloudFormation service role"). [#1302](https://github.com/Adam-S-Daniel/cms-platform/pull/1302): the `examples/site` `e2e / e2e` caller ignores `.github/fleet-contributor-rules.md`, so an AGENTS.md sync skips the browser suite. [#1305](https://github.com/Adam-S-Daniel/cms-platform/pull/1305): the scheduled-run health audit (`scripts/audit-scheduled-runs.js`) counts a `workflow_dispatch` run started by `asd-fleet-workflow-scheduler[bot]` as a scheduled run in its failure, staleness and dead-workflow lanes, and drops it from the other-event lane, so a workflow whose cron moved to the fleet workflow scheduler stays watched. **Consumer effect:** the scheduled-publish loop opens one more fixture pull request per run and should finish in about 12 minutes, and each site's health audit counts the scheduler's dispatches; no caller, secret or stack change, and no deploy until a site opts into the boundary.

**v0.1.223 — Opt-in visitor analytics in /admin; post-merge self-CI skips the lanes a push did not touch.**
[#1295](https://github.com/Adam-S-Daniel/cms-platform/pull/1295). A cookieless analytics page at `/admin/analytics/` for the people who can publish a site, built from CloudFront's own access logs, so public pages carry no script, cookie or banner. A new stack (`infrastructure/analytics/`) turns on standard logging v2 for the production distribution into a private bucket (90-day expiry), the reusable `analytics-rollup.yml` turns each day's logs into counts with `scripts/analytics_rollup`, and a small API (`analytics-api/`, served at `https://analytics-api.<apex>`) hands those counts to an editor whose GitHub token has push access. Both render paths inject `cms.analytics.api_url` as `window.CMS_ANALYTICS_API_URL`; with no setting there is no page and no link. Design, privacy, IAM grants and rollout: `docs/SITE-ANALYTICS.md`. [#1296](https://github.com/Adam-S-Daniel/cms-platform/pull/1296): on a push to `main`, five `self-ci.yml` lanes skip their steps when `before..after` changes nothing they read (`scripts/self-ci-push-salience.sh`; `node-unit-lints` always runs, and every doubt runs the lane); pull requests are unchanged. [#1294](https://github.com/Adam-S-Daniel/cms-platform/pull/1294) does the same for the fixture browser suite on synced tooling and quiet pushes. Also: the label audit's fix flag goes through `env`, not into `run:` ([#1288](https://github.com/Adam-S-Daniel/cms-platform/pull/1288)); the cross-post watcher fires weekly while a ledger is open and its prompt keeps only grants and limits ([#1289](https://github.com/Adam-S-Daniel/cms-platform/pull/1289), [#1291](https://github.com/Adam-S-Daniel/cms-platform/pull/1291), [#1293](https://github.com/Adam-S-Daniel/cms-platform/pull/1293)); comment fixes for `e2e / e2e` and auto-merge-when-ready ([#1284](https://github.com/Adam-S-Daniel/cms-platform/pull/1284), [#1285](https://github.com/Adam-S-Daniel/cms-platform/pull/1285)); `skills.lock` re-pinned ([#1286](https://github.com/Adam-S-Daniel/cms-platform/pull/1286)). **Consumer effect:** the bump seeds `.github/workflows/analytics-rollup.yml`, a green no-op until the site opts in. Opting in is a deploy plus two settings, per `docs/SITE-ANALYTICS.md` § Rollout: the two analytics stacks, the secret `ANALYTICS_ROLLUP_ROLE_ARN`, and `cms.analytics.api_url` in `_config.yml`. No other caller, secret or stack change.

**v0.1.222 — The required `e2e / e2e` check has one publisher; the publish watchdog stops cancelling its own sweeps; a broken fixture leg stops at ten failures.**
[#1275](https://github.com/Adam-S-Daniel/cms-platform/pull/1275) ([#1276](https://github.com/Adam-S-Daniel/cms-platform/issues/1276)). Both sites reported the required `e2e / e2e` from two workflows: the real lane (`e2e-tests.yml`, trigger `paths-ignore`) and `e2e-stub.yml` (a five-second success, the same list as `paths`). The filters are not complements, so a pull request touching `AGENTS.md` plus any other file ran both and the stub went green minutes before the real check existed; on 2026-12-08 adamdaniel.ai PR 5374 and jodidaniel.com PR 719 auto-merged in that gap (both real runs passed afterwards). The stub (`examples/site/.github/workflows/e2e-stub.yml`) and its reusable `e2e-required-stub.yml` are gone; the list moves to `e2e-tests.yml`'s new `paths_ignore` input, and the `content-route` composite routes `content` when every changed path is on it (`e2e/paths-ignore-route.js`; `.github/workflows/` is never ignored), so the one workflow reports success without running a test. `e2e/consumer-required-check-mirrors.test.js` fails a site caller that still filters its trigger or still has a stub; `e2e/required-context-single-publisher.test.js` locks the platform side; `docs/CI-INVARIANTS.md` has "A required context has one publisher" ([#1282](https://github.com/Adam-S-Daniel/cms-platform/pull/1282)). [#1270](https://github.com/Adam-S-Daniel/cms-platform/pull/1270) ([#1274](https://github.com/Adam-S-Daniel/cms-platform/issues/1274)): `publish-watchdog-signal.yml` no longer knocks when a sweep is already waiting to start (`scripts/publish-watchdog-knock-gate.js`: `pending`/`queued`/`requested`/`waiting`, started by a dispatch or the schedule, under 45 minutes old; every doubt knocks), because each knock cancelled the pending sweep and 53 of 113 sweep runs on the two sites ended `cancelled`. [#1269](https://github.com/Adam-S-Daniel/cms-platform/pull/1269) ([#1271](https://github.com/Adam-S-Daniel/cms-platform/issues/1271)): the self fixture legs run `--max-failures=10` (a broken admin leg took 1,122 s; capped, 364 s at most), `e2e/summarize-playwright.js` reports Playwright's cap as a `Failure cap reached` notice instead of "1 fatal errors" (in the site loops too, which pass `--max-failures=1`), and a refused `gh release create` says how far `main` moved. Also: a bare `publish_date` is named as the day typed for editors west of UTC, where "December 25" read "December 24" ([#1277](https://github.com/Adam-S-Daniel/cms-platform/pull/1277)); the weekly cross-post run warns about a `cross-post-ledger` issue idle over 14 days ([#1280](https://github.com/Adam-S-Daniel/cms-platform/pull/1280)) and the watcher's procedure lives in `docs/CROSS-POST-WATCHER.md` ([#1272](https://github.com/Adam-S-Daniel/cms-platform/pull/1272)); the health audit's headers state the measured cron gap, 32.5 h at most against the 48 h window ([#1279](https://github.com/Adam-S-Daniel/cms-platform/pull/1279)). **Consumer effect: one hand edit per site, in the bump pull request.** `platform-bump` retires `e2e-stub.yml` but never edits an existing caller, so on each site's bump (and release-candidate) branch, `.github/workflows/e2e-tests.yml` loses its `on.pull_request.paths-ignore` block and gains the same entries as the `e2e` job's `with: paths_ignore: |` (copy it from `examples/site/.github/workflows/e2e-tests.yml`); until then that branch's `e2e / e2e` is red by design. No secret, permission or stack change.

**v0.1.221 — Recurring workflow failures are caught sooner and named.**
[#1264](https://github.com/Adam-S-Daniel/cms-platform/pull/1264). A review of 60 `ci` issues and 120 failed scheduled runs since Sept 1 found four repeat causes, each fixed here. (1) The recursion gate skipped every prod loop on a bump-only push, so v0.1.96, v0.1.99 and v0.1.215 each broke prod publishing and were found a day later; `e2e/cms-recursion-churn.js` now runs the host loop (`BUMP_LOOP`) on a bump push and still skips the media and prod loops. (2) About 61 loop failures logged no spec name; `e2e/summarize-playwright.js` now prints each failed test by `file:line` and project, and each fatal error by `file:line`, never a title or message. (3) A release refused when a consumer's `main` moved mid-gate; `scripts/release-candidate-gate.js` and `release-candidate-wait.js` now ask again up to three times when the only failures are "changed during validation". (4) The health audit opened issues for Dependabot security runs that had nothing to do (`security_update_not_possible`, `_not_needed`, `pull_request_exists_for_security_update`); it now drops those with a notice, and still reports a real Dependabot config error. [jodidaniel.com PR 770](https://github.com/jodidaniel/jodidaniel.com/pull/770) added the matching push trigger to that site's host-loop caller. **Consumer effect:** the bump push for this release, and every later one, starts the host publish loop on each site (about 45 to 150 minutes); let it finish before dispatching the next release. No caller, secret or stack change. Also in this release: the `agent-checks` dated-phrasing hook (`.githooks/dated-phrasing.js`) synced from `_agent-guidance`, now also flagging "today", "right now" and "once … lands" ([#1263](https://github.com/Adam-S-Daniel/cms-platform/pull/1263)), and three skills (`post-failure-comment`, `code-quality`, `cms-stuck-pr-triage`) corrected for prompt-audit findings ([#1267](https://github.com/Adam-S-Daniel/cms-platform/pull/1267)); skills reach a consumer through its `skills.lock`, not this tag.

**v0.1.220 — The Playwright install repairs a runner's empty Ubuntu apt source.**
[#1261](https://github.com/Adam-S-Daniel/cms-platform/pull/1261) ([#1260](https://github.com/Adam-S-Daniel/cms-platform/issues/1260)). Some ubuntu-26.04 runners on image `20261207.23.1` boot with a zero-byte `ubuntu.sources` ([actions/runner-images#15501](https://github.com/actions/runner-images/issues/15501)), so `apt-get update` reads only packages.microsoft.com and every WebKit system library is "Unable to locate package". That failed a release-candidate webkit job on each of the v0.1.217 and v0.1.218 dispatches. The `install-playwright-browsers` composite now runs `repair-ubuntu-apt-source.sh` before any apt work: on a runner with no Ubuntu archive source it writes the standard deb822 file for the running release (keeping the runner's mirror list when it has entries), and leaves an intact source alone. It runs on the offline path too, so visual-regression's later `apt-get install ffmpeg` benefits. Locked by `e2e/repair-ubuntu-apt-source.test.js`. **Consumer effect:** ships in the composite every e2e and visual-regression lane calls; no caller, secret or stack change.

**v0.1.219 — A publish loop that times out reports the site it was testing.**
[#1257](https://github.com/Adam-S-Daniel/cms-platform/pull/1257) ([#1068](https://github.com/Adam-S-Daniel/cms-platform/issues/1068)). The in-spec stuck-PR hook (`e2e/with-stuck-pr-diagnostic.js`) defaulted `GH_REPO` to adamdaniel.ai and ignored `CMS_REPO`, so jodidaniel.com's [run 48661118877](https://github.com/jodidaniel/jodidaniel.com/actions/runs/48661118877) diagnosed its unmerged PR 753 with adamdaniel.ai's PRs. It now uses `GH_REPO`, then `CMS_REPO`, then `GITHUB_REPOSITORY`; with none the script says it skipped. The same day jodidaniel.com PR 749 stopped its site-verify crashing on a media date entered in /admin, and the site's daily publish loop passed both tests for real ([run 48668712703](https://github.com/jodidaniel/jodidaniel.com/actions/runs/48668712703)), closing #1068. **Consumer effect:** test harness only; no caller, secret or config change.

**v0.1.218 — Cleanup sweep: platform-bump cannot retire a still-dictated caller through a pipe race; two admin failures are logged instead of swallowed.**
[#1254](https://github.com/Adam-S-Daniel/cms-platform/pull/1254). `platform-bump`'s retire pass tested membership with `printf | grep -qxF`; under pipefail a writer killed by SIGPIPE reads a present member as absent, and here that would `git rm` a caller still in the canonical set. It now feeds the set as a here-string, and `e2e/platform-bump-atomic.test.js` forbids the pipe form. The tag-suggestion load (`tags-input.js`) and the posts-list Refresh button (`posts-list-enhance.js`) had empty `catch` blocks; both stay non-fatal and now `console.warn`. `docs/OPERATIONS.md` points at `scripts/live-admin-smoke.js`, the manual check through a real sign-in, which nothing referenced. The same sweep tidied both sites (adamdaniel.ai PR 5445 dropped stale copies of two platform scripts; jodidaniel.com PR 743 added LF line endings, `.editorconfig` and ignore rules).

**v0.1.217 — PDF capture charges an item the Internet Archive keeps refusing, so it cannot wait forever; the editor's promise is "within a day".**
[#1255](https://github.com/Adam-S-Daniel/cms-platform/pull/1255), [#1252](https://github.com/Adam-S-Daniel/cms-platform/pull/1252) ([#1192](https://github.com/Adam-S-Daniel/cms-platform/issues/1192)). jodidaniel.com's [run 48474188463](https://github.com/jodidaniel/jodidaniel.com/actions/runs/48474188463) had the archive refuse on item 1, and all 25 due items were "archive refusing, left for later" with nothing recorded: an archive that kept refusing GitHub runners would leave them never saved, never stopped, and missing from /admin and the pdf-archive issue. A deferral now writes the item's record in `capture-status.json`: `retrying`, the live page's failure class, the next day's `next_try`, attempts unchanged (0 and no `last_try` for an item never charged, which still sorts with the never-tried items), and a new optional `archive_deferrals` count. The third deferral in a row is charged as a failure with the live page's class (log line "<class>, charged: archive refusing 3 runs in a row"; summary line "Charged an attempt: the Internet Archive refused it 3 runs in a row"), and a charged try or a saved copy clears the count. The file stays `version: 1`; a record without the key reads as 0, and /admin ignores it, so a deferred item reads "Couldn't save a copy yet: <reason>. It will try again on <date>." GitHub starts the daily `0 14 * * *` run 7 to 15 hours late on jodidaniel.com, so the Archived PDF hint and the /admin waiting line now say a copy is saved "within a day of being published", not "the morning after", and the stopped-items issue says it updates "once a day". #1252 fills the single-page publish loop's media `sort_date` (Dec 1, 2099) when the seam has one, so its create pull request passes jodidaniel.com's dated-items check. **Consumer effect:** ships in the reusable workflow's scripts and the theme's admin; no caller, secret or config change.

**v0.1.216 — The Decap editor loads again on the admin host.**
v0.1.215 served the vendored Decap bundle from `admin/vendor/decap-cms@3.17.3/`, and the admin host's `AdminSiteFunction` answers 404 to any `/admin/` path with a character outside `[A-Za-z0-9._-]`, so the "@" left `/admin/` blank on both sites from their v0.1.215 bumps until this one (the reviews pages, which do not load Decap, kept working). The directory is now `vendor/decap-cms-3.17.3/` (`scripts/vendor-decap.js` writes `decap-cms-<version>`), and `e2e/admin-host-router.test.js` now runs the clean-key check on every file the gem ships under `admin/`, subdirectories included; it fails on the old name. **Consumer effect:** ships in the theme gem; no caller, secret or stack change. The v0.1.215 admin policy needs no redeploy.

**v0.1.215 — The admin's security policy allows no inline script, no script from a CDN and no form post.**
[#1247](https://github.com/Adam-S-Daniel/cms-platform/pull/1247). Closes Medium 3 of the Nov 30 security pass ([#1197](https://github.com/Adam-S-Daniel/cms-platform/issues/1197)). The admin policy allowed `'unsafe-inline'` scripts and all of `https://unpkg.com`, so any script unpkg served, or any inline script that got into a shell, could run with the editor's GitHub token. Decap 3.17.3 is now vendored in the gem at `theme/admin/vendor/decap-cms@3.17.3/dist/` (`scripts/vendor-decap.js` copies it from the harness's pinned `decap-cms` and checks the bundle against the shell's SRI hash), so the admin loads it from its own origin and a Decap bump needs no bootstrap redeploy. Both render paths write `window.CMS_*` to a generated `admin/cms-globals.js`, which every shell loads first, instead of splicing an inline script into each shell; the served shells' remaining inline scripts and the reviews dashboard's `onclick` handlers moved to files (`shell-title.js`, `shell-floating-links.js`, `shell-deploy-pills.js`, `reviews/dashboard.js`, `reviews/health.js`). The bootstrap template's admin policy (enforced and Report-Only copies) is now `script-src 'self' 'unsafe-eval'` and adds `form-action 'none'`. `theme/spec/decap_config_hook_render_test.rb` fails a served shell with an inline script or handler attribute. **Consumer effect:** the admin change ships in the theme gem; the policy reaches a site only when its bootstrap stack is redeployed from this release (keep `DEPLOY_ROLE_TRUST=split`, `PUBLIC_CSP_MODE=enforce` and `ADMIN_CSP_MODE=enforce`). Redeploy only after the site's bump has deployed, or the old admin's inline scripts are blocked. No caller or secret change.

**v0.1.214 — Pull request code no longer runs where a CI verdict is made or a write token lives; jodidaniel.com's daily publish loop fills its relabeled media fields again.**
[#1245](https://github.com/Adam-S-Daniel/cms-platform/pull/1245), [#1244](https://github.com/Adam-S-Daniel/cms-platform/pull/1244), [#1246](https://github.com/Adam-S-Daniel/cms-platform/pull/1246). #1245 closes the workflow findings of the Nov 30 security pass ([#1197](https://github.com/Adam-S-Daniel/cms-platform/issues/1197)). Visual review builds the pull request's site in its own `build-head` job with only `contents: read` and no secrets, and the merge base in `build-base`, which restores no cache; the job that screenshots, judges and uploads takes both builds as artifacts and runs none of the pull request's code, restores no cache the pull request could have written, fails closed on a missing or malformed result, and uploads to S3 only while the pull request is still open. The `e2e / e2e` gate checks that every admin shard reported once and that the shards' spec lists are disjoint and cover the project's whole list, so a missing shard cannot pass. The `local` e2e lane gets no `CMS_E2E_PAT`. `site-agent-checks.yml` and `site-privacy-comment-alert.yml` check out the default branch and only fetch the pull request's commits. Preview deploys copy a placeholder PDF instead of reading the private media archive, and the bootstrap template drops the preview role's read on that archive. The theme's nav links pass through a new `safe_link_url` Liquid filter (no-scheme, `http`, `https` and `mailto` only). The gitleaks and actionlint downloads are sha256-checked, and the cross-post, media-discovery and PDF-capture Python installs use hash-locked requirements files (`scripts/requirements/`), as do the PyYAML installs in `publish-scheduled-posts.yml`; the `post-failure-comment` action checks its gitleaks download the same way. `repo-settings-pat-verify.yml` prints only HTTP statuses, and the cross-post watcher no longer prints a session link. #1244 makes the single-page publish loop read the media collection's labels and file-name template from the site's own seam ([#1068](https://github.com/Adam-S-Daniel/cms-platform/issues/1068)), and corrects the stated cron gaps. #1246 documents that a workflow change merged mid-release blocks the tag. **Consumer effect:** ships in the reusables and the theme gem; no caller or secret change. The preview role loses its archive read only when each site's bootstrap stack is redeployed from this release (keep `DEPLOY_ROLE_TRUST=split`); until then it keeps a grant it no longer uses. A site can route its own links through `safe_link_url` after its bump.

**v0.1.213 — Every entry in /admin has one status, in one word, the same in every list, in search and in the editor bar; the "Show on site" switch is now "Hidden" and cannot disagree with a post's Publish Date; Decap's Unpublish is gone.**
[#1238](https://github.com/Adam-S-Daniel/cms-platform/pull/1238), [#1241](https://github.com/Adam-S-Daniel/cms-platform/pull/1241). One entry could carry Decap's `DRAFT` / `IN REVIEW` / `READY` badge, an "Unpublished Entries" heading, a Live or Draft pill, a Hidden or Scheduled chip, a "draft — Show on site off" note and "Hidden — “Show on site” is off" again in the address banner; a switched-off post read "Live", a scheduled one read "Hidden" in the editor, and only the Posts list had chips at all. Now `entry-status-model.js` gives every entry at most one of Draft, Publishing…, Needs attention, Hidden or "Scheduled for <date>" (no word means it is on the site; pending work outranks the switch), and `posts-list-enhance.js` puts it on every collection list and search result by reading each card's entry off its React props, hiding Decap's badge and the "Unpublished Entries" heading. `publish-button.js` hides Decap's "Published ▾ → Unpublish", which re-filed the entry as `pending_publish` and so re-published itself under auto-merge; the switch is the one way to take an entry down. Also: the saved `YYYY-MM-DD HH:mm:ss ZZ` publish date is parsed by hand (Safari's `Date.parse` returned NaN, so every scheduled post read Hidden on an iPhone); a fresh open-PR read, not Decap's once-per-load draft record, decides whether a card is a draft, and a failed read is not an empty one; an editor left on Decap's grid view, whose toggle is hidden, is switched back to the list. The switch itself is now called **Hidden**, the same word as the status: the new `hidden-switch` widget (`hidden-switch.js`) is Decap's own switch over Jekyll's `published` key, inverted (on writes `published: false`; no key reads as off), so no content file changes, and posts and pages now start shown like every other collection (they started hidden). The editor bar's sentences, the switch's state line and the New mentions page say "Hidden" too, and specs set the switch only through `e2e/cms-editor-ui.js`'s `setPublished()`, which knows which way is shown. A post's Hidden switch and Publish Date can no longer disagree (`publish-date-rules.js`): choosing a future Publish Date turns Hidden on (and clearing it, or moving it into the past, before anyone touches the switch or saves turns Hidden back off), turning Hidden off clears the date, turning Hidden on clears a passed one, and every save hides a post with a future date and drops a passed or empty date from a shown one (an already-saved post's open form shows what the save changed only after a reload). Before, a future date with Hidden off put a post on the site early, and the date the daily job left behind re-showed a post the next time someone hid it. That job (`scripts/publish_scheduled_posts.py`) now also moves the Publish Date into `date` when it shows a post, so the post is dated the day it went live, removes `publish_date`, and reads only the front matter. `docs/PUBLISHING-UX.md` §2.6 and §3.1 have the vocabulary and the date rules. **Consumer effect:** ships in the theme's admin; no caller or secret change. A seam field `{ name: published, widget: boolean }` keeps working as before; to say Hidden, a seam declares `{ name: published, label: Hidden, widget: hidden-switch, default: true }`, which each consumer does in its own pull request right after its bump to this release: the widget exists only once the bump lands. Until that pull request merges, a site's switch still reads "Show on site" while the status and editor bar say Hidden. A collection without a `published` field can be taken down only by deleting the entry (under auto-merge, Unpublish never kept one down anyway), so both consumers added the switch to their site-owned content collections first ([jodidaniel.com#727](https://github.com/jodidaniel/jodidaniel.com/pull/727), [adamdaniel.ai#5420](https://github.com/Adam-S-Daniel/adamdaniel.ai/pull/5420)).

**v0.1.212 — Visual review screenshots only pages a pull request changes, compares against the pre-PR build on the runner, runs 8 pages at a time and stops once the viewer is full.**
[#1228](https://github.com/Adam-S-Daniel/cms-platform/pull/1228). A `_config.yml`, layout, include or CSS edit marked every page changed, and the regression spec screenshotted every page twice, one at a time, half of them from production: jodidaniel.com PR 716 (a three-line PDF-capture config change that rendered nothing differently) spent about 25 minutes on 514 pages until it was cancelled. `scripts/visual-regression-prefilter.sh` now builds the merge base too (its own `Gemfile.lock`; both builds with one `time:`) and `e2e/build-identical-pages.js` drops pages whose `index.html` is byte-identical unless a shared file (CSS, JS, an image, an `.html` other than `index.html`/`404.html`) changed; on PR 716 and each of jodidaniel.com's last eleven bumps that left only the two admin shells, for about 5 s. The spec then compares the prefilter's HEAD build with its merge-base build, both served on the runner (`e2e/visreg-sides.js`; production is the fallback when the prefilter fails), captures and compares each page in one test with 8 workers (120 pages: 360 s serial, 62 s), and once 5 pages differ (the viewer's cap) records the rest as `not-checked`, with pages whose HTML did not change first (`e2e/visreg-capture-order.js`; a background-color CSS edit on all 514 pages stopped in about 20 s). A failed after-side capture scores `different`. The PR comment and the reviews dashboard show the not-checked count; the dashboard's before picture is labelled "without this change". `docs/CI-INVARIANTS.md` has the rules. **Consumer effect:** ships in the `visual-regression.yml` reusable and the theme's reviews dashboard; no caller, secret or config change.

**v0.1.211 — Every preview teardown also removes the previews of pull requests that are no longer open.**
A closed pull request's preview stayed in the preview bucket whenever its close started no deploy-preview run (release-candidate drafts closed by the bump never did): on Dec 6 2026 the two sites' preview buckets held 7.8 GiB for closed pull requests and old e2e runs. The teardown job now runs `scripts/sweep-orphaned-previews.js` after its own deletes: each `pr-<N>/` and `cms-<slug>/` prefix with no open pull request goes, up to 100 a run, with the open pull requests read again before each delete; root files, other prefixes and a `cms-<slug>/` holding `launch-preview.json` stay, an unreadable (or 100-or-more) open pull-request list deletes nothing, and the step cannot fail the teardown (`docs/OPERATIONS.md` § "Preview bucket sweep"). **Consumer effect:** ships in the `deploy-preview.yml` reusable under the preview role's existing grant; no caller, secret or stack change.

**v0.1.210 — PDF capture limits each item's time on the Internet Archive and stops asking it after two refusals in a row; a site can require the person's name on event pages.**
[#1222](https://github.com/Adam-S-Daniel/cms-platform/pull/1222), [#1224](https://github.com/Adam-S-Daniel/cms-platform/pull/1224), [#1225](https://github.com/Adam-S-Daniel/cms-platform/pull/1225), [#1226](https://github.com/Adam-S-Daniel/cms-platform/pull/1226), [#1227](https://github.com/Adam-S-Daniel/cms-platform/pull/1227). jodidaniel.com's third capture run ([run 48046677513](https://github.com/jodidaniel/jodidaniel.com/actions/runs/48046677513)) spent 1,707 s of its 1,800 s budget on one item, at a time when the gate allowed 60, 120 and 240 s retry waits for each archive request, so a run finished one or two items a day. `ArchiveGate` governs the job's own web.archive.org requests (capture lookups, downloads and archived pages the browser opens; not the files such a page loads while it renders, nor redirect hops within one request, nor an item whose own link is a web.archive.org address). Its requests stay at least 12 s apart. A refused request (a 429 or a 503) or one that got no answer (a timeout, a network failure, a failed browser load, or a refused address) is now retried once, after 60 s; two refusals (429 or 503) in a row, across requests and in the browser too, stop the archive for the rest of the run, while no answer neither counts nor resets the count (#1226: counted as a refusal, a capture that never finishes would stop the archive and recur on every run). None of its requests starts, and no retry or spacing wait begins that would end, more than three minutes after the item's first archive request. A request already under way is not cut, so an item can run past its three minutes; only the job's 50-minute limit is a hard stop. #1226 reads a download's body with `read1`, so a slow body is checked against the 90 s download deadline after each receive (before, `read(64 KiB)` waited for all 64 KiB, so a server trickling bytes could hold one read far past it); the response headers and a chunked body's chunk headers can still take any number of 30 s receives. An item left with no copy after the archive stopped accepting requests (two refusals in a row, in that item or an earlier one) is not charged an attempt and waits for the next run, while the items after it still have their live pages tried (log line "archive refusing, left for later"; summary line "Left for a later run: the Internet Archive was refusing requests"; and a `::warning::` with their number). An item that uses up its own three minutes is charged like any failure, even when its last archive request was refused; the run's budget still defers, uncharged, as in v0.1.209. jodidaniel.com's hlth-usa-2026 passed the copy check on the title words "HLTH" and "USA" alone while its page advertised the 2027 event. The new optional `cms.pdf_archive.name_required_categories` lists the item categories whose pages are event pages: their copies must name the person unless they are Internet Archive captures taken on or before the item's `sort_date` (by the capture's UTC timestamp), and for an item with a readable `sort_date` only such captures are read (the lookup sends `to=`, and the timestamps that come back are checked again). Such an item with no readable `sort_date` reads captures of any date but needs the person's name on every copy. #1224 and #1225 also correct `docs/MEDIA-ARCHIVE.md`'s older wording that a refused upload stops the run: it is handled like a browser that cannot start. **Correction to v0.1.208:** a browser that cannot start does not stop the capture run. The run keeps going: it tries no more captures, leaves each remaining item for a later run without touching its attempts, still names copies saved on earlier runs, and prints one `::error::`. **Consumer effect:** ships in the reusable workflow's scripts; no caller or secret change. `name_required_categories` is opt-in and takes effect from this release.

**v0.1.209 — PDF capture stops waiting on the Internet Archive when its time budget ends, and records each copy as it is saved.**
[#1218](https://github.com/Adam-S-Daniel/cms-platform/pull/1218), [#1220](https://github.com/Adam-S-Daniel/cms-platform/pull/1220), [#1221](https://github.com/Adam-S-Daniel/cms-platform/pull/1221). jodidaniel.com's second capture run ([run 48015348293](https://github.com/jodidaniel/jodidaniel.com/actions/runs/48015348293)) saved one copy, then spent the rest of its 50-minute job limit asleep in the Internet Archive's 60/120/240 s retry waits: the 30-minute budget was only checked between items. The job was cancelled with no status written, so the uploaded copy was on no record. Each item now gives `ArchiveGate` a deadline at the end of the run's remaining budget (`stop_after()`). Once that deadline has passed the gate starts no archive request, and it never begins a retry or spacing wait that would end past the deadline. A request already under way still runs to its own timeout and an item's live page is not cut, so the step can overrun the budget by a few minutes, well inside the job limit. An item left with no copy because the budget cut its archive check short is not charged an attempt (its log line says "out of time"), and it and every item after it wait for the next run; an item whose live page already gave a copy that does not name the person keeps that copy, and the run goes on. The status file is written after every saved copy as well as at the end; each write carries everything noted so far, so a run killed later loses only what it noted after its last successful write, every upload before that stays on record, and the next run names it instead of saving a second copy. The log gets one line per item tried, by number only. #1220 makes the tests' fake GitHub refuse a stale blob sha and adds a test that saves two copies in one run; #1221 corrects the matching wording in `docs/MEDIA-ARCHIVE.md` and the code comments. **Consumer effect:** ships in the reusable workflow's scripts; no caller, secret or config change.

**v0.1.208 — PDF capture's Python Playwright looks for the Chromium build it is given.**
[#1214](https://github.com/Adam-S-Daniel/cms-platform/pull/1214), [#1217](https://github.com/Adam-S-Daniel/cms-platform/pull/1217), [#1216](https://github.com/Adam-S-Daniel/cms-platform/pull/1216). The pdf-archive job in `publish-scheduled-posts.yml` and `media-discovery.yml` pip-installed `playwright==1.64.1`, but the browser comes from `install-playwright-browsers`, which runs `npx playwright install` from `e2e/node_modules`, where `playwright-core` is 1.65.1. Each Playwright driver looks for one Chromium build: Python 1.64.1 wanted build 1248 and the harness installs 1255, so the browser never started, and jodidaniel.com's first capture run ([run 47996189885](https://github.com/jodidaniel/jodidaniel.com/actions/runs/47996189885)) saved no web page and charged each one a failed attempt. A PyPI version number need not match the npm one it bundles (PyPI 1.65.1 bundles driver 1.65.0, build 1254), so both jobs now pin `playwright==1.65.2`, which bundles driver 1.65.1 and looks for 1255. `e2e/python-playwright-pin.test.js` fails CI when a workflow's Python pin has no recorded wheel build or that build differs from the harness's `chromium-headless-shell` revision. A browser that cannot start is now a setup problem, not the item's: the run keeps going, tries no more captures, leaves every remaining item for a later run without touching its attempts and prints one `::error::` (wording corrected in v0.1.210); attempts already charged by the first run are not credited back. #1216 bumps the e2e harness's `minimatch` (security group). **Consumer effect:** ships in the reusable workflows; no caller, secret or config change.

**v0.1.207 — The Archived PDF status line reads GitHub only when the editor is signed in; the `test-canary` skill is gone.**
[#1212](https://github.com/Adam-S-Daniel/cms-platform/pull/1212), [#1211](https://github.com/Adam-S-Daniel/cms-platform/pull/1211). [#1212](https://github.com/Adam-S-Daniel/cms-platform/pull/1212): with `cms.pdf_archive` on, `pdf-archive-status.js` read `capture-status.json` from api.github.com even with no token, so jodidaniel.com's admin e2e failed when it turned capture on ([jodidaniel.com#706](https://github.com/jodidaniel/jodidaniel.com/pull/706): `cms-route-focus.spec.js` and `cms-mobile-layout.spec.js`'s compact Save states forbid any GitHub request on the test backend). The line now reads only with the editor's GitHub token, as the deploy pill, publish bar and posts list do, and stays unloaded until one appears. `e2e/fixture-site` now turns `cms.pdf_archive` on, so every admin spec in `fixture-e2e` runs with the line loaded. [#1211](https://github.com/Adam-S-Daniel/cms-platform/pull/1211) ([skills-evals#1210](https://github.com/Adam-S-Daniel/skills-evals/issues/1210)): the no-op `test-canary` skill is removed. **Consumer effect:** ships in the theme gem; no caller, secret or config change. A site's `skills.lock` stops delivering `test-canary` when it re-pins past #1211.

**v0.1.206 — The proxy's secret migration works on AWS CLI v2; the visual-regression video is off by default and capped; a page is "new" only when production answers 404 or 410.**
[#1205](https://github.com/Adam-S-Daniel/cms-platform/pull/1205): `oauth-proxy/deploy.sh` wrote the SSM parameter's JSON through `file:///dev/stdin`, which AWS CLI v2 (2.35.15) rejects ("Invalid JSON received"), so the first v0.1.205 redeploy stopped before changing anything. The JSON now goes in a 0600 file inside a 0700 temp directory, removed after the call and on error, Ctrl-C and SIGTERM. [#1201](https://github.com/Adam-S-Daniel/cms-platform/pull/1201): the regression video is behind the `comparison_video` input (off), new pages no longer count toward regression-review, and the review viewer shows at most 5 pages with links to the rest. [#1204](https://github.com/Adam-S-Daniel/cms-platform/pull/1204): a page counts as new in visual review only when production answers 404 or 410. A release does not deploy the proxy: redeploy each site's proxy from v0.1.206 to finish [#1196](https://github.com/Adam-S-Daniel/cms-platform/issues/1196).

**v0.1.205 — The OAuth proxy's client secret moves out of the Lambda environment into Parameter Store; the review dashboards stop leaving a token in `localStorage`; a logged sign-in error can no longer inject log lines.**
[#1198](https://github.com/Adam-S-Daniel/cms-platform/pull/1198) ([#1196](https://github.com/Adam-S-Daniel/cms-platform/issues/1196)). `oauth-proxy/template.yaml` drops the `GitHubClientSecret` parameter and the `GITHUB_CLIENT_SECRET` variable; the Lambda reads the SecureString `/<stack>/github-client-secret` on first use, caches it, and retries the code exchange once on `incorrect_client_credentials`. `deploy.sh` writes it (credentials set) or copies it from the live function's environment (credentials empty, first run), and fails forward: it never rolls the parameter back. **A release does not deploy the proxy**: each site's operator redeploys once with both credentials empty to migrate. `reviews/index.html` and `health.html` read their own `sessionStorage` copy, then Decap's session, move a legacy `gh_reviews_token` out of `localStorage`, and on a 401 remove only the copy holding the rejected token. `error_description` is escaped and cut to 200 characters before it is logged. Details: `docs/ADMIN-AUTH-SECURITY.md` § "Moving the secret out of the environment (#1196)".

**v0.1.204 — The AWS deploy role is split into a production role and a preview role with only the grants the deploys use; release tags are protected.**
[#1162](https://github.com/Adam-S-Daniel/cms-platform/pull/1162). `infrastructure/bootstrap/template.yaml`: `GitHubActionsRole` (`AWS_ROLE_ARN`) is trusted only on `refs/heads/main` and may write the production bucket and the preview bucket's `cms-*` prefix (the launch preview), invalidate the production distribution and read the media archive; the new `GitHubActionsPreviewRole` (`AWS_PREVIEW_ROLE_ARN`, output `PreviewRoleArn`) is trusted only on `pull_request` and may write the preview bucket and read the archive. The CloudFormation, CloudFront-management, ACM, Route53, IAM, Lambda, API Gateway and Logs grants are gone. Stack parameter `DeployRoleTrust` (`DEPLOY_ROLE_TRUST` for `deploy.sh`): `shared` keeps the production role trusting `pull_request` for the transition, and `deploy.sh` picks it for a stack deployed before the parameter; a new stack gets `split`. `repo-settings.yml` adds the `release-tags` ruleset (`refs/tags/v*`, no update or deletion, no bypass). **Consumer effect:** the bump moves the `deploy-preview` and `visual-regression` callers to pass `${{ secrets.AWS_PREVIEW_ROLE_ARN || secrets.AWS_ROLE_ARN }}`, so nothing changes until a site redeploys its bootstrap stack at this release (it stays `shared`), sets `AWS_PREVIEW_ROLE_ARN` and then redeploys with `DEPLOY_ROLE_TRUST=split` (`docs/CONSUMER-PROVISIONING.md` § "Deploy roles"). Once a site has redeployed at this release, every later bootstrap deploy there must use this release or later.

**v0.1.203 — A private PDF copy of each new media item is saved automatically; the publish bar keeps timing from the Publish press after the merge.**
[#1193](https://github.com/Adam-S-Daniel/cms-platform/pull/1193) ([#1192](https://github.com/Adam-S-Daniel/cms-platform/issues/1192) phase 1), [#1188](https://github.com/Adam-S-Daniel/cms-platform/pull/1188). [#1193](https://github.com/Adam-S-Daniel/cms-platform/pull/1193): `publish-scheduled-posts.yml` gains a `pdf-archive` job (`scripts/media_archive_capture/`). For each `_media` item with an `article_url` and no `pdf_archive_file` it keeps a linked PDF as is or prints the page with Playwright Chromium (a provenance block inside `main`/`article`), checks the copy (body length, the person's name or the title words, no not-found, sign-in, challenge or paywall wording, a whole `%PDF-` file), falls back to an existing Internet Archive capture (read only), uploads it to the private archive bucket with `PutObject(IfNoneMatch='*')`, and opens one auto-merging `cms/<collection>/pdf-archive-<run>` PR setting `pdf_archive_file` and `pdf_public: false`. Every browser hop goes through the media-discovery private-address guard; at most 25 items a day; a failed item is retried the next day, then 7 days later, then listed in one `pdf-archive` issue. Attempts live in `capture-status.json` on `persistent/media-archive`, and /admin shows one status line under the Archived PDF field (`pdf-archive-status.js`). `infrastructure/bootstrap/template.yaml` adds `MediaArchiveCaptureRole` (created with the archive bucket; GitHub OIDC trust on `main` only; `s3:PutObject` on `media-pdfs/*` only, denied without `If-None-Match`) and the `MediaArchiveCaptureRoleArn` output. [#1188](https://github.com/Adam-S-Daniel/cms-platform/pull/1188): after a merge, `publish-progress.js` starts the trip at the later of the PR's arm time and its first check, so an old draft published today no longer reads "taking a little longer than usual" for the whole deploy. **Consumer effect:** the bump moves the `publish-scheduled-posts` caller to grant `id-token: write` and pass `MEDIA_ARCHIVE_CAPTURE_ROLE_ARN`. Capture stays off until a site redeploys its bootstrap stack, sets that secret to the stack output and adds `cms.pdf_archive` to `_config.yml` (`docs/MEDIA-ARCHIVE.md` § "Automatic capture (#1192)").

**v0.1.202 — A finished event moves itself to the talks list; the publish bar stops calling another entry's deploy this one going live.**
[#1189](https://github.com/Adam-S-Daniel/cms-platform/pull/1189). `publish-scheduled-posts.yml` gains a `past-events` job: a site that sets `cms.past_events` in `_config.yml` has each event whose last day has passed (in the setting's time zone) turned into a media item and its event file deleted, through the same PAT-authored `cms/` PR and `cms/ready` auto-merge as scheduled posts (`scripts/past_events/retire_past_events.py`). Shown only when the event was shown and names a session; a blank session arrives hidden for an editor to confirm. An appearance already listed (same link or name, dated inside the event) is not added twice, and an event with an open `cms/` PR is left alone. Before, a finished event left the page but stayed under "Upcoming Events" in /admin (jodidaniel.com's HLTH USA, 2026-12-04). `publish-progress.js`: with no merge of the entry's own inside the 30-minute watch, a production deploy in flight is no longer read as that entry going live; the same day an event untouched since the day before read "Going live… about 1 minute left" while two other entries' deletes deployed.

**v0.1.201 — New mentions lists each mention once, and never one already on the site or already skipped; the publish bar's clock starts at the press.**
[#1184](https://github.com/Adam-S-Daniel/cms-platform/pull/1184), [#1185](https://github.com/Adam-S-Daniel/cms-platform/pull/1185), [#1143](https://github.com/Adam-S-Daniel/cms-platform/pull/1143). [#1184](https://github.com/Adam-S-Daniel/cms-platform/pull/1184): one keynote became three finds, two of them added, because a find's id hashes its primary URL and each week the search picked another. One match rule, `dedupe.match` (ported to the page as `MediaSearch.matchItems`, both pinned to `scripts/media_discovery/tests/match_cases.json`), calls two items "same" (the find's primary URL is any URL of the other, a shared URL on the same day, or equal titles on agreeing dates) or "possible" (a shared URL, or the same day with the same outlet or similar titles). The weekly search compares each find with every media and events item, hidden ones included, every finding already in `findings.json` and every earlier find of the run: a "same" find is dropped (a copy of a still-unconfirmed find is checked first, in case it confirms), and a "possible" one is kept with `possible_duplicates` and a "Possibly already on the site" (or "Possibly the same as another find") line in the email. Before each write, undecided findings are compared with the site again (`duplicate_of`). On the page, a find already on the site or the same as one already added (or skipped before it turned up) moves from New to Skipped as "Already on the site" or "Same as a find you added/skipped", with no Undo, and a possible repeat carries a "Possible duplicate of …" note linking to it. [#1185](https://github.com/Adam-S-Daniel/cms-platform/pull/1185): publishing a draft whose checks had already finished no longer shows "taking a little longer than usual" at once or "All checks passed" before the publish's own checks run; the publish bar starts its clock when Publish is pressed. [#1143](https://github.com/Adam-S-Daniel/cms-platform/pull/1143): the `browser-testing` skill names `e2e/playwright.config.js` and runs a single test from `e2e/`. **Consumer effect:** ships in the theme gem and the `media-discovery.yml` checkout; no caller or config change.

**v0.1.200 — Publish, Draft and Show on site each mean one thing; New mentions picks a type and adds shown or hidden; media can be ordered by date; a Move up / Move down position picker.**
[#1182](https://github.com/Adam-S-Daniel/cms-platform/pull/1182), [#1183](https://github.com/Adam-S-Daniel/cms-platform/pull/1183), [#1181](https://github.com/Adam-S-Daniel/cms-platform/pull/1181), [#1176](https://github.com/Adam-S-Daniel/cms-platform/pull/1176), [#1175](https://github.com/Adam-S-Daniel/cms-platform/pull/1175). [#1182](https://github.com/Adam-S-Daniel/cms-platform/pull/1182) (#1177): "Publish" names only the button, "Draft" only unpublished changes, and the `published` switch is shown or hidden. The posts summary suffix is " — Hidden" (was " — DRAFT", still read), the posts filters are "Shown on site" / "Hidden", the PDF switch is "Let visitors download this PDF", and the New mentions buttons read "Add and show on site" / "Add, but keep it hidden". New `switch-state-line.js` says each `published` and `pdf_public` switch's state in words beside it; in the hidden and takedown intents the bar's "Show on site" links to the switch; `e2e/publish-words-lint.test.js` keeps "publish" off field labels and "draft" off the switch. Also stops New mentions failing to load when an unsure find has no readable reason. [#1183](https://github.com/Adam-S-Daniel/cms-platform/pull/1183) (#1179): `widget: position` picks an item's place with Move up / Move down and stores it in `weight` without ever duplicating a number. [#1181](https://github.com/Adam-S-Daniel/cms-platform/pull/1181) (#1178): `collections.media.order_by` in `.github/media-discovery.yml` lets a site order media by a date; the weekly search and New mentions then add one dated file with no `weight`. [#1176](https://github.com/Adam-S-Daniel/cms-platform/pull/1176): on New mentions each card's type is a menu, and the two add buttons open the pull request already labeled `decap-cms/pending_publish` + `cms/ready`, differing only in the entry's `published` key; the weekly search's own entries now state `published: true`. [#1175](https://github.com/Adam-S-Daniel/cms-platform/pull/1175): dompurify bump in `e2e/`. **Consumer effect:** ships in the theme gem. A site that adds hidden from New mentions needs a `published` ("Show on site") boolean in its seam for each collection it adds to. The position widget and `order_by` are opt-in per site; no caller or pin other than the version changes.

**v0.1.199 — A daily check that the launch preview is current, and hosts whose own page confirms a media find.**
[#1172](https://github.com/Adam-S-Daniel/cms-platform/pull/1172), [#1173](https://github.com/Adam-S-Daniel/cms-platform/pull/1173). [#1173](https://github.com/Adam-S-Daniel/cms-platform/pull/1173): `page-frame-live.yml` gains a job that, on its daily and manual runs, checks that a site's launch preview shows the commit production deployed; no caller change. [#1172](https://github.com/Adam-S-Daniel/cms-platform/pull/1172): `media-discovery.yml` reads an optional `sources.authoritative_domains` list, so a page on a site the person publishes on confirms a find without a second website; a site's config may use the key only once it is bumped to this release.

**v0.1.198 — Visual review by switching full-width before and after pictures, a second admin pass, six security fixes.**
[#1155](https://github.com/Adam-S-Daniel/cms-platform/pull/1155), [#1156](https://github.com/Adam-S-Daniel/cms-platform/pull/1156), [#1157](https://github.com/Adam-S-Daniel/cms-platform/pull/1157), [#1158](https://github.com/Adam-S-Daniel/cms-platform/pull/1158), [#1159](https://github.com/Adam-S-Daniel/cms-platform/pull/1159), [#1160](https://github.com/Adam-S-Daniel/cms-platform/pull/1160). [#1159](https://github.com/Adam-S-Daniel/cms-platform/pull/1159): `/admin/reviews/` shows one full-width picture per differing page and switches between before and after in place; the video stays, one tap away. The picture upload runs only in site workflows, so it first runs on a site pull request after this bump. [#1158](https://github.com/Adam-S-Daniel/cms-platform/pull/1158): "New mentions" shows only on a site that has `.github/media-discovery.yml`, drafts are listed above published entries, the phone editor's Live Preview is a labeled link instead of a second floating button, and the admin rereads its config after one unreadable read. [#1155](https://github.com/Adam-S-Daniel/cms-platform/pull/1155): the phone posts list has one right edge and even gaps. [#1160](https://github.com/Adam-S-Daniel/cms-platform/pull/1160): values injected into admin pages are escaped, a Pages entry cannot publish onto `/admin/`, and a manual `deploy-production` run from any ref other than the default branch fails at its first step. [#1156](https://github.com/Adam-S-Daniel/cms-platform/pull/1156): the release candidate wait reads GitHub concurrently and polls every 20 s instead of 60 s (this release is its first live run). [#1157](https://github.com/Adam-S-Daniel/cms-platform/pull/1157): 3,028 more lines cut from scripts, harness modules and lints. [#1169](https://github.com/Adam-S-Daniel/cms-platform/pull/1169) and [#1171](https://github.com/Adam-S-Daniel/cms-platform/pull/1171): `deploy-production.yml` takes an optional `launch_preview_slug` that also publishes each deploy with coming-soon mode off to `preview-cms-<slug>.<apex>`, with a build stamp at `/launch-preview.json` and a GitHub Deployment per attempt; every preview serves a robots.txt that turns away named AI crawlers (`scripts/preview-robots.txt`) while keeping the noindex header.

**v0.1.197 — An admin pass (look, wording and flows), three theme seams, faster and steadier CI, shorter docs.**
[#1144](https://github.com/Adam-S-Daniel/cms-platform/pull/1144), [#1145](https://github.com/Adam-S-Daniel/cms-platform/pull/1145), [#1146](https://github.com/Adam-S-Daniel/cms-platform/pull/1146), [#1147](https://github.com/Adam-S-Daniel/cms-platform/pull/1147), [#1148](https://github.com/Adam-S-Daniel/cms-platform/pull/1148), [#1149](https://github.com/Adam-S-Daniel/cms-platform/pull/1149), [#1150](https://github.com/Adam-S-Daniel/cms-platform/pull/1150), [#1151](https://github.com/Adam-S-Daniel/cms-platform/pull/1151), [#1152](https://github.com/Adam-S-Daniel/cms-platform/pull/1152), [#1153](https://github.com/Adam-S-Daniel/cms-platform/pull/1153). Admin: [#1148](https://github.com/Adam-S-Daniel/cms-platform/pull/1148) binds Publish to the entry it was opened on (it could act on the wrong post), loads the post list's GitHub reads in parallel, and moves writing first in the posts field order of all three configs; [#1145](https://github.com/Adam-S-Daniel/cms-platform/pull/1145) puts the admin chrome on one token palette (`admin-tokens.css`) and one helper module (`admin-kit.js`) and shortens about 25 hints and notices. Theme: [#1146](https://github.com/Adam-S-Daniel/cms-platform/pull/1146) adds `cms.nav_links`, automatic favicon and touch-icon links and a `post-list-item.html` include, so a consumer can delete its `_includes/header.html` and `_includes/favicon.html` overrides after bumping (steps in `theme/README.md`); link hover color now applies in content and nav; [#1153](https://github.com/Adam-S-Daniel/cms-platform/pull/1153) fetches the post hero at high priority and gives the seeded 404 a main landmark. Infrastructure: [#1148](https://github.com/Adam-S-Daniel/cms-platform/pull/1148) adds an `AdminCachePolicy` (gzip and brotli) to `infrastructure/bootstrap/template.yaml`; it takes effect only when a site redeploys its bootstrap stack. CI: [#1147](https://github.com/Adam-S-Daniel/cms-platform/pull/1147) splits the admin shards by measured duration, closes a fixture build race, names retry-only passes, and folds four copies of loop branch cleanup into the `prune-ephemeral-branches` composite; [#1150](https://github.com/Adam-S-Daniel/cms-platform/pull/1150) cuts 6,575 lines from the scripts and lints and adds a docs link and anchor lint; [#1151](https://github.com/Adam-S-Daniel/cms-platform/pull/1151) makes the local lint lane pass on a fresh checkout. Docs: [#1144](https://github.com/Adam-S-Daniel/cms-platform/pull/1144) cuts the docs from about 745 KB to 480 KB and fixes stale references.

**v0.1.196 — The scheduled-publish loop's test budget covers its dispatch retries.**
[#1141](https://github.com/Adam-S-Daniel/cms-platform/pull/1141) ([#1130](https://github.com/Adam-S-Daniel/cms-platform/issues/1130)). v0.1.195's dispatch retries add up to about two minutes per leg, which put the sum of `cms-scheduled-publish-loop.spec.js`'s worst-case waits at about 150.2 minutes, just past its 150-minute `TEST_TIMEOUT_MS`. It is now 155 minutes (the job allows 165), and the stale "40 min" deadline-window comments say about 42.

**v0.1.195 — A publish loop that times out on an unmerged PR says so, and the scheduled loop's dispatch rides out a longer GitHub 5xx burst.**
[#1139](https://github.com/Adam-S-Daniel/cms-platform/pull/1139) ([#1130](https://github.com/Adam-S-Daniel/cms-platform/issues/1130) items 3 and 4). adamdaniel.ai run [45494556461](https://github.com/Adam-S-Daniel/adamdaniel.ai/actions/runs/45494556461) failed with "NO deploy-production run fired for your merge" for a PR that never merged. The deploy-queue extender's `no-deploy-fired` verdict now carries `mergeConfirmed`, and without a confirmed merge `e2e/deploy-pill.js` names both possible legs (the merge or the deploy trigger) instead of asserting a merge. `cms-unpublish-republish.spec.js` passes each leg's own PR (found by the new `getLatestPrForBranch`) so it gets the #215 "PR #N has not merged" verdicts. Run [45642923359](https://github.com/Adam-S-Daniel/adamdaniel.ai/actions/runs/45642923359) lost a workflow dispatch to three 500s under a retry budget of about 3s; the new `dispatchWorkflow` retries four times on a 5s base capped at 30s, and `cms-scheduled-publish-loop.spec.js` budgets its worst case (`DISPATCH_WORST_CASE_MS`) into the deadline window.

**v0.1.194 — A ready CMS publish whose auto-merge GitHub turns off is armed again, and a transient GitHub 5xx no longer strands the enable call.**
[#1135](https://github.com/Adam-S-Daniel/cms-platform/pull/1135) and [#1137](https://github.com/Adam-S-Daniel/cms-platform/pull/1137) ([#1130](https://github.com/Adam-S-Daniel/cms-platform/issues/1130) items 1 and 2). #1135: `auto-merge-when-ready` retries `enablePullRequestAutoMerge` with backoff on a transient 5xx ("503 no healthy upstream") instead of failing the run. #1137: the same job also runs on `auto_merge_disabled` while the PR is open and still carries a ready label (`cms/ready`, `decap-cms/ready` or `decap-cms/pending_publish`). It re-arms auto-merge, or merges at once when the checks are already green, at most 3 times per PR, then leaves a warning for a human. An event with no `reason` is treated as a manual disable and left alone; GitHub's docs list `reason` as always present, so a manual disable may be re-armed too (bounded). To keep auto-merge off on purpose, remove the ready label. **Consumer effect:** `examples/site/.github/workflows/cms-editorial-workflow.yml` adds `auto_merge_disabled` to its `pull_request` `types:`. `platform-bump` does not change a caller's `on:` triggers (workflow-content parity excludes them), so each site's caller needs that line added by hand, in or after the bump PR; until then the re-arm never fires on that site.

**v0.1.193 — The media digest shows each page's author and name passage, and the sites get the fleet's privacy denylist scan.**
[#1132](https://github.com/Adam-S-Daniel/cms-platform/pull/1132) and [#1134](https://github.com/Adam-S-Daniel/cms-platform/pull/1134). The media-discovery email and the /admin New mentions page now show, under each URL, the page's listed author and the passage around the person's name, and email-only is described as the normal mode (no "preview run" wording). A namesake's page is never excerpted. `findings.json` gains an optional `sources` list per finding; older findings have none. #1134: a site's agent-checks run now receives the optional `PRIVACY_DENYLIST` secret, and a new dictated caller, `privacy-comment-alert.yml`, runs the fleet's comment scan on issues, comments and reviews. **Consumer effect:** the next `media-discovery.yml` run on either site produces the new digest; `platform-bump` seeds `privacy-comment-alert.yml` into each site, and the scan only has teeth once the site has a `PRIVACY_DENYLIST` secret. Internal, no effect on a site: [#1129](https://github.com/Adam-S-Daniel/cms-platform/pull/1129) (synced git hooks).

**v0.1.192 — The jodidaniel.com publish loop can find its own create pull request.**
[#1127](https://github.com/Adam-S-Daniel/cms-platform/pull/1127) ([#1068](https://github.com/Adam-S-Daniel/cms-platform/issues/1068)). The first live run of the v0.1.191 loop on jodidaniel.com published its media entry, but the spec could not find the create PR: it searched for the item's slug, which is in the file name and never in the diff text, and it searched only open pull requests while the PR merged 63 seconds after it opened. `cms-publish-loop-single-page.spec.js` now searches for the item's title and matches an open or merged `cms/` PR, labeling `cms/ready` only while it is open. **Consumer effect:** jodidaniel.com's host loop (dispatch only) can now complete a run; adamdaniel.ai sees no change.

**v0.1.191 — jodidaniel.com has a real publish loop of its own.**
[#1119](https://github.com/Adam-S-Daniel/cms-platform/pull/1119) ([#1068](https://github.com/Adam-S-Daniel/cms-platform/issues/1068)). `cms-publish-loop-host` now also runs `cms-publish-loop-single-page.spec.js`, which on a site with no `posts` collection creates and deletes a disposable media entry and edits and restores one field of `_data/contact.yml`, all through the editor. The throw-away media item carries weight 0 so jodidaniel.com's newest-first check accepts it. **Consumer effect:** on jodidaniel.com the host loop can publish for real when it is dispatched (that site no longer schedules it); the prod, scheduled and media-roundtrip loops detect a single-page site and skip with a notice. adamdaniel.ai sees no change.

**v0.1.190 — A media find added to the site, by hand or by live mode, goes in newest first within its category.**
[#1121](https://github.com/Adam-S-Daniel/cms-platform/pull/1121) and [#1123](https://github.com/Adam-S-Daniel/cms-platform/pull/1123). Within each media category a site lists items by `weight`, lowest first, and its check fails if a lower weight goes to an older item. Before, a new item was given weight 1 (above everything, so a May 2026 talk landed above three October 2026 talks). Now a new item goes before the first strictly older item in its category, and that item and every later one move down one weight, all in the draft's one commit; when nothing in the category is older, the item goes last. #1121 does this for "Add to site" on /admin (`placeMedia` in `theme/admin/media-search.js`) and also keeps an unpublished draft a draft (`entry-status-model.js`, `publish-button.js`). #1123 does it for live mode of the weekly search (`scripts/media_discovery/placement.py`, used by `open_entry_pr`). **Consumer effect:** #1121's /admin changes ship in the theme gem, so on the bump "Add to site" places a find by date and moves later items down one weight in the same commit, and an unpublished draft with a failed check stays a Draft with a Publish button. Only #1123's placement waits until a site turns live mode on. No caller or pin other than the version changes.

**v0.1.189 — A second open editor tab uses a renewed sign-in, a publish loop that runs no tests fails, and the publish watchdog counts commit statuses.**
The first-parent range since v0.1.188 holds 22 merges; the ones a site sees:

- Sign-in. [#1113](https://github.com/Adam-S-Daniel/cms-platform/pull/1113) (follow-ups on [#1049](https://github.com/Adam-S-Daniel/cms-platform/issues/1049)): a tab whose token died while another tab signed in again takes the stored session's token, but only when another tab wrote it (a `storage` event), it names the same account as the tab's dead token, and `GET /user` agrees; it then shows a short note, and otherwise the Sign in again notice, where it used to show nothing. After the two-second wait a dead token is tried once more with a real `GET /user` before it is ended, so one stray "Bad credentials" no longer ends a tab's sign-in. The "only fetch wrap" wording is corrected in the remaining files. [#1101](https://github.com/Adam-S-Daniel/cms-platform/pull/1101): a renewal is refused when the stored session names no account.
- Publish watchdog. [#1114](https://github.com/Adam-S-Daniel/cms-platform/pull/1114) counts commit statuses as well as check runs and keeps one alert per pull request; [#1100](https://github.com/Adam-S-Daniel/cms-platform/pull/1100) holds the follow-ups from its independent review. **Consumer effect:** [#1114](https://github.com/Adam-S-Daniel/cms-platform/pull/1114) adds `statuses: read` to the `permissions:` of `examples/site/.github/workflows/publish-watchdog.yml`, so the bump changes that caller, not only its pin; the same PR makes `platform-bump.yml` (`scripts/reconcile-caller-secrets.js`) reconcile each caller's top-level `permissions:` block with the template, which is how that line reaches a site.
- Publish loops and verification. [#1102](https://github.com/Adam-S-Daniel/cms-platform/pull/1102) fails a publish loop that executed zero tests. **Consumer effect:** on jodidaniel.com (`base_collections: []`) the four loops `cms-publish-loop-host`, `cms-publish-loop-prod`, `cms-scheduled-publish-loop` and `cms-media-roundtrip` now FAIL instead of passing with nothing run (the fix stays open in [#1068](https://github.com/Adam-S-Daniel/cms-platform/issues/1068)); those callers are `workflow_dispatch`-only there, so nothing goes red on a schedule, but a dispatch after the bump will. Also,  [#1106](https://github.com/Adam-S-Daniel/cms-platform/pull/1106) skips that enforcement when `CMS_E2E_PAT` is absent. [#1103](https://github.com/Adam-S-Daniel/cms-platform/pull/1103) makes `site-verify` refuse a post or page body holding `${{`.
- Page-frame alerts. [#1108](https://github.com/Adam-S-Daniel/cms-platform/pull/1108), [#1109](https://github.com/Adam-S-Daniel/cms-platform/pull/1109) and [#1110](https://github.com/Adam-S-Daniel/cms-platform/pull/1110): an empty report no longer closes every alert, SVG loads count in the outside-resource check, `published` is read as Jekyll reads it, the compare cap is covered, and open alert issues are paged past the first 100.
- Regression review. [#1097](https://github.com/Adam-S-Daniel/cms-platform/pull/1097) fails `approve-regression` when detect or generate did not complete, and [#1107](https://github.com/Adam-S-Daniel/cms-platform/pull/1107) keeps PR-derived output out of its run text and drops its token scopes.
- Media discovery. [#1094](https://github.com/Adam-S-Daniel/cms-platform/pull/1094) saves media search finds for the New mentions page and skips repeats. **Consumer effect:** `media-discovery.yml` now writes `findings.json` by default to a new long-lived branch `persistent/media-search` in the site repository (optional repository variable `MEDIA_DISCOVERY_RESULTS_REPO` redirects it), and mints its App token with `contents: write` even in email-only mode, which had no write token before. Fleet guidance wants a deletion-only `persistent/**` ruleset for such a branch in repo-settings' `fleet.yml`; check it covers both sites. On /admin, a find with no ready-made entry shows "Add it by hand…" instead of an Add button.
- Internal, no effect on a site: [#1090](https://github.com/Adam-S-Daniel/cms-platform/pull/1090), [#1092](https://github.com/Adam-S-Daniel/cms-platform/pull/1092), [#1093](https://github.com/Adam-S-Daniel/cms-platform/pull/1093), [#1098](https://github.com/Adam-S-Daniel/cms-platform/pull/1098), [#1099](https://github.com/Adam-S-Daniel/cms-platform/pull/1099), [#1104](https://github.com/Adam-S-Daniel/cms-platform/pull/1104), [#1105](https://github.com/Adam-S-Daniel/cms-platform/pull/1105), [#1112](https://github.com/Adam-S-Daniel/cms-platform/pull/1112) and [#1115](https://github.com/Adam-S-Daniel/cms-platform/pull/1115) (guidance sync request, the decap-cms override, dev-dependency bumps, skill and e2e housekeeping).

**v0.1.188 — A stuck publish can also send an email, as a GitHub App that can do nothing else.**
[#1088](https://github.com/Adam-S-Daniel/cms-platform/pull/1088). The publish watchdog (v0.1.182) opens a `publish-stuck` issue, and an issue reaches only someone whose GitHub account notifies them. The owner's account sends him no issue email at all (checked in his mailbox), so the alert reached him only in GitHub's web and mobile notifications. Now, with three optional values on a site (`SELF_ALERT_APP_ID` and `SELF_ALERT_REPO` variables, `SELF_ALERT_APP_PRIVATE_KEY` secret), each NEWLY OPENED issue also dispatches `send-self-alert.yml` in the repository `SELF_ALERT_REPO` names, which emails its owner from its own stored credentials. No email on a dry run, for an existing issue, on a failed create, or on a close.

The credential is a GitHub App of its own, installed only on the alert repository with `actions: write`. The owner asked for an App over a personal access token (and `e2e/consumer-pat-secrets-lint.test.js` refuses a third token in a consumer template); it is not the CMS automation App, because that one can push workflow files and installing it there would let a site's key rewrite the workflows that hold the mail credential. `scripts/publish-watchdog.js` reads the key once and deletes it from its environment, runs `scripts/mint-app-token.js` as a child only when an email is due (at most once per run, success or failure), narrows the token to that one repository and `actions: write`, uses it for two calls, and masks it. The alert repository is public, so the email text is too: it is built from the site repository's name, the pull request number and the issue number only. Every failure is soft: a value missing is a `::notice::`, a malformed repository value a `::warning::`, a refused mint or dispatch a status-only `::warning::` plus a comment on the issue. The sweep never fails over an email.

What review changed. Three passes by a fresh-context reviewer found no blocker in this change and two fixes (a failed mint was retried for every new issue, each try able to wait out a 30-second timeout inside a 30-minute job; the setup doc understated what `actions: write` grants), both made before merge. The larger finding was about the OTHER repository: `actions: write` can start or re-run every workflow there, on any branch, so a guard inside a workflow file is sidestepped by dispatching an older copy from an old branch, with any repository-level secret. `docs/CONSUMER-PROVISIONING.md` § "Stuck-publish email" now requires two fences in the alert repository before the App is installed (the mail credential as an environment secret limited to the default branch, and an owner-only guard written against a re-run) plus no stale branches; for `fastmail-actions` those are [fastmail-actions#70](https://github.com/Adam-S-Daniel/fastmail-actions/pull/70) and the settings it lists.

Consumer effect. The bump adds a `secrets:` map with `self_alert_app_private_key` to each site's `publish-watchdog.yml` caller (`scripts/reconcile-caller-secrets.js`, rehearsed against both sites' current callers). Nothing changes in behavior until a site has all three values: with none, the sweep says nothing about email; with some, it prints one `::notice::` and opens issues as before. Both sites already have `SELF_ALERT_REPO`, so each sweep prints that notice until the App exists. `e2e/publish-watchdog.test.js` locks all of it (178 tests, 20 new).

**v0.1.187 — The editor's preview pane is styled again on a site whose editor has its own host.**
[#1085](https://github.com/Adam-S-Daniel/cms-platform/pull/1085). Decap's preview pane links the site's own `/assets/css/main.css` (`theme/admin/preview-pane.js`). On `admin.<apex>` that path is answered with a redirect to the apex, and the admin Content-Security-Policy's `style-src` allowed only the admin host, so the browser blocked the stylesheet and the pane rendered unstyled. The admin policy's `style-src` now also allows `https://<apex>`. `main.css` loads nothing else from outside, so no other directive changes. It reaches a site with its next bootstrap stack deploy. Also in this release, with no effect on a site: [#1005](https://github.com/Adam-S-Daniel/cms-platform/pull/1005) corrects stale facts in two skills (`aws-bootstrap`, `browser-testing`) and trims an AGENTS.md narrative, [#1081](https://github.com/Adam-S-Daniel/cms-platform/pull/1081) groups this repo's Dependabot updates.

**v0.1.186 — A post's page frame is checked before publish, on the live site after publish and daily; a broken page opens an alert with a one-merge unpublish pull request, and cross-posting waits for the live check.**
Builds [#1070](https://github.com/Adam-S-Daniel/cms-platform/issues/1070). A post's own HTML, CSS or script could hide the header and footer, cover the menu with a fixed banner, send every menu link off-site with `<base href>`, or make the page scroll sideways, and all four published green (#1067). HTML embeds are a feature, so `e2e/page-frame.spec.js` looks at the result instead: at 390 and 1280 px it checks the header and footer render, the header's first link and the share row's first control are not covered, header links stay on the site, nothing scrolls sideways, and every listing row the server sent is on the page. It runs in `parity-preview.yml` before publish (selected like `console-clean`), and in the new `page-frame-live.yml` (thin caller seeded by this bump) on production once the deploy lands and daily for every post. A failure there opens one `page-broken` issue per page, assigned to `vars.PUBLISH_ALERT_ASSIGNEES`, with a pull request setting `published: false` opened through the CMS automation App (`scripts/page-frame-alert.js`); nothing is retracted automatically. `cross-post.yml` posts nothing until that commit's live run succeeds. Live console errors are reported, not failed; future-dated posts are skipped unless the site builds them. The new caller needs the `CMS_PROD_URL` repository variable. Design: `docs/PUBLISHING-UX.md`, "The page frame is checked before and after publish".

**v0.1.185 — The live preview page stops asking the editor's host for files it cannot use, so the public Content-Security-Policy can be enforced.**
Fixes [#1078](https://github.com/Adam-S-Daniel/cms-platform/issues/1078). With v0.1.184's public policy deployed report-only on both consumer sites, a live crawl found two violations, both on `/preview/`: the page loaded `/admin/draft-media-fallback.js`, which reads `/admin/config.yml`, and on a site whose editor has its own host (`cms.admin_origin`) the production hosts answer `/admin/*` with a redirect to that host, which the policy does not allow. Under enforce both requests would have been blocked. They also had no work to do there: Live Preview is hidden when the editor runs on its own origin (`site-hostname.js`), so nothing sends updates to the apex's `/preview/`, and that page cannot read the editor's stored token on the other origin. `theme/_layouts/preview.html` now loads the helper from a small inline loader that skips it on the production apex and its `www` host when `cms.admin_origin` names another origin. Preview hosts (`preview-pr<N>.<apex>`), local builds and sites with no separate editor host still load it, so the draft-image fallback keeps working wherever Live Preview does. An inserted script does not block the parser, so the render script's `update()` now waits on `window.CMSDraftMediaReady` until the helper has loaded or failed. Rolling the editor back onto the apex now also means removing `cms.admin_origin` (`docs/ADMIN-AUTH-SECURITY.md`). The public policy is unchanged; `e2e/draft-media-fallback.test.js` parses the layout with parse5 and runs the loader for each host shape.

**v0.1.184 — One post can no longer break or run code on the listing pages, a publish that loads from another site fails, and the public pages get a Content-Security-Policy.**
The first-parent range since v0.1.183 holds four entries on main before this release PR, all merge commits: [#1069](https://github.com/Adam-S-Daniel/cms-platform/pull/1069), [#1071](https://github.com/Adam-S-Daniel/cms-platform/pull/1071), [#1074](https://github.com/Adam-S-Daniel/cms-platform/pull/1074) and [#1077](https://github.com/Adam-S-Daniel/cms-platform/pull/1077). They came out of an independent check of the sentence "content cannot break any of it" in the content route's description ([#1055](https://github.com/Adam-S-Daniel/cms-platform/pull/1055)); issues [#1061](https://github.com/Adam-S-Daniel/cms-platform/issues/1061) and [#1067](https://github.com/Adam-S-Daniel/cms-platform/issues/1067) hold the reproductions.

Listing excerpts ([#1069](https://github.com/Adam-S-Daniel/cms-platform/pull/1069)). A listing prints many posts' excerpts into one page, and printed them raw. The editor's Excerpt field is plain text, so an excerpt that only mentioned a script or style tag left the home page with 1 post row of 7 and no footer; a body that opened with a script, a style block, an image with an `onload` or an embed put that on every listing page, where it ran. The build, the site verifier and the four parity specs stayed green. The theme's new Liquid filter `listing_excerpt` takes the POST: an excerpt set in front matter is HTML-escaped, and one cut from the body is sanitized by the Sanitize gem to paragraphs, block quotes, emphasis, inline code, links and images. Lists are not kept, because an `<li>` in an excerpt closes the listing's own item in a browser. `theme/_layouts/tag.html` uses the filter. The post's own page is contained by CSS: `.post-content` and `.page-content` clear their own floats and cap their children, the children of the editor's HTML Embed wrapper and replaced media at the column width, so a pasted fixed-width box, an inline SVG, a PDF embed or a canvas no longer scrolls the whole page sideways (up to 1,634px at 390px wide) and a floated image no longer squeezes the share row to 42px. A clearfix and not `display: flow-root`, which moved every existing post by 24px.

The theme gem gains two runtime dependencies, each pinned to one exact version: `sanitize` 7.0.2 and `nokogiri` 1.19.7. The owner asked that both consumers end up with the same Nokogiri, flowing from the platform: an exact pin in the gemspec means every consumer locks the identical pair, and a version moves only by changing it there. `theme/spec/gemspec_pins_test.rb` locks it.

No outside loads ([#1071](https://github.com/Adam-S-Daniel/cms-platform/pull/1071)). The owner's rule: a page on these sites loads nothing from another host. `site-verify.yml` runs the new `scripts/outside-resources.rb` over the built site, on both routes, and fails with the page and the address when a page loads a script, frame, plugin, video, stylesheet, font or image from another site, or carries a `<base>` (pasted into a post body, it sent every menu link on that page to another site). It reads the built pages with Nokogiri's HTML5 parser and reads an address as a browser does. `admin/` and `assets/tools/` are not read. The theme's preview page loaded `marked` from unpkg with the gem's copy as a fallback; it now loads the gem's copy only.

Public Content-Security-Policy ([#1074](https://github.com/Adam-S-Daniel/cms-platform/pull/1074)). `infrastructure/bootstrap/template.yaml` puts that same rule on the baseline response headers policy, as `Content-Security-Policy-Report-Only` until `PublicCspMode=enforce`. A site's embedded tool apps under `/assets/tools/*` get their own policy and cache behavior (`ToolAppsCsp`; unset, the public policy), with `frame-ancestors 'self'` sent first so a site's value cannot switch it off. `deploy.sh` keeps the deployed mode and the two free-text values when their variables are unset. Inline scripts are still allowed; dropping `'unsafe-inline'` from `script-src` is the next step and needs six inline scripts moved into files.

An independent review of all three found no blocker and seven things worth fixing, all fixed before merge: the outside-load check crashed on a `_config.yml` with a date (which would have failed every publish on such a site), reported same-site addresses Ruby's URI cannot parse, and missed several spellings and elements; an `<li>` in an excerpt split a post into extra rows; the HTML Embed wrapper was not contained; a post could mark its own excerpt as typed; and a `ToolAppsCsp` value could switch off the framing rule. A second independent review, of the release as a whole, found one more ([#1077](https://github.com/Adam-S-Daniel/cms-platform/pull/1077)): a page whose address ends in `.html/` is built as a directory named `x.html`, the outside-load check tried to read it as a file, and that failed the publish. The CMS page permalink field requires a trailing slash, so keeping a legacy `/resume.html` address leads straight to it. #1077 also lifts the attribute-count limit, reads a refresh whose separator is whitespace alone, prefers the plain `href` over `xlink:href`, and puts the two deeper containment rules in `:where()` so they do not outrank an author's own one-class cap inside an embed.

Consumer effect. The bump's relock adds `sanitize`, `nokogiri`, `crass` and their dependencies to each site's `Gemfile.lock` (adamdaniel.ai already locks Nokogiri 1.19.7 through its own Gemfile line, which should come out so both sites get it the same way). The theme's CSS and tag archive change, so each site's bump PR gets a real visual review; measured on adamdaniel.ai, every existing page lays out identically and the three listings differ only in whitespace. `site-verify` gains a step; both sites pass it as they stand. **adamdaniel.ai's own `index.html` and `blog/index.html` still print `post.excerpt` raw**: they switch to `{{ post | listing_excerpt }}`, and narrow their two `.liquid-escape-allowlist.txt` entries, in a site pull request after the bump; until then only that site's tag archives are fixed. The Content-Security-Policy reaches a site only when its bootstrap stack is updated (`bash infrastructure/bootstrap/deploy.sh`, report-only first; `docs/ADMIN-AUTH-SECURITY.md` has the steps), which a release does not do.

**v0.1.183 — The stuck-publish alert fires when Publish is pressed and when a deploy succeeds, not only when a check fails.**
The first-parent range since v0.1.182 holds three entries on main before this release PR: the merge commit of [#1029](https://github.com/Adam-S-Daniel/cms-platform/pull/1029) (this repo's own `skills.lock` re-pin, nothing a consumer receives), and the squash commits of [#1073](https://github.com/Adam-S-Daniel/cms-platform/pull/1073) (docs) and [#1072](https://github.com/Adam-S-Daniel/cms-platform/pull/1072).

Watchdog signal ([#1072](https://github.com/Adam-S-Daniel/cms-platform/pull/1072)). v0.1.182's signal decided which workflow had finished by comparing `github.event.workflow_run.name` with `'CMS Editorial Workflow'` and `'Deploy to Production'`. In a `workflow_run` event that field is the run's display title, and both workflows set a dynamic `run-name`, so neither comparison ever matched: the first production deploy after each site's bump ran the signal and its job was skipped (adamdaniel.ai [run 44589925006](https://github.com/Adam-S-Daniel/adamdaniel.ai/actions/runs/44589925006)). Only the failure branch, which names no workflow, worked; "Publish pressed after the checks already failed", "all green but never merged" and closing an issue after its change went live all fell back to the six-hourly sweep. Four rounds of review had not caught it, because the tests gave the fake event a name equal to the workflow's. The condition now reads the workflow FILE (`github.event.workflow.path`, or `github.event.workflow_run.path`; both were read off the live REST objects), and the tests evaluate it against events shaped like the real ones, display titles included.

Where the condition lives. It moved from the thin caller into the reusable's job-level `if`. A bump re-pins an existing caller but never rewrites its body, and `structuralShape()` does not compare `if:`, so a condition in a caller cannot be corrected by a release and no check notices it is stale. The caller now has no `if` and was renamed, `publish-watchdog-signal.yml` to `publish-watchdog-knock.yml`, which is how v0.1.182's copy leaves both sites. `docs/CI-INVARIANTS.md` states the rule for any thin caller: logic that may ever need fixing belongs in the reusable.

Docs ([#1073](https://github.com/Adam-S-Daniel/cms-platform/pull/1073)). `docs/CONTENT-PUBLISH-LATENCY.md` records the content route's measured timings on both sites (a publish merges in 43 to 113 seconds and is deployed in about two and a half minutes, against a 608 second median to merge that morning). `docs/OPERATIONS.md` gains "One release at a time, and nothing merges to a site while it validates", from v0.1.181's two failed dispatches.

Consumer effect. On each site the bump deletes `.github/workflows/publish-watchdog-signal.yml` and adds `.github/workflows/publish-watchdog-knock.yml` in the same commit; both carry the workflow name "Publish watchdog signal", and neither is a required check. Nothing served changes. After the bump, the knock run for a production deploy and for the editorial workflow on a `cms/` pull request should show its `signal` job run, not skipped, followed by a "Publish watchdog" sweep.

**v0.1.182 — Feeds and pages stop being cacheable for a day, two files can no longer share an address, and a stuck publish raises an issue.**
The first-parent range since v0.1.181 holds four entries on main before this release PR: the squash commits of [#1060](https://github.com/Adam-S-Daniel/cms-platform/pull/1060), [#1062](https://github.com/Adam-S-Daniel/cms-platform/pull/1062), [#1057](https://github.com/Adam-S-Daniel/cms-platform/pull/1057) and [#1066](https://github.com/Adam-S-Daniel/cms-platform/pull/1066).

Document cache ([#1060](https://github.com/Adam-S-Daniel/cms-platform/pull/1060)). `deploy-production.yml` uploaded the whole site with `Cache-Control: public, max-age=86400`. CloudFront is invalidated on every deploy, but the header also reaches browsers and feed readers, which could then keep a page or `feed.xml` for 24 hours: on 2026-11-19 the owner's new post was in the feed and missing from his own NetNewsWire subscription to that URL. The upload is now two passes: `*.html`, `*.xml`, `*.txt` and `*.json` get `public, max-age=0, s-maxage=86400, must-revalidate`, everything else keeps the day-long header, and `404.html` and `admin/*` keep their own no-cache uploads. The edge copy is safe because the deploy invalidates `/*` afterwards; `e2e/deploy-production-document-cache.test.js` holds the two together and evaluates both passes' filters the way `aws s3 sync` does.

Shared addresses ([#1062](https://github.com/Adam-S-Daniel/cms-platform/pull/1062), from [#1061](https://github.com/Adam-S-Daniel/cms-platform/issues/1061)). An independent check of v0.1.181's content route found that a content-only publish could take over an existing URL with every check green: a page saved with permalink `/tags/` replaced the tags index, one with `/blog/` emptied the blog, and a second post with an older post's slug took its URL. Jekyll builds each with only a warning. `site-verify.yml` now runs `scripts/destination-conflicts.rb` on every site and both routes: it loads the site as `jekyll build` does, asks Jekyll for the destination of every file Jekyll itself writes, and fails naming the address and the files. This release's own independent review found that the first version ([#1062](https://github.com/Adam-S-Daniel/cms-platform/pull/1062)) never loaded the Gemfile's `:jekyll_plugins` group, which is where a consumer gets the theme gem: it missed a page taking over a generated tag page and would have reported a false collision for a post the CMS saved with `slug: ""`. [#1066](https://github.com/Adam-S-Daniel/cms-platform/pull/1066) adds the `Jekyll::PluginManager.require_from_bundler` call a real build makes, with tests that load a plugin gem only through that group. Files a plugin copies into `_site` from a post-write hook, such as the theme's `admin/`, are outside what the check sees. `docs/CONTENT-PUBLISH-LATENCY.md` also said no browser test runs on a content pull request; the preview's four parity specs still do, and that is now stated. Two gaps #1061 found on both routes stay open there.

Publish watchdog ([#1057](https://github.com/Adam-S-Daniel/cms-platform/pull/1057)). Until now the only net under a stuck publish was `scheduled-run-health`, a day later (adamdaniel.ai PR 5001 sat unpublished from 2026-11-18 to 2026-11-19). Two new workflows: `publish-watchdog-signal.yml` runs under `workflow_run` with a read-only token when a gating workflow fails or is cancelled on a same-repository `cms/` pull request, when the editorial workflow finishes on one, and when a production deploy succeeds; it mints the CMS automation App's token, narrowed to the repository, and sends a `repository_dispatch`. `publish-watchdog.yml` runs on that dispatch, every six hours and by hand, reads every open armed `cms/` pull request through `scripts/publish-watchdog.js` and opens or closes one `publish-stuck` issue per pull request and head commit, looking again 5 and 16 minutes later while a publish is in flight. Two hops because no write-capable `GITHUB_TOKEN` may run under `workflow_run` and the App has no `issues` permission; no `pull_request` trigger because a watcher there would be a check run on the pull request, which the editor counts against the publish. Timing per condition is in `docs/CI-INVARIANTS.md` § Publish watchdog. Four rounds of independent review are recorded in the PR; what the last one rated safe to ship is [#1064](https://github.com/Adam-S-Daniel/cms-platform/issues/1064).

Consumer effect. The bump seeds two new workflow callers into each site, `publish-watchdog.yml` and `publish-watchdog-signal.yml`; neither is a required check and neither runs on `pull_request`. The signal needs the CMS automation App already used by `platform-bump` (`CMS_AUTOMATION_APP_ID` and `CMS_AUTOMATION_APP_PRIVATE_KEY`); without it a notice says so and only the scheduled sweep runs. Setting the repository variable `PUBLISH_ALERT_ASSIGNEES` assigns each alert to those logins. On each site's first production deploy after the bump, pages, feeds and the sitemap are served with the revalidating header (check: `curl -sSI https://<apex>/feed.xml | grep -i cache-control`); no served byte differs. `site-verify` gains the shared-address step on every pull request; neither site has a shared address on `main` today (adamdaniel.ai: 43 files checked, none shared; the reviewer's copy of jodidaniel.com: 55, none shared), so it turns nothing red on arrival.

**v0.1.181 — A post is gated by checks about the post, and a site with its own admin host no longer fails the Cross-post run after a good deploy.**
The first-parent range since v0.1.180 holds three entries on main: the merge commit of [#1054](https://github.com/Adam-S-Daniel/cms-platform/pull/1054), the merge commit of its release PR [#1056](https://github.com/Adam-S-Daniel/cms-platform/pull/1056), and the squash commit of [#1055](https://github.com/Adam-S-Daniel/cms-platform/pull/1055), which merged after the release PR and before the tag. Two dispatches of `release.yml` for the release PR's commit failed on consumer state moving under them (runs [44562667770](https://github.com/Adam-S-Daniel/cms-platform/actions/runs/44562667770) and [44566535234](https://github.com/Adam-S-Daniel/cms-platform/actions/runs/44566535234)), so the tag was cut from the later commit and carries #1055 too.

Content route ([#1055](https://github.com/Adam-S-Daniel/cms-platform/pull/1055)). A pull request from the CMS that changes content only no longer runs the machinery suite. `e2e/content-route.js` decides `content` or `full` from the pull request's net diff, and every doubt is `full`. On `content`, each `e2e-tests.yml` project job succeeds without running a test, `site-verify.yml` skips only the verifier's self-tests, and a CMS edit to a seam file collection skips visual review (jodidaniel.com PR 348 shows one parked on it). The site's publish gate, `_tools/` entries, symlinks, non-Markdown entries and non-media uploads always take the full route. Job names, required contexts and thin callers are unchanged. The verifier step now sets `SITE_VERIFY_SELF_TESTS_HANDLED=true`, so a verifier that also runs its self-tests from its default entrypoint can stop running them twice (adamdaniel.ai PR 5008). This reverses the 2026-10-02 shelving of a content lane, at the owner's direction; `docs/CONTENT-PUBLISH-LATENCY.md` § What shipped has the rule, the measurements before, and what a content pull request no longer gets.

Classifier hardening, found by the independent review of #1055. Both classifiers that can skip tests or a review ran from `<workspace>/.cms-platform` and loaded `yaml` by name, which resolves `<workspace>/node_modules/yaml`, the pull request's own tree, first: a committed module could answer for any diff. That hole was already in `e2e/visual-regression-salient.js` on `main` (a same-repository pull request could have skipped visual review for a layout change). Both now load the parser only from the absolute directory the job installed it into, outside the workspace (`e2e/trusted-yaml.js`). A pre-existing gap the same review found is not fixed here: [#1058](https://github.com/Adam-S-Daniel/cms-platform/issues/1058), visual review is auto-approved when its detect or generate job fails.

Deploy wait follows redirects ([#1054](https://github.com/Adam-S-Daniel/cms-platform/pull/1054)). The `await-prod-deploy` composite reads prod's `<apex>/admin/commit.json` to confirm CloudFront serves the merge. Once a site moves its editor to `cms.admin_origin`, `<apex>/admin/*` answers 302 to that host and a curl without `-L` read an empty body for the whole 600s window, so the Cross-post run failed after a successful deploy and its Mastodon and LinkedIn legs never ran (adamdaniel.ai [run 44557601632](https://github.com/Adam-S-Daniel/adamdaniel.ai/actions/runs/44557601632), 2026-11-19: the post was live, the run red). The probe now follows redirects, locked by `e2e/await-prod-deploy-follows-redirects.test.js`.

Consumer effect. Workflow behavior only: no served page differs. Any site whose editor lives on its own admin host stops failing the deploy wait in Cross-post and in the real-prod loops (`cms-publish-loop-prod`, `cms-publish-loop-host`, `cms-media-roundtrip`). On both sites a publish from the editor stops waiting on the browser matrix: on adamdaniel.ai the last 76 `cms/*` pull requests took a median 608 s from open to merge, with `site-verify` at 8 to 10 minutes and `e2e / e2e` at about 5.5; the remaining critical path is the preview probes. The same pull requests are what the real-prod loops open, so the loops exercise the content route from the first run after the bump. On jodidaniel.com an edit to a data-file section (Header, About, Contact, 404) no longer waits on a manual visual review; "Settings & Launch" still does, because it holds the switch that takes the site live. A pull request that is not content-only is unaffected.

**v0.1.180 — A post whose featured image has alt text publishes again.**
The first-parent range since v0.1.179 holds one entry on main before this release PR: the squash commit of [#1052](https://github.com/Adam-S-Daniel/cms-platform/pull/1052).

Featured image alt ([#1052](https://github.com/Adam-S-Daniel/cms-platform/pull/1052)). `e2e/public-a11y-polish.spec.js` visited every post a site serves and required `alt=""` on `img.featured-image`. The Posts editor has offered `featured_image_alt` since v0.1.168's [#920](https://github.com/Adam-S-Daniel/cms-platform/pull/920), which updated the build test but not this browser spec, and no fixture post used the field. The first real post that filled it in ([adamdaniel.ai PR 5001](https://github.com/Adam-S-Daniel/adamdaniel.ai/pull/5001), 2026-11-18) failed eight of fourteen e2e jobs on that one test ([run 44415872806](https://github.com/Adam-S-Daniel/adamdaniel.ai/actions/runs/44415872806)), the required `e2e / e2e` check went red and the publish never merged. The spec now asserts only that the attribute is present; `theme/spec/public_a11y_polish_build_test.rb` still locks what it says. `e2e/fixture-site`'s Hello world post gains a featured image with alt text, so the old assertion fails `fixture-e2e` in this repo. `docs/CONSUMER-COMPATIBILITY.md` records the rule: a spec that reads a consumer's served content asserts only what no author can break.

Consumer effect. Test harness, fixture and docs only: the theme, the admin and every workflow are unchanged, so no served page differs. On adamdaniel.ai a post may set `featured_image_alt` again; PR 5001 was published without the line as a stopgap, and it goes back after the bump. jodidaniel.com has no posts and no featured images, so nothing changes there.

**v0.1.179 — The editor signs in again in the same tab when the GitHub sign-in ends, so typed work is not lost.**
The first-parent range since v0.1.178 holds fourteen entries on main before this release PR: the squash commits of [#1050](https://github.com/Adam-S-Daniel/cms-platform/pull/1050) (the sign-in fix below), [#1047](https://github.com/Adam-S-Daniel/cms-platform/pull/1047) (visual review below), [#1045](https://github.com/Adam-S-Daniel/cms-platform/pull/1045) (skill gates below), [#1043](https://github.com/Adam-S-Daniel/cms-platform/pull/1043) (dev-hooks-sync below), three docs-only PRs ([#1042](https://github.com/Adam-S-Daniel/cms-platform/pull/1042), [#1046](https://github.com/Adam-S-Daniel/cms-platform/pull/1046), [#1048](https://github.com/Adam-S-Daniel/cms-platform/pull/1048)), four Dependabot bumps ([#1037](https://github.com/Adam-S-Daniel/cms-platform/pull/1037) parse5 8.1.1, [#1038](https://github.com/Adam-S-Daniel/cms-platform/pull/1038) `@playwright/test` 1.65.0, [#1040](https://github.com/Adam-S-Daniel/cms-platform/pull/1040) serve 14.2.7, [#1041](https://github.com/Adam-S-Daniel/cms-platform/pull/1041) ruby/setup-ruby) and three `_agent-guidance` syncs ([#1033](https://github.com/Adam-S-Daniel/cms-platform/pull/1033), [#1034](https://github.com/Adam-S-Daniel/cms-platform/pull/1034), [#1035](https://github.com/Adam-S-Daniel/cms-platform/pull/1035)).

Sign-in ending mid-edit ([#1049](https://github.com/Adam-S-Daniel/cms-platform/issues/1049), found in the #516 trial). With a dead token Save and the automatic save both failed, and the reload needed to sign in again lost the draft, because `confirm-wrap-local-backup.js` suppresses Decap's backup-restore offer on purpose (decaporg/decap-cms#6989). New `theme/admin/sign-in-renewal.js` shows a "Sign in again" notice in flow at the top of the production admin shell, runs the OAuth-proxy popup handshake (origin and source checked first), accepts the new token only for the same account, stores it, and has `publish-via-auto-merge.js`'s fetch wrap (still the only one) swap the old token on later `api.github.com` requests. A token GitHub has called *Bad credentials* is answered locally from then on instead of being re-sent. After a reload that followed an ended sign-in, the message no longer says the work was saved automatically. `e2e/sign-in-renewal.test.js` (13 tests); one manual run with the real Decap 3.17.3 bundle in Chromium against a stand-in for GitHub, none yet against GitHub itself. Detail: `docs/ADMIN-AUTH-SECURITY.md`, "Signing in again without a reload".

Code widget. `code-block-language.js` swaps the control on the registered widget in place, so Decap no longer logs `Multiple widgets registered with name "code"` on every admin load.

Visual review (#1047). A CMS edit to an existing tool entry skips the visual-regression review, like other content-only edits.

dev-hooks-sync (#1043, closing #871). The reusable fails naming both App knobs when the CMS automation App is not configured, instead of falling back to `GITHUB_TOKEN` and failing later at `gh pr create`.

Skill gates (#1045). `check_skill_gates.py` findings fail python-unit-tests, and a wording fix can take a light `Eval: wording-only: …` entry. Platform-only.

Consumer effect. The production `/admin` gains the sign-in notice script; it does nothing until a GitHub API call returns 401 *Bad credentials*. A consumer without `CMS_AUTOMATION_APP_ID` and its private key now sees `dev-hooks-sync` fail instead of warn.

**v0.1.178 — The Playwright browser caches are keyed on the runner image, and a stacked PR now reports `scan / scan`.**
The first-parent range since v0.1.177 holds five entries on main before this release PR: the merge commits of [#1031](https://github.com/Adam-S-Daniel/cms-platform/pull/1031) (the browser cache key fix below) and [#1027](https://github.com/Adam-S-Daniel/cms-platform/pull/1027) (the scan fix below), the squash commit of [#1026](https://github.com/Adam-S-Daniel/cms-platform/pull/1026) (addressable 2.9.1 in the single-page e2e fixture) and two `_agent-guidance` AGENTS.md syncs ([#1028](https://github.com/Adam-S-Daniel/cms-platform/pull/1028), [#1030](https://github.com/Adam-S-Daniel/cms-platform/pull/1030)).

Browser caches. `ubuntu-latest` moved to Ubuntu 26.04 on 2026-11-15. Playwright downloads a separate browser build per OS release but installs it under a revision-only directory, so caches keyed on `runner.os` restored the 24.04 WebKit build on 26.04 runners, and every `webkit-iphone16` fixture-e2e test failed at launch. Each `ms-playwright` cache key now includes the image's `ImageOS`, and a workflow lint fails any browser cache key that does not.

Stacked PRs. `self-secrets-scan.yml` no longer filters `pull_request` to `main`, so a PR stacked on another PR reports the required `scan / scan` instead of waiting for a new commit after the retarget. A stacked PR scans from its fork point on the default branch.

Consumer effect. None to act on beyond the pin: the e2e harness and reusables are checked out at the pinned release.

**v0.1.177 — The prod media round trip finds the media library under its new "Images & files" name.**
The first-parent range since v0.1.176 holds two entries on main before this release PR: the merge commits of [#1024](https://github.com/Adam-S-Daniel/cms-platform/pull/1024) (the fix below) and [#1023](https://github.com/Adam-S-Daniel/cms-platform/pull/1023) (the `_agent-guidance` AGENTS.md sync).

Media library helper. v0.1.176 relabeled Decap's top-nav "Media" tab "Images & files" on the production admin shell (#1003), but the shared e2e helper `mediaLibraryButton` in `e2e/cms-editor-ui.js` still matched exactly "Media". adamdaniel.ai's `cms-media-roundtrip` then could not open the library to delete its upload ([run 43517006509](https://github.com/Adam-S-Daniel/adamdaniel.ai/actions/runs/43517006509)) and left a cleanup PR behind. The helper now matches `/^(?:Images & files|Media)$/`: the first name on a production shell, Decap's own on `index-local.html` and `index-test.html`, which do not load the relabel. A pure-fs test in `e2e/cms-editor-ui.test.js` locks both names in and keeps "Media search" and "New mentions" out.

Consumer effect. None to act on. The e2e harness is checked out at the pinned release, so a consumer's prod media round trip picks up the fix with this pin.

**v0.1.176 — Media discovery reads PDFs and JavaScript-built pages, writes its digest for a non-technical reader, and the admin gains a New mentions page.**
The first-parent range since v0.1.175 holds nineteen entries on main before this release PR. Six are the media stack: the merge commits of [#1001](https://github.com/Adam-S-Daniel/cms-platform/pull/1001), [#996](https://github.com/Adam-S-Daniel/cms-platform/pull/996), [#997](https://github.com/Adam-S-Daniel/cms-platform/pull/997), [#1000](https://github.com/Adam-S-Daniel/cms-platform/pull/1000), [#1002](https://github.com/Adam-S-Daniel/cms-platform/pull/1002) and [#1003](https://github.com/Adam-S-Daniel/cms-platform/pull/1003). The rest are [#1007](https://github.com/Adam-S-Daniel/cms-platform/pull/1007) (a 7-day Dependabot cooldown in the site template), two skill retirements ([#1016](https://github.com/Adam-S-Daniel/cms-platform/pull/1016) `consumer-repo-provisioning`, whose pointers now name `docs/CONSUMER-PROVISIONING.md`, and [#1017](https://github.com/Adam-S-Daniel/cms-platform/pull/1017) `github-actions-sha-pinning`), a `skills.lock` re-pin ([#1011](https://github.com/Adam-S-Daniel/cms-platform/pull/1011)), seven `_agent-guidance` AGENTS.md syncs, and two Dependabot squash commits ([#1013](https://github.com/Adam-S-Daniel/cms-platform/pull/1013), hono; [#1014](https://github.com/Adam-S-Daniel/cms-platform/pull/1014), addressable in `e2e/fixture-site`).

Media discovery. The digest's SMTP login moves to port 587 with STARTTLS, and a refused login logs each AUTH mechanism's reply code and text without the user, password or any address (#996). The digest email is rewritten in plain English, with each URL on its own line and a subject starting "<site> new mentions:" (#997, renamed in #1002). Sources can be PDFs (`pypdf` 6.21.4), and a page no longer has to repeat the model's title word for word (#1000). A source that fails in a way a browser could fix (HTTP 403/406/429/503, no name on a JavaScript-built page, or a page that does not match the claim) is fetched again in headless Chromium (`playwright` 1.64.1, `browser.py`) and verified again (#1002). The workflow installs Chromium through the bounded `install-playwright-browsers` composite, so its sparse checkout now includes that action and `e2e/package*.json`, Node is set up in both modes, and the composite runs with `attempts: 2`, `timeout-seconds: 180` and `final-timeout-seconds: 420` to fit the 30-minute job.

Admin. A New mentions page (`/admin/media-search.html`, with a header link) lets an editor act on media discovery's finds: Add to site opens the same editorial-workflow PR the run would, and Not for the site records the decision (#1001). The run does not write the page's `findings.json` yet. Decap's Media tab is relabeled Images & files, and `e2e/admin-plain-names.test.js` fails on a visible label that says "media" on its own (#1003). Both render paths inject `window.CMS_*` into the new page.

Consumer effect. None to act on. The admin pages ship in the gem, and the media discovery caller changes only its pin. A site with media discovery configured (jodidaniel.com) now runs `npm ci` and the bounded Chromium install on each run. The Dependabot cooldown reaches a consumer only through its own `.github/dependabot.yml`, which companion PRs changed.

**v0.1.175 — The scheduled-run health audit also reports open pull requests whose checks stay red.**
The first-parent range since v0.1.174 holds five entries on main before this release PR: the merge commit of [#995](https://github.com/Adam-S-Daniel/cms-platform/pull/995) (the change below), the merge commits of [#1004](https://github.com/Adam-S-Daniel/cms-platform/pull/1004) (the `_agent-guidance` AGENTS.md sync) and [#994](https://github.com/Adam-S-Daniel/cms-platform/pull/994) (a `skills.lock` re-pin), and two Dependabot squash commits ([#998](https://github.com/Adam-S-Daniel/cms-platform/pull/998), parse5 8.1.0 in `e2e/`; [#999](https://github.com/Adam-S-Daniel/cms-platform/pull/999), `ruby/setup-ruby`).

Red-PR lane. `scripts/audit-scheduled-runs.js` now lists `event=pull_request` runs from the audit window plus `--pr-red-hours` (24 by default, so 72h by default), takes each PR's newest head, and reports the PR when the newest run of some workflow on that head ended in `failure`, `startup_failure` or `timed_out` at least `--pr-red-hours` ago. Closed, draft and `on-hold` PRs are skipped (one `GET issues/{n}` per candidate, which the callers' existing `issues: write` grant covers), fork PRs are never reported, and only the PR number, the workflow file name and API-built URLs reach the issue. The lane shares the run-id dedupe, runner-starvation suppression and close gate with the other lanes; a probe failure reds the audit without losing the other lanes' findings. `--no-pr-scan` turns it off. It replaces the coverage of a retired daily Claude sweep at no token cost. Tests: 15 new cases in `e2e/scheduled-run-health.test.js`.

Consumer effect. None to act on. The audit is the reusable fleet callers run (through `_agent-guidance`'s `.github/health-audit-platform-ref`), and a consumer's own `scheduled-run-health.yml` caller gains the lane with this pin; its tracking issue may now carry a "Pull requests with a check red for 24h or more" section.

**v0.1.174 — JavaScript that writes HTML takes escaped values only, and a lint enforces it.**
The first-parent range since v0.1.173 holds one entry on main before this release PR: the merge commit of [#983](https://github.com/Adam-S-Daniel/cms-platform/pull/983), the `_agent-guidance` sync that delivers the fleet's `.githooks/agent-checks` runner. This release PR carries [#982](https://github.com/Adam-S-Daniel/cms-platform/issues/982) itself.

HTML sink lint. `e2e/eslint.html-sinks.config.mjs` runs `eslint-plugin-no-unsanitized` (4.1.5, with eslint 10.14.0 and `eslint-plugin-html` 8.2.1 in `e2e/package.json`) over `theme/**/*.js`, the inline scripts of `theme/**/*.html` and `scaffold/**/*.js`. An `innerHTML`/`outerHTML` assignment or an `insertAdjacentHTML`/`document.write` call whose value is not a literal or a call to `escapeHTML`, `escapeHtml` or `esc` fails. `scripts/lint-staged.sh` runs it on staged files once `e2e/` is installed, and `e2e/html-sink-lint.test.js` runs it in the required node-unit-lints lane. That spec also fails a disable with no reason and runs every declared escaper to check that it encodes `& < > " '`. See `docs/CI-INVARIANTS.md`.

Escaping fixes in the admin. The reviews dashboards' `escapeHtml` (`/admin/reviews/` and `/admin/reviews/health.html`) was a `textContent`/`innerHTML` round trip, which encodes no quotes, but its output landed in double-quoted attributes. It is now a five-character encoder. The reviews dashboard also escapes the `regression.json` values it reads from a preview deploy, and skips a pending deployment whose environment id is not a positive integer. `index-local.html`'s commit pill encodes the branch, sha and date, and `index-test.html`'s escaper encodes `'`.

Consumer effect. None to act on. The admin pages above ship in the gem. A consumer's copy of `lint-staged.sh` has no `e2e/`, so it skips the new step, and the consumer e2e install grows by the three lint packages.

**v0.1.173 — Media discovery and every Liquid template encode untrusted text for the context it prints in, and a lint enforces it for templates.**
The first-parent range since v0.1.172 holds three entries on main before this release PR: two squash commits ([#978](https://github.com/Adam-S-Daniel/cms-platform/pull/978), [#980](https://github.com/Adam-S-Daniel/cms-platform/pull/980)) and one merge commit ([#975](https://github.com/Adam-S-Daniel/cms-platform/pull/975), a `skills.lock` re-pin).

Media discovery encoding. [#978](https://github.com/Adam-S-Daniel/cms-platform/pull/978) stops `scripts/media_discovery/` from trusting text it took from the web. Front matter is now written with PyYAML (`yaml.safe_dump`) holding the source's raw text, instead of hand-built double quoting. PR bodies backslash-escape every ASCII punctuation character per CommonMark 0.31.2 §2.4, after inserting GitHub word joiners. HTML escaping is the consuming site's job where it prints the fields (Liquid `| escape`), which `docs/MEDIA-DISCOVERY.md` now states. Every string value is now written double-quoted, so Jekyll's YAML 1.1 loader and Decap's YAML 1.2 loader read text such as `1,000` or `1e5` as text rather than a number (found in this release's independent review).

Digest From address. The digest's From address can now be set with the optional `MEDIA_DISCOVERY_MAIL_FROM` secret (`mail_from` on the reusable), so it can differ from the SMTP login, as with a Fastmail alias. Unset or invalid, it stays the SMTP login, and an invalid value is never printed.

Purpose-named API key secret. The thin caller now reads the Claude API key from the site secret `MEDIA_DISCOVERY_ANTHROPIC_API_KEY` instead of `ANTHROPIC_API_KEY`, so the secret's name says what it is for. The reusable's `anthropic_api_key` input is unchanged. `platform-bump` carries the caller's `secrets:` map but not its setup comment, so a consumer's comment needs a hand edit; jodidaniel.com's is [jodidaniel.com#482](https://github.com/jodidaniel/jodidaniel.com/pull/482). jodidaniel.com had not yet set the old secret.

Liquid output escaping. [#980](https://github.com/Adam-S-Daniel/cms-platform/pull/980) adds `scripts/liquid-escape-lint.rb`, which parses templates with the `liquid` gem and fails any `{{ }}` that does not end in an encoder for where it prints (`escape` and its relatives in HTML and XML; only numbers, or JSON ending in `| jsonify | replace: "<", "\u003c"`, inside `<script>`; only numbers inside `<style>` or CDATA). A literal, `{{ content }}`, a same-file text `capture`, or an entry in the repo's `.liquid-escape-allowlist.txt` passes. A capture that builds JSON is checked where it prints, and every value inside it must end in `jsonify`. The theme, the e2e fixture sites and the scaffolder are fixed; `analytics/cloudwatch-rum.html` now passes its values as escaped `data-` attributes. The lint runs pre-commit (`scripts/liquid-escape-lint.sh`, delivered by `dev-hooks-sync.yml`) and in `site-verify.yml`, which fetches the platform's copy at `job.workflow_sha`.

Consumer effect of the lint. `site-verify` now fails a consumer whose templates do not pass. Both consumers were fixed before this release: [adamdaniel.ai#4697](https://github.com/Adam-S-Daniel/adamdaniel.ai/pull/4697) and [jodidaniel.com#481](https://github.com/jodidaniel/jodidaniel.com/pull/481).

Consumer effect. A site that turns on live mode must escape `_events` and `_media` fields in its layouts. jodidaniel.com does ([jodidaniel.com#478](https://github.com/jodidaniel/jodidaniel.com/pull/478)); adamdaniel.ai has no discovery config, so nothing changes there. The thin caller now passes the new optional secret `mail_from` (`platform-bump` carries the caller change); a site that does not set `MEDIA_DISCOVERY_MAIL_FROM` behaves as before. No live consumer verification is claimed in this entry.

**v0.1.172 — Sites get a weekly media-discovery job that proposes new talks and press for human review.**
The first-parent range since v0.1.171 holds four entries on main before this release PR: two squash commits ([#971](https://github.com/Adam-S-Daniel/cms-platform/pull/971), [#972](https://github.com/Adam-S-Daniel/cms-platform/pull/972)) and two merge commits ([#963](https://github.com/Adam-S-Daniel/cms-platform/pull/963), [#970](https://github.com/Adam-S-Daniel/cms-platform/pull/970)).

Media discovery. [#971](https://github.com/Adam-S-Daniel/cms-platform/pull/971) adds `.github/workflows/media-discovery.yml` (a reusable) and a dictated thin caller, `examples/site/.github/workflows/media-discovery.yml`, which runs Mondays at 13:00 UTC. The job asks Claude to search the web for the site person's new talks, podcasts, press quotes, articles and briefs. Code in `scripts/media_discovery/` then re-checks each find against two independent websites, drops duplicates of existing items and earlier discovery PRs, and opens one /admin "In review" entry per confirmed find, which only an editor's Publish can merge. It also emails a digest. A site without `.github/media-discovery.yml` gets a green no-op, and the job runs email-only until the site variable `MEDIA_DISCOVERY_MODE` is `live`. Rules, config schema, knobs, cost and security model are in `docs/MEDIA-DISCOVERY.md`. The same PR adds the package's tests to self-ci's python-unit-tests lane and makes self-fixture-e2e skip changes that touch only that package. This release PR also fixes a crash found in its independent review: a source that redirects to an address with no host now counts as an unusable source instead of ending the run, and an unexpected error on one find marks only that find unconfirmed.

Visual regression. [#972](https://github.com/Adam-S-Daniel/cms-platform/pull/972) makes the wait before a screenshot cover embedded frames. `e2e/wait-for-render.js` raises its network-idle bound from 8 to 20 seconds and checks DOM quiescence in every frame instead of only the main one, and `e2e/playwright.regression.config.js` sets a 90-second per-test timeout. This stops a page with an embedded tool that is still loading its data from raising a false review request.

Responsive spec and evidence. [#963](https://github.com/Adam-S-Daniel/cms-platform/pull/963) (closes [#541](https://github.com/Adam-S-Daniel/cms-platform/issues/541)) makes `e2e/responsive-overflow.spec.js` check the 16:9 iframe ratio on site-owned layouts too, where it used to skip them, and adds the rule to the single-page fixture's layout. It also records, in `docs/evidence/2026-11-03-merge-base-full-vs-shallow.md`, a comparison of recent consumer PRs showing no difference between full-history and shallow-checkout results, and updates `docs/CONTENT-PUBLISH-LATENCY.md` to match.

Agent tooling. [#970](https://github.com/Adam-S-Daniel/cms-platform/pull/970) syncs `.githooks/agent-checks` from `_agent-guidance`.

Consumer effect. Adopting v0.1.172 seeds the new `media-discovery.yml` caller into a site through platform-bump, which the pin-consistency check requires because it is part of the dictated workflow set. The caller does nothing on a site without `.github/media-discovery.yml`, and with the file present it sends email only until the site sets `MEDIA_DISCOVERY_MODE=live`. A site-owned layout now has to carry the 16:9 iframe sizing rule, or its responsive-overflow check fails. No live consumer verification is claimed in this entry.

**v0.1.171 — The scheduled-run health audit lists every run on a busy repo instead of reading the API's 1,000-result cap as truncation.**
The first-parent range since v0.1.170 holds seventeen entries on main before this release PR: six squash commits ([#945](https://github.com/Adam-S-Daniel/cms-platform/pull/945), [#948](https://github.com/Adam-S-Daniel/cms-platform/pull/948), [#955](https://github.com/Adam-S-Daniel/cms-platform/pull/955), [#960](https://github.com/Adam-S-Daniel/cms-platform/pull/960), [#961](https://github.com/Adam-S-Daniel/cms-platform/pull/961), [#962](https://github.com/Adam-S-Daniel/cms-platform/pull/962)) and eleven merge commits ([#944](https://github.com/Adam-S-Daniel/cms-platform/pull/944), [#947](https://github.com/Adam-S-Daniel/cms-platform/pull/947), [#950](https://github.com/Adam-S-Daniel/cms-platform/pull/950), [#951](https://github.com/Adam-S-Daniel/cms-platform/pull/951), [#956](https://github.com/Adam-S-Daniel/cms-platform/pull/956), [#957](https://github.com/Adam-S-Daniel/cms-platform/pull/957), [#958](https://github.com/Adam-S-Daniel/cms-platform/pull/958), [#964](https://github.com/Adam-S-Daniel/cms-platform/pull/964), [#965](https://github.com/Adam-S-Daniel/cms-platform/pull/965), [#959](https://github.com/Adam-S-Daniel/cms-platform/pull/959), [#967](https://github.com/Adam-S-Daniel/cms-platform/pull/967)).

Health audit. [#967](https://github.com/Adam-S-Daniel/cms-platform/pull/967) (closes [#966](https://github.com/Adam-S-Daniel/cms-platform/issues/966)) fixes `scripts/audit-scheduled-runs.js` on a repo with more than 1,000 matching runs in the window. The runs-list API returns at most 1,000 results for a filtered query, so skills-evals' default-branch `workflow_run` listing (about 2,500 runs in 48 hours) read as truncated and the audit went red every day. A truncated listing now splits its `created` window in halves (`created=A..B`, both ends inclusive) and lists each half, recursing until each piece fits or is one second wide. Runs are deduplicated by id, and a piece that still cannot fit keeps the listing truncated, so it never reads as healthy.

Consumer rulesets. [#948](https://github.com/Adam-S-Daniel/cms-platform/pull/948) makes `agent-checks / agent-checks` a required check on both consumers' `main` ruleset.

Repo-settings audit. [#955](https://github.com/Adam-S-Daniel/cms-platform/pull/955) defers drift alerts while a `repo-settings-apply.yml` run is queued or in progress, and links the clean run when it closes a drift issue.

CI and docs. [#945](https://github.com/Adam-S-Daniel/cms-platform/pull/945) adds the skill graduation and touch gates, warn-only. [#959](https://github.com/Adam-S-Daniel/cms-platform/pull/959) adds two CI facts to `docs/CI-INVARIANTS.md`.

Dependencies and agent tooling. [#960](https://github.com/Adam-S-Daniel/cms-platform/pull/960), [#961](https://github.com/Adam-S-Daniel/cms-platform/pull/961) and [#962](https://github.com/Adam-S-Daniel/cms-platform/pull/962) are Dependabot bumps. [#944](https://github.com/Adam-S-Daniel/cms-platform/pull/944), [#947](https://github.com/Adam-S-Daniel/cms-platform/pull/947), [#951](https://github.com/Adam-S-Daniel/cms-platform/pull/951), [#956](https://github.com/Adam-S-Daniel/cms-platform/pull/956), [#958](https://github.com/Adam-S-Daniel/cms-platform/pull/958), [#964](https://github.com/Adam-S-Daniel/cms-platform/pull/964) and [#965](https://github.com/Adam-S-Daniel/cms-platform/pull/965) sync agent hooks and checks from `_agent-guidance`, and [#950](https://github.com/Adam-S-Daniel/cms-platform/pull/950) and [#957](https://github.com/Adam-S-Daniel/cms-platform/pull/957) re-pin `skills.lock`.

Consumer effect. A consumer's `scheduled-run-health` caller runs the reusable at the release it pins, so adopting v0.1.171 brings the window split to that site; `_agent-guidance`'s lockfile-safe copy picks it up when its `.github/health-audit-platform-ref` moves to v0.1.171. No live consumer verification is claimed in this entry.

**v0.1.170 — Consumer sites get a platform-dictated agent-checks caller, and agent-checks re-runs on PR description edits.**
The first-parent range since v0.1.169 holds seven entries on main before this release PR: two squash commits ([#940](https://github.com/Adam-S-Daniel/cms-platform/pull/940), [#941](https://github.com/Adam-S-Daniel/cms-platform/pull/941)) and five merge commits ([#934](https://github.com/Adam-S-Daniel/cms-platform/pull/934), [#936](https://github.com/Adam-S-Daniel/cms-platform/pull/936), [#937](https://github.com/Adam-S-Daniel/cms-platform/pull/937), [#939](https://github.com/Adam-S-Daniel/cms-platform/pull/939), [#938](https://github.com/Adam-S-Daniel/cms-platform/pull/938)).

Consumer agent-checks. [#941](https://github.com/Adam-S-Daniel/cms-platform/pull/941) adds the reusable `site-agent-checks.yml` and the dictated thin caller `examples/site/.github/workflows/agent-checks.yml`, which publishes the `agent-checks / agent-checks` context. The consumers' own `agent-checks.yml` was removed earlier because platform-pin-consistency rejects a workflow the platform does not dictate, so the caller now comes from the platform and `platform-bump` seeds it. The work job runs the consumer's `.githooks/agent-checks ci` over the pull request's range; on a Decap pull request (head branch under `cms/`) or a bot's pull request a failure becomes a warning and the job succeeds, so Decap publishing and bot bumps are never blocked. The `agent-checks` gate job runs under `if: always()` with no concurrency group or timeout, and the caller fires on `edited` (registered in the #222 `EDITED_REQUIRED` map) so a fixed description re-runs it. The context is not required by either consumer's ruleset in this release.

Agent-checks on edits. [#940](https://github.com/Adam-S-Daniel/cms-platform/pull/940) adds `edited` to this repo's own `agent-checks.yml` so the TLDR rule re-runs after a description fix, registers it in `EDITED_REQUIRED`, and trims two pointer-only AGENTS.md sections to stay inside the size budget.

Agent tooling. [#938](https://github.com/Adam-S-Daniel/cms-platform/pull/938) syncs AGENTS.md, the `.githooks/agent-checks` runner and the session hooks from `_agent-guidance`, [#936](https://github.com/Adam-S-Daniel/cms-platform/pull/936) syncs `.claude/hooks/fleet-memory.sh`, and [#934](https://github.com/Adam-S-Daniel/cms-platform/pull/934), [#937](https://github.com/Adam-S-Daniel/cms-platform/pull/937) and [#939](https://github.com/Adam-S-Daniel/cms-platform/pull/939) re-pin `skills.lock`.

Consumer effect. Adopting v0.1.170 adds `.github/workflows/agent-checks.yml` to each consumer through the bump's seeding. No live consumer verification is claimed in this entry.

**v0.1.169 — The scheduled-run health audit reports failing dispatch and workflow_run runs, and queues its issues for the fleet worker.**
The first-parent range since v0.1.168 holds five entries on main before this release PR: two squash commits ([#931](https://github.com/Adam-S-Daniel/cms-platform/pull/931), [#932](https://github.com/Adam-S-Daniel/cms-platform/pull/932)) and three merge commits ([#927](https://github.com/Adam-S-Daniel/cms-platform/pull/927), [#929](https://github.com/Adam-S-Daniel/cms-platform/pull/929), [#930](https://github.com/Adam-S-Daniel/cms-platform/pull/930)).

Health audit. [#932](https://github.com/Adam-S-Daniel/cms-platform/pull/932) makes `scripts/audit-scheduled-runs.js` the fleet's one detector of failing workflow runs. A new lane reports failing `workflow_dispatch`, `workflow_run`, `repository_dispatch` and `dynamic` runs on the default branch, with the same run-id dedupe, runner-starvation suppression and close gate as the push lane (reusable input `other_scan`, default on). `--work-label` (reusable input `work_label`, default `agent-ready`) labels a new tracking issue, and an open one when new findings land on it unless it already carries `agent-ready`, `agent-working`, `agent-blocked` or `on-hold`, so the hourly fleet worker in `_agent-guidance` picks it up. The issue body and each comment carry a "To check" list, one item per workflow that needs attention (failing, unable to fire, or stale). Before opening a new issue, the audit drops runs that a tracking issue closed inside the window already reported, so a fix PR that closes the issue does not get the same runs filed again.

Docs. [#931](https://github.com/Adam-S-Daniel/cms-platform/pull/931) points AGENTS.md at ADR 0024 (no `actions.lock` here or in either consumer) and at the lockfile-safe copy of the health reusable in `_agent-guidance`.

Agent tooling. [#929](https://github.com/Adam-S-Daniel/cms-platform/pull/929) and [#930](https://github.com/Adam-S-Daniel/cms-platform/pull/930) deliver the guidance-load-record Stop hook from `_agent-guidance`, and [#927](https://github.com/Adam-S-Daniel/cms-platform/pull/927) re-pins `skills.lock`.

Consumer effect. A consumer's `scheduled-run-health` caller runs the reusable at the release it pins, so adopting v0.1.169 turns on the new lane and the `agent-ready` label for that site. No live consumer verification is claimed in this entry.

**v0.1.168 — The platform owns the jekyll-seo-tag and jekyll-feed versions, and a bump re-resolves the consumer's Gemfile.lock; opt-in featured image alt text.**
The first-parent range since v0.1.167 holds eleven entries on main before this release PR: five squash commits ([#918](https://github.com/Adam-S-Daniel/cms-platform/pull/918), [#920](https://github.com/Adam-S-Daniel/cms-platform/pull/920), [#921](https://github.com/Adam-S-Daniel/cms-platform/pull/921), [#923](https://github.com/Adam-S-Daniel/cms-platform/pull/923), [#924](https://github.com/Adam-S-Daniel/cms-platform/pull/924)) and six merge commits ([#917](https://github.com/Adam-S-Daniel/cms-platform/pull/917), [#907](https://github.com/Adam-S-Daniel/cms-platform/pull/907), [#919](https://github.com/Adam-S-Daniel/cms-platform/pull/919), [#922](https://github.com/Adam-S-Daniel/cms-platform/pull/922), [#925](https://github.com/Adam-S-Daniel/cms-platform/pull/925), [#928](https://github.com/Adam-S-Daniel/cms-platform/pull/928)).

Plugin versions. [#924](https://github.com/Adam-S-Daniel/cms-platform/pull/924) gives the theme gemspec floors of jekyll-seo-tag `>= 2.9.1` and jekyll-feed `>= 0.18.0`. On v0.1.167 the consumers resolved different versions: adamdaniel.ai lists both gems itself, so Dependabot had moved it to 2.9.1 and 0.18.0, while jodidaniel.com gets them only through the theme and sat on 2.9.0 and 0.17.0 (2.9.0 writes meta values unescaped; 0.17.0 lets a `]]>` in a post end the feed's CDATA early). `scripts/rewrite-platform-pins.js` now runs `bundle lock --update cms-platform-theme --conservative` after moving a consumer's Gemfile.lock pins, in a throwaway `GEM_HOME` with the lock's own `BUNDLED WITH` Bundler; a failed relock restores every file and fails the bump. `platform-bump.yml` fetches that script at the release it moves to, so this release's bump is the first to relock. `seo_image` drops its 2.9.1 gate, self-CI installs jekyll-seo-tag 2.9.1, and both fixture lockfiles move to 2.9.1 and 0.18.0.

Posts. [#920](https://github.com/Adam-S-Daniel/cms-platform/pull/920) adds an optional `featured_image_alt` field: the hero `<img>` renders it escaped, and with an alt set `seo_image` passes `{ path, alt }` so jekyll-seo-tag emits `og:image:alt` and `twitter:image:alt`. A post without it builds byte-identical. Decap's base configs, the `/preview/` page and the preview pane carry the field. [#919](https://github.com/Adam-S-Daniel/cms-platform/pull/919) changes the branch-binding banner to "update this preview initially".

Release machinery. [#918](https://github.com/Adam-S-Daniel/cms-platform/pull/918) makes a consumer's stable bump close every open `candidate/vX.Y.Z` draft at or below the release it adopts and delete its branch; a newer draft is left alone. A consumer runs the `platform-bump.yml` of the release it is leaving, so this applies from the bump after the one to v0.1.168.

Agent tooling. [#923](https://github.com/Adam-S-Daniel/cms-platform/pull/923) delivers the agent-checks git hooks with a dated-phrasing check, [#921](https://github.com/Adam-S-Daniel/cms-platform/pull/921) rewords five skills to state current behavior, [#907](https://github.com/Adam-S-Daniel/cms-platform/pull/907) re-pins `skills.lock`, and [#917](https://github.com/Adam-S-Daniel/cms-platform/pull/917), [#922](https://github.com/Adam-S-Daniel/cms-platform/pull/922), [#925](https://github.com/Adam-S-Daniel/cms-platform/pull/925) and [#928](https://github.com/Adam-S-Daniel/cms-platform/pull/928) are AGENTS.md, hook and settings syncs from `_agent-guidance`.

Consumer effect. Adopting v0.1.168 moves jodidaniel.com to jekyll-seo-tag 2.9.1 and jekyll-feed 0.18.0 through the bump's relock; adamdaniel.ai's lock gains only the new dependency floors. adamdaniel.ai's post form shows the optional alt text field; jodidaniel.com hides the base posts collection (`base_collections: []`), so its admin is unchanged. A local run of the relock on copies of both consumers' v0.1.167 trees moved exactly those lines; no live consumer verification is claimed in this entry.

**v0.1.167 — Preview banner names the deploy, each edit's fate on merge, the PR title and the cross-posts; and the 37 open CodeQL alerts fixed.**
The first-parent range since v0.1.166 holds four entries on main before this release PR: three squash commits ([#912](https://github.com/Adam-S-Daniel/cms-platform/pull/912), [#913](https://github.com/Adam-S-Daniel/cms-platform/pull/913), [#914](https://github.com/Adam-S-Daniel/cms-platform/pull/914)) and one merge commit ([#915](https://github.com/Adam-S-Daniel/cms-platform/pull/915)).

Preview banner. [#912](https://github.com/Adam-S-Daniel/cms-platform/pull/912) opens the preview banner with the host and how long ago it deployed (both deploy workflows and `scripts/write-commit-json.sh` now record `deployed_at` in `commit.json`; the clause is left out rather than fall back to the commit time). It says what each edit does when the pull request merges: published entries, Media library uploads and deleted published entries ship, and drafts stay drafts. It names the pull request by title, and names the cross-posts a merge sends, from a new `window.CMS_CROSS_POST` that both render paths inject from `cross_post.profiles`. The footer keeps only the linked short sha.

Code scanning. [#913](https://github.com/Adam-S-Daniel/cms-platform/pull/913) fixes all 37 open CodeQL default-setup alerts in code, with no dismissals. In shipped code: the image shortcode escapes `\` in a title as well as `"`, the preview pane ends an HTML comment at `--!>` too, `admin/index-test.html` escapes field labels before `innerHTML`, `scripts/audit-editorial-labels.js` regex-escapes `--label-prefix`, `feed_stylesheet.rb` trims trailing slashes without a polynomial regex, `e2e/detect-changed-pages.js` runs `find` without a shell, and `e2e/admin-bundle-parity.js`'s identity-block regex no longer backtracks exponentially. #913's first form of that regex stopped stripping blocks whose values are JSON (`CMS_SITE_GATE`, `CMS_CROSS_POST`), so parity on both consumers would have compared a leftover block against source; this release PR fixes it and adds a regression test with object and array values. The rest are test hardening (full regex escaping, repeat-until-stable stripping, host comparisons instead of substring checks).

Dependabot and licensing. [#914](https://github.com/Adam-S-Daniel/cms-platform/pull/914) lets the Dependabot auto-merge allowlist accept a pip security bump that changes only a `requirements*.txt` file (jodidaniel.com's [#430](https://github.com/jodidaniel/jodidaniel.com/pull/430) was refused); `pyproject.toml`, `setup.py` and `Pipfile` stay refused. [#915](https://github.com/Adam-S-Daniel/cms-platform/pull/915) licenses the repo under Apache-2.0.

Consumer effect. The banner, the `deployed_at` record and the pip allowlist reach a site when it adopts v0.1.167. No live consumer verification is claimed in this entry.

**v0.1.166 — Bound the e2e apt index refresh so a mirror switch can't freeze the install step, and a 45-minute wall on consumer e2e project jobs.**
The first-parent range since v0.1.165 holds two squash commits on main before this release PR: [#906](https://github.com/Adam-S-Daniel/cms-platform/pull/906) and [#909](https://github.com/Adam-S-Daniel/cms-platform/pull/909).

E2E install hangs. Eight adamdaniel.ai e2e lanes between 2026-10-07 and 2026-10-27 sat in the install step until GitHub's 360-minute default. In each, `azure.archive.ubuntu.com` timed out during the `apt-get update` inside `playwright install-deps`, apt fell back through the runner image's `/etc/apt/apt-mirrors.txt` to `archive.ubuntu.com`, and the refresh then froze with no output ([actions/runner-images#15040](https://github.com/actions/runner-images/issues/15040), open upstream). [#909](https://github.com/Adam-S-Daniel/cms-platform/pull/909) makes the `install-playwright-browsers` composite run that refresh itself on the online path (no exact `.deb` cache hit) under `timeout -k 10` (new input `apt-update-timeout-seconds`, default 60). A timed-out refresh demotes the first mirror and retries; the missing packages are then installed by name and re-verified with `install-deps --dry-run`, and if every refresh fails the step falls back to the old unbounded `install-deps`. `apt-get install` stays unbounded ([#210](https://github.com/Adam-S-Daniel/cms-platform/pull/210)). The budget lint counts the refresh, so `parity-preview` and `preview-media` drop `final-timeout-seconds` from 900 to 660 to fit their 30-minute jobs. `docs/E2E-PARALLELISM.md` has the incident write-up. [#906](https://github.com/Adam-S-Daniel/cms-platform/pull/906) gives the reusable `e2e-tests.yml` `project` matrix a 45-minute `timeout-minutes`, matching `self-fixture-e2e.yml`, as the backstop for anything still unbounded; the `e2e` gate stays unwalled ([#289](https://github.com/Adam-S-Daniel/cms-platform/pull/289)), and a new lint fails self-CI if the wall goes missing or lands on the gate.

Consumer effect. Both changes reach a site when it adopts v0.1.166, because the e2e reusable and the install composite run at the pinned ref. No live consumer verification is claimed in this entry.

**v0.1.165 — Admin link crawler honors `cms.base_collections`, Decap 3.17.3, release-candidate drafts in one dispatch, plain-language owner copy, ASCII entry slugs, and dependency and automation merges.**
The first-parent range since v0.1.164 holds 41 entries on main before this release PR: 18 merge commits ([#862](https://github.com/Adam-S-Daniel/cms-platform/pull/862), [#863](https://github.com/Adam-S-Daniel/cms-platform/pull/863), [#864](https://github.com/Adam-S-Daniel/cms-platform/pull/864), [#865](https://github.com/Adam-S-Daniel/cms-platform/pull/865), [#866](https://github.com/Adam-S-Daniel/cms-platform/pull/866), [#867](https://github.com/Adam-S-Daniel/cms-platform/pull/867), [#869](https://github.com/Adam-S-Daniel/cms-platform/pull/869), [#872](https://github.com/Adam-S-Daniel/cms-platform/pull/872), [#874](https://github.com/Adam-S-Daniel/cms-platform/pull/874), [#877](https://github.com/Adam-S-Daniel/cms-platform/pull/877), [#878](https://github.com/Adam-S-Daniel/cms-platform/pull/878), [#882](https://github.com/Adam-S-Daniel/cms-platform/pull/882), [#884](https://github.com/Adam-S-Daniel/cms-platform/pull/884), [#886](https://github.com/Adam-S-Daniel/cms-platform/pull/886), [#896](https://github.com/Adam-S-Daniel/cms-platform/pull/896), [#899](https://github.com/Adam-S-Daniel/cms-platform/pull/899), [#901](https://github.com/Adam-S-Daniel/cms-platform/pull/901), [#902](https://github.com/Adam-S-Daniel/cms-platform/pull/902)) and 23 squash commits, all listed below. Two more landed after the release PR and before the tag: [#904](https://github.com/Adam-S-Daniel/cms-platform/pull/904) added four of those entries to these notes, and [#903](https://github.com/Adam-S-Daniel/cms-platform/pull/903) is listed under release machinery.

Admin link crawler. [#896](https://github.com/Adam-S-Daniel/cms-platform/pull/896) makes `e2e/cms-link-crawler.spec.js` walk only the base collections the site keeps. It walked a fixed posts/tags/projects/pages list and waited 30 s for each sidebar link, so a consumer that drops one through `cms.base_collections` timed out; [adamdaniel.ai#4104](https://github.com/Adam-S-Daniel/adamdaniel.ai/pull/4104), which drops `projects`, failed on chromium-desktop-3k and webkit-iphone16. The list now comes from the new `site-capabilities.linkCrawlerCollections()`, locked by `e2e/cms-link-crawler-collections.test.js` (a platform meta spec).

Admin behavior. [#881](https://github.com/Adam-S-Daniel/cms-platform/pull/881) upgrades Decap to 3.17.3 (decap-cms-core 3.20.2). [#703](https://github.com/Adam-S-Daniel/cms-platform/pull/703), for [#649](https://github.com/Adam-S-Daniel/cms-platform/issues/649), rewrites owner-facing tooltips, hints and confirms in plain language and moves GitHub diff and build-log links behind an "Advanced" disclosure. [#676](https://github.com/Adam-S-Daniel/cms-platform/pull/676), for [#636](https://github.com/Adam-S-Daniel/cms-platform/issues/636), words publish status from the saved `published` value, so an entry saved unpublished no longer reads "Published". [#662](https://github.com/Adam-S-Daniel/cms-platform/pull/662) forces ASCII entry slugs, caps the title part at 80 characters, and matches legacy non-ASCII draft branches in the Posts list. [#621](https://github.com/Adam-S-Daniel/cms-platform/pull/621), for [#619](https://github.com/Adam-S-Daniel/cms-platform/issues/619), hides "Publish and create new" and "Publish and duplicate". [#699](https://github.com/Adam-S-Daniel/cms-platform/pull/699) renders the open entry when Live Preview opens instead of waiting for a Save. [#711](https://github.com/Adam-S-Daniel/cms-platform/pull/711) uploads `/admin/` with `no-cache, must-revalidate` so a release reaches editors on their next load.

Release and CI machinery. [#903](https://github.com/Adam-S-Daniel/cms-platform/pull/903), for [#898](https://github.com/Adam-S-Daniel/cms-platform/issues/898), lets one `release.yml` dispatch with no candidate PR numbers prepare both consumer drafts, wait for their checks, and then release; hand-given numbers behave as before. [#863](https://github.com/Adam-S-Daniel/cms-platform/pull/863) adds `release-candidates.yml`, which prepares both consumers' candidate drafts through `platform-bump`'s `candidate_sha` mode, and reconciles callers' `with:` keys and dispatch inputs in the bump commit. [#862](https://github.com/Adam-S-Daniel/cms-platform/pull/862) makes the pin rewriter write Bundler's `ref:` for a commit SHA. [#879](https://github.com/Adam-S-Daniel/cms-platform/pull/879) labels `cms/draft` only on Decap-shaped or content-touching PRs. [#850](https://github.com/Adam-S-Daniel/cms-platform/pull/850) stops the host-loop delete spec failing seconds after its delete PR merges. [#864](https://github.com/Adam-S-Daniel/cms-platform/pull/864) drops a per-stop frame wait from the Live Preview overlap sweep. [#865](https://github.com/Adam-S-Daniel/cms-platform/pull/865) shards the fixture-e2e admin legs three ways. [#866](https://github.com/Adam-S-Daniel/cms-platform/pull/866) installs cached apt `.deb`s offline on an exact cache hit.

Repo settings. [#880](https://github.com/Adam-S-Daniel/cms-platform/pull/880) manages CodeQL default setup and secret scanning on all three repos. [#873](https://github.com/Adam-S-Daniel/cms-platform/pull/873), for [#868](https://github.com/Adam-S-Daniel/cms-platform/issues/868), owns the GITHUB_TOKEN workflow defaults. [#883](https://github.com/Adam-S-Daniel/cms-platform/pull/883), for [#870](https://github.com/Adam-S-Daniel/cms-platform/issues/870), scopes the repo-settings App key to main-only environments.

Docs, skills and automation. [#828](https://github.com/Adam-S-Daniel/cms-platform/pull/828), [#888](https://github.com/Adam-S-Daniel/cms-platform/pull/888) and [#901](https://github.com/Adam-S-Daniel/cms-platform/pull/901) correct stale skill and AGENTS.md text from prompt audits; [#902](https://github.com/Adam-S-Daniel/cms-platform/pull/902) corrects the `cancel-in-progress: false` guidance in two skills. [#882](https://github.com/Adam-S-Daniel/cms-platform/pull/882) documents `Deployments: write` for `CMS_E2E_PAT`. [#887](https://github.com/Adam-S-Daniel/cms-platform/pull/887) says the SHA-only rule is cms-platform's legacy pin form. [#890](https://github.com/Adam-S-Daniel/cms-platform/pull/890) documents repo-settings' label-only writer. [#874](https://github.com/Adam-S-Daniel/cms-platform/pull/874) and [#889](https://github.com/Adam-S-Daniel/cms-platform/pull/889) re-pin `skills.lock`; [#867](https://github.com/Adam-S-Daniel/cms-platform/pull/867), [#869](https://github.com/Adam-S-Daniel/cms-platform/pull/869), [#872](https://github.com/Adam-S-Daniel/cms-platform/pull/872), [#877](https://github.com/Adam-S-Daniel/cms-platform/pull/877), [#878](https://github.com/Adam-S-Daniel/cms-platform/pull/878), [#884](https://github.com/Adam-S-Daniel/cms-platform/pull/884), [#886](https://github.com/Adam-S-Daniel/cms-platform/pull/886) and [#899](https://github.com/Adam-S-Daniel/cms-platform/pull/899) sync AGENTS.md from `_agent-guidance`.

Dependencies. [#875](https://github.com/Adam-S-Daniel/cms-platform/pull/875) dompurify 3.4.16 to 3.4.17 and [#876](https://github.com/Adam-S-Daniel/cms-platform/pull/876) fast-uri 3.1.8 to 3.1.9 (security group), [#892](https://github.com/Adam-S-Daniel/cms-platform/pull/892) postcss 8.5.30 to 8.5.31, [#893](https://github.com/Adam-S-Daniel/cms-platform/pull/893) decap-server 3.11.3 to 3.11.5, [#894](https://github.com/Adam-S-Daniel/cms-platform/pull/894) @playwright/test 1.64.0 to 1.64.1 (all in `/e2e`), and [#895](https://github.com/Adam-S-Daniel/cms-platform/pull/895) ruby/setup-ruby 1.329.0 to 1.331.0.

Consumer effect. The admin changes reach a site when it adopts v0.1.165. This is the first stable release after candidate mode landed, so its candidate drafts are hand-built. No live consumer verification is claimed in this entry.

**v0.1.164 — Stop invalidating the CachingDisabled preview distribution, an image picker fix for first-route editors, a Tags suggestion focus fix, and dependency and automation merges.**
Apart from [#849](https://github.com/Adam-S-Daniel/cms-platform/pull/849) and this release PR, the range since v0.1.163 holds fourteen first-parent entries on main: seven merge commits ([#700](https://github.com/Adam-S-Daniel/cms-platform/pull/700), [#842](https://github.com/Adam-S-Daniel/cms-platform/pull/842), [#847](https://github.com/Adam-S-Daniel/cms-platform/pull/847), [#848](https://github.com/Adam-S-Daniel/cms-platform/pull/848), [#854](https://github.com/Adam-S-Daniel/cms-platform/pull/854), [#858](https://github.com/Adam-S-Daniel/cms-platform/pull/858), [#861](https://github.com/Adam-S-Daniel/cms-platform/pull/861)) and seven Dependabot commits ([#843](https://github.com/Adam-S-Daniel/cms-platform/pull/843), [#845](https://github.com/Adam-S-Daniel/cms-platform/pull/845), [#846](https://github.com/Adam-S-Daniel/cms-platform/pull/846), [#851](https://github.com/Adam-S-Daniel/cms-platform/pull/851), [#852](https://github.com/Adam-S-Daniel/cms-platform/pull/852), [#853](https://github.com/Adam-S-Daniel/cms-platform/pull/853), [#856](https://github.com/Adam-S-Daniel/cms-platform/pull/856)). The unrestricted merge range on main holds nine merge commits: those seven plus two internal main-sync merges, `fd5fc4cb` and `2e8cc73d`.

CloudFront invalidation budget. [#849](https://github.com/Adam-S-Daniel/cms-platform/pull/849) removes the invalidation steps from `deploy-preview.yml` (deploy and teardown) and `visual-regression.yml`. On 2026-10-19 AWS reported the account at 100% of the 1,000 free CloudFront invalidation paths for October. Measured from AWS (`list-invalidations` and `get-invalidation`, 2026-10-01 to 2026-10-20), the account used 2,214 paths: adamdaniel.ai previews 1,421 paths in 815 calls, jodidaniel.com previews 364 in 279, adamdaniel.ai production 344 in 344, and jodidaniel.com production 85 in 85. The preview distributions use CachingDisabled on every behavior, so those 1,785 preview paths (81%) did nothing. The teardown's unused `CLOUDFRONT_DISTRIBUTION_ID` env is gone too. The new lint `e2e/cloudfront-invalidation-budget.test.js` parses the workflow YAML and asserts that only `deploy-production` invalidates, with one `/*` path, and that the preview and admin distributions stay CachingDisabled. `docs/OPERATIONS.md` gains a "CloudFront invalidation budget" section. No `workflow_call` input or secret changed. Consumers get the change when they adopt v0.1.164, because the reusable `deploy-preview` and `visual-regression` run at the pinned ref; production's October rate (429 paths in 20 days) projects to about 665 paths a month, under the 1,000-path free tier. No live consumer verification is claimed.

Image picker on first-route editors. [#700](https://github.com/Adam-S-Daniel/cms-platform/pull/700), for [#647](https://github.com/Adam-S-Daniel/cms-platform/issues/647), fixes an empty Featured Image picker ("No images found") when the editor is the first route, such as a direct `/new` or an entry with an open draft. The root cause is upstream in Decap: the draft builders capture state before the media library has loaded. The new `theme/admin/media-library-draft-sync.js`, loaded before `decap-cms.js` in all three admin shells, holds the draft action until the library load finishes (30 s cap) and adds the library's files to the draft; it depends on Decap's internal action names and state keys and does nothing if they change. Tests: the new `e2e/media-library-draft-sync.test.js` and browser tests in `e2e/cms-editorial-workflow.spec.js`; `docs/ADMIN-DELIVERY.md` documents the defect and the shim. The PR did not reproduce the reported React #185 error.

Tags suggestion focus. [#861](https://github.com/Adam-S-Daniel/cms-platform/pull/861) fixes an intermittent loss of focus in the Tags widget (`theme/admin/tags-input.js`): when the `/tags/` index arrived mid-word, a pending fill frame rebuilt the suggestion panel after Tab had moved focus onto a suggestion, so focus fell to `<body>` and Enter did nothing. It surfaced as the `cms-tags-input.spec.js` flake on chromium-desktop-3k in consumer real-prod loops. `render()` now remembers the focused panel button by its title and focuses the rebuilt equivalent. A new spec in `e2e/cms-tags-input.spec.js` holds an animation frame to force the order; it failed 3/3 before the fix and passed 5/5 after.

Dependency and automation merges. Dependabot: [#843](https://github.com/Adam-S-Daniel/cms-platform/pull/843) postcss 8.5.28 to 8.5.29, [#845](https://github.com/Adam-S-Daniel/cms-platform/pull/845) acorn 8.18.0 to 8.19.0, [#846](https://github.com/Adam-S-Daniel/cms-platform/pull/846) actions/setup-node 7.0.0 to 7.1.0 and actions/upload-artifact 7.0.1 to 7.0.2, [#851](https://github.com/Adam-S-Daniel/cms-platform/pull/851) postcss 8.5.29 to 8.5.30, [#852](https://github.com/Adam-S-Daniel/cms-platform/pull/852) @playwright/test 1.63.0 to 1.64.0 (the npm bumps are all in `/e2e`), and [#853](https://github.com/Adam-S-Daniel/cms-platform/pull/853) ruby/setup-ruby 1.327.0 to 1.329.0, and [#856](https://github.com/Adam-S-Daniel/cms-platform/pull/856) markdown-it 15.0.2 to 15.0.3 in `/e2e` (security group). Automation: [#842](https://github.com/Adam-S-Daniel/cms-platform/pull/842) re-pins `skills.lock` onto adam-agentskills `2a322dd`, and [#847](https://github.com/Adam-S-Daniel/cms-platform/pull/847), [#848](https://github.com/Adam-S-Daniel/cms-platform/pull/848), and [#854](https://github.com/Adam-S-Daniel/cms-platform/pull/854) sync AGENTS.md from `_agent-guidance`. [#858](https://github.com/Adam-S-Daniel/cms-platform/pull/858) adds the fleet `agent-checks` git hooks and CI workflow and makes `agent-checks` a required context on `main`.

**v0.1.163 — LinkedIn commentary cap for overlong titles, responsive acceptance evidence, and a consumer link decision note.**
Three PR merges since v0.1.162: [#833](https://github.com/Adam-S-Daniel/cms-platform/pull/833), [#838](https://github.com/Adam-S-Daniel/cms-platform/pull/838), and [#839](https://github.com/Adam-S-Daniel/cms-platform/pull/839). The first-parent range contains exactly these three merges. The unrestricted merge range contains nine: those three plus six internal main-sync merges, `a4a555e7`, `5a72e0fb`, `679c7728`, `393c663c`, `eeec510c`, and `db34a1de`, which bring main into the #833 and #838 branches. There are no Dependabot merges or commits in the range.

LinkedIn commentary cap. [#839](https://github.com/Adam-S-Daniel/cms-platform/pull/839), for [#442](https://github.com/Adam-S-Daniel/cms-platform/issues/442) and [adamdaniel.ai#3776](https://github.com/Adam-S-Daniel/adamdaniel.ai/issues/3776), enforces the 2,900-character LinkedIn commentary cap after the formatter drops the excerpt and hashtags. The final fallback budgets the escaped title, reserves room for an ellipsis, and prefers a word boundary; a single overlong word is shortened at a raw-character boundary so escape sequences stay whole. Titles that already fit keep the existing formatting. Regression tests cover a long title with spaces, a single long word, a reserved character crossing the budget, and a title whose escapes alone exceed the cap.

Responsive acceptance evidence. [#838](https://github.com/Adam-S-Daniel/cms-platform/pull/838), for [#540](https://github.com/Adam-S-Daniel/cms-platform/issues/540), clarifies that the responsive-content ratio assertions run only when `homeUsesThemeLayout()` holds, and keeps the dated 2026-10-07 static CSS inspection as historical evidence rather than current deployment verification. Documentation only; consumer stylesheet adoption and owner acceptance remain open.

Consumer link decision note. [#833](https://github.com/Adam-S-Daniel/cms-platform/pull/833), for [#737](https://github.com/Adam-S-Daniel/cms-platform/issues/737), records that the remaining home hero link tab mismatch belongs to the consumer's home template and awaits an owner choice between same-tab links (the recommendation) and consistent explicit new tabs. It also records that the tag-navigation decision was already implemented by [#822](https://github.com/Adam-S-Daniel/cms-platform/pull/822). Documentation only; no consumer change is made.

Consumer effect. The #833 and #838 changes are documentation only. The #839 formatter change reaches consumers only after they pin and build against v0.1.163; the PR records no consumer rollout and needs no workflow change. No v0.1.163 consumer rollout, live LinkedIn posting, or consumer acceptance is claimed.

**v0.1.162 — Exact-candidate stable release gating, editor preview limitation notices, offline Decap diagnostics, and acceptance evidence reconciliation.**
Nine PR merges since v0.1.161: [#826](https://github.com/Adam-S-Daniel/cms-platform/pull/826), [#827](https://github.com/Adam-S-Daniel/cms-platform/pull/827), [#830](https://github.com/Adam-S-Daniel/cms-platform/pull/830), [#832](https://github.com/Adam-S-Daniel/cms-platform/pull/832), [#825](https://github.com/Adam-S-Daniel/cms-platform/pull/825), [#834](https://github.com/Adam-S-Daniel/cms-platform/pull/834), [#831](https://github.com/Adam-S-Daniel/cms-platform/pull/831), [#836](https://github.com/Adam-S-Daniel/cms-platform/pull/836), and [#835](https://github.com/Adam-S-Daniel/cms-platform/pull/835). The first-parent range contains exactly these nine merges. The unrestricted merge range contains 16: those nine plus seven internal main-sync merges. [a8611ee0](https://github.com/Adam-S-Daniel/cms-platform/commit/a8611ee0a4f259c1026d594ea8e4c5994b34e326) and [d9c5aa77](https://github.com/Adam-S-Daniel/cms-platform/commit/d9c5aa77fdd014698a96d778bb369d7f6690fdbf) synchronize #825, [c698afcf](https://github.com/Adam-S-Daniel/cms-platform/commit/c698afcfdc908b18441855963b8e8136551ba8a1) synchronizes #830, [770d0ca0](https://github.com/Adam-S-Daniel/cms-platform/commit/770d0ca06cb1768e9c7119b22cabc634d7a21018) synchronizes #834, [b365f755](https://github.com/Adam-S-Daniel/cms-platform/commit/b365f755d6c3efea447852a167a5dec83f1786f0) synchronizes #836, and [25904358](https://github.com/Adam-S-Daniel/cms-platform/commit/25904358d02b333f8e419263ac311f4318133449) synchronizes #835. [05a271b5](https://github.com/Adam-S-Daniel/cms-platform/commit/05a271b59817cd63dbd4296ecb4b4aa21f0cf134) reconciles #831's latency evidence with #830's tracker status and updated #540 release history; the other six internal merges have no conflict-resolution diff. There are no Dependabot merges or commits in the range.
Editor preview limits. [#832](https://github.com/Adam-S-Daniel/cms-platform/pull/832), for [#726](https://github.com/Adam-S-Daniel/cms-platform/issues/726), adds an in-flow notice when the selected, declared Markdown field contains `{{` or `{%`, including delimiters inside code examples. The notice explains that Liquid requires a site build and directs editors to save and open the PR's deployed preview when available. Generic collection templates also identify themselves as content previews whose layout may differ from the site. Widget input and guarded iframe rendering are unchanged; no Liquid execution or guessed deployment URL is added. Whether this limitation satisfies the Tools concern remains an owner decision, so #726 stays open.
Offline route-navigation diagnostics. [#825](https://github.com/Adam-S-Daniel/cms-platform/pull/825), for [#342](https://github.com/Adam-S-Daniel/cms-platform/issues/342), reproduces direct entry-to-entry hash navigation in both stock Decap 3.15.1 and the rendered platform shell: the address and live Delete handler target change to Beta while the form and draft still identify Alpha. The tests inspect the handler binding without invoking it; direct-navigation agreement assertions are expected upstream failures, while a collection intermediary and full reload restore agreement. The source-map evidence connects the historical serializer failure to the stale form without claiming the same path was newly reproduced. The e2e dependencies add the exact Decap distribution and scoped Immutable 5 override, verified with ordinary npm 10 installation; the precompiled browser bundle and production pin are unchanged. The upstream defect remains open, and this release adds no route-reload guard or production fix.
Documentation only. [#826](https://github.com/Adam-S-Daniel/cms-platform/pull/826), for [#523](https://github.com/Adam-S-Daniel/cms-platform/issues/523), records a dated reconciliation of 23 child trackers: 17 closed and six open, distinguishing shipped source fixes from acceptance and external work. [#827](https://github.com/Adam-S-Daniel/cms-platform/pull/827), for [#524](https://github.com/Adam-S-Daniel/cms-platform/issues/524), records both consumers' OAuth handler parity at the sampled v0.1.160 pins; deployed allowlists and completed consent remain unverified. [#830](https://github.com/Adam-S-Daniel/cms-platform/pull/830), for [#529](https://github.com/Adam-S-Daniel/cms-platform/issues/529), reconciles the publish-latency parent checklist and records the proportional iframe follow-up as already shipped in v0.1.157; responsive consumer acceptance and checkout evidence remain separate. [#834](https://github.com/Adam-S-Daniel/cms-platform/pull/834), for [#731](https://github.com/Adam-S-Daniel/cms-platform/issues/731), distinguishes deployed phone-admin asset matches and an earlier genuine v0.1.159 publish from acceptance of the current deployment: authenticated geometry at 320px and 390px and a real current publish cycle remain unverified, and the latest sampled heavy jobs skipped. [#831](https://github.com/Adam-S-Daniel/cms-platform/pull/831), for [#541](https://github.com/Adam-S-Daniel/cms-platform/issues/541), adds second-consumer job and step measurements; checkouts already took 1–2 seconds before the change, so they establish no speedup. Visual generation passed 40 cases in both sampled runs, but parity passed only the root console check and skipped eight cases, media resolution skipped, and the release-bump workloads were not identical. These are source-recorded observations, not new live verification in this release prep. All five source trackers remain open.
Exact-candidate release gate. [#836](https://github.com/Adam-S-Daniel/cms-platform/pull/836), for [#526](https://github.com/Adam-S-Daniel/cms-platform/issues/526), requires open draft candidate PRs in both consumers before a stable release. Their theme, workflow, and lock pins must name the dispatched platform commit's full SHA while production pins remain fixed. `scripts/release-candidate-gate.js` combines declared and live required contexts, honors App bindings, reads paginated check runs and legacy statuses, and requires actual e2e and site-verifier work against that candidate. Missing, pending, failed, cancelled, neutral, or unexpectedly skipped validation fails closed; a site's documented absence of a verifier permits its expected build/verifier skips. Candidate heads and main revisions are rechecked before promotion, results are sanitized and uploaded, and prereleases bypass the stable gate without triggering adoption. The pin checker now accepts immutable SHA candidates using Ruby AST parsing for Gemfiles, while stable tag validation remains. Parsed canonical comparison normalizes only platform references and preserves target paths, repositories, external refs, permissions, and secret maps; exact-pin checks remain separate. Node and Ruby setup are added where needed. Live credential permissions and actual candidate results remain operational acceptance work, so #526 stays open; the earlier #826 snapshot predates this implementation.
Offline caret diagnostics. [#835](https://github.com/Adam-S-Daniel/cms-platform/pull/835), for [#755](https://github.com/Adam-S-Daniel/cms-platform/issues/755), adds a neutral stock/platform comparison for caret clicks immediately followed by typing, with native trial evidence and Slate event-order analysis. The eight offline Chromium cases cover Rich Text and Markdown with preview visible and hidden, using diagnostic instrumentation rather than a runtime workaround. A dedicated config and discovery guard restrict execution to the eight root cases even after copies enter both fixtures; the full fixture's Chromium admin leg runs them. Upstream reporting and issue closure remain owner decisions.
Consumer effect. The admin preview notices reach consumers once they pin and build against v0.1.162. The release gate changes promotion requirements: both consumers must validate the exact candidate before stable tag creation and bump fanout; their production pins do not move during candidate validation. The SHA-aware pin checker and its Node/Ruby setup reach consumer pin-consistency runs through the reusable workflow. #825 and #835 add diagnostics and test/CI coverage, not editor runtime fixes; the five documentation PRs change no consumer runtime. No v0.1.162 consumer rollout, live candidate validation, or live editor verification is claimed. Nothing in this range changes public theme layouts or CSS, the OAuth proxy, or infrastructure.

**v0.1.161 — Shared tag-pill include, admin notice and save-feedback fixes, Blog current on tag pages.**
Six PR merges since v0.1.160: [#817](https://github.com/Adam-S-Daniel/cms-platform/pull/817), [#818](https://github.com/Adam-S-Daniel/cms-platform/pull/818), [#821](https://github.com/Adam-S-Daniel/cms-platform/pull/821), [#823](https://github.com/Adam-S-Daniel/cms-platform/pull/823), [#824](https://github.com/Adam-S-Daniel/cms-platform/pull/824) and [#822](https://github.com/Adam-S-Daniel/cms-platform/pull/822). Both the unrestricted and first-parent merge ranges contain exactly these six merges; there are no Dependabot merges in the range.
Shared tag pills. [#817](https://github.com/Adam-S-Daniel/cms-platform/pull/817), for [#814](https://github.com/Adam-S-Daniel/cms-platform/issues/814), adds the gem-shipped `theme/_includes/tag-pills.html` include and makes the theme `post.html` layout and the e2e fixture blog call it instead of looping themselves. The include slugifies `tag | append: ''`, so number and boolean tags slugify as strings, and emits no pill for a tag whose name or slug is empty; the post layout already did both since v0.1.159, while the fixture blog gains them. An optional `limit` counts input tags. [#821](https://github.com/Adam-S-Daniel/cms-platform/pull/821) follows up so a skipped tag emits zero bytes rather than a blank line, and adds an optional `indent` (default ten spaces) that keeps the fixture blog's eight-space pills; its PR reports `diff -r`-identical Jekyll builds against the pre-#817 output. `theme/README.md` documents the include and the exact replacement lines for adamdaniel.ai's blog listing and homepage.
Admin notices and save feedback. [#818](https://github.com/Adam-S-Daniel/cms-platform/pull/818), for [#658](https://github.com/Adam-S-Daniel/cms-platform/issues/658) items 2–4, adds `theme/admin/notice-toast-clearance.js` and a rule in `admin-notice-band.css` that keep Decap's top-right toasts below the measured bottom edge of the branch-binding and coming-soon notices. `publish-step-hint.js` collapses the publish row only for a settled, unmodified Live entry with no action in its slot; new entries and unresolved states keep the reserved row. `validation-feedback.js` rewrites only Decap's exact English "Failed to persist entry: TypeError: Failed to fetch" toast to "Couldn't save. Your changes are still in this editor. Check your connection and try again before leaving this page." Item 1 (previews while coming-soon) is an owner decision and the sign-in logo is a consumer asset, so #658 remains open.
Blog current on tag pages. [#822](https://github.com/Adam-S-Daniel/cms-platform/pull/822), for [#757](https://github.com/Adam-S-Daniel/cms-platform/issues/757), makes `theme/_includes/header.html` mark Blog with `class="active"` and `aria-current="true"` on `/tags/` and `/tags/<tag>/`. Only `/blog/` gets `aria-current="page"`; the whole-segment prefix match leaves `/tags-extra/` and `/blogger/` inactive.
Documentation only. [#823](https://github.com/Adam-S-Daniel/cms-platform/pull/823), for [#517](https://github.com/Adam-S-Daniel/cms-platform/issues/517), records in `docs/ADMIN-AUTH-SECURITY.md` that both consumer sites still serve their admin from the public origin and that a dedicated admin origin awaits an owner decision; #517 remains open. [#824](https://github.com/Adam-S-Daniel/cms-platform/pull/824), for [#462](https://github.com/Adam-S-Daniel/cms-platform/issues/462), adds after-change CI step samples to `docs/E2E-PARALLELISM.md`; they establish neither a CI speedup nor a regression.
Consumer effect. The tag-pill include and the `post.html` and `header.html` changes reach consumers' built pages once they pin v0.1.161; the admin changes reach both sites' admin with the same pin. #823 and #824 change documentation only and reach no consumer. adamdaniel.ai's blog listing and homepage still loop over tags directly and adopt the include in a follow-up after this release, so [#814](https://github.com/Adam-S-Daniel/cms-platform/issues/814) stays open. No v0.1.161 consumer rollout or live verification has occurred. Nothing in this range changes the OAuth proxy, infrastructure or workflows.

**v0.1.160 — Editor preview renders supported iframe embeds.**
One pull request merge since v0.1.159: [#698](https://github.com/Adam-S-Daniel/cms-platform/pull/698), for [#687](https://github.com/Adam-S-Daniel/cms-platform/issues/687). The unrestricted merge range also contains an internal main-sync merge; the first-parent range contains only #698. There are no Dependabot merges in the range.
Editor preview embeds. The preview pane renders allowlisted iframe HTML blocks while continuing to sanitize ordinary Markdown. It reads only the declared Markdown field, preserves collections with no Markdown field, and does not alter the saved body. Fenced and indented code examples remain inert, including quoted tab-indented fences. The allowlist drops event handlers, `srcdoc`, and script/style nodes; it accepts HTTP(S) and relative URLs after stripping control characters. Targeted links retain `rel="noopener noreferrer"`. The lightweight parser is not full CommonMark: inline paragraph iframes are not extracted, and split reference links and continuous list numbering have known limits.
Consumer effect. Consumers receive the preview renderer with v0.1.160 once they pin and build against that release. The related `frame-src` change in [`infrastructure/bootstrap/template.yaml`](https://github.com/Adam-S-Daniel/cms-platform/blob/main/infrastructure/bootstrap/template.yaml) allows only self, the site's apex and its subdomains in both report-only and enforcing CSP policies. That policy takes effect only when a site redeploys its bootstrap stack; a platform version bump alone does not apply it. Under `AdminCspMode=enforce`, third-party iframe embeds can remain blank. No consumer rollout or live verification is claimed.

**v0.1.159 — Tags with an empty slug no longer mint /tags//.**
One PR merge since v0.1.158: [#813](https://github.com/Adam-S-Daniel/cms-platform/pull/813), for [#812](https://github.com/Adam-S-Daniel/cms-platform/issues/812). Both the unrestricted and first-parent merge ranges contain exactly this merge; there are no Dependabot merges in the range.
Empty-slug tags. [#813](https://github.com/Adam-S-Daniel/cms-platform/pull/813) skips any tag whose slug is empty — blank, whitespace-only (including a non-breaking space), punctuation-only and emoji-only names — in `auto_tag_pages.rb`, `tag_feeds.rb` and `exclude_e2e_posts.rb`, so such a tag no longer mints a `""` all_tags row, a `/tags//` archive or feed, or a post pill linking to it. A curated `_tags` doc whose name has no slug is now dropped; on main it either orphaned a page headed with its filename or overwrote a real archive at its URL, so `/tags/<file>/` for such a doc now 404s. Decap requires `name`, so a missing or blank name comes only from a hand-edited file, but Decap accepts names such as `!!!`, an emoji or a non-breaking space, whose slug is also empty. `default.html`, `tag.html` and `atom_feed.xml` slugify `tag | append: ''`, so number and boolean tags slugify as strings instead of crashing the build. Output for ordinary tags is byte-identical: an independent reviewer's base-vs-fix build of 11 output files matched under `diff -r`.
Consumer effect. This changes theme plugins and layouts, so it reaches consumers' built pages once they pin v0.1.159. Site-owned templates that call `tag | slugify` directly are unchanged and still crash on a number tag; [#814](https://github.com/Adam-S-Daniel/cms-platform/issues/814) tracks them and remains open. No v0.1.159 consumer rollout or live verification has occurred. Nothing in this range changes `theme/admin/`, the OAuth proxy or infrastructure.

**v0.1.158 — Site verifier self-tests and consumer browser-test fixes.**
Two PR merges since v0.1.157: [#809](https://github.com/Adam-S-Daniel/cms-platform/pull/809) and [#810](https://github.com/Adam-S-Daniel/cms-platform/pull/810). Both the unrestricted and first-parent merge ranges contain exactly these two merges; there are no Dependabot merges in the range.
Site verifier self-tests. [#809](https://github.com/Adam-S-Daniel/cms-platform/pull/809) runs a site's optional `scripts/test-verify-build-artifacts.rb` through Bundler before its Jekyll build in `site-verify.yml`. A failing matrix leg fails the required gate; an absent script produces a notice and succeeds. Ruby setup detection is independent of the build-artifact verifier's presence. The source evidence found self-tests in adamdaniel.ai and no equivalent in jodidaniel.com; selection and invocation were checked with a stub, but the full consumer matrix was not executed.
Consumer browser tests. [#810](https://github.com/Adam-S-Daniel/cms-platform/pull/810), from `fix/v0157-consumer-e2e`, changes only e2e tests, fixtures and documentation. Embed ratio assertions apply only to the theme's home layout, while all layouts retain containment and accessibility assertions. The single-page fixture mirrors legacy iframe styling. Phone saves are split into eight independent cases and wait for the exact “Changes Saved” badge; production Publish tests have a 180-second budget. Local browser checks passed in the source PR; this is test coverage repair, not a runtime theme change.
Consumer effect. v0.1.158 supersedes the failed v0.1.157 consumer bumps [adamdaniel.ai #4154](https://github.com/Adam-S-Daniel/adamdaniel.ai/pull/4154) and [jodidaniel.com #392](https://github.com/jodidaniel/jodidaniel.com/pull/392), whose e2e checks failed. The site-verifier workflow and browser-test changes reach consumers through their platform pins; the optional verifier self-tests run only where the site owns that script. No v0.1.158 consumer rollout or live verification has occurred. Nothing in this range changes `theme/admin/`, the OAuth proxy or infrastructure.

**v0.1.157 — Proportional dimensioned embeds, code-block language persistence, phone admin layout fixes, and managed guidance synchronization.**
Four first-parent PR merges since v0.1.156: [#804](https://github.com/Adam-S-Daniel/cms-platform/pull/804), [#805](https://github.com/Adam-S-Daniel/cms-platform/pull/805), [#806](https://github.com/Adam-S-Daniel/cms-platform/pull/806), and [#807](https://github.com/Adam-S-Daniel/cms-platform/pull/807). There are no Dependabot merges in the range; the additional merge on the phone-admin branch synchronizes main rather than introducing a separate change.
Responsive tables and embeds. [#804](https://github.com/Adam-S-Daniel/cms-platform/pull/804) (part of [#540](https://github.com/Adam-S-Daniel/cms-platform/issues/540)) makes dimensioned embeds responsive with a 16:9 default, border-box sizing and an explicit aspect-ratio override; undimensioned interactive frames retain their height, and bare tables retain contained scrolling. Fixture CI now includes desktop coverage. Consumer evidence uses pinned consumer layout sources, neutral synthetic content, and a candidate overlay against a site-owned stylesheet, not a deployed change or owner acceptance; #540 remains open for the release and consumer stylesheet adoption.
Managed guidance. [#805](https://github.com/Adam-S-Daniel/cms-platform/pull/805) synchronizes the managed AGENTS.md guidance while preserving repo-specific additions. This is guidance synchronization only; the PR provides no consumer runtime-effect claim.
Code-block language. [#806](https://github.com/Adam-S-Daniel/cms-platform/pull/806) (part of [#732](https://github.com/Adam-S-Daniel/cms-platform/issues/732)) mitigates Decap 3.15.1's empty starting-language bug through an extension of the stock widget in all three admin shells. Python selection persists through Rich Text ↔ Markdown switching and saving. The PR adds an exact parse5 development dependency and tests; consumer rollout and live validation were not performed in that PR.
Phone admin. [#807](https://github.com/Adam-S-Daniel/cms-platform/pull/807) (part of [#731](https://github.com/Adam-S-Daniel/cms-platform/issues/731)) fits native phone actions in one row at 320px and 390px, positions the Publish row from the measured toolbar offset during scrolling, resizing, local-save and deploy-detail states, gives controls 44px targets, and adjusts caret and preview spacing. Toast dismissal stays separate from account taps with its own 44px target; the editor-readiness test is corrected. The PR records Chromium and WebKit coverage; release, consumer rollout and live publishing remain pending.
**v0.1.156 — The e2e harness's lockfile no longer resolves the vulnerable `simple-git`, `compression` and `joi` releases behind six Dependabot alerts, so a consumer's e2e `npm ci` in its platform copy picks up the fixed tree.**
One change since v0.1.155: [#802](https://github.com/Adam-S-Daniel/cms-platform/pull/802) (Dependabot alerts [#24](https://github.com/Adam-S-Daniel/cms-platform/security/dependabot/24), [#25](https://github.com/Adam-S-Daniel/cms-platform/security/dependabot/25), [#28](https://github.com/Adam-S-Daniel/cms-platform/security/dependabot/28), [#29](https://github.com/Adam-S-Daniel/cms-platform/security/dependabot/29), [#30](https://github.com/Adam-S-Daniel/cms-platform/security/dependabot/30) and [#31](https://github.com/Adam-S-Daniel/cms-platform/security/dependabot/31), all development scope and transitive), merged on the owner's direct merge OK with no independent-review stamp in its body, after 13 green checks and 1 skipped at head `373269c1` (the merge's second parent). There are no Dependabot merges in the range. It changes the e2e harness only: no theme file, workflow, `workflow_call` input, secret or output changed.
Apart from the pins, the change is two `e2e/` files (`git diff --stat v0.1.155 origin/main` is 2 files, 42 insertions and 31 deletions: `e2e/package.json` and `e2e/package-lock.json`; `git diff --name-only v0.1.155 origin/main -- .github infrastructure oauth-proxy scaffold scripts skills examples` is empty):
Overrides. No Decap release fixes these: `decap-server` 3.11.3 (the newest stable, published 2026-09-22) still declares `simple-git ^3.0.0` and `@hapi/joi ^17.0.2`, and `serve` 14.2.6 still pins `compression 1.8.1`. So `e2e/package.json` gains three narrow npm `overrides`, each pinned exact: `decap-server` > `simple-git` 4.0.2 (which brings `@simple-git/argv-parser` 2.0.1, alerts #28, #29, #30 and #31), `serve` > `compression` 1.8.2 (alert #24), and the existing `@hapi/joi` alias moved from `npm:joi@17.13.7` to `npm:joi@17.13.8` (alert #25). `npm audit --package-lock-only` went from 16 vulnerabilities (2 critical, 2 high, 12 moderate) to 10 (0 critical, 0 high, 10 moderate).
Known break, and when to drop the override. simple-git 4 removes the default export that `decap-server`'s `localGit` middleware calls, so `decap-server` in `MODE=git` now fails at startup with `TypeError: (0 , l.default) is not a function`. Nothing in the platform sets `MODE=git`: `e2e/playwright.config.js` starts `decap-server` without `MODE`, and its default fs mode only `require`s simple-git and never calls it. Drop the `decap-server` > `simple-git` override once a `decap-server` release declares a simple-git 4 range, because the override is then redundant and would otherwise keep pinning 4.0.2 past newer fixes; likewise drop the `compression` override once `serve` declares 1.8.2 or later, and keep the `@hapi/joi` alias until `decap-server` stops declaring `@hapi/joi`. If anything needs `MODE=git` before then, remove the override first.
Not fixed. Alert [#27](https://github.com/Adam-S-Daniel/cms-platform/security/dependabot/27) (`sprintf-js` <=1.1.3, via `decap-cms-core` > `gray-matter` > `js-yaml` 3 > `argparse` 1) has no patched release and is proposed for dismissal as unused code: js-yaml 3 calls argparse only from its CLI. [#21](https://github.com/Adam-S-Daniel/cms-platform/security/dependabot/21) (`uuid` via `decap-cms-lib-auth`) stays open.
Consumer effect. A consumer's `e2e-tests.yml` calls this repo's reusable workflow, which checks the platform out into `.cms-platform/` and runs `npm ci` in `.cms-platform/e2e`, so adamdaniel.ai and jodidaniel.com get the fixed lockfile once their callers pin v0.1.156 (their `platform-bump` PR). Neither site has an e2e lockfile of its own, and the change reaches no deployed site: no theme, workflow, proxy or infrastructure edit, so no consumer-side edit, no proxy redeploy and no bootstrap redeploy.
**v0.1.155 — The three sticky-header accessibility specs skip a page whose `.site-header` is not sticky or fixed, so a site with a static header (jodidaniel.com) no longer fails them.**
One change since v0.1.154: [#800](https://github.com/Adam-S-Daniel/cms-platform/pull/800) (part of [jodidaniel.com#388](https://github.com/jodidaniel/jodidaniel.com/pull/388), that site's bump to v0.1.154), merged on the owner's direct merge OK with no independent-review stamp in its body, after checks that were green at head `2474237d` (the merge's second parent). It is spec and lint only: no theme file, workflow input, secret or output changed.
Apart from the pins, the change is three `e2e/` files (`git diff --stat v0.1.154 origin/main` is 3 files, 183 insertions and 0 deletions; `git diff --name-only v0.1.154 origin/main -- .github infrastructure oauth-proxy scaffold scripts skills examples` is empty; one is a new file, `e2e/public-a11y-sticky-header-guard.test.js`):
Sticky-header specs. v0.1.154's [#792](https://github.com/Adam-S-Daniel/cms-platform/pull/792) added three header checks to `e2e/public-a11y-polish.spec.js` ("sticky header is opaque" on four width and scheme legs, and two "focus under the sticky header" tests) whose only skip was a `.site-header` count of 0. jodidaniel.com has no blog, so `/blog/` is its site-owned 404 layout, whose `.site-header` is `position: static` with a transparent background: the opacity test failed on all four legs and the two focus tests passed only vacuously. `skipUnlessStickyHeader(header)` now reads the header's computed `position` and skips with the measured value unless it is `sticky` or `fixed`; every assertion is unchanged, so a sticky or fixed header with alpha below 1 still fails.
Guard lint. `e2e/public-a11y-sticky-header-guard.test.js` (in `PLATFORM_META_SPECS`, run by self-ci `node-unit-lints`) parses the spec's AST and requires every `test()` that locates `.site-header` to call the guard and the guard's single `test.skip` condition to be exactly `position !== "sticky" && position !== "fixed"`, so an inverted condition (which would skip the theme's real sticky header and make every CI leg vacuous) is reported; a mutation test runs it over seven wrong conditions.
Consumer effect. The theme is untouched. A consumer's `public-a11y-polish.spec.js` run is the platform's, so jodidaniel.com#388 goes green on a bump to this release (the three tests skip there with the page's measured `position: static`); adamdaniel.ai renders the theme's sticky header, so its tests keep running and asserting.
**v0.1.154 — The phone admin gets a Reviews link in its header, /admin/reviews/ stops offering a superseded run for review and can read the preview's regression stats (once a consumer redeploys its bootstrap stack), a failed regression-review reaper reject turns the job red instead of a green warning, the sticky site header is opaque, and the Posts list links a post at its front-matter slug.**
Nine changes since v0.1.153: five carry an independent-review stamp in the PR body equal to the PR head and to the merge's second parent ([#786](https://github.com/Adam-S-Daniel/cms-platform/pull/786), [#787](https://github.com/Adam-S-Daniel/cms-platform/pull/787), [#791](https://github.com/Adam-S-Daniel/cms-platform/pull/791), [#792](https://github.com/Adam-S-Daniel/cms-platform/pull/792), [#793](https://github.com/Adam-S-Daniel/cms-platform/pull/793)); [#790](https://github.com/Adam-S-Daniel/cms-platform/pull/790) and [#795](https://github.com/Adam-S-Daniel/cms-platform/pull/795) carry none. Five change shipped behavior (#786, #787, #790, #792, #793), one is the reaper's step logic (#791) and one is test-only (#795). The other two are Dependabot bumps, auto-merged without a stamp: [#798](https://github.com/Adam-S-Daniel/cms-platform/pull/798) (`immutable`, e2e only) and [#799](https://github.com/Adam-S-Daniel/cms-platform/pull/799) (`ruby/setup-ruby`, nine workflows).
Apart from the pins, the change is nine `theme/` files, 21 `e2e/` files, ten `.github/workflows/` files, one `infrastructure/` template and one `docs/` file (`git diff --stat v0.1.153 2ae65212` is 42 files, 1,687 insertions and 97 deletions, `2ae65212` being the #799 merge on `main`; six are new files: `theme/admin/reviews-nav-link.js`, `e2e/admin-reviews-superseded.spec.js`, `e2e/cms-posts-list-front-matter.spec.js`, `e2e/regression-review-reaper-reject-failure.test.js`, `e2e/theme-sticky-header-opaque-css.test.js` and the fixture post `e2e/fixture-site/_posts/2025-12-01-slug-differs-from-file-name.md`):
`.github/workflows/regression-review-reaper.yml` changed in its step logic only and the other nine workflows changed one `uses:` line each (#799), so no `workflow_call` input, secret or output moved, and `infrastructure/bootstrap/template.yaml` gained a response headers policy and a cache behavior.
Phone Reviews link. [#786](https://github.com/Adam-S-Daniel/cms-platform/pull/786) (no issue; the owner asked for it from his phone) adds `theme/admin/reviews-nav-link.js`, loaded by `admin/index.html` only, which inserts a "Reviews" item after Contents in Decap's header nav; `admin-mobile.css` shows it at 768px and below, where the floating `#reviews-link` is already hidden, so exactly one Reviews link is on screen at any width. The order on both consumers is Contents, Reviews, Media. Desktop and the 820px tablet are unchanged.
Reviews dashboard. [#787](https://github.com/Adam-S-Daniel/cms-platform/pull/787) (no issue) reads the PR's current head and offers Approve and Request Changes only for the waiting run whose `head_sha` equals it; an older waiting run becomes a one-line "superseded" note with no buttons, and a failed PR read keeps the card as before (it had listed one PR twice on a phone). The header buttons also stop wrapping at phone width. [#790](https://github.com/Adam-S-Daniel/cms-platform/pull/790) (part of issue [#789](https://github.com/Adam-S-Daniel/cms-platform/issues/789), which stays open) adds `PreviewRegressionCorsResponseHeadersPolicy` and a `/regression.json` behavior on `PreviewDistribution` so the dashboard's cross-origin read of `preview-pr<N>.<apex>/regression.json` carries `Access-Control-Allow-Origin` for the apex, `www` and (when set) the admin host; no wildcard, no credentials, no `OPTIONS`. `docs/ADMIN-AUTH-SECURITY.md` documents it with a curl check. It takes effect only when each consumer's bootstrap stack is redeployed (owner action, not done by this release); until then the cards keep saying "Visual-diff stats not available".
Reaper. [#791](https://github.com/Adam-S-Daniel/cms-platform/pull/791) (part of issue [#788](https://github.com/Adam-S-Daniel/cms-platform/issues/788), which stays open: the token fix is an owner action) makes a failed `pending_deployments` reject visible. The step re-reads the run's pending deployments: gone is a notice and stays green, still waiting or unreadable is an `::error::` with the HTTP status (never the body) and the job ends `exit 1` after processing the remaining runs. It is not a required context on either consumer, so a red reaper cannot block a merge. Consumers see it only after a bump to this release.
Theme. [#792](https://github.com/Adam-S-Daniel/cms-platform/pull/792) (no issue) makes `.site-header` `background: var(--bg-0)` at full opacity and drops its blur, so scrolled text no longer ghosts through it. A visual change on adamdaniel.ai wherever content scrolls under the header, so its visual-regression baselines need approval; jodidaniel.com's layouts load no `.site-header`.
Posts list. [#793](https://github.com/Adam-S-Daniel/cms-platform/pull/793) (no issue) links a post at its front-matter `permalink`/`slug` instead of the file name's slug (the list had linked `/blog/<file slug>/`, a 404, for a post whose `slug:` differs). The posts `summary:` template in `config.base.yml`, `config-local.base.yml` and `config-test.yml` carries `{{fields.slug}}` and `{{fields.permalink}}` after invisible separators; `posts-list-enhance.js` strips them before the title shows and uses them for the published, not-yet-live and per-PR preview links; a permalink with a placeholder other than `:slug` gets no link rather than a guess.
Test-only. [#795](https://github.com/Adam-S-Daniel/cms-platform/pull/795) (no issue) stops the Reviews nav spec, the posts-list front-matter spec and the 742px list-clearance test reloading into `single-entry-collection-shortcut.js`'s 700 ms jump; no product file changed.
Dependabot. [#798](https://github.com/Adam-S-Daniel/cms-platform/pull/798) moves `immutable` from 3.8.4 to 5.1.9 in `e2e/package.json` and `e2e/package-lock.json` (a dev dependency of the e2e harness), so it reaches no consumer. [#799](https://github.com/Adam-S-Daniel/cms-platform/pull/799) moves the `ruby/setup-ruby` pin from 1.325.0 to 1.327.0 (`14594264cd68ce8a2345dd349bc3d138a4ef85c8`) in nine workflows, seven of them reusable (`cms-editorial-workflow.yml`, `deploy-preview.yml`, `deploy-production.yml`, `e2e-tests.yml`, `oauth-proxy-build.yml`, `site-verify.yml`, `visual-regression.yml`, all `workflow_call`) and two this repo's own (`self-ci.yml`, `self-fixture-e2e.yml`), so a consumer's calls to those seven run the new action once its caller pins v0.1.154.
Consumer effect. The theme changes (#786, #787, #792, #793) reach a site once its `cms-platform-theme` gem tag names v0.1.154; no consumer-side edit. #790 also needs each consumer's bootstrap stack redeployed (`infrastructure/bootstrap/deploy.sh`, owner action); #791 reaches a consumer's reaper once its caller pins this release.
**v0.1.153 — On a preview admin the "View page on" banner, the Posts list links and freshness line, and Decap's "Check for Preview" button stop pointing at a preview host that is never built, the editor's list-row controls, Back link, Markdown switch and body textbox get real accessible names, and the admin-auth security doc is brought up to date.**
Three changes since v0.1.152, each merged with an independent-review stamp equal to the PR head: two shipped behavior (both `theme/admin/`) and one docs-only.
Apart from the pins, the change is four `theme/admin/` files, six `e2e/` files and two `docs/` files (`git diff --stat v0.1.152 origin/main` is 12 files, 1,449 insertions and 55 deletions: 4 under `theme/`, 6 under `e2e/` and 2 under `docs/`, `docs/ADMIN-AUTH-SECURITY.md` and `docs/PUBLISHING-UX.md`; four are new files, all under `e2e/`: `check-for-preview-preview-only.test.js`, `cms-control-names.spec.js`, `list-row-affordance.test.js` and `posts-list-preview-host.test.js`):
no `.github/`, `infrastructure/`, `oauth-proxy/`, `scaffold/`, `scripts/`, `skills/` or `examples/` file changed apart from the pins, so no reusable-workflow input, secret or output moved.
Preview-host links. [#682](https://github.com/Adam-S-Daniel/cms-platform/pull/682) (cms-platform issue [#642](https://github.com/Adam-S-Daniel/cms-platform/issues/642), closed by it)
fixes four surfaces that assumed every open editorial PR has its own `preview-pr<N>` host. A draft saved on a preview admin opens a PR into the preview's own branch (label `cms/preview-only`), and `deploy-preview.yml`'s caller builds only PRs into the default branch, so that PR never gets a host or a `deploy/preview` status. Preview-only is the label, or a base that is not the default branch (the same rule as `publish-progress.js`'s `previewOnly`).
`live-url-banner.js`: a preview-only PR keeps the configured publication URL, which is the preview this admin is bound to, on all three lookup paths (the poller snapshot, the Posts list cache and the banner's own `/pulls` lookup). `native-preview-href.js`: when the poller reports the open entry's PR as preview-only, Decap's `RefreshPreviewButton` ("Check for Preview", which would wait forever for a status nothing sets) is hidden with CSS, never removed from the DOM, and a "Use Live Preview" link takes its place when the floating Live Preview link is on offer for that collection; any other entry gets the button back.
`posts-list-enhance.js`: the "published ↗" links use `CMSHostname.destinationOrigin`, so they point at the preview on a preview admin and at production on production, and a preview-only draft gets a pointer to Live Preview instead of a dead host. On a preview admin (served branch not `CMS_PRODUCTION_BRANCH`) the freshness line reads the `preview-pr-<N>` deployment of the open PR whose head is the served branch, with one extra `/pulls?head=` call (`cache: "no-cache"`), and says the status is unknown when that PR cannot be found instead of reporting production. `publishingSummaryHTML(null)` no longer says "Sign in to see publishing details" to a signed-in editor: "Sign in" shows only without a token, a read in flight shows "Loading publishing details…", and no deployment found shows "update status unknown".
`docs/PUBLISHING-UX.md` §3.5 describes it. 26 new tests: 6 in `e2e/live-url-banner-follows-poller.test.js`, 14 in the new `e2e/posts-list-preview-host.test.js` and 6 in the new `e2e/check-for-preview-preview-only.test.js` (the two new files are in `PLATFORM_META_SPECS`). Not run against a real preview host: where the pointer lands in the toolbar and the `preview-pr-<N>` deployment read are unverified, and the trigger of the old false "Sign in" is a hypothesis that was not reproduced.
Control names. [#770](https://github.com/Adam-S-Daniel/cms-platform/pull/770) (no issue; keyboard and screen-reader UX round 3 findings F2 names, F4 and K11b)
extends `theme/admin/list-row-affordance.js`, already loaded by the three admin shells, so no shell, bundle or load-order change. Decap's icon-only list controls reached a screen reader with no name, or the same name on every row. Each list row's controls are now named from the row's position among its siblings and the summary Decap shows (shortened to 60 characters): `Expand or collapse item 2 (Beta)`, `Move item 2 (Beta)`, `Delete item 2 (Beta)`; a nested list's rows take their own position. The editor's Back link has its arrow and save badge `aria-hidden` and its name is Decap's own `Writing in Pages collection` led by `Back to ` (Decap 3.15.1 has no string that says the link goes back; `BACK_PREFIX = "Back to "` is the only invented copy and `""` would restore Decap's words). The Rich Text / Markdown switch becomes `Edit Content as Markdown` and the body textbox `Content`, from the field's own label. A name Decap sets itself is never overwritten (only a control with no `aria-label`, or one this shim wrote, is renamed), and the observer now watches text so a name follows the summary as the editor types.
Not changed: the delete-without-confirm half of F2 (owner decision), keyboard reordering (F3) and a separate polite status for the "Changes saved" badge, which a screen reader no longer hears from the Back link. New `e2e/list-row-affordance.test.js` (22 tests, in `PLATFORM_META_SPECS`) and `e2e/cms-control-names.spec.js` (`@admin-read`, real Decap 3.15.1 by accessible name, 2 tests).
Docs. [#782](https://github.com/Adam-S-Daniel/cms-platform/pull/782) refreshes `docs/ADMIN-AUTH-SECURITY.md` (docs only; no behavior change; no closing keyword on issues [#516](https://github.com/Adam-S-Daniel/cms-platform/issues/516), [#517](https://github.com/Adam-S-Daniel/cms-platform/issues/517) or [#515](https://github.com/Adam-S-Daniel/cms-platform/issues/515), which stay as they were). The #515 row now says the security headers are deployed and enforced on both sites, the #516 row says `read:user` has been the platform default since #548 (the live proxies' `GITHUB_SCOPE` is unverified), the #517 row says the opt-in shipped in #549 and no site has taken it, and the `sanitize_preview` default is corrected from `false` to `true` (Decap 3.15.1's own source), with the residual that the default belongs to Decap and is neither pinned nor tested here.
Consumer effect. Nothing in the range touches a reusable-workflow input, the proxy or `infrastructure/`, so this is a bump with no consumer-side edit, no proxy redeploy and no bootstrap redeploy. Both behavior changes reach a site's `/admin` once its `cms-platform-theme` gem tag names v0.1.153; neither site overrides anything under `admin/` except `collections.site.yml`. #782 reaches nobody.
adamdaniel.ai keeps the base posts, pages and projects collections (no `base_collections` setting) and adds Tools. #682 reaches it fully: its Posts list links and freshness line follow the admin's host, and the "View page on" banner (posts, pages, projects, tags and tools are the routable collections) and "Check for Preview" change on a preview admin. A "Use Live Preview" pointer appears only for posts, pages and projects, so a preview-only Tool draft has the button hidden and no pointer. #770 changes the Back link's name on every entry and the Markdown switch and body textbox names on the posts, pages, projects and Tools bodies, plus the row names of its list widgets (posts' Tags and projects' Images; whether a simple string list renders rows that the shim names was not checked).
On jodidaniel.com most of it does nothing visible. Its `cms.base_collections: []` drops the base Posts collection, so the Posts list links and freshness line (#682, gated to `#/collections/posts`) have no surface, and none of its collections is routable, so the "View page on" banner is not offered. It has `editor.preview: false` on every collection and no Live Preview offer, so if Decap renders "Check for Preview" for a preview-only draft there, the button is hidden with no pointer in its place; whether Decap renders it for these collections was not checked in a browser. From #770 it gets the Back link name on every entry and row names for its list widgets (About's Bio Paragraphs and In-Page Nav Links, Contact Links, Site Settings' Other Names and Other Profile Pages); it has no Markdown widget, so the switch and body textbox names do not apply.

**v0.1.152 — A merge onto a preview host reads Live once its deployment lands, Publish and the admin's shims keep working in a hidden tab, a Decap draft's preview builds its own unpublished entry, the "View page on" banner covers the Tools collection, the post hero reserves its box before the image loads, the media picker hides the preview-media sentinel and the delete confirm names the file, the phone's eye opens a full-width preview, and the Posts list opens newest first with one status chip.**
Eleven changes since v0.1.151: ten reviewed PRs (eight shipped behavior, two test-only), each merged with an `Independent review: CLEAN` stamp equal to the PR head, and one Dependabot security bump to the e2e harness's lockfile, auto-merged without a stamp.
Apart from the pins, the change is `theme/` (admin shims, CSS and configs, the public `post.html` and `preview.html` layouts, one line of `main.css` and a new Jekyll hook under `lib/`), `e2e/`, one reusable workflow with its README, and one `docs/` file, `docs/PUBLISHING-UX.md` (`git diff --stat v0.1.151 origin/main` is 48 files, 3,143 insertions and 111 deletions: 26 under `theme/`, 19 under `e2e/`, 2 under `.github/workflows/` and that one; ten are new files, `theme/admin/hide-fixture-media.js`, `theme/admin/mobile-preview-toggle.js`, `theme/lib/cms-platform-theme/featured_image_dimensions.rb`, `theme/spec/featured_image_dimensions_test.rb` and six `e2e/*.test.js` files):
no `infrastructure/`, `oauth-proxy/`, `scaffold/`, `scripts/`, `skills/` or `examples/` file changed. `.github/workflows/deploy-preview.yml` did change (one build step, #679), but no `workflow_call` input, secret or output moved.
Going live on a preview. [#685](https://github.com/Adam-S-Daniel/cms-platform/pull/685) (cms-platform issue [#643](https://github.com/Adam-S-Daniel/cms-platform/issues/643))
teaches the merge watch in `theme/admin/publish-progress.js` to finish on a preview host. When a merge's base is a preview branch it finds that preview's open PR (`/pulls?state=open&head=<owner>:<baseRef>`), reads `deployments?environment=preview-pr-<N>` (the name `deploy-preview.yml` registers and `deploy-status-pill.js` reads) and shows Live on `CMSHostname.destination()` once a deployment covering the merge succeeds (its sha equals the merge commit, or it was created after it). A failed PR lookup leaves "Going live". Before this nothing read that deployment, so the bar said "Going live" for the whole 30-minute watch.
Two fixes in `entry-status-model.js` apply to every publish, production included: the all-checks-passed state is its own sentence ("Both automatic safety checks passed; now putting it live", "The automatic safety check passed…", "All N automatic safety checks passed…") instead of "It is waiting for all 2 automatic safety checks passed", and the countdown rounds up and never goes back up (after a merge it is capped by a new `checksStartedAt` fact, the start of the oldest check run on the merged head), so "longer than usual" no longer shows 30 seconds after a merge.
`docs/PUBLISHING-UX.md` §3.6 now says a preview merge finishes once `preview-pr-<N>` covers it. 13 new or extended tests in `e2e/entry-status-model-progress.test.js` and `e2e/publish-progress-post-merge.test.js`. Not run against a live preview publish, so the real deploy timing and the bar flipping in a browser are unverified.
Hidden tab. [#686](https://github.com/Adam-S-Daniel/cms-platform/pull/686) (cms-platform issue [#644](https://github.com/Adam-S-Daniel/cms-platform/issues/644))
changes `tick(requested)` in `publish-progress.js` to skip a hidden tab only when the call is not a `refresh()`, and `refresh()` now calls `tick(true)`; the interval, `hashchange` and `visibilitychange` ticks still honor the guard, so the background budget is unchanged. Before, every re-read `doPublish` asked for was skipped, so an editor who pressed Publish and switched to the Live Preview tab (the `/preview/` page) never got a PR number and read "press Publish once more" with no Publish control on screen.
New `showDecapPublish()` in `publish-button.js` hands Decap's own Publish back on that error when none of our buttons is showing (never one-door's Status control, which carries the same marker), and the steady-state branch that re-hid Decap's control 500 ms later now re-hides it only for plans that show a replacement (`busy`, `disabled`, `confirm`, `publish`). The five shims that coalesce on `requestAnimationFrame`, which never fires in a hidden tab (`native-preview-href.js`, `live-url-banner.js`, `posts-list-enhance.js`, `one-door-publish.js`, `collection-controls-trim.js`), run their pass with `setTimeout(run, 0)` while `document.hidden`; a visible tab is unchanged. The busy note names `CMSHostname.destination()` instead of production while facts are null.
New `e2e/admin-hidden-tab.test.js` (21 tests, registered in `PLATFORM_META_SPECS`) with `document.hidden` stubbed in vm sandboxes; nothing was run in a real background tab, where Chrome slows timers, so the retry timing there is unmeasured.
Draft previews. [#679](https://github.com/Adam-S-Daniel/cms-platform/pull/679) (cms-platform issue [#637](https://github.com/Adam-S-Daniel/cms-platform/issues/637))
changes the "Build Jekyll (preview mode)" step of the reusable `.github/workflows/deploy-preview.yml` to run `jekyll build --unpublished` when the PR's head ref is a Decap editorial branch (`cms/*`, so the `cms_slug` step's output, bound through `env:` as `CMS_SLUG`, is non-empty). A new post's Published toggle defaults to off, and without the flag Jekyll dropped it, so the draft's own `preview-pr<N>.<apex>/blog/<slug>/` returned 404. Every other PR's preview and production (`deploy-production.yml`, `site-verify.yml`, which a new test pins to never pass the flag) keep Jekyll's default, because the preview-env loops `cms-unpublish-republish-preview` and `cms-publish-loop-prod-mutate-preview` assert that a `published: false` fixture 4xxs on their non-`cms/*` parent PR's preview; a code PR that adds a `published: false` post still will not show it.
Side effect on a `cms/*` preview: every `published: false` entry already on the base branch builds too and shows in that preview's listing, feed, sitemap and tag pages (`e2e-` slug posts stay out of those through `exclude_e2e_posts.rb` but their own pages are served). Preview responses already carry `X-Robots-Tag: noindex, nofollow`. New `e2e/deploy-preview-unpublished.test.js` (5 tests), the env-binding count in `e2e/deploy-preview-cms-slug.test.js` went from 6 to 7, and `.github/workflows/README.md` documents it. Checked with a real Jekyll build on a throwaway site, not with a preview deploy. The admin's own wording still calls a hidden draft unbuilt ("is built nowhere", "Not yet published."); that is a separate decision.
Tools collection. [#693](https://github.com/Adam-S-Daniel/cms-platform/pull/693) (cms-platform issue [#677](https://github.com/Adam-S-Daniel/cms-platform/issues/677))
adds `tools` to `ROUTABLE_COLLECTIONS` and the path map in `theme/admin/live-url-derive.js` (`/tools/<slug>/`, from the `slug` field, then the slugified title; adamdaniel.ai's seam has `preview_path: /tools/{{slug}}/` and `_config.yml` the permalink `/tools/:slug/`), so the "View page on site" banner shows for a Tool entry. The floating Live Preview button is unchanged: `PREVIEWABLE_COLLECTIONS` in `theme/admin/index.html` is still posts, pages and projects, and `/preview/` has no tools template, so a Tool entry gets no Live Preview button (the PR text says it does; the code does not). `e2e/live-url-derive-routable.test.js` covers the slug field winning over the title, the empty-slug fallback and `tools` in the access-origin by site-URL matrix.
Post hero size. [#696](https://github.com/Adam-S-Daniel/cms-platform/pull/696) (cms-platform issue [#688](https://github.com/Adam-S-Daniel/cms-platform/issues/688))
adds `theme/lib/cms-platform-theme/featured_image_dimensions.rb` (`:site, :post_read`, required from `cms-platform-theme.rb`). For each page or document with a `featured_image` it leaves `featured_image_width` and `featured_image_height` both set to positive integers or both unset: front matter when both are valid, else the local image file's header (PNG, GIF, WebP VP8, VP8L and VP8X, and JPEG's first SOF with the sides swapped for EXIF orientation 5 to 8; stdlib only, no new gem), else neither (a CDN or other-host URL, a missing file, a path that escapes the root).
`theme/_layouts/post.html` now emits `width` and `height` on the hero `<img>` only when both are known, and always `decoding="async"` (no `loading` attribute, so the hero stays eager). `.featured-image` gets `height: auto` in `theme/assets/css/main.css`, so the attributes set only the aspect ratio and the hero renders as before minus the layout shift; without it the `height` attribute would pin the box at the file's pixel height and `object-fit: cover` would crop. `theme/_layouts/preview.html` gets a static `decoding="async"` and a `setHeroSize()` that mirrors the entry's front-matter keys (a draft upload has no file header to read). No Decap field was added.
`theme/spec/featured_image_dimensions_test.rb` (6 runs, 101 assertions) covers the formats, EXIF orientation, path resolution, the front-matter override, partial front matter and the rendered `post.html` with and without dimensions. Layout shift was not measured in a browser.
Fixture media. [#710](https://github.com/Adam-S-Daniel/cms-platform/pull/710) (part of cms-platform issue [#652](https://github.com/Adam-S-Daniel/cms-platform/issues/652), which stays open)
adds the deferred shim `theme/admin/hide-fixture-media.js` (loaded in `index.html`, `index-local.html` and `index-test.html`), which hides media-library and picker cards whose file name starts with `e2e-preview-`, re-evaluated on every pass in both directions because Decap's grid is virtualized. The file stays on disk: `assets/images/uploads/e2e-preview-media-probe.png` is a required sentinel (`scaffold/create-site.js` seeds it, `checkMediaProbeSentinel` requires it, `preview-media-resolves.spec.js` fetches it). The prefix is `e2e-preview-`, not `e2e-`, because `cms-media-roundtrip.spec.js` uploads `e2e-media-roundtrip-*.png` and must still see it.
`confirm-wrap-local-backup.js` (still the only `window.confirm` wrap) rewrites Decap's "delete selected media" confirm to `Permanently delete “<name>” from <destination>? This removes it from the live site now, even if you are editing a draft, and it cannot be undone.`, falling back to "the selected file" when the card is no longer on screen. The issue's second item, removing the asset from consumer sites, is deliberately not done because it is the sentinel. New `e2e/hide-fixture-media.test.js` (8 tests) and 4 new tests in `e2e/confirm-wrap-local-backup.test.js`; nothing was run in a real browser against Decap, and the card selectors come from reading the decap-cms 3.15.1 bundle.
Phone preview. [#691](https://github.com/Adam-S-Daniel/cms-platform/pull/691) (cms-platform issue [#645](https://github.com/Adam-S-Daniel/cms-platform/issues/645))
adds the shim `theme/admin/mobile-preview-toggle.js` (deferred, right after `preview-pane.js` in the three shells) and rule 13 in `theme/admin/admin-mobile.css`. Below 768px rule 4 hides `.SplitPane .Pane2`, so Decap's eye ("Toggle preview") changed nothing visible. Now the eye switches between the form and a full-width preview with a "Back to editing" bar, through a `cms-mobile-preview` class on `<html>` that is set only while Decap really has the preview pane mounted. With Decap's preview on (the default) the shim takes the tap and leaves Decap's state and `cms.preview-visible` alone; with a stored `false` the tap goes through to Decap and a MutationObserver enters the preview once the pane mounts; the class drops on unmount and on `hashchange`; above 768px the shim does nothing.
Two new `@admin-read` tests in `e2e/cms-mobile-layout.spec.js` (`webkit-iphone16` and `chromium-desktop-3k`) and the new `e2e/mobile-preview-toggle.test.js`. Not checked on a real iPhone; the eye still shows as active in the form view, and it is matched by its English `title`.
Posts list. [#707](https://github.com/Adam-S-Daniel/cms-platform/pull/707) (part of cms-platform issue [#650](https://github.com/Adam-S-Daniel/cms-platform/issues/650), which stays open)
changes `theme/admin/posts-list-enhance.js` to show one status per card (the " — DRAFT" and " — Scheduled" suffixes are stripped from the visible title, and a `published: false` entry with no open editorial PR reads "Draft" instead of "Live" plus "Hidden"), to render a `#cms-ple-empty` "No posts match" message when every card is a hidden test fixture, to give a live post with no open editorial PR its "published ↗" link on first paint, and to show the calendar day in the `date:` field's own offset (read through aliased `object(expression: "refs/heads/main:<path>")` blobs added to the existing GraphQL request).
`config.base.yml`, `config-local.base.yml` and `config-test.yml` list posts newest first with Decap 3.15.1's own array form, `sortable_fields: [{field: date, default_sort: desc}, title]`. The PR's first head wrote an object form, which Decap's schema rejects (`'collections[0].sortable_fields' must be array`) and broke the admin's load in `fixture-e2e`; `e2e/admin-config-sortable-fields-schema.test.js` (7 tests) now validates every shipped `sortable_fields` against that schema and `e2e/posts-list-status-dedupe.test.js` (13) pins the shape. A default sort makes Decap read every entry before showing the list.
Not done and still open on #650: Decap's own purple DRAFT and yellow IN REVIEW tags, merging Decap's "Filter by" with the shim's checkbox, filtering "Unpublished Entries", and the UTC rollover between a file name's date prefix and the front-matter date. The GraphQL blob read has not run against real GitHub.
Test-only. [#779](https://github.com/Adam-S-Daniel/cms-platform/pull/779) makes the phone toolbar height cases in `e2e/cms-mobile-layout.spec.js` wait until `native-preview-href.js` has hidden Decap's native "View Live" anchor before measuring (until then the anchor wraps the toolbar onto a third row, 104px instead of 88px, which a slow `webkit-iphone16` run measured). [#780](https://github.com/Adam-S-Daniel/cms-platform/pull/780) stops two admin specs racing the page: `e2e/cms-admin-toast-passthrough.spec.js` waits for react-toastify's enter animation to settle before hit-testing (the close button overshoots over the avatar for a few tens of ms), and `openList` in `e2e/cms-route-focus.spec.js` and `e2e/cms-admin-focus-ring.spec.js` reloads without the hash so `single-entry-collection-shortcut.js`'s 700 ms timer does not jump to the harness banner's entry. Both touch only `e2e/`, so nothing in them reaches a consumer. Dependabot's [#781](https://github.com/Adam-S-Daniel/cms-platform/pull/781) moves `proxy-addr` from 2.0.7 to 2.0.8 in `e2e/package-lock.json` (a dev dependency of the e2e harness), so it reaches no consumer either.
Consumer effect. Nothing in the range touches a reusable-workflow input, the proxy or `infrastructure/`, so this is a bump with no consumer-side edit, no proxy redeploy and no bootstrap redeploy. The admin changes (#685, #686, #710, #691, #707, #693) reach a site's `/admin` when its `cms-platform-theme` gem tag names v0.1.152; neither site overrides anything under `admin/` except `collections.site.yml`. #696 reaches public output through the same gem. #679 reaches a site only through its own `deploy-preview.yml` `uses:` pin (both sites' is `@v0.1.151` on `main` today), because a reusable workflow runs from the ref its caller names; the gem does not carry it.
adamdaniel.ai: #707 changes its Posts list (the base `posts` collection is kept; no `base_collections` setting) to newest first with one status chip. #693 adds the "View page on site" banner to its Tools collection (`admin/collections.site.yml`, `preview_path: /tools/{{slug}}/`; a Tool has no Published toggle, so the banner shows the live link); the Live Preview button still does not appear for a Tool. #696 changes the markup of the public post hero `<img>` on its three published posts with a local `featured_image` (`introducing-gha-bench` with `img_9581-vignette.webp`, the Thariq Shihipar quote with `800x800bb.webp`, the Codex auto-review post with `img_1309.jpeg`): each gains `width`, `height` and `decoding="async"`, read from the file (the PR measured 1460x716 and 1407x768 for the two photos; the 800x800 WebP header reads 800 by 800), and the CSS keeps the render as it was, so a human look at one post hero at 390px and at desktop width after the bump is the useful check. Its other posts have no `featured_image`, or an empty one, and get neither attribute. #679: its `cms/*` previews will also build `pages/about.md`, `pages/contact.md`, `projects/index.html` and the two `e2e-` canary posts, all `published: false`, and serve them at their own URLs (noindex). #685 and #686 change its Publish bar and shims; #710 hides `e2e-preview-media-probe.png` from its media picker and names the file in the delete confirm.
On jodidaniel.com most of the range does nothing visible. Its `cms.base_collections: []` drops the base Posts, Pages, Projects, Tags and e2e collections from `/admin`, so #707 (the Posts list and its `sortable_fields` live only in the base `posts` collection) and #693 (it has no `tools` collection, and its `media` is not a routable collection) have no surface there, and it has no `_posts`, no `featured_image` anywhere and no `post` layout, so #696's hook finds nothing and no public page's markup changes except `/preview/`, whose source gains `decoding="async"` and `setHeroSize()` for the hero in the Posts variant it never shows (`main.css` gains one `.featured-image` declaration that none of its pages use). Every collection it keeps sets `editor.preview: false`, so no preview pane mounts and #691's shim has nothing to act on. #679 changes nothing in its previews: no file in the repo is `published: false` and none of its admin collections has a Published field. What it does get: #685 and #686 (the publish bar, and Publish plus the shims in a hidden tab, on a feature-branch merge's preview deploy), and #710, since `e2e-preview-media-probe.png` sits in its `assets/images/uploads` next to `jodi-daniel.jpg`, so the sentinel leaves its picker and the delete confirm names the file.

**v0.1.151 — The admin's keyboard focus ring is visible on dark buttons and stays inside the sidebar links and every dropdown item (Publish now included), Decap's toasts no longer swallow taps on the phone and tablet toolbar, the tablet editor toolbar keeps the Back link to one line and the avatar on screen, and the public theme's FEATURED badge stays off the card title with small accent text lifted to AA contrast.**
Five changes since v0.1.150, each merged with an `Independent review: CLEAN` stamp equal to the PR head.
Apart from the pins, the change is `theme/` (admin CSS, the public `main.css` and two layouts), `e2e/` and one `docs/` file, `docs/ADMIN-DELIVERY.md` (`git diff --stat v0.1.150 origin/main` is 11 files, 900 insertions and 27 deletions: 4 under `theme/`, 6 under `e2e/` and that one; three are new files, `e2e/cms-admin-focus-ring.spec.js`, `e2e/cms-admin-toast-passthrough.spec.js` and `e2e/theme-featured-badge.test.js`):
no `.github/workflows/`, `infrastructure/`, `oauth-proxy/`, `scaffold/`, `scripts/`, `skills/` or `examples/` file changed, so no `workflow_call` interface moved.
Focus ring. [#773](https://github.com/Adam-S-Daniel/cms-platform/pull/773) (no cms-platform issue; UX round 3 package 9)
adds section 0 to `theme/admin/admin-mobile.css`, outside any `@media` block, so it applies at every width. Nothing in the admin styled `:focus-visible`, so buttons and links kept Chrome's default dark ring (computed `outline: rgb(16,16,16) auto`), all but invisible on the dark "+ Post" fill, and the collection sidebar links, exactly as wide as their `overflow: auto` list, had the outline cut off at both sides.
`#nc-root :is(button, a, [role="button"], [role="menuitem"], summary):focus-visible` now draws a white 2px outline with a `#1d4ed8` 4px shadow, and `#nc-root [class*="SidebarNavList"] a:focus-visible` draws the same two tones inside the link (blue outline with `outline-offset: -2px`, inset white shadow). `:focus-visible` only, so a mouse click looks as before. Text inputs, the standalone `reviews/` dashboards and Decap's modal portals outside `#nc-root` are not covered.
New real-Decap `e2e/cms-admin-focus-ring.spec.js` (4 tests), and a section in `docs/ADMIN-DELIVERY.md`.
Menu-item focus ring. [#776](https://github.com/Adam-S-Daniel/cms-platform/pull/776) (no cms-platform issue; UX round 4 package 2, the gap #773 left)
adds `#nc-root [role="menuitem"]:focus-visible` right after the sidebar rule: Decap's dropdown lists (Publish, Status, Account, Quick add, Filter, Add Component) are `overflow: hidden` with their items flush against the top and sides, so #773's outside ring was clipped and a keyboard-focused "Publish now" showed no ring. The rule draws the ring inside the item (blue 2px outline at `outline-offset: -2px`, inset white band); it has the same specificity as the general rule and must stay below it.
`cms-admin-focus-ring.spec.js` grows to 6 tests (a keyboard-opened Publish menu gets the inside ring; a mouse-opened one does not) and the `ADMIN-DELIVERY.md` section now covers menu items.
Toasts. [#775](https://github.com/Adam-S-Daniel/cms-platform/pull/775) (no cms-platform issue; UX round 4 package 6; related to [#658](https://github.com/Adam-S-Daniel/cms-platform/issues/658) item 2, which stays open)
appends a rule to `admin-mobile.css`, inside `@media (max-width: 1100px)`: Decap's react-toastify container (`position: fixed`, top right) gets `pointer-events: none` and its close button `pointer-events: auto`. Since #766 pins the phone toolbar to the top, the container sat exactly over Publish and the avatar for the 8 seconds a toast stays up, so the retry tap after a failed Publish landed on the toast.
Trade-off: at 1100px and below a toast closes only through its close button (a 14x19px corner) or the timer, and click-to-close and swipe-to-dismiss no longer fire. The never-auto-closing sign-out and backend-down toasts now close only through that button there. Above 1100px the toast still covers the avatar. `validation-feedback.js` is unaffected (it queries the toasts and calls `.click()`, with no hit test).
New `e2e/cms-admin-toast-passthrough.spec.js` (3 tests, real Decap at 390x844) and a section in `docs/ADMIN-DELIVERY.md`.
Tablet toolbar. [#777](https://github.com/Adam-S-Daniel/cms-platform/pull/777) (no cms-platform issue; UX round 4 package 7)
moves the Back-link truncation rules (`nowrap`, one-line ellipsis, `overflow: hidden` on the title block) from the `max-width: 600px` phone block of `admin-mobile.css` into a new `max-width: 1100px` block, declarations unchanged; the phone block keeps only the 44px `min-height`. At 820px, with no local-shell chip, the Back link wrapped to four clipped lines and a long collection label ("Accomplishments") made the toolbar 840px wide in an 820px viewport, cutting off the avatar.
A second block at 601 to 1100px lets the local-mode "saves to your working copy" chip shrink (`min-width: 0`, `max-width: 9rem`, ellipsis); the deploy pills are left alone. After, at 820px, the title and saved-state line are one line each (the title reads "Writing in Ac...", the saved state "CHANGES S...", though the accessible name is still the full title), `scrollWidth <= clientWidth` and the avatar is inside the viewport. Not done: wrapping the chip below the buttons at tablet width.
Four new tablet cases in `e2e/cms-mobile-layout.spec.js` (a "tablet toolbar (820px)" describe) and a reworked truncation test in `admin-mobile-clearance-lint.test.js`.
Featured badge. [#774](https://github.com/Adam-S-Daniel/cms-platform/pull/774) (no cms-platform issue; UX round 4 package 3)
changes the public theme. `theme/assets/css/main.css` gets a token `--accent-text: #5a82ff` (5.85:1 on `--bg-0`, 5.60:1 on `--bg-1`, 5.22:1 on `--bg-2`; `--accent` `#285aff` is 3.68:1 on `--bg-1`, under the 4.5:1 AA floor for 12px text) used for `.featured-badge`, `.project-tech`, and the Featured pill in `theme/_layouts/project.html` and `theme/_layouts/preview.html`; `--accent` stays on every border, outline and large shape.
The same file gets `.featured-badge ~ .project-card-inner > :first-child { padding-right: 5.25rem; overflow-wrap: break-word; }`, so at 320px the first line of a card no longer runs under the absolutely positioned badge (the h3 in a `tools/index.html`-shaped card, the `.project-tech` line in a projects-shaped one). No markup changed, and a card without a badge is untouched.
New `e2e/theme-featured-badge.test.js` (15 tests, a static fixture with the theme's real `main.css`), registered in `PLATFORM_META_SPECS` in `e2e/playwright.config.js`, because it reads `theme/` source that a consumer lacks.
Consumer effect. Nothing in the range touches a workflow, a reusable-workflow input, the proxy or `infrastructure/`, so this is a bump only, with no consumer-side edit, no proxy redeploy and no bootstrap redeploy. The admin changes (#773, #775, #776, #777) reach the `/admin` of both sites when their `cms-platform-theme` gem tag names v0.1.151; neither site overrides anything under `admin/` except `collections.site.yml`, and no public page loads `admin-mobile.css`.
#774 changes public output on adamdaniel.ai in exactly one place: `/tools/`, where the Claude Memory Map card (`_tools/claude-memory-map.md` is the only tool and has `featured: true`) gets a lighter blue FEATURED badge (`#285aff` to `#5a82ff`) and, because the badge precedes `.project-card-inner` in `tools/index.html`, a right padding on the title that makes a narrow title wrap short of the badge. A human look at `/tools/` at 320px after adamdaniel.ai bumps is the useful check; no visual diff was measured outside the PR's own screenshots. The other places the change reaches are not rendered there: the `projects` collection is `output: false`, `projects/index.html` is `published: false`, the home page's Featured Projects section is inside a comment, and adamdaniel.ai's own `_layouts/tool.html` carries no accent text. The new `:root` token is also defined (unused) on every default-layout page. In adamdaniel.ai's admin (no `base_collections` setting, so the base `projects` collection is kept) the Live Preview tab (`/preview/?collection=projects`, which `preview.html`'s inline script fills on each Save) of a Projects entry shows the technology line as `.project-tech` and, for a featured entry, the Featured pill, both in the lighter blue (`#5a82ff`); the Decap side pane (`theme/admin/preview-pane.js`) shows only the technology line.
On jodidaniel.com nothing from #774 is visible: its `home` and `media` layouts load only `jodidaniel.css`, no file of its own uses `featured-badge`, `project-tech` or `--accent-text`, and its `main.css` pages are `404.html` (none of the changed rules) and `/preview/`, which carries the changed markup (`.project-tech` and the Featured pill) only in its hidden Projects variant. Its admin hides the base Projects collection (`cms.base_collections: []` is a keep-list, so `projects` is dropped), and every collection it keeps sets `preview: false`, so neither preview of a Projects entry is reachable there.

**v0.1.150 — The admin restores keyboard focus after a route change, Save or Delete and gets a skip link, a blocked Publish pressed by keyboard is reported and focuses the bad field, the phone admin's Live Preview button and toolbar stop covering the form, the "View page on" banner links the slug Jekyll serves, the Tags box lets other shims see its keystroke, and the public theme keeps focus clear of the sticky header, drops an empty nav landmark and spells LinkedIn and GitHub.**
Seven changes since v0.1.149, each merged with an `Independent review: CLEAN` stamp equal to the PR head.
Apart from the pins, the change is `theme/` (admin shims, shells and CSS, plus the public header, footer and `main.css`), `e2e/` and two `docs/` files, `docs/ADMIN-DELIVERY.md` and `docs/PUBLISHING-UX.md` (`git diff --stat v0.1.149 origin/main` is 27 files, 2,258 insertions and 44 deletions: 12 under `theme/`, 13 under `e2e/` and those two; three are new files, `theme/admin/route-focus.js`, `e2e/route-focus.test.js` and `e2e/cms-route-focus.spec.js`):
no `.github/workflows/`, `infrastructure/`, `oauth-proxy/`, `scaffold/`, `scripts/`, `skills/` or `examples/` file changed, so no `workflow_call` interface moved.
Tags box. [#764](https://github.com/Adam-S-Daniel/cms-platform/pull/764) (for [#762](https://github.com/Adam-S-Daniel/cms-platform/issues/762))
changes `theme/admin/tags-input.js` `onInput` from `stopImmediatePropagation()` to `stopPropagation()`. The shim holds a typed trailing space (#756) by stopping the `input` event before Decap's trim runs, but it listens on `document` in the capture phase,
and so do `live-url-banner.js` and `autosave-on-hide.js`, which the immediate stop cut off from the keystroke. The event still never reaches Decap's React root, so the held space behaves as before; later `document` listeners now see it.
One new real-Decap test in `cms-tags-input.spec.js` (a later listener sees every `input`, including the one ending in the held space, and the box still saves `field notes`) and two new unit tests in `tags-suggest.test.js`.
Phone Live Preview button. [#765](https://github.com/Adam-S-Daniel/cms-platform/pull/765) (part of [#757](https://github.com/Adam-S-Daniel/cms-platform/issues/757), item 1 only; item 2, the tag-page nav highlight, is not in this release and #757 stays open)
adds rule 12 to `theme/admin/admin-mobile.css`, inside the existing `max-width: 768px` block: on a phone `#live-preview-link` becomes a 44px round icon button (its text is visually hidden in a new `<span class="floating-link-label">` in `index.html` and `index-local.html`, so the accessible name stays "Live Preview")
and is `visibility: hidden` while a text field has focus, through `body:has(...)`. Before, the roughly 135 by 37px pill covered the Markdown / Rich Text toggle while scrolling. Desktop is untouched. Two new browser tests in `cms-mobile-layout.spec.js`, one per shell, at 390x844.
Phone toolbar. [#766](https://github.com/Adam-S-Daniel/cms-platform/pull/766) (part of [#731](https://github.com/Adam-S-Daniel/cms-platform/issues/731); the issue stays open, because the toolbar is two rows and not the one row it asks for)
changes the `max-width: 600px` block of `theme/admin/admin-mobile.css`: the title and status are one ellipsized line, the back link, Save, Published, Delete and avatar are 44px targets, and the local-mode "saves to your working copy" chip and the deploy pills drop to their own line under the buttons (`order: 3 !important`, since they set `order` inline).
By the PR's Chromium measurements at 390x844 the local-shell toolbar for "Media Items" goes from 169.8px (title in 4 to 5 lines, overlapping the avatar) to 115.4px, and the production shell from 94px to 88px. Not done: at 360px Delete still wraps to a second line, the local shell keeps a thin third line for the chip, and the production shell's `#cms-publish-state` bar is still not sticky.
Three new browser tests in `cms-mobile-layout.spec.js` ("Posts" at 390px, "Media Items" at 390px and 320px) and three new tests in `admin-mobile-clearance-lint.test.js`.
Slug banner. [#767](https://github.com/Adam-S-Daniel/cms-platform/pull/767) (no cms-platform issue)
changes `theme/admin/live-url-derive.js` `compute()` from `explicitSlug || slugify(fallback)` to `slugify(explicitSlug) || slugify(fallback)`. Jekyll 4.4.1 runs a front-matter `slug` through `Utils.slugify` for the `:slug` permalink placeholder, so a typed `Bad Slug!` made the "View page on" banner link `/blog/Bad Slug!/` (a 404) while the site serves `/blog/bad-slug/`.
`e2e/jekyll-slugify-golden.json` gains 16 cases (42 to 58), generated with Jekyll's own `Utils.slugify`, and `live-url-derive-routable.test.js` gains four tests. A slug of only punctuation (`!!!`) still falls back to the title URL although Jekyll serves `/blog//`; left as is.
Public theme accessibility. [#768](https://github.com/Adam-S-Daniel/cms-platform/pull/768) (no cms-platform issue)
changes three things in the public theme. `theme/assets/css/main.css` gets `--site-header-offset: 4.5rem` and `html { scroll-padding-top: var(--site-header-offset) }`, so a focus-driven scroll or a `#fragment` jump no longer leaves the target under the sticky header.
`theme/_includes/header.html` renders the whole `<nav aria-label="Main navigation">` only when the site has a `/blog/` page, so a site without one no longer ships an empty landmark. `theme/_includes/footer.html` labels the `linkedin` and `github` profile keys `LinkedIn` and `GitHub` (any other key keeps `capitalize`; the keys in site data are unchanged).
Two new browser tests in `public-a11y-polish.spec.js` (390x844) and, in `theme/spec/public_a11y_polish_build_test.rb` (real Jekyll build), two new tests plus an extended footer assertion.
Keyboard Publish. [#769](https://github.com/Adam-S-Daniel/cms-platform/pull/769) (no cms-platform issue; follows #750)
changes `theme/admin/validation-feedback.js`. It listened only for `click`, but the Publish dropdown's items (react-aria-menubutton) select on `keydown`, so Enter or Space on "Publish now" with an invalid field showed no toast and left focus on the Publish button. A capture-phase `keydown` listener now treats Enter or Space on a Save or Publish menu item as the same attempt (a real `<button>` is skipped, since its Enter already fires a click; a held key is ignored),
and `report()` moves focus to the first control in the first failing field, after a collapsed list row is opened. Focus moves only for a trusted event, so `autosave-on-hide.js`'s scripted click still toasts but never pulls focus out of the field being typed in.
21 new unit tests in `validation-feedback.test.js` (31 to 52), new real-Decap tests in `cms-validation-feedback.spec.js` and `docs/PUBLISHING-UX.md` section 2.11 extended. The production shell is unchanged: its `publish-button.js` already routes Enter and Space, and under `editorial_workflow` an invalid edit cannot reach Publish.
Route focus. [#771](https://github.com/Adam-S-Daniel/cms-platform/pull/771) (no cms-platform issue)
adds `theme/admin/route-focus.js`, loaded deferred after `decap-cms.js` in `index.html`, `index-local.html` and `index-test.html`. Decap unmounts the focused element on Enter on a list entry, Back, Save, Delete and a list row's remove button, so focus fell to `<body>`. The shim adds a "Skip to content" link as the first child of `<body>` (visible only while focused, never followed, so the hash Decap routes on is not changed)
and, only while focus is on `<body>`, moves it after a `hashchange` or a trusted click that removed or disabled its control: to `main h1` (else `main`) on a list page, the first field on a new entry, the toolbar Back link on an existing one. It waits six animation frames after a click so `validation-feedback.js` lands first, and a key or pointer press cancels a pending move.
The selectors are Emotion class substrings from Decap 3.15.1, so a renamed class makes the shim a silent no-op. New `route-focus.test.js` (21 tests, in `PLATFORM_META_SPECS`), five real-Decap tests in `cms-route-focus.spec.js`, three load-order tests in `admin-shim-load-order.test.js` (one per shell) and a section in `docs/ADMIN-DELIVERY.md`.
Delete and a list row's remove button are covered only by the unit tests, and the production shell `index.html` was not driven live.
Consumer effect. The admin changes (#764, #765, #766, #767, #769, #771) reach both sites with their next bump, when the `cms-platform-theme` gem tag names v0.1.150: the shims and shells load in the `/admin` of both. #768 changes public theme output and no one measured a visual diff:
the `main.css` rule moves no box, and the footer spelling changes visible text only where a site sets `cross_post.profiles` keys `linkedin` or `github`. adamdaniel.ai sets `cross_post.profiles.linkedin` and does not override `_includes/footer.html`, so every default-layout page's footer link changes from "Linkedin" to "LinkedIn" and the bump PR's `visual-regression` run will show that text diff. adamdaniel.ai overrides `_includes/header.html`, so the nav change does not reach it;
jodidaniel.com has no `/blog/`, so its theme-layout pages (the 404 and `/preview/`) lose an empty landmark, and its `home` and `media` layouts load only `jodidaniel.css`, so `main.css` does not touch them. Bump only, no consumer-side edit:
no reusable workflow, composite, `oauth-proxy/lambda.py` or `infrastructure/` file changed, so no proxy redeploy and no bootstrap redeploy.

**v0.1.149 — The admin's validation toast stays off the field it names and says which list row failed, only the stale "missed a required field" toast is closed, the Tags box keeps a trailing space and separates an applied suggestion, long URLs and identifiers in post text wrap instead of widening the page, and tags that differ only in case merge into one tag.**
Five changes since v0.1.148, each merged with an `Independent review: CLEAN` stamp equal to the PR head.
Apart from the pins, the change is `theme/` (admin shims, `main.css`, the tag layouts and the `cms-platform-theme` gem's tag generator), `e2e/` and one `docs/` file, `docs/PUBLISHING-UX.md` (`git diff --stat v0.1.148 origin/main` is 22 files: 12 under `theme/`, 9 under `e2e/` and that one):
no `.github/workflows/`, `infrastructure/`, `oauth-proxy/`, `scaffold/`, `scripts/`, `skills/` or `examples/` file changed, so no `workflow_call` interface moved.
Validation toast. [#751](https://github.com/Adam-S-Daniel/cms-platform/pull/751) (for [#750](https://github.com/Adam-S-Daniel/cms-platform/issues/750), closed by it)
edits `theme/admin/validation-feedback.js`. The toast now takes the screen edge the failing field is not near, has `pointer-events: none` except its Dismiss button
(it covered the field it named and blocked clicks for 10 s), leads with the list row (`Not saved yet. Item 2 (Beta): URL: ...`, a collapsed row opened through its own toggle),
and ignores a Decap toast that was already up before the click. That last part is the cause of "missed a required field" on a format error: Decap raises that toast only
for a presence error, and the one the tester saw was left over from an earlier empty Publish, so the shim had stood down. A leftover error toast is closed when the shim shows its own.
Unit tests go from 13 to 24, three more real-Decap browser tests, `docs/PUBLISHING-UX.md` section 2.11.
Stale-toast scope. [#758](https://github.com/Adam-S-Daniel/cms-platform/pull/758) (for [#752](https://github.com/Adam-S-Daniel/cms-platform/issues/752), closed by it)
narrows #751's cleanup in the same file: only a stale "missed a required field" toast is closed, matched against that string in every locale Decap ships, the page `lang`
and the browser languages, so "logged out" and "backend unavailable" toasts survive. A toast in a locale it cannot read stays open. The Dismiss button is at least 24 px
(44 px under `(pointer: coarse)`) with an `aria-hidden` glyph, and on a phone the toast is full width inside its margins instead of about half the screen. Unit tests go from 24 to 31, plus browser tests.
Long strings. [#759](https://github.com/Adam-S-Daniel/cms-platform/pull/759) (for [#753](https://github.com/Adam-S-Daniel/cms-platform/issues/753), closed by it)
changes the public theme: `theme/assets/css/main.css` gives `.post-content`, `.post-excerpt` and `:not(pre) > code` `overflow-wrap: break-word`, so a long URL or identifier
no longer widens the page (about 1660px at a 1440px viewport, about 1330px at 390px). It is `break-word`, not `anywhere`, because `anywhere` lowers min-content size
and broke table cells mid-word; `pre` keeps its horizontal scroll. New `theme-overflow-wrap-css.test.js` (6 tests, in `PLATFORM_META_SPECS`).
Tag case. [#760](https://github.com/Adam-S-Daniel/cms-platform/pull/760) (for [#754](https://github.com/Adam-S-Daniel/cms-platform/issues/754), closed by it)
changes the theme's tag generation: `theme/lib/cms-platform-theme/auto_tag_pages.rb` and `tag_feeds.rb` group spellings by slug, so `quotes` and `Quotes` give one `site.all_tags` row
(count is posts, a post with both spellings counts once), one tag page and one feed. The display name is the `_tags/` entry's name, else the spelling most posts use, a tie going to the one seen first.
The generator builds `site.tag_posts_by_slug` once and `theme/_layouts/tag.html` and `atom_feed.xml` do one lookup (slugifying every post's tags per tag page made a 2,000-post, 300-tag build 4x slower).
Before, both spellings minted a page at one URL, the later overwriting the earlier, and the archive dropped the other spelling's posts. New `tag_case_variants_build_test.rb` (real Jekyll build, 9 tests),
extended `auto_tag_pages_test.rb` and `tag_feeds_test.rb`, `duplicateTagSlugs` in `e2e/content-fixtures.js` (which ships to consumers) and a card-count assertion in `tags.spec.js`.
Tags box. [#761](https://github.com/Adam-S-Daniel/cms-platform/pull/761) (for [#756](https://github.com/Adam-S-Daniel/cms-platform/issues/756), closed by it)
follows up #746 in `theme/admin/tags-input.js`: Decap's list widget trims the box on every keystroke, so a space typed at the end of a tag was swallowed (`Field Notes` became `FieldNotes`);
the shim now holds a single trailing space after a letter. An applied suggestion ends in `, ` and the box's trailing separator is trimmed on focus-out through the box, so Save no longer stores an empty second tag.
Chips are at least 44px under `(pointer: coarse)`. Unit tests in `tags-suggest.test.js` and seven more real-Decap tests in `cms-tags-input.spec.js`.
Consumer effect. The admin changes (#751, #758, #761) reach both sites with their next bump, when the `cms-platform-theme` gem tag names v0.1.149: the shims load in the `/admin` shells of both.
#759 and #760 change public theme output, but reviewers measured no visual diff on adamdaniel.ai: 11 pages at 3 widths came out byte-identical apart from `/`, whose diffs match a main-vs-main control, and the tag pages are unchanged for its single tag.
jodidaniel.com is unaffected by the theme changes: it loads no `main.css` and has no blog or tags. Tag feeds and URLs are unchanged. Bump only, no consumer-side edit:
no reusable workflow, composite, `oauth-proxy/lambda.py` or `infrastructure/` file changed, so no proxy redeploy and no bootstrap redeploy.

**v0.1.148 — Cancelling the admin's leave prompt on browser Back keeps the editor and the address bar in sync, the Tags box offers existing tags and warns on near-duplicates, the public theme gets a visible current-page nav state, a tighter hero gap and fuller tag pages, and the phone admin toolbar sticks and the date field fits.**
Four changes since v0.1.147, each merged with an `Independent review: CLEAN` stamp equal to the PR head.
Only `theme/` and `e2e/` changed apart from the pins (`git diff --stat v0.1.147 origin/main` is 16 files: eight under `theme/` and eight under `e2e/`):
no `.github/workflows/`, `infrastructure/`, `oauth-proxy/`, `scaffold/`, `scripts/`, `skills/` or `examples/` file changed, so no `workflow_call` interface moved.
Leave prompt. [#745](https://github.com/Adam-S-Daniel/cms-platform/pull/745) (for [#733](https://github.com/Adam-S-Daniel/cms-platform/issues/733), closed by it)
fixes `theme/admin/confirm-wrap-local-backup.js`. Decap 3.15.1's hash router restores the old hash after a cancelled browser Back with `history.go(delta)`,
taking `delta` from a private list of locations it pushed itself. Posts list rows are plain `<a href="#/...">` anchors, so an entry opened from the list, or after a
reload, is not in that list: `delta` is 0, the address bar read `#/collections/posts` while the editor stayed up, and the back arrow then pushed to the hash
already showing and looked dead. The confirm wrap now notes the hash a `hashchange` left and, when the leave confirm is cancelled inside that same `hashchange` and
Decap did not call `history.go` itself, sets the hash back after the dispatch ends. Accepted prompts, the back arrow and every other confirm are untouched; the
string match is English-only, like the existing backup-dialog match. Seven new tests in `confirm-wrap-local-backup.test.js`; `theme/admin/README.md` notes it.
Tag suggestions. [#746](https://github.com/Adam-S-Daniel/cms-platform/pull/746) (part of
[#735](https://github.com/Adam-S-Daniel/cms-platform/issues/735), not closed) extends `theme/admin/tags-input.js`: on first focus it reads the site's `../tags/`
page (`.tag-list-name`, same-origin, `no-store`) and shows an aria-live status line under the Tags box that offers existing tags matching the typed text and, for
a typed tag nearly identical to an existing one (case, plural, spaces and punctuation ignored), a warning with a "Use" button. The offers are Tab-reachable
buttons applied with Enter. It only offers: nothing is rewritten and a missing `/tags/` page or failed fetch leaves the box as before. adamdaniel.ai's
`tags/index.html` has the markup; jodidaniel.com has no tags field, so the shim stays inert there. Still open in #735: Decap's `list` widget shows a comma
string, Enter then Save stores an empty trailing tag, only tags on the published index are offered, and there is no normalize-on-save. New `tags-suggest.test.js`
(9 tests, in `PLATFORM_META_SPECS`) and eight real-Decap tests added to `cms-tags-input.spec.js`.
Public theme polish. [#747](https://github.com/Adam-S-Daniel/cms-platform/pull/747) (part of
[#737](https://github.com/Adam-S-Daniel/cms-platform/issues/737), not closed) changes the public theme. Hero gap: `.featured-image` was an inline image with its own
`margin-bottom: 2rem` inside `.post-header` (`margin-bottom: 3rem`), 87.6px of space under the image at 390px and 1280px wide; it is now `display: block` with
no margin of its own inside the header, so the gap is 48px (the Decap preview pane keeps the 2rem rule). Current-page nav: the Blog link carries
`aria-current="page"` on `/blog/` and `aria-current="true"` under it, by whole-segment prefix (the old `contains '/blog'` also matched `/blogger/` and
`/tags/blog/`), and the state turns off the `text-thermal` animation (a running animation outranked the old `.active` color), sets bright text and an underline,
with no border, padding or margin so nothing shifts; `class="active"` stays so a site header override keyed on it gets the style. Tag pages: `theme/_layouts/tag.html`
adds an "N min read" line, an "All tags" link only when the site has a `/tags/` page, and uppercase headings and `.tag-list-name` through CSS `text-transform`. Because
`innerText` applies `text-transform`, `e2e/content-fixtures.js` `discoverTags` (which ships to consumers) now reads `textContent`. The new-tab inconsistency for the home
hero LINKEDIN link is adamdaniel.ai's own `index.html`, left to the site. New `theme-public-polish-css.test.js` (in `PLATFORM_META_SPECS`),
`theme/spec/public_nav_and_tag_polish_build_test.rb`, and a `discoverTags` case in `content-fixtures.test.js`.
Follow-up check (2026-10-07). [#747](https://github.com/Adam-S-Daniel/cms-platform/pull/747) merged fixes for items 1, 2 (the theme Blog nav), and 4 in
[#737](https://github.com/Adam-S-Daniel/cms-platform/issues/737), which remains open; the [owner's recheck](https://github.com/Adam-S-Daniel/cms-platform/issues/737#issuecomment-6009484280) identifies item 3 as consumer-owned. At consumer commit
`6ff477d6627ae9c7dcf54cd535bee262f0a31e3e`, the [home hero LinkedIn link](https://github.com/Adam-S-Daniel/adamdaniel.ai/blob/6ff477d6627ae9c7dcf54cd535bee262f0a31e3e/index.html) uses `target="_blank"`; the [theme footer](https://github.com/Adam-S-Daniel/cms-platform/blob/016dcf5ba416bc96899138d5f949370b598bb7ce/theme/_includes/footer.html) uses same-tab `rel="me"` links.
The owner still needs to choose consistent same-tab external links or explicit new tabs; same-tab is a recommendation and preserves browser modifier-key choice.
Under the same-tab choice, removing `target="_blank"` from the consumer link resolves this mismatch without a theme patch.
Tag-page Blog highlighting was approved and implemented by [#822](https://github.com/Adam-S-Daniel/cms-platform/pull/822), closing [#757](https://github.com/Adam-S-Daniel/cms-platform/issues/757): `/tags/` and `/tags/<tag>/` now mark Blog current with `aria-current="true"` and `class="active"`; only `/blog/` uses `aria-current="page"`. The consumer link-tab decision above remains pending.
Phone admin chrome. [#748](https://github.com/Adam-S-Daniel/cms-platform/pull/748) (part of
[#731](https://github.com/Adam-S-Daniel/cms-platform/issues/731), not closed) edits `theme/admin/admin-mobile.css`, loaded only by the `/admin` shells. At 600px and
below the toolbar holding Save, Publish and Delete sticks to the top and shrinks from three rows to two (185px to 93px at 390px), inside `@supports (overflow: clip)`
so Safari before 16 keeps the old scrolling toolbar; Decap's app header is set `static` so it does not pin to every collection list, and `index-local.html`'s
commit and platform pills stack bottom-right so they no longer sit on the stuck Delete button. The date field wraps so "Clear" stays on screen. Publish on the production
shell (the `#cms-publish-state` bar) is not made sticky and a long Article URL is left alone; both stay open in #731. Seven new tests in
`admin-mobile-clearance-lint.test.js`.
Consumer effect. The admin changes (#745, #746, #748) are files a site picks up with its next bump, when the `cms-platform-theme` gem tag names v0.1.148. #747 changes
the public theme (nav current-page style, hero gap, tag pages), so adamdaniel.ai's `visual-regression` run will diff on `/blog/` and the posts under it, the two hero posts,
`/tools/` and `/tools/claude-memory-map/`, and `/tags/` and each `/tags/<slug>/`; its own `_includes/header.html` override keeps `class="active"` but emits no `aria-current`
until a site-side edit. jodidaniel.com's layouts do not load `main.css` or the theme header and footer, so it is unaffected. Bump only, no consumer-side edit: no reusable
workflow, composite, `oauth-proxy/lambda.py` or `infrastructure/` file changed, so no proxy redeploy and no bootstrap redeploy.

**v0.1.147 — A failed field-pattern message in the admin now reads as the site wrote it and a blocked Save or Publish says so, and the media library trims uploaded file names and hides dotfiles.**
Two changes since v0.1.146, each merged with an `Independent review: CLEAN` stamp equal to the PR head.
Only `theme/admin/`, `e2e/` and two `docs/` files changed apart from the pins (`git diff --stat v0.1.146 origin/main` is 12 files: five under
`theme/admin/`, five under `e2e/` and two under `docs/`): no `.github/workflows/`, `infrastructure/`, `oauth-proxy/`, `scaffold/`,
`scripts/`, `skills/` or `examples/` file changed, so no `workflow_call` interface moved.
Validation feedback. [#741](https://github.com/Adam-S-Daniel/cms-platform/pull/741) (part of
[#730](https://github.com/Adam-S-Daniel/cms-platform/issues/730), not closed) adds `theme/admin/validation-feedback.js`, loaded deferred
after `decap-cms.js` in all three admin shells. Decap's English `regexPattern` phrase wrapped the site's own sentence (hence a doubled
full stop) and its error styling upper-cased it (`/pages/about/` read `/PAGES/ABOUT/`); the shim rewrites the phrase to
`%{fieldLabel}: %{pattern}` through `CMS.getLocale('en')` and turns the upper-casing off for `[class*="ControlErrorsList"]`. Decap core
raises its toast only for a presence error, so a pattern error on Save or Publish gave no feedback: after a click on Save or a publish
menu item the shim scrolls to the first field error and toasts its message, unless Decap raised its own toast, removes its earlier toast at
the start of each check, and ignores the toolbar's Publish control (it only opens the menu). Each part is a silent no-op if Decap changes
the surface it reads. `docs/PUBLISHING-UX.md` section 2.11 records the upstream limitation. New `validation-feedback.test.js` (13 tests) is
in `PLATFORM_META_SPECS`; the browser spec `cms-validation-feedback.spec.js` (tagged `@admin-write`) is verified by CI. Site `pattern`
messages in adamdaniel.ai and jodidaniel.com are unchanged.
Media library tidy. [#743](https://github.com/Adam-S-Daniel/cms-platform/pull/743) (part of
[#736](https://github.com/Adam-S-Daniel/cms-platform/issues/736), not closed) adds `theme/admin/media-library-tidy.js`, loaded
non-deferred before `decap-cms.js` in `index.html` and `index-local.html` (not the stock-Decap rehearsal shell `index-test.html`). Decap's
`persistMedia` names an upload `sanitizeSlug(file.name.toLowerCase(), config.slug)`, which leaves a trailing hyphen for a name like
`Workshop Diagram (final).jpg`; capture-phase `change` and `drop` listeners rename the picked File in place with leading and trailing
non-letter, mark and digit characters trimmed off the part before the last dot, so Decap's own sanitizer stores `workshop-diagram-final.jpg`
(existing files are not renamed). A `window.fetch` wrap drops dotfile blobs (`.gitkeep`) from the GitHub tree listing and from
decap-server's `getMedia` answer. The third item in #736, an entry delete leaving its image orphaned, is not fixed by design (an upload is
shared state and Decap keeps no reference index); the reasoning is recorded in `docs/ADMIN-DELIVERY.md` under "Media library tidy". New
`media-library-tidy.test.js` (32 tests) is in `PLATFORM_META_SPECS` and `select-specs.js`.
Consumer effect. Both are admin-shell files a site picks up with its next bump, when the `cms-platform-theme` gem tag names v0.1.147. Bump
only, no consumer-side edit: no reusable workflow, composite, `oauth-proxy/lambda.py` or `infrastructure/` file changed, so no proxy
redeploy and no bootstrap redeploy. Neither touches public-page theme files, so the visual-regression gate is not expected to flag the bump.
Per `AGENTS.md`, #743 is done only with the consumer bump and a green `cms-media-roundtrip` run, which a reviewer or the owner drives.

**v0.1.146 — The admin preview pane no longer crashes on collections without a `body` field, the share row's idle copy icon, phone tap targets and Mastodon prompt are fixed, bare Markdown tables get borders and padding, and Atom feeds open as a readable page in a browser.**
Three changes since v0.1.145, each merged with an `Independent review: CLEAN` stamp equal to the PR head.
Only `theme/` and `e2e/` changed apart from the pins (`git diff --stat v0.1.145 origin/main` is 15 files: eight under `theme/` and seven under `e2e/`):
no `.github/workflows/`, `infrastructure/`, `oauth-proxy/`, `scaffold/`, `scripts/`, `skills/` or `examples/` file changed, so no
`workflow_call` interface moved.
Preview pane. [#738](https://github.com/Adam-S-Daniel/cms-platform/pull/738) (part of
[#726](https://github.com/Adam-S-Daniel/cms-platform/issues/726), still open) fixes `theme/admin/preview-pane.js`: one template served
`posts`, `pages` and `projects` and every template called `props.widgetFor("body")`, which throws for the base `projects` collection
(its markdown field is `description`) and replaced the pane with Decap's raw error screen. Templates now render only fields the
collection declares (`body`, else the first `markdown` field, else no content block) and a widget that throws renders nothing. A new
generic template styles every other collection the editor opens (Tags, a site's Tools, list-like collections): heading, `description`
as `p.subtitle`, then the markdown field or a labeled `dl` of short scalar fields. Posts and Pages render as before. #726 stays open:
the Tools body still shows raw Liquid verbatim.
Share row and tables. [#739](https://github.com/Adam-S-Daniel/cms-platform/pull/739) (fixes
[#727](https://github.com/Adam-S-Daniel/cms-platform/issues/727) and
[#729](https://github.com/Adam-S-Daniel/cms-platform/issues/729), both closed) changes `theme/assets/css/main.css` and
`theme/_includes/share-row.html`. The hide rule for `.share-icon-success` lost to `.share-link svg { display: block }` on specificity, so
the idle copy button showed the check mark; the rule is now `.share-link .share-icon-success`. Under `(pointer: coarse), (width <= 640px)`
`.share-link` is a real 44px box (30.4px before; desktop is unchanged) and all five buttons still fit one line at 360px. The Mastodon
`window.prompt()` is replaced by an inline labeled field (`aria-expanded`/`aria-controls`, remembered instance from `localStorage`, Enter
submits, Escape or Cancel returns focus, an in-page `role="alert"` for an invalid instance); the share URL and storage key are unchanged.
Bare `table:not([class])` gains `border-collapse`, a 1.5rem margin, cell padding and `--border` borders and a header row on `--bg-2`;
the #540 scroll box and the `:not([class])` scope are kept, so a classed table (adamdaniel.ai's `bws-table`) is untouched.
Feed stylesheet. [#740](https://github.com/Adam-S-Daniel/cms-platform/pull/740) (fixes
[#728](https://github.com/Adam-S-Daniel/cms-platform/issues/728), closed) adds `theme/lib/cms-platform-theme/feed_stylesheet.rb`, a
`:pages, :post_render` hook that inserts `<?xml-stylesheet type="text/xsl" href="<baseurl>/assets/feed.xsl"?>` after the XML declaration
of any Atom feed (the theme's per-tag feeds, jekyll-feed's `/feed.xml`, a site-owned `feed.xml`; a feed that already names a
stylesheet is left alone), and `theme/assets/feed.xsl`, a self-contained neutral XSLT 1.0 page ("This is a news feed, not a web page")
that shows the feed address and the post list. The Atom content is unchanged. Chrome has announced removing built-in XSLT; when that
lands the browser shows raw XML again, as before, and feed readers are unaffected.
Consumer effect. All three reach a site with its next bump, when the `cms-platform-theme` gem tag names v0.1.146 (the preview pane and
`feed.xsl` are theme files a site's build and admin pick up from the gem). Bump only, no consumer-side edit: no reusable workflow,
composite, `oauth-proxy/lambda.py` or `infrastructure/` file changed, so no proxy redeploy and no bootstrap redeploy. The visible theme
changes (share row, tables, feed page) are salient to a consumer's `visual-regression` run, which may need the owner's approval on the
bump PR. jodidaniel.com's layouts do not load the platform `main.css`, so the share-row and table CSS does not reach it. New pure-fs specs
`theme-share-row-css.test.js` and `theme-table-css.test.js` are in `PLATFORM_META_SPECS` (skipped in consumer mode).

**v0.1.145 — A real post carrying an `e2e-` tag name with no `_tags/` entry no longer leaks that tag into the tag cloud, `/tags/`, the sitemap or a tag feed, and the tag's archive page is stamped `noindex`.**
One change since v0.1.144, merged with an `Independent review: CLEAN` stamp equal to the PR head.
Only `theme/` changed apart from the pins (`git diff --stat v0.1.144 origin/main` is six `theme/` files: the README, three files under
`theme/lib/cms-platform-theme/` and two specs): no `.github/workflows/`, `e2e/`, `infrastructure/`, `oauth-proxy/`, `scaffold/`,
`scripts/`, `skills/` or `examples/` file changed.
Tag names. [#716](https://github.com/Adam-S-Daniel/cms-platform/pull/716) (v0.1.142) hid `e2e-` and `test_fixture` tags, but
only when they had a `_tags/` document. A real post whose `tags:` list held a name like `E2E Namedonly` (slug `e2e-namedonly`)
and had no `_tags/` entry still appeared in `site.all_tags` (the home tag cloud and `/tags/`), in `sitemap.xml`, and got its own
`/tags/<slug>/feed.xml`, and its archive page carried no `robots` meta. [#724](https://github.com/Adam-S-Daniel/cms-platform/pull/724)
(part of [#689](https://github.com/Adam-S-Daniel/cms-platform/issues/689), now closed; it supersedes the remaining piece of
[#695](https://github.com/Adam-S-Daniel/cms-platform/pull/695), closed) judges such a name by its slugified name with the posts
rule: new `ExcludeE2EPosts.e2e_tag_name?` and `stamp_tag_page`. `auto_tag_pages.rb` still builds the archive, so the real post's
tag pill does not 404, but stamps it `robots: noindex,nofollow`, `sitemap: false` and `feed_exclude: true` (the tag and default
layouts then drop the feed link) and leaves the name out of `site.all_tags`; `tag_feeds.rb` mints no feed for it. A name that has a
`_tags/` entry is still judged by that entry (filename, `slug:`, `test_fixture`), as in v0.1.142. New cases in
`theme/spec/exclude_e2e_tags_build_test.rb` (a real Jekyll build; 5 failures on the previous main, 9 of 9 pass) and
`theme/spec/exclude_e2e_posts_test.rb`.
Consumer effect. The change reaches a site with its next bump, when the `cms-platform-theme` gem tag names v0.1.145.
#724's reviewer scanned both consumers' `_posts/` and `_tags/` on main: adamdaniel.ai's only tag is `quotes` (its `_tags/` holds
only `.gitkeep`) and jodidaniel.com has no `_posts/` or `_tags/`, so no tag is hidden on either site today. Bump only, no
consumer-side edit: no reusable workflow, composite, `oauth-proxy/lambda.py` or `infrastructure/` file changed, so no proxy
redeploy and no bootstrap redeploy. After the bump, a consumer's site deploy publishes the theme change; nothing else is needed.

**v0.1.144 — The e2e title checks in `blog-post.spec.js` and `feeds-and-share.spec.js` no longer break on quotes, `&` or `<` in a post title and can no longer pass with the title absent; consumers run the stricter specs at their next bump.**
Two changes since v0.1.143, both merged with an `Independent review: CLEAN` stamp equal to the PR head.
Only `e2e/` changed apart from the pins (`git diff --stat v0.1.143 origin/main` is four `e2e/` files): no `.github/workflows/`,
`infrastructure/`, `oauth-proxy/`, `scaffold/`, `scripts/`, `skills/`, `theme/` or `examples/` file changed.
Title matching. [#721](https://github.com/Adam-S-Daniel/cms-platform/pull/721) (a follow-up to
[#713](https://github.com/Adam-S-Daniel/cms-platform/pull/713)) found three specs that compared `discoverPost().title` raw
against a selector, `feed.xml` or a share href. `blog-post.spec.js` built `:visible:text-is("${post.title}")`, where a `"` is
a selector parse error and a `\` silently matches nothing; it now uses `visibleTitleLocator`
(`getByText(title, { exact: true })` filtered to visible). The feed check now uses `feedHasTitle`, which decodes entities and
smartify-normalizes both sides, because jekyll-feed renders `smartify | strip_html | normalize_whitespace | xml_escape` into
`<title type="html">` (quotes become curly, `&` comes out escaped twice). The share-intent check read a first-word regex
against url-encoded text (`+`, `%27`, `%26`) and could not match `Don't` or `Q&A`.
Vacuous checks. [#722](https://github.com/Adam-S-Daniel/cms-platform/pull/722) closed two ways the new checks could pass with
the title absent. The share check searched the whole href for the title's first word, and the slug in `url=` repeats those
words; `hrefCarries` is replaced by `hrefParamStartsWith(href, param, text)`, which parses the href with `URLSearchParams`
and requires the `text` parameter to equal the title or start with the title plus a space (LinkedIn takes only `url=`, so it
keeps its slug check). `feedHasTitle` scanned every `<title>`, including the feed's own site title, with a substring test; it
now reads only the first `<title>` inside each `<entry>`/`<item>` and requires the full normalized title to be equal.
Both helpers live in `e2e/content-fixtures.js` with unit tests in `e2e/content-fixtures.test.js`.
Consumer effect. These specs now run with stricter checks at a consumer's bump. #722's reviewer ran `feeds-and-share.spec.js`
and `blog-post.spec.js` against an adamdaniel.ai build (4 posts) in the chromium-desktop-1080 and chromium-mobile projects:
28 passed, 2 skipped (the webkit-only CSS-failure test). jodidaniel.com has no posts, so those specs skip there. Bump only,
no consumer-side edit: no reusable workflow, composite, theme file, `oauth-proxy/lambda.py` or `infrastructure/` file
changed, so no proxy redeploy and no bootstrap redeploy.

**v0.1.143 — Eight reusable workflows that ran the runner's default `node` now pin Node 20 with `actions/setup-node`, ahead of `ubuntu-latest` moving to 26.04 on 2026-10-19 (default Node 22 to 24); a test-only follow-up covers the e2e tag sweep's root-tree truncation guard.**
Two changes since v0.1.142, both merged with an `Independent review: CLEAN` stamp equal to the PR head.
No `infrastructure/`, `oauth-proxy/`, `scaffold/`, `scripts/`, `skills/`, `theme/` or `examples/` file changed apart
from the pins (`git diff --stat v0.1.142 origin/main` is `.github/workflows/` and `e2e/`).
Node pin. [#715](https://github.com/Adam-S-Daniel/cms-platform/pull/715) (v0.1.142) pinned python, ruby and shellcheck and
recorded "several jobs still call the runner's default `node` without `setup-node`". Each such job now runs
`actions/setup-node` (the same full SHA and `node-version: "20"` every other Node job in this repo already uses) before its
first `node` step. Ten jobs in ten workflows; eight are reusable workflows that adamdaniel.ai and jodidaniel.com call at a
pinned `platform_ref`: `dependabot-rearm-sweep.yml` (`rearm`), `dev-hooks-sync.yml` (`sync`), `platform-bump.yml` (`bump`,
the first step, so the mint-before-checkout order is unchanged), `visual-regression.yml` (`detect`), `cross-post.yml` (it
calls the `await-prod-deploy` composite, which runs `node`), and the `recursion-gate` job of `cms-media-roundtrip.yml`,
`cms-publish-loop-host.yml` and `cms-publish-loop-prod.yml` (they call the `cms-recursion-gate` composite, whose step
pipes into `node -e`). The other two, `repo-settings-apply.yml` (`close-approval-issue`) and
`self-release-review-gate.yml` (`release-review-gate`), are this repo's own and took effect on merge. The jobs holding a
minted or write-scoped token (`rearm`, `sync`, `bump`, `cross-post`, `close-approval-issue`) set `package-manager-cache: false`.
The four composites that run node or npx (`await-prod-deploy`, `cms-recursion-gate`, `install-playwright-browsers`,
`post-failure-comment`) do not set Node up themselves, because a composite cannot choose its caller's Node; their callers
must. `e2e/workflow-runtime-pinned.test.js` (#715's guard) now also requires an earlier `actions/setup-node` step before a
`node`/`npm`/`npx` command in any job, over the parsed YAML, accepts `NAME=value` prefixes before the command word, and
pins the four node-needing composites so the caller check cannot pass vacuously
([#719](https://github.com/Adam-S-Daniel/cms-platform/pull/719), part of
[runner-images#14748](https://github.com/actions/runner-images/issues/14748)).
Not covered: node reached indirectly (a `run:` that calls a script that calls node) is invisible to the command-word check.
Tags test. `e2e/leftover-e2e-tags.test.js` gains two cases for the root-tree `truncated` guard in `listTagsDir`: a truncated
root tree with no `_tags` entry rejects, and a truncated root tree that still lists `_tags` is swept normally. No production
code changed ([#718](https://github.com/Adam-S-Daniel/cms-platform/pull/718), part of
[#689](https://github.com/Adam-S-Daniel/cms-platform/issues/689), which stays open until the consumer bumps land).
Consumers get the Node pin with their next platform bump, once their `uses:@` pins name v0.1.143. No reusable workflow's
`workflow_call` inputs, secrets or outputs changed (37 workflows with a `workflow_call` trigger compared between v0.1.142
and `origin/main`, none differs), so the bump needs no edit beyond the pins; the eight workflows above run Node 20, not the
image default, from then on. `oauth-proxy/lambda.py` and `infrastructure/` did not move, so no proxy redeploy and no
bootstrap redeploy. Ship this release before the Ubuntu 26.04 rollout starts on 2026-10-19.

**v0.1.142 — Leftover `e2e-` tags no longer surface on the public site, the sweep that finds them lists `_tags` past 1,000 entries, and the reusable workflows pin python and ruby instead of taking the runner image's, ahead of `ubuntu-latest` moving to 26.04 on 2026-10-19.**
Two changes since v0.1.141, both merged with an `Independent review: CLEAN` stamp equal to the PR head.
No `infrastructure/`, `oauth-proxy/`, `scaffold/`, `scripts/`, `skills/` or `examples/` file changed apart from the pins
(`git diff --stat v0.1.141 origin/main` is `.github/workflows/`, `e2e/`, `theme/`).
Runtime pins. `ubuntu-latest` (x64) rolls to Ubuntu 26.04 from 2026-10-19 to 2026-11-19
([actions/runner-images#14748](https://github.com/actions/runner-images/issues/14748)): system python3 3.12 to 3.14,
ruby 3.2 to 3.3, shellcheck 0.9 to 0.11. Four reusable workflows called the system interpreter and now pin it
(`runs-on` is unchanged): `publish-scheduled-posts.yml` and `secrets-scan.yml` (its allowlist canary needs `tomllib`)
run `actions/setup-python` 3.12; `platform-bump.yml` does the same and also installs `pyyaml==6.0.3`, because
`scripts/reconcile-nudge-contexts.py` imports PyYAML and fails soft (a MANUAL warning in the bump PR body) on a
setup-python interpreter without it; `oauth-proxy-build.yml` runs `ruby/setup-ruby` 3.2 before its `ruby -ryaml` step.
`self-ci.yml` (the platform's own CI, not a reusable) installs a checksummed shellcheck 0.11.0, so the required
actionlint lane no longer follows the image. `release.yml`'s manifest-skew error text now names what
`examples-site-pins-current.test.js` enforces (the Current release line, the platform pins, `PLATFORM_VERSION`, and
the two manifests equal). New `e2e/workflow-runtime-pinned.test.js` (registered in `PLATFORM_META_SPECS`) fails a job in
any workflow or composite action that runs python3/pip, ruby/gem/bundle or actionlint without an earlier pinning
step ([#715](https://github.com/Adam-S-Daniel/cms-platform/pull/715), part of runner-images#14748).
Not changed: several jobs still call the runner's default `node` without `setup-node`.
Tags. The tags lifecycle specs create `_tags/e2e-tags-canary-<runId>.md`; one left on `main` was listed in the tag
cloud and on `/tags/`, in `/sitemap.xml` and in its own tag feed. `exclude_e2e_posts.rb` now stamps `_tags/` entries
with the posts rule (an `e2e-` slug or `test_fixture: true`): `sitemap: false`, `feed_exclude: true` and, unless the
editor set one, `robots: noindex,nofollow`. `auto_tag_pages.rb` leaves stamped tags out of `site.all_tags` and out of
every count, `tag_feeds.rb` mints no feed for them, and the `tag.html` and `default.html` layouts drop the feed link
and `<link rel="alternate">`. The tag page itself still builds (with `noindex`), because the tags lifecycle specs wait
for its URL to answer 200 and then 404. The leftover sweep (`e2e/leftover-e2e-tags.js`) listed `_tags` through
`GET /contents/_tags`, which returns at most 1,000 entries, so a leftover sorted past the cut read as clean; it now
walks the git trees API (root tree, then the `_tags` subtree), and a `truncated` tree throws so the caller reports
`error`, not a false zero. New `theme/spec/exclude_e2e_tags_build_test.rb` runs a real Jekyll build
([#716](https://github.com/Adam-S-Daniel/cms-platform/pull/716), part of
[#689](https://github.com/Adam-S-Daniel/cms-platform/issues/689), which stays open until the consumer bumps land).
Consumers get both with their next platform bump. The `setup-python`/`setup-ruby` steps take effect on a consumer's
workflow runs once its `uses:@` pins name v0.1.142. The theme change hides `e2e-` tags from `all_tags`, the sitemap and
the feeds: adamdaniel.ai's `_tags/` holds only `.gitkeep` and jodidaniel.com has no `_tags/`, so neither changes today.
`oauth-proxy/lambda.py` and `infrastructure/` did not move, so no proxy redeploy (the build probe compares the live
handler's digest with `lambda.py`'s, and `oauth-proxy-build.yml`'s new step only changes how the probe reads
`_config.yml`) and no bootstrap redeploy. Ship this release before the Ubuntu 26.04 rollout starts on 2026-10-19.

**v0.1.141 — A harness helper that skipped every blog-post, share-row and feed-content test (it took the nav's `/blog/` link for a post) now finds the post; platform self-CI runs a public project on both fixture sites; the media round trip's leftover upload is removed through a PR, not a direct write to `main`.**
Test-harness release: nothing under `theme/`, `infrastructure/`,
`oauth-proxy/`, `scaffold/`, `scripts/`, `examples/` or `skills/` changed apart
from the pins, and the only `.github/` change is `self-fixture-e2e.yml`, the
platform's own CI, not a reusable workflow
(`git diff --stat v0.1.140 origin/main` is `e2e/`, `.github/workflows/self-fixture-e2e.yml`,
`AGENTS.md`, `docs/CONTRIBUTING.md` and `docs/skill-impact.md`).
Post discovery. `discoverPost` in `e2e/content-fixtures.js` took the first
`a[href^="/blog/"][href$="/"]`, which is the site header's nav link `/blog/`
(first in the DOM on every default-layout page); the slug match on the next line
rejected it and the helper returned `null`, so every test that needs a post hit
`test.skip("no published posts")`. New pure `pickPostLink(anchors)` returns the
first anchor whose href is exactly `/blog/<slug>/` (non-empty slug, no query or
fragment) and skips paginator `/blog/page<N>/` listings; `discoverPost` collects
every anchor and delegates to it. `e2e/content-fixtures.test.js` covers it (5
tests). The tests this un-skips on a consumer with a blog are the `blog-post`
specs, the share-row tests, the "/feed.xml content includes every published
post" test and the feed-link icon tests in `feeds-and-share.spec.js`.
jodidaniel.com has no blog, so they still skip there
([#713](https://github.com/Adam-S-Daniel/cms-platform/pull/713), which found the
gap in [#712](https://github.com/Adam-S-Daniel/cms-platform/pull/712)'s review).
Public specs on the fixtures. Platform self-CI ran no public-site spec, so
v0.1.139's public specs first ran on a consumer's bump PR and broke
jodidaniel.com. The `fixture-e2e-project` matrix in `self-fixture-e2e.yml` gains
two legs, `chromium-desktop-1080` on `e2e/fixture-site` (`/` on the theme layout)
and on `e2e/fixture-site-singlepage` (`/` on a site-owned `_layouts/home.html`,
jodidaniel.com's shape), each with a named proof test that must pass; the
required `fixture-e2e` gate is unchanged. To make the specs hold on the fixtures:
`feeds-and-share.spec.js` reads the feed title from the site's `_config.yml`
(`title`, else `name`, and fails if neither is set) instead of the literal
"Adam Daniel"; `not-found.spec.js` skips its header/footer test when the new
`pageUsesThemeLayout(siteRoot, relPath)` in `e2e/site-capabilities.js` says
`404.html` does not use the theme layout (`homeUsesThemeLayout` now delegates to
it; both consumers use `layout: default`, so it still runs there);
`site-link-crawler.spec.js` ignores a `/tags/` link only on an `e2e-` slug post
page (`<article class="post">`), because `auto_tag_pages.rb` never builds an
archive for those; the fixtures' home, blog index and tags index markup now
match adamdaniel.ai's. The load-time AST lint follows spec-local wrappers
transitively and covers every `*.spec.js`
([#712](https://github.com/Adam-S-Daniel/cms-platform/pull/712), fixes
[#702](https://github.com/Adam-S-Daniel/cms-platform/issues/702)).
Media safety net. `cms-media-roundtrip.spec.js` removed a leftover per-run
upload with a Contents-API `DELETE` on `main`, which the ruleset refuses (empty
`bypass_actors`), so it only warned. It now removes the upload through
`removeFixtureViaPr` with its own slug (`mediaUploadRemovalSlug`, the post's
slug plus `-upload`, so the two removal PRs get different branches). Each close,
read and removal in that `afterAll` runs in its own `try`, so the upload leg
runs even when the post leg fails; failures are rethrown (one as is, two or more
as an `AggregateError`). New checks in `e2e/leftover-e2e-tags.test.js` over the
five safety-net specs: no `.catch`/`.then`/`.finally` on `readFileOnRef`, a
`catch` around a close, read or removal must throw or record the error and throw
later, and no Contents-API write to `main`
([#709](https://github.com/Adam-S-Daniel/cms-platform/pull/709), fixes
[#697](https://github.com/Adam-S-Daniel/cms-platform/issues/697)). Not changed:
`cms-delete-published.spec.js`'s `tryHardDelete` still waits on the merge.
Guards and docs. `e2e/examples-site-pins-current.test.js` gains contract 8:
AGENTS.md's "Current release: `vX.Y.Z` (`v0.1.0`–`vX.Y.Z` are tagged" sentence
must name `plugin.json`'s version in both positions, so a release prep that
forgets the line goes red
([#708](https://github.com/Adam-S-Daniel/cms-platform/pull/708)).
`docs/skill-impact.md` records the touch-gate result for the v0.1.140
`ci-watcher-loops` change, which was "outstanding" at that release
([#705](https://github.com/Adam-S-Daniel/cms-platform/pull/705), part of
[skills-evals#89](https://github.com/Adam-S-Daniel/skills-evals/issues/89)).
Consumers get the harness changes with their next platform bump (specs and
harness are read from the platform checkout at the pinned ref), and nothing a
bootstrap template, the oauth proxy, the gem or the reusable workflows ship
moved, so no bootstrap redeploy. adamdaniel.ai's bump now runs the blog-post,
share-row and feed-content tests that skipped before; they ran and passed in the
#713 review against a local build of adamdaniel.ai with this theme. jodidaniel.com's
bump should show no change (no blog, home page already skipped for the theme
specs).

**v0.1.140 — The three other e2e safety nets also close the run's own in-flight Decap PR before trusting `main`; the theme's home-page specs skip a consumer whose `/` is a site-owned layout, which fixes the v0.1.139 bump failure on jodidaniel.com; the `ci-watcher-loops` skill takes a dispatched run's id from the URL `gh workflow run` prints.**
Test-harness and skill release: nothing under `.github/`, `theme/`,
`infrastructure/`, `oauth-proxy/`, `scaffold/`, `scripts/` or `examples/`
changed apart from the pins (`git diff --stat v0.1.139 origin/main` is `e2e/`,
two docs files and one `SKILL.md`).
Safety nets. v0.1.139 gave the two tags lifecycle specs an `afterAll` that
first closes this run's open create PR and reads the ref strictly. The other
three specs that create a throw-away fixture through Decap and label its PR
`cms/ready` still read only `main` with a catch-all, so a run that failed
before the merge read "gone" and the armed PR could merge the fixture
afterwards. `cms-publish-loop-prod-mutate.spec.js`, `cms-delete-published.spec.js`
and `cms-media-roundtrip.spec.js` now run `closeOpenPrsAddingFile` (matched on
the run-stamped path, exact compare; a PR that only removes the file, which is
the delete leg's, is left alone) and then `readFileOnRef` (only a 404 means
absent), and a failure to open the removal PR throws instead of warning. The
media hook closes twice, for the post path and for the upload path, to cover an
upload Decap committed in a separate PR. `fileExistsOnMain` in the three specs
uses `readFileOnRef` instead of a regex on the error message. The AST lint in
`e2e/leftover-e2e-tags.test.js` now covers all five specs: each close must name
the spec's own fixture paths and come before the hook's first `readFileOnRef`
([#694](https://github.com/Adam-S-Daniel/cms-platform/pull/694), part of
[#689](https://github.com/Adam-S-Daniel/cms-platform/issues/689), which stays
open: its site-side exclusion criterion is not in this release). Not changed:
the media hook's `deleteFileFromMainIfPresent` is a direct Contents-API
`DELETE` on `main` that the ruleset probably rejects, and its failure still only
warns. No live e2e was run for #694.
Theme specs on a site-owned home. `public-a11y-polish.spec.js` (skip link,
footer follow link) and `reduced-motion.spec.js` (the no-preference control)
load `/` and assert markup from the theme's `default.html` and `main.css`.
jodidaniel.com's `index.html` uses `layout: home`, its own `_layouts/home.html`
that never chains to the theme default, so 4 tests failed on all 8 projects in
its v0.1.139 bump PR
([jodidaniel.com#351](https://github.com/jodidaniel/jodidaniel.com/pull/351)).
New `homeUsesThemeLayout(siteRoot, themeLayoutsDir)` in
`e2e/site-capabilities.js` decides from the site's SOURCE, never from the
rendered page lacking the markup (that would hide a regression on
adamdaniel.ai): it finds the home page file (a top-level page with
`permalink: /` or `/index.html`, else `index.html`, `index.md`,
`index.markdown`), takes its `layout:` or the `_config.yml` `defaults:` layout
that applies, follows the layout chain site before theme, and returns true when
the chain reaches a `default` the site has not overridden. It returns false for
no home file, no front matter, `layout: null` or `none`, a layout found
nowhere, a cycle, a site layout with no parent, or a site `default.html`
override. Theme layouts are read only to follow a chain through a theme layout
other than `default`, from `<harness>/../theme/_layouts` or
`<site>/.cms-platform/theme/_layouts` (the consumer lane copies the harness to
`<site>/e2e`), at the harness's platform ref, not the site's installed gem; if
they are needed and missing the predicate throws, so the specs call it inside
each test (an AST lint in `site-capabilities.test.js` keeps it out of
file-load scope). The 4 tests call `test.skip(!homeUsesThemeLayout(), ...)`;
the reduce half of `reduced-motion.spec.js` and the `/blog/` checks are
unchanged. `e2e/select-specs.js` also selects both specs when `index.*` or
`e2e/site-capabilities.js` changes, and `reduced-motion` on a `_layouts/`
change; `docs/CONSUMER-COMPATIBILITY.md` documents the predicate
([#701](https://github.com/Adam-S-Daniel/cms-platform/pull/701)). Round 2 of
that review caught a first version that threw at spec load in the copied-harness
lane (0 tests loaded); the shipped one was run with `--list` against read-only
copies of both consumers, 56 tests each, true for adamdaniel.ai, false for
jodidaniel.com. No browser e2e was run locally.
Skill. `skills/ci-watcher-loops/SKILL.md` discarded `gh workflow run`'s output
and then found the run with a bare `gh run list --workflow=... --limit 1`,
which is an extra read and races: the newest run of the workflow can be another
actor's (skills-evals#89 rounds 3 and 4, 3 of 3 with-skill trials in round 4).
"The fix" and the multi-step Monitor example now capture the dispatch output and
take the run id from the run URL it prints (gh 2.87.0 or newer; with stdout not
a TTY it prints that URL alone). Only when no URL is printed does a fallback
run `gh run list` filtered by `--workflow`, `--event workflow_dispatch`,
`--branch`, `--user` and a `--created ">=$SINCE"` timestamp taken before the
dispatch, with `--limit 2` and a jq that accepts exactly one match; an empty
`RUN` stops the script (`STEP2_NO_RUN_ID` in the multi-step example) instead of
polling forever. The "Or, equivalently" variant is removed and "What NOT to do"
now says never a bare `--limit 1`. The chained-capture pitfall, the background
watcher guidance and the 60 s floor are unchanged
([#680](https://github.com/Adam-S-Daniel/cms-platform/pull/680), part of
[skills-evals#89](https://github.com/Adam-S-Daniel/skills-evals/issues/89)).
The touch-gate eval for it passed, recorded in
[a comment on #680](https://github.com/Adam-S-Daniel/cms-platform/pull/680#issuecomment-5998770991)
(N=3 per arm, objective 8.0 vs 8.0 of 8,
judge 8.32 vs 7.85) but on a fixture whose fake `gh workflow run` prints JSON,
so neither the URL-parse branch nor the fallback was exercised.
Consumers get the harness changes with their next platform bump: the specs and
harness are read from the platform checkout at the pinned ref, and nothing
under `infrastructure/`, `oauth-proxy/`, `examples/` or `scaffold/` changed
apart from the pins, so no bootstrap redeploy. The skill is an agent-side
file (the plugin root's `skills/` directory, versioned by the manifests this
release bumps), not something a site build or workflow reads. jodidaniel.com's
v0.1.140 bump should pass e2e because the 4 theme specs now skip there.
adamdaniel.ai's bump should show no new visual diffs: the theme is unchanged and
the v0.1.139 screenshots were approved and deployed
([adamdaniel.ai#4102](https://github.com/Adam-S-Daniel/adamdaniel.ai/pull/4102)).

**v0.1.139 — A tags canary's in-flight PR can no longer outlive its run and leave an `e2e-` tag on a consumer's main; the public theme gets one meta description, share images, a skip link and reduced-motion support; the admin editor gets five fixes.**
The tags lifecycle specs' `afterAll` safety net looked only at `main`, and any
error on `GET contents/_tags/<slug>.md?ref=main`, not just a 404, counted as
"not on main". In adamdaniel.ai's run 31107474927 the create leg timed out
while the Decap create PR (adamdaniel.ai#2938) was still open and armed with
`cms/ready`; the hook read 404 and returned, the PR auto-merged 12 minutes
later, and `_tags/e2e-tags-canary-1786027176024.md` stayed on the public site
until adamdaniel.ai#4090. `scripts/reset-orphaned-canary.sh` healed only
`_e2e/` markers, so nothing swept it. New `closeOpenPrsAddingFile` and
`readFileOnRef` in `e2e/cms-fixture-pr.js`: both tags specs' `afterAll` hooks
now close this run's open create PR (matched on the exact run-stamped path,
head branch deleted only when it is in this repo), re-read it to prove it is
closed, and read the ref strictly (only a 404 means absent), and a failure to
open the cleanup PR throws instead of warning. New `e2e/leftover-e2e-tags.js`:
on main, `reset-orphaned-canary.sh` lists `_tags/`, opens a labelled removal PR
for a run-stamped canary tag older than 3 hours (deduped against an open
`cms/e2e-fixture/remove-<slug>-` PR), reports but never touches a tag stamped
more than 10 minutes in the future or any other `e2e-` tag, and writes the
count to the step output `leftover_e2e_tags` (`error` when the check failed;
the script still exits 0). `cms-publish-loop-host.yml` gains a last `always()`
step that fails the job on a non-zero or `error` count, so the daily run goes
red and `scheduled-run-health` opens its issue. A site with no `_tags/`
(jodidaniel.com) lists 404 and reports 0. The prod loop runs the same sweep and
opens the same removal PRs but only the host loop fails on the count. The
site-side exclusion half of
[#689](https://github.com/Adam-S-Daniel/cms-platform/issues/689) (keeping an
`e2e-` tag out of the sitemap, tag feeds and indexing) is not in this release,
and three other specs keep the main-only safety net
(`cms-publish-loop-prod-mutate`, `cms-delete-published`,
`cms-media-roundtrip`)
([#690](https://github.com/Adam-S-Daniel/cms-platform/pull/690)).
`e2e/base.js`'s `resolvePreviewBaseURL()` checked the spawn error code before
the signal, so a `gh` that Node itself killed (timeout `ETIMEDOUT`, buffer
overflow `ENOBUFS`) read "could not start". It now reports exit status, then
signal with the error code (`gh was killed by SIGTERM (ENOBUFS)`), then a
signal-less spawn code, then `gh failed with no exit status`; still no stderr,
stdout or `cause`
([#684](https://github.com/Adam-S-Daniel/cms-platform/pull/684), follow-up to
[#681](https://github.com/Adam-S-Daniel/cms-platform/pull/681)).
Public theme. `theme/_layouts/default.html` no longer hard-codes
`<meta name="description">`: it emitted the site tagline ahead of
jekyll-seo-tag's page description and crawlers take the first, so every post
showed the tagline; `{% seo %}` is now the only source
([#666](https://github.com/Adam-S-Daniel/cms-platform/pull/666), for
[#654](https://github.com/Adam-S-Daniel/cms-platform/issues/654)). New plugin
`theme/lib/cms-platform-theme/seo_image.rb` sets a page's `image:` from
`featured_image:`, else an optional site-wide `default_image:` in
`_config.yml`, so jekyll-seo-tag emits `og:image` and `twitter:image` and a
`summary_large_image` card; an explicit `image:` wins
([#671](https://github.com/Adam-S-Daniel/cms-platform/pull/671), for
[#655](https://github.com/Adam-S-Daniel/cms-platform/issues/655)). Both build
real Jekyll sites in new `theme/spec/` tests, so the `ruby-theme-specs` lane
installs `jekyll-seo-tag` 2.9.0. Accessibility: a skip-to-content link as the
first Tab stop (`main` gets `tabindex="-1"`), the post's featured image is
decorative (`alt=""`, and the `/preview/` shell stops mirroring the title into
it), small text raised to at least 0.75rem, and a footer "Follow" nav with the
Atom feed plus each `cross_post.profiles` entry as `rel="me"`
([#669](https://github.com/Adam-S-Daniel/cms-platform/pull/669), for
[#657](https://github.com/Adam-S-Daniel/cms-platform/issues/657)); a
`prefers-reduced-motion: reduce` block in `theme/assets/css/main.css` stops the
always-running glow, color-cycle and shimmer animations and parks the glow at
`opacity: 0.3` (`postcss` 8.5.28 is a new exact-pinned `e2e` devDependency for
its lint)
([#668](https://github.com/Adam-S-Daniel/cms-platform/pull/668), for
[#656](https://github.com/Adam-S-Daniel/cms-platform/issues/656)). The preview
host's 404 page (`deploy-preview.yml`) keeps its palette in per-scheme custom
properties, which fixes light text on a white card in dark mode; a new lint
requires 4.5:1 for every pair in both schemes, and the page reaches a preview
on its next deploy
([#667](https://github.com/Adam-S-Daniel/cms-platform/pull/667), for
[#651](https://github.com/Adam-S-Daniel/cms-platform/issues/651)).
Admin editor. New `theme/admin/tags-input.js`: Enter in the Tags box ends the
current tag, and a space typed right after a comma is dropped, so `alpha, beta`
no longer saves `alphabeta`; the Tags hint (`config.base.yml`,
`config-local.base.yml`, `config-test.yml`) now describes that
([#675](https://github.com/Adam-S-Daniel/cms-platform/pull/675), for
[#638](https://github.com/Adam-S-Daniel/cms-platform/issues/638)). New
`theme/admin/preview-pane.js` registers the site stylesheet and a preview
template for posts, pages and projects, so the in-editor preview is no longer
raw fields in default Times with an unformatted date
([#673](https://github.com/Adam-S-Daniel/cms-platform/pull/673), for
[#653](https://github.com/Adam-S-Daniel/cms-platform/issues/653)). New
`theme/admin/editor-component-image.js` re-registers the Image component with
a `toBlock` that writes nothing when no image was chosen, instead of a literal
`![]()` line
([#670](https://github.com/Adam-S-Daniel/cms-platform/pull/670), for
[#648](https://github.com/Adam-S-Daniel/cms-platform/issues/648)). The "View
page on site" banner (`live-url-banner.js`) is written into the fresh element
Decap builds on the `/new` to `/entries/<slug>` route change instead of being
skipped by its render cache, which left an empty strip until reload
([#674](https://github.com/Adam-S-Daniel/cms-platform/pull/674), for
[#641](https://github.com/Adam-S-Daniel/cms-platform/issues/641)). On desktop
(`min-width: 769px`, `admin-mobile.css`) the editor container is a flex column
so the Draft bar no longer makes it taller than its box and focus scrolls stop
sliding the Save/Publish toolbar off the top
([#678](https://github.com/Adam-S-Daniel/cms-platform/pull/678), for
[#640](https://github.com/Adam-S-Daniel/cms-platform/issues/640)). The three
new admin scripts are loaded in all three admin shells.
Consumers get all of it with their next platform bump: the theme and admin
config ship in the gem the bump moves, the reusable workflows are pinned by the
bump, and nothing under `infrastructure/`, `oauth-proxy/`, `examples/` or
`scaffold/` changed apart from the pins, so no bootstrap redeploy. Expect the
host loop's first daily run after the bump to go red if a consumer's `_tags/`
still holds an `e2e-` file.

**v0.1.138 — A malformed API response can no longer put its body into public output or a minted token into a log line; the Pages permalink field no longer defaults to a shared `/pages/`.**
A 2xx response whose body is not JSON makes `Response.json()` throw a
`SyntaxError` that quotes the start of the body, and the three `gh()` wrappers
let that message through to public CI output: `e2e/github-actions-poll.js`,
`scripts/diagnose-stuck-pr.js` and `scripts/auto-resolve-newline-conflict.js`
now catch the parse error and rethrow a body-free `SyntaxError` carrying
`err.status` (the e2e `gh()` keeps the `SyntaxError` type because
`cms-scheduled-publish-loop.spec.js` treats an empty 204 from `/dispatches` as
success by that type). `scripts/mint-app-token.js` had the same gap on its
`access_tokens` call, where the response body is the token itself and
`main()` logged `err.message` on an `::error::` line before `::add-mask::`
ran; it now fails with `HTTP <status>, body is not JSON`. `e2e/base.js` also
says `gh could not start: ENOENT` when `gh` cannot be spawned instead of
`gh exited null`, and the fixture-missing throw in
`cms-unpublish-republish-preview.spec.js` drops `{ cause: e }`, which
Playwright prints. New `e2e/api-error-body-redaction.test.js` runs the scripts
as child processes against a stubbed `fetch` and fake `gh` and asserts the
marker never appears
([#681](https://github.com/Adam-S-Daniel/cms-platform/pull/681), follow-up to
[#664](https://github.com/Adam-S-Daniel/cms-platform/pull/664)).
The admin's Pages collection no longer pre-fills `permalink` with `/pages/`:
every new page left at the default was written with the same permalink, so a
second page silently collided with the first. `theme/admin/config.base.yml`,
`config-local.base.yml` and `config-test.yml` drop the `default`, the field
stays required, and its pattern now rejects a bare `/pages/`
(`^/(?!pages/$).+/$`); the hint says a page is not added to the menu
automatically. New `e2e/pages-permalink-no-shared-default.test.js` locks it
([#665](https://github.com/Adam-S-Daniel/cms-platform/pull/665), for
[#639](https://github.com/Adam-S-Daniel/cms-platform/issues/639)).
Consumers get both with their next platform bump: the admin config is rendered
from the gem at every site build, and nothing under `infrastructure/` changed,
so no bootstrap redeploy.

**v0.1.137 — GitHub API response bodies stay out of public CI logs, artifacts and PR comments.**
The "Self-heal orphaned canary markers" step (`scripts/reset-orphaned-canary.sh`,
run by `cms-publish-loop-{prod,host,preview}` on public consumer repos) printed
a caught error's message or stack, which carried up to 300 bytes of the raw
GitHub API response body; it now logs only `HTTP <status> <type>` or the error
type ([#661](https://github.com/Adam-S-Daniel/cms-platform/pull/661)). The
shared e2e harness had the same leak by three routes (warning lines, thrown
errors printed by the `list` reporter and the live-failure PR comment, and
messages built from `e.message`): `gh()` in `e2e/github-actions-poll.js` now
throws status and URL only and keeps the body on `err.responseBody`, an exported
`describeError(e)` replaces `e.message` at every site that logs a caught `gh()`
error, and `scripts/diagnose-stuck-pr.js`, `scripts/auto-resolve-newline-conflict.js`
and `e2e/base.js`'s preview-PR lookup stop quoting response bodies or `gh api`
stderr ([#664](https://github.com/Adam-S-Daniel/cms-platform/pull/664)).
Consumers get it with their next platform bump; no template change, so no
bootstrap redeploy.

**v0.1.136 — the admin's status copy tells the truth on a coming-soon site and a new entry; plainer toasts; the Reviews link steps back and returns you where you were.**
On a gated site the draft bar and the Publish confirmation say visitors keep
seeing the coming-soon page until the site is switched on (gate state read from
the banner's presence, no second fetch); the draft label is now "Draft — not on
the site yet"; Decap's "Changes saved" is hidden on a never-saved new entry;
the publish bar reserves its row so fields no longer jump; "Unpublish" carries a
plain explanation; the reload toast drops developer vocabulary, sits
bottom-right and lasts 7s
([#633](https://github.com/Adam-S-Daniel/cms-platform/pull/633), part of
[#625](https://github.com/Adam-S-Daniel/cms-platform/issues/625)). The Reviews
link is small and faded (hidden below 768px), "Back to CMS" returns to the
admin hash you left (validated, `/admin/`-only), the list reserves room under
the floating pills, and the ~66px empty band above the editor toolbar on narrow
screens is gone ([#632](https://github.com/Adam-S-Daniel/cms-platform/pull/632),
part of [#625](https://github.com/Adam-S-Daniel/cms-platform/issues/625)).
Leftovers: [#658](https://github.com/Adam-S-Daniel/cms-platform/issues/658).

**v0.1.135 — the enforced admin CSP allows `blob:` fetches, so saving an entry with an uploaded image works again; the gate banner's link reloads from inside an entry; idle autosave no longer paints a half-filled entry red.**
The enforced (and Report-Only) admin CSP's `connect-src` now includes `blob:`:
Decap `fetch()`es an uploaded image's object URL before committing it, and
without it every save of an entry with a new upload failed with `TypeError:
Failed to fetch` on a site running `ADMIN_CSP_MODE=enforce`; consumers must
redeploy their bootstrap stack after the bump
([#630](https://github.com/Adam-S-Daniel/cms-platform/pull/630), for
[#627](https://github.com/Adam-S-Daniel/cms-platform/issues/627)). The
coming-soon banner's "Change this setting" link, clicked from an entry route,
now pushes the target URL and reloads instead of letting Decap do an
entry → entry hash navigation that opened Site Settings as an empty form under
"Changes saved" ([#629](https://github.com/Adam-S-Daniel/cms-platform/pull/629),
for [#624](https://github.com/Adam-S-Daniel/cms-platform/issues/624)).
`autosave-on-hide.js` skips its Save click while a required text field is
empty, so stepping away from a half-filled new entry no longer raises "… IS
REQUIRED." errors and the missed-field toast
([#631](https://github.com/Adam-S-Daniel/cms-platform/pull/631), part of
[#625](https://github.com/Adam-S-Daniel/cms-platform/issues/625)).

**v0.1.134 — the code-quality skill names golangci-lint's v2 config schema, and a release-bearing PR needs an independent review stamp to merge.**
`code-quality`'s "Adding a new language" step 2 now says to write a golangci-lint
v2 config (`version: "2"`, settings under `linters.settings`): in the skills-evals
fixture every with-skill trial had written the v1 shape
([#623](https://github.com/Adam-S-Daniel/cms-platform/pull/623)). The new
required check `release-review-gate` refuses to merge a release-bearing PR (a
plugin manifest `version` that differs from the merge base, or a `release/*`
head branch) unless its body carries `Independent review: CLEAN at <head sha>`
on a line of its own, with the full 40-character head sha; any push makes the
stamp stale, and a prerelease, cut from `main` with no PR, is not gated by it
([#620](https://github.com/Adam-S-Daniel/cms-platform/pull/620), part of
[#526](https://github.com/Adam-S-Daniel/cms-platform/issues/526)). Also: this
repo's own `skills.lock` re-pin
([#626](https://github.com/Adam-S-Daniel/cms-platform/pull/626)).

**v0.1.133 — stuck-PR triage checks the required contexts before calling a green-but-BLOCKED PR a caching bug, and leaves editors' own entries alone.**
`cms-stuck-pr-triage` §3 now diffs the base branch's required contexts (rulesets
plus classic protection) against the head sha's check runs and commit statuses,
then looks for a withdrawn context (a `skipped` run whose bare name matches a
required `X / Y` caller job), and reaches the GitHub merge-state caching diagnosis
only when both come back clean: a required context with no publisher is a
settings change for a human, and a withdrawn context needs a fresh push, not a
nudge. §4's close of a `pending_publish` PR applies only to a loop-owned PR
(labeled `automated-test`, or the unpublish canary branch); anything else is an
editor's entry and is left alone
([#614](https://github.com/Adam-S-Daniel/cms-platform/pull/614)).

**v0.1.132 — an infrastructure redeploy keeps the deployed admin CSP mode, and platform CI runs the fixture site's browser specs.**
`infrastructure/bootstrap/deploy.sh` no longer defaults `ADMIN_CSP_MODE` to
`report-only`: when the variable is unset it reads the stack's deployed
`AdminCspMode` and sends it back, falling back to `report-only` only for a stack
that does not exist yet, so a redeploy cannot silently downgrade an enforcing
site ([#611](https://github.com/Adam-S-Daniel/cms-platform/pull/611)). The new
"Self fixture E2E" workflow runs `e2e/fixture-site`'s admin browser specs on
every platform PR and push to `main` as a required check
([#613](https://github.com/Adam-S-Daniel/cms-platform/pull/613)). Also: the
skills registry marketplace is named `adam-agentskills` throughout and a
nonexistent canary probe is no longer cited
([#612](https://github.com/Adam-S-Daniel/cms-platform/pull/612)), and stale facts
in the repo-owned skills and `AGENTS.md` found by a prompt audit are fixed
([#605](https://github.com/Adam-S-Daniel/cms-platform/pull/605)).

**v0.1.131 — Decap's "Publish now" arms `cms/ready` instead of dead-ending, rearming tolerates a missing label, and browser diagnostics stay out of public logs.**
On the production shell, Decap's own Publish dropdown stays on screen until the
progress poller finds the entry's PR (up to 30 s after saving an existing
entry), and its handler alerts `Please update status to "Ready"` with no Status
control to fix it. `publish-button.js` now catches "Publish now" (and "…and
create new" / "…and duplicate") in the capture phase and runs the platform's
`cms/ready` route instead; the published-entry and Status dropdowns pass through
([#608](https://github.com/Adam-S-Daniel/cms-platform/pull/608)). Rearming reads
the PR's current labels uncached, skips the DELETE when `cms/ready` is absent and
accepts a racing DELETE 404; the admin and review pages declare the theme's SVG
icon so the browser no longer probes `/favicon.ico`, and the rejection comment
field has a visible label ([#607](https://github.com/Adam-S-Daniel/cms-platform/pull/607)).
The reusable workflows keep Playwright output in log artifacts and print only
aggregate counts, so DOM text and unpublished content no longer reach public
Actions logs; the label-handler lint follows sinks through `.bind`/`.call`/`.apply`
([#601](https://github.com/Adam-S-Daniel/cms-platform/pull/601)). Also: faster
node unit lints ([#609](https://github.com/Adam-S-Daniel/cms-platform/pull/609))
and publish-latency tracker updates ([#602](https://github.com/Adam-S-Daniel/cms-platform/pull/602)).

**v0.1.130 — an unpublished upload renders in the editor and Live Preview, and production 404s are no longer cacheable.**
Decap treats the absolute `public_folder` (`/assets/images/uploads`) as a URL,
so a just-uploaded image rendered from the admin's origin and 404'd until the
post published. The gem-shipped `admin/draft-media-fallback.js` retries such an
image once, from the uploaded File or from the entry's `cms/` branch through
the Contents API, in the editor and on `/preview/` (which now receives the
entry slug from `preview-bridge.js`). Production deploys upload `404.html` with
`no-cache, must-revalidate` instead of a day-long max-age, which CloudFront
passed through on every miss and which kept that 404 cached in the editor's
browser after publish ([#597](https://github.com/Adam-S-Daniel/cms-platform/pull/597)).

**v0.1.129 — automation escapes repository-controlled log output, and label-error and fixture-save regressions cover more cases.**
The Dependabot manifest-path checker prefixes each listed path with `  - ` and
captures failed Git diff stderr as a labeled diagnostic with percent/CR/LF
escaping; unreadable diffs still discard partial output, return status 2, and
set `safe=false` ([#590](https://github.com/Adam-S-Daniel/cms-platform/pull/590)).
Consumers receive this checker through the reusable `dependabot-auto-merge`
workflow, which sparse-checks `scripts/check-dependabot-manifest-paths.sh` from
the platform at the caller's pinned ref. The offline Decap save regression also
exercises the actual front-matter listener, preSave, and YAML serializer for a
fixture-like title in a non-Posts collection: its normal hidden default is
preserved without adding robots or sitemap exclusions
([#590](https://github.com/Adam-S-Daniel/cms-platform/pull/590)).

Visual regression lists the same checked NUL-delimited diff used for salience,
and the Dependabot re-arm sweep captures and labels failed Git stderr while
preserving its failed-PR count, write refusal, and nonzero final status. The
same display-only escaping now protects preview-media and editorial path logs,
theme-spec group names, stale CMS cleanup paths, platform-bump diagnostics, and
deploy commit metadata. PDF publication escapes annotations and archive-key
errors and fails closed with an escaped file-specific diagnostic on a real
entry read error. Filenames and generated file bytes keep their original values
([#593](https://github.com/Adam-S-Daniel/cms-platform/pull/593)).

The `createLabel` AST lint resolves additional output sinks, aliases, and
lexically scoped error bindings, with 332 added regression cases and bounded
controls. This strengthens static coverage without changing existing label
handlers. Its documented limit remains: nested function bodies are excluded
from handler report/output scanning whether called or uncalled; taint collection
still visits them conservatively, and explicit `allSettled` inspection scans
its callbacks ([#591](https://github.com/Adam-S-Daniel/cms-platform/pull/591)).
Agent tooling also hardens optional fleet-delivery receipt reads and writes to
regular files and arms the detached writer's deadline before Python site startup
([#592](https://github.com/Adam-S-Daniel/cms-platform/pull/592)); synced fleet
guidance adds the owner's `on-hold` rule
([#594](https://github.com/Adam-S-Daniel/cms-platform/pull/594)). These tooling
syncs do not change rendered site or admin assets.

**v0.1.128 — the production media round-trip skips consumers that disable Posts.**
The production media round-trip checks the site's `cms.base_collections` Posts setting
before browser, credential, fixture, or API work, so an opted-out consumer skips
instead of waiting for a missing Posts sidebar link. Consumers that keep Posts
continue to run the round-trip, including a Posts-only fixture without existing
posts or canaries. The guard-registry regressions enforce the source guard and
its placement after workflow opt-in
([#587](https://github.com/Adam-S-Daniel/cms-platform/pull/587)); this addresses
the media-spec recurrence of
[#33](https://github.com/Adam-S-Daniel/cms-platform/issues/33).

**v0.1.127 — publishing follows the configured destination, fixture posts stay out of public indexes, and automation reports failures safely.**
Publication links, confirmations, hints, toasts, list statuses, and preview deployment pills
now follow the destination in the served configuration when it differs from the admin tab's
host ([#576](https://github.com/Adam-S-Daniel/cms-platform/pull/576),
[#583](https://github.com/Adam-S-Daniel/cms-platform/pull/583)). The destination-origin helper
preserves HTTP(S) protocol and port; the publish button keeps its injected canonical fallback
while configuration is pending or unreadable. Slug-collision probes and preview coordination
keep the tab origin, and the branch banner still describes the opened preview.
Fixture exclusion runs at Jekyll's `post_read` hook, after front matter is loaded and before
generators run: ordinary filenames marked `test_fixture: true` and `e2e-` slugs are excluded
from feeds, sitemap, listings, and tag aggregation; explicit slugs govern classification,
while direct post pages and collection documents remain available
([#574](https://github.com/Adam-S-Daniel/cms-platform/pull/574)).

Label-creation handlers now warn on unexpected failures with a numeric HTTP status
(or `unknown`) and a bounded error type, while preserving the existing-label exemption;
the label lint also stops counting inherited object properties such as `toString`
([#571](https://github.com/Adam-S-Daniel/cms-platform/pull/571)). Platform bumps validate
release SHAs and diagnose CRLF in `platform.lock`, proxy deploys reject raw apex whitespace
before normalization, and failed committed-diff reads select every applicable spec
([#572](https://github.com/Adam-S-Daniel/cms-platform/pull/572)). Failed bootstrap-stack
recovery messages print the delete-stack command without executing it; salience regressions
exercise shell-syntax paths and base branches
([#577](https://github.com/Adam-S-Daniel/cms-platform/pull/577)). Dependabot's manifest gate
and sweep read checked NUL-delimited diffs, preserve unusual path characters, escape paths
for workflow logs and annotations, and skip writes for a PR whose diagnostic diff cannot
be read ([#582](https://github.com/Adam-S-Daniel/cms-platform/pull/582)).

The `createLabel` lint follows additional promise handlers and derived error values
([#575](https://github.com/Adam-S-Daniel/cms-platform/pull/575)), then checks reconstructed
exceptions, more logging/output sinks, and array mutations
([#581](https://github.com/Adam-S-Daniel/cms-platform/pull/581)); these widen static checks,
not site runtime behavior. A new contributor-boundary lint checks platform and consumer
callers for privileged triggers, token permissions, secret inheritance, head references,
and artifact downloads; the docs explain preview sign-in trust and the lint's limits
([#579](https://github.com/Adam-S-Daniel/cms-platform/pull/579)), including local composite
actions that wrap downloads ([#582](https://github.com/Adam-S-Daniel/cms-platform/pull/582)).
Offline regressions preserve historical bump comments and document why the bump to
v0.1.126 still executed the older reusable
([#573](https://github.com/Adam-S-Daniel/cms-platform/pull/573)); real-build tests parse
fixture robots tags, feed entries, and sitemap URLs and rebuild after an offline edit
([#578](https://github.com/Adam-S-Daniel/cms-platform/pull/578)); Decap's actual save and
front-matter code is exercised for fixture markers and an ordinary-post control, without
claiming live persistence ([#584](https://github.com/Adam-S-Daniel/cms-platform/pull/584)).
The fleet-memory and skills-bootstrap SessionStart hooks now also match forked sessions
([#580](https://github.com/Adam-S-Daniel/cms-platform/pull/580)).

**v0.1.126 — the proxy and the bootstrap deploy stop trusting their inputs, the editor tells the truth about previews, and platform merges need three more checks.**
The OAuth proxy honors a `*` entry in `ALLOWED_ORIGINS` only at or beneath the site's apex
(`APEX_DOMAIN`, which becomes `SiteApex` in the stack), so `https://*.co.uk` and
`https://*.github.io` no longer pass; with no apex every wildcard is refused or dropped.
`deploy.sh` also warns when no `preview-*` origin is allowed, and the docs record the
one-sign-in-per-cookie-context limit (#560). `infrastructure/bootstrap/deploy.sh` now minifies
the template through a YAML parser and sends it inline, which brings it back under the CLI's
51,200-byte limit that v0.1.125 broke, and applies it through a change set that refuses any
removal or replacement unless `ALLOW_DESTRUCTIVE_CHANGES=1` is set; it names its stack from
`BOOTSTRAP_STACK_NAME` rather than the proxy's `STACK_NAME`, and a first-time create needs
`ALLOW_STACK_CREATE=1` (#566 and #567; the S3 upload #566 added was replaced by #567 before
any release). In the editor, the site-gate banner reads `site_live` at the branch the served
`config.yml` is bound to, so a preview reports its own value, and host labels resolve to the
publishing destination (#557); deployment status copy distinguishes each GitHub state and the
preview-only label no longer overpromises (#558); Markdown tables scroll inside their own box
and fixed-width iframes shrink to the page on a phone (#555). `platform-bump` rewrites only
real pins through the new `scripts/rewrite-platform-pins.js`, so prose that merely names the
current version is left alone (#559). Visual-salience detection reads paths NUL-delimited and
proves a merge base instead of fetching full history (#565). New tests: a skill freshness lint
that checks every path, workflow, secret and CFN name a `SKILL.md` cites (#563), and a shared
PDF-field test on the fixture site with UI-created prod test posts marked `noindex` (#564).
`repo-settings.yml` now requires `python-unit-tests`, `cfn-lint` and `scan / scan` on platform
PRs besides the original four, `cfn-lint` is pinned to 1.57.0 and no longer
`continue-on-error` (#561). Docs and housekeeping: two agent-memory lessons promoted into
`docs/CI-INVARIANTS.md` (#554), `AGENTS.md` shrunk under a 28 KiB budget (#556) and its managed
block re-synced (#562). **Operator notes.** (a) An OAuth proxy site whose `ALLOWED_ORIGINS` has
a wildcard entry must set `APEX_DOMAIN` in its `site-params.env`; the proxy deploy stops with a
clear error without it. (b) The bootstrap deploy takes its stack name from
`BOOTSTRAP_STACK_NAME` (default `<prefix>-bootstrap`), a first-time create needs
`ALLOW_STACK_CREATE=1`, and the template is minified and sent inline behind the change-set
guard. (c) Three more required checks apply to platform PRs, once the `repo-settings` apply
for #561 has run.

**v0.1.125 — the editor's token gets less to fear: security headers, an opt-in admin origin, a same-origin RUM client, and a probe that names the live proxy build.**
Both CloudFront distributions in the bootstrap stack attach a response headers policy (HSTS,
`nosniff`, `Referrer-Policy`, same-origin framing), and `/admin/*` adds a
Content-Security-Policy that is sent Report-Only until a site sets `AdminCspMode=enforce`
(#546). A site can serve the editor from its own host by setting `AdminDomainName` and
`cms.admin_origin`: a separate distribution over the bucket's REST endpoint that serves only
`/admin/`, answers a miss with a script-free page and sends every other GET back to the apex;
it is off by default (#549). The CloudWatch RUM client is now the exact `aws-rum-web` 1.25.0
bundle, shipped in the gem and loaded from the site's own origin, because the RUM CDN's CORS
behavior rules out an integrity hash; the include's render test, which no lane ran, now runs
through real Liquid in `ruby-theme-specs` (#551). The OAuth proxy's `/prod/health` reports its
release and a digest of the deployed handler, a dictated daily `oauth-proxy-build` caller goes
red when a site's live proxy is not the one its `platform.lock` pins, `platform-bump` seeds a
missing delegating deploy wrapper, and `oauth-proxy/deploy.sh` refuses placeholder credentials
and keeps the stack's own when none are given (#547). The proxy's default scope narrows from
`user` to `read:user`, and `docs/ADMIN-AUTH-SECURITY.md` records the GitHub App sign-in
evaluation with its spike checklist (#548). **After the bump alone, only the RUM client changes
on a site.** The headers need a bootstrap-stack deploy, the scope and the build report need a
proxy redeploy (the new probe is red until then), and the admin origin is opt-in; each runbook
is in `docs/ADMIN-AUTH-SECURITY.md`.

**v0.1.124 — the admin sign-in checks who it is talking to, and the Decap bundle carries an integrity hash.**
The OAuth proxy's callback page used to answer the `authorizing:github` handshake from any
window and address the token to whichever origin asked; it now releases the token only to the
window that opened it, and only when that origin matches `ALLOWED_ORIGINS` — a real allowlist
of `https://` origins, where `*` inside one host label covers per-PR preview hosts and a bare
`*` is refused. The proxy also mints `state` itself, pins it in a `__Host-` cookie and checks
it before contacting GitHub, and serves its pages `no-store` under a nonce CSP. The Reviews and
Health dashboards accept a login message only from the proxy's origin and the popup they
opened. All three admin shells load `decap-cms` with a Subresource Integrity hash. The proxy's
pytest suite, which no CI lane ran, joins `python-unit-tests`, and a new lint runs the callback
page's script to prove who receives the token (#520). **The `oauth-proxy/` half is live on a
site only after that site redeploys the proxy** — a consumer bump moves the dashboards and the
hash, not the Lambda; steps, the `ALLOWED_ORIGINS` value a site with preview admins needs, and
a credential-free probe are in `docs/ADMIN-AUTH-SECURITY.md`. Also in this release: the shelved
content-publish-latency design is recorded in `docs/CONTENT-PUBLISH-LATENCY.md` (#513).

**v0.1.123 — shared PDF fields stay consistent, and publishing status names the site being updated.**
The field library now offers one opt-in archived-PDF group: the private file name, explicit public
switch and optional button label travel together when a site schema references it. Its public-PDF
labels and help text resolve the current admin hostname, so production names the canonical site
while a preview names that preview. The same destination rule now reaches the remaining publishing
surfaces: update pills, the Posts-list summary and automatic-check descriptions name the actual
production or preview host. Refresh and sign-in hints use plain publishing language. The pure
entry-status model still receives those hostnames as options and does not read browser state.

**v0.1.122 — cross-post fires the Cross-post watcher routine; platform-bump drops its weekly cron.**
After every push run on a site with a configured leg, and after a failed weekly LinkedIn
token check, the reusable `cross-post.yml` fires the Claude Code "Cross-post watcher"
routine through its API trigger (secret `CLAUDE_ROUTINE_CROSSPOSTWATCHER`, forwarded by
the thin caller; routine id from the caller's `vars.CROSS_POST_WATCHER_ROUTINE_ID`). It
never fires on `workflow_dispatch`, so the watcher's backfills cannot loop (#509). The
thin `platform-bump` caller drops its `0 7 * * 1` schedule: an audit of all 35 scheduled
runs across both consumers found none ever bumped anything, the release-time dispatch
always had; `release.yml`'s fail-open warnings now name the consumer left behind and
the re-dispatch command (#510).

**v0.1.121 — cross-post detects non-ASCII post paths and stops double-quoting quotations.**
`cross_post.py detect` parsed `git diff --name-status`, whose default `core.quotePath`
C-quotes a non-ASCII path, so adamdaniel.ai's post *Quoting Anthropic’s Thariq Shihipar*
(a `’` in its filename) read as missing and was silently never cross-posted — every leg
skipped, run 36885515169 green. Detect now parses `git diff -z` and fails loudly when
a listed path cannot be read. A blockquote already carrying its own quotation marks is
no longer wrapped in straight quotes too (`"“…”"` on Mastodon and LinkedIn) (#507).

**v0.1.120 — the e2e install caches apt's `.deb`s, and the admin projects run as 3 shards.**
Over 700 consumer e2e project jobs the apt archive fetch was 2 s at the median and
1558 s at the max (`azure.archive.ubuntu.com` at ~83-100 KB/s); one webkit lane's
130 MB took 25 min 58 s, kept adamdaniel.ai canary PR #3921 from merging, and
failed host-loop run 36750741941 at its 40-minute budget. The
`install-playwright-browsers` composite now restores apt's downloaded `.deb`s from
`actions/cache` before the unchanged (unbounded, retried) apt phase, so a hit
fetches nothing; only a default-branch run saves. New reusable
`warm-e2e-apt-cache.yml` (thin caller: daily `schedule` + `workflow_dispatch`)
seeds every engine `ci-matrix.js --engines` lists; `platform-bump` seeds the caller.
`e2e-tests.yml` splits `chromium-desktop-3k` and `webkit-iphone16` into three
`--shard` jobs each (14 jobs, named `project (<slot>)`); `e2e / e2e` stays the only
required context. Validated on both consumers: cache-hit gate 218 → 158 s
(adamdaniel.ai) and 165 → 142 s (jodidaniel.com) median, against a 225 / 492 /
1662 s and 166 / 219 / 598 s median / p90 / max baseline, for ~28% more runner
time (#503). Measurements and rejected alternatives: `docs/E2E-PARALLELISM.md`.

**v0.1.119 — `ci-watcher-loops` covers Claude Code's watcher time limits.**
Claude Code 2.1.285 stops a background `Bash` command at its `timeout`
(default 30 min, max 2 h), and a `Monitor` expires at 30 min at most, so a
host-loop run (`timeout-minutes: 150`) can outlast any single watcher. The
skill now says to pass `timeout` explicitly, to treat a stop notice as "re-check
the run" rather than "the run finished", and to re-arm a single-run watcher; it
is scoped to Claude Code, since another harness has its own limits.
`docs/OPERATIONS.md` points to it. Limits measured on 2.1.285 (#497, #498,
#501). Also: `docs/` records that the consumer rearm-sweep secrets rollout is
automated since v0.1.118 (#499); this repo's own `skills.lock` re-pin and
skills-bootstrap SessionStart hook (#484, #496); a dev-dependency bump (#500).

**v0.1.118 — `platform-bump` reconciles thin-caller `secrets:` maps.**
v0.1.113 (#467) added `app_private_key` to the `dependabot-rearm-sweep`
template and nothing moved it into consumers, so both v0.1.114 bump PRs
(adamdaniel.ai#3891, jodidaniel.com#281) failed `workflow-content: DRIFT ...
secrets: map` until it was added by hand. `platform-bump` now runs
`scripts/reconcile-caller-secrets.js` at the new ref, in the bump commit: keys
the template gained are added, dropped keys removed, changed values updated,
with the consumer's comments kept; anything it cannot splice safely is left
alone and flagged in the PR body. It takes effect from the first bump run by a
`platform-bump` caller pinned at v0.1.118 or later (#491). Locked by
`e2e/platform-bump-secrets-reconcile.test.js`; documented in
`docs/PIN-CONSISTENCY.md`.

**v0.1.117 — a quotation post's Substack draft renders as a Note.**
When a post's first block (after any heading) is a blockquote,
`<slug>.substack.html` now holds the bold title, the quote and the post URL,
the layout the owner pasted by hand as a Substack Note for the 2026-09-28
Simon Willison post, instead of the full article. Locked by
`scripts/cross_post/tests/test_render.py`; documented in
`docs/CROSS-POSTING.md`.

**v0.1.116 — `<link rel="me">` for each cross-post profile.**
A site lists its cross-post profiles under `_config.yml` `cross_post.profiles`
(mastodon, linkedin, substack, ...), and the theme's `default.html` head renders
one `<link rel="me">` per non-blank entry through `_includes/rel-me.html`, so
Mastodon can verify the site on the profile. The `rel_me_urls` filter fails the
build on any value that is not an absolute `https://` URL. Locked by
`theme/spec/rel_me_filter_test.rb`; documented in `docs/CROSS-POSTING.md`.

**v0.1.115 — cross-post sends each target plain text or HTML, never raw Markdown.**
The 2026-09-28 LinkedIn post (adamdaniel.ai run 36615868857) read
`> The more time … > > We can do …`: the excerpt was the first Markdown
paragraph with its whitespace collapsed, and none of the targets renders
Markdown. Excerpts now come from a `markdown-it-py` parse rendered to plain
text, with a blockquote's paragraphs wrapped in straight double quotes, as
the owner hand-edited that post. Substack gets `<slug>.substack.html` to paste
as rich text, since its editor shows pasted Markdown literally. The reusable
installs pinned `markdown-it-py`/`mdurl`/`pyyaml` after `setup-python`.
`docs/CROSS-POSTING.md` has the per-target format table.

**v0.1.114 — a failed Mastodon leg no longer skips LinkedIn in `cross-post.yml`.**
adamdaniel.ai run 36430252461 (2026-09-28) published a post whose Mastodon
leg failed with HTTP 401, and LinkedIn was skipped: a step `if:` with no
status function gets GitHub's implicit `success()`. The post reached neither
network. Post to Mastodon now carries `continue-on-error` (`id: mastodon`),
LinkedIn still waits on every earlier gate, and a final `Fail if the Mastodon
leg failed` step turns the run red. Locked by
`scripts/cross_post/tests/test_workflow_shape.py`.

**v0.1.113 — the admin's publish status tells the truth end to end, a post's URL is pinned on save, and every slugify is Jekyll's (#475); the bar links its checks to their run (#473); the rearm sweep refreshes stale workflow-file Dependabot PRs (#467).**
One real publish on adamdaniel.ai (adamdaniel.ai#3857, 2026-09-28) hit five
defects. (1) Retitling a post after its first save left Jekyll serving the old
file-name address while the admin and the required cms-preview-url /
console-clean checks derived the new title's; the new `slug-pin.js` fills an
empty URL Slug on Save (new post: from the title; existing post: its file slug,
verbatim), with guards for Decap's Duplicate and for an address already taken.
(2) After Save → Publish the bar read the PREVIOUS commit's failed checks,
because `/pulls` reports `head.sha` with a lag; the poller and the posts list
now read the branch tip. (3) Between merge and deploy the bar vanished and the
"View page on site" link stayed on the torn-down preview; the poller now holds
"Going live" until production covers the merge, and the banner follows it.
(4) Checks are named in plain English, as "x of y". (5) The ETA is measured
(first check → merged median 3.9 min; merged → deployed 0.67 min) and counts
to live. Separately, all five hand-rolled slugify copies are now exact ports of
`Jekyll::Utils.slugify`, tested against a golden file generated by real Jekyll
and re-checked against each consumer's own Jekyll (`jekyll-slugify-oracle`):
the JS copies had disagreed with Jekyll on every non-ASCII title.

**v0.1.112 — the sweep retires a scheduled-publish PR that only flips a loop fixture (#460); the stale lane trusts the window listing (#459); node-unit-lints caches browsers (#461).**
adamdaniel.ai's `cms-scheduled-publish-loop` failed every day from 2026-09-08
(adamdaniel.ai issue #3591). Its fixture PR #3589 never merged while
`prerelease-guard` was red on every PR (the `decap-cms-lib-util@3.8.1` npm
break, fixed in c1d04ca). Then the `_posts/` orphan sweep deleted the fixture
from main, leaving a permanent modify/delete conflict. The scheduler's stacking
guard and the loop's preflight both refuse while any
`cms/posts/scheduled-publish-*` PR is open, and nothing retired one, because
that prefix is shared with real scheduled posts. `sweep-stale-cms-prs.yml` now
closes such a PR once it is older than the threshold, but only when EVERY
changed file is `_posts/2099-12-31-e2e-scheduled-publish-<n>.md`. It runs before
the orphan step and fails closed on a missing file list. #459 stops the
no-recent-success lane from alerting on a stale history snapshot when the
window listing holds a recent success (jodidaniel/jodidaniel.com#264). #461 is
CI-only.

**v0.1.111 — the Mastodon dedupe needs read:statuses; a refused lookup now fails the leg (#442); the preview-hostname editor test is guarded for base_collections opt-outs (#33).**
The second fix unblocks jodidaniel.com's bump, whose required `e2e / e2e` went
red on v0.1.110 (jodidaniel/jodidaniel.com run 35792558914). The cause was
v0.1.110's new test "preview editor names its preview and canonical hosts in
the UI" (#446). It loads the production admin shell `/admin/index.html`,
whose rendered `config.yml` honours `cms.base_collections`, and it waits for a
Posts link that a posts-less consumer never renders. The test now carries the
#33 registry guard (#453). The file's `index-test.html` tests keep running.
The drift lint that should have caught it also gains a new class, CLASS F: a
test that reaches a function navigating `/admin/index.html` and waiting for
or routing to a base collection must be guarded. It is AST-based and was red
against the unguarded spec.

The Mastodon half (#454):
`_find_existing_status`'s duplicate-post lookup (`GET
/api/v1/accounts/{id}/statuses`) needs the `read:statuses` scope when called
with a user token, but the token minted per v0.1.110's guidance carried only
`profile` + `write:statuses`, so the lookup always came back 403 and the
existing non-200 handling silently warned and posted anyway — the duplicate
check never actually ran. `_find_existing_status` now treats a 401 or 403
specially: it prints an `::error::` naming the missing scope and raises
`SystemExit(1)`, so nothing is posted for that post or any later post in the
run; every other non-200 (5xx, a `0` from a network error, 404, and so on)
keeps the old warn-and-post-anyway behavior. The required scopes are now
`profile` + `read:statuses` + `write:statuses` everywhere they're documented.
`scripts/cross_post/`'s suite grows from 195 to 197 tests. Full writeup:
`docs/CROSS-POSTING.md` "Creating the Mastodon app token" and "Dedupe /
idempotency".

**v0.1.110 — LinkedIn cross-posting leg (#442).**
`cross-post.yml` gains a third, off-by-default leg: `linkedin: true` shares
each newly-published post to the token owner's LinkedIn profile as an
article card (`POST /rest/posts` with `content.article`; the post's
`featured_image` is uploaded through `/rest/images?action=initializeUpload`
as the card's thumbnail, and any failure there only drops the thumbnail).
The commentary is LinkedIn "little text", so the title and excerpt are
backslash-escaped and tags become `{hashtag|\#|Word}` templates; every
`/rest` call pins `LinkedIn-Version` to the `LINKEDIN_API_VERSION` constant
(`202609`), and a sunset version's HTTP 426 names the constant to bump.
LinkedIn has no dedupe, so the leg is one-shot by construction — it only
fires when detect sees a post newly published, never retries (a 5xx or a
dropped connection MAY have posted, and the error says to check the profile
first), and a new `targets` input (`all` / `mastodon` / `linkedin` /
`substack`, a dispatch choice in the template) re-runs exactly one leg so a
retry of one cannot double-post another. The member token lives 60 days and
cannot be refreshed, so the template adds a weekly `schedule` whose run ONLY
checks the token's age from `vars.LINKEDIN_TOKEN_MINTED`: red from day 50 so
the fleet's scheduled-run-health audit files an issue in time; the posting
leg warns from day 50 and refuses to post (no request) from day 60. New
secret `LINKEDIN_ACCESS_TOKEN` (optional; unset skips the leg with a
`::warning::`), exempted from `consumer-pat-secrets-lint` as a non-GitHub
service token. As with Mastodon, no token, `Authorization` header or
response body is ever printed. `scripts/cross_post/`'s suite grows from 106
to 195 tests (new `test_linkedin.py`, plus CLI and workflow-shape cases).
Full writeup: `docs/CROSS-POSTING.md` "LinkedIn leg", plus the activation and
rotation runbooks recorded from adamdaniel.ai's activation.

Validated on adamdaniel.ai through prerelease `v0.1.110-rc.2`, with dry-run
dispatches from a smoke branch. The first had no token and skipped with the
warning (run 35779643480). The second used Adam's real token: `/v2/userinfo`
resolved the member and the card rendered (run 35791214711). No live post was
made: both existing posts were already on LinkedIn, and the API has no
unlisted visibility. So the first real POST, and the `sub`-derived author URN
with it, is the next newly published post. Also in this release:
cms-platform#445 (the Mastodon token needs `profile` + `write:statuses`) and
cms-platform#446 (the editor-publishing copy, previously shipped only as
`v0.1.110-rc.1`), plus dependency bumps #448 and #449.

**v0.1.109 — automated cross-posting to Mastodon + Substack Markdown (#442).**
Ported from adamdaniel.ai's site-local prototype (`scripts/cross_post/cross_post.py`
+ its own `cross-post.yml`, 88 pytest tests): a new `cross-post.yml` reusable
+ thin-caller template detects a newly-published `_posts/*.md` (from a push's
before/after diff, or a `post_path` dispatch input for a backfill/re-run),
waits for the production deploy to actually be live, verifies the post's
public URL serves a 200, then optionally posts a Mastodon status
(idempotent — dedupes against the account's recent statuses, carries an
`Idempotency-Key`) and optionally renders a Substack-ready Markdown draft
(job summary + `cross-post-<run_id>` artifact; Substack has no publish API,
so that leg is always paste-by-hand). Both legs are off by default
(`mastodon_instance: ""`, `substack: false`) — a site that adopts the caller
before wiring either gets one `::notice::` and nothing else. Fixture posts
(`test_fixture: true`, an `e2e-`-slugged, or the prod-loop `2099-*` canaries)
are skipped by the script itself and, redundantly, by the caller's `paths:`
exclusion, which saves the run entirely rather than paying for a
detect-and-skip.

`await-prod-deploy` is invoked by the LOCAL path the platform checkout
produces (`./.cms-platform/.github/actions/await-prod-deploy`), never a
remote `Adam-S-Daniel/cms-platform/.github/actions/await-prod-deploy@<ref>`
— a consumer enforcing `sha_pinning_required` rejects a cross-repository
composite pinned by tag outright ("all actions must be pinned to a
full-length commit SHA"), and a composite is deliberately never
SHA-pinned-with-a-comment fleet-wide (`docs/PIN-CONSISTENCY.md`). The
platform's own prod-mutating loop reusables already sidestep this the same
way; `cross-post.yml` follows their shape rather than reinventing one.

`scripts/cross_post/`'s pytest suite (104 tests, including a new
`test_workflow_shape.py` that lint-locks the reusable's inputs/secret/
permissions/pins/no-inline-interpolation and the template's trigger/inputs/
`with:`-keys/secrets map) runs in a new `python-unit-tests` job in
`self-ci.yml` — deliberately NOT one of the four required contexts, so
adding it cannot itself gate a merge. Full writeup: `docs/CROSS-POSTING.md`.

**v0.1.108 — a fleet caller takes the platform version from the job context,
and a caller that stops moving goes red (#424).**
Nine repos call `scheduled-run-health.yml`. Until this release only the two
consumer sites ever moved, because `platform-bump` owns their pins; the other
seven named the platform version TWICE — `uses: …@vX.Y.Z` and
`with: platform_ref: vX.Y.Z` — and Dependabot's `github-actions` ecosystem can
move only the first. Measured 2026-09-15 from the remote (`gh repo list` for
both owners, then every default branch's `.github/workflows/*` through the
contents API, refs parsed with the `yaml` package): six sat on `v0.1.87`,
twenty releases behind, and GHA-bench was half-bumped at `uses:@v0.1.106` with
`platform_ref: v0.1.87` — so its audit passed `--stale-days` and
`--no-stale-scan` to a v0.1.87 script that knows neither flag, skipped #313's
no-recent-success lane, and reported GREEN. #283 diagnosed this on 2026-08-20,
shipped the pin-agreement lint (#296) that no fleet repo ever adopted, and was
closed without a fix.

**The reusable now names its own version**, which is #283's option 3 and was
unreachable when #283 was written. GitHub's job context carries
`job.workflow_repository`, `job.workflow_sha` and `job.workflow_ref`
([actions/runner#4335](https://github.com/actions/runner/pull/4335), merged
2026-04-10, shipped from runner v2.334.0), and inside a reusable workflow they
describe the REUSABLE's file rather than the caller's. So `jobs.audit` resolves
its own repository and commit and checks the audit script out there: the
caller's `uses:@` ref becomes the only version that matters, and a Dependabot
bump of that one ref is atomic by construction. The skew class is removed, not
detected.

Three details are decisions, not accidents. It reads `toJSON(job)` in shell
with `jq` rather than `${{ job.workflow_sha }}`, because actionlint types `job`
as a STRICT object that does not carry those four properties — at the 1.7.7
this repo pins and at the latest 1.7.12
([rhysd/actionlint#647](https://github.com/rhysd/actionlint/issues/647)) — so
the direct form reds the REQUIRED actionlint lane; reading it in shell also
gives the step somewhere to validate each value. An empty or malformed
`workflow_*` fails the step loudly instead of falling back to a guessed ref,
because a guess is the silent-green failure the issue is about. And
`platform_ref` / `platform_repo` are still ACCEPTED, defaulting to `""`, but
neither selects the checkout any more: removing an input would startup-fail
every existing caller on the very bump that delivers this change, silencing the
audit it repairs. A disagreeing value now produces a `::warning::` naming both
values and asking for the line to be deleted. Proven live before merge on run
35019665472 — a dry-run dispatch of the self-caller on the PR branch, whose job
context named `…/scheduled-run-health.yml@refs/heads/<branch>`, the reusable's
own file and not the calling `self-scheduled-run-health.yml`, with the script
checked out at that exact sha.

**Self-resolution does nothing for a caller that never bumps at all** — that
caller is internally consistent and reports green forever on an ever-older
script. So `scripts/check-platform-currency.js` runs as the job's last step: it
lists the platform's releases, finds the LOWEST release that supersedes the
caller's pin, and fails once that release has been available longer than
`behind_days`. It runs AFTER the audit, so a stale caller still gets audited,
and the next day's audit reports the red scheduled run into the same
`ci`-labelled tracking issue — the alert reaches the existing channel rather
than needing a new one. A non-release ref (a branch or a sha, such as this
repo's own self-caller at `main`) is skipped, drafts and prereleases are never
candidates, and a fetch failure exits 2 printing only `gh exited <status>`,
never a response body. It lives in the reusable rather than in a central sweep
so that every caller reports on itself: no list of callers to maintain, a
private caller's finding stays in that private repo, and it fires however the
caller got stuck.

**`behind_days` is 14, and no cooldown is in that sum.** The fleet's 7-day
Dependabot cooldown is for third-party code this account does not control; a
cms-platform release is this account's own, gated by its own required checks,
so holding one back only lengthens the window in which a caller runs an audit
the platform has already repaired. A caller repo exempts it with
`cooldown: exclude: ["Adam-S-Daniel/cms-platform/*"]`, which Dependabot opens
immediately while every third-party action keeps the 7-day wait, and the two
consumer sites never waited at all because `platform-bump` adopts a release as
soon as it is cut. 14 = up to 7 days until the next weekly Dependabot run
notices the release + 7 days to merge the PR it opens. The decision, the
measured fleet state and every rejected option (the lint alone, extending
`platform-bump`, a bot syncing `platform_ref` on Dependabot branches, a
composite action, an OIDC claim, a central sweep) are in the new
`docs/FLEET-CALLER-CURRENCY.md`; `AGENTS.md` and `docs/PIN-CONSISTENCY.md`
point at it.

Adopting this takes one commit per fleet caller, and it can be written the day
this release is cut: move `uses:@` to it, DELETE the `platform_ref:` line, and
in the same commit — never earlier — remove whatever
`Adam-S-Daniel/cms-platform/*` Dependabot `ignore` that repo carries plus any
test asserting it, and add the cooldown exemption. Dropping the ignore before
the caller names the version once re-exposes it to the half-bump; leaving an
asserting test behind reds that repo's CI.

Also in this release: the platform-pin guards' `npm install` is scoped with
`--prefix .cms-platform` so it stops resolving into a caller's own tree and
installing that caller's entire dependency tree (#415, with
`e2e/guard-yaml-install-scope.test.js` locking both halves); the audit's run
listing treats a truncated page walk as UNKNOWN rather than clean, with
defence in depth for a missing `total_count` (#425); the health audit's
close rule is written down, so a later success no longer reads as a reason to
close a tracking issue (#426); `@hapi/joi` is overridden with maintained `joi`
in the e2e harness (Dependabot alert #14, #428); `repo-settings` stops asking
for repeated approvals when a ruleset's bypass actors are invisible to a
read-only token (#418); and `AGENTS.md` is trimmed under Codex's 32 KiB
project-doc budget (#419).

**v0.1.107 — `/admin` says which branch it is bound to, so its copy stops
reading as being about the live site from a preview (#412).**
`deploy-preview.yml` patches the served `admin/config.yml`
(`scripts/patch-preview-config.sh`), so a preview's `/admin` is bound to the PR
branch — right, and invisible: the two admins were byte-identical apart from
that one config line, an editor reaches the preview one from the link the
preview bot posts on every PR, and every string written for production
("publish", "the site", "visible to the public", the gate banner's own copy)
was read verbatim on a surface where it was false. Measured on jodidaniel.com
2026-09-04: `curl …/admin/config.yml | grep '^  branch:'` gives `main` on the
apex and `claude/controls-gating-label-or72js` on `preview-pr247`.
jodidaniel.com#247 worked around it in the seam's own copy; per-field copy
cannot carry a property of the surface, so the platform now states it once.

`theme/admin/branch-binding-banner.js` (production shell only) renders, at the
top of every screen and before login, *"You are editing the `<branch>` branch
from a preview. Anything you save or publish here updates this preview only —
it reaches `<apex>` when this pull request merges."*, with the pull request
linked by its head branch. Three decisions, each with a shorter wrong
alternative it rejects:

- **Read from the config, never guessed from the hostname.** It fetches the
  same `config.yml` Decap loads and reads `backend.branch` at the line anchor
  the patch script writes (`^  branch:`). `e2e/branch-binding-banner.test.js`
  runs the real script on the real template and hands the bytes to the real
  reader, so the writer and the reader cannot drift apart unnoticed. A
  hostname test would silently disable the banner the day a preview host is
  renamed — the failure the banner exists to remove — so the lint forbids any
  `location` read.
- **Compared against a new injected global, `window.CMS_PRODUCTION_BRANCH`,
  never a `"main"` literal.** Both render paths read `backend.branch` back off
  the `config.yml` they have just rendered — a real YAML parse — and inject it:
  the branch the admin binds to when that file is served unpatched. The shim
  carries no branch name and `e2e/admin-publishing-ux.test.js` asserts it never
  grows one. Both paths `require "date"` explicitly for the parse's
  `permitted_classes`: Psych loads `Date` lazily, and without the require the
  first call NameErrored into the rescue and injected `""` — measured on the
  CLI mirror while it was written, an inert banner with nothing to say why.
- **Unmatched means silent.** A value that is not a plain git ref name, a
  missing line, an unreadable file, an uninjected production branch — each
  renders nothing rather than a guess.

The gate banner's copy was re-read for the same reason. It now names the
public site by its apex (*"`<apex>` is in coming-soon mode — its visitors see
the coming-soon page, not what has been published…"*), true from either host,
and it anchors itself BELOW the branch banner by id so the two read in a fixed
order whichever async read resolves first.

**And a measurement the pure-fs lints could not make found that the gate
banner had been invisible on the entry editor since v0.1.96.** Decap 3.15.1's
`EditorContainer` is `position: absolute; top: 0; height: 100%` and
`ToolbarContainer` is `position: absolute; top: 0`, with no positioned
ancestor between them and `<body>` — so on the editor route both anchor to the
viewport, not the flow, and a permanent in-flow block at body's top is painted
over. With both banners in flow (126 px) at 1280x800 the toolbar sat at y=0,
`elementFromPoint` at each banner's centre returned a toolbar button and the
split-pane resizer, and the screenshot showed no banner at all; the login and
list routes (sticky header) and the phone layout (the mobile layer makes the
toolbar static) were fine, which is how "on every screen" shipped. The fix is
`theme/admin/admin-notice-band.css`: each banner adds `cms-notice-band` to
`<body>` when it renders, and under that class body is a flex column at least
the viewport tall with `#nc-root` positioned and filling the remainder, so the
editor's `height: 100%` resolves against a box that starts below the notices.
Re-measured at 1280x800 on the entry editor: toolbar y=126, editor 126–800,
Save reachable, no document scrollbar; a site with no banner never gets the
class. `docs/PUBLISHING-UX.md` carries the table.

Guards: `e2e/branch-binding-banner.test.js` (vm sandbox: both verdicts, every
silent case, the writer↔reader lockstep, the banner order, the gate copy, the
band class), `e2e/admin-publishing-ux.test.js` (`#412` block: no branch
literal, no `location` read, both render paths inject the global, the class
literal agrees across both shims and the stylesheet, the shell links it),
`theme/spec/decap_config_hook_render_test.rb` (the hook injects the branch the
config was rendered with, into every shell), and the existing render-parity
lint on the injected key set. Release edit set moved to `v0.1.107`.

**v0.1.106 — a selected spec that the consumer lane ignores fails the
REQUIRED `parity / parity` with "No tests found" (jodidaniel.com#247).**
`select-specs.js`'s `PARITY_PREVIEW_SPECS` named `e2e/admin-bundle-parity.spec.js`,
and `playwright.config.js`'s `PLATFORM_META_SPECS` named it too. The second list
is `testIgnore`d whenever `SITE_ROOT` is set, and `parity-preview.yml` — the ONLY
caller of that selector, and one that runs exclusively on consumers — sets
`SITE_ROOT: ${{ github.workspace }}`. So the selector could pick a spec the
config then removed.

That is worse than dead coverage, because the reusable hands the selected paths
straight to `npx playwright test <paths>`. With every selected path ignored,
Playwright collects nothing and exits 1:

```
Error: No tests found.
Make sure that arguments are regular expressions matching test files.
```

`SPEC_RULES` maps `admin/**` to that one spec, so the selection narrowed to it
alone exactly when a PR's only preview-salient change was under `admin/**` —
which is why a latent overlap waited for an admin-only PR to surface it. It
surfaced on jodidaniel.com#247 (2026-09-04), a four-file PR editing `/admin`
seam copy, whose every other check was green.

**Which list gives way is decided by two guards that already existed**, and the
opposite fix was measured first: dropping the spec from `PLATFORM_META_SPECS` so
consumers run it reds `admin-spec-source-read-lint.test.js` (a consumer-lane
spec must not read admin SOURCE from the platform tree, and this one walks
`theme/admin/`) AND `platform-meta-spec-registry.test.js`'s #16 recurrence guard
(every platform-internal spec must be registered). The whole `node-unit-lints`
lane was run before and after: those two, and only those two, went from green to
red. So the spec stays platform-internal and leaves the SELECTOR instead.

An `admin/**`-only diff now selects zero parity-preview specs and takes the
reusable's ALWAYS-RUN + EARLY-SKIP path — the correct verdict, since no runnable
parity-preview spec covers the admin bundle; the `e2e` matrix still covers such
a PR. `select-specs.test.js`'s assertion that `admin/` "still selects
admin-bundle-parity" was the belief the bug rode on and is replaced by its
inverse.

New guard: `e2e/parity-preview-runnable-on-consumer.test.js` evaluates the real
`playwright.config.js` in a CHILD PROCESS with `SITE_ROOT` set — the effective
question ("would the consumer lane ignore this?"), not a diff of two arrays that
goes blind the moment the config's regex derivation changes — and fails naming
any `PARITY_PREVIEW_SPECS` entry it would drop. RED on the tree as it stood,
naming exactly `e2e/admin-bundle-parity.spec.js`.
**v0.1.105 — the collection list loses its sort dropdown and list/grid
toggle (#409).** Both sit in the row directly above every `/admin` entry list
and neither earns its space on either consumer; on a 393px phone the row costs
a header's worth of the first screen. The sort dropdown is the weaker of the
two — a collection that declares no `sortable_fields` gets Decap's DEFAULTS
(commit date, identifier field, commit author), so on jodidaniel.com it cannot
even offer the manual `weight` order the sections are actually rendered in.

`theme/admin/collection-controls-trim.js` hides both, then hides
`CollectionControlsContainer` itself when they were all of it — without that
last step the row still costs its own `margin-top: 22px` plus the 20px `gap`
its parent reserves, which is 42px of nothing above the fold and most of what
was being complained about.

Three things in it worth knowing before touching it:

- **It is a shim because config only covers half.** Decap's `sortable_fields:
  []` makes the sort control never mount, and there is no equivalent for the
  view-style toggle. That lever would also have to be repeated on every
  collection in `config.base.yml` AND in each consumer's site-owned
  `admin/collections.site.yml` — a per-collection opt-out a newly added
  collection silently misses, in a file the platform does not own.
- **The sort control is matched by its LABEL, and that is not laziness.**
  Sort, Filter and Group are the same component (a `ControlButton` inside the
  shared dropdown wrapper), siblings of the view-style toggle, each
  independently optional — so "the last child" is the sort control on one
  collection and the FILTER control on the next. Filter is configured and
  wanted (`config.base.yml` gives posts and projects `view_filters`), so a
  selector that cannot separate them would silently delete a control nobody
  asked to remove. The label fails in the safe direction: a Decap copy change
  or a non-English locale and the sort dropdown simply comes back — the same
  degrade-safe argument `one-door-publish.js` makes for its class-substring
  selectors.
- **Decap renders these dropdown triggers as `<span role="button">`, not
  `<button>`** — measured against the live 3.15.1 bundle, and the container's
  own emotion rule targets `span[role='button']` for the same reason. The
  shim's fallback selector was a bare `button` until that run; it would have
  found nothing.

Verified against the real bundle rather than its source, driving
`index-test.html`'s in-browser test-repo backend: on `posts` (which has
`view_filters`) the toggle and "Sort by" go and "Filter by" is untouched; on
`tags` and `pages` both go and the whole row collapses, surviving Decap's
client-side route changes. Scope is the two EDITOR shells — `index-test.html`
keeps Decap's stock collection chrome, the same reason `one-door-publish.js`
gives for the Status control and the board.

What it costs: the #329.3 "Sort by → Order" affordance (pairing a manual-order
`weight` field with `sortable_fields`) has no visible control any more.
`collections.site.yml.example` and
`e2e/collections-example-sortable-fields.test.js` are left as they are — the
config pairing is still correct, it just has no surface until this is
reverted.

Locked by `e2e/admin-collection-controls-trim.test.js` (wiring, the label
matcher in both directions, and the never-touch-the-filter invariant), whose
three assertions were each confirmed to go red under a mutation of the shim
before being trusted.

**v0.1.104 — the back link out of a singleton file collection works again
(#405).** `single-entry-collection-shortcut.js`, the #329 item 7 shortcut that
skips the pointless one-item list in front of a singleton FILE collection,
jumped on **every** arrival at the bare collection route `#/collections/<name>`.
Leaving that collection's own entry — Decap's back link, the left arrow beside
"Writing in <collection> collection" — lands on exactly that route, and the shim
could not tell the two apart. So the one arrival that is an explicit instruction
*not* to be in the entry was read as an instruction to go there, and the
collection list became unreachable: it appeared for ~700ms and was replaced by
the entry again, every time, with no error and nothing in the console.

Reported against jodidaniel.com's Header / Hero
(`#/collections/site_header/entries/header`) and reproduced against a local
`decap-server` admin on a jodidaniel.com build, driving the real back link.
Hash sampled every 200ms after the click: `#/collections/site_header` held
through t=600ms, `#/collections/site_header/entries/header` from t=800ms — the
`SETTLE_MS = 700` timer firing `location.replace(...)`, which is why it presents
as a flash rather than as no navigation at all.

**The transition's ORIGIN now decides.** An arrival from
`#/collections/<name>/entries/…` — the same `<name>` — is a deliberate exit and
is left alone; every other arrival (a fresh load, the sidebar, a different
collection, browser history) is the arrival item 7 is about and still jumps.
Both directions matter and both are pinned: suppressing too much silently
un-ships item 7, suppressing too little re-traps the editor.

It also settles a race that was previously managed rather than removed.
`publish-baseline-refresh.js` (item 1) transiently sets the hash to the bare
collection route and restores the entry ~60ms later, and the only thing stopping
this shim from hijacking that hop was a 700ms settle delay plus a re-check that
the hash was unchanged. That hop leaves the same collection's entry route, so
the origin rule makes this shim **structurally** inert on it. The delay and the
re-check both stay — they are cheap and still cover a hop the rule does not
anticipate — but correctness no longer rests on out-racing another shim.

The `/new`-link guard (a one-entry FOLDER collection is one entry away from
having two, and must never auto-jump) is untouched and re-verified live.

`e2e/single-entry-collection-shortcut.test.js` is the new guard — seven cases in
a vm sandbox, the `admin-publish-routing.test.js` pattern, driving the shim's
real `hashchange` listener with a captured settle timer. Written red first: the
two back-out cases failed against the old shim while the five feature/guard cases
passed, which is what shows the harness measures the right thing. Registered in
`PLATFORM_META_SPECS`; the registry lint caught its absence before it was added.

Worth noting what could NOT have caught this. `e2e/admin-329-shims.test.js`
asserts the file exists, is loaded by all three shells, and still carries its
`/new` guard — all true throughout, and all blind to a routing decision. A shim
whose static shape is correct can still be wrong on exactly one transition.

**v0.1.103 — the `CMS_PLATFORM_PAT` fallback is removed outright; the CMS
automation App is the only push credential (#238).** v0.1.102 made
`platform-bump` and `dev-hooks-sync` resolve their credential App → PAT →
`GITHUB_TOKEN`. On 2026-09-02 both consumers deleted that PAT **and its repo
secret**, after the App path was verified on all four reader × consumer
combinations — `platform-bump` at adamdaniel.ai run 33667817145 and
jodidaniel.com run 33668024563, `dev-hooks-sync` at 33671492817 and 33671502277,
each showing a real `##[notice]Minted …` line. A fallback nobody holds is not a
fallback; it is a second, dated credential path that keeps having to be
documented, rotated and reasoned about, which is what #238 set out to delete.

The **input** goes, not just the read. A caller still passing `gh_token` now
fails at STARTUP, loudly, instead of silently resolving to a secret that does
not exist — so the caller's line has to be dropped in the SAME commit as the pin
bump, because `structuralShape()` compares each caller's `secrets:` map against
the template at that consumer's pinned ref. Splitting them fails in one
direction or the other, the same atomicity the `app_private_key` ADDITION needed
one release earlier.

**Severity when the App is absent is deliberately not uniform**, and tracks
whether the credential is load-bearing:

- `platform-bump` **errors and exits 1**. It rewrites `.github/workflows/*`,
  which needs `workflows:write`; `GITHUB_TOKEN` does not have it and cannot be
  granted it, so continuing only defers the failure to an opaque `refusing to
  allow … without 'workflows' permission` push rejection. Naming both knobs at
  the mint step is the clear notice AGENTS.md asks for; continuing to a confusing
  failure is the silent no-op it forbids.
- `dev-hooks-sync` **warns and continues**. Nothing there writes a workflow file
  and the branch push rides checkout's own `GITHUB_TOKEN`; the only cost is a
  sync PR that fires no CI. Failing a weekly sync over a cosmetic degradation
  would be worse than reporting it.

`e2e/app-token-platform-writers.test.js` now asserts the ABSENCE of the input
and locks that severity split so neither half drifts into the other's behaviour;
`e2e/platform-bump-atomic.test.js` keys the checkout assertion on
`steps.app.outputs.token`. Proven by negative control: re-adding `gh_token` to
the reusable and the template turns three of those assertions red.

Also in this release: the `CMS_E2E_PAT` permission table gained `Issues: Read and
write` (`cms-editorial-workflow` drives editorial labels and status comments
through the issues API, which `Pull requests: write` does not cover) and
`Commit statuses: Read` (`repos.getCombinedStatusForRef`), and its consumer list
was corrected from 9 to 16 — the same defect twice, since the omitted
`cms-editorial-workflow` is exactly what needed `Issues`. `Deployments` was
deliberately NOT added despite #238's fourth pass listing it: nothing this token
drives touches that API. (#400, #401, #402 — R8a.)

**v0.1.102 — the consumer push-back credential is minted from a GitHub App,
so there is no PAT expiry left to rotate (#238).** `platform-bump` and
`dev-hooks-sync` are the two reusables holding a consumer's
`.github/workflows/*` write credential, and both took it only as the
fine-grained `CMS_PLATFORM_PAT`. A fine-grained PAT cannot span owners, so that
was one token per consumer on its own calendar — and when one lapses the ONLY
platform down-sync path stops, on a schedule, silently (`scheduled-run-health`
reports it a day later by design). Both now resolve **App → PAT →
`GITHUB_TOKEN`**: with `vars.CMS_AUTOMATION_APP_ID` and the new optional
`app_private_key` secret, each mints a ~1 h installation token per run through
`scripts/mint-app-token.js`, scoped down at mint time to the calling repo
(`--repositories`, new) and to the narrowest set the job needs —
`contents,pull_requests,workflows=write` for the bump, `contents=read,
pull_requests=write` for dev-hooks-sync, which writes no workflow file. Absent
the App: one `::notice::` naming both knobs, then the PAT path exactly as
before; a present-but-broken key is a loud `::error::`, so "never onboarded"
stays distinguishable from "misconfigured". The bump mints BEFORE checkout,
because checkout is what persists the push credential, and fetches the script
over the contents API at the release it targets —
`github.job_workflow_sha` reads empty inside a reusable job
(actions/runner#2417). Lint-locked by `e2e/app-token-platform-writers.test.js`
(AST over the workflow YAML) and `e2e/mint-app-token.test.js`.

**Measured on BOTH consumers before the release was cut.** The App is id
`4548455`, installed on both owners, and both consumers already carried both
knobs from the v0.1.76 comment-sync work — which no session could confirm,
because the egress proxy 403s `/actions/variables` and `/actions/secrets`. A
temporary probe pushed to a branch on each consumer (every consumer `push`
trigger is `branches: [main]`, so nothing else fired) minted the real token on
each and reported `Minted a contents:write,pull_requests:write,workflows:write
installation token for <owner> (repositories: <repo>)`, exit 0
(adamdaniel.ai run 33665858373, jodidaniel.com run 33665985522). Note the
stored variable holds the NUMERIC App id, not the Client ID:
`mint-app-token.js` reads `APP_CLIENT_ID || APP_ID` and GitHub accepts either
as the JWT `iss`, so both spellings work and neither needs changing.

**`CMS_E2E_PAT` is NOT convertible, and that is now measured rather than
assumed.** The same probe asked the freshly minted installation token for
`GET /repos/{owner}/{repo}` and read `permissions.push`: **`false`**, on both
owners. Decap's GitHub backend decides login on exactly that field, so an
installation token fails the check every real editorial spec depends on —
#238's highest-risk open question, closed by measurement. The Decap bundle's
`bypassWriteAccessCheckForAppTokens` is set only by the
`aws-cognito-github-proxy` backend and reads no config key, so a plain
`backend: github` site cannot opt in. `CMS_E2E_PAT` stays a fine-grained PAT
on its own rotation schedule.

**v0.1.101 — every admin GitHub read was answered from the browser's
HTTP cache for 60 s, so the publish bar could not see its own label land
(#386).** Three adamdaniel.ai `cms-publish-loop-host` runs told the story in
order. On v0.1.99 (33573287045, 33577242076) the CREATE in
`cms-delete-published.spec.js` published and the UPDATE of the existing
`canary-post` entry in `cms-publish-loop.spec.js` saved, opened its PR, and
sat on `cms/draft` until the deploy wait timed out at 2143 s — the v0.1.99
harness never read the toolbar. On v0.1.100 (33580693718) the hardened
`publishViaUi()` failed the CREATE leg instead, and loudly: PR #3489 "did
not arm within 60s", with facts `hasOpenPr: true, armed: false` — while
GitHub's own timeline showed `cms/ready` applied by the editor token at
01:48:58, one second after the click, auto-merge armed, merged 01:51:03.
The spec's `[trace]` response log then named the mechanism: every
`GET /pulls?state=open` the poller made from 01:48:58.658 to 01:49:54.7
completed in ONE millisecond (a real round trip is 150–500 ms), and the first
genuine read at 01:49:56.7 is the tick that saw `armed` and went on to the
`if (armed)` requests. GitHub REST responses carry `Cache-Control: private,
max-age=60`; a browser `fetch()` honours it; so for a minute after any GET
the poller's `refresh()` re-read the pre-label body from Chromium's cache,
however often it was called. That is also why the UPDATE leg failed on
v0.1.99: `publish-progress.js` re-reads on a 30 s interval and on
`hashchange`, saving an EXISTING entry changes no hash, and a Publish pressed
inside the cached minute read `prNumber: null` from before Decap opened the
PR and rendered "could not be published right now" — whereas a NEW entry's
first save navigates `/new` → `entries/<slug>`, whose `hashchange` tick was
the first read of that URL and so went to the network. Two fixes, both
needed. Every GitHub GET in `theme/admin/` now passes `cache: "no-cache"`
(`publish-progress.js`, `deploy-status-pill.js`'s wrapper,
`live-url-banner.js`, `posts-list-enhance.js` ×4, `site-gate-banner.js`);
the browser still revalidates with `If-None-Match`, and a 304 does not count
against the rate limit, so the pollers' budgets are unchanged.
`e2e/admin-github-fetch-cache.test.js` drives `publish-progress.js`'s
`refresh()` in a vm sandbox on an entry route and asserts every request opts
out, and lints every shim with acorn: a `fetch()` with an object-literal init
must declare `cache` or a non-GET `method`. And `publish-button.js`'s
`doPublish()`, with no PR in its snapshot, now asks the poller to re-read up
to four times 1.5 s apart before giving up — bounded, because `refresh()`
returns at once while a tick is in flight and one unchanged read proves
nothing. `e2e/publish-button-refresh.test.js` drives it through a new
`window.__publishButton` hook: stale-then-found arms once, in-flight-then-
found retries, genuinely-no-PR still says so and POSTs nothing, the fast
path is unchanged. Both registered in `PLATFORM_META_SPECS`. The v0.1.100
harness hardening stays: it is what turned a 35-minute deploy-wait timeout
into a one-minute failure that named the PR and carried the trace.

**v0.1.100 — `publishViaUi()` could return "success" over a silent publish
failure, and the deploy-lane diagnostic couldn't tell (#386, harness half).**
The v0.1.99 acceptance run for #382 (adamdaniel.ai `cms-publish-loop-host`
33573287045) went 34 minutes further than the previous failure, then died at
`deploy-pill.js:230`: PR #3479 (an entry UPDATE) sat open with all 32 check
runs green and no `cms/ready` label, ever — `waitForChangeReflected` could
only report "awaiting the merge mechanism", which is indistinguishable from a
slow but healthy auto-merge.

Root cause: `theme/admin/publish-button.js`'s `doPublish()` has two SILENT
failure outcomes that render text into the state-bar slot and RETURN WITHOUT
THROWING — a stale/missing `prNumber` or Decap token ("This could not be
published right now…"), and a non-2xx response arming the PR's `cms/ready`
label ("The website did not accept the publish just now…"). `publishViaUi()`
clicked the confirmation and returned, unable to tell either from a real
publish. Compounding it: the old shell-selection check waited up to 10s for
`#cms-publish-button` to ATTACH, which itself races `publish-progress.js`'s
poller — on an entry UPDATE the button can still be absent several seconds
after Save because the poller hasn't found the PR's branch yet.

The fix, entirely in the harness (the product-side race itself is unverified
— the artifact that would confirm which of the two outcomes actually fired
was unreachable from the authoring sandbox, per AGENTS.md's egress-proxy
note):

- `publishViaUi()` now selects the platform shell by reading
  `window.__publishButtonInstalled` — set unconditionally at parse time by
  `publish-button.js`, which loads ONLY on `index.html` — instead of racing
  the poller's attach window.
- Before clicking, it waits (bounded) for `window.CMSPublishProgress.get()`
  to report `hasOpenPr && prNumber`, calling `refresh()` once to shorten the
  wait rather than riding out the full 30s poll interval.
- After confirming, it waits out the busy note, then checks the state-bar
  slot's text for either silent-failure marker (`PUBLISH_NOT_READY_TEXT` /
  `PUBLISH_REJECTED_TEXT`, kept as lowercase substrings of the shim's own
  copy) and throws immediately, naming the PR, if either is present.
- Absence of an error string is still not proof of success (the slot can sit
  briefly blank between the busy note clearing and the refreshed facts
  landing), so it then waits (bounded, with its own `refresh()` calls) for
  `facts.armed === true` — the same fact `entry-status-model.js` and the
  editor bar already agree defines "queued to merge itself" — and throws with
  the PR number and last-known facts if it never arrives. A 34-minute silent
  timeout is now a failure inside `publishViaUi()` itself, within roughly two
  minutes, naming which of the two outcomes happened.
- `e2e/deploy-pill.js`'s stuck-PR diagnostic (the `pr-awaiting-required-check`
  / `pr-required-check-red` branches) now appends the PR's current labels and
  `auto_merge` state — already fetched by `makeDeployQueueExtender`'s
  `unmergedPrVerdict` in `e2e/github-actions-poll.js`, so this costs no extra
  request — plus the publish toolbar's own text when the page is still on the
  entry editor, so a run that reaches this diagnostic at all (i.e.
  `publishViaUi`'s own check somehow missed it — a re-navigation, a retried
  publish) still states which silent outcome it was looking at.
- New pure-fs AST lint `e2e/publish-error-strings.test.js` (registered in
  `PLATFORM_META_SPECS`) parses both `publishViaUi()` and `doPublish()` and
  asserts the two marker substrings are still present in both — with two
  negative-control fixtures proving the detector can actually fail, one for
  each string-discovery path (an inline literal, and a reference through a
  shared top-level `const`).

Not done by this fix: the actual product-side race (why the UPDATE's publish
never armed at all) is unconfirmed — the run artifact that would settle it
(`host-loop-results`, adamdaniel.ai run 33573287045) was unreachable from the
authoring sandbox. The next `cms-publish-loop-host` dispatch on adamdaniel.ai
is the real acceptance test, and should now either succeed end-to-end or fail
loudly and specifically instead of silently, 34 minutes later, somewhere else.

**v0.1.99 — the two #328 product-copy items nobody could see were
wrong (items 2 and 5).** Both are cases where the copy described the
MECHANISM correctly and told a non-technical owner something false.

`theme/_layouts/preview.html`'s `#preview-empty-state` said "Hit `Save` or
`Publish now` on the entry you're editing in the admin tab — this preview will
fill in automatically." The preview bridge streams from the editor tab's Save
broadcasts, so a fresh load of the preview tab has none — including after an
ordinary RELOAD, which is exactly when an owner sees this screen and reads it
as her content having vanished. Option B from the issue: the heading now names
the TAB ("Nothing to preview in this tab yet") rather than the content, and a
second paragraph says outright that "Your saved and published content is safe;
reloading this tab only clears the preview, never your work." The `<code>`
convention and the `.hint` line are unchanged.

The floating "Live Preview" button (`#live-preview-link`, in `index.html` and
`index-local.html`) had a `title` describing only the Save mechanic — "Opens a
new tab. Hit Save in the editor for the preview to fill in." — and an
UNEXPLAINED show/hide rule: v0.1.94 gates it on an entry-editor route AND a
collection `/preview/` has a real template for (`{posts, pages, projects}`), so
it silently disappears everywhere else with nothing anywhere saying why. The
title now carries both halves and both are true of that rule: "Live Preview —
opens a tab that mirrors this entry each time you Save. Available while you're
editing an entry in a section the preview can render." No `aria-label` was
added, deliberately: the visible label is text, so the accessible name is
already "Live Preview", and an aria-label would override it with the long
tooltip.

Both are locked in `e2e/live-preview-gating-lint.test.js` — the file that
already asserts the gating the tooltip has to be true of — in the string-
presence style its neighbours use. The tooltip case asserts the display toggle
alongside the copy, so a future edit cannot loosen the gating and leave the
promise lying; the empty-state case pins the reassurance sentence verbatim,
because it is one "tighten the copy" edit away from being deleted as redundant
and its absence is silent.

**v0.1.99 — `parity / parity` hard-failed every Dependabot gem bump
(#383).** `deploy-preview.yml`'s `deploy-preview` job carries
`github.actor != 'dependabot[bot]'` — a Dependabot run cannot reach the OIDC
role secret, and a preview exists for a human reviewer — so a Dependabot PR
gets NO `preview-pr<N>` host, ever, by design. `parity-preview.yml` did not
know that: `e2e/select-specs.js` classifies `Gemfile*` as render-salient
(`RENDER_FANOUT_PATTERNS`, since a gem bump can move every rendered byte),
which is Dependabot's entire beat, so a lockfile-only Dependabot PR selected
specs, polled the preview host for the full ~20 minutes, and then hard-failed
— publishing a RED `parity / parity`, a REQUIRED context. Measured on
adamdaniel.ai#3443 (`Gemfile.lock` alone): permanently blocked until a human
re-pushed the branch under their own name, which was the only thing that ever
cleared it. Fixed by option 1 from the issue: the bounded preview wait and its
"Require preview" hard-fail now carry deploy-preview's own actor guard, and a
new step announces the decision with a `::notice::` naming Dependabot as the
reason — a required check that silently reports green is the #371 shape, where
nobody can tell a deliberate skip from a broken publisher. The gate job is
untouched, so the #285/#289 shape holds: `parity` still has no `concurrency`
and no `timeout-minutes`, still runs `if: always()` over `parity-probe`, and
now sees a probe that SUCCEEDS rather than one that failed on a preview that
was never coming. The human-attributed update-branch path is unchanged and
still gets the full probe. New lint:
`e2e/parity-preview-dependabot-skip.test.js` EXTRACTS the actor clause from
deploy-preview.yml — the file that decides who gets a preview — and asserts
parity-preview's preview-dependent steps carry that exact string, so renaming
the actor on one side reds the lint until the other follows; a hard-coded bot
name would have gone green over precisely the disagreement it exists to catch.
Both files are parsed (`workflow-yaml-utils` → the `yaml` package), never line
-scanned. Also corrected the stale comment above `RENDER_FANOUT_PATTERNS` in
`e2e/select-specs.js`, which claimed "a preview is guaranteed to exist": true
of the caller's `paths-ignore`, false of the reusable's actor guard, and that
sentence is what made the wait look safe.

**v0.1.99 — four write specs still clicked the Status dropdown one-door
publish had hidden (#382).** v0.1.96's `theme/admin/one-door-publish.js`
CSS-hides Decap's `Status: Draft` dropdown on the PRODUCTION shell
(`theme/admin/index.html`) and `publish-button.js` replaces the split Publish
control with `#cms-publish-button` + an inline "Yes, publish". `getByRole`
skips CSS-hidden elements, so every spec still hand-rolling
`getByRole("button", { name: /^Status:\s*Draft$/i })` against `/admin/`
selected nothing and timed out — an hour into a real prod-mutating run, with
the entry already created and its PR already open. v0.1.97 had made
`publishViaUi()` shell-aware but left four callers behind:
`cms-delete-published`, `cms-tags-lifecycle`, `cms-publish-loop` and
`cms-preview-pr-self-contained`, all four of which open the production shell
(`prodTarget().adminUrl` / `${PROD_HOST}/admin/`). adamdaniel.ai's scheduled
`cms-publish-loop-host` failed on it daily (run 33528263986). Each now
publishes through `publishViaUi(page)`. The downstream waits are unchanged
and were re-checked one by one: Decap's Status:Ready armed
`auto-merge-when-ready` by applying `decap-cms/pending_publish`, the platform
button arms it with `cms/ready` (deleting the label first so the `labeled`
event really fires), and that job's `if:` accepts both — so
`waitForAutoMergeEnabled`, `waitForCmsPullRequest`, the belt-and-braces
`addLabel({label:"cms/ready"})` and the deploy-pill waits all still hold.
`cms-workflow-states.spec.js` is deliberately untouched: it drives
`index-test.html`, the rehearsal shell that keeps Decap's own controls, which
is the branch `publishViaUi` preserves. New lint:
`e2e/status-dropdown-selector.test.js` (registered in `PLATFORM_META_SPECS`)
parses every `e2e/*.spec.js` with `e2e/spec-ast.js` — acorn, never a regex,
since this lint's own header quotes the banned selector — and fails any
`getByRole(..., { name })` naming the Status control. Its allowlist is empty
and measured so (`cms-workflow-states` reads the status with `getByText`), and
a negative-control case asserts the detector still fires against
`cms-editor-ui.js`'s legitimate Decap branch, so it cannot decay into a green
no-op. `spec-ast.js` gained one additive fact, `getByRoleNames`, generalising
the existing `getByRoleLinkNames`.

**v0.1.99 — dependabot-auto-merge.yml / dependabot-rearm-sweep.yml fetch
their manifest-path script from the platform (cms-platform#303-class blind
spot).** Both reusables ran `bash scripts/check-dependabot-manifest-paths.sh`
straight from the job's default checkout — which, for a `workflow_call` job,
is the CALLER's tree, not the platform's. The script lives only in this
repo's `scripts/`, so on every real Dependabot PR on both consumers the shell
hit "No such file or directory", the `if bash …` conditional silently took
its false branch, `safe=false` disabled auto-merge, and the job hard-failed
with "PR touches paths outside the dependency-manifest allowlist" — for PRs
whose diff was a lockfile alone (adamdaniel.ai run 33566180189 / PR #3465,
live since #303). Self-CI never saw it: on THIS repo the checkout IS the
platform, so the script was right there — the same consumer-checkout blind
spot AGENTS.md records for the `cms-platform-secrets` skill-name incident.
Fixed by sparse-checking the platform out to `.cms-platform/` (the
pin-agreement.yml pattern, via new `platform_repo` / `platform_ref` inputs on
both reusables — `github.job_workflow_sha` was tried first but reads empty
inside a reusable-workflow job per actions/runner#2417, and this repo's
pinned actionlint predates the `job.workflow_sha` context GitHub added
2026-04-23 for exactly this case). New lint:
`e2e/reusable-platform-script-checkout.test.js` asserts every `workflow_call`
job invoking a platform-owned `scripts/…` file does so via a
`.cms-platform/scripts/…` path fed by an earlier platform checkout in the
same job.

**v0.1.99 — `site-verify / site-verify` is required
(#377, sequencing step 3).** Both consumers published the context on their
v0.1.98 bump PRs (jodidaniel.com#236 ran the real verifier, adamdaniel.ai#3464
printed the no-op notice), so the manifest's `consumer-main` now requires it,
the `cms-automerge-nudge.yml` template's `required_contexts` mirrors that, and
the SEQUENCING test became the positive assertion. The live rulesets follow via
`repo-settings-apply` (a tightening, applied unattended) or an operator
`audit-repo-settings.js --fix --yes`; each consumer's own nudge list is
reconciled by its next `platform-bump`.

**v0.1.98 — a consumer's own post-build verifier finally runs in CI (#377).**
jodidaniel.com ships `scripts/verify-build-artifacts.rb`, ~190 assertions over
the BUILT site: media links resolve, the three-way category triangle agrees,
the admin seam's anchors match built section ids, the media nav label matches
its heading, no PDF bytes are committed anywhere, and the `pdf_public` gate
both withholds and publishes. Its docs cited it in six places as the guard for
those. No workflow ran it — every reference was prose plus the script's own
header — which is how a `pdf_public: true` with no file in `_site`, row 2 of
the verifier's own table and the case `docs/CONTENT-MODEL.md` calls "better a
loud red than a 'Download PDF' button that 404s", reached production. The
consumer cannot fix this alone: workflow-SET parity flags any caller absent
from `examples/site/` as `EXTRA (not platform-dictated)` on a required check.

**The seam is `site-verify.yml`** — a `workflow_call`-only reusable with NO
inputs and NO secrets, plus a dictated thin caller of the same name that
`platform-bump` seeds into both consumers (#315). Convention, not
configuration: if the caller's tree has `scripts/verify-build-artifacts.rb`,
the reusable builds the site (`JEKYLL_ENV=production`, deploy-production's env,
on deploy-preview's default Ruby — a site pins no Ruby in its lockfile, so the
lint holds the two equal) and runs it; otherwise it prints a `::notice::` and
succeeds. adamdaniel.ai has no such script and no-ops in ~10s. Job shape is
the #285/#289 work/gate split: `verify` carries the wall, `site-verify` is a
gate (`needs:` + `if: always()`, no `timeout-minutes`, no `concurrency`) held
by `e2e/site-verify.test.js` through `cancellationHazards()`. The context is
`site-verify / site-verify`.

**Two departures from the issue, both measured.** The caller carries NO
`paths-ignore`: the verifier globs `**/*.pdf` over the whole tree, so a
docs-only PR can break it exactly as a layout PR can, a filter would blind the
check for the ignored paths, and it would arm the missing-check trap the moment
the context is required (the `prerelease-guard` caller carries none for the
same reason). And the build is the deploy's build, not the plain
`jekyll build` the issue measured with — identical assertion set under both
today, lint-locked so they cannot drift.

**The spec EXECUTES what it can.** The detect step and the gate step are bash
scripts lifted out of the parsed YAML and run in scratch dirs: `verifier=false`
plus a notice when the script is absent, `verifier=true` when present; the gate
exits 0 only on `success`. Five negative controls each red exactly one test,
and the fifth — the context added to `consumer-main` — caught a real defect in
the first cut: the SEQUENCING test read `ruleset.required_status_checks`, a key
that does not exist in the manifest, and passed on a manifest that DID require
the context. It reads through the shared `requiredContexts()` helper now.

**Measured at jodidaniel.com `main`:** 192 `ok`, 0 `FAIL`, exit 0, byte-identical
under `JEKYLL_ENV=production`; 9 `note` lines are groups that do not arm while
`site_live: false`, so coverage roughly doubles at go-live (jodidaniel#26).

**NOT required yet, on purpose.** Adding `site-verify / site-verify` to
`ruleset_library.consumer-main` before both consumers publish it blocks every
consumer PR on a context that never arrives. Order: this release → the bump
lands the caller → confirm the context reports on both consumers → add it to
`repo-settings.yml` AND reconcile each consumer's nudge `required_contexts`,
deleting the SEQUENCING test in that same PR.

**Also in v0.1.98 (landed 2026-08-31) — a required status check that nothing
publishes, and an admin that believed `armed` forever (#371).** An editor
opening a PR-preview's `/admin`, editing an entry and pressing Publish got
every success signal the product has — the entry saved, the PR opened,
`cms/ready` applied, `editorial / validate-content` green — and the change
never landed. No error, no timeout, no notice. This is §2.7's failure class
("pressed Publish, nothing happened, no error, forever") on the one surface
none of the five staged phases covered.

**The mechanism is not the one it looks like, and the tell is four seconds.**
A preview admin edits a feature branch on purpose
(`scripts/patch-preview-config.sh` rewrites `backend.branch`), so its editorial
PR is based on `claude/**` or `cms/**` and gets labelled `cms/preview-only`.
The obvious reading — a preview-only base is unprotected, so native auto-merge
cannot arm, and `cms-automerge-nudge.yml`'s explicit `pulls.merge` recovery is
scoped to `labels:["automated-test"]` so it never reaches a real editor's draft
— is the documented one, and it is not what happened here.
`editorial / auto-merge-when-ready` concluded **success in four seconds** on
jodidaniel.com#233. Its preview-only recovery path (catch "unstable status",
poll up to ten minutes, merge explicitly) takes minutes. Four seconds means
`enablePullRequestAutoMerge` did not throw at all: **auto-merge armed**, which
it can only do when the base has something to wait for.

The base was protected — by `repo-settings.yml`'s `cms-feature-branches`
ruleset, which covers `refs/heads/cms/**`, `refs/heads/claude/**` and six more,
and which required the status check **`validate-content`**. Nothing publishes
that string. A consumer's thin caller declares job id `editorial` and `uses:`
the platform reusable whose job id is `validate-content`, so GitHub publishes
`editorial / validate-content` — which is exactly how `consumer-main`, twenty
lines earlier in the same file, spells it. A required context nothing reports
never goes green and a branch ruleset does not time out, so every PR onto those
refs was permanently `mergeable_state: blocked`, with auto-merge sitting armed
against a check that cannot exist.

It was live on BOTH consumers, and this repo's own fixtures proved it: the
2026-07-10 captures `adamdaniel.ruleset-feature.json` and
`jodidaniel.ruleset-feature.json` both carry `{"context":"validate-content"}`.
They are preserved as `*.DRIFTED-as-found-2026-07-10.json` and diffed by
`repo-settings-audit.test.js` test (g), because an as-found corpus that gets
edited whenever desired state moves stops being evidence.

Four things worth keeping:

- **It went unnoticed because the only people who could merge never met the
  wall.** `bypass_actors` grants `RepositoryRole` 5 (admin) `bypass_mode:
  always`, so every one of these PRs that ever landed was merged by hand by an
  admin — including #233, sixteen seconds before the issue about it was filed.
  A protection that blocks only the people without a bypass produces no signal
  from the side that has one.
- **A required context is half a contract and nothing checked the other half.**
  `cms-automerge-nudge.test.js` locks the nudge's `required_contexts` against
  `consumer-main` — two lists against *each other*; both could name a context
  nothing publishes and it stays green. The missing join is context-string → the
  workflow that would emit it, and it is now
  `e2e/ruleset-context-publishable.test.js`. It computes the publishable set the
  way GitHub names check runs (`<job>`, or `<caller job> / <called job>` for a
  job that `uses:` a reusable), per repo, and it is red against `main` as it
  stood: it names `cms-feature-branches` on both consumers.
- **The defect was latent even where it was not yet live.**
  `scripts/audit-repo-settings.js --fix --yes` PUTs this manifest, so an
  unpublishable context in it becomes an unpublishable context live at the next
  reconcile, whatever the current drift.
- **`armed` was believed indefinitely, and that is a separate bug.** With the
  server side fixed the admin still had no way to ever stop saying "Going
  live…": nothing distinguished "the merge is coming" from "the merge is never
  coming". `publish-progress.js` now reports `settledSince` — when the PR first
  had NOTHING LEFT TO WAIT FOR (armed, every check complete, nothing red, no
  conflict, no gate park) while still open — and `entry-status-model.js` turns
  three minutes of that into **Needs attention**. The signal is positive and
  needs no threshold guess about how long a publish "should" take; the grace
  exists only because native auto-merge fires a moment after the last check
  completes, and calling that a stall would be the mirror-image lie. Both
  directions are pinned, including both unknowns (`settledSince` absent, `now`
  absent), where the answer must be "not stalled" — an unknown must never
  manufacture a failure report.

Also in the same change: **on a preview, "the website" is the wrong noun.** The
Publish confirmation promised "It will appear at https://&lt;apex&gt;/… in about
5–15 minutes" unconditionally — a specific, checkable, false promise on the one
surface whose whole point is that nothing reaches the live site.
`entry-status-model.js` derives the destination once and both surfaces name it;
on a preview it is the branch, not a URL, because the preview origin is not
derivable from anything these shims may read and `targetUrl()`'s existing rule
already says naming the wrong URL is worse than naming none. The fact costs no
extra request: the `cms/preview-only` label and `base.repo.default_branch` both
ride the `/pulls` list response the poller already makes, so nothing hardcodes
`main`.

And `publish-button.js` no longer renders NOTHING on a stalled publish. Its
armed branch returned `{kind:"none"}` — right while the merge is coming, and
exactly wrong once it is not: #233 sat armed, green and unmerged with no
control on screen at all. `e2e/admin-publishing-ux.test.js` now asserts, by
AST, that no decision in that file branches on `armed` without also consulting
`stalled`. That detector needed its own fix to be worth anything: acorn-walk
does not descend into the `property` of a non-computed `MemberExpression`, so
`facts.armed` — the only spelling the file actually uses — was invisible to it
and the lint passed while finding zero decisions.

**What this change does NOT do, deliberately.** It does not widen
`cms-automerge-nudge.yml` beyond `automated-test`. That scoping exists so the
cron never merges a real editor's draft, and removing it changes what
automation lands on a live consumer without a human — an operator's call, not a
lint's. With the required context fixed, native auto-merge handles the
preview-only case itself, which is the path that was meant to work all along.

**v0.1.97 — the harness has to publish the way an editor does.** v0.1.96
hid Decap's Status dropdown and its split Publish button on the production
shell (phases 2 and 3). Every real-prod loop publishes through
`publishViaUi()` in `e2e/cms-editor-ui.js`, whose body was
`Status -> Ready -> Publish -> "Publish now"`. The first prod-mutate dispatch
after the bump failed about two minutes in
([adamdaniel.ai run 33439336337](https://github.com/Adam-S-Daniel/adamdaniel.ai/actions/runs/33439336337)):
the entry was created and its PR opened, then the publish leg died.

**The interesting part is HOW it failed, because it is the shape that
defeats the obvious guard.** It did not fail to find a control — that would
have been loud and immediate. `getByRole("button", { name: /^Publish$/i })`
skips CSS-hidden elements, so it skipped Decap's hidden control and resolved
to the PLATFORM's own `#cms-publish-button` instead. The click succeeded, the
inline confirmation opened, and only then did the `publish now` MENUITEM
lookup find nothing. One selector silently retargeted onto a different
control with the same accessible name.

Two things this cost, worth keeping:

- **Hiding a control retargets every selector that matched it by NAME.**
  The replacement was deliberately labelled "Publish" because that is the
  right word for an editor; that is exactly what made it a drop-in for a
  test selector aiming at something else. When a shim hides a control, audit
  what selects it by role and name, not just what selects it by class.
- **A green unit-lint lane is not evidence for a Decap-DOM change** — the
  standing rule in AGENTS.md's definition of done, demonstrated again. 1656
  pure-fs assertions passed over this. The live loop is what found it, which
  is precisely why the loop is the acceptance test for these repos.

Fixed by branching `publishViaUi()`: it drives `#cms-publish-button` plus its
"Yes, publish" confirmation where that exists, and keeps the Decap
Status→Ready→Publish-now path for `index-test.html` (the rehearsal surface,
which deliberately keeps Decap's own controls) and `index-local.html` (no
editorial workflow). The wait before clicking is load-bearing: the platform
button only renders once `publish-progress.js` has found the entry's PR, one
poll after Save, so without it the helper races the poller and falls through
to the Decap branch on the very shell where Decap's control is hidden — the
same bug in a new costume.

Also hardened in the same change: `publish-button.js` no longer hides Decap's
control on its "nothing to publish" branch. That branch normally means the
entry is already live, where Decap renders no control anyway — but it is also
what a FAILED PR match looks like, and hiding the only route to production
while offering no replacement is the outcome that file's own header calls
worse than either alone.


**Why this is v0.1.96 and not v0.1.95, which its own PR said.** Two release
PRs were in flight at once, and both claimed `v0.1.95`: this one and #362 (the
PDF publication workflow). #362 merged and cut the tag ~40 seconds before this
work's merge landed on top of it, so `v0.1.95` points at `09a2c55` — an
ancestor of the merge that carries none of the five shims below — while `main`'s
manifests already read `0.1.95`. The dispatch for this work then failed on the
existing tag, which is the only reason it was caught before two consumers had
been bumped to a release that did not contain it.

A published release tag is what every consumer pins by, so it was NOT moved.
The version was rolled forward instead: the whole atomic edit set went to
`v0.1.96` and the tag was cut from the merge that has both changes.

**The generalisable bit: the "Current release" line in AGENTS.md, the two
plugin manifests and the tag are only consistent because a HUMAN keeps them
so** — nothing serialises two concurrent release PRs, and `release.yml`'s
manifest-skew guard compares the dispatched version against the manifests in
the tree, which both PRs satisfied independently. Before dispatching a
release, re-read `main`'s current version rather than the one your branch
bumped from, and check `git ls-remote --tags origin` for the tag you are about
to cut.

**v0.1.96 — the publishing-UX staged plan, phases 2 through 5
(docs/PUBLISHING-UX.md §4).** Phase 1 shipped the in-flow state bar with that
document. This is the remaining four, and the through-line is that an editor
on these sites met NINE overlapping notions of "published" across four
systems, in three vocabularies for three states, with the two most
consequential — the six required checks and the manual `regression-review`
gate — invisible to them entirely.

- **Phase 2, one door (`theme/admin/one-door-publish.js`, production shell
  only).** Setting `Status: Ready` publishes on this platform: Decap writes
  `decap-cms/pending_publish` and `auto-merge-when-ready` fires on exactly
  that label. So there were two doors to production and only one was
  labelled — and the two surfaces offering the unlabelled one contradict each
  other, the Workflow board hard-gating publishing on Ready
  (`WorkflowList.requestPublish` alerts and returns) while the entry editor's
  dropdown has no status gate at all. The Status control, the Workflow nav
  link and the `#/workflow` route are now closed on production, CSS-hidden
  and redirected (never `removeChild` — the React re-mount fight loop that
  wedged the editor at commit 503365a). **This removes a capability rather
  than fixing a defect**, which is why the plan staged it behind an operator
  decision; the decision was taken and is recorded in the doc. Cost:
  `pending_review` is unreachable from the production editor, which nothing
  on this platform consumes, and the label audit keys on `decap-cms/*`
  generally so `decap-cms/draft` still satisfies it.
- **Phase 3, one button (`theme/admin/publish-button.js`).** Decap's Publish
  is a split button whose menu item is the only thing that publishes — click
  it once, see the menu, click away, and you have published nothing with no
  error — and it VANISHES entirely while there are unsaved changes, because
  Decap renders it only under `!hasChanged`. Replaced with a real button that
  confirms with the URL and the ETA and that says *why* when it cannot act.
  Possible because publishing here is already "add a label to a PR": public
  REST on one side, public DOM on the other. Forwarding the click was
  implemented and rejected under #329.2 (it does not publish, and raises a
  page error).
- **A re-publish must REMOVE the label before adding it.**
  `auto-merge-when-ready` fires on the `labeled` EVENT, and GitHub emits none
  for a label already present. So the second Publish press — the most likely
  one in the whole product, because it follows a "Needs attention" — would
  have returned 200 and armed nothing, with the button reporting success over
  a publish that never restarted.
- **Phase 4, a progress state that outlives the operation
  (`theme/admin/publish-progress.js`).** The old feedback for a 5–15 minute
  action was a 14-second toast, then Decap's red "Failed to publish" for 8s —
  which is FALSE, provoked by the deliberate 422 `publish-via-auto-merge.js`
  returns so Decap never deletes the head ref (#80 layer 9) — and then
  nothing at all, because `deploy-status-pill.js` polls Deployments and
  `deploy-production` registers one only AFTER the merge. The poller reads
  the entry's own PR from Save onwards. The `regression-review` park is
  detected POSITIVELY: GitHub sets a workflow run's status to `waiting`
  exactly and only while it is pending a manual environment approval.
- **The false toast is suppressed by a matcher that requires BOTH halves** —
  Decap's failure wording AND the marker string our own 422 body carries — so
  a REAL publish failure is never eaten. Replacing a misleading error with a
  silent one would be worse than the defect. `e2e/admin-publishing-ux.test.js`
  asserts the two literals still move together; each is individually fine, so
  nothing else could see them drift apart.
- **Phase 5, one vocabulary (`theme/admin/entry-status-model.js`).** Four
  badges plus two modifiers, derived once and rendered by both the editor bar
  and the collection list. The modifiers (Hidden, Scheduled) stay OUT of the
  badge because Live and Hidden are simultaneously true for an entry that is
  merged, deployed and rendering nowhere — the §2.6 trap where "Published"
  the toggle and "Publish" the button differ by one letter and sit a screen
  apart. The posts-list pill's separate `Published / Draft / Scheduled`
  wording is retired. The module is PURE — no DOM, no network, `now` is a
  parameter — which is what makes all 22 of its unit tests run in a Node vm
  sandbox with no browser and no wall-clock dependency.
- **Precedence in that model is load-bearing: stopped outranks in-flight.** A
  PR whose checks failed is still *armed*, so an in-flight-first ordering
  spins "Going live…" forever over a publish that stopped ten minutes ago.
  Proved able to fail: inverting the two blocks reds 4 of the 22 tests.
- **A site-level gate banner (`theme/admin/site-gate-banner.js`) and a new
  injected global, `window.CMS_SITE_GATE`.** jodidaniel.com ships coming-soon
  behind `site_live` in `_data/settings.yml`, and while that is false an
  editor can save, publish, watch the deploy succeed and see nothing — with
  no notice anywhere in `/admin`. The platform must not hardcode which
  boolean that is, so a site declares `cms.site_gate` and BOTH render paths
  inject it (`scripts/render-decap-config.rb` and the gem's
  `decap_config_hook.rb`, parity-locked). Serialised with `JSON.generate`,
  NOT Ruby's `inspect` — `{"a"=>1}` is a JS syntax error and would take the
  whole shell down rather than degrade. A site with no gate injects `null`
  and the shim is inert.
- **Three defects found in self-review before merge, all of the same family —
  a write on the steady state.** The button rebuilt its own slot at 2 Hz,
  which drops a click when a node is replaced between mousedown and mouseup;
  the hiding shims re-asserted their styles unconditionally, firing an
  `attributes` mutation inside the subtree `publish-step-hint.js`'s observer
  watches; and `mergeConflict` was read from the `/pulls` LIST response,
  which does not carry `mergeable` at all, so that branch could never fire.
  All three are the compare-before-write discipline this directory already
  documents, applied to three new places.


**SHIPPED IN v0.1.89 (landed 2026-08-20, unreleased at the time) — the action
pin comment is retired fleet-wide, and a cross-repo composite is now
TAG-pinned.** Deliberately not released *when it landed*: skills
reach consumers through their own `skills.lock`, not the release tag, so no
version bump is needed and cutting one would force the whole atomic edit set
`e2e/examples-site-pins-current.test.js` enforces.

- **Every `uses:` line ends at its ref.** 128 trailing `# vX.Y.Z (date)`
  comments were stripped from this repo's 32 workflows and the
  `post-failure-comment` composite. WHY: the comment goes stale silently and
  then actively lies, and Dependabot's rewriting of it is INCONSISTENT — it
  rewrote a bare `# v5` to `# v7.0.0` in GHA-bench#52 while leaving `# v4` stale
  on the line above in the same file, and left every `# vX.Y.Z (YYYY-MM-DD)`
  untouched in skills-evals #38/#39/#40 while moving their SHAs, so
  `actions/checkout` at v7.0.1 read `# v4.3.1` in one file and `# v6.0.0` in two
  others in one repo. A wrong label is worse than no label, because it is read
  and believed. The SHA is the truth; resolve the version when you need it.
- **The composite version gate was REPLACED, not deleted.** A cms-platform
  composite referenced from another repo was the one shape whose comment was
  machine-checked (it was the pin-consistency gate), which is exactly why it
  could not simply be stripped. It now takes the same TAG form the reusables
  already use — `…/.github/actions/<n>@v0.1.88` — which ties it to
  `platform.lock`'s `platform_ref` directly and is auditable without parsing a
  comment. `check-platform-pin-consistency.js` and `e2e/template-pin-rules.js`
  moved together (they MUST NOT diverge, or the template lint and the consumer
  gate disagree about what a valid pin is), and the checker now reads no
  comments at all — retiring the "one justified regex exception" to the
  parse-don't-scan rule rather than documenting it.
- **The gate was DORMANT when this landed**, which is what made it safe to
  change: no consumer SHA-pins a platform composite today, and this repo's own
  composite refs are local `./…` paths. It is shipped and would re-arm.
- The comment-WRITING machinery (`dependabot-comment-sync.yml`, its self-caller,
  the consumer template, `scripts/sync-action-pin-comments.sh`) was deleted in
  the preceding commit — its matcher treated the comment as OPTIONAL, so one run
  would have rewritten comment-less lines to GROW one and undone the change.

- **v0.1.0** — initial extraction; dogfooded on adamdaniel.ai (prod green, pixel-identical).
- **v0.1.1** — org-portability hardening (de-identified secrets-scan / identity).
- **v0.1.2** — fixes pass.
- **v0.1.3** — interim.
- **v0.1.4** — **admin consolidation (Option 1A, issue #5 GOAL 1):** `admin/`
  relocated to `theme/admin/` so the gem ships it; the render hook copies the
  gem-resident machinery into `_site/admin` + renders `config.yml`; consumers
  delete their vendored `admin/` and keep only the seam; drift-guard becomes
  skills-only. (See "Admin delivery".)
- **v0.1.5** — **consumer-context spec rule:** specs that run in CONSUMER mode
  must read the SERVED admin bytes, not `theme/admin`. Fixed `preview-bridge.spec.js`;
  added `e2e/admin-spec-source-read-lint.test.js`.
- **v0.1.6** — **editorial-label audit:** dialog regression guard +
  `audit-editorial-labels.js` + reusable `editorial-label-audit.yml`.
- **v0.1.7** — **base_collections opt-out** (`cms.base_collections` keep-list;
  `theme/spec/base_collections_filter_test.rb`).
- **v0.1.8** — **e2e flake fix:** decap-server `webServer` waits on the open TCP
  `port: 8081`, not a `url:` HTTP probe (decap 404s every GET route, which
  Playwright's readiness rejects — the `url:` form timed out the whole local
  lane). See "E2E local webServer".
- **v0.1.9–v0.1.12** — **issue sweep** (2026-06-04): #25 neutral gem logo, #23
  scaffold seeds `preview.md` + `404.html`, #26 OAuth-restriction admin banner,
  #29 single-version pin-consistency guard (`scripts/check-platform-pin-consistency.js`),
  #21 self-diagnosing deploy-lane diagnostic, #22 ephemeral canary-branch
  cleanup, #5 GOAL 2 `field_library` + `$ref`, #33 base_collections single-page
  e2e skips; plus #14 bump-aware admin parity + #17 injected-shell identity
  normalization + #16 PLATFORM_META_SPECS recurrence guard. Both consumers
  reconciled to single-version lockstep.
- **v0.1.13** (2026-06-05) — **#39 CloudFront `ErrorCachingMinTTL 300→0`** in the
  bootstrap template (root cause of the #21/#1815 canary-URL non-reflection:
  CloudFront negative-cached the pre-create 404) + `deploy.sh`
  `CreateApexDnsRecords` env passthrough; **#40** broader single-page e2e skips
  (reviews/preview-shell/draft-isolation/canary-prod) + media-roundtrip budget
  alignment.
- **v0.1.14** (2026-06-05) — **#41 admin-parity walk excludes deploy-skipped
  source/doc files** (`isExcludedAdminPath()` mirrors the copy-hook skip list +
  a Ruby-skip-list drift guard); fixes false same-version "drift" on
  `README.md`/`collections.site.yml.example` during a bump.
- **v0.1.15** (2026-06-05) — **#42 parity-preview exports `SITE_ROOT`** so a
  single-page consumer's `@parity` crawl reads the CONSUMER `_config.yml`
  (base_collections opt-out) instead of the platform fixture — stops the lane
  crawling `/blog//tags` on jodidaniel.com.
- **v0.1.16** (2026-06-05) — **#44 editorial-label-audit passes `--repo`** so the
  daily audit stops failing `fatal: not a git repository` (the reusable
  sparse-checks-out only the script, so `gh pr list` had no repo context;
  script also falls back to `GITHUB_REPOSITORY`).
- **v0.1.17** (2026-06-05) — **#45 delete-leg dispatch proof**: the prod-mutate /
  media loops' `confirmEditorDelete` now arms `waitForRequest(POST …/git/trees)`
  BEFORE the editor Delete click and awaits it, so a silent delete no-op throws
  at the real fault site instead of timing out 900s later in the URL-404 wait
  (#1815 delete-phase). See the `browser-testing` skill.
- **v0.1.18** (2026-06-05) — **#47 delete helper must not register a 2nd dialog
  handler** (the double-`dialog.accept()` regression invisible to unit lints);
  + the "Definition of done" section captured here.
- **v0.1.19** (2026-06-05) — **#48 recover a Decap published-delete into an
  auto-merged PR on protected `main`** (the `admin/publish-via-auto-merge.js`
  shim path; #1815 delete-phase).
- **v0.1.20** (2026-06-05) — **workflow-SET parity + PAT consolidation epic**:
  #54 pin-consistency now asserts the consumer's `.github/workflows/` basename
  set == the platform-dictated canonical set; #53 comment-sync PAT consolidated
  onto `CMS_PLATFORM_PAT` (fine-grained only); #52 repo-variable setter
  centralization; the contributor manual eliminated.
- **v0.1.21** (2026-06-05) — **#57 recursion-gate skips the prod-mutating loops
  on a platform-version-bump push** (the bump touches the loop's own workflow
  file, which would otherwise re-fire it and race the bump deploy); + #55
  doc-fix sweep, #56 prod/preview host-loop guards for `base_collections:[]`.
- **v0.1.22** (2026-06-05) — **#58 export `SITE_ROOT` on EVERY `.cms-platform/e2e`
  harness invocation** (5 loop reusables + canary-prod + delete-preview +
  preview-media + visual-regression + e2e-tests), enforced by
  `e2e/loop-site-root-lint.test.js` (#1815 host-loop gap).
- **v0.1.23** (2026-06-05) — **#59 (#13) `platform-bump.yml` is atomic** (bumps
  every pinned ref in one pin-consistent PR + checks out with the caller PAT for
  workflow-file push auth); + #60 the MAIN host-loop `test()` guard + a
  per-test-block guard-registry lint.
- **v0.1.24** (2026-06-05) — **#61 full regex→AST rewrite of the guard-registry
  detectors** (`e2e/spec-ast.js`, acorn 8.16.0 + acorn-walk 8.3.5, exact-pinned
  past the 7-day cooling-off). "AST always, never regex for code structure."
- **v0.1.25** (2026-06-05) — **#63 pin-consistency catches thin-caller CONTENT
  drift**, not just version refs (a consumer caller whose body diverged from the
  platform template at the pinned ref).
- **v0.1.26** (2026-06-06) — **#64 crash-resilient :4000 webServer + recover
  stuck-green canaries** (#1815). `e2e/static-serve.js` replaces bare `serve`
  (which crashed the shared :4000 process on a racy ReadStream ENOENT, an
  85-failure `@admin` cascade); `cms-automerge-nudge.yml` now recovers
  UNKNOWN-state stuck-green canaries via a fresh-re-queried, stub-safe explicit
  `pulls.merge`. See "E2E local webServer".
- **v0.1.27** (2026-06-06) — **#66 `validate-content` cancel-in-progress:false**
  (#1815). The editorial workflow fired several runs on the same canary head sha
  (an opened+synchronize+labeled burst), and a cancelled `validate-content`
  check-run shadowed the success → GitHub blocked the merge non-deterministically
  (live 405). This set cancel-in-progress:false — but that was an INCOMPLETE fix
  (see v0.1.28). Nudge `headIsTrulyGreen` also made cancelled-aware. See "A
  cancelled required check blocks the merge".
- **v0.1.28** (2026-06-06) — **#68 remove `validate-content`'s `concurrency`
  block entirely** (#1815, the REAL fix). `cancel-in-progress:false` (v0.1.27)
  was not enough: GitHub keeps the running + latest-pending run and CANCELS the
  other pending dups in a same-sha burst, so cancelled check-runs persisted and
  the loops still merged only via the success-wins coin-flip (#1990/#1993 merged
  with 2 cancelled + 2 success; #1996 blocked with the same). With NO concurrency
  every same-sha run completes success → no cancelled shadow → deterministic
  merge. Lint updated to assert no concurrency block.
- **v0.1.29** (2026-06-06) — **loop reliability + OAuth delivery + a spec migration**:
  - **#70 co-arrival eviction → disjoint push triggers (#73).** Keep the shared
    `prod-mutating-loop` group (HARD mutual exclusion) but make the three loops'
    PUSH triggers PAIRWISE-DISJOINT — prod OWNS the shared infra paths on push,
    media/host cover them via their daily cron — so a single push can't fire two
    loops and co-arrival-evict one. (Superseded an initial run-id lane-gate that
    an adversarial review showed downgraded hard exclusion to fail-open
    best-effort — re-run queue-jumping + media's 150min run >> a 45min gate
    timeout.) New lint asserts disjoint push paths + prod-owns-infra.
  - **#1815 host leg — byte-lock tolerates one in-flight marker (#73).** The host
    publish-loop's create PR appends an `e2e-publish-loop:` marker to the
    persistent `_e2e/canary-post.md`; the strict byte-lock had rejected the
    loop's OWN PR (its heavy job had been red 40+ runs — only the ephemeral-post
    prod/media loops were ever green). `stripInFlightMarker` (self-contained; ONE
    marker pattern shared across the byte-lock, the spec afterAll, and
    reset-orphaned-canary.sh; LF-enforced via .gitattributes) tolerates exactly
    one marker while real drift + the multi-marker orphan (#1861) still fail loud.
  - **#69 deliver OAuth-proxy + bootstrap as delegating wrappers (#72).** The
    scaffolder emits committed thin `oauth-proxy/deploy.sh` +
    `infrastructure/bootstrap/deploy.sh` that read platform.lock, check the
    platform out at `platform_ref`, and `exec` the platform's real deploy.sh
    (default OAuth scope `repo,user,workflow`) — consumers vendor no
    `lambda.py`/`template.yaml`/bootstrap template. A scope-widening redeploy
    needs a MANUAL OAuth-App re-consent. Locked by scaffold-deploy-delegators.test.js.
  - **adamdaniel#2007-P3 — migrate `normalize_empty_slug_test.rb` to the gem
    theme/spec (#74)** (the consumer test required a now-absent `_plugins/` path).
- **v0.1.30** (2026-06-06) — **#76 kill the admin link-crawler TOCTOU flake
  (#1815).** `_site/admin/*` are gem assets copied by the `:post_write` render
  hook, NOT generated by Jekyll, so Jekyll's `cleanup` phase deleted them at the
  start of every build (incl. the in-test `jekyll build`s @admin-write specs run
  against the live `_site`); the @admin-read link-crawler HEADed into the
  delete→recopy window → a ~6% transient 404 that intermittently red-ed
  canary-PR e2e and the loops. Fix: `keep_files: [admin]` (fixture + scaffolder)
  so cleanup never deletes `_site/admin`, + atomic gem-asset copy (temp+rename)
  in both parity-locked render paths. Locked by `e2e/admin-keep-files.test.js`.
  Consumers add `keep_files: [admin]` to `_config.yml` on bump.
- **v0.1.31** (2026-06-06) — **#78 host-loop SITE_ROOT read fix (#1815 host
  leg, next layer).** The v0.1.29 byte-lock fix let the host loop get PAST its
  create leg, exposing the next layer: `cms-unpublish-republish.spec.js` read
  its `_posts/` canary via `path.join(__dirname, "..", FIXTURE_PATH)` = the
  `.cms-platform/` harness checkout on a consumer → ENOENT → the host loop died
  on spec #4 (live run 27069585769). Both reads now use `SITE_ROOT` (the #1815
  v0.1.22 universal rule, applied to these two content reads the workflow-level
  lint couldn't see). New AST lint `e2e/spec-site-root-reads.test.js` flags any
  @lane:real spec reading SITE content (_posts/_e2e/_tags/_drafts/assets) via
  the platform checkout (platform SOURCE reads like theme/admin are allowed).
- **v0.1.32** (2026-06-06) — **#81 host-loop layer #4 (#1815 host leg, tracked in
  #80).** `cms-unpublish-republish.spec.js` reset its canary via a DIRECT PUT to
  `main` (`writeFixtureOnMain`) — which 409s on a consumer whose `main` ruleset
  has `bypass_actors:[]` ("Changes must be made through a pull request"). A failed
  run therefore couldn't restore baseline and left the canary `published:true`,
  SERVING the test fixture publicly at `/blog/e2e-unpublish-canary/`. Switched to
  `seedFixtureViaPr` (a `cms/ready`-labelled auto-merge PR, fire-and-forget) —
  the same path `cms-publish-loop.spec.js`'s afterAll already uses (its helper's
  comment literally explains a direct PUT 409s). The host loop now passes specs
  1–3 live (byte-lock v0.1.29 + keep_files v0.1.30 + SITE_ROOT v0.1.31); the
  remaining spec-#4 failure (a `locator.click` timeout in the unpublish Save/
  Publish leg) is tracked in #80 ("keep peeling to 4/4").
- **v0.1.33** (2026-06-25) — **#96 host-loop layer #5 (#1815 host leg, #80).**
  The v0.1.32 host-loop verification run passed specs 1-3 live but spec #4
  (`cms-unpublish-republish`) still failed: the *second* (unpublish) `saveEntry`
  timed out clicking Save, which the on-prod log resolved to a `<button
  disabled ...SaveButton...>` — the form was never dirtied. After the re-publish
  leg's "Publish now" merges the editorial-workflow PR, Decap reloads the entry
  in place and the Published switch transiently reads its default (OFF) before
  re-hydrating the persisted `published: true`; the idempotent
  `setPublished(false)` raced into that window, saw OFF, skipped the click, and
  left Save disabled. Fix: a symmetric pre-toggle gate (mirroring the step-1
  "reads OFF (baseline)" wait) that re-opens the entry fresh and waits for the
  switch to read ON before toggling OFF, plus an `ENTRY_EDIT_URL` SSOT for the
  canary edit hash-route. Real-prod 4/4 confirmation = a host-loop re-dispatch
  after the consumer bumps land.
- **v0.1.34** (2026-06-25) — **#86 retire the dead committed-PNG visual suite.**
  `e2e/visual-regression.spec.js`'s `toHaveScreenshot` tests had no baselines
  (all 32 committed PNGs were deleted 2026-05-06 and never regenerated), so the
  suite only stayed green by skipping — until the first curated prod tag
  ("quotes", adamdaniel #2057) un-skipped the tag tests and hard-failed
  "snapshot doesn't exist", blocking a content PR. Replaced the 4 pixel tests
  with structural "renders" smoke checks (non-error status + visible heading)
  that KEEP the original content-discovery skip-guards (so they still skip on a
  `base_collections:[]` bio — the #33 contract) and run on a full site; deleted
  `e2e/visual-change-guard.spec.js` (it only bounded the now-gone PNGs) + its 5
  refs. Pixel visual-regression is owned by the prod-diffing video pipeline
  (`visual-regression.yml` + `compute-visual-diffs.js`), which machine-classifies
  PR-vs-production diffs and gates merges via the required `regression-review`
  environment; the structural checks are net-additive (all public projects,
  content-only PRs). Adversarially reviewed (4 lenses): 0 confirmed blockers.
- **v0.1.35** (2026-06-25) — **#100 reaper chokes on Decap smart-quote branch
  names.** `regression-review-reaper.yml` interpolated the PR head branch
  straight into the runs-list URL (`?branch=${HEAD_REF}`). A Decap content-PR
  branch carries the post title verbatim (spaces + smart-quotes), so
  adamdaniel #2057 (`…safety-“somewhat-less-robust”`) produced an UN-encoded
  URL → GitHub returned an HTML error page → `--jq` failed ("invalid character
  '<'") → the job went red under `set -euo pipefail` on every branch sync.
  Fix: build the query with `gh api -X GET -f branch=… -f status=… -f
  per_page=…` (URL-encodes the fields; `-X GET` is required because gh defaults
  to POST once any `-f` is present), and fail OPEN (`|| true`) on the runs-list
  + pending-deployments lookups. Verified live against #2057's exact branch:
  old call → "invalid character '<'", new call → clean total_count.
- **v0.1.36** (2026-06-26) — **#80 host-loop layers 6 & 7 — `saveEntry` vs the
  editorial auto-save.** The v0.1.33 layer-5 fix worked (the unpublish toggle
  now flips ON→OFF), exposing layer 6: after the re-publish leg's Publish-Now
  the entry is in the editorial `Status: Ready` state, where toggling Published
  AUTO-PERSISTS into the open PR — Save goes `disabled` and the transient
  "Changes saved" toast fires/fades in the toggle step. The old `Save.click()`
  30s-timed-out on the disabled button → publishViaUi never ran → unpublish
  never merged. An adversarial review caught layer 7 pre-flight: tolerating the
  disabled Save but still gating on the toast would ALSO fail (toast already
  faded). Fix: `saveEntry` clicks Save only while actionable (4s window) and
  confirms the write via EITHER the toast OR the PERSISTENT saved state (Save
  `disabled` == no unsaved changes). Safe across all 5 callers (each makes a
  guaranteed-real edit; consecutive saves are page.goto-separated → no
  false-pass). Diagnosed from the downloaded test-failed screenshot.
- **v0.1.37** (2026-06-26) — **#85 / #80 layer 8 — Publish-Now 405 dead-end.**
  Multi-agent investigation root-caused the "Publish-Now silently doesn't take
  effect" defect (#85) = the host-loop unpublish leg's "chain never fired": an
  editorial PR auto-merges only on a fresh `decap-cms/pending_publish`/`cms/ready`
  `labeled` event. On an unpublish/re-edit, Decap's "Publish Now" `PUT /merge`
  returns **405** "not mergeable" (checks not recomputed; base just moved), but
  the admin shim `theme/admin/publish-via-auto-merge.js` only recovered on **422**
  "rule violations" → the 405 dead-ended (no `cms/ready`, no auto-merge, no
  deploy). A fresh post works because it opens as a Draft (the Draft→Ready click
  arms auto-merge regardless of the 405). Fix: broaden the **merge** matcher to
  recover on 405/409 too (arm `cms/ready` — correct/idempotent; PR merges via
  auto-merge-when-ready once checks pass); **delete-ref** stays on 422; +3 unit
  tests + a `console.info` to confirm the recovery on the next run. Since the
  host-loop test drives the REAL prod `/admin` shim, this fixes #85 for editors
  AND host-loop spec-4. Evidence: run 28211841171 trace `PUT /pulls/2283/merge
  → 405`, zero `cms/ready` POSTs, deploy queue empty.
- **v0.1.38** (2026-06-28) — **#80 host-loop layer 9 + #85 — the armed PR was
  CLOSED before auto-merge could run.** The v0.1.37 arm-on-405 fix worked (live
  run 28240375064: `PUT /pulls/2295/merge → 405` then `POST /issues/2295/labels`
  arming `cms/ready`), but the freshly-armed, MERGEABLE editorial PR was CLOSED
  ~2s later, before `auto-merge-when-ready` ran, so `enablePullRequestAutoMerge`
  errored "Pull request is closed" → never merged, never deployed. Root cause
  (multi-agent audit + adversarial verification of the Decap 3.12.2 source): the
  shim handed Decap a **synthetic HTTP 200 `{merged:true}`** on its 405/422
  recovery. Decap's `publishUnpublishedEntry` is `await mergePR(pr); await
  deleteBranch(branch)` — `deleteBranch` is UNCONDITIONAL and the merge body's
  `merged` flag is DISCARDED, so any 2xx makes Decap DELETE the editorial head
  ref, which auto-closes the still-open, unmerged PR (PR #2295 timeline:
  `head_ref_deleted` + `closed`, mergedAt:null, by the Decap OAuth user — NOT a
  workflow). Fix (theme/admin/publish-via-auto-merge.js): the **merge** matcher
  still arms `cms/ready` but now returns a **synthetic 422** (deliberately NOT a
  2xx, and NOT 405 — Decap routes exactly 405 to `forceMergePR`, a direct
  default-branch commit), so Decap's `mergePR` re-throws and SKIPS `deleteBranch`
  → the PR stays open + armed → auto-merge-when-ready lands it when the checks
  pass. The **delete-ref** matcher keeps its synthetic `merged:true` (its branch
  is shim-created, not Decap-managed). Also: `console.info`→`console.warn` (the
  host-loop trace only captures error/warn); and `cms-editorial-workflow.yml`'s
  `auto-merge-when-ready` now falls back to a conditional direct squash
  `pulls.merge` when `enablePullRequestAutoMerge` reports "clean status" (every
  required check already green → nothing to enqueue → it would otherwise throw),
  swallowing already-merged/closed idempotently (branch protection still
  enforces the checks at merge time). Updated the shim unit + browser specs and
  added a `clean-status` fallback regression lint.
- **v0.1.39** (2026-06-28) — **#80 host-loop layer 10 — editorial-limbo delete
  leg.** The v0.1.38 422 shim fixed layer 9 (live-verified: editorial PR #2309
  stayed open + armed + auto-merged), but the 422 makes Decap's "Publish Now"
  report an error, so Decap leaves the entry in editorial `Status: Ready` limbo
  (UNPUBLISHED_ENTRY_PUBLISH_FAILURE keeps the entity; the editor shows "Delete
  **un**published entry"). The host-loop delete specs hand-rolled a "Delete
  published entry" click that 30s-timed-out on the wrong affordance
  (cms-delete-published.spec.js:368; run 28340095169). Fix: bring the delete
  specs up to the **proven-green** `cms-publish-loop-prod-mutate.spec.js`
  pattern — after Publish-Now, capture the create PR + `waitForMerge`, then
  `reopenForPublishedDelete` (poll-reloads until Decap drops the now-merged
  editorial entry and shows the PUBLISHED file — a full reload is required;
  Decap's PR-based editorial list only re-derives on CONFIG_SUCCESS), then
  `confirmEditorDelete(() => clickEditorDelete())` (arms a POST /git/trees
  watcher as positive proof the delete dispatched), then label the recovered
  delete PR `cms/ready`. Applied to `cms-delete-published.spec.js` +
  `cms-tags-lifecycle.spec.js` (titleName `/^Name$/i`; canaryMarker = the runId,
  which lands in the file CONTENT — the hyphenated slug is only the filename);
  `cms-publish-loop.spec.js` cleanup leg now uses the limbo-tolerant
  `saveEntry`+`publishViaUi` helpers. `cms-publish-loop-host.yml`
  `timeout-minutes` 105→150 (the delete legs now waitForMerge+reopen). Shim and
  `cms-unpublish-republish.spec.js` unchanged. Decided via multi-agent audit of
  the Decap 3.12.2 editorial-state lifecycle (Option A kept; Option B — 2xx +
  no-op Decap's branch-delete — rejected: re-introduces layer 9 and the no-op is
  indistinguishable from a legit discard).

- **v0.1.40** (2026-06-29) — **#80 host-loop layer 11 — unpublish leg's stale
  editorial draft + reused branch.** v0.1.39 took the loop to 3/4 (both delete
  specs green); cms-unpublish-republish still failed at the UNPUBLISH leg's
  URL-404 wait ("chain never fired", run 28342322662). Root cause: the spec
  reuses a FIXED slug (`2024-01-02-e2e-unpublish-canary`), and (a) the re-open
  step did a hash-route `goto` WITHOUT a full reload, so Decap re-read its
  in-memory editorial draft from the re-publish leg's 422 (Decap re-derives
  editorial state only on a fresh boot / CONFIG_SUCCESS) — the screenshot showed
  Status:Ready + "Not yet published" with Published OFF; and (b) the re-publish
  leg's merged `cms/posts/<slug>` branch LINGERED (`delete_branch_on_merge=false`
  on the consumers), so even a fresh edit couldn't open a new editorial PR
  (createBranch 422s on the existing ref). Fix: (1) the unpublish re-open now does
  an explicit `page.reload()` so Decap re-fetches the entry as the now-published
  file; (2) **enabled `delete_branch_on_merge=true` on both consumers** so a
  merged editorial branch is removed and the next leg/edit opens a fresh PR.
  NOTE: the consumers had drifted to `delete_branch_on_merge=false` (no recorded
  reason; possibly an old fix) — the platform was DESIGNED for it ON
  (cleanup-stale-fixture-branches header). Re-enabled per owner direction with a
  regression watch; revert to false + an in-spec branch-delete is the fallback if
  it regresses elsewhere. cms-delete-published / cms-tags-lifecycle / cms-publish-loop
  unchanged from v0.1.39; the 3-of-4 that passed at `delete_branch_on_merge=false`
  must be re-confirmed green at `true`. **Second-order consequence, recorded in
  v0.1.76:** with the flag ON, GitHub AUTO-RETARGETS dependent PRs, which raises
  the likelihood of the base-retarget case — and a base retarget changes the
  effective diff WITHOUT emitting `synchronize`. That is the residual risk of
  v0.1.76's `pull_request: edited` removal (#222 part 2); the full argument, and
  why it was accepted anyway, is in that entry.

- **v0.1.41** (2026-06-29) — **#80 host-loop layer 11b — unpublish Save no-op on a
  deep-route-reloaded entry.** v0.1.40 (layer 11a) took the loop to 3/4 but
  cms-unpublish-republish leg-2 still failed: a bare `goto(ENTRY_EDIT_URL)+page.reload()`
  on the deep hash route re-derived the post-422 editorial-limbo draft (run
  28372038163 showed status "Published" + "UNSAVED CHANGES" but the toggle-OFF
  Save NO-OP'd — no toast, no branch, no PR, "UNSAVED CHANGES" persisted). Root
  cause (Decap 3.12.2 source audit): the Editor's Save → `actions/entries.ts
  persistEntry`; if `fieldsErrors` is non-empty at click time it `return
  Promise.reject()` with NO toast (only a presence-error shows one), and a bare
  deep-route reload re-boots the app so the toggle+Save can race async field
  re-validation (and the entries route never hydrates the editorialWorkflow
  slice). NOT a boolean-vs-body issue — leg-1 and the green *preview* variant both
  Save a boolean-only toggle fine. Fix: replace the bare reload with the
  PROVEN-green `reopenForPublishedDelete` remount (used by 4 green specs) — it
  bounces through the admin ROOT (fresh CONFIG_SUCCESS / re-login / editorial
  re-hydrate) and poll-reloads until Decap shows a CLEAN PUBLISHED FILE
  (editorial chip absent + "Delete published entry" present), whose settle
  windows let field re-validation finish before Save. From that clean state the
  unpublish Save takes Decap's `!unpublished` createBranchAndPullRequest path →
  a FRESH cms PR opens (layer-11a benefit preserved) → merges → URL 4xxs.
  `saveEntry` unchanged (it correctly fails on a real no-op); `TEST_TIMEOUT_MS`
  40→50 min for the remount budget. Spec-only; shim + delete_branch_on_merge
  unchanged. Also filed #109 (manage repo settings as code).

- **v0.1.42** (2026-06-29) — **#80 host-loop — `saveEntry` re-validation-race no-op
  (shared-helper hardening).** With the layer-11b remount in place, the loop's
  Save-no-op symptom proved to be a GENERAL intermittent flake, not unique to the
  unpublish leg: on run 28380065742 it hit **cms-publish-loop's cleanup** Save
  (byte-identical to the v0.1.40 run that passed → a flake, not a regression).
  Root (Decap 3.12.2 `actions/entries.ts persistEntry`): if `fieldsErrors` is
  non-empty at click time the Save `Promise.reject()`s SILENTLY (only a presence
  error toasts), and field widgets re-validate ASYNC right after a (re)mount, so a
  single Save click can land in the transient-invalid window and no-op — the form
  stays "UNSAVED CHANGES" with Save enabled until the 60s confirm times out. Fix:
  `saveEntry` (shared helper, all 6 callers) now RE-CLICKS Save inside its
  toast-or-disabled `toPass` loop whenever Save is still actionable + unconfirmed;
  once re-validation settles the click persists. Idempotent (a successful save sets
  hasChanged=false → Decap disables Save + the onClick guard no-ops, so it never
  double-persists), and a genuinely-invalid form still fails at `timeout` rather
  than masking a real error. Stacks on the v0.1.41 reopenForPublishedDelete remount.
  Spec-helper only.

- **v0.1.43** (2026-06-29) — **#82 preview-loop in-spec stale-snapshot recovery +
  cms-unpublish-republish setup self-heal.**
  - **#82:** the preview CMS loops timed out at the deploy-chain wait because the
    canary sub-PR (head `cms/*`, BASE = the parent preview-PR HEAD branch, NOT
    main) goes all-required-green + auto-merge-armed but `mergeStateStatus=BLOCKED`
    (the #1812 stale-snapshot), and the cron `cms-automerge-nudge` can't cover it
    (5-min cadence > the ~720s loop budget; it targets main.json checks + merges
    into main) (since superseded in part — see v0.1.52, which extended
    `cms-automerge-nudge.yml`'s own cron backstop to cover base!=main PRs
    directly). ROOT GAP found by audit: **none of the 5 preview specs passed
    `onBudgetExhausted`** (every prod spec does) — so their `waitForChangeReflected`
    wait had NO recovery. Fix: new shared `makePreviewCanaryRecoverer`
    (github-actions-poll.js, sibling of `makeDeployQueueExtender`) + `headChecksTrulyGreen`
    (port of the nudge's fresh-requery: stub-hazard pending-guard, ignore CANCELLED) —
    wired into every preview loop's `onBudgetExhausted`; on a green-but-BLOCKED OWN
    canary (triple guard: `cms/` head + base===preview branch + `automated-test`
    label) it forces a synchronous SQUASH `pulls.merge` into the preview branch to
    dislodge the stale snapshot. Suffix-tolerant context match (`validate-content`
    ruleset context ↔ `editorial / validate-content` check-run name). Only the legs
    with a real canary sub-PR are wired (the tags-delete leg + delete-preview DELETE
    commit directly via the shim — no sub-PR to recover).
  - **Self-heal:** a prior FAILED cms-unpublish-republish run (or the afterAll's
    fire-and-forget reset that never landed) could leave the canary `published:true`
    on main / a lingering branch / the URL serving — and the old setup THREW,
    bricking the next run (hit twice this session). Replaced the throw with
    detect-then-heal: `computeBaselineHeal` (new pure module) drives close-stale-PR +
    reset-published:false-**waiting-for-merge** + URL-404 wait, then a post-heal
    assertion that only throws if un-healable. Reuses existing helpers; logs loudly;
    only ever touches the known throw-away canary fixture.
  Spec/helper-only (no theme change). +unit tests (github-actions-poll.test.js,
  canary-baseline-heal.test.js).

- **v0.1.44** (2026-06-29) — **cms-delete-published-preview delete-leg
  editorial-limbo migration (surfaced verifying #82).** While verifying #82 on a
  PROTECTED preview branch, the delete-preview DELETE leg timed out at
  `getByRole('menuitem', /delete (published )?entry/i)` — the SAME hand-rolled
  editorial-limbo delete-click bug fixed for the prod delete specs in v0.1.39
  (layer 10), never migrated to the preview variant. Fix (PART 1, spec-only):
  migrate the delete leg to the proven `reopenForPublishedDelete` (reopen in the
  PUBLISHED state on the preview admin) + `confirmEditorDelete(() =>
  clickEditorDelete())` (dispatch-proof via a POST /git/trees watcher), after a
  `waitForMerge` on the captured seed PR; delete-leg budget via
  `makeDeployQueueExtender`; TEST_TIMEOUT 30->70 min + the workflow timeout
  35->75. The delete then LANDS on the protected multi-segment preview branch
  via the EXISTING shim delete-ref recovery — Decap PATCHes
  `git/refs/heads/${encodeURIComponent(backend.branch)}`, so a multi-segment
  preview branch arrives percent-encoded (`heads/cms%2F...`) as one raw segment
  that the shim's single-segment regex already matches (verified). DEFERRED
  (PART 2, follow-up issue): scope the shim delete-ref recovery to the configured
  backend branch (read from commit.json) so it never over-recovers a stray
  multi-segment PATCH — a safety hardening that touches the proven prod shim, so
  it is tracked separately rather than bundled here. #82's deploy-chain
  stale-snapshot recovery (cms-preview-loops, the publish/unpublish/tags legs)
  was verified green at v0.1.43; this closes the delete-preview gap.

- **v0.1.45** (2026-06-29) — **`skills-sync.yml` is now a no-op for a no-skills
  consumer (issue #83; the precondition for adamdaniel#2007-P7).** The reusable
  unconditionally `mkdir -p "$DEST"` + `rsync -a --delete`'d the platform skills
  into the consumer and opened a "Sync skills" PR — so a consumer that keeps NO
  local skills mirror (jodidaniel ships `skills-sync.yml` with no `.claude/skills`)
  got one force-created + weekly PR noise, and adamdaniel#2007-P7 could not drop
  its mirror durably (the next sync would re-create it). Fix: gate the sync on
  destination presence — `if [ ! -e "$DEST" ] && [ ! -L "$DEST" ]` (nothing at
  DEST: not a dir, file, or even a symlink) → echo + clean `exit 0`. Opt-IN by
  DEST presence; the platform never forces a mirror into existence. Preserves
  workflow-set parity (the canonical workflow stays present on EVERY consumer —
  only its behavior is data-driven; option (b) "drop it from the canonical set"
  rejected as it forks the workflow set + the parity check). Workflow-only; no
  theme/gem change.

  **Correction (v0.1.83).** This entry used to claim the gate was "unit-tested
  across absent / real-dir / symlink->dir / dangling-symlink / empty-dir (skips
  ONLY on fully-absent)." **No such test ever existed.**
  `e2e/skills-sync.test.js` contained exactly four assertions, every one of them
  about the `.repo-local` carve-out or the drift gate: that the reusable keeps
  `rsync --delete`; that it discovers `.repo-local` markers, builds anchored
  `--exclude=/${name}/` arguments, and never passes `--delete-excluded`; that
  the "already in sync" early-exit tests untracked-aware `git status
  --porcelain` rather than untracked-blind `git diff --quiet`; and that
  `skills/README.md` documents the opt-out. None of them read the `[ ! -e
  "$DEST" ] && [ ! -L "$DEST" ]` line, and no spec anywhere in `e2e/` ever
  mentioned a symlink, an `lstat`, or a dangling link in connection with it —
  the five-case matrix was fabricated. The gate shipped with zero coverage and
  was deleted in v0.1.83; see that entry for why it could not have worked even
  if it had been tested.

- **v0.1.46** (2026-06-29) — **centralize the secrets-scan + lint-staged
  pre-commit guards (dev-hooks-sync, issue #116; also unblocks adamdaniel#2007-P7).**
  The local pre-commit guards were vendored only on adamdaniel (tangled into the
  skills-mirror `bootstrap.sh`); jodidaniel had none (CI-only). The platform
  already owned canonical copies. New reusable **`dev-hooks-sync.yml`** (a
  `skills-sync` twin) down-syncs the canonical guard files —
  `scripts/{secrets-scan,lint-staged,setup-hooks}.sh`, `.githooks/pre-commit`,
  `.gitconfig-fragment` — to a consumer (PR on drift). New
  **`scripts/setup-hooks.sh`** is the slim, idempotent git-config wiring
  (`include.path`/`core.hooksPath`, NO skills) — the section-3 logic extracted
  from the old consumer bootstrap — run from a consumer `.claude/settings.json`
  SessionStart so guards are active locally. The **`dev-hooks-sync` caller** is
  added to `examples/site/.github/workflows/` → carried by the canonical-set
  parity check (auto-required on every consumer) AND seeded by the scaffolder;
  `scaffold/create-site.js` now seeds the guard files + the SessionStart wiring
  on new sites. New `e2e/dev-hooks-sync.test.js` locks the reusable FILES list ⟷
  scaffolder seed list ⟷ canonical files in lockstep (+ asserts the chain no
  longer carries the P7-removed skills-mirror guard). No theme/gem change.

- **v0.1.47** (2026-06-29) — **visual-regression PROD baseline was hardcoded to
  adamdaniel.ai (issue #123).** `e2e/regression-video.spec.js` set
  `const PROD_BASE = "https://adamdaniel.ai"`, so the regression video pipeline
  captured every changed page's PRODUCTION screenshot from Adam's site — meaning
  EVERY non-adamdaniel consumer (jodidaniel + all future sites) diffed its PR
  against a different site and always scored "visually different" (long
  misattributed to "no committed baselines"); adamdaniel worked only by
  coincidence. Fix: derive `PROD_BASE` from the consumer apex —
  `process.env.PROD_BASE_URL || (APEX_DOMAIN ? https://$APEX_DOMAIN : adamdaniel.ai)`.
  `visual-regression.yml` already exports `APEX_DOMAIN: vars.CMS_APEX` at JOB
  level, so the regression-spec step already inherits it — no workflow change.
  New `e2e/regression-prod-base.test.js` locks PROD_BASE to the apex env (never a
  bare hardcoded site). Harness-only; no theme/gem change.

- **v0.1.48** (2026-07-03) — **kill the persistent Decap "adding labels to N of
  your Editorial Workflow entries" dialog at the source.** Root cause: every
  NON-Decap writer that opens a `cms/*` PR (publish-via-auto-merge shim
  delete-recovery, `cms-fixture-pr.js` seed/remove, `sweep-stale-cms-prs.yml`
  cleanup PRs) labelled it `cms/ready` only — no `decap-cms/<status>` — so
  Decap's github backend ran its label migration on every `/admin` load for as
  long as the PR was open, and for these PRs the migration always no-ops
  ("Skipped migrating": no legacy `refs/meta/_decap_cms` metadata), so the
  dialog never cleared. Bit hard when adamdaniel #2387 (a delete-recovery PR
  with a flaky-red `e2e` check) sat open for 3 days: dialog on every prod
  `/admin` load while the flag-only daily audit went red, unnoticed, all week.
  Fix, two layers: (1) all four non-Decap `cms/*` PR writers now apply
  `decap-cms/pending_publish` at creation; (2) `audit-editorial-labels.js`
  gains `--fix` (reusable default `fix: true`, needs caller
  `pull-requests: write`) — the daily audit HEALS stragglers instead of only
  flagging them, and red now means "fix didn't stick", not "needs a label".
  Lint-locked by `e2e/editorial-label-audit-repo.test.js`; shim behaviour by
  `e2e/publish-via-auto-merge{.test.js,-browser.spec.js}`.

- **v0.1.49** (2026-07-05) — **sweep robustness + fixture-pr exports + preview-env
  concurrency + self-secrets-scan, bundled.** #127: `sweep-stale-cms-prs.yml`
  tolerates a consumer missing `_e2e/`/`_posts/`/`assets/images/uploads`
  directories (GitHub's Contents API 404s a missing-directory listing, which
  `set -euo pipefail` turned into a hard crash — jodidaniel.com's daily sweep
  had failed 30/30 times since 2026-06-06); also renamed to "... (reusable)".
  #128: `e2e/cms-fixture-pr.js` now exports `openPr`/`addReadyLabel` (their
  absence crashed `cms-tags-lifecycle.spec.js`'s cleanup safety-net with
  "openPr is not a function"). #129: job-level `concurrency` on each preview-env
  reusable's mutating job (`cms-publish-loop-preview`, `cms-preview-loops`,
  `cms-delete-published-preview`) so simultaneous dispatches against the same
  PR's preview environment stop queuing deploys N-deep past the URL-reflect
  budget; + a bounded retry on the "Delete published entry" click. #126: new
  `self-secrets-scan.yml` — the platform repo now runs `secrets-scan.yml` on
  itself (mirroring the consumer caller's PR/push/weekly-schedule triggers);
  + a consistent `(reusable)` suffix on every `workflow_call` workflow's
  display name.
- **v0.1.50** (2026-07-05) — **#130 discard `gh api` error-body stdout on
  failed listings.** Follow-up to #127 (insufficient): `gh api ... 2>/dev/null
  || true` swallows the exit code, but `gh api` still relays the HTTP error
  body to STDOUT, so a 404 captured `{"message":"Not Found",...}` into the
  variable — on jodidaniel.com (no `_e2e/`) the sweep then tried to delete a
  "file" literally named `{"message":"Not`. Fixed in `sweep-stale-cms-prs.yml`
  (the three directory listings + the Tier-3 branch-json fetch) and the
  same-class bug in `regression-review-reaper.yml`'s run/deployment listings,
  by moving the fallback OUTSIDE the command substitution
  (`files=$(gh api … 2>/dev/null) || files=""`).
- **v0.1.51** (2026-07-05) — **#131 `cms-publish-loop-preview` merge-aware wait
  + queue-aware 90-min budget** (port of #1723 Cat 1 hardening from the
  prod-mutate spec). The spec's `TEST_TIMEOUT_MS` (12min) was structurally too
  small for the real Decap → PR → nudge → merge → deploy-preview → CloudFront
  chain (confirmed-healthy real runs took 10.5-13 min and the spec still died
  at "Test timeout of 720000ms exceeded"); raised to 90min with per-leg budget
  math, mirroring the prod/delete-preview pattern.
- **v0.1.52** (2026-07-05) — **#132 preview-only PR merge fallback + nudge
  carve-out.** `cms-editorial-workflow.yml`'s `auto-merge-when-ready` now
  recovers the "Pull request is in unstable status" GraphQL error the same way
  it already handles "clean status" (a bounded ~10-min poll of the PR's own
  computed mergeable state, falling back to an explicit squash merge) — a
  `cms/preview-only` PR (base != `main`) has no required-status-check
  protection on its base branch, so `enablePullRequestAutoMerge` can never
  succeed and nothing else re-triggers this event-driven job once checks
  finish (PR #2466 sat unmerged 26+ min). `cms-automerge-nudge.yml` gains a
  `basePreviewOnly` (`baseRefName !== 'main'`) carve-out so its cron backstop
  also evaluates these PRs, whose `autoMergeRequest` can never populate in the
  first place.

- **v0.1.53–v0.1.56** (2026-07-05/06) — shipped without history entries here:
  #133 stale-docs sweep, #134 scaffolder latest-release pins, #135 preview-only
  merge unwedging, #136 dependabot re-arm sweep (see its section), #137
  platform-bump seeds newly-dictated callers, #138 base-aware nudge readiness.

- **v0.1.57** (2026-07-06) — **scheduled-run failure alerting (the silent-red
  problem).** New `scheduled-run-health.yml` reusable +
  `self-scheduled-run-health.yml` dogfood caller + `examples/site` thin caller:
  daily scan of the caller repo's last 48h of `event=schedule` runs for
  `failure`/`startup_failure`/`timed_out`, filed on a single `ci`-labelled
  tracking issue (open on first failure, run-id-deduped comments for new ones,
  auto-close after a clean window). Motivated by the 2026-07 audit: adamdaniel's
  editorial-label-audit red 24/30 days and jodidaniel's sweep-stale-cms-prs red
  30/30 for a month, all unnoticed. See "Scheduled-run health audit" section.

- **v0.1.58** (2026-07-06) — **the health-audit alert names the workflow FILE,
  not the run title.** The runs API's `name` is the run's DISPLAY TITLE — for
  this repo family the evaluated dynamic `run-name:` — so grouping by it
  produced alert headers like "scheduled — 0 12 * * *" that never said WHICH
  workflow failed (observed in the v0.1.57 dry-run against adamdaniel's real
  30-day history). `audit-scheduled-runs.js` now groups findings by
  `workflowKey()` = the workflow file's basename from `run.path`
  (`cms-publish-loop-host.yml`, …), with `name` only as a fallback when the
  API omits `path`. Lock: the groupByWorkflow unit test feeds run-name-shaped
  `name` values and asserts basename grouping.
- **v0.1.63** (2026-07-13) — **`skills-sync` no longer clobbers repo-local
  skills.** The down-sync `rsync -a --delete .cms-platform/skills/ <dest>/` made
  the site match the platform EXACTLY, so any skill a site owned but the platform
  didn't ship — adamdaniel.ai's `embeddable-tool-pages` — was deleted on every
  sync (observed as adamdaniel.ai#2593, which deleted it). The reusable now
  scans `<dest>` for skill dirs carrying a `.repo-local` marker file and
  `--exclude`s each from the rsync, protecting them from BOTH overwrite and
  `--delete` (no `--delete-excluded`). Deliberately NOT a plain "merge": unmarked
  skills stay platform-authoritative, so a skill REMOVED from the platform is
  still removed from the site — the marker is what distinguishes "site owns this"
  from "platform dropped this." The up-sync drift-guard already ignored site-only
  skills, so no guard change was needed. Lock: `e2e/skills-sync.test.js` asserts
  the reusable keeps `--delete`, discovers `.repo-local`, builds anchored
  excludes, and never passes `--delete-excluded`. Consumers opt a skill in by
  committing `.claude/skills/<name>/.repo-local` (the mechanism and its
  `skills/README.md` section were deleted in v0.1.83 — see that entry).
- **v0.1.64** (2026-07-13) — **`skills-sync` additive drift is no longer
  silently dropped.** The "did anything change?" gate used `git diff --quiet`,
  which is BLIND to untracked files. rsync brings NEW platform skills in as
  untracked dirs, so a purely-additive sync reported "already in sync" and
  exited without ever committing them — a latent bug the v0.1.63 repo-local fix
  unmasked (before it, `rsync --delete` always removed the *tracked* repo-local
  skill, forcing a diff that swept the additions along; adamdaniel.ai#2593 was
  exactly that). Discovered when a post-v0.1.63 sync of adamdaniel.ai correctly
  preserved `embeddable-tool-pages` but then added ZERO of the platform's 16
  canonical skills. The gate now tests `git status --porcelain -- "$DEST"`
  (untracked-aware). Lock: `e2e/skills-sync.test.js` asserts the drift gate uses
  `git status --porcelain` and never `git diff --quiet`.

- **v0.1.65–v0.1.67** (2026-07-13/22) — shipped without history entries here.
- **v0.1.68** (2026-08-07) — **the e2e suite runs as one CI job per Playwright
  project: ~680 s → ~200 s of wall clock, measured (#197).** `e2e-tests.yml` ran
  the whole suite in ONE job at Playwright's default 2 workers; it now fans out a
  `project` matrix (10 jobs, one project each, only that project's browser engine
  installed, `150%` workers) behind an aggregating `e2e` gate job — so
  `e2e / e2e` remains the single required context and NO consumer ruleset
  changed. `e2e/ci-matrix.js` derives the matrix list, each job's engine, and the
  worker count from `playwright.config.js`; `e2e/ci-matrix.test.js` fails self-CI
  if the workflow's static `matrix.project` drifts from the real project list
  (the one way the design can silently stop running a project). `--shard` was
  measured and rejected (it balances by test COUNT; a 4-way shard put 71% of the
  work in one shard), as were hand-grouped lanes and browser caching. Four
  PRE-EXISTING test-isolation bugs surfaced and were fixed — a shared upload
  basename (`e2e/upload-fixture.js`), an unbounded crawl on a fixed 30 s budget
  (`image-alt-text`), nine specs racing one `jekyll build` (`e2e/jekyll-build.js`
  + its lock test), and five `existsSync`-then-read waits on files decap-server
  was still writing (`e2e/fs-poll.js`). The reusable also stops paying for the
  per-navigation frame capture whose only consumer no reusable invokes
  (`DISABLE_PER_TEST_VIDEOS=1`). Full measurements, both job shapes, the rejected
  alternatives, and how to re-measure: **`docs/E2E-PARALLELISM.md`**.

- **v0.1.69** (2026-08-07) — **v0.1.68 follow-ups.** (1) The build lock now
  CREDITS its waiting back to the caller's test timeout: the nine build-calling
  specs run on Playwright's 30 s default with a ~4 s build, so a queue three deep
  would have traded the build race for a timeout race (not observed failing — the
  final config was green with zero flaky tests — but now structurally impossible).
  (2) `docs/E2E-PARALLELISM.md` records the CONSUMER-VERIFIED numbers from both
  v0.1.68 bump PRs (adamdaniel.ai 222 s, jodidaniel.com 148 s) plus what the
  design costs: ~1.5x the runner-minutes for ~3x less wall clock, and the wall
  clock includes GitHub allocating ten runners (3-10 s typical, once 59 s).

- **v0.1.70** (2026-08-07) — **the engine scoping reached only ONE lane, and its
  fallback was costing every other one — permanently (#202).** v0.1.68 taught
  `install-browsers-on-miss`'s globalSetup to check only `PW_PROJECT`'s engine,
  but only `e2e-tests.yml` sets that variable. Every OTHER harness-running lane
  left it unset and hit the "check all three" fallback — so a lane that installs
  **chromium only** (all ten sibling reusables) reported firefox + webkit as
  "missing", downloaded them for browsers it never launches, and printed the
  ci-runner-image-drift warning on EVERY run, making a real drift
  indistinguishable from the permanent false one. Self-CI's `node-unit-lints`
  lane, which installs NO browsers to run pure-fs lints, downloaded all three
  (~16 s/run). Both REQUIRED per-PR checks (`parity`, `preview-media`) were
  paying it. Fix: every harness step declares its project(s) via `PW_PROJECT`
  (`neededEngines()` takes a comma-separated list), locked by
  **`e2e/engine-scope-lint.test.js`** — a step whose `PW_PROJECT` is missing or
  disagrees with its `--project` flags fails self-CI, so a new lane can't
  regress it. Steps running a different config (visual-regression, whose config
  declares no globalSetup) are explicitly exempt. Also: **tag routing is opt-IN, so
  an untagged admin spec matches every public project's `grepInvert`** —
  `cms-html-embed.spec.js` drove Decap untagged, held to one project only by a
  hand-rolled `beforeEach` gate (so the harm was mis-stated at the time as "it ran
  on all eight"; see the third paragraph, where leaving that gate in place turned
  out to be the real bug). Now `@admin-write`, with
  **`e2e/admin-tag-lint.test.js`** (AST) failing any spec that navigates the admin
  shell untagged. Plus four documentation corrections
  from v0.1.68's per-project → uniform-`150%`-workers pivot (the
  `playwright.config.js` `workers:` comment, an AGENTS.md self-contradiction,
  `docs/E2E-PARALLELISM.md` naming two symbols that don't exist, and
  `jekyll-build.js` mislabelling its nine callers).

  Also in v0.1.70, from an adversarial review of the parallelism work's own
  fixes: **the build lock's stale break was unreachable** (`STALE_MS` 300 s >
  `WAIT_TIMEOUT_MS` 180 s, so a fresh waiter always timed out before it could
  break an orphaned lock — a killed worker wedged the next build, the opposite of
  the documented guarantee) and **breaking/releasing it was not ownership-checked**
  (a merely-slow holder could have its lock broken, and its `finally` would then
  delete the NEW holder's lock); **six more specs still polled a file's EXISTENCE
  and then read it**, and in `cms-html-embed`/`cms-inline-image` that read feeds a
  `writeFileSync` back to the same path, so an empty read overwrote the entry with
  front-matter-less content instead of merely failing an assertion; and
  **`cms-page-crud` left an orphaned `<loc>` in the shared `_site/sitemap.xml`**
  that `image-alt-text`'s hard 200 assertion crawls (its `/blog/e2e-…` fixture
  exemption does not cover a `/pages/…` path). Each is now lint- or test-locked:
  `jekyll-build.test.js` asserts the constants' inequality and the ownership
  refusal, `fs-poll-lint.test.js` (AST) fails the build on the read-race shape,
  and the sitemap prune mirrors `cms-publish-flow`'s.

  Also **the browser install is now BOUNDED and RETRIED (#204).** Measured on
  adamdaniel.ai job 92862768030: `npx playwright install --with-deps webkit` took
  **39 minutes** while the tests it installed for took 41.6 s — the Ubuntu mirror
  served that runner at ~35 KB/s for its whole run and the install had no upper
  bound. Fanning out to ten lanes means ten INDEPENDENT apt exposures per run, and
  the aggregating `e2e` gate waits for the slowest, so that one lane held a
  delete-recovery PR open 40 min and blew the media-roundtrip loop's 30-minute
  delete-leg budget — the loop failed on a green test suite. All 13 call sites now
  go through `.github/actions/install-playwright-browsers` (`timeout 420` per
  attempt, 3 attempts), locked by **`e2e/playwright-install-bounded.test.js`**. A
  bare `timeout-minutes:` would be WORSE — it turns a slow mirror into a RED
  required check, blocking a `cms/*` canary PR permanently instead of merging it
  late; only a retry recovers, because a fresh attempt gets fresh connections.
  (A later release removed the bound from the apt half specifically: bounding it
  orphaned a root-owned `apt-get` that then starved every retry on the dpkg lock
  — job 92989057569. See the "NEVER shell out" bullet above for the current
  two-phase design.)

  One more, and it was a REGRESSION from #202's own tagging: `cms-html-embed`
  carried a hand-rolled `beforeEach` gate skipping unless the project was
  `chromium-desktop-1080`, so the new `@admin-write` tag (which routes to
  `chromium-desktop-3k`) made the two conditions mutually exclusive and **the
  whole file skipped everywhere** — the kramdown render contract silently
  untested, with nothing red. The gate is gone (the tag expresses that routing),
  and `admin-tag-lint.test.js` now derives each spec's routed projects from the
  config's own `grep`/`grepInvert` and fails on an unsatisfiable gate. **A tag is
  routing: never leave a hand-rolled `project.name !== "…"` skip beside one.**
  (That gate also means #202's "it ran on all EIGHT public projects" overstated
  the harm — the gate had held it to one; the tag was still the right fix.)

- **v0.1.71** (2026-08-07) — **one doc file on a bump PR was cancelling a prod
  loop (#208).** The bump-skip (#57) required EVERY changed path in a push to be a
  version pin, so the `AGENTS.md` corrections landed on the v0.1.70 bump PR — the
  natural place for a doc fix that goes with a bump — made `every(isBumpArtifact)`
  false. The gate said RUN, **all three prod loops fired on the same push**, and
  because they share the `prod-mutating-loop` group (which holds an in-flight run
  but DROPS a co-arriving sibling), `cms-media-roundtrip`'s heavy job was
  **cancelled outright** (adamdaniel.ai run 31185014802) — as was
  `cms-publish-loop-prod`'s (run 31185015141) — while `cms-publish-loop-host`'s
  survived. **#70's disjoint-push-triggers fix cannot prevent this**: a bump
  rewrites the `uses:@<ref>` pin in EVERY loop's own workflow file, which IS each
  loop's own trigger path, so a bump inherently fires all three and the skip is
  the only thing between a bump and a cancelled loop. `isBumpOnlyPush` now also
  tolerates paths that cannot change the built site (`AGENTS.md`, `CLAUDE.md`,
  `README.md`, `LICENSE`, `docs/**` — exactly the deploy workflows'
  `paths-ignore` set); a bump carrying `_posts/`, a script, a config or CSS still
  RUNS. Both directions locked by `e2e/cms-recursion-churn.test.js`. Also: the
  measured per-lane ceiling analysis in `docs/E2E-PARALLELISM.md` (the long pole
  is WebKit's TEST speed, and sharding within a project buys ~45 s for double the
  job count — priced, and declined), the apt-stall frequency (~1 run in 10, two
  occurrences in one afternoon), and both consumers' AGENTS.md corrected where
  they still claimed per-project worker counts.

- **v0.1.72** (2026-08-08) — **the apt bound orphaned a root-owned `apt-get`
  (#216), plus the locale-dependent renderer (#213).** v0.1.70's install bound
  wrapped the WHOLE `install --with-deps`, and that did not abandon a slow apt —
  it ORPHANED one. Playwright logs "Switching to root user to install
  dependencies..." before shelling out, so the `apt-get` doing the work is a
  **root-owned grandchild**; an unprivileged `timeout`'s signal cannot reach it
  (EPERM) however the process group is arranged, which means `setsid` plus a
  group kill does not help either and **no signal-based kill can**. Measured on
  adamdaniel.ai job 92989057569: attempt 1 fetched for 7 minutes with ZERO
  lock-wait lines (it owned the dpkg lock), was killed mid-transaction at the
  420 s bound, and 19 s later attempt 2 died on "Could not get lock
  /var/lib/dpkg/lock-frontend. It is held by process 2857 (apt-get)" — attempt
  1's own survivor, not the runner's `apt-daily`. That failed the webkit lane,
  failed the `e2e` gate, BLOCKED canary PR #2978 and timed out the prod loop; a
  re-run with zero code change went green. Fix: the install splits into two
  phases — `install-deps` (apt) retried but **never** wrapped in `timeout`, and
  `install` (the download, no `--with-deps`) keeping the escalating bound. The
  trade is deliberate: apt IS the slow phase, so a lane can finish late, and
  late-and-green beats red-and-blocked because a red required check blocks a
  `cms/*` canary PR permanently. Classification now greps the captured output
  for `Could not get lock|lock-frontend|dpkg was interrupted` BEFORE reading the
  exit code, since `npx playwright install` wraps apt's 100 as 1.
  Also: **#213** — `scripts/render-decap-config.rb` inherited
  `Encoding.default_external` from the ambient locale, so with no `LANG` it
  resolved to US-ASCII and the first `sub` over `config.base.yml`'s UTF-8
  em-dashes raised `invalid byte sequence in US-ASCII`. CI masked it
  (`ubuntu-latest` sets `LANG=C.UTF-8`); a deploy-time renderer must not depend
  on that. Pinned in the CLI entry point (covering its reads/writes, both
  `YAML.load_file` calls, and the `require_relative`'d `FieldLibrary`), NOT in
  the Jekyll-hosted twin, which must not mutate its host's globals. Proven
  output-neutral under a UTF-8 locale, so no consumer's admin config shifts.
  Plus **build-lock hardening (#214)**: `release()` refuses unless the owner
  reads back exactly our token (an unreadable owner used to fall through and
  delete a lock it could not prove was ours); the stale branch no longer
  `continue`s past the deadline check (an unbreakable lock used to spin
  `acquire()` forever — a hang is worse than a timeout); and the lock wait is
  credited to the caller's test budget INCREMENTALLY, so acquire's own
  diagnostic can surface before Playwright kills the test. The "every in-test
  jekyll build goes through the helper" lint was a regex matching one call
  shape and is now an AST detector over the whole exec/spawn family.

- **v0.1.73** (2026-08-08) — **the regression capture scored a page as changed
  before it finished rendering (#219).** `regression-video.spec.js` screenshotted
  each page without waiting for render to settle, so a page whose paint had not
  converged could be captured mid-render on one side of the PR-vs-prod pair and
  score a pixel delta with **no text delta** — the signature of a false positive.
  Observed on adamdaniel.ai #2994 (v0.1.72 harness): `/blog/introducing-gha-bench/`
  reported visually different, forcing a human `regression-review` approval on a
  pins-only bump. The controlled comparison is #2998 (v0.1.73, same pins-only
  diff, same 13-page universe): 0 different, 13 identical, auto-approved.
  **Read the shape, not just the count:** `Visually different ≥ 1` with
  `Text changed: 0` is the false-positive signature; the v0.1.59–v0.1.62 bump PRs
  also reported 1 different but carried `Text changed: 1` — a real content delta,
  a different thing entirely. Across the 15 bump PRs with a regression comment the
  false-positive shape appears exactly once, so treat any single green run as weak
  evidence and watch the shape over several releases.

- **v0.1.74** (2026-08-08) — **a stale `platform_ref` INPUT silently ran a
  14-release-old platform tree, and the pin guard could not see it (#220).**
  `check-platform-pin-consistency.js` validated every `uses:@` pin, every
  composite `# vX.Y.Z` comment and the Gemfile tags — but not the `platform_ref:`
  input, which is what each reusable's own checkout does `ref:` with, so it (not
  the `uses:@` pin) decides WHICH platform tree runs. The workflow-CONTENT parity
  check could not cover it either: it deliberately masks `with:` VALUES as
  site-specific, and this one is canonical by definition. jodidaniel.com's
  `cms-scheduled-publish-loop` therefore shipped `uses:@v0.1.73` with
  `platform_ref: v0.1.59`, checking out a tree that predated the v0.1.70
  `install-playwright-browsers` composite and failing `Can't find 'action.yml'`
  silently, on a schedule, since v0.1.70 (runs 31242320695, 31266342355).
  **The introduction path is the same blind spot, one level up:**
  `platform-bump`'s newly-dictated-caller SEEDING re-pinned only `uses:@` and the
  composite comment, justified in-comment as "the ref shapes the pin-consistency
  checker recognizes" — so the checker's gap propagated into the seeder, and the
  later generic `CUR->LATEST` replace could never repair the frozen value (`CUR`
  is the consumer's previous ref, which `v0.1.59` never matched again). Both are
  fixed: the guard checks every literal `platform_ref` (skipping input
  DECLARATION maps and `${{ … }}` expressions), and the seeder stamps
  `platform_ref:` in bare / `"double"` / `'single'`-quoted shapes. Keep the two
  shape lists in lockstep, in BOTH directions. The `e2e-tests.yml` skew #220 also
  flagged was an artifact of the grep that found it — a full per-workflow audit of
  both consumers found this caller to be the only real one.

  **Why a stale `platform_ref` cannot be caught by symptoms — only by the guard.**
  A composite is REFERENCED by the reusable (which comes from `uses:@`) but
  RESOLVED from the `.cms-platform/` checkout (which comes from `platform_ref`).
  Those two refs are independent, so a stale input is completely silent until a
  reusable happens to reference a path its pinned tree lacks. Verified against the
  real tag trees: at v0.1.67 and v0.1.69 the reusable shelled out to
  `npx playwright install --with-deps chromium` and the composite did not exist,
  so nothing resolved from the stale checkout and the daily run went green; v0.1.70
  both added the composite AND switched the reusable to it, and the very next
  scheduled run failed. So the *skew* lasted 14 releases while the *failure* lasted
  one day (two runs: 31242320695, then the re-dispatch). Worse, the green month
  before it was hollow — this loop's heavy leg self-skips on jodidaniel
  (`PROD_PLAYGROUND_MODE` disabled), and the reusable itself did not even EXIST at
  v0.1.59, so the `e2e/` harness being checked out was older than the workflow
  driving it and nothing ever exercised it. **Do not reason about pin skew from
  whether runs are passing.**

- **v0.1.75** (2026-08-08) — **two ways an automated PR could wedge itself, and a
  sweep tier that never covered its third loop.**

  **#222 — a second `platform-bump` run retracted its own PR's required checks.**
  Two runs landed 14 s apart on each consumer; the loser force-pushed, found
  `gh pr create` failed because the winner's PR was open, and fell through to
  `|| gh pr edit --body`. That fires `pull_request: edited`, which every
  required-check caller skips on — and **a skipped caller never invokes the
  reusable, so no check-run named `<caller job> / <reusable job>` is produced at
  all.** The newest run therefore WITHDRAWS a required context that was already
  green; GitHub reports "5 of 6 required status checks are expected" and only a
  new SHA restores them, which a finished bump PR never gets. Exactly 5 of the 6
  required contexts are reusable-calling jobs with that guard (`editorial /
  validate-content` is not), matching the error precisely. **`concurrency:`
  alone does NOT fix it** — the existing "already on $LATEST" gate reads
  `platform.lock` on the DEFAULT BRANCH, which only advances when a bump PR
  MERGES, so a serialised second run still redoes the work. The fix is both: a
  job-level `concurrency` group (which is what makes the gate sound — without it
  two runs can both pass the check before either creates a PR) plus an
  idempotency gate keyed on an OPEN `platform/bump-$LATEST` PR, fail-open on a
  gh error. The `edited` guard itself is the amplifier and is tracked
  separately: measured 2 firings in 4 days, self-healing on any PR that gets
  another push, terminal only where none is coming — against **0 base retargets
  in 60 PRs**, which is the only case it exists for.

  **#224 — the sweep never reaped `e2e-scheduled-publish-` orphans.** That loop
  follows the same ephemeral per-run `_posts/` model as prod-mutate and
  media-roundtrip but was absent from the content tier; an orphan from
  2026-07-31 served HTTP 200 on adamdaniel.ai for 8 days with nothing that would
  collect it. Extends the EXISTING tier's jq filter (single source over
  duplication), so it inherits the age gate, the labelled auto-merging cleanup
  PR, and the #130 missing-directory tolerance — which is what makes a consumer
  with no `_posts/` today (jodidaniel.com) benefit the moment it grows one, with
  no per-consumer config. **Deliberately NOT added to the branch safelist**, and
  this is the load-bearing detail: the issue proposed
  `cms/posts/2099-12-31-e2e-scheduled-publish-`, which no code path creates —
  the loop's fixtures ride `cms/e2e-fixture/` (already safelisted), while
  `cms/posts/scheduled-publish-<run_id>` belongs to the REAL scheduler
  (`publish-scheduled-posts.yml` `git checkout -b`) and is shared with genuine
  editor-scheduled posts. Safelisting it would have let the daily sweep close
  real queued content. Three lints added, each proven red-first, including a
  comment-stripped prefix-completeness check (the step's own comment names all
  three prefixes in prose, so an un-stripped assertion would be tautological).

- **v0.1.76** (2026-08-10) — **four separate automations were green and inert at
  the same time.** The re-arm sweep never once reached the branch that works and
  reported `merged=0 re-armed=0 skipped=0` after failing twice; comment-sync was
  shipped to consumers and never run here, so the platform's OWN pin comments
  lie; the repo-settings audit printed "OK — live settings match" for flags its
  read-only PAT had never SEEN; and a month of `skipped=2 / merged=0` read as
  success. A fifth, the health audit, was the inverse — alerting loudly on runs
  that never got a runner. The common shape is a report that cannot distinguish
  *verified* from *never looked*, which is why each fix below changes what gets
  COUNTED and what the exit code means, not only the mechanism.

  **The Dependabot causal story was recorded WRONG, and the wrong version must
  never be re-derived.** "GITHUB_TOKEN cannot merge workflow-file PRs" is FALSE:
  PR #182 merged **31 changed files, all under `.github/workflows/`**, by
  `github-actions[bot]` at 2026-07-21T19:06:16Z — **3 s** after its last required
  check (`node-unit-lints`) completed at 19:06:13. That is native auto-merge armed
  from the `pull_request` event, firing the instant the last check went green;
  PR #193 (6 files, all workflows) is a second instance. The two real causes are
  (1) `enablePullRequestAutoMerge` is refused **from the SCHEDULE context** —
  sweep job 93416787884 passed the mergeable gate, `checks_ok` and the manifest
  re-check for BOTH #194 and #179, then logged "GraphQL: Pull request refusing to
  allow a GitHub App to create or update workflow
  `.github/workflows/deploy-preview.yml` without `workflows` permission"; the
  discriminator is EVENT CONTEXT, not token class — and (2) the CLEAN-gated
  direct-merge branch was UNREACHABLE and had never once executed:
  `mergeStateStatus` read `BLOCKED` on both PRs while all three required contexts
  (`actionlint`, `ruby-theme-specs`, `node-unit-lints`) were SUCCESS, the `main`
  ruleset requires 0 approving reviews, and `bypass_actors` is empty. **A third
  cause was then found, and it corrects (2):** `BLOCKED` was substantively TRUE —
  #194 was 31 commits BEHIND `main` and #179 was 41, while a fresh PR (#228,
  `behind_by=0`) read `clean` under identical protection. A batch strands because
  each merge advances the base and leaves its siblings STALE, and no amount of
  re-arming makes a stale branch mergeable; the sweep now reads `.behind_by` from
  the compare API and runs `gh pr update-branch`, which is what
  `allow_update_branch: true` exists to permit. Fix: the direct merge is **always the
  first attempt** (the checks are already verified green and branch protection
  still enforces every required check at merge time), `--auto` is recovery only,
  `mergeable == UNKNOWN` is RETRIED rather than skipped (job 93223897818 skipped
  both PRs on UNKNOWN on 2026-08-09 and the next day both read MERGEABLE), and a
  PR that can be neither merged nor re-armed counts as **FAILED** and exits
  non-zero — the same "a red run means a human is needed" contract as
  `audit-editorial-labels.js --fix`. **The sweep KEEPS `github.token` on the
  merge path deliberately** — see the re-arm-sweep section for the
  push-trigger/prod-loop-eviction reason.

  **Comment-sync is now dogfooded, and the drift it repairs is structural.**
  (SUPERSEDED 2026-08-20: comment-sync and the pin-comment convention it served
  were deleted fleet-wide — Dependabot's refresh proved not just incomplete but
  INCONSISTENT, so the label was removed rather than synced. The drift analysis
  below is still the evidence for that decision.)
  Dependabot rewrites a pin comment ONLY when the comment matches the version it
  is bumping FROM, so #194 (6.2.2 → 6.2.3 behind "# v6.1.1 (2026-05-05)") can
  never self-repair and each bump widens the gap; #179 carries setup-node
  v7.0.0's SHA behind "# v6.4.0 (2026-04-20)" across 18 files. That is the SAME
  trap as #220's frozen `platform_ref` — a generic `CUR->LATEST` replace cannot
  match an already-drifted value. (setup-node v7.0.0 was checked for real: v6.4.0
  and v7.0.0 both declare `runs.using: 'node24'` with an IDENTICAL input set, so
  the major is the internal ESM migration; its one behavioural removal, the dummy
  `NODE_AUTH_TOKEN` export, is unused — zero references to `NODE_AUTH_TOKEN` /
  `registry-url` / `mirror-token` in any of the three repos.) Since cms-platform
  has no `CMS_PLATFORM_PAT` of its own, the reusable gains an **App fallback**
  minted in pure node + stdlib `crypto` (no new marketplace action); the PAT still
  wins when present so the consumer path is unchanged. Repairing this removes the
  last human gate on third-party action SHAs entering 18 reusables both
  production sites execute, so both of cms-platform's ecosystems gain a graduated
  `cooldown: {default-days: 7, semver-major-days: 30}` — mechanising the repo's
  existing cooling-off convention, and deliberately NOT applied to a consumer's
  `github-actions` ecosystem (see the re-arm-sweep section for why — and note the
  reason recorded there is a CORRECTION: consumers pin zero third-party actions,
  which is the actual reason, not the release-adoption delay first claimed).

  **#215 — the loop stopped blaming the deploy chain for a PR that has not
  merged, and the scope was wider than the issue.** Before the merge lands the
  deploy lane is idle for a completely innocent reason (nothing can deploy yet),
  so a merely-slow auto-merge was reported as "NO deploy-production run fired for
  your merge — the chain never fired". Observed live: adamdaniel.ai run
  31107474927 (2026-08-06 host-loop) killed `cms-tags-lifecycle` at exactly that
  message after **908 s** with in-flight 0 / queued 0 while the auto-merge was
  merely pending — well inside the documented ~30-min latency; same class in runs
  30915982319 and 30822288078, while the other two host-loop specs passed in that
  run. **13 of the 15 `makeDeployQueueExtender` call sites were BARE**, hence
  unanchored, hence could never reach the conclusive verdict at all — the #21 fix
  only ever applied to 2 legs. Details + the new verdicts: "Prod-loop deploy-lane
  diagnostic" above.

  **The health audit stopped alerting on runner starvation, and the class was
  never jodidaniel-only.** GitHub reports the RUN as `failure` when its jobs were
  cancelled before a runner was ever assigned, and `filterAlertRuns` only tested
  the RUN conclusion. Verified live over a 168h window with the real module:
  jodidaniel.com **5 alertable → 1** (the genuine #220
  `cms-scheduled-publish-loop` failure still alerts) and adamdaniel.ai **6 → 2**
  (both real `cms-publish-loop-host` failures — the ones #215 addresses — still
  alert). The five-clause shape, the `runner_id` asymmetry and the fail-soft
  posture are in "Scheduled-run health audit" above.

  **The repo-settings audit's OK line no longer overstates what it verified.**
  The audit already collected `flag-not-visible` informationals — keys the
  read-only PAT never SAW — but both the per-repo OK line and the final summary
  claimed an unqualified match. Per the owner-chosen approach this SURFACES the
  gap rather than closing it: the per-repo line carries the unverifiable count,
  the per-key notices collapse into one per repo naming the keys, and the
  clean-scan summary says what it could not see. The PATs stay read-only and no
  API call is added, so #172's "Actions variables/secrets in the manifest"
  deferral is untouched, and **the exit code is UNCHANGED and commented as such**
  — unverifiable is not drift, so it never files an issue and never fails the
  run. Locked in BOTH directions, because the half that matters is the quiet one:
  with nothing unverifiable both strings must stay byte-identical to today's
  wording (`toBe` on the literal), which is what stops a later refactor quietly
  restoring the overstating text; an unrelated informational kind must not
  trigger the qualification either.

  **#222 part 2 — dropping the `pull_request: edited` trigger, and its residual
  risk.** A skipped required-context caller never invokes its reusable, so NO
  check-run named `<caller job> / <reusable job>` is produced at all; an `edited`
  run therefore WITHDRAWS a context that was already green, and only a new SHA
  restores it — which a finished automated PR never gets. This deliberately
  REVERTS #145 / PR #166, whose documented case is a PR **retargeted onto a
  different base**: that fires `pull_request: edited` and, with no listener, the
  whole required suite silently never re-runs against the new base. **That
  precondition is now MORE likely**, because `delete_branch_on_merge=true` (see
  v0.1.40) makes GitHub auto-retarget dependent PRs, and a base retarget changes
  the effective diff WITHOUT emitting `synchronize` — so `dependabot-auto-merge`'s
  allowlist re-check will not fire for it either. The justification is #222's own
  measurement: the guard fired **twice in four days**, self-heals on any PR that
  gets another push, against **ZERO base retargets in 60 PRs**. #222's
  alternative — push the guard inside each reusable as always-run + early-skip —
  was rejected: it spreads the workaround into 9 reusables for a case that has
  not occurred, and an always-run job still has to emit the context, which is the
  missing thing. **`deploy-preview.yml` is the ONE exception and KEEPS
  `closed`** — its teardown (S3 `rm --recursive` + CloudFront invalidation + bot
  comment) fires only on that action, so the generic diff there would leak every
  closed PR's `pr-N/` prefix forever with no red check; the replacement lint
  asserts `closed` POSITIVELY. `workflow-retarget-edited.test.js` hard-asserted
  the opposite invariant in the REQUIRED `node-unit-lints` lane and is inverted in
  the same commit, keeping its `hasBaseChangeGate` detector self-tests (folded
  block-scalar gate + a negative case) and adding coverage assertions that the
  candidate scan still sees the real callers. Consumer-side halves land with
  their v0.1.76 bump.

  Every new lint was proven **red-first**. Two design notes worth keeping: the
  dogfood lint keys on the `uses:` TARGET, not a `self-<basename>` filename
  convention (`dependabot-rearm-sweep.yml` is correctly dogfooded by
  `self-dependabot-rearm.yml`, which a name rule would false-fail); and the budget
  lint now reads `maxTotalExtendMs` out of the source rather than hardcoding it,
  asserting each loop's worst case still fits its job `timeout-minutes`.

- **v0.1.77** (2026-08-10) — **a verifier that could silently verify LESS than it
  claimed, plus four record corrections.** `check-platform-pin-consistency.js`
  dropped from **96 checks to 61** when it found no canonical `examples/site` set,
  and still printed `Pins are consistent` and exited 0. The 35 it skipped are the
  workflow-SET and workflow-CONTENT parity checks — the ones that police a
  consumer's `secrets:` map, the facet whose absence startup-failed jodidaniel's
  sweep for weeks. That mattered concretely: the v0.1.76 consumer bump was
  delegated to subagents, and even one that HAD run the checker would have been
  falsely reassured. `--require-canonical` makes a missing canonical set a hard
  failure (the `platform-pin-consistency` reusable now passes it), the summary is
  QUALIFIED when parity can't run, and **`scripts/verify-consumer-pins.sh`** is the
  one-command consumer gate whose exit code IS the definition of done.

  Also: the `prod-mutating-loop` lane's REPOSITORY scope written down (it
  serialises the three loops within ONE consumer and cannot serialise two
  consumers — Actions has no cross-repo concurrency, and the group is evaluated in
  the CALLER's repo; adamdaniel.ai run 31179432081 and jodidaniel.com run
  31181497216 overlapped 2026-08-07 and both succeeded, 1 of 4 such overlaps in 4
  days — so do NOT add `${{ github.repository }}`, a no-op that only makes the
  byte-identity lint harder); the graduated cooldown documented (GitHub's own
  default minimum package age is **3 days**, so `default-days: 7` is a raise, not
  a floor from zero; `semver-major-days: 30`; minor/patch left undefined because
  GitHub falls them back to `default-days`; version-updates-only, so an advisory
  still ships immediately); the consumer-cooldown rationale CORRECTED (it claimed
  a cooldown would delay release adoption — adoption is landed by
  `platform-bump.yml`, not Dependabot; the real reason is that neither consumer
  pins a single third-party action); and "delegated mechanical work is done when a
  VERIFIER exits 0" recorded as a standing rule.

- **v0.1.78** (2026-08-10) — **decap-cms `3.12.2 → 3.15.1`, and the 3.14.1 revert
  finally explained.** Retargets #162 (3.14.1 is no longer `latest`) and ships on
  its own so the pin stays revertible alone — `v0.1.66 → v0.1.67` already needed
  that once. Both blocking regressions were re-probed against the real 3.15.1
  bundle rather than assumed:

  **Regression 2 was OURS.** `cms-smoke`'s "New Tag" click that timed out 30 s
  (twice) was attributed to "the adamdaniel built-site shape × 3.14.1". It was
  neither. Decap's EN `collection.collectionTop.newButton` became
  `"＋ %{collectionLabel}"` and 3.15.x sets `newButtonAriaLabel` — "Create entry of
  type %{collectionLabel}" — as `aria-label`, which **wins over text content for
  the accessible name**. So `getByRole("link",{name:/new tag|new entry/i})`
  resolved nothing: the element never moved, only its NAME did. Now single-sourced
  as **`collectionNewLink()`** in `cms-editor-ui.js` (same convention as
  `publishedSwitch`), matched on the collection label plus either verb, with two
  lint-locks — a lives-ONLY-in-the-helper scan and a browser-free assertion that
  the regex matches BOTH era strings. The workflow BOARD's own "New Post"
  (`workflow.workflow.newPost`) is a different string, verified unchanged, and is
  deliberately not flagged. **Lesson: a role+name locator can break with no DOM
  change at all** — an added `aria-label` is invisible to a DOM-shape diff.

  **Regression 1 was fixed UPSTREAM — do not duplicate it.** The precondition was
  to write `pointer-events: none` onto the decorative `SearchIcon` in
  `admin-mobile.css` §7; 3.15.1 ships exactly that, plus `StyledModal`
  `grid-template-rows: 120px auto → auto 1fr` (that fixed 120 px header IS the bug
  §7 works around) and `flex-wrap: wrap; gap: 8px` on
  `RowContainer`/`ButtonsContainer`. §7 stays as belt-and-braces with a note
  saying so, so nobody adds a duplicate rule or deletes the overrides prematurely.

  Verified byte-identical in 3.15.1 (each re-probed, none find-and-replaced): the
  `confirmLoadBackup` call site incl. its `? :` else-branch (#161 shim),
  `role:"switch"` + `aria-checked`, every pinned `editorToolbar` EN string,
  `view_filters` normalization with still NO `default`/`active` flag,
  `previewContext`, the absent `/media` route, `git/trees`/`deleteFiles`, and
  `ListCard` still being an `<li>`. `react`/`react-dom` are `^19.1.0` across the
  whole range including our 3.12.2, so this is not a React major jump. One thing
  DID change shape — 3.15.x moved to React 19's automatic JSX runtime, so Save
  renders as `jsx(...,{...,children},"save-button")` — but nothing matches on that
  markup, so it is a comment fix only. **The ARIA baselines were deliberately NOT
  pre-regenerated:** every pinned string is verified identical, and letting
  `cms-editor-aria-contract.spec.js` run is STRONGER than regenerating, because a
  real drift then fails by name instead of being blessed by `--update-snapshots`.

- **v0.1.79** (2026-08-10) — **the occlusion probe was resolving a
  visually-hidden label, so it was right about an element no user can tap.** The
  decap 3.15.1 bump (v0.1.78) reddened `admin-no-occlusion.spec.js` on
  `webkit-iphone16`, and #162's standing precondition said the fix belonged in
  `admin-mobile.css` §7 (`pointer-events: none` on the decorative `SearchIcon`).
  Both were wrong about the cause. Measured at 393×852:

  ```
  target: span.visuallyHidden-ResponsiveActionButton   box 46,161   1x1
  hit:    svg < span.IconWrapper-visuallyHidden-…      box 47,152  18x18
  ```

  3.15.x made Copy Path / Download **`ResponsiveActionButton`s** — icon-only
  below a breakpoint, the label parked in a `visuallyHidden` 1×1 span with the
  `<svg>` in a **sibling** `IconWrapper`. The spec's `getByText` resolved that
  invisible span, whose centre falls inside its sibling icon; a sibling is
  neither descendant nor ancestor, so `expectReachable` was CORRECT — it was
  reporting a genuinely untappable 1×1 target. Delete and Upload kept
  text-bearing 36 px boxes, which is exactly why only Copy failed and why it read
  as a real layout regression. Fixed in the SPEC (probe `button, label`, verified
  against both bundles), NOT in CSS — and §7 now records this so the next reader
  does not misfile it a third time.

  Upstream had independently shipped `pointer-events: none` on `SearchIcon` and
  `grid-template-rows: 120px auto → auto 1fr` on `StyledModal`; §7 documents both
  as making our overrides belt-and-braces, so nobody duplicates or deletes them.
  **Lesson worth carrying: a role/name/text locator can break with no DOM change
  at all** — an added `aria-label`, or a label moved into a visually-hidden
  sibling, is invisible to a DOM-shape diff, which is what both earlier
  investigations of this were looking at.

- **v0.1.80** (2026-08-12) — **apply-in-CI behind a verified reviewer gate, the
  gate itself made drift-checkable, and two things that told the operator the
  opposite of what the code did.** The largest single release since v0.1.76, and
  the first to put a WRITE credential for repo administration into CI.

  **Apply-in-CI (#172, the first of #109's four deferrals).**
  `repo-settings-apply.yml` moves convergence from a human running `--fix --yes`
  into CI behind a reviewer gate, additively — the audit is untouched and either
  can be disabled alone. Three properties are load-bearing, each a trap rather
  than a preference: (1) TWO jobs, because an environment gate pauses a job
  BEFORE its first step, so a plan printed inside the gated job is invisible at
  approval time and the reviewer would approve an unseen diff; (2) the ungated
  plan job mints `administration:read` and the gated apply `administration:write`
  — `POST /access_tokens` can only NARROW an installation's grant, so the ungated
  job is INCAPABLE of writing rather than trusted not to; (3) naming an
  environment that does not exist does NOT fail — GitHub creates it implicitly
  with NO protection rules — so the apply job asks the API whether
  `required_reviewers` is really present and refuses if not. A GitHub App rather
  than a PAT because the manifest spans two owners and a fine-grained PAT cannot;
  apply runs as a matrix so each leg holds one owner's credential.
  `scripts/mint-app-token.js` is the single mint implementation (pure node +
  stdlib crypto, no marketplace action in a workflow holding an admin
  credential), failing SOFT when un-onboarded and HARD when a credential is
  present but broken — both verified live, the soft path by a real
  variable-vs-secret mix-up that skipped cleanly with a notice instead of
  crashing.

  **Environments became a fourth managed surface, because the gate's own config
  was unaudited.** Remove the required reviewer and nothing noticed — the gate
  silently became decorative. `repo-settings.yml` modelled repo flags, rulesets
  and Actions permissions; environments were not modelled at all.
  `MANAGED_ENVIRONMENT_KEYS` (reviewers / wait_timer / prevent_self_review) now
  are, with a 404 mapped to `{absent:true}` as DRIFT, live `protection_rules`
  projected to the comparable `{type,id}` reviewer shape and sorted so order is
  never drift, and absent rules normalized to GitHub's own defaults.
  `ENV_FIX_FORBIDDEN` is CREATE-ONLY and the asymmetry IS the security property:
  an ABSENT gating environment may be created (the body comes from the manifest,
  so the only reachable outcome is the declared protected state, and bootstrap
  becomes a command rather than a UI click-through), while an EXISTING drifted
  one is never written — an approved apply holds `administration:write` and could
  otherwise strip its own required reviewer, one approval buying permanent
  unattended access. Verified live: the operator's `--fix --yes` created the
  environment and re-audited clean, idempotent on re-run.

  **Two prose-vs-code mismatches, both caught by running the thing rather than
  reading it.** `fetchEnvironments` shipped `catch (e) { throw e; }` beneath a
  comment describing 404 handling it did not implement. And the drift annotation
  said `--fix will not create or write it` for BOTH forbidden states, then
  created the absent one — telling the operator the opposite of what happened and
  sending them to the UI for nothing. Both fixed; the suffix now distinguishes
  the states, and `(w4)` asserts it against the real `describeFinding` rather
  than a copy of its wording.

  **A cosmetic step could block a merge.** Root-caused from adamdaniel.ai#3064:
  `e2e / project (chromium-large-text)` PASSED its tests, failed only on
  "Resolve failure summary on success" — a step that stamps an EXISTING comment
  as resolved — which reddened the job, reddened `e2e / e2e`, blocked
  scheduled-publish seed PR #3063, timed out `waitForMerge` after 25 min, failed
  the scheduled run and filed the issue. A DIAGNOSTIC became the CAUSE. All TEN
  `mode: resolve` call sites were unprotected (the loops' existing
  `continue-on-error` guards BRANCH cleanup, not this), now fail-open with the
  same rationale; `mode: post` deliberately is NOT, since it runs under
  `failure()` and swallowing its error would hide that the report never landed.

  **The theme gemspec's version is deliberately frozen, and now says so.** `spec.version = "0.1.4"` looks 75 releases stale and
  is LOAD-BEARING: bumping it alone would break BOTH consumers' CI at
  `bundle install`. Three verified facts — (1) each consumer's `Gemfile.lock`
  records the version TWICE, in the GIT block's `specs:` and again under
  `CHECKSUMS`, as `cms-platform-theme (0.1.4)`; (2) consumer CI installs in
  bundler DEPLOYMENT/frozen mode, because `ruby/setup-ruby` sets
  `bundle config deployment true` whenever a lockfile exists and both consumers
  commit one — and frozen bundler materializes a git-source spec by
  `[name, VERSION]` and refuses to rewrite the lock, so a disagreement is a hard
  `GemNotFound`, not a re-resolve; (3) `platform-bump.yml` cannot repair it, since
  it rewrites the lock TEXTUALLY (`CUR`→`LATEST` where `CUR` is the v-prefixed
  `platform_ref`, so it can never match a bare `0.1.4`) and runs bundler zero
  times. The RubyGems angle is real but inert — never published (API 404).

  The reason lives in the gemspec itself, not only in a test, because a bare
  frozen constant invites exactly the tidy-up it guards against.
  `e2e/gemspec-version-frozen.test.js` pins the value, the self-explanation, and
  the freeze's PRECONDITION (that platform-bump still cannot re-resolve the lock)
  so the reasoning fails loud rather than rotting into folklore.

  **Proving that lint red-first caught a vacuous assertion in the lint itself:**
  `runScripts` takes raw workflow TEXT and returns `{script, line}` objects, so
  `runScripts(wf).join()` yielded `"[object Object]"` — 15 characters — and BOTH
  shell assertions were passing against it. Same "cannot distinguish *verified*
  from *never looked*" failure this release train fixed in the re-arm sweep, the
  repo-settings audit and the pin checker — this time in the guard written to
  prevent it. It now asserts the extracted shell is non-trivial before matching.

- **v0.1.81** (2026-08-12) — **the theme gem's version reference gets the same
  single-writer treatment the atomic bump already gave everything else (issue
  #242, PR #245).** `platform-bump.yml` already moved every OTHER cms-platform
  reference in one PR (#13); the `bundler` ecosystem's own Dependabot bumps of
  `cms-platform-theme` were the one exception, and they could only ever move
  the `Gemfile`/`Gemfile.lock` half of the gem's version references — either
  redundant once `platform-bump` had already landed the change, or actively
  skewing the tree. `Adam-S-Daniel/adamdaniel.ai` PR #3076 (2026-08-12)
  demonstrated the skew live: a stale Dependabot bundler PR, rebased forward
  without re-resolving its target, proposed **downgrading** the gem
  `v0.1.80` → `v0.1.75`; `platform-pin-consistency`, `admin-bundle-parity`,
  and `dependabot-auto-merge` all caught it independently and it was closed
  unmerged rather than merged and repaired.

  Both consumers' `dependabot.yml`, and the canonical
  `examples/site/.github/dependabot.yml` template, now carry an explicit,
  UNSCOPED `ignore: dependency-name: cms-platform-theme` under `bundler` — an
  `update-types`/`versions`-scoped ignore would not have stopped a plain
  version bump like #3076. **Note the ignore also suppresses *security*
  updates for that dependency**, not only version ones — nothing is lost
  here: `cms-platform-theme` is a first-party git-sourced gem with no
  RubyGems advisory-database entry, and `platform-bump` adopts every release
  cms-platform cuts, security fixes included. Two lints lock it:
  `e2e/dependabot-theme-gem-ignored.test.js` re-checks a consumer's OWN file
  in CONSUMER mode; `e2e/scaffold-seeds-dependabot-ignore.test.js`
  (platform-internal) asserts both the `examples/site` template and the
  scaffolder's generated output carry it, so no new site is born with the
  defect. `select-specs.js` gained rules so a diff touching
  `.github/dependabot.yml` actually selects both. Docs across
  SYNC/ARCHITECTURE/ADMIN-DELIVERY/PIN-CONSISTENCY/READMEs and two skills
  stopped naming Dependabot as the gem's down-sync path.

  Closes #242.

- **v0.1.82** (2026-08-13) — **the same fix for the other half — no
  Dependabot ecosystem bumps a cms-platform reference anymore (issue #244) —
  plus the bump-race sequencing hazard #242's own rollout surfaced (#246).**

  **The `github-actions` ecosystem gets the #242 treatment (#244).** Unlike
  `bundler`'s single Gemfile, `github-actions` treats each workflow FILE's
  `uses:` as its own independent dependency, so Dependabot could only ever
  move the `uses:@<tag>` pins ONE PR AT A TIME — every such PR necessarily
  left the other ~34 references (`platform.lock`, the gem `tag:`, every
  caller's `platform_ref:` input, and every OTHER `uses:@<tag>`) behind,
  exactly the skew `check-platform-pin-consistency.js --require-canonical`
  exists to fail. Verified, not theoretical: **jodidaniel.com #8–#22**
  (2026-06-03/04) produced fifteen separate bump PRs from a single release,
  one per reusable caller, all `0.1.1 → 0.1.3` (Dependabot itself closed two,
  #9 and #21, as redundant once `platform-bump` had already landed the
  change); **adamdaniel.ai #1895–#1898** (2026-06-04) produced four more with
  DIFFERENT from-versions per file in the same batch; **adamdaniel.ai #1900**
  was closed with reasoning that generalizes verbatim: "a piecemeal bump to
  v0.1.6 would now fail the platform-pin-consistency guard." Both consumers'
  `dependabot.yml` and the `examples/site` template now carry an UNSCOPED
  `ignore: dependency-name: "Adam-S-Daniel/cms-platform/*"` under
  `github-actions`, deliberately scoped narrower than a bare `*` so the
  ecosystem stays wired for a genuine third-party action — verified, neither
  consumer pins one today (34 `uses:` in each, all cms-platform; the
  thin-ification, adamdaniel.ai#2007-P7, removed the last third-party
  action). The pattern relies on Dependabot's wildcard matcher
  (`Dependabot::Config::UpdateConfig.wildcard_match?`, in
  `common/lib/dependabot/config/update_config.rb`; `*` → `.*`, crosses `/`) matching
  every `…/.github/workflows/<n>.yml` dependency name with one entry;
  `e2e/dependabot-config-utils.js`'s `wildcardMatches()` re-implements that
  matcher exactly, because it's the one piece of the fix nothing else in CI
  can prove empirically. The same two lints from #242 now cover both
  ignores: `e2e/dependabot-theme-gem-ignored.test.js` and
  `e2e/scaffold-seeds-dependabot-ignore.test.js`, each asserting non-vacuity
  (the tree actually pins cms-platform refs), full wildcard coverage, that
  every covering entry is UNSCOPED, and that no entry accidentally matches a
  third-party action name (`actions/checkout`, `actions/setup-node`,
  `ruby/setup-ruby`, `aws-actions/configure-aws-credentials`) — the last
  check exists specifically to catch a lazy `dependency-name: "*"` that would
  silently disable the whole ecosystem.

  **Closing the ecosystem also closed a silent-failure blind spot in the
  bumper itself.** A Dependabot actions PR was, incidentally, the only
  INDEPENDENT signal that a release existed if `platform-bump.yml` ever
  silently stopped — `scheduled-run-health.yml` alerts on a FAILING scheduled
  run, not one that succeeds-and-no-ops. The release lookup had exactly that
  hole:

  ```bash
  LATEST=$(gh release view --repo "$PLATFORM" --json tagName -q .tagName 2>/dev/null || echo "")
  [ -n "$LATEST" ] || { echo "no release on $PLATFORM yet"; exit 0; }
  ```

  which folded an expired/insufficiently-granted `CMS_PLATFORM_PAT`, a
  revoked cross-repo grant, and a GitHub API outage into the same green
  `exit 0` as the one genuinely benign case. The lookup now uses
  `gh api repos/<repo>/releases/latest`: a 404 means "no published release"
  and nothing else — cms-platform is a PUBLIC repo, so a 404 can never mean
  "you lack access" — and is the only case treated as the benign `exit 0`;
  every other failure is `::error::` + `exit 1`, surfaced by
  `scheduled-run-health.yml` like any other scheduled failure. Only the HTTP
  status code is echoed on failure, never the response body. Locked by a new
  test in `e2e/platform-bump-atomic.test.js`.

  **A bump PR cut in the same minute as another `main` merge can carry a
  stale tree (#246).** `platform-bump` branches off `main` at the moment it
  runs; dispatching it seconds after a release while another PR is mid-merge
  cuts the bump branch from the PRE-merge tree. Observed live at v0.1.81:
  both consumers' `platform/bump-v0.1.81` branches were cut ~17s after the
  release and moments before the #242 `dependabot.yml` change merged, so they
  would have run v0.1.81's new `dependabot-theme-gem-ignored.test.js` against
  a config that did not yet carry the ignore that lint asserts. Not a
  `platform-bump` bug — a branch cut at time T legitimately contains `main`
  at time T — but a sequencing hazard, recorded where the sequencing decision
  is made: let every other `main` merge settle before dispatching
  `platform-bump`, or, if a bump PR is already open and stale, regenerate it
  (deterministic: reapply the same `CUR`→`LATEST` / `OLD_SHA`→`NEW_SHA`
  replace on top of current `main`, confirm with
  `scripts/verify-consumer-pins.sh`, then force-push the bump branch) rather
  than fighting an `update-branch` conflict. See `docs/PIN-CONSISTENCY.md`'s
  platform-bump section and the `platform-release-and-bump` skill step 2b.

  Closes #244. Refs #242, #246.

- **v0.1.83** (2026-08-14) — **skills stop being a file transport and become a
  published bundle; the sync workflow, its drift guard, and their tests are
  deleted.** `skills/` remains the canonical home of every platform skill and
  authoring is unchanged — what goes away is the machinery that copied that
  directory into a consumer and then policed the copy.

  **Deleted:** `.github/workflows/skills-sync.yml`,
  `.github/workflows/platform-drift-guard.yml`, both of their `examples/site`
  thin callers, and `e2e/skills-sync.test.js`. The issue #83
  destination-presence gate and the v0.1.63 `.repo-local` carve-out go with
  them — both were properties of the transport, and there is no transport left
  to opt out of.

  **Replaced by a federated bundle.** The repo now carries a bundle manifest
  (`.claude-plugin/plugin.json`, plus a root `plugin.json`) so the
  `agentskills` marketplace can resolve `cms-platform` **straight from this
  repo** rather than mirroring a copy of it. A durable machine installs it once
  (`/plugin install cms-platform@agentskills`) and invokes the skills namespaced
  as `/cms-platform:<skill>`. On an ephemeral surface — a cloud session, a CI
  runner — that install does not persist, so the channel is the registry's
  `skills-bootstrap` SessionStart hook, which installs against a pinned,
  per-skill-hashed `skills.lock` because fetching instruction text at session
  start is a supply-chain surface. That lock is a **per-consuming-repo**
  artifact, not a registry-wide one: a repo gets this bundle only once its own
  `skills.lock` declares `cms-platform` as a source, pinned to a commit with
  per-skill digests. The registry's own `skills.lock` deliberately stays
  `adam`-only and will not carry these skills. As of this release the
  marketplace entry is the part that exists — **no consuming repo has declared
  the source yet**, so the hook path is available rather than in use. Nothing is
  rsynced into a consumer and no consumer vendors a copy, so there is no second
  copy to drift.

  **The `skills-sync` transport never reached every consumer anyway.** The
  literal "copies into every consumer's `.claude/skills/`" in the root README
  and "synced to every consumer via skills-sync" in the `cms-platform-secrets`
  skill — and the same universal framing in `docs/SYNC.md`'s and
  `docs/ARCHITECTURE.md`'s per-layer tables — were already false when written:
  jodidaniel.com is a consumer, ships the `skills-sync.yml` caller to this day,
  and has never had a `.claude/skills` directory at all. Those sentences are
  corrected in this release rather than carried forward.

  **What `platform-drift-guard` actually did.** Contemporary prose said it
  *enforced* byte-parity between a consumer's `.claude/skills/` and the
  platform. It did not, on three counts: it was **never a required check** (the
  `consumer-main` ruleset requires `editorial / validate-content`, `scan /
  scan`, `parity / parity`, `preview-media / preview-media`, `e2e / e2e`, and
  `visual-regression / approve-regression` — the guard is not among them), so a
  red run never blocked a merge; it walked `find "$p" -type f` over files
  **present in the site**, so a platform-owned skill *deleted* from a consumer
  was invisible to it; and its per-path loop opened with `[ -d "$p" ] || [ -f
  "$p" ] || continue`, so an absent `.claude/skills` produced "No platform
  drift." and a green exit. No drift was ever observed — but the strongest
  thing the tree supports is a point-in-time observation, not a lifetime
  claim: the one consumer that ever had a mirror (adamdaniel.ai) was
  byte-identical at the time of removal. That is **observed zero, not enforced
  zero**, and the distinction is the reason removing the guard costs nothing.

  **Why the #83 gate is a deletion and not a repair — it could never achieve
  its stated goal.** Its comment says it exists so a consumer "can drop its
  mirror durably," but the gate keys on `.claude/skills` **existing** (`[ ! -e
  "$DEST" ] && [ ! -L "$DEST" ]` → skip), while the `.repo-local` carve-out
  requires a site-owned skill to live at `.claude/skills/<name>/.repo-local` —
  inside that very path. So the state "this site owns skills of its own but
  wants none of the platform's" is **unrepresentable by construction**: owning
  a site-local skill makes `$DEST` exist, which disarms the gate, which
  re-installs the whole platform set on the next run. The two features were
  mutually exclusive on the same directory. That is a design contradiction, not
  an oversight or a bug with a patch, which is why nothing here tries to fix
  the gate. (It was also, per the v0.1.45 correction above, entirely untested —
  the five-case coverage matrix that entry advertised was fabricated.)

  **Skill-content fixes carried in the same release.** `skills/workflow-path-audit`
  is **deleted** — the `adam` bundle ships the same skill, and a consumer with
  both installed would see two `workflow-path-audit` entries competing to
  trigger. `skills/cms-platform-secrets/SKILL.md` carried its whole
  `description:` on one unquoted line — 1079 characters, past the 1024-char
  limit, and **not valid YAML at all**: the embedded `"Input required and not
  supplied: github-token"` puts a colon-space inside a plain scalar, so
  `yaml.safe_load` on that frontmatter raises `mapping values are not allowed
  here`. It is now a `>-` block scalar at 1006 characters, which parses, and
  which no longer closes on the false "synced to every consumer via
  skills-sync". Finally, several skills quoted their payload paths as if the
  scripts sat beside the skill (`ruby scripts/render-decap-config.rb`, `node
  scripts/audit-editorial-labels.js`) — true under the old mirror, where the
  skill and the scripts shared one repo, but false for a bundle-installed
  skill, which lands in `~/.claude/skills` with no platform checkout anywhere
  near it. Those are now repo-relative (`cms-platform/scripts/…`) with a note
  naming what they are relative to.

  **Consumers must delete both callers in the SAME commit as the
  `platform_ref` bump.** `check-platform-pin-consistency.js` compares a
  consumer's `.github/workflows/*.yml` basenames against the canonical set read
  from `examples/site/.github/workflows/` **at the pinned ref**, and reports
  both directions. Split the change across two commits and exactly one side
  goes red: delete the callers first and the still-pinned old ref reports
  `workflow-set: MISSING (platform-dictated)`; bump `platform_ref` first and
  the new canonical set — which no longer contains either file — reports
  `workflow-set: EXTRA (not platform-dictated)`. At the time, the automated
  `platform-bump` PR **could not do this for you**: it seeded a wholly-missing
  dictated caller but never deleted a de-dictated one, so the v0.1.83 bump PR
  arrived carrying both stale callers and failed parity until the two deletions
  were hand-added to it. **That is fixed (#315)** — `platform-bump` now retires a
  caller that left the canonical set in the same commit as the pin, deciding
  "was it ever dictated?" from the canonical set at the OLD ref so a
  site-authored workflow is never touched. The constraint above still holds and
  is the reason the deletion rides the bump commit rather than a follow-up PR.

- **v0.1.84** (2026-08-17) — **three defects a green CI run could not tell
  apart from health: a command injection reachable from a `cms/*` branch ref
  (#259), a gitleaks allowlist that silently left whole files unscanned
  (#260), and an audit that closed its own alert about a dead cron (#258).**
  These are the **first consumer-facing changes since v0.1.83** — both sites
  still pin that tag, so none of it reaches them until this release exists.

  **Command injection from a `cms/*` ref into the preview deploy (#259).**
  `scripts/cms-preview-slug.sh` derived the preview slug from the PR head ref
  with **no charset filter**, and `deploy-preview.yml` embedded that output
  inside single quotes at four `run:` sites. The runner expands `${{ }}` into
  the command TEXT before bash parses it, so single quotes stop `$( )` but not
  a `'`: head ref `cms/a/'$(id)'` produced slug `a-'$(id)'`, which rendered as
  `SLUG='a-'$(id)''` and executed `id` — in the deploy AND the teardown job,
  both of which by then hold the live OIDC deploy role. Reachability was nil
  *today* — the trigger is `pull_request`, not `pull_request_target`, so it
  needs base-repo write, and every current writer is an admin who could already
  run code by editing the workflow — and stops being nil the moment a
  write-but-not-admin collaborator exists, which is the CMS's design intent,
  since Decap editors push exactly these `cms/*` refs. **Both halves are fixed
  so neither stands alone:** the script folds anything outside `[a-z0-9-]` to a
  hyphen, collapses runs and trims the ends — the charset its own header and
  the CloudFront router (`/^[a-z0-9-]+$/`) already declared but never enforced
  — applied BEFORE the 51-char bound so the overflow hash stays deterministic;
  and all six consumers of the slug now bind it through an `env: CMS_SLUG`
  passthrough, matching how this workflow already handles `HEAD_REF`, so the
  runner never rewrites the command text. A ref that folds away entirely yields
  the empty string, which callers already gate on, so it skips the alias rather
  than publishing a bare `cms-/` prefix. Slug output changes **only** for a ref
  carrying an out-of-charset byte, and for those it repairs a **latent silent
  404**: DNS lowercases the Host, so the router rewrote a mixed-case ref to a
  lowercased S3 prefix while the sync had written a case-preserved one, and S3
  keys are case-sensitive — those aliases never resolved at all. New lints in
  `e2e/deploy-preview-cms-slug.test.js` assert that no `run:` body interpolates
  the slug expression and that all six consumers bind it via `env:`, parsed off
  the real YAML so an aliased value cannot hide.

  **A `paths` entry in a gitleaks allowlist is a blind spot, not a filter
  (#260).** gitleaks skips a `paths`-matched file **entirely, before any rule
  runs** — and nothing in CI could tell that apart from a clean scan, which is
  what made it survivable. Two behaviours kept it invisible: unknown TOML keys
  are silently ignored, so an attempt to narrow such an entry (`condition =
  "AND"`) loads cleanly and changes nothing, and `regexTarget = "secret"`
  narrows nothing either because it names the allowlist's *default* target.
  `secrets-scan.yml` gains an **"Allowlist canary"** step: it plants a freshly
  generated, detectable `ghp_`-shaped credential at every path the caller's
  allowlist covers, scans that tree with the caller's own config, and requires
  every plant back as a finding — a plant the config cannot see is a file a
  real secret could hide in. The comparison is **differential** against a bare
  `useDefault` config so gitleaks' own upstream exclusions are not misread as
  the caller's blind spot, and both scans pass `--config` explicitly, because
  gitleaks auto-loads `.gitleaks.toml` from the scan TARGET and a "no config"
  control would silently load the config under test. It fails **soft** for a
  caller with no allowlist or an unparseable one, and a `paths` entry matching
  no tracked file (both consumers today) stays green until a matching file
  appears. This repo's own three `paths` entries are **deleted**, because the
  canary fails on them: measured at gitleaks 8.30.1 they removed 29,326 bytes —
  four files — from every scan of a public repo while suppressing nothing (with
  the default ruleset and no `paths` at all those files produce zero findings;
  the `regexes` block already covers every fixture shape in them). The
  scaffolder copies this config verbatim, so new sites stop inheriting the
  latent entries too. **Correction carried in the same release:** the original
  commit and three comments called `regexTarget = "secret"` *invalid*; measured
  on the pinned 8.30.1 it is **accepted** (gitleaks validates the key — `zzzz`
  is fatal — but special-cases `secret` while its own error text lists only
  `match`/`line`). Only the word "invalid" was wrong; every consequence built on
  it is unchanged and still measured.

  **The scheduled-run audit scored a dead cron as healthy and closed its own
  alert (#258).** `scripts/audit-scheduled-runs.js` sourced its finding set
  entirely from runs that EXIST, so a workflow **GitHub auto-disabled for
  inactivity** was invisible to it: such a workflow emits no runs,
  `filterAlertRuns([])` is `[]`, and that is byte-identical to a repo with no
  schedules at all. The `failures.length === 0` branch then printed "All
  scheduled workflows healthy" and — if a tracking issue was open — posted a
  "clean window" comment and **closed it**. A repo whose crons went dark
  mid-incident had its own alert actively reaped. The fix widens the input set
  rather than the lifecycle: `GET /actions/workflows` exposes `state`, and dead
  cron-bearing workflows now flow through the same open/comment/close tracking
  issue as failing runs, with their own hidden dedupe block so a corpse is
  reported once rather than daily. Three properties keep the bug from
  re-growing: **public repos only** (the 60-day auto-disable rule applies
  there; a private repo's disabled cron is off by intent, and both visibility
  predicates demand a strict boolean so an ambiguous answer is neither); an
  **UNKNOWN probe answer is never "no findings"** — it suppresses the auto-close
  and reds the run, which is the existing "red means the alerting layer needs a
  human" contract; and scoping asks the API "did this ever fire on a cron?"
  rather than parsing the workflow file, since the reusable sparse-checks-out
  only this script and the runtime has no YAML parser. The nine tests that
  landed with the fix all exercised pure helpers — **a mutant reverting the two
  lifecycle conditions shipped green**, reintroducing the bug in #258's own
  title — so `e2e/scheduled-run-health.test.js` now drives the real CLI end to
  end through a `gh` stub on PATH and asserts the one argv that must never
  appear on either path (`-X PATCH -f state=closed`).

  Closes #258, #259, #260.

- **v0.1.85** (2026-08-17) — **five-item follow-up sweep from #261, all adversarially verified.**
  - **Gitleaks canary compared per FILE, so a rule-scoped allowlist hid (#264).** A config blinding
    `github-pat` at the control path still saw the file reported by `generic-api-key`, so the canary
    printed OK and exited 0 over a live blind spot. Now compares `(file, RuleID)` PAIRS. An
    unreachable `elif None in scopes` origin arm was deleted (proven unreachable by fixture, not
    merely untested), and the previously-unasserted `"an entry in .gitleaks.toml"` fallback gained a
    test — poisoning that string had left all 23 cases green. Suite 23 → 24. Two comments claiming
    "four shapes" now say "several … among them": per-rule `stopwords`, per-rule `regexes` +
    `regexTarget = "match"`, and `[extend] disabledRules` were each measured to reach the same
    fallback.
  - **Workflow injection lint matched expression TEXT (#265).** Five adversarial rounds, each
    closing an evasion the previous round's author believed closed — only the cms slug was linted
    and `with.script` was unscanned; then a `${{ }}` split across lines; then index syntax
    `github['event'][…]` plus case-insensitivity; then `}}` inside a quoted literal ending the span
    early; and finally the lint's OWN recommended `env:` remediation read back as an expression
    (`env: BASE: ${{ github.event…base.ref }}` + `run: "${{ env.BASE }}"` passed both gates at exit
    0 with the injection intact, while the header asserted that an `env:` binding "removes the `${{
    }}` from the body entirely" — false whenever the body reads it back). actionlint is no backstop:
    a field on its own untrusted list goes from exit 1 to silent across one `env:` hop. The boundary
    is now general by construction (the reference lexer's token-start charset admits exactly one
    construct that opens a data region; property-tested over 43,054 generated bodies across two
    seeds, 0 under-flags). The root set remains an approximation and now says so — see "WHERE THE
    GUARANTEE ENDS" in `docs/CI-INVARIANTS.md`.
  - **`#258`'s dead-cron detector could be defeated by run-record retention (#263).** The scoping
    probe read RUNS, and an empty runs list is byte-identical to "never had a schedule", so a
    finding silently drops out once records age. `state == disabled_inactivity` is self-evidencing
    and now short-circuits the probe. Two filing premises were refuted and are not repeated: run
    records do NOT age out at 90 days (531 schedule-event records older than that on adamdaniel.ai),
    and "widen the `created:` window" was vacuous (the probe carries no such bound). A collateral
    casualty was fixed too — `scheduled-run-health.test.js:455` had begun passing with zero probe
    calls, silently no longer testing what it names.
  - **Both consumers carried latent `.gitleaks.toml` `paths` entries** (adamdaniel.ai#3161,
    jodidaniel.com#136): whole-file allowlist entries that would blind every rule if those paths
    were ever recreated. Removed; the load-bearing `regexes` blocks kept.
  - **Scaffolded sites were born failing the authoritative pin gate (#266).** The cause was NOT the
    template's stale pins — `create-site.js` rewrites refs on copy, so a new site always got one
    version — but the static `GEMFILE` constant carrying no `tag:`. Fixed at the source; the
    template pinned; `examples/site` added to actionlint, which had never linted those 32 workflows
    at all. The anti-rot guard now RUNS the consumer gate's own rule rather than a lookalike:
    `scripts/stale-platform-refs.js` is `verify-consumer-pins.sh`'s awk extracted verbatim and
    `require`d by both, with a 12-shape agreement table asserting the guard's verdict and the shell
    gate's exit code together. **This makes the 54 template refs and `PLATFORM_VERSION` part of the
    atomic release-PR edit set**, enforced by a required lane; `release.yml`'s error string and
    AGENTS.md's release paragraph — the only two enumerations of that set — now name them.

  Closes #263, #264, #265, #266.

- **v0.1.86** (2026-08-19) — **the scheduled-run health audit widens to
  cover silent default-branch PUSH failures too (#279).** `audit-scheduled-runs.js`
  watched only `event=schedule`; a `push`-to-default-branch failure is exactly
  as silent (no PR to go red on, no notification). Live incident, 2026-08: a
  `.gitleaks.toml` change on adamdaniel.ai passed its PR check (the PR lane
  scans `base..head`) but broke `secrets-scan.yml`'s `push`-to-`main` run (the
  push lane scans full history) for **8 CONSECUTIVE pushes** — each one a
  blocked Decap editorial publish — with no tracking issue ever filed. The
  fix generalizes rather than duplicates: `isAlertRun`/`filterAlertRuns` take
  an `event` parameter (default `"schedule"`, so every existing call site
  stays byte-identical); the runs paginator factors into `listRunsForEvent`,
  with `listPushRuns` calling it as `event=push&branch=<default_branch>`; the
  default branch is read off the SAME `getRepoMeta` call the dead-workflow
  probe already makes (zero new API calls, never hardcoded `main`); and
  `partitionStarvedRuns`/runner-starvation suppression apply unchanged, since
  neither references `run.event`. The two lanes render as **separate**
  sections — `secrets-scan.yml` fires on both events, and a merged list would
  bury exactly the signal the incident needed ("scheduled green, push on
  fire") — but dedupe through the SAME hidden run-ids channel (a push run has
  a real run id, unlike a dead workflow, so no second hidden block is
  needed) and share ONE close-gate: the tracking issue does not close until
  scheduled runs, push runs, AND dead workflows are all clean. A repo-metadata
  probe failure now marks the push lane (not only the dead-workflow lane)
  UNKNOWN rather than clean, per the same #258 principle — an answer the audit
  could not verify must never read as health. The reusable's new `push_scan`
  input defaults to **true**, deliberately: an opt-in-off flag would leave
  exactly the busy, bot-automated repos that need this uncovered until someone
  remembered to flip it. `e2e/scheduled-run-health.test.js` gained pure-helper
  coverage for the `event` parameter and the push endpoint shape, plus — in
  the same style as the #258 regression guards — `main()`-lifecycle tests
  driven through the `gh` stub: a live push-lane failure must not close the
  issue, both lanes clean closes it, a repo-metadata probe failure skips the
  push lane without attempting it, and a push run once reported is never
  re-reported. The close-gate change was verified with a negative control:
  reverting it to the old two-term form reproduces the bug (the stub log
  shows an attempted `-X PATCH -f state=closed` with a live push failure
  still outstanding) before the fix, and shows none after.

  Closes #279.

- **v0.1.87** (2026-08-20) — **a required status context may no longer sit
  inside a `concurrency` group, on the platform or on a consumer (#285).** A
  cancelled required check answers `405 Required status check "<ctx>" is
  cancelled` and nothing overrides it — not native auto-merge, not an explicit
  merge call, not a nudge bot. AGENTS.md states the rule categorically and then
  offers an operative carve-out ("jobs triggered only by `push`/`synchronize`
  are safe to cancel"); v0.1.87 implements the CATEGORICAL form, because the
  carve-out is false in both of its halves.

  ITS PREMISE IS FALSE. `opened` and `synchronize` DO share a head sha.
  Measured on adamdaniel.ai PR #3006, 2026-08-09: opened `01:57:10Z`,
  `head_ref_force_pushed` `01:57:38Z`, and visual-regression runs
  `31289327061` (cancelled) and `31289327099` (skipped) BOTH created
  `01:57:41Z` carrying `head_sha 68d7c777` — webhook latency dispatches the
  `opened` run after the force-push has already moved the head. jodidaniel.com
  has the twin at `01:58:49Z` on `bf49581a`. On that occasion the required
  context concluded `success` and the cancelled check-run was the non-required
  `visual-regression / generate`: a near-miss, not an outage, which is exactly
  the non-determinism the rule exists to remove. Neither type can be dropped —
  without them the required check never reports at all.

  IT COULD NOT TRAVEL. `concurrency` lives in the platform reusable, which a
  `platform_ref` bump carries to both consumers. `pull_request.types` lives in
  the consumer CALLER, which nothing propagates: `platform-bump.yml` seeds only
  a wholly-MISSING caller (its own comment says so) and
  `check-platform-pin-consistency.js`'s `structuralShape()` deliberately
  excludes `on:`. A template-only trigger change reaches neither live site,
  ever, while a lint reading `examples/site/` reports green forever.

  THREE OFFENDERS, not the two first identified: `secrets-scan.yml`
  (`scan / scan`), `visual-regression.yml`
  (`visual-regression / approve-regression`), and `self-ci.yml` — THIS repo's
  own merge gate, whose four jobs are platform-main's four required contexts
  and which carried `cancel-in-progress: true`. `repo-settings-pat-verify.yml`
  keeps its group: its dynamic job name skeletonises to
  `/^verify [\s\S]* PAT$/` and cannot be any required context. `reopened` is
  restored everywhere the previous attempt narrowed it — its only
  justification was the group now gone.

  THE GUARD, and why it is SMALLER than the attempt it replaces. Deleting the
  exemption deleted its machinery and three defects with it: `SHA_REPEATING_EVENTS`
  was ALLOW-by-default (`issue_comment`, `workflow_run`, `merge_group`,
  `check_suite`, `check_run:rerequested`, `status`, `label`,
  `deployment_status` and tag `push` all returned zero offenders);
  `SHA_DISTINCT_PR_TYPES` blessed the wedge shape above; and the run-sentinel
  was substring-matched into the resolved key, so a literal `deploy-<run-id>-lane`
  — static text, always colliding — earned the exemption. Detection now keys on
  PRESENCE of a `concurrency` key: there is no value left to forge.

  IT IS SPLIT IN TWO ON PURPOSE. `required-context-concurrency.test.js`
  (renamed `required-context-cancellable.test.js` in #289, when the guard was
  renamed after the OUTCOME it forbids rather than one cause of it) is
  registered in `PLATFORM_META_SPECS` and gates the required `node-unit-lints`
  lane against the WORKING TREE — a pre-release gate. Registration is precisely
  what `testIgnore`s a spec on consumer lanes, i.e. on the repos where #285
  actually wedges PRs, so `consumer-required-context-concurrency.test.js`
  (likewise `consumer-required-context-cancellable.test.js` since #289) is
  deliberately UNregistered and reads the site's own callers, its pinned
  `.cms-platform/` reusables and that checkout's `repo-settings.yml`. Shared
  matching lives in a plain helper module so neither spec inherits the other's
  platform-internal signal. Run against adamdaniel.ai's live callers paired with
  the pre-fix reusables, the consumer spec exits 1 naming both real offenders.

  TWO BYPASSES adversarial review found in the rewrite, both unit-locked. An
  unresolvable `uses:` passed GREEN via three composing defects — a
  case-sensitive owner regex (lowercasing the owner, which GitHub resolves
  identically, flipped a real offender from `1 failed` to `15 passed`),
  caller-side declarations discarded before they were reported, and a
  per-context resolution counter masked by a sibling publisher (`e2e / e2e` has
  two, so one going unreadable was invisible). And a `concurrency:` arriving
  through a YAML MERGE KEY was invisible: `yaml` v2 leaves `<<` as a literal
  key, so a merged job's own keys are `['<<','uses']`. Fixed at the shared
  `workflow-yaml-utils.js` seam rather than per-spec, because that blind spot
  sat under EVERY workflow lint here; a measured no-op today (no merge key
  exists in this repo or either consumer).

  ALSO IN THIS RELEASE, three silent-detection fixes. `audit-scheduled-runs.js`'s
  `renderFindings()` hardcoded the scheduled-lane noun while serving both lanes,
  so the #279 push lane rendered "N failing SCHEDULED run(s)" under a heading
  saying PUSH — found by running that lane against real data for the first time
  (run `32320712148`). The `cms-automerge-nudge` template passed five of
  `consumer-main`'s six required contexts, short `e2e / e2e`, so a freshly
  scaffolded site inherited the jodidaniel.com#156 defect. And
  `platform-meta-spec-registry.test.js` extracted `PLATFORM_META_SPECS` by
  REGEX over the array body, so a quoted spec name inside a comment counted as a
  registration — now acorn, matching the sibling that always did it correctly.
  Under the old form the new test fails AND the "every platform-internal spec is
  registered" test spuriously PASSES, so it could mask a real gap, not merely
  false-fail.

  SCOPE LIMIT, recorded in both specs: `repo-settings.yml`'s third ruleset
  `cms-feature-branches` (bare `validate-content`, active on both consumers) is
  not scanned. Adding it naively would MISFIRE — no caller job is named
  `validate-content`, since callers publish the two-part
  `editorial / validate-content` — and there is no live exposure: the underlying
  job is covered via `consumer-main` and declares no group.

- **v0.1.88** — **the invariant becomes the OUTCOME: no required
  status context may end `cancelled` (#289).** v0.1.87 removed every `concurrency`
  group from every required-context publisher and closed the route THOSE had. Four
  days later the next route surfaced, and it had already fired: a job also ends
  `cancelled` when it hits `timeout-minutes`, and two required-context reusables
  carried one. Measured on live PRs — adamdaniel.ai#3217
  `preview-media / preview-media` cancelled at 30m20s and `parity / parity` at
  30m26s, adamdaniel.ai#3202 `parity / parity` at 30m16s — all three on the
  30-minute wall with no `concurrency` group anywhere near them, and both PRs still
  unmerged. Scoped honestly: neither PR is "all-green but unmergeable" (both also
  carry a real `e2e / e2e` failure), so what is demonstrated is the MECHANISM, not
  yet a wedge with everything else green.

  A GitHub quirk sharpens it: a job killed by `timeout-minutes` reports `cancelled`,
  NOT `timed_out`. `timed_out` is already in the health audit's `BAD_CONCLUSIONS` —
  had the API used it here, the audit would have caught this.

  WHY ALL THREE DETECTION LAYERS WERE BLIND, and each defensibly. The v0.1.87 lint
  keys on the PRESENCE of a `concurrency` key; there is none here, so it correctly
  reported clean — it enforced what it said, and what it said was one cause.
  `audit-scheduled-runs.js` excludes `cancelled` NECESSARILY, because the
  runner-starvation carve-out is itself a cancelled shape. And the push lane is
  scoped to the default branch on the recorded rationale that "a push to a feature
  branch already has a human watching it via the PR" — the exact assumption that
  fails when the check never goes red.

  THE FIX. `parity` and `preview-media` are split the way `e2e` and
  `visual-regression` ALREADY do it: a WORK job keeps the 30-minute wall under a name
  no ruleset requires (`parity / parity-probe`, `preview-media / media-probe`), plus
  a GATE job that keeps the required name, carries `needs:` + `if: always()` and NO
  `timeout-minutes`, and exits non-zero unless the probe succeeded. A wall-killed
  probe now concludes `cancelled` on a context nobody requires and the required
  context goes RED. The wall is neither raised nor deleted — a bigger number keeps
  the failure mode, and no number makes a runaway job bounded — and both properties
  are locked positively so a later edit cannot quietly drop the probe's timeout. The
  fix lives entirely in the platform reusables, which is what lets it travel: a
  `platform_ref` bump carries it to both consumers, and `structuralShape()` compares
  the caller's `permissions` + `jobs.*`, so there is no consumer-side parity churn.

  THE GUARDS ARE RENAMED `required-context-concurrency*` ->
  `required-context-cancellable*`. Naming a guard after one CAUSE is precisely what
  let the second cause ship underneath it four days after #285 closed the first. The
  shared matcher now reports four structural causes rather than one: a `concurrency`
  declaration at any of the four sites; a `timeout-minutes` on a publisher without
  the translating shape; `strategy.fail-fast` not explicitly false on a matrix
  publisher; and a publisher with `needs:` whose `if:` never says `always()` — that
  last being the TWIN defect a careless version of this very fix would introduce,
  where the gate SKIPS instead of reddening. The third has no live instance and the
  header says so rather than implying coverage. Both registry facts survive the
  rename and are asserted: the platform spec registered in `PLATFORM_META_SPECS`,
  the CONSUMER sibling deliberately not.

  DELIBERATELY NOT DONE, with the reasoning recorded at `BAD_CONCLUSIONS`: no
  `cancelled` detector was added to the health audit. Admitting it at run level would
  void the runner-starvation carve-out, and it is the wrong lane regardless — a
  wedged required context is an `event=pull_request` run that neither the schedule
  nor the push query returns. A precise detector is a THIRD lane over open PRs' check
  rollups, separating a cancelled run superseded by a later push (routine) from one
  still on the PR's CURRENT head sha with no successful sibling for that context (the
  wedge). That has its own evidence and its own false-positive tuning; the split
  above prevents the cause, a detector would report the symptom.

  Also: `verify-consumer-pins.sh` advertised 96 checks while running 90 — the number
  is REMOVED rather than corrected, since a count in prose drifts again — and its
  `--help` range was truncating mid-sentence.

- **v0.1.89** — **a public-site link crawler, and prereleases that a consumer's
  default branch will refuse (#308, #309).** Both halves come out of
  jodidaniel.com PR #176, where every one of the home page's 16 media links 404'd
  on the preview deploy while every CI lane stayed green.

  NOTHING CRAWLED THE PUBLIC PAGES. `e2e/cms-link-crawler.spec.js` walks `/admin`
  only, over the five base collections — so a site could ship a section whose
  every link 404s and CI never noticed. `e2e/site-link-crawler.spec.js` closes
  it: it walks every built HTML page under `_site` (admin excluded, it has its
  own crawler), harvests each `<a href>` pointing back at the site, and asserts
  the target exists in the build. Pure-fs — no browser, no server — and
  `SITE_ROOT`-aware, so it runs on consumers. It reports EVERY broken link rather
  than the first, because one root cause takes out a whole section at once.
  Verified against the real regression: with jodidaniel's media collection back
  at `output: false` it reports 18 broken links; with the fix, 2.

  THOSE REMAINING 2 WERE A PLATFORM BUG the new crawler found on its first run.
  `theme/_includes/header.html` linked `/blog/` unconditionally, so a consumer
  with no blog served a dead "Blog" link on every default-layout page — live at
  the time on jodidaniel.com's 404 page and its `/preview/` shell. The nav entry
  is now conditional on the `/blog/` page actually existing, which is the precise
  signal: an empty-but-real blog index keeps its nav, a site that never had one
  stops advertising it.

  RELEASES CAN NOW BE CUT AS PRERELEASES, so a platform fix is validated on ONE
  consumer PR before it fans out to prod. `release.yml` gains a `prerelease`
  input: it requires a `vX.Y.Z-<suffix>` version, passes `--prerelease`, skips the
  plugin-manifest version guard (which locks the manifests to a RELEASE tag — a
  prerelease precedes that bump by design), and skips the consumer fan-out
  dispatch. GitHub keeps a prerelease off `repos/<repo>/releases/latest`, the only
  thing `platform-bump` resolves, so no consumer can drift onto one; the fan-out
  is skipped anyway rather than leaning on that downstream detail.

  AND THE DEFAULT BRANCH NOW REFUSES ONE. Nothing stopped an RC pin riding into
  the consumer's default branch afterwards — the branch `deploy-production` builds
  from — and a merge was one click. `scripts/assert-release-pin.js` reads the
  consumer's `platform.lock` and exits 1 when `platform_ref` is a prerelease, 0
  when it is not, and 2 when it could not evaluate its input at all: three-valued,
  so a guard that cannot read `platform.lock` never looks like a pass. A sha or
  branch `platform_ref` is deliberately out of scope — also not releases, but not
  what this guards, and failing them would change the failure mode for setups
  nobody audited.

  IT RUNS FROM ITS OWN REUSABLE + `examples/site` CALLER rather than as a job on
  `platform-pin-consistency.yml`, for two reasons that both end in a broken repo.
  (1) That caller carries a site-tuned `paths-ignore` on adamdaniel.ai, and a
  REQUIRED context whose workflow is skipped emits no check run — branch
  protection then hangs forever on "Waiting for status to be reported". (2) The
  standard remedy for (1), a mirroring stub as `e2e-stub.yml` does for
  `e2e / e2e`, is WRONG here: a stub emits a synthetic success, so a content-only
  PR on a branch already pinned to an RC would collect that pass and stay
  mergeable. The pin does not have to change in the PR for the pin to be wrong. So
  this lane carries no path filter and always reports — it can afford to, it reads
  one key out of one file — and `branches: [main]` on the caller is what scopes
  it, leaving an RC pinnable everywhere else, which is the entire point of cutting
  one.

  `repo-settings.yml` adds `prerelease-guard / prerelease-guard` to the
  `consumer-main` ruleset's required checks. Required, not merely red: red does not
  stop a merge, and stopping the merge is the whole ask. That obliged two edits the
  repo's own locks caught and which are correct in their own right —
  `examples/site`'s `cms-automerge-nudge` caller gains the context in
  `required_contexts` (per #284: the nudge's gate and branch protection have to
  agree, or the nudge could recover a PR the guard has not passed), and both
  consumer ruleset fixtures gain it, since manifest + fixtures encode the DESIRED
  converged state.

  SEQUENCING, AND THE WINDOW IT OPENS. `repo-settings-apply.yml` fires on a push to
  `main` touching `repo-settings.yml`, so the required context auto-applies to both
  live consumers — while NO consumer yet carries the caller that publishes it. A
  consumer whose ruleset has converged before its `platform_ref` reaches v0.1.89
  has every open PR into `main` wedged on "Expected — Waiting for status to be
  reported", with `bypass_actors: []` and so no override. The escape is
  self-unblocking and needs no revert: `platform-bump`'s own PR seeds the newly
  dictated caller pinned at v0.1.89 and publishes the context ON ITSELF (a
  `pull_request` workflow runs from the PR head), and passes, because
  `platform.lock` then reads a real release. That is why the release must precede
  the bump — a caller pinned at v0.1.88 references a reusable that does not exist
  at that tag, so the job errors and the context reports FAILURE instead.

  Also fixes `scripts/stale-platform-refs.js`, which tokenized versions with
  `/v\d+\.\d+\.\d+/` and so read `v0.1.89-rc.1` as `v0.1.89`. Compared against the
  canonical `v0.1.89-rc.1` that made EVERY pin look stale — 55 of them, measured on
  jodidaniel.com — so `verify-consumer-pins.sh`, the gate that defines a consumer
  bump as done, could never pass on an RC-pinned tree. The same prefix-normalization
  bug bit the parity checker in #308 (a consumer pinned at `v0.1.89-rc.1` compared as
  `@vREF-rc.1` against the template's `@vREF` and was reported as call-interface
  DRIFT); each was a separate copy, and the #308 fix missed this one. With both
  corrected an RC is usable for the one job it exists to do.

  `e2e/prerelease-guard.test.js` locks the guard, including the two invariants that
  fail as "this PR hangs forever" / "this PR merged an RC" rather than as a red lint:
  the caller may never gain a path filter, and the two job ids must compose exactly
  the context string `repo-settings.yml` requires (a rename orphans the ruleset entry
  and hangs every consumer PR).

- **v0.1.90** — **a tag pill has never linked to a page that exists (#308's
  crawler, first catch).** `theme/_layouts/post.html` built the href as
  `{{ '/tags/' | append: tag | slugify | relative_url }}`. Liquid applies a
  filter chain left-to-right over the whole accumulated value, so `slugify` ran
  on `/tags/quotes`, not on `quotes`; `Jekyll::Utils.slugify` collapses that
  non-alphanumeric run — both slashes included — to a single dash, and
  `relative_url` guarantees a leading slash back. Result: `/tags-quotes`. The
  tags collection's permalink is `/tags/:slug/`, so the page that href names has
  never existed, on any post, on any consumer with a blog.

  MEASURED, NOT INFERRED: 3 of 66 internal links broken on adamdaniel.ai — the
  home page, the blog index, and the post itself — live on production at the
  time of this release.

  WHAT MAKES IT A GOOD STORY FOR #308. `e2e/site-link-crawler.spec.js` shipped
  one release earlier because nothing crawled the PUBLIC pages; the `/admin`
  crawler walks only the five base collections. This is the first defect it
  found against a real consumer, and it found it on the first run of the first
  bump PR that carried it — which is also why v0.1.89's consumer bump could not
  merge on adamdaniel.ai until this release existed.

  THE PAGE WAS THERE ALL ALONG. `auto_tag_pages.rb` generates `/tags/<slug>/`
  for every tag any post references — its own header names "a tag pill that
  404s" as the condition it exists to prevent. It was doing that correctly; the
  layout pointed elsewhere. So no `_tags/<slug>.md` and no content edit fixes
  this, and adding one would have looked like a fix while changing nothing.

  THE FIX is the idiom the two sibling usages already used and this one did not
  — slugify into a variable first, then append (`default.html:16`,
  `atom_feed.xml:5-6`) — plus the trailing slash the permalink requires.

  `theme/spec/post_tag_pill_url_test.rb` locks it BEHAVIOURALLY: it extracts the
  href expression from the layout and EVALUATES the filter chain, rather than
  matching the text, so the regression re-reds in any spelling. One detail there
  is load-bearing and was got wrong once before being got right — modelling
  `relative_url` as an identity function makes the regression assertion pass
  VACUOUSLY against the unfixed layout, because the leading slash in
  `/tags-quotes` is precisely what that filter puts back. Verified red-first
  twice: the unfixed layout fails 4 of 4 assertions with actual
  `/tags-ai-engineering`; the fixed one passes 17 assertions.

- **v0.1.91** — **the 2026-08-29 user-testing remediation: what a real owner
  and real visitors hit on jodidaniel.com's go-live build.** Six issues, all
  found by human-eye testing rather than by CI, and each one invisible to every
  lint that existed at the time.

  **#324 — preview environments served raw S3 errors for every 404**, bucket
  key, `RequestId` and `HostId` included, plus a nested "could not retrieve a
  custom error document". Production was fine; the gap was preview-only, which
  is the surface a non-technical reviewer gets sent. `ProductionDistribution`
  had a `CustomErrorResponses` block and `PreviewDistribution` had none.
  Fixed twice over, deliberately. CloudFront now maps 404/403 to a generic
  preview page at the bucket ROOT — the viewer-request Function's `pr-<N>/`
  rewrite does not re-apply to CloudFront's own error fetch, which is why the
  target cannot live under the prefix. That half needs an operator-run
  `infrastructure/bootstrap/deploy.sh` per consumer, so validating the RC
  against the live preview drove out a second, deploy-free half: the full error
  body names `Key: 404.html`, and the previews bucket's own
  `WebsiteConfiguration` already declares exactly that error document, resolved
  against the bucket root, where the object had simply never existed. Seeding it
  is one `aws s3 cp` and fixes previews on the next deploy with no
  infrastructure change at all. Both are kept: S3's covers 404 immediately,
  CloudFront's also covers 403 and normalises status at the edge.

  **#325 — the theme shipped no favicon mechanism**, so both consumers 404ed
  `/favicon.ico` on every page view and every tab showed the generic globe.
  Fixed with issue #25's established pattern: the gem ships a neutral,
  brand-free, site-shadowable `assets/favicon.svg` and emits the tag from a
  gem-owned partial. The consumer wrinkle is the part worth remembering — a
  site with its OWN layouts never runs the gem's `<head>`, so the include is
  standalone by design and such a layout adopts it in one line. jodidaniel.com
  needed exactly that, and pinning the RC without it left the measured defect
  live: gem asset shipped, pages carrying no icon tag at all.

  **#326 — the seeded 404 rode the gem `default` layout**, so on a
  design-custom consumer a mistyped URL landed on a near-black monospace page
  that read as a different site. Two testers independently made it their top
  finding. It works perfectly on adamdaniel.ai, whose site IS the gem look — it
  breaks precisely on the consumer shape the platform exists to support, and
  every future design-custom consumer would inherit it from the seed. The seed
  is now self-contained and neutral with `--nf-*` custom properties a site can
  shadow, with the required bits (permalink, noindex, sitemap:false, a link
  home, no site identity) lint-locked so a restyle cannot lose them. An
  EXISTING consumer does not pick this up — `404.html` is site-owned and a
  `platform_ref` bump does not touch it.

  **#328 / #329 — the admin actively misled owners on section-collection
  sites.** "VIEW PAGE ON SITE: Set a title or slug to see the URL" showed on
  every entry of every such collection, including entries WITH a title and
  singletons that will never have a page — `compute()` returned `{url: null}`
  for anything it could not route and the banner rendered that as an
  instruction the owner could never satisfy. Live Preview rendered a Media
  entry as a generic dark blog article with "1 MIN READ" chrome, because any
  collection without its own preview variant falls back to the posts one; a
  preview showing the WRONG design is worse than none, because it teaches
  distrust of the real one. Both affordances are now gated on what actually
  works, both maps dual-maintained and lint-locked. Also: `sortable_fields`
  modelled in the example seam so a reorder is verifiable in the admin, and two
  phone-layout fixes.

  **What did NOT ship, and why it is recorded here rather than quietly
  dropped:** #329's blocker — after one publish, reverting a field to its
  pre-session value leaves no way to save, because Decap's dirty-tracking
  compares against the snapshot loaded at editor-open rather than the
  just-published state. On a boolean like `site_live` that strands the whole
  site gated, i.e. stuck not launched. The real fix reaches into Decap's Redux
  internals, which an upgrade would silently break; the public-API alternative
  depends on remount behaviour that could not be tested (no Decap in the
  authoring container, `unpkg.com` 403 at the egress proxy). For a blocker whose
  failure mode is a site stuck unlaunched, an unverified shim is worse than an
  honest proposal, so a concrete patch sketch went on the issue for a session
  with real-backend access. #329.5's null `aria-label` on the list-row chevron
  is deferred for the same reason: every shim here that touches Decap's rendered
  DOM was built against live observation, and guessing a selector is the
  brittleness to avoid.

- **v0.1.95** — **the media archive's documented opt-in was unshippable by
  any consumer, and the checker that forbade it was right to.** v0.1.93 landed
  the private media-PDF archive with `docs/MEDIA-ARCHIVE.md` step 5 telling a
  site to add `media_archive_bucket` (and, on the production caller,
  `platform_ref`) to its thin deploy callers. `examples/site` ships both lines
  COMMENTED OUT — correctly, since adopting the archive is a per-site decision —
  and `check-platform-pin-consistency.js` compares a caller's `with:` KEY SET
  against those canonical examples as an exact sorted-set match. Comments drop
  out in the YAML parse, so following the docs necessarily produced
  `workflow-content: DRIFT` on the REQUIRED `pin-consistency` check. Not a
  misconfiguration at one site: the documented path was closed to everyone.
  jodidaniel.com wired it, went red, and reverted (its commit `07e5c4b`); the
  user-visible symptom was a live 404, since `_layouts/media.html` renders
  `/media-pdfs/<key>` the moment an editor ticks `pdf_public` while nothing ever
  copies the object out of the archive. Fixed with an explicit
  `OPTIONAL_WITH_KEYS` table that strips both keys from BOTH sides of the
  key-set compare, for those two basenames only. The table is deliberate and
  reviewed rather than derived from which lines happen to be commented out in
  the example — deriving it would let an unrelated `#` (a debugging aid, a
  half-finished feature) silently retire a real guard with nothing to flag it.
  The exemption removed the only thing forcing `platform_ref` to accompany
  `media_archive_bucket` on the production caller, and that pairing is
  load-bearing: that reusable declares `platform_ref` with `default: main`, and
  the `media_archive_bucket != ''` steps check the platform out at that ref to
  run `publish-opted-in-pdfs.sh` — so unpaired, a site would publish PDFs to its
  live domain from an UNPINNED `main` checkout. `checkOptionalInputPairing()`
  now asserts it directly, which is strictly stronger than what it replaced:
  "Uncomment BOTH lines together" was previously enforced only as a side effect
  of the key-set compare, and only for consumers that had *not* adopted the
  feature. Five new tests, and a negative control per half — dropping the
  `withKeys` filter fails exactly the two exemption tests, stubbing the pairing
  function fails exactly the pairing test — because one control would have left
  the other half a green light wired to nothing. #360.

- **v0.1.94** — **the notice pointing at the Publish button was painted on
  top of it, and two separate guards were structurally unable to see that.**
  `publish-step-hint.js` shipped in v0.1.92 as a `position: fixed`, top-centre,
  `pointer-events: none` banner reading "Not published yet — click Publish,
  then choose 'Publish now'." Measured against a live Decap 3.15.1 admin, it
  covered 68% of the Publish control and 47% of the Status control at
  1280x800 — the two controls its own text names. Reported from a live preview
  session on jodidaniel.com PR #220, with a screenshot.

  **Why every occlusion assertion in the repo stayed green.**
  `e2e/ui-visibility.js`'s `expectReachable` decides "covered" with
  `document.elementFromPoint` at the control's centre. That is the right
  question for *can the user click it* and the wrong one for *can the user read
  it*: a `pointer-events: none` overlay is invisible to a hit test, so the
  button stayed clickable and the guard stayed green for as long as the banner
  was on production. `expectNoInjectedOverlap` now asks the geometric question —
  rectangle intersection between anything the platform injects (`id^="cms-"`
  plus the two floating chrome links) and each named control, containment
  exempt in both directions.

  **And why the browser lane could not have caught it either.** The damage is
  viewport-width dependent, and this spec's two `@admin-read` projects sit
  either side of the band. Overlap of the Publish button, same session, same
  banner: `3000x1500 → 0`, `2000x1100 → 0`, `1440x900 → 2682px2`,
  `1280x800 → 2682px2`, `1024x768 → 2438px2`, `393x852 → 0`. A centred fixed
  overlay clears a 3000px toolbar and sits above a wrapped phone toolbar; it
  lands on the controls at exactly the widths a laptop uses. The new test in
  `e2e/admin-no-occlusion.spec.js` therefore pins its own widths, against that
  file's "deliberately does NOT pin a viewport" rule, and carries a vacuity
  guard so it cannot pass by rendering nothing.

  **The fix.** The bar is a full-width row in normal flow, inserted as the
  toolbar's next sibling inside Decap's `EditorContainer`. Zero overlap at every
  width measured, with no hard-coded offset, because Decap's own layout does the
  work in both modes: on desktop `ToolbarContainer` is `position: absolute` and
  the container carries a matching `padding-top`; on the phone layout the
  toolbar is `position: static` and wraps. It also reports a state that had no
  signal at all — while an entry has unsaved changes Decap renders NO publish
  control (`renderWorkflowControls`: `!hasChanged && …`) and nothing said why.
  The "about 5-15 minutes" clause is gated on the shell's own
  `deploy-status-pill.js` tag, so the local and test shells — which have no
  deploy — never make a timing promise, the honesty constraint
  `local-save-indicator.js` already documents.

  **The knowledge existed, in the wrong file.** `index-test.html`'s diagnostic
  banner carries a comment saying it is bottom-pinned *because* Decap's toolbar
  is `position: fixed; top: 0`. One shell knew; nothing enforced it. Two pure-fs
  lints in `e2e/admin-329-shims.test.js` now do, for both shims.

  **The lint had to PARSE, and finding that out cost one run.** The first draft
  was `/position\s*:\s*fixed/` over the source, and it red-failed the FIXED
  file — whose header comment explains the defect it forbids. A lint that
  forbids a token cannot read comments. It walks acorn's AST now (string
  literals, `style.position = "fixed"`, `setProperty("position","fixed")`),
  which is the house AST rule in its cheapest form. Both new lints and the
  browser guard were proved able to fail against the pre-fix file.

  Also shipped: `docs/PUBLISHING-UX.md`, the wider rethink this came out of —
  the nine overlapping notions of "published" an editor meets across four
  systems, including the two that contradict each other (`WorkflowList`
  hard-gates publishing on `Ready`; the entry editor's Publish dropdown has no
  status gate at all, and setting `Status: Ready` publishes on its own via the
  `decap-cms/pending_publish` label `auto-merge-when-ready` fires on), the
  5-15 minutes of silence a publish spends after a 14-second toast and an
  8-second error message that is wrong, and a staged plan to collapse it to
  four states and two verbs. Phase 1 is what shipped; phases 2-5 are specified
  and unbuilt, and phase 2 needs an operator decision because it removes a
  capability. #351.

- **v0.1.93** — **the archive field name, fixed before it reached a
  consumer's immutable history.** v0.1.92's media-archive publish path (#347)
  read `pdf_archive_key`; jodidaniel.com's consumer half shipped
  `pdf_archive_file`. Nothing connects the two repos, so nothing caught the
  skew — and the consumer's name is the one that had to win, for a reason
  worth stating plainly because it decides every future field name this
  platform dictates.

  gitleaks' `generic-api-key` rule fires on a KEYWORD next to a high-entropy
  value, and `key` is on its list. This repo names the field, but a CONSUMER
  writes it beside a long hyphenated PDF filename, which clears the entropy
  floor. So the name reddens THEIR scan, never ours, where it only ever sits
  next to `fm[...]` — three of jodidaniel.com's eight media entries tripped it
  on the pinned 8.30.1. `secrets-scan.yml` reads FULL history on push and on
  the weekly sweep and history is immutable, so a name reaching a consumer's
  default branch reddens every future push to it, permanently, one repo at a
  time. Renaming at source is the fix; an allowlist is per-repo and a
  `.gitleaksignore` fingerprint is commit-sha-keyed and cannot propagate.

  It was not breaking anything yet, and the reason is worth recording: every
  jodidaniel entry is `pdf_public: false`, so the script skipped them all and
  exited 0. It would have broken the first time an editor ticked the box on a
  bumped consumer — `fm["pdf_archive_key"]` nil, key empty, `exit 1`, a failed
  production deploy from a routine editorial action, citing a field the site
  does not have. Fail-loud working correctly on a defect. Reproduced both
  directions against the real script with fixtures before the fix was trusted.

  The lint is what stops the next one. `media-archive-publish-gate` already
  asserted the step ordering, all four public-access blocks, the read-only IAM
  grant, the masked-exit-code trap and the `== true` gate — thorough, and blind
  to this, because nothing checked the field NAME. It now rejects any
  front-matter field this script dictates that contains a gitleaks keyword, so
  the next one fails in a platform PR rather than in a consumer's history.
  Proven able to fail: reverting the script reds it (1 failed, 12 passed).
  #348.

- **v0.1.92** — **the rest of #329, fixed against a real Decap instance
  instead of deferred for want of one.** v0.1.91 shipped 2 of the 9
  user-testing findings and deferred the blocker for an honest reason: `/admin`
  loads Decap from unpkg, the egress proxy answers that 403, and there was no
  instance in the authoring container to reproduce against, inspect, or test a
  candidate fix on. The unlock was that `registry.npmjs.org` sits in the
  container's `no_proxy` list — so `decap-cms@3.15.1` came from npm, the real
  gem admin shells were served against jodidaniel.com's own seam and content,
  and Playwright drove it. Every claim below was measured with the shims off
  and on.

  **#329.1, the blocker.** Decap's dirty-tracking baseline is the entry
  snapshot taken when the editor OPENED, and publishing never refreshes it.
  Publish a change, retype the original, and the form now equals the STALE
  baseline: Decap reports "Changes saved" and removes the publish control while
  the backend still holds the old value. Reproduced on a string widget and on
  jodidaniel.com's `Site Live` boolean — the catastrophic one, where "flip it
  off to look, flip it back" left the site gated with the admin insisting there
  was nothing to publish. Re-opening the entry refreshes the baseline, so
  `publish-baseline-refresh.js` makes a publish do what a re-open does: on
  `postPublish`, remount the entry editor with a hash round-trip. Public
  `window.CMS` APIs only — no Redux internals, which is what the deferred
  option-1 sketch would have cost. It acts only when the editor is clean, so an
  in-flight edit is never discarded, and only on the entry route, so it is
  inert on the editorial-workflow path.

  **#329.2** shipped as the issue's option (b), not (a), on evidence:
  click-forwarding was implemented and tested, and programmatically activating
  the single menu item — by `.click()` and by a full synthetic pointer sequence
  — does not publish and raises a page error, besides being the branch that
  risks double-publishing. `publish-step-hint.js` shows an unmissable "not
  published yet" state instead.

  **#329.4** was root-caused rather than guessed. The scope is not merely
  "the open collection" — it is sticky and history-dependent. One session, same
  collection, same term: first search routed to
  `#/collections/expertise/search/HIPAA` and returned 0 hits, though "HIPAA" is
  in that collection's own `description`; later the same search routed to
  `#/search/HIPAA` and returned 3. `search-scope-all.js` rewrites the scoped
  route so the box labelled "Search all" searches all.

  **#329.5 / #329.7** — `list-row-affordance.js` (the row's summary text
  expands the row; the chevron gets the `aria-label` it lacked) and
  `single-entry-collection-shortcut.js` (skip the one-item list for file
  collections). The latter is guarded on the absence of a `/new` link, so a
  FOLDER collection that happens to hold one entry is never trapped with no way
  back to its list — the guard earned itself within the day, when
  jodidaniel.com added an `events` folder collection.

  **#329.8** — `local-save-indicator.js`, local shell only: the editor toolbar
  reads `local · saves to your working copy`, then `saved to working copy ·
  HH:MM:SS` after a save, persistently. The persistence IS the fix; a 3-second
  toast was the defect. It is barred from implying a deploy, because on the
  local backend there is none.

  **The finding worth keeping.** That last shim's first draft assigned
  `textContent` unconditionally on every render. Assigning `textContent`
  replaces the child text node even when the string is identical — a
  `childList` mutation inside `document.documentElement`, the exact subtree the
  shim's own `MutationObserver` watched with `subtree: true`. So `render()` fed
  the observer that called it, and because observer callbacks are microtasks
  the loop never yielded: injected into a live admin it killed the page target
  outright ("Target page, context or browser has been closed"). The entire
  pure-fs lint suite was green through it, 1551/0. It is a clean instance of
  this repo's own "green unit lints routinely ship a LIVE regression" rule, and
  it was caught only because the fix was driven against a real instance.
  `render()` now compares before writing; a regression guard is lint-locked and
  was proved able to fail.

  Also filed from this work: **#342**, a pre-existing Decap 3.15.1 defect
  reproduced identically WITHOUT these shims — direct hash navigation between
  two entry routes breaks the next publish with `Cannot read properties of
  undefined (reading 'reduce')`. The admin UI offers no such navigation, so it
  is reachable only from a synthetic harness; it is a live trap for e2e specs
  that publish in two entries in one session.

  Item 9 (contradictory status badges on the test-repo backend) remains open on
  its original terms: it needs real-backend confirmation before badge logic is
  treated as trustworthy.

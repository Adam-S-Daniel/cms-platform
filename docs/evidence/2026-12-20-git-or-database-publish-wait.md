# Publish wait: Git and Decap, or a database (2026-12-18 and 2026-12-20)

The measurements and the options weighed behind the owner decisions made on
2026-12-20. What the code does is documented where it lives; this file keeps
the why, so nobody re-measures or re-proposes a ruled-out option.

| Outcome | Status on 2026-12-20 | Where it lives |
|---|---|---|
| Publishing stays on Git and Decap: no database, and no content commit straight to `main` | decided by the owner; nothing to build | [`docs/CONTENT-PUBLISH-LATENCY.md`](../CONTENT-PUBLISH-LATENCY.md#the-2026-12-migration-question-decided-2026-12-20-stay-on-git-and-decap) |
| Do not fold the 14 skipped `e2e / project` jobs into one | deferred by the owner | [`docs/E2E-PARALLELISM.md`](../E2E-PARALLELISM.md#deferred-one-detect-job-for-content-only-pull-requests-2026-12-20) |
| Do not drop `'unsafe-inline'` from the public `script-src` | deferred by the owner | [`docs/ADMIN-AUTH-SECURITY.md`](../ADMIN-AUTH-SECURITY.md), "What it still allows, and why" |
| Site stacks: one daily check for all five; the bootstrap, sign-in and RUM stacks keep deploying by hand | decided by the owner; to build | [#1343](https://github.com/Adam-S-Daniel/cms-platform/issues/1343) |
| Check for due scheduled posts every 15 minutes, not once a day | recommended; the owner has not answered | [#1274](https://github.com/Adam-S-Daniel/cms-platform/issues/1274), item 5 |
| Move CI from Node 20 to Node 24 | recommended; the owner has not answered | [#1375](https://github.com/Adam-S-Daniel/cms-platform/issues/1375) |

## 1. What a publish waits on (measured 2026-12-18)

From the GitHub API: 198 `cms/` pull requests on adamdaniel.ai (2026-12-15 to
2026-12-18) and 166 on jodidaniel.com (2026-12-04 to 2026-12-18). Most were
test-loop publishes, not an editor's.

| Stage | Time | What causes it |
|---|---|---|
| Save to deployed, median | about 133 s on both sites (p90 176 s and 461 s) | everything below |
| Pull request checks and auto-merge | about 85 s | Git: a save is a pull request, and nine required checks run on it |
| Deploy trigger and queue | about 7 s | static site |
| Deploy job | 36 to 40 s | static site: checkout, Ruby and the S3 upload; the Jekyll build is 1 to 2 s |

- On jodidaniel.com about 14% of publishes took over 5 minutes. Each pull
  request starts about 45 CI jobs, and overlapping test-loop publishes ran the
  organization out of runners.
- A scheduled post went out at the next daily check (14:00 UTC, 9 AM US
  Eastern in winter), so up to 24 hours after its `publish_date`. This was the
  largest single wait.
- Not measured: how long `/admin` takes to load, and when a CloudFront
  invalidation completes.

## 2. Measured again on 2026-12-20

After the 2026-12-18 loop trims
([`2026-12-18-loop-volume-and-deploy-cost.md`](2026-12-18-loop-volume-and-deploy-cost.md)).
`cms/` pull requests opened from 2026-12-19 00:00 UTC to 2026-12-20 14:00 UTC,
open to merge:

| Site | Count | Median | p90 | Max |
|---|---|---|---|---|
| jodidaniel.com | 15 | 87 s | 95 s | 100 s |
| adamdaniel.ai | 27 | 85 s | 114 s | 128 s |

None took over 5 minutes on either site. The sample is small, and every pull
request in it came from a test loop, a canary or a fixture; none was an
editor's.

Step by step, on single pull requests:

- **A post publish by the unpublish-canary loop**
  ([adamdaniel.ai 5879](https://github.com/Adam-S-Daniel/adamdaniel.ai/pull/5879),
  merged at 102 s). The last required check was `parity / parity`. Its work
  job, `parity-probe`, ran from 10 s to 90 s: Node setup 5 s, two dependency
  installs 17 s, browser install 21 s, the specs 25 s. Its wait for the
  preview was about 0 s, because `preview / deploy-preview` had finished at
  41 s. `e2e / e2e` was green at 57 s and `site-verify` at 40 s.
- **A content publish on the single-page site**
  ([jodidaniel.com 1023](https://github.com/jodidaniel/jodidaniel.com/pull/1023),
  merged at 83 s). The last required checks were `e2e / e2e` at 80 s and
  `site-verify / site-verify` at 79 s. The 14 `e2e / project` jobs, each of
  which only decides the route and exits, started between 10 s and 52 s as
  runners came free. The preview deploy finished at 88 s, after the merge.
- **A canary publish with a short parity probe**
  ([adamdaniel.ai 5874](https://github.com/Adam-S-Daniel/adamdaniel.ai/pull/5874),
  merged at 58 s). The probe ended at 33 s, so the last required check was
  `e2e / e2e` at 55 s. The next was `visual-regression / approve-regression`
  at 48 s. The preview deploy finished at 53 s.

Two things follow:

1. **The preview deploy is not what a publish waits on today.** The parity
   probe's own setup takes longer than the preview takes to deploy. On 5879
   the preview was ready 17 s before the probe asked for it. On
   [5876](https://github.com/Adam-S-Daniel/adamdaniel.ai/pull/5876) it
   finished at 55 s, about 4 s before a probe on the same schedule would ask.
   Dropping previews for content, or running the parity specs against a site
   built inside CI, would save about nothing as things stand.
2. **With the pull request and its checks kept, under 20 s is left to trim,
   and the preview deploy caps it.** One dependency install instead of two in
   the parity probe is about 8 s. Caching its browser download is at most
   about 10 s more, and was measured and rejected on 2026-09-30
   ([`docs/E2E-PARALLELISM.md`](../E2E-PARALLELISM.md#rejected-caching-the-browser-install)).
   A probe that set up faster would then wait on the preview, so the gain is
   no more than that margin, 4 to 17 s here. The first estimate, made on
   2026-12-18 before these step timings were read, was 45 s.

## 3. The options, and why each was turned down

Cost barely separated them. Each runs at about $3 to $15 a month in AWS
charges (C more if a firewall comes back, B more on a paid hosted CMS), and
GitHub Actions is free on public repositories. Upkeep and what is lost did.

**A. Keep Decap and Git, cut the wait.** Three parts, judged one by one:

- *Trim the pull request checks.* Section 2 shows the gain is under 20 s, so
  it is not a project. The one structural trim, folding the skipped e2e jobs,
  is deferred with a trigger
  ([`docs/E2E-PARALLELISM.md`](../E2E-PARALLELISM.md#deferred-one-detect-job-for-content-only-pull-requests-2026-12-20)).
- *Commit content straight to `main`*, through a proxy that commits as a
  GitHub App, with drafts kept as hidden entries. Estimated at 50 to 60 s from
  Save to deployed. Turned down. The `consumer-main` ruleset has no bypass
  actor by design, and this needs one. The content and secret checks would run
  after the edit is on `main`, so a bad edit would block the deploy instead of
  the merge. Decap's drafts (a pull request per entry), the per-post preview
  and the status words in `/admin` would all need rework. It would save
  about 75 s a publish, most of the 85 s the checks and auto-merge take; the
  price is the checks.
- *Check for due scheduled posts every 15 minutes.* Recommended and tracked
  in issue 1274. It removes the largest wait and needs no change of
  architecture.

**B. A database CMS feeding the static site** (a hosted CMS, or an editor of
our own on DynamoDB). Turned down. The static deploy stays, so the gain is the
85 s of checks. The price is a new editor to adopt or build, a content
migration, a vendor or a datastore to keep, and the loss of Git history,
pull request checks and the `/admin` work built on Decap.

**C. A database with pages rendered on request.** Turned down. It is the
fastest: a save is live at once. But it puts a server on the public path of
two sites that are static files today, with dependencies to patch, a firewall
to pay for again (the account's last one cost about $9 a month and has been
removed) and a new way for reads to fail.

**D. Git stays the record, and a Save also goes live directly.** Turned down.
It makes two write paths that can disagree about what is live, and content
would be live before any check had run on it.

## 4. What would reopen the question

- Content publishes over 5 minutes come back: more than 5% of them in a week.
- An editor needs a save to be live in seconds, not in about two minutes.
- Real publishes, not test loops, become frequent enough that 85 s each is a
  daily cost to someone.

# Test-loop volume, site-bump batching and deploy cost (2026-12-18)

The measurements and the options weighed behind four owner decisions made on
2026-12-18. What the code now does is documented where it lives; this file
keeps the why, so nobody re-measures or re-proposes a ruled-out option.

| Decision | Shipped in | Current behavior |
|---|---|---|
| Site bumps wait for a quiet pipe, and a bump skips the host loop when no publish-path file changed | [#1364](https://github.com/Adam-S-Daniel/cms-platform/pull/1364) | `docs/OPERATIONS.md`, "Site bumps wait for a quiet pipe" |
| A scheduled real-prod loop run skips when the same loop passed on the same code in the last 24 hours | [#1364](https://github.com/Adam-S-Daniel/cms-platform/pull/1364) | `e2e/loop-recent-green.js` |
| Check a loop's last green run before dispatching one by hand | [#1364](https://github.com/Adam-S-Daniel/cms-platform/pull/1364) | `docs/OPERATIONS.md`, same section |
| Delete the three dispatch-only preview loops | [#1364](https://github.com/Adam-S-Daniel/cms-platform/pull/1364) | gone; each site's caller is retired by its next `platform-bump` |
| Skip-unchanged deploys keep going, minus the content-type fingerprint | [#1363](https://github.com/Adam-S-Daniel/cms-platform/pull/1363) | `docs/OPERATIONS.md`, the cache-header section |

## 1. What drives test-loop production publishes

Source: every `deploy-production` run on both sites, Dec 10-17, matched by time
to the loop runs open at that moment (GitHub API).

- **426 production deploys**: 335 loop publishes, 42 platform-bump merges, 49
  other (real edits, syncs, tooling).
- **Loop publishes by trigger**: platform-bump push 170, scheduled 126, other
  pushes 24, manual 15.
- **Daily real-prod loops**: adamdaniel.ai 3 (host, scheduled-publish, media);
  jodidaniel.com 2 (host, media since Dec 16). Scheduled-publish does not apply
  to jodidaniel.com (no `posts` collection; the spec self-skips).
- **Publishes per host-loop run**: adamdaniel.ai about 7.4, jodidaniel.com
  about 3.4.
- **Counting trap**: since Dec 16 aws-estate's cron dispatcher starts scheduled
  runs as `workflow_dispatch` by `asd-fleet-workflow-scheduler[bot]`. Count
  those as scheduled, not manual. `e2e/loop-recent-green.js` treats that actor
  as scheduled for the same reason.

Savings each option would have given over the window (publishes avoided, of
335): daily bump batching 136; skip a scheduled run already green in the prior
24 hours 92; both together 220; skip the bump loop on off-path releases 71 (8
of 23 releases were off-path); test bumps on a preview first 170; no manual
runs 15; folding specs together about 70 (an estimate, not measured).

## 2. Batching releases and site bumps

Source: merged pull requests and releases, Dec 10-17 (GitHub API).

- 56 feature pull requests merged into 23 releases: agents already batch about
  2 to 1. A time-debounced release train adds little (a 60-minute window gives
  about the same release count).
- The cost driver is the per-bump real-prod loops (about 11 publishes per pair
  of site bumps), not the releases.
- `release.yml` required the previous bump merged on both sites before the next
  release, so bumps could not coalesce.

Options weighed:

1. **Quiet-pipe bump**: every release still tags and validates its candidates;
   the site bump waits until no release is in flight and no platform pull
   request is near merge (cap about 4 hours, with a bump-now override). Needs
   the "previous bump merged" precondition relaxed.
2. **Option 1 plus** skipping the bump's loop when the batch touches nothing on
   the publish path.
3. **A `next-release` label train** enforced in `release.yml`. Rejected: it
   needs a stale-label age cap and saves no more than option 1.

The owner picked option 2, plus the 24-hour scheduled skip, the manual-run
rule and deleting the preview loops (section 3). Preview-first bumps and
folding specs were not taken.

## 3. The three dispatch-only preview loops

`cms-publish-loop-preview`, `cms-preview-loops` and
`cms-delete-published-preview`: 5 specs (about 2,300 lines) plus reusables and
callers (about 760 lines). Source: their runs and the cms/ pull requests into
feature branches on both sites (GitHub API, through Dec 18).

- **Runs**: adamdaniel.ai 40 in total (23 / 8 / 9), 16 green, the last on Oct 27
  (one run) and before that Jul 23. jodidaniel.com one each, all Jul 5. Most
  failures were the loops' own timing, fixed in v0.1.43, v0.1.44, v0.1.51 and
  v0.1.52; `docs/VERSION-HISTORY.md` traces no product bug to them.
- **Real use of the path they test** (a CMS edit on a preview's admin, which
  opens a cms/ pull request into a feature branch) since Jul 10: two on
  adamdaniel.ai (an Oct 5 exploratory test and one Nov 18 sign-in trial post)
  and three on jodidaniel.com (its go-live branch, late August).
- **Coverage that stays**: `preview-config-patch.spec.js`,
  `cms-config-preview-delta.spec.js`, admin bundle parity (`parity-preview`, on
  every pull request) and `branch-binding-banner.test.js`. The one unique loss
  is the full chain of save, merge into the feature branch, then
  `deploy-preview`.
- **Why not run them on bump pull requests instead of the prod loops**: they
  commit to the pull request's head branch 3 or 4 times, which re-runs every
  check, moves a release candidate off its pinned SHA, and lets an auto-merging
  bump squash a canary marker into `main`. They also skip the fragile prod
  parts: required checks on `main`, `deploy-production` and the
  `admin.<apex>` split origin.
- **Kept on purpose**: `cms-automerge-nudge`'s base-is-not-`main` carve-out and
  `cms-editorial-workflow`'s preview-only merge fallback. Both serve real
  preview edits, not the loops.

## 4. Skip-unchanged S3 deploys (#1323, #1360, #1363)

The question: is a hand-rolled skip worth keeping, or does an existing tool do
it? Checked 2026-12-18.

- **It works**: steady-state deploys skip about 98% of files (jodidaniel.com 715
  of 721, adamdaniel.ai 211 of 222; no "not comparable" files on either site).
- **Tools ruled out**:
  - `aws s3 sync` still has no checksum compare.
  - s5cmd's `--hash-only` is an unmerged pull request.
  - [bep/s3deploy](https://github.com/bep/s3deploy) compares size and ETag and
    has per-route Cache-Control, a delete cap and CloudFront invalidation, but
    does not notice a header change (it needs `-force`) and guesses
    Content-Type from the runner like the AWS CLI.
  - `rclone sync --checksum`: the same gap on headers.
- So no tool removes the need for an upload-rules fingerprint. Only moving
  Cache-Control into a CloudFront response headers policy does, and that needs
  a hand-run bootstrap stack redeploy on each site. The owner picked the trim
  instead (#1363): drop the Content-Type part of the fingerprint, because an
  unchanged file keeping the type it was uploaded with is the safer behavior.
  Cache clearing (one `/*` invalidation per production deploy) stays as is.
- **Unverified**: every build seems to change a few files (feed, sitemap), so no
  deploy is ever a no-op.

### Costs (AWS bill, 2026-12-18)

- **Deploy rate**: about 670 production deploys a month in November, on pace
  for about 1,300 in December. A 65-a-day figure was a 3-day burst.
- **Invalidations**: one `/*` per production deploy; 1,000 paths a month are
  free account-wide, and there is no flat-rate plan. November 667 paths, $0.
  December 769 by the 18th, heading for $1.50-$4.50. June to October ran
  2,400-3,000 paths a month ($7-10 at list price, when previews were still
  invalidated), paid by promotional credits that ended in October.
- **S3 requests**: November $1.30 in total; December $4.63 by the 18th (895,000
  write and list requests, nearly all before skip-unchanged shipped on Dec 16).
  Full uploads cost about $1 a month at November's activity and about $8 a
  month at December's; that is what skipping saves.

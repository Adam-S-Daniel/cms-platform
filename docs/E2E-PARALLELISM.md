# How the e2e suite is parallelised (and the measurements behind it)

`.github/workflows/e2e-tests.yml` runs the Playwright suite as **one CI job per
Playwright project**, except the two admin projects, which run as three
jobs each, split by measured duration (14 jobs). Each job installs only its own browser engine,
restores apt's `.deb`s from a cache seeded on the default branch, and runs at
150% of the runner's vCPUs. The platform's own `self-fixture-e2e.yml` uses the
same admin shard. This page keeps each current setting, the numbers that set it,
the alternatives that lost, and how to re-measure. The general method is the
`/adam-coding-anywhere:ci-job-performance` skill (it ships in that bundle, not
in this repo's `skills/`).

**Contents**

- [Current settings at a glance](#current-settings-at-a-glance)
- [The baseline it replaced](#the-baseline-it-replaced)
- [Measured: workers, and why the first answer was wrong](#measured-workers-and-why-the-first-answer-was-wrong)
- [Measured: `--shard` cannot balance this suite](#measured---shard-cannot-balance-this-suite)
- [Rejected: hand-grouped lanes](#rejected-hand-grouped-lanes)
- [Removed: a per-navigation screenshot nothing read](#removed-a-per-navigation-screenshot-nothing-read)
- [Rejected: caching the browser install](#rejected-caching-the-browser-install)
- [The download is bounded and retried; apt is retried but never bounded](#the-download-is-bounded-and-retried-apt-is-retried-but-never-bounded-a-slow-mirror-once-cost-39-minutes)
- [The apt tail, and the .deb cache that removes it](#the-apt-tail-and-the-deb-cache-that-removes-it-2026-09-30)
- [Rejected: the official Playwright container](#rejected-the-official-playwright-container-2026-09-30)
- [Revisited: a 3-way shard of the admin projects only](#revisited-a-3-way-shard-of-the-admin-projects-only-2026-09-30)
- [The platform's own `fixture-e2e` lane gets the same admin shard](#the-platforms-own-fixture-e2e-lane-gets-the-same-admin-shard-2026-10-22)
- [Admin shards are split by measured duration](#admin-shards-are-split-by-measured-duration-2026-11-30)
- [Mirror-independent apt](#mirror-independent-apt-2026-10-22)
- [The mirror-switch freeze: a bounded index refresh](#the-mirror-switch-freeze-a-bounded-index-refresh-2026-10-28)
- [Rejected: skipping tests per diff](#rejected-skipping-tests-per-diff)
- [Rejected: generating the matrix from a setup job](#rejected-generating-the-matrix-from-a-setup-job)
- [Deferred: one detect job for content-only pull requests](#deferred-one-detect-job-for-content-only-pull-requests-2026-12-20)
- [Isolation bugs that parallelism exposed](#isolation-bugs-that-parallelism-exposed)
- [The result](#the-result)
- [Where the remaining time actually goes (and why to stop here)](#where-the-remaining-time-actually-goes-and-why-to-stop-here)
- [Re-measuring](#re-measuring)
- [Operational invariants (moved from AGENTS.md)](#operational-invariants-moved-from-agentsmd)
- [node-unit-lints (self-ci)](#node-unit-lints-self-ci)

## Current settings at a glance

| Setting | Value | Where | Do not undo because |
|---|---|---|---|
| Split | one job per project; admin projects × `ADMIN_SHARDS` | `e2e/ci-matrix.js` | `--shard` of the whole suite cannot balance it; admin projects are the critical path |
| `ADMIN_SHARDS` | `3` | `e2e/ci-matrix.js` | 2-way leaves webkit's crawl shard no faster than unsharded |
| Workers | `CI_WORKERS = "150%"` (6 on 4 vCPU), opt-in per lane | `e2e/ci-matrix.js`, the reusable's `workers` input | measured best on the one-project job shape |
| `node-unit-lints` workers | `PW_WORKERS: '100%'` | `self-ci.yml` | measured best on that job's shape |
| Matrix | static `include`: `e2e-tests.yml`'s equals `node e2e/ci-matrix.js --matrix`; `self-fixture-e2e.yml`'s admin legs derive from `ADMIN_SHARDS` | `e2e-tests.yml`, `self-fixture-e2e.yml` | a missing entry silently stops running a project or shard; `e2e/ci-matrix.test.js`, `e2e/self-fixture-e2e.test.js` |
| Required context | the aggregating `e2e` job (`needs: project`, `if: always()`) | `e2e-tests.yml` | rulesets name only `e2e / e2e`, and nothing else publishes it (`e2e/required-context-single-publisher.test.js`) |
| Engines per job | one, from `node e2e/ci-matrix.js --engine <project>` | `e2e-tests.yml` | no cache key, cannot go stale |
| `PW_PROJECT` on every harness step | the projects it runs | all harness workflows | else the self-heal downloads unused engines; `e2e/engine-scope-lint.test.js` |
| Per-navigation frames | `DISABLE_PER_TEST_VIDEOS=1` | `e2e-tests.yml`, `self-fixture-e2e.yml` | nothing reads them |
| Browser download | bounded `timeout-seconds` 420 / `final-timeout-seconds` 1200, `attempts` 3, backoff 15 s × attempt | `.github/actions/install-playwright-browsers` | a uniform bound turns a slow mirror red |
| apt install | retried, **never** under `timeout` | same | a killed apt orphans the dpkg lock (job 92989057569) |
| `DPkg::Lock::Timeout` | `300` (`apt-lock-timeout-seconds`) | same, apt.conf.d drop-in | boot-time `apt-daily` holds the lock |
| `Acquire::http(s)::Timeout` | `15`; Retries not set (the image's `"1"` wins) | same | lint-locked; higher Retries delays mirror failover |
| apt `.deb` cache | key `playwright-apt-debs-v1-<ImageOS>-<engine>-pw<version>-<ImageVersion>`; saves only on the default branch | same (`apt-deb-cache: 'true'`) | removes the mirror-fetch tail |
| Offline apt | exact `.deb` hit → install by path with `--no-download` | same | removes the `apt-get update` tail |
| Online `apt-get update` | bounded `apt-update-timeout-seconds` 60, mirror demoted per retry | same | the mirror-switch freeze |
| Seeder | `warm-e2e-apt-cache.yml`, daily (cron in the site's `.github/scheduler.yml`) + dispatch | consumer thin caller | nothing on main installs firefox or webkit |
| Job walls | `e2e-tests.yml` 45 min; `self-fixture-e2e.yml` 45; `canary-prod` 10 (passes `timeout-seconds: '150'`, `final-timeout-seconds: '240'`); `parity-preview` / `preview-media` 30 (pass `final-timeout-seconds: '660'`) | each workflow | the bounded worst case must fit the job; `e2e/playwright-install-bounded.test.js` |

## The baseline it replaced

One job, whole suite, Playwright's default worker count (50% of a 4-vCPU
runner = **2**), 25 runs on adamdaniel.ai (2026-08-05 to 08-07): suite step
**380-605 s**, job **510-740 s** (typically ~680 s), 844 tests, ~80 s fixed
overhead (browser install 45-74 s of it). Two facts drive everything below:

1. **The two admin projects held ~65% of the time in ~20% of the tests**
   (`webkit-iphone16` 329 test-seconds, `chromium-desktop-3k` 306, the 8 public
   projects together 301).
2. **The public projects are the opposite**: 672 cheap tests dominated by
   per-test overhead (context, screenshot, fixtures).

With 2 workers the projects ran effectively one after another.

## Measured: workers, and why the first answer was wrong

With all 8 public projects in ONE job, 4 workers was *worse* than 2 (284 s vs
263 s; per-test durations doubled). Re-measured with **one project per job**,
the answer reverses:

| project | 2 workers | 4 workers | 6 workers (`150%`) |
|---|---|---|---|
| `webkit-iphone16` | — | 165 s | **130 s** |
| `chromium-desktop-3k` | — | 156 s | 155 s |
| `chromium-laptop` | 43 s | — | **28 s** |
| `chromium-mobile` | 33 s | — | **22 s** |
| `chromium-large-text` | 56 s | — | **39 s** |
| `firefox-desktop` | 31 s | — | 39 s |
| `webkit-tablet` | 54 s | — | 57 s |

A project's tests are a mix: about half are pure-fs lints, and much of the
browser half waits (Decap boot, editor mount, page loads) rather than burning
CPU.

**Therefore:** every project job runs at `150%`, one number rather than a
per-project table (uniform measured no worse than tuned). It is **not** a CI
default in `playwright.config.js`: the sibling reusables (`parity-preview`,
`canary-prod`, the loops) run a few specs in one job, a shape never measured,
often a serial `@admin-write` round trip more workers cannot speed up. The
override is opt-in per lane.

**Lesson:** measure the worker count on the job shape you ship. The same tests,
runner and worker count gave opposite answers for 1 project vs 8 per job.

## Measured: `--shard` cannot balance this suite

`--shard=i/N` balances by test **count**; per-test durations here span 5 ms to
~90 s. Modelled on measured durations (945 test-seconds), a 4-way shard gave
80 / 105 / 88 / **671** s: the last shard gets 71% of the work.

**Therefore:** the split is by `--project`, which needs no duration
bookkeeping. This applies to sharding the WHOLE suite. Sharding *within* an
admin project is a different shape: see
[Revisited: a 3-way shard of the admin projects only](#revisited-a-3-way-shard-of-the-admin-projects-only-2026-09-30).

## Rejected: hand-grouped lanes

Three hand-grouped lanes (each admin project + one public lane) modelled at
308 / 330 / 307 test-seconds and measured 220 / 236 / **373 s** of job time:
the public lane's per-test overhead does not show in reported durations, and any
grouping needs a cost table to maintain. **Lane == project**: it needs no tuning
and makes each job's engine derivable.

## Removed: a per-navigation screenshot nothing read

`e2e/base.js` captures a full-page screenshot on every main-frame navigation
into `test-results/per-test-frames/`, read only by `e2e/generate-test-videos.js`,
which no reusable runs. The reusables set `DISABLE_PER_TEST_VIDEOS=1`;
`screenshot: "on"` and `video: "retain-on-failure"` still produce what a red
run is diagnosed from. Unset it locally to get the frames back.

## Rejected: caching the browser install

A 3-engine `install --with-deps` measured **58 s** (39 s apt + 19 s download).
Caching `~/.cache/ms-playwright` removes only the download half; installing
**one** engine per job removes most of both. Re-measured 2026-09-30 over 700
consumer jobs: the download was 9.5 s median, 11 s p90, 17 s max, zero
retries. No tail to remove; the slow half is apt (see the `.deb` cache below).

`e2e/install-browsers-on-miss.js` (the runtime self-heal) checks only the
engines named in `PW_PROJECT`. Before that, every chromium-only lane (and
self-CI's lint lane, which installs none) re-downloaded firefox and webkit and
printed a permanent false "ci-runner image is drifting" warning (canary-prod job
92842548516, self-ci job 92855380065). Every harness step now sets
`PW_PROJECT`; `e2e/engine-scope-lint.test.js` fails if one forgets, including
the required `parity / parity` and `preview-media / preview-media`.

## The download is bounded and retried; apt is retried but never bounded (a slow mirror once cost 39 minutes)

Fanning out gives every run ten-plus independent trips through the Ubuntu
archive, and the `e2e` gate waits for the slowest. On 2026-08-07
`azure.archive.ubuntu.com` served one `webkit-tablet` lane at ~35 KB/s: a
**39-minute** install for **41.6 s** of tests (adamdaniel.ai job 92862768030),
which held a `cms/*` canary PR open and failed the media round-trip loop on a
green suite. A second lane hit 606 s the same afternoon: budget for roughly one
run in ten.

`.github/actions/install-playwright-browsers` (every browser-installing lane
uses it) splits the install into `install-deps` (apt) and `install` (the
download, no `--with-deps`):

- **apt is retried, never wrapped in `timeout`.** `npx playwright install-deps`
  runs apt as a root-owned grandchild, which an unprivileged `timeout` cannot
  kill (EPERM); a "killed" attempt left its `apt-get` holding
  `/var/lib/dpkg/lock-frontend` and every retry starved on it (job 92989057569).
  A hung apt is bounded only by the job's `timeout-minutes`. Late-and-green
  beats red: a red required check blocks a canary PR for good. Failure
  classification greps for `Could not get lock|lock-frontend|dpkg was
  interrupted` before the exit code (`npx` reports apt's 100 as 1).
- **The download is bounded with an escalating budget:** up to `attempts` (3)
  tries at `timeout-seconds` (420 s, ~7× a healthy install), the last at
  `final-timeout-seconds` (1200 s). Downloads resume, so attempts accumulate
  progress; a uniform bound would fail a run that is slow throughout (the
  measured case needed 2340 s). Worst bounded case: 420 + 420 + 1200 + backoff
  ≈ **35 min**.
- **Bounded by the job, too.** A caller whose `timeout-minutes` is below that
  passes smaller values (see [the table](#current-settings-at-a-glance)), or
  GitHub kills it mid-retry with an opaque "job timed out".
- **Loud:** each retry logs `::warning::` with the attempt and whether it hit the
  bound (exit 124).
- **apt waits for the dpkg lock.** Losing the lock race to the runner's
  boot-time `apt-daily` (exit 100) failed a webkit lane, the gate and then the
  host loop (job 92892148211). Back-to-back retries land in the same window, so
  the action writes `DPkg::Lock::Timeout` into `apt.conf.d` (the only way to
  reach the apt-get inside `install-deps`) and backs off 15 s / 30 s between
  attempts.

`e2e/playwright-install-bounded.test.js` fails if any workflow goes back to a
raw `npx playwright install`, if the download stops being bounded and retried,
if apt is ever wrapped in `timeout`, or if a caller's bounded worst case exceeds
its job budget.

## The apt tail, and the .deb cache that removes it (2026-09-30)

Bound/retry stops a slow mirror turning a lane red; it cannot make it fast.
Over 700 consumer jobs (35 runs each):

| phase | median | p90 | max |
|---|---|---|---|
| install step (whole) | 26-27 s | 48-50 s | **1583 s** |
| `apt-get update` | 6 s | 11 s | 28 s |
| apt archive **fetch** | 2 s | 12-15 s | **1558 s** |
| dpkg | 6 s | 14 s | 63 s |
| browser download | 9.5 s | 11 s | 17 s |

Payload: chromium 32-35 MB, firefox 49-52 MB, webkit 114-130 MB. Every install
over 80 s was the archive fetch from azure at ~83-100 KB/s, and they cluster.
One webkit lane fetched 130 MB in 25 min 58 s and failed the host loop at its
40-minute budget (canary PR #3921). Gate wall clock: adamdaniel.ai
225 / 492 / 1662 s (median / p90 / max), jodidaniel.com 166 / 219 / 598 s.

**The design.** The composite restores apt's `.deb`s with `actions/cache`,
copies them into `/var/cache/apt/archives`, then runs the apt phase unchanged.
apt fetches nothing ("Need to get 0 B/32.1 MB") but still verifies each file
against the signed index, so a stale or corrupt entry is re-downloaded, never
installed.

- **Key:** `playwright-apt-debs-v1-<ImageOS>-<engine>-pw<version>-<ImageVersion>`.
  Restore falls back to the newest entry for the same engine + Playwright, then
  the same engine (one image rotation behind left 4.3 MB of 130 MB to fetch).
- **Only the default branch saves** (and `schedule`, which runs only there). A
  PR-scoped entry is invisible to every other PR, and most `cms/*` branches get
  one e2e run, so PR saves would protect nobody while spending ~0.2 GB of the 10
  GB budget each. The saved set is pruned to what was installed.
- **Seeding:** main's loops seed chromium; nothing on main installs firefox or
  webkit. Consumers therefore call **`warm-e2e-apt-cache.yml`** daily (+
  `workflow_dispatch`): one job per engine from `node e2e/ci-matrix.js
  --engines`, `deps-only: "true"`, no tests, no secrets, `contents: read`.
  About 215 MB of cache per consumer.
- **Fail-open:** a miss or a failed restore, seed or save is the pre-cache
  mirror fetch.

**Validated** (adamdaniel.ai run 36762325363, jodidaniel.com run 36763337967):
on a hit the gate was 218 / 249 / 257 s and 165 / 168 / 170 s, against
same-afternoon misses of 434 s and 1486 s. The median barely moves; the tail
disappears.

## Rejected: the official Playwright container (2026-09-30)

`mcr.microsoft.com/playwright` measured 24-40 s (median 27 s) for "Initialize
containers", the same as a healthy install, plus a 956 MB pull as its own tail.
It also lacks ruby, gcc, make, sudo and gh, ships a different Node major, and
renders `${{ github.workspace }}` as the host path, breaking the `SITE_ROOT`
wiring `e2e/loop-site-root-lint.test.js` locks. The `.deb` cache removes the
same tail for far less change.

## Revisited: a 3-way shard of the admin projects only (2026-09-30)

With the apt tail cached, `chromium-desktop-3k` (~151 s of tests) and
`webkit-iphone16` (~150 s) were the whole critical path (last in 31 of 35 and 34
of 35 runs); every public project is ≤ 50 s. Sharding only the admin projects is
14 jobs and adds no dimension to any consumer's required check (still
`e2e / e2e`). Within one admin project tests are of similar weight, apart from
webkit's ~90 s `cms-link-crawler` crawl.

Measured with the cache plus `--shard=i/3` (adamdaniel.ai run 36763299356,
jodidaniel.com run 36764818854):

| | adamdaniel.ai | jodidaniel.com |
|---|---|---|
| gate, 10 jobs | 218 / 249 / 257 s | 165 / 168 / 170 s |
| **gate, 14 jobs** | **158 / 162 / 163 s** | **142 / 189 / 208 s** |
| runner-seconds per run | 1054 → 1357 (+29%) | 910 → 1158 (+27%) |

Shard test counts summed to the unsharded totals. **Why 3, not 2:** a 2-way
split leaves webkit's crawl shard at ~139 s, no better than unsharded. **Why not
the public projects:** they are not the pole, and each shard re-pays the ~45 s
fixed cost. The rule is derived (`isAdminProject` × `ADMIN_SHARDS` in
`e2e/ci-matrix.js`); a shard with no matrix entry fails `ci-matrix.test.js`.

**Re-check before changing it:** if a public project's suite exceeds the
slowest admin shard, more shards buy nothing; if an admin shard exceeds ~100 s
of tests, look at that shard's per-test durations before raising
`ADMIN_SHARDS` to 4.

## The platform's own `fixture-e2e` lane gets the same admin shard (2026-10-22)

`self-fixture-e2e.yml` ran each admin project as one job, and those legs were
the required `fixture-e2e` gate's whole critical path (median 438 s per job).

- **Four `serial` describe groups were un-pinned** (`cms-tags-input.spec.js`,
  `cms-validation-feedback.spec.js`, `cms-mobile-layout.spec.js`'s "mobile
  layout (iPhone 16)", `cms-editorial-workflow.spec.js`'s existing-entry group).
  Each drives the in-browser test-repo backend, seeds its own state and shares
  none, so `serial` only pinned it to one worker. Other `serial` groups were
  not reviewed; most touch decap-server's tree, a Jekyll build or a live PR.
- **The admin legs are three duration-binned jobs** (`ci-matrix.js --shard-specs`, not
  `--shard`), the consumer shape.
  `e2e/self-fixture-e2e.test.js` derives the expected legs from `ADMIN_SHARDS`.
  The proof test is asserted by the one leg whose spec list holds it;
  a proof test in no leg fails every leg.
- **#755's caret diagnostic runs on the unsharded `chromium-desktop-1080` leg**
  of the full fixture, once per run.
- **A green leg uploads no `test-results`** (it halved the artifacts; the HTML
  report has the screenshots). A failed leg still does.

Measured over five attempts of run 39847475147, all green: **critical path
median 283 s vs 438 s (−35%)**; runner time +26% (1242 vs 983 runner-seconds),
the same trade as the consumer matrix. Every attempt ran every test (3k
63 + 64 + 64 = 191, webkit 40 + 39 + 39 = 118). The pole is now
`webkit-iphone16` shard 2/3 (124-213 s of tests), then `chromium-desktop-3k`
2/3 (102-151 s): the "Re-check" rule above applies.

## Admin shards are split by measured duration (2026-11-30)

Supersedes the `--shard` mechanics in the two sections above; the three jobs,
their names and `ADMIN_SHARDS = 3` are unchanged. `--shard=i/N` cuts by test
COUNT in file order, so the admin shards stayed uneven. Summed test seconds per
shard, self-fixture-e2e run 46384868463 (6 workers):

| project | `--shard=i/3` (wall) | duration bins (simulated wall) |
|---|---|---|
| chromium-desktop-3k | 363 / 786 / 672 s (72 / 140 / 127 s) | 606 / 608 / 606 s (~113 s) |
| webkit-iphone16 | 406 / 742 / 284 s (87 / 135 / 59 s) | 500 / 467 / 464 s (~93 s) |

Measured on PR 1147 (test step, slowest leg per project): 146 → 125 s chromium
and 140 → 137 s webkit with the split alone; 113 s and 109 s once the four
heaviest specs stopped booting Decap twice per test (the slowest whole job went
208 → 173 s). The checked-in weights are from that second run.

Four or five count shards only reach ~125 / ~119 s for the slower project. Each
admin job now runs one `npx playwright test --list` of its project, keeps the
spec files holding a test of it (`ci-matrix.js --spec-files`), and runs its bin
of those files (`ci-matrix.js --shard-specs <project> <i>/<n>`): whole files,
heaviest first, each into the lightest bin, ties by name, weights from
`e2e/shard-weights.json`. A file not in it weighs the project's median. An
empty bin skips the run with a notice and stays green, because no file
arguments would run every spec. In `fixture-e2e` the select step writes every
bin (`/tmp/fixture-e2e.log.shards/<i>.txt`), and the proof test belongs to the
bin holding its spec: one `--list` a leg, not three. Both lanes split this way.
A consumer's weights come from the fixture, so a spec only the consumer has
weighs the median.

**Regenerate the weights** when a slow spec is added, moved or sped up, or
when one admin job runs ~20 s longer than its siblings. Download the admin
legs' `fixture-e2e-report-*` artifacts from a green `main` run, then:

```bash
cd e2e && TARGET=prod node ci-matrix.js --weights-from <dir>/*shard*/tmp/fixture-e2e.log.json > shard-weights.json
```

`e2e/ci-matrix.test.js` fails if the bins on the checked-in weights drift more
than 15% apart, or if any spec lands in no bin or in two.

## Mirror-independent apt (2026-10-22)

The `.deb` cache removed the archive fetch, not the `apt-get update` that
`install-deps` runs first. On 2026-10-22 that stalled on an exact cache hit:
cms-platform run 39851509261, job 120078645574 printed `Ign:3 ... noble-updates
InRelease` and nothing more until the 45-minute wall. The image already sets
`Acquire::http(s)::Timeout "15"`, so this was not a silent socket; locally a
header trickle (one byte every 5 s) keeps apt silent past any idle timeout.

**Change 1: install offline on an exact hit.** When the restore's `cache-hit` is
`true` (the primary key; a restore-keys fallback reports `false`):

```
sudo env DEBIAN_FRONTEND=noninteractive \
  apt-get install -y --no-install-recommends --no-download <every cached .deb, by path>
```

then `npx playwright install-deps --dry-run <engine>` must report nothing to
install. Both must succeed; no `apt-get update`, no mirror.

- **By path, not by name.** Measured in `--network none` containers against
  7-week-stale lists: by name exits 100 (chromium and webkit); by path installs
  everything (chromium 109 debs, webkit 387), even with no lists at all, because
  apt reads dependencies from each `.deb` against dpkg's status, which on an
  exact key is the image the set was saved from. The key stays `v1`.
- **The archive dir matters.** With `--no-download` apt takes even a local
  `.deb` from `/var/cache/apt/archives`, so the seed step is required for the
  offline path; a failed seed just falls back.
- **An incomplete set fails cleanly:** exit 100 in planning, nothing installed,
  dpkg lock free, then the online path.
- **Trust:** the files were downloaded and verified by apt on a default-branch
  run, and only the default branch saves.
- **Measured on CI** (run 39868918943): every leg took the offline path; the
  incident leg's install went from 2695 s (cancelled) to 11 s.

**Fallback:** anything else (miss, restore-keys hit, a failed offline install
or dry-run) runs the online path below. If `dpkg --audit` reports anything,
`dpkg --configure -a` runs first. The log names the path: `apt path: offline
(exact cache hit)` or `apt path: online (cache miss | partial cache hit (<key>
...) | offline failed: <reason> | the apt .deb cache is disabled)`.

**Change 2: apt's own idle timeout, as a floor.** The drop-in that sets
`DPkg::Lock::Timeout` also sets `Acquire::http::Timeout "15"` and
`Acquire::https::Timeout "15"`. It is an inactivity timer, so it never abandons
a slow-but-flowing fetch, and apt abandons from inside, so nothing is orphaned
(#210). On GitHub-hosted x64 Ubuntu it changes nothing: the image's
`/etc/apt/apt.conf.d/zz-retries` sorts after this drop-in and already sets the
same timeouts plus `Acquire::Retries "1"` (actions/runner-images#14726,
#14594). That `"1"` is deliberate (apt spends every retry on one URI before
failing over to the next mirror), so **this drop-in does not set Retries**
(lint-locked). The step prints the effective values (`apt-config dump`). It
cannot catch a trickle (any byte resets the timer); change 1 avoids the mirror
on an exact cache hit, and the bounded refresh below covers the online path.

## The mirror-switch freeze: a bounded index refresh (2026-10-28)

The offline path covers an exact hit only. On adamdaniel.ai, 8 lanes in 400
runs (Oct 5-28) ran to GitHub's 360-minute cap in `install-deps (apt)` attempt
1, all the same way: azure timed out, apt switched to the image's next mirror
(`/etc/apt/apt-mirrors.txt`), printed `Get:5 ... noble-security InRelease`, and
froze (actions/runner-images#15040 reports the same). Seven of the eight were
exact hits the offline path now skips.

**The change.** The online path runs its own `apt-get update`, bounded by
`apt-update-timeout-seconds` (60 s, about twice the slowest healthy refresh)
and retried up to `attempts`; before each retry it demotes the first mirror in
`apt-mirrors.txt` to last, so the retry starts on one that answered. It then
installs what `install-deps --dry-run` reports missing with a plain, unbounded
`apt-get install -y --no-install-recommends` and accepts it only if the dry-run
then reports nothing missing. `install-deps` itself runs only if the refresh,
install or check fails. Log: `apt path: online (<reason>), bounded refresh` or
`apt path: online (<reason>), unbounded install-deps after: <why>`.

**Why bounding this apt does not reopen #210:** `apt-get update` holds only
`/var/lib/apt/lists/lock`, never the dpkg lock, and `timeout -k 10` runs under
sudo so apt-get is its direct child (measured: exit 124, no survivors, lock
free). Installs stay unbounded, lint-locked by
`e2e/playwright-install-bounded.test.js`, which also runs the real bash against
stubs. The freeze itself was not reproduced locally; the fix does not depend on
its mechanism.

**Budget:** the refresh adds `attempts × 60 s + backoff` (225 s by default) to
each caller's worst case, which is why `parity-preview.yml` and
`preview-media.yml` pass `final-timeout-seconds: '660'`.

## Rejected: skipping tests per diff

`e2e/select-specs.js` can narrow the suite to a diff's specs; `e2e-tests.yml`
does not use it. The goal is the same coverage faster, and selection adds a
"did the selector miss something?" failure mode.

**Superseded for content pull requests (2026-11-19):** a pull request that
changes CMS content only skips the matrix (each project job decides the route
first and succeeds without running a test), because content cannot break the
machinery the suite tests. Every other pull request runs the full coverage. The
rule and its fail-safe: [`CONTENT-PUBLISH-LATENCY.md`](CONTENT-PUBLISH-LATENCY.md).

## Rejected: generating the matrix from a setup job

The matrix `include` is static, kept equal to `node e2e/ci-matrix.js --matrix`
by `e2e/ci-matrix.test.js`. Emitting it from a setup job
(`fromJSON(needs.setup.outputs...)`) would put a serial job (~30-40 s of
allocation, checkout and Node setup) on the critical path of every run, to
prevent a drift the lint already catches. The static list is also the stronger
guard: removing a project is a deliberate two-file edit, and a one-file mistake
goes red, where a dynamic matrix would silently run less. Revisit only if the
project list starts changing often.

`warm-e2e-apt-cache.yml` does derive its engines from a setup job
(`node e2e/ci-matrix.js --engines`): it is off every critical path, so the
serial job costs nobody a wait.

## Deferred: one detect job for content-only pull requests (2026-12-20)

On the content route every one of the 14 `e2e / project` jobs boots, decides
the route and exits. One job could decide for all of them. The objection above
(a serial job on every run's critical path) can be avoided: run the detect job
only when the head branch starts with `cms/`, let the matrix `needs` it under
`if: always()`, and on any doubt fall back to the in-job routing every job has
today. Other pull requests would pay nothing.

Deferred by the owner on 2026-12-20, because it would barely shorten a
publish. The skipped jobs are rarely the last check to finish: on
jodidaniel.com `site-verify` ends within a second of `e2e / e2e`, and on a
post publish the parity probe ends later than both. Where `e2e / e2e` was
last ([adamdaniel.ai 5874](https://github.com/Adam-S-Daniel/adamdaniel.ai/pull/5874),
a canary whose parity probe ended early), the next required check had
finished 7 s before it, so 7 s is the most a fold could have saved. The slow
publishes that prompted the idea
(about 14% over 5 minutes on jodidaniel.com) came from overlapping test-loop
publishes and have not recurred since the 2026-12-18 loop trims. Numbers:
[`docs/evidence/2026-12-20-git-or-database-publish-wait.md`](evidence/2026-12-20-git-or-database-publish-wait.md).

Take it up if more than 5% of content publishes in a week take over 5 minutes,
or when jodidaniel.com goes live and its owner's edits become real publishes.

## Isolation bugs that parallelism exposed

Running wider surfaced pre-existing test bugs, in layers (CI found the first
round, review of those fixes the second). All are fixed; the guards stay:

| Bug class | Fix and guard |
|---|---|
| Specs sharing one upload basename deleted each other's uploads | per-spec basenames via `e2e/upload-fixture.js` |
| An unbounded crawl on a fixed 30 s budget (`image-alt-text.spec.js`) | budget scales with the URL count, like `cms-link-crawler.spec.js` |
| Concurrent `jekyll build`s fighting over `_site` | `e2e/jekyll-build.js`: cross-process mkdir lock, wait credited back to the test timeout, owner token so only the holder releases, `WAIT_TIMEOUT_MS` > `STALE_MS` so a dead holder's lock gets broken; `e2e/jekyll-build.test.js` (also: no spec builds directly) |
| A spec deleting an upload from the source tree mid-build (`Errno::ENOENT` in another worker's build; 3 of 8 flaky legs, 2026-11) | the five image specs' cleanups run under the same lock, `withBuildLock` in `e2e/jekyll-build.js` |
| Reading a file decap-server has created but not yet filled (once overwrote entries with empty front matter) | poll content via `e2e/fs-poll.js` (`contentOrEmpty()`, `fileReady()`); `e2e/fs-poll-lint.test.js` (AST) |
| An untagged admin spec ran on every public project | `e2e/admin-tag-lint.test.js`: any spec navigating the admin shell needs an `@admin-*` tag |
| A tag contradicting a hand-rolled `project.name` gate, so the spec skipped everywhere | the same lint computes routing from the config's `grep`/`grepInvert` and fails an unsatisfiable gate |
| `cms-page-crud` left an orphaned `<loc>` in the shared sitemap that the alt-text crawl then hit | the spec prunes the sitemap on cleanup |

**Lesson:** a test whose budget doesn't scale with its input, whose fixture is
shared, which drives a shared external tool, which reads a file another process
is writing, or whose tag and gate disagree is a latent flake that parallelism
turns real. A skipped test is invisible in a green run, so that class has to be
a lint.

## The result

On both consumers' v0.1.68-v0.1.70 bump PRs (before the admin shard and `.deb`
cache): adamdaniel.ai **510-740 s → 199-256 s**, jodidaniel.com **376-453 s →
148-210 s**, with the required context unchanged (`e2e / e2e`). Runner time goes
up (~680 → ~1050 runner-seconds on adamdaniel.ai, ~1.5× for ~3× less wall
clock); that trade is deliberate. If runner minutes ever matter more than
latency, the lever is fewer, bigger jobs, not fewer workers.

Quote ranges, not best runs: per-lane install variance and runner allocation
(usually 3-10 s, once 59 s) swing a run by 20% with no regression. For the
current 14-job numbers see
[Revisited](#revisited-a-3-way-shard-of-the-admin-projects-only-2026-09-30).

## Where the remaining time actually goes (and why to stop here)

> **Superseded (2026-09-30)** by [Revisited: a 3-way shard of the admin projects
> only](#revisited-a-3-way-shard-of-the-admin-projects-only-2026-09-30). The
> 2-way and 20-job sharding it priced were never the right comparison.

Facts from that v0.1.70 measurement that still hold:

- **WebKit is slower than Chromium at the same specs** (`webkit-iphone16` 141 s
  of `@admin-read` vs `chromium-desktop-3k` 104 s including every
  `@admin-write`). It is the engine, not the CI design.
- **WebKit's apt half is ~2× Chromium's** (~51 s vs 21-25 s). A *stall* looks
  like 600 s or more, not 51 s.
- **The fixed cost per job is ~42-60 s and mostly irreducible:** checkouts, Node,
  `npm ci`, the install, Ruby/Bundler, artifacts.

## Re-measuring

```bash
# job + step durations for a run
gh api repos/<owner>/<repo>/actions/runs/<run-id>/jobs \
  --jq '.jobs[] | {name, started_at, completed_at, steps: [.steps[] | {name, started_at, completed_at}]}'

# per-test durations for one project job
gh api repos/<owner>/<repo>/actions/jobs/<job-id>/logs | grep -E '✓|✘'

# apt split inside the install step: fetch size and time, and whether the
# .deb cache hit ("Need to get 0 B/<n> MB") or which entry it restored
gh api repos/<owner>/<repo>/actions/jobs/<job-id>/logs \
  | grep -E 'Need to get|Fetched|Cache restored from key|restored \.debs|apt \.deb cache key|apt path:'
```

`gh run rerun <run-id> --job <job-id>` adds a same-commit sample of one job;
`gh run rerun <run-id>` reruns the whole matrix, needed when allocation stagger
is part of what you measure. To try a worker count without a release, pass the
reusable's `workers` input (it overrides every job), e.g. `workers: "2"`. To
change the policy, edit `CI_WORKERS` in `e2e/ci-matrix.js` (locked by
`e2e/ci-matrix.test.js`).

## Operational invariants (moved from AGENTS.md)

- **If you add a project, give it an explicit `use.browserName`** (`engineFor()`
  throws otherwise) and add it to `e2e-tests.yml`'s static matrix; `ci-matrix.test.js`
  says which entry is missing.
- **The required context is the aggregating `e2e` gate job** (`needs: project`,
  `if: always()`, fails on any non-success matrix result), so rulesets name exactly
  `e2e / e2e`. It is that context's only publisher: a docs-only pull request
  reports through the same job (the `paths_ignore` input), not through a stub.
- **Artifacts and failure-comment markers are slot-scoped**
  (`playwright-report-<slot>`, `e2e-failure-summary-<slot>`, where a slot is
  the project or `<project>-shard-<i>-of-<n>`). Jobs sharing either would
  clobber each other.

## node-unit-lints (self-ci)

`self-ci.yml`'s required `node-unit-lints` job runs the harness's pure-fs
`*.test.js` lints (no browser, no build). It sets `PW_PROJECT: chromium-light`
(so the self-heal fetches only chromium) and caches that one browser download,
which `npm ci` with `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1` always leaves missing.

**Four shapes measured** (cms-platform#461, cache in place, 2-3 samples each,
job wall):

| variant | change | run id | job-wall avg |
|---|---|---|---|
| V0 | 2 workers (default) | 36004123542 | 64.0 s |
| **V1** | **`PW_WORKERS: '100%'` (4 workers), chosen** | 36005064648 | **58.7 s** |
| V2 | `PW_WORKERS: '150%'` | 36005428781 | 60.0 s |
| V3 | 3-way `--shard` at 100% behind a gate job | 36006324455 | 61.7 s (52-76 s) |

V1 is fastest and simplest: one job, one env var. V3 lost because each shard
re-pays a ~15-20 s fixed cost and one sample caught a ~36 s allocation stagger
(76 s, worse than V0). `150%` is not carried over from `e2e-tests.yml`: this job
is 2000+ short pure-fs tests with no per-test waiting, a different shape that
needs its own measurement.

V3's gate was proven on real CI before it was discarded: with one shard forced
to fail (run 36007114424), the other shards still ran (`fail-fast: false`) and
the gate reported `node-unit-lints` as `FAILURE`, never `cancelled` or pending.
That gate shape is what `e2e/required-context-cancellable.test.js` requires of
any job publishing a required context.

Re-measure with the commands in [Re-measuring](#re-measuring) against the
`node-unit-lints` job.

### Less repeated work (2026-10-04)

[Issue #462](https://github.com/Adam-S-Daniel/cms-platform/issues/462), shipped
in [PR #609](https://github.com/Adam-S-Daniel/cms-platform/pull/609), cut
repeated child processes and parsing in five lint files
([ci-matrix](../e2e/ci-matrix.test.js),
[scaffold agreement](../e2e/examples-site-scaffold-agreement.test.js),
[gitleaks canary](../e2e/gitleaks-allowlist-canary.test.js),
[repo-settings audit](../e2e/repo-settings-audit.test.js),
[scheduled-run health](../e2e/scheduled-run-health.test.js)) with every
assertion and real CLI invocation kept (an Acorn AST comparison found the same
test registrations and `expect()` sites before and after). Gitleaks invocations
fell 28 → 17, fixture `gh` 47 → 10, matrix/config Node 30 → 10; immutable
parsed inputs are shared per worker.

Measured locally (three runs per side, `/usr/bin/time -v`, CPU = user +
system): the five files' CPU median fell **~62%** (50.6 → 19.3 s). The whole
lane at 4 workers fell ~7% CPU / ~5% wall with overlapping ranges, and at 24
workers both regressed. CI step times (56 s before, 77 s after, on different
full-lane workloads) establish neither a speedup nor a regression; the targeted
CPU cut is the established result.

### act learnings (from this measurement session)

`nektos/act` needs a Docker daemon; that session had none (a broken WSL Docker
Desktop symlink, no podman or similar). What covered the same ground:

1. `actionlint` plus the repo's AST workflow lints
   (`e2e/required-context-cancellable.test.js`, `e2e/engine-scope-lint.test.js`,
   `e2e/workflow-injection-lint.test.js`) on every variant before pushing.
2. `--list --shard=i/N` locally against the job's exact spec list.
3. Dry-running the gate's bash with synthetic `success|failure|cancelled`
   inputs.
4. One real run with a deliberately failing shard, since only GitHub can show
   its own scheduling and status reporting.

The lints caught a real bug: the first V3 draft spliced `${{ matrix.shard }}`
into `run:`, which `e2e/workflow-injection-lint.test.js` rejects categorically.
**Read matrix values back through `env:`** (e.g. `SHARD`, then `"${SHARD}"`),
never interpolated into a `run:` or `with.script` body.

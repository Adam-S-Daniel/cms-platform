# Health-audit close rule: a full clean window, not a later success

**Status:** Accepted, 2026-09-15. Keeps the rule as shipped; changes no code.

## Context

`scheduled-run-health` keeps one tracking issue per repo and closes it only when
its 48h window holds no failing scheduled run, no failing default-branch push
run, no disabled scheduled workflow and no scheduled workflow without a recent
success
([CI-INVARIANTS.md](CI-INVARIANTS.md#silent-failure-alerting-the-scheduled-run-health-audit-v0157-push-lane-279)).
The window is 48h because GitHub starts daily crons hours late, so two
consecutive audits can be about 29h apart.

[skills-evals#150](https://github.com/Adam-S-Daniel/skills-evals/issues/150)
raised the question: its `propagation.yml` went green after a 2026-09-13 re-run,
but the issue could not close before the 09-16 audit because the last failing
push run stayed inside the window. The proposal: count a failure as healthy once
a later successful run of the same type follows it.

## Decision

Keep the rule. A later success does not clear a failure. An issue closes only
when a full window passes with nothing failing, as
[`audit-scheduled-runs.js`](../scripts/audit-scheduled-runs.js) does today.

## Evidence: a 30-day replay against real runs

[`health-audit-close-rule/simulate.py`](health-audit-close-rule/simulate.py)
replays the tracking-issue lifecycle over every scheduled and default-branch
push run of the audit's callers, 2026-08-16 to 2026-09-15; the data is
[`runs.json`](health-audit-close-rule/runs.json) beside it. One simulated audit
per day, at 13:00 and again at 15:30 UTC (real audits that week started
12:23-15:16 UTC). Callers came from `gh repo list` for both owners plus the
contents API, not local clones. Under the current rule the replay reproduces
skills-evals#150's real history (filed 09-09, open through 09-15); `simulate.py`
exits 0 only when that trace and the totals it checks (13, 13 and 28 at 13:00
below, and 0 for "report all") match.

A **lane** is one workflow file plus one event. Rules compared:

- **Today:** close when the window holds no failure.
- **Naive:** as today, but also close when every failing lane's latest run
  succeeded.
- **Recovery hides:** drop a failure from the findings once its lane's latest
  run succeeded (**two in a row**: the last two runs must succeed).
- **Report all, close on recovery:** report every failure as today; close when
  every failing lane has recovered, keeping reported run ids across a close
  (**two in a row**: two successes required).

Totals across the nine public callers (2,846 scheduled and 2,479 push runs):

| Rule | Audit at | Issues filed | Of those, opened and closed in one audit | Median hours, last failure → close | Failures never reported |
|---|---|---|---|---|---|
| Today | 13:00 | 13 | — | 55.0 | 0 |
| Today | 15:30 | 13 | — | 56.4 | 0 |
| Naive | 13:00 | 19 | — | — | — |
| Recovery hides | 13:00 | 13 | 0 | 30.7 | 28 |
| Recovery hides | 15:30 | 11 | 0 | 32.6 | 31 |
| Recovery hides, two in a row | 13:00 | 14 | — | — | 13 † |
| Report all, close on recovery | 13:00 | 16 | 3 | 29.0 | 0 |
| Report all, close on recovery | 15:30 | 15 | 4 | 29.1 | 0 |
| Report all, two in a row | 13:00 | 15 | 1 | 54.1 | 0 |

† 20 counted, less the 7 failures that fell in no audit window. Those 7 (five
before the first window, two too late for any audit) are excluded from every
count.

The 28 failures "recovery hides" never reports (13:00 audit) were mostly brief
push failures that went green within minutes to hours: 14 `ci.yml` on
_agent-guidance, 8 on adamdaniel.ai (five `secrets-scan.yml` from #279's
incident, three `cms-automerge-nudge.yml`), 4 `propagation.yml` on skills-evals
(two red about 11 hours; two the 09-13 failures #150 did report), 1 on
jodidaniel.com, 1 on cms-platform. `simulate.py` prints the per-repo breakdown.

### The incident that created the push lane

#279's incident is in the data: `secrets-scan.yml` failed on eight consecutive
pushes to adamdaniel.ai's `main`, 12:27-13:56Z on 2026-08-19, green at 15:02Z
(runs 32252738313, 32253734806, 32254971677, 32256172165, 32256735954,
32257234621, 32257724431, 32260987609). "Recovery hides" reports 3 of 8 with a
13:00 audit and **none** with a 15:30 audit (the first audit to see the failures
already sees the recovery). Both "report all" rules report 8 of 8.

## Consequences

- **Issues stay open longer**: median close 55h after the last failure, against
  29-31h under the recovery rules (#150 closes 09-16 instead of 09-14).
- **Nothing is hidden**, however quickly a lane recovered.
- **Audit start time does not change what is reported.**
- **No new code** goes into a silent-failure detector.

## Alternatives considered

- **Naive** files duplicates: `findTrackingIssue` reads only open issues, so
  the audit after a recovery close sees the same failures, finds no open issue,
  and files again (19 issues against 13; #150 would have closed 09-14 and
  reopened 09-15).
- **Recovery hides** closes a day sooner but never reports 28 (13:00) or 31
  (15:30) failures, including some or all of #279's incident. Rejected: what it
  reports depends on cron lag, the effect the 48h window exists to remove.
  **Two in a row** still hides 13 and files 14.
- **Report all, close on recovery** is the strongest alternative, not adopted.
  It files 16 (3 opened and closed in one audit), closes after a median 29h,
  and hides nothing. Adopting it would need:
  - reported run ids read from recently closed tracking issues too;
  - a success counted only when the failed jobs actually ran and passed (some
    workflows end `success` having done nothing: `repo-settings-apply.yml`
    without credentials skips every apply job);
  - #258's rule that an unknown answer never closes, and #313's check still
    blocking the close;
  - new close-comment wording ("a full window passed clean" would be false).

  It also stops re-filing an issue closed by hand while failures remain in the
  window. Requiring two successes wipes out its gain (54.1h).
- **A shorter window** brings back the blind gap between late daily audits.

## If you revisit this

- **A lane is the workflow file AND the event.** A green push proves nothing
  about a red scheduled run (skills-evals' `propagation.yml` treats the Tier-3
  verdict as advisory on push, fatal on schedule).
- **Re-run the replay first:** delete `runs.json` to fetch fresh data, then
  `python3 docs/health-audit-close-rule/simulate.py` (exit 0 = its checks
  passed).
- **The runs-list API caps each query at 1,000 results** even when
  `total_count` says more, so the fetch splits its date range. The audit pages
  at most 1,000 runs per 48h window, far above the busiest repo's volume.
- **A change reaches only callers that get bumped** (#424).

## Limits of the replay

- One audit per day at a fixed time; real audits start at varying times.
- Neither runner-starvation suppression nor #313's check is simulated.
- Every caller is treated as having the push lane for the whole period.
- One private caller is left out of the published data; that changes no issue
  count, close time or hidden-failure count.

## References

- [skills-evals#150](https://github.com/Adam-S-Daniel/skills-evals/issues/150)
  and its
  [root-cause comment](https://github.com/Adam-S-Daniel/skills-evals/issues/150#issuecomment-5684230930)
- #279 (push lane), #258 (an unknown answer never closes), #313 (no-recent-success
  check), #283 and #424 (bumping callers)

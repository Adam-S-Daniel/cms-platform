# Contributing to cms-platform

What "done" means here, the lanes that gate a merge, the stable-release gate, how a
workflow gets added, and the house rule for writing a lint. AGENTS.md carries the
imperatives; this page carries the method behind them.

Contents:

- [Definition of done (non-trivial changes)](#definition-of-done-non-trivial-changes)
- [Self-CI lanes](#self-ci-lanes)
- [Releases: the review stamp and the candidate gate](#releases-the-review-stamp-and-the-candidate-gate)
- [Adding / porting a workflow](#adding--porting-a-workflow)
- [Code-shape lints parse an AST, never a regex](#code-shape-lints-parse-an-ast-never-a-regex)

## Definition of done (non-trivial changes)

Green unit lints are **NOT** "done" for a non-trivial change to this platform or a
consumer: they routinely ship a LIVE regression (Decap UI drift, the deploy chain, dialog
handling; e.g. a double-`dialog.accept()` crash no lint or review caught). Done also
requires:

1. **Drive the prod-mutate loop to GREEN.** Dispatch `cms-publish-loop-prod.yml` (plus
   `cms-media-roundtrip.yml` where relevant) on the affected site and iterate until a run
   succeeds end to end (create → reflect → delete → 404). The live loop is the real
   acceptance test.
2. **Every workflow in ALL THREE repos** (`cms-platform`, `adamdaniel.ai`,
   `jodidaniel.com`) has a run after the last substantive push and its latest run
   SUCCEEDED. Loop-canary churn, cleanup/auto-merge bot PRs, the `platform-bump` PR and
   auto-docs regen don't move that reference point. Survey: `gh api
   repos/<r>/actions/workflows`, then each workflow's latest `main` run against HEAD.
   - **In `cms-platform` itself, most workflows are `workflow_call`-only reusables**:
     they never run standalone ("no main run" is expected). The platform's bar is **Self
     CI green on HEAD** (plus Cut release / Dependabot).
   - **A skipped loop run is green but NOT a validation.** On a bump-only push the
     recursion gate runs only the host loop (after the bump's deploy) and skips the
     others; watch that host run finish, and drive any other loop the change touches
     by `workflow_dispatch`, confirming the heavy job ran. The host loop skips too when
     no platform file between the old and new `platform_ref` is on the publish path
     (`e2e/publish-path.js`), and a scheduled run skips when the same loop passed on
     the same code in the last 24 hours (`e2e/loop-recent-green.js`). Before
     dispatching a loop by hand, check its last green run (`docs/OPERATIONS.md`, "Site
     bumps wait for a quiet pipe").
   - **PR-triggered workflows** (`parity`, `preview-media`, `e2e`, `visual-regression`,
     the preview-env loops) last ran on a PR head; a green run on the last real PR
     counts.
   - **`startup_failure` or an old failed manual dispatch is a RED latest run**:
     re-dispatch on HEAD (preview-env loops need a live `preview-pr<N>` target).
3. **No OPTIONAL check may fail either**: drive `UNSTABLE` to clean. A genuine
   user-credential or go-live blocker (jodidaniel `CMS_E2E_PAT`, jodidaniel #26) is
   surfaced explicitly, never left silently red.

Apply this after the consumer bump (part of the `platform-release-and-bump` flow).

### Delegated mechanical work is done when a VERIFIER exits 0

From the v0.1.76 consumer bump, delegated to subagents whose spec ended in "run the
gate", which neither ran:

- **Done means an exit code, not prose.** Name the exact verifier command in the spec
  and require its exit code in the report.
- **A subagent that cannot run the verifier reports BLOCKED.** Partial work described as
  progress is the failure mode (one agent stopped at 3 of 5 edit categories, leaving 58
  stale refs, and its report read as near-done).
- **A count that disagrees with the spec is STOP-AND-REPORT**, never "counting variance".
- **Prefer a verifier that cannot silently degrade.** `check-platform-pin-consistency.js`
  once dropped from 96 checks to 61 without a canonical set and still printed "Pins are
  consistent"; hence `--require-canonical`, which the `platform-pin-consistency`
  reusable passes.

For a consumer pin bump the verifier is **`scripts/verify-consumer-pins.sh`** (run from
the consumer root; `--platform-dir <path>` when the platform tree is elsewhere).

## Self-CI lanes

`.github/workflows/self-ci.yml` is this repo's merge gate. It runs six fast lanes on
`pull_request` and `push` to `main`, all hard-fail and REQUIRED:

1. **actionlint** over `.github/workflows/*.yml` (pinned binary).
2. **ruby-theme-specs**: `theme/spec/*_test.rb`, each with plain `ruby`, no bundle. The
   lane installs `liquid` 4.0.4, `jekyll` 4.4.1, `jekyll-sitemap` 1.4.0 and
   `jekyll-seo-tag` 2.9.1 (the gemspec floor), and `sanitize` 7.0.2 with `nokogiri`
   1.19.7 (the gemspec's exact pins), for real renders and
   [the fixture exclusion build regression](../theme/spec/exclude_e2e_posts_build_test.rb).
3. **node-unit-lints**: the pure-fs `e2e/*.test.js` lints, chosen by a DENY list of
   build-/repo-dependent specs (a new pure-fs lint is picked up automatically), run with
   `TARGET=prod` + `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`.
4. **plugin-validate**: `claude plugin validate .`, NON-STRICT deliberately: the
   `_agent-guidance`-managed root `CLAUDE.md` emits a permanent warning that `--strict`
   would fail on, and that file must stay.
5. **cfn-lint** over the CloudFormation templates; version pinned so a new upstream rule
   arrives only by a deliberate bump; every listed template must exist (#525).
6. **python-unit-tests**:
   `python3 -m pytest scripts/media_discovery scripts/cross_post scripts/skill_gates scripts/past_events scripts/media_archive_capture oauth-proxy -q`
   (#525). On a PR touching `skills/`, `docs/skill-impact.md` or `scripts/skill_gates/`
   (an in-job salience step; the job always reports) it then runs
   `scripts/skill_gates/check_skill_gates.py --base HEAD^1 --head HEAD` on the merge
   commit; rules in `docs/skill-impact.md`'s header. A finding fails the job, as does a
   check that could not run (an unreadable census stays a warning; #946). Locally:
   `python3 scripts/skill_gates/check_skill_gates.py --base origin/main --head HEAD`
   (`--warn-only` always exits 0).

A pull request always runs every lane. On a `push` to `main`, five lanes (all but
**node-unit-lints**, whose lints read the whole tree) skip their steps in-job when
`before..after` changes nothing they read, and still report success:
`scripts/self-ci-push-salience.sh` holds each lane's path list, and every doubt (an
unknown lane, a missing or all-zero SHA, a failed or empty diff) runs the lane. Tests:
`e2e/self-ci-push-salience.test.js`.

Three sibling workflows also report required checks on a plain PR:

- **`self-secrets-scan.yml`** (#126) dogfoods the `secrets-scan.yml` reusable: gitleaks
  over the PR diff, incrementally on `push` to `main`, and full history weekly. Context
  `scan / scan`.
- **`self-fixture-e2e.yml`** (#527) is the platform's own BROWSER lane, kept out of
  `self-ci.yml`. It runs the harness inside `e2e/fixture-site` (whose Gemfile pins the
  theme by local path, so the working tree's theme is built), installs gems frozen from
  each fixture's COMMITTED `Gemfile.lock`, and runs every `@lane: local` spec on eight
  legs, each behind a `timeout-minutes` wall:
  - the admin projects `chromium-desktop-3k` and `webkit-iphone16` on
    `e2e/fixture-site`, three `--shard` legs each (`docs/E2E-PARALLELISM.md`);
  - `chromium-desktop-1080` on `e2e/fixture-site` (`/` on the theme layout) and on
    `e2e/fixture-site-singlepage` (`/` on its own `_layouts/home.html`, jodidaniel.com's
    shape), since #702 (public theme specs once first ran on a consumer bump and broke
    jodidaniel.com#351).

  `@lane: real` specs are excluded (`admin-bundle-parity.spec.js` fetches production).
  Each leg fails unless its named proof test PASSED (the archived-PDF test in
  `cms-editorial-workflow.spec.js` on admin legs, asserted by the one shard listing it;
  on public legs, a public test that runs only where that leg's `/` shape holds),
  so a future skip cannot read green. A leg stops at its tenth failed test
  (`--max-failures=10`, counted after the retry, so only an already-red leg is cut
  short): the tests it did not reach show as skipped, and the fix-and-push loop for a
  broadly broken admin is about 8 minutes, not 21. A public spec that cannot hold on a fixture skips
  on a predicate from the site's source (`e2e/site-capabilities.js`), never on the
  fixture's name. An early salience step succeeds without work on a PR (`base...head`)
  or a push to `main` (`before..after`) touching only `docs/`, `infrastructure/`,
  `oauth-proxy/`, `scripts/cross_post/`, `scripts/media_discovery/`,
  `scripts/skill_gates/`, `.githooks/`, `skills.lock`, `LICENSE` or `*.md` outside the
  fixtures; an empty, all-zero or failed diff runs the suite. The REQUIRED
  context is the `fixture-e2e` gate (`needs:` + `if: always()`, no wall), red unless
  every leg succeeded. No secrets, no production site, but it needs the public internet
  (npm, rubygems, the Ubuntu archive). **A change to the
  theme gemspec's dependencies must re-lock both fixtures' `Gemfile.lock`** (`bundle
  lock` in each) in the same PR, or the frozen install fails. The full browser matrix
  (every project) runs only in CONSUMER e2e.
- **`self-release-review-gate.yml`** (#526): below.

**The ten REQUIRED contexts** are `repo-settings.yml`'s
`ruleset_library.platform-main.rules[required_status_checks]`: the six self-CI job ids,
`scan / scan`, `fixture-e2e`, `release-review-gate` and `agent-checks` (the fleet-synced
`agent-checks.yml`).
`e2e/ruleset-context-publishable.test.js` checks each is reported on EVERY PR to `main`
(no `paths:`, no job-level `if:`, no `continue-on-error`) and that every PR-time job is
required or listed with its reason in `NOT_REQUIRED_PR_JOBS`;
`e2e/required-context-cancellable.test.js` checks none can end `cancelled`. So a new
PR-time job fails CI until it is required or exempted. Take a new context's string from
the check run GitHub reports on a real PR, not from the YAML.

## Releases: the review stamp and the candidate gate

### The independent review stamp (`release-review-gate`)

`self-release-review-gate.yml` (#526 criterion 3; owner decision 2026-10-05) gates a
**release-bearing PR**: one whose `plugin.json` or `.claude-plugin/plugin.json` `version`
differs from the merge base (every stable release needs one; `release.yml` refuses a
stable tag disagreeing with the manifests), or whose head branch is `release/*`. A
prerelease is cut from `main` with no PR and is not gated. Such a PR is red until its
body carries, on a line of its own:

```text
Independent review: CLEAN at <the PR's current head sha, all 40 characters>
```

(`gh pr view <n> --json headRefOid --jq .headRefOid` prints it.) A reviewer independent
of the author writes it after reviewing that head; the check cannot verify who.

- A 7+ character prefix is NOT accepted (an abbreviated SHA is what a hurried reviewer
  copies). A stamp quoted (`>`), fenced, in an HTML comment or indented as code does not
  count. Any push makes it stale.
- Every other PR gets success. It fires on `edited` (unlike every other PR workflow
  here, #222) because the stamp is a body edit; it reads the body from
  `$GITHUB_EVENT_PATH` and the manifests through the API, and fails closed when a read
  fails.
- Logic: `scripts/release-review-gate.js`, locked by `e2e/self-release-review-gate.test.js`.

### The stable-release candidate gate

A stable tag also requires both consumers' results against the exact candidate
commit, via [`scripts/release-candidate-gate.js`](../scripts/release-candidate-gate.js)
in [`release.yml`](../.github/workflows/release.yml). Production pins stay on the
current stable release while candidates run. Prereleases bypass it and stay out of
`releases/latest` and the automatic fanout.

**The usual path is one dispatch** from the merged, reviewed release PR (#898):

```bash
gh workflow run release.yml -R Adam-S-Daniel/cms-platform --ref main -f version=vX.Y.Z
```

With both candidate PR inputs empty and `prerelease` off, `release.yml`:

1. refuses unless the ref is `main`, both manifests declare `vX.Y.Z`, and no such release
   exists;
2. calls `release-candidates.yml` as a reusable (`chained: true`) to open or re-pin both
   drafts at the dispatched commit;
3. runs `wait-for-candidates`
   ([`scripts/release-candidate-wait.js`](../scripts/release-candidate-wait.js)): it polls
   each draft's head checks every 20 seconds and runs the gate once they have completed or one failed. It
   stops at the first refusal waiting cannot change (a failed, cancelled, skipped or
   neutral result, or a pin/revision problem), naming each context with its PR and job
   link; it keeps waiting only on missing or running results, for up to 90 minutes, then
   runs the gate once more. While the gate's verdict is pending on a context not yet
   posted, it re-runs the gate only when a poll sees the heads' check runs or statuses
   change, or every five minutes. Worst case (a required context that never posts) is
   about 1,950 reads/hour on each consumer's `BUMP_DISPATCH_*` token: ~540 from polls
   plus ~12 gate runs of ~117 reads, inside a 5,000/hour limit even when both tokens
   share one, so the wait ends at 90 minutes naming the context. Report: the `release-candidate-wait-results` artifact;
4. only then runs the `release` job with the two draft numbers: the gate, the
   `release-candidate-results` artifact, the tag, the GitHub Release and the
   `platform-bump` fanout. Every job before `release` has `contents: read`.

To re-run after a failure, fix the consumer and dispatch again; the drafts are re-pinned
in place. The review stamp is still a human or independent-agent step before dispatch.

**The drafts alone:** `gh workflow run release-candidates.yml -R Adam-S-Daniel/cms-platform --ref main`.
[`release-candidates.yml`](../.github/workflows/release-candidates.yml) refuses any ref
but `main`, then dispatches each consumer's `platform-bump` with `candidate_sha` set to
the dispatched commit, using the `BUMP_DISPATCH_*` credentials (a missing one fails the
run). Candidate mode makes the same atomic bump as a normal one, to that commit
(pins, `platform.lock`, Gemfile `ref:` and lock, seeding, retiring and reconciliation
against `examples/site` at that commit), force-pushes
`candidate/v<plugin.json version at that commit>`, and opens a draft titled
`Release candidate: cms-platform vX.Y.Z (do not merge)`.

- An already-open draft is re-pinned by the push, a comment records the new SHA, the
  body is not edited (#222), and it is put back to draft if marked ready.
- Candidate mode never enables auto-merge, labels or closes another PR. The consumer's
  next stable bump closes every open `candidate/vX.Y.Z` draft at or below its target
  (deleting the branch) and leaves newer ones.
- The workflow waits up to 10 minutes for each consumer's draft whose `platform.lock`
  names the commit, and its summary lists both PRs and the exact `release.yml` dispatch
  line. It does not wait for the consumers' checks.

**What a candidate draft is**, whether automated or hand-built: an open **draft** PR into
`main` in each repo bound to `consumer-main` in [`repo-settings.yml`](../repo-settings.yml),
never merged, with `platform.lock`, every platform `uses:@` and `platform_ref:` pinned to
the full platform `main` SHA, and the theme gem's `Gemfile` option `ref: "<full SHA>"`
(not `tag:`) with `Gemfile.lock`'s platform GIT source carrying `ref:` and `revision:`
equal to it. [`scripts/rewrite-platform-pins.js`](../scripts/rewrite-platform-pins.js)
writes that shape when `--to` is a full 40-hex SHA (and `tag:` again for a release tag).
Each consumer's e2e caller runs `target: local` with `browser: all` on the candidate's
harness; a green platform fixture run substitutes for neither consumer. Wait for the
consumer PR checks, including any regression review, to succeed.

**The hand-numbered path** still works: dispatch the stable release from the same `main`
revision with `candidate_adamdaniel_ai_pr` and `candidate_jodidaniel_com_pr` set; the
one-dispatch jobs are skipped. Setting only one fails the gate.

**What the gate checks.** It reads immutable consumer heads, validates every platform pin,
and requires success for the union of manifest and live required contexts plus every
candidate e2e matrix work job and site-verifier work job.

- It reads check runs and legacy statuses, follows pagination, honors required App
  bindings, and refuses missing, pending, failed, cancelled, neutral or skipped results.
- Work results must come from GitHub Actions with the Playwright test step succeeded; a
  consumer with a verifier also needs successful build and verifier steps (the
  documented no-verifier case is allowed). Optional actuator skips pass; optional failed
  or cancelled results do not.
- Candidate heads and production revisions are re-read before promotion. Production
  Gemfile, lockfile and workflow pins must agree with the old production reference; a
  production pin already at the candidate fails. Unreadable or malformed API data fails
  closed.
- A sanitized `release-candidate-results` artifact records the revisions and passing
  contexts before tagging; a failed gate blocks the tag and the fanout.
- It validates both consumers at once, with at most eight reads in flight: ~240 GETs
  (every workflow file at both revisions, every work job) took 46-95 s one at a time
  and run twice per one-dispatch release. The final re-read of both heads and both
  `main`s still starts only after both consumers have been validated.

**Credentials.** `BUMP_DISPATCH_ADAMDANIEL_AI` and `BUMP_DISPATCH_JODIDANIEL_COM` need
Contents, Pull requests and Checks read on their consumer, plus Actions read/write for
dispatch and job-step validation. Without one, the gate tries the workflow token's read
access; an authorization failure blocks promotion without exposing API bodies. Verify
access operationally: mocked tests alone don't establish it.

If platform `main` moves before dispatch, re-pin both drafts (re-run
`release-candidates.yml` once both consumers have candidate mode) and collect fresh results. After promotion, normal
`platform-bump` PRs adopt the stable tag; the drafts stay unmerged.

**Bootstrap.** A consumer accepts `candidate_sha` only once its pinned `platform-bump.yml`
caller declares and forwards it and the reusable it pins has candidate mode. Because
callers pin a release tag, the first stable release after candidate mode lands needs
hand-built drafts carrying the caller's new `candidate_sha` input and `with:` line from
`examples/site` (pin-consistency compares `with:` keys with the template at the pinned
ref). That release's bump PRs need no hand edit:
[`scripts/reconcile-caller-secrets.js`](../scripts/reconcile-caller-secrets.js) adds and
drops each caller's dictated `with:` keys and `workflow_dispatch` inputs beside its
`secrets:` map.

Locked by [`e2e/release-candidate-gate.test.js`](../e2e/release-candidate-gate.test.js)
(gate matrices, workflow order, the wait script; a platform meta spec in node-unit-lints)
and [`e2e/release-candidates.test.js`](../e2e/release-candidates.test.js) (the
one-dispatch chaining).

### Remediation tracker reconciliation (2026-10-07)

[The umbrella #523](https://github.com/Adam-S-Daniel/cms-platform/issues/523) stays open,
but its unchecked boxes are not a completion record: every child the 2026-10-07 review
found open in this repo (#526, #529, #540, #541, and #524 below) has since closed; the
bot-closure investigation is tracked in
[_agent-guidance#227](https://github.com/Adam-S-Daniel/_agent-guidance/issues/227). Do not reopen a
source fix solely because an umbrella box is unchecked. The OAuth row as recorded then:

| Child (as recorded 2026-10-07) | Shipped work and remaining evidence |
|---|---|
| [Preview OAuth sign-in (#524)](https://github.com/Adam-S-Daniel/cms-platform/issues/524) | [The deploy warning and explicit preview opt-out merged](https://github.com/Adam-S-Daniel/cms-platform/pull/560). Local allowlist configuration, the live proxy build, and production/preview sign-in on both consumers still need verification. A platform release does not deploy the proxy. |

## Adding / porting a workflow

Make it `on: workflow_call` with site identity as `inputs`/`secrets`; keep
`github.repository`/`context.repo` (already portable). The site's `on:` trigger,
`paths-ignore` and `run-name` live in a **thin caller** under
`examples/site/.github/workflows/`. Platform scripts are checked out into `.cms-platform/`
(a dot-dir Jekyll ignores) at `inputs.platform_ref` and run from there (see
`deploy-preview.yml`).

## Most scripts cannot share a module

Many `scripts/*.js` reach the runner as ONE file: `platform-bump.yml` fetches
them with `gh api .../contents/scripts/<name>`, and other workflows
sparse-check-out a single path. A `require("./lib/...")` in one of those fails
at run time, on a consumer, with nothing red here. So each keeps its own
`loadYaml` and argument helpers; that repetition is deliberate.

Before extracting anything shared, find how every script involved is delivered:

```bash
grep -rn "contents/scripts/\|sparse-checkout" -A4 .github/workflows
```

Only scripts that all run from a full checkout may share a file. Test-side
helpers are different: `e2e/` always ships whole, so lints share
`e2e/test-support.js`, `e2e/spec-ast.js` and `e2e/workflow-yaml-utils.js`.

## Code-shape lints parse an AST, never a regex

The fleet guidance carries the general rule; this is this repo's implementation. Parse JS
with `e2e/spec-ast.js` (acorn + acorn-walk): `analyzeSpec(src)` returns a fact bag
(string VALUES with `${…}` placeholders, call names and args, identifiers, requires,
Program-level `test()` blocks), and a detector matches those facts, not raw text.
`e2e/workflow-yaml-utils.js` does the same for workflow YAML with the `yaml` parser. The
guard-registry detector (`e2e/base-collections-guard-registry.test.js`) and
`platformMetaSpecs()` are AST-based; any NEW code-shape lint must be too. Regex stays fine
for lexical concerns (a version string, a leaf token's content).

**A lint that forbids a token must not read comments.** The first #329 `position: fixed`
lint was a regex and red-failed the fixed file, whose comment explains the defect. It now
walks the AST (string literals and style writes only): `e2e/admin-329-shims.test.js`; see
`docs/PUBLISHING-UX.md` §2.3.

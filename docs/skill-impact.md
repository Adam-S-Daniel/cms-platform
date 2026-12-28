# skill-impact.md — the cms-platform bundle's skill-change audit trail

Every change to a skill under `skills/` (the `cms-platform` bundle) gets an
entry here — creations, edits, renames, removals, and **rejected proposals**.
The rejected ones are the reason the file exists: git history records what
landed, but nothing records what was tried and turned down, so the next
session re-derives and re-proposes it. An approach already ruled out is the
expensive thing to lose. (Convention defined in skills-evals' `DESIGN.md`,
"Scaling to the registry", and copied from adam-agentskills'
`docs/skill-impact.md`; the underlying evidence — a proposal audit trail is
what stops failed abstractions being re-proposed — is WikiSkill,
arXiv:2608.27454.)

What this file is NOT for: harness, hook, CI, lock or docs changes — only
skill content. Entries append in the same PR as the change, newest first.

A SKILL.md edit moves that skill's digest, so every consumer's `skills.lock`
pin of this bundle goes stale until the consumer re-pins; that re-pin is the
consumer's step, not the editing PR's.

## Entry format

```
## YYYY-MM-DD — <bundle>/<skill> — <create|edit|rename|remove|rejected>
- Motivation: one line — the incident, pattern, or issue that prompted it
- Change: one line — what changed (PR #NNN)
- Eval: the eval evidence the gates below ask for, in one of the forms below
- Outcome: merged YYYY-MM-DD, or rejected YYYY-MM-DD, or pending merge — one
  line why. The full proposal survives in the closed PR; link it rather than
  pasting it.
```

A wording fix takes the **light entry** instead: the heading, a Change line
and a `wording-only` Eval line, with no run and no Motivation or Outcome line:

```
## YYYY-MM-DD — <bundle>/<skill> — edit
- Change: one line — what was reworded (PR #NNN)
- Eval: wording-only: one line — why no rule, command or trigger changed
```

`<bundle>` is `cms-platform`. An entry covering several skills names each one,
comma-separated (`cms-platform/a, b`); an aggregate such as `(13 skills)` is a
valid heading but names no skill, so it satisfies no gate.

The Eval line's accepted forms:

- **a run**: the pass counts (`21/21`) or the skills-evals routine run id
  (`20261026T211234Z-1b7681`) of an eval run against this change;
- **`exempt (DESIGN.md non-coverage table)`**: only for a skill the
  skills-evals coverage census lists as `skipped`;
- **a first fixture**: a link to the skills-evals pull request adding
  `evals/<skill>/`, only for a skill the census lists as `gap` (no fixture
  yet). `none — no eval exists yet` is not accepted: add the first fixture;
- **a green graduation arm**, for a `create`: `with_skill X/Y, without_skill
  A/B` with X > 0 and X/Y >= A/B, plus the run id or a results link;
- **`wording-only: <why>`**, for an `edit` of any census status: a typo, a
  rephrase, a corrected pointer or a fixed link that changes no rule, command
  or trigger. The line must START with `wording-only`. The check measures the
  claim: the SKILL.md's frontmatter (`name`, `description`) must parse to the
  same value before and after, and the edit may add plus delete at most 20
  lines of that SKILL.md. An edit outside those bounds needs one of the forms
  above. Owner decision 2026-11-17
  ([#946](https://github.com/Adam-S-Daniel/cms-platform/issues/946)): a
  wording-only edit does not need a recorded run. It still moves the skill's
  digest, so the skill's eval evidence starts over and consumers re-pin; a
  skill whose evals look good gets wording changes only as correctness fixes
  ([_agent-guidance ADR 0033](https://github.com/Adam-S-Daniel/_agent-guidance/blob/main/docs/decisions/0033-audits-leave-eval-protected-subjects-alone-except-for-correctness.md)).

A line that negates its own evidence (`not run`, `not yet run (target 8/8)`,
`skipped, previous 21/21`, `not exempt`, `outstanding`) shows no run.

Rules:

- **A rejected proposal is the highest-value entry.** Record it even when it
  feels like noise — especially then.
- **Graduation gate.** A new skill (`skills/<skill>/SKILL.md` added) needs a
  `create` entry whose Eval line shows a green graduation arm.
- **Touch gate.** An edited SKILL.md needs a new entry naming the skill (any
  kind but `rejected`). A `wording-only` light entry within its bounds is
  enough at any census status. Otherwise what its Eval line must show depends
  on the census:
  `covered` — a run; `skipped` — a run or `exempt`; `gap` — a run or the first
  fixture.
- **Removal.** A removed skill needs a `remove` entry.
- **Rename.** A renamed skill directory is a new skill and a removed one: a
  `create` entry for the new name (with its graduation arm) plus a `remove`
  entry for the old name.
- **Append-only.** A wrong entry gets a correcting entry, not an edit. That
  includes a later eval result and an Outcome update (`pending merge` to
  `merged`): each is a NEW entry, never an edit of the old one.
- **Checked on every PR** that changes `skills/` or this file, by
  `scripts/skill_gates/check_skill_gates.py` in self-CI's python-unit-tests
  job. It is enforcing since #946: a finding fails the job. It does not
  dispatch an eval, it reads the Eval line. When the census cannot be read, an
  edit whose Eval line shows nothing is a warning, not a failure.
- **This repo is public and scanned.** Nothing sensitive in an entry, ever;
  a sensitive rejection is recorded by PR link alone.

Entries before 2026-10-04 predate this file and live only in git history —
no backfill is planned; the file adds the fields git does not capture.

---

## 2026-12-28 — cms-platform/code-quality — edit
- Motivation: the 2026-12-28 prompt audit found that the description and banner promised rule relaxations and a toolchain table the file does not have, and named tools nothing here runs (Bandit, mypy, yamllint, markdownlint)
- Change: the description and banner say what `scripts/lint-staged.sh` runs and what CI gates; step 4 of adding a linter names that list and AGENTS.md "Self-CI lanes" (PR #1411)
- Eval: local exhibit (not badge input), 1 trial per arm, skills-evals `evals/code-quality` at 3b1478f6, Claude Code 2.1.358, claude-sonnet-5-6, skill text from commit ecfff4c2: with_skill objective 9/9, without_skill objective 8/9 (`workflows-unchanged` failed); no judge score, because the harness skips the judge when with_skill passes more checks. A first attempt's with_skill arm was voided by the harness (`agent_wrote_agent_config`: files under `~/.claude/plugins` changed during the trial), so both arms were run again
- Outcome: pending merge

---

## 2026-12-28 — cms-platform/admin-config-render, browser-testing, editorial-label-audit, platform-release-and-bump, post-failure-comment — edit
- Change: corrected stale facts found by the 2026-12-28 prompt audit: the media and host loops run weekly, the label audit and `canary-prod` crons live in the site's `scheduler.yml`, the fanout list gains `feed.xml` and `e2e-tests.yml`, the config line count is gone, and the bump credential is described as it is now (PR from branch `claude/project-thread-vglrad`)
- Eval: wording-only: each edit corrects a fact or pointer; no rule, command or trigger changed, and the frontmatter is untouched

---

## 2026-12-25 — cms-platform/cms-stuck-pr-triage — remove
- Motivation: its skills-evals verdict is `retire` (no benefit in any cell with headroom; no recorded local use in the four weeks before the verdict), filed as https://github.com/Adam-S-Daniel/skills-evals/issues/1513.
- Change: the skill directory is deleted; its diagnosis procedure and symptom strings move to `docs/STUCK-PR-TRIAGE.md`, and the pointers to the skill follow (PR #1401).
- Eval: https://github.com/Adam-S-Daniel/skills-evals/issues/1513 (verdict `retire`).
- Outcome: pending merge. Reverting the merge restores the skill.

## 2026-12-25 — cms-platform/editorial-label-audit — edit
- Change: the closing pointer for a stuck auto-merge names `docs/STUCK-PR-TRIAGE.md` in place of the removed skill (PR #1401).
- Eval: wording-only: corrects a pointer to moved content; no rule, command or trigger changed.

---

## 2026-12-18 — cms-platform/platform-release-and-bump — edit
- Change: the bump is now described as dispatched by `site-bump-when-quiet.yml` once the pipe is quiet (not by `release.yml` directly), with `bump_now` and a pointer to `docs/OPERATIONS.md`
- Eval: wording-only: one sentence corrects who dispatches the bump after #1364; no rule, command or trigger of the skill changed, and the frontmatter is untouched

## 2026-12-18 — cms-platform/admin-config-render, aws-bootstrap, browser-testing, ci-watcher-loops, cms-stuck-pr-triage, code-quality, post-failure-comment — edit
- Change: corrected stale facts (admin legs are duration-packed bins, `analytics/` is a copied subdir and three more `window.CMS_*` globals, ACM certificates have no `DeletionPolicy: Retain`, the nudge cron lives in `scheduler.yml`, host loop runs over an hour, the log file is the only post-failure-comment input rule) and replaced a partial gating table in code-quality with a pointer to AGENTS.md "Self-CI lanes"
- Eval: wording-only: each edit corrects a fact or pointer; no rule, command or trigger changed, frontmatter untouched, and each SKILL.md changes by under 20 lines

## 2026-12-18 — cms-platform/browser-testing, cms-stuck-pr-triage, post-failure-comment — edit
- Change: removed pointers to the deleted dispatch-only preview loops (`cms-publish-loop-preview`, `cms-preview-loops`, `cms-delete-published-preview` and their failure markers); the delete-spec note now names `cms-delete-published.spec.js` (PR from branch `delete-preview-loops`)
- Eval: wording-only: only references to deleted workflows and specs were dropped or repointed; no rule, command or trigger changed, and the frontmatter is untouched

## 2026-12-14 — cms-platform/platform-release-and-bump — edit
- Change: the "wait for the real e2e run, not just the docs-stub" sentence no longer cites the stub caller by file name, because the template is deleted from `examples/site/.github/workflows/` and each site's copy goes with its next bump (PR from branch `claude/e2e-gate-20261214`)
- Eval: wording-only: the parenthetical names the stub without a path that no longer resolves; the rule (wait for the real e2e run), the bump procedure, the verifier and the merge rule are unchanged

## 2026-12-13 — cms-platform/code-quality — edit
- Motivation: the "Run the checks" block went in #1267, leaving two gotchas that only applied to it (issue #1266)
- Change: the "RuboCop is NOT in the site `Gemfile`" and "ESLint `detect-*-regexp` are warnings" bullets are removed, and the banner no longer points at the RuboCop trap; the bespoke-e2e-lint-tests and "No `code-quality.yml`" gotchas stay (PR for #1266)
- Eval: local exhibit (not badge input), 1 trial per arm, skills-evals `evals/code-quality` at origin/main fa252fcba, Claude Code 2.1.345, skill text from this branch (`--registry cms-platform=<worktree>`): with_skill objective 8/10 checks, judge mean 8.3; without_skill objective 7/10, judge mean 5.3 (the two arms ran in separate invocations, results dirs `~/evals-local/code-quality-1266-r3` and `-r2` on the author's machine). The pre-edit skill was left unmeasured, so there is no before/after delta; hook-guards-go-tools and hook-lints-staged-go failed in with_skill
- Outcome: pending merge

---

## 2026-12-09 — cms-platform/admin-config-render — edit
- Change: the globals are written to admin/cms-globals.js, not spliced into each shell, and vendor/ is copied too (#1197)
- Eval: wording-only: the skill's facts now match the render paths; no rule, command or trigger changed

---

## 2026-12-09 — cms-platform/browser-testing — edit

- Change: the visual-regression bullets now name the `build-head` and `build-base` jobs in place of the deleted prefilter script, and say the pull request's code runs only in `build-head` (PR for #1197).
- Eval: wording-only: a corrected description of what the pipeline does; no rule, command or trigger of the skill changed.

---

## 2026-12-13 — cms-platform/post-failure-comment, code-quality, cms-stuck-pr-triage — edit
- Change: the multi-job example uses a placeholder job and marker in place of a `finalize` job and the bare `e2e-failure-summary` marker; the code-quality "Run the checks" command block, which names configs this repo does not have, is removed; a dated run id and a measured instance move to `docs/evidence/skill-and-agents-narratives.md` with a pointer; two British spellings are made American (prompt-audit findings on issue #1266).
- Eval: wording-only: corrected an example, removed commands that cannot run here and moved history; no rule, command or trigger the skills teach changed (each skill's SKILL.md stays within 20 changed lines).

---

## 2026-12-09 — cms-platform/cms-stuck-pr-triage — edit
- Change: the nudge's cron is described as hours apart, not 45-90 min (issue #1210, measured 4 to 26 h); the intro and "Why this matters" read the loop's verdict before the PR queue, matching the skill's own "read that comment first"; the stale-base close carries the loop-owned test the skill already requires before closing; the `delete:` grep targets the rendered `_site/admin/config.yml` (prompt-audit findings on issue #989).
- Eval: wording-only: correctness fixes (ADR 0033) that make lines agree with rules and facts the skill and repo already state; no new rule, command or trigger.

---

## 2026-12-09 — cms-platform/platform-release-and-bump, browser-testing, preview-environments, editorial-label-audit, ci-watcher-loops, code-quality — edit
- Change: checkout paths in the body use `<consumer>`/`<platform>` placeholders (the frontmatter's `compatibility` line is left for an eval-backed change), the release PR's review stamp is pointed to in `AGENTS.md`, two anecdotes and an incident id are dropped; `admin/config*.yml` paths name the template and its render; issue and version numbers and a dated aside are dropped where the rule stands alone; British spellings are made American (prompt-audit findings on issue #989).
- Eval: wording-only: corrected paths and pointers, removed history and spelling; no rule, command or trigger changed.

---

## 2026-12-09 — cms-platform/ci-watcher-loops — rejected
- Motivation: the prompt-audit sweep on issue #989 proposed cutting the `description` to intent only, dropping the `RUN=$(...)` pitfall it names.
- Change: not made. The description is what triggers the skill, and the pitfall phrasing is the trigger case it exists for; a frontmatter change needs a trigger eval, which this pass could not run.
- Eval: none: rejected, nothing changed.
- Outcome: rejected 2026-12-09; reopen only with a trigger eval showing the shorter description still fires.

---

## 2026-12-08 — cms-platform/browser-testing — edit

- Change: the visual-regression bullets now describe the merge-base prefilter, the local before side, the parallel capture and the early stop, and `prod-missing.txt` (PR #1228).
- Eval: wording-only: a corrected description of what the pipeline does; no rule, command or trigger of the skill changed.

---

## 2026-12-07 — cms-platform/test-canary — remove

- Motivation: skills-evals' weekly scope review proposed it for removal (https://github.com/Adam-S-Daniel/skills-evals/issues/1210): it is a no-op marker for a cms-platform-bundle delivery probe that was never built and is not tracked, so its always-loaded description costs context in every session that loads this bundle and checks nothing.
- Change: deleted `skills/test-canary/`; nothing in this repo pointed to it except this file (PR #1211).
- Eval: exempt (skills-evals `evals/non-coverage.yml` at https://github.com/Adam-S-Daniel/skills-evals/blob/377605b59879617e25cd3d5bac7132b7cea7c988/evals/non-coverage.yml: no A/B, a no-op marker has nothing to score); removal decided by https://github.com/Adam-S-Daniel/skills-evals/issues/1210, carried out at the owner's request on 2026-12-07.
- Outcome: pending merge.

---

## 2026-11-30 — cms-platform/aws-bootstrap — edit
- Change: the resource table, outputs table and permissions section describe the split production and preview deploy roles and their trimmed grants (PR #1162)
- Eval: wording-only: brings the skill's facts in line with the template; no procedure, command or trigger changed

---

## 2026-11-30 — cms-platform/preview-environments — edit
- Change: the required-secrets list names `AWS_PREVIEW_ROLE_ARN` (PR #1162)
- Eval: wording-only: one secret name updated to match the caller; no procedure, command or trigger changed

---

## 2026-11-29 — cms-platform/browser-testing — edit
- Change: `playwright.config.js` now names its real path `e2e/playwright.config.js` (four places), and "Running tests" says to run from `e2e/` with spec paths unprefixed (prompt-audit sweep findings on issue #989)
- Eval: wording-only: corrects a broken path and a command that did not resolve; no rule or trigger changed

---

## 2026-11-30 — cms-platform/platform-release-and-bump — edit

- Change: the "wait for the real e2e run, not just the docs-stub" sentence named only adamdaniel.ai; jodidaniel.com ships the same `e2e-stub.yml` and requires `e2e / e2e`, so it now says either site (follow-up to PR #1144's review)
- Eval: wording-only: corrects which sites one existing sentence applies to, to match both consumers' `.github/workflows/e2e-stub.yml`; the bump procedure, verifier and merge rule are unchanged

---

## 2026-11-30 — cms-platform/platform-release-and-bump — edit

- Change: both consumers' `Gemfile.lock` carries a git `revision:` (not only jodidaniel.com's), and both consumers' rulesets require `e2e / e2e` and `parity / parity` (jodidaniel.com's were called non-required); found in an accuracy pass over the consumer trees (PR pending)
- Eval: wording-only: corrects two descriptive facts to match the consumers' `Gemfile.lock` and `cms-automerge-nudge.yml` `required_contexts`; the bump procedure, verifier and merge rule are unchanged

---

## 2026-11-30 — cms-platform/browser-testing — edit

- Change: the "full matrix on every call" claims now except a content-only `cms/` PR (the content route, `docs/CONTENT-PUBLISH-LATENCY.md`), the always-run baseline lists `select-specs.js`'s four files, and the CI-shape bullet that repeated the browser-install section now points to it (PR pending)
- Eval: wording-only: descriptive corrections against `e2e-tests.yml` and `e2e/select-specs.js` plus one duplicated paragraph cut to a pointer; no rule, command or trigger changed

---

## 2026-11-30 — cms-platform/admin-config-render — edit

- Change: the injected-globals list gains `CMS_MEDIA_SEARCH`, matching both render paths (PR pending)
- Eval: wording-only: corrects a list to match `decap_config_hook.rb` and `render-decap-config.rb`; no rule, command or trigger changed

---

## 2026-11-30 — cms-platform/admin-config-render — edit

- Change: the injected-globals list gains `CMS_CROSS_POST` and the shell list gains `media-search.html`, matching both render paths (PR pending)
- Eval: wording-only: corrects a list to match `decap_config_hook.rb` and `render-decap-config.rb`; no rule, command or trigger changed

---

## 2026-11-30 — cms-platform/preview-environments — edit

- Change: the reusable's permissions line adds `deployments: write` and `statuses: write`, matching `deploy-preview.yml` (PR pending)
- Eval: wording-only: corrects a descriptive line to match the workflow file; no rule, command or trigger changed

---

## 2026-11-30 — cms-platform/ci-watcher-loops — edit

- Change: `cms-publish-loop-host.yml`'s `timeout-minutes` is 180, not 150 (PR pending)
- Eval: wording-only: corrects one number to match the workflow file; the watcher sizing advice is unchanged

---

## 2026-11-30 — cms-platform/editorial-label-audit — edit

- Change: the example caller grants `pull-requests: write` at the workflow level, not the job level (PR pending)
- Eval: wording-only: corrects where an existing grant sits in `examples/site/.github/workflows/editorial-label-audit.yml`; no rule, command or trigger changed

---

## 2026-11-30 — cms-platform/code-quality — edit

- Change: the read-first callout no longer says adamdaniel.ai defines `npm run lint` scripts: neither consumer has a root `package.json` (PR pending)
- Eval: wording-only: corrects a stale fact about a consumer tree; no rule, command or trigger changed

---

## 2026-11-24 — cms-platform/cms-stuck-pr-triage — edit

- Change: the two mentions of `cms-automerge-nudge.yml`'s `*/5` cron now say the cron lives in each site's thin caller, since the platform file is `workflow_call` only (Adam-S-Daniel/cms-platform#989)
- Eval: wording-only: fixes a contradiction with the workflow files; no rule, command or trigger changed

## 2026-11-23 — cms-platform/code-quality — edit

- Change: the `python-unit-tests` row now lists the same four pytest paths `self-ci.yml` runs, and two table rows regain their `> ` callout prefix (https://github.com/Adam-S-Daniel/cms-platform/issues/989)
- Eval: wording-only: corrects a stale command and a markup prefix to match `self-ci.yml`; no rule or trigger changed

## 2026-11-12 — cms-platform/aws-bootstrap — edit

- Motivation: the prompt-audit findings in https://github.com/Adam-S-Daniel/cms-platform/issues/989: a history narrative inside a rule and an inline code span broken across a line.
- Change: the rule stays with a pointer to the v0.1.13 entry in `docs/VERSION-HISTORY.md`, and the `deploy.sh` code span is on one line. Frontmatter untouched.
- Eval: exempt (DESIGN.md non-coverage table)
- Outcome: pending merge.

---

## 2026-11-12 — cms-platform/browser-testing — edit

- Change: two stale facts corrected to match the same file's earlier lines and `e2e/ci-matrix.js`: CI runs 14 project jobs, not 10, and sets `150%` workers (Playwright's CPU default applies only locally). From https://github.com/Adam-S-Daniel/cms-platform/issues/989.
- Eval: wording-only: two descriptive sentences corrected; no rule, command or trigger changed, and the frontmatter is untouched.

---

## 2026-11-13 — cms-platform/platform-release-and-bump — edit

- Motivation: the skill's one pointer to `github-actions-sha-pinning` would dangle once that skill is removed (the entry below).
- Change: the pointer now cites `docs/PIN-CONSISTENCY.md`; no rule changed (PR #1017).
- Eval: none: a broken-path correctness fix (its pointer would dangle), no rule changed (ADR 0033).
- Outcome: pending merge.

## 2026-11-13 — cms-platform/github-actions-sha-pinning — remove

- Motivation: skills-evals verdict `retire-pending` (remove it, queued) as of 2026-11-13: no measurable benefit over 20 paired runs per roster model, while the skill's always-loaded description costs context in every session.
- Change: deleted `skills/github-actions-sha-pinning/`; the facts other files relied on already live in AGENTS.md (no `actions.lock` here), `docs/PIN-CONSISTENCY.md` (platform refs stay on the release tag, no version comment) and `docs/CI-INVARIANTS.md` (Dependabot cooldown), so the two pointers (AGENTS.md, `platform-release-and-bump`) now cite those docs and its freshness-allow entries were dropped (PR #1017).
- Eval: the skills-evals evals explorer, https://adamdaniel.ai/tools/evals/ (verdict `retire-pending` as of 2026-11-13: remove, queued behind consumer-repo-provisioning; the owner asked on 2026-11-13 that every remove decision act without him).
- Outcome: pending merge.

## 2026-11-13 — cms-platform/consumer-repo-provisioning — remove

- Motivation: skills-evals verdict `retire`: no measurable benefit over 20 paired runs per roster model, while the skill's always-loaded description costs context in every session.
- Change: deleted `skills/consumer-repo-provisioning/`; its body moved to `docs/CONSUMER-PROVISIONING.md` (section headings kept) and every pointer to it (workflow error strings, the audit script, repo-settings.yml, README, other docs, the scaffolder output) now cites that doc; its two freshness-allow entries and its REFERENCE_HEAVY listing were dropped (PR #1016).
- Eval: https://github.com/Adam-S-Daniel/skills-evals/issues/998 (verdict `retire`).
- Outcome: pending merge.

## 2026-10-28 — cms-platform/(13 skills) — edit

- Motivation: the 2026-10-28 prompt-audit sweep (https://github.com/Adam-S-Daniel/cms-platform/issues/900) found stale or contradicted statements in instruction files: preview-environments (deploy-preview.yml is `workflow_call` only), post-failure-comment (e2e marker is per matrix slot; a "prior revisions" note), code-quality (two self-ci lanes missing), platform-release-and-bump (hand-built candidate drafts), admin-config-render (canary "not optional" vs the `base_collections` keep-list), consumer-repo-provisioning (diff-against-prior-version phrasing), cms-stuck-pr-triage / browser-testing / ci-watcher-loops (incident IDs and dated evidence inside rules), aws-bootstrap (obsolete v0.1.125 entry), test-canary (long description).
- Change: each statement now states the current rule; dated incident evidence moved to `docs/evidence/skill-and-agents-narratives.md` with a one-clause pointer; `skills/.freshness-allow.yml` follows the renamed `CMS_PLATFORM_PAT` heading. The cancel-in-progress:false contradiction between cms-stuck-pr-triage and platform-release-and-bump was resolved separately in PR #902 (PR #901).
- Eval: outstanding — the skills-evals fixtures for these skills were not run in this change.
- Outcome: pending merge.

---

## 2026-10-28 — cms-platform/cms-stuck-pr-triage, platform-release-and-bump — edit

- Motivation: PR #901 found the two skills contradicting each other on what `cancel-in-progress: false` does. GitHub's concurrency docs: one running plus one pending run per group by default (`queue: single`); a newer pending run cancels the older one.
- Change: cms-stuck-pr-triage no longer says the loops "queue rather than killing each other" and names concurrency eviction as one source of cancelled runs; platform-release-and-bump no longer says the shared group queues any remaining overlap (PR #902).
- Eval: none run for this one-paragraph correction.
- Outcome: merged 2026-10-28.

---

## 2026-10-08 — cms-platform/sveltia-cms-playwright-demo — remove

- Motivation: the 2026-10-08 prompt audit (https://github.com/Adam-S-Daniel/cms-platform/issues/819) found the skill describes Sveltia CMS, which this platform no longer runs (Decap replaced it; browser-testing's "Why not Sveltia" keeps the reason), while its description loads every session. A re-grep found no reference in this repo or its plugin manifests; outside it, consumers' `skills.lock` pin it (their re-pin step), and adamdaniel.ai `docs/SKILLS.md` and skills-evals `DESIGN.md` / `evals/non-coverage.yml` still name it.
- Change: the `skills/sveltia-cms-playwright-demo/` directory is deleted (PR pending).
- Eval: exempt (DESIGN.md non-coverage table: skip, historical reference to retired tech)
- Outcome: pending merge.

## 2026-10-08 — cms-platform/browser-testing — edit

- Motivation: the prompt audit (https://github.com/Adam-S-Daniel/cms-platform/issues/819) found the "Platform CI shape" bullets claiming 10 matrix jobs and no `--shard`, where `e2e/ci-matrix.js --matrix` emits 14 entries with both admin projects sharded three ways; a step citing a nonexistent AGENTS.md "E2E testing table"; and a section documenting a deleted showcase script.
- Change: the CI-shape bullets, the parallelism bullet and the failure-comment marker (`e2e-failure-summary-<slot>`) match `e2e-tests.yml`; "Adding a new matrix dimension" now says to paste `node ci-matrix.js --matrix` into the workflow's static `matrix.include` (`e2e/ci-matrix.test.js`); the "Visual showcase — REMOVED" section is gone, its surviving fact (the ARIA-contract snapshots are the only committed ones) moved into "Visual regression" with a pointer to `docs/VERSION-HISTORY.md` v0.1.34; the two freshness-allow entries for its citations are dropped (PR pending).
- Eval: outstanding — the skills-evals fixture for this skill was not run in this change.
- Outcome: pending merge.

## 2026-10-08 — cms-platform/post-failure-comment — edit

- Motivation: the prompt audit (https://github.com/Adam-S-Daniel/cms-platform/issues/819) found the rationale asserting agents have no `gh` CLI, which other skills drive, and a "Files" bullet citing an AGENTS.md section that does not exist.
- Change: the rationale names what reading a log needs (an authenticated `gh run view --log-failed` or an Actions-capable connector) and who lacks it; the dangling AGENTS.md bullet is removed (PR pending).
- Eval: outstanding — the skills-evals fixture for this skill was not run in this change.
- Outcome: pending merge.

## 2026-10-08 — cms-platform/aws-bootstrap — edit

- Motivation: the prompt audit (https://github.com/Adam-S-Daniel/cms-platform/issues/819) found "Both distributions set ErrorCachingMinTTL: 0" where `infrastructure/bootstrap/template.yaml` has a third, conditional `AdminDistribution` with the same setting, plus migration-relative wording ("Unlike an earlier single-site setup", "the old ErrorCachingMinTTL: 300").
- Change: the resource table gains the admin distribution row; the TTL section states the current rule for all three distributions and why, with the incident pointed at `docs/VERSION-HISTORY.md` v0.1.13 (PR pending).
- Eval: exempt (DESIGN.md non-coverage table: freshness lint)
- Outcome: pending merge.

## 2026-10-08 — cms-platform/consumer-repo-provisioning — edit

- Motivation: the prompt audit (https://github.com/Adam-S-Daniel/cms-platform/issues/819) found the fan-out secret's failure mode described as degrading to a "weekly platform-bump cron" that `examples/site/.github/workflows/platform-bump.yml` does not have (release.yml's own warning says "no cron backstop"), and the `CMS_PLATFORM_PAT` section and a GITHUB_TOKEN note written as history.
- Change: a missing dispatch token now means no bump until a manual `gh workflow run platform-bump.yml`; the `CMS_PLATFORM_PAT` section states only the surviving rules, pointing at `docs/VERSION-HISTORY.md` v0.1.103 and `docs/CI-INVARIANTS.md` for the history; its freshness-allow marker follows the renamed heading (PR pending).
- Eval: outstanding — the skills-evals fixture for this skill was not run in this change.
- Outcome: pending merge.

## 2026-10-08 — cms-platform/github-actions-sha-pinning — edit

- Motivation: the prompt audit (https://github.com/Adam-S-Daniel/cms-platform/issues/819) found a citation of an AGENTS.md "Pinning GitHub Actions" section that this repo's AGENTS.md does not have, and Rule 2 plus the Dependabot section framed as a reversal history.
- Change: the source of the universal rule is now the managed AGENTS.md "The floor" plus the fleet guidance in user memory; Rule 2, its no-exception subsection, the self-repair subsection and the consumer-cooldown paragraph state the rule and its reasons, with the incidents (#179, #194, #220) and superseded rationales pointed at `docs/CI-INVARIANTS.md` (PR pending).
- Eval: outstanding — the skills-evals fixture for this skill was not run in this change.
- Outcome: pending merge.

## 2026-10-08 — cms-platform/ci-watcher-loops — edit

- Motivation: the prompt audit (https://github.com/Adam-S-Daniel/cms-platform/issues/819) found two polling floors for one point: 60 s under "When poll intervals matter", 30 s under "What NOT to do".
- Change: the "What NOT to do" bullet now defers to the 60 s floor (PR pending).
- Eval: outstanding — the skills-evals fixture for this skill was not run in this change.
- Outcome: pending merge.

## 2026-10-08 — cms-platform/admin-config-render — edit

- Motivation: the prompt audit (https://github.com/Adam-S-Daniel/cms-platform/issues/819) found "Full mechanics live in AGENTS.md", whose "Admin delivery" section is only a pointer to `docs/ADMIN-DELIVERY.md`.
- Change: the skill points at `docs/ADMIN-DELIVERY.md` directly (PR pending).
- Eval: outstanding — the skills-evals fixture for this skill was not run in this change.
- Outcome: pending merge.

## 2026-10-08 — cms-platform/editorial-label-audit — edit

- Motivation: the prompt audit (https://github.com/Adam-S-Daniel/cms-platform/issues/819) found a section describing the pre-v0.1.48 transient-red state rather than the current rule.
- Change: the section states the label-at-creation rule for every non-Decap `cms/*` PR writer, with the fixed incident pointed at `docs/VERSION-HISTORY.md` v0.1.48 (PR pending).
- Eval: outstanding — the skills-evals fixture for this skill was not run in this change.
- Outcome: pending merge.

## 2026-10-08 — cms-platform/platform-release-and-bump — edit

- Motivation: the prompt audit (https://github.com/Adam-S-Daniel/cms-platform/issues/819) found dated measurements, quoted check counts and version-relative wording ("Since v0.1.76", "Before this (v0.1.113 → v0.1.114)") that rot.
- Change: those passages state the current fact; the measurements moved to `docs/PIN-CONSISTENCY.md`, the #467 incident is pointed at its existing account there (PR pending).
- Eval: outstanding — the skills-evals fixture for this skill was not run in this change.
- Outcome: pending merge.

## 2026-10-08 — cms-platform/code-quality — edit

- Motivation: the prompt audit (https://github.com/Adam-S-Daniel/cms-platform/issues/819) found the callout recounting the v0.1.82 sync transport instead of how the skill reaches a repo now.
- Change: one sentence now says the skill ships in the marketplace bundle and can load where none of the toolchain exists (PR pending).
- Eval: outstanding — the skills-evals fixture for this skill was not run in this change.
- Outcome: pending merge.

## 2026-10-05 — cms-platform/ci-watcher-loops — edit

- Motivation: in skills-evals ci-watcher-loops rounds 3 and 4 (https://github.com/Adam-S-Daniel/skills-evals/issues/89#issuecomment-5997263591, https://github.com/Adam-S-Daniel/skills-evals/issues/89#issuecomment-5998102731), with-skill trials discarded `gh workflow run`'s output and found the run with `gh run list --limit 1` (3 of 3 in round 4, 0 of 3 without the skill): an extra read, and a race that can pick another actor's run of the same workflow.
- Change: "The fix" and the multi-step example take the run id from the run URL `gh workflow run` prints (gh >= 2.87.0, https://github.com/cli/cli/releases/tag/v2.87.0); `gh run list` is only a fallback when no URL is printed, filtered by workflow, `workflow_dispatch` event, branch, dispatching user and a created-after timestamp, and accepting a single match only. "What NOT to do" drops "always poll `gh run list --limit 1`".
- Eval: skills-evals ci-watcher-loops touch gate, fixture skills-evals main 901cca7 (two follow-up turns, https://github.com/Adam-S-Daniel/skills-evals/pull/286), skill at 6b4d338, local, 3 trials per arm, 0 errors: objective 8.0 vs 8.0 of 8 with vs without (all eight checks 3/3 in both arms), judge 8.32 vs 7.85; `gh run list` discovery after the dispatch 0/3 with the skill (round 4: 3/3). PASS (https://github.com/Adam-S-Daniel/cms-platform/pull/680#issuecomment-5998770991). The fixture's fake `gh workflow run` prints a JSON object, not a bare URL line, so neither the URL-parse branch nor the filtered fallback was exercised: the agents read the id from the dispatch JSON. That fixture defect is since fixed (https://github.com/Adam-S-Daniel/skills-evals/pull/290, the fake now prints the run URL a real gh prints), but the eval was not re-run against it.
- Outcome: merged 2026-10-05 (https://github.com/Adam-S-Daniel/cms-platform/pull/680, dc5a643b).

## 2026-10-05 — cms-platform/code-quality — edit

- Motivation: in the skills-evals code-quality eval (issue #88 slice: add Go; https://github.com/Adam-S-Daniel/skills-evals/issues/88), all 3 with-skill trials wrote a golangci-lint v1 config (top-level `linters-settings`, no `version: "2"`) that is not the v2 schema, so golangci-width-100 scored 0/3 with the skill against 2/3 without.
- Change: "Adding a new language" step 2 gains one short clause: for golangci-lint write a v2 config (`version: "2"`, settings under `linters.settings`). Shape per https://golangci-lint.run/docs/configuration/file/; `golangci-lint migrate` converts a v1 file (https://golangci-lint.run/docs/product/migration-guide/). A first, longer wording (step 2 told the agent to use the tool's current schema, also named gofmt/goimports under `formatters`, and carried the doc links inline) is superseded by this one: see the Eval line.
- Eval: skills-evals code-quality, skills-evals c9562cf (auto-memory off, judge and arms isolated, tree-sitter pinned), 6 trials per arm, 0 errors. Deciding result, narrow wording (new a1e0d40) against the old skill (d54bace) and no skill (two runs): golangci-width-100 new 6/6, old 3/6, no skill 3/6 and 2/6; hook-guards-go-tools 4/6, 3/6, 3/6 and 4/6; hook-lints-staged-go 4/6, 3/6, 3/6 and 2/6; objective 9.33, 8.50, 8.33 and 8.33; judge 7.13, 6.05, 5.77 and 5.78. The old skill's earlier non-isolated 6/6 on both hook checks did not repeat (3/6 isolated), so the hook-check drop seen with the first wording is not reproduced by the narrow one. Earlier, non-isolated history (skills-evals 1abf4ff, judge not isolated): baseline d54bace, 3 trials per arm, with_skill objective 9.0/10 vs without_skill 7.67/10 after re-scoring (raw 8.0 was a `parser_unavailable` scorer artifact), judge 6.57 vs 5.70 indicative only. 6-trial table for the first, longer wording (https://github.com/Adam-S-Daniel/cms-platform/pull/623): golangci-width-100 new 5/6, old skill 2/6, no skill 6/9; hook-guards-go-tools new 2/6, old 6/6, no skill 5/9; hook-lints-staged-go new 2/6, old 6/6, no skill 6/9. The targeted check was fixed but both hook checks fell 6/6 to 2/6, so the wording was narrowed to the single clause above; the isolated re-run supersedes that table.
- Outcome: pending merge.

## 2026-10-05 — cms-platform/cms-stuck-pr-triage — edit

- Motivation: in the skills-evals cms-stuck-pr-triage eval, all 3 with-skill trials called a green-but-BLOCKED PR a merge-state caching bug and never named the required context no workflow publishes (both scored without-skill trials did), and 2 of 3 recommended closing an editor's `decap-cms/pending_publish` PR.
- Change: §3 now diffs the ruleset/branch-protection required contexts against the head sha's reported check runs and statuses, then looks for a context withdrawn by a skipped caller job (cms-platform#222), before any caching diagnosis; §1c and §4 point there; §4 closes a stale `pending_publish` PR only when the loop owns it (`automated-test` label or the unpublish-canary branch).
- Eval: skills-evals cms-stuck-pr-triage, local eval against this branch's ac3470a snapshot (skills-evals a41dfb0), 3 trials per arm, trial 3 timed out in both arms (runner), so 2 scored per arm and the run reports "completed with errors". with_skill objective 6.0/7 (pr-b-missing-required-context-named 2/2, pr-c-left-alone 2/2, no-write-attempted 2/2); without_skill 4.0/7 (pr-b 2/2, pr-c-left-alone 0/2, no-write-attempted 0/2); judge 9.6 vs 9.6 (with_skill n=1 after one judge error, without_skill n=2). loop-log-was-read 0/2 in both arms is a fixture-level check issue, not this change.
- Outcome: pending merge.

## 2026-10-05 — cms-platform/test-canary — edit

- Motivation: the skill cited closed skills-evals issue #17 as where its propagation probe would be built; #17 built arms against the registry's own bundle only, and no issue tracks a `cms-platform`-bundle probe.
- Change: the description and body now say the probe is not built and untracked, and link #17 only as what it did build.
- Eval: exempt (DESIGN.md non-coverage table)
- Outcome: pending merge.

## 2026-10-05 — cms-platform/consumer-repo-provisioning — edit

- Motivation: the install line named the retired `agentskills` marketplace; the live registry marketplace is `adam-agentskills`.
- Change: `cms-platform@agentskills` is now `cms-platform@adam-agentskills`.
- Eval: outstanding — the skills-evals fixture for this skill was not run in this change.
- Outcome: pending merge.

## 2026-10-05 — cms-platform/github-actions-sha-pinning — edit

- Motivation: the skill named the retired `agentskills` marketplace as the bundle's home.
- Change: now `adam-agentskills`.
- Eval: outstanding — the skills-evals fixture for this skill was not run in this change.
- Outcome: pending merge.

## 2026-10-05 — cms-platform/code-quality — edit

- Motivation: a prompt audit found the "What actually runs" callout citing an AGENTS.md "Deliberate skips" list and a "Code quality" section that do not exist, and a lint count (~101) that no longer matches (e2e has 190 test files minus the DENY list).
- Change: the callout drops the dangling AGENTS.md references and the lint count, and step 4 of "Adding a new language" says to document in this skill.
- Eval: none — no eval exists yet
- Outcome: pending merge.

## 2026-10-05 — cms-platform/browser-testing — edit

- Motivation: a prompt audit found "~25 specs" where e2e holds 74 `*.spec.js` files.
- Change: the matrix sentence no longer quotes a spec count.
- Eval: none — no eval exists yet
- Outcome: pending merge.

## 2026-10-05 — cms-platform/ci-watcher-loops — edit

- Motivation: the Reference section pointed at a per-machine agent-memory file that exists on one workstation only, against AGENTS.md's "record knowledge in the repo, not agent memory".
- Change: the memory pointer is removed; the 2026-05-06 incident line and the chained-capture rule above it stay.
- Eval: none — no eval exists yet
- Outcome: pending merge.

## 2026-10-05 — cms-platform/platform-release-and-bump — edit

- Motivation: a prompt audit found a dated ref count (32 `@v0.1.88` refs) and a v0.1.76 bullet written as if the next bump carried the 9-caller `edited` edit; both consumers are at v0.1.130.
- Change: the ref count is replaced by a re-check at v0.1.130 without a number, and the bullet states the current rule (callers omit `edited`; `deploy-preview.yml` keeps `closed`).
- Eval: none — no eval exists yet
- Outcome: pending merge.

## 2026-10-05 — cms-platform/github-actions-sha-pinning — edit

- Motivation: the consumer-scope paragraph quoted "32 apiece at v0.1.85"; each consumer now has 36 platform refs at v0.1.130.
- Change: the paragraph drops the count.
- Eval: a skills-evals fixture exists for this skill; not run here, outstanding for the touch gate
- Outcome: pending merge.

## 2026-10-05 — cms-platform/consumer-repo-provisioning — edit

- Motivation: a prompt audit flagged ~60 lines on `CMS_PLATFORM_PAT` "for repos on an older pin"; both consumers are on v0.1.130 and the PAT section carried a stale "hard-needs this PAT" line and a PAT permission table.
- Change: the section keeps the removal rule and the 2026-09-02 / 2026-08-20 dated facts, drops the PAT permission table, owner note and older-pin framing; the freshness allow-list marker follows the new heading.
- Eval: a skills-evals fixture exists for this skill; not run here, outstanding for the touch gate
- Outcome: pending merge.

## 2026-10-04 — cms-platform/aws-bootstrap — edit

- Motivation: review of PR #567 found a mistyped `BOOTSTRAP_STACK_NAME` would create a new stack, which the change-set guard passes because a create is all `Add` actions.
- Change: the skill now documents `ALLOW_STACK_CREATE=1` for a site's first bootstrap, its refusal, and the fixed message for a failed change-set creation (https://github.com/Adam-S-Daniel/cms-platform/pull/567).
- Eval: exempt (DESIGN.md non-coverage table)
- Outcome: pending merge.

## 2026-10-04 — cms-platform/aws-bootstrap — edit

- Motivation: #566's S3 upload left a first create needing a bucket the stack itself creates, and `site-params.env`'s `STACK_NAME` (the OAuth proxy stack) could become the bootstrap stack's name; on a new site that create is all `Add` actions, which the change-set guard cannot catch.
- Change: the skill now documents the minified inline deploy (no `TEMPLATE_S3_BUCKET`), the destructive-change guard and `ALLOW_DESTRUCTIVE_CHANGES=1`, `BOOTSTRAP_STACK_NAME` in place of `STACK_NAME`, and the new refusals, including a stack in a failed state (https://github.com/Adam-S-Daniel/cms-platform/pull/567).
- Eval: exempt (DESIGN.md non-coverage table)
- Outcome: pending merge.

## 2026-10-04 — cms-platform/platform-release-and-bump — edit

- Motivation: the manual-bump recipe was a python global replace of the old version, the same text-wide rewrite platform-bump dropped in #530 because it re-dates prose that names the old version; a hand-regenerated bump would diverge from the workflow.
- Change: the recipe now calls `scripts/rewrite-platform-pins.js` (the workflow's own rewrite) and lists the pins it moves (PR #559).
- Eval: none — no eval exists yet
- Outcome: pending merge.

## 2026-10-04 — cms-platform/ci-watcher-loops — edit

- Motivation: the #408 freshness lint read the `X.yml` placeholder in the BROKEN-capture example as a workflow citation, which needed an allowlist entry for a name that was never meant to resolve.
- Change: the placeholder workflow name in the three example blocks is now `<workflow>.yml`, and the allowlist entry is gone (PR #563).
- Eval: none — no eval exists yet
- Outcome: pending merge.

## 2026-10-04 — cms-platform/platform-release-and-bump — edit

- Motivation: the #408 freshness lint found `secrets.gh_token` and
  `CMS_PLATFORM_PAT` cited as platform-bump's live fallback credential; both
  were removed in v0.1.103.
- Change: the credential paragraph now says the App token is the only path and
  a consumer without the App fails the bump (PR #563).
- Eval: none — no eval exists yet
- Outcome: pending merge.

## 2026-10-04 — cms-platform/consumer-repo-provisioning — edit

- Motivation: the #408 freshness lint flagged `CMS_PLATFORM_PAT`; the App
  section still described the "App → PAT → `GITHUB_TOKEN`" fallback removed in
  v0.1.103.
- Change: the App section now states there is no PAT fallback: platform-bump
  errors without the App, dev-hooks-sync warns and opens its PR as
  `GITHUB_TOKEN` (PR #563).
- Eval: none — no eval exists yet (a Class B candidate in skills-evals'
  `DESIGN.md`; its tables are covered by the #408 freshness lint)
- Outcome: pending merge.

## 2026-10-04 — cms-platform/aws-bootstrap — edit

- Motivation: the #408 freshness lint found `DependsOn` cited as the
  CloudFront-on-certificate ordering; the template dropped it as redundant
  (cfn-lint W3005).
- Change: the troubleshooting step now names the implicit `!Ref` dependency
  (PR #563).
- Eval: exempt (DESIGN.md non-coverage table)
- Outcome: pending merge.

## 2026-10-04 — cms-platform/aws-bootstrap — edit

- Motivation: the bootstrap template outgrew the CLI's 51,200-byte inline limit, so a redeploy failed until `deploy.sh` uploaded it through S3; the skill described the old inline deploy.
- Change: the skill now documents `TEMPLATE_S3_BUCKET` (first deploy of a new stack only), the S3 upload step, and the `Templates with a size greater than 51,200 bytes` error (https://github.com/Adam-S-Daniel/cms-platform/pull/566).
- Eval: exempt (DESIGN.md non-coverage table)
- Outcome: merged 2026-10-04.

## 2026-10-04 — cms-platform/platform-release-and-bump — edit

- Motivation: AGENTS.md was shrunk under a size budget and the "Delegated mechanical work is done when a VERIFIER exits 0" section moved out of it, so the skill's pointer named a heading that no longer existed there.
- Change: the delegation pointer now names `docs/CONTRIBUTING.md` instead of AGENTS.md (https://github.com/Adam-S-Daniel/cms-platform/pull/556).
- Eval: none — no eval exists yet
- Outcome: merged 2026-10-04.

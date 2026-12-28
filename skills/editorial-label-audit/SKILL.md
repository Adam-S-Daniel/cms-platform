---
name: editorial-label-audit
description: Diagnose and fix Decap's persistent "Decap CMS is adding labels to N of your Editorial Workflow entries" dialog, which appears (and never clears) on /admin — on prod AND every preview deploy. Use when an editor reports that dialog, when the Workflow tab churns, or when setting up the daily audit that catches the condition. Covers the cause (an open cms/* PR missing its decap-cms/<status> label), the audit script + reusable workflow — which SELF-HEALS by applying the missing label since v0.1.48 — the e2e guard, and the manual escalation path for when self-heal fails. Trigger on "adding labels dialog", "editorial workflow dialog stuck", "label migration", "decap-cms/draft label", "editorial-label-audit", or "audit-editorial-labels".
---

# Editorial-workflow label audit

## The condition

Decap's editorial workflow stores each entry's column as a PR **label**:
`decap-cms/draft | decap-cms/pending_review | decap-cms/pending_publish` (the
prefix defaults to `decap-cms`). On `/admin` load, Decap MIGRATES any open
editorial-workflow PR that is missing that label, showing:

> "Decap CMS is adding labels to N of your Editorial Workflow entries…"

That migration must TERMINATE. But if a PR is stuck so the label can't be
committed (a broken/abandoned canary, a protected branch, an auto-merge that
never fired), Decap re-runs the migration on **every** `/admin` load — the
dialog never clears and the Workflow tab churns. Editorial state is **repo-wide**,
so this shows on production AND on every `preview-*` deploy, for every editor.

An editorial-workflow PR is an open PR whose head branch starts with the CMS
branch prefix (default `cms/`). It is HEALTHY iff it carries exactly one
`decap-cms/<status>` label.

## Tooling (ships in the cms-platform repo, not with this skill)

- **`scripts/audit-editorial-labels.js`** — lists open `cms/*` PRs and flags any
  missing exactly one `decap-cms/<status>` label. With `--fix` it SELF-HEALS:
  applies `decap-cms/pending_publish` when the flagged PR carries `cms/ready`,
  else `decap-cms/draft`, and exits non-zero with `::error::` annotations only
  when a fix attempt didn't stick. Without `--fix` it's flag-only (exits
  non-zero on any missing label, no writes attempted). Needs a
  gh-authenticated env (`GH_TOKEN` or `gh auth`); `--fix` additionally needs
  that token to have `pull-requests: write`.
  ```bash
  # Run from the directory HOLDING your cms-platform checkout; CI instead
  # sparse-checks the script into `.cms-platform/` (see the reusable below).
  node cms-platform/scripts/audit-editorial-labels.js [--repo owner/name] \
    [--branch-prefix cms/] [--label-prefix decap-cms] [--fix]
  ```
- **`.github/workflows/editorial-label-audit.yml`** — reusable `workflow_call`.
  Sparse-checks out just the audit script from the platform and runs it with
  `--fix` whenever `inputs.fix` is true (**default: `true`**) — i.e. self-heal
  is on by default. A consumer wires a **thin caller** (template under
  `examples/site/.github/workflows/`; inputs: `platform_repo`, `platform_ref`,
  `branch_prefix`, `label_prefix`, `fix`). The caller has only
  `workflow_dispatch`; its daily cron is in the site's `.github/scheduler.yml`.

  > **MUST pass `--repo ${{ github.repository }}`.** The
  > reusable SPARSE-checks-out only the audit script into `.cms-platform/` and
  > never checks out the consumer repo, so `github.workspace` is NOT a git repo.
  > A bare `gh pr list` then fails `fatal: not a git repository → failed to list
  > PRs → exit 2`. The reusable passes the caller's repo explicitly; the script
  > also falls back to `process.env.GITHUB_REPOSITORY`. Locked by
  > `e2e/editorial-label-audit-repo.test.js`.

  > **The CALLER must grant `pull-requests: write` for self-heal to work.** The
  > reusable's own `permissions:` block grants `contents: read` +
  > `pull-requests: write`, but reusable-workflow permissions are capped by the
  > caller's grant — a caller stuck on the default `contents: read` makes the
  > self-heal's label-apply calls 403, and the job falls back to failing loud
  > with a grant-the-permission hint. The example caller
  > `examples/site/.github/workflows/editorial-label-audit.yml` already grants
  > `permissions: contents: read, pull-requests: write` at the workflow level for
  > this reason.
- **`e2e/cms-editorial-label-migration.spec.js`** — regression guard. Drives the
  in-browser test-repo backend and asserts the dialog is ABSENT — or, if shown,
  gone after dismiss + 30s + reload. The dialog must never survive that cycle.

## Remediation (manual escalation after a failed self-heal)

The audit self-heals by default (see above), so a RED run means
the self-heal already attempted to apply the missing label and it didn't
stick — not that nothing has been tried yet. When that happens (or an editor
reports the dialog):

1. Identify the offending open `cms/*` PR(s) — run the audit script, or
   `gh pr list --state open --search "head:cms" --json number,headRefName,labels`.
2. Figure out why the self-heal's label-apply didn't stick, then either:
   - **close it** if it's a dead/abandoned canary or debris (clears the migration
     target — this is what unstuck adamdaniel.ai's prod dialog), or
   - **add the correct `decap-cms/<status>` label** by hand if the entry is
     legitimate and should stay in the editorial queue but the self-heal
     couldn't write to it (e.g. the caller isn't granting `pull-requests: write`
     — see above), or
   - merge/unblock it so Decap can commit the label itself.
3. Re-run the audit (or wait for the next scheduled run) — self-heal
   automatically re-attempts once the underlying condition is fixed (e.g. once
   the PR is closed, relabeled, or otherwise resolved).
4. Reload `/admin`; the dialog should not reappear.

## Non-Decap `cms/*` PRs are labeled at creation

The audit scans EVERY open `cms/*` PR, including ones Decap did not open. So
every non-Decap `cms/*` PR writer — the publish-via-auto-merge shim's
delete-recovery PRs, `cms-fixture-pr.js` seed/remove fixture PRs
(`cms/e2e-fixture/remove-*` / `cms/e2e-fixture/seed-*`), and
`sweep-stale-cms-prs.yml`'s two cleanup PRs — applies
`decap-cms/pending_publish` at PR-creation time, alongside `cms/ready`. A new
writer of `cms/*` PRs must do the same, or a run that fires while its PR is
mid-flight flags it. The self-heal above cleans up any straggler regardless,
so a red audit run means self-heal failed and needs investigation — see
Remediation above.

Related: stuck `cms/*` PRs that won't auto-merge are the upstream cause — see the
[`docs/STUCK-PR-TRIAGE.md`](https://github.com/Adam-S-Daniel/cms-platform/blob/main/docs/STUCK-PR-TRIAGE.md)
for diagnosing the auto-merge failure itself.

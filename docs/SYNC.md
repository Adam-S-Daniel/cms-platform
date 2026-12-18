# Bidirectional sync

How platform changes reach sites, and how site-side improvements get back.

- [Down (platform → sites)](#down-platform--sites)
- [Up (site → platform)](#up-site--platform)
- [Skills — federated, not synced (v0.1.83)](#skills--federated-not-synced-v0183)
- [Single-version pin invariant (anti-skew, issue #29)](#single-version-pin-invariant-anti-skew-issue-29)
- [Repo settings as code (#109)](#repo-settings-as-code-109)

## Down (platform → sites)

| What | Mechanism |
|---|---|
| Every platform version reference: `platform.lock` + each caller's `platform_ref:`, reusable and composite `uses:@<tag>` pins, the gem `tag:`, `Gemfile.lock` `tag:` + `revision:` | **`platform-bump`**, one atomic single-version PR (#13). Details: [`PIN-CONSISTENCY.md`](PIN-CONSISTENCY.md) |
| `cms-platform-theme` gem (layouts, includes, assets, plugins, Decap render hook, **admin UI** `theme/admin`) | the same `platform-bump` PR |
| Thin callers a release newly dictates or retires | the same `platform-bump` PR ([#315](PIN-CONSISTENCY.md#platform-bump-moves-files-and-one-dictated-input-not-just-pins-315)) |
| Skills (`skills/`) | **not a down-sync**: a marketplace bundle ([Skills](#skills--federated-not-synced-v0183)) |
| AWS infra templates | re-run `infrastructure/*/deploy.sh` |

**Never change platform-owned files in a consumer repo** (callers, workflows,
anything meant for more than one site): ship it here, then release and bump
(owner rule, 2026-12-14). Site-owned settings (`_config.yml`, e.g. the
`cms.analytics` opt-in; `admin/collections.site.yml`) take a site PR.

**Flow.** A human cuts a release (`release.yml`, `workflow_dispatch` with
`vX.Y.Z`). The release job starts `site-bump-when-quiet.yml`, which dispatches
each consumer's `platform-bump` once no release is unfinished and no platform pull
request has checks running (cap 4 hours; `bump_now` skips the pull-request wait;
`docs/OPERATIONS.md`, "Site bumps wait for a quiet pipe"). That is fail-open: a
missing `BUMP_DISPATCH_<CONSUMER>` secret or failed dispatch only warns, naming
`gh workflow run platform-bump.yml -R <owner>/<repo>`. Each bump
PR enables auto-merge, lands when the site's required checks pass, and
deploy-production takes it live. The consumer caller has no cron
(`workflow_dispatch` only): a 2026-10-01 audit found 35 scheduled runs across both
consumers, all no-ops. A consumer runs the reusable it currently pins, so a
change to `platform-bump` itself reaches it one release after it ships
([details](PIN-CONSISTENCY.md#the-bump-runs-the-reusable-pinned-by-the-consumer-v01126-559)).

**`platform-bump` fails loud, not green, when it cannot see a release.** It
resolves `LATEST` with `gh api repos/<repo>/releases/latest`: 404 (no release
yet; cms-platform is public, so 404 never means "no access") exits 0; every
other failure is `::error::` + exit 1, which `scheduled-run-health.yml`
surfaces. Only the status code is logged, never the body. Locked by
`e2e/platform-bump-atomic.test.js` (#244).

### Dependabot does not own any cms-platform version reference (#242, #244)

`platform-bump` is the **sole** writer of every cms-platform reference a
consumer carries. Dependabot stays wired only for the site's other deps. Both
consumers' `dependabot.yml` and the `examples/site/.github/dependabot.yml`
template carry UNSCOPED `ignore` entries:

| Ecosystem | Ignored `dependency-name` | Why |
|---|---|---|
| `bundler` (#242) | `cms-platform-theme` | it can move only `Gemfile`/`Gemfile.lock`; adamdaniel.ai#3076 proposed a stale DOWNGRADE (`v0.1.80` → `v0.1.75`) |
| `github-actions` (#244) | `Adam-S-Daniel/cms-platform/*` | it moves one workflow file per PR, leaving every other pin behind (jodidaniel.com #8–#22: fifteen PRs from one release) |

- A bare `dependency-name` ignore also suppresses security updates for it.
  Nothing is lost: the gem is first-party and git-sourced (no advisory
  entries), and `platform-bump` adopts every release.
- The `github-actions` ignore is scoped to `Adam-S-Daniel/cms-platform/*`, not
  `*`, so a third-party action added later still gets updates.
- **Wildcard semantics (load-bearing).** Dependabot's `ignore` matcher is
  case-insensitive, turns `*` into an anchored `.*`, and `.*` crosses `/`. A
  reusable's dependency name includes its path, so one
  `Adam-S-Daniel/cms-platform/*` covers every `…/.github/workflows/<n>.yml`
  and any `…/.github/actions/<n>`.

Lint-locked by `e2e/dependabot-theme-gem-ignored.test.js` (a consumer's own
file, CONSUMER mode) and `e2e/scaffold-seeds-dependabot-ignore.test.js` (the
template and the scaffolder's output). Their helper
`e2e/dependabot-config-utils.js` mirrors the wildcard matcher and asserts:

- (a) the tree really pins cms-platform `uses:` refs (non-vacuous);
- (b) every such dependency name is covered by an ignore;
- (c) every covering entry is UNSCOPED (no `update-types`, no `versions`);
- (d) no ignore matches a third-party action (catches a lazy `"*"`).

## Up (site → platform)

No platform-owned file lives in a site: the admin machinery ships in the gem
(v0.1.4) and skills ship as a bundle (v0.1.83). So the up-sync route is a PR
against this repo → merge → tag → it flows down to every site. Site
**content/branding/docs never sync**, only machinery.

- Site-owned: the seam `admin/collections.site.yml` and the generated
  `admin/config.yml` / `admin/config-local.yml`.
- A site hides built-in collections with the `_config.yml`
  `cms.base_collections` keep-list (v0.1.7), without forking an admin file.
- The `platform-drift-guard` reusable (a byte-compare of vendored files) was
  deleted in v0.1.83. It was never a required check, so drift over its life
  was observed zero, not enforced zero.

## Skills — federated, not synced (v0.1.83)

`skills/` here is the only place a platform skill is authored. Nothing copies it
into a consumer:

- It is published as the federated `cms-platform` bundle in the
  `Adam-S-Daniel/adam-agentskills` marketplace, resolved from this repo's own
  plugin manifest.
- A **durable machine** installs it with
  `/plugin install cms-platform@adam-agentskills`; skills invoke as
  `/cms-platform:<skill>`.
- An **ephemeral surface** (cloud session, CI runner) gets it from the
  registry's `skills-bootstrap` SessionStart hook, which installs what the
  CONSUMING repo's own `skills.lock` names (pinned commit, per-skill digests).
  A repo receives the bundle only once its lock declares `cms-platform` as a
  source. Both consumers do (adamdaniel.ai PR #3109, jodidaniel.com PR #134).

A consumer's `platform_ref` has no bearing on which skills a session sees. The
old `skills-sync` reusable and its removal: `docs/VERSION-HISTORY.md` v0.1.83.

## Single-version pin invariant (anti-skew, issue #29)

Every platform version reference in a consumer MUST equal `platform.lock`'s
`platform_ref`. `platform-bump` keeps them equal; the `platform-pin-consistency`
reusable (`scripts/check-platform-pin-consistency.js`) enforces it on every
pull request, and is the only cross-repo guard since v0.1.83. The checker, the
reference shapes it reads and the bump's seeding/reconcile rules:
[`PIN-CONSISTENCY.md`](PIN-CONSISTENCY.md#single-version-pin-consistency-guard-anti-skew-29).

## Repo settings as code (#109)

GitHub repo settings (`delete_branch_on_merge`, merge methods, auto-merge),
branch-protection **rulesets** and Actions permissions for this repo and both
consumers are declared in **`repo-settings.yml`** at the platform root. Why: a
live-only change leaves no record (v0.1.40 re-enabled `delete_branch_on_merge`
on both consumers with no trace of why it was off).

**The mechanism (audit first, human apply):**

- **`repo-settings.yml`**, the manifest. Effective flags per repo =
  shallow-merge of `settings_defaults` + the repo's `settings:`; ruleset
  bodies live in `ruleset_library` and mirror the REST PUT payload. Every value
  leaf carries a `# why:` comment. `e2e/repo-settings-manifest.test.js` enforces
  that, locks the settings keys to the script's `MANAGED_REPO_KEYS` (what
  `--fix` may PATCH), and cross-locks the `SITES` list in
  `scripts/bump-when-quiet.js` (the sites a release bumps) to the managed set.
- **Actions permissions**, a third surface: `actions_permissions_defaults` (+
  optional per-repo `actions_permissions`), keyed to
  `MANAGED_ACTIONS_PERMISSION_KEYS`. Each has its own endpoint:

  | Key (desired) | Endpoint | Notes |
  |---|---|---|
  | `sha_pinning_required` (`true`) | `actions/permissions` | the `--fix` PUT echoes live `enabled` + `allowed_actions`, so it never disables Actions or narrows the policy |
  | `approval_policy` (`all_external_contributors`, the API's short form, not `require_approval_for_all_outside_collaborators`) | `actions/permissions/fork-pr-contributor-approval` | 422 on a private repo → audit SKIP, never drift (all three repos are public) |
  | `default_workflow_permissions` (`read`), `can_approve_pull_request_reviews` (`false`) (#868) | `actions/permissions/workflow` | one PUT carries both: desired value for the drifted key, live value echoed for the other; a response missing either is an operational failure |

- **`scripts/audit-repo-settings.js`**: read-only drift audit (exit 2 on
  drift); `--issue` keeps one `ci`-labeled tracking issue (hidden marker,
  fingerprint-deduped comments, auto-close on a clean scan; a red run means the
  alerting broke, as in `audit-scheduled-runs.js`); human-run `--fix [--yes]`
  prints the plan, PATCHes only drifted flag keys, PUTs rulesets by name with
  the full library body, NEVER deletes a live-only ruleset, audits but never
  changes `default_branch`, and SKIPS a live ruleset carrying an unknown
  field (the lossy-PUT guard). Normalization is fixture-locked by
  `e2e/repo-settings-audit.test.js`.
- **`.github/workflows/repo-settings-audit.yml`**: daily, plus a push run on
  manifest changes. It defers filing while a `repo-settings-apply.yml` run is
  queued or running, and closes its issue on a clean scan (#954). **No write
  credential in CI**: reads use per-owner fine-grained `REPO_SETTINGS_READ_*`
  PATs (Administration: Read-only; see `docs/CONSUMER-PROVISIONING.md`
  "Platform-repo secrets").
- **This repo does not approve label definitions.**
  repo-settings (the fleet settings engine, `Adam-S-Daniel/repo-settings`) is
  set to `manage: ["labels"]` for this repo and both consumers
  ([repo-settings#88](https://github.com/Adam-S-Daniel/repo-settings/issues/88),
  owner sign-off 2026-10-27). Its GitHub App creates/updates only the labels on
  its allowlist (today `agent-authored`, color `D4C5F9`, which marks agent
  PRs and issues per
  [_agent-guidance ADR 0023](https://github.com/Adam-S-Daniel/_agent-guidance/blob/main/docs/decisions/0023-mark-agent-contributions.md)),
  on every push to its `main` and weekly, gated by its own `fleet-apply`
  environment, not this repo's `repo-settings` one. It rejects every cms-owned
  name before any API call (`ci`, `cms/*` including `cms/draft`, `cms/ready`
  and `cms/preview-only`, `decap-cms/*`, `not-decap-created`,
  `content-guard/override`); those stay this repo's and human-approved. Its
  token has only Issues: write on these repos, and it never deletes a label.
  Side effect: applying `agent-authored` to a `cms/*` PR fires
  `pull_request: labeled` into the editorial workflow (see the note above
  `jobs:` in `.github/workflows/cms-editorial-workflow.yml`).
- **`.github/workflows/repo-settings-apply.yml`**: apply-in-CI (#172), the one
  workflow with a write credential, the `repo-settings-sync` App key
  `REPO_SETTINGS_APP_PRIVATE_KEY`. It is an environment secret of
  `repo-settings-auto` (no reviewer) and `repo-settings` (required reviewer),
  both limited to `main`, so no other branch can read it (#870). Each job
  verifies its environment through the API before reading the key (header
  note 7).

**Ratify-or-revert protocol.** When the audit files drift, the same day either
RATIFY (PR the live value into `repo-settings.yml` with a `# why:`) or REVERT
(`node scripts/audit-repo-settings.js --fix --yes --repo <owner/repo>`). An
emergency live flip is allowed because CI never auto-clobbers it, but it must
never be left silent.

**Rejected alternatives (do not re-litigate):**

- *safe-settings*: org-only; `Adam-S-Daniel` is a user account.
- *Probot settings*: applies but never DETECTS drift, and grants a third party
  admin on every repo.
- *Terraform*: a state backend, an admin credential in CI and provider lag, for
  three repos. Revisit past ~6 repos, with org-level settings/teams/webhooks in
  scope, multi-human plan review, or settings churn too heavy to hand-normalize.

Actions **variables/secrets** are out of scope here: `scripts/set-repo-variables.sh`
and `docs/CONSUMER-PROVISIONING.md` own them. Actions **permissions** are
settings and are managed here.

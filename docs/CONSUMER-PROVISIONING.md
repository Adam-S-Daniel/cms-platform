# Consumer provisioning: required GitHub secrets and variables

The secrets and variables a cms-platform consumer site needs, with exact token
permissions and the repo settings the workflows depend on. This file is the single
source of truth; it is never copied into a consumer.

Set secrets as **Actions repository secrets** on the consumer (Settings → Secrets and
variables → Actions). One is a hand-made PAT, one a GitHub App's private key (its ID a
repository variable), and three AWS values come from the bootstrap stack (the
`aws-bootstrap` skill).

Contents:

- [Symptoms](#symptoms)
- [Why a PAT and not the built-in `GITHUB_TOKEN`](#why-a-pat-and-not-the-built-in-github_token)
- [`CMS_E2E_PAT` — CMS automation + canary loops](#cms_e2e_pat--cms-automation--canary-loops)
- [`CMS_PLATFORM_PAT` — do not create it](#cms_platform_pat--do-not-create-it)
- [`CMS_AUTOMATION_APP_ID` + `CMS_AUTOMATION_APP_PRIVATE_KEY` — the CMS automation App](#cms_automation_app_id--cms_automation_app_private_key--the-cms-automation-app)
- [`PRIVACY_DENYLIST` — the fleet's privacy denylist](#privacy_denylist--the-fleets-privacy-denylist-optional-_agent-guidance653)
- [AWS deploy secrets](#aws-deploy-secrets-from-the-bootstrap-stack-outputs)
- [Repository variables](#repository-variables-not-secrets--site-identity-the-workflows-read-via-vars)
- [Platform-repo secrets](#platform-repo-secrets-set-on-adam-s-danielcms-platform-not-on-consumers)
- [Quick checklist for a new consumer](#quick-checklist-for-a-new-consumer)

## Symptoms

| Symptom | Section |
|---|---|
| `GH_TOKEN env var is required` | `CMS_E2E_PAT` (a workflow ran without its PAT secret) |
| `Input required and not supplied: github-token` | `CMS_E2E_PAT` |
| a `startup_failure` on a required secret | `CMS_E2E_PAT`, then `AWS deploy secrets` |
| auto-merge, nudge, sweep or auto-resolve not running | `CMS_E2E_PAT` (the PAT permissions and the `regression-review` reviewer), then `Quick checklist for a new consumer` (the auto-merge repo setting) |
| a loop probing the wrong URL or bucket | `Repository variables (not secrets)` |
| platform-bump failing `refusing to allow ... to update workflow ... without 'workflows' permission` | `CMS_AUTOMATION_APP_ID` + `CMS_AUTOMATION_APP_PRIVATE_KEY` |

> **Policy: fine-grained PATs only, never classic PATs.** Every token below is a
> [fine-grained personal access token](https://github.com/settings/personal-access-tokens)
> scoped to the single consumer repo with the minimal permissions in its table.

## Why a PAT and not the built-in `GITHUB_TOKEN`

GitHub **does not fire downstream workflows for events created with `GITHUB_TOKEN`**
(anti-recursion). The CMS automation creates, labels and closes canary PRs and needs
their required checks (and `auto-merge-when-ready`) to fire, so it runs under a
**user-scoped PAT**: `CMS_E2E_PAT`.

## `CMS_E2E_PAT` — CMS automation + canary loops

Consumed by the dictated callers listed here (an under-count is how a permission goes missing):

- **CMS automation:** `cms-automerge-nudge`, `cms-editorial-workflow`,
  `auto-resolve-newline-conflict`, `sweep-stale-cms-prs`, `regression-review-reaper`,
  `publish-scheduled-posts`
- **Canary / real-prod loops:** `cms-publish-loop-prod` / `-host`,
  `cms-scheduled-publish-loop`, `cms-media-roundtrip`
- **PR-triggered lanes:** `e2e-tests`, `parity-preview`, `visual-regression`

Regenerate rather than trust: `grep -l CMS_E2E_PAT examples/site/.github/workflows/*.yml`.

**Fine-grained PAT**: *Resource owner* = the repo's owner; *Repository access* = **Only
select repositories → this consumer repo**; **Repository permissions**:

| Permission | Access | Why it's needed |
|---|---|---|
| **Contents** | **Read and write** | create/delete branch refs (the publish-via-auto-merge **delete-recovery** branch, loop canary branches) and `sweep-stale-cms-prs --delete-branch` |
| **Pull requests** | **Read and write** | open / label `cms/ready` / comment / close PRs and **enable auto-merge** (nudge, sweep, auto-resolve, the loops, the delete shim) |
| **Issues** | **Read and write** | `cms-editorial-workflow` drives labels and status comments through the **issues** API (`issues.createLabel`, `listComments`, `createComment`, `updateComment`); `Pull requests: write` does NOT cover those endpoints |
| **Actions** | **Read and write** | the loops poll `deploy-production` runs; `regression-review-reaper` lists waiting runs and reads `GET /repos/…/actions/runs/{id}/pending_deployments` |
| **Deployments** | **Read and write** | `regression-review-reaper` rejects superseded gates via `POST /repos/…/actions/runs/{id}/pending_deployments` (`state=rejected`); despite the `/actions/` path GitHub files this under **Deployments: write**, and `Actions: write` alone gets 403 (cms-platform#788) |
| **Commit statuses** | **Read** | `cms-automerge-nudge` and `cms-editorial-workflow` call `repos.getCombinedStatusForRef` to decide whether a head sha is green |
| **Metadata** | **Read** | mandatory, auto-selected |

**Not needed:**

- *Workflows*: `CMS_E2E_PAT` never edits `.github/workflows/*`; that omission is why it
  is separate from the App below.
- *Checks*: fine-grained PATs have no Checks permission. The nudge's `checks.listForRef`
  read works only because all three repos are PUBLIC (`Commit statuses` is granted so
  the status read does not also depend on visibility).

**Also required (settings / role, not token permissions):**

- Settings → General → **Allow auto-merge** = ON (else the nudge can't enable it).
- The PAT's user must be a **configured reviewer of the `regression-review`
  environment**, or `regression-review-reaper` can't reject pending deployments even
  with `Deployments: write`.

## `CMS_PLATFORM_PAT` — do not create it

**The CMS automation App below is the only push credential** for `platform-bump` and
`dev-hooks-sync`, the two reusables that edit `.github/workflows/*` (which needs
**Workflows: write**, the permission `CMS_E2E_PAT` lacks). Neither has a `gh_token`
input, so a caller still passing one fails at **startup**: drop that line in the SAME
commit as the pin bump (`structuralShape()` compares a caller's `secrets:` map with the
template at the pinned ref).

If a consumer still holds a `CMS_PLATFORM_PAT` secret, **delete it**, don't let it
expire: `||` in an expression falls through on *empty*, not *invalid*, so a dead value
wins a fallback and 401s.

Without the App both reusables **fail loudly** naming both knobs: `platform-bump`
because `GITHUB_TOKEN` cannot hold `workflows: write`; `dev-hooks-sync` because
`GITHUB_TOKEN` cannot open a PR while "Allow GitHub Actions to create and approve pull
requests" is off (`can_approve_pull_request_reviews: false`, kept on purpose by
`repo-settings.yml`; #871). History: `docs/VERSION-HISTORY.md` v0.1.103.

## `CMS_AUTOMATION_APP_ID` + `CMS_AUTOMATION_APP_PRIVATE_KEY` — the CMS automation App

A **GitHub App** whose installation token is the push-back credential for
`platform-bump` and `dev-hooks-sync`. With both knobs set, the reusable mints a ~1 h
token per run (`scripts/mint-app-token.js`, node stdlib only, fetched from the platform
at the target release). No PAT or `GITHUB_TOKEN` fallback (#871).

The same App also serves:

- **`publish-watchdog-signal`**: a `repository_dispatch` (token scoped to the repo with
  `contents: write`) so the publish watchdog sweep runs within minutes of a failed
  publish check. Without the knobs it is a green no-op with a `::notice::`; the 6-hourly
  sweep still runs (`docs/CI-INVARIANTS.md` § "Publish watchdog").
- **`page-frame-live`**, when set, to open the unpublish pull request, and the
  **`dependabot-rearm-sweep`** caller, to refresh a behind workflow-file Dependabot PR
  (#458).

Optional: the repository **variable** `PUBLISH_ALERT_ASSIGNEES` (comma-separated logins,
e.g. `gh variable set PUBLISH_ALERT_ASSIGNEES --body alice,bob -R <owner>/<repo>`)
assigns each publish-watchdog issue to those people. Unset: no assignee; invalid: a
`::warning::` and no assignee, never a failed alert.

### Stuck-publish email — a second GitHub App (optional)

An issue reaches only people GitHub notifies. With three more values, each NEWLY OPENED
publish-watchdog issue also sends an email: the sweep dispatches `send-self-alert.yml`
in another repository (for both current sites, the owner's `fastmail-actions`), which
mails its owner from its own stored credentials. The site never holds a mail credential
or an address.

The credential is its own GitHub App, NOT the CMS automation App (that one can push to
`.github/workflows/*`, so installing it on the alert repo would let every site's key
rewrite the workflows holding the mail credential):

1. Create a GitHub App owned by the alert repository's owner (Settings → Developer
   settings → GitHub Apps → New). Webhook off. Repository permissions: **Actions: Read
   and write**, nothing else. "Only on this account".
2. Generate a private key; install the App on **only** the alert repository.
3. On each alerting site:
   - `gh variable set SELF_ALERT_REPO --body <owner>/<name> -R <site>` (a repo whose
     `send-self-alert.yml` takes `subject` and `body` `workflow_dispatch` inputs);
   - `gh variable set SELF_ALERT_APP_ID --body <Client ID> -R <site>`;
   - `gh secret set SELF_ALERT_APP_PRIVATE_KEY -R <site> < <the .pem file>`.

One App serves every site alerting the same person. A token is minted only when an email
is due, narrowed to that repo and `actions: write`, for two calls (read the default
branch, dispatch). Nothing to rotate.

- **All three values, or none.** Some missing: a `::notice::`, issues open as before. A
  malformed `SELF_ALERT_REPO`: a `::warning::`. A refused mint or dispatch never fails
  the sweep: a `::warning::` plus an issue comment with the HTTP status. No email on a
  dry run, for an existing issue, or on close.
- **The email text is public** (workflow inputs show in the public alert repo's run
  metadata). It carries only the site repo name, PR number and issue number, never a
  title, branch, check name or address (`renderSelfAlert` in
  `scripts/publish-watchdog.js`). Add nothing not already public.

**What `actions: write` can reach, and the fences it needs.** It can start every
`workflow_dispatch` workflow in the repo with any inputs ON ANY BRANCH (that branch's
copy of the file), RE-RUN any past run (with its original inputs and file), and cancel,
delete, disable or enable runs and workflows. It cannot change code, read secrets or
change settings. So before installing the App, the alert repo must have both fences:

1. **The mail credential is an environment secret whose environment allows only the
   default branch**, with no repository-level copy. A guard in a workflow file can't do
   this: the dispatcher chooses which copy runs.
2. **Every job that can reach the mail credential and does more than send the alert
   refuses anyone but the owner.** An App acts as `<slug>[bot]` (a PAT would act as its
   owner), which makes this possible. Write the guard against a re-run, where
   `github.actor`, `github.event_name` and the inputs are the ORIGINAL run's and only
   `github.triggering_actor` and `github.run_attempt` change: a manual run passes only
   when the owner is both `github.actor` and `github.triggering_actor`; a scheduled run
   passes on its first attempt or when the owner re-runs it.

And **no stale branches**: an old branch with a laxer copy of a write-token workflow is
reachable too, so delete a branch once its PR merges. `fastmail-actions` gets all of
this in https://github.com/Adam-S-Daniel/fastmail-actions/pull/70 plus the settings that
PR lists (not in place until both are done); a test there fails any job that reads a
secret without naming the environment and carrying the guard (or an explicit open-list
entry).

### Why an App, and how to set it up

A fine-grained PAT cannot span owners, so the old PAT was one per consumer, each
expiring on its own calendar and silently taking down the only down-sync path
(`scheduled-run-health` reports it a day late by design). **One App installed on both
owners serves every consumer, and nothing is left to rotate.**

**Create it once (account-level, by hand):**

1. https://github.com/settings/apps/new. Name it for its purpose, tripping no scanner
   keyword (`cms-platform-automation` is fine; never `…-secrets`/`…-token`/`…-key`:
   gitleaks' `generic-api-key` fires on such a keyword next to a high-entropy value, and
   the name lands in generated files like `skills.lock`). Uncheck *Webhook → Active*.
   **Repository permissions: Contents: Read and write · Pull requests: Read and write ·
   Workflows: Read and write** (Metadata: Read implied). Nothing else, in particular NOT
   Administration: that is the separate `REPO_SETTINGS_*` App, kept separate so no
   single key can both rewrite repo settings and push to production (#238).
2. *Install App* on **each owner** — `Adam-S-Daniel` (select `adamdaniel.ai`
   and `cms-platform`) and the `jodidaniel` org (select `jodidaniel.com`). An
   org install needs an org owner; there is no separate approval step of the
   kind the org OAuth App needed (#26/#27) — the installer IS the approver.
3. *Generate a private key* (a `.pem`). Note the **Client ID** on the App's *General*
   page: the JWT issuer `mint-app-token.js` uses (the numeric App ID works too).

**Then per consumer.** The ID is a repository VARIABLE, deliberately, so it is readable
while troubleshooting; only the key is a secret:

| Knob | Kind | Set with |
|---|---|---|
| `CMS_AUTOMATION_APP_ID` | Actions repository **variable** | `gh variable set CMS_AUTOMATION_APP_ID --body <client-id> -R <owner>/<repo>` (or `CMS_AUTOMATION_APP_ID=<client-id>` in `site-params.env` + `scripts/set-repo-variables.sh`) |
| `CMS_AUTOMATION_APP_PRIVATE_KEY` | Actions repository **secret** | `gh secret set CMS_AUTOMATION_APP_PRIVATE_KEY -R <owner>/<repo> < app.pem` |

A reusable reads `vars.*` from the **caller's** repo, so the variable needs no plumbing;
the key reaches the reusable as its `app_private_key` secret input, passed by the
`examples/site` callers. **That `secrets:` line has to ride a platform-bump**: added
ahead of it, `structuralShape()` reports DRIFT on
`platform-pin-consistency / pin-consistency`. Set the two knobs first (a no-op until the
reusable reads them), let the bump land the caller line, then verify:

```bash
gh workflow run platform-bump.yml -R <owner>/<repo>      # expect "already on vX.Y.Z"
gh run view <run-id> -R <owner>/<repo> --log | grep -E '::notice::(Minted|No CMS automation App)'
```

`Minted a contents:write,pull_requests:write,workflows:write installation token` means
the App path is live. `No CMS automation App` means a knob is missing, and is an ERROR
for `platform-bump`. A present-but-broken key is a red run with
`::error::Could not mint`, so "misconfigured" stays distinguishable from "never
onboarded".

**Token scope.** Minted DOWN to the one repo the job runs in (`--repositories`) and to
`contents=write,pull_requests=write,workflows=write` for the bump,
`contents=read,pull_requests=write` for dev-hooks-sync; the App's grant is the ceiling.
Commits keep the `cms-platform-bot@users.noreply.github.com` identity; the PR and the
auto-merge arm are attributed to `<app-slug>[bot]`. An App-opened PR fires the site's
CI like a PAT-opened one, which `GITHUB_TOKEN` cannot.

**Deliberately NOT used for the `dependabot-rearm-sweep` merge path.** That sweep merges
with the built-in `github.token` because a `GITHUB_TOKEN` merge fires **no** downstream
push workflows (verified on PRs #182 and #193), while an App or PAT merge would: a
Dependabot bump touching all three prod-loop workflows would fire them onto the shared
`prod-mutating-loop` concurrency group, which **drops a co-arriving sibling**. The App
is for the **push-back** credential only.

**Not a replacement for `CMS_E2E_PAT`.** That token is written verbatim
into Decap's browser session (`e2e/decap-pat.js`), and Decap's GitHub backend
gates login on `GET /repos/{owner}/{repo}` reporting `permissions.push` for the
token's identity — unmeasured for an installation token; `regression-review-
reaper` must act as a configured **reviewer** of the `regression-review`
environment, a role only a person or team can hold; and
`auto-resolve-newline-conflict.js` allowlists PR authors by user login. Each of
those needs a live measurement with a real App key before the swap, so
`CMS_E2E_PAT` stays a PAT and is rotated on its calendar. The analysis is in
cms-platform#238.

> **`GITHUB_TOKEN` CAN merge a workflow-file PR** (PR #182; `docs/CI-INVARIANTS.md`).
> What GitHub refuses is *writing* workflow files without the `workflows` permission
> (hence this App), and `enablePullRequestAutoMerge` **from the schedule context**: the
> discriminator there is the EVENT CONTEXT, not the token class.

## `PRIVACY_DENYLIST` — the fleet's privacy denylist (optional, _agent-guidance#653)

The repository secret every fleet repo holds (_agent-guidance ADR 0021): one pattern
per line, in the format `.githooks/privacy-denylist.py` reads. Two dictated callers pass
it:

- `agent-checks.yml` → `site-agent-checks.yml` scans each PR's added lines, paths,
  commit messages, branch and description and refuses a match (a Decap or bot PR only
  warns);
- `privacy-comment-alert.yml` → `site-privacy-comment-alert.yml` scans each issue,
  comment and review by a trusted author and, on a match, sends the stuck-publish email
  (the three `SELF_ALERT_*` values above). It alerts only; it never edits text.

Set: `gh secret set PRIVACY_DENYLIST -R <site> < <the list>`. Unset, the agent-checks
rule warns and skips and the comment scan scans nothing. Neither run prints the matched
text or a pattern: both sites are public.

## AWS deploy secrets (from the bootstrap stack outputs)

`AWS_ROLE_ARN` and `AWS_PREVIEW_ROLE_ARN` (OIDC deploy roles, below),
`PRODUCTION_CLOUDFRONT_ID`, `PREVIEW_CLOUDFRONT_ID`, consumed by
`deploy-production` / `deploy-preview` / `visual-regression`: **stack outputs** of
`infrastructure/bootstrap/deploy.sh` (the `aws-bootstrap` skill shows how to read them).

`MEDIA_ARCHIVE_CAPTURE_ROLE_ARN` (optional, #1192) is the stack output
`MediaArchiveCaptureRoleArn`, present only when the stack created the media archive
bucket. `publish-scheduled-posts` passes it to the `pdf-archive` job, which saves
private PDF copies of new media items only when this secret AND `cms.pdf_archive` in
`_config.yml` are both set (`docs/MEDIA-ARCHIVE.md` § Automatic capture). Set:
`gh secret set MEDIA_ARCHIVE_CAPTURE_ROLE_ARN -R <owner>/<repo> --body <arn>`.

### Deploy roles

The bootstrap stack makes two OIDC roles (security pass, 2026-11-30):

| Secret | Stack output | Assumed by | Trusted `sub` | Can |
|---|---|---|---|---|
| `AWS_ROLE_ARN` | `RoleArn` | `deploy-production` (push to `main`, `workflow_dispatch` on `main`) | `repo:<owner>/<repo>:ref:refs/heads/main` | write the production bucket and the `cms-*` prefix of the preview bucket and of the launch preview's own bucket when it has one, invalidate the production distribution, read the media archive |
| `AWS_PREVIEW_ROLE_ARN` | `PreviewRoleArn` | `deploy-preview`, `visual-regression` (`pull_request`) | `repo:<owner>/<repo>:pull_request` | write the preview bucket; no media-archive access (any branch pusher's PR runs under it, #1197) |

Neither role can touch IAM, Lambda, CloudFormation, certificates or DNS; the
stacks are deployed with an operator's own credentials. The preview callers
pass `${{ secrets.AWS_PREVIEW_ROLE_ARN || secrets.AWS_ROLE_ARN }}`, so a site
works before the new secret exists.

The stack parameter `DeployRoleTrust` (env `DEPLOY_ROLE_TRUST` for
`deploy.sh`) carries the transition:

- `shared`: the production role ALSO trusts `pull_request` runs and can write
  the preview bucket, so callers that still hand `AWS_ROLE_ARN` to the preview
  workflows keep working. `deploy.sh` picks it for a live stack deployed before
  the parameter existed.
- `split`: each role only its own lane. A new stack gets it.

Moving a site from `shared` to `split`:

1. Redeploy the bootstrap stack with `DEPLOY_ROLE_TRUST` unset (`deploy.sh` resolves `shared` for a live stack; `split` here would cut previews off until step 2) so
   the preview role exists.
2. Set the `AWS_PREVIEW_ROLE_ARN` secret to the `PreviewRoleArn` output.
3. Confirm the site's preview callers pass it (the release with this change,
   adopted through `platform-bump`), and that a preview deploy and a visual
   review on a fresh pull request pass.
4. `DEPLOY_ROLE_TRUST=split bash infrastructure/bootstrap/deploy.sh`.
   Roll back with `DEPLOY_ROLE_TRUST=shared`.
5. On a site with `launch_preview_slug`, push to `main` and check that the
   `launch-preview` job is green and that
   `https://preview-cms-<slug>.<apex>/launch-preview.json` shows the new `sha`.
   The job has `continue-on-error: true`, so the run is green either way.

Both roles assume GitHub's default OIDC subject template:
`gh api repos/<owner>/<repo>/actions/oidc/customization/sub` must report
`"use_default": true`. A job with `environment:` gets
`repo:<owner>/<repo>:environment:<name>` and is refused by both roles, so
adding an environment to a deploy job needs a trust change first.

### Permissions boundary and the CloudFormation service role

Every role the site stacks create takes a permissions boundary from a
`PermissionsBoundaryArn` parameter (empty: none): the two deploy roles and the
media archive role (bootstrap), the RUM guest role, the OAuth proxy's function
role, and the analytics roles. A deploy can then run as a CloudFormation
service role that may create or change a role only when it carries that
boundary, so the person deploying never needs IAM rights of their own. The
account that has them (aws-estate's `site-deploy-bootstrap` stack) makes one
pair per site: `cfn-site-<prefix>`, with the boundary
`boundary-site-<prefix>`.

Each `deploy.sh` (bootstrap, rum, oauth-proxy, analytics, analytics-api)
reads two environment variables:

- `CFN_SERVICE_ROLE_ARN`: run the deploy as that role (`--role-arn`). Unset:
  the caller's own credentials.
- `PERMISSIONS_BOUNDARY_ARN`: the boundary. Unset keeps the deployed stack's
  value, so a redeploy that forgets it never strips the boundary; an explicit
  empty value removes it.

The first deploy that adds the boundary to a stack's existing roles runs with
admin credentials and no service role, because the service role may only touch
roles that already carry it:

```bash
PERMISSIONS_BOUNDARY_ARN=<boundary arn> bash infrastructure/bootstrap/deploy.sh   # admin
```

After that, deploys run as the service role:

```bash
CFN_SERVICE_ROLE_ARN=<service role arn> PERMISSIONS_BOUNDARY_ARN=<boundary arn> \
  bash infrastructure/bootstrap/deploy.sh
```

**The RUM guest role takes its own boundary, never the site's**
(#1343). Anyone on the internet can assume it, through the identity pool's
unauthenticated identities, so its cap must be what it needs and nothing
more. aws-estate's `site-deploy-bootstrap` stack makes one per site,
`boundary-rum-guest-<prefix>`, allowing only `rum:PutRumEvents` on that
site's app monitor; the service role may give a `<prefix>-*` role that
boundary, and refuses to give `<prefix>-rum-RumGuestRole-*` anything else.
Move a RUM stack onto it with one redeploy, from a cms-platform checkout
(a site's own copy of `infrastructure/rum/` predates the boundary parameter):

```bash
APEX_DOMAIN=<apex> CFN_SERVICE_ROLE_ARN=<cfn-site-<prefix> arn> \
  PERMISSIONS_BOUNDARY_ARN=<boundary-rum-guest-<prefix> arn> \
  bash infrastructure/rum/deploy.sh
```

Before it, read what the role carries today (`aws iam get-role --role-name
<the stack's RumGuestRole> --query Role.PermissionsBoundary`: none, or a
wider boundary). The change set modifies the guest role's
`PermissionsBoundary`; `RumIdentityPoolRoleAttachment` and `RumAppMonitor`
may also show as `Dynamic` modifications because they read
`RumGuestRole.Arn`. The ARN does not change, so those rows are expected.

If an update fails after it has changed the guest role's boundary,
CloudFormation cannot roll that back: the service role may neither remove a
boundary nor give the guest role any but its own. The stack stops at
`UPDATE_ROLLBACK_FAILED`. Recover with `aws cloudformation
continue-update-rollback --stack-name <prefix>-rum --resources-to-skip
RumGuestRole`, which leaves the role on its own (narrower) boundary. A failed
update that never touched the role rolls back normally.

The analytics deploy never changes a RUM stack unattended: its routine list
names resources per stack (`scripts/analytics_stacks/changeset.py`,
`ROUTINE`), and the guest role is not on it.

### Analytics stack roles and the `aws` environment (#1331)

Two more secrets per site, for `analytics-stacks.yml` (deploys the analytics
stacks when a bump merges), `analytics-rollup.yml`'s `currency` gate and
`site-stacks-check.yml` (the daily check of all five stacks; its role trust
must name that workflow too, and a role that cannot be assumed is reported as
an open `site-stacks` issue). Their
values are outputs of aws-estate's `site-deploy-bootstrap` stack
(`infrastructure/site-deploy-bootstrap.yml`), deployed under `admin`:

| Secret | Output (`Site1` = adamdaniel.ai, `Site2` = jodidaniel.com) |
|---|---|
| `ANALYTICS_STACKS_CHECK_ROLE_ARN` | `Site<N>AnalyticsCheckRoleArn` |
| `ANALYTICS_STACKS_DEPLOY_ROLE_ARN` | `Site<N>AnalyticsDeployRoleArn` |

What each role can do, and how the deploy gates on the `aws` environment:
`docs/SITE-ANALYTICS.md`.

Secrets, not variables: the site repositories are public (aws-estate keeps
its own role ARNs in variables only because it is private). Without them,
`Analytics stacks` ends green with a notice and the rollup's modules run
ungated.

**The `aws` environment** is declared in `repo-settings.yml` (applied with a human
`node scripts/audit-repo-settings.js --fix --yes`). Set
`ANALYTICS_STACKS_DEPLOY_ROLE_ARN` only after
`gh api repos/<owner>/<repo>/environments/aws` shows the reviewer: a job naming
a missing environment creates it unprotected.

## Repository **variables** (not secrets) — site identity the workflows read via `vars.*`

Don't set these by hand: the platform setter derives each from `APEX_DOMAIN` in the
site's local, gitignored `infrastructure/site-params.env` (copied from the tracked
`infrastructure/site-params.example.env`):

```bash
set -a; source infrastructure/site-params.env; set +a
bash <cms-platform>/scripts/set-repo-variables.sh        # add --dry-run to preview
```

| Variable | Derived from | Read by (reusable) |
|---|---|---|
| `CMS_APEX` | `APEX_DOMAIN` | `cms-publish-loop-prod` / `-host`, `cms-media-roundtrip`, `visual-regression` |
| `CMS_PROD_URL` | `https://$APEX_DOMAIN` | `cms-publish-loop-prod` / `-host`, `cms-media-roundtrip`, `page-frame-live` (required: it fails naming the variable when unset) |
| `PREVIEW_BUCKET` | `<prefix>-previews` (apex, dots→hyphens) | `visual-regression` (S3 steps no-op if unset) |
| `AWS_REGION` | `${AWS_REGION:-us-east-1}` | `visual-regression` |
| `PROD_PLAYGROUND_MODE` | **opt-in** (`site-params.env`) | `cms-publish-loop-prod`, `cms-media-roundtrip` |
| `CMS_AUTOMATION_APP_ID` | **opt-in** (`site-params.env`) | `platform-bump`, `dev-hooks-sync`, `publish-watchdog-signal`, `page-frame-live` (the App above) |

The setter pushes the two opt-in entries only when `site-params.env` sets them. It
cannot set the App's private key (a secret), and cms-platform's own
`CMS_AUTOMATION_APP_ID` is set **by hand** (the setter targets consumers). Its `gh` auth
needs admin/maintain on the consumer.

**`PROD_PLAYGROUND_MODE` is the one policy call**: whether the prod-mutate loop creates
and deletes a live canary. Leave it **unset** on a real production site (the loop runs
green in report-only mode); set `PROD_PLAYGROUND_MODE=true` only for a throwaway sandbox.

## Platform-repo secrets (set on `Adam-S-Daniel/cms-platform`, NOT on consumers)

### `REPO_SETTINGS_READ_ADAM_S_DANIEL` / `REPO_SETTINGS_READ_JODIDANIEL` — repo-settings drift audit (#109)

Consumed by `.github/workflows/repo-settings-audit.yml`, the daily READ-ONLY audit of
`repo-settings.yml` (`docs/SYNC.md` "Repo settings as code") against live settings and
rulesets. A fine-grained PAT can't span owners, so one per owner:

| Secret | Resource owner | Repository access | Repository permissions |
|---|---|---|---|
| `REPO_SETTINGS_READ_ADAM_S_DANIEL` | `Adam-S-Daniel` | `cms-platform` + `adamdaniel.ai` | **Administration: Read-only** (+ implied Metadata: Read) |
| `REPO_SETTINGS_READ_JODIDANIEL` | org **`jodidaniel`** | `jodidaniel.com` | **Administration: Read-only** (+ implied Metadata: Read) |

- **Read-only by design**: no write credential in CI anywhere in this mechanism. Applying
  the manifest is a human running `node scripts/audit-repo-settings.js --fix --yes` with
  their own admin `gh` auth; a mutation attempt with these tokens 403s (a tripwire). The
  one exception: repo-settings' own App writes allowlisted label *definitions* (today
  only `agent-authored`) with an Issues: write token narrowed to these repos, and its
  engine refuses every other name and every cms-owned one (`ci`, `cms/*`, `decap-cms/*`,
  `not-decap-created`, `content-guard/override`); see `docs/SYNC.md` and
  [repo-settings#88](https://github.com/Adam-S-Daniel/repo-settings/issues/88).
- Store: `gh secret set REPO_SETTINGS_READ_ADAM_S_DANIEL -R Adam-S-Daniel/cms-platform`
  (same for `REPO_SETTINGS_READ_JODIDANIEL`).
- **Verify each PAT after minting/rotation**, negative proof included:

  ```bash
  GH_TOKEN=<pat> gh api repos/<owner>/<repo>/actions/permissions --jq .enabled  # true/false = Administration:Read OK
  GH_TOKEN=<pat> gh api repos/<owner>/<repo>/rulesets --jq length                # a number
  GH_TOKEN=<pat> gh api -X PATCH repos/<owner>/<repo> -f has_wiki=false          # MUST fail 403
  ```

  > **Do NOT probe `delete_branch_on_merge` (or any `allow_*_merge` / `*_commit_*` merge
  > setting) as the positive check.** GitHub gates those keys behind **Contents**, so they
  > are absent (not `false`) from the repo object an Administration: Read PAT sees.
  > `actions/permissions` `.enabled` is the reliable proof. Do NOT add Contents to these
  > PATs: the audit treats merge flags as informational, and `--fix` reconciles them under
  > the operator's own auth.

- **Expiry / rotation:** fine-grained PATs expire (a year at most). An expired or missing
  token turns the daily run RED with a distinct "read path is broken" error naming the
  env var (never mistaken for drift); that is the rotation reminder. Re-mint with the
  same permissions and `gh secret set` again.

### `BUMP_DISPATCH_ADAMDANIEL_AI` / `BUMP_DISPATCH_JODIDANIEL_COM` — release fan-out (back-documented)

Consumed by `site-bump-when-quiet.yml`, which `release.yml` starts after each stable
release and which dispatches each consumer's `platform-bump.yml` once the platform pipe
is quiet (`platform-bump.yml` has no schedule, so this is its only automatic trigger),
and by the
stable-release candidate gate (`docs/CONTRIBUTING.md`). One fine-grained PAT per
consumer owner, on that ONE consumer repo: **Actions: Read and write**, plus Contents,
Pull requests and Checks read for the candidate gate. FAIL-OPEN for the fanout: a
missing or expired token is a `::warning`, and that consumer gets no bump until someone
runs `gh workflow run platform-bump.yml -R <owner>/<repo>`.

### `RELEASE_TAG_APP_PRIVATE_KEY` / `RELEASE_TAG_APP_CLIENT_ID` — the release-tag App

The App that lets `release.yml`'s `release` job create a `v*` tag: the key is a secret
in the `release` environment and the client ID a repository variable. Setup:
`docs/OPERATIONS.md`, "The release-tag App".

## Private vulnerability reporting — the security.txt contact

The theme writes `/.well-known/security.txt` (RFC 9116) on every build
(`theme/lib/cms-platform-theme/security_txt.rb`). Its only contact is the site
repository's private vulnerability reporting form,
`https://github.com/<cms.repository>/security/advisories/new`. No email
address is published, because a published address draws automated "beg
bounty" mail; the form needs a GitHub account. Reports reach the repository's
admins.

- **Turn the form on** (Settings → Code security → Private vulnerability
  reporting → Enable, or `gh api -X PUT repos/<owner>/<repo>/private-vulnerability-reporting`
  from a session that may write repository settings). Without it the
  security.txt link shows GitHub's "not enabled" page. Both consumers have it
  on since 2026-12-18.
- **Expires renews itself.** It is the build's UTC date plus 180 days, so each
  production deploy publishes a new date. `deploy-production.yml` re-uploads
  the file as `text/plain; charset=utf-8`. The daily `canary-prod.yml` run
  checks the live file with `scripts/check-security-txt.js` and goes red,
  filing the `production-canary` issue, once fewer than 60 days remain (that
  is, after about four months with no production deploy). A manual
  `deploy-production` dispatch renews it.
- **Opting out:** `cms.security_txt: false` in `_config.yml` writes no file and
  skips the canary check. A site that ships its own `.well-known/security.txt`
  (with `include: [.well-known]`) keeps it, and the theme adds nothing.
- The admin host redirects `/.well-known/security.txt` to the apex like every
  other public path; RFC 9116 allows the redirect.

## Quick checklist for a new consumer

- [ ] `CMS_E2E_PAT` — fine-grained, this repo: Contents R/W + Pull requests R/W + **Issues R/W** + **Actions R/W** + **Deployments R/W** + **Commit statuses R** (+ be a reviewer of the `regression-review` environment)
- [ ] `CMS_AUTOMATION_APP_PRIVATE_KEY` (secret) + `CMS_AUTOMATION_APP_ID` (variable) — the CMS automation App, installed on this owner; powers platform-bump and dev-hooks-sync with nothing to rotate; the `dependabot-rearm-sweep.yml` caller passes the key too (#458)
- [ ] ~~`CMS_PLATFORM_PAT`~~ — **retired.** Do not create it; a caller still passing `gh_token` fails at startup
- [ ] `AWS_ROLE_ARN`, `AWS_PREVIEW_ROLE_ARN`, `PRODUCTION_CLOUDFRONT_ID`, `PREVIEW_CLOUDFRONT_ID` — from the bootstrap outputs ("Deploy roles" above)
- [ ] Repo **variables** — `bash <cms-platform>/scripts/set-repo-variables.sh` (from `site-params.env`)
- [ ] Optional: `SELF_ALERT_REPO` + `SELF_ALERT_APP_ID` (variables) + `SELF_ALERT_APP_PRIVATE_KEY` (secret) — a stuck publish also sends an email ("Stuck-publish email" above)
- [ ] Optional: `PRIVACY_DENYLIST` (secret) — the privacy scan on pull requests and comments
- [ ] Settings → General → **Allow auto-merge** = ON
- [ ] Settings → Code security → **Private vulnerability reporting** = Enable (the security.txt contact, section above)

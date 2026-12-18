# cms-platform

Reusable CMS machinery — **Jekyll + Decap CMS + AWS** (S3 / CloudFront / Lambda OAuth) —
for spinning up new sites like [adamdaniel.ai](https://adamdaniel.ai) and keeping
platform improvements flowing **both ways** after a site is created.

> **Status:** in production. Two consumer sites (adamdaniel.ai, jodidaniel.com) run
> on it in lockstep at the current release, which `AGENTS.md` names (not repeated
> here: a version in this file once went 20+ releases stale). A Playwright e2e
> matrix (publish loops, canary probes, parity, visual regression) validates every
> release against real production deploys. Design: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md);
> history: [`docs/VERSION-HISTORY.md`](docs/VERSION-HISTORY.md).

## The model

Two repos, not one:

- **`cms-platform`** (this repo): all reusable machinery, semver-tagged (`vMAJ.MIN.PAT`).
- **per-site repo**: only content (`_posts/`, `pages/`, …), identity (`_config.yml`),
  site-only overrides and *thin callers* of the platform.

Site content, branding and domain **never** sync. Platform / infra / CI / tooling
**always** sync. Structural scaffolding (new collection types, layout patterns) is
**opt-in** per site. Agent skills are authored here but **not synced into a site at
all** (below).

## How each layer is shared

| Layer | Consumed via | Down-sync (platform → site) | Up-sync (site → platform) |
|---|---|---|---|
| GitHub Actions | reusable `workflow_call` workflows pinned to a release | `platform-bump` (Dependabot ignores cms-platform refs, #244) | PR to this repo |
| Jekyll theme | theme gem (layouts/includes/assets/plugins, [`theme/README.md`](theme/README.md)) | `platform-bump` (Dependabot ignores this gem, #242) | PR to this repo |
| Decap CMS config | build-time render from the site's `_config.yml` | gem bump (`platform-bump`) | PR to this repo |
| AWS infra | versioned CloudFormation (S3-published templates) | `platform-bump` | PR to this repo |
| Agent skills | the `adam-agentskills` marketplace, federating the `cms-platform` bundle from `skills/` | **none**: nothing is copied into a site | PR to this repo |

In one line: **improvement made anywhere → PR to `cms-platform` → new tag →
`platform-bump` fans the bump out to every site**. Nothing platform-owned is
vendored into a site: the admin machinery ships in the gem, skills in a marketplace
bundle. New site: [`scaffold/README.md`](scaffold/README.md).

## Agent skills

`skills/` is the only place a platform skill is edited. It is published as a
federated bundle in the [`adam-agentskills`](https://github.com/Adam-S-Daniel/adam-agentskills)
marketplace, which resolves `cms-platform` from this repo's plugin manifest. In a
Claude Code session (slash commands, not shell):

```text
/plugin marketplace add Adam-S-Daniel/adam-agentskills
/plugin install cms-platform@adam-agentskills
```

Skills invoke as `/cms-platform:<skill>`, e.g. `/cms-platform:admin-config-render`.
On an ephemeral surface (a cloud session, a CI runner) the registry's
`skills-bootstrap` SessionStart hook installs the bundle only when **that repo's own
`skills.lock`** declares `cms-platform` as a source, pinned and integrity-checked per
skill. Both consumers do (adamdaniel.ai PR #3109, jodidaniel.com PR #134); neither
vendors a copy. More: [`docs/SYNC.md`](docs/SYNC.md) § "Skills — federated, not synced (v0.1.83)".

## Required GitHub secrets (per consumer site)

The canonical spec, with exact fine-grained permissions, is
[`docs/CONSUMER-PROVISIONING.md`](docs/CONSUMER-PROVISIONING.md). At a glance:

- **`CMS_E2E_PAT`** (CMS automation + canary loops): fine-grained, the site repo:
  **Contents R/W, Pull requests R/W, Actions Read *and write*, Deployments Read
  *and write***. Deployments write lets `regression-review-reaper` reject a
  superseded review gate (`POST /repos/…/actions/runs/{id}/pending_deployments`),
  which Actions write does not cover (#788). The PAT user must be a reviewer of
  the `regression-review` environment. It must be a PAT, not `GITHUB_TOKEN`, so
  canary-PR events fire downstream workflows.
- **`CMS_AUTOMATION_APP_PRIVATE_KEY`** (secret) + **`CMS_AUTOMATION_APP_ID`**
  (variable): the CMS automation GitHub App (Contents R/W, Pull requests R/W,
  Workflows R/W; installed on both owners). `platform-bump` and `dev-hooks-sync`
  mint a per-run installation token from it, so nothing needs rotating (#238).
  It is their only push credential (the `CMS_PLATFORM_PAT` / `gh_token` input
  was removed in v0.1.103; a caller still passing `gh_token` fails at startup).
  Without it both fail with an `::error::` naming both knobs (`GITHUB_TOKEN` can
  neither hold `workflows:write` nor open the sync PR; #871).
- **`AWS_ROLE_ARN`, `AWS_PREVIEW_ROLE_ARN`, `PRODUCTION_CLOUDFRONT_ID`, `PREVIEW_CLOUDFRONT_ID`**: bootstrap
  stack outputs (the `aws-bootstrap` skill).

## Docs index

| Doc | Read it when… |
|---|---|
| [`AGENTS.md`](AGENTS.md) | always first: the rules, the current release, and the cut-a-release checklist. |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | you need the two-repo design end to end, or what was deliberately never ported. |
| [`docs/SYNC.md`](docs/SYNC.md) | you need what syncs to a consumer, or are chasing drift. |
| [`docs/ADMIN-DELIVERY.md`](docs/ADMIN-DELIVERY.md) | you touch `theme/admin/`, a render path, `base_collections`, `field_library` `$ref`, or the logo / `preview.md` / 404 seeds. |
| [`docs/ADMIN-AUTH-SECURITY.md`](docs/ADMIN-AUTH-SECURITY.md) | you touch sign-in, `oauth-proxy/`, a `message` listener, or the Decap SRI hash. |
| [`docs/CONSUMER-COMPATIBILITY.md`](docs/CONSUMER-COMPATIBILITY.md) | you write an e2e spec, hit an org OAuth save failure, or check bundle parity or a nudge's contexts. |
| [`docs/CONSUMER-PROVISIONING.md`](docs/CONSUMER-PROVISIONING.md) | you set up a consumer's secrets, PATs, App credentials and variables, or a workflow fails on a missing secret. |
| [`docs/PIN-CONSISTENCY.md`](docs/PIN-CONSISTENCY.md) | you change pins, the pin-comment lint, or `platform-bump.yml`. |
| [`docs/FLEET-CALLER-CURRENCY.md`](docs/FLEET-CALLER-CURRENCY.md) | you change how a fleet repo's `scheduled-run-health` caller stays current. |
| [`docs/CI-INVARIANTS.md`](docs/CI-INVARIANTS.md) | you touch a required check, a scheduled workflow, the label audit, `site-verify.yml`, a loop, or the publish watchdog. |
| [`docs/HEALTH-AUDIT-CLOSE-RULE.md`](docs/HEALTH-AUDIT-CLOSE-RULE.md) | you want the health audit to close its issue sooner (the replay that kept the 48h clean-window rule). |
| [`docs/E2E-PARALLELISM.md`](docs/E2E-PARALLELISM.md) | you change e2e workers, sharding or the browser install. |
| [`docs/DECAP-CARET-SELECTION.md`](docs/DECAP-CARET-SELECTION.md) | you work on #755 (typed text landing at an old caret) or its offline diagnostic. |
| [`docs/CONTENT-PUBLISH-LATENCY.md`](docs/CONTENT-PUBLISH-LATENCY.md) | you touch the content route, a post's time-to-live, or an e2e/site-verify job that did no work. |
| [`docs/PUBLISHING-UX.md`](docs/PUBLISHING-UX.md) | you change what an editor sees of publish/status, or write a spec that publishes. |
| [`docs/CROSS-POSTING.md`](docs/CROSS-POSTING.md) | you wire or debug `cross-post.yml` (Mastodon, LinkedIn, Substack). |
| [`docs/MEDIA-DISCOVERY.md`](docs/MEDIA-DISCOVERY.md) | you configure or change the weekly `media-discovery.yml` job. |
| [`docs/MEDIA-ARCHIVE.md`](docs/MEDIA-ARCHIVE.md) | you set up the private PDF archive bucket or the `pdf_public` publish step. |
| [`docs/CONTRIBUTING.md`](docs/CONTRIBUTING.md) | you need the definition of done, self-CI lanes, how to port a workflow, or the AST-lint rule. |
| [`docs/OPERATIONS.md`](docs/OPERATIONS.md) | you approve a gate, dispatch a loop, read a failed run, or verify and lint locally. |
| [`docs/skill-impact.md`](docs/skill-impact.md) | you change a skill under `skills/` (every change, and every rejected proposal, gets an entry). |
| [`docs/VERSION-HISTORY.md`](docs/VERSION-HISTORY.md) | you need to know whether something was already fixed, and when. |
| [`docs/evidence/`](docs/evidence/) | you want the dated measurements and incident narratives behind a rule. |

## Organization-owned consumers: OAuth App approval

On an **org-owned** consumer (the repo owner is a GitHub organization), if the
org has **OAuth App access restrictions** enabled and this site's CMS OAuth App
hasn't been approved for the org, Decap CMS **authenticates and reads fine but
every save/publish fails** with an `OAuth App access restrictions` API error —
the "can log in but can't save" trap. An **org owner** approving the app fixes
it. (First/only org-owned consumer to hit this: `jodidaniel.com` —
[jodidaniel#27](https://github.com/jodidaniel/jodidaniel.com/issues/27),
resolved by approval.)

There is **no public GitHub API** to query whether an OAuth App is approved for
an org, and a PAT write-probe gives a **false green** (the restriction targets
the OAuth App's user-token flow, not a PAT). So the platform ships the
practicable, non-probing subset:

- **Runtime admin banner** — `theme/admin/oauth-app-restriction-detector.js`
  (loaded in the prod admin shell). It observes Decap's notification surface
  and, when the `OAuth App access restrictions` persist error appears, shows a
  **dismissible** banner telling the org owner to approve the app at *Settings →
  Third-party access → OAuth App policy*. It never blocks editing and never
  wraps `window.fetch`; it re-shows on the next failed save.
- **Org-owner preflight** (only for a site still signing in through an OAuth App;
  GitHub App sign-in needs the App installed on the org instead) —
  `node scripts/preflight-oauth.js --repo OWNER/REPO`
  detects the owner type via `gh`; for an org it prints the exact approval step
  + the settings deep-link, and for a user it confirms no approval is needed.
  Run it as a go-live step for any org-owned consumer.
- **Scaffold nudge** — `scaffold/create-site.js` adds a conditional reminder to
  its next-steps output pointing at the preflight script.

There is intentionally **no automated approval-check or PAT probe** (both are
infeasible / misleading per the above).

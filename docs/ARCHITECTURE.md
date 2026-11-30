# CMS Platform — Architecture

## Context

`adamdaniel.ai` is a Jekyll + Decap CMS site with a large machinery layer: reusable
GitHub Actions workflows, a Jekyll theme and plugins, an invariant-heavy Decap config,
parameterized CloudFormation (bootstrap / RUM / oauth-proxy), Playwright e2e and agent
skills. This repo extracts that machinery so **new single-owner sites** get it too, and
platform improvements flow **both ways** while each site's content, branding and domain
stay independent.

Constraints:

- **Owner:** single-owner sites; one GitHub owner, one shared AWS account.
- **Sync scope:** platform always syncs; structure (new collection types) is opt-in;
  site content/branding/domain never sync.
- **AWS:** one account, many domains: per-site buckets / CloudFront / cert / OAuth proxy
  from parameterized templates.

The machinery is ~5 layers, each with its own idiomatic reuse mechanism, so the design
is **per layer**. A template repo gives no post-creation sync; a fork drags content
history and conflicts on every site-specific file.

## Repos

- **`cms-platform`** (this repo): all machinery, semver-tagged.
- **Site repo**: content (`_posts/ _tags/ projects/ pages/`), `_config.yml` (the single
  source of identity), the site-owned seam `admin/collections.site.yml` (its only
  `admin/` file since v0.1.4), a `Gemfile` pinning the theme gem, thin workflow callers,
  thin `deploy.sh` wrappers, `platform.lock`, and a local, gitignored
  `infrastructure/site-params.env` (the scaffolder writes it from the platform's
  tracked `infrastructure/site-params.example.env`).

## Per-layer reuse and sync

Down-sync for every row except skills is **`platform-bump`**: one atomic PR per consumer
moving `platform.lock`, the theme gem and every `uses:@<ref>` pin together. Dependabot
`ignore`s both the gem (`bundler`, #242) and the pins (`github-actions`, #244), so it
cannot skew them (`docs/SYNC.md`). Up-sync is always a PR to this repo.

| Layer | Lives in | Consumed via |
|---|---|---|
| **GitHub Actions** | `.github/workflows/*.yml` (`workflow_call` reusables) + `.github/actions/*` composites | thin site callers: `uses: Adam-S-Daniel/cms-platform/.github/workflows/<name>.yml@<tag>` |
| **Jekyll theme** | the `theme/` gem: `_layouts`, `_includes`, `assets`, plugins in `theme/lib/cms-platform-theme/` (a gem, not `remote_theme`, which can't run custom plugins reliably) | site `Gemfile` + `_config.yml: theme:`; branding is Liquid reading `site.*` |
| **Decap CMS** | `theme/admin/` (`config.base.yml`, default collections, mandatory e2e canary, admin JS/HTML, `reviews/`), shipped inside the gem since v0.1.4 | build-time hook `theme/lib/cms-platform-theme/decap_config_hook.rb` (mirrored by `scripts/render-decap-config.rb`) copies it into `_site/admin`, injects identity from `_config.yml`, splices the seam |
| **AWS infra** | `infrastructure/*` + `oauth-proxy/*` parameterized templates (the CloudFront Function regex is `Fn::Sub` over an apex-domain param) | thin `deploy.sh` wrappers (scaffolded from `*.delegating`) check the platform out at `platform_ref` into `.cms-platform/` and `exec` its deploy script; never a vendored template (#69) |
| **Agent skills** | `skills/`, the only place a platform skill is authored | not consumed by a site: a federated `cms-platform` bundle in the `adam-agentskills` marketplace (`/cms-platform:<skill>`), delivered to an ephemeral session only through that repo's own `skills.lock` (both consumers declare it). No down-sync (`skills-sync` deleted in v0.1.83) |

Since v0.1.4 (admin in the gem) and v0.1.83 (skills as a bundle), **no platform-owned
file is vendored into a site**, so nothing can be edited there by accident and the old
`platform-drift-guard` was deleted (`docs/SYNC.md`).

**Opt-in structure.** The e2e canary collection and editorial-workflow invariants stay
platform-owned and non-optional (test infra, not content structure). A site adds
collections through `admin/collections.site.yml`, spliced at the
`# __SITE_COLLECTIONS__` marker, can `$ref` shared field defs from
`theme/admin/field_library.yml` (`CmsPlatformTheme::FieldLibrary`, both render paths),
and can trim the built-ins with the `cms.base_collections` keep-list (v0.1.7). The seam
is append-only: overriding or reordering a base collection's fields (deep-merge) is
not supported. Details: `docs/ADMIN-DELIVERY.md`.

**Identity.** Nothing hardcodes a site: values come from `_config.yml` (`cms.*`, `url`),
reusable-workflow `inputs`, CloudFormation params, `github.repository`, or injected
`window.CMS_*` globals.

## Creation path

`npx github:Adam-S-Daniel/cms-platform` runs the scaffolder (`scaffold/create-site.js`,
bin `create-cms-site`). It prompts for domain / title / repo, writes the thin shell
(`_config.yml`, `Gemfile`, callers, wrappers, `platform.lock`, `site-params.env`), pins
`scaffold/create-site.js`'s `PLATFORM_VERSION`, and prints the AWS bootstrap and DNS
steps. A template repo can't prompt; cookiecutter would add Python to a JS/Ruby stack.

## Remaining work

Never ported, deliberately: `code-quality` CI and `ci-runner-image`. Consequence:
`e2e/playwright-image-drift.test.js`'s "real repo is drift-free" subtest cannot
self-check here (there is no `.github/ci-runner/Dockerfile`, and the root
`package-lock.json` resolves no `@playwright/test`), so it runs only against synthetic
`scaffold()` fixtures and sits on `self-ci.yml`'s node-unit-lints DENY list.

Still deferred: base-collection deep-merge from the seam (above).

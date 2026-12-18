# Cross-posting to Mastodon, LinkedIn + Substack

The reusable `cross-post.yml`, its thin-caller template, and
`scripts/cross_post/cross_post.py`. Read this before wiring cross-posting into
a site, changing `cross_post.py`'s detect/render/verify/post logic, or
debugging a run. Ported from adamdaniel.ai (cms-platform#442; rationale in
`docs/VERSION-HISTORY.md` v0.1.109, LinkedIn leg v0.1.110).

## Contents

- [What it does](#what-it-does)
- [Inputs](#inputs)
- [The thin caller's trigger shape](#the-thin-callers-trigger-shape)
- [Nothing posts until the live page passes (#1070)](#nothing-posts-until-the-live-page-passes-1070)
- [Dedupe / idempotency](#dedupe--idempotency)
- [Text formats by target — none of them renders Markdown](#text-formats-by-target--none-of-them-renders-markdown)
- [`<link rel="me">` for each profile (v0.1.116)](#link-relme-for-each-profile-v01116)
- [Substack is paste-by-hand — there's no publish API](#substack-is-paste-by-hand--theres-no-publish-api)
- [Creating the Mastodon app token](#creating-the-mastodon-app-token)
- [LinkedIn leg](#linkedin-leg)
- [Activating LinkedIn for a site](#activating-linkedin-for-a-site)
- [Rotating the LinkedIn token](#rotating-the-linkedin-token)
- [The default is a no-op, on purpose](#the-default-is-a-no-op-on-purpose)
- [`await-prod-deploy` by local path, not a remote pin](#await-prod-deploy-by-local-path-not-a-remote-pin)
- [Cross-post watcher (Claude routine)](#cross-post-watcher-claude-routine)
- [Testing](#testing)
- [Related](#related)

## What it does

On a push to `main` touching `_posts/**`, or a manual dispatch naming one post:

1. **Detect.** A push diffs `github.event.before..github.sha` for `_posts/*.md`
   that went from unpublished (or absent) to `published: true`; a dispatch
   takes the single `post_path` (a backfill, or a re-run of a failed post).
   Writes `cross-post-out/posts.json` and the `changed`/`count` outputs.
2. **No leg configured** (`mastodon_instance: ""`, `linkedin: false`,
   `substack: false`): prints `::notice::cross-posting is not configured for
   this site` and every later step is skipped.
3. **Await the production deploy** (push only) via the `await-prod-deploy`
   composite, then the live page-frame check (below).
4. **Verify** each post's public URL serves a 200.
5. **Render** (when `substack: true`) the Mastodon status, a Substack draft and
   a job-summary section per post; upload them as the `cross-post-<run_id>`
   artifact (30-day retention).
6. **Post to Mastodon** (when `mastodon_instance` is set), deduped.
7. **Share to LinkedIn** (when `linkedin: true`) as an article card, one-shot.

`targets` (default `all`) limits a run to one leg — `mastodon`, `linkedin` or
`substack` — so re-running the failed leg cannot double-post another. Detect,
the deploy wait and the live check run whatever the value.

**On a scheduled run** (the weekly Monday cron in the site's `.github/scheduler.yml`; the
fleet scheduler starts it as a `workflow_dispatch` by `asd-fleet-workflow-scheduler[bot]`
with `post_path: "none (scheduled run)"`, and the reusable treats that actor as a
schedule run) detect is skipped, so the
only steps that run are `Check LinkedIn token age` (when `linkedin: true`); see
[Rotating the LinkedIn token](#rotating-the-linkedin-token), and, on a site
with any leg configured, `Warn about stale cross-post ledgers`. That one is a
dead-man check for the [cross-post watcher](#cross-post-watcher-claude-routine):
it prints a `::warning::` for each open `cross-post-ledger` issue unchanged for
more than 14 days, and it never fails the run. It also counts the open
ledgers, and a scheduled run fires the routine while that count is above 0
(see below). If the job's token cannot list issues it prints a `::notice::`
with the HTTP status (the caller would need `issues: read`), counts nothing
and fires nothing.

## Inputs

| Input | Type | Default | Purpose |
| --- | --- | --- | --- |
| `prod_url` | string | *(required)* | Production URL, scheme included, no trailing slash. Feeds `await-prod-deploy`'s `prod-url` on a push |
| `mastodon_instance` | string | `""` | e.g. `https://hachyderm.io`. Empty skips the Mastodon leg |
| `linkedin` | boolean | `false` | Share each new post to the token owner's profile; also turns on the scheduled token-age check |
| `linkedin_token_minted` | string | `""` | `YYYY-MM-DD` the token was minted; the caller passes `vars.LINKEDIN_TOKEN_MINTED` |
| `substack` | boolean | `false` | Produce the Substack draft. Posting it is always by hand |
| `targets` | string | `all` | `all` / `mastodon` / `linkedin` / `substack` |
| `post_path` | string | `""` | One `_posts/*.md` for a dispatch. Ignored on a push |
| `dry_run` | boolean | `false` | Log what would go to Mastodon and LinkedIn; post nothing |
| `visibility` | string | `public` | Mastodon visibility (`public` / `unlisted` / `direct`) |
| `platform_repo` | string | `Adam-S-Daniel/cms-platform` | Where `cross_post.py` lives |
| `platform_ref` | string | `main` | Same ref as the caller's `uses:@ref` |

| Secret / variable | Notes |
| --- | --- |
| `MASTODON_ACCESS_TOKEN` (secret, optional) | Unset: `::warning::Mastodon leg skipped: MASTODON_ACCESS_TOKEN is not set`, exit 0; render/artifact still complete |
| `LINKEDIN_ACCESS_TOKEN` (secret, optional) | 60-day member token, scopes `openid profile w_member_social`. Unset: `::warning::LinkedIn leg skipped: …`, exit 0 |
| `LINKEDIN_TOKEN_MINTED` (variable, not secret) | The token's mint date; the caller forwards it as `linkedin_token_minted` |
| `CLAUDE_ROUTINE_CROSSPOSTWATCHER`, `CROSS_POST_WATCHER_ROUTINE_ID` | See [the watcher](#cross-post-watcher-claude-routine) |

## The thin caller's trigger shape

`examples/site/.github/workflows/cross-post.yml` owns the triggers. It has no
`on: schedule`: the weekly cron (`23 6 * * 1`, the LinkedIn token-age check only) lives
in `examples/site/.github/scheduler.yml`.

```yaml
on:
  push:
    branches: [main]
    paths:
      - '_posts/**'
      - '!_posts/2099-*'   # prod-loop canaries (test_fixture)
      - '!_posts/*-e2e-*'  # e2e specs
  workflow_dispatch:
    inputs:
      post_path: { type: string, required: true }
      dry_run:   { type: boolean, default: true }
      visibility: { type: choice, options: [public, unlisted, direct], default: public }
      targets:   { type: choice, options: [all, mastodon, linkedin, substack], default: all }
```

Its run-name has two forms in practice: `push — …` and `manual — @<actor>`, which the
scheduler's weekly dispatch also gets (`@asd-fleet-workflow-scheduler[bot]`). The
expression keeps a `scheduled — …` branch for a real `schedule` event, which no longer
fires.

The fixture exclusion only saves the run: `cross_post.py detect` itself skips a
post with `test_fixture: true` or a slug starting `e2e-`.

## Nothing posts until the live page passes (#1070)

On a push, after the deploy wait, the job waits up to 25 minutes for this
commit's `page-frame-live.yml` run and posts nothing unless it succeeded. A
failed check, a missing `page-frame-live.yml`, or no verdict in time fails the
run. A fix pushed to the post runs both workflows again; if the page was fine
(a deploy or cache fault), re-run that `page-frame-live` run, then this one. A
dispatch with `post_path` does not wait: dispatching is a person deciding to
post. → `docs/PUBLISHING-UX.md`, "The page frame is checked before and after
publish".

## Dedupe / idempotency

`post-mastodon` resolves the account (`verify_credentials`) and scans its 40
most recent original statuses for a link to the post's URL; a match is
`already-posted` and nothing is sent. Each POST also carries an
`Idempotency-Key` (SHA-256 of the post URL), but Mastodon honors it for only
about an hour, so it does not replace the lookup.

- Lookup refused with **401 or 403** (token lacks `read:statuses`): `::error::`
  and exit, posting neither that post nor any later one in the run (v0.1.111;
  before it the 403 was swallowed and the run posted unchecked).
- Any other lookup failure (5xx, `0` network error, 404, …): warns and posts
  anyway.

## Text formats by target — none of them renders Markdown

A post is Markdown; no target accepts it. Checked 2026-09-29:

| Target | Field | Format | Source |
|---|---|---|---|
| Mastodon | `status` | Plain text. Links count as 23 characters; `#word` becomes a hashtag and `@word` a mention | [statuses API](https://docs.joinmastodon.org/methods/statuses/), [posting](https://docs.joinmastodon.org/user/posting/) |
| LinkedIn | `commentary` | "little text": plain text, reserved characters `\|{}@[]()<>#*_~` backslash-escaped | [little text format](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/little-text-format) |
| LinkedIn | article `description` | Plain text | [Posts API](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api) |
| Substack | subtitle | Plain text | Substack editor |
| Substack | body | Rich text. Pasted Markdown is **not** converted | [DownStack guide](https://downstack.app/blog/markdown-to-substack-complete-guide/) |
| Substack | Note | Rich text from pasted rendered HTML (copied out of a browser) or the editor's formatting controls. Pasted Markdown or HTML source shows literally | Substack editor, checked by the owner 2026-09-29 |

The excerpt feeding the first four is rendered from a real Markdown parse
(`markdown-it-py`) to plain text: inline markup dropped (a link keeps its
text), soft breaks joined, images and raw HTML dropped, a list as `•` lines, a
blockquote as its paragraphs in straight double quotes (v0.1.115; before it the
2026-09-28 LinkedIn post read `> The more time … > > We can do …`).

**A new target lands only with its row in this table, its own renderer if
the plain excerpt does not fit, and a test on a Markdown-heavy post.**

## `<link rel="me">` for each profile (v0.1.116)

List the profiles in `_config.yml`:

```yaml
cross_post:
  profiles:
    mastodon: https://hachyderm.io/@you
    linkedin: https://www.linkedin.com/in/you
    substack: https://you.substack.com
```

The theme's `default.html` renders one `<link rel="me" href="...">` per
non-blank entry in `<head>`, ordered by target name, through
`_includes/rel-me.html` and the `rel_me_urls` filter
(`theme/lib/cms-platform-theme/rel_me_filter.rb`). Absent key: nothing renders.
A value that is not an absolute `https://` URL fails the build, naming the key.
A site with its own `<head>` (jodidaniel.com's home layout) adds
`{% include rel-me.html %}` itself.

Mastodon verifies a profile metadata field linking the site once the page links
back with `rel="me"`. The map is separate from the workflow inputs because
Jekyll cannot read them.

## Substack is paste-by-hand — there's no publish API

After a run with `substack: true`, download the `cross-post-<run_id>` artifact,
open `<slug>.substack.html` in a browser, select all, copy, and paste into a new
Substack draft (Substack keeps pasted rich text, shows pasted Markdown
literally). The artifact also holds `<slug>.substack.md` (also in the job
summary), `<slug>.status.txt` (the Mastodon status) and `<slug>.meta.json`
(title/subtitle/url/slug/date/tags/featured_image). The HTML is CommonMark, so
kramdown-only syntax (attribute lists, footnotes) may differ from the site.

A **quotation post** (first block after any heading is a blockquote) renders
`<slug>.substack.html` as a Substack Note (v0.1.117): bold title, the quote, and
the post URL, which Substack turns into a link card. The attribution line and
the "Originally published at" header are left out; the card carries both. Any
other post renders as the full article.

## Creating the Mastodon app token

On the instance: **Preferences → Development → New application**, scopes
**`profile`, `read:statuses`, `write:statuses`** and nothing else:

- `profile`: the dedupe step reads the account id via `verify_credentials`
  (403 without it; measured 2026-09-22).
- `read:statuses`: the dedupe step lists recent statuses. Without it the run
  refuses to post (see [Dedupe / idempotency](#dedupe--idempotency)).
- `write:statuses`: posting.

Put the token in the site repo's **`MASTODON_ACCESS_TOKEN`** Actions secret.
Until it exists, only the Mastodon step is skipped, with a `::warning::`.

## LinkedIn leg

`post-linkedin` shares each post to the token owner's personal profile through
LinkedIn's versioned REST API:

- **Author.** `GET /v2/userinfo` (OpenID Connect, hence `openid profile`) gives
  the member id; author is `urn:li:person:<sub>`. A 401 there means the token
  expired or was revoked.
- **Article card.** `POST /rest/posts` with `content.article`: `source` (post
  URL), `title` (≤ 400 chars), `description` (excerpt, ≤ 4000 chars). LinkedIn
  does not scrape an image, so with a `featured_image` the leg calls
  `POST /rest/images?action=initializeUpload`, `PUT`s the bytes to `uploadUrl`
  and sets `article.thumbnail`. Any failure there is a `::warning::` and the
  post goes out without a thumbnail. The `PUT` carries the bearer token, so an
  `uploadUrl` outside `https://*.linkedin.com` is refused.
- **Little-text escaping.** Title and excerpt in `commentary` are
  backslash-escaped (`little_text_escape`); each tag becomes
  `{hashtag|\#|Word}`. No URL in the commentary (the card has it). Capped at
  2900 characters: excerpt truncated at a word boundary, then hashtags dropped;
  an over-long escaped title is cut without splitting an escape, preferring a
  word boundary.
- **`LinkedIn-Version`.** Every `/rest` call sends
  `LinkedIn-Version: <LINKEDIN_API_VERSION>` (a `YYYYMM` constant in
  `cross_post.py`) and `X-Restli-Protocol-Version: 2.0.0`. A sunset version
  (about a year old) gets **HTTP 426**; the error names the constant to bump.
- **No dedupe, so one-shot.** LinkedIn has no idempotency key or cheap "already
  shared" lookup, so the leg fires only on a newly published post (or a
  dispatch naming one) and never retries. Re-run one leg with `targets`.
- **A failed Mastodon leg does not skip LinkedIn** (v0.1.114, after
  adamdaniel.ai run 36430252461). `Post to Mastodon` has `continue-on-error`;
  LinkedIn still waits on every earlier gate; a final `Fail if the Mastodon leg
  failed` step turns the run red.
- **No retry on 5xx.** A 5xx or `HTTP 0` MAY have created the post; the error
  says to check the profile before re-dispatching with `targets=linkedin`. The
  leg continues with remaining posts and exits 1 if any failed.
- On `201`, the `x-restli-id` URN becomes
  `https://www.linkedin.com/feed/update/<urn>/`, printed as `Posted: <url>` and
  written to `cross-post-out/<slug>.linkedin.json` as `{"urn", "url"}`.

Neither leg prints the token, an `Authorization` header or a response body;
errors are `HTTP <status>` only.

## Activating LinkedIn for a site

adamdaniel.ai was activated this way on 2026-09-22
(https://github.com/Adam-S-Daniel/adamdaniel.ai/issues/3776). Only the profile
owner can do it. The token goes straight from LinkedIn into a GitHub secret,
never into chat, a log or a file.

1. **Create a LinkedIn Company Page** if there is none: a developer app needs a
   default page. linkedin.com → **For Business** → **Create a Company Page** →
   **Company**; set the site URL as the website. It only anchors the app; posts
   still go to the member's profile.
2. **Create the app** at https://www.linkedin.com/developers/apps/new with that
   page and any square logo.
3. **Verify the app**: **Settings** tab → **Verify** → **Generate URL**; open it
   as the page's super admin and confirm.
4. **Add two self-serve products** (**Products** tab): **Share on LinkedIn**
   (`w_member_social`) and **Sign In with LinkedIn using OpenID Connect**
   (`openid profile`). Neither needs a review. The **Auth** tab then lists all three scopes.
5. **Mint the token** at
   https://www.linkedin.com/developers/tools/oauth/token-generator: pick the
   app, tick `openid`, `profile`, `w_member_social`, approve. It lives 60 days;
   no client secret or refresh token is needed.
6. **Store it and its mint date** from the owner's terminal (the first command
   prompts for the value):

   ```bash
   gh secret set LINKEDIN_ACCESS_TOKEN -R <owner>/<site>
   gh variable set LINKEDIN_TOKEN_MINTED -R <owner>/<site> --body YYYY-MM-DD
   ```

7. **Turn the leg on**: `linkedin: true` in the thin caller (the other LinkedIn
   lines are already in the template).
8. **Dry-run**: dispatch with `dry_run: true`, `targets: linkedin`. Green proves
   the token (the member id is resolved) and prints the commentary and card
   without posting. LinkedIn has no private visibility, so the first real post
   is the next newly published one.

## Rotating the LinkedIn token

The token lives **60 days** and cannot be refreshed without re-consent. From
`LINKEDIN_TOKEN_MINTED`, the posting leg warns from day 50 and refuses to post
(no request) from day 60; the weekly scheduled run goes red from day 50 on
purpose, so scheduled-run-health files an issue in time.

1. Mint a new token (step 5 above; same app, same three scopes).
2. Overwrite both values:

   ```bash
   gh secret set LINKEDIN_ACCESS_TOKEN -R <owner>/<site>
   gh variable set LINKEDIN_TOKEN_MINTED -R <owner>/<site> --body YYYY-MM-DD
   ```

3. Dispatch with `dry_run: true`, `targets: linkedin`; green confirms it.

The weekly run goes green on its next schedule and scheduled-run-health closes
its issue after a clean window. To re-post one refused while the token was
dead, dispatch its `post_path` with `targets: linkedin`, `dry_run: false` —
after checking the profile (a refused post made no request; a 5xx one may have
landed).

## The default is a no-op, on purpose

The unchanged template has `prod_url: https://example.com`,
`mastodon_instance: ""`, `linkedin: false`, `substack: false`. A post push then
runs detect, prints the not-configured notice and stops: no posting, render or
artifact; the weekly run does nothing. Turning a leg on is one `with:` line
plus, for Mastodon or LinkedIn, a secret.

## `await-prod-deploy` by local path, not a remote pin

The reusable checks this repo out into `.cms-platform/` at `platform_ref` and
calls `uses: ./.cms-platform/.github/actions/await-prod-deploy`, never
`Adam-S-Daniel/cms-platform/.github/actions/await-prod-deploy@<ref>`. A
consumer enforcing `sha_pinning_required` rejects a cross-repository composite
referenced by tag at job setup, and platform composites are never SHA-pinned
fleet-wide (`docs/PIN-CONSISTENCY.md`). The prod-loop reusables
(`cms-publish-loop-prod.yml`, `cms-publish-loop-host.yml`,
`cms-media-roundtrip.yml`) do the same (`cms-scheduled-publish-loop.yml` has no
`await-prod-deploy` step).
Lint-locked by `scripts/cross_post/tests/test_workflow_shape.py`: no
`Adam-S-Daniel/cms-platform/.github/actions/` text, and the local path is used.

## Cross-post watcher (Claude routine)

The last step, "Fire the cross-post watcher", fires a Claude Code routine that
audits the cross-posts, backfills what is missing and notifies. Routine
`trig_013iDZwBZ5mY5zcAayas6ASW`:
https://claude.ai/code/routines/trig_013iDZwBZ5mY5zcAayas6ASW.
Its procedure, its settings and the prompt to paste are in
[`CROSS-POST-WATCHER.md`](CROSS-POST-WATCHER.md).

**When it fires** (`!cancelled()`, so also after a failed leg; last, so it never
masks the Mastodon-failure step):

- Every `push` run of a site with a leg configured, whether or not detect found
  a post (a missed detect is the bug it exists to catch).
- A scheduled run whose token-age check failed.
- A scheduled run while any `cross-post-ledger` issue is open on that site
  (owner decision, cms-platform#1273, 2026-12-14), so a ledger waiting on a late
  Substack paste is checked weekly. At most one fire per site per week.
- **Never on `workflow_dispatch`**: the watcher backfills by dispatching, so it
  would loop.

**Substack.** The owner still pastes by hand; the watcher verifies the paste
from the owner's public Substack feed and ticks the ledger issue's box. How a feed
item matches a post, and when the ledger closes: `CROSS-POST-WATCHER.md`. The
routine's Claude environment allows `substack.com` (its network allowlist lives in the
`_agent-guidance` repo).

**Wiring (per site):** secret `CLAUDE_ROUTINE_CROSSPOSTWATCHER` (bearer token)
and repository variable `CROSS_POST_WATCHER_ROUTINE_ID` (routine id). The
reusable reads the variable directly (`vars` resolves to the caller repo's), so
the caller has no `with:` key for it.

**Fail-open.** Variable unset: nothing fires. Secret empty: `::warning::`, exit
0. Non-2xx: the step fails with the status code only, never the body. The
payload carries repository, event, run URL, head sha and detect's
`changed`/`count`, no secrets or personal data. Limit: 30 fires per hour per
routine.

## Testing

`cross_post.py` is stdlib + PyYAML (plus `markdown-it-py` for the excerpt);
every HTTP function takes an injectable transport, so no test touches the
network. `python3 -m pytest scripts/cross_post -q`:

| File | Covers |
| --- | --- |
| `test_detect.py` | front matter, slugging, site settings, `newly_published`/`is_fixture`, `detect_from_git` (fake `git` and a real throwaway repo) |
| `test_render.py` | excerpt fallback chain, hashtags, the exact Mastodon status (length-cap truncation), `substack_markdown` rewriting |
| `test_mastodon.py` | `verify_live` polling, auth header, idempotency key, dedupe skip, dry run, no-token skip, error body never printed |
| `test_linkedin.py` | little-text escaping and hashtags, commentary truncation, token-age edges (49/50/59/60, missing, garbage), zero-request paths, author, exact `/rest/posts` request, `x-restli-id` → URL + `<slug>.linkedin.json`, thumbnail failures, 401/426/5xx/0 messages, continue-then-exit-1, error body never printed |
| `test_cli.py` | `detect`/`render`/`post-mastodon`/`post-linkedin`/`check-linkedin-token` end to end on a `tmp_path` site |
| `test_stale_ledgers.py` | the stale-ledger age rule (14 days exactly is not stale), paging, a refused listing or a crash is a notice with no body and exit 0 |
| `test_workflow_shape.py` | the reusable + template shape lints |

`self-ci.yml`'s `python-unit-tests` job runs it on every PR; it is a required
context (`repo-settings.yml`'s `platform-main` ruleset, #525).

## Related

- `.github/workflows/cross-post.yml` (reusable),
  `examples/site/.github/workflows/cross-post.yml` (thin caller),
  `scripts/cross_post/cross_post.py` (module).
- `.github/actions/await-prod-deploy/action.yml`: gates the run on the merge
  being live.
- `docs/PIN-CONSISTENCY.md`: why a composite is pinned by tag, or invoked by
  local path across a repository boundary.

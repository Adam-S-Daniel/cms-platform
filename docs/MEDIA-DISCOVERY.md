# Media discovery

A weekly job that finds new talks, podcasts, press mentions, articles and
briefs about a site's person and proposes each as an ordinary `/admin` entry
waiting for review. Nothing reaches the live site until a human presses
Publish.

- Reusable: `.github/workflows/media-discovery.yml`; thin caller
  (platform-dictated, every consumer carries it):
  `examples/site/.github/workflows/media-discovery.yml` (Mondays, `0 13 * * 1`, in the site's
  `.github/scheduler.yml`).
- Code: `scripts/media_discovery/`; tests in `scripts/media_discovery/tests/`,
  run by self-ci's `python-unit-tests` lane.
- Per-site switch: `.github/media-discovery.yml` in the site repo. Without it
  the run is a green no-op of a few seconds.

## Contents

- [What one run does](#what-one-run-does)
- [The verification rules (phase 1, precisely)](#the-verification-rules-phase-1-precisely)
- [Site configuration: `.github/media-discovery.yml`](#site-configuration-githubmedia-discoveryyml)
- [Secrets and variables (set on the site repo)](#secrets-and-variables-set-on-the-site-repo)
- [Results file (`findings.json`)](#results-file-findingsjson)
- [Modes](#modes)
- [Reviewing a find in /admin](#reviewing-a-find-in-admin)
- [Cost](#cost)
- [Security model](#security-model)

## What one run does

1. **Ask** (`llm.py`). One streaming request to Claude Opus 5.5
   (`claude-opus-5-5`) with web search (≤ 25), web fetch (≤ 25) and
   `submit_candidates`, a client tool whose strict input schema is the
   candidate list. The model has no tool that writes. Adaptive thinking at
   `effort: high`, up to 5 `pause_turn` continuations, server-side refusal
   fallback (`fallbacks: "default"`, beta `server-side-fallback-2026-07-01`). A
   refusal, a `max_tokens` cut-off, or no `submit_candidates` call yields zero
   candidates and a `::warning::`, not a failure.
2. **Validate** every candidate in code (`candidate.parse_candidates`); the
   strict schema is a convenience, not the check.
3. **Skip duplicates** (`dedupe.is_duplicate`, then `dedupe.match` against the
   results file and the run's earlier finds; see [Duplicates](#the-verification-rules-phase-1-precisely)).
4. **Re-fetch and corroborate** every cited URL (`fetch.fetch`,
   `corroborate.verify`). For an unconfirmed candidate, sources that failed in a
   way a browser can fix (HTTP 403, 406, 429, 503, an identity check that found
   no name, or no match) are re-fetched once in headless Chromium
   (`browser.py`) and verified again; the better verdict wins. The run line
   adds `browser_retries` and `browser_rescued`.
5. **Propose.** Each confirmed find becomes one pull request shaped exactly like
   a Decap editorial-workflow entry (live mode), or a line in the email
   (email-only).
6. **Email** one plain-language digest (`render.render_digest`):
   - Subject starts with the site's host and "new mentions". Body: each
     confirmed find (in live mode, as a draft waiting in the editor), then each
     find that did not check out with a plain reason per page
     (`corroborate.Problem`). Email-only is the normal case, so the email never
     calls itself a preview or describes live mode.
   - Each URL sits alone on its line (mail clients take a following colon as
     part of a URL). Under it: the page's listed author ("By ...", from byline
     `<meta>`, else JSON-LD, else PDF metadata) and the passage around the
     person's name (`corroborate.SourceNote`). The passage is the identity
     check's own snippet, so it is only quoted from a name occurrence with an
     identity marker nearby and no exclusion marker; a page about a namesake is
     never excerpted (its author may still show). A blocked or non-2xx page gets
     neither. Both go through `_clean` (one line, no control or format
     characters, capped), and a `://` in them gets a word joiner so it cannot
     become a second link.
   - No email when there is nothing to list; a find the results file already
     holds is not listed again. When this run wrote the results file to the site
     repo, the email opens with a link to `<admin URL>/media-search.html`.
7. **Record** every find in `findings.json` ([Results file](#results-file-findingsjson)).

## The verification rules (phase 1, precisely)

**Candidate validation** (`candidate.py`). `kind` ∈ `upcoming_talk`,
`past_talk`, `podcast`, `press`, `authored_article`, `brief_testimony`. `title`
non-empty, ≤ 300 characters; `outlet` a string; `date` a real `YYYY-MM-DD` or
`YYYY-MM`; `end_date`, if given, a full `YYYY-MM-DD`; every URL http(s) with a
host. Caps: 8 supporting URLs, 600-character evidence quotes, 1,500-character
reasoning. An invalid candidate is dropped and counted, never repaired.

**Duplicates** (`dedupe.py`). URLs are normalized: scheme lowercased, leading
`www.` and default port dropped, `utm_*`/`fbclid`/`gclid` removed, query
sorted, fragment and trailing slash dropped. A candidate is skipped when any
URL is named in an earlier `media-discovery`-labeled PR, open or closed (each
body starts `<!-- media-discovery:v1 url=... -->`), so a rejected find never
returns.

Everything else goes through ONE match rule, `dedupe.match` (ported to the
New mentions page as `MediaSearch.matchItems`; both test suites run
`scripts/media_discovery/tests/match_cases.json`). Each side is its normalized
URLs, primary URL, title, date (`YYYY-MM-DD`, `YYYY-MM`, `YYYY` or none) and
outlet.
Two dates *agree* when either is missing or one starts with the other
(`2026-03` agrees with `2026-03-12`, not with `2025-10-01`); they are the *same
day* only when both are full and equal. Text is folded (NFKC, lowercase, "ß"
as "ss") before it is compared.

- **same**: the candidate's primary URL is any URL of the other item; or they
  share a URL and are the same day; or their titles are equal (letters and
  digits only) and the dates agree.
- **possible**: not same, but they share a URL; or they are the same day and
  have the same outlet (same comparison as titles) or similar titles (at least
  two shared words, at least 60% of the shorter title's words, not counting a
  few small words such as "the" and "of").

A candidate is compared with every item in the media and events folders,
hidden ones (`published: false`) included (media: the
`collections.media.order_by` key as the date, `source` as the outlet; events:
`start_date`, `org`), every finding in `findings.json` (decided or not, except
its own id) and every earlier candidate of the same run (confirmed or not).
**same** as a site item, a decided or confirmed finding, or a confirmed find of
this run → not verified, recorded or emailed, counted in `duplicates`; when the
match is an earlier finding, its `last_seen` moves. **same** only as an
undecided, unconfirmed find → verified anyway, since this copy may confirm the
mention: confirmed, it is listed with that find first in its
`possible_duplicates`; not confirmed, it is dropped like the above. **possible** → handled as
usual, and the finding carries `possible_duplicates` (up to three); the email
says "Possibly already on the site: <title>" under it ("Possibly the same as
another find" when the match is a find not added). Before the file is written,
every undecided finding is compared with the site items again: **same** sets
`duplicate_of`, **possible** refreshes the site entries of
`possible_duplicates`.

The New mentions page moves an undecided find out of New when it carries
`duplicate_of`, is **same** as a find already added, or is **same** as a find
skipped before it was first seen (`first_seen`; skipping one of two twins
listed together leaves the other in New); the Skipped tab lists it as "Already on the site" or "Same as a find you added/skipped",
linked, with no Undo. An undecided find with a **possible** match (another
find, compared on the page, or `possible_duplicates`) shows "Possible duplicate
of <title>", linked to the item in the website editor (a site item or an added
find) or to the other find's page.

**Talk timing** (`corroborate.effective_kind`). The model's label is ignored: a
talk is `upcoming_talk` when its end date (or only date; a bare month counts as
its last day) is today or later, else `past_talk`.

**A source qualifies** (`corroborate.verify`) when all hold:

- HTTP 2xx with an HTML, plain-text or PDF body. A PDF (`application/pdf`, or
  `application/octet-stream` starting `%PDF-`) is read with pypdf, ≤ 15 MB, its
  first 40 pages; encrypted or malformed counts as unreadable, never a crash.
  A browser-rendered page must pass every rule here unchanged.
- Neither the cited nor the final (post-redirect) URL is on a blocked domain
  (by registrable domain).
- **Identity** (`identity.py`): a configured name appears as a whole phrase
  (case-insensitive, any whitespace) with an identity marker within
  `near_chars` and no exclusion marker within `near_chars` of that same
  occurrence. An all-capitals marker (acronym) matches case exactly.
- **Support**: the candidate's year appears as a standalone number in the
  normalized text (NFKC, ASCII quotes and dashes, casefolded, whitespace
  collapsed), and the page names the item: the normalized title, or ≥ 60%
  (rounded up) of the title's distinctive words as whole words (stopwords and
  bare numbers excluded). A supporting page may instead name the outlet (talk
  kinds only), or carry one of the model's verbatim evidence quotes for that
  URL (≥ 20 characters) plus a distinctive title or outlet word. The primary
  page must always name the item.

**Independence.** Two pages share a cluster when they share a registrable
domain (last two labels, or three under short multi-part suffixes such as
`co.uk`) or their 8-word shingles have Jaccard ≥ 0.6 (a syndicated press
release). **Confirmed** = the primary source qualifies and another qualifying
source sits in a different cluster.

**Authoritative sites.** A site can list hosts where the person publishes in
their own name (`sources.authoritative_domains`, such as a firm blog that
carries their author feed). A primary page there needs no second source, and
its identity check accepts the name without a marker nearby, because the site
publishes only this person among those who share the name. Everything else
still applies: the name must appear, no exclusion marker may sit near it, and
the page must name the item and its year. Trust matches the host and its
subdomains, never the wider registrable domain, and holds only when both the
cited URL and the post-redirect URL are on it. The model is told it may leave
`supporting_urls` empty for such an item. A host on both this list and
`blocked_domains` is a config error.

**Byline sites.** A group blog where the person is one of several authors
(`sources.byline_domains`, such as a firm practice blog) gets the same
one-page trust, but only for a post whose listed author names the person.
The byline is the page's author metadata (`<meta name="author">`,
`article:author`, `parsely-author` and the like, or JSON-LD `author`), the
same value the digest prints as "By …"; a name form from `person.names` must
appear in it whole-word, case ignored. A page that names the person only in
its text (a sidebar, a co-author's bio) still needs a second site. The same
host, redirect, title, year and exclusion rules apply.

**Rendering** (`render.py`). Upcoming talks go to the events folder (slug
`<YYYY-MM-DD>-<title-slug>`; no full date → reported unconfirmed); everything
else to the media folder (slug `<weight>-<title-slug>`, categories Talks &
Panels, Podcasts & Interviews, Press Coverage, Articles & Commentary, Briefs,
Testimony & Reports). In live mode a new media item is placed newest-first in
its category and the items after it move down one weight (`placement.py`, kept
in step with `placeMedia` in `theme/admin/media-search.js`). A site that orders
media by date instead (`collections.media.order_by`, below) gets no weight and
no number prefix: the slug is `<title-slug>`, the entry carries the find's date
under that key as a quoted `"YYYY-MM-DD"` (the first of the month when only the
month is known), leaves `date_display` out for the site to derive, and no other
item is read or changed, so an add is one file. Every value is one
line, stripped of control and Unicode format characters (bidi overrides,
zero-width), capped at 300 characters. PyYAML writes the front matter and does
the quoting; values are raw web text, **not HTML-escaped**, so a consuming site
must escape them where printed (Liquid `| escape`). The branch is
`cms/<collection>/<slug>`, which makes Decap treat the PR as its own entry.

## Site configuration: `.github/media-discovery.yml`

```yaml
person:
  # Every form of the name that appears in bylines, filings and programs.
  names: ["Pat Rivera", "Pat Q. Rivera", "Patricia Quinn Rivera"]
  # At least one must appear near the name on every qualifying page.
  identity_markers: ["Northwind Legal", "Office of Data Policy", "ODP"]
  # Someone else with the same name; a page that ties the name to one of
  # these is not about the subject.
  exclusion_markers: ["Bluebird Advisors"]
  # How close, in characters, a marker must be to the name (1-5000, default 600).
  near_chars: 600
sources:
  # Left out of search results and never counted as a source (registrable domains).
  blocked_domains: ["content-farm.example.net"]
  # https pages the model checks first (a bio page, a speaking page, an RSS feed).
  seed_urls: ["https://www.example.com/people/pat-rivera"]
  # Hosts where the person publishes in their own name; a page there confirms
  # an item without a second site ("www." dropped, subdomains included).
  authoritative_domains: ["insights.example.com"]
  # Group blogs; a post there confirms without a second site only when its
  # byline (author metadata) names the person.
  byline_domains: ["groupblog.example.com"]
# Extra search phrasing for the model.
search_hints: ["Pat Rivera data policy panel", "Rivera Northwind Legal webinar"]
# Optional; these are the defaults.
collections:
  media: {folder: _media, weight: 1}
  events: {folder: _events}
```

`collections.media.order_by` (optional) names the front matter key a site
orders its media by, newest first, instead of a hand-typed `weight`, for
example `order_by: sort_date`. It must be a plain key (lowercase letters,
digits and underscores, starting with a letter), cannot be one Jekyll or the
site already uses (`date`, `url`, `weight`, ...), and cannot be set together
with `weight`. The admin build reads the same setting and injects it as
`window.CMS_MEDIA_ORDER_BY` (`theme/lib/cms-platform-theme/media_order.rb`, both
render paths), so the New mentions page writes a find the same way, including
a find the search saved before the site switched (its weighted entry is
written again with the date). Without it, nothing changes.

Unknown keys are an error: a typo fails the run with an `::error::`.

## Secrets and variables (set on the site repo)

| Knob | Kind | Needed for | Without it |
| --- | --- | --- | --- |
| `MEDIA_DISCOVERY_ANTHROPIC_API_KEY` | secret (`anthropic_api_key`) | any run | `::notice::` naming it; green no-op |
| `MEDIA_DISCOVERY_SMTP_USER` | secret (`smtp_user`) | the email; the From address unless `MEDIA_DISCOVERY_MAIL_FROM` is set | `::notice::`; no email |
| `MEDIA_DISCOVERY_SMTP_PASSWORD` | secret (`smtp_password`) | the email | `::notice::`; no email |
| `MEDIA_DISCOVERY_MAIL_TO` | secret (`mail_to`) | the email; comma-separated recipients | `::notice::`; no email |
| `MEDIA_DISCOVERY_MAIL_FROM` | secret (`mail_from`) | optional From address when it differs from the SMTP login (the account must be allowed to send as it, e.g. a Fastmail alias). Not a single address → ignored with a `::warning::` | the SMTP login |
| `MEDIA_DISCOVERY_MODE` | variable | `live` opens PRs | email-only |
| `MEDIA_DISCOVERY_REVIEWERS` | variable | comma-separated logins requested on each PR | none requested |
| `CMS_AUTOMATION_APP_ID` | variable | live mode (the PR-writing App) | email-only, with a `::notice::` |
| `CMS_AUTOMATION_APP_PRIVATE_KEY` | secret (`app_private_key`) | live mode; the results file | email-only (notice only in live mode); no results file, silently |
| `MEDIA_DISCOVERY_RESULTS_REPO` | variable (`OWNER/NAME`) | optional results repository. The New mentions page always reads the site repo, so set this only when that page is unused | the site repo |

SMTP defaults to `smtp.fastmail.com:587` with STARTTLS before login; the CLI
reads `MEDIA_DISCOVERY_SMTP_HOST` to override. The reusable derives the `/admin`
link from `_config.yml` (`cms.admin_origin`, else `url`, plus `/admin/`) and the
site name from `title` (else the repo name), with a YAML parser.

By hand:

```bash
PYTHONPATH=<platform>/scripts python3 -m media_discovery run \
  --site-root <site checkout> --repo <owner>/<repo> --mode email-only \
  [--today YYYY-MM-DD] [--no-email]
```

## Results file (`findings.json`)

Each run records its finds on branch `persistent/media-search` of the results
repository, for the `/admin` "New mentions" page (`theme/admin/media-search.js`,
`/admin/media-search.html`). The page reads `findings.json` (written only by
this job) and reads and writes `decisions.json` (what the editor added or
skipped). Code: `results.py` (shape and merge), `github_api.py` (`read_json`,
`write_json`, `ensure_branch`).

A finding has an id (`sha256(normalized primary URL)[:16]`), a status
(`confirmed`/`unconfirmed`), the candidate's fields, `reasons` (per page; a
non-primary page carries its own `title` from HTML `<title>` or PDF metadata,
verbatim) and an `entry` (the draft file, or null when none could be made, e.g.
an event without an exact date; the page then offers only "skip" and says to add
it by hand).

**A find is listed and emailed once.** Per run:

| Id state | Result |
| --- | --- |
| not in the file | added, emailed |
| already confirmed, or decided in `decisions.json` | skipped before fetching (`repeats`), new `last_seen` only |
| unconfirmed, still unconfirmed | reasons refreshed, not emailed |
| unconfirmed, now confirmed, undecided | upgraded, emailed as ready |
| not seen this run | unchanged |

The file is written whenever the run gets far enough to merge (`searched_at`
always moves). A write refused because someone wrote first (HTTP 409 or 422)
is re-read, re-merged and retried once.

**Where it lives.** `vars.MEDIA_DISCOVERY_RESULTS_REPO`, else the site repo.
Branch `persistent/media-search` (the CLI reads
`MEDIA_DISCOVERY_RESULTS_BRANCH` to override), created from the default branch
when missing, so a dedicated results repo **must already have a commit on its
default branch**. The CMS automation App must be **installed on the results
repo** with Contents: write. The workflow mints the App token in both modes
(`contents=write` email-only; `contents=write,pull_requests=write` live),
narrowed to the site repo plus a same-owner results repo, and passes it as
`MEDIA_DISCOVERY_RESULTS_TOKEN`. The editor's own sign-in must be able to read
and write that branch for the page to work.

**Failing soft.** No App token, or the file cannot be read or written: a fixed
`::notice::`, no file, email as usual. The summary line ends
`repeats=N results_written=0|1`.

## Modes

- **email-only** (default, expected): no draft or PR, only the results file. The
  digest lists confirmed finds under "Ready to add"; with the results file on,
  each is added or skipped on the New mentions page, which shows the same author
  and passage per source (from the finding's `sources`, printed with
  `textContent`). Earlier discovery PRs are listed with the read-only
  `GITHUB_TOKEN`; if that fails, the run skips that duplicate check with a
  notice.
- **live**: each confirmed find becomes a PR from the CMS automation App
  (`contents=write,pull_requests=write`, narrowed to the site repo). Never
  `GITHUB_TOKEN`: a PR it opens starts no workflows, so required checks never
  report and Publish could never merge it.

## Reviewing a find in /admin

Each PR shows under **Workflow → In review**, like a saved entry. The PR on
GitHub carries the evidence: every source URL, the domain, the identity marker
that matched and the sentence around the name, plus the model's reasoning.

- **Approve:** open the entry, correct it (title and outlet are copied verbatim
  from the source), then **Publish**. The site's required checks run; the merge
  deploys it.
- **Reject:** **Delete unpublished entry**. Decap closes the PR, which keeps its
  marker and label, so the find is never proposed again.

## Cost

Claude Opus 5.5 is $4 per million input tokens and $20 per million output
tokens; web search is $10 per 1,000 searches (web fetch has no per-use fee
beyond its tokens). A typical run (~40 searches, ~300k tokens read) costs about
$2-4, so about $10-15 a month per site weekly. The per-request caps (25
searches, 25 fetches, 64k output tokens, 5 continuations) bound the worst case.

## Security model

- **The model cannot write.** Its only client tool returns data; code does every
  write after validation, re-fetching and corroboration, and a human publishes.
- **Web content is data.** The system prompt says so, and every model claim is
  re-checked against pages the code fetched itself.
- **SSRF guard** (`fetch.py`): http(s) only; every hop's host must resolve only
  to public (`is_global`) addresses, keeping the runner's link-local metadata
  endpoint and private ranges out of reach; redirects followed by hand (≤ 5),
  re-checked each hop; 20-second timeout; ≤ 3 MB read; only HTML, XHTML, plain
  text and PDF are parsed. Known limit: the check resolves the host and urllib
  resolves it again, so DNS rebinding is not caught; fetched text is never
  logged, which bounds the impact.
- **Browser retry** (`browser.py`): plain headless Chromium, Playwright's
  default user agent, no stealth, fingerprint spoofing or bot-check/CAPTCHA
  workaround. Every request, redirects and subresources included, passes the
  same public-address check (`route_allowed`); images, media and fonts are
  aborted, service workers blocked, downloads refused; a navigation is capped
  at 25 seconds plus up to 5 for network idle. Missing Playwright or Chromium
  skips the retry. `python3 -m media_discovery.fetch_probe --findings FILE
  --site-root DIR` compares both fetchers on a findings.json without the Claude
  API, printing per-URL indexes, statuses, lengths and identity reason codes
  only.
- **Counts-only logs.** The repo and its Actions logs are public. The CLI prints
  counts and fixed messages only: never a title, name, URL, quote or address.
  API, GitHub and SMTP errors are reported by class and HTTP status, never by
  message or body. The one exception is a refused SMTP login: the log shows host
  and port, TLS version, the server's EHLO extensions and AUTH mechanisms, each
  mechanism tried with its reply code and text, and the shape of the user name
  and password (length, whitespace, line breaks, non-ASCII). The reply text has
  every address, the user name, its local part and the password replaced, and
  is one line of ≤ 300 characters. smtplib's debug output is never on (it
  prints the credential-bearing AUTH exchange). Every input, variable and secret
  reaches the CLI through `env:`; the SMTP user, the From address and each
  recipient are masked first.
- **Safe PR bodies** (`render.safe_md`): web text cannot render HTML or links,
  @-mention, reference an issue or close one. Every ASCII punctuation character
  is backslash-escaped (CommonMark 0.31.2 §2.4), and GitHub word joiners break
  each mention, reference and autolink trigger.

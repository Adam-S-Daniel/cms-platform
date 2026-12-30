# The private media archive

A site's `_media` entries link to work published elsewhere, and an archived PDF
copy of each is useful: links rot. But a PDF of someone else's article is their
copyright, so publishing one must be a person's decision, item by item, never a
side effect of uploading a file. Three rules are the whole design:

1. **The PDF bytes never enter the site repo.** Consumer repos are PUBLIC: a
   committed PDF is world-readable at `raw.githubusercontent.com` whatever the
   site renders, and a later `git rm` does not remove it from history. The
   bytes live in a **private S3 bucket**; the repo carries only an object
   *name*.
2. **Default is withhold, and withhold means absent.** With `pdf_public: false`
   (the default) there is no download button *and* the file is never copied out
   of the archive. Hiding a link to a file at a guessable URL is not a gate.
3. **Opening the gate is an editor's explicit act**: one checkbox in `/admin`,
   labeled with what it means.

## Where everything lives

| Thing | Path | Repo |
|---|---|---|
| Bucket (CloudFormation) | `infrastructure/bootstrap/template.yaml` → `MediaArchiveBucket` | cms-platform |
| Deploy-time publish script | **`scripts/publish-opted-in-pdfs.sh`** | cms-platform |
| Reusable editor fields | `theme/admin/field_library.yml` → `archived_pdf_fields` | cms-platform |
| Production wiring | `.github/workflows/deploy-production.yml` → *Publish opted-in archived PDFs* | cms-platform |
| Preview wiring | `.github/workflows/deploy-preview.yml` → same step | cms-platform |
| Automatic capture (daily) | `scripts/media_archive_capture/` + `publish-scheduled-posts.yml` → `pdf-archive` | cms-platform |
| Capture role (CloudFormation) | `infrastructure/bootstrap/template.yaml` → `MediaArchiveCaptureRole` | cms-platform |
| Copy status line in `/admin` | `theme/admin/pdf-archive-status.js` | cms-platform |
| Capture status file | `capture-status.json` on `persistent/media-archive` | **the site repo** |
| Upload / list / presign helper | `scripts/media-archive.sh` | **the site repo** |
| Render a PDF from an article | `scripts/archive-article-pdf.py` | **the site repo** |
| Content model + collection opt-in | `docs/CONTENT-MODEL.md` + `admin/collections.site.yml` `$ref` | **the site repo** |

## Setting up the S3 bucket (one time, per site)

The **bootstrap stack** creates the bucket; nothing is clicked in the console.
It is optional: an empty `MediaArchiveBucketName` creates nothing and changes
nothing.

1. **Name it** `<prefix>-media-archive`, e.g. `jodidaniel-com-media-archive`.

2. **Add it to the site's bootstrap params.** A site that keeps params in its
   gitignored `site-params.env` (copied from
   `infrastructure/site-params.example.env`) adds:

   ```sh
   MEDIA_ARCHIVE_BUCKET=jodidaniel-com-media-archive
   ```

3. **Redeploy the bootstrap stack** through the site's wrapper,
   `infrastructure/bootstrap/deploy.sh` (both consumers ship one; it checks the
   platform out at `platform.lock`'s `platform_ref`). It is an ordinary update:
   one new bucket and one read-only IAM statement, touching no existing bucket,
   distribution or DNS record.

   - **adamdaniel.ai**:
     `MEDIA_ARCHIVE_BUCKET=adamdaniel-ai-media-archive bash infrastructure/bootstrap/deploy.sh`.
     The wrapper must keep exporting `CREATE_APEX_DNS_RECORDS=true` (its
     A-records are stack-managed; a redeploy without it DELETES them; see that
     repo's AGENTS.md).
   - **jodidaniel.com**: `bash infrastructure/bootstrap/deploy.sh`. The wrapper
     pins `MEDIA_ARCHIVE_BUCKET=jodidaniel-com-media-archive` and the bootstrap
     stack name itself. Never source `site-params.env` and call the platform
     script by hand: that file's `STACK_NAME` is the OAuth proxy stack's
     (`infrastructure/README.md`, "The STACK_NAME collision").

4. **Confirm it came out private.** The template blocks public access on all
   four axes and attaches no bucket policy; verify anyway:

   ```sh
   aws s3api get-public-access-block --bucket jodidaniel-com-media-archive
   # expect all four values true
   aws s3api get-bucket-policy --bucket jodidaniel-com-media-archive
   # expect: NoSuchBucketPolicy
   ```

5. **Point the deploys at it.** In the site's thin callers
   (`.github/workflows/deploy-production.yml` and `deploy-preview.yml`):

   ```yaml
   with:
     media_archive_bucket: jodidaniel-com-media-archive
     platform_ref: vX.Y.Z   # production caller only; must equal the uses:@ ref
   ```

   These are the two lines `examples/site/.github/workflows/deploy-*.yml` ship
   commented out. `scripts/check-platform-pin-consistency.js` treats them as
   optional per-site inputs (`OPTIONAL_WITH_KEYS`), so uncommenting them does
   not trip `workflow-content: DRIFT`. **On the production caller, uncomment
   both together**: `platform_ref` fetches the publish script and the
   reusable's default is `main`, so the bucket without the ref would publish
   PDFs from an unpinned checkout, and the pin-consistency check fails exactly
   that pairing. `platform-bump` then moves `platform_ref` with the `uses:@`
   pin. The preview caller already passes `platform_ref`, so it needs only the
   bucket line.

Both inputs default to empty, so a site that skips this deploys as before.

## Putting a PDF in the archive

From the **site repo**, with AWS credentials that can write the bucket:

```sh
bash scripts/media-archive.sh put /path/to/1-fda-amicus.pdf
bash scripts/media-archive.sh list
bash scripts/media-archive.sh audit    # every pdf_archive_file resolves to an object
bash scripts/media-archive.sh link 1-fda-amicus.pdf 900   # presigned URL, 15 min
```

Objects live under `media-pdfs/`. Set the entry's **Archived PDF** field in
`/admin` to the file name, and leave **Let visitors download this PDF** off
unless it may lawfully be republished. (The hint names the routed admin host
at runtime; the reusable field stays site-neutral.)

## Automatic capture (#1192)

A site can have the archive filled for it. Once a day, the `pdf-archive` job in
`publish-scheduled-posts.yml` saves a private copy of each new media item's
linked page and opens one pull request that writes the file names back. An
editor only adds the item and its link; the copy is there within a day. (The
job's cron is `2 14 * * *`, in the site's `.github/scheduler.yml`.)

### Turning it on (per site)

It is off unless BOTH of these are present, so a site that skips it runs as
before:

1. **A `cms.pdf_archive` block in `_config.yml`:**

   ```yaml
   cms:
     pdf_archive:
       bucket: jodidaniel-com-media-archive   # required: the archive bucket
       region: us-east-1                      # optional, default us-east-1
       media_folder: _media                   # optional, default _media
       limit: 25                              # optional, 1-25 per day, default 25
       timezone: America/New_York             # optional, default the site's `timezone`, else UTC
       name_required_categories: ["Talks & Panels"]  # optional, default none
   ```

   `name_required_categories` lists the item `category` values whose pages are
   event pages: a host reuses the URL for next year's event, so the event's
   name and year can still be on a page that is now about another year. For
   those items the title words do not identify a copy (step 4) unless it is an
   Internet Archive capture taken on or before the item's `sort_date`; any
   other copy must name the person, and only captures from on or before that
   date are read (Internet Archive timestamps are UTC, so a capture taken late
   on the event day in a US time zone counts as the next day and is not read).
   An item in one of these categories with no readable `sort_date` needs the
   person's name on every copy, live or archived, from any date. Without a
   person (no readable `.github/media-discovery.yml`) no copy names anyone,
   so an item in these categories can pass only on an archive capture from on
   or before its date, and one with no readable `sort_date` cannot pass.

   A block that does not parse fails the job with a message naming the key.
   Both render paths then inject `window.CMS_PDF_ARCHIVE=true` into `/admin`,
   which turns on the status line below.

2. **The capture role, passed as a secret.** The bootstrap stack creates
   `<prefix>-media-archive-capture` alongside the archive bucket (only when the
   bucket is created) and outputs its ARN as `MediaArchiveCaptureRoleArn`. Store
   it as the site repo secret `MEDIA_ARCHIVE_CAPTURE_ROLE_ARN`. The thin caller
   (`examples/site/.github/workflows/publish-scheduled-posts.yml`) passes it and
   grants `id-token: write` and `issues: write`; `platform-bump` reconciles all
   of it into a consumer's caller.

The job also needs `CMS_E2E_PAT` (it opens the pull request), as the other
content-writing jobs do; without it the job fails loudly rather than saving
copies nobody can see.

### What one run does

`python3 -m media_archive_capture run` (in `scripts/`):

1. **Lists the items** in `media_folder` that have an `article_url` and no
   `pdf_archive_file`, reading front matter with a YAML parser. It skips items
   with `pdf_public: true` (an editor already decided about that file), items
   already in an open `cms/*/pdf-archive-<run>` pull request, and items the
   status file says to leave alone. Newest first, at most `limit`, within a
   30-minute budget.
2. **Gets a PDF of the page.** A link that is already a PDF is kept as it is.
   Anything else is opened in Chromium and printed with `page.pdf()`, with a
   short provenance block (source, link, date saved, and the Internet Archive
   capture when one was used), built with DOM `textContent`. The block goes
   inside the page's `main` or `article` when it has one, because some print
   stylesheets (PubMed Central's) hide everything else; if the printed PDF
   still lacks it, the page is printed again with the block at the top of
   `body`, and a PDF without it is refused.
3. **Keeps the browser on public addresses.** The plain download checks every
   redirect hop. In Chromium, every request (page, image, script, worker) is
   fetched one hop at a time, so a redirect's target is checked before
   Chromium follows it; WebSockets never connect; service workers and
   downloads are off. Chromium runs with only `PATH`, `HOME`, `LANG` and `TZ`
   in its environment, and the checkout keeps no token in `.git/config`, so a
   hostile page has no credential in reach. (The address is resolved again
   when the request is made, so DNS rebinding is narrowed, not closed.)
4. **Checks the PDF before keeping it:** it starts with `%PDF-`, ends with
   `%%EOF` and has at least one page (an archive download can be cut off); at
   least 800 characters of body text outside the provenance block; the page
   names the person (the name forms in `.github/media-discovery.yml`, read
   from the whole rendered page, bylines included) or carries 60% of the
   item's title words, never counting the block's own URL (title words alone
   are not enough for an item in `name_required_categories`, above); no "not found",
   sign-in or bot-challenge wording near the top; and no paywall offer
   ("already a subscriber", "start your free trial", ...) anywhere in a page
   under 3,000 characters, since a stub such as Law360's passes on length.
5. **Falls back to the Internet Archive** when the live page fails, or passes
   without naming the person (a firm blog that now credits only the firm): up
   to three distinct existing captures, newest first, through the same checks,
   preferring one that names the person; a capture that fails moves on to the
   next. It only reads; it never asks the Internet Archive to save a page.
   The job's own requests to web.archive.org (each capture lookup, each
   download, each archived page the browser opens) go through one gate: they
   are spaced at least 12 seconds apart. A refused one (a 429 or a 503) or
   one that got no answer (a timeout, a network failure, or a failed browser
   load) is retried once, after 60 seconds. Two refusals
   (429 or 503) in a row, across requests, stop the archive for the rest of
   the run; no answer neither counts toward that nor resets the count, since
   a download too large to finish in time or a page that never loads would
   do the same on every run. None of these requests starts, and no retry or
   spacing wait begins that would end, more than three minutes after the
   item's first archive request or past the 30-minute budget. The files an
   archived page loads while it renders (its images, styles and scripts,
   which the Internet Archive serves too) and the redirect hops within one
   request do not go through the gate, nor does an item whose own link is a
   web.archive.org address. A request already under way is not cut: a
   download's 90-second deadline is checked only before each redirect hop and
   between reads of the body, while every socket operation (connecting to an
   address, the TLS handshake, each receive) times out after 30 seconds
   without data, so a server that keeps trickling bytes into its headers or
   a chunk header can hold a download longer; a page load waits up to 30
   seconds to load, 5 more to go quiet, and up to 30 more for its text. So an
   item can run past its three minutes, and the step past the
   30-minute budget; the job's 50-minute limit is the hard stop. An item's
   live page is not cut either. An item left with no copy because the run's
   budget cut its archive check short is not charged an attempt, and it and
   every item after it that needs a capture wait for the next run (copies
   saved on earlier runs are still named). An item left with no copy after
   the archive stopped answering (two refusals in a row, in this item or an
   earlier one) is not charged either: it is a deferral, recorded in the
   status file with the live page's failure and the next day's date, and the
   items after it still get their live pages tried; the job log then carries
   a `::warning::` with their number. The third deferral in a row is charged
   as a failure with the live page's class, so an archive that refuses every
   run still lets each item reach "stopped" (jodidaniel.com run 48474188463
   left all 25 due items deferred with nothing on record). An item that used
   up its own three minutes is charged like any failure, even when its last
   archive request was refused.
   An item whose live page already gave a copy (one that does
   not name the person) keeps that copy, and the run goes on. The log has one
   line per item tried, by number only, with its outcome and time.
6. **Uploads** to `media-pdfs/<slug>.pdf` with `If-None-Match: *`, so an
   existing object is never overwritten; when the name is taken it uses
   `<slug>-<yyyymmdd>.pdf`, then `-2` to `-4` after that. With every name taken
   the item fails (and is retried). An archive that refuses the upload is a
   setup problem, not the item's: the item is not charged, the run tries no
   more captures and leaves the remaining items for a later run (it still
   names copies saved on earlier runs), and it prints one `::error::`.
7. **Writes two lines** into the item's front matter, `pdf_archive_file` (a
   quoted string from the YAML emitter) and `pdf_public: false`, then re-parses
   the file (refusing a key that appears twice) and refuses the edit unless the
   data is the same plus those keys.
8. **Opens one pull request** on a `cms/<collection>/pdf-archive-<run>` branch,
   labeled `cms/ready` so it merges on its own once the required checks pass.
   At most one is open at a time; one open longer than three days gets a
   warning in the run, because no new copies are saved until it merges.

The run log prints counts and fixed sentences only: never a title, a link or a
file name, because the site repo and its logs are public.

What it leaves to a person: a page behind a bot wall (Cloudflare turned away
both a plain download and a browser for DirectTrust's pages) ends as
`blocked`, and a paywalled article ends as `paywall_or_sign_in`, even when a
copy exists elsewhere, such as a firm's hosted reprint of a Law360 piece. Both
show up in the stopped-items issue, where a person can find the other copy and
add it by hand (`scripts/media-archive.sh put`). These cases come from
archiving jodidaniel.com's existing items by hand (jodidaniel.com#686).

### The status file, and when it gives up

Each attempt is recorded in `capture-status.json` on the site repo's
`persistent/media-archive` branch (created by the job; give it a
deletion-only ruleset in repo-settings' `fleet.yml`). Per item: `state`
(`saved`, `retrying` or `stopped`), `attempts`, `last_try`, `next_try`,
`failure`, and for a saved copy its `file` and whether that name has `landed`
on the default branch. A retrying item the archive's refusals put off also
has `archive_deferrals`, the deferrals in a row (absent means 0); an item
deferred before its first charged try has a `retrying` record with 0
`attempts` and no `last_try`. A charged try or a saved copy clears the count.
The file stays `version: 1`: the key is optional and older files read as 0.

The file is written after every saved copy, not only at the end, so a run
that is cancelled or killed later still leaves each uploaded copy on record
and the next run names it instead of saving it again. Each write carries
everything the run has noted so far, failed tries included, so a run that
dies loses only what it noted after its last successful write.

A failed item is tried again the next day, then 7 days later, then no more.
The failure classes are `blocked`, `paywall_or_sign_in`, `not_found`,
`too_short`, `name_not_found` and `error`. A copy that was uploaded but whose
pull request did not merge is reused, not captured again. An archive that
refuses an upload is a setup problem: nothing is counted against any item,
the run tries no more captures and leaves the rest for a later run, and it
prints one `::error::`.

### What the editor sees

- **In `/admin`**, under the **Archived PDF** field
  (`theme/admin/pdf-archive-status.js`), one line read from the status file:
  a copy saved on a date; waiting for a copy within a day of publish; trying again
  on a date, with the reason; or stopped, with the reason and that a copy has
  to be added by hand. An item with no link says no copy is made
  automatically. A file name typed by hand gets no line. The file is read
  with the editor's GitHub sign-in only, so a test or local backend reads
  nothing from GitHub and shows no line.
- **One GitHub issue**, labeled `pdf-archive` and found by a marker comment,
  lists every stopped item as its `/admin` edit link plus the plain reason.
  The job opens it when the first item stops, updates it, and closes it when
  the list is empty. It writes with the job's own `GITHUB_TOKEN`
  (`issues: write`), so the PAT's Issues permission does not matter here
  (#1381). Titles go through `render.safe_md`.

To retry a stopped item, delete its entry from `capture-status.json`; to keep
one from ever being tried, give it `{"state": "stopped"}` in the status file, or put a
file name in by hand.

## Uploads from a person's own browser

The daily job runs on a GitHub runner, and some publishers turn it away (a bot
wall, a sign-in). A person's own browser usually gets through, so a site can
run a job on that person's computer that saves the page there and uploads the
file. That job needs to write to the archive without an interactive sign-in
that expires, so the bootstrap stack can create an IAM user for it with the
capture role's grant and nothing else:

- **Turn it on** with `MEDIA_ARCHIVE_UPLOADER=true` on a bootstrap redeploy
  (only with `MEDIA_ARCHIVE_BUCKET`). Unset keeps the deployed stack's value,
  so a later redeploy without it never deletes the user or its key. The user
  is `<prefix>-media-archive-uploader`.
- **Its grant** is the one managed policy the capture role also uses,
  `MediaArchiveCreateOnlyPolicy`: a new object under `media-pdfs/`, and only
  with `If-None-Match: *`. It cannot read, list, overwrite or delete, and it
  has no console password.
- **Its access key is made by hand**, never by the stack (a key in a stack
  output would be readable by anyone who can describe the stack). The
  operator runs, with an admin sign-in, on the computer that will use it:

  ```sh
  aws iam create-access-key --user-name <prefix>-media-archive-uploader \
    --query 'AccessKey.[AccessKeyId,SecretAccessKey]' --output text |
  { read -r id secret
    aws configure set aws_access_key_id "$id" --profile media-archive-uploader
    aws configure set aws_secret_access_key "$secret" --profile media-archive-uploader; }
  ```

  The key goes straight into that computer's AWS credentials file and is
  never printed. Rotate it by making a second key, switching, and deleting
  the first (`aws iam delete-access-key`).
- **An upload** is `aws s3api put-object --profile media-archive-uploader
  --if-none-match '*' ...`; an object that exists already answers 412, never
  an overwrite. The site then names the file in the item's `pdf_archive_file`
  with `pdf_public: false`, as for any copy added by hand, and the daily job
  leaves the item alone from then on.

The job on the person's computer belongs to the site, not the platform (it
drives that person's browser): jodidaniel.com's is in its
`scripts/chrome-pdf-capture/`.

## What happens at deploy time

`scripts/publish-opted-in-pdfs.sh` runs after AWS credentials are configured
and before the S3 sync: the copies must be in the tree `aws s3 sync --delete`
uploads, and reading the archive needs the role. It parses front matter with a
**real YAML parser**, never a line scan (a fixture whose *title* contained
`pdf_public: true` proved a regex would publish it).

| Situation | Behavior |
|---|---|
| No `media_archive_bucket` configured | Notice naming the knob, **exit 0** |
| No entry has `pdf_public: true` | Notice (the default, not a problem), **exit 0** |
| An opted-in PDF is missing from the archive | `::error::`, **exit 1** |
| The front matter cannot be read at all | `::error::`, **exit 1** |
| An archive key is not a bare `<name>.pdf` | `::error::`, **exit 1** |

The last three are loud on purpose: a ticked box renders a "Download PDF"
button, so a missing file is a confident 404; and an unreadable collection
looks like one with nothing opted in, so guessing would silently unpublish
every cleared PDF.

Two traps the script guards against (see its header comment):

- `mapfile -t KEYS < <(ruby …)` reads **`mapfile`'s** exit code, not ruby's, so
  a dead ruby meant "nothing to publish", exit 0: failing *open*. The parse
  goes through a file and its status is checked.
- `ruby -e` parses its argument as **US-ASCII**, so one en dash is a compile
  error. The ruby body is ASCII-only.

## The IAM grant is read-only, and that is the point

The production deploy role gets `s3:GetObject` + `s3:ListBucket` on the archive
and nothing else, in its own statement: the deploy copies a PDF *out* and must
never overwrite or delete the only copy of a rendered capture. Versioning is on
for the same reason.

The preview role gets nothing on the archive (#1197). A preview runs under any
branch pusher's pull request, with that branch's unreviewed front matter, so a
read grant would let a branch copy every archived PDF into the public preview
bucket by setting `pdf_public: true`. `deploy-preview.yml` passes
`MEDIA_PDF_PLACEHOLDER` instead: each opted-in key gets
`scripts/preview-pdf-placeholder.pdf`, a one-page note that the PDF is
published when the change goes live, so the download link still resolves on
the preview. In the `shared` rollback trust mode the production role also
trusts pull requests and keeps its read; use `split`.

The capture role is the one writer, and it can only add. It is trusted only by
runs on the site repo's `main` branch (`sub`
`repo:<owner>/<repo>:ref:refs/heads/main`, `aud` `sts.amazonaws.com`), may only
`s3:PutObject` under `media-pdfs/`, and an explicit Deny refuses any put
without `If-None-Match`, so it cannot replace an object even by mistake. It
has no read, list or delete.

| Role | Archive bucket actions | Who assumes it |
|---|---|---|
| GitHub Actions deploy role | `s3:GetObject`, `s3:ListBucket` | deploy workflows |
| `<prefix>-media-archive-capture` | `s3:PutObject` on `media-pdfs/*`, only with `If-None-Match` | the `pdf-archive` job on `main` |

If the organization customizes its OIDC `sub` claim, the trust condition must
be changed to match.

## What this does not solve

The archive keeps PDFs off the public website and out of the public repo. It
does not decide whether republishing an article is lawful: that is the
checkbox, and a person's call.

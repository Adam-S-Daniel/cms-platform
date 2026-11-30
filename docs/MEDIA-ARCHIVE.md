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
`/admin` to the file name, and leave **Publish this PDF on `<current host>`**
unticked unless it may lawfully be republished. (The label names the routed
admin host at runtime; the reusable field stays site-neutral.)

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

Each GitHub Actions deploy role (production and preview) gets `s3:GetObject` + `s3:ListBucket` on the archive
and nothing else, in its own statement: the deploy copies a PDF *out* and must
never overwrite or delete the only copy of a rendered capture. Versioning is on
for the same reason.

## What this does not solve

The archive keeps PDFs off the public website and out of the public repo. It
does not decide whether republishing an article is lawful: that is the
checkbox, and a person's call.

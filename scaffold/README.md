# Scaffolder

Creates a new cms-platform site (a thin shell):

```bash
npx github:Adam-S-Daniel/cms-platform <target-dir> \
  --owner Adam-S-Daniel --repo example.com --domain example.com --title "Example"
# or interactively:
node scaffold/create-site.js <target-dir>
```

**Platform version.** The site is pinned to the latest cms-platform release,
resolved via `gh api repos/Adam-S-Daniel/cms-platform/releases/latest` (if `gh`
is installed and authenticated), else the GitHub REST API, else the
`PLATFORM_VERSION` constant in `create-site.js` (bumped in the release PR). Do
not repeat that value here: `e2e/examples-site-pins-current.test.js` fails this
file on any version but the canonical one. `--platform-ref <tag>` or
`CMS_PLATFORM_REF` overrides it (an older release, or a hermetic offline test).

**What it writes:** `_config.yml` (identity, `cms:` block, `theme:`), `Gemfile`
(the theme gem in `:jekyll_plugins`), the thin workflow callers and
`dependabot.yml` (placeholders filled from the domain), the site-owned seam
template `admin/collections.site.yml.example` (the admin machinery ships in the
gem, `theme/admin/README.md`, so nothing else under `admin/` is vendored),
minimal content (a post, an about page, the e2e canary, an index), the site's
gitignored `infrastructure/site-params.env` (from this repo's
`infrastructure/site-params.example.env`) and `platform.lock`. It then prints
the bootstrap and DNS next steps.

## Seeded `preview.md` + `404.html` (issue #23)

So the admin works out of the box:

- **`preview.md`** (`permalink: /preview/`): the target of the admin "Live
  Preview" button; without it the button dead-ends on a raw S3 404.
  Front matter only: the gem's `theme/_layouts/preview.html` is the preview
  shell (it hosts the hidden post/page/project layout variants the
  `preview-bridge` / `native-preview-href` scripts stream drafts into). That
  layout hardcodes `<meta name="robots" content="noindex, nofollow">`, so the
  seed omits `robots` (a second one would duplicate the meta).
- **`404.html`** (`permalink: /404.html`): a site-agnostic not-found page on the
  gem `default` layout, linking home and the blog, with
  `robots: noindex,nofollow` and `sitemap: false`.

`e2e/scaffold-preview-and-404.test.js` locks the contract: the scaffold output
and `e2e/fixture-site` carry both, and the built `_site/preview/index.html` and
`_site/404.html` render the gem preview shell.

**Single-page sites** (e.g. jodidaniel.com) get limited per-item live preview
(no per-section route to drive the bridge against), but the seeded pages still
give a working `/preview/` shell and a graceful 404.

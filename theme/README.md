# cms-platform-theme

The Jekyll theme gem for cms-platform sites: layouts, includes, structural
assets, the platform plugins and the Decap config render hook. Branding comes
from the site's `_config.yml` (`site.title`, `site.author.name`) via Liquid;
nothing is hardcoded to a site.

## Use in a site

`Gemfile`:

```ruby
group :jekyll_plugins do
  gem "cms-platform-theme"   # provides the theme AND loads its plugins + Decap hook
end
```

`_config.yml`:

```yaml
theme: cms-platform-theme
title: Example
author: { name: Example }
url: https://example.com
cms:
  repository: Adam-S-Daniel/example.com
  oauth_base_url: https://abc123.execute-api.us-east-1.amazonaws.com
```

Updates reach sites by a gem-version bump from `platform-bump`, never
Dependabot: since #242 its `bundler` ecosystem `ignore`s this gem
(`docs/SYNC.md`).

## What it ships

- `_layouts/`, `_includes/`: merged in by Jekyll's theme support.
- `assets/`: `css/main.css`, `js/marked.min.js`, the vendored, hash-locked
  CloudWatch RUM client `js/aws-rum-web/cwr-<version>.js`
  (`e2e/analytics-rum-client-vendored.test.js`; update steps in
  `docs/ADMIN-AUTH-SECURITY.md`), `feed.xsl`, a **neutral, wordless
  placeholder** `images/logo.svg`, and an empty `widgets/` (reserved for Decap
  custom-widget assets). Site-uploaded media (Decap's `media_folder`) lives in
  the site, not the gem.
- `admin/`: the Decap admin UI (`admin/README.md`).

**The logo is site-owned.** The gem ships only the placeholder; the Decap
render defaults `cms.logo_url` to `<url>/assets/images/logo.svg`. A site brands
`/admin` by shipping its own `assets/images/logo.svg` (Jekyll shadows the gem
file) or setting `cms.logo_url`. The scaffolder seeds a "replace me" copy.

## Plugins (`lib/cms-platform-theme/`)

| Plugin | What it does |
|---|---|
| `decap_config_hook` | `post_write` hook that runs the Decap render (`admin/README.md`); `field_library` resolves `$ref`s for it |
| `auto_tag_pages`, `tag_feeds` | a page and an Atom feed (`/tags/<slug>/feed.xml`) per tag |
| `cachebust_filter` | `cachebust` filter: a content-hash query string on an asset path |
| `exclude_e2e_posts` | keeps every e2e / fixture item (posts, tags, media, data) out of public view (below) |
| `featured_image_dimensions` | `width`/`height` on the post hero `<img>` (below) |
| `feed_stylesheet` | a readable feed page instead of raw XML (below) |
| `listing_excerpt` | `listing_excerpt` filter: an excerpt safe to print in a listing (#1067) |
| `normalize_empty_slug` | treats a saved `slug: ''` as no slug, so a post never serves at `/blog//` |
| `rel_me_filter` | `rel_me_urls` filter for `<link rel="me">` (`docs/CROSS-POSTING.md`) |
| `security_txt` | `/.well-known/security.txt` (RFC 9116): the repo's private vulnerability reporting form, a self-renewing Expires (`docs/CONSUMER-PROVISIONING.md`) |
| `seo_image` | maps `featured_image:` to jekyll-seo-tag's `image:` (below) |

- **`feed_stylesheet`** adds an `<?xml-stylesheet?>` to every Atom feed (per-tag
  feeds, jekyll-feed's `/feed.xml`, a site-owned one) pointing at the gem's
  same-origin `assets/feed.xsl`, so a visitor clicking the RSS icon sees "copy
  this address into your feed reader" (#728). Readers ignore it; a feed that
  already names a stylesheet keeps it
  ([build regression](spec/feed_stylesheet_test.rb)).
- **`seo_image`** feeds og:image / twitter:image (large card) from a post's
  `featured_image:`, else an optional site-wide `default_image:`; an explicit
  `image:` wins. Optional `featured_image_alt:` becomes og:image:alt /
  twitter:image:alt and the hero's `alt` (otherwise the hero is decorative,
  `alt=""`); `default_image` never takes it.
- **`featured_image_dimensions`**: `featured_image_width` +
  `featured_image_height` front matter wins, else the size is read from the
  local file's header (PNG, GIF, JPEG, WebP). A remote URL, missing file or
  unknown format omits both attributes.
- **`exclude_e2e_posts`**: a post whose slug starts `e2e-` or with
  `test_fixture: true` gets a shared `feed_exclude`/`sitemap: false` marker at
  the site's `post_read` hook (after front matter, before generators), so it is
  out of the feed, sitemap, tag archives, per-tag feeds and listings but still
  serves at `/blog/<slug>/`
  ([build regression](spec/exclude_e2e_posts_build_test.rb)). The same rule
  covers `_tags/` entries (#689): such a tag is out of `site.all_tags`, the
  sitemap and per-tag feeds, and its page builds with
  `robots: noindex,nofollow`. A tag with no `_tags/` entry is judged by its
  slugified name, even on a real post
  ([build regression](spec/exclude_e2e_tags_build_test.rb)). Every other
  collection follows the post rule (#1367; a file name may start with a number,
  `_media/0-e2e-x.md`). Each item's page says `noindex,nofollow` even when its
  layout prints no robots tag. A `_data/e2e_*.yml` file is printed on
  `/e2e/data/<name>/`, hidden the same way, so a test can see its edit arrive
  ([build regression](spec/exclude_e2e_items_build_test.rb)).

**Tags that differ only in case are one tag** (#754). `quotes` and `Quotes`
share `/tags/quotes/`: `auto_tag_pages` groups spellings by slug into one
`site.all_tags` row (a post with both counts once), one archive page and one
feed. `tag.html` and `atom_feed.xml` read `site.tag_posts_by_slug` (built once,
newest first; slugifying per tag page made large builds several times slower).
Display name: the `_tags/` entry's name, else the most-used spelling, ties to
the first seen (`AutoTagPages.group`)
([build regression](spec/tag_case_variants_build_test.rb)).

## Tag pills

[`tag-pills.html`](_includes/tag-pills.html) renders tag links for post layouts
and site-owned post lists. Parameters: `tags`, optional `limit` (counts input
tags, e.g. `limit=3`), optional `indent` (whitespace after each pill; default
ten spaces; the caller's own indentation precedes the first pill). Scalar tags
are stringified before slugifying, and tags with empty names or slugs are
omitted without a blank line (#814). Example:

```liquid
{% include tag-pills.html tags=post.tags limit=3 indent="              " %}
```

## Seams that replace a site override

Each is built for real in
[`spec/public_theme_seams_build_test.rb`](spec/public_theme_seams_build_test.rb).

- **Header nav: `cms.nav_links`.** The header shows "Blog" when the site has a
  `/blog/` page, then one link per entry of this optional list of
  `{label, url}` (an entry with a blank label or url is skipped), and renders
  its `<nav>` only when it holds a link. A url starting with a single `/` is a
  site path (`relative_url` applies); anything else is printed as given. Same
  current-section contract as Blog (#737): `aria-current="page"` on the link's
  own page, `aria-current="true"` plus `class="active"` on a page under it,
  matched on whole path segments, which needs a trailing slash (`/tools/`). A
  url without one, an absolute URL, or `/` matches only its own page.

  ```yaml
  cms:
    nav_links:
      - { label: Tools, url: /tools/ }
  ```

- **Icons: [`favicon.html`](_includes/favicon.html)** links `/favicon.ico` and
  `/apple-touch-icon.png` when the site ships them at its root, beside the SVG
  (or `cms.favicon_url`, which stays the one `rel="icon"`).
- **Post listings: [`post-list-item.html`](_includes/post-list-item.html)**
  renders one `<li class="post-item">`: date, reading time, tag pills, title
  link and `listing_excerpt`. Parameters: `post`, `heading` (`h1`-`h6`,
  default `h2`), `tags` (`false` hides the pills), `tag_limit`, `indent` (as
  for tag pills). [`post-meta.html`](_includes/post-meta.html) is the date,
  reading-time and pills row alone.

  ```liquid
  {% include post-list-item.html post=post heading="h3" tag_limit=3 %}
  ```

After bumping to a release that has these, a site can delete its own
`_includes/header.html` and `_includes/favicon.html` and replace hand-written
`<li class="post-item">` blocks with the include.

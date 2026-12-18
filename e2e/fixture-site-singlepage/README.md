# Fixture Single-Page Site — `base_collections: []` opt-out self-test (#33)

A second consuming-site fixture for the cms-platform e2e harness, mirroring the
shape of a genuine **single-page consumer** (e.g. jodidaniel.com): it sets

```yaml
cms:
  base_collections: []   # v0.1.7 opt-out (#5) — hide ALL platform base collections
```

so /admin shows ONLY the site's own collections, `notes` and `media` (spliced
from `admin/collections.site.yml`), plus `e2e_fixture`, which is hidden from the
sidebar: the entry the prod loops edit (`_data/e2e_publish_loop.yml`, #1367). It ships **no** `_posts`/blog, **no**
`_tags`/`_projects`, **no** `_e2e` canaries, **no** `e2e` collection.

Like jodidaniel.com, its home page renders through a SITE-OWNED
`_layouts/home.html` with no parent, never the theme's `default.html`, so `/`
has none of the theme's header, footer, skip link, `main.css` or glow; like
jodidaniel.com's, its background is a dithered linear gradient, which
`glow-banding.spec.js` samples there unguarded. The
`fixture-e2e` public leg runs the public specs here (#702): a theme spec that
assumes the theme's markup on every site's `/` fails in platform CI instead of
on a consumer's platform-bump PR.

The layout keeps its own legacy iframe `max-width` rule, table scroll box,
and ordinary border-box reset. It does not copy the theme's proportional
iframe sizing: `responsive-overflow.spec.js` checks containment and accessible
content on both layouts, and checks the theme's ratios only when
`homeUsesThemeLayout()` holds. This keeps the public fixture leg sensitive to
specs that accidentally require a new theme style on a site-owned layout.

## Why it exists

The platform e2e suite includes ~a dozen specs that assume the generic
collections + adamdaniel-shaped content exist. Before #33, an opted-out
consumer's e2e was permanently RED. This fixture is the platform's own proof
that those generic-content specs **SKIP cleanly** here (keyed on
`e2e/site-capabilities.js` predicates) while still **running fully** on the
full `e2e/fixture-site/`.

The skip-on-opted-out / run-on-full contract is asserted by
`e2e/base-collections-skip-meta.test.js`, which builds BOTH fixtures and
compares the guarded specs' outcomes.

## Build (what the meta-test does)

```sh
cd e2e/fixture-site-singlepage
bundle install
bundle exec jekyll build --quiet   # the theme gem's decap_config_hook renders _site/admin/config.yml
```

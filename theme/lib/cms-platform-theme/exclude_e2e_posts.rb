# frozen_string_literal: true

#
# Keep e2e / test-fixture posts out of every PUBLIC aggregation surface
# while still serving them at their own /blog/<slug>/ URL.
#
# Why this exists (the leak it closes)
# ------------------------------------
# The dedicated `_e2e/` COLLECTION is deliberately excluded from public
# aggregation (see `_config.yml`: separate `/e2e/:slug/` permalink,
# `sitemap: false`, `robots: noindex,nofollow`). But the CMS publish-loop
# specs ALSO drive ephemeral fixtures through the PUBLIC `posts`
# collection — `_posts/2099-12-31-e2e-prod-mutate-<runId>.md`,
# `_posts/2099-12-31-e2e-media-roundtrip-<runId>.md`, and the persistent
# `_posts/2024-01-02-e2e-unpublish-canary.md`. Those live in `site.posts`,
# so once a spec flips `published: true` they leak into the Atom feed
# (`/feed.xml`), the homepage / blog listings, the tag archives + per-tag
# feeds, and the sitemap. The site owner saw "E2E Media Roundtrip <runId>"
# and "E2E Unpublish Canary" land in their RSS reader.
#
# The discriminator
# -----------------
# A post is an e2e / test fixture if EITHER:
#   * its slug begins with `e2e-`  (the Jekyll slug of
#     `_posts/<date>-e2e-….md` is `e2e-…`), OR
#   * its front matter sets `test_fixture: true`.
#
# The SLUG SIGNATURE is the reliable one: a Decap "+ New Post" UI create
# only writes the `posts`-collection fields and CANNOT set the
# `test_fixture` / `hidden` field, so a UI-created e2e fixture has the
# `e2e-`-prefixed slug but no flag. Matching on the slug catches it.
# This mirrors the codebase-wide fixture detector used in the e2e specs
# (e.g. `e2e/prod-mutate-fixture.js`, `e2e/visual-regression.spec.js`'s
# `slug.startsWith("e2e-")`, and `e2e/sitemap.spec.js`).
#
# What it stamps
# --------------
# For every matching post this sets, on the post's own front-matter data:
#   * `sitemap`      => false  — jekyll-sitemap drops any page with this.
#   * `feed_exclude` => true   — the marker every other PUBLIC surface
#                                filters on (the custom `feed.xml`, the
#                                per-tag `_layouts/atom_feed.xml`, the
#                                homepage `index.html`, `blog/index.html`,
#                                `_layouts/tag.html`, and the tag
#                                generators in `_plugins/auto_tag_pages.rb`
#                                / `_plugins/tag_feeds.rb`).
#
# Stamping a single shared marker is what lets all those surfaces agree
# without each re-deriving the slug rule and drifting apart. Posts that
# already ship `sitemap: false` / `test_fixture: true` are still stamped
# (idempotent), which is how the UI-created fixtures that lack the flag
# get covered too.
#
# The matching post still BUILDS and SERVES at /blog/<slug>/ — nothing
# here touches `published`, the permalink, or whether Jekyll renders the
# page. The prod-loop specs rely on the published canary returning 200 at
# its direct URL (then 404 after delete); this plugin must not change
# that, and does not.
#
# Every stamped item also gets `robots: noindex,nofollow`, whatever its layout
# prints: see ensure_noindex (#1367).
#
# Not only posts (#1367). The rule covers every collection: `_tags/` entries
# (apply_tag), and any other collection's items (apply_item), such as
# jodidaniel.com's `_media/` press items. A `_data/` file that is a test
# fixture (a name starting `e2e_` or `e2e-`, or a top-level
# `test_fixture: true`) gets a page of its own at /e2e/data/<name>/ with the
# same stamps, so a publish loop can edit it and see the edit reach
# production without any public page printing it (FixtureDataPages).
#
# A listing a SITE owns filters on the same marker:
#   {% assign items = site.media | where_exp: "i", "i.feed_exclude != true" %}
#
# A tag NAME with no `_tags/` entry is judged by its slugified name; see
# e2e_tag_name?.
#
# Tests: spec/exclude_e2e_posts_test.rb, spec/exclude_e2e_posts_build_test.rb
# and spec/exclude_e2e_items_build_test.rb

require 'cgi'

module Jekyll
  module ExcludeE2EPosts
    # Jekyll strips a `_posts/YYYY-MM-DD-` filename prefix to form the
    # default slug. Mirror that here so we can derive the slug from the
    # path without depending on Jekyll having computed `data['slug']` yet.
    DATE_PREFIX = /\A\d{4}-\d{2}-\d{2}-/
    E2E_SLUG_PREFIX = /\Ae2e-/
    # A collection whose file names start with an order number
    # (`_media/0-e2e-publish-loop-1.md`) keeps that number in the slug.
    E2E_ITEM_SLUG_PREFIX = /\A(?:\d+-)?e2e-/
    E2E_DATA_NAME_PREFIX = /\Ae2e[-_]/
    ROBOTS = 'noindex,nofollow'
    # Set on everything stamped here, and read by ensure_noindex's hook. Not
    # `feed_exclude`, which a site may set on a real page it wants indexed.
    TEST_ITEM_KEY = 'e2e_test_item'

    # The effective slug for a post, matching what `permalink: /blog/:slug/`
    # resolves to:
    #   * a non-empty explicit `slug:` in front matter wins; otherwise
    #   * the filename basename with the date prefix stripped.
    # `data` is the post's front-matter Hash; `relative_path` is the
    # repo-relative source path (e.g. `_posts/2099-12-31-e2e-foo.md`).
    def self.effective_slug(data, relative_path)
      explicit = data.is_a?(Hash) ? data['slug'] : nil
      return explicit.strip if explicit.is_a?(String) && !explicit.strip.empty?

      return nil unless relative_path.is_a?(String) && !relative_path.empty?

      basename = File.basename(relative_path, File.extname(relative_path))
      basename.sub(DATE_PREFIX, '')
    end

    # True when a post is an e2e / test fixture and must be excluded from
    # public aggregation. `slug` is the effective slug (may be nil);
    # `test_fixture` is the raw front-matter value.
    def self.e2e_fixture?(slug:, test_fixture:)
      return true if test_fixture == true
      return false unless slug.is_a?(String)

      E2E_SLUG_PREFIX.match?(slug)
    end

    # Stamp the exclusion markers onto a post-like object in place.
    # `doc` is anything exposing `.data` (a mutable Hash) and
    # `.relative_path` (a String) — a Jekyll::Document, or a test double.
    # No-ops for non-fixtures and for objects without a data Hash.
    def self.apply(doc)
      return unless doc.respond_to?(:data) && doc.data.is_a?(Hash)

      slug = effective_slug(doc.data, doc.respond_to?(:relative_path) ? doc.relative_path : nil)
      return unless e2e_fixture?(slug: slug, test_fixture: doc.data['test_fixture'])

      stamp(doc.data)
    end

    # Drop from sitemap.xml (jekyll-sitemap honors `sitemap: false`), mark for
    # every Liquid-driven public surface to filter on, and ask search engines
    # to neither index the page nor follow its links.
    def self.stamp(data)
      data['sitemap'] = false
      data['feed_exclude'] = true
      data['robots'] ||= ROBOTS
      data[TEST_ITEM_KEY] = true
    end

    # An item of any other collection (#1367). `_e2e/` holds nothing but test
    # canaries, so all of it is stamped.
    def self.apply_item(doc, label)
      return unless doc.respond_to?(:data) && doc.data.is_a?(Hash)

      slug = effective_slug(doc.data, doc.respond_to?(:relative_path) ? doc.relative_path : nil)
      return unless label == 'e2e' || doc.data['test_fixture'] == true || E2E_ITEM_SLUG_PREFIX.match?(slug.to_s)

      stamp(doc.data)
    end

    # Tags (#689). The tags lifecycle specs create `_tags/e2e-tags-canary-
    # <runId>.md`; one left on main was listed on the home page and
    # `/tags/`, in `/sitemap.xml` and in its own tag feed. The discriminator
    # is the posts one, applied to the `_tags/` entry: an `e2e-` slug (its
    # filename, or an explicit `slug:`) or `test_fixture: true`.
    #
    # Stamp a `_tags/` collection doc like a fixture post. The tag page still
    # BUILDS: the tags lifecycle specs wait for its URL to answer 200, then
    # 404 after the delete.
    def self.apply_tag(doc)
      apply(doc)
      return unless doc.respond_to?(:data) && doc.data['feed_exclude'] == true

      stamp(doc.data)
    end

    # A tag that exists only as a NAME in a post's `tags:` list (no `_tags/`
    # entry) gets the archive auto_tag_pages.rb mints at
    # `/tags/<slugify(name)>/`, so its slug is the slugified name and the
    # posts rule applies to that: `E2E Foo` (slug `e2e-foo`) is an e2e tag,
    # even on a real post. A name WITH a `_tags/` entry is judged by that
    # entry (apply_tag), not here. `slugify` is Jekyll::Utils.slugify in the
    # build, a stand-in in the unit test.
    def self.e2e_tag_name?(name, slugify:)
      return false if name.to_s.strip.empty?

      e2e_fixture?(slug: slugify.call(name.to_s), test_fixture: nil)
    end

    # Stamp a generated archive page for an e2e_tag_name? like a `_tags/`
    # entry apply_tag matched: out of the sitemap, `feed_exclude` (no feed
    # link in the tag and default layouts), and noindex. The page still
    # builds, so a real post's pill for the tag does not 404.
    def self.stamp_tag_page(data)
      stamp(data)
    end

    # Is this `_data/` file a test fixture? `name` is its key in site.data.
    def self.fixture_data?(name, value)
      E2E_DATA_NAME_PREFIX.match?(name.to_s) || (value.is_a?(Hash) && value['test_fixture'] == true)
    end

    # The page a fixture data file gets: its top-level plain values, escaped.
    def self.fixture_data_html(name, value)
      rows = value.is_a?(Hash) ? value.reject { |_, v| v.is_a?(Hash) || v.is_a?(Array) } : {}
      list = rows.map { |k, v| "<dt>#{CGI.escapeHTML(k.to_s)}</dt><dd>#{CGI.escapeHTML(v.to_s)}</dd>" }.join("\n")
      <<~HTML
        <!DOCTYPE html>
        <html lang="en">
        <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <meta name="robots" content="#{ROBOTS}">
        <title>Automated test data</title>
        </head>
        <body>
        <main>
        <h1>Automated test data: #{CGI.escapeHTML(name.to_s)}</h1>
        <p>This page is for automated tests. Nothing on the site links to it.</p>
        <dl>
        #{list}
        </dl>
        </main>
        </body>
        </html>
      HTML
    end

    # True when the page's <head> tells robots both noindex and nofollow.
    def self.noindex?(html)
      require 'nokogiri'
      directives = Nokogiri::HTML5.parse(html).css('head meta').select { |m| m['name'].to_s.casecmp?('robots') }
                                  .flat_map { |m| m['content'].to_s.downcase.split(',').map(&:strip) }
      directives.include?('none') || (%w[noindex nofollow] - directives).empty?
    end

    # The rendered page with the robots meta tag, added when its layout printed
    # none, or one that says less (#1367). A site's own layout (jodidaniel.com's
    # _layouts/media.html) need not know about test items. Robots combine every
    # such tag and obey the strictest, so a second one is safe.
    def self.ensure_noindex(html)
      return html if noindex?(html)

      meta = "<meta name=\"robots\" content=\"#{ROBOTS}\">"
      # The tag's end is a plain search: `[^>]*>` in the pattern would be slow on
      # a page with many unclosed tags.
      start = [/<head[\s>]/i, /<html[\s>]/i, /<!doctype[\s>]/i].filter_map { |tag| html.index(tag) }.first
      stop = start && html.index('>', start)
      placed = stop && "#{html[0..stop]}\n#{meta}#{html[(stop + 1)..]}"
      # The tag found may sit in a comment or a script, where the meta does nothing.
      placed && noindex?(placed) ? placed : "#{meta}\n#{html}"
    end

    # Names of the `_tags/` entries apply_tag stamped. Every public tag
    # surface leaves them out: the tag cloud and `/tags/` (auto_tag_pages.rb's
    # `site.all_tags`) and the per-tag feeds (tag_feeds.rb). A post that
    # carries such a tag still links to the entry's own (noindex) page.
    # Call after the :post_read hook below has stamped the docs.
    def self.excluded_tag_names(site)
      # Blank names cannot identify a public tag (#812).
      (site.collections['tags']&.docs || [])
        .select { |d| d.data['feed_exclude'] == true }
        .filter_map { |d| d.data['name'] }
        .reject { |name| name.to_s.strip.empty? }
        .uniq
    end
  end
end

# Register the hook only when Jekyll is actually loaded — the unit test
# require_relatives this file without Jekyll on the load path, and the
# pure module methods above must stay callable in that context.
#
# `:site, :post_read` runs after all documents' front matter is read and
# before any generator or template runs. `:posts, :post_init` runs before
# that read, so it cannot see `test_fixture` or an explicit `slug`, and
# front matter can overwrite its markers. Stamping after the read lets
# feeds, sitemap, tag generators, and listings see the final exclusion.
if defined?(Jekyll::Hooks)
  Jekyll::Hooks.register :site, :post_read do |site|
    site.posts.docs.each { |post| Jekyll::ExcludeE2EPosts.apply(post) }
    (site.collections['tags']&.docs || []).each { |tag| Jekyll::ExcludeE2EPosts.apply_tag(tag) }
    site.collections.each do |label, collection|
      next if %w[posts tags].include?(label)

      collection.docs.each { |doc| Jekyll::ExcludeE2EPosts.apply_item(doc, label) }
    end
  end

  Jekyll::Hooks.register %i[pages documents], :post_render do |doc|
    next unless doc.data[Jekyll::ExcludeE2EPosts::TEST_ITEM_KEY] == true && doc.output_ext == '.html'

    doc.output = Jekyll::ExcludeE2EPosts.ensure_noindex(doc.output.to_s)
  end

  module Jekyll
    # One page per fixture `_data/` file, at /e2e/data/<name>/.
    class FixtureDataPages < Generator
      safe true

      def generate(site)
        site.data.each do |name, value|
          next unless ExcludeE2EPosts.fixture_data?(name, value)

          page = PageWithoutAFile.new(site, site.source, File.join('e2e', 'data', Utils.slugify(name)), 'index.html')
          page.content = ExcludeE2EPosts.fixture_data_html(name, value)
          page.data['layout'] = nil
          # The values are data, never a template.
          page.data['render_with_liquid'] = false
          ExcludeE2EPosts.stamp(page.data)
          site.pages << page
        end
      end
    end
  end
end

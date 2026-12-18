# frozen_string_literal: true

# Real Jekyll build of a single-page site (jodidaniel.com's shape) that holds
# one of every kind of automated-test item next to real content (#1367): a
# post, a `_media/` press item and a fixture `_data/` file. Each must say
# noindex,nofollow and stay out of the sitemap, every feed and every listing,
# in coming-soon mode and with the site live.
# Run with: ruby theme/spec/exclude_e2e_items_build_test.rb

require 'minitest/autorun'
require 'fileutils'
require 'tmpdir'
require 'nokogiri'
require 'jekyll'
require 'jekyll-sitemap'
require_relative '../lib/cms-platform-theme/exclude_e2e_posts'

class ExcludeE2EItemsBuildTest < Minitest::Test
  RUN = '1790000000000'
  TEST_PAGES = %W[
    /blog/e2e-prod-mutate-#{RUN}/
    /media/e2e-publish-loop-#{RUN}/
    /media/0-e2e-publish-loop-#{RUN}/
    /media/flagged-#{RUN}/
    /e2e/canary-post/
    /e2e/data/e2e-publish-loop/
    /e2e/data/flagged/
  ].freeze

  # Site-owned layouts: neither knows about test items, so only the theme can
  # add the robots tag. `live` prints a page's own copy only once live.
  LAYOUT = <<~HTML
    <!DOCTYPE html>
    <html lang="en">
    <head>
    <title>{% if site.data.settings.site_live %}{{ page.title | escape }}{% else %}Coming soon{% endif %}</title>
    </head>
    <body>{% if site.data.settings.site_live %}{{ content }}{% endif %}</body>
    </html>
  HTML
  LISTING = <<~LIQUID
    {% assign items = site.media | where_exp: "i", "i.feed_exclude != true" %}
    {% for i in items %}<a href="{{ i.url | escape }}">{{ i.title | escape }}</a>{% endfor %}
    {% assign posts = site.posts | where_exp: "p", "p.feed_exclude != true" %}
    {% for p in posts %}<a href="{{ p.url | escape }}">{{ p.title | escape }}</a>{% endfor %}
  LIQUID

  def build(site_live, extra = {})
    Dir.mktmpdir('exclude-e2e-items-') do |dir|
      files(site_live).merge(extra).each do |path, text|
        file = File.join(dir, 'src', path)
        FileUtils.mkdir_p(File.dirname(file))
        File.write(file, text)
      end
      site = Jekyll::Site.new(Jekyll.configuration(
        'source' => File.join(dir, 'src'), 'destination' => File.join(dir, 'out'),
        'url' => 'https://example.com', 'title' => 'Example', 'permalink' => '/blog/:slug/',
        'timezone' => 'UTC', 'future' => true, 'quiet' => true, 'plugins' => [],
        'collections' => {
          'media' => { 'output' => true, 'permalink' => '/media/:slug/' },
          'e2e' => { 'output' => true, 'permalink' => '/e2e/:slug/' },
        }
      ))
      site.process
      yield File.join(dir, 'out')
    end
  end

  def files(site_live)
    {
      '_data/settings.yml' => "site_live: #{site_live}\n",
      '_data/e2e_publish_loop.yml' => "marker: \"<b>idle</b> {{ site.title }} #{RUN}\"\nimage: ''\n",
      '_data/flagged.yml' => "test_fixture: true\nmarker: \"#{RUN}\"\n",
      '_data/contact.yml' => "heading: Connect\n",
      '_layouts/site.html' => LAYOUT,
      '_media/real-talk.md' => "---\nlayout: site\ntitle: Real talk\n---\nReal.\n",
      "_media/e2e-publish-loop-#{RUN}.md" => "---\nlayout: site\ntitle: E2E publish loop #{RUN}\n---\nTest.\n",
      "_media/0-e2e-publish-loop-#{RUN}.md" => "---\nlayout: site\ntitle: E2E numbered #{RUN}\n---\nTest.\n",
      "_media/flagged-#{RUN}.md" => "---\nlayout: site\ntitle: Flagged #{RUN}\ntest_fixture: true\nsitemap: true\n---\nTest.\n",
      '_e2e/canary-post.md' => "---\nlayout: site\ntitle: Canary #{RUN}\n---\nTest.\n",
      '_posts/2024-01-01-real-post.md' => "---\nlayout: site\ntitle: Real post\n---\nReal.\n",
      "_posts/2099-12-31-e2e-prod-mutate-#{RUN}.md" => "---\nlayout: site\ntitle: E2E post #{RUN}\n---\nTest.\n",
      'index.html' => "---\nlayout: null\n---\n#{LISTING}",
      'media.html' => "---\nlayout: null\npermalink: /press/\n---\n#{LISTING}",
      'feed.xml' => "---\nlayout: null\n---\n<feed>#{LISTING}</feed>\n",
      'feed.json' => "---\nlayout: null\n---\n" \
                     '{% assign items = site.media | where_exp: "i", "i.feed_exclude != true" %}{{ items | map: "title" | jsonify }}',
    }
  end

  def robots(html)
    Nokogiri::HTML5.parse(html).css('head meta[name="robots"]').map { |m| m['content'] }
  end

  def page(out, url)
    File.read(File.join(out, url, 'index.html'))
  end

  [false, true].each do |site_live|
    define_method("test_every_test_item_is_hidden_with_site_live_#{site_live}") do
      build(site_live) do |out|
        TEST_PAGES.each { |url| assert_equal ['noindex,nofollow'], robots(page(out, url)), url }
        %w[/blog/real-post/ /media/real-talk/].each { |url| assert_empty robots(page(out, url)), url }

        %w[index.html press/index.html feed.xml feed.json sitemap.xml].each do |surface|
          text = File.read(File.join(out, surface))
          refute_includes text, RUN, surface
          refute_includes text, '/e2e/', surface
          assert_match(/real-talk|Real talk/, text, "#{surface} still lists real content")
        end
      end
    end
  end

  def test_the_data_page_shows_the_value_escaped_and_never_as_a_template
    build(true) do |out|
      shown = Nokogiri::HTML5.parse(page(out, '/e2e/data/e2e-publish-loop/')).css('dd').first
      assert_equal "<b>idle</b> {{ site.title }} #{RUN}", shown.text
      assert_empty shown.css('b')
    end
  end

  def test_real_data_gets_no_page
    build(true) do |out|
      assert_equal %w[e2e-publish-loop flagged], Dir.children(File.join(out, 'e2e', 'data')).sort
    end
  end

  def test_a_weaker_robots_tag_is_strengthened
    weak = "---\nlayout: null\nrobots: index\n---\n<html><head><meta name=\"robots\" content=\"index,follow\"></head></html>\n"
    build(true, '_media/e2e-weak.html' => weak) do |out|
      assert_includes robots(page(out, '/media/e2e-weak/')), 'noindex,nofollow'
    end
  end

  def test_the_robots_tag_lands_in_the_head_of_any_page_shape
    [
      '<!DOCTYPE html><html><head><title>t</title></head><body><header>h</header></body></html>',
      '<!DOCTYPE html><html><body>b</body></html>', '<!DOCTYPE html><p>p</p>', '<p>p</p>',
      '<!-- <head> --><!DOCTYPE html><html><head><title>t</title></head><body>b</body></html>',
    ].each do |html|
      assert_equal ['noindex,nofollow'], robots(Jekyll::ExcludeE2EPosts.ensure_noindex(html)), html
    end
  end

  def test_robots_none_already_means_both
    html = '<html><head><meta name="robots" content="none"></head></html>'
    assert_equal html, Jekyll::ExcludeE2EPosts.ensure_noindex(html)
  end
end

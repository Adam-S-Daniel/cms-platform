# frozen_string_literal: true

# Real Jekyll build regression for the public-theme seams that let a site
# drop a whole-file override: `cms.nav_links` in the header, the favicon
# include's optional /favicon.ico and /apple-touch-icon.png links, and the
# shared post-list-item.html include. Pages are parsed with REXML.
# Run with: ruby theme/spec/public_theme_seams_build_test.rb

require 'minitest/autorun'
require 'fileutils'
require 'rexml/document'
require 'tmpdir'
require 'jekyll'
require_relative '../lib/cms-platform-theme/exclude_e2e_posts'
require_relative '../lib/cms-platform-theme/auto_tag_pages'
require_relative '../lib/cms-platform-theme/cachebust_filter'
require_relative '../lib/cms-platform-theme/rel_me_filter'
require_relative '../lib/cms-platform-theme/listing_excerpt'
require_relative '../lib/cms-platform-theme/safe_link_url'

# jekyll-seo-tag is unrelated to these checks and is not a test dependency.
class ThemeSeamsSeoStandIn < Liquid::Tag
  def render(_context)
    ''
  end
end

Liquid::Template.register_tag('seo', ThemeSeamsSeoStandIn)

class PublicThemeSeamsBuildTest < Minitest::Test
  ROOT = File.expand_path('../..', __dir__)
  THEME = File.join(ROOT, 'theme')

  def setup
    @tmpdir = Dir.mktmpdir('public-theme-seams-')
  end

  def teardown
    FileUtils.remove_entry(@tmpdir) if @tmpdir
  end

  # Builds a site on the theme's own layouts and includes. `files` maps a
  # relative path to its body; `config` merges into _config.
  def build(files: {}, config: {})
    source = File.join(@tmpdir, 'source')
    destination = File.join(@tmpdir, 'output')
    FileUtils.rm_rf([source, destination])
    FileUtils.mkdir_p(source)
    FileUtils.cp_r(File.join(THEME, '_layouts'), source)
    FileUtils.cp_r(File.join(THEME, '_includes'), source)
    { '_posts/2024-01-01-first.md' => "---\ntitle: First <post>\ntags: [Quotes, AI]\n---\n#{'word ' * 250}\n",
      'about.html' => "---\nlayout: default\npermalink: /about/\n---\nAbout\n" }.merge(files).each do |rel, body|
      path = File.join(source, rel)
      FileUtils.mkdir_p(File.dirname(path))
      File.binwrite(path, body)
    end
    Jekyll::Site.new(Jekyll.configuration({
      'source' => source, 'destination' => destination, 'url' => 'https://example.com',
      'title' => 'Example', 'permalink' => '/blog/:slug/', 'timezone' => 'UTC', 'quiet' => true,
      'plugins' => [], 'defaults' => [{ 'scope' => { 'path' => '', 'type' => 'posts' },
                                        'values' => { 'layout' => 'post' } }]
    }.merge(config))).process
    destination
  end

  # Void tags, one named entity and bare ampersands are the only non-XML
  # tokens; normalize those lexically, then let REXML build the tree.
  def parse(dir, rel)
    html = File.read(File.join(dir, rel), encoding: 'UTF-8')
    xml = html.gsub(/<!--.*?-->|<(?:"[^"]*"|'[^']*'|[^'">])*>/m) do |token|
      token.match?(/\A<(?:meta|link|img|br|hr|input)\b/i) && !token.end_with?('/>') ? token.sub(/>\z/, '/>') : token
    end
    xml = xml.sub(/\A\s*<!DOCTYPE[^>]*>/i, '').gsub('&copy;', '&#169;').gsub('&larr;', '&#8592;')
    REXML::Document.new(xml.gsub(/&(?!(?:#\d+|[a-z]+);)/i, '&amp;'))
  end

  def nav(doc)
    REXML::XPath.match(doc, "//nav[@class='site-nav']/a").map do |a|
      [a.texts.map(&:value).join, a.attributes['href'], a.attributes['aria-current'], a.attributes['class']]
    end
  end

  def icons(doc)
    REXML::XPath.match(doc, '//head/link').filter_map do |l|
      rel = l.attributes['rel']
      [rel, l.attributes['href'], l.attributes['sizes'], l.attributes['type']] if rel.include?('icon')
    end
  end

  NAV_LINKS = [{ 'label' => 'Tools', 'url' => '/tools/' },
               { 'label' => 'Q&A <x>', 'url' => 'https://example.net/qa' },
               { 'label' => ' ', 'url' => '/blank-label/' },
               'not-a-mapping'].freeze

  def nav_site(blog: true)
    files = { 'tools/index.html' => "---\nlayout: default\npermalink: /tools/\n---\nTools\n",
              'tools/one.html' => "---\nlayout: default\npermalink: /tools/one/\n---\nOne\n",
              'toolsmith.html' => "---\nlayout: default\npermalink: /toolsmith/\n---\nNot tools\n" }
    files['blog/index.html'] = "---\nlayout: default\npermalink: /blog/\n---\nBlog\n" if blog
    build(files: files, config: { 'cms' => { 'nav_links' => NAV_LINKS } })
  end

  def test_nav_links_follow_blog_with_the_current_section_contract
    out = nav_site
    assert_equal [['Blog', '/blog/', nil, nil], ['Tools', '/tools/', 'page', 'active'],
                  ['Q&A <x>', 'https://example.net/qa', nil, nil]], nav(parse(out, 'tools/index.html'))
    assert_equal ['Tools', '/tools/', 'true', 'active'], nav(parse(out, 'tools/one/index.html'))[1]
    assert_equal [nil, nil], nav(parse(out, 'toolsmith/index.html'))[1][2..]
    assert_equal ['Blog', '/blog/', 'true', 'active'], nav(parse(out, 'blog/first/index.html'))[0]
    html = File.read(File.join(out, 'about/index.html'))
    assert_includes html, '>Q&amp;A &lt;x&gt;</a>', 'a label is HTML-escaped'
  end

  def test_a_home_link_is_current_only_on_the_home_page_and_a_protocol_relative_url_is_not_a_site_path
    links = [{ 'label' => 'Home', 'url' => '/' }, { 'label' => 'Ext', 'url' => '//example.net/x/' }]
    out = build(files: { 'index.html' => "---\nlayout: default\n---\nHome\n" },
                config: { 'baseurl' => '/sub', 'cms' => { 'nav_links' => links } })
    assert_equal [['Home', '/sub/', 'page', 'active'], ['Ext', '//example.net/x/', nil, nil]],
                 nav(parse(out, 'index.html'))
    assert_equal [['Home', '/sub/', nil, nil], ['Ext', '//example.net/x/', nil, nil]],
                 nav(parse(out, 'about/index.html'))
  end

  def test_a_script_scheme_nav_link_is_not_rendered
    links = [{ 'label' => 'Bad', 'url' => 'javascript:alert(1)' }, { 'label' => 'Bad2', 'url' => " java\tscript:x" },
             { 'label' => 'Mail', 'url' => 'mailto:someone@example.com' }]
    out = build(config: { 'cms' => { 'nav_links' => links } })
    assert_equal [['Mail', 'mailto:someone@example.com', nil, nil]], nav(parse(out, 'about/index.html'))
    refute_includes File.read(File.join(out, 'about/index.html')), 'script:'
  end

  def test_nav_links_render_the_nav_on_a_site_without_a_blog
    assert_equal %w[Tools Q&A\ <x>], nav(parse(nav_site(blog: false), 'about/index.html')).map(&:first)
  end

  def test_no_blog_and_no_nav_links_means_no_nav_landmark
    doc = parse(build(config: { 'cms' => { 'nav_links' => [{ 'label' => '', 'url' => '/x/' }] } }),
                'about/index.html')
    assert_empty REXML::XPath.match(doc, "//nav[@class='site-nav']")
  end

  def test_nav_links_honor_baseurl_for_site_paths_only
    out = build(files: { 'blog/index.html' => "---\nlayout: default\npermalink: /blog/\n---\nBlog\n" },
                config: { 'baseurl' => '/sub', 'cms' => { 'nav_links' => NAV_LINKS } })
    assert_equal ['/sub/blog/', '/sub/tools/', 'https://example.net/qa'],
                 nav(parse(out, 'about/index.html')).map { |l| l[1] }
  end

  def test_favicon_is_the_svg_alone_when_the_site_ships_no_icons
    assert_equal [['icon', '/assets/favicon.svg', nil, 'image/svg+xml']], icons(parse(build, 'about/index.html'))
  end

  def test_favicon_links_the_ico_and_touch_icon_the_site_ships
    out = build(files: { 'favicon.ico' => "\x00\x00\x01\x00", 'apple-touch-icon.png' => "\x89PNG" })
    assert_equal [['icon', '/favicon.ico', '32x32', nil], ['icon', '/assets/favicon.svg', nil, 'image/svg+xml'],
                  ['apple-touch-icon', '/apple-touch-icon.png', nil, nil]], icons(parse(out, 'about/index.html'))
  end

  def test_favicon_url_stays_the_one_icon_and_keeps_the_touch_icon
    out = build(files: { 'favicon.ico' => "\x00", 'apple-touch-icon.png' => "\x89PNG" },
                config: { 'cms' => { 'favicon_url' => 'https://cdn.example.net/i.png?a=1&b=2' } })
    assert_equal [['icon', 'https://cdn.example.net/i.png?a=1&b=2', nil, nil],
                  ['apple-touch-icon', '/apple-touch-icon.png', nil, nil]], icons(parse(out, 'about/index.html'))
  end

  LISTING = <<~HTML
    ---
    layout: default
    permalink: /list/
    ---
    <ul class="post-list">
      {% for post in site.posts %}
      {% include post-list-item.html post=post heading="h3" tag_limit=1 %}
      {% include post-list-item.html post=post heading="script" tags=false %}
      {% endfor %}
    </ul>
  HTML

  def test_post_list_item_renders_meta_heading_and_excerpt
    doc = parse(build(files: { 'list.html' => LISTING }), 'list/index.html')
    items = REXML::XPath.match(doc, "//li[@class='post-item']")
    assert_equal 2, items.size
    first, second = items
    assert_equal ['2024-01-01T00:00:00+00:00'],
                 REXML::XPath.match(first, ".//time[@class='post-date']").map { |t| t.attributes['datetime'] }
    assert_equal '2 min read', REXML::XPath.first(first, ".//span[@class='post-reading-time']").texts.join
    assert_equal ['Quotes'], REXML::XPath.match(first, ".//a[@class='tag-pill']").map { |a| a.texts.join }
    link = REXML::XPath.first(first, "./h3[@class='post-title']/a")
    assert_equal ['/blog/first/', 'First <post>'], [link.attributes['href'], link.texts.map(&:value).join]
    refute_nil REXML::XPath.first(first, "./p[@class='post-excerpt']")
    assert_nil REXML::XPath.first(second, ".//div[@class='post-tags']"), 'tags=false hides the pills'
    refute_nil REXML::XPath.first(second, "./h2[@class='post-title']"), 'an unknown heading falls back to h2'
  end

  def test_post_page_meta_matches_the_listing
    doc = parse(build, 'blog/first/index.html')
    assert_equal '2 min read', REXML::XPath.first(doc, "//span[@class='post-reading-time']").texts.join
    assert_equal %w[Quotes AI], REXML::XPath.match(doc, "//a[@class='tag-pill']").map { |a| a.texts.join }
  end
end

# frozen_string_literal: true

# Real Liquid regression for the shared tag-pill include. Run:
#   ruby theme/spec/post_tag_pill_url_test.rb
#
# Jekyll's Liquid parser and filters exercise the rendered include's guards.

require 'minitest/autorun'
require 'rexml/document'
require 'jekyll'

class PostTagPillUrlTest < Minitest::Test
  LAYOUT = File.expand_path('../_layouts/post.html', __dir__)
  BLOG = File.expand_path('../../e2e/fixture-site/blog/index.html', __dir__)
  INCLUDE = File.expand_path('../_includes/tag-pills.html', __dir__)

  def setup
    assert File.exist?(INCLUDE), "include must exist at #{INCLUDE}"
    @src = File.read(INCLUDE)
  end

  def tag_loop(node)
    if node.is_a?(Liquid::For)
      collection = node.collection_name
      return node if node.variable_name == 'tag' && collection.name == 'include' && collection.lookups == ['tags']
    end

    children = []
    children.concat(node.nodelist) if node.respond_to?(:nodelist) && node.nodelist.is_a?(Array)
    children.concat(node.blocks.map(&:attachment)) if node.respond_to?(:blocks)
    children.each do |child|
      found = tag_loop(child)
      return found if found
    end
    nil
  end

  def tag_pill_href_for(tag_value)
    loop_node = tag_loop(Liquid::Template.parse(@src).root)
    refute_nil loop_node, "could not find the include.tags loop in #{INCLUDE}"

    template = Liquid::Template.new
    template.root = loop_node
    site = Struct.new(:config, :filter_cache).new({ 'baseurl' => '' }, {})
    rendered = template.render!({ 'include' => { 'tags' => [tag_value] } }, registers: { site: site })
    document = REXML::Document.new("<div>#{rendered}</div>")
    anchor = REXML::XPath.first(document, "//a[@class='tag-pill']")
    anchor && anchor.attributes['href']
  end

  def render_tag_loop(tags, **options)
    loop_node = tag_loop(Liquid::Template.parse(@src).root)
    refute_nil loop_node, "could not find the include.tags loop in #{INCLUDE}"
    template = Liquid::Template.new
    template.root = loop_node
    site = Struct.new(:config, :filter_cache).new({ 'baseurl' => '' }, {})
    template.render!({ 'include' => { 'tags' => tags }.merge(options.transform_keys(&:to_s)) },
                     registers: { site: site })
  end

  def includes_in(node)
    found = node.is_a?(Jekyll::Tags::IncludeTag) ? [node.instance_variable_get(:@file)] : []
    children = []
    children.concat(node.nodelist) if node.respond_to?(:nodelist) && node.nodelist.is_a?(Array)
    children.concat(node.blocks.map(&:attachment)) if node.respond_to?(:blocks)
    children.each { |child| found.concat(includes_in(child)) }
    found
  end

  # Includes a template reaches, following theme includes (post-meta.html
  # renders the pills for post.html and post-list-item.html).
  def reachable_includes(source)
    seen = []
    queue = includes_in(Liquid::Template.parse(File.read(source)).root)
    until queue.empty?
      name = queue.shift
      next if seen.include?(name)

      seen << name
      path = File.expand_path("../_includes/#{name}", __dir__)
      queue.concat(includes_in(Liquid::Template.parse(File.read(path)).root)) if File.exist?(path)
    end
    seen
  end

  def test_post_layout_and_site_blog_use_shared_tag_include
    [LAYOUT, BLOG].each do |source|
      assert_includes reachable_includes(source), 'tag-pills.html', source
    end
  end

  def test_simple_tag_links_to_its_tags_page_with_trailing_slash
    href = tag_pill_href_for('quotes')
    assert_equal '/tags/quotes/', href,
                 "tag pill for 'quotes' must link to /tags/quotes/ (the tags collection permalink is /tags/:slug/)"
  end

  def test_multiword_mixed_case_tag_is_slugified_correctly
    href = tag_pill_href_for('AI Engineering')
    assert_equal '/tags/ai-engineering/', href,
                 "tag pill for 'AI Engineering' must link to /tags/ai-engineering/"
  end

  def test_regression_slugify_must_not_see_the_tags_prefix
    href = tag_pill_href_for('quotes')
    refute_match(%r{\A/tags-}, href,
                 "href must not start with '/tags-' -- that shape means slugify was applied " \
                 'after /tags/ was already appended')
  end

  def test_href_ends_with_trailing_slash
    href = tag_pill_href_for('quotes')
    assert href.end_with?('/'),
           'href must end with / because the tags collection permalink is /tags/:slug/'
  end

  def test_empty_and_whitespace_tags_render_no_pill
    assert_nil tag_pill_href_for('')
    assert_nil tag_pill_href_for(" \t")
  end

  def test_nil_tag_renders_no_pill
    assert_nil tag_pill_href_for(nil)
  end

  def test_skipped_tag_emits_no_bytes_at_any_position
    valid = ['quotes', 'AI Tools']
    expected = render_tag_loop(valid)
    invalid = ['', nil, " \t", "\u00a0", '!!!', '🙂']
    invalid.each do |tag|
      assert_equal expected, render_tag_loop([tag, *valid]), "leading #{tag.inspect}"
      assert_equal expected, render_tag_loop([valid.first, tag, valid.last]), "middle #{tag.inspect}"
      assert_equal expected, render_tag_loop([*valid, tag]), "trailing #{tag.inspect}"
    end
    assert_equal render_tag_loop([]), render_tag_loop(invalid), 'all invalid tags must emit no bytes'
  end

  def test_indent_and_limit_apply_only_to_the_current_include
    custom = render_tag_loop(['', 'quotes', '!!!', 'AI Tools'], indent: ' ' * 14, limit: 3)
    assert_equal "<a class=\"tag-pill\" href=\"/tags/quotes/\">quotes</a>\n#{' ' * 14}", custom
    following_default = render_tag_loop(['quotes', 'AI Tools'])
    assert_equal "<a class=\"tag-pill\" href=\"/tags/quotes/\">quotes</a>\n#{' ' * 10}" \
                 "<a class=\"tag-pill\" href=\"/tags/ai-tools/\">AI Tools</a>\n#{' ' * 10}", following_default
  end

  def test_include_has_no_final_newline
    refute @src.end_with?("\n")
  end
end

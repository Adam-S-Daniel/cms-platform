# frozen_string_literal: true

# Files the theme ships for the build or for this repository, not for a
# visitor, stay out of the built site.
# Run with: ruby theme/spec/unpublished_assets_test.rb
# Needs jekyll 4.4.1 (the ruby-theme-specs lane installs it).

require 'minitest/autorun'
require 'fileutils'
require 'tmpdir'
require 'jekyll'
require_relative '../lib/cms-platform-theme/unpublished_assets'

class UnpublishedAssetsTest < Minitest::Test
  THEME = File.expand_path('..', __dir__)
  RUM = 'assets/js/aws-rum-web'

  def setup
    @tmpdir = Dir.mktmpdir('unpublished-assets-')
    @source = File.join(@tmpdir, 'source')
    @destination = File.join(@tmpdir, 'output')
    # The theme's real assets, copied into the site so the test needs no gem
    # install: either way they reach the site as static files.
    FileUtils.mkdir_p(File.join(@source, 'admin'))
    FileUtils.cp_r(File.join(THEME, 'assets'), @source)
    %w[collections.site.yml field_library.yml other.yml].each do |name|
      File.write(File.join(@source, 'admin', name), "a: 1\n")
    end
  end

  def teardown
    FileUtils.remove_entry(@tmpdir) if @tmpdir
  end

  def build(analytics)
    config = { 'source' => @source, 'destination' => @destination, 'quiet' => true, 'plugins' => [] }
    config['analytics'] = analytics unless analytics.nil?
    Jekyll::Site.new(Jekyll.configuration(config)).process
    Dir.glob('**/*', File::FNM_DOTMATCH, base: @destination).select { |f| File.file?(File.join(@destination, f)) }
  end

  def test_a_site_without_rum_publishes_none_of_its_client
    [nil, {}, true, { 'cloudwatch_rum' => nil }, { 'cloudwatch_rum' => { 'app_monitor_id' => '' } }].each do |analytics|
      out = build(analytics)
      assert_empty out.grep(/aws-rum-web/), analytics.inspect
      assert_includes out, 'assets/js/marked.min.js'
    end
  end

  def test_a_site_with_rum_publishes_the_client_and_its_licenses
    out = build('cloudwatch_rum' => { 'app_monitor_id' => 'abc' })
    names = out.grep(/aws-rum-web/).map { |f| File.basename(f) }.sort
    client, licenses = names.partition { |f| f.end_with?('.js') }
    assert_equal 1, client.length
    assert_equal %w[LICENSE LICENSE-THIRD-PARTY NOTICE], licenses
  end

  def test_build_only_admin_files_are_not_published
    out = build(nil)
    assert_equal ['admin/other.yml'], out.grep(%r{\Aadmin/})
  end

  def test_the_theme_ships_no_dotfile_asset
    # Jekyll drops a site's own dotfiles but publishes a theme's: an empty
    # assets/widgets/.gitkeep was live on both sites.
    dotfiles = Dir.glob('**/.*', File::FNM_DOTMATCH, base: File.join(THEME, 'assets'))
                  .select { |f| File.file?(File.join(THEME, 'assets', f)) }
    assert_empty dotfiles
  end
end

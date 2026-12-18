# frozen_string_literal: true

# /.well-known/security.txt (RFC 9116) for every platform site: the contact is
# the site repository's private vulnerability reporting form, and Expires is
# derived from the build date so nobody has to renew it by hand.
# Run with: ruby theme/spec/security_txt_test.rb
# Needs jekyll 4.4.1 (the ruby-theme-specs lane installs it).

require 'minitest/autorun'
require 'fileutils'
require 'tmpdir'
require 'jekyll'
require_relative '../lib/cms-platform-theme/security_txt'

class SecurityTxtBodyTest < Minitest::Test
  TIME = Time.utc(2026, 12, 18, 23, 59, 59)

  def body(**overrides)
    Jekyll::SecurityTxt.body(**{ site_url: 'https://example.com', repository: 'owner/site.example',
                                 time: TIME }.merge(overrides))
  end

  def fields(text)
    text.lines.map(&:chomp).reject { |line| line.empty? || line.start_with?('#') }
        .map { |line| line.split(': ', 2) }
  end

  def test_fields_follow_rfc_9116
    assert_equal [
      ['Contact', 'https://github.com/owner/site.example/security/advisories/new'],
      ['Expires', '2027-06-16T00:00:00Z'],
      ['Preferred-Languages', 'en'],
      ['Canonical', 'https://example.com/.well-known/security.txt'],
    ], fields(body)
  end

  def test_expires_uses_the_utc_date_and_stays_under_a_year
    late_evening_eastern = Time.new(2026, 12, 18, 22, 0, 0, '-05:00') # 03:00Z on Dec 19
    assert_includes body(time: late_evening_eastern), 'Expires: 2027-06-17T00:00:00Z'
    assert_operator Jekyll::SecurityTxt::EXPIRES_DAYS, :<, 365
  end

  def test_no_email_address_is_published
    refute_match(/@|mailto:/i, body)
  end

  def test_a_trailing_slash_on_url_is_dropped
    assert_includes body(site_url: 'https://example.com/'), 'Canonical: https://example.com/.well-known/security.txt'
  end

  def test_nothing_is_published_without_a_valid_url_or_repository
    [{ site_url: 'http://example.com' }, { site_url: '' }, { site_url: 'https://example.com/x' },
     { repository: nil }, { repository: 'just-a-name' }, { repository: 'a/b/c' },
     { repository: "owner/name\nContact: mailto:x" }, { repository: 'owner/..' }].each do |bad|
      assert_nil body(**bad), bad.inspect
    end
  end
end

class SecurityTxtBuildTest < Minitest::Test
  def setup
    @tmpdir = Dir.mktmpdir('security-txt-build-')
    @source = File.join(@tmpdir, 'source')
    @destination = File.join(@tmpdir, 'output')
    FileUtils.mkdir_p(@source)
    File.write(File.join(@source, 'index.md'), "---\ntitle: Home\n---\nHello\n")
  end

  def teardown
    FileUtils.remove_entry(@tmpdir) if @tmpdir
  end

  def build(cms = { 'repository' => 'owner/site' }, extra = {})
    config = { 'source' => @source, 'destination' => @destination, 'url' => 'https://example.com',
               'quiet' => true, 'plugins' => [] }.merge(extra)
    config['cms'] = cms unless cms.nil?
    Jekyll::Site.new(Jekyll.configuration(config)).process
  end

  def output_path
    File.join(@destination, '.well-known', 'security.txt')
  end

  def test_the_build_writes_the_file_verbatim
    build
    text = File.read(output_path)
    assert text.start_with?('# Report a security problem with https://example.com privately')
    assert_includes text, "Contact: https://github.com/owner/site/security/advisories/new\n"
    assert_match(/^Expires: \d{4}-\d\d-\d\dT00:00:00Z$/, text)
  end

  def test_opting_out_writes_nothing
    build('repository' => 'owner/site', 'security_txt' => false)
    refute File.exist?(output_path)
  end

  def test_a_site_without_cms_config_writes_nothing
    build(nil)
    refute File.exist?(output_path)
  end

  def test_a_site_owned_file_wins
    FileUtils.mkdir_p(File.join(@source, '.well-known'))
    File.write(File.join(@source, '.well-known', 'security.txt'), "Contact: https://example.net/report\n")
    build({ 'repository' => 'owner/site' }, 'include' => ['.well-known'])
    assert_equal "Contact: https://example.net/report\n", File.read(output_path)
  end

  def test_the_file_stays_out_of_the_sitemap
    build
    page = Jekyll.sites.last.pages.find { |p| p.url == Jekyll::SecurityTxt::PATH }
    assert_equal false, page.data['sitemap']
  end
end

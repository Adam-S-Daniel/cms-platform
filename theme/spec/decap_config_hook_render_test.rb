# frozen_string_literal: true
# Plain-ruby end-to-end unit test for the Decap render hook
# (lib/cms-platform-theme/decap_config_hook.rb). Run:
#   ruby theme/spec/decap_config_hook_render_test.rb
#
# Locks two regressions found together while investigating a single-page
# consumer's local-dev /admin:
#
#   Bug A — config.base.yml ends with the `# __SITE_COLLECTIONS__` splice
#   marker; config-local.base.yml does NOT. The hook's `t.sub(/^  #
#   __SITE_COLLECTIONS__.*$/, inject)` therefore matches nothing when
#   rendering config-local.yml, so a site's own admin/collections.site.yml
#   collections never reach it — only prod's config.yml. On a
#   `base_collections: []` consumer (jodidaniel.com's shape) local dev's
#   /admin then shows ZERO collections, not even the site's own custom ones,
#   because the base_collections keep-list deletion runs unconditionally
#   right after the (no-op) splice and strips every built-in collection with
#   nothing spliced in to survive it.
#
#   Bug B — the hook's three bare `File.read` calls inherit
#   Encoding.default_external. Under a non-UTF-8 locale (this sandbox's own
#   ambient default is US-ASCII: LANG/LC_ALL are unset, see test 1/2 below)
#   the FIRST `.sub` over the UTF-8 base config raises "ArgumentError:
#   invalid byte sequence in US-ASCII" — reproduced directly against the real
#   theme/admin/config.base.yml while writing this test. cms-platform #213 hit
#   the identical class of bug in scripts/render-decap-config.rb and fixed it
#   by pinning Encoding.default_external — wrong for a library (a Jekyll hook
#   must not mutate its host's process-global state), so the fix here is
#   per-read `encoding: "utf-8"` instead.
#
# Drives the REAL renderer (CmsPlatformTheme::DecapConfig.run) end-to-end
# against a synthetic site + a throwaway collections.site.yml seam, with
# `theme.root` pointed at the REAL theme/ dir — so it exercises the actual
# theme/admin/config*.base.yml templates, not copies. No Jekyll, no bundler:
# minitest/autorun + stdlib only, matching base_collections_filter_test.rb /
# field_library_resolution_test.rb.

require "minitest/autorun"
require "yaml"
require "tmpdir"
require "fileutils"
require "json"
require "open3"
require "rbconfig"
require "nokogiri"

# decap_config_hook.rb calls Jekyll::Hooks.register at the BOTTOM of the file,
# unguarded — unlike sibling plugins (exclude_e2e_posts.rb,
# normalize_empty_slug.rb), which gate hook registration behind
# `defined?(Jekyll::Hooks)`. So it must be stubbed before the require below,
# the same way exclude_e2e_posts_test.rb / auto_tag_pages_test.rb stub the
# Jekyll surface their own plugin under test touches. CI runs this file with
# plain ruby: no bundler, no Jekyll on the load path.
module Jekyll
  module Hooks
    def self.register(*)
    end
  end
end

require_relative "../lib/cms-platform-theme/decap_config_hook"

# Minimal stand-ins for what DecapConfig.run reads off `site` — a Jekyll::Site
# in production. Only .source/.dest/.theme.root/.config are ever touched.
FakeTheme = Struct.new(:root)
FakeSite = Struct.new(:source, :dest, :theme, :config)

class DecapConfigHookRenderTest < Minitest::Test
  THEME_ROOT = File.expand_path("..", __dir__)

  # A site-owned seam with ONE custom collection. The label carries a
  # non-ASCII character (an em dash) so Bug B is exercised through the SEAM's
  # own File.read call too, not just through the (already non-ASCII) base
  # template — a fix that only pinned the base-template read would still pass
  # a seam-free test but crash on any real seam.
  #
  # Written at 0-indent here (the natural shape of a standalone collections
  # fragment) and reindented +2 in `setup`, matching how a real
  # admin/collections.site.yml is authored on disk (2-space `- name:`, per
  # admin/collections.site.yml.example).
  SEAM_FRAGMENT = <<~YAML
    - name: site_probe
      label: "Site Probe — Regression Fixture"
      label_singular: Probe
      folder: _site_probe
      create: true
      delete: true
      slug: "{{slug}}"
      fields:
        - name: title
          label: Title
          widget: string
          required: true
  YAML

  def setup
    @source = Dir.mktmpdir("decap-hook-source-")
    @dest = Dir.mktmpdir("decap-hook-dest-")
    admin_dir = File.join(@source, "admin")
    FileUtils.mkdir_p(admin_dir)
    seam = SEAM_FRAGMENT.each_line.map { |l| l.strip.empty? ? l : "  #{l}" }.join
    File.write(File.join(admin_dir, "collections.site.yml"), seam)
    @site = FakeSite.new(@source, @dest, FakeTheme.new(THEME_ROOT), {
      "url" => "https://example.test",
      "title" => "Example Site",
      "cms" => {
        "repository" => "acme/example",
        "oauth_base_url" => "https://oauth.example.test",
        "base_collections" => [],
      },
    },)
  end

  def teardown
    FileUtils.remove_entry(@source) if @source && Dir.exist?(@source)
    FileUtils.remove_entry(@dest) if @dest && Dir.exist?(@dest)
  end

  # Save + restore Encoding.default_external (and $VERBOSE, which Ruby checks
  # before warning on a default_external reassignment) around a block.
  #
  # Tests 1/2 call this with UTF_8 before every render. That is NOT
  # incidental: this sandbox's own ambient default_external is US-ASCII
  # (LANG/LC_ALL unset, confirmed while writing this test), so without
  # pinning UTF-8 first, `.run` raises Bug B's ArgumentError regardless of
  # whether Bug A is fixed — entangling the two regressions so neither can be
  # locked in isolation. Test 3 uses the same helper to go the OTHER way, into
  # US_ASCII, to reproduce Bug B on purpose.
  def with_default_external(encoding)
    prior_verbose = $VERBOSE
    prior_encoding = Encoding.default_external
    $VERBOSE = nil
    Encoding.default_external = encoding
    yield
  ensure
    Encoding.default_external = prior_encoding
    $VERBOSE = prior_verbose
  end

  def rendered(name)
    YAML.load_file(File.join(@dest, "admin", name))
  end

  # The generated admin/cms-globals.js (#1197).
  def globals
    File.read(File.join(@dest, "admin", "cms-globals.js"), encoding: "utf-8")
  end

  def assert_loads_globals_first(shell)
    doc = Nokogiri::HTML(File.read(File.join(@dest, "admin", shell), encoding: "utf-8"))
    first = doc.css("script").first
    want = shell.include?("/") ? "../cms-globals.js" : "cms-globals.js"
    assert_equal want, first && first["src"], "#{shell}: the first <script> must load #{want}"
  end

  def collection_names(cfg)
    (cfg["collections"] || []).map { |c| c["name"] }
  end

  # Bug A lock. MUST FAIL before the fix: with no marker to replace in
  # config-local.base.yml, the site collection never gets spliced in, and the
  # base_collections:[] keep-list filter (which runs unconditionally right
  # after the splice attempt) then strips every built-in collection through
  # to EOF, leaving `collections:` empty.
  def test_config_local_splices_site_collections_and_strips_base_collections
    with_default_external(Encoding::UTF_8) { CmsPlatformTheme::DecapConfig.run(@site) }
    assert_equal ["site_probe"], collection_names(rendered("config-local.yml"))
  end

  # Parity sanity: the identical assertion against the prod config, which
  # already carries the marker today — passes before and after the fix.
  def test_config_splices_site_collections_and_strips_base_collections
    with_default_external(Encoding::UTF_8) { CmsPlatformTheme::DecapConfig.run(@site) }
    assert_equal ["site_probe"], collection_names(rendered("config.yml"))
  end

  # Bug B lock. MUST FAIL (raise) before the fix: forces the render to run
  # under a non-UTF-8 default_external, reproducing the sandboxed/CI-container
  # shape (LC_ALL=POSIX) directly rather than relying on this process's
  # ambient locale.
  def test_render_survives_a_non_utf8_default_external_encoding
    with_default_external(Encoding::US_ASCII) { CmsPlatformTheme::DecapConfig.run(@site) }
    assert File.exist?(File.join(@dest, "admin", "config-local.yml")),
           "config-local.yml must be produced"
    assert File.exist?(File.join(@dest, "admin", "config.yml")),
           "config.yml must be produced"
    assert_equal ["site_probe"], collection_names(rendered("config-local.yml"))
    assert_equal ["site_probe"], collection_names(rendered("config.yml"))
  end

  # #412 — the branch-binding banner compares the SERVED config's
  # backend.branch against the branch the config was RENDERED with, and it
  # gets the latter from this injection. The value must be read off the
  # rendered config itself (a real YAML parse, not a template literal), so the
  # global and the file can never disagree — and it must reach every shell the
  # identity block reaches, index*.html and reviews/*.html alike.
  def test_injects_the_production_branch_read_from_the_rendered_config
    with_default_external(Encoding::UTF_8) { CmsPlatformTheme::DecapConfig.run(@site) }
    expected = rendered("config.yml").dig("backend", "branch")
    refute_nil expected, "the rendered config.yml must carry backend.branch"
    assert_includes globals, "window.CMS_PRODUCTION_BRANCH=#{expected.inspect};",
                    "cms-globals.js must carry the branch the config was rendered with"
    %w[index.html index-test.html index-local.html reviews/index.html].each do |shell|
      assert_loads_globals_first(shell)
    end
  end

  # The preview branch banner names the networks a merge cross-posts new posts
  # to, from the keys of the site's top-level `cross_post.profiles`.
  def test_injects_cross_post_networks_from_profiles
    @site.config["cross_post"] = {
      "profiles" => { "mastodon" => "https://example.test/@a", "substack" => "https://example.test/s" },
    }
    with_default_external(Encoding::UTF_8) { CmsPlatformTheme::DecapConfig.run(@site) }
    assert_includes globals, 'window.CMS_CROSS_POST=["mastodon","substack"];'
  end

  def test_injects_an_empty_cross_post_list_when_the_site_has_none
    with_default_external(Encoding::UTF_8) { CmsPlatformTheme::DecapConfig.run(@site) }
    assert_includes globals, "window.CMS_CROSS_POST=[];"
  end

  # "New mentions" shows only on a site that runs the search, i.e. one with
  # `.github/media-discovery.yml`.
  def test_injects_media_search_false_without_the_site_config_file
    with_default_external(Encoding::UTF_8) { CmsPlatformTheme::DecapConfig.run(@site) }
    assert_includes globals, "window.CMS_MEDIA_SEARCH=false;"
  end

  def test_injects_media_search_true_with_the_site_config_file
    FileUtils.mkdir_p(File.join(@site.source, ".github"))
    File.write(File.join(@site.source, ".github", "media-discovery.yml"), "name: Example\n")
    with_default_external(Encoding::UTF_8) { CmsPlatformTheme::DecapConfig.run(@site) }
    assert_includes globals, "window.CMS_MEDIA_SEARCH=true;"
  end

  # #1192 — the Archived PDF status line shows only on a site that saves PDF
  # copies automatically (`cms.pdf_archive`); a non-mapping value is not on.
  def test_injects_pdf_archive_false_without_the_setting
    with_default_external(Encoding::UTF_8) { CmsPlatformTheme::DecapConfig.run(@site) }
    assert_includes globals, "window.CMS_PDF_ARCHIVE=false;"
  end

  def test_injects_pdf_archive_true_with_the_setting
    @site.config["cms"]["pdf_archive"] = { "bucket" => "example-media-archive" }
    with_default_external(Encoding::UTF_8) { CmsPlatformTheme::DecapConfig.run(@site) }
    assert_includes globals, "window.CMS_PDF_ARCHIVE=true;"
    %w[index.html index-local.html index-test.html].each do |shell|
      html = File.read(File.join(@dest, "admin", shell), encoding: "utf-8")
      assert_includes html, '<script src="pdf-archive-status.js" defer></script>', shell
    end
  end

  def test_a_pdf_archive_that_is_not_a_mapping_is_off
    @site.config["cms"]["pdf_archive"] = "yes"
    with_default_external(Encoding::UTF_8) { CmsPlatformTheme::DecapConfig.run(@site) }
    assert_includes globals, "window.CMS_PDF_ARCHIVE=false;"
  end

  # #1178 — a site that orders media by date names the key in
  # `.github/media-discovery.yml`; the New mentions page reads it.
  def test_injects_an_empty_media_order_without_the_setting
    FileUtils.mkdir_p(File.join(@site.source, ".github"))
    File.write(File.join(@site.source, ".github", "media-discovery.yml"), "name: Example\n")
    with_default_external(Encoding::UTF_8) { CmsPlatformTheme::DecapConfig.run(@site) }
    assert_includes globals, 'window.CMS_MEDIA_ORDER_BY="";'
  end

  def test_injects_the_media_order_key_from_the_setting
    FileUtils.mkdir_p(File.join(@site.source, ".github"))
    File.write(File.join(@site.source, ".github", "media-discovery.yml"),
               "collections:\n  media:\n    order_by: sort_date\n")
    with_default_external(Encoding::UTF_8) { CmsPlatformTheme::DecapConfig.run(@site) }
    assert_includes globals, 'window.CMS_MEDIA_ORDER_BY="sort_date";'
  end

  def test_a_media_order_that_is_not_a_plain_key_injects_nothing
    FileUtils.mkdir_p(File.join(@site.source, ".github"))
    File.write(File.join(@site.source, ".github", "media-discovery.yml"),
               "collections:\n  media:\n    order_by: \"</script><b>\"\n")
    with_default_external(Encoding::UTF_8) { CmsPlatformTheme::DecapConfig.run(@site) }
    assert_includes globals, 'window.CMS_MEDIA_ORDER_BY="";'
  end

  # #517 — `cms.admin_origin` reaches every shell as window.CMS_ADMIN_ORIGIN,
  # lowercased with any trailing slash dropped so admin/site-hostname.js can compare it to
  # location.origin. Unset (every site that has not opted in) injects "".
  def test_injects_an_empty_admin_origin_when_unset
    with_default_external(Encoding::UTF_8) { CmsPlatformTheme::DecapConfig.run(@site) }
    assert_includes globals, 'window.CMS_ADMIN_ORIGIN="";'
  end

  def test_injects_the_configured_admin_origin_lowercased_without_a_trailing_slash
    @site.config["cms"]["admin_origin"] = "https://Admin.example.test/"
    with_default_external(Encoding::UTF_8) { CmsPlatformTheme::DecapConfig.run(@site) }
    assert_includes globals, 'window.CMS_ADMIN_ORIGIN="https://admin.example.test";'
  end

  # #1197 — the globals are a file, not an inline <script>, so the admin
  # Content-Security-Policy needs no 'unsafe-inline'. Every shell loads it as
  # its FIRST script (the others read window.CMS_* as they run), and no shell
  # keeps an inline script or an on*= handler attribute.
  SHELLS = %w[index.html index-test.html index-local.html reviews/index.html reviews/health.html
              media-search.html].freeze

  def test_every_shell_loads_the_globals_file_first
    with_default_external(Encoding::UTF_8) { CmsPlatformTheme::DecapConfig.run(@site) }
    SHELLS.each { |shell| assert_loads_globals_first(shell) }
  end

  def test_served_shells_carry_no_inline_script_or_handler_attribute
    with_default_external(Encoding::UTF_8) { CmsPlatformTheme::DecapConfig.run(@site) }
    # index-local.html and index-test.html are never deployed (the deploy
    # excludes them), so they never run under the policy.
    (SHELLS - %w[index-local.html index-test.html]).each do |shell|
      doc = Nokogiri::HTML(File.read(File.join(@dest, "admin", shell), encoding: "utf-8"))
      inline = doc.css("script").reject { |el| el["src"] }
      assert_empty inline.map { |el| el.text.strip[0, 60] }, "#{shell}: inline <script>"
      handlers = doc.xpath("//@*").select { |a| a.name.downcase.start_with?("on") }
      assert_empty handlers.map { |a| "#{a.parent.name}[#{a.name}]" }, "#{shell}: on*= attribute"
    end
  end

  # A value an editor can change must not be able to close the injected
  # <script> block. jodidaniel.com copies an /admin text field (the site name)
  # into `site.config["title"]`, and String#inspect leaves "</script>" as is,
  # so the title could end the block and start a script of its own on the
  # origin that holds every editor's GitHub token. Every injected value is
  # written as JSON with `<`, `>`, `&`, U+2028 and U+2029 escaped.
  # The backslashes matter as well: the block is spliced in with String#sub,
  # whose replacement STRING reads "\\\\" as one backslash, which would undo
  # the escape in front of a quote and close the JavaScript string.
  HOSTILE = "x</script><script>alert(1)</script><!--&\u2028\u2029 \\\";alert(2);// \\\\ \\0 \\1"

  def test_an_injected_value_cannot_close_the_script_block
    @site.config["title"] = HOSTILE
    @site.config["cms"]["site_gate"] = { "label" => HOSTILE }
    @site.config["cross_post"] = { "profiles" => { HOSTILE => "https://example.test/@a" } }
    with_default_external(Encoding::UTF_8) { CmsPlatformTheme::DecapConfig.run(@site) }
    body = globals
    assert_includes body, "window.CMS_PDF_ARCHIVE=", "the file ended before its last global"
    refute_match(/[<>&\u2028\u2029]/, body, "a raw <, >, &, U+2028 or U+2029 reached cms-globals.js")
    title = body[/window\.CMS_SITE_TITLE=(".*?");window\.CMS_SITE_GATE=/m, 1]
    assert_equal HOSTILE, JSON.parse(title), "the title must survive the round trip"
  end

  # The deploy-time script must write the same block, byte for byte, as the
  # gem hook for the same hostile config (it shares ScriptSafe).
  def test_the_deploy_script_writes_the_same_escaped_block_as_the_hook
    @site.config["title"] = HOSTILE
    @site.config["cms"]["site_gate"] = { "label" => HOSTILE }
    with_default_external(Encoding::UTF_8) { CmsPlatformTheme::DecapConfig.run(@site) }
    from_hook = globals

    Dir.mktmpdir("decap-script-") do |dir|
      FileUtils.cp_r(File.join(THEME_ROOT, "admin"), File.join(dir, "admin"))
      FileUtils.cp(File.join(@source, "admin", "collections.site.yml"), File.join(dir, "admin"))
      File.write(File.join(dir, "_config.yml"), YAML.dump(@site.config))
      # Without the gem loaded the script renders a vendored admin/ that the
      # site build already copied into the output, so stage that copy.
      out = File.join(dir, "_site")
      FileUtils.mkdir_p(out)
      FileUtils.cp_r(File.join(THEME_ROOT, "admin"), File.join(out, "admin"))
      script = File.expand_path("../../scripts/render-decap-config.rb", __dir__)
      log, status = Open3.capture2e(RbConfig.ruby, script, dir, out)
      assert status.success?, log
      assert_equal from_hook, File.read(File.join(out, "admin", "cms-globals.js"), encoding: "utf-8")
    end
  end

  # Every admin page but not-found.html (inert by design) links the site's own
  # /apple-touch-icon.png, which iOS uses for a page saved to the Home Screen.
  # The gem ships no such file, so a site without one gets no link. Globbed, so
  # a new page without the link fails here.
  def touch_icon_pages(out)
    Dir.glob("**/*.html", base: out).reject { |f| f.start_with?("vendor/") || f == "not-found.html" }.sort
  end

  def assert_touch_icons(out, shipped:)
    pages = touch_icon_pages(out)
    assert_operator pages.size, :>=, 7, pages.inspect
    pages.each do |page|
      html = File.read(File.join(out, page), encoding: "utf-8")
      links = Nokogiri::HTML(html).css("head > link[rel='apple-touch-icon']").map { |l| l["href"] }
      want = shipped ? ["#{"../" * (page.count("/") + 1)}apple-touch-icon.png"] : []
      assert_equal want, links, page
      # Removing the link removes its line and nothing else.
      source = File.read(File.join(THEME_ROOT, "admin", page), encoding: "utf-8")
      source = source.lines.reject { |l| l.include?('rel="apple-touch-icon"') }.join unless shipped
      assert_equal source, html, page
    end
    assert_empty Dir.glob(File.join(out, "**", "*.tmp.*"))
  end

  def test_admin_pages_link_the_touch_icon_the_site_ships
    File.binwrite(File.join(@dest, "apple-touch-icon.png"), "\x89PNG")
    with_default_external(Encoding::UTF_8) { CmsPlatformTheme::DecapConfig.run(@site) }
    assert_touch_icons(File.join(@dest, "admin"), shipped: true)
  end

  def test_admin_pages_link_no_touch_icon_when_the_site_ships_none
    with_default_external(Encoding::US_ASCII) { CmsPlatformTheme::DecapConfig.run(@site) }
    assert_touch_icons(File.join(@dest, "admin"), shipped: false)
  end

  def test_the_deploy_script_treats_the_touch_icon_like_the_hook
    [true, false].each do |shipped|
      Dir.mktmpdir("decap-script-") do |dir|
        FileUtils.cp_r(File.join(THEME_ROOT, "admin"), File.join(dir, "admin"))
        FileUtils.cp(File.join(@source, "admin", "collections.site.yml"), File.join(dir, "admin"))
        File.write(File.join(dir, "_config.yml"), YAML.dump(@site.config))
        out = File.join(dir, "_site")
        FileUtils.mkdir_p(out)
        FileUtils.cp_r(File.join(THEME_ROOT, "admin"), File.join(out, "admin"))
        File.binwrite(File.join(out, "apple-touch-icon.png"), "\x89PNG") if shipped
        script = File.expand_path("../../scripts/render-decap-config.rb", __dir__)
        log, status = Open3.capture2e(RbConfig.ruby, script, dir, out)
        assert status.success?, log
        assert_touch_icons(File.join(out, "admin"), shipped: shipped)
      end
    end
  end

  def test_script_safe_escapes_only_what_can_leave_a_script_block
    assert_equal '"Example Site"', CmsPlatformTheme::ScriptSafe.js("Example Site")
    assert_equal '"a\\u003c/script\\u003e\\u0026\\u2028\\u2029"',
                 CmsPlatformTheme::ScriptSafe.js("a</script>&\u2028\u2029")
    assert_equal '{"a":["\\u003cb\\u003e"]}', CmsPlatformTheme::ScriptSafe.js({ "a" => ["<b>"] })
  end

  # Bug A lock, source-level: both templates must carry the marker EXACTLY
  # once. Fails before the fix for config-local.base.yml (0 matches, not 1).
  def test_both_base_templates_carry_exactly_one_splice_marker
    %w[config.base.yml config-local.base.yml].each do |name|
      path = File.join(THEME_ROOT, "admin", name)
      matches = File.read(path, encoding: "utf-8").lines.grep(/^  # __SITE_COLLECTIONS__/)
      assert_equal 1, matches.length,
                   "#{name} must carry exactly one splice marker, found #{matches.length}"
    end
  end
end

# frozen_string_literal: true
# Renders the live Decap admin config from the site's _config.yml at the end of
# every build, so a site never hand-authors the ~400-line config. Mirrors
# scripts/render-decap-config.rb but reads site.config directly.
#
# As of v0.1.4 the admin/ machinery (base configs + the JS/HTML shells +
# reviews dashboards) ships INSIDE this gem (theme/admin), so a consuming site
# no longer vendors byte-copies. This hook therefore:
#   - resolves the machinery INPUTS from the gem (site.theme.root/admin),
#     falling back to a vendored site/admin for backward-compat during the
#     migration window (and for the platform's own e2e fixture);
#   - COPIES the gem-resident machinery into _site/admin (Jekyll won't, since
#     the site tree no longer contains admin/); and
#   - still reads the SITE-OWNED seam (admin/collections.site.yml) from the
#     site source, never the gem.
# No-op for sites with neither a gem-shipped nor a vendored admin/config.base.yml.
require "json"
require "uri"
require "yaml"
# `Date` is named in production_branch's permitted_classes. Psych loads it
# lazily, so without this require the first call NameErrors into the rescue
# and injects "" — an inert banner, with nothing anywhere saying why.
# Measured while writing it: the CLI mirror did exactly that.
require "date"
require "fileutils"
# Shared field_library $ref resolver — the SINGLE source of truth, also
# required by scripts/render-decap-config.rb, so the two render paths expand
# $refs byte-identically (parity-locked by e2e/decap-config-render-parity.test.js).
require_relative "field_library"
require_relative "script_safe"
require_relative "media_order"
require_relative "analytics_api"
require_relative "admin_touch_icon"

module CmsPlatformTheme
  module DecapConfig
    def self.run(site)
      site_admin = File.join(site.source, "admin")
      gem_root   = site.theme && site.theme.respond_to?(:root) ? site.theme.root : nil
      gem_admin  = gem_root ? File.join(gem_root, "admin") : nil
      # Inputs come from the gem when present (the canonical source); fall back
      # to a vendored site/admin during migration / for the platform fixture.
      from_gem = gem_admin && Dir.exist?(gem_admin) && File.exist?(File.join(gem_admin, "config.base.yml"))
      src  = from_gem ? gem_admin : site_admin
      base = File.join(src, "config.base.yml")
      return unless File.exist?(base)

      out = File.join(site.dest, "admin")
      FileUtils.mkdir_p(out)

      # When the machinery comes from the gem, Jekyll didn't copy it into
      # _site/admin (it isn't in the site tree) — copy it now. Skip the base
      # templates (rendered below), the site-owned seam, the field library
      # (expanded into config.yml below), and docs.
      # NB: copies depth-1 files + the reviews/, analytics/ and vendor/ subdirs only. If you add another
      # subdirectory under theme/admin, extend this copy AND its parity sibling
      # scripts/render-decap-config.rb (locked by decap-config-render-parity.test.js).
      if from_gem
        skip = ["collections.site.yml", "collections.site.yml.example", "field_library.yml", "README.md"]
        Dir.glob(File.join(src, "*")).each do |f|
          next if File.directory?(f)
          bn = File.basename(f)
          next if bn.end_with?(".base.yml") || skip.include?(bn)
          # Atomic copy: write a temp then rename, so a concurrent reader during
          # an in-test rebuild never sees a truncated/partial admin asset (#1815-flake).
          dst = File.join(out, bn)
          tmp = "#{dst}.tmp.#{Process.pid}"
          FileUtils.cp(f, tmp)
          File.rename(tmp, dst)
        end
        # vendor/: the Decap bundle, served from the admin origin so the admin
        # Content-Security-Policy names no CDN (#1197). Copied whole.
        vendor = File.join(src, "vendor")
        FileUtils.cp_r(File.join(vendor, "."), File.join(out, "vendor")) if Dir.exist?(vendor)
        # reviews/ and analytics/ (the dashboards): depth-1 files each.
        %w[reviews analytics].each do |sub|
          dir = File.join(src, sub)
          next unless Dir.exist?(dir)
          FileUtils.mkdir_p(File.join(out, sub))
          Dir.glob(File.join(dir, "*")).each do |f|
            FileUtils.cp(f, File.join(out, sub, File.basename(f))) unless File.directory?(f)
          end
        end
      end

      AdminTouchIcon.remove_unless_shipped(out)

      cms  = site.config["cms"] || {}
      url  = (site.config["url"] || "").sub(%r{/+\z}, "")
      repo = cms["repository"]
      return if repo.nil? || repo.empty?
      oauth = cms["oauth_base_url"] || ""
      apex  = url.empty? ? "" : URI(url).host.to_s.sub(/\Awww\./, "")
      logo  = cms["logo_url"] || (url.empty? ? "" : "#{url}/assets/images/logo.svg")
      title = (site.config["title"] || "").to_s
      # `cms.admin_origin` (OPTIONAL, #517) — the origin the editor is served
      # from when it is not the site's own, e.g. https://admin.example.com.
      # Unset = the same origin as the site. Lowercased, no trailing slash, so
      # the admin JS can compare it to location.origin as is. Mirrored by
      # render-decap-config.rb.
      admin_origin = cms["admin_origin"].to_s.strip.sub(%r{/+\z}, "").downcase
      tokens = { "CMS_REPO" => repo, "CMS_OAUTH_BASE_URL" => oauth,
                 "CMS_SITE_URL" => url, "CMS_DISPLAY_URL" => url, "CMS_LOGO_URL" => logo }

      # The collections seam is ALWAYS site-owned — read it from the site
      # source, never the gem (the gem ships no collections.site.yml).
      site_collections = File.join(site_admin, "collections.site.yml")

      # Optional base-collection opt-out. `cms.base_collections` is a KEEP-LIST
      # of the platform's built-in collection names; UNSET keeps them all
      # (default, back-compat). A single-page site can set it to a subset, or
      # to [] to hide them all so /admin shows ONLY the site's own collections.
      # Each unwanted top-level collection block is deleted from the rendered
      # config (matched at 2-space indent, through to the next top-level
      # `- name:` or EOF — nested fields are deeper-indented, so untouched).
      base_names = %w[posts tags projects pages e2e]
      base_keep  = cms["base_collections"]

      # The platform field_library (reusable field/widget defs the seam may
      # $ref) is PLATFORM-owned — it ships with the base machinery, so resolve
      # it next to config.base.yml (src), never the site source.
      field_library_path = File.join(src, "field_library.yml")

      render = lambda do |b, o|
        # Pinned to UTF-8: this hook runs under the HOST's locale (a
        # non-UTF-8 default_external raises ArgumentError once the read
        # content hits a regex op below), and — unlike the script path's fix
        # for the same bug class (#213) — a library hook must never mutate
        # the process-global Encoding.default_external to work around it.
        t = File.read(b, encoding: "utf-8")
        tokens.each { |k, v| t = t.gsub("{{#{k}}}", v) }
        raw = File.exist?(site_collections) ? File.read(site_collections, encoding: "utf-8") : ""
        # Expand any `$ref: "#/field_library/<name>"` in the seam BEFORE
        # splicing. No-op (byte-identical to the legacy splice) when no $ref.
        inject = CmsPlatformTheme::FieldLibrary.expand_seam_text(raw, field_library_path)
        t = t.sub(/^  # __SITE_COLLECTIONS__.*$/, inject)
        unless base_keep.nil?
          keepset = Array(base_keep).map(&:to_s)
          (base_names - keepset).each do |n|
            t = t.sub(/^  - name: #{Regexp.escape(n)}\n.*?(?=^  - name: |\z)/m, "")
          end
        end
        File.write(o, t)
      end
      render.call(base, File.join(out, "config.yml"))
      lb = File.join(src, "config-local.base.yml")
      render.call(lb, File.join(out, "config-local.yml")) if File.exist?(lb)

      # `cms.site_gate` (OPTIONAL) — the site-level coming-soon mode, if the site
      # has one. jodidaniel.com ships coming-soon behind `site_live` in
      # `_data/settings.yml`, and while that is false an editor can save,
      # publish, watch the deploy succeed and see nothing on the site. The
      # platform must not hardcode which boolean that is (it is site
      # identity), so the site declares it and admin/site-gate-banner.js
      # reads it. A site with no gate injects `null` and the banner is inert.
      # Serialized as JSON (ScriptSafe), NOT inspect: Hash#inspect emits
      # `{"a"=>1}`, which is a syntax error in JavaScript.
      gate = cms["site_gate"]
      gate_js = ScriptSafe.js(gate)

      # `cross_post.profiles` (OPTIONAL, top level, site-owned) — the networks
      # cross-post.yml posts a site's new posts to. Merging a preview's pull
      # request publishes its new posts there too, so
      # admin/branch-binding-banner.js names them. Only the keys are injected
      # (`mastodon`, `linkedin`, `substack`); `[]` when the site has none.
      cross_post = site.config["cross_post"]
      profiles = cross_post.is_a?(Hash) ? cross_post["profiles"] : nil
      cross_post_js = ScriptSafe.js(profiles.is_a?(Hash) ? profiles.keys.map(&:to_s) : [])

      # Whether the site uses the weekly search for new mentions: it is on
      # only where the site has `.github/media-discovery.yml`
      # (docs/MEDIA-DISCOVERY.md). admin/media-search-nav-link.js adds its
      # "New mentions" nav item, and admin/media-search.js shows its page,
      # only when this is true.
      media_search = File.exist?(File.join(site.source, ".github", "media-discovery.yml"))

      # The front matter key the site orders media by, newest first, instead
      # of a hand-typed weight (`collections.media.order_by` in that file);
      # "" when unset. admin/media-search.js then writes a find with that
      # date, no weight, and touches no other item (#1178).
      media_order_by = MediaOrder.order_by(site.source)

      # Whether the site saves private PDF copies of new media items
      # automatically (`cms.pdf_archive` in _config.yml, docs/MEDIA-ARCHIVE.md
      # "Automatic capture"). admin/pdf-archive-status.js shows its line under
      # the Archived PDF field only when this is true.
      pdf_archive = cms["pdf_archive"].is_a?(Hash)

      # The site analytics API's origin (`cms.analytics.api_url` in
      # _config.yml, docs/SITE-ANALYTICS.md): admin/analytics-nav-link.js
      # shows the Analytics link only when it is set, and
      # admin/analytics/analytics.js calls it. "" when unset or not a bare
      # https origin (AnalyticsApi.url).
      analytics_api = AnalyticsApi.url(cms)

      # The branch the config was RENDERED with — `backend.branch` of the
      # config.yml written above, read back with a real YAML parse so the
      # global and the file cannot disagree. deploy-preview.yml later patches
      # the SERVED copy to the PR branch (scripts/patch-preview-config.sh), and
      # admin/branch-binding-banner.js (#412) compares the two to say, on a
      # preview admin, which branch it is bound to. Injected as a string; an
      # unreadable config yields "" and the banner stays inert rather than
      # failing the build over a value that is only advisory.
      prod_branch = production_branch(File.join(out, "config.yml"))

      # Inject the SAME window.CMS_* identity globals as scripts/render-decap-config.rb
      # into BOTH the Decap shells (index*.html) AND the review dashboards
      # (reviews/*.html). Kept in lockstep with the script by
      # e2e/decap-config-render-parity.test.js — update both or the lint fails.
      js = %{window.CMS_REPO=#{CmsPlatformTheme::ScriptSafe.js(repo)};window.CMS_SITE_ORIGIN=#{CmsPlatformTheme::ScriptSafe.js(url)};window.CMS_ADMIN_ORIGIN=#{CmsPlatformTheme::ScriptSafe.js(admin_origin)};window.CMS_APEX=#{CmsPlatformTheme::ScriptSafe.js(apex)};window.CMS_OAUTH_BASE_URL=#{CmsPlatformTheme::ScriptSafe.js(oauth)};window.CMS_SITE_TITLE=#{CmsPlatformTheme::ScriptSafe.js(title)};window.CMS_SITE_GATE=#{gate_js};window.CMS_PRODUCTION_BRANCH=#{CmsPlatformTheme::ScriptSafe.js(prod_branch)};window.CMS_CROSS_POST=#{cross_post_js};window.CMS_MEDIA_SEARCH=#{CmsPlatformTheme::ScriptSafe.js(media_search)};window.CMS_MEDIA_ORDER_BY=#{CmsPlatformTheme::ScriptSafe.js(media_order_by)};window.CMS_PDF_ARCHIVE=#{CmsPlatformTheme::ScriptSafe.js(pdf_archive)};window.CMS_ANALYTICS_API_URL=#{CmsPlatformTheme::ScriptSafe.js(analytics_api)};}
      # Written to admin/cms-globals.js, which every shell (index*.html,
      # reviews/*.html, media-search.html) loads with a <script src> as its
      # first script, so the admin Content-Security-Policy needs no
      # 'unsafe-inline' (#1197). Overwritten on every render.
      File.write(File.join(out, "cms-globals.js"), "#{js}\n")
      Dir.glob(File.join(out, "*.base.yml")).each { |f| File.delete(f) }
    end

    # `backend.branch` of a rendered Decap config, or "" when it cannot be
    # read. Mirrored by scripts/render-decap-config.rb (parity-locked by
    # e2e/decap-config-render-parity.test.js on the injected key set).
    def self.production_branch(config_path)
      doc = YAML.safe_load(
        File.read(config_path, encoding: "utf-8"),
        aliases: true, permitted_classes: [Date, Time, Symbol],
      )
      branch = doc.is_a?(Hash) ? doc.dig("backend", "branch") : nil
      branch.is_a?(String) ? branch : ""
    rescue StandardError
      ""
    end
  end
end

Jekyll::Hooks.register(:site, :post_write) { |site| CmsPlatformTheme::DecapConfig.run(site) }

#!/usr/bin/env ruby
# Render the Decap admin config + inject CMS_* globals from the site's _config.yml.
#
# Runs as a post-build step (or from a theme-gem Jekyll generator): it reads the
# site identity from _config.yml and writes the live admin config into the build
# output, so a site never hand-authors the ~400-line Decap config — it only sets
# a few values in _config.yml.
#
#   _config.yml:
#     url: https://example.com
#     cms:
#       repository: Adam-S-Daniel/example.com
#       oauth_base_url: https://abc123.execute-api.us-east-1.amazonaws.com
#       # logo_url: optional; defaults to <url>/assets/images/logo.svg
#
# As of v0.1.4 the admin/ machinery ships INSIDE the cms-platform-theme gem
# (theme/admin), so a consuming site no longer vendors it. This CLI mirrors
# theme/lib/cms-platform-theme/decap_config_hook.rb (kept in lockstep by
# e2e/decap-config-render-parity.test.js): it resolves the machinery INPUTS
# from the loaded gem (falling back to a vendored <site_root>/admin), copies
# the gem-resident machinery into <build>/admin, renders the config, and reads
# the SITE-OWNED seam (collections.site.yml) from <site_root>/admin.
#
# Usage: render-decap-config.rb <site_root> <build_dir>
#   site_root : dir with _config.yml (+ optional vendored admin/)   (default ".")
#   build_dir : Jekyll output dir whose admin/ is finalized (default "<site_root>/_site")
require 'yaml'
# `Date` is named in production_branch's permitted_classes — see the hook's
# note on the same require (measured: without it this script injected "").
require 'date'
require 'json'
require 'uri'
require 'fileutils'
# Shared field_library $ref resolver — the SINGLE source of truth, also
# required by theme/lib/cms-platform-theme/decap_config_hook.rb, so the two
# render paths expand $refs byte-identically (parity-locked by
# e2e/decap-config-render-parity.test.js).
require_relative '../theme/lib/cms-platform-theme/field_library'
require_relative '../theme/lib/cms-platform-theme/script_safe'
require_relative '../theme/lib/cms-platform-theme/media_order'
require_relative '../theme/lib/cms-platform-theme/analytics_api'
require_relative '../theme/lib/cms-platform-theme/admin_touch_icon'

# Ruby takes Encoding.default_external from the ambient locale, so a shell with
# no LANG resolves it to US-ASCII and File.read tags these files as ASCII —
# then the first `sub` over config.base.yml's UTF-8 em-dashes raises
# "invalid byte sequence in US-ASCII" (#213). Every file this script reads and
# writes is UTF-8 by definition, so pin it rather than inheriting a guess. CI
# masked this because ubuntu-latest happens to set LANG=C.UTF-8; a deploy-time
# renderer must not depend on that.
#
# Setting it HERE, in the CLI entry point, is deliberate: it also covers the two
# YAML.load_file calls and the read inside the require_relative'd FieldLibrary,
# in one place. The parity twin theme/lib/cms-platform-theme/decap_config_hook.rb
# must NOT do this — it is a library loaded inside Jekyll, which already sets a
# UTF-8 default, and a library has no business mutating its host's globals.
Encoding.default_external = Encoding::UTF_8

site_root = ARGV[0] || '.'
build     = ARGV[1] || File.join(site_root, '_site')

cfg  = YAML.load_file(File.join(site_root, '_config.yml')) || {}
cms  = cfg['cms'] || {}
url  = (cfg['url'] || '').sub(%r{/+\z}, '')
title = (cfg['title'] || '').to_s
repo = cms['repository'] or abort 'render-decap-config: _config.yml needs cms.repository'
oauth = cms['oauth_base_url'] || ''
apex  = url.empty? ? '' : URI(url).host.to_s.sub(/\Awww\./, '')
logo  = cms['logo_url'] || (url.empty? ? '' : "#{url}/assets/images/logo.svg")
# `cms.admin_origin` (OPTIONAL, #517) — the origin the editor is served from
# when it is not the site's own, e.g. https://admin.example.com. Unset = the
# same origin as the site. Lowercased, no trailing slash, so the admin JS can
# compare it to location.origin as is. Mirrored by decap_config_hook.rb.
admin_origin = cms['admin_origin'].to_s.strip.sub(%r{/+\z}, '').downcase

tokens = {
  'CMS_REPO' => repo, 'CMS_OAUTH_BASE_URL' => oauth, 'CMS_SITE_URL' => url,
  'CMS_DISPLAY_URL' => url, 'CMS_LOGO_URL' => logo,
}

# Inputs come from the gem when it's loaded (the canonical source); fall back
# to a vendored <site_root>/admin during migration / when run without the gem.
gem_admin =
  if Gem.loaded_specs.key?('cms-platform-theme')
    File.join(Gem.loaded_specs['cms-platform-theme'].full_gem_path, 'admin')
  end
site_admin = File.join(site_root, 'admin')
from_gem   = gem_admin && Dir.exist?(gem_admin) && File.exist?(File.join(gem_admin, 'config.base.yml'))
admin_src  = from_gem ? gem_admin : site_admin
admin_out  = File.join(build, 'admin')
FileUtils.mkdir_p(admin_out)

# When the machinery comes from the gem, the site tree didn't supply it — copy
# it into <build>/admin (skip base templates, the site-owned seam, and docs).
# NB: copies depth-1 files + the reviews/, analytics/ and vendor/ subdirs only. If you add another
# subdirectory under theme/admin, extend this copy AND its parity sibling
# theme/lib/cms-platform-theme/decap_config_hook.rb (locked by decap-config-render-parity.test.js).
if from_gem
  skip = ['collections.site.yml', 'collections.site.yml.example', 'field_library.yml', 'README.md']
  Dir.glob(File.join(admin_src, '*')).each do |f|
    next if File.directory?(f)
    bn = File.basename(f)
    next if bn.end_with?('.base.yml') || skip.include?(bn)
    # Atomic copy (parity with decap_config_hook.rb): temp + rename so a reader
    # never sees a partial admin asset during an in-test rebuild (#1815-flake).
    dst = File.join(admin_out, bn)
    tmp = "#{dst}.tmp.#{Process.pid}"
    FileUtils.cp(f, tmp)
    File.rename(tmp, dst)
  end
  # vendor/: the Decap bundle, served from the admin origin so the admin
  # Content-Security-Policy names no CDN (#1197). Copied whole.
  vendor = File.join(admin_src, 'vendor')
  FileUtils.cp_r(File.join(vendor, '.'), File.join(admin_out, 'vendor')) if Dir.exist?(vendor)
  # reviews/ and analytics/ (the dashboards): depth-1 files each.
  %w[reviews analytics].each do |sub|
    dir = File.join(admin_src, sub)
    next unless Dir.exist?(dir)
    FileUtils.mkdir_p(File.join(admin_out, sub))
    Dir.glob(File.join(dir, '*')).each do |f|
      FileUtils.cp(f, File.join(admin_out, sub, File.basename(f))) unless File.directory?(f)
    end
  end
end

CmsPlatformTheme::AdminTouchIcon.remove_unless_shipped(admin_out)

# 1. base config(s) -> live config(s); text gsub preserves the rich comments.
#    The collections seam is ALWAYS site-owned — read it from <site_root>/admin,
#    never the gem.
# Optional base-collection opt-out (mirrors decap_config_hook.rb). `cms.base_collections`
# is a KEEP-LIST of the platform's built-in collection names; UNSET keeps all
# (default). [] hides them all so /admin shows ONLY the site's own collections.
base_names = %w[posts tags projects pages e2e]
base_keep  = cms['base_collections']

# The platform field_library (reusable field/widget defs the seam may $ref) is
# PLATFORM-owned — it ships with the base machinery, so resolve it next to
# config.base.yml (admin_src), never the site source.
field_library_path = File.join(admin_src, 'field_library.yml')

render = lambda do |base, out|
  txt = File.read(base)
  tokens.each { |k, v| txt = txt.gsub("{{#{k}}}", v) }
  site_cols = File.join(site_admin, 'collections.site.yml')
  raw = File.exist?(site_cols) ? File.read(site_cols) : ''
  # Expand any `$ref: "#/field_library/<name>"` in the seam BEFORE splicing.
  # No-op (byte-identical to the legacy splice) when the seam has no $ref.
  inject = CmsPlatformTheme::FieldLibrary.expand_seam_text(raw, field_library_path)
  txt = txt.sub(/^  # __SITE_COLLECTIONS__.*$/, inject)
  unless base_keep.nil?
    keepset = Array(base_keep).map(&:to_s)
    (base_names - keepset).each do |n|
      txt = txt.sub(/^  - name: #{Regexp.escape(n)}\n.*?(?=^  - name: |\z)/m, '')
    end
  end
  File.write(out, txt)
end
render.call(File.join(admin_src, 'config.base.yml'), File.join(admin_out, 'config.yml'))
lb = File.join(admin_src, 'config-local.base.yml')
render.call(lb, File.join(admin_out, 'config-local.yml')) if File.exist?(lb)

# `cms.site_gate` (OPTIONAL) — see decap_config_hook.rb's matching block: the
# site-level coming-soon mode a site may declare, read by admin/site-gate-banner.js.
# JSON (ScriptSafe), NOT inspect — Hash#inspect is not valid JavaScript.
gate = cms['site_gate']
gate_js = CmsPlatformTheme::ScriptSafe.js(gate)

# `cross_post.profiles` (OPTIONAL, top level) — see decap_config_hook.rb's
# matching block: the networks a site cross-posts to, named by
# admin/branch-binding-banner.js. Keys only; [] when unset.
cross_post = cfg['cross_post']
profiles = cross_post.is_a?(Hash) ? cross_post['profiles'] : nil
cross_post_js = CmsPlatformTheme::ScriptSafe.js(profiles.is_a?(Hash) ? profiles.keys.map(&:to_s) : [])

# Whether the site uses the weekly search for new mentions (it has
# `.github/media-discovery.yml`) — see decap_config_hook.rb's matching block.
media_search = File.exist?(File.join(site_root, '.github', 'media-discovery.yml'))

# The key the site orders media by instead of a weight — see
# decap_config_hook.rb's matching block. "" when unset.
media_order_by = CmsPlatformTheme::MediaOrder.order_by(site_root)

# Whether the site saves private PDF copies automatically (`cms.pdf_archive`)
# — see decap_config_hook.rb's matching block.
pdf_archive = cms['pdf_archive'].is_a?(Hash)

# The analytics API's origin (`cms.analytics.api_url`) — see
# decap_config_hook.rb's matching block. "" when unset or not a bare https origin.
analytics_api = CmsPlatformTheme::AnalyticsApi.url(cms)

# The branch the config was RENDERED with (`backend.branch` of the config.yml
# written above, read back with a real YAML parse) — see decap_config_hook.rb's
# matching block. deploy-preview.yml patches the SERVED copy to the PR branch;
# admin/branch-binding-banner.js (#412) compares the two. "" when unreadable,
# which leaves the banner inert rather than failing the render.
def production_branch(config_path)
  doc = YAML.safe_load(
    File.read(config_path, encoding: 'utf-8'),
    aliases: true, permitted_classes: [Date, Time, Symbol],
  )
  branch = doc.is_a?(Hash) ? doc.dig('backend', 'branch') : nil
  branch.is_a?(String) ? branch : ''
rescue StandardError
  ''
end
prod_branch = production_branch(File.join(admin_out, 'config.yml'))

# 2. inject window.CMS_* into the built admin HTML shells (read by admin/*.js
#    and admin/reviews/*.html; media-search.html reads CMS_REPO too). Both the Decap shells (index*.html) and the
#    visual-regression review dashboards (reviews/index.html, reviews/health.html)
#    derive their site identity from these globals — REPO_OWNER/REPO_NAME from
#    CMS_REPO, APEX_DOMAIN from CMS_APEX, OAUTH_URL from CMS_OAUTH_BASE_URL,
#    document.title from CMS_SITE_TITLE (the site's _config.yml `title`) —
#    instead of hardcoding it, so the platform stays site-agnostic.
#    CMS_ADMIN_ORIGIN tells admin/site-hostname.js when this tab is the
#    separate admin origin, so public-site URLs come from CMS_SITE_ORIGIN.
js = %{window.CMS_REPO=#{CmsPlatformTheme::ScriptSafe.js(repo)};window.CMS_SITE_ORIGIN=#{CmsPlatformTheme::ScriptSafe.js(url)};window.CMS_ADMIN_ORIGIN=#{CmsPlatformTheme::ScriptSafe.js(admin_origin)};window.CMS_APEX=#{CmsPlatformTheme::ScriptSafe.js(apex)};window.CMS_OAUTH_BASE_URL=#{CmsPlatformTheme::ScriptSafe.js(oauth)};window.CMS_SITE_TITLE=#{CmsPlatformTheme::ScriptSafe.js(title)};window.CMS_SITE_GATE=#{gate_js};window.CMS_PRODUCTION_BRANCH=#{CmsPlatformTheme::ScriptSafe.js(prod_branch)};window.CMS_CROSS_POST=#{cross_post_js};window.CMS_MEDIA_SEARCH=#{CmsPlatformTheme::ScriptSafe.js(media_search)};window.CMS_MEDIA_ORDER_BY=#{CmsPlatformTheme::ScriptSafe.js(media_order_by)};window.CMS_PDF_ARCHIVE=#{CmsPlatformTheme::ScriptSafe.js(pdf_archive)};window.CMS_ANALYTICS_API_URL=#{CmsPlatformTheme::ScriptSafe.js(analytics_api)};}
# Written to admin/cms-globals.js, which every shell (index*.html,
# reviews/*.html, media-search.html) loads with a <script src> as its first
# script, so the admin Content-Security-Policy needs no 'unsafe-inline'
# (#1197). Overwritten on every render, so a rerun is idempotent.
File.write(File.join(admin_out, 'cms-globals.js'), "#{js}\n")

# 3. don't publish the templates themselves.
Dir.glob(File.join(admin_out, '*.base.yml')).each { |f| File.delete(f) }

puts "render-decap-config: wrote config.yml + injected CMS_* globals into #{admin_out}"

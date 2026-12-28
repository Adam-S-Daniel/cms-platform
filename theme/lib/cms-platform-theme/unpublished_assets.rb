# frozen_string_literal: true

# Keep files nothing serves out of the published site.
#
# Jekyll copies every file under a theme's assets/ into every site, and a
# site's `exclude:` cannot stop it (ThemeAssetsReader applies no filter). So
# each site published the CloudWatch RUM client, about 800 KB, whether or not
# it uses RUM, and its provenance.json, which only this repository's own tests
# read. Likewise admin/collections.site.yml and a vendored
# admin/field_library.yml: the build reads both from the source tree and
# writes the result into admin/config.yml, and no page or script asks for the
# originals.
#
# The RUM client's LICENSE, NOTICE and LICENSE-THIRD-PARTY stay beside it
# wherever it is published: its license asks for that.
#
# Tests: spec/unpublished_assets_test.rb

module Jekyll
  module UnpublishedAssets
    RUM_DIR = '/assets/js/aws-rum-web/'
    NEVER = ["#{RUM_DIR}provenance.json", '/admin/collections.site.yml', '/admin/field_library.yml'].freeze

    # The same condition as _includes/analytics/cloudwatch-rum.html, minus the
    # environment: a development build of a RUM site keeps the client.
    def self.rum?(config)
      id = config.dig('analytics', 'cloudwatch_rum', 'app_monitor_id')
      !id.to_s.strip.empty?
    rescue TypeError
      # `analytics:` is not a mapping, so nothing is configured.
      false
    end

    def self.unpublished?(relative_path, config)
      NEVER.include?(relative_path) || (relative_path.start_with?(RUM_DIR) && !rum?(config))
    end
  end

  Jekyll::Hooks.register :site, :post_read do |site|
    site.static_files.reject! { |file| UnpublishedAssets.unpublished?(file.relative_path, site.config) }
  end
end

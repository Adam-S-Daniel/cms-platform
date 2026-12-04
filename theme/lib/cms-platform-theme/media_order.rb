# frozen_string_literal: true

require "yaml"

module CmsPlatformTheme
  # The front matter key a site orders its media collection by (newest
  # first) instead of a hand-typed `weight`: `collections.media.order_by` in
  # the site's `.github/media-discovery.yml` (docs/MEDIA-DISCOVERY.md). The
  # admin build injects it as window.CMS_MEDIA_ORDER_BY so the New mentions
  # page (admin/media-search.js) writes a find the way the weekly search does.
  #
  # Shared by both render paths (decap_config_hook.rb and
  # scripts/render-decap-config.rb). "" when the file is missing, unreadable
  # or the value is not a plain key (the same pattern as config.py's
  # ORDER_BY_KEY): the page then keeps the weight behavior, and the weekly
  # search, which rejects such a value outright, says why.
  module MediaOrder
    KEY = /\A[a-z][a-z0-9_]{0,39}\z/

    def self.order_by(site_root)
      path = File.join(site_root, ".github", "media-discovery.yml")
      return "" unless File.file?(path)

      doc = YAML.safe_load(File.read(path, encoding: "utf-8"))
      value = doc.is_a?(Hash) ? doc.dig("collections", "media") : nil
      value = value.is_a?(Hash) ? value["order_by"] : nil
      value.is_a?(String) && KEY.match?(value) ? value : ""
    rescue StandardError
      ""
    end
  end
end

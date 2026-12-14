# frozen_string_literal: true

require "uri"

module CmsPlatformTheme
  # The site analytics API's base URL (`cms.analytics.api_url` in
  # _config.yml, docs/SITE-ANALYTICS.md). The admin build injects it as
  # window.CMS_ANALYTICS_API_URL: admin/analytics-nav-link.js shows the
  # "Analytics" link only when it is set, and admin/analytics/analytics.js
  # calls it with the editor's GitHub token.
  #
  # Shared by both render paths (decap_config_hook.rb and
  # scripts/render-decap-config.rb). Only a bare https origin is accepted
  # (lowercased, no path, query, credentials or port): the page sends a GitHub
  # token there, so anything else is "" and the page stays off.
  module AnalyticsApi
    HOST = /\A[a-z0-9-]+(\.[a-z0-9-]+)+\z/

    def self.url(cms)
      analytics = cms.is_a?(Hash) ? cms["analytics"] : nil
      raw = analytics.is_a?(Hash) ? analytics["api_url"] : nil
      return "" unless raw.is_a?(String)

      # Trailing slashes are trimmed without a regex: /+\z backtracks
      # polynomially on a long run of "/" (CodeQL rb/polynomial-redos).
      trimmed = raw.strip
      trimmed = trimmed.delete_suffix("/") while trimmed.end_with?("/")
      uri = URI.parse(trimmed)
      return "" unless uri.is_a?(URI::HTTPS) && uri.userinfo.nil? && uri.query.nil? && uri.fragment.nil?
      return "" unless uri.path.to_s.empty? && uri.port == 443 && !raw.include?(":443")

      host = uri.host.to_s.downcase
      HOST.match?(host) ? "https://#{host}" : ""
    rescue URI::Error
      ""
    end
  end
end

# frozen_string_literal: true
# Plain-ruby unit test for CmsPlatformTheme::AnalyticsApi.url, which turns
# cms.analytics.api_url into window.CMS_ANALYTICS_API_URL in both render paths
# (docs/SITE-ANALYTICS.md). The admin page sends a GitHub token to that origin,
# so only a bare https origin may pass. Run: ruby theme/spec/analytics_api_test.rb

require_relative "../lib/cms-platform-theme/analytics_api"

FAILURES = []
def check(desc)
  ok = begin
    yield
  rescue StandardError => e
    puts "     raised #{e.class}: #{e.message}"
    false
  end
  puts((ok ? "ok   " : "FAIL ") + desc)
  FAILURES << desc unless ok
end

def url_for(value)
  CmsPlatformTheme::AnalyticsApi.url({ "analytics" => { "api_url" => value } })
end

check("a bare https origin passes, lowercased") do
  url_for("https://Analytics-API.example.com") == "https://analytics-api.example.com"
end
check("trailing slashes and whitespace are trimmed") do
  url_for("  https://analytics-api.example.com/// \n") == "https://analytics-api.example.com"
end
check("http, a path, a query, a fragment, credentials or a port turn it off") do
  ["http://analytics-api.example.com", "https://analytics-api.example.com/v1",
   "https://analytics-api.example.com?x=1", "https://analytics-api.example.com#x",
   "https://user@analytics-api.example.com", "https://analytics-api.example.com:8443",
   "https://analytics-api.example.com:443", "https://localhost", "javascript:alert(1)"]
    .all? { |u| url_for(u) == "" }
end
check("no setting, a non-hash setting or a non-string value is off") do
  m = CmsPlatformTheme::AnalyticsApi
  m.url(nil) == "" && m.url({}) == "" && m.url({ "analytics" => true }) == "" && url_for(42) == ""
end
# The trim used to be a /+\z regex, which CodeQL flags as polynomial on a long
# run of "/" that does not end the string. Both shapes must still resolve.
check("a long run of slashes, inside or at the end, resolves") do
  url_for("https://#{"/" * 100_000}x") == "" &&
    url_for("https://a.example.com#{"/" * 100_000}") == "https://a.example.com"
end

abort("\n#{FAILURES.size} failure(s)") unless FAILURES.empty?
puts "\nall passed"

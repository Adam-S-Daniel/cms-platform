# frozen_string_literal: true
# Plain-ruby unit test for the safe_link_url Liquid filter (#1197).
# Run: ruby theme/spec/safe_link_url_test.rb

module Liquid
  module Template
    def self.register_filter(*); end
  end
end

require_relative "../lib/cms-platform-theme/safe_link_url"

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

F = Object.new.extend(Jekyll::SafeLinkUrlFilter)

check("site paths, fragments and scheme-less URLs pass unchanged") do
  ["/about/", "#top", "//example.com/x", "about/", "/a:b/"].all? { |u| F.safe_link_url(u) == u }
end
check("http, https and mailto pass, any case") do
  ["https://example.com/", "http://example.com", "HTTPS://example.com", "mailto:someone@example.com"]
    .all? { |u| F.safe_link_url(u) == u }
end
check("surrounding whitespace is stripped") { F.safe_link_url("  /about/ \n") == "/about/" }
check("script-capable schemes are dropped") do
  ["javascript:alert(1)", "JavaScript:alert(1)", "data:text/html,<b>x</b>", "vbscript:x", "file:///etc/passwd"]
    .all? { |u| F.safe_link_url(u) == "" }
end
check("a scheme hidden with controls, tabs or newlines is still read") do
  ["\u0001javascript:alert(1)", "java\tscript:alert(1)", "java\nscript:alert(1)", "jav\rascript:x"]
    .all? { |u| F.safe_link_url(u) == "" }
end
check("nil and blank render nothing") { F.safe_link_url(nil) == "" && F.safe_link_url("   ") == "" }
check("non-strings are read as text") { F.safe_link_url(42) == "42" }

abort("\n#{FAILURES.size} failure(s)") unless FAILURES.empty?
puts "\nall passed"

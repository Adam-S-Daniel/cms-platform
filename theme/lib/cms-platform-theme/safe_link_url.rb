# frozen_string_literal: true

#
# Liquid filter `safe_link_url` — a link target an editor or committer typed,
# or "" when its scheme could run script (#1197).
#
# `escape` makes a value safe inside an HTML attribute, but not as a URL:
# `javascript:alert(1)` escapes to itself and runs on click. So a link whose
# target comes from site data (`cms.nav_links`, a media item's `article_url`)
# goes through this filter first and is dropped when it fails.
#
# Allowed: a value with no scheme (a site path such as `/about/`, `#top`,
# `//host/path`), and the schemes http, https and mailto. Anything else
# (javascript:, data:, vbscript:, file:, …) returns "". The scheme is read the
# way a browser reads it: leading C0 controls and spaces are stripped and tabs
# and newlines removed anywhere, so `java\tscript:` is still javascript:.
#
# Returns the stripped value unchanged when it passes, so the caller escapes it
# as before.

module Jekyll
  module SafeLinkUrlFilter
    SAFE_LINK_SCHEMES = %w[http https mailto].freeze

    def safe_link_url(input)
      return "" if input.nil?

      value = input.to_s.strip
      return "" if value.empty?

      parsed = value.sub(/\A[\u0000- ]+/, "").delete("\t\n\r")
      scheme = parsed[/\A([A-Za-z][A-Za-z0-9+.\-]*):/, 1]
      return value if scheme.nil?

      SAFE_LINK_SCHEMES.include?(scheme.downcase) ? value : ""
    end
  end
end

Liquid::Template.register_filter(Jekyll::SafeLinkUrlFilter)

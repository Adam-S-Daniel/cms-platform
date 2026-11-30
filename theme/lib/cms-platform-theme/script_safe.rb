# frozen_string_literal: true

require "json"

module CmsPlatformTheme
  # Writes a value as a JavaScript literal that is safe inside an inline
  # <script> block. JSON alone is not: "</script>" inside a string still ends
  # the block, "<!--" opens an HTML comment state, and U+2028/U+2029 end a
  # line in older JavaScript engines. String#inspect has the same gaps and is
  # not JavaScript either ("\e", "\u{1F600}").
  #
  # Shared by the two render paths that inject window.CMS_* into the admin
  # shells (decap_config_hook.rb and scripts/render-decap-config.rb), where a
  # value such as the site title can come from a field an editor types into.
  module ScriptSafe
    ESCAPES = {
      "<" => "\\u003c", ">" => "\\u003e", "&" => "\\u0026",
      " " => "\\u2028", " " => "\\u2029",
    }.freeze

    def self.js(value)
      JSON.generate(value).gsub(/[<>&  ]/, ESCAPES)
    end
  end
end

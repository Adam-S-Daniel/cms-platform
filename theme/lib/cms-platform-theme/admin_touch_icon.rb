# frozen_string_literal: true

module CmsPlatformTheme
  # The admin pages link the site's own /apple-touch-icon.png, the icon iOS
  # uses for a page saved to the Home Screen. The gem ships no such file, so
  # when the built site has none this removes the link from the built pages
  # rather than leave it broken (the admin counterpart of the static_files
  # check in _includes/favicon.html).
  #
  # Shared by both render paths (decap_config_hook.rb and
  # scripts/render-decap-config.rb). `admin_out` is the built admin/ directory.
  module AdminTouchIcon
    PAGES = ["*.html", "reviews/*.html", "analytics/*.html"].freeze
    # The one line each page carries, matched whole.
    LINK = %r{^[ \t]*<link rel="apple-touch-icon" href="(?:\.\./)+apple-touch-icon\.png" />\r?\n}

    def self.remove_unless_shipped(admin_out)
      return if File.file?(File.join(File.dirname(admin_out), "apple-touch-icon.png"))

      PAGES.flat_map { |glob| Dir.glob(File.join(admin_out, glob)) }.each do |page|
        html = File.binread(page)
        stripped = html.sub(LINK, "")
        next if stripped == html

        # Temp + rename, as for the copy: a reader never sees a partial page.
        tmp = "#{page}.tmp.#{Process.pid}"
        File.binwrite(tmp, stripped)
        File.rename(tmp, page)
      end
    end
  end
end

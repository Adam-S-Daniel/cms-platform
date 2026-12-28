# frozen_string_literal: true
# Entry point loaded when the gem is in the site's :jekyll_plugins group.
# Registers the platform's Jekyll plugins + the Decap config render hook.
require_relative "cms-platform-theme/auto_tag_pages"
require_relative "cms-platform-theme/cachebust_filter"
require_relative "cms-platform-theme/exclude_e2e_posts"
require_relative "cms-platform-theme/featured_image_dimensions"
require_relative "cms-platform-theme/feed_stylesheet"
require_relative "cms-platform-theme/listing_excerpt"
require_relative "cms-platform-theme/normalize_empty_slug"
require_relative "cms-platform-theme/rel_me_filter"
require_relative "cms-platform-theme/safe_link_url"
require_relative "cms-platform-theme/security_txt"
require_relative "cms-platform-theme/seo_image"
require_relative "cms-platform-theme/tag_feeds"
require_relative "cms-platform-theme/unpublished_assets"
require_relative "cms-platform-theme/decap_config_hook"

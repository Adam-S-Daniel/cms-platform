# frozen_string_literal: true

# Publish /.well-known/security.txt (RFC 9116) for every platform site.
#
# The file tells someone who finds a hole where to report it. The contact is
# the site repository's GitHub private vulnerability reporting form, never an
# email address: a published address draws automated "beg bounty" mail, and
# the form needs a GitHub account, which filters most of it. The repository
# must have private vulnerability reporting switched on, or the link shows
# GitHub's "not enabled" page.
#
# Everything comes from config the site already has:
#   Contact    https://github.com/<cms.repository>/security/advisories/new
#   Canonical  <url>/.well-known/security.txt
#   Expires    the build's UTC date plus EXPIRES_DAYS
#
# Expires is derived, not typed, so no one has to remember to renew it: every
# production deploy publishes a fresh date. RFC 9116 asks for less than a year;
# 180 days leaves room. The risk is a site that stops deploying, which the daily
# canary-prod probe catches: scripts/check-security-txt.js fails it once fewer
# than WARN_DAYS remain, months before the file goes stale.
#
# Opt out with `cms.security_txt: false`. A site that ships its own
# .well-known/security.txt keeps it; this generator then adds nothing.
#
# The file must be served as `text/plain; charset=utf-8` (RFC 9116 §3).
# deploy-production.yml re-uploads it with that type after the sync.
#
# Tests: spec/security_txt_test.rb

require 'date'

module Jekyll
  module SecurityTxt
    PATH = '/.well-known/security.txt'
    EXPIRES_DAYS = 180
    REPOSITORY = %r{\A[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})/[A-Za-z0-9._-]{1,100}\z}

    # Returns the file body, or nil when the site has nothing valid to publish.
    def self.body(site_url:, repository:, time:)
      url = site_url.to_s.chomp('/')
      return nil unless url.match?(%r{\Ahttps://[a-z0-9.-]+(?::[0-9]+)?\z}i)

      repo = repository.to_s
      return nil unless repo.match?(REPOSITORY) && !repo.split('/').last.match?(/\A\.+\z/)

      expires = (time.getutc.to_date + EXPIRES_DAYS).strftime('%Y-%m-%dT00:00:00Z')
      <<~TXT
        # Report a security problem with #{url} privately through GitHub.
        # Please do not open a public issue.
        Contact: https://github.com/#{repo}/security/advisories/new
        Expires: #{expires}
        Preferred-Languages: en
        Canonical: #{url}#{PATH}
      TXT
    end

    class Page < Jekyll::PageWithoutAFile
      def initialize(site, content)
        super(site, site.source, '.well-known', 'security.txt')
        self.content = content
        data['layout'] = nil
        data['sitemap'] = false
      end
    end

    class Generator < Jekyll::Generator
      safe true
      priority :lowest

      def generate(site)
        cms = site.config['cms']
        return unless cms.is_a?(Hash)
        return if cms['security_txt'] == false

        taken = (site.pages + site.static_files).any? { |item| item.url == PATH }
        return if taken

        content = SecurityTxt.body(
          site_url: site.config['url'], repository: cms['repository'], time: site.time,
        )
        if content.nil?
          Jekyll.logger.warn 'security.txt:',
                             'skipped: needs an https `url` and `cms.repository` as owner/name'
          return
        end
        site.pages << Page.new(site, content)
      end
    end
  end
end

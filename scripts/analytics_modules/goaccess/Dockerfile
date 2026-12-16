# The GoAccess image that report_goaccess runs. Nothing builds this file: the
# analytics-rollup workflow pulls the image on the FROM line and runs it in a
# sandbox (report_goaccess.SANDBOX_FLAGS). It is a Dockerfile so that
# Dependabot's docker ecosystem keeps the tag and digest current, after the
# 7-day cooldown in .github/dependabot.yml. Keep exactly one FROM line, with
# its digest: report_goaccess refuses anything else.
FROM docker.io/allinurl/goaccess:1.13.1@sha256:b0f7250bfbee86f96a11d16902b4d59c6e5ac5e84f34ac548c8bf5aa6159dfdb

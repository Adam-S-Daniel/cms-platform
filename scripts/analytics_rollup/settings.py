"""Read a site's analytics settings from its _config.yml.

    PYTHONPATH=.cms-platform/scripts python3 -m analytics_rollup.settings _config.yml

Prints three lines for the rollup workflow: `true` or `false` (is the site
opted in: `cms.analytics` is a mapping and `url` names a usable host), the
site host (from `url`, without `www.`), and the admin host (from
`cms.admin_origin`). A host that is not a plain DNS name prints as an empty
line, so nothing else from the file reaches the job.
"""

from __future__ import annotations

import re
import sys
import urllib.parse

import yaml

_HOST_RE = re.compile(r"^[a-z0-9-]+(\.[a-z0-9-]+)+$")


def _host(url: object) -> str:
    try:
        host = (urllib.parse.urlsplit(str(url or "")).hostname or "").lower()
    except ValueError:
        return ""
    return host if _HOST_RE.match(host) else ""


def read(text: str) -> tuple[bool, str, str]:
    cfg = yaml.safe_load(text) or {}
    if not isinstance(cfg, dict):
        cfg = {}
    cms = cfg.get("cms") if isinstance(cfg.get("cms"), dict) else {}
    site = _host(cfg.get("url"))
    if site.startswith("www."):
        site = site[4:]
    return isinstance(cms.get("analytics"), dict) and bool(site), site, _host(cms.get("admin_origin"))


def main(argv: list[str]) -> int:
    if len(argv) != 1:
        print("usage: python3 -m analytics_rollup.settings <_config.yml>", file=sys.stderr)
        return 2
    try:
        with open(argv[0], encoding="utf-8") as fh:
            enabled, site, admin = read(fh.read())
    except (OSError, yaml.YAMLError) as err:
        print(f"analytics-rollup: cannot read the site config ({type(err).__name__})", file=sys.stderr)
        return 1
    print("true" if enabled else "false")
    print(site)
    print(admin)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

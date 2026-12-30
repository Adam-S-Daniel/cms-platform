"""Sort a day's log records into who sent them, so reports can show each apart.

The first look at the logs (December 2026) found most requests were neither
people nor ordinary crawlers: the platform's own end-to-end test runs hit
production, and one scanner sent hundreds of requests for `.env` and `.aws`
files in a day. Counted together they hide what people did.

Segments, decided per client per UTC day (a client is one c-ip), first match
wins:

  tests     A client that sent any request from a test browser
            (Playwright, Puppeteer, ...), with a referrer on a local
            development host, or for an e2e canary page or a page a test
            run names after itself (`/blog/e2e-scheduled-publish-<run>/`:
            a slug that starts `e2e-` and ends in a run number of 10 or more
            digits; the runs poll these with Node's fetch, whose user agent
            is plain `node`). Its other requests
            that day count here too: a test run's WebKit and Firefox
            browsers send ordinary user agents.
  scanners  A client that asked for a probe path (`/.env`, `/.git/`,
            `wp-login.php`, ...) or got SCANNER_404S or more 404s that day (the rule
            the rollup uses to keep scanners out of its broken-links list).
  crawlers  A request whose user agent the rollup already counts as a bot
            (analytics_rollup.rollup.is_bot), one by one, not per client.
  people    Everything else.

`all` is the four together.
"""

from __future__ import annotations

import re
import urllib.parse
from collections import Counter
from collections.abc import Iterable

from analytics_rollup.rollup import SCANNER_404S, is_bot, is_probe_path

SEGMENTS = ("people", "crawlers", "tests", "scanners")
ALL = "all"

# Not plain "HeadlessChrome": scrapers send it too, and is_bot counts them
# as crawlers. The platform's own runs are also caught by the canary path.
_TEST_UA_RE = re.compile(r"Playwright|Puppeteer|Cypress|Selenium|WebDriver", re.IGNORECASE)
_TEST_REFERRER_HOSTS = frozenset({"localhost", "127.0.0.1", "0.0.0.0", "::1"})
_TEST_PATH_RE = re.compile(r"/e2e-[^/]*canary|/e2e-[a-z0-9-]*-\d{10,}(?:[/.]|$)", re.IGNORECASE)


def _value(record: dict, field: str) -> str:
    v = record.get(field)
    return v if isinstance(v, str) and v != "-" else ""


def _decode(v: str) -> str:
    return urllib.parse.unquote(v)


def is_test_request(record: dict) -> bool:
    if _TEST_UA_RE.search(_decode(_value(record, "cs(User-Agent)"))):
        return True
    if _TEST_PATH_RE.search(_decode(_value(record, "cs-uri-stem"))):
        return True
    referrer = _value(record, "cs(Referer)")
    if referrer:
        try:
            host = (urllib.parse.urlsplit(_decode(referrer)).hostname or "").lower()
        except ValueError:
            host = ""
        if host in _TEST_REFERRER_HOSTS:
            return True
    return False


def classify(records: Iterable[dict], counts: Iterable[int] | None = None) -> list[tuple[str, dict]]:
    """[(segment, record)] for one UTC day's records, in their order.

    `counts` (one per record) says how many identical requests each record
    stands for, for records a query already grouped (trends_athena.py); the
    answer is the same as classifying the requests one by one.
    """
    records = list(records)
    weights = [1] * len(records) if counts is None else list(counts)
    # A record with no address is its own client, so one bad line cannot
    # pull every other address-less line into its segment.
    clients = [_value(r, "c-ip") or f"\0{i}" for i, r in enumerate(records)]
    tests: set[str] = set()
    scanners: set[str] = set()
    not_found: Counter = Counter()
    for client, r, weight in zip(clients, records, weights, strict=True):
        if is_test_request(r):
            tests.add(client)
        if is_probe_path(_value(r, "cs-uri-stem")):
            scanners.add(client)
        if _value(r, "sc-status") == "404":
            # Requests with no address are each their own client, grouped or not.
            not_found[client] += 1 if client.startswith("\0") else weight
    scanners |= {c for c, n in not_found.items() if n >= SCANNER_404S}

    out = []
    for client, r in zip(clients, records):
        if client in tests:
            segment = "tests"
        elif client in scanners:
            segment = "scanners"
        elif is_bot(_decode(_value(r, "cs(User-Agent)"))):
            segment = "crawlers"
        else:
            segment = "people"
        out.append((segment, r))
    return out

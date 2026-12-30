import ipaddress

import pytest
from analytics_modules.scramble import FIELDS, pseudonym, scrub, scrub_referrer
from analytics_modules.segments import SCANNER_404S, classify, is_test_request

SALT = b"s" * 32
OTHER_SALT = b"t" * 32
CHROME = "Mozilla/5.0%20(Windows%20NT%2010.0;%20Win64;%20x64)%20AppleWebKit/537.36%20(KHTML,%20like%20Gecko)%20Chrome/131.0%20Safari/537.36"
SAFARI = "Mozilla/5.0%20(Macintosh;%20Intel%20Mac%20OS%20X%2010_15_7)%20AppleWebKit/605.1.15%20(KHTML,%20like%20Gecko)%20Version/18.1%20Safari/605.1.15"


def rec(ip="192.0.2.1", path="/", status="200", ua=CHROME, ref="-"):
    return {"date": "2026-12-13", "time": "10:00:00", "c-ip": ip, "cs-method": "GET", "cs-uri-stem": path,
            "sc-status": status, "cs(Referer)": ref, "cs(User-Agent)": ua, "x-host-header": "example.com",
            "sc-content-type": "text/html", "c-country": "US"}


def test_pseudonym_is_a_private_ipv6_address_stable_under_one_salt():
    a = pseudonym(SALT, "192.0.2.1")
    assert ipaddress.IPv6Address(a) in ipaddress.IPv6Network("fd00::/8")
    assert pseudonym(SALT, "192.0.2.1") == a
    assert pseudonym(SALT, "192.0.2.2") != a
    assert pseudonym(OTHER_SALT, "192.0.2.1") != a
    assert pseudonym(SALT, "2001:db8::1") != pseudonym(SALT, "2001:db8::2")
    assert pseudonym(SALT, "-") == "-" and pseudonym(SALT, "") == "-"


@pytest.mark.parametrize(
    "ref, expected",
    [
        ("https://search.example.net/q?text=me%40example.com#top", "https://search.example.net/q"),
        ("https://user:pw@example.net:8443/a/b?x=1", "https://example.net:8443/a/b"),
        ("http://localhost:4000/", "http://localhost:4000/"),
        ("-", "-"),
        ("", "-"),
        ("not a url", "-"),
        ("https://[bad/", "-"),
    ],
)
def test_scrub_referrer(ref, expected):
    assert scrub_referrer(ref) == expected


def test_scrub_keeps_known_fields_only_and_scrambles_the_address():
    raw = {**rec(ref="https://news.example.org/x?id=7"), "cs-cookie": "session=abc", "c-port": "5555"}
    out = scrub(raw, SALT)
    assert tuple(out) == FIELDS
    assert out["c-ip"] == pseudonym(SALT, "192.0.2.1")
    assert out["cs(Referer)"] == "https://news.example.org/x"
    assert "192.0.2.1" not in repr(out) and "session" not in repr(out)
    assert out["cs(User-Agent)"] == CHROME and out["c-country"] == "US"


def test_scrub_fills_missing_or_odd_values():
    out = scrub({"date": "2026-12-13", "sc-status": 200}, SALT)
    assert out["sc-status"] == "-" and out["c-ip"] == "-" and out["cs(Referer)"] == "-"


@pytest.mark.parametrize(
    "record, test",
    [
        (rec(ua="Mozilla/5.0%20HeadlessChrome/131.0%20Playwright/1.49"), True),
        # Plain HeadlessChrome is a crawler (is_bot), not one of our runs.
        (rec(ua="Mozilla/5.0%20HeadlessChrome/131.0"), False),
        (rec(ua=SAFARI, ref="http://localhost:4000/"), True),
        (rec(ua=SAFARI, ref="http://127.0.0.1:4000/blog/"), True),
        (rec(path="/blog/e2e-unpublish-canary/"), True),
        (rec(path="/tags/e2e-tags-canary/"), True),
        (rec(ua="node", path="/blog/e2e-scheduled-publish-1797743012533/", status="404"), True),
        (rec(path="/blog/e2e-publish-loop-1790000000001/"), True),
        (rec(path="/blog/e2e-media-roundtrip-12345678901.html"), True),
        (rec(path="/blog/e2e-notes-2026/"), False),
        (rec(path="/blog/e2e-run-123456789/"), False),
        (rec(ua=SAFARI, ref="https://www.example.net/"), False),
        (rec(path="/blog/e2e-testing-notes/"), False),
    ],
)
def test_is_test_request(record, test):
    assert is_test_request(record) is test


def test_classify_by_client_and_day():
    records = [
        rec(ip="198.51.100.1", ua="Mozilla/5.0%20HeadlessChrome/131.0%20Playwright/1.49"),
        rec(ip="198.51.100.1", ua=SAFARI, path="/blog/"),  # same test runner, ordinary agent
        rec(ip="203.0.113.9", path="/.env", status="404"),
        rec(ip="203.0.113.9", path="/"),  # the scanner's other requests count with it
        rec(ip="192.0.2.50", ua="Googlebot/2.1"),
        rec(ip="192.0.2.1"),
        rec(ip="-", ua="Mozilla/5.0%20HeadlessChrome/131.0%20Playwright/1.49"),
        rec(ip="-"),  # no address: not pulled in by the line above
        rec(ip="192.0.2.60", ua="Mozilla/5.0%20HeadlessChrome/131.0"),
    ]
    assert [s for s, _ in classify(records)] == [
        "tests", "tests", "scanners", "scanners", "crawlers", "people", "tests", "people", "crawlers",
    ]


def test_many_404s_make_a_scanner():
    misses = [rec(ip="203.0.113.9", path=f"/guess-{i}/", status="404") for i in range(SCANNER_404S)]
    assert {s for s, _ in classify(misses)} == {"scanners"}
    assert {s for s, _ in classify(misses[:-1])} == {"people"}

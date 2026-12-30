"""Tests for scripts/analytics_rollup on fixture logs (example.com hosts and
documentation IP ranges only). Run: python3 -m pytest scripts/analytics_rollup -q"""

import gzip
import json
import shutil
from pathlib import Path

import pytest
from analytics_rollup import __main__ as cli
from analytics_rollup.rollup import (
    browser_family,
    device_class,
    grouped,
    is_bot,
    is_probe_path,
    iter_records,
    referrer_domain,
    rollup_day,
    scanner_clients,
    update_index,
)

FIXTURES = Path(__file__).parent / "fixtures" / "logs"
DAY = "2026-12-13"
CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"
IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1"
IPS = ("192.0.2.10", "198.51.100.7", "203.0.113.5", "192.0.2.200")


def fixture_records():
    return [r for f in sorted(FIXTURES.rglob("*.json")) for r in iter_records(f)]


def fixture_rollup():
    return rollup_day(fixture_records(), DAY, "example.com", ["admin.example.com"])


def test_fixture_day_aggregates():
    rollup, read = fixture_rollup()
    assert read == 19  # the next day's record and the bad line are not this day's
    assert rollup == {
        "version": 1,
        "date": DAY,
        "page_views": 7,
        "uniques": 3,
        "bot_page_views": 2,
        "pages": [["/", 3], ["/blog/", 3], ["other", 1]],
        "referrers": [["search.example.net", 3], ["other", 2]],
        "countries": [["GB", 3], ["US", 3], ["other", 1]],
        "devices": [["desktop", 4], ["mobile", 3]],
        "browsers": [["Chrome", 3], ["Safari", 3], ["other", 1]],
        "not_found": [["/old-link/", 3], ["other", 1]],
    }


def test_rollup_holds_no_ip_user_agent_or_referrer_url():
    rollup, _ = fixture_rollup()
    text = json.dumps(rollup)
    for ip in IPS:
        assert ip not in text
    for needle in ("Mozilla", "Googlebot", "https://", "/q", "rare.example.com", "news.example.org"):
        assert needle not in text


def test_excluded_traffic():
    rollup, _ = fixture_rollup()
    pages = dict(rollup["pages"])
    assert not any(p.startswith("/admin") for p in pages)
    assert not any(p.startswith("/assets") for p in pages)
    assert "/wp-login.php" not in dict(rollup["not_found"])  # a bot's 404
    assert "example.com" not in dict(rollup["referrers"])  # self-referral


def _miss(path, ip, ua=CHROME):
    return {"date": DAY, "cs-method": "GET", "cs-uri-stem": path, "sc-status": "404", "cs(User-Agent)": ua,
            "x-host-header": "example.com", "sc-content-type": "text/html", "c-ip": ip}


def test_a_scanners_404s_are_not_broken_links():
    # Regression (2026-12): one client with an ordinary browser user agent
    # asked for hundreds of `.env` and `.aws` files a day, and the admin
    # page's "Pages not found" list showed them as broken links.
    scanner = [_miss(p, "203.0.113.9") for p in ("/.env", "/.aws/credentials", "/.env.production", "/old-link/")]
    people = [_miss("/old-link/", ip) for ip in ("192.0.2.1", "192.0.2.2", "192.0.2.3")]
    rollup, _ = rollup_day(scanner + people, DAY, "example.com")
    assert rollup["not_found"] == [["/old-link/", 3]]


def test_many_404s_in_a_day_make_a_scanner():
    guesses = [_miss(f"/guess-{i}/", "203.0.113.9") for i in range(20)]
    real = [_miss("/old-link/", ip) for ip in ("192.0.2.1", "192.0.2.2", "192.0.2.3")]
    assert scanner_clients(guesses + real) == {"203.0.113.9"}
    assert scanner_clients(guesses[:19] + real) == set()
    rollup, _ = rollup_day(guesses + real, DAY, "example.com")
    assert rollup["not_found"] == [["/old-link/", 3]]


def test_old_platform_links_stay_listed():
    # Review finding (2026-12): a wider rule hid real broken links left
    # over from a WordPress site, such as /wp-content/ images and .php pages.
    people = [_miss(p, f"192.0.2.{i}") for i in range(1, 6) for p in ("/wp-content/uploads/a.jpg", "/about.php")]
    rollup, _ = rollup_day(people, DAY, "example.com")
    assert dict(rollup["not_found"]) == {"/wp-content/uploads/a.jpg": 5, "/about.php": 5}


def test_probe_404s_without_a_client_address_are_not_listed():
    real = [_miss("/old-link/", ip) for ip in ("192.0.2.1", "192.0.2.2", "192.0.2.3")]
    rollup, _ = rollup_day([_miss("/.env", ""), _miss("/.env", "-"), *real], DAY, "example.com")
    assert rollup["not_found"] == [["/old-link/", 3]]


@pytest.mark.parametrize(
    "path, probe",
    [
        ("/.env", True), ("/.env.local", True), ("/.aws/credentials", True), ("/.git/config", True),
        ("/wp-login.php", True), ("/wp-admin/", True), ("/%2Eenv", True), ("/phpmyadmin/", True),
        ("/xmlrpc.php", True), ("/cgi-bin/luci", True), ("/vendor/phpunit/x", True), ("/actuator/health", True),
        ("/wp-content/plugins/my-calendar/readme.txt", True), ("/wp-content/themes/twenty/readme.txt", True),
        # A site moved from WordPress or another platform keeps old links
        # like these, and they are the broken links the list is for.
        ("/blog/x.php", False), ("/backup.sql", False), ("/wp-content/uploads/2019/a.jpg", False),
        ("/wp-content/plugins/gallery/photo.jpg", False), ("/wp-content/uploads/readme.txt", False),
        ("/index.php?p=12", False), ("/old/page.asp", False),
        ("/", False), ("/blog/", False), ("/blog/environment-notes/", False), ("/about/", False),
        ("/.well-known/security.txt", False), ("/assets/app.js", False), ("/blog/github-actions/", False),
    ],
)
def test_is_probe_path(path, probe):
    assert is_probe_path(path) is probe


def test_other_hosts_are_ignored():
    rec = {"date": DAY, "cs-method": "GET", "cs-uri-stem": "/", "sc-status": "200", "cs(User-Agent)": CHROME,
           "x-host-header": "preview-pr12.example.com", "sc-content-type": "text/html", "c-ip": "192.0.2.1"}
    rollup, read = rollup_day([rec], DAY, "example.com")
    assert read == 1 and rollup["page_views"] == 0


def test_gzip_and_array_files(tmp_path):
    lines = (FIXTURES / "2026" / "12" / "13").glob("*.json")
    src = next(lines).read_bytes()
    (tmp_path / "a.json.gz").write_bytes(gzip.compress(src))
    records = [json.loads(ln) for ln in src.decode().splitlines() if ln.startswith("{")]
    (tmp_path / "b.json").write_text(json.dumps(records))
    assert list(iter_records(tmp_path / "a.json.gz")) == records
    assert list(iter_records(tmp_path / "b.json")) == records


def test_grouped_folds_rare_and_overflow_into_other():
    from collections import Counter

    c = Counter({"a": 5, "b": 3, "c": 2, "d": 1, "other": 4})
    assert grouped(c) == [["a", 5], ["b", 3], ["other", 7]]
    assert grouped(Counter({"a": 9, "b": 8, "c": 7}), top_n=2) == [["a", 9], ["b", 8], ["other", 7]]
    assert grouped(Counter()) == []


@pytest.mark.parametrize(
    "ua,bot",
    [(CHROME, False), (IPHONE, False), ("", True), ("curl/8.5.0", True), ("python-requests/2.32", True),
     ("Mozilla/5.0 (compatible; bingbot/2.0)", True), ("facebookexternalhit/1.1", True)],
)
def test_is_bot(ua, bot):
    assert is_bot(ua) is bot


def test_device_and_browser():
    assert device_class(CHROME) == "desktop"
    assert device_class(IPHONE) == "mobile"
    assert device_class("Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)") == "tablet"
    assert device_class("Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile Safari/537.36") == "mobile"
    assert browser_family(CHROME) == "Chrome"
    assert browser_family(IPHONE) == "Safari"
    assert browser_family(CHROME + " Edg/131.0") == "Edge"
    assert browser_family("Mozilla/5.0 (X11; rv:133.0) Gecko/20100101 Firefox/133.0") == "Firefox"
    assert browser_family("SomethingElse/1.0") == "other"


@pytest.mark.parametrize(
    "ref,domain",
    [("https://www.example.org/a?b", "example.org"), ("https%3A//news.example.net/x", "news.example.net"),
     ("-", ""), ("", ""), ("not a url", ""), ("https://[bad", "")],
)
def test_referrer_domain(ref, domain):
    assert referrer_domain("" if ref == "-" else ref) == domain


def test_update_index_upserts_sorts_and_caps():
    idx = update_index(None, {"date": "2026-12-13", "page_views": 7, "uniques": 3, "bot_page_views": 2})
    idx = update_index(idx, {"date": "2026-12-12", "page_views": 1, "uniques": 1, "bot_page_views": 0})
    idx = update_index(idx, {"date": "2026-12-13", "page_views": 8, "uniques": 4, "bot_page_views": 2})
    assert idx == {
        "version": 1,
        "days": [
            {"date": "2026-12-12", "page_views": 1, "uniques": 1, "bot_page_views": 0},
            {"date": "2026-12-13", "page_views": 8, "uniques": 4, "bot_page_views": 2},
        ],
    }
    big = {"days": [{"date": f"{y}-{m:02d}-{d:02d}"} for y in (2024, 2025) for m in range(1, 13) for d in range(1, 29)]}
    assert len(update_index(big, {"date": "2026-01-01", "page_views": 0, "uniques": 0, "bot_page_views": 0})["days"]) == 400


def test_cli_writes_day_files_and_index_and_logs_counts_only(tmp_path, capsys):
    logs = tmp_path / "logs"
    shutil.copytree(FIXTURES, logs)
    index_in = tmp_path / "index.json"
    index_in.write_text(json.dumps({"version": 1, "days": [{"date": "2026-12-01", "page_views": 2, "uniques": 1, "bot_page_views": 0}]}))
    out = tmp_path / "out"
    assert cli.main(["--logs-dir", str(logs), "--out-dir", str(out), "--site-host", "example.com",
                     "--self-domain", "admin.example.com", "--index-in", str(index_in),
                     "--date", DAY, "--date", "2026-12-12"]) == 0
    assert sorted(p.name for p in out.iterdir()) == ["2026-12-12.json", "2026-12-13.json", "index.json"]
    day = json.loads((out / "2026-12-13.json").read_text())
    assert day["page_views"] == 7
    assert json.loads((out / "2026-12-12.json").read_text())["page_views"] == 0
    index = json.loads((out / "index.json").read_text())
    assert [d["date"] for d in index["days"]] == ["2026-12-01", "2026-12-12", "2026-12-13"]
    printed = capsys.readouterr().out
    assert "19 records read" in printed
    for leak in ("/blog", "example", "192.0.2", "Mozilla", str(tmp_path)):
        assert leak not in printed


def test_cli_rebuilds_a_corrupt_index(tmp_path):
    bad = tmp_path / "index.json"
    bad.write_text("{nope")
    out = tmp_path / "out"
    assert cli.main(["--logs-dir", str(tmp_path / "none"), "--out-dir", str(out), "--site-host", "example.com",
                     "--index-in", str(bad), "--date", DAY]) == 0
    assert json.loads((out / "index.json").read_text())["days"][0]["date"] == DAY


def test_cli_refuses_a_bad_date(tmp_path):
    with pytest.raises(SystemExit):
        cli.main(["--logs-dir", str(tmp_path), "--out-dir", str(tmp_path), "--site-host", "example.com",
                  "--date", "2026-13-01"])


# ── settings.py ────────────────────────────────────────────────────────────

from analytics_rollup import settings


@pytest.mark.parametrize(
    "text,expected",
    [
        ("url: https://www.example.com\ncms:\n  admin_origin: https://admin.example.com\n  analytics:\n    api_url: https://analytics-api.example.com\n",
         (True, "example.com", "admin.example.com")),
        ("url: https://example.com\ncms:\n  analytics: {}\n", (True, "example.com", "")),
        ("url: https://example.com\ncms:\n  repository: o/r\n", (False, "example.com", "")),
        ("url: https://example.com\ncms:\n  analytics: true\n", (False, "example.com", "")),
        ("cms:\n  analytics: {}\n", (False, "", "")),
        ("url: 'https://exa mple.com'\ncms:\n  analytics: {}\n", (False, "", "")),
        ("url: https://example.com\ncms:\n  admin_origin: 'javascript:alert(1)'\n  analytics: {}\n", (True, "example.com", "")),
        ("", (False, "", "")),
        ("- a list\n", (False, "", "")),
    ],
)
def test_settings_read(text, expected):
    assert settings.read(text) == expected


def test_settings_main(tmp_path, capsys):
    cfg = tmp_path / "_config.yml"
    cfg.write_text("url: https://example.com\ncms:\n  analytics: {}\n")
    assert settings.main([str(cfg)]) == 0
    assert capsys.readouterr().out.splitlines() == ["true", "example.com", ""]
    assert settings.main([str(tmp_path / "missing.yml")]) == 1
    cfg.write_text("url: [unclosed\n")
    assert settings.main([str(cfg)]) == 1

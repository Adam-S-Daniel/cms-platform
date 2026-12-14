"""Aggregate one day of CloudFront standard logs (v2, JSON) into a rollup.

Input: the log files the delivery wrote (gzip or plain; one JSON object per
line, or a JSON array), every value a string, field names as CloudFront names
them (infrastructure/analytics/template.yaml lists the RecordFields).

Output: counts only. Visitor IPs and user agents are read here and never
leave this process: the unique-visitor estimate counts distinct
(IP, user agent) pairs through a digest salted with a random value made for
this run alone, and only the count is written. Every grouped value seen fewer
than MIN_COUNT times is folded into "other", so a rare referrer or page cannot
single anyone out (docs/SITE-ANALYTICS.md, Privacy).
"""

from __future__ import annotations

import gzip
import hashlib
import json
import os
import re
import secrets
import urllib.parse
from collections import Counter
from pathlib import Path
from typing import Iterable, Iterator

VERSION = 1
MIN_COUNT = 3
TOP_N = 100
INDEX_MAX_DAYS = 400
OTHER = "other"

# Known crawlers, link-preview fetchers, monitors and scripted clients. Kept
# broad on purpose: a person's browser never sends these words.
_BOT_RE = re.compile(
    r"bot|crawl|spider|slurp|archiver|facebookexternalhit|embedly|preview|"
    r"monitor|uptime|pingdom|lighthouse|headless|phantomjs|curl/|wget/|"
    r"python-|aiohttp|httpx|go-http-client|java/|okhttp|libwww|node-fetch|"
    r"axios|scrapy|feedfetcher|feedly|rss|validator|checker|scanner",
    re.IGNORECASE,
)
_ASSET_EXT_RE = re.compile(r"\.[A-Za-z0-9]{1,8}$")


def is_bot(user_agent: str) -> bool:
    return not user_agent or bool(_BOT_RE.search(user_agent))


def device_class(user_agent: str) -> str:
    if re.search(r"iPad|Tablet|Android(?!.*Mobile)", user_agent):
        return "tablet"
    if re.search(r"Mobi|iPhone|iPod|Android", user_agent):
        return "mobile"
    return "desktop"


def browser_family(user_agent: str) -> str:
    # Order matters: Edge and Opera also say Chrome, and Chrome says Safari.
    for family, pattern in (
        ("Edge", r"Edg(e|A|iOS)?/"),
        ("Opera", r"OPR/|Opera"),
        ("Samsung Internet", r"SamsungBrowser/"),
        ("Firefox", r"Firefox/|FxiOS/"),
        ("Chrome", r"Chrome/|CriOS/|Chromium/"),
        ("Safari", r"Version/[\d.]+.*Safari/"),
    ):
        if re.search(pattern, user_agent):
            return family
    return OTHER


def _value(record: dict, field: str) -> str:
    v = record.get(field)
    if not isinstance(v, str) or v == "-":
        return ""
    return v


def _decode(v: str) -> str:
    # CloudFront URL-encodes spaces and other bytes in these fields.
    return urllib.parse.unquote(v)


def normalize_path(path: str) -> str:
    path = _decode(path) or "/"
    if path.endswith("/index.html"):
        path = path[: -len("index.html")]
    return path


def is_html_request(path: str, content_type: str) -> bool:
    if content_type:
        return content_type.split(";")[0].strip().lower() == "text/html"
    # No content type (e.g. a 304): judge by the path.
    return path.endswith("/") or path.endswith(".html") or not _ASSET_EXT_RE.search(path)


def is_admin_path(path: str) -> bool:
    return path == "/admin" or path.startswith("/admin/")


def referrer_domain(referrer: str) -> str:
    if not referrer:
        return ""
    try:
        host = urllib.parse.urlsplit(_decode(referrer)).hostname or ""
    except ValueError:
        return ""
    host = host.lower().rstrip(".")
    return host[4:] if host.startswith("www.") else host


def iter_records(path: Path) -> Iterator[dict]:
    """Records from one delivered file; a line that is not a JSON object is skipped."""
    raw = path.read_bytes()
    if raw[:2] == b"\x1f\x8b":
        raw = gzip.decompress(raw)
    text = raw.decode("utf-8", errors="replace").strip()
    if not text:
        return
    if text.startswith("["):
        try:
            items = json.loads(text)
        except ValueError:
            return
        for item in items if isinstance(items, list) else []:
            if isinstance(item, dict):
                yield item
        return
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            item = json.loads(line)
        except ValueError:
            continue
        if isinstance(item, dict):
            yield item


def iter_log_files(logs_dir: Path) -> Iterator[Path]:
    for root, _dirs, files in os.walk(logs_dir):
        for name in sorted(files):
            yield Path(root) / name


def grouped(counter: Counter, min_count: int = MIN_COUNT, top_n: int = TOP_N) -> list[list]:
    """[[value, count], ...] most first; rare and overflow values become "other"."""
    kept, other = [], 0
    for value, count in sorted(counter.items(), key=lambda kv: (-kv[1], kv[0])):
        if value == OTHER or count < min_count or len(kept) >= top_n:
            other += count
        else:
            kept.append([value, count])
    if other:
        kept.append([OTHER, other])
    return kept


def site_hosts(site_host: str) -> set[str]:
    host = site_host.strip().lower()
    if not host:
        return set()
    bare = host[4:] if host.startswith("www.") else host
    return {bare, "www." + bare}


def rollup_day(records: Iterable[dict], day: str, site_host: str, self_domains: Iterable[str] = ()) -> tuple[dict, int]:
    """(rollup, records read for this day). Records of other days are ignored."""
    hosts = site_hosts(site_host)
    own = {d.lower()[4:] if d.lower().startswith("www.") else d.lower() for d in self_domains if d}
    own |= {h[4:] if h.startswith("www.") else h for h in hosts}
    salt = secrets.token_bytes(16)

    requests = page_views = bot_page_views = 0
    visitors: set[bytes] = set()
    pages, referrers, countries, devices, browsers, not_found = (Counter() for _ in range(6))

    for r in records:
        if _value(r, "date") != day:
            continue
        requests += 1
        host = _value(r, "x-host-header").lower()
        if hosts and host not in hosts:
            continue  # a cloudfront.net host or anything that is not the site
        method = _value(r, "cs-method") or "GET"
        if method not in ("GET", "HEAD"):
            continue
        path = normalize_path(_value(r, "cs-uri-stem"))
        if is_admin_path(path):
            continue
        status = _value(r, "sc-status")
        ua = _decode(_value(r, "cs(User-Agent)"))
        bot = is_bot(ua)

        if status == "404":
            if not bot:
                not_found[path] += 1
            continue
        if not (status.startswith("2") or status == "304") or method != "GET":
            continue
        if not is_html_request(path, _value(r, "sc-content-type")):
            continue

        if bot:
            bot_page_views += 1
            continue
        page_views += 1
        pages[path] += 1
        visitors.add(hashlib.sha256(salt + _value(r, "c-ip").encode() + b"\n" + ua.encode()).digest())
        ref = referrer_domain(_value(r, "cs(Referer)"))
        if ref and ref not in own:
            referrers[ref] += 1
        countries[_value(r, "c-country").upper() or "unknown"] += 1
        devices[device_class(ua)] += 1
        browsers[browser_family(ua)] += 1

    unique_count = len(visitors)
    visitors.clear()
    return (
        {
            "version": VERSION,
            "date": day,
            "page_views": page_views,
            "uniques": unique_count,
            "bot_page_views": bot_page_views,
            "pages": grouped(pages),
            "referrers": grouped(referrers),
            "countries": grouped(countries),
            "devices": grouped(devices, min_count=1),
            "browsers": grouped(browsers),
            "not_found": grouped(not_found),
        },
        requests,
    )


def update_index(index: dict | None, rollup: dict) -> dict:
    """The index with this day's headline counts added or replaced."""
    days = {}
    if isinstance(index, dict) and isinstance(index.get("days"), list):
        for d in index["days"]:
            if isinstance(d, dict) and isinstance(d.get("date"), str):
                days[d["date"]] = d
    days[rollup["date"]] = {
        "date": rollup["date"],
        "page_views": rollup["page_views"],
        "uniques": rollup["uniques"],
        "bot_page_views": rollup["bot_page_views"],
    }
    kept = sorted(days.values(), key=lambda d: d["date"])[-INDEX_MAX_DAYS:]
    return {"version": VERSION, "days": kept}

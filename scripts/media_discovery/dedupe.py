"""Skip candidates the site already has, or that an earlier discovery PR already proposed.

The match rule (`match`) decides whether a new find is the SAME mention as an
item the site or the results file already has, or POSSIBLY the same.
theme/admin/media-search.js ports it as `MediaSearch.matchItems`, and both
test suites pin it to the same cases (test_md_dedupe.py, media-search.test.js).

Each side is an `Item`: its normalized URLs, its primary URL (None for a site
item, which has only one URL), title, date (YYYY-MM-DD, or "" when unknown or
only a month) and outlet.

"same" when any of:
  - the candidate's primary URL is one of the other item's URLs;
  - they share a URL and have the same date;
  - their title keys (casefolded letters and digits) are equal and the dates
    are equal or missing on either side.
"possible" when not "same" and any of:
  - they share a URL (the dates differ or one is missing);
  - they have the same date and the same outlet key, or similar titles
    (at least two shared words, and shared words are at least 60% of the
    shorter title's words; a few small words do not count).
None otherwise.
"""

import re
from dataclasses import dataclass
from datetime import date as _date
from pathlib import Path

import yaml

from .candidate import Candidate
from .config import Config
from .domains import normalize_url

PR_MARKER_RE = re.compile(r"<!-- media-discovery:v1 url=(\S+) -->")
_DAY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_WORD_RE = re.compile(r"[^\W_]+")
SMALL_WORDS = frozenset({"a", "an", "and", "at", "for", "in", "of", "on", "the", "to", "with"})
SAME, POSSIBLE = "same", "possible"
POSSIBLE_MAX = 3


@dataclass(frozen=True)
class ExistingItem:
    """One item the site has, published or hidden (`published: false`)."""
    url: str | None
    title: str
    date: str = ""
    outlet: str = ""
    path: str = ""
    collection: str = ""


@dataclass(frozen=True)
class Item:
    urls: frozenset
    primary: str | None
    title: str
    date: str
    outlet: str


def pr_marker(url: str) -> str:
    return f"<!-- media-discovery:v1 url={normalize_url(url)} -->"


def urls_from_pr_bodies(bodies) -> set[str]:
    found: set[str] = set()
    for body in bodies:
        for raw in PR_MARKER_RE.findall(body or ""):
            try:
                found.add(normalize_url(raw))
            except ValueError:
                pass
    return found


def _title_key(title: str) -> str:
    return "".join(ch for ch in str(title or "").casefold() if ch.isalnum())


def _words(title: str) -> set[str]:
    return set(_WORD_RE.findall(str(title or "").casefold())) - SMALL_WORDS


def similar_titles(a: str, b: str) -> bool:
    wa, wb = _words(a), _words(b)
    shared = len(wa & wb)
    return shared >= 2 and 5 * shared >= 3 * min(len(wa), len(wb))


def _norm_or_none(url) -> str | None:
    try:
        return normalize_url(url)
    except (ValueError, AttributeError, TypeError):
        return None


def day(value) -> str:
    """YYYY-MM-DD from a string or a YAML date, else "" (a month alone is no day)."""
    if isinstance(value, _date):
        return value.isoformat()[:10]
    text = value.strip() if isinstance(value, str) else ""
    return text if _DAY_RE.match(text) else ""


def make_item(primary, others, title, date, outlet) -> Item:
    p = _norm_or_none(primary) if primary else None
    urls = {u for u in map(_norm_or_none, [primary, *(others or [])]) if u}
    return Item(frozenset(urls), p, str(title or ""), day(date), str(outlet or ""))


def candidate_item(c: Candidate) -> Item:
    return make_item(c.primary_url, c.supporting_urls, c.title, c.date, c.outlet)


def finding_item(f: dict) -> Item:
    others = f.get("other_urls") if isinstance(f.get("other_urls"), list) else []
    return make_item(f.get("primary_url"), others, f.get("title"), f.get("date"), f.get("outlet"))


def site_item(i: ExistingItem) -> Item:
    return make_item(None, [i.url] if i.url else [], i.title, i.date, i.outlet)


def match(cand: Item, other: Item) -> str | None:
    """SAME, POSSIBLE or None for `cand` (a new find) against `other`."""
    dates_agree = not cand.date or not other.date or cand.date == other.date
    same_day = bool(cand.date) and cand.date == other.date
    shared = cand.urls & other.urls
    if cand.primary and cand.primary in other.urls:
        return SAME
    if shared and same_day:
        return SAME
    key = _title_key(cand.title)
    if key and key == _title_key(other.title) and dates_agree:
        return SAME
    if shared:
        return POSSIBLE
    outlet = _title_key(cand.outlet)
    if same_day and ((outlet and outlet == _title_key(other.outlet))
                     or similar_titles(cand.title, other.title)):
        return POSSIBLE
    return None


def describe_site(i: ExistingItem) -> dict:
    """A site item as possible_duplicates / duplicate_of carry it."""
    return {"where": "site", "title": i.title, "date": i.date, "outlet": i.outlet,
            "url": i.url or "", "path": i.path, "collection": i.collection,
            "slug": Path(i.path).stem if i.path else ""}


def describe_finding(f: dict, decision: str | None) -> dict:
    """A results-file finding as possible_duplicates / duplicate_of carry it."""
    return {"where": "finding", "title": str(f.get("title") or ""),
            "date": day(f.get("date")), "outlet": str(f.get("outlet") or ""),
            "url": str(f.get("primary_url") or ""), "id": str(f.get("id") or ""),
            "decision": decision}


def is_duplicate(candidate: Candidate, existing: list[ExistingItem],
                 prior_pr_urls: set[str]) -> str | None:
    """Why the candidate is already proposed or already on the site, else None."""
    cand = candidate_item(candidate)
    if cand.urls & prior_pr_urls:
        return "an earlier discovery PR already proposed this URL"
    if any(match(cand, site_item(i)) == SAME for i in existing):
        return "the site already has this item"
    return None


def _front_matter(path: Path) -> dict:
    text = path.read_text(encoding="utf-8")
    if not text.startswith("---"):
        return {}
    end = text.find("\n---", 3)
    if end == -1:
        return {}
    try:
        data = yaml.safe_load(text[3:end])
    except yaml.YAMLError:
        return {}
    return data if isinstance(data, dict) else {}


def _str(value) -> str:
    return value if isinstance(value, str) else ""


def load_existing(repo_root: Path, cfg: Config) -> list[ExistingItem]:
    """Every item in the media and events folders, hidden ones too. Media: the
    date is the site's `collections.media.order_by` key (none when it orders
    by weight), the outlet `source`; events: `start_date` and `org`."""
    media_date = cfg.collections.media.order_by
    items: list[ExistingItem] = []
    for folder, collection, url_key, date_key, outlet_key in (
            (cfg.collections.media.folder, "media", "article_url", media_date, "source"),
            (cfg.collections.events.folder, "events", "event_url", "start_date", "org")):
        for path in sorted((Path(repo_root) / folder).glob("*.md")):
            data = _front_matter(path)
            url = _str(data.get(url_key))
            items.append(ExistingItem(
                url or None, _str(data.get("title")),
                day(data.get(date_key)) if date_key else "", _str(data.get(outlet_key)),
                f"{folder}/{path.name}", collection))
    return items

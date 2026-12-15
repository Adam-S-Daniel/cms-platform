"""Decide whether a candidate is real: two independent pages must back it up,
or one page on a site the config names as the person's own publisher
(`sources.authoritative_domains`), or one page on a group blog whose byline
names the person (`sources.byline_domains`)."""

import re
from dataclasses import dataclass, field
from datetime import date

from .candidate import TALK_KINDS, Candidate, parse_date
from .config import Config
from .domains import is_blocked, on_site, registrable_domain
from .identity import IdentityResult, check_identity, names_person
from .text import normalize

SHINGLE_WORDS = 8
SAME_CLUSTER_JACCARD = 0.6


@dataclass
class FetchedPage:
    url: str
    final_url: str
    status: int
    text: str
    unreadable_type: bool = False  # fetched, but not a page type the checks can read
    title: str = ""  # the page's own title (HTML <title> or PDF metadata), "" when unknown
    author: str = ""  # the page's listed author(s) (byline meta, JSON-LD or PDF metadata)


@dataclass
class SourceResult:
    url: str
    domain: str
    identity: IdentityResult | None
    supports_claim: bool
    blocked: bool
    cluster: int  # -1 when the page was not fetched


@dataclass(frozen=True)
class Problem:
    """One reason a candidate was not confirmed, as a code the digest words for
    a reader. `url` is the source it concerns ("" for the candidate as a whole);
    `detail` is the HTTP status or identity reason where one applies."""
    code: str
    url: str = ""
    detail: str = ""


@dataclass(frozen=True)
class SourceNote:
    """What the digest and the New mentions page show under one source URL:
    the page's listed author, and the passage around the person's name. The
    passage comes only from a name the identity check tied to the person (a
    marker nearby, no exclusion), so a page about someone else with the same
    name is never quoted. Both are untrusted web text, escaped at each output."""
    author: str = ""
    excerpt: str = ""


@dataclass
class Verdict:
    confirmed: bool
    reasons: list[str] = field(default_factory=list)
    sources: list[SourceResult] = field(default_factory=list)
    problems: list[Problem] = field(default_factory=list)


def classify_timing(candidate: Candidate, today: date) -> str:
    """'upcoming' when the end (or only) date, a bare month counting as its last day,
    is today or later; otherwise 'past'."""
    if candidate.end_date:
        end = parse_date(candidate.end_date)
    else:
        end = parse_date(candidate.date, end_of_month=True)
    return "upcoming" if end >= today else "past"


def effective_kind(candidate: Candidate, today: date) -> str:
    """The model's upcoming/past label is not trusted; talks are labeled by date."""
    if candidate.kind not in TALK_KINDS:
        return candidate.kind
    return "upcoming_talk" if classify_timing(candidate, today) == "upcoming" else "past_talk"


def _shingles(norm_text: str) -> set[tuple[str, ...]]:
    words = norm_text.split()
    if len(words) < SHINGLE_WORDS:
        return {tuple(words)} if words else set()
    return {tuple(words[i:i + SHINGLE_WORDS]) for i in range(len(words) - SHINGLE_WORDS + 1)}


def _jaccard(a: set, b: set) -> float:
    return len(a & b) / len(a | b) if a and b else 0.0


# Words too common to tell one event or article from another.
_STOPWORDS = frozenset("""
a an and are as at be by for from in into is it of on or the this to with what why how
our your you we new about after over under vs via its their his her
""".split())
TITLE_WORDS_SHARE = 0.6
QUOTE_MIN_CHARS = 20


def _title_words(title: str) -> list[str]:
    """The distinctive words of a normalized title: no stopwords, no bare numbers."""
    words = re.findall(r"[^\W_]+", title)
    return list(dict.fromkeys(w for w in words if w not in _STOPWORDS and not w.isdigit()))


def _has_word(word: str, norm_text: str) -> bool:
    return re.search(rf"(?<![^\W_]){re.escape(word)}(?![^\W_])", norm_text) is not None


def _names_the_item(title: str, norm_text: str) -> bool:
    """The exact title, or most of its distinctive words: a page rarely repeats a
    title the model wrote ("2026 SAU at AUA") word for word."""
    if title and title in norm_text:
        return True
    words = _title_words(title)
    if not words:
        return False
    found = sum(_has_word(w, norm_text) for w in words)
    return found >= max(1, -(-len(words) * TITLE_WORDS_SHARE // 1))


def _quote_on_page(candidate: Candidate, url: str, norm_text: str) -> bool:
    """A verbatim quote the model cited from this very page is on it, and the page
    shares at least one distinctive word of the title or the outlet's name."""
    quotes = [normalize(e.get("quote", "")) for e in candidate.evidence if e.get("url") == url]
    if not any(len(q) >= QUOTE_MIN_CHARS and q in norm_text for q in quotes):
        return False
    words = _title_words(normalize(candidate.title)) + _title_words(normalize(candidate.outlet))
    return any(_has_word(w, norm_text) for w in words)


def _supports(candidate: Candidate, norm_text: str, *, need_title: bool, url: str = "") -> bool:
    outlet = normalize(candidate.outlet)
    has_title = _names_the_item(normalize(candidate.title), norm_text)
    has_outlet = (candidate.kind in TALK_KINDS and not need_title
                  and bool(outlet) and outlet in norm_text)
    has_quote = not need_title and _quote_on_page(candidate, url, norm_text)
    year = candidate.date[:4]
    return ((has_title or has_outlet or has_quote)
            and re.search(rf"(?<!\d){year}(?!\d)", norm_text) is not None)


def _domain(*urls: str) -> str:
    """Registrable domain of the first URL that has a host, else "" (never raises)."""
    for url in urls:
        try:
            return registrable_domain(url)
        except ValueError:
            continue
    return ""


def _blocked(url: str, blocked_domains) -> bool:
    try:
        return is_blocked(url, blocked_domains)
    except ValueError:
        return False  # a hostless address is unusable, not blocked


def _authoritative(url: str, final: str, cfg: Config) -> bool:
    """Both the cited URL and where it landed are on an authoritative domain, so
    a redirect off the site never inherits its trust."""
    hosts = cfg.sources.authoritative_domains
    try:
        return bool(hosts) and on_site(url, hosts) and on_site(final, hosts)
    except ValueError:
        return False


def _byline_names_person(url: str, final: str, author: str, cfg: Config) -> bool:
    """The page is on a byline site (cited URL and where it landed) and its
    listed author names the person in one of their name forms."""
    hosts = cfg.sources.byline_domains
    try:
        on = bool(hosts) and on_site(url, hosts) and on_site(final, hosts)
    except ValueError:
        return False
    return on and names_person(author, cfg.person)


def _identity_ok(identity: IdentityResult | None, authoritative: bool) -> bool:
    """An authoritative site publishes only this person, and a byline site's
    byline names them, so the name alone ties the page to them; an exclusion
    marker near the name still rules it out."""
    if identity is None:
        return False
    return identity.ok or (authoritative and identity.reason == "no-identity-marker")


def verify(candidate: Candidate, pages: dict[str, FetchedPage], cfg: Config) -> Verdict:
    urls = list(dict.fromkeys([candidate.primary_url, *candidate.supporting_urls]))
    reasons: list[str] = []
    problems: list[Problem] = []
    sources: list[SourceResult] = []
    qualified: list[bool] = []
    primary_authoritative = False
    clusters: list[tuple[str, set, int]] = []  # (domain, shingles, id) of each cluster seed

    def unchecked(url, domain, reason, code):
        sources.append(SourceResult(url, domain, None, False, False, -1))
        qualified.append(False)
        reasons.append(reason)
        problems.append(Problem(code, url))

    for url in urls:
        page = pages.get(url)
        is_primary = url == candidate.primary_url
        if page is None:
            unchecked(url, _domain(url), f"not fetched: {url}", "not-fetched")
            continue
        final = page.final_url or url
        domain = _domain(final, url)
        if not _domain(final) or not _domain(url):
            # Never echo a hostless address: name the candidate's own URL instead.
            unchecked(url, domain, f"{url}: unusable address", "unusable-address")
            continue
        blocked = (_blocked(url, cfg.sources.blocked_domains)
                   or _blocked(final, cfg.sources.blocked_domains))
        ok_status = 200 <= page.status < 300
        identity = check_identity(page.text, cfg.person) if ok_status else None
        norm = normalize(page.text)
        supports = ok_status and _supports(candidate, norm, need_title=is_primary, url=url)
        sh = _shingles(norm)
        cluster = next((cid for d, s, cid in clusters
                        if d == domain or _jaccard(sh, s) >= SAME_CLUSTER_JACCARD), None)
        if cluster is None:
            cluster = len(clusters)
            clusters.append((domain, sh, cluster))
        sources.append(SourceResult(url, domain, identity, supports, blocked, cluster))
        authoritative = (_authoritative(url, final, cfg)
                         or _byline_names_person(url, final, page.author, cfg))
        if is_primary:
            primary_authoritative = authoritative
        qualified.append(ok_status and not blocked and _identity_ok(identity, authoritative)
                         and supports)
        if not qualified[-1]:
            why = ("blocked domain" if blocked else
                   f"HTTP status {page.status}" if not ok_status else
                   f"identity check failed ({identity.reason})"
                   if not _identity_ok(identity, authoritative) else
                   "does not support the claim")
            reasons.append(f"{url}: {why}")
            problems.append(
                Problem("blocked", url) if blocked else
                Problem("unreadable-type", url) if page.unreadable_type else
                Problem("http-status", url, str(page.status)) if not ok_status else
                Problem("identity", url, identity.reason)
                if not _identity_ok(identity, authoritative) else
                Problem("no-match", url))

    confirmed = False
    if not qualified[0]:
        reasons.insert(0, "primary source does not check out")
    elif primary_authoritative:
        confirmed = True
    else:
        primary_cluster = sources[0].cluster
        confirmed = any(q and s.cluster != primary_cluster
                        for q, s in zip(qualified[1:], sources[1:]))
        if not confirmed:
            reasons.append("no independent second source")
            problems.append(Problem("no-second-source"))
    return Verdict(confirmed, reasons, sources, problems)


def source_notes(verdict: Verdict | None, pages: dict[str, FetchedPage]) -> dict[str, SourceNote]:
    """The SourceNote of each source URL that has an author or a passage. A
    blocked page or one that did not answer 2xx gets none."""
    out: dict[str, SourceNote] = {}
    for src in (verdict.sources if verdict else []):
        page = (pages or {}).get(src.url)
        if src.blocked or page is None or not 200 <= page.status < 300:
            continue
        excerpt = src.identity.snippet if src.identity and src.identity.ok else ""
        note = SourceNote(page.author or "", excerpt or "")
        if note.author or note.excerpt:
            out[src.url] = note
    return out

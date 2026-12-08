"""Accept only a real copy: the checks jodidaniel.com#686 used by hand.

A 200 is not a usable archive. A paywall or sign-in stub renders perfectly and
yields a few hundred characters of boilerplate, so a copy must have:

- at least MIN_BODY_CHARS characters of text outside the provenance block
  (so the block's own URL cannot pass the check);
- the person's name (one of the site's `.github/media-discovery.yml` name
  forms) or, where title words are allowed, at least TITLE_SHARE of the
  item's title words (an event page reused for next year's event keeps its
  title words but not the name, so a site can require the name for some
  categories: `cms.pdf_archive.name_required_categories`);
- no "not found", sign-in or bot-check text near the top;
- no paywall wording anywhere in a short page: a paywall stub (Law360 sends
  the headline and first paragraph) can pass the length check.

Each check that fails gives one fixed failure class, recorded in the status
file and shown to an editor in plain words.
"""

from __future__ import annotations

import re

from media_discovery.config import PersonConfig
from media_discovery.identity import check_identity

MIN_BODY_CHARS = 800
TITLE_SHARE = 0.6
TOP_CHARS = 600

# Phrases matched case-insensitively against the first TOP_CHARS characters.
CHALLENGE = ("just a moment", "verify you are human", "verifying you are human",
             "checking your browser", "attention required", "enable javascript and cookies",
             "are you a robot", "unusual traffic", "access denied",
             "request blocked", "has been blocked")
SIGN_IN = ("sign in to continue", "log in to continue", "subscribe to continue",
           "subscribe to read", "subscribers only", "to continue reading", "create a free account",
           "already a subscriber", "this content is for subscribers", "sign in to read",
           "log in to read", "register to continue")
# Matched anywhere in a page shorter than STUB_CHARS: a stub's offer to
# subscribe often sits below the first paragraph, past TOP_CHARS.
PAYWALL = SIGN_IN + ("to read the full article", "to read the full story", "view full article",
                     "read the full article", "start your free trial", "start a free trial",
                     "become a subscriber", "subscription required", "unlock this article",
                     "get full access", "purchase a subscription", "for subscribers only",
                     "this article is for subscribers")
STUB_CHARS = 3000
NOT_FOUND = ("page not found", "404 not found", "error 404", "404 error", "404 page",
             "page cannot be found", "page could not be found", "page you requested",
             "no longer available", "this page doesn't exist", "this page does not exist")

STOPWORDS = frozenset("""a an and are as at be by for from has have how in into is it its
of on or our than that the their this to was what when where which who why will with
you your""".split())

_BLOCKED_STATUS = frozenset({403, 429, 503, 999})
_SIGN_IN_STATUS = frozenset({401, 402, 407, 451})
_NOT_FOUND_STATUS = frozenset({404, 410})


def squash(text: str) -> str:
    return " ".join((text or "").split())


def words(text: str) -> list[str]:
    return re.findall(r"[a-z0-9]+", (text or "").lower())


def title_words(title: str) -> set[str]:
    return {w for w in words(title) if len(w) >= 3 and w not in STOPWORDS}


def title_share(title: str, text: str) -> float:
    wanted = title_words(title)
    if not wanted:
        return 0.0
    have = set(words(text))
    return len(wanted & have) / len(wanted)


def names_person(text: str, person: PersonConfig | None) -> bool:
    """The page names the person (any configured name form, not excluded)."""
    if person is None:
        return False
    result = check_identity(text, person)
    return bool(result.name_matches) and result.reason != "exclusion"


def status_failure(status: int) -> str | None:
    """The failure an HTTP status means on its own, or None when it is fine."""
    if 200 <= status < 300:
        return None
    if status in _NOT_FOUND_STATUS:
        return "not_found"
    if status in _SIGN_IN_STATUS:
        return "paywall_or_sign_in"
    if status in _BLOCKED_STATUS:
        return "blocked"
    return "error"


def _has(phrases, top: str) -> bool:
    return any(p in top for p in phrases)


def text_failure(body: str, title: str, person: PersonConfig | None,
                 title_ok: bool = True) -> str | None:
    """Why `body` (the copy's text outside the provenance block) is not a real
    copy of the item, or None when it is. With `title_ok` false only the
    person's name identifies the item."""
    text = squash(body)
    top = text[:TOP_CHARS].lower()
    if _has(CHALLENGE, top):
        return "blocked"
    if _has(SIGN_IN, top) or (len(text) < STUB_CHARS and _has(PAYWALL, text.lower())):
        return "paywall_or_sign_in"
    if _has(NOT_FOUND, top):
        return "not_found"
    if len(text) < MIN_BODY_CHARS:
        return "too_short"
    if not (names_person(text, person)
            or (title_ok and title_share(title, text) >= TITLE_SHARE)):
        return "name_not_found"
    return None

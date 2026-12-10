"""The capture status file: what was tried for each item, and when to try again.

It lives on the site repository's `persistent/media-archive` branch as
`capture-status.json`, which /admin reads to tell an editor what happened to an
item's copy. The repository is public, so a record holds only the item's slug
(its file name, already public), dates, a count and a fixed failure class:
never a title, a URL or page text.

    {"version": 1, "items": {"<slug>": {
        "state": "saved" | "retrying" | "stopped",
        "attempts": 2, "last_try": "2026-12-05",
        "next_try": "2026-12-12",          # retrying only
        "failure": "blocked",              # retrying and stopped
        "archive_deferrals": 1,            # retrying only; absent means 0
        "file": "<slug>.pdf",              # saved only
        "landed": true}}}                  # saved only: seen on the item

A failed item is tried again the next day, then a week after that, then never
again (state "stopped"), so an item that cannot be copied costs three tries.
A saved copy whose name has not reached the item yet (its pull request closed
or not merged) is reused instead of captured again. Once the name has been seen
on the item, a later edit that clears it is an editor's choice and is left
alone.

A try cut short because the Internet Archive was refusing requests is not
charged an attempt: it is a deferral. The record says "retrying" with the live
page's failure and tomorrow's date (a never-tried item gets such a record with
0 attempts, so /admin shows a truthful line), and `archive_deferrals` counts
deferrals in a row. The DEFERRAL_LIMIT-th in a row is charged as a failed try
instead, so an archive that refuses every run cannot keep an item from ever
stopping (jodidaniel.com run 48474188463 deferred all 25 due items). A charged
try or a saved copy writes a new record, which clears the count.
"""

from __future__ import annotations

from datetime import date, timedelta

STATUS_BRANCH = "persistent/media-archive"
STATUS_PATH = "capture-status.json"
VERSION = 1
# Days to wait after the first and the second failed try; the third failure stops.
RETRY_WAIT_DAYS = (1, 7)
MAX_ATTEMPTS = len(RETRY_WAIT_DAYS) + 1
# The deferral that would be this many in a row is charged as a failed try.
DEFERRAL_LIMIT = 3
FAILURES = ("blocked", "paywall_or_sign_in", "not_found", "too_short", "name_not_found", "error")


class StatusError(ValueError):
    pass


def empty() -> dict:
    return {"version": VERSION, "items": {}}


def validate(doc) -> dict:
    """The parsed file, checked enough to act on; StatusError otherwise."""
    if doc is None:
        return empty()
    if not isinstance(doc, dict) or doc.get("version") != VERSION or not isinstance(doc.get("items"), dict):
        raise StatusError("the capture status file is not in the expected form")
    return doc


def _day(text) -> date | None:
    try:
        return date.fromisoformat(str(text))
    except ValueError:
        return None


def record(doc: dict, slug: str) -> dict | None:
    rec = doc["items"].get(slug)
    return rec if isinstance(rec, dict) else None


def saved_file(doc: dict, slug: str) -> str | None:
    """The saved copy's name when it has not reached the item yet."""
    rec = record(doc, slug)
    if rec and rec.get("state") == "saved" and not rec.get("landed") and rec.get("file"):
        return str(rec["file"])
    return None


def may_try(doc: dict, slug: str, today: date) -> bool:
    """Whether a capture may be attempted today."""
    rec = record(doc, slug)
    if rec is None:
        return True
    state = rec.get("state")
    if state != "retrying":
        return False
    when = _day(rec.get("next_try"))
    return when is not None and today >= when


def note_landed(doc: dict, slug: str, file_name: str) -> bool:
    """Mark a saved copy as seen on its item. True when the record changed."""
    rec = record(doc, slug)
    if rec and rec.get("state") == "saved" and rec.get("file") == file_name and not rec.get("landed"):
        rec["landed"] = True
        return True
    return False


def _count(rec: dict, key: str) -> int:
    """A count in a record; a missing value, or a hand-edited one that is not
    a whole number, counts as 0 rather than stopping a run after its uploads."""
    value = rec.get(key)
    if isinstance(value, bool):
        return 0
    try:
        return max(0, int(value or 0))
    except (TypeError, ValueError):
        return 0


def _attempts(rec: dict) -> int:
    return _count(rec, "attempts")


def never_tried(doc: dict, slug: str) -> bool:
    """No record, or one holding only deferrals: no attempt has been charged."""
    rec = record(doc, slug)
    return rec is None or (rec.get("state") == "retrying" and _attempts(rec) == 0)


def note_deferred(doc: dict, slug: str, failure: str, today: date) -> bool:
    """Record a try the archive's refusals cut short: the item stays (or
    becomes) "retrying" with `failure` and tomorrow's date, its attempts
    unchanged. Returns False, changing nothing, when this would be the
    DEFERRAL_LIMIT-th deferral in a row: the caller charges it with
    note_failed instead."""
    if failure not in FAILURES:
        failure = "error"
    rec = record(doc, slug) or {}
    deferrals = _count(rec, "archive_deferrals") + 1
    if deferrals >= DEFERRAL_LIMIT:
        return False
    new = {"state": "retrying", "attempts": _attempts(rec)}
    if rec.get("last_try"):
        new["last_try"] = rec["last_try"]
    new.update({"next_try": (today + timedelta(days=1)).isoformat(), "failure": failure,
                "archive_deferrals": deferrals})
    doc["items"][slug] = new
    return True


def note_saved(doc: dict, slug: str, file_name: str, today: date) -> None:
    rec = record(doc, slug) or {}
    doc["items"][slug] = {
        "state": "saved",
        "attempts": _attempts(rec) + 1,
        "last_try": today.isoformat(),
        "file": file_name,
        "landed": False,
    }


def note_failed(doc: dict, slug: str, failure: str, today: date) -> str:
    """Record a failed try; returns the new state ("retrying" or "stopped")."""
    if failure not in FAILURES:
        failure = "error"
    rec = record(doc, slug) or {}
    attempts = _attempts(rec) + 1
    new = {"attempts": attempts, "last_try": today.isoformat(), "failure": failure}
    if attempts >= MAX_ATTEMPTS:
        new["state"] = "stopped"
    else:
        new["state"] = "retrying"
        new["next_try"] = (today + timedelta(days=RETRY_WAIT_DAYS[attempts - 1])).isoformat()
    doc["items"][slug] = {"state": new.pop("state"), **new}
    return doc["items"][slug]["state"]


def stopped(doc: dict) -> dict[str, str]:
    """{slug: failure} for every item that will not be tried again."""
    return {slug: str(rec.get("failure") or "error")
            for slug, rec in sorted(doc["items"].items())
            if isinstance(rec, dict) and rec.get("state") == "stopped"}

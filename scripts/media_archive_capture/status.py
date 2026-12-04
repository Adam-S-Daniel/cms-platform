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
        "file": "<slug>.pdf",              # saved only
        "landed": true}}}                  # saved only: seen on the item

A failed item is tried again the next day, then a week after that, then never
again (state "stopped"), so an item that cannot be copied costs three tries.
A saved copy whose name has not reached the item yet (its pull request closed
or not merged) is reused instead of captured again. Once the name has been seen
on the item, a later edit that clears it is an editor's choice and is left
alone.
"""

from __future__ import annotations

from datetime import date, timedelta

STATUS_BRANCH = "persistent/media-archive"
STATUS_PATH = "capture-status.json"
VERSION = 1
# Days to wait after the first and the second failed try; the third failure stops.
RETRY_WAIT_DAYS = (1, 7)
MAX_ATTEMPTS = len(RETRY_WAIT_DAYS) + 1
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


def _attempts(rec: dict) -> int:
    """The record's attempt count; a hand-edited value that is not a whole
    number counts as 0 rather than stopping a run after its uploads."""
    value = rec.get("attempts")
    if isinstance(value, bool):
        return 0
    try:
        return max(0, int(value or 0))
    except (TypeError, ValueError):
        return 0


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

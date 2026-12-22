"""The one open issue listing items whose copy the job has stopped trying.

When an item reaches "stopped", a person has to decide: make a copy by hand, or
go without. The job keeps ONE open issue in the site repository (found by the
marker that opens its body, never by label) listing each such item that still has no
archived file, as its /admin edit link plus the reason in plain words, and
closes it when the list is empty.

The lookup ignores labels because GitHub silently drops `labels` on a create
when the caller may not set them, so a label-filtered lookup would never see
the issue it just filed and a new one would open every day. The label is added
in its own call after the create; if that is refused the job warns and carries
on. The caller passes the job's own token (`issues: write`), not the site's PAT,
which on one site could open this issue but not edit or close it (#1381). If several open issues carry the marker (an earlier run filed them), the
oldest is kept and the rest are closed as duplicates with a comment.

Item titles are web text an editor or a search typed, so each goes through
media_discovery's render.safe_md before it reaches Markdown. Errors carry only
an HTTP status and an endpoint template (github_api.GitHubError).
"""

from __future__ import annotations

import sys
from urllib.parse import quote, urlsplit

from media_discovery.github_api import GitHub, GitHubError
from media_discovery.render import safe_md

MARKER = "<!-- cms-platform:pdf-archive-stopped -->"
LABEL = "pdf-archive"
TITLE = "Media items with no automatic PDF copy"

# The same sentences /admin shows (theme/admin/pdf-archive-status.js).
REASONS = {
    "blocked": "the site turns away automated readers",
    "paywall_or_sign_in": "the page is behind a paywall or sign-in",
    "not_found": "the page is gone",
    "too_short": "the page had too little text to be the full piece",
    "name_not_found": "the page names neither the person nor the item's title",
    "error": "something went wrong while saving it",
}


def reason(failure: str) -> str:
    return REASONS.get(failure, REASONS["error"])


def edit_link(admin_url: str, collection: str, slug: str) -> str:
    """The /admin route that opens the item, or "" when there is no admin URL."""
    parts = urlsplit(admin_url)
    if parts.scheme != "https" or not parts.hostname:
        return ""
    return (admin_url.rstrip("/") + "/#/collections/" + quote(collection, safe="")
            + "/entries/" + quote(slug, safe=""))


def body(rows: list[tuple[str, str, str]]) -> str:
    """rows: (title or slug, edit link or "", failure class)."""
    lines = [
        MARKER,
        "These media items have no private PDF copy, and the daily copy job has stopped "
        "trying. Each needs a copy made by hand (cms-platform docs/MEDIA-ARCHIVE.md, "
        "\"Putting a PDF in the archive\"), or none.",
        "",
    ]
    for label, link, failure in rows:
        text = safe_md(label, cap=200)
        item = f"[{text}](<{link}>)" if link else text
        lines.append(f"- {item}: {reason(failure)}")
    lines += ["", "This list updates itself once a day and the issue closes when it is empty."]
    return "\n".join(lines) + "\n"


PER_PAGE = 100
MAX_PAGES = 20


def _open_issues(gh: GitHub, repo: str) -> list[dict]:
    """Every open issue carrying MARKER, oldest (lowest number) first. No label
    filter: see the module docstring."""
    r = gh._repo(repo)
    found = []
    for page in range(1, MAX_PAGES + 1):
        _, data = gh._call("GET", f"/repos/{r}/issues?state=open&per_page={PER_PAGE}&page={page}",
                           "GET /repos/{repo}/issues")
        data = data if isinstance(data, list) else []
        for issue in data:
            if (isinstance(issue, dict) and "pull_request" not in issue
                    and (issue.get("body") or "").startswith(MARKER)):
                found.append(issue)
        if len(data) < PER_PAGE:
            break
    return sorted(found, key=lambda i: int(i["number"]))


def _add_label(gh: GitHub, r: str, number: int) -> None:
    """Best effort: a caller that may not label still gets its issue."""
    try:
        gh._call("POST", f"/repos/{r}/issues/{number}/labels",
                 "POST /repos/{repo}/issues/{number}/labels", {"labels": [LABEL]})
    except GitHubError as err:
        print(f"::warning::Could not add the {LABEL} label to the media archive issue "
              f"(HTTP {err.status}); the token needs Issues: write with permission to label.",
              file=sys.stderr)


def _close(gh: GitHub, r: str, number: int, reason_: str) -> None:
    gh._call("PATCH", f"/repos/{r}/issues/{number}", "PATCH /repos/{repo}/issues/{number}",
             {"state": "closed", "state_reason": reason_})


def sync_issue(gh: GitHub, repo: str, rows: list[tuple[str, str, str]]) -> str:
    """Create, update or close the issue. Returns "created", "updated",
    "closed" or "unchanged". Closing duplicates counts as "updated" even when
    the kept issue's body did not change; with an empty list every marker issue
    is closed ("closed")."""
    found = _open_issues(gh, repo)
    r = gh._repo(repo)
    if not rows:
        for issue in found:
            _close(gh, r, int(issue["number"]), "completed")
        return "closed" if found else "unchanged"
    text = body(rows)
    if not found:
        try:
            gh._call("POST", f"/repos/{r}/labels", "POST /repos/{repo}/labels",
                     {"name": LABEL, "color": "c5def5",
                      "description": "Media items whose private PDF copy needs a person"},
                     ok=(201, 422))
        except GitHubError as err:
            print(f"::warning::Could not create the {LABEL} label (HTTP {err.status}); "
                  "filing the issue without it.", file=sys.stderr)
        _, made = gh._call("POST", f"/repos/{r}/issues", "POST /repos/{repo}/issues",
                           {"title": TITLE, "body": text, "labels": [LABEL]})
        if isinstance(made, dict) and made.get("number") is not None:
            names = [lb.get("name") for lb in made.get("labels") or [] if isinstance(lb, dict)]
            if LABEL not in names:
                _add_label(gh, r, int(made["number"]))
        return "created"
    keep, dupes = found[0], found[1:]
    number = int(keep["number"])
    changed = bool(dupes)
    if (keep.get("body") or "") != text:
        gh._call("PATCH", f"/repos/{r}/issues/{number}", "PATCH /repos/{repo}/issues/{number}",
                 {"body": text})
        changed = True
    names = [lb.get("name") for lb in keep.get("labels") or [] if isinstance(lb, dict)]
    if LABEL not in names:
        _add_label(gh, r, number)
    for dupe in dupes:
        d = int(dupe["number"])
        # Close first: a failed close must not leave a comment that the next
        # run repeats.
        _close(gh, r, d, "duplicate")
        gh._call("POST", f"/repos/{r}/issues/{d}/comments",
                 "POST /repos/{repo}/issues/{number}/comments",
                 {"body": f"Closed as a duplicate of #{number}, which this daily job keeps "
                          "up to date."})
    return "updated" if changed else "unchanged"

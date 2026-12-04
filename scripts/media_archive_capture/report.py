"""The one open issue listing items whose copy the job has stopped trying.

When an item reaches "stopped", a person has to decide: make a copy by hand, or
go without. The job keeps ONE open issue in the site repository (found by its
marker and the `pdf-archive` label) listing each such item that still has no
archived file, as its /admin edit link plus the reason in plain words, and
closes it when the list is empty.

Item titles are web text an editor or a search typed, so each goes through
media_discovery's render.safe_md before it reaches Markdown. Errors carry only
an HTTP status and an endpoint template (github_api.GitHubError).
"""

from __future__ import annotations

from urllib.parse import quote, urlsplit

from media_discovery.github_api import GitHub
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
    lines += ["", "This list updates itself each morning and the issue closes when it is empty."]
    return "\n".join(lines) + "\n"


def _open_issue(gh: GitHub, repo: str) -> tuple[int, str] | None:
    r = gh._repo(repo)
    _, data = gh._call("GET", f"/repos/{r}/issues?state=open&labels={LABEL}&per_page=100",
                       "GET /repos/{repo}/issues")
    for issue in data if isinstance(data, list) else []:
        if not isinstance(issue, dict):
            continue
        text = issue.get("body") or ""
        if MARKER in text and "pull_request" not in issue:
            return int(issue["number"]), text
    return None


def sync_issue(gh: GitHub, repo: str, rows: list[tuple[str, str, str]]) -> str:
    """Create, update or close the issue. Returns "created", "updated",
    "closed" or "unchanged"."""
    found = _open_issue(gh, repo)
    r = gh._repo(repo)
    if not rows:
        if found is None:
            return "unchanged"
        gh._call("PATCH", f"/repos/{r}/issues/{found[0]}", "PATCH /repos/{repo}/issues/{number}",
                 {"state": "closed", "state_reason": "completed"})
        return "closed"
    text = body(rows)
    if found is not None:
        if found[1] == text:
            return "unchanged"
        gh._call("PATCH", f"/repos/{r}/issues/{found[0]}", "PATCH /repos/{repo}/issues/{number}",
                 {"body": text})
        return "updated"
    gh._call("POST", f"/repos/{r}/labels", "POST /repos/{repo}/labels",
             {"name": LABEL, "color": "c5def5",
              "description": "Media items whose private PDF copy needs a person"}, ok=(201, 422))
    gh._call("POST", f"/repos/{r}/issues", "POST /repos/{repo}/issues",
             {"title": TITLE, "body": text, "labels": [LABEL]})
    return "created"

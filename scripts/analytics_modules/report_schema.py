"""The engine-neutral report shape every `report` implementation writes.

/admin/analytics/ (theme/admin/analytics/reports.js) reads only this shape,
so a report engine can be swapped without touching the page.

reports/index.json:

    {"version": 1, "engine": "goaccess", "engine_version": "1.13.1",
     "generated_at": "2026-12-16T06:12:00Z", "source": "archive" | "logs",
     "last_day": "2026-12-14", "windows": [7, 30, 90, 365],
     "segments": ["people", "crawlers", "tests", "scanners", "all"],
     "reports": {"30d-people": {"requests": 812, "visitors": 140,
                                "json": "30d-people.json",
                                "download": "30d-people.html" | null}}}

reports/<N>d-<segment>.json:

    {"version": 1, "engine": ..., "window_days": 30, "segment": "people",
     "first_day": "2026-11-15", "last_day": "2026-12-14", "days_with_data": 30,
     "totals": {"requests": 812, "visitors": 140, "not_found": 12},
     "panels": [{"id": "pages", "title": "Pages",
                 "rows": [{"label": "/", "hits": 300, "visitors": 90}, ...]}]}

Counts are whole numbers. A panel's rows are most hits first, except the
`days` and `hours` panels, which are in time order. Labels are plain text;
the page writes them with textContent.
"""

from __future__ import annotations

import re

VERSION = 1
SEGMENT_TITLES = {
    "people": "People",
    "crawlers": "Crawlers",
    "tests": "Test runs",
    "scanners": "Scanners",
    "all": "Everything",
}
NAME_RE = re.compile(r"^[1-9][0-9]{0,2}d-[a-z]{1,20}$")


def report_name(window_days: int, segment: str) -> str:
    name = f"{window_days}d-{segment}"
    if not NAME_RE.match(name):
        raise ValueError(f"not a report name: {name!r}")
    return name


def empty_report(engine: str, window_days: int, segment: str, first_day: str, last_day: str) -> dict:
    return {
        "version": VERSION,
        "engine": engine,
        "window_days": window_days,
        "segment": segment,
        "first_day": first_day,
        "last_day": last_day,
        "days_with_data": 0,
        "totals": {"requests": 0, "visitors": 0, "not_found": 0},
        "panels": [],
    }


def check(report: dict) -> list[str]:
    """Problems with a report's shape; empty when it matches the description above."""
    problems = []
    for key in ("version", "engine", "window_days", "segment", "first_day", "last_day", "days_with_data", "totals", "panels"):
        if key not in report:
            problems.append(f"missing {key}")
    for key, value in (report.get("totals") or {}).items():
        if not isinstance(value, int) or value < 0:
            problems.append(f"totals.{key} is not a count")
    for panel in report.get("panels") or []:
        if not isinstance(panel.get("id"), str) or not isinstance(panel.get("title"), str):
            problems.append("a panel lacks an id or title")
        for row in panel.get("rows") or []:
            if not isinstance(row.get("label"), str):
                problems.append(f"{panel.get('id')}: a row label is not text")
            for k in ("hits", "visitors"):
                if not isinstance(row.get(k), int) or row[k] < 0:
                    problems.append(f"{panel.get('id')}: {k} is not a count")
    return problems

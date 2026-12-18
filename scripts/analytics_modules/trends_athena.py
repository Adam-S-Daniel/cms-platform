"""trends: athena. Monthly trends over the whole scrambled archive, by SQL.

Athena reads the archive that log_archive: scrambled-ips keeps
(archive/scrambled-ips/v1/) through a table the site's analytics stack
defines, and this turns the answer into a few small files of counts that
/admin/analytics/ draws. The raw logs, which hold real addresses, are never
put in Athena.

    python3 -m analytics_modules.trends_athena build \\
        --bucket <bucket> --site-host example.com \\
        --self-domain admin.example.com --work work --out out

Athena does the scan and the grouping (QUERY); this classifies the groups with
segments.classify, the code the reports use, and recognizes a page view with
analytics_rollup.page_view_path, the rollup's own rule. Neither rule is written
a second time in SQL, so the numbers cannot drift apart, and a rule that
changes applies to the whole history on the next run. Every run rebuilds every
file.

A table that stops matching the archive does not fail a query: it answers with
nulls, or with nothing at all. So the archive is listed first, and the run
fails unless every archived day that has requests is in the result.

The query result holds pseudonyms and user agents, as the archive does. It
stays in the same private bucket under athena-results/ for 7 days (the
analytics stack's lifecycle rule) and in the job's temporary folder. The files
written here hold counts only: a page or referring domain seen fewer than
MIN_COUNT times in a month is null for that month and counted in `other`.

Files, all `version: 1`, under trends/:

  index.json      site, engine, source, generated_at, first_day, last_day, files
  monthly.json    months, days (with data, per month), and per segment
                  page_views and uniques, one number per month
  pages.json      months, items (label = path, first_month, total, views per
                  month) and other, for views by people
  referrers.json  the same shape, label = referring domain

Every list runs along `months`, which has no gaps, and the shape is the same
for every site, so two sites' files can be laid side by side. `uniques` counts
distinct (pseudonym, user agent) pairs in a month. A pseudonym changes every
month, so months cannot be added up into one number of visitors.
"""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import itertools
import json
import re
import sys
import time
from collections import Counter, defaultdict
from collections.abc import Iterable, Iterator
from pathlib import Path

from analytics_rollup.rollup import MIN_COUNT, page_view_path, referrer_domain, site_hosts
from analytics_stacks.aws import Aws, AwsError

from analytics_modules.log_archive_scrambled_ips import PREFIX as ARCHIVE_PREFIX
from analytics_modules.log_archive_scrambled_ips import archived_days, build_day
from analytics_modules.segments import ALL, SEGMENTS, classify

VERSION = 1
ENGINE = "athena"
RESULTS_PREFIX = "athena-results"
TABLE = "requests"  # infrastructure/analytics/template.yaml, AnalyticsRequestsTable
TOP_PAGES = 100
TOP_REFERRERS = 50
QUERY_TIMEOUT_SECONDS = 600
POLL_SECONDS = 2

# Table column -> the CloudFront field it holds (the table's SerDe mapping).
# These are what the classification and the page-view rule read; the archive's
# time and country are left out, so identical requests group together.
COLUMNS = {
    "day": "date",
    "client": "c-ip",
    "method": "cs-method",
    "path": "cs-uri-stem",
    "status": "sc-status",
    "referrer": "cs(Referer)",
    "user_agent": "cs(User-Agent)",
    "host": "x-host-header",
    "content_type": "sc-content-type",
}
_SELECTED = ", ".join(COLUMNS)
QUERY = (
    f"SELECT {_SELECTED}, count(*) AS requests FROM {TABLE} GROUP BY {_SELECTED} ORDER BY day"
)

_DAY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_HOST_RE = re.compile(r"^[a-z0-9-]+(\.[a-z0-9-]+)+$")
_QUERY_ID_RE = re.compile(r"^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$")


class TrendsError(RuntimeError):
    """A failure with a message that names no key, address or bucket."""


def names(site_host: str) -> tuple[str, str]:
    """(workgroup, database) of the site's analytics stack."""
    prefix = site_host.replace(".", "-")
    return f"{prefix}-analytics", f"{prefix.replace('-', '_')}_analytics"


# ── The archive ─────────────────────────────────────────────────────────────


def days_with_requests(aws: Aws, bucket: str) -> set[str]:
    """Every archived day, less the days archived with no requests at all."""
    listing = aws.call(
        "s3api", "list-objects-v2", "--bucket", bucket, "--prefix", f"{ARCHIVE_PREFIX}/",
        "--query", "Contents[].[Key, Size]", "--output", "text", parse=False,
    )
    empty_size = len(build_day([], "", b"")[0])
    keys = []
    for line in str(listing).splitlines():
        key, _, size = line.partition("\t")
        if size.strip().isdigit() and int(size) > empty_size:
            keys.append(key)
    return archived_days("\n".join(keys))


# ── Athena ──────────────────────────────────────────────────────────────────


def run_query(aws: Aws, workgroup: str, database: str, bucket: str) -> str:
    """Run QUERY and return its execution id once the result is in the bucket."""
    started = aws.call(
        "athena", "start-query-execution", "--work-group", workgroup, "--query-string", QUERY,
        "--query-execution-context", f"Database={database}", "--output", "json",
    )
    query_id = started.get("QueryExecutionId") if isinstance(started, dict) else None
    if not isinstance(query_id, str) or not _QUERY_ID_RE.match(query_id):
        raise TrendsError("Athena gave no query id")
    deadline = time.monotonic() + QUERY_TIMEOUT_SECONDS
    while True:
        answer = aws.call("athena", "get-query-execution", "--query-execution-id", query_id, "--output", "json")
        execution = answer.get("QueryExecution") if isinstance(answer, dict) else None
        execution = execution if isinstance(execution, dict) else {}
        status = execution.get("Status") or {}
        state = status.get("State")
        if state == "SUCCEEDED":
            break
        if state in ("FAILED", "CANCELLED"):
            # The reason can quote an S3 key or an ARN; the error type cannot.
            error_type = (status.get("AthenaError") or {}).get("ErrorType")
            detail = f", Athena error type {error_type}" if isinstance(error_type, int) else ""
            raise TrendsError(f"the query ended {state}{detail}")
        if time.monotonic() >= deadline:
            try:
                aws.call("athena", "stop-query-execution", "--query-execution-id", query_id, "--output", "json")
            except AwsError as err:
                print(f"trends: the overdue query could not be stopped ({err.code})", file=sys.stderr)
            raise TrendsError(f"the query took longer than {QUERY_TIMEOUT_SECONDS} seconds")
        time.sleep(POLL_SECONDS)
    location = (execution.get("ResultConfiguration") or {}).get("OutputLocation")
    if location != f"s3://{bucket}/{RESULTS_PREFIX}/{query_id}.csv":
        raise TrendsError("the result is not where the workgroup should put it")
    return query_id


def read_rows(path: Path) -> Iterator[tuple[dict, int]]:
    """(record with CloudFront's field names, how many requests it stands for).

    Raises at the end when a column was empty in every row: the archive writes
    "-" for a missing value, so that is a column the table failed to map.
    """
    unfilled: set[str] = set()
    with path.open(encoding="utf-8", newline="") as fh:
        for number, row in enumerate(csv.DictReader(fh)):
            if number == 0:
                unfilled = set(COLUMNS)
            try:
                record = {field: row[column] or "" for column, field in COLUMNS.items()}
                requests = int(row["requests"])
            except (KeyError, TypeError, ValueError):
                raise TrendsError("the result does not have the expected columns") from None
            if not _DAY_RE.match(record["date"]):
                raise TrendsError("the result has requests with no day; the table does not match the archive")
            unfilled -= {column for column in unfilled if row[column]}
            yield record, requests
    if unfilled:
        raise TrendsError(f"no request has a value for {', '.join(sorted(unfilled))}; the table does not match the archive")


# ── Counting ────────────────────────────────────────────────────────────────


class Totals:
    """Counts for every month, fed one whole day at a time."""

    def __init__(self, site_host: str, self_domains: Iterable[str] = ()) -> None:
        self.hosts = site_hosts(site_host)
        self.own = {d.lower().removeprefix("www.") for d in (*self_domains, *self.hosts) if d}
        self.days: dict[str, set[str]] = defaultdict(set)
        self.page_views: Counter = Counter()  # (segment, month)
        self.visitors: dict[tuple[str, str], set] = defaultdict(set)
        self.pages: dict[str, Counter] = defaultdict(Counter)  # month -> path
        self.referrers: dict[str, Counter] = defaultdict(Counter)

    def add_day(self, day: str, rows: list[tuple[dict, int]]) -> None:
        month = day[:7]
        self.days[month].add(day)
        counts = [n for _, n in rows]
        for (segment, record), n in zip(classify((r for r, _ in rows), counts), counts, strict=True):
            page = page_view_path(record, self.hosts)
            if not page:
                continue
            for s in (segment, ALL):
                self.page_views[s, month] += n
                self.visitors[s, month].add((record["c-ip"], record["cs(User-Agent)"]))
            if segment != "people":
                continue
            self.pages[month][page] += n
            domain = referrer_domain(record["cs(Referer)"].removeprefix("-"))
            if domain and domain not in self.own:
                self.referrers[month][domain] += n


def month_range(first: str, last: str) -> list[str]:
    """Every YYYY-MM from first to last, gaps included."""
    out, (year, month) = [], map(int, first.split("-"))
    while (key := f"{year:04d}-{month:02d}") <= last:
        out.append(key)
        year, month = (year + 1, 1) if month == 12 else (year, month + 1)
    return out


def by_month(counts: dict[str, Counter], months: list[str], top: int) -> dict:
    """The items file: a value's count per month, null where fewer than MIN_COUNT.

    `total` adds up only the months shown, so it cannot be used to work out a
    hidden one.
    """
    shown: dict[str, dict[str, int]] = defaultdict(dict)
    for month in months:
        for value, n in counts.get(month, Counter()).items():
            if n >= MIN_COUNT:
                shown[value][month] = n
    ranked = sorted(shown, key=lambda v: (-sum(shown[v].values()), v))[:top]
    items = [
        {
            "label": value,
            "first_month": min(shown[value]),
            "total": sum(shown[value].values()),
            "views": [shown[value].get(m) for m in months],
        }
        for value in ranked
    ]
    other = [
        sum(counts.get(m, Counter()).values()) - sum(i["views"][n] or 0 for i in items) for n, m in enumerate(months)
    ]
    return {"version": VERSION, "months": months, "items": items, "other": other}


def build(
    rows: Iterable[tuple[dict, int]], site_host: str, self_domains: Iterable[str], now: str, expected: set[str] = frozenset(),
) -> dict[str, dict]:
    """{file name without .json: content}, or {} when there are no requests.

    `rows` come in day order. `expected` are days that must be among them.
    """
    totals = Totals(site_host, self_domains)
    first_day = last_day = ""
    for day, group in itertools.groupby(rows, key=lambda row: row[0]["date"]):
        if day <= last_day:
            raise TrendsError("the result is not in day order")  # a split day would be classified in halves
        totals.add_day(day, list(group))
        first_day, last_day = first_day or day, day
    missing = expected - {day for days in totals.days.values() for day in days}
    if missing:
        raise TrendsError(
            f"{len(missing)} of {len(expected)} archived days are missing from the result; the table does not match the archive"
        )
    if not last_day:
        return {}
    months = month_range(first_day[:7], last_day[:7])
    data = {
        "monthly": {
            "version": VERSION,
            "months": months,
            "days": [len(totals.days.get(m, ())) for m in months],
            "segments": {
                s: {
                    "page_views": [totals.page_views[s, m] for m in months],
                    "uniques": [len(totals.visitors.get((s, m), ())) for m in months],
                }
                for s in (*SEGMENTS, ALL)
            },
        },
        "pages": by_month(totals.pages, months, TOP_PAGES),
        "referrers": by_month(totals.referrers, months, TOP_REFERRERS),
    }
    data["index"] = {
        "version": VERSION,
        "engine": ENGINE,
        "source": "archive",
        "site": site_host,
        "generated_at": now,
        "first_day": first_day,
        "last_day": last_day,
        "files": [f"{name}.json" for name in data],
    }
    return data


# ── Command ─────────────────────────────────────────────────────────────────


def cmd_build(args: argparse.Namespace, aws: Aws) -> int:
    if not _HOST_RE.match(args.site_host):
        raise TrendsError("the site host is not a plain DNS name")
    workgroup, database = names(args.site_host)
    expected = days_with_requests(aws, args.bucket)  # before the query, so each of these is there to be read
    query_id = run_query(aws, workgroup, database, args.bucket)
    args.work.mkdir(parents=True, exist_ok=True)
    result = args.work / "result.csv"
    aws.call("s3", "cp", f"s3://{args.bucket}/{RESULTS_PREFIX}/{query_id}.csv", str(result), "--only-show-errors", parse=False)
    now = dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    files = build(read_rows(result), args.site_host, args.self_domain, now, expected)
    args.out.mkdir(parents=True, exist_ok=True)
    for name, content in files.items():
        text = json.dumps(content, separators=(",", ":"), ensure_ascii=False) + "\n"
        (args.out / f"{name}.json").write_text(text, encoding="utf-8")
    if not files:
        print("trends: the archive has no requests yet; nothing written")
        return 0
    print(f"trends: {sum(files['monthly']['days'])} days in {len(files['monthly']['months'])} months, {len(files)} files")
    return 0


def main(argv: list[str] | None = None, aws: Aws | None = None) -> int:
    parser = argparse.ArgumentParser(prog="analytics_modules.trends_athena")
    sub = parser.add_subparsers(dest="command", required=True)
    b = sub.add_parser("build")
    b.add_argument("--bucket", required=True)
    b.add_argument("--site-host", required=True)
    b.add_argument("--self-domain", action="append", default=[])
    b.add_argument("--work", type=Path, required=True)
    b.add_argument("--out", type=Path, required=True)
    args = parser.parse_args(argv)
    try:
        return cmd_build(args, aws or Aws())
    except (TrendsError, AwsError) as err:
        print(f"::error::trends: {err}")
        return 1


if __name__ == "__main__":
    sys.exit(main())

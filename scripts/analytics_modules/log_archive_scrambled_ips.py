"""log_archive: scrambled-ips. Keep a copy of the logs, IPs scrambled, for good.

Raw logs under logs/ expire after 90 days because they hold visitor IPs.
This writes one gzip JSON-lines object per UTC day under PREFIX with every
record passed through scramble.scrub (IP replaced by a pseudonym, referrer
cut to its path, unknown fields dropped). Those objects never expire. The
field names are CloudFront's, so a tool that reads the raw logs reads these.

Salts: one random SALT_BYTES value per UTC month, at SALT_PREFIX/<YYYY-MM>,
made by the workflow the first time a day of that month is archived, never
rewritten, and deleted by S3 40 days after it was made (lifecycle rule
ExpireArchiveSalts, infrastructure/analytics/template.yaml). The same visitor
gets the same pseudonym within a month and a different one the next. Once a
month's salt is gone, its pseudonyms cannot be linked to addresses by anyone.

    python3 -m analytics_modules.log_archive_scrambled_ips plan \\
        --today 2026-12-16 --existing keys.txt [--first-log-day 2026-12-01]
    python3 -m analytics_modules.log_archive_scrambled_ips write \\
        --logs-dir logs --salts-dir salts --out-dir out --date 2026-12-14 ...

`plan` prints which days to archive this run (days whose logs are complete,
not yet archived, still within the raw logs' 90 days, oldest first, at most
MAX_DAYS_PER_RUN) and which months need a salt; `write` builds the objects.
The workflow does the S3 reads and writes (job `modules` in
.github/workflows/analytics-rollup.yml). Output names days and counts only.
"""

from __future__ import annotations

import argparse
import datetime as dt
import gzip
import io
import json
import re
import sys
from pathlib import Path

from analytics_rollup.rollup import iter_log_files, iter_records

from analytics_modules.scramble import SALT_BYTES, scrub

PREFIX = "archive/scrambled-ips/v1"
SALT_PREFIX = "archive-salts/scrambled-ips"
# A day's records arrive in its own log folder and the next one, up to 24
# hours late, so the newest complete day is two days back.
NEWEST_DAYS_AGO = 2
# The day's own folder must still exist: logs/ expires at 90 days.
OLDEST_DAYS_AGO = 88
# Every day the raw logs still hold, so the first run archives all of them
# and an archive-sourced report has its full history from the start.
MAX_DAYS_PER_RUN = OLDEST_DAYS_AGO - NEWEST_DAYS_AGO + 1
_KEY_DAY_RE = re.compile(r"(?:^|/)(\d{4}-\d{2}-\d{2})\.jsonl\.gz$")


def _day(value: str) -> dt.date:
    try:
        return dt.date.fromisoformat(value)
    except ValueError:
        raise argparse.ArgumentTypeError("dates are YYYY-MM-DD") from None


def archived_days(keys: str) -> set[str]:
    """Days present in a whitespace-separated list of archive keys."""
    days = set()
    for key in keys.split():
        m = _KEY_DAY_RE.search(key)
        if m:
            days.add(m.group(1))
    return days


def plan(today: dt.date, archived: set[str], first_log_day: dt.date | None = None) -> tuple[list[str], list[str], list[str]]:
    """(days to archive, months they fall in, those months with no archived day yet)."""
    oldest = today - dt.timedelta(days=OLDEST_DAYS_AGO)
    if first_log_day and first_log_day > oldest:
        oldest = first_log_day
    newest = today - dt.timedelta(days=NEWEST_DAYS_AGO)
    days = []
    d = oldest
    while d <= newest and len(days) < MAX_DAYS_PER_RUN:
        if d.isoformat() not in archived:
            days.append(d.isoformat())
        d += dt.timedelta(days=1)
    months = sorted({day[:7] for day in days})
    archived_months = {day[:7] for day in archived}
    return days, months, [m for m in months if m not in archived_months]


def key_for(day: str) -> str:
    return f"{PREFIX}/{day[:4]}/{day[5:7]}/{day}.jsonl.gz"


def build_day(records, day: str, salt: bytes) -> tuple[bytes, int]:
    """(gzip JSON-lines bytes, record count) for one day, in time order; the same input gives the same bytes."""
    rows = [scrub(r, salt) for r in records if r.get("date") == day]
    rows.sort(key=lambda r: r["time"])
    buf = io.BytesIO()
    with gzip.GzipFile(fileobj=buf, mode="wb", mtime=0) as gz:
        for row in rows:
            gz.write(json.dumps(row, separators=(",", ":"), ensure_ascii=False).encode("utf-8") + b"\n")
    return buf.getvalue(), len(rows)


def _day_files(logs_dir: Path, day: str) -> list[Path]:
    nxt = (dt.date.fromisoformat(day) + dt.timedelta(days=1)).isoformat()
    files = []
    for folder in (day, nxt):
        path = logs_dir / folder
        if path.is_dir():
            files.extend(iter_log_files(path))
    return files


def _read_salt(salts_dir: Path, month: str) -> bytes | None:
    path = salts_dir / month
    try:
        salt = path.read_bytes()
    except OSError:
        return None
    return salt if len(salt) == SALT_BYTES else None


def cmd_plan(args) -> int:
    keys = args.existing.read_text(encoding="utf-8") if args.existing and args.existing.is_file() else ""
    days, months, new_months = plan(args.today, archived_days(keys), args.first_log_day)
    print(f"days={' '.join(days)}")
    print(f"months={' '.join(months)}")
    print(f"new_months={' '.join(new_months)}")
    return 0


def cmd_write(args) -> int:
    written = skipped = 0
    for day in sorted({d.isoformat() for d in args.date}):
        salt = _read_salt(args.salts_dir, day[:7])
        if salt is None:
            print(f"::warning::archive: {day} skipped, its month has no salt (see Optional modules in the site analytics guide)")
            skipped += 1
            continue
        files = _day_files(args.logs_dir, day)
        if not files:
            print(f"archive: {day} skipped, no log files for it")
            skipped += 1
            continue
        data, count = build_day((r for f in files for r in iter_records(f)), day, salt)
        out = args.out_dir / key_for(day).removeprefix(PREFIX + "/")
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(data)
        written += 1
        print(f"archive: {day}: {count} records")
    print(f"archive: {written} days written, {skipped} skipped")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="analytics_modules.log_archive_scrambled_ips")
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("plan")
    p.add_argument("--today", type=_day, required=True)
    p.add_argument("--existing", type=Path)
    p.add_argument("--first-log-day", type=_day)
    p.set_defaults(func=cmd_plan)
    w = sub.add_parser("write")
    w.add_argument("--logs-dir", type=Path, required=True)
    w.add_argument("--salts-dir", type=Path, required=True)
    w.add_argument("--out-dir", type=Path, required=True)
    w.add_argument("--date", type=_day, action="append", required=True)
    w.set_defaults(func=cmd_write)
    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())

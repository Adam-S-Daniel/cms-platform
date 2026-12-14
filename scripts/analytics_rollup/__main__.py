"""Roll downloaded CloudFront logs up into rollups/<date>.json + rollups/index.json.

    PYTHONPATH=.cms-platform/scripts python3 -m analytics_rollup \\
        --logs-dir logs --out-dir out --site-host example.com \\
        [--self-domain admin.example.com] [--index-in index.json] \\
        --date 2026-12-13 [--date 2026-12-12 ...]

Called by .github/workflows/analytics-rollup.yml, which downloads the log
folders and uploads what this writes. Reads every file under --logs-dir once
per date and keeps only records whose `date` field is that date (a folder can
hold records of the next or previous day). Writes <out-dir>/<date>.json for
each date and <out-dir>/index.json.

The repository and its logs are public: this prints a status line with counts
only, never a path, IP, user agent or referrer.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import sys
from pathlib import Path

from analytics_rollup.rollup import (
    iter_log_files,
    iter_records,
    rollup_day,
    update_index,
)


def _date(value: str) -> str:
    try:
        return dt.date.fromisoformat(value).isoformat()
    except ValueError:
        raise argparse.ArgumentTypeError("dates are YYYY-MM-DD") from None


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="analytics_rollup")
    parser.add_argument("--logs-dir", type=Path, required=True)
    parser.add_argument("--out-dir", type=Path, required=True)
    parser.add_argument("--site-host", required=True)
    parser.add_argument("--self-domain", action="append", default=[])
    parser.add_argument("--index-in", type=Path)
    parser.add_argument("--date", type=_date, action="append", required=True)
    args = parser.parse_args(argv)

    index = None
    if args.index_in and args.index_in.is_file():
        try:
            index = json.loads(args.index_in.read_text(encoding="utf-8"))
        except ValueError:
            print("analytics-rollup: the existing index is not JSON; rebuilding it from this run")
    args.out_dir.mkdir(parents=True, exist_ok=True)
    files = list(iter_log_files(args.logs_dir)) if args.logs_dir.is_dir() else []

    for day in sorted(set(args.date)):
        records = (rec for f in files for rec in iter_records(f))
        rollup, read = rollup_day(records, day, args.site_host, args.self_domain)
        (args.out_dir / f"{day}.json").write_text(json.dumps(rollup, separators=(",", ":")), encoding="utf-8")
        index = update_index(index, rollup)
        rows = sum(len(rollup[k]) for k in ("pages", "referrers", "countries", "devices", "browsers", "not_found"))
        print(
            f"analytics-rollup: {day}: {read} records read, {rollup['page_views']} page views, "
            f"{rows} rollup rows"
        )
    (args.out_dir / "index.json").write_text(json.dumps(index, separators=(",", ":")), encoding="utf-8")
    print(f"analytics-rollup: index holds {len(index['days'])} days")
    return 0


if __name__ == "__main__":
    sys.exit(main())

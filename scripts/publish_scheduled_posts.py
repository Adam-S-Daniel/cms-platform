#!/usr/bin/env python3
"""
Auto-publish Jekyll posts whose publish_date has arrived.

Scans the front matter of _posts/*.md for posts where:
  - published: false
  - publish_date: <datetime> <= now (UTC)

On each, sets published: true, moves the publish_date value into date (the
date the site shows, so a post says the day it went live rather than the day
it was drafted) and removes publish_date, so a later hide is not undone by
this job. Writes changed=true/false and count=N to $GITHUB_OUTPUT when running
in GitHub Actions.

--now <ISO datetime> replaces the clock, for tests.
"""

import argparse
import os
import re
import sys
from datetime import UTC, datetime
from pathlib import Path

POSTS_DIR = Path("_posts")
GITHUB_OUTPUT = os.environ.get("GITHUB_OUTPUT")

DATE_FORMATS = [
    "%Y-%m-%d %H:%M:%S %z",
    "%Y-%m-%dT%H:%M:%S%z",
    "%Y-%m-%d %H:%M %z",
    "%Y-%m-%d %H:%M:%S +0000",
    "%Y-%m-%d",
]

# The front matter block: from the opening `---` line to the next one.
FRONT_MATTER_RE = re.compile(r"\A(---[ \t]*\r?\n)(.*?\r?\n)(---[ \t]*(?:\r?\n|\Z))", re.DOTALL)
PUBLISHED_FALSE_RE = re.compile(r"^published:[ \t]*false[ \t]*$", re.MULTILINE)
PUBLISH_DATE_RE = re.compile(r"^publish_date:[ \t]*(.*?)[ \t]*\r?$", re.MULTILINE)
PUBLISH_DATE_LINE_RE = re.compile(r"^publish_date:.*(?:\r?\n)?", re.MULTILINE)
DATE_LINE_RE = re.compile(r"^date:.*$", re.MULTILINE)


def parse_publish_date(raw: str) -> datetime | None:
    raw = raw.strip().strip("\"'")
    for fmt in DATE_FORMATS:
        try:
            dt = datetime.strptime(raw, fmt)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=UTC)
            return dt
        except ValueError:
            continue
    return None


def write_output(key: str, value: str) -> None:
    if GITHUB_OUTPUT:
        with open(GITHUB_OUTPUT, "a", encoding="utf-8") as f:
            f.write(f"{key}={value}\n")


def publish(front: str, raw_date: str) -> str:
    """The front matter of a due post, shown, dated the day it went live."""
    front = PUBLISHED_FALSE_RE.sub("published: true", front, count=1)
    front = PUBLISH_DATE_LINE_RE.sub("", front, count=1)
    date_line = f"date: {raw_date}"
    if DATE_LINE_RE.search(front):
        return DATE_LINE_RE.sub(lambda _m: date_line, front, count=1)
    return front + date_line + "\n"


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[1])
    parser.add_argument("--now", help="the current time, ISO 8601 (tests only)")
    args = parser.parse_args(argv)
    now = datetime.fromisoformat(args.now) if args.now else datetime.now(UTC)
    if now.tzinfo is None:
        now = now.replace(tzinfo=UTC)
    print(f"Checking for scheduled posts due before {now.isoformat()} …")

    changed = []

    for filepath in sorted(POSTS_DIR.glob("*.md")):
        content = filepath.read_text(encoding="utf-8")
        fm = FRONT_MATTER_RE.match(content)
        if not fm:
            continue
        front = fm.group(2)

        if not PUBLISHED_FALSE_RE.search(front):
            continue

        m = PUBLISH_DATE_RE.search(front)
        if not m or m.group(1).strip().strip("\"'") == "":
            continue

        pd = parse_publish_date(m.group(1))
        if pd is None:
            print(
                f"  WARNING: could not parse publish_date in {filepath.name}: {m.group(1)!r}",
                file=sys.stderr,
            )
            continue

        if pd <= now:
            print(f"  Publishing {filepath.name}  (scheduled: {pd.isoformat()})")
            new_front = publish(front, m.group(1).strip())
            content = fm.group(1) + new_front + fm.group(3) + content[fm.end() :]
            filepath.write_text(content, encoding="utf-8")
            changed.append(filepath.name)
        else:
            delta = pd - now
            hours = int(delta.total_seconds() // 3600)
            print(f"  Skipping  {filepath.name}  (due in ~{hours}h)")

    if changed:
        print(f"\nPublished {len(changed)} post(s): {', '.join(changed)}")
        write_output("changed", "true")
        write_output("count", str(len(changed)))
    else:
        print("No posts due for publishing.")
        write_output("changed", "false")
        write_output("count", "0")


if __name__ == "__main__":
    main()

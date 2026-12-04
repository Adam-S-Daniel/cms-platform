#!/usr/bin/env python3
"""
Move events whose last day has passed into the site's talks list.

An upcoming event stops being upcoming the day after it ends. The page
already hides it in the visitor's browser (a consumer's own script), but the
file stayed in the events collection, so /admin kept listing a finished event
under "Upcoming Events" and the appearance never reached the list of past
talks. This turns each finished event into an item of the media collection
(category from the site's config) and deletes the event file, in the working
tree; the calling workflow lands the change through a `cms/` pull request.

Opt-in per site, in `_config.yml`:

    cms:
      past_events:
        events_folder: _events
        media_folder: _media
        category: "Talks & Panels"
        link_label: "About the event"
        timezone: America/New_York

No `cms.past_events` block: nothing happens. "Today" is the date in the
block's `timezone`, else the site's `timezone:`, else UTC, so an event ending
on the 18th moves on the 19th where the site's people are. The block's own key
exists because a site-wide `timezone:` also changes how Jekyll builds dates.

The new item is shown when the event was shown and has a session (her talk
or panel); an event with a blank session (listed as attending) arrives hidden,
for an editor to turn on once she confirms she spoke.

An event that is already listed (a media item dated inside the event's dates
whose link is the event's link, or whose title or source names the event) is
not added twice: only the event file is removed.

Events whose `cms/<events folder name>/<slug>` branch has an open pull request
(an editor mid-change) are skipped; the caller passes those slugs in the
SKIP_SLUGS environment variable, one per line.

Writes changed=true|false, count=N, collection=<events collection name>,
events_folder and media_folder to $GITHUB_OUTPUT.
"""

from __future__ import annotations

import argparse
import os
import re
import sys
from datetime import date, datetime
from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import yaml

ISO_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
DATE_PREFIX = re.compile(r"^\d{4}-\d{2}-\d{2}-")
REQUIRED_KEYS = ("events_folder", "media_folder", "category")


def read_front_matter(text: str) -> tuple[dict, str] | None:
    """The parsed front matter and the body, or None when there is none."""
    if not text.startswith("---"):
        return None
    lines = text.splitlines(keepends=True)
    if lines[0].strip() != "---":
        return None
    for i in range(1, len(lines)):
        if lines[i].strip() == "---":
            data = yaml.safe_load("".join(lines[1:i])) or {}
            if not isinstance(data, dict):
                return None
            return data, "".join(lines[i + 1 :])
    return None


def as_iso(value) -> str:
    """A front-matter date as YYYY-MM-DD, or "" when it is not one.

    YAML reads an unquoted 2026-11-15 as a date and a quoted one as a string;
    both are accepted.
    """
    if isinstance(value, datetime):
        return value.date().isoformat()
    if isinstance(value, date):
        return value.isoformat()
    text = str(value or "").strip()
    return text if ISO_DATE.match(text) else ""


def text_of(value) -> str:
    return str(value).strip() if value is not None else ""


def load_config(site: Path) -> dict | None:
    cfg_path = site / "_config.yml"
    if not cfg_path.is_file():
        return None
    cfg = yaml.safe_load(cfg_path.read_text(encoding="utf-8")) or {}
    block = ((cfg.get("cms") or {}).get("past_events")) if isinstance(cfg, dict) else None
    if not block:
        return None
    if not isinstance(block, dict):
        raise SystemExit("cms.past_events in _config.yml must be a mapping")
    missing = [k for k in REQUIRED_KEYS if not text_of(block.get(k))]
    if missing:
        raise SystemExit("cms.past_events in _config.yml is missing: " + ", ".join(missing))
    out = {k: text_of(block.get(k)).strip("/") for k in ("events_folder", "media_folder")}
    out["category"] = text_of(block["category"])
    out["link_label"] = text_of(block.get("link_label"))
    out["timezone"] = text_of(block.get("timezone")) or text_of(cfg.get("timezone")) or "UTC"
    return out


def site_today(tz_name: str, now: datetime | None = None) -> str:
    try:
        tz = ZoneInfo(tz_name)
    except (ZoneInfoNotFoundError, ValueError):
        tz = ZoneInfo("UTC")
    return (now or datetime.now(tz)).astimezone(tz).date().isoformat()


def normalize(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", text.lower()).strip()


def already_listed(event: dict, media: list[tuple[Path, dict]]) -> Path | None:
    """The media file that already records this appearance, or None."""
    start = as_iso(event.get("start_date"))
    end = as_iso(event.get("end_date")) or start
    url = text_of(event.get("event_url"))
    name = normalize(text_of(event.get("title")))
    for path, item in media:
        when = as_iso(item.get("sort_date"))
        if not when or not (start <= when <= end):
            continue
        if url and text_of(item.get("article_url")) == url:
            return path
        if name and (name in normalize(text_of(item.get("title"))) or name in normalize(text_of(item.get("source")))):
            return path
    return None


def media_file_name(event_path: Path, start: str, taken: set[str]) -> str:
    """A new media file name: the event's slug without its date prefix, with
    the year added when the slug does not already carry it, made unique.

    The file name is the item's public /media/<slug>/ address, and Jekyll
    reads a leading YYYY-MM-DD- off a collection file name, so the date
    prefix the events collection uses is not kept.
    """
    stem = DATE_PREFIX.sub("", event_path.stem) or "event"
    year = start[:4]
    if year and year not in stem.split("-"):
        stem = f"{stem}-{year}"
    candidate, n = stem, 2
    while f"{candidate}.md" in taken:
        candidate, n = f"{stem}-{n}", n + 1
    return f"{candidate}.md"


def media_item(event: dict, cfg: dict) -> dict:
    url = text_of(event.get("event_url"))
    source = ", ".join(p for p in (text_of(event.get("org")), text_of(event.get("location"))) if p)
    item: dict = {
        # Shown only when the event was shown AND names her session. A blank
        # session means she was listed as attending, which is no talk to
        # claim; the item arrives hidden for an editor to confirm she spoke.
        "published": event.get("published") is not False and bool(text_of(event.get("session"))),
        "category": cfg["category"],
        "title": text_of(event.get("title")),
        "sort_date": as_iso(event.get("start_date")),
        "source": source,
    }
    if url:
        item["article_url"] = url
        if cfg["link_label"]:
            item["link_label"] = cfg["link_label"]
    return item


def render(item: dict) -> str:
    body = yaml.safe_dump(item, sort_keys=False, allow_unicode=True, default_flow_style=False, width=1_000_000)
    return f"---\n{body}---\n"


def retire(site: Path, cfg: dict, today: str, skip: set[str]) -> list[str]:
    events_dir = site / cfg["events_folder"]
    media_dir = site / cfg["media_folder"]
    if not events_dir.is_dir():
        return []
    media: list[tuple[Path, dict]] = []
    if media_dir.is_dir():
        for p in sorted(media_dir.glob("*.md")):
            parsed = read_front_matter(p.read_text(encoding="utf-8"))
            if parsed:
                media.append((p, parsed[0]))
    taken = {p.name for p, _ in media}
    done: list[str] = []
    for path in sorted(events_dir.glob("*.md")):
        if path.stem in skip:
            print(f"skip {path.name}: an open pull request is changing it")
            continue
        parsed = read_front_matter(path.read_text(encoding="utf-8"))
        if not parsed:
            print(f"skip {path.name}: no front matter")
            continue
        event = parsed[0]
        start = as_iso(event.get("start_date"))
        end = as_iso(event.get("end_date")) or start
        if not start:
            print(f"skip {path.name}: no YYYY-MM-DD start date")
            continue
        if end >= today:
            continue
        dup = already_listed(event, media)
        if dup:
            path.unlink()
            done.append(f"{path.name}: removed; already listed as {dup.name}")
            continue
        media_dir.mkdir(parents=True, exist_ok=True)
        name = media_file_name(path, start, taken)
        item = media_item(event, cfg)
        target = media_dir / name
        target.write_text(render(item), encoding="utf-8")
        taken.add(name)
        media.append((target, item))
        path.unlink()
        done.append(f"{path.name}: moved to {cfg['media_folder']}/{name}")
    return done


def write_output(key: str, value: str) -> None:
    out = os.environ.get("GITHUB_OUTPUT")
    if out:
        with open(out, "a", encoding="utf-8") as f:
            f.write(f"{key}={value}\n")


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[1])
    ap.add_argument("--site", default=".", help="site root (default: current directory)")
    ap.add_argument("--today", help="YYYY-MM-DD; default: today in the site's time zone")
    args = ap.parse_args(argv)
    site = Path(args.site)
    cfg = load_config(site)
    if cfg is None:
        print("No cms.past_events in _config.yml; nothing to do.")
        write_output("changed", "false")
        write_output("count", "0")
        return 0
    if args.today and not ISO_DATE.match(args.today):
        raise SystemExit("--today must be YYYY-MM-DD")
    today = args.today or site_today(cfg["timezone"])
    skip = {s.strip() for s in os.environ.get("SKIP_SLUGS", "").splitlines() if s.strip()}
    print(f"Moving events that ended before {today} …")
    done = retire(site, cfg, today, skip)
    for line in done:
        print(line)
    write_output("changed", "true" if done else "false")
    write_output("count", str(len(done)))
    # The events collection's Decap name, for the PR branch: its folder
    # without the leading underscore. Constrained to a safe branch segment.
    collection = re.sub(r"[^A-Za-z0-9_-]", "-", cfg["events_folder"].split("/")[-1].lstrip("_")) or "events"
    write_output("collection", collection)
    write_output("events_folder", cfg["events_folder"])
    write_output("media_folder", cfg["media_folder"])
    return 0


if __name__ == "__main__":
    sys.exit(main())

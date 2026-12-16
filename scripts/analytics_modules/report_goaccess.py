"""report: goaccess. Nightly GoAccess reports, one per window and segment.

    python3 -m analytics_modules.report_goaccess feed \\
        --source archive|logs --in DIR --out FEED --first-day D --last-day D
    python3 -m analytics_modules.report_goaccess build \\
        --feed FEED --out OUT --last-day D --window 7 --window 30 ... \\
        [--source archive|logs] [--sandbox | --goaccess /usr/bin/goaccess]
    python3 -m analytics_modules.report_goaccess image
    python3 -m analytics_modules.report_goaccess pull [--archive FILE]

`feed` reads a day range from the scrambled archive (archive/scrambled-ips/v1
layout: YYYY/MM/YYYY-MM-DD.jsonl.gz) or from downloaded raw log folders
(logs/<YYYY-MM-DD>/..., as the rollup job lays them out). Raw records are
scrambled first with a salt made for this run alone (scramble.scrub), so no
real address reaches a report even without the archive. Each day's records
are sorted into segments (segments.py) and written as
FEED/<segment>/<YYYY-MM-DD>.jsonl, one GoAccess-readable JSON object a line.

`build` runs GoAccess once per window and segment over that window's day
files and writes OUT/<N>d-<segment>.json in the neutral shape
(report_schema.py), GoAccess's own HTML report as OUT/<N>d-<segment>.html for
download, and OUT/index.json. A segment with no records gets an empty report
without running GoAccess. Five of GoAccess's panels are turned off
(IGNORED_PANELS): HOSTS (the scrambled addresses), REFERRERS (full referring
URLs, which can name one person's page or search), and three this log format
leaves empty (REMOTE_USER, KEYPHRASES, GEO_LOCATION). Referring sites, by domain, stay on.

`--sandbox` runs GoAccess from the image that goaccess/Dockerfile pins by tag
and digest (Dependabot's docker ecosystem keeps it current, after the 7-day
cooldown in .github/dependabot.yml), in a container with no network, no
capabilities, a read-only root, the feed mounted read-only and one empty
scratch folder to write to. GoAccess parses text that anyone on the internet
can put in a request, so the job gives it nothing else to reach. `image`
prints that pinned reference; `pull` makes it present. With `--archive` (a
file the workflow keeps in actions/cache, keyed by the digest) it loads the
image from there and asks Docker Hub only when that file is missing or holds
anything but the pinned digest, then saves what it pulled. A pull Docker Hub
refuses is retried with no stored registry login (an empty DOCKER_CONFIG: a
runner can carry a Docker Hub login the registry rejects, while the image is
public), in up to three rounds that back off. Either way the image is named by
digest, so the bytes are the pinned ones or the step fails. `--goaccess` runs
a local binary instead, for development.

Output names counts only, never a path, address, user agent or referrer.
"""

from __future__ import annotations

import argparse
import datetime as dt
import gzip
import json
import os
import re
import secrets
import subprocess  # nosec B404  # runs GoAccess with an argument list, no shell
import sys
import tempfile
import time
import urllib.parse
from collections import Counter
from dataclasses import dataclass
from pathlib import Path

from analytics_rollup.rollup import iter_log_files, iter_records

from analytics_modules import report_schema
from analytics_modules.scramble import SALT_BYTES, scrub
from analytics_modules.segments import ALL, SEGMENTS, classify

ENGINE = "goaccess"
ROWS = 25
GOACCESS_MAX_ITEMS = 50
# The GoAccess fields read from each feed line. CloudFront's own field names,
# so a feed line is also a valid (scrambled) log record.
LOG_FORMAT = (
    '{"date":"%d","time":"%t","c-ip":"%h","cs-method":"%m","cs-uri-stem":"%U",'
    '"sc-status":"%s","cs(Referer)":"%R","cs(User-Agent)":"%u","x-host-header":"%v",'
    '"sc-content-type":"%M"}'
)
IGNORED_PANELS = ("HOSTS", "REFERRERS", "REMOTE_USER", "KEYPHRASES", "GEO_LOCATION")
# GoAccess JSON key -> (neutral id, title). Order is the page's order.
PANELS = (
    ("requests", "pages", "Pages"),
    ("not_found", "not_found", "Not found (404)"),
    ("referring_sites", "referring_sites", "Referring sites"),
    ("browsers", "browsers", "Browsers"),
    ("os", "systems", "Operating systems"),
    ("status_codes", "status_codes", "Response codes"),
    ("static_requests", "files", "Images, scripts and other files"),
    ("mime_type", "content_types", "Content types"),
    ("vhosts", "hosts", "Site hosts"),
    ("visit_time", "hours", "Hour of the day (UTC)"),
)
_VERSION_RE = re.compile(r"GoAccess - (\d+(?:\.\d+)+)")


def _day(value: str) -> dt.date:
    try:
        return dt.date.fromisoformat(value)
    except ValueError:
        raise argparse.ArgumentTypeError("dates are YYYY-MM-DD") from None


def _days(first: dt.date, last: dt.date) -> list[str]:
    out, d = [], first
    while d <= last:
        out.append(d.isoformat())
        d += dt.timedelta(days=1)
    return out


# ── feed ────────────────────────────────────────────────────────────────────


def feed_line(record: dict) -> str:
    """A GoAccess line: the user agent and referrer decoded (CloudFront URL-encodes them)."""
    row = dict(record)
    for field in ("cs(User-Agent)", "cs(Referer)"):
        row[field] = urllib.parse.unquote(row.get(field) or "-")
    return json.dumps(row, separators=(",", ":"), ensure_ascii=False)


def _archive_records(src: Path, day: str):
    path = src / day[:4] / day[5:7] / f"{day}.jsonl.gz"
    if not path.is_file():
        return None
    records = []
    with gzip.open(path, "rt", encoding="utf-8", errors="replace") as fh:
        for line in fh:
            try:
                item = json.loads(line)
            except ValueError:
                continue
            if isinstance(item, dict):
                records.append(item)
    return records


def _log_records(src: Path, day: str, salt: bytes):
    nxt = (dt.date.fromisoformat(day) + dt.timedelta(days=1)).isoformat()
    files = [f for folder in (day, nxt) if (src / folder).is_dir() for f in iter_log_files(src / folder)]
    if not files:
        return None
    records = [scrub(r, salt) for f in files for r in iter_records(f) if r.get("date") == day]
    return records or None  # the next day's folder alone holds none of this day


def write_feed(source: str, src: Path, out: Path, first: dt.date, last: dt.date) -> Counter:
    salt = secrets.token_bytes(SALT_BYTES)  # raw logs only; never written anywhere
    totals: Counter = Counter()
    for day in _days(first, last):
        records = _archive_records(src, day) if source == "archive" else _log_records(src, day, salt)
        if records is None:
            continue
        totals["days"] += 1
        lines: dict[str, list[str]] = {s: [] for s in SEGMENTS}
        for segment, record in classify(records):
            lines[segment].append(feed_line(record))
        for segment, rows in lines.items():
            if not rows:
                continue
            path = out / segment / f"{day}.jsonl"
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("\n".join(rows) + "\n", encoding="utf-8")
            totals[segment] += len(rows)
    return totals


# ── build ───────────────────────────────────────────────────────────────────


def _dig(value, *keys):
    """value[k1][k2]..., or None where a step is not a dict. GoAccess output is untrusted."""
    for key in keys:
        if not isinstance(value, dict):
            return None
        value = value.get(key)
    return value


def _int(value) -> int:
    return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else 0


def _count(entry: dict, key: str) -> int:
    return _int(_dig(entry, key, "count"))


def convert_panel(items: list, title: str, panel_id: str) -> dict:
    rows = []
    for item in items if isinstance(items, list) else []:
        if not isinstance(item, dict) or not isinstance(item.get("data"), str):
            continue
        label = item["data"][:MAX_LABEL]
        method = item.get("method")
        if isinstance(method, str) and method not in ("", "GET", "---"):
            label = f"{method} {label}"  # GoAccess keeps POST / apart from GET /
        rows.append({"label": label, "hits": _count(item, "hits"), "visitors": _count(item, "visitors")})
    if panel_id == "hours":
        rows.sort(key=lambda r: r["label"])
    else:
        rows.sort(key=lambda r: (-r["hits"], r["label"]))
        rows = rows[:ROWS]
    return {"id": panel_id, "title": title, "rows": rows}


def days_panel(files: list[Path]) -> dict:
    """Requests and visitors per day, from the feed files (GoAccess caps its own panel)."""
    hits: Counter = Counter()
    visitors: dict[str, set] = {}
    for path in files:
        day = path.stem
        seen = visitors.setdefault(day, set())
        for line in path.read_text(encoding="utf-8").splitlines():
            try:
                r = json.loads(line)
            except ValueError:
                continue
            hits[day] += 1
            seen.add((r.get("c-ip"), r.get("cs(User-Agent)")))
    rows = [{"label": day, "hits": hits[day], "visitors": len(visitors[day])} for day in sorted(visitors)]
    return {"id": "days", "title": "Days", "rows": rows}


def convert(data: dict, window_days: int, segment: str, first_day: str, last_day: str, days: dict) -> dict:
    """GoAccess's JSON output -> the neutral report."""
    report = report_schema.empty_report(ENGINE, window_days, segment, first_day, last_day)
    report["days_with_data"] = len(days["rows"])
    report["totals"] = {
        "requests": _int(_dig(data, "general", "total_requests")),
        "visitors": _int(_dig(data, "general", "unique_visitors")),
        "not_found": _int(_dig(data, "not_found", "metadata", "hits", "total", "value")),
    }
    panels = [days]
    for key, panel_id, title in PANELS:
        panel = data.get(key)
        if isinstance(panel, dict):
            panels.append(convert_panel(panel.get("data"), title, panel_id))
    report["panels"] = panels
    return report


DOCKERFILE = Path(__file__).with_name("goaccess") / "Dockerfile"
# <name>[:<tag>]@sha256:<digest>. A digest is required: a tag alone can be
# moved to other contents.
_IMAGE_RE = re.compile(r"^[a-z0-9][a-z0-9._/-]*(?::[A-Za-z0-9._-]{1,128})?@sha256:[0-9a-f]{64}$")
# Sizes past these are not a GoAccess report of this site's logs.
MAX_JSON_BYTES = 64_000_000
MAX_HTML_BYTES = 32_000_000
MAX_LABEL = 300
SANDBOX_FLAGS = (
    "--rm",
    "--pull=never",
    "--network=none",
    "--read-only",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--pids-limit=64",
    "--memory=2g",
    "--memory-swap=2g",
    "--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=64m",
)


def image_from_dockerfile(path: Path = DOCKERFILE) -> str:
    """The one `FROM <image>:<tag>@sha256:<digest>` reference in the Dockerfile."""
    refs = []
    for line in path.read_text(encoding="utf-8").splitlines():
        words = line.split()
        if words[:1] == ["FROM"]:
            refs.append(words[1] if len(words) == 2 else "")
    if len(refs) != 1 or not _IMAGE_RE.match(refs[0]):
        raise ValueError(f"{path.name} needs exactly one line FROM <image>:<tag>@sha256:<digest>")
    return refs[0]


def _bind(src: Path, dst: str, readonly: bool) -> str:
    src = src.resolve()
    if "," in str(src) or "=" in str(src):
        raise ValueError("a sandbox folder path cannot hold , or =")
    return f"--mount=type=bind,src={src},dst={dst}" + (",readonly" if readonly else "")


@dataclass(frozen=True)
class GoAccess:
    """How to start GoAccess: a local binary, or the pinned image in a sandbox."""

    binary: str = "goaccess"
    image: str | None = None

    def command(self, args: list[str], mounts: tuple[str, ...] = ()) -> list[str]:
        if self.image is None:
            return [self.binary, *args]
        user = f"--user={os.getuid()}:{os.getgid()}"
        return ["docker", "run", *SANDBOX_FLAGS, user, *mounts, self.image, *args]

    def version(self) -> str:
        try:
            out = subprocess.run(self.command(["--version"]), capture_output=True, text=True, check=False)  # nosec B603
        except OSError:
            return "unknown"
        m = _VERSION_RE.search(out.stdout or "")
        return m.group(1) if m else "unknown"

    def run(self, files: list[Path], feed: Path, title: str) -> tuple[dict, bytes]:
        """GoAccess over FILES (all under FEED): its JSON output and its HTML report."""
        with tempfile.TemporaryDirectory(prefix="goaccess-") as tmp:
            scratch = Path(tmp)
            if self.image is None:
                inputs, out_dir, mounts = [str(f) for f in files], str(scratch), ()
            else:
                feed = feed.resolve()
                inputs = [f"/feed/{f.resolve().relative_to(feed).as_posix()}" for f in files]
                out_dir = "/out"
                mounts = (_bind(feed, "/feed", True), _bind(scratch, "/out", False))
            args = [
                *inputs,
                f"--log-format={LOG_FORMAT}",
                "--date-format=%Y-%m-%d",
                "--time-format=%T",
                "--no-global-config",
                f"--max-items={GOACCESS_MAX_ITEMS}",
                f"--html-report-title={title}",
                *[f"--ignore-panel={p}" for p in IGNORED_PANELS],
                "-o", f"{out_dir}/report.json",
                "-o", f"{out_dir}/report.html",
            ]  # fmt: skip
            done = subprocess.run(self.command(args, mounts), capture_output=True, text=True, check=False)  # nosec B603
            if done.returncode != 0:
                # Its stderr can quote a log line; say only that it failed.
                raise RuntimeError(f"GoAccess exited {done.returncode}")
            data = _read_output(scratch / "report.json", MAX_JSON_BYTES)
            html = _read_output(scratch / "report.html", MAX_HTML_BYTES)
        try:
            parsed = json.loads(data.decode("utf-8"))
        except ValueError:
            raise RuntimeError("GoAccess wrote JSON that does not parse") from None
        if not isinstance(parsed, dict):
            raise RuntimeError("GoAccess wrote JSON that is not an object")  # noqa: TRY004  # build() reports RuntimeError
        return parsed, html


def _read_output(path: Path, limit: int) -> bytes:
    """A file GoAccess wrote, refused if it is a link, missing or too big."""
    if path.is_symlink() or not path.is_file():
        raise RuntimeError(f"GoAccess wrote no {path.suffix[1:]} report")
    if path.stat().st_size > limit:
        raise RuntimeError(f"GoAccess's {path.suffix[1:]} report is too big")
    return path.read_bytes()


def build(feed: Path, out: Path, last_day: dt.date, windows: list[int], source: str, goaccess: GoAccess, now: str) -> dict:
    out.mkdir(parents=True, exist_ok=True)
    version = goaccess.version()
    index = {
        "version": report_schema.VERSION,
        "engine": ENGINE,
        "engine_version": version,
        "generated_at": now,
        "source": source,
        "last_day": last_day.isoformat(),
        "windows": sorted(set(windows)),
        "segments": [*SEGMENTS, ALL],
        "reports": {},
    }
    for window in index["windows"]:
        first = last_day - dt.timedelta(days=window - 1)
        wanted = set(_days(first, last_day))
        day_panels = {}
        segment_files = {}
        for segment in SEGMENTS:
            files = sorted(p for p in (feed / segment).glob("*.jsonl") if p.stem in wanted) if (feed / segment).is_dir() else []
            segment_files[segment] = files
            day_panels[segment] = days_panel(files)
        segment_files[ALL] = sorted((f for s in SEGMENTS for f in segment_files[s]), key=lambda p: (p.stem, p.parent.name))
        day_panels[ALL] = days_panel(segment_files[ALL])
        for segment in index["segments"]:
            name = report_schema.report_name(window, segment)
            files = segment_files[segment]
            entry = {"json": f"{name}.json", "download": None}
            if files:
                title = f"{report_schema.SEGMENT_TITLES[segment]}, last {window} days to {last_day.isoformat()}"
                data, html = goaccess.run(files, feed, title)
                (out / f"{name}.html").write_bytes(html)
                report = convert(data, window, segment, first.isoformat(), last_day.isoformat(), day_panels[segment])
                report["engine_version"] = version
                entry["download"] = f"{name}.html"
            else:
                report = report_schema.empty_report(ENGINE, window, segment, first.isoformat(), last_day.isoformat())
                report["engine_version"] = version
            (out / f"{name}.json").write_text(json.dumps(report, separators=(",", ":")), encoding="utf-8")
            entry["requests"] = report["totals"]["requests"]
            entry["visitors"] = report["totals"]["visitors"]
            index["reports"][name] = entry
    (out / "index.json").write_text(json.dumps(index, separators=(",", ":")), encoding="utf-8")
    return index


def cmd_feed(args) -> int:
    totals = write_feed(args.source, args.input, args.out, args.first_day, args.last_day)
    counts = ", ".join(f"{totals[s]} {s}" for s in SEGMENTS)
    print(f"report: {totals['days']} days read ({counts} records)")
    return 0


def cmd_build(args) -> int:
    now = args.now or dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    try:
        engine = GoAccess(image=image_from_dockerfile()) if args.sandbox else GoAccess(binary=args.goaccess)
        index = build(args.feed, args.out, args.last_day, args.window, args.source, engine, now)
    except (RuntimeError, OSError, ValueError) as err:
        print(f"report: {err}", file=sys.stderr)
        return 1
    made = sum(1 for e in index["reports"].values() if e["download"])
    print(f"report: GoAccess {index['engine_version']}, {len(index['reports'])} reports ({made} with data)")
    return 0


def cmd_image(args) -> int:
    try:
        print(image_from_dockerfile())
    except (OSError, ValueError) as err:
        print(f"report: {err}", file=sys.stderr)
        return 1
    return 0


# Seconds to wait before each round of pulls. A round tries the runner's
# stored registry login, then none. Docker Hub refusals come in bursts (a
# rejected login, then 429s on the token endpoint), so later rounds wait.
PULL_BACKOFF = (0, 20, 60)


def _quiet(run, cmd: list[str], **kwargs) -> subprocess.CompletedProcess:
    return run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, check=False, **kwargs)  # nosec B603


def load_archive(image: str, archive: Path, run=subprocess.run) -> bool:
    """Load `archive` (a `docker save` of `image`) and confirm it is the pinned image.

    Docker resolves `name:tag@sha256:...` only against content whose digest
    matches, so an archive holding anything else fails and the caller pulls
    instead. The check creates (and removes) a container rather than only
    inspecting the name: `docker load` can succeed on an archive with a
    missing or damaged layer, and the name still resolves, but the image
    cannot run."""
    if not archive.is_file():
        return False
    if _quiet(run, ["docker", "load", "--quiet", "--input", str(archive)]).returncode == 0:
        created = run(["docker", "create", "--pull=never", "--entrypoint=/goaccess-cache-check", image], stdout=subprocess.PIPE,  # nosec B603
                      stderr=subprocess.DEVNULL, check=False)
        container = (created.stdout or b"").decode("ascii", "replace").strip()
        if container:
            _quiet(run, ["docker", "rm", "--force", container])
        if created.returncode == 0:
            return True
    print("::notice::report: the cached image is missing, damaged or not the pinned one; pulling instead")
    return False


def save_archive(image: str, archive: Path, run=subprocess.run) -> bool:
    """Write the pulled `image` to `archive` for the next run's cache.

    Saved by its tag, not its digest: an archive saved by digest loads as an
    unnamed image that the pinned reference no longer finds."""
    name = image.split("@", 1)[0]
    archive.parent.mkdir(parents=True, exist_ok=True)
    if _quiet(run, ["docker", "tag", image, name]).returncode == 0 and \
            _quiet(run, ["docker", "save", "--output", str(archive), name]).returncode == 0:
        return True
    archive.unlink(missing_ok=True)
    print("::warning::report: could not save the image for the cache; the next run pulls again")
    return False


def pull_image(image: str, run=subprocess.run, sleep=time.sleep) -> bool:
    """Pull `image` by digest, in rounds: the stored registry login, then none.

    The runner's stored Docker Hub login is sometimes refused although the
    image is public, so each round retries with an empty DOCKER_CONFIG."""
    result = None
    for wait in PULL_BACKOFF:
        if wait:
            print(f"::notice::report: the image pull was refused; trying again in {wait}s")
            sleep(wait)
        cmd = ["docker", "pull", "--quiet", image]
        if (result := _quiet(run, cmd)).returncode == 0:
            return True
        with tempfile.TemporaryDirectory() as empty:
            if (result := _quiet(run, cmd, env={**os.environ, "DOCKER_CONFIG": empty})).returncode == 0:
                return True
    reason = (result.stderr or b"").decode("utf-8", "replace").strip().splitlines()
    print(f"report: docker pull failed: {reason[-1] if reason else 'no reason given'}", file=sys.stderr)
    return False


def fetch_image(image: str, archive: Path | None = None, run=subprocess.run, sleep=time.sleep) -> str | None:
    """Make the pinned `image` present: from `archive` if it holds it, else a pull.

    Returns "cache" or "pull", or None when neither worked. After a pull the
    image is saved to `archive`, so Docker Hub is asked once per digest, not
    once per run."""
    if archive is not None and load_archive(image, archive, run):
        return "cache"
    if not pull_image(image, run, sleep):
        return None
    if archive is not None:
        save_archive(image, archive, run)
    return "pull"


def cmd_pull(args) -> int:
    try:
        image = image_from_dockerfile()
    except (OSError, ValueError) as err:
        print(f"report: {err}", file=sys.stderr)
        return 1
    how = fetch_image(image, Path(args.archive) if args.archive else None)
    if how is None:
        return 1
    print(f"{'Loaded' if how == 'cache' else 'Pulled'} {image.split('@', 1)[0]}{' from the cache' if how == 'cache' else ''}")
    return 0


def _window(value: str) -> int:
    try:
        n = int(value)
    except ValueError:
        n = 0
    if not 1 <= n <= 999:
        raise argparse.ArgumentTypeError("a window is 1 to 999 days")
    return n


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="analytics_modules.report_goaccess")
    sub = parser.add_subparsers(dest="command", required=True)
    f = sub.add_parser("feed")
    f.add_argument("--source", choices=("archive", "logs"), required=True)
    f.add_argument("--in", dest="input", type=Path, required=True)
    f.add_argument("--out", type=Path, required=True)
    f.add_argument("--first-day", type=_day, required=True)
    f.add_argument("--last-day", type=_day, required=True)
    f.set_defaults(func=cmd_feed)
    b = sub.add_parser("build")
    b.add_argument("--feed", type=Path, required=True)
    b.add_argument("--out", type=Path, required=True)
    b.add_argument("--last-day", type=_day, required=True)
    b.add_argument("--window", type=_window, action="append", required=True)
    b.add_argument("--source", choices=("archive", "logs"), default="logs")
    engine = b.add_mutually_exclusive_group()
    engine.add_argument("--sandbox", action="store_true", help="run the pinned image (see goaccess/Dockerfile)")
    engine.add_argument("--goaccess", default="goaccess", help="a local GoAccess binary")
    b.add_argument("--now", help="generated_at, for tests")
    b.set_defaults(func=cmd_build)
    i = sub.add_parser("image")
    i.set_defaults(func=cmd_image)
    p = sub.add_parser("pull")
    p.add_argument("--archive", help="a docker save of the image: loaded if it holds the pinned one, written after a pull")
    p.set_defaults(func=cmd_pull)
    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())

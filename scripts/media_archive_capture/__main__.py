"""Save a private PDF copy of each media item that links somewhere and has none.

    PYTHONPATH=.cms-platform/scripts python3 -m media_archive_capture settings --site .
    PYTHONPATH=.cms-platform/scripts python3 -m media_archive_capture run --site . --repo OWNER/NAME

`settings` reads `cms.pdf_archive` from `_config.yml` and writes enabled=true|false
and region to $GITHUB_OUTPUT. `run` (called by publish-scheduled-posts.yml's
pdf-archive job, with the capture role's AWS credentials in the environment, a
GitHub token that can write the status branch in MEDIA_ARCHIVE_GITHUB_TOKEN, and
one that can write issues in MEDIA_ARCHIVE_ISSUES_TOKEN):

1. reads the status file from `persistent/media-archive`;
2. lists the media items (real YAML parse) with an http(s) `article_url` and no
   `pdf_archive_file`, hidden ones included, skipping slugs in SKIP_SLUGS (an
   open `cms/` pull request is changing them), items whose download switch is
   already on, and items the status file says to wait on or stop;
3. captures up to `limit` (25) of them, newest first, uploads each without
   replacing anything, and sets the two front matter lines;
4. writes the status file and keeps the one "stopped" issue current.

The repository and its logs are public, so the log carries counts and fixed
messages only: never a title, a URL or page text.

Writes changed, count, collection, media_folder and followup_ok to $GITHUB_OUTPUT.
Exit 1 when the settings or the status file cannot be read (nothing is tried).
"""

from __future__ import annotations

import argparse
import os
import re
import sys
import time
from collections import Counter
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path

import yaml

from media_discovery.config import ConfigError, PersonConfig, load_config
from media_discovery.github_api import GitHub, GitHubError
from past_events.retire_past_events import site_today, text_of

from . import capture as capture_mod
from . import report, status
from .items import (EditError, MediaItem, Settings, SettingsError, add_archive_fields,
                    load_settings, needs_copy, object_base, read_items)
from .upload import s3_client, upload

BUDGET_SECONDS = 30 * 60
ISO_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


@dataclass
class Deps:
    github: object
    issues: object
    s3: object
    printer: object
    fetch: object = capture_mod.fetch_raw
    clock: object = time.monotonic
    gate: object = field(default_factory=capture_mod.ArchiveGate)


@dataclass
class Outcome:
    counts: Counter = field(default_factory=Counter)
    edited: list[Path] = field(default_factory=list)
    problems: list[str] = field(default_factory=list)


def load_person(site: Path) -> PersonConfig | None:
    """The person's name forms from the site's media-discovery config, if any."""
    path = site / ".github" / "media-discovery.yml"
    if not path.is_file():
        return None
    try:
        return load_config(path.read_text(encoding="utf-8")).person
    except (ConfigError, OSError, UnicodeDecodeError):
        print("::warning::.github/media-discovery.yml could not be read; "
              "copies are checked against item titles only, and items in "
              "name_required_categories pass only on an archive capture from on or "
              "before their date")
        return None


def site_admin(site: Path, folder: str) -> tuple[str, str]:
    """(/admin URL or "", the media collection's name in /admin)."""
    cfg = yaml.safe_load((site / "_config.yml").read_text(encoding="utf-8")) or {}
    cms = cfg.get("cms") if isinstance(cfg.get("cms"), dict) else {}
    origin = text_of(cms.get("admin_origin")) or text_of(cfg.get("url"))
    admin = origin.rstrip("/") + "/admin/" if origin.startswith("https://") else ""
    name = folder.split("/")[-1].lstrip("_") or "media"
    seam = site / "admin" / "collections.site.yml"
    try:
        doc = yaml.safe_load(seam.read_text(encoding="utf-8")) if seam.is_file() else None
    except (yaml.YAMLError, OSError, UnicodeDecodeError):
        doc = None
    entries = doc.get("collections") if isinstance(doc, dict) else None
    for entry in entries if isinstance(entries, list) else []:
        if isinstance(entry, dict) and text_of(entry.get("folder")).strip("/") == folder:
            name = text_of(entry.get("name")) or name
            break
    return admin, name


def _order(items: list[MediaItem], doc: dict) -> list[MediaItem]:
    """Unlanded saved copies first (no capture needed), then items never tried,
    then retries; newest first within each."""
    ranked = sorted(items, key=lambda it: it.slug)
    ranked.sort(key=lambda it: it.sort_date, reverse=True)

    def group(it: MediaItem) -> int:
        if status.saved_file(doc, it.slug):
            return 0
        return 1 if status.never_tried(doc, it.slug) else 2

    ranked.sort(key=group)
    return ranked


def _apply(item: MediaItem, name: str, out: Outcome) -> bool:
    try:
        text = item.path.read_text(encoding="utf-8")
        item.path.write_text(add_archive_fields(text, name), encoding="utf-8")
    except (EditError, OSError, UnicodeDecodeError):
        out.counts["edit_failed"] += 1
        out.problems.append("edit")
        return False
    out.edited.append(item.path)
    return True


def _write_status(deps: Deps, repo: str, doc: dict, sha: str | None, today: date,
                  out: Outcome) -> tuple[str | None, bool]:
    """Write the status file. Returns the new blob sha and whether changes are
    still unwritten. A failed write is one "status" problem however often it
    is retried, and the end of the run tries again."""
    try:
        deps.github.ensure_branch(repo, status.STATUS_BRANCH)
        new_sha = deps.github.write_json(repo, status.STATUS_BRANCH, status.STATUS_PATH, doc, sha,
                                         f"Record PDF copy status ({today.isoformat()})")
        if "status" in out.problems:
            out.problems.remove("status")
        return new_sha, False
    except GitHubError:
        if "status" not in out.problems:
            out.problems.append("status")
        return sha, True


def _progress(n: int, what: str, seconds: float) -> None:
    """One line per tried item, by number only: the log names no title or URL."""
    print(f"Item {n}: {what} ({seconds:.0f}s)", flush=True)


def run(site: Path, repo: str, settings: Settings, today: date, skip: set[str],
        deps: Deps, budget_seconds: float = BUDGET_SECONDS) -> Outcome:
    out = Outcome()
    raw_doc, sha = deps.github.read_json(repo, status.STATUS_BRANCH, status.STATUS_PATH)
    if raw_doc is None and sha is not None:
        raise status.StatusError("the capture status file is not JSON")
    doc = status.validate(raw_doc)
    doc_changed = False

    items = read_items(site / settings.media_folder)
    for item in items:
        if item.archive_file and status.note_landed(doc, item.slug, item.archive_file):
            doc_changed = True

    person = load_person(site)
    start = deps.clock()
    tried = 0
    upload_broken = False
    browser_broken = False
    out_of_time = False
    for item in _order([it for it in items if needs_copy(it)], doc):
        if item.slug in skip:
            out.counts["open_pull_request"] += 1
            continue
        if item.data.get("pdf_public") is True:
            # Ticked before any copy existed: adding a name now would publish
            # a third-party PDF nobody has looked at. A person decides.
            out.counts["download_switch_on"] += 1
            continue
        reuse = status.saved_file(doc, item.slug)
        if reuse:
            if _apply(item, reuse, out):
                out.counts["reused"] += 1
            continue
        if not status.may_try(doc, item.slug, today):
            rec = status.record(doc, item.slug) or {}
            out.counts["stopped" if rec.get("state") == "stopped" else "waiting"] += 1
            continue
        began = deps.clock()
        if (upload_broken or browser_broken or out_of_time or tried >= settings.limit
                or began - start >= budget_seconds):
            out.counts["later"] += 1
            continue
        tried += 1
        # The archive's waits end with the run's budget, not after it, and
        # one item gets ARCHIVE_ITEM_SECONDS of the archive at most.
        deps.gate.stop_after(budget_seconds - (began - start), capture_mod.ARCHIVE_ITEM_SECONDS)
        try:
            got = capture_mod.capture(item.url, item.title, item.source, today.isoformat(),
                                      person, deps.fetch, deps.printer, deps.gate,
                                      name_required=item.category in settings.name_required_categories,
                                      item_date=item.sort_date)
        except capture_mod.BrowserUnavailable:
            # A setup problem, not this item's: nothing is recorded against
            # it, and the rest wait for a fix (as with a refused upload).
            browser_broken = True
            out.counts["later"] += 1
            out.problems.append("browser")
            _progress(tried, "browser could not start", deps.clock() - began)
            continue
        except Exception:  # noqa: BLE001 - one item's failure never stops the run
            got = capture_mod.Capture(None, "error")
        if got.pdf is None and deps.gate.out_of_run_time:
            # The run's time ran out before the archive check finished: not a
            # full try, so nothing is recorded and the rest wait for the next run.
            _progress(tried, "out of time, left for later", deps.clock() - began)
            out_of_time = True
            out.counts["later"] += 1
            continue
        if (got.pdf is None and deps.gate.down
                and status.note_deferred(doc, item.slug, got.failure or "error", today)):
            # The archive stopped answering, so this item never had its archive
            # check: no attempt is charged, the deferral is recorded (with the
            # live page's failure, so /admin says why), and live pages are
            # still tried. The DEFERRAL_LIMIT-th in a row falls through and is
            # charged like any failure.
            doc_changed = True
            deferrals = status.record(doc, item.slug)["archive_deferrals"]
            _progress(tried, f"archive refusing, left for later (deferral {deferrals} in a row; "
                      f"{status.DEFERRAL_LIMIT} in a row is charged)", deps.clock() - began)
            out.counts["archive_busy"] += 1
            continue
        what = "copy made" if got.pdf is not None else (got.failure or "error")
        if got.pdf is None and deps.gate.down:
            what += f", charged: archive refusing {status.DEFERRAL_LIMIT} runs in a row"
            out.counts["archive_busy_charged"] += 1
        _progress(tried, what, deps.clock() - began)
        if got.pdf is None:
            state = status.note_failed(doc, item.slug, got.failure or "error", today)
            doc_changed = True
            out.counts[f"failed_{got.failure or 'error'}"] += 1
            if state == "stopped":
                out.counts["stopped_now"] += 1
            continue
        outcome, name = upload(deps.s3, settings.bucket, object_base(item.slug), today, got.pdf)
        if outcome == "taken":
            status.note_failed(doc, item.slug, "error", today)
            doc_changed = True
            out.counts["failed_name_taken"] += 1
            continue
        if name is None:
            # The archive itself refused: a setup problem, not this item's.
            # Nothing is recorded against the item; the rest wait for a fix.
            upload_broken = True
            out.counts["later"] += 1
            out.problems.append("upload")
            continue
        status.note_saved(doc, item.slug, name, today)
        doc_changed = True
        out.counts["saved_from_archive" if got.from_archive else "saved"] += 1
        _apply(item, name, out)
        # Recorded now, not at the end: a run cancelled or killed later still
        # leaves the copy on record, so the next run names it instead of
        # saving a second one (jodidaniel.com run 48015348293 uploaded
        # hlth-usa-2026.pdf, then hit its job limit with nothing recorded).
        sha, doc_changed = _write_status(deps, repo, doc, sha, today, out)

    if doc_changed:
        sha, doc_changed = _write_status(deps, repo, doc, sha, today, out)

    by_slug = {it.slug: it for it in items}
    admin, collection = site_admin(site, settings.media_folder)
    rows = []
    for slug, failure in status.stopped(doc).items():
        item = by_slug.get(slug)
        if item is not None and needs_copy(item):
            rows.append((item.title or slug, report.edit_link(admin, collection, slug), failure))
    try:
        out.counts[f"issue_{report.sync_issue(deps.issues, repo, rows)}"] += 1
    except GitHubError as err:
        # Its text is an HTTP status and an endpoint template, nothing else.
        print(f"The stopped-items issue: {err}")
        out.problems.append("issue")
    return out


MESSAGES = (
    ("saved", "Saved a new copy"),
    ("saved_from_archive", "Saved a copy from the Internet Archive"),
    ("reused", "Named a copy saved on an earlier run"),
    ("failed_blocked", "Not saved: the site turned away automated readers"),
    ("failed_paywall_or_sign_in", "Not saved: paywall or sign-in"),
    ("failed_not_found", "Not saved: page not found"),
    ("failed_too_short", "Not saved: too little text"),
    ("failed_name_not_found", "Not saved: neither the name nor the title found"),
    ("failed_error", "Not saved: error"),
    ("failed_name_taken", "Not saved: every file name for it is already in the archive"),
    ("stopped_now", "Stopped trying after the last attempt"),
    ("waiting", "Waiting for the next try"),
    ("stopped", "Stopped earlier"),
    ("later", "Left for a later run"),
    ("archive_busy", "Left for a later run: the Internet Archive was refusing requests"),
    ("archive_busy_charged", "Charged an attempt: the Internet Archive refused it "
     f"{status.DEFERRAL_LIMIT} runs in a row"),
    ("open_pull_request", "Skipped: an open pull request is changing the item"),
    ("download_switch_on", "Skipped: the download switch is already on"),
    ("edit_failed", "Could not set the file name on the item"),
)


def print_summary(out: Outcome) -> None:
    for key, text in MESSAGES:
        if out.counts.get(key):
            print(f"{text}: {out.counts[key]}")
    if out.counts.get("archive_busy"):
        # Not a failure (followup_ok stays true), but say so: an item left
        # this way DEFERRAL_LIMIT runs in a row is charged an attempt.
        print(f"::warning::The Internet Archive refused requests, so {out.counts['archive_busy']} "
              "item(s) were left for a later run without being charged an attempt. "
              f"An item the archive refuses {status.DEFERRAL_LIMIT} runs in a row is charged an "
              "attempt on the last of them.")
    for problem in sorted(set(out.problems)):
        print({
            "upload": "::error::The archive refused an upload; check the capture role and bucket.",
            "browser": ("::error::The headless browser could not start, so nothing was counted "
                        "against any item. Check that the Python playwright pin matches the "
                        "installed browser (e2e/package-lock.json)."),
            "status": "::error::Could not save the capture status file.",
            "issue": "::error::Could not update the stopped-items issue.",
            "edit": "::error::An item's front matter could not be edited safely.",
        }[problem])


def write_output(key: str, value: str) -> None:
    path = os.environ.get("GITHUB_OUTPUT")
    if path:
        with open(path, "a", encoding="utf-8") as f:
            f.write(f"{key}={value}\n")


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("command", choices=("settings", "run"))
    ap.add_argument("--site", default=".")
    ap.add_argument("--repo", default=os.environ.get("GITHUB_REPOSITORY", ""))
    ap.add_argument("--today", help="YYYY-MM-DD; default: today in the site's time zone")
    args = ap.parse_args(argv)
    site = Path(args.site)
    try:
        settings = load_settings(site)
    except SettingsError as exc:
        print(f"::error::{exc}")
        return 1
    if args.command == "settings":
        write_output("enabled", "true" if settings else "false")
        write_output("region", settings.region if settings else "")
        print("PDF copies are on for this site." if settings
              else "No cms.pdf_archive in _config.yml; PDF copies are off.")
        return 0

    write_output("changed", "false")
    if settings is None:
        print("No cms.pdf_archive in _config.yml; nothing to do.")
        return 0
    if args.today and not ISO_DATE.match(args.today):
        print("::error::--today must be YYYY-MM-DD")
        return 1
    today = date.fromisoformat(args.today or site_today(settings.timezone))
    token = os.environ.get("MEDIA_ARCHIVE_GITHUB_TOKEN", "")
    if not token:
        print("::error::MEDIA_ARCHIVE_GITHUB_TOKEN is not set")
        return 1
    issues_token = os.environ.get("MEDIA_ARCHIVE_ISSUES_TOKEN", "")
    if not issues_token:
        print("::error::MEDIA_ARCHIVE_ISSUES_TOKEN is not set")
        return 1
    skip = {s.strip() for s in os.environ.get("SKIP_SLUGS", "").splitlines() if s.strip()}
    with capture_mod.Printer() as printer:
        deps = Deps(github=GitHub(token), issues=GitHub(issues_token),
                    s3=s3_client(settings.region), printer=printer)
        try:
            out = run(site, args.repo, settings, today, skip, deps)
        except (status.StatusError, GitHubError):
            print("::error::Could not read the capture status file; nothing was tried.")
            return 1
    print_summary(out)
    collection = re.sub(r"[^A-Za-z0-9_-]", "-", settings.media_folder.split("/")[-1].lstrip("_")) or "media"
    write_output("changed", "true" if out.edited else "false")
    write_output("count", str(len(out.edited)))
    write_output("collection", collection)
    write_output("media_folder", settings.media_folder)
    write_output("followup_ok", "false" if out.problems else "true")
    return 0


if __name__ == "__main__":
    sys.exit(main())

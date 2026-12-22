"""The whole run with fakes: items, captures, uploads, the status file, the issue."""

import dataclasses
from datetime import date
from pathlib import Path

import pytest
import yaml
from mac_fixtures import (Clock, FakeFetch, FakeGitHub, FakePage, FakePrinter, FakeS3, article,
                          fake_gate, make_pdf)

from media_archive_capture import __main__ as cli
from media_archive_capture import capture as cap
from media_archive_capture.capture import Raw
from media_archive_capture.items import load_settings
from media_discovery.github_api import GitHubError

TODAY = date(2026, 12, 5)
CONFIG = """\
url: "https://site.example.com"
cms:
  admin_origin: https://admin.example.com
  pdf_archive:
    bucket: example-media-archive
"""
PERSON_YML = """\
person:
  names: [Pat Rivera]
  identity_markers: [Northwind]
"""


def make_site(tmp_path: Path, config: str = CONFIG) -> Path:
    (tmp_path / "_config.yml").write_text(config, encoding="utf-8")
    (tmp_path / ".github").mkdir()
    (tmp_path / ".github" / "media-discovery.yml").write_text(PERSON_YML, encoding="utf-8")
    (tmp_path / "_media").mkdir()
    (tmp_path / "admin").mkdir()
    (tmp_path / "admin" / "collections.site.yml").write_text(
        "collections:\n  - name: press\n    folder: _media\n", encoding="utf-8")
    return tmp_path


def add_item(root: Path, slug: str, url: str = "", sort_date: str = "2026-12-01", **extra) -> Path:
    front = {"title": f"Item {slug}", "sort_date": sort_date, "published": True}
    if url:
        front["article_url"] = url
    front.update(extra)
    path = root / "_media" / f"{slug}.md"
    path.write_text("---\n" + yaml.safe_dump(front, sort_keys=False) + "---\nBody.\n",
                    encoding="utf-8")
    return path


def front(path: Path) -> dict:
    return yaml.safe_load(path.read_text(encoding="utf-8").split("---\n")[1])


def url_for(slug: str) -> str:
    return f"https://news.example.com/{slug}"


GOOD = article("Pat Rivera of Northwind")


def deps(gh=None, s3=None, pages=None, fetch_routes=None, clock=None, issues=None):
    gh = gh or FakeGitHub()
    routes = {cap.CDX + "?*": Raw(200, "application/json", b"[]")}
    routes.update(fetch_routes or {})
    clock = clock or Clock()
    return cli.Deps(github=gh, issues=issues or gh, s3=s3 or FakeS3(),
                    printer=FakePrinter(pages if pages is not None else {}),
                    fetch=FakeFetch(routes), clock=clock, gate=fake_gate(Clock()))


def run(root, d, skip=(), today=TODAY, budget=1800):
    return cli.run(root, "owner/site", load_settings(root), today, set(skip), d, budget)


def test_a_new_item_is_saved_uploaded_and_named(tmp_path):
    root = make_site(tmp_path)
    path = add_item(root, "talk", url_for("talk"))
    gh, s3 = FakeGitHub(), FakeS3()
    d = deps(gh, s3, pages={url_for("talk"): FakePage(200, GOOD)},
             fetch_routes={url_for("talk"): Raw(200, "text/html")})
    out = run(root, d)
    assert out.edited == [path] and out.counts["saved"] == 1 and not out.problems
    assert list(s3.objects) == ["media-pdfs/talk.pdf"]
    assert s3.calls[0]["Bucket"] == "example-media-archive"
    assert s3.calls[0]["ContentType"] == "application/pdf"
    data = front(path)
    assert data["pdf_archive_file"] == "talk.pdf" and data["pdf_public"] is False
    write = gh.writes[0]
    assert (write["branch"], write["path"], write["sha"]) == (
        "persistent/media-archive", "capture-status.json", None)
    assert write["data"]["items"]["talk"] == {"state": "saved", "attempts": 1,
                                              "last_try": "2026-12-05", "file": "talk.pdf",
                                              "landed": False}
    assert gh.branches == ["persistent/media-archive"]


def test_a_taken_name_gets_the_dated_name(tmp_path):
    root = make_site(tmp_path)
    path = add_item(root, "talk", url_for("talk"))
    s3 = FakeS3(taken=["media-pdfs/talk.pdf"])
    d = deps(s3=s3, pages={url_for("talk"): FakePage(200, GOOD)},
             fetch_routes={url_for("talk"): Raw(200, "text/html")})
    run(root, d)
    assert s3.objects["media-pdfs/talk.pdf"] == b"old"
    assert front(path)["pdf_archive_file"] == "talk-20261205.pdf"


def test_a_second_run_the_same_day_gets_a_numbered_name(tmp_path):
    root = make_site(tmp_path)
    path = add_item(root, "talk", url_for("talk"))
    s3 = FakeS3(taken=["media-pdfs/talk.pdf", "media-pdfs/talk-20261205.pdf"])
    d = deps(s3=s3, pages={url_for("talk"): FakePage(200, GOOD)},
             fetch_routes={url_for("talk"): Raw(200, "text/html")})
    run(root, d)
    assert front(path)["pdf_archive_file"] == "talk-20261205-2.pdf"


def test_every_name_taken_is_this_items_failure_and_the_run_goes_on(tmp_path):
    from media_archive_capture.upload import names
    root = make_site(tmp_path)
    add_item(root, "talk", url_for("talk"), sort_date="2026-12-02")
    other = add_item(root, "other", url_for("other"), sort_date="2026-12-01")
    s3 = FakeS3(taken=["media-pdfs/" + n for n in names("talk", TODAY)])
    gh = FakeGitHub()
    pages = {url_for(s): FakePage(200, GOOD) for s in ("talk", "other")}
    d = deps(gh, s3, pages=pages,
             fetch_routes={url_for(s): Raw(200, "text/html") for s in ("talk", "other")})
    out = run(root, d)
    assert out.counts["failed_name_taken"] == 1 and not out.problems
    assert out.edited == [other]
    assert gh.writes[0]["data"]["items"]["talk"]["state"] == "retrying"


def test_an_archive_refusal_stops_the_run_without_burning_retries(tmp_path):
    from mac_fixtures import ClientError
    root = make_site(tmp_path)
    for slug in ("a", "b"):
        add_item(root, slug, url_for(slug))
    s3 = FakeS3(fail=ClientError("AccessDenied", 403))
    pages = {url_for(s): FakePage(200, GOOD) for s in ("a", "b")}
    d = deps(FakeGitHub(), s3, pages=pages,
             fetch_routes={url_for(s): Raw(200, "text/html") for s in ("a", "b")})
    out = run(root, d)
    assert len(s3.calls) == 1 and out.counts["later"] == 2 and out.problems == ["upload"]


def test_a_browser_that_cannot_start_stops_the_run_without_burning_retries(tmp_path, capsys):
    # jodidaniel.com run 47996189885: Chromium never started, and seven items
    # were each charged an attempt ("error", or "blocked" from a 403 download)
    # for a setup fault. A PDF link needs no browser and is still saved.
    root = make_site(tmp_path)
    pdf_item = add_item(root, "paper", "https://news.example.com/paper.pdf", sort_date="2026-12-03")
    for slug, day in (("a", "2026-12-02"), ("b", "2026-12-01")):
        add_item(root, slug, url_for(slug), sort_date=day)
    gh = FakeGitHub()
    d = dataclasses.replace(deps(gh, fetch_routes={
        "https://news.example.com/paper.pdf": Raw(200, "application/pdf", make_pdf(GOOD)),
        url_for("a"): Raw(403, "text/html"),
        url_for("b"): Raw(200, "text/html"),
    }), printer=FakePrinter(None))
    out = run(root, d)
    assert out.edited == [pdf_item] and out.counts["saved"] == 1
    assert out.counts["later"] == 2 and out.problems == ["browser"]
    items = gh.writes[0]["data"]["items"]
    assert set(items) == {"paper"}
    cli.print_summary(out)
    assert "::error::The headless browser could not start" in capsys.readouterr().out


def test_an_item_cut_short_by_the_budget_is_left_for_later_uncharged(tmp_path, capsys):
    # jodidaniel.com run 48015348293: a busy archive kept one item asleep past
    # the budget until the job's limit killed the run with nothing recorded.
    # Now the archive's waits end with the budget, and an item whose archive
    # check the budget cut short is not charged an attempt.
    root = make_site(tmp_path)
    for slug, day in (("a", "2026-12-02"), ("b", "2026-12-01")):
        add_item(root, slug, url_for(slug), sort_date=day)
    gh, archive_clock = FakeGitHub(), Clock()
    d = dataclasses.replace(deps(gh, fetch_routes={cap.CDX + "?*": Raw(429),
                                                   url_for("a"): Raw(403),
                                                   url_for("b"): Raw(403)}),
                            gate=fake_gate(archive_clock))
    out = run(root, d, budget=50)
    assert out.counts["later"] == 2 and not [k for k in out.counts if k.startswith("failed_")]
    assert archive_clock.slept == []  # the 60 s retry would pass the budget
    assert gh.writes == [] and out.problems == []
    printed = capsys.readouterr().out.splitlines()
    assert len(printed) == 1 and printed[0].startswith("Item 1: out of time")
    assert "news.example.com" not in printed[0]


def test_a_refusing_archive_is_dropped_and_live_pages_go_on(tmp_path, capsys):
    # jodidaniel.com run 48046677513 finished one item a day: the archive's
    # 429s took 1,707 s of the 1,800 s budget. Two refusals in a row now stop
    # the archive for the run; items that needed it wait, uncharged, with a
    # deferral on record (run 48474188463 left 25 items with no record at all).
    root = make_site(tmp_path)
    for slug, day in (("a", "2026-12-03"), ("b", "2026-12-02"), ("c", "2026-12-01")):
        add_item(root, slug, url_for(slug), sort_date=day)
    gh, s3, archive_clock = FakeGitHub(), FakeS3(), Clock()
    d = dataclasses.replace(
        deps(gh, s3, pages={url_for("b"): FakePage(200, GOOD)},
             fetch_routes={cap.CDX + "?*": Raw(429), url_for("a"): Raw(403),
                           url_for("b"): Raw(200, "text/html"), url_for("c"): Raw(403)}),
        gate=fake_gate(archive_clock))
    out = run(root, d)
    assert out.counts["archive_busy"] == 2 and out.counts["saved"] == 1
    assert not [k for k in out.counts if k.startswith("failed_")]
    assert list(s3.objects) == ["media-pdfs/b.pdf"]
    assert len([u for u in d.fetch.calls if u.startswith(cap.CDX)]) == 2  # a's, then its retry
    assert archive_clock.slept == [60]
    recorded = gh.writes[-1]["data"]["items"]
    for slug in ("a", "c"):
        assert recorded[slug] == {"state": "retrying", "attempts": 0, "next_try": "2026-12-06",
                                  "failure": "error", "archive_deferrals": 1}
    cli.print_summary(out)
    printed = capsys.readouterr().out
    assert "Item 1: archive refusing, left for later (deferral 1 in a row; 3 in a row is charged)" in printed
    assert "Left for a later run: the Internet Archive was refusing requests: 2" in printed
    assert "::warning::The Internet Archive refused requests, so 2 item(s)" in printed
    assert ("An item the archive refuses 3 runs in a row is charged an attempt on the last "
            "of them.") in printed


def test_an_item_out_of_archive_time_is_charged(tmp_path, monkeypatch):
    # The run's time ending is nobody's fault; an item that used up its own
    # share of the archive had its try, so it waits a day like any failure.
    monkeypatch.setattr(cap, "ARCHIVE_ITEM_SECONDS", 30)
    root = make_site(tmp_path)
    for slug, day in (("a", "2026-12-02"), ("b", "2026-12-01")):
        add_item(root, slug, url_for(slug), sort_date=day)
    gh, archive_clock = FakeGitHub(), Clock()
    d = dataclasses.replace(deps(gh, fetch_routes={cap.CDX + "?*": Raw(429),
                                                   url_for("a"): Raw(403),
                                                   url_for("b"): Raw(403)}),
                            gate=fake_gate(archive_clock))
    out = run(root, d)
    assert sum(v for k, v in out.counts.items() if k.startswith("failed_")) == 1
    assert gh.writes[-1]["data"]["items"]["a"]["state"] == "retrying"
    # a's refusal carried over: b's first refusal is the second in a row.
    assert out.counts["archive_busy"] == 1
    assert gh.writes[-1]["data"]["items"]["b"]["archive_deferrals"] == 1
    assert gh.writes[-1]["data"]["items"]["b"]["attempts"] == 0
    assert archive_clock.slept == [12]  # spacing only: a's 60 s retry would pass its 30 s


def _refusing(gh, slug, archive=None):
    """Deps whose archive refuses (or, with archive=Raw(200, ...), answers)
    and whose live page for `slug` is gone (404)."""
    return deps(gh, fetch_routes={cap.CDX + "?*": archive or Raw(429), url_for(slug): Raw(404)})


def test_the_third_archive_deferral_in_a_row_is_charged(tmp_path, capsys):
    # jodidaniel.com run 48474188463: the archive refused on item 1 and all
    # 25 due items were left for later with nothing recorded. An archive that
    # refuses every run must not keep items from ever progressing.
    root = make_site(tmp_path)
    add_item(root, "a", url_for("a"))
    gh = FakeGitHub()
    for n, day in ((1, date(2026, 12, 5)), (2, date(2026, 12, 6))):
        out = run(root, _refusing(gh, "a"), today=day)
        assert out.counts["archive_busy"] == 1 and not out.counts["failed_not_found"]
        rec = gh.writes[-1]["data"]["items"]["a"]
        assert rec["archive_deferrals"] == n and rec["attempts"] == 0
        assert rec["next_try"] == (day.replace(day=day.day + 1)).isoformat()
    # Not due again the same day: a second run that day leaves it waiting.
    assert run(root, _refusing(gh, "a"), today=date(2026, 12, 6)).counts["waiting"] == 1

    capsys.readouterr()
    out = run(root, _refusing(gh, "a"), today=date(2026, 12, 7))
    assert out.counts["failed_not_found"] == 1 and out.counts["archive_busy_charged"] == 1
    assert not out.counts["archive_busy"]
    assert gh.writes[-1]["data"]["items"]["a"] == {
        "state": "retrying", "attempts": 1, "last_try": "2026-12-07", "failure": "not_found",
        "next_try": "2026-12-08"}
    printed = capsys.readouterr().out
    assert "Item 1: not_found, charged: archive refusing 3 runs in a row" in printed
    cli.print_summary(out)
    assert "Charged an attempt: the Internet Archive refused it 3 runs in a row: 1" in (
        capsys.readouterr().out)


def test_a_full_try_resets_the_deferral_count(tmp_path):
    root = make_site(tmp_path)
    add_item(root, "a", url_for("a"))
    gh = FakeGitHub()
    run(root, _refusing(gh, "a"), today=date(2026, 12, 5))
    run(root, _refusing(gh, "a"), today=date(2026, 12, 6))
    assert gh.writes[-1]["data"]["items"]["a"]["archive_deferrals"] == 2
    # The archive answers (no captures): a full try, charged, count cleared.
    out = run(root, _refusing(gh, "a", archive=Raw(200, "application/json", b"[]")),
              today=date(2026, 12, 7))
    assert out.counts["failed_not_found"] == 1 and not out.counts["archive_busy_charged"]
    rec = gh.writes[-1]["data"]["items"]["a"]
    assert rec["attempts"] == 1 and "archive_deferrals" not in rec
    # Refusing again starts the count from one, attempts unchanged.
    out = run(root, _refusing(gh, "a"), today=date(2026, 12, 8))
    assert out.counts["archive_busy"] == 1
    rec = gh.writes[-1]["data"]["items"]["a"]
    assert rec["archive_deferrals"] == 1 and rec["attempts"] == 1
    assert rec["last_try"] == "2026-12-07" and rec["next_try"] == "2026-12-09"


def test_a_deferred_item_keeps_its_place_ahead_of_retries(tmp_path):
    # Its deferral record has no charged attempt, so it still sorts with the
    # never-tried items, ahead of an older item's retry.
    root = make_site(tmp_path)
    add_item(root, "new", url_for("new"), sort_date="2026-11-01")
    add_item(root, "old", url_for("old"), sort_date="2026-12-01")
    doc = {"version": 1, "items": {
        "new": {"state": "retrying", "attempts": 0, "next_try": "2026-12-05",
                "failure": "blocked", "archive_deferrals": 1},
        "old": {"state": "retrying", "attempts": 1, "last_try": "2026-12-04",
                "next_try": "2026-12-05", "failure": "blocked"}}}
    items = cli.read_items(root / "_media")
    assert [it.slug for it in cli._order(items, doc)] == ["new", "old"]


def test_a_failure_is_recorded_and_waits_for_the_next_day(tmp_path):
    root = make_site(tmp_path)
    add_item(root, "stub", url_for("stub"))
    gh = FakeGitHub()
    d = deps(gh, pages={url_for("stub"): FakePage(200, "Subscribe to continue reading.")},
             fetch_routes={url_for("stub"): Raw(200, "text/html")})
    out = run(root, d)
    assert out.counts["failed_paywall_or_sign_in"] == 1 and out.edited == []
    assert gh.writes[0]["data"]["items"]["stub"]["next_try"] == "2026-12-06"

    again = run(root, deps(gh))
    assert again.counts["waiting"] == 1


class RefusingIssues(FakeGitHub):
    def _call(self, method, path, endpoint, payload=None, ok=(200, 201), accept=None):
        raise GitHubError(403, endpoint)


def test_the_issue_goes_through_its_own_client_and_a_refusal_names_the_status(tmp_path, capsys):
    root = make_site(tmp_path)
    add_item(root, "gone", url_for("gone"))
    doc = {"version": 1, "items": {"gone": {"state": "stopped", "failure": "not_found"}}}
    gh, issues = FakeGitHub(doc, "s1"), FakeGitHub()
    out = run(root, deps(gh, issues=issues))
    assert out.counts["issue_created"] == 1 and len(issues.issues) == 1
    assert gh.calls == [] and issues.writes == []
    out = run(root, deps(gh, issues=RefusingIssues()))
    assert out.problems == ["issue"]
    assert "GET /repos/{repo}/issues returned HTTP 403" in capsys.readouterr().out


def test_three_failures_stop_and_open_the_issue(tmp_path):
    root = make_site(tmp_path)
    add_item(root, "gone", url_for("gone"), title="Old [talk](javascript:x) @someone #12")
    gh = FakeGitHub()
    routes = {url_for("gone"): Raw(404)}
    for day in (date(2026, 12, 5), date(2026, 12, 6), date(2026, 12, 13)):
        out = run(root, deps(gh, fetch_routes=routes), today=day)
    assert out.counts["stopped_now"] == 1 and out.counts["issue_created"] == 1
    issue = gh.issues[0]
    assert "<!-- cms-platform:pdf-archive-stopped -->" in issue["body"]
    line = next(ln for ln in issue["body"].splitlines() if ln.startswith("- "))
    assert line.endswith("](<https://admin.example.com/admin/#/collections/press/entries/gone>)"
                         ": the page is gone")
    assert "[talk](javascript" not in line and "@someone" not in line
    post = next(c for c in gh.calls if c[0] == "POST" and c[1].endswith("/issues"))
    assert post[2]["labels"] == ["pdf-archive"]

    # Fixed by hand: the item gets a file, so the list empties and the issue closes.
    path = root / "_media" / "gone.md"
    path.write_text(path.read_text().replace("published: true", 'published: true\npdf_archive_file: "x.pdf"'))
    out = run(root, deps(gh), today=date(2026, 12, 14))
    assert out.counts["issue_closed"] == 1 and gh.issues == []


def test_a_copy_is_on_record_even_when_the_run_is_killed_after_it(tmp_path, monkeypatch):
    # jodidaniel.com run 48015348293 uploaded hlth-usa-2026.pdf, then hit its
    # job limit before the status file was written: the copy was on no record,
    # and the next run would have saved a second one under a dated name.
    root = make_site(tmp_path)
    path = add_item(root, "talk", url_for("talk"), sort_date="2026-12-02")
    add_item(root, "slow", url_for("slow"), sort_date="2026-12-01")
    unedited = path.read_text(encoding="utf-8")
    gh, s3 = FakeGitHub(), FakeS3()
    real = cap.capture

    def killed_on_slow(url, *a, **kw):
        if url == url_for("slow"):
            raise KeyboardInterrupt  # the runner stopping the job mid-run
        return real(url, *a, **kw)

    monkeypatch.setattr(cap, "capture", killed_on_slow)
    with pytest.raises(KeyboardInterrupt):
        run(root, deps(gh, s3, pages={url_for("talk"): FakePage(200, GOOD)}))
    assert len(s3.calls) == 1
    assert gh.writes and gh.writes[-1]["data"]["items"]["talk"]["file"] == "talk.pdf"

    # The killed job's edit to the item is lost with its checkout; the next
    # run names the copy on record instead of saving it again.
    path.write_text(unedited, encoding="utf-8")
    monkeypatch.setattr(cap, "capture", real)
    out = run(root, deps(gh, s3))
    assert out.counts["reused"] == 1 and len(s3.calls) == 1
    assert front(path)["pdf_archive_file"] == "talk.pdf"


def test_each_status_write_replaces_the_one_before_it(tmp_path):
    # A write after every upload chains blob shas: a second write sent with
    # the first one's sha would be refused (409) and turn the run red.
    root = make_site(tmp_path)
    add_item(root, "one", url_for("one"), sort_date="2026-12-02")
    add_item(root, "two", url_for("two"), sort_date="2026-12-01")
    gh = FakeGitHub({"version": 1, "items": {}}, "s1")
    out = run(root, deps(gh, pages={url_for("one"): FakePage(200, GOOD),
                                    url_for("two"): FakePage(200, GOOD)}))
    assert out.counts["saved"] == 2 and out.problems == []
    assert [w["sha"] for w in gh.writes] == ["s1", "s2"]


def test_saved_copy_is_reused_when_its_pull_request_never_merged(tmp_path):
    root = make_site(tmp_path)
    path = add_item(root, "talk", url_for("talk"))
    doc = {"version": 1, "items": {"talk": {"state": "saved", "attempts": 1, "file": "talk.pdf",
                                            "last_try": "2026-12-04", "landed": False}}}
    gh, s3 = FakeGitHub(doc, "s1"), FakeS3()
    d = deps(gh, s3)
    out = run(root, d)
    assert out.counts["reused"] == 1 and s3.calls == [] and d.fetch.calls == []
    assert front(path)["pdf_archive_file"] == "talk.pdf"
    assert gh.writes == []


def test_a_landed_name_is_noted_and_a_later_removal_is_respected(tmp_path):
    root = make_site(tmp_path)
    path = add_item(root, "talk", url_for("talk"), pdf_archive_file="talk.pdf", pdf_public=False)
    doc = {"version": 1, "items": {"talk": {"state": "saved", "attempts": 1, "file": "talk.pdf",
                                            "last_try": "2026-12-04", "landed": False}}}
    gh = FakeGitHub(doc, "s1")
    run(root, deps(gh))
    assert gh.writes[0]["data"]["items"]["talk"]["landed"] is True
    assert gh.writes[0]["sha"] == "s1"

    path.write_text(path.read_text().replace('pdf_archive_file: talk.pdf\n', ""))
    d = deps(gh)
    out = run(root, d)
    assert out.edited == [] and d.fetch.calls == [] and out.counts["stopped"] == 0


def test_skips_open_pull_requests_and_ticked_download_switches(tmp_path):
    root = make_site(tmp_path)
    add_item(root, "editing", url_for("editing"))
    add_item(root, "ticked", url_for("ticked"), pdf_public=True)
    add_item(root, "nolink")
    d = deps()
    out = run(root, d, skip={"editing"})
    assert out.counts["open_pull_request"] == 1 and out.counts["download_switch_on"] == 1
    assert d.fetch.calls == [] and out.edited == []


def test_at_most_the_limit_newest_first(tmp_path):
    root = make_site(tmp_path, CONFIG + "    limit: 2\n")
    for i, day in enumerate(("2026-01-01", "2026-03-01", "2026-02-01")):
        add_item(root, f"i{i}", url_for(f"i{i}"), sort_date=day)
    d = deps(fetch_routes={url_for(f"i{i}"): Raw(404) for i in range(3)})
    out = run(root, d)
    tried = [u for u in d.fetch.calls if u.startswith("https://news.example.com/")]
    assert tried == [url_for("i1"), url_for("i2")] and out.counts["later"] == 1


def test_the_time_budget_leaves_the_rest_for_later(tmp_path):
    root = make_site(tmp_path)
    for slug in ("a", "b", "c"):
        add_item(root, slug, url_for(slug))
    d = deps(fetch_routes={url_for(s): Raw(404) for s in "abc"}, clock=Clock(step=10))
    out = run(root, d, budget=15)
    assert out.counts["failed_not_found"] == 1 and out.counts["later"] == 2


def test_an_unexpected_capture_crash_is_an_error_for_that_item_only(tmp_path, monkeypatch):
    root = make_site(tmp_path)
    add_item(root, "a", url_for("a"))

    def boom(*a, **kw):
        raise RuntimeError("https://secret.example.com/ in the message")

    monkeypatch.setattr(cap, "capture", boom)
    out = run(root, deps())
    assert out.counts["failed_error"] == 1


def test_an_unreadable_status_file_stops_everything(tmp_path):
    root = make_site(tmp_path)
    add_item(root, "a", url_for("a"))
    d = deps(FakeGitHub(None, "s1"))
    with pytest.raises(Exception, match="not JSON"):
        run(root, d)
    assert d.fetch.calls == []


def test_a_status_write_failure_is_a_problem_but_the_edit_stands(tmp_path):
    root = make_site(tmp_path)
    path = add_item(root, "talk", url_for("talk"))
    gh = FakeGitHub()
    gh.fail_write = GitHubError(409, "PUT /repos/{repo}/contents/{path}")
    d = deps(gh, pages={url_for("talk"): FakePage(200, GOOD)},
             fetch_routes={url_for("talk"): Raw(200, "text/html")})
    out = run(root, d)
    assert out.problems == ["status"] and out.edited == [path]


def test_a_pdf_link_lands_unchanged(tmp_path):
    root = make_site(tmp_path)
    add_item(root, "brief", url_for("brief"))
    pdf = make_pdf(article("Pat Rivera"))
    s3 = FakeS3()
    run(root, deps(s3=s3, fetch_routes={url_for("brief"): Raw(200, "application/pdf", pdf)}))
    assert s3.objects["media-pdfs/brief.pdf"] == pdf


def test_the_log_names_no_title_or_url(tmp_path, capsys):
    root = make_site(tmp_path)
    add_item(root, "a", url_for("a"), title="Secret Title")
    out = run(root, deps(fetch_routes={url_for("a"): Raw(404)}))
    cli.print_summary(out)
    printed = capsys.readouterr().out
    assert "Not saved: page not found: 1" in printed
    assert "Secret" not in printed and "example.com" not in printed


def test_main_is_off_without_the_block(tmp_path, monkeypatch, capsys):
    root = make_site(tmp_path, "title: x\n")
    out_file = tmp_path / "out.txt"
    monkeypatch.setenv("GITHUB_OUTPUT", str(out_file))
    assert cli.main(["settings", "--site", str(root)]) == 0
    assert out_file.read_text() == "enabled=false\nregion=\n"
    assert cli.main(["run", "--site", str(root)]) == 0


def test_main_settings_reports_the_region(tmp_path, monkeypatch):
    root = make_site(tmp_path, CONFIG + "    region: eu-west-2\n")
    out_file = tmp_path / "out.txt"
    monkeypatch.setenv("GITHUB_OUTPUT", str(out_file))
    assert cli.main(["settings", "--site", str(root)]) == 0
    assert out_file.read_text() == "enabled=true\nregion=eu-west-2\n"


def test_main_refuses_bad_settings_and_a_missing_token(tmp_path, monkeypatch):
    monkeypatch.delenv("GITHUB_OUTPUT", raising=False)
    monkeypatch.delenv("MEDIA_ARCHIVE_GITHUB_TOKEN", raising=False)
    bad = make_site(tmp_path, "cms:\n  pdf_archive: {bucket: X}\n")
    assert cli.main(["settings", "--site", str(bad)]) == 1
    (tmp_path / "_config.yml").write_text(CONFIG)
    assert cli.main(["run", "--site", str(tmp_path), "--today", "2026-12-05"]) == 1
    assert cli.main(["run", "--site", str(tmp_path), "--today", "Dec 5"]) == 1


def test_main_refuses_a_missing_issues_token(tmp_path, monkeypatch, capsys):
    monkeypatch.delenv("GITHUB_OUTPUT", raising=False)
    monkeypatch.setenv("MEDIA_ARCHIVE_GITHUB_TOKEN", "t")
    monkeypatch.delenv("MEDIA_ARCHIVE_ISSUES_TOKEN", raising=False)
    root = make_site(tmp_path)
    assert cli.main(["run", "--site", str(root), "--today", "2026-12-05"]) == 1
    assert "MEDIA_ARCHIVE_ISSUES_TOKEN is not set" in capsys.readouterr().out


def test_admin_link_falls_back_to_the_site_url_and_folder_name(tmp_path):
    root = make_site(tmp_path, 'url: "https://site.example.com"\n')
    (root / "admin" / "collections.site.yml").unlink()
    assert cli.site_admin(root, "_media") == ("https://site.example.com/admin/", "media")


def test_the_archive_limits_are_the_ones_the_docs_state():
    assert cap.ARCHIVE_SPACING_SECONDS == 12 and cap.ARCHIVE_RETRY_WAITS == (60,)
    assert cap.ARCHIVE_REFUSALS_IN_A_ROW == 2 and cap.ARCHIVE_ITEM_SECONDS == 180


def test_an_event_category_needs_the_name_and_reads_captures_up_to_its_date(tmp_path):
    root = make_site(tmp_path, CONFIG + '    name_required_categories: ["Talks & Panels"]\n')
    add_item(root, "keynote", url_for("keynote"), sort_date="2026-11-15",
             category="Talks & Panels")
    add_item(root, "article", url_for("article"), sort_date="2026-11-14",
             category="Press Coverage")
    title_only = {url_for(s): FakePage(200, article(f"Item {s}")) for s in ("keynote", "article")}
    gh, s3 = FakeGitHub(), FakeS3()
    d = deps(gh, s3, pages=title_only,
             fetch_routes={url_for(s): Raw(200, "text/html") for s in ("keynote", "article")})
    out = run(root, d)
    # The article's title words are enough; the talk's live page is not.
    assert list(s3.objects) == ["media-pdfs/article.pdf"]
    assert out.counts["failed_name_not_found"] == 1
    lookups = [u for u in d.fetch.calls if u.startswith(cap.CDX)]
    assert len(lookups) == 2 and "to=20261115" in lookups[0] and "to=" not in lookups[1]

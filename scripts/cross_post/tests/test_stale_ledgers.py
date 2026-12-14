"""The stale-ledger dead-man check: which open `cross-post-ledger` issues the
weekly scheduled run warns about, and that it never turns the run red."""

from __future__ import annotations

import datetime

import cross_post

NOW = datetime.datetime(2026, 12, 14, 12, 0, tzinfo=datetime.timezone.utc)


def _issue(number, updated, state="open", **extra):
    return {"number": number, "state": state, "updated_at": updated, **extra}


def test_a_ledger_idle_more_than_14_days_is_stale():
    issues = [_issue(1, "2026-11-30T11:59:59Z")]  # 14 days and 1 second
    assert cross_post.stale_ledgers(issues, NOW) == [(1, 14)]


def test_a_ledger_idle_exactly_14_days_is_not_stale():
    assert cross_post.stale_ledgers([_issue(1, "2026-11-30T12:00:00Z")], NOW) == []


def test_a_recent_ledger_is_not_stale():
    assert cross_post.stale_ledgers([_issue(1, "2026-12-13T08:00:00Z")], NOW) == []


def test_closed_issues_pull_requests_and_bad_times_are_never_stale():
    issues = [
        _issue(1, "2026-01-01T00:00:00Z", state="closed"),
        _issue(2, "2026-01-01T00:00:00Z", pull_request={"url": "https://example.com"}),
        _issue(3, "not a time"),
        _issue(4, None),
    ]
    assert cross_post.stale_ledgers(issues, NOW) == []


def test_the_check_warns_per_stale_ledger_and_exits_0(capsys):
    calls = []

    def get_json(url, token):
        calls.append(url)
        return 200, [_issue(5007, "2026-11-19T10:00:00Z"), _issue(5100, "2026-12-10T10:00:00Z")]

    assert cross_post.check_stale_ledgers("example/site", "t", NOW, get_json) == 0
    out = capsys.readouterr().out
    assert "::warning::cross-post-ledger issue #5007 has been open and unchanged for 25 days" in out
    assert "#5100" not in out
    assert len(calls) == 1
    assert "labels=cross-post-ledger" in calls[0] and "state=open" in calls[0]


def test_the_check_pages_until_a_short_page():
    pages = {1: [_issue(n, "2026-12-13T00:00:00Z") for n in range(100)], 2: []}
    seen = []

    def get_json(url, token):
        page = int(url.rsplit("page=", 1)[1])
        seen.append(page)
        return 200, pages[page]

    assert cross_post.check_stale_ledgers("example/site", "", NOW, get_json) == 0
    assert seen == [1, 2]


def test_a_refused_listing_is_a_notice_with_the_status_only_and_exits_0(capsys):
    def get_json(url, token):
        return 403, None

    assert cross_post.check_stale_ledgers("example/site", "t", NOW, get_json) == 0
    out = capsys.readouterr().out
    assert "::notice::stale-ledger check skipped" in out
    assert "HTTP 403" in out
    assert "issues: read" in out
    assert "::warning::" not in out and "::error::" not in out


def test_the_cli_has_the_subcommand():
    assert "check-stale-ledgers" in cross_post._SUBCOMMANDS


def test_the_cli_turns_a_crash_into_a_notice_and_exits_0(monkeypatch, capsys):
    def boom(url, token):
        raise RuntimeError("secret detail")

    monkeypatch.setattr(cross_post, "github_get_json", boom)
    assert cross_post.main(["check-stale-ledgers", "--repo", "example/site"]) == 0
    out = capsys.readouterr().out
    assert "::notice::stale-ledger check skipped: RuntimeError" in out
    assert "secret detail" not in out


def test_the_open_count_is_written_for_the_weekly_fire(tmp_path):
    out = tmp_path / "github_output"

    def get_json(url, token):
        return 200, [
            _issue(1, "2026-12-13T00:00:00Z"),
            _issue(2, "2026-12-13T00:00:00Z", pull_request={"url": "https://example.com"}),
            _issue(3, "2026-12-13T00:00:00Z"),
        ]

    assert cross_post.check_stale_ledgers("example/site", "t", NOW, get_json, str(out)) == 0
    assert out.read_text() == "open=2\n"


def test_no_open_ledger_writes_zero(tmp_path):
    out = tmp_path / "github_output"
    assert cross_post.check_stale_ledgers("example/site", "t", NOW, lambda u, t: (200, []), str(out)) == 0
    assert out.read_text() == "open=0\n"


def test_a_refused_listing_writes_no_count_so_nothing_fires(tmp_path):
    out = tmp_path / "github_output"
    assert cross_post.check_stale_ledgers("example/site", "t", NOW, lambda u, t: (403, None), str(out)) == 0
    assert not out.exists()

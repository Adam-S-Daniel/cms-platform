"""report.py and upload.py on their own."""

from datetime import date

from mac_fixtures import ClientError, FakeGitHub, FakeS3

from media_archive_capture import report, upload


def test_every_failure_class_has_a_plain_reason():
    from media_archive_capture.status import FAILURES
    assert set(report.REASONS) == set(FAILURES)
    assert report.reason("unknown") == report.REASONS["error"]


def test_edit_link_needs_an_https_admin():
    assert report.edit_link("https://admin.example.com/admin/", "media", "a b") == (
        "https://admin.example.com/admin/#/collections/media/entries/a%20b")
    assert report.edit_link("", "media", "a") == ""
    assert report.edit_link("javascript:alert(1)", "media", "a") == ""


def test_body_without_a_link_still_escapes_the_title():
    text = report.body([("**Bold** <b>x</b>", "", "blocked")])
    assert "- \\*\\*Bold\\*\\* \\<b\\>x\\<\\/b\\>: the site turns away automated readers" in text


def test_issue_is_updated_in_place_and_left_alone_when_unchanged():
    gh = FakeGitHub(issues=[{"number": 3, "body": report.MARKER + "\nold"}])
    assert report.sync_issue(gh, "o/r", [("A", "", "blocked")]) == "updated"
    assert gh.issues[0]["body"] == report.body([("A", "", "blocked")])
    assert report.sync_issue(gh, "o/r", [("A", "", "blocked")]) == "unchanged"
    assert report.sync_issue(gh, "o/r", []) == "closed"
    assert report.sync_issue(gh, "o/r", []) == "unchanged"


def test_an_issue_without_the_marker_is_not_ours():
    gh = FakeGitHub(issues=[{"number": 3, "body": "someone else's"}])
    assert report.sync_issue(gh, "o/r", [("A", "", "blocked")]) == "created"


def _marked(n, labels=True):
    return {"number": n, "body": report.MARKER + f"\nold{n}", "state": "open",
            "labels": [{"name": report.LABEL}] if labels else []}


def test_creation_does_not_depend_on_labels_sticking(capsys):
    gh = FakeGitHub(drop_labels=True)
    rows = [("A", "", "blocked")]
    assert report.sync_issue(gh, "o/r", rows) == "created"
    assert report.sync_issue(gh, "o/r", rows) == "unchanged"
    assert len(gh.issues) == 1
    assert any(c[0] == "POST" and c[1].endswith("/issues/7/labels") for c in gh.calls)
    assert "::warning::" not in capsys.readouterr().err


def test_a_refused_label_call_warns_and_does_not_refile(capsys):
    gh = FakeGitHub(drop_labels=True, refuse_labeling=True)
    rows = [("A", "", "blocked")]
    assert report.sync_issue(gh, "o/r", rows) == "created"
    assert report.sync_issue(gh, "o/r", rows) == "unchanged"
    assert len(gh.issues) == 1
    err = capsys.readouterr().err
    assert "::warning::" in err and "HTTP 403" in err and "Issues: write" in err


def test_duplicates_are_closed_in_favor_of_the_oldest():
    gh = FakeGitHub(issues=[_marked(n) for n in (12, 9, 4, 30)])
    assert report.sync_issue(gh, "o/r", [("A", "", "blocked")]) == "updated"
    assert [i["number"] for i in gh.issues] == [4]
    assert gh.issues[0]["body"] == report.body([("A", "", "blocked")])
    assert sorted(i["number"] for i in gh.closed) == [9, 12, 30]
    assert all(i["state_reason"] == "duplicate" for i in gh.closed)
    assert sorted(n for n, _ in gh.comments) == [9, 12, 30]
    assert all("#4" in text for _, text in gh.comments)


def test_duplicates_alone_count_as_an_update():
    text = report.body([("A", "", "blocked")])
    gh = FakeGitHub(issues=[{**_marked(1), "body": text}, {**_marked(2), "body": text}])
    assert report.sync_issue(gh, "o/r", [("A", "", "blocked")]) == "updated"
    assert [i["number"] for i in gh.issues] == [1]


def test_an_empty_list_closes_every_marker_issue():
    gh = FakeGitHub(issues=[_marked(1), _marked(2), {"number": 3, "body": "other"}])
    assert report.sync_issue(gh, "o/r", []) == "closed"
    assert [i["number"] for i in gh.issues] == [3]
    assert all(i["state_reason"] == "completed" for i in gh.closed)


def test_the_marker_issue_is_found_past_the_first_page():
    others = [{"number": n, "body": "x"} for n in range(100, 200)]
    gh = FakeGitHub(issues=others + [_marked(5)])
    assert report.sync_issue(gh, "o/r", [("A", "", "blocked")]) == "updated"
    assert not any(c[0] == "POST" and c[1].endswith("/issues") for c in gh.calls)
    pages = [c[1] for c in gh.calls if c[0] == "GET"]
    assert len(pages) == 2 and "page=2" in pages[1]


def test_pull_requests_are_skipped():
    gh = FakeGitHub(issues=[{**_marked(1), "pull_request": {}}])
    assert report.sync_issue(gh, "o/r", [("A", "", "blocked")]) == "created"


def test_upload_sends_if_none_match_and_never_overwrites():
    s3 = FakeS3()
    day = date(2026, 12, 5)
    got = [upload.upload(s3, "b", "x", day, b"%PDF-") for _ in range(6)]
    assert got == [("saved", "x.pdf"), ("saved", "x-20261205.pdf"), ("saved", "x-20261205-2.pdf"),
                   ("saved", "x-20261205-3.pdf"), ("saved", "x-20261205-4.pdf"), ("taken", None)]
    assert all(c["IfNoneMatch"] == "*" for c in s3.calls)
    assert all(upload.PREFIX + n in s3.objects for n in upload.names("x", day))


def test_an_archive_refusal_is_an_error_not_a_taken_name():
    s3 = FakeS3(fail=ClientError("AccessDenied", 403))
    assert upload.upload(s3, "b", "x", date(2026, 12, 5), b"%PDF-") == ("error", None)
    assert len(s3.calls) == 1


def test_a_412_by_status_alone_is_taken():
    assert upload.put_new(FakeS3(fail=ClientError("", 412)), "b", "x.pdf", b"") == "taken"
    assert upload.put_new(FakeS3(fail=ClientError("AccessDenied", 403)), "b", "x.pdf", b"") == "error"
    assert upload.put_new(FakeS3(fail=RuntimeError("no response")), "b", "x.pdf", b"") == "error"


def test_an_issue_that_only_quotes_the_marker_is_left_alone():
    quoting = {"number": 1, "body": "The job's body starts with " + report.MARKER + " ..."}
    gh = FakeGitHub(issues=[quoting, _marked(2)])
    assert report.sync_issue(gh, "o/r", [("A", "", "blocked")]) == "updated"
    assert sorted(i["number"] for i in gh.issues) == [1, 2]
    assert gh.issues[0]["body"] == quoting["body"]
    assert gh.closed == [] and gh.comments == []

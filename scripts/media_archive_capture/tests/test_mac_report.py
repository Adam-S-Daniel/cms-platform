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

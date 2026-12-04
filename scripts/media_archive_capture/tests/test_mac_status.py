"""status.py: retry the next day, then a week later, then stop."""

from datetime import date

import pytest

from media_archive_capture import status

D1 = date(2026, 12, 5)


def test_new_item_may_be_tried():
    assert status.may_try(status.empty(), "a", D1)


def test_retry_next_day_then_after_seven_days_then_stop():
    doc = status.empty()
    assert status.note_failed(doc, "a", "blocked", D1) == "retrying"
    assert doc["items"]["a"] == {"state": "retrying", "attempts": 1, "last_try": "2026-12-05",
                                 "failure": "blocked", "next_try": "2026-12-06"}
    assert not status.may_try(doc, "a", D1)
    assert status.may_try(doc, "a", date(2026, 12, 6))

    assert status.note_failed(doc, "a", "too_short", date(2026, 12, 6)) == "retrying"
    assert doc["items"]["a"]["next_try"] == "2026-12-13"
    assert not status.may_try(doc, "a", date(2026, 12, 12))
    assert status.may_try(doc, "a", date(2026, 12, 13))

    assert status.note_failed(doc, "a", "not_found", date(2026, 12, 13)) == "stopped"
    assert doc["items"]["a"] == {"state": "stopped", "attempts": 3, "last_try": "2026-12-13",
                                 "failure": "not_found"}
    assert not status.may_try(doc, "a", date(2027, 6, 1))
    assert status.stopped(doc) == {"a": "not_found"}


def test_unknown_failure_is_recorded_as_error():
    doc = status.empty()
    status.note_failed(doc, "a", "something new", D1)
    assert doc["items"]["a"]["failure"] == "error"


def test_saved_copy_is_reused_until_it_lands_then_left_alone():
    doc = status.empty()
    status.note_saved(doc, "a", "a.pdf", D1)
    assert status.saved_file(doc, "a") == "a.pdf"
    assert not status.may_try(doc, "a", D1)
    assert not status.note_landed(doc, "a", "other.pdf")
    assert status.note_landed(doc, "a", "a.pdf")
    assert not status.note_landed(doc, "a", "a.pdf")
    assert status.saved_file(doc, "a") is None
    assert not status.may_try(doc, "a", date(2027, 1, 1))


def test_saved_after_a_failure_counts_the_attempts():
    doc = status.empty()
    status.note_failed(doc, "a", "blocked", D1)
    status.note_saved(doc, "a", "a.pdf", date(2026, 12, 6))
    assert doc["items"]["a"] == {"state": "saved", "attempts": 2, "last_try": "2026-12-06",
                                 "file": "a.pdf", "landed": False}


@pytest.mark.parametrize("doc", [[], {"version": 2, "items": {}}, {"version": 1, "items": []}])
def test_a_file_in_another_form_is_refused(doc):
    with pytest.raises(status.StatusError):
        status.validate(doc)


def test_a_missing_file_is_empty():
    assert status.validate(None) == {"version": 1, "items": {}}


def test_a_bad_next_try_date_never_retries():
    doc = {"version": 1, "items": {"a": {"state": "retrying", "next_try": "soon"}}}
    assert not status.may_try(doc, "a", D1)


def test_a_hand_edited_attempt_count_that_is_not_a_number_counts_as_zero():
    for bad in ("two", None, True, [1], -3):
        doc = status.empty()
        doc["items"]["a"] = {"state": "retrying", "attempts": bad, "next_try": "2026-12-01"}
        assert status.note_failed(doc, "a", "blocked", date(2026, 12, 5)) == "retrying"
        assert doc["items"]["a"]["attempts"] == 1
    doc = status.empty()
    doc["items"]["a"] = {"state": "retrying", "attempts": "2"}
    assert status.note_failed(doc, "a", "blocked", date(2026, 12, 5)) == "stopped"

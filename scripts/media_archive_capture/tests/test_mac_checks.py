"""checks.py: the acceptance checks jodidaniel.com#686 used."""

import pytest
from mac_fixtures import PERSON, article

from media_archive_capture.checks import (MIN_BODY_CHARS, names_person, status_failure,
                                          text_failure, title_share)
from media_discovery.config import PersonConfig

TITLE = "How Hospitals Share Records With Patient Apps"


@pytest.mark.parametrize("code, failure", [
    (200, None), (204, None), (404, "not_found"), (410, "not_found"),
    (401, "paywall_or_sign_in"), (402, "paywall_or_sign_in"), (451, "paywall_or_sign_in"),
    (403, "blocked"), (429, "blocked"), (503, "blocked"), (999, "blocked"), (500, "error"),
])
def test_status_classes(code, failure):
    assert status_failure(code) == failure


def test_real_article_naming_the_person_passes():
    assert text_failure(article("Pat Rivera of Northwind said."), "Something else entirely",
                        PERSON) is None


def test_name_form_without_identity_marker_still_counts():
    assert names_person(article("Patricia Rivera spoke first."), PERSON)


def test_an_excluded_namesake_does_not_count():
    person = PersonConfig(names=("Pat Rivera",), identity_markers=("Northwind",),
                          exclusion_markers=("Seattle Mariners",))
    assert not names_person("Pat Rivera of the Seattle Mariners pitched." + article(), person)


def test_title_words_carry_an_article_that_does_not_name_her():
    assert title_share(TITLE, article()) >= 0.6
    assert text_failure(article(), TITLE, None) is None


def test_neither_name_nor_title():
    assert text_failure(article(), "Quarterly Earnings Beat Forecasts", PERSON) == "name_not_found"


def test_short_text_is_a_stub():
    text = "Pat Rivera " + "x" * (MIN_BODY_CHARS - 20)
    assert text_failure(text, TITLE, PERSON) == "too_short"


def test_whitespace_does_not_pad_the_count():
    text = "Pat Rivera" + " " * 2000 + "short"
    assert text_failure(text, TITLE, PERSON) == "too_short"


@pytest.mark.parametrize("top, failure", [
    ("Just a moment... Checking your browser", "blocked"),
    ("Verify you are human by completing the action below", "blocked"),
    ("Subscribe to continue reading this story", "paywall_or_sign_in"),
    ("Already a subscriber? Sign in", "paywall_or_sign_in"),
    ("404 Not Found", "not_found"),
    ("Sorry, the page you requested could not be found", "not_found"),
])
def test_bad_text_at_the_top(top, failure):
    assert text_failure(top + " " + article("Pat Rivera"), TITLE, PERSON) == failure


def test_the_same_words_far_down_a_long_page_are_fine():
    text = article("Pat Rivera", repeat=25) + " Subscribe to continue reading our newsletter."
    assert text_failure(text, TITLE, PERSON) is None


def test_a_paywall_stub_long_enough_to_pass_on_length_is_still_a_paywall():
    # The Law360 shape: headline, first paragraph, then the offer, past TOP_CHARS.
    stub = article("Pat Rivera", repeat=8) + " Already a subscriber? Click here to view full article."
    assert len(stub) > 800
    assert text_failure(stub, TITLE, PERSON) == "paywall_or_sign_in"
    trial = article("Pat Rivera", repeat=8) + " Start your free trial to read the full article."
    assert text_failure(trial, TITLE, PERSON) == "paywall_or_sign_in"

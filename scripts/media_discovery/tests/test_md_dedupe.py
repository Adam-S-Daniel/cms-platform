import json
from datetime import date
from pathlib import Path

import pytest
import yaml
from md_fixtures import CFG, make_candidate

from media_discovery.config import load_config
from media_discovery.dedupe import (POSSIBLE, SAME, ExistingItem, day, describe_finding,
                                    describe_site, is_duplicate, load_existing, make_item,
                                    match, pr_marker, similar_titles, urls_from_pr_bodies)

CASES = json.loads((Path(__file__).parent / "match_cases.json").read_text(encoding="utf-8"))


def _item(side):
    return make_item(side["primary"], side["others"], side["title"], side["date"], side["outlet"])


@pytest.mark.parametrize("case", CASES["cases"], ids=lambda c: c["name"])
def test_match_cases_shared_with_the_page(case):
    assert match(_item(case["a"]), _item(case["b"])) == case["expect"]


def test_match_constants_are_the_strings_the_page_uses():
    assert (SAME, POSSIBLE) == ("same", "possible")


def test_similar_titles_ignores_small_words_and_punctuation():
    assert similar_titles("Privacy, AI & the future of HIPAA", "privacy ai future hipaa")
    assert not similar_titles("The Future of HIPAA", "The Future of Work")
    assert not similar_titles("", "")


def test_day_takes_full_dates_and_yaml_dates_only():
    assert day("2026-05-14") == "2026-05-14"
    assert day(date(2026, 5, 14)) == "2026-05-14"
    assert day("2026-05") == day("May 2026") == day(None) == day(5) == ""


def test_duplicate_by_primary_url_on_the_site():
    c = make_candidate(primary_url="https://www.example.com/a/?utm_source=x",
                       supporting_urls=["https://example.org/b"])
    assert is_duplicate(c, [ExistingItem("https://example.com/a", "Other")], set())


def test_a_supporting_url_on_the_site_is_a_duplicate_only_on_the_same_day():
    c = make_candidate(supporting_urls=["https://example.org/b"])  # 2026-03-12
    assert is_duplicate(c, [ExistingItem("https://example.org/b/", "T2", "2026-03-12")], set())
    assert is_duplicate(c, [ExistingItem("https://example.org/b/", "T2", "2025-01-01")],
                        set()) is None


def test_duplicate_by_title_alnum_casefold():
    c = make_candidate(title="Open Data: In Practice!")
    assert is_duplicate(c, [ExistingItem(None, "open data in practice")], set())
    assert is_duplicate(c, [ExistingItem(None, "open data in practice", "2025-03-12")],
                        set()) is None


def test_duplicate_by_prior_pr():
    c = make_candidate()
    prior = urls_from_pr_bodies([f"intro\n{pr_marker(c.primary_url)}\nmore", None])
    assert is_duplicate(c, [], prior)


def test_not_duplicate():
    assert is_duplicate(make_candidate(), [ExistingItem("https://example.net/z", "Else")],
                        {"https://example.net/q"}) is None


def test_pr_marker_round_trip_and_ignores_garbage():
    m = pr_marker("https://WWW.example.com/a/?utm_x=1")
    assert m == "<!-- media-discovery:v1 url=https://example.com/a -->"
    assert urls_from_pr_bodies([m, "<!-- media-discovery:v1 url=ftp://example.com/ -->"]) == \
        {"https://example.com/a"}


def test_load_existing_reads_front_matter(tmp_path):
    (tmp_path / "_media").mkdir()
    (tmp_path / "_events").mkdir()
    (tmp_path / "_media" / "1-a.md").write_text(
        '---\ntitle: "Talk A"\nsource: "Summit"\narticle_url: "https://example.com/a"\n'
        'published: false\n---\nbody\n')
    (tmp_path / "_media" / "2-bad.md").write_text("---\ntitle: [\n---\n")
    (tmp_path / "_media" / "3-none.md").write_text("no front matter")
    (tmp_path / "_events" / "e.md").write_text(
        "---\ntitle: Event B\norg: Org B\nstart_date: 2026-04-01\n"
        "event_url: https://example.org/e\n---\n")
    items = load_existing(tmp_path, CFG)
    # A site that orders media by weight has no media date; a hidden item counts.
    assert ExistingItem("https://example.com/a", "Talk A", "", "Summit", "_media/1-a.md",
                        "media") in items
    assert ExistingItem("https://example.org/e", "Event B", "2026-04-01", "Org B",
                        "_events/e.md", "events") in items
    assert len(items) == 4  # malformed/missing front matter still yields a title-less item


def test_load_existing_reads_the_media_date_key_the_site_orders_by(tmp_path):
    cfg = load_config(yaml.safe_dump({
        "person": {"names": ["Pat Rivera"], "identity_markers": ["Northwind Legal"]},
        "collections": {"media": {"order_by": "sort_date"}}}))
    (tmp_path / "_media").mkdir()
    (tmp_path / "_media" / "a.md").write_text(
        '---\ntitle: "A"\nsort_date: "2026-05-14"\narticle_url: "https://example.com/a"\n---\n')
    (tmp_path / "_media" / "b.md").write_text(
        '---\ntitle: "B"\nsort_date: "2025-10"\narticle_url: "https://example.com/b"\n---\n')
    assert [i.date for i in load_existing(tmp_path, cfg)] == ["2026-05-14", "2025-10"]


def test_load_existing_missing_folders(tmp_path):
    assert load_existing(tmp_path, CFG) == []


def test_describe_shapes():
    site = describe_site(ExistingItem("https://example.com/a", "A", "2026-01-02", "O",
                                      "_media/a-b.md", "media"))
    assert site == {"where": "site", "title": "A", "date": "2026-01-02", "outlet": "O",
                    "url": "https://example.com/a", "path": "_media/a-b.md",
                    "collection": "media", "slug": "a-b"}
    f = {"id": "abc", "title": "T", "date": "2026-02", "outlet": "O",
         "primary_url": "https://example.com/t"}
    assert describe_finding(f, "skipped") == {
        "where": "finding", "title": "T", "date": "", "outlet": "O",
        "url": "https://example.com/t", "id": "abc", "decision": "skipped"}


def test_a_site_item_with_last_years_month_is_not_this_years_event():
    c = make_candidate(title="HLTH USA", date="2026-11-15")
    assert is_duplicate(c, [ExistingItem(None, "HLTH USA", "2025-10")], set()) is None
    assert is_duplicate(c, [ExistingItem(None, "HLTH USA", "2026-11")], set())

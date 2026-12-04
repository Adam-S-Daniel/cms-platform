"""Tests for retire_past_events.py: no network, no clock (today is passed)."""

from datetime import datetime, timezone
from pathlib import Path

import pytest
import yaml

from scripts.past_events import retire_past_events as rpe

CONFIG = """\
timezone: America/New_York
cms:
  past_events:
    events_folder: _events
    media_folder: _media
    category: "Talks & Panels"
    link_label: "About the event"
"""


def site(tmp_path: Path, config: str = CONFIG) -> Path:
    (tmp_path / "_config.yml").write_text(config, encoding="utf-8")
    (tmp_path / "_events").mkdir()
    (tmp_path / "_media").mkdir()
    return tmp_path


def write(path: Path, front: str) -> Path:
    path.write_text(f"---\n{front}---\n", encoding="utf-8")
    return path


HLTH = """\
title: "HLTH USA"
org: "HLTH"
start_date: "2026-11-15"
date_display: "November 15 – 18, 2026"
location: "Las Vegas, NV"
session: ""
event_url: "https://hlth.example.com/events/usa/"
published: true
"""


def front(path: Path) -> dict:
    parsed = rpe.read_front_matter(path.read_text(encoding="utf-8"))
    assert parsed is not None
    return parsed[0]


def run(root: Path, today: str, skip=()):
    cfg = rpe.load_config(root)
    return rpe.retire(root, cfg, today, set(skip))


def test_a_finished_event_becomes_a_talk_and_leaves_events(tmp_path):
    root = site(tmp_path)
    write(root / "_events" / "2026-11-15-hlth-usa.md", HLTH.replace('session: ""', 'session: "Panel: AI rules"'))
    done = run(root, "2026-12-04")
    assert done == ["2026-11-15-hlth-usa.md: moved to _media/hlth-usa-2026.md"]
    assert not (root / "_events" / "2026-11-15-hlth-usa.md").exists()
    item = front(root / "_media" / "hlth-usa-2026.md")
    assert item == {
        "published": True,
        "category": "Talks & Panels",
        "title": "HLTH USA",
        "sort_date": "2026-11-15",
        "source": "HLTH, Las Vegas, NV",
        "article_url": "https://hlth.example.com/events/usa/",
        "link_label": "About the event",
    }


def test_an_event_moves_the_day_after_its_end_date_not_before(tmp_path):
    root = site(tmp_path)
    write(root / "_events" / "2026-11-15-hlth-usa.md", HLTH + 'end_date: "2026-11-18"\n')
    assert run(root, "2026-11-18") == []
    assert run(root, "2026-11-19") != []


def test_a_one_day_event_uses_its_start_date_as_its_end(tmp_path):
    root = site(tmp_path)
    write(root / "_events" / "2026-11-15-hlth-usa.md", HLTH)
    assert run(root, "2026-11-15") == []
    assert len(run(root, "2026-11-16")) == 1


def test_an_unquoted_yaml_date_is_read_as_a_date(tmp_path):
    root = site(tmp_path)
    write(root / "_events" / "2026-11-15-hlth-usa.md", HLTH.replace('"2026-11-15"', "2026-11-15"))
    run(root, "2026-12-04")
    assert front(root / "_media" / "hlth-usa-2026.md")["sort_date"] == "2026-11-15"


def test_a_hidden_event_stays_hidden(tmp_path):
    root = site(tmp_path)
    shown_talk = HLTH.replace('session: ""', 'session: "Panel"')
    write(root / "_events" / "2026-11-15-hlth-usa.md", shown_talk.replace("published: true", "published: false"))
    run(root, "2026-12-04")
    assert front(root / "_media" / "hlth-usa-2026.md")["published"] is False


def test_an_event_with_no_session_arrives_hidden_for_an_editor_to_confirm(tmp_path):
    root = site(tmp_path)
    write(root / "_events" / "2026-11-15-hlth-usa.md", HLTH)
    run(root, "2026-12-04")
    assert front(root / "_media" / "hlth-usa-2026.md")["published"] is False


def test_no_link_means_no_link_fields(tmp_path):
    root = site(tmp_path)
    write(root / "_events" / "2026-11-15-hlth-usa.md", HLTH.replace('event_url: "https://hlth.example.com/events/usa/"\n', ""))
    run(root, "2026-12-04")
    item = front(root / "_media" / "hlth-usa-2026.md")
    assert "article_url" not in item and "link_label" not in item


def test_an_appearance_already_listed_by_link_is_not_added_twice(tmp_path):
    root = site(tmp_path)
    write(root / "_events" / "2026-11-15-hlth-usa.md", HLTH + 'end_date: "2026-11-18"\n')
    write(
        root / "_media" / "hlth-panel.md",
        'category: "Talks & Panels"\ntitle: "A panel"\nsource: "Elsewhere"\n'
        'sort_date: "2026-11-17"\narticle_url: "https://hlth.example.com/events/usa/"\n',
    )
    done = run(root, "2026-12-04")
    assert done == ["2026-11-15-hlth-usa.md: removed; already listed as hlth-panel.md"]
    assert sorted(p.name for p in (root / "_media").iterdir()) == ["hlth-panel.md"]
    assert not (root / "_events" / "2026-11-15-hlth-usa.md").exists()


def test_an_appearance_already_listed_by_name_is_not_added_twice(tmp_path):
    root = site(tmp_path)
    write(root / "_events" / "2026-11-15-hlth-usa.md", HLTH)
    write(root / "_media" / "x.md", 'title: "AI panel"\nsource: "HLTH USA, Las Vegas"\nsort_date: 2026-11-15\n')
    assert run(root, "2026-12-04") == ["2026-11-15-hlth-usa.md: removed; already listed as x.md"]


def test_the_same_link_in_another_year_is_a_new_appearance(tmp_path):
    root = site(tmp_path)
    write(root / "_events" / "2026-11-15-hlth-usa.md", HLTH)
    write(
        root / "_media" / "hlth-usa-2025.md",
        'title: "HLTH USA"\nsource: "HLTH"\nsort_date: "2025-10-20"\narticle_url: "https://hlth.example.com/events/usa/"\n',
    )
    assert run(root, "2026-12-04") == ["2026-11-15-hlth-usa.md: moved to _media/hlth-usa-2026.md"]


def test_a_taken_file_name_gets_a_number(tmp_path):
    root = site(tmp_path)
    write(root / "_events" / "2026-11-15-hlth-usa.md", HLTH)
    write(root / "_media" / "hlth-usa-2026.md", 'title: "Other"\nsort_date: "2026-01-01"\n')
    assert run(root, "2026-12-04") == ["2026-11-15-hlth-usa.md: moved to _media/hlth-usa-2026-2.md"]


def test_a_slug_already_carrying_its_year_is_not_given_it_twice(tmp_path):
    root = site(tmp_path)
    write(root / "_events" / "2026-11-15-hlth-usa-2026.md", HLTH)
    assert run(root, "2026-12-04") == ["2026-11-15-hlth-usa-2026.md: moved to _media/hlth-usa-2026.md"]


def test_an_event_an_editor_is_changing_is_left_alone(tmp_path):
    root = site(tmp_path)
    write(root / "_events" / "2026-11-15-hlth-usa.md", HLTH)
    assert run(root, "2026-12-04", skip=["2026-11-15-hlth-usa"]) == []
    assert (root / "_events" / "2026-11-15-hlth-usa.md").exists()


def test_upcoming_and_undated_events_stay(tmp_path):
    root = site(tmp_path)
    write(root / "_events" / "2027-01-10-next.md", HLTH.replace("2026-11-15", "2027-01-10"))
    write(root / "_events" / "undated.md", 'title: "TBD"\n')
    assert run(root, "2026-12-04") == []
    assert len(list((root / "_events").iterdir())) == 2


def test_text_that_needs_yaml_quoting_round_trips(tmp_path):
    root = site(tmp_path)
    tricky = 'Panel: "AI" & HIPAA # not a comment'
    write(root / "_events" / "2026-11-15-x.md", HLTH.replace('title: "HLTH USA"', "title: " + yaml.safe_dump(tricky).strip().removesuffix("...").strip()))
    run(root, "2026-12-04")
    assert front(root / "_media" / "x-2026.md")["title"] == tricky


def test_a_site_without_the_setting_is_untouched(tmp_path, monkeypatch):
    root = site(tmp_path, config="title: x\n")
    write(root / "_events" / "2026-11-15-hlth-usa.md", HLTH)
    out = tmp_path / "out.txt"
    monkeypatch.setenv("GITHUB_OUTPUT", str(out))
    assert rpe.main(["--site", str(root), "--today", "2026-12-04"]) == 0
    assert (root / "_events" / "2026-11-15-hlth-usa.md").exists()
    assert out.read_text() == "changed=false\ncount=0\n"


def test_main_reports_the_count(tmp_path, monkeypatch):
    root = site(tmp_path)
    write(root / "_events" / "2026-11-15-hlth-usa.md", HLTH)
    out = tmp_path / "out.txt"
    monkeypatch.setenv("GITHUB_OUTPUT", str(out))
    monkeypatch.setenv("SKIP_SLUGS", "")
    rpe.main(["--site", str(root), "--today", "2026-12-04"])
    assert out.read_text() == "changed=true\ncount=1\ncollection=events\nevents_folder=_events\nmedia_folder=_media\n"


def test_an_incomplete_setting_fails_loud(tmp_path):
    root = site(tmp_path, config="cms:\n  past_events:\n    events_folder: _events\n")
    with pytest.raises(SystemExit, match="media_folder, category"):
        rpe.load_config(root)


def test_today_is_the_date_in_the_site_time_zone():
    # 03:00 UTC on Dec 5 is still Dec 4 in New York.
    now = datetime(2026, 12, 5, 3, 0, tzinfo=timezone.utc)
    assert rpe.site_today("America/New_York", now) == "2026-12-04"
    assert rpe.site_today("UTC", now) == "2026-12-05"
    assert rpe.site_today("Not/AZone", now) == "2026-12-05"


def test_the_setting_s_own_time_zone_wins_over_the_site_s(tmp_path):
    root = site(tmp_path, config=CONFIG + "    timezone: America/Los_Angeles\n")
    assert rpe.load_config(root)["timezone"] == "America/Los_Angeles"
    (tmp_path / "b").mkdir()
    root2 = site(tmp_path / "b", config=CONFIG.replace("timezone: America/New_York\n", ""))
    assert rpe.load_config(root2)["timezone"] == "UTC"

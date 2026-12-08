"""items.py: settings, the item list, and the two-line front matter edit."""

from pathlib import Path

import pytest
import yaml

from media_archive_capture.items import (EditError, SettingsError, add_archive_fields,
                                         load_settings, needs_copy, object_base, read_items)

CONFIG = """\
timezone: America/New_York
cms:
  pdf_archive:
    bucket: example-media-archive
"""


def site(tmp_path: Path, config: str = CONFIG) -> Path:
    (tmp_path / "_config.yml").write_text(config, encoding="utf-8")
    (tmp_path / "_media").mkdir(exist_ok=True)
    return tmp_path


def test_no_block_means_off(tmp_path):
    assert load_settings(site(tmp_path, "title: x\n")) is None
    assert load_settings(site(tmp_path, "cms:\n  repository: o/r\n")) is None
    assert load_settings(tmp_path / "missing") is None


def test_defaults_and_site_time_zone(tmp_path):
    s = load_settings(site(tmp_path))
    assert (s.bucket, s.region, s.media_folder, s.limit, s.timezone) == (
        "example-media-archive", "us-east-1", "_media", 25, "America/New_York")


def test_every_key(tmp_path):
    s = load_settings(site(tmp_path, """\
cms:
  pdf_archive:
    bucket: example-media-archive
    region: eu-west-2
    media_folder: content/_press/
    limit: 3
    timezone: Europe/London
"""))
    assert (s.region, s.media_folder, s.limit, s.timezone) == (
        "eu-west-2", "content/_press", 3, "Europe/London")
    assert s.name_required_categories == frozenset()


def test_event_categories_are_read(tmp_path):
    s = load_settings(site(tmp_path, """\
cms:
  pdf_archive:
    bucket: example-media-archive
    name_required_categories: ["Talks & Panels", " Webinars "]
"""))
    assert s.name_required_categories == frozenset({"Talks & Panels", "Webinars"})


@pytest.mark.parametrize("block, message", [
    ("cms:\n  pdf_archive: yes\n", "must be a mapping"),
    ("cms:\n  pdf_archive: {}\n", "bucket"),
    ("cms:\n  pdf_archive: {bucket: Not_A_Bucket}\n", "bucket"),
    ("cms:\n  pdf_archive: {bucket: example-media-archive, region: mars}\n", "region"),
    ("cms:\n  pdf_archive: {bucket: example-media-archive, limit: 26}\n", "limit"),
    ("cms:\n  pdf_archive: {bucket: example-media-archive, limit: true}\n", "limit"),
    ("cms:\n  pdf_archive: {bucket: example-media-archive, media_folder: ../x}\n", "media_folder"),
    ("cms:\n  pdf_archive: {bucket: example-media-archive, name_required_categories: Talks}\n",
     "name_required_categories"),
    ("cms:\n  pdf_archive: {bucket: example-media-archive, name_required_categories: ['']}\n",
     "name_required_categories"),
    ("cms:\n  pdf_archive: {bucket: example-media-archive, name_required_categories: [3]}\n",
     "name_required_categories"),
])
def test_bad_settings_are_refused(tmp_path, block, message):
    with pytest.raises(SettingsError, match=message):
        load_settings(site(tmp_path, block))


def write(root: Path, name: str, front: str, body: str = "") -> Path:
    path = root / "_media" / name
    path.write_text(f"---\n{front}---\n{body}", encoding="utf-8")
    return path


def test_items_needing_a_copy(tmp_path):
    root = site(tmp_path)
    write(root, "a.md", 'title: "A"\narticle_url: "https://news.example.com/a"\npublished: false\n')
    write(root, "b.md", 'title: "B"\narticle_url: "https://news.example.com/b"\npdf_archive_file: "b.pdf"\n')
    write(root, "c.md", 'title: "C"\n')
    write(root, "d.md", 'title: "D"\narticle_url: "mailto:x@example.com"\n')
    write(root, "e.md", 'title: "E"\narticle_url: "https://news.example.com/e"\npdf_archive_file: ""\n')
    # A title that merely contains the key's text is not the key.
    write(root, "f.md", "title: 'pdf_archive_file: f.pdf'\narticle_url: https://news.example.com/f\n")
    (root / "_media" / "broken.md").write_text("---\ntitle: [unclosed\n---\n", encoding="utf-8")
    items = read_items(root / "_media")
    assert [i.slug for i in items] == ["a", "b", "c", "d", "e", "f"]
    assert [i.slug for i in items if needs_copy(i)] == ["a", "e", "f"]


def test_object_base_is_a_name_the_deploy_accepts():
    assert object_base("2026-04-hlth-panel") == "2026-04-hlth-panel"
    assert object_base("Café talk / notes") == "Caf-talk-notes"
    assert object_base("a..b") == "a.b"
    assert object_base("...") == "item"


def parsed(text: str) -> dict:
    return yaml.safe_load(text.split("---\n")[1])


def test_edit_adds_two_lines_and_nothing_else():
    before = '---\ntitle: "A"\narticle_url: "https://news.example.com/a"\npublished: false\n---\nBody ---\n'
    after = add_archive_fields(before, "a.pdf")
    assert after == ('---\ntitle: "A"\narticle_url: "https://news.example.com/a"\npublished: false\n'
                     'pdf_archive_file: "a.pdf"\npdf_public: false\n---\nBody ---\n')


def test_edit_replaces_an_empty_name_and_keeps_an_off_switch_in_place():
    before = '---\npdf_archive_file: ""\ntitle: "A"\npdf_public: false\n---\n'
    after = add_archive_fields(before, "a.pdf")
    assert after == '---\npdf_archive_file: "a.pdf"\ntitle: "A"\npdf_public: false\n---\n'


def test_edit_keeps_windows_line_endings():
    before = '---\r\ntitle: "A"\r\n---\r\nBody\r\n'
    after = add_archive_fields(before, "a.pdf")
    assert after == '---\r\ntitle: "A"\r\npdf_archive_file: "a.pdf"\r\npdf_public: false\r\n---\r\nBody\r\n'


def test_name_is_emitted_by_the_yaml_emitter():
    after = add_archive_fields('---\ntitle: "A"\n---\n', 'odd"name\\.pdf')
    assert parsed(after)["pdf_archive_file"] == 'odd"name\\.pdf'


def test_a_key_twice_is_refused():
    with pytest.raises(EditError):
        add_archive_fields('---\npdf_public: false\npdf_public: false\n---\n', "a.pdf")


def test_a_multi_line_value_is_refused_not_mangled():
    with pytest.raises(EditError):
        add_archive_fields('---\npdf_archive_file:\n  - one\ntitle: "A"\n---\n', "a.pdf")


def test_no_front_matter_is_refused():
    with pytest.raises(EditError):
        add_archive_fields("Just a body\n", "a.pdf")


def test_a_quoted_key_the_line_match_missed_is_refused_not_doubled():
    # `"pdf_archive_file":` is not matched lexically, so the edit would add a
    # second key; PyYAML would keep the last one and read back fine.
    text = '---\ntitle: Talk\n"pdf_archive_file": ""\n---\nBody.\n'
    with pytest.raises(EditError):
        add_archive_fields(text, "talk.pdf")

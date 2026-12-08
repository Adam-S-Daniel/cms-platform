"""The site's settings, its media items, and the two-line front matter edit.

Front matter is read with a real YAML parser, never a line scan: a title that
happens to contain `pdf_archive_file:` must not count as one. The edit itself
touches only the `pdf_archive_file` and `pdf_public` lines, and the result is
parsed again and must equal the old data plus exactly those two keys, or the
file is left as it was.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from urllib.parse import urlsplit

import yaml

from past_events.retire_past_events import as_iso, read_front_matter, text_of

DEFAULT_REGION = "us-east-1"
DEFAULT_FOLDER = "_media"
MAX_LIMIT = 25
# The deploy's publish step accepts only a bare `<name>.pdf` of these
# characters (scripts/publish-opted-in-pdfs.sh), so a name built here must too.
SAFE_NAME = re.compile(r"[^A-Za-z0-9._-]+")
BUCKET_NAME = re.compile(r"^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$")
REGION_NAME = re.compile(r"^[a-z]{2}(-[a-z]+)+-\d$")
TOP_LEVEL_KEY = "^{}[ \t]*:"


class SettingsError(ValueError):
    pass


class EditError(ValueError):
    pass


@dataclass(frozen=True)
class Settings:
    bucket: str
    region: str = DEFAULT_REGION
    media_folder: str = DEFAULT_FOLDER
    limit: int = MAX_LIMIT
    timezone: str = "UTC"
    # Items in these categories are identified by the person's name, not by
    # title words, except in an archive capture from on or before their date.
    name_required_categories: frozenset[str] = frozenset()


@dataclass(frozen=True)
class MediaItem:
    path: Path
    slug: str
    data: dict

    @property
    def url(self) -> str:
        return text_of(self.data.get("article_url"))

    @property
    def archive_file(self) -> str:
        return text_of(self.data.get("pdf_archive_file"))

    @property
    def title(self) -> str:
        return text_of(self.data.get("title"))

    @property
    def source(self) -> str:
        return text_of(self.data.get("source"))

    @property
    def category(self) -> str:
        return text_of(self.data.get("category"))

    @property
    def sort_date(self) -> str:
        return as_iso(self.data.get("sort_date"))


def load_settings(site: Path) -> Settings | None:
    """The `cms.pdf_archive` block of `_config.yml`, or None when there is none."""
    cfg_path = site / "_config.yml"
    if not cfg_path.is_file():
        return None
    cfg = yaml.safe_load(cfg_path.read_text(encoding="utf-8")) or {}
    if not isinstance(cfg, dict):
        return None
    cms = cfg.get("cms")
    block = cms.get("pdf_archive") if isinstance(cms, dict) else None
    if block is None:
        return None
    if not isinstance(block, dict):
        raise SettingsError("cms.pdf_archive in _config.yml must be a mapping")
    bucket = text_of(block.get("bucket"))
    if not BUCKET_NAME.match(bucket):
        raise SettingsError("cms.pdf_archive.bucket must be the archive bucket's name")
    region = text_of(block.get("region")) or DEFAULT_REGION
    if not REGION_NAME.match(region):
        raise SettingsError("cms.pdf_archive.region must be an AWS region such as us-east-1")
    folder = text_of(block.get("media_folder")) or DEFAULT_FOLDER
    parts = PurePosixPath(folder)
    if parts.is_absolute() or ".." in parts.parts or "\\" in folder:
        raise SettingsError("cms.pdf_archive.media_folder must be a folder inside the site")
    limit = block.get("limit", MAX_LIMIT)
    if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= MAX_LIMIT:
        raise SettingsError(f"cms.pdf_archive.limit must be a whole number from 1 to {MAX_LIMIT}")
    tz = text_of(block.get("timezone")) or text_of(cfg.get("timezone")) or "UTC"
    named = block.get("name_required_categories", [])
    if not isinstance(named, list) or not all(isinstance(c, str) and c.strip() for c in named):
        raise SettingsError("cms.pdf_archive.name_required_categories must be a list of "
                            "category names")
    return Settings(bucket, region, str(parts), limit, tz,
                    frozenset(c.strip() for c in named))


def is_web_url(url: str) -> bool:
    try:
        parts = urlsplit(url)
    except ValueError:
        return False
    return parts.scheme in ("http", "https") and bool(parts.hostname)


def read_items(folder: Path) -> list[MediaItem]:
    """Every media item with readable front matter, hidden ones included."""
    items = []
    if not folder.is_dir():
        return items
    for path in sorted(folder.glob("*.md")):
        try:
            parsed = read_front_matter(path.read_text(encoding="utf-8"))
        except (yaml.YAMLError, UnicodeDecodeError):
            parsed = None
        if parsed:
            items.append(MediaItem(path, path.stem, parsed[0]))
    return items


def needs_copy(item: MediaItem) -> bool:
    """A link to copy and no archived file named yet."""
    return is_web_url(item.url) and not item.archive_file


def object_base(slug: str) -> str:
    """The slug as a bare object name stem the deploy's publish step accepts."""
    base = SAFE_NAME.sub("-", slug).strip("-.")
    while ".." in base:
        base = base.replace("..", ".")
    return base or "item"


def yaml_string(value: str) -> str:
    """`value` as one double-quoted YAML scalar, from the YAML emitter itself."""
    out = yaml.safe_dump(value, default_style='"', allow_unicode=True, width=1_000_000)
    out = out.rstrip("\n")
    if "\n" in out or not out.startswith('"'):
        raise EditError("the file name does not fit on one line")
    return out


def _set_line(lines: list[str], key: str, line: str, insert_at: int) -> None:
    """Replace the one top-level `key:` line, or insert `line` at `insert_at`.

    Which line holds the key is a lexical question (a line starting with the
    key at column 0); whether the edit was right is answered by parsing the
    result in add_archive_fields, which refuses anything else."""
    pattern = re.compile(TOP_LEVEL_KEY.format(re.escape(key)))
    hits = [i for i, text in enumerate(lines) if pattern.match(text)]
    if len(hits) > 1:
        raise EditError(f"{key} appears more than once")
    if hits:
        lines[hits[0]] = line
    else:
        lines.insert(insert_at, line)


class _UniqueKeyLoader(yaml.SafeLoader):
    """SafeLoader that refuses a mapping with the same key twice: PyYAML keeps
    the last one silently, so a quoted `"pdf_archive_file":` the lexical match
    missed would otherwise read back fine with two keys in the file."""

    def construct_mapping(self, node, deep=False):
        seen = set()
        for key_node, _ in node.value:
            key = self.construct_object(key_node, deep=True)
            try:
                if key in seen:
                    raise yaml.constructor.ConstructorError(
                        None, None, "duplicate key", key_node.start_mark)
                seen.add(key)
            except TypeError:
                pass
        return super().construct_mapping(node, deep=deep)


def add_archive_fields(text: str, name: str) -> str:
    """`text` with `pdf_archive_file: "<name>"` and `pdf_public: false` set in
    its front matter, every other byte unchanged. Raises EditError when the
    result would not parse back to the same data plus those two keys."""
    parsed = read_front_matter(text)
    if parsed is None:
        raise EditError("no front matter")
    before, body = parsed
    lines = text.splitlines(keepends=True)
    close = next(i for i in range(1, len(lines)) if lines[i].strip() == "---")
    newline = "\r\n" if lines[0].endswith("\r\n") else "\n"
    front = [ln.rstrip("\r\n") for ln in lines[1:close]]
    _set_line(front, "pdf_archive_file", "pdf_archive_file: " + yaml_string(name), len(front))
    _set_line(front, "pdf_public", "pdf_public: false", len(front))
    result = "".join([lines[0]] + [ln + newline for ln in front] + lines[close:])

    try:
        after = read_front_matter(result)
        yaml.load("".join(ln + "\n" for ln in front), Loader=_UniqueKeyLoader)
    except yaml.YAMLError:
        raise EditError("the edited front matter does not parse") from None
    want = dict(before)
    want["pdf_archive_file"] = name
    want["pdf_public"] = False
    if after is None or after[0] != want or after[1] != body:
        raise EditError("the edited front matter does not read back as expected")
    return result

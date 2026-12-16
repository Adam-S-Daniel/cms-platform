import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest
from analytics_modules import report_goaccess as report
from analytics_modules import report_schema

FIXTURES = Path(__file__).parent / "fixtures"
ROLLUP_FIXTURE = Path(__file__).resolve().parents[2] / "analytics_rollup" / "tests" / "fixtures" / "logs" / "2026" / "12" / "13"
DAY = "2026-12-13"
FIXTURE_IPS = ("192.0.2.10", "198.51.100.7", "203.0.113.5", "192.0.2.200")


def goaccess_output():
    return json.loads((FIXTURES / "goaccess-1.13.1.json").read_text(encoding="utf-8"))


def test_convert_makes_a_neutral_report():
    days = {"id": "days", "title": "Days", "rows": [{"label": DAY, "hits": 19, "visitors": 4}]}
    out = report.convert(goaccess_output(), 30, "all", "2026-11-14", DAY, days)
    assert report_schema.check(out) == []
    assert out["totals"] == {"requests": 19, "visitors": 4, "not_found": 5}
    assert out["days_with_data"] == 1
    ids = [p["id"] for p in out["panels"]]
    assert ids[0] == "days" and ids[1] == "pages" and "browsers" in ids and "hours" in ids
    assert "hosts" in ids  # site hosts (vhosts); the address panel is turned off
    pages = next(p for p in out["panels"] if p["id"] == "pages")["rows"]
    assert pages[0] == {"label": "/", "hits": 5, "visitors": 4}
    assert {"label": "POST /", "hits": 1, "visitors": 1} in pages  # GoAccess keeps methods apart
    assert all(len(p["rows"]) <= report.ROWS for p in out["panels"] if p["id"] not in ("days", "hours"))


def test_convert_tolerates_odd_input():
    days = {"id": "days", "title": "Days", "rows": []}
    out = report.convert({"general": "x", "requests": {"data": [{"data": 5}, "x", {"data": "/a", "hits": {"count": -1}}]}},
                         7, "people", "2026-12-07", DAY, days)
    assert report_schema.check(out) == []
    assert out["totals"] == {"requests": 0, "visitors": 0, "not_found": 0}
    assert next(p for p in out["panels"] if p["id"] == "pages")["rows"] == [{"label": "/a", "hits": 0, "visitors": 0}]


def test_feed_from_raw_logs_scrambles_and_decodes(tmp_path, capsys):
    logs = tmp_path / "logs" / DAY
    logs.mkdir(parents=True)
    for f in ROLLUP_FIXTURE.iterdir():
        shutil.copy(f, logs / f.name)
    feed = tmp_path / "feed"
    assert report.main(["feed", "--source", "logs", "--in", str(tmp_path / "logs"), "--out", str(feed),
                        "--first-day", "2026-12-07", "--last-day", DAY]) == 0
    text = "".join(p.read_text(encoding="utf-8") for p in feed.rglob("*.jsonl"))
    for ip in FIXTURE_IPS:
        assert ip not in text
    assert "%20" not in "".join(json.loads(line)["cs(User-Agent)"] for line in text.splitlines())
    assert sorted(p.parent.name for p in feed.rglob("*.jsonl")) == ["people", "scanners"]
    log = capsys.readouterr().out
    assert log.startswith("report: 1 days read (")
    for ip in FIXTURE_IPS:
        assert ip not in log


def test_days_panel_counts_hits_and_visitors_per_day(tmp_path):
    a = tmp_path / "people" / f"{DAY}.jsonl"
    b = tmp_path / "tests" / f"{DAY}.jsonl"
    for path in (a, b):
        path.parent.mkdir(parents=True)
    a.write_text('{"c-ip":"fd00::1","cs(User-Agent)":"x"}\n{"c-ip":"fd00::1","cs(User-Agent)":"x"}\nnot json\n', encoding="utf-8")
    b.write_text('{"c-ip":"fd00::2","cs(User-Agent)":"y"}\n', encoding="utf-8")
    assert report.days_panel([a, b])["rows"] == [{"label": DAY, "hits": 3, "visitors": 2}]


def test_build_with_no_data_writes_empty_reports_without_goaccess(tmp_path):
    out = tmp_path / "out"
    index = report.build(tmp_path / "feed", out, report._day(DAY), [7], "logs", report.GoAccess(binary="/nonexistent/goaccess"), "2026-12-16T06:00:00Z")
    assert index["engine_version"] == "unknown"
    assert set(index["reports"]) == {f"7d-{s}" for s in index["segments"]}
    assert all(e["download"] is None and e["requests"] == 0 for e in index["reports"].values())
    assert json.loads((out / "index.json").read_text()) == index
    assert report_schema.check(json.loads((out / "7d-people.json").read_text())) == []


def _image_present() -> bool:
    """The pinned image is already pulled (the test never pulls: no network in tests)."""
    if shutil.which("docker") is None:
        return False
    try:
        ref = report.image_from_dockerfile()
        done = subprocess.run(["docker", "image", "inspect", ref], capture_output=True, check=False)
    except (OSError, ValueError):
        return False
    return done.returncode == 0


ENGINES = [
    pytest.param(
        lambda: report.GoAccess(binary="goaccess"),
        marks=pytest.mark.skipif(shutil.which("goaccess") is None, reason="GoAccess is not installed"),
        id="local",
    ),
    pytest.param(
        lambda: report.GoAccess(image=report.image_from_dockerfile()),
        # self-ci pulls the image and sets ANALYTICS_REQUIRE_GOACCESS_IMAGE, so
        # there a missing image fails this test instead of skipping it.
        marks=pytest.mark.skipif(
            not _image_present() and os.environ.get("ANALYTICS_REQUIRE_GOACCESS_IMAGE") != "1",
            reason="the pinned GoAccess image is not pulled",
        ),
        id="sandbox",
    ),
]


@pytest.mark.parametrize("engine", ENGINES)
def test_build_runs_goaccess_end_to_end(tmp_path, engine):
    logs = tmp_path / "logs" / DAY
    logs.mkdir(parents=True)
    for f in ROLLUP_FIXTURE.iterdir():
        shutil.copy(f, logs / f.name)
    feed, out = tmp_path / "feed", tmp_path / "out"
    report.write_feed("logs", tmp_path / "logs", feed, report._day("2026-12-01"), report._day(DAY))
    index = report.build(feed, out, report._day("2026-12-14"), [7, 30], "logs", engine(), "2026-12-16T06:00:00Z")
    assert index["engine_version"] != "unknown"
    entry = index["reports"]["7d-all"]
    assert entry["download"] == "7d-all.html" and entry["requests"] > 0
    assert (out / "7d-all.html").read_text(encoding="utf-8").lstrip().lower().startswith("<!doctype html")
    full = json.loads((out / "30d-all.json").read_text())
    assert report_schema.check(full) == []
    assert full["totals"]["requests"] == sum(index["reports"][f"30d-{s}"]["requests"] for s in ("people", "crawlers", "tests", "scanners"))
    assert {p["id"] for p in full["panels"]} >= {"days", "pages", "not_found", "browsers", "hours"}
    assert sorted(p.name for p in out.iterdir() if not p.name.endswith((".json", ".html"))) == []
    every = "".join(p.read_text(encoding="utf-8", errors="replace") for p in out.iterdir())
    for ip in FIXTURE_IPS:
        assert ip not in every


def test_the_pinned_image_has_a_digest():
    ref = report.image_from_dockerfile()
    assert ref.startswith("docker.io/allinurl/goaccess:")
    assert "@sha256:" in ref


@pytest.mark.parametrize(
    "text",
    [
        "FROM docker.io/allinurl/goaccess:1.13.1\n",  # no digest
        "FROM docker.io/allinurl/goaccess@sha256:abc\n",  # short digest
        "# nothing\n",
        "FROM a:1@sha256:" + "0" * 64 + "\nFROM b:1@sha256:" + "0" * 64 + "\n",  # two images
        "FROM a:1@sha256:" + "0" * 64 + " AS x\n",
        "FROM A:1@sha256:" + "0" * 64 + "\n",
    ],
)
def test_image_from_dockerfile_refuses_anything_but_one_pinned_image(tmp_path, text):
    path = tmp_path / "Dockerfile"
    path.write_text(text, encoding="utf-8")
    with pytest.raises(ValueError):
        report.image_from_dockerfile(path)


def test_the_sandbox_command(tmp_path):
    image = "docker.io/allinurl/goaccess:1.13.1@sha256:" + "a" * 64
    mounts = (report._bind(tmp_path, "/feed", True),)
    cmd = report.GoAccess(image=image).command(["--version"], mounts)
    assert cmd == [
        "docker", "run",
        "--rm", "--pull=never", "--network=none", "--read-only", "--cap-drop=ALL",
        "--security-opt=no-new-privileges", "--pids-limit=64", "--memory=2g", "--memory-swap=2g",
        "--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=64m",
        f"--user={os.getuid()}:{os.getgid()}",
        f"--mount=type=bind,src={tmp_path.resolve()},dst=/feed,readonly",
        image, "--version",
    ]  # fmt: skip
    assert not any(a.startswith(("-e", "--env", "--privileged", "--network=host", "-v")) for a in cmd)
    assert report.GoAccess(binary="/opt/goaccess").command(["--version"]) == ["/opt/goaccess", "--version"]


def test_bind_refuses_paths_that_would_change_the_mount(tmp_path):
    odd = tmp_path / "a,dst=etc"
    odd.mkdir()
    with pytest.raises(ValueError):
        report._bind(odd, "/feed", True)


def test_read_output_refuses_links_and_oversized_files(tmp_path):
    real = tmp_path / "real.json"
    real.write_text("{}", encoding="utf-8")
    link = tmp_path / "report.json"
    link.symlink_to(real)
    with pytest.raises(RuntimeError):
        report._read_output(link, 100)
    with pytest.raises(RuntimeError):
        report._read_output(tmp_path / "missing.json", 100)
    with pytest.raises(RuntimeError):
        report._read_output(real, 1)
    assert report._read_output(real, 100) == b"{}"


def test_convert_survives_malformed_goaccess_output():
    days = {"id": "days", "title": "Days", "rows": []}
    junk = {
        "general": [],
        "not_found": {"metadata": "x", "data": [None, {"data": 5}, {"data": "/a", "hits": "9"}]},
        "requests": {"data": [{"data": "/" + "x" * 1000, "hits": {"count": True}, "visitors": {"count": -1}}]},
        "browsers": [],
    }
    out = report.convert(junk, 7, "all", "2026-12-07", DAY, days)
    assert out["totals"] == {"requests": 0, "visitors": 0, "not_found": 0}
    pages = next(p for p in out["panels"] if p["id"] == "pages")
    assert pages["rows"] == [{"label": "/" + "x" * (report.MAX_LABEL - 1), "hits": 0, "visitors": 0}]
    assert report_schema.check(out) == []


def test_report_names():
    assert report_schema.report_name(30, "people") == "30d-people"
    for bad in ((0, "people"), (30, "../x"), (1000, "people"), (7, "People")):
        with pytest.raises(ValueError):
            report_schema.report_name(*bad)


def test_full_referring_urls_are_turned_off():
    # Review finding (2026-12): GoAccess's REFERRERS panel lists whole
    # referring URLs, which can name one person's page or search.
    assert "REFERRERS" in report.IGNORED_PANELS and "HOSTS" in report.IGNORED_PANELS
    assert "referrers" not in {key for key, _, _ in report.PANELS}


class _FakeRun:
    """Stands in for subprocess.run: records calls, answers with set return codes."""

    def __init__(self, codes, stderr=b"", on_call=None):
        self.codes = list(codes)
        self.stderr = stderr
        self.calls = []
        self.on_call = on_call

    def __call__(self, cmd, **kwargs):
        self.calls.append((cmd, kwargs))
        if self.on_call:
            self.on_call(cmd)
        stdout = b"c0ffee\n" if cmd[:2] == ["docker", "create"] else None
        return subprocess.CompletedProcess(cmd, self.codes.pop(0), stdout=stdout, stderr=self.stderr)


IMAGE = "docker.io/example/goaccess:1.0@sha256:" + "a" * 64
PULL = ["docker", "pull", "--quiet", IMAGE]


def _no_sleep(waits):
    return waits.append


def test_pull_succeeds_first_time_without_retry():
    run = _FakeRun([0])
    assert report.pull_image(IMAGE, run=run, sleep=_no_sleep([])) is True
    assert [c for c, _ in run.calls] == [PULL]
    assert "env" not in run.calls[0][1]


def test_refused_pull_retries_with_an_empty_docker_config(capsys):
    run = _FakeRun([1, 0])
    waits = []
    assert report.pull_image(IMAGE, run=run, sleep=_no_sleep(waits)) is True
    assert [c for c, _ in run.calls] == [PULL, PULL]
    config = run.calls[1][1]["env"]["DOCKER_CONFIG"]
    assert config and config != os.environ.get("DOCKER_CONFIG")
    assert not Path(config).exists()  # the empty folder is removed afterwards
    assert waits == []  # the anonymous try comes at once


def test_pull_backs_off_between_rounds_then_succeeds(capsys):
    run = _FakeRun([1, 1, 1, 1, 1, 0])
    waits = []
    assert report.pull_image(IMAGE, run=run, sleep=_no_sleep(waits)) is True
    assert len(run.calls) == 6
    assert waits == [w for w in report.PULL_BACKOFF if w]
    assert "trying again in" in capsys.readouterr().out


def test_pull_fails_after_every_round(capsys):
    run = _FakeRun([1] * 6, stderr=b"line one\n429 Too Many Requests\n")
    assert report.pull_image(IMAGE, run=run, sleep=_no_sleep([])) is False
    assert len(run.calls) == 2 * len(report.PULL_BACKOFF)
    assert "429 Too Many Requests" in capsys.readouterr().err


def test_fetch_uses_a_matching_archive_without_pulling(tmp_path):
    archive = tmp_path / "image.tar"
    archive.write_bytes(b"tar")
    run = _FakeRun([0, 0, 0])
    assert report.fetch_image(IMAGE, archive, run=run, sleep=_no_sleep([])) == "cache"
    assert [c for c, _ in run.calls] == [
        ["docker", "load", "--quiet", "--input", str(archive)],
        ["docker", "create", "--pull=never", "--entrypoint=/goaccess-cache-check", IMAGE],
        ["docker", "rm", "--force", "c0ffee"],
    ]


def test_fetch_pulls_when_the_archive_is_not_the_pinned_image(tmp_path, capsys):
    archive = tmp_path / "image.tar"
    archive.write_bytes(b"tar")
    # load ok, create by digest fails (rm of nothing skipped), pull ok, tag ok, save ok
    run = _FakeRun([0, 1, 0, 0, 0, 0])
    assert report.fetch_image(IMAGE, archive, run=run, sleep=_no_sleep([])) == "pull"
    cmds = [c for c, _ in run.calls]
    assert cmds[1] == ["docker", "create", "--pull=never", "--entrypoint=/goaccess-cache-check", IMAGE]
    assert cmds[3] == PULL
    assert cmds[4] == ["docker", "tag", IMAGE, IMAGE.split("@")[0]]
    assert cmds[5] == ["docker", "save", "--output", str(archive), IMAGE.split("@")[0]]
    assert "not the pinned one" in capsys.readouterr().out


def test_an_archive_that_loads_but_cannot_run_is_not_used(tmp_path):
    # `docker load` exits 0 on an archive with a missing layer, and the
    # name still resolves; only creating a container shows it is broken.
    archive = tmp_path / "image.tar"
    archive.write_bytes(b"tar")
    run = _FakeRun([0, 1, 0, 0, 0, 0])
    assert report.load_archive(IMAGE, archive, run=run) is False
    assert [c[1] for c, _ in run.calls] == ["load", "create", "rm"]


def test_fetch_with_no_archive_pulls_and_saves_it(tmp_path):
    archive = tmp_path / "cache" / "image.tar"
    run = _FakeRun([0, 0, 0])
    assert report.fetch_image(IMAGE, archive, run=run, sleep=_no_sleep([])) == "pull"
    assert [c[0] for c, _ in run.calls] == ["docker"] * 3
    assert [c[1] for c, _ in run.calls] == ["pull", "tag", "save"]
    assert archive.parent.is_dir()


def test_a_failed_save_leaves_no_partial_archive_and_still_succeeds(tmp_path, capsys):
    archive = tmp_path / "image.tar"
    run = _FakeRun([0, 0, 1], on_call=lambda cmd: cmd[1] == "save" and archive.write_bytes(b"partial"))
    assert report.fetch_image(IMAGE, archive, run=run, sleep=_no_sleep([])) == "pull"
    assert not archive.exists()
    assert "::warning::" in capsys.readouterr().out


def test_fetch_fails_when_no_archive_and_every_pull_fails(tmp_path):
    run = _FakeRun([1] * 6)
    assert report.fetch_image(IMAGE, tmp_path / "missing.tar", run=run, sleep=_no_sleep([])) is None
    assert all(c[1] == "pull" for c, _ in run.calls)


def test_pull_command_uses_the_pinned_reference(monkeypatch, capsys, tmp_path):
    seen = []
    monkeypatch.setattr(report, "fetch_image", lambda image, archive: seen.append((image, archive)) or "cache")
    assert report.main(["pull", "--archive", str(tmp_path / "a.tar")]) == 0
    assert seen == [(report.image_from_dockerfile(), tmp_path / "a.tar")]
    out = capsys.readouterr().out
    assert "@" not in out and "from the cache" in out
    seen.clear()
    assert report.main(["pull"]) == 0
    assert seen == [(report.image_from_dockerfile(), None)]

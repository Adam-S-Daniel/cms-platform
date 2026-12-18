import pytest
from analytics_modules import KINDS, config


def _site(modules: str) -> str:
    return "url: https://example.com\ncms:\n  analytics:\n    api_url: https://analytics-api.example.com\n" + modules


NONE = {kind: "" for kind in KINDS}


@pytest.mark.parametrize(
    "text, expected",
    [
        ("url: https://example.com\n", NONE),  # analytics off: modules are not read
        ("cms:\n  analytics: true\n  modules: {report: nonsense}\n", NONE),
        (_site(""), NONE),
        (_site("    modules:\n"), NONE),
        (_site("    modules: {}\n"), NONE),
        (_site("    modules:\n      report: goaccess\n"), {**NONE, "report": "goaccess"}),
        (_site("    modules:\n      report:\n"), NONE),
        (
            _site("    modules:\n      log_archive: scrambled-ips\n      report: goaccess\n"),
            {**NONE, "log_archive": "scrambled-ips", "report": "goaccess"},
        ),
        (
            _site("    modules:\n      trends: athena\n      log_archive: scrambled-ips\n"),
            {**NONE, "log_archive": "scrambled-ips", "trends": "athena"},
        ),
    ],
)
def test_read(text, expected):
    assert config.read(text) == expected


@pytest.mark.parametrize(
    "modules, fragment",
    [
        ("    modules: goaccess\n", "must be a mapping"),
        ("    modules: [goaccess]\n", "must be a mapping"),
        ("    modules:\n      reports: goaccess\n", "unknown kind 'reports'; the kinds are: log_archive, report, trends"),
        ("    modules:\n      report: GoAccess\n", "report must be one of: goaccess"),
        ("    modules:\n      report: off\n", "got False"),  # YAML 1.1: off is a boolean
        ("    modules:\n      log_archive: yes\n", "log_archive must be one of: scrambled-ips"),
        ("    modules:\n      log_archive: 90\n", "got 90"),
        # The Athena table is over the scrambled archive, so without it there is nothing to read.
        ("    modules:\n      trends: athena\n", "trends: athena needs log_archive: scrambled-ips"),
        ("    modules:\n      report: goaccess\n      trends: athena\n", "trends: athena needs log_archive: scrambled-ips"),
    ],
)
def test_refuses_what_it_does_not_know(modules, fragment):
    with pytest.raises(config.ConfigError) as err:
        config.read(_site(modules))
    assert fragment in str(err.value)


def test_messages_name_every_accepted_value():
    for kind, implementations in KINDS.items():
        with pytest.raises(config.ConfigError) as err:
            config.read(_site(f"    modules:\n      {kind}: nope\n"))
        for name in implementations:
            assert name in str(err.value)


def test_main_prints_one_line_per_kind(tmp_path, capsys):
    path = tmp_path / "_config.yml"
    path.write_text(_site("    modules:\n      report: goaccess\n"), encoding="utf-8")
    assert config.main([str(path)]) == 0
    assert capsys.readouterr().out.splitlines() == ["log_archive=", "report=goaccess", "trends="]


def test_main_exits_1_on_a_bad_value(tmp_path, capsys):
    path = tmp_path / "_config.yml"
    path.write_text(_site("    modules:\n      report: nope\n"), encoding="utf-8")
    assert config.main([str(path)]) == 1
    captured = capsys.readouterr()
    assert captured.out == ""
    assert "report must be one of: goaccess" in captured.err


def test_main_exits_1_on_unreadable_yaml(tmp_path, capsys):
    path = tmp_path / "_config.yml"
    path.write_text("cms: [\n", encoding="utf-8")
    assert config.main([str(path)]) == 1
    assert "cannot read the site config (" in capsys.readouterr().err

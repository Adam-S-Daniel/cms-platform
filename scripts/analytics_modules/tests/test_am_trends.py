import csv
import datetime as dt
import json
import re
from pathlib import Path
from types import SimpleNamespace

import pytest
import yaml
from analytics_modules import trends_athena as trends
from analytics_modules.log_archive_scrambled_ips import build_day, key_for
from analytics_modules.scramble import FIELDS
from analytics_modules.segments import ALL, SCANNER_404S, SEGMENTS, classify
from analytics_rollup.rollup import MIN_COUNT, rollup_day
from analytics_stacks.aws import Aws, Result

SAFARI = "Mozilla/5.0%20(Macintosh)%20Version/17.0%20Safari/605.1"
PLAYWRIGHT = "Mozilla/5.0%20HeadlessChrome/131.0%20Playwright/1.49"
BUCKET = "example-com-analytics-logs"
QUERY_ID = "0a1b2c3d-0000-4000-8000-00000000abcd"
ROOT = Path(__file__).resolve().parents[3]


def rec(day="2026-12-01", client="fd00::1", path="/", status="200", ua=SAFARI, ref="-", host="example.com",
        method="GET", content_type="text/html"):
    return {
        "date": day, "c-ip": client, "cs-method": method, "cs-uri-stem": path, "sc-status": status,
        "cs(Referer)": ref, "cs(User-Agent)": ua, "x-host-header": host, "sc-content-type": content_type,
    }


def group(records):
    """What QUERY returns: identical requests as one row with a count, in day order."""
    counts = {}
    for r in records:
        key = tuple(r[f] for f in trends.COLUMNS.values())
        counts[key] = counts.get(key, 0) + 1
    return [(dict(zip(trends.COLUMNS.values(), k)), n) for k, n in sorted(counts.items(), key=lambda kv: kv[0][0])]


def build(records, **kwargs):
    return trends.build(group(records), "example.com", ["admin.example.com"], "2026-12-18T00:00:00Z", **kwargs)


MIXED = [
    *[rec(client="fd00::1", path="/post/", ref="https://news.example.net/a?b")] * 3,
    rec(client="fd00::1", path="/app.css", content_type="text/css"),
    rec(client="fd00::2", path="/post/index.html"),
    rec(client="fd00::3", ua="Googlebot/2.1", path="/post/"),
    rec(client="fd00::4", ua=PLAYWRIGHT, path="/"),
    rec(client="fd00::4", path="/blog/"),  # the same test run, an ordinary agent
    *[rec(client="fd00::5", path="/guess/", status="404")] * SCANNER_404S,
    rec(client="fd00::5", path="/"),  # the scanner's page view counts with it
    *[rec(client="-", path="/nope/", status="404")] * SCANNER_404S,
    *[rec(client="-", path="/")] * 2,
    rec(client="fd00::6", path="/admin/"),
    rec(client="fd00::6", host="d111111abcdef8.cloudfront.net"),
    rec(client="fd00::6", method="HEAD"),
]


# ── The same numbers as the code it reuses ─────────────────────────────────


def test_grouped_classification_equals_one_by_one():
    one_by_one = {}
    for segment, r in classify(MIXED):
        key = (segment, *r.values())
        one_by_one[key] = one_by_one.get(key, 0) + 1
    rows = group(MIXED)
    grouped = {
        (segment, *r.values()): n
        for (segment, r), (_, n) in zip(classify([r for r, _ in rows], [n for _, n in rows]), rows)
    }
    assert grouped == one_by_one


def test_every_segment_together_equals_the_rollup():
    monthly = build(MIXED)["monthly"]["segments"]
    rollup, _ = rollup_day(MIXED, "2026-12-01", "example.com", ["admin.example.com"])
    assert monthly[ALL]["page_views"] == [rollup["page_views"] + rollup["bot_page_views"]]
    assert sum(monthly[s]["page_views"][0] for s in SEGMENTS) == monthly[ALL]["page_views"][0]


def test_segments_split():
    monthly = build(MIXED)["monthly"]["segments"]
    assert {s: (v["page_views"], v["uniques"]) for s, v in monthly.items()} == {
        "people": ([6], [3]), "crawlers": ([1], [1]), "tests": ([2], [2]), "scanners": ([1], [1]), "all": ([10], [7]),
    }


# ── Months, folding, files ─────────────────────────────────────────────────


def test_months_have_no_gaps_and_lists_line_up():
    data = build([rec(day="2025-11-30"), *[rec(day="2026-02-01", path="/new/")] * 4, rec(day="2026-02-02")])
    assert data["monthly"]["months"] == ["2025-11", "2025-12", "2026-01", "2026-02"]
    assert data["monthly"]["days"] == [1, 0, 0, 2]
    assert data["monthly"]["segments"]["people"]["page_views"] == [1, 0, 0, 5]
    assert data["pages"]["items"] == [{"label": "/new/", "first_month": "2026-02", "total": 4, "views": [None, None, None, 4]}]
    assert data["pages"]["other"] == [1, 0, 0, 1]


def test_rare_values_are_folded_in_every_month():
    rare = MIN_COUNT - 1
    records = [
        *[rec(path="/post/", ref="https://news.example.net/private-page")] * MIN_COUNT,
        *[rec(path="/rare/", ref="https://rare.example.net/")] * rare,
        *[rec(day="2027-01-01", path="/post/")] * rare,
    ]
    data = build(records)
    [page] = data["pages"]["items"]
    assert (page["label"], page["views"], page["total"]) == ("/post/", [MIN_COUNT, None], MIN_COUNT)
    assert data["pages"]["other"] == [rare, rare]
    assert [i["label"] for i in data["referrers"]["items"]] == ["news.example.net"]
    assert data["referrers"]["other"] == [rare, 0]


def test_only_the_top_values_are_listed_and_the_rest_is_other(monkeypatch):
    monkeypatch.setattr(trends, "TOP_PAGES", 2)
    records = [rec(path=f"/p{i}/") for i in range(4) for _ in range(MIN_COUNT + i)]
    data = build(records)
    assert [i["label"] for i in data["pages"]["items"]] == ["/p3/", "/p2/"]
    assert data["pages"]["other"] == [2 * MIN_COUNT + 1]


def test_own_and_admin_referrers_are_left_out():
    refs = ["https://example.com/", "https://www.example.com/a", "https://admin.example.com/admin/", "-"]
    data = build([rec(ref=r) for r in refs for _ in range(MIN_COUNT)])
    assert data["referrers"]["items"] == []


def test_nothing_identifying_is_written():
    text = json.dumps(build([*MIXED, *[rec(client="fd00::abc", ref="https://news.example.net/secret-path")] * 5]))
    for leak in ("fd00", "Mozilla", "Safari", "Googlebot", "secret-path", "https://"):
        assert leak not in text


def test_index_names_every_other_file():
    data = build(MIXED)
    assert data["index"] == {
        "version": 1, "engine": "athena", "source": "archive", "site": "example.com",
        "generated_at": "2026-12-18T00:00:00Z", "first_day": "2026-12-01", "last_day": "2026-12-01",
        "files": ["monthly.json", "pages.json", "referrers.json"],
    }
    assert set(data) == {"index", "monthly", "pages", "referrers"}


def test_an_empty_archive_makes_no_files():
    assert build([]) == {}


def test_days_out_of_order_are_refused():
    rows = [(rec(day="2026-12-02"), 1), (rec(day="2026-12-01"), 1)]
    with pytest.raises(trends.TrendsError, match="day order"):
        trends.build(rows, "example.com", [], "now")


# ── Athena, faked at the CLI ───────────────────────────────────────────────


class FakeAthena:
    def __init__(self, states=("QUEUED", "RUNNING", "SUCCEEDED"), rows=(), location=None, error=None, columns=None,
                 archive=()):
        self.states, self.rows, self.calls = list(states), rows, []
        self.location = location or f"s3://{BUCKET}/athena-results/{QUERY_ID}.csv"
        self.archive = archive  # (day, size)
        self.error, self.columns = error, columns or [*trends.COLUMNS, "requests"]

    def __call__(self, args):
        self.calls.append(args)
        if args[:2] == ["s3api", "list-objects-v2"]:
            return Result(0, "".join(f"{key_for(d)}\t{size}\n" for d, size in self.archive) or "None\n", "")
        if args[:2] == ["athena", "start-query-execution"]:
            return Result(0, json.dumps({"QueryExecutionId": QUERY_ID}), "")
        if args[:2] == ["athena", "get-query-execution"]:
            state = self.states.pop(0) if len(self.states) > 1 else self.states[0]
            status = {"State": state, **(self.error or {})}
            return Result(0, json.dumps({"QueryExecution": {"Status": status, "ResultConfiguration": {"OutputLocation": self.location}}}), "")
        if args[:2] == ["athena", "stop-query-execution"]:
            return Result(0, "", "")
        if args[:2] == ["s3", "cp"]:
            with open(args[3], "w", encoding="utf-8", newline="") as fh:
                writer = csv.writer(fh, quoting=csv.QUOTE_ALL)
                writer.writerow(self.columns)
                writer.writerows([*r.values(), n] for r, n in self.rows)
            return Result(0, "", "")
        raise AssertionError(args)

    def named(self, name):
        return [c for c in self.calls if c[1] == name]


@pytest.fixture(autouse=True)
def no_waiting(monkeypatch):
    """The module's clock moves only when it sleeps, and it never really sleeps."""
    now = [0.0]
    monkeypatch.setattr(trends, "time", SimpleNamespace(monotonic=lambda: now[0], sleep=lambda s: now.__setitem__(0, now[0] + s)))


def query(fake):
    return trends.run_query(Aws(fake), "example-com-analytics", "example_com_analytics", BUCKET)


def command(tmp_path, *extra):
    return ["build", "--bucket", BUCKET, "--site-host", "example.com", "--self-domain", "admin.example.com",
            "--work", str(tmp_path / "work"), "--out", str(tmp_path / "out"), *extra]


def test_build_command_end_to_end(tmp_path, capsys):
    fake = FakeAthena(rows=group(MIXED), archive=[("2026-12-01", 900)])
    assert trends.main(command(tmp_path), Aws(fake)) == 0
    [start] = fake.named("start-query-execution")
    assert start[start.index("--work-group") + 1] == "example-com-analytics"
    assert start[start.index("--query-execution-context") + 1] == "Database=example_com_analytics"
    assert "--result-configuration" not in start  # the workgroup decides where results go
    written = {p.name: json.loads(p.read_text(encoding="utf-8")) for p in (tmp_path / "out").iterdir()}
    assert set(written) == {"index.json", "monthly.json", "pages.json", "referrers.json"}
    assert written["monthly.json"] == build(MIXED)["monthly"]
    dt.datetime.fromisoformat(written["index.json"]["generated_at"])
    assert capsys.readouterr().out == "trends: 1 days in 1 months, 4 files\n"


EMPTY_DAY = len(build_day([], "2026-12-02", b"x" * 32)[0])


@pytest.mark.parametrize("archive", [[], [("2026-12-02", EMPTY_DAY)]])
def test_an_archive_with_no_requests_writes_nothing(tmp_path, capsys, archive):
    assert trends.main(command(tmp_path), Aws(FakeAthena(rows=[], archive=archive))) == 0
    assert list((tmp_path / "out").iterdir()) == []
    assert "no requests yet" in capsys.readouterr().out


@pytest.mark.parametrize("rows, missing", [([], "2 of 2"), (group(MIXED), "1 of 2")])
def test_an_archived_day_missing_from_the_result_fails(tmp_path, capsys, rows, missing):
    """A table that no longer matches the archive answers with nothing, not with an error."""
    archive = [("2026-12-01", 900), ("2026-12-02", 900), ("2026-12-03", EMPTY_DAY)]
    assert trends.main(command(tmp_path), Aws(FakeAthena(rows=rows, archive=archive))) == 1
    assert f"{missing} archived days are missing" in capsys.readouterr().out
    assert not (tmp_path / "out").exists()


def test_requests_with_no_day_fail(tmp_path, capsys):
    """What a lost `mapping.day` gives: every row, with a null day."""
    assert "WHERE" not in trends.QUERY  # nothing filters such rows out unseen
    assert trends.main(command(tmp_path), Aws(FakeAthena(rows=[(rec(day=""), 5)]))) == 1
    assert "no day" in capsys.readouterr().out


@pytest.mark.parametrize("column", [c for c in trends.COLUMNS if c != "day"])
def test_a_column_the_table_failed_to_map_fails(tmp_path, capsys, column):
    """Its nulls would otherwise read as ordinary missing values and skew every count."""
    records = [{**r, trends.COLUMNS[column]: ""} for r in MIXED]
    assert trends.main(command(tmp_path), Aws(FakeAthena(rows=group(records)))) == 1
    assert f"no request has a value for {column};" in capsys.readouterr().out


def test_only_a_day_archived_with_no_requests_is_excused():
    fake = FakeAthena(archive=[("2026-12-01", EMPTY_DAY + 1), ("2026-12-02", EMPTY_DAY)])
    assert trends.days_with_requests(Aws(fake), BUCKET) == {"2026-12-01"}


def test_a_failed_query_prints_no_reason(tmp_path, capsys):
    error = {"StateChangeReason": f"HIVE_BAD_DATA s3://{BUCKET}/archive/x", "AthenaError": {"ErrorType": 1306}}
    assert trends.main(command(tmp_path), Aws(FakeAthena(states=["FAILED"], error=error))) == 1
    captured = capsys.readouterr()
    assert captured.out == "::error::trends: the query ended FAILED, Athena error type 1306\n"
    assert BUCKET not in captured.out + captured.err


def test_a_refused_call_prints_the_code_only(tmp_path, capsys):
    def refused(args):
        return Result(254, "", "An error occurred (AccessDeniedException) when calling X: arn:aws:athena:us-east-1:111122223333:workgroup/x")

    assert trends.main(command(tmp_path), Aws(refused)) == 1
    assert capsys.readouterr().out == "::error::trends: s3api list-objects-v2 failed (AccessDeniedException)\n"


def test_an_overdue_query_is_stopped():
    fake = FakeAthena(states=["RUNNING"])
    with pytest.raises(trends.TrendsError, match="took longer"):
        query(fake)
    assert fake.named("stop-query-execution") == [
        ["athena", "stop-query-execution", "--query-execution-id", QUERY_ID, "--output", "json"],
    ]


def test_a_result_outside_the_bucket_is_refused():
    with pytest.raises(trends.TrendsError, match="not where"):
        query(FakeAthena(location=f"s3://elsewhere/{QUERY_ID}.csv"))


def test_unexpected_columns_are_refused(tmp_path, capsys):
    fake = FakeAthena(rows=group(MIXED), columns=["x"] * (len(trends.COLUMNS) + 1))
    assert trends.main(command(tmp_path), Aws(fake)) == 1
    assert "expected columns" in capsys.readouterr().out


def test_a_site_host_that_is_not_a_name_is_refused(tmp_path):
    args = command(tmp_path)
    args[args.index("example.com")] = "example.com; DROP"
    fake = FakeAthena()
    assert trends.main(args, Aws(fake)) == 1
    assert fake.calls == []


# ── In step with the stack and the API ─────────────────────────────────────


class CfnLoader(yaml.SafeLoader):
    pass


CfnLoader.add_multi_constructor(
    "!", lambda loader, suffix, node: {suffix: getattr(loader, f"construct_{node.id}")(node)},
)


def test_the_table_maps_every_archived_field():
    template = yaml.load((ROOT / "infrastructure/analytics/template.yaml").read_text(encoding="utf-8"), Loader=CfnLoader)  # nosec B506
    table = template["Resources"]["AnalyticsRequestsTable"]["Properties"]["TableInput"]
    storage = table["StorageDescriptor"]
    serde = storage["SerdeInfo"]["Parameters"]
    columns = [c["Name"] for c in storage["Columns"]]
    read = {c: serde.get(f"mapping.{c}", c) for c in columns}
    assert tuple(read.values()) == FIELDS
    assert {c: read[c] for c in trends.COLUMNS} == trends.COLUMNS
    assert serde["case.insensitive"] == "false"
    assert "ignore.malformed.json" not in serde  # a bad line fails the query; it is not counted as nulls
    assert table["Name"] == trends.TABLE


def test_the_api_serves_exactly_these_files():
    source = (ROOT / "analytics-api/lambda.py").read_text(encoding="utf-8")
    served = re.search(r'^TREND_NAMES = \((.*)\)$', source, re.MULTILINE).group(1)
    assert {n.strip().strip('"') for n in served.split(",")} == set(build(MIXED))

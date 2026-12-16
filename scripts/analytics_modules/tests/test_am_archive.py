import datetime as dt
import gzip
import json
import shutil
from pathlib import Path

from analytics_modules import log_archive_scrambled_ips as archive
from analytics_modules.scramble import pseudonym

ROLLUP_FIXTURE = Path(__file__).resolve().parents[2] / "analytics_rollup" / "tests" / "fixtures" / "logs" / "2026" / "12" / "13"
DAY = "2026-12-13"
SALT = bytes(range(32))
FIXTURE_IPS = ("192.0.2.10", "198.51.100.7", "203.0.113.5", "192.0.2.200")


def test_plan_takes_complete_unarchived_days_oldest_first():
    today = dt.date(2026, 12, 16)
    days, months, new_months = archive.plan(today, {"2026-12-13"}, first_log_day=dt.date(2026, 12, 12))
    assert days == ["2026-12-12", "2026-12-14"]  # 13 is done; 15 and 16 are not complete yet
    assert months == ["2026-12"] and new_months == []


def test_plan_stays_inside_the_raw_logs_and_caps_a_run():
    today = dt.date(2026, 12, 16)
    days, months, new_months = archive.plan(today, set())
    assert days[0] == (today - dt.timedelta(days=archive.OLDEST_DAYS_AGO)).isoformat()
    assert days[-1] == (today - dt.timedelta(days=archive.NEWEST_DAYS_AGO)).isoformat()
    assert len(days) == archive.MAX_DAYS_PER_RUN == 87  # every day the raw logs hold, in one run
    assert months == new_months == ["2026-09", "2026-10", "2026-11", "2026-12"]


def test_plan_caps_a_run(monkeypatch):
    monkeypatch.setattr(archive, "MAX_DAYS_PER_RUN", 5)
    days, _, _ = archive.plan(dt.date(2026, 12, 16), set())
    assert len(days) == 5 and days[0] == "2026-09-19"


def test_archived_days_reads_keys():
    keys = f"{archive.key_for('2026-12-13')}\t{archive.key_for('2026-12-01')}\narchive/scrambled-ips/v1/notes.txt"
    assert archive.archived_days(keys) == {"2026-12-13", "2026-12-01"}
    assert archive.key_for(DAY) == "archive/scrambled-ips/v1/2026/12/2026-12-13.jsonl.gz"


def _logs(tmp_path):
    logs = tmp_path / "logs" / DAY
    logs.mkdir(parents=True)
    for f in ROLLUP_FIXTURE.iterdir():
        shutil.copy(f, logs / f.name)
    return tmp_path / "logs"


def test_write_scrambles_every_address_and_is_repeatable(tmp_path, capsys):
    logs = _logs(tmp_path)
    salts = tmp_path / "salts"
    salts.mkdir()
    (salts / "2026-12").write_bytes(SALT)
    out1, out2 = tmp_path / "a", tmp_path / "b"
    for out in (out1, out2):
        assert archive.main(["write", "--logs-dir", str(logs), "--salts-dir", str(salts), "--out-dir", str(out), "--date", DAY]) == 0
    path = out1 / "2026" / "12" / f"{DAY}.jsonl.gz"
    assert path.read_bytes() == (out2 / "2026" / "12" / f"{DAY}.jsonl.gz").read_bytes()
    text = gzip.decompress(path.read_bytes()).decode()
    rows = [json.loads(line) for line in text.splitlines()]
    assert rows and all(r["date"] == DAY for r in rows)
    assert [r["time"] for r in rows] == sorted(r["time"] for r in rows)
    for ip in FIXTURE_IPS:
        assert ip not in text
    assert pseudonym(SALT, "192.0.2.10") in text
    log = capsys.readouterr().out
    assert f"archive: {DAY}: {len(rows)} records" in log
    for ip in FIXTURE_IPS:
        assert ip not in log


def test_write_skips_a_day_without_a_salt_or_logs(tmp_path, capsys):
    logs = _logs(tmp_path)
    salts = tmp_path / "salts"
    salts.mkdir()
    (salts / "2026-11").write_bytes(b"short")  # wrong length: not a salt
    out = tmp_path / "out"
    archive.main(["write", "--logs-dir", str(logs), "--salts-dir", str(salts), "--out-dir", str(out),
                  "--date", DAY, "--date", "2026-11-02"])
    assert not out.exists()
    log = capsys.readouterr().out
    assert "::warning::archive: 2026-11-02 skipped, its month has no salt" in log
    assert f"::warning::archive: {DAY} skipped" in log
    (salts / "2026-12").write_bytes(SALT)
    archive.main(["write", "--logs-dir", str(logs), "--salts-dir", str(salts), "--out-dir", str(out), "--date", "2026-12-20"])
    assert "2026-12-20 skipped, no log files for it" in capsys.readouterr().out


def test_plan_cli(tmp_path, capsys):
    keys = tmp_path / "keys.txt"
    keys.write_text(archive.key_for("2026-12-13") + "\n", encoding="utf-8")
    archive.main(["plan", "--today", "2026-12-16", "--existing", str(keys), "--first-log-day", "2026-12-13"])
    assert capsys.readouterr().out.splitlines() == ["days=2026-12-14", "months=2026-12", "new_months="]

"""
Unit tests for the site analytics API (analytics-api/lambda.py).

Run:  python3 -m pytest analytics-api -q
GitHub and S3 are mocked; no network, no AWS credentials, no clock.
"""

import hashlib
import importlib
import io
import json
import logging
import os
import sys
import urllib.error
from unittest.mock import patch

import pytest

os.environ["BUCKET_NAME"] = "example-com-analytics-logs"
os.environ["GITHUB_REPOSITORY"] = "example-owner/example.com"
os.environ["ALLOWED_ORIGINS"] = "https://admin.example.com"

sys.path.insert(0, os.path.dirname(__file__))
api = importlib.import_module("lambda")

TOKEN = "gho_" + "A" * 36  # nosec B105  # fixture value, not a secret
OTHER_TOKEN = "gho_" + "B" * 36  # nosec B105
ORIGIN = "https://admin.example.com"
INDEX_BODY = json.dumps({"version": 1, "days": []})


class FakeGitHub:
    """Answers GET /user and GET /repos/<repo> by token, counting calls."""

    def __init__(self, user_status=200, repo_status=200, push=True, error=None):
        self.user_status = user_status
        self.repo_status = repo_status
        self.push = push
        self.error = error
        self.calls = []

    def __call__(self, path, token):
        self.calls.append(path)
        if self.error:
            raise api.GitHubUnavailable(self.error)
        if path == "/user":
            return self.user_status, ({"login": "editor"} if self.user_status == 200 else {})
        if path == "/repos/example-owner/example.com":
            body = {"permissions": {"push": self.push, "pull": True}} if self.repo_status == 200 else {}
            return self.repo_status, body
        raise AssertionError(f"unexpected GitHub path {path}")


class FakeS3:
    def __init__(self, objects=None):
        self.objects = objects if objects is not None else {"rollups/index.json": INDEX_BODY}
        self.keys = []

    def get_object(self, Bucket, Key):  # boto3's names
        assert Bucket == "example-com-analytics-logs"
        self.keys.append(Key)
        if Key not in self.objects:
            err = Exception("missing")
            err.response = {"Error": {"Code": "NoSuchKey"}}
            raise err
        return {"Body": io.BytesIO(self.objects[Key].encode("utf-8"))}

    def head_object(self, Bucket, Key):
        assert Bucket == "example-com-analytics-logs"
        self.keys.append(Key)
        if Key not in self.objects:
            err = Exception("missing")
            err.response = {"Error": {"Code": "403"}}
            raise err
        return {}

    def generate_presigned_url(self, ClientMethod, Params, ExpiresIn):
        self.presigned = (ClientMethod, Params, ExpiresIn)
        return f"https://{Params['Bucket']}.s3.amazonaws.com/{Params['Key']}?X-Amz-Signature=example"


def event(path="/rollups/index.json", method="GET", token=TOKEN, origin=ORIGIN, auth=None):
    headers = {}
    if origin is not None:
        headers["origin"] = origin
    if auth is not None:
        headers["authorization"] = auth
    elif token is not None:
        headers["authorization"] = f"Bearer {token}"
    return {"version": "2.0", "rawPath": path, "headers": headers, "requestContext": {"http": {"method": method}}}


@pytest.fixture(autouse=True)
def clean_state(monkeypatch):
    api._auth_cache.clear()
    monkeypatch.setattr(api, "ALLOWED_ORIGINS_RAW", ORIGIN)
    monkeypatch.setattr(api, "BUCKET_NAME", "example-com-analytics-logs")
    monkeypatch.setattr(api, "GITHUB_REPOSITORY", "example-owner/example.com")
    clock = {"now": 1000.0}
    monkeypatch.setattr(api.time, "monotonic", lambda: clock["now"])
    yield clock
    api._auth_cache.clear()


def run(ev, github=None, s3=None):
    github = github or FakeGitHub()
    s3 = s3 or FakeS3()
    with patch.object(api, "_github_get", github), patch.object(api, "_s3", lambda: s3):
        return api.handler(ev, None), github, s3


# ── Paths ──────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("path", ["/rollups/index.json", "/rollups/2026-12-13.json"])
def test_valid_paths_are_served(path):
    s3 = FakeS3({"rollups/index.json": INDEX_BODY, "rollups/2026-12-13.json": '{"date":"2026-12-13"}'})
    resp, _, s3 = run(event(path), s3=s3)
    assert resp["statusCode"] == 200
    assert s3.keys == [path.lstrip("/")]


@pytest.mark.parametrize(
    "path",
    [
        "/rollups/../logs/2026/12/13/x.json",
        "/rollups/..%2flogs.json",
        "/rollups/%2e%2e.json",
        "/rollups/2026-02-30.json",
        "/rollups/2026-1-1.json",
        "/rollups/2026-12-13.json/",
        "/rollups/2026-12-13.JSON",
        "/rollups/index.json.bak",
        "/rollups/",
        "/logs/2026-12-13.json",
        "/rollups/2026-12-13.json?x=1",
        "/reports/",
        "/reports/index.html",
        "/reports/0d-people.json",
        "/reports/1000d-people.json",
        "/reports/30d-People.json",
        "/reports/30d-people.htm",
        "/reports/index.link",
        "/reports/30d-people.json.link",
        "/reports/30d-../x.json",
        "/reports/30d-people.json/",
        "/reports/30d-people.goaccess.json",
        "/trends/",
        "/trends/index.html",
        "/trends/other.json",
        "/trends/Index.json",
        "/trends/index.json/",
        "/trends/../logs/index.json",
        "/trends/..%2findex.json",
        "/athena-results/index.json",
        "/archive/scrambled-ips/v1/2026/12/2026-12-13.jsonl.gz",
        "/archive-salts/scrambled-ips/2026-12",
        "",
    ],
)
def test_other_paths_are_404_before_github_or_s3(path):
    resp, github, s3 = run(event(path))
    assert resp["statusCode"] == 404
    assert github.calls == []
    assert s3.keys == []


@pytest.mark.parametrize("path", ["/reports/index.json", "/reports/30d-people.json", "/reports/365d-all.json"])
def test_report_json_is_served(path):
    s3 = FakeS3({path.lstrip("/"): '{"version":1}'})
    resp, _, s3 = run(event(path), s3=s3)
    assert resp["statusCode"] == 200
    assert resp["headers"]["Content-Type"] == "application/json"
    assert s3.keys == [path.lstrip("/")]


def test_report_html_is_an_attachment_that_cannot_run_scripts():
    s3 = FakeS3({"reports/30d-people.html": "<!DOCTYPE html><title>x</title>"})
    resp, _, _ = run(event("/reports/30d-people.html"), s3=s3)
    assert resp["statusCode"] == 200
    assert resp["body"] == "<!DOCTYPE html><title>x</title>"
    headers = resp["headers"]
    assert headers["Content-Type"] == "text/html; charset=utf-8"
    assert headers["Content-Disposition"] == 'attachment; filename="analytics-report-30d-people.html"'
    assert headers["Content-Security-Policy"] == "sandbox"
    assert headers["X-Content-Type-Options"] == "nosniff"
    assert headers["Access-Control-Allow-Origin"] == ORIGIN


def test_report_link_opens_the_page_on_the_bucket_host():
    s3 = FakeS3({"reports/30d-people.html": "<!DOCTYPE html><title>x</title>"})
    resp, _, s3 = run(event("/reports/30d-people.link"), s3=s3)
    assert resp["statusCode"] == 200
    body = json.loads(resp["body"])
    assert body == {
        "url": "https://example-com-analytics-logs.s3.amazonaws.com/reports/30d-people.html?X-Amz-Signature=example",
        "expires_in": api.VIEW_LINK_SECONDS,
    }
    method, params, expires = s3.presigned
    assert method == "get_object"
    assert params["Key"] == "reports/30d-people.html"
    assert params["ResponseContentType"] == "text/html; charset=utf-8"
    assert params["ResponseContentDisposition"] == "inline"
    assert 0 < expires <= 900
    assert resp["headers"]["Cache-Control"] == "private, no-store"


def test_report_link_for_a_missing_report_is_404():
    resp, _, s3 = run(event("/reports/30d-people.link"), s3=FakeS3({}))
    assert resp["statusCode"] == 404
    assert not hasattr(s3, "presigned")


def test_report_link_needs_the_same_sign_in():
    s3 = FakeS3({"reports/30d-people.html": "x"})
    resp, github, s3 = run(event("/reports/30d-people.link", token=None), s3=s3)
    assert resp["statusCode"] == 401 and github.calls == [] and s3.keys == []
    resp, _, s3 = run(event("/reports/30d-people.link"), github=FakeGitHub(push=False), s3=s3)
    assert resp["statusCode"] == 403 and s3.keys == []


def test_reports_need_the_same_sign_in():
    resp, github, s3 = run(event("/reports/index.json", token=None))
    assert resp["statusCode"] == 401 and github.calls == [] and s3.keys == []
    resp, _, s3 = run(event("/reports/index.json"), github=FakeGitHub(push=False))
    assert resp["statusCode"] == 403 and s3.keys == []


@pytest.mark.parametrize("name", ["index", "monthly", "pages", "referrers"])
def test_trends_are_served(name):
    s3 = FakeS3({f"trends/{name}.json": '{"version":1}'})
    resp, _, s3 = run(event(f"/trends/{name}.json"), s3=s3)
    assert resp["statusCode"] == 200 and resp["body"] == '{"version":1}'
    assert resp["headers"]["Cache-Control"] == "private, no-store"
    assert s3.keys == [f"trends/{name}.json"]


def test_trends_need_the_same_sign_in():
    resp, github, s3 = run(event("/trends/index.json", token=None))
    assert resp["statusCode"] == 401 and github.calls == [] and s3.keys == []
    resp, _, s3 = run(event("/trends/index.json"), github=FakeGitHub(push=False))
    assert resp["statusCode"] == 403 and s3.keys == []


def test_missing_or_oversized_trends(monkeypatch):
    resp, _, _ = run(event("/trends/index.json"))
    assert resp["statusCode"] == 404
    monkeypatch.setattr(api, "MAX_BODY_BYTES", 10)
    resp, _, _ = run(event("/trends/pages.json"), s3=FakeS3({"trends/pages.json": "x" * 11}))
    assert resp["statusCode"] == 413


def test_missing_report_is_404():
    resp, _, _ = run(event("/reports/7d-people.json"))
    assert resp["statusCode"] == 404


def test_oversized_report_is_413(monkeypatch):
    monkeypatch.setattr(api, "MAX_BODY_BYTES", 10)
    resp, _, _ = run(event("/reports/7d-all.html"), s3=FakeS3({"reports/7d-all.html": "x" * 11}))
    assert resp["statusCode"] == 413


def test_missing_rollup_is_404():
    resp, _, _ = run(event("/rollups/2026-12-01.json"))
    assert resp["statusCode"] == 404


def test_non_get_is_405():
    resp, github, _ = run(event(method="POST"))
    assert resp["statusCode"] == 405
    assert github.calls == []


# ── Authorization ──────────────────────────────────────────────────────────


def test_no_token_is_401_without_calling_github():
    resp, github, s3 = run(event(token=None))
    assert resp["statusCode"] == 401
    assert github.calls == [] and s3.keys == []


@pytest.mark.parametrize("auth", ["token " + TOKEN, "Bearer", "Bearer short", "Bearer " + TOKEN + "!", "Basic abc"])
def test_malformed_authorization_is_401(auth):
    resp, github, _ = run(event(auth=auth))
    assert resp["statusCode"] == 401
    assert github.calls == []


def test_rejected_token_is_401():
    resp, github, s3 = run(event(), github=FakeGitHub(user_status=401))
    assert resp["statusCode"] == 401
    assert github.calls == ["/user"]
    assert s3.keys == []


@pytest.mark.parametrize("repo_status", [403, 404])
def test_user_who_cannot_see_the_repo_is_403(repo_status):
    resp, _, s3 = run(event(), github=FakeGitHub(repo_status=repo_status))
    assert resp["statusCode"] == 403
    assert s3.keys == []


def test_user_without_push_is_403():
    resp, github, s3 = run(event(), github=FakeGitHub(push=False))
    assert resp["statusCode"] == 403
    assert github.calls == ["/user", "/repos/example-owner/example.com"]
    assert s3.keys == []


def test_user_with_push_is_served():
    resp, _, _ = run(event())
    assert resp["statusCode"] == 200
    assert json.loads(resp["body"]) == {"version": 1, "days": []}
    assert resp["headers"]["Cache-Control"] == "private, no-store"


def test_github_outage_is_502_and_not_cached():
    resp, _, _ = run(event(), github=FakeGitHub(error="URLError"))
    assert resp["statusCode"] == 502
    assert api._auth_cache == {}


def test_github_5xx_is_502():
    resp, _, _ = run(event(), github=FakeGitHub(repo_status=500))
    assert resp["statusCode"] == 502
    assert api._auth_cache == {}


def test_github_get_turns_network_errors_into_unavailable():
    with patch.object(api.urllib.request, "urlopen", side_effect=urllib.error.URLError("x")):
        with pytest.raises(api.GitHubUnavailable):
            api._github_get("/user", TOKEN)


def test_github_get_returns_http_error_status():
    err = urllib.error.HTTPError("https://api.github.com/user", 401, "no", {}, None)
    with patch.object(api.urllib.request, "urlopen", side_effect=err):
        assert api._github_get("/user", TOKEN) == (401, {})


# ── Cache ──────────────────────────────────────────────────────────────────


def test_verified_token_is_cached_by_digest_for_five_minutes(clean_state):
    github = FakeGitHub()
    s3 = FakeS3({"rollups/index.json": INDEX_BODY, "rollups/2026-12-13.json": "{}"})
    with patch.object(api, "_github_get", github), patch.object(api, "_s3", lambda: s3):
        assert api.handler(event(), None)["statusCode"] == 200
        assert api.handler(event("/rollups/2026-12-13.json"), None)["statusCode"] == 200
        assert len(github.calls) == 2  # one /user + one /repos, not four
        assert list(api._auth_cache) == [hashlib.sha256(TOKEN.encode()).hexdigest()]
        assert TOKEN not in repr(api._auth_cache)

        clean_state["now"] += 299
        api.handler(event(), None)
        assert len(github.calls) == 2
        clean_state["now"] += 2  # past 300 s
        api.handler(event(), None)
        assert len(github.calls) == 4


def test_refusals_are_not_cached():
    github = FakeGitHub(push=False)
    with patch.object(api, "_github_get", github), patch.object(api, "_s3", FakeS3):
        api.handler(event(), None)
        api.handler(event(), None)
    assert len(github.calls) == 4
    assert api._auth_cache == {}


def test_cache_is_bounded(monkeypatch):
    monkeypatch.setattr(api, "CACHE_MAX_ENTRIES", 2)
    with patch.object(api, "_github_get", FakeGitHub()):
        for i in range(5):
            api.authorize("gho_" + str(i) * 36)
    assert len(api._auth_cache) <= 2


def test_one_token_does_not_unlock_another():
    with patch.object(api, "_github_get", FakeGitHub()):
        api.authorize(TOKEN)
    resp, github, _ = run(event(token=OTHER_TOKEN), github=FakeGitHub(user_status=401))
    assert resp["statusCode"] == 401
    assert github.calls == ["/user"]


# ── CORS ───────────────────────────────────────────────────────────────────


def test_allowed_origin_is_echoed():
    resp, _, _ = run(event())
    assert resp["headers"]["Access-Control-Allow-Origin"] == ORIGIN
    assert resp["headers"]["Vary"] == "Origin"


@pytest.mark.parametrize("origin", ["https://example.com", "https://evil.example.net", "null", "http://admin.example.com"])
def test_other_origins_are_refused_without_cors_headers(origin):
    resp, github, _ = run(event(origin=origin))
    assert resp["statusCode"] == 403
    assert "Access-Control-Allow-Origin" not in resp["headers"]
    assert github.calls == []


def test_preflight_names_only_get_and_authorization():
    resp, github, _ = run(event(method="OPTIONS", token=None))
    assert resp["statusCode"] == 204
    assert resp["headers"]["Access-Control-Allow-Origin"] == ORIGIN
    assert resp["headers"]["Access-Control-Allow-Methods"] == "GET, OPTIONS"
    assert resp["headers"]["Access-Control-Allow-Headers"] == "Authorization"
    assert github.calls == []


def test_request_without_origin_gets_no_cors_headers():
    resp, _, _ = run(event(origin=None))
    assert resp["statusCode"] == 200
    assert "Access-Control-Allow-Origin" not in resp["headers"]


def test_allowed_origins_accepts_exact_https_origins_only():
    raw = "https://admin.example.com, https://*.example.com,http://example.com,https://example.com/admin,https://Example.com"
    assert api.allowed_origins(raw) == frozenset({"https://admin.example.com", "https://example.com"})


# ── Configuration and logging ──────────────────────────────────────────────


@pytest.mark.parametrize("var,value", [("BUCKET_NAME", ""), ("GITHUB_REPOSITORY", "not a repo"), ("ALLOWED_ORIGINS_RAW", "")])
def test_misconfiguration_is_500(monkeypatch, var, value):
    monkeypatch.setattr(api, var, value)
    resp, github, _ = run(event(origin=None))
    assert resp["statusCode"] == 500
    assert github.calls == []


def test_token_never_reaches_the_log(caplog):
    caplog.set_level(logging.DEBUG)
    for gh in (FakeGitHub(), FakeGitHub(user_status=401), FakeGitHub(push=False), FakeGitHub(error="URLError")):
        api._auth_cache.clear()
        run(event(), github=gh)
    run(event(auth="Bearer " + TOKEN + "!"))
    text = "\n".join(r.getMessage() for r in caplog.records)
    assert caplog.records, "the handler logs a status line per request"
    assert TOKEN not in text
    assert "Bearer" not in text

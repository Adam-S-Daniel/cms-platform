"""
Site analytics API: serves the daily rollups to signed-in editors only.

  GET /rollups/index.json          the list of days and their headline counts
  GET /rollups/<YYYY-MM-DD>.json   one day's aggregates
  GET /reports/index.json          the optional report module's list of reports
  GET /reports/<N>d-<segment>.json one report, engine-neutral
  GET /reports/<N>d-<segment>.html the report engine's own page, as an attachment
  GET /reports/<N>d-<segment>.link a short-lived address that opens that page
                                   in a browser tab, on the bucket's own host
  GET /trends/index.json           the optional trends module's list of files
  GET /trends/<name>.json          one of them (TREND_NAMES)

Who may read (docs/SITE-ANALYTICS.md): the same people who can publish the
site in /admin. The browser sends the editor's existing GitHub token as
`Authorization: Bearer <token>`; this function asks GitHub who it belongs to
(GET /user), then whether that user may push to the site repository
(GET /repos/<owner>/<repo>, `permissions.push`). Anything else is refused.

The token is never logged, stored or returned. A verified token is remembered
for CACHE_TTL_SECONDS in this container's memory under its SHA-256 digest, so
a dashboard load makes two GitHub calls, not two per file. Failures are never
cached.

The rollup files hold aggregate counts only (scripts/analytics_rollup/).
Reports (scripts/analytics_modules/) are built from records whose addresses
were scrambled first, and the address panel is left out. The raw logs under
logs/ and the archive are out of this function's reach (its role reads
rollups/*, reports/* and trends/* and nothing else).
"""

from __future__ import annotations

import datetime as _dt
import functools
import hashlib
import json
import logging
import os
import re
import time
import urllib.error
import urllib.request

logger = logging.getLogger()
logger.setLevel(logging.INFO)

BUCKET_NAME = os.environ.get("BUCKET_NAME", "")
GITHUB_REPOSITORY = os.environ.get("GITHUB_REPOSITORY", "")
ALLOWED_ORIGINS_RAW = os.environ.get("ALLOWED_ORIGINS", "")
CACHE_TTL_SECONDS = 300
CACHE_MAX_ENTRIES = 256
GITHUB_API = "https://api.github.com"
GITHUB_TIMEOUT_SECONDS = 5
PLATFORM_RELEASE = os.environ.get("PLATFORM_RELEASE", "unknown")

# The only shapes of path served. Anchored, no `..`, no `/` inside the
# name, no percent-encoding: anything else is a 404 before S3 is asked.
_PATH_RE = re.compile(r"^/rollups/(index|\d{4}-\d{2}-\d{2})\.json$")
_REPORT_RE = re.compile(r"^/reports/(index\.json|[1-9][0-9]{0,2}d-[a-z]{1,20}\.(?:json|html|link))$")
# The files scripts/analytics_modules/trends_athena.py writes, by name.
TREND_NAMES = ("index", "monthly", "pages", "referrers")
_TREND_RE = re.compile(rf"^/trends/({'|'.join(TREND_NAMES)})\.json$")
# How long a report's view address works. It only has to last until the new
# tab starts loading; a reload after that shows S3's "expired" error.
VIEW_LINK_SECONDS = 600
# Under Lambda's 6 MB response limit, with room for headers.
MAX_BODY_BYTES = 5_000_000
# GitHub token shapes (gho_, ghu_, ghp_, github_pat_, ghs_ and classic hex):
# letters, digits and underscores. Checked before any GitHub call.
_TOKEN_RE = re.compile(r"^[A-Za-z0-9_]{20,255}$")
_REPO_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
_ORIGIN_RE = re.compile(r"^https://[a-z0-9-]+(\.[a-z0-9-]+)+$")

# sha256(token) -> (expires_at monotonic seconds, login)
_auth_cache: dict[str, tuple[float, str]] = {}


def allowed_origins(raw: str | None = None) -> frozenset[str]:
    """Exact https origins only: no wildcard, path, port or trailing slash."""
    entries = (ALLOWED_ORIGINS_RAW if raw is None else raw).split(",")
    return frozenset(e.strip().lower() for e in entries if _ORIGIN_RE.match(e.strip().lower()))


def _header(event: dict, name: str) -> str:
    for key, value in (event.get("headers") or {}).items():
        if key.lower() == name:
            return value if isinstance(value, str) else ""
    return ""


def _cors_headers(origin: str) -> dict[str, str]:
    headers = {"Vary": "Origin"}
    if origin and origin in allowed_origins():
        headers.update(
            {
                "Access-Control-Allow-Origin": origin,
                "Access-Control-Allow-Methods": "GET, OPTIONS",
                "Access-Control-Allow-Headers": "Authorization",
                "Access-Control-Max-Age": "600",
            }
        )
    return headers


def _response(status: int, body: object, origin: str) -> dict:
    return {
        "statusCode": status,
        "headers": {
            "Content-Type": "application/json",
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
            **_cors_headers(origin),
        },
        "body": body if isinstance(body, str) else json.dumps(body),
    }


def _bearer_token(event: dict) -> str:
    value = _header(event, "authorization")
    scheme, _, token = value.partition(" ")
    if scheme.lower() != "bearer":
        return ""
    token = token.strip()
    return token if _TOKEN_RE.match(token) else ""


def _token_key(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


class GitHubUnavailable(Exception):
    """GitHub did not answer usefully; the caller gets 502, nothing is cached."""


def _github_get(path: str, token: str) -> tuple[int, dict]:
    req = urllib.request.Request(
        GITHUB_API + path,
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "cms-platform-analytics-api",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=GITHUB_TIMEOUT_SECONDS) as resp:  # nosec B310  # fixed https URL
            return resp.status, json.loads(resp.read().decode("utf-8") or "{}")
    except urllib.error.HTTPError as err:
        return err.code, {}
    except (urllib.error.URLError, TimeoutError, ValueError) as err:
        # The type only: a message could echo the request.
        raise GitHubUnavailable(type(err).__name__) from None


def _evict(now: float) -> None:
    for key in [k for k, (exp, _) in _auth_cache.items() if exp <= now]:
        del _auth_cache[key]
    while len(_auth_cache) >= CACHE_MAX_ENTRIES:
        del _auth_cache[min(_auth_cache, key=lambda k: _auth_cache[k][0])]


def authorize(token: str) -> tuple[int, str]:
    """(200, login) for a token whose user can push to the site repo, else
    (401 | 403, ""). Raises GitHubUnavailable when GitHub cannot say."""
    key = _token_key(token)
    now = time.monotonic()
    hit = _auth_cache.get(key)
    if hit and hit[0] > now:
        return 200, hit[1]

    status, user = _github_get("/user", token)
    if status in (401, 403):
        return 401, ""
    if status != 200 or not isinstance(user.get("login"), str):
        raise GitHubUnavailable(f"user {status}")

    status, repo = _github_get(f"/repos/{GITHUB_REPOSITORY}", token)
    # 404: GitHub hides a private repository from a token that cannot see it.
    if status in (401, 403, 404):
        return 403, ""
    if status != 200:
        raise GitHubUnavailable(f"repo {status}")
    permissions = repo.get("permissions") if isinstance(repo, dict) else None
    if not isinstance(permissions, dict) or permissions.get("push") is not True:
        return 403, ""

    _evict(now)
    _auth_cache[key] = (now + CACHE_TTL_SECONDS, user["login"])
    return 200, user["login"]


@functools.cache
def _s3():
    import boto3  # in the Lambda runtime; imported late so tests need none
    from botocore.config import Config

    # SigV4 and the bucket's own host name (<bucket>.s3.amazonaws.com), so a
    # report opened from a view address runs on an origin of its own.
    return boto3.client(
        "s3",
        region_name=os.environ.get("AWS_REGION"),
        config=Config(signature_version="s3v4", s3={"addressing_style": "virtual"}),
    )


def read_rollup(name: str) -> str | None:
    """The object rollups/<name>.json as text, or None when it does not exist."""
    return read_object(f"rollups/{name}.json")


def read_object(key: str) -> str | None:
    """The object at `key` as text, or None when it does not exist."""
    try:
        obj = _s3().get_object(Bucket=BUCKET_NAME, Key=key)
    except Exception as err:  # botocore's ClientError, without importing botocore
        code = getattr(err, "response", {}).get("Error", {}).get("Code", "")
        if code in ("NoSuchKey", "404", "AccessDenied"):
            # AccessDenied: S3 answers it for a missing key when the role
            # cannot list; either way there is nothing to serve.
            return None
        raise
    return obj["Body"].read().decode("utf-8")


def report_view_link(name: str) -> str | None:
    """A pre-signed address that shows reports/<name> as a web page, or None
    when the report does not exist.

    The page is GoAccess's own HTML, with inline scripts the admin's content
    security policy refuses, and it must never run on the admin origin, where
    the editor's GitHub token lives. On the bucket's host it runs in an origin
    that holds nothing but this one report.
    """
    key = f"reports/{name}"
    try:
        _s3().head_object(Bucket=BUCKET_NAME, Key=key)
    except Exception as err:  # botocore's ClientError, without importing botocore
        code = getattr(err, "response", {}).get("Error", {}).get("Code", "")
        if code in ("NoSuchKey", "NotFound", "404", "403", "AccessDenied"):
            return None
        raise
    return _s3().generate_presigned_url(
        "get_object",
        Params={
            "Bucket": BUCKET_NAME,
            "Key": key,
            "ResponseContentType": "text/html; charset=utf-8",
            "ResponseContentDisposition": "inline",
            "ResponseCacheControl": "no-store",
        },
        ExpiresIn=VIEW_LINK_SECONDS,
    )


def _valid_report(path: str) -> str | None:
    m = _REPORT_RE.match(path)
    return m.group(1) if m else None


def _valid_trend(path: str) -> str | None:
    m = _TREND_RE.match(path)
    return m.group(1) if m else None


def _report_response(name: str, body: str, origin: str) -> dict:
    if len(body.encode("utf-8")) > MAX_BODY_BYTES:
        return _response(413, {"error": "that report is too large to serve"}, origin)
    response = _response(200, body, origin)
    if name.endswith(".html"):
        # The admin page fetches this with its token and saves it as a file
        # itself (reports.js), so these headers matter only if the address is
        # opened directly: then it is an attachment, with no scripts allowed.
        response["headers"].update(
            {
                "Content-Type": "text/html; charset=utf-8",
                "Content-Disposition": f'attachment; filename="analytics-report-{name}"',
                "Content-Security-Policy": "sandbox",
            }
        )
    return response


def _valid_name(path: str) -> str | None:
    m = _PATH_RE.match(path)
    if not m:
        return None
    name = m.group(1)
    if name != "index":
        try:
            _dt.date.fromisoformat(name)
        except ValueError:
            return None
    return name


def handler(event: dict, context) -> dict:
    method = event.get("requestContext", {}).get("http", {}).get("method", "GET")
    path = event.get("rawPath") or ""
    origin = _header(event, "origin").strip().lower()

    if origin and origin not in allowed_origins():
        logger.info("refused: origin not allowed")
        return _response(403, {"error": "origin not allowed"}, "")

    if method == "OPTIONS":
        return {"statusCode": 204, "headers": _cors_headers(origin), "body": ""}
    if method != "GET":
        return _response(405, {"error": "method not allowed"}, origin)

    if not BUCKET_NAME or not _REPO_RE.match(GITHUB_REPOSITORY) or not allowed_origins():
        logger.error("misconfigured: BUCKET_NAME, GITHUB_REPOSITORY or ALLOWED_ORIGINS is missing")
        return _response(500, {"error": "not configured"}, origin)

    name = _valid_name(path)
    report = _valid_report(path) if name is None else None
    trend = _valid_trend(path) if name is None and report is None else None
    if name is None and report is None and trend is None:
        return _response(404, {"error": "not found"}, origin)

    token = _bearer_token(event)
    if not token:
        return _response(401, {"error": "sign in with GitHub"}, origin)
    try:
        status, _login = authorize(token)
    except GitHubUnavailable as err:
        logger.warning("GitHub check failed: %s", err)
        return _response(502, {"error": "GitHub could not confirm the sign-in"}, origin)
    if status != 200:
        logger.info("refused: %d", status)
        message = "sign in with GitHub" if status == 401 else "you need push access to this site"
        return _response(status, {"error": message}, origin)

    if report is not None and report.endswith(".link"):
        url = report_view_link(report[: -len(".link")] + ".html")
        if url is None:
            return _response(404, {"error": "no such report"}, origin)
        logger.info("served report link")
        return _response(200, {"url": url, "expires_in": VIEW_LINK_SECONDS}, origin)

    if report is not None:
        body = read_object(f"reports/{report}")
        if body is None:
            return _response(404, {"error": "no such report"}, origin)
        logger.info("served report %s", "index" if report == "index.json" else report.rsplit(".", 1)[1])
        return _report_response(report, body, origin)

    if trend is not None:
        body = read_object(f"trends/{trend}.json")
        if body is None:
            return _response(404, {"error": "no trends"}, origin)
        if len(body.encode("utf-8")) > MAX_BODY_BYTES:
            return _response(413, {"error": "that file is too large to serve"}, origin)
        logger.info("served trends %s", trend)
        return _response(200, body, origin)

    body = read_rollup(name)
    if body is None:
        return _response(404, {"error": "no rollup for that day"}, origin)
    logger.info("served %s", "index" if name == "index" else "day")
    return _response(200, body, origin)

"""Make one item's PDF: the linked PDF as it is, or the page printed by Chromium.

Every request goes through media_discovery's public-address check
(fetch._allowed): the plain download follows redirects by hand and checks each
hop, and the browser checks every request the page makes. A link to a PDF is
kept as it is. A web page is printed by headless Chromium (`page.pdf()`), which
handles pages built with JavaScript, with a provenance block on top built
through DOM `textContent` (data, never HTML). The browser adds no stealth or
bot-check workaround.

When the live page fails the checks, the newest existing Internet Archive
capture of the URL is tried the same way. This only reads the archive: it never
asks it to save a page.

Nothing here prints a URL, a title or page text, and nothing raises: a failure
is a fixed failure class.
"""

from __future__ import annotations

import json
import re
import urllib.error
import urllib.request
from dataclasses import dataclass
from urllib.parse import urlencode, urljoin, urlsplit

from media_discovery import fetch as md_fetch
from media_discovery.config import PersonConfig

from .checks import MIN_BODY_CHARS, squash, status_failure, text_failure

USER_AGENT = "cms-platform-media-archive/1"
TIMEOUT_SECONDS = 30
MAX_PDF_BYTES = 25 * 1024 * 1024
MAX_JSON_BYTES = 256 * 1024
MAX_REDIRECTS = 5
NAV_TIMEOUT_MS = 30_000
IDLE_TIMEOUT_MS = 5_000
SKIPPED_RESOURCES = frozenset({"media"})
PDF_TYPES = ("application/pdf", "application/x-pdf")
CDX = "https://web.archive.org/cdx/search/cdx"
WAYBACK = "https://web.archive.org/web/"
TIMESTAMP = re.compile(r"^\d{14}$")
_REDIRECT_CODES = (301, 302, 303, 307, 308)

# Builds the provenance block from a list of lines with textContent only, and
# marks it so print stylesheets that hide most of the page still show it.
PROVENANCE_JS = """(lines) => {
  const box = document.createElement('div');
  box.setAttribute('data-archive-provenance', '');
  const style = {
    display: 'block', visibility: 'visible', position: 'static', margin: '0 0 22px 0',
    padding: '0 0 10px 0', 'border-bottom': '2px solid #333', background: '#fff',
    color: '#333', font: '9pt/1.5 sans-serif', 'word-break': 'break-all',
  };
  for (const [k, v] of Object.entries(style)) box.style.setProperty(k, v, 'important');
  lines.forEach((line, i) => {
    const row = document.createElement('div');
    if (i === 0) row.style.setProperty('font-weight', 'bold', 'important');
    row.textContent = line;
    box.appendChild(row);
  });
  document.body.insertBefore(box, document.body.firstChild);
}"""


@dataclass(frozen=True)
class Raw:
    status: int
    content_type: str = ""
    body: bytes = b""


@dataclass(frozen=True)
class Capture:
    pdf: bytes | None
    failure: str | None
    from_archive: bool = False


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def fetch_raw(url: str, *, opener=None, resolver=None, max_bytes: int = MAX_PDF_BYTES) -> Raw:
    """GET `url`, every hop checked for a public address. Reads at most
    max_bytes + 1 bytes, so an oversized body is detectable. Never raises;
    status 0 means refused or a network failure."""
    opener = opener or urllib.request.build_opener(_NoRedirect)
    resolver = resolver or md_fetch._default_resolver
    current = url
    try:
        for _ in range(MAX_REDIRECTS + 1):
            if not md_fetch._allowed(current, resolver):
                return Raw(0)
            req = urllib.request.Request(current, headers={
                "User-Agent": USER_AGENT,
                "Accept": "application/pdf,text/html;q=0.9,*/*;q=0.5",
            })
            try:
                resp = opener.open(req, timeout=TIMEOUT_SECONDS)
            except urllib.error.HTTPError as err:
                location = err.headers.get("Location") if err.headers is not None else None
                err.close()
                if err.code in _REDIRECT_CODES and location:
                    current = urljoin(current, location)
                    continue
                return Raw(err.code)
            with resp:
                headers = resp.headers
                content_type = headers.get_content_type() if headers is not None else ""
                status = getattr(resp, "status", None) or resp.getcode()
                return Raw(status, content_type, resp.read(max_bytes + 1))
        return Raw(0)
    except Exception:  # noqa: BLE001 - a fetch failure is data, not a crash
        return Raw(0)


def is_pdf(raw: Raw) -> bool:
    return raw.content_type in PDF_TYPES or raw.body.startswith(b"%PDF-")


def pdf_text(data: bytes) -> str | None:
    return md_fetch.pdf_to_text(data)


def newest_capture(url: str, fetch=fetch_raw) -> str | None:
    """The 14-digit timestamp of the newest Internet Archive capture of `url`
    that answered 200, or None. Read only."""
    query = urlencode({"url": url, "output": "json", "fl": "timestamp,statuscode",
                       "filter": "statuscode:200", "limit": "-1"})
    raw = fetch(f"{CDX}?{query}", max_bytes=MAX_JSON_BYTES)
    if raw.status != 200 or len(raw.body) > MAX_JSON_BYTES:
        return None
    try:
        rows = json.loads(raw.body.decode("utf-8"))
        stamp = str(rows[-1][0]) if isinstance(rows, list) and len(rows) > 1 else ""
    except (ValueError, UnicodeDecodeError, IndexError, TypeError, KeyError):
        return None
    return stamp if TIMESTAMP.match(stamp) else None


def provenance(source: str, url: str, today: str, capture: str | None = None) -> list[str]:
    """The provenance block's lines (plain text; the browser sets them with
    textContent). `capture` is an Internet Archive timestamp."""
    host = urlsplit(url).hostname or ""
    lines = [
        "Archived copy for reference.",
        f"Source: {source or host}",
        f"Original URL: {url}",
        f"Retrieved: {today}",
    ]
    if capture:
        day = f"{capture[0:4]}-{capture[4:6]}-{capture[6:8]}"
        lines.append(f"Copied from the Internet Archive capture of {day}: {WAYBACK}{capture}/{url}")
    return lines


def _check_pdf(data: bytes, title: str, person: PersonConfig | None, header: str = "") -> str | None:
    """Why a finished PDF is not a real copy, or None. `header` is the
    provenance text, which does not count toward the body."""
    if not data.startswith(b"%PDF-"):
        return "error"
    if len(data) > MAX_PDF_BYTES:
        return "error"
    text = pdf_text(data)
    if text is None:
        return "too_short"
    body = squash(text)
    head = squash(header)
    if head and body.startswith(head):
        body = body[len(head):]
    elif head:
        body = body[:max(0, len(body) - len(head))]
    if len(body.strip()) < MIN_BODY_CHARS:
        return "too_short"
    return text_failure(body, title, person)


def _try(raw_url: str, page_url: str, lines: list[str], title: str,
         person: PersonConfig | None, fetch, printer) -> Capture:
    raw = fetch(raw_url)
    if raw.status and 200 <= raw.status < 300 and is_pdf(raw):
        failure = _check_pdf(raw.body, title, person)
        return Capture(None if failure else raw.body, failure)
    if raw.status in (404, 410):
        return Capture(None, "not_found")
    page = printer.open(page_url)
    if page is None:
        return Capture(None, (status_failure(raw.status) if raw.status else None) or "error")
    try:
        failure = status_failure(page.status) if page.status else "error"
        if failure is None:
            failure = text_failure(page.text, title, person)
        if failure:
            return Capture(None, failure)
        data = page.pdf(lines)
    finally:
        page.close()
    if data is None:
        return Capture(None, "error")
    failure = _check_pdf(data, title, person, " ".join(lines))
    return Capture(None if failure else data, failure)


def capture(url: str, title: str, source: str, today: str, person: PersonConfig | None,
            fetch, printer) -> Capture:
    """The item's copy, from the live page or else the newest archive capture.
    A failure reports the live page's failure class."""
    live = _try(url, url, provenance(source, url, today), title, person, fetch, printer)
    if live.pdf is not None:
        return live
    stamp = newest_capture(url, fetch)
    if stamp:
        archived = _try(f"{WAYBACK}{stamp}id_/{url}", f"{WAYBACK}{stamp}if_/{url}",
                        provenance(source, url, today, stamp), title, person, fetch, printer)
        if archived.pdf is not None:
            return Capture(archived.pdf, None, from_archive=True)
    return live


class OpenPage:
    """A rendered page: its status and text, and printing with provenance."""

    def __init__(self, context, page, status: int, text: str):
        self._context = context
        self._page = page
        self.status = status
        self.text = text

    def pdf(self, lines: list[str]) -> bytes | None:
        try:
            self._page.evaluate(PROVENANCE_JS, lines)
            return self._page.pdf(format="Letter", print_background=True,
                                  margin={"top": "0.5in", "bottom": "0.5in",
                                          "left": "0.5in", "right": "0.5in"})
        except Exception:  # noqa: BLE001 - a print failure is data, not a crash
            return None

    def close(self) -> None:
        try:
            if self._context is not None:
                self._context.close()
        except Exception:  # noqa: BLE001
            pass


class Printer:
    """Context manager owning one lazily launched headless Chromium."""

    def __init__(self, resolver=None):
        self._resolver = resolver or md_fetch._default_resolver
        self._playwright = None
        self._browser = None
        self._failed = False

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()
        return False

    def close(self) -> None:
        for closer in (getattr(self._browser, "close", None),
                       getattr(self._playwright, "stop", None)):
            try:
                if closer:
                    closer()
            except Exception:  # noqa: BLE001 - shutdown problems are not findings
                pass
        self._browser = self._playwright = None

    def _launch(self) -> bool:
        if self._browser is not None:
            return True
        if self._failed:
            return False
        try:
            from playwright.sync_api import sync_playwright
            self._playwright = sync_playwright().start()
            self._browser = self._playwright.chromium.launch(headless=True)
            return True
        except Exception:  # noqa: BLE001 - Playwright or Chromium missing
            self._failed = True
            self.close()
            return False

    def allowed(self, url: str, resource_type: str) -> bool:
        if resource_type in SKIPPED_RESOURCES:
            return False
        return md_fetch._allowed(url, self._resolver)

    def _route(self, route) -> None:
        try:
            request = route.request
            if self.allowed(request.url, request.resource_type):
                route.continue_()
            else:
                route.abort()
        except Exception:  # noqa: BLE001 - a route that cannot answer is dropped
            try:
                route.abort()
            except Exception:  # noqa: BLE001
                pass

    def open(self, url: str) -> OpenPage | None:
        """Render `url`. None when the browser is unavailable; a status-0 page
        with no text on any navigation failure. Never raises."""
        if not self._launch():
            return None
        context = None
        try:
            context = self._browser.new_context(service_workers="block", accept_downloads=False)
            context.route("**/*", self._route)
            page = context.new_page()
            response = page.goto(url, timeout=NAV_TIMEOUT_MS, wait_until="domcontentloaded")
            try:
                page.wait_for_load_state("networkidle", timeout=IDLE_TIMEOUT_MS)
            except Exception:  # noqa: BLE001 - a page that never idles is still read
                pass
            text = page.inner_text("body")[:md_fetch.MAX_BYTES]
            status = response.status if response is not None else 0
            return OpenPage(context, page, status, text)
        except Exception:  # noqa: BLE001 - a browser failure is data, not a crash
            if context is not None:
                try:
                    context.close()
                except Exception:  # noqa: BLE001
                    pass
            return OpenPage(None, None, 0, "")

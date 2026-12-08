"""Make one item's PDF: the linked PDF as it is, or the page printed by Chromium.

Every request goes through media_discovery's public-address check
(fetch._allowed). The plain download follows redirects by hand and checks each
hop. In the browser, every request is fetched one hop at a time
(`route.fetch(max_redirects=0)`), so a redirect's target is checked before
Chromium follows it, and WebSockets never connect. A link to a PDF is
kept as it is. A web page is printed by headless Chromium (`page.pdf()`), which
handles pages built with JavaScript, with a provenance block built through DOM
`textContent` (data, never HTML). The browser adds no stealth or bot-check
workaround, and it runs with an almost empty environment so the job's tokens
are not in its reach.

When the live page fails the checks, or passes them without naming the person
(a site that now credits only the firm), up to MAX_ARCHIVE_CAPTURES existing
Internet Archive captures of the URL are tried, newest first, and one that names
the person is preferred. This only reads the archive, never asks it to save a
page, and spaces its requests (ArchiveGate), because archive.org refuses bursts.

Lessons from archiving jodidaniel.com's items by hand (jodidaniel.com#686),
each checked here:

- an archive `id_` download can be cut off: a PDF needs a trailing `%%EOF` and
  at least one page, else the next capture is tried;
- print stylesheets can hide a block added at the top of `body`: the block goes
  inside `main` or `article` when the page has one, and the printed PDF must
  contain it, else the print is retried with the block at the top of `body`;
- the block's own text (its URL repeats the title's words) never counts toward
  the body or the title check.

Nothing here prints a URL, a title or page text, and nothing raises: a failure
is a fixed failure class.
"""

from __future__ import annotations

import io
import json
import os
import re
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from urllib.parse import urlencode, urljoin, urlsplit

from media_discovery import fetch as md_fetch
from media_discovery.config import PersonConfig

from .checks import MIN_BODY_CHARS, names_person, squash, status_failure, text_failure

USER_AGENT = "cms-platform-media-archive/1"
TIMEOUT_SECONDS = 30
FETCH_DEADLINE_SECONDS = 90
READ_CHUNK = 64 * 1024
MAX_PDF_BYTES = 25 * 1024 * 1024
MAX_JSON_BYTES = 256 * 1024
MAX_REDIRECTS = 5
NAV_TIMEOUT_MS = 30_000
IDLE_TIMEOUT_MS = 5_000
EOF_WINDOW = 2048
SKIPPED_RESOURCES = frozenset({"media"})
PDF_TYPES = ("application/pdf", "application/x-pdf")
CDX = "https://web.archive.org/cdx/search/cdx"
WAYBACK = "https://web.archive.org/web/"
TIMESTAMP = re.compile(r"^\d{14}$")
MAX_ARCHIVE_CAPTURES = 3
ARCHIVE_SPACING_SECONDS = 12
ARCHIVE_RETRY_WAITS = (60,)
ARCHIVE_REFUSALS_IN_A_ROW = 2
ARCHIVE_ITEM_SECONDS = 180
# Retried once: an explicit refusal, or no answer in time (status 0).
ARCHIVE_BUSY = frozenset({0, 429, 503})
# Counted toward stopping the archive for the run: explicit refusals only. A
# request with no answer in time is often the item's own (a huge PDF, a page
# that never loads) and would recur every run if it left the item uncharged.
ARCHIVE_REFUSED = frozenset({429, 503})
BROWSER_ENV_KEYS = ("PATH", "HOME", "LANG", "TZ")
_REDIRECT_CODES = (301, 302, 303, 307, 308)

# Builds the provenance block from a list of lines with textContent only, and
# puts it inside the page's main content when asked (`where` is "content") or
# at the top of body. Important styles keep print stylesheets from hiding it.
PROVENANCE_JS = """([lines, where]) => {
  for (const old of document.querySelectorAll('[data-archive-provenance]')) old.remove();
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
  const host = where === 'content'
    ? document.querySelector('main article, article, main, [role="main"]') || document.body
    : document.body;
  host.insertBefore(box, host.firstChild);
}"""
PLACEMENTS = ("content", "body")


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
    named: bool = False


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _read_capped(resp, max_bytes: int, clock, deadline: float) -> bytes | None:
    """At most max_bytes + 1 bytes, or None once the deadline passes. Reads
    with read1, which returns what has arrived instead of waiting for n bytes
    as read(n) on a buffered response does (a server trickling bytes held one
    such call far past the deadline). A chunked body's chunk header can still
    take several receives within one read1 call."""
    read = getattr(resp, "read1", None) or resp.read
    chunks, total = [], 0
    while total <= max_bytes:
        if clock() > deadline:
            return None
        chunk = read(min(READ_CHUNK, max_bytes + 1 - total))
        if not chunk:
            break
        chunks.append(chunk)
        total += len(chunk)
    return b"".join(chunks)


def fetch_raw(url: str, *, opener=None, resolver=None, max_bytes: int = MAX_PDF_BYTES,
              clock=time.monotonic, deadline_seconds: float = FETCH_DEADLINE_SECONDS) -> Raw:
    """GET `url`, every hop checked for a public address, within
    deadline_seconds in all. Reads at most max_bytes + 1 bytes, so an oversized
    body is detectable. Never raises; status 0 means refused, too slow or a
    network failure."""
    opener = opener or urllib.request.build_opener(_NoRedirect)
    resolver = resolver or md_fetch._default_resolver
    deadline = clock() + deadline_seconds
    current = url
    try:
        for _ in range(MAX_REDIRECTS + 1):
            if clock() > deadline or not md_fetch._allowed(current, resolver):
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
                body = _read_capped(resp, max_bytes, clock, deadline)
                return Raw(0) if body is None else Raw(status, content_type, body)
        return Raw(0)
    except Exception:  # noqa: BLE001 - a fetch failure is data, not a crash
        return Raw(0)


class ArchiveGate:
    """The job's own requests to web.archive.org (lookups, downloads, archived
    pages opened in the browser), spaced and bounded. The files an archived
    page loads while it renders, and redirect hops within one request, do not
    pass through it.

    - Requests are spaced at least ARCHIVE_SPACING_SECONDS apart.
    - A refused one (429 or 503) or one with no answer in time (status 0) is
      retried once after 60 s.
    - ARCHIVE_REFUSALS_IN_A_ROW refusals (429 or 503) in a row, across
      requests, mark the archive `down` for the rest of the run: nothing more
      is asked of it. No answer neither counts nor resets the count.
    - `stop_after(seconds, item_seconds)` sets two deadlines: the run's
      (`seconds` from now) and the item's (`item_seconds` from its first
      archive request, waits included). No request starts once either has
      passed, no wait begins that would end past one, and `ran_out` says one
      was refused (`out_of_run_time` when it was the run's). A request
      already under way runs to its own timeout.

    jodidaniel.com run 48046677513 spent 1,707 s of its 1,800 s budget on one
    item while the old gate allowed 60/120/240 s backoffs, so a run finished
    one or two items a day. The clock and the sleeper are injected: tests never sleep."""

    def __init__(self, clock=time.monotonic, sleep=time.sleep,
                 spacing: float = ARCHIVE_SPACING_SECONDS, waits=ARCHIVE_RETRY_WAITS,
                 refusals: int = ARCHIVE_REFUSALS_IN_A_ROW):
        self._clock = clock
        self._sleep = sleep
        self._spacing = spacing
        self._waits = tuple(waits)
        self._refusals_allowed = refusals
        self._refusals = 0
        self._last: float | None = None
        self._deadline: float | None = None
        self._item_seconds: float | None = None
        self._item_deadline: float | None = None
        self.down = False
        self.ran_out = False
        self.out_of_run_time = False

    def stop_after(self, seconds: float, item_seconds: float | None = None) -> None:
        """Start an item: the run may use the archive for `seconds` more, this
        item for `item_seconds` from its first request. Clears `ran_out`."""
        self._deadline = self._clock() + seconds
        self._item_seconds = item_seconds
        self._item_deadline = None
        self.ran_out = False
        self.out_of_run_time = False

    def _wait(self, seconds: float) -> bool:
        """Sleep `seconds` unless that would pass a deadline (then mark
        `ran_out` and return False)."""
        now = self._clock()
        if self._item_seconds is not None and self._item_deadline is None:
            self._item_deadline = now + self._item_seconds
        end = now + max(seconds, 0)
        if self._deadline is not None and end >= self._deadline:
            self.ran_out = self.out_of_run_time = True
            return False
        if self._item_deadline is not None and end >= self._item_deadline:
            self.ran_out = True
            return False
        if seconds > 0:
            self._sleep(seconds)
        return True

    def _space(self) -> bool:
        gap = 0.0 if self._last is None else self._spacing - (self._clock() - self._last)
        if not self._wait(gap):
            return False
        self._last = self._clock()
        return True

    def _attempts(self):
        yield 0
        yield from self._waits

    def _answered(self, status: int) -> None:
        """Count an explicit refusal; any other answer resets the count, and
        no answer (status 0) leaves it as it was."""
        if status in ARCHIVE_REFUSED:
            self._refusals += 1
            if self._refusals >= self._refusals_allowed:
                self.down = True
        elif status not in ARCHIVE_BUSY:
            self._refusals = 0

    def fetch(self, fetch, url: str, **kw) -> Raw:
        raw = Raw(0)
        for wait in self._attempts():
            if self.down or self.ran_out or not self._wait(wait) or not self._space():
                return Raw(0)
            raw = fetch(url, **kw)
            self._answered(raw.status)
            if raw.status not in ARCHIVE_BUSY:
                return raw
        return raw

    def open(self, printer, url: str):
        """printer.open(url), spaced and retried like fetch; None when the
        archive is down, refusing, or out of time. BrowserUnavailable passes
        through."""
        for wait in self._attempts():
            if self.down or self.ran_out or not self._wait(wait) or not self._space():
                return None
            page = printer.open(url)
            if page is None:
                return None
            self._answered(page.status)
            if page.status not in ARCHIVE_BUSY:
                return page
            page.close()
        return None


def is_pdf(raw: Raw) -> bool:
    return raw.content_type in PDF_TYPES or raw.body.startswith(b"%PDF-")


def pdf_text(data: bytes) -> str | None:
    return md_fetch.pdf_to_text(data)


def pdf_pages(data: bytes) -> int:
    """The PDF's page count, 0 when it cannot be read."""
    try:
        from pypdf import PdfReader
        return len(PdfReader(io.BytesIO(data)).pages)
    except Exception:  # noqa: BLE001 - an unreadable PDF has no pages
        return 0


def whole_pdf(data: bytes) -> bool:
    """Starts with %PDF-, ends with %%EOF (a cut-off download does not), and
    has at least one page."""
    return (data.startswith(b"%PDF-") and b"%%EOF" in data[-EOF_WINDOW:]
            and pdf_pages(data) > 0)


def archive_captures(url: str, gate: ArchiveGate, fetch=fetch_raw, until: str = "") -> list[str]:
    """Timestamps of up to MAX_ARCHIVE_CAPTURES distinct Internet Archive
    captures of `url` that answered 200, newest first; with `until`
    (YYYY-MM-DD), only captures taken on or before that day. Read only."""
    fields = {"url": url, "output": "json", "fl": "timestamp,statuscode",
              "filter": "statuscode:200", "collapse": "digest",
              "limit": f"-{MAX_ARCHIVE_CAPTURES}"}
    day = until.replace("-", "") or "99999999"
    if until:
        fields["to"] = day  # and checked below: the answer is not trusted
    query = urlencode(fields)
    raw = gate.fetch(fetch, f"{CDX}?{query}", max_bytes=MAX_JSON_BYTES)
    if raw.status != 200 or len(raw.body) > MAX_JSON_BYTES:
        return []
    try:
        rows = json.loads(raw.body.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        return []
    if not isinstance(rows, list):
        return []
    stamps = []
    for row in rows[1:]:
        stamp = str(row[0]) if isinstance(row, list) and row else ""
        if TIMESTAMP.match(stamp) and stamp not in stamps and stamp[:8] <= day:
            stamps.append(stamp)
    return sorted(stamps, reverse=True)[:MAX_ARCHIVE_CAPTURES]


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


def without_block(text: str, lines: list[str]) -> str | None:
    """`text` with each provenance line taken out once, matched ignoring
    whitespace (a printed URL wraps wherever the line ends), or None when a
    line is not in the text: the print lost the block."""
    for line in lines:
        needle = "".join(line.split())
        if not needle:
            continue
        positions = [i for i, ch in enumerate(text) if not ch.isspace()]
        hay = "".join(text[i] for i in positions)
        at = hay.find(needle)
        if at < 0:
            return None
        start, end = positions[at], positions[at + len(needle) - 1] + 1
        text = text[:start] + " " + text[end:]
    return text


def check_pdf(data: bytes, title: str, person: PersonConfig | None,
              lines: list[str] | None = None, title_ok: bool = True) -> str | None:
    """Why a finished PDF is not a real copy, or None. `lines` is the
    provenance block printed into it: it must be there, and it does not count
    toward the body or the title."""
    if len(data) > MAX_PDF_BYTES or not whole_pdf(data):
        return "error"
    text = pdf_text(data)
    if text is None:
        return "too_short"
    if lines:
        text = without_block(text, lines)
        if text is None:
            return "error"
    body = squash(text)
    if len(body) < MIN_BODY_CHARS:
        return "too_short"
    return text_failure(body, title, person, title_ok)


def _try(raw_url: str, page_url: str, lines: list[str], title: str,
         person: PersonConfig | None, fetch, printer, gate: ArchiveGate | None,
         title_ok: bool = True) -> Capture:
    raw = gate.fetch(fetch, raw_url) if gate else fetch(raw_url)
    if raw.status and 200 <= raw.status < 300 and is_pdf(raw):
        failure = check_pdf(raw.body, title, person, title_ok=title_ok)
        if failure:
            return Capture(None, failure)
        return Capture(raw.body, None, named=names_person(pdf_text(raw.body) or "", person))
    if raw.status in (404, 410):
        return Capture(None, "not_found")
    page = gate.open(printer, page_url) if gate else printer.open(page_url)
    if page is None:
        return Capture(None, (status_failure(raw.status) if raw.status else None) or "error")
    try:
        failure = status_failure(page.status) if page.status else "error"
        if failure is None:
            failure = text_failure(page.text, title, person, title_ok)
        if failure:
            return Capture(None, failure)
        named = names_person(page.text, person)
        failure = "error"
        for where in PLACEMENTS:
            data = page.pdf(lines, where)
            if data is None:
                return Capture(None, "error")
            failure = check_pdf(data, title, person, lines, title_ok)
            if failure is None:
                return Capture(data, None, named=named)
            if failure != "error" or not whole_pdf(data):
                return Capture(None, failure)
        return Capture(None, failure)
    finally:
        page.close()


def capture(url: str, title: str, source: str, today: str, person: PersonConfig | None,
            fetch, printer, gate: ArchiveGate, name_required: bool = False,
            item_date: str = "") -> Capture:
    """The item's copy: the live page, or an archive capture when the live page
    fails or does not name the person. A copy that names the person is
    preferred; a failure reports the live page's failure class.

    With `name_required` (an event page, which a host reuses for next year's
    event) title words alone identify only an archive capture taken on or
    before `item_date`, and only such captures are read; any other copy must
    name the person. Without an `item_date` (none, or none readable) captures
    of any date are read and every copy must name the person."""
    live = _try(url, url, provenance(source, url, today), title, person, fetch, printer, None,
                title_ok=not name_required)
    if live.pdf is not None and (live.named or person is None):
        return live
    best = live if live.pdf is not None else None
    until = item_date if name_required else ""
    archive_title_ok = not name_required or bool(item_date)
    for stamp in archive_captures(url, gate, fetch, until=until):
        if gate.down or gate.ran_out:
            break
        got = _try(f"{WAYBACK}{stamp}id_/{url}", f"{WAYBACK}{stamp}if_/{url}",
                   provenance(source, url, today, stamp), title, person, fetch, printer, gate,
                   title_ok=archive_title_ok)
        if got.pdf is None:
            continue
        got = Capture(got.pdf, None, from_archive=True, named=got.named)
        if got.named or person is None:
            return got
        best = best or got
    return best or live


class BrowserUnavailable(RuntimeError):
    """Chromium could not start: a setup problem (a Python playwright pin that
    does not match the installed browser, a missing install), never a fact
    about any item, so the run stops trying instead of counting it against one."""


class OpenPage:
    """A rendered page: its status and text, and printing with provenance."""

    def __init__(self, context, page, status: int, text: str):
        self._context = context
        self._page = page
        self.status = status
        self.text = text

    def pdf(self, lines: list[str], where: str = "content") -> bytes | None:
        try:
            self._page.evaluate(PROVENANCE_JS, [lines, where])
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


def browser_env(environ=None) -> dict[str, str]:
    """The browser's whole environment: no token, no AWS credentials."""
    environ = os.environ if environ is None else environ
    return {k: environ[k] for k in BROWSER_ENV_KEYS if k in environ}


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
            self._browser = self._playwright.chromium.launch(headless=True, env=browser_env())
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
        """Fetch one hop for Chromium. A redirect comes back to Chromium as a
        redirect, so its target is a new request that passes through here
        again; one aimed at a private address is refused before it is made."""
        try:
            request = route.request
            if not self.allowed(request.url, request.resource_type):
                route.abort()
                return
            response = route.fetch(max_redirects=0, timeout=NAV_TIMEOUT_MS)
            if response.status in _REDIRECT_CODES:
                location = response.headers.get("location", "")
                if not location or not self.allowed(urljoin(request.url, location),
                                                    request.resource_type):
                    route.abort()
                    return
            route.fulfill(response=response)
        except Exception:  # noqa: BLE001 - a route that cannot answer is dropped
            try:
                route.abort()
            except Exception:  # noqa: BLE001
                pass

    @staticmethod
    def _refuse_socket(ws) -> None:
        """A WebSocket route that never calls connect_to_server() stays a
        stub: the page's socket opens to nothing and no connection is made.
        (Calling ws.close() from this handler deadlocks the sync API.)"""

    def open(self, url: str) -> OpenPage | None:
        """Render `url`: a status-0 page with no text on any navigation
        failure. Raises BrowserUnavailable when Chromium cannot start, and
        nothing else."""
        if not self._launch():
            raise BrowserUnavailable("the headless browser could not start")
        context = None
        try:
            context = self._browser.new_context(service_workers="block", accept_downloads=False)
            context.route("**/*", self._route)
            context.route_web_socket(re.compile(".*"), self._refuse_socket)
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

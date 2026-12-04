"""capture.py with fake fetches and a fake browser: no network, no Chromium."""

import io
import json
import urllib.error
from email.message import Message

from mac_fixtures import PERSON, FakeFetch, FakePage, FakePrinter, article, make_pdf

from media_archive_capture import capture as cap
from media_archive_capture.capture import Raw

URL = "https://news.example.com/story"
TITLE = "How Hospitals Share Records With Patient Apps"
TODAY = "2026-12-05"
STAMP = "20240102030405"
CDX_PREFIX = cap.CDX + "?*"


def cdx(stamp=STAMP):
    body = json.dumps([["timestamp", "statuscode"], [stamp, "200"]]).encode()
    return Raw(200, "application/json", body)


def run(fetch, printer):
    return cap.capture(URL, TITLE, "Example News", TODAY, PERSON, fetch, printer)


def test_a_pdf_link_is_kept_byte_for_byte():
    pdf = make_pdf(article("Pat Rivera"))
    printer = FakePrinter({})
    got = run(FakeFetch({URL: Raw(200, "application/pdf", pdf)}), printer)
    assert got.pdf == pdf and got.failure is None and not got.from_archive
    assert printer.opened == []


def test_pdf_detected_by_its_magic_bytes_too():
    pdf = make_pdf(article("Pat Rivera"))
    got = run(FakeFetch({URL: Raw(200, "application/octet-stream", pdf)}), FakePrinter({}))
    assert got.pdf == pdf


def test_a_stub_pdf_is_refused():
    got = run(FakeFetch({URL: Raw(200, "application/pdf", make_pdf("Pat Rivera")),
                         CDX_PREFIX: Raw(200, "application/json", b"[]")}), FakePrinter({}))
    assert got.pdf is None and got.failure == "too_short"


def test_an_oversized_pdf_is_refused(monkeypatch):
    monkeypatch.setattr(cap, "MAX_PDF_BYTES", 100)
    pdf = make_pdf(article("Pat Rivera"))
    got = run(FakeFetch({URL: Raw(200, "application/pdf", pdf)}), FakePrinter({}))
    assert got.pdf is None and got.failure == "error"


def test_a_web_page_is_printed_with_provenance():
    page = FakePage(200, article("Pat Rivera of Northwind"))
    printer = FakePrinter({URL: page})
    got = run(FakeFetch({URL: Raw(200, "text/html")}), printer)
    assert got.failure is None and got.pdf.startswith(b"%PDF-")
    assert page.printed_with == [
        "Archived copy for reference.",
        "Source: Example News",
        f"Original URL: {URL}",
        f"Retrieved: {TODAY}",
    ]
    assert page.closed


def test_source_falls_back_to_the_host():
    assert cap.provenance("", URL, TODAY)[1] == "Source: news.example.com"


def test_a_urllib_refusal_still_tries_the_browser():
    printer = FakePrinter({URL: FakePage(200, article("Pat Rivera"))})
    got = run(FakeFetch({URL: Raw(403)}), printer)
    assert got.pdf is not None and printer.opened == [URL]


def test_a_paywall_stub_is_not_printed_and_the_archive_is_tried():
    stub = FakePage(200, "Subscribe to continue reading. " + article("Pat Rivera"))
    archived = FakePage(200, article("Pat Rivera"))
    printer = FakePrinter({URL: stub, cap.WAYBACK + STAMP + "if_/" + URL: archived})
    fetch = FakeFetch({URL: Raw(200, "text/html"), CDX_PREFIX: cdx(),
                       cap.WAYBACK + STAMP + "id_/" + URL: Raw(200, "text/html")})
    got = run(fetch, printer)
    assert stub.printed_with is None and stub.closed
    assert got.from_archive and got.failure is None
    assert archived.printed_with[-1] == (
        f"Copied from the Internet Archive capture of 2024-01-02: {cap.WAYBACK}{STAMP}/{URL}")


def test_a_gone_page_comes_from_an_archived_pdf():
    pdf = make_pdf(article("Pat Rivera"))
    fetch = FakeFetch({URL: Raw(404), CDX_PREFIX: cdx(),
                       cap.WAYBACK + STAMP + "id_/" + URL: Raw(200, "application/pdf", pdf)})
    printer = FakePrinter({})
    got = run(fetch, printer)
    assert got.pdf == pdf and got.from_archive and printer.opened == []


def test_when_both_fail_the_live_failure_is_reported():
    fetch = FakeFetch({URL: Raw(404), CDX_PREFIX: Raw(200, "application/json", b"[]")})
    got = run(fetch, FakePrinter({}))
    assert (got.pdf, got.failure) == (None, "not_found")


def test_the_archive_is_only_read_never_asked_to_save():
    fetch = FakeFetch({URL: Raw(404), CDX_PREFIX: cdx()})
    run(fetch, FakePrinter({}))
    assert not any("/save/" in u for u in fetch.calls)
    assert all(u.startswith((URL, cap.CDX, cap.WAYBACK)) for u in fetch.calls)


def test_a_bad_cdx_answer_means_no_capture():
    for body in (b"not json", json.dumps([["timestamp"], ["2024"]]).encode(), b"{}"):
        assert cap.newest_capture(URL, FakeFetch({CDX_PREFIX: Raw(200, "", body)})) is None


def test_no_browser_reports_the_download_status():
    got = run(FakeFetch({URL: Raw(403), CDX_PREFIX: Raw(0)}), FakePrinter(None))
    assert (got.pdf, got.failure) == (None, "blocked")


def test_a_print_whose_body_vanished_is_too_short():
    # A print stylesheet that hides the article: the page text passes, the PDF does not.
    page = FakePage(200, article("Pat Rivera"), pdf_text="")
    got = run(FakeFetch({URL: Raw(200, "text/html"), CDX_PREFIX: Raw(0)}),
              FakePrinter({URL: page}))
    assert (got.pdf, got.failure) == (None, "too_short")


def test_provenance_text_does_not_count_toward_the_body():
    # 700 characters of body plus a long provenance block is still too short.
    page = FakePage(200, article("Pat Rivera"), pdf_text="Pat Rivera " + "y" * 700)
    got = run(FakeFetch({URL: Raw(200, "text/html"), CDX_PREFIX: Raw(0)}),
              FakePrinter({URL: page}))
    assert got.failure == "too_short"


def test_a_print_that_is_not_a_pdf_is_an_error():
    page = FakePage(200, article("Pat Rivera"), pdf_bytes=b"<html>")
    got = run(FakeFetch({URL: Raw(200, "text/html"), CDX_PREFIX: Raw(0)}),
              FakePrinter({URL: page}))
    assert got.failure == "error"


# fetch_raw: the same public-address check on every hop as media_discovery.


def headers(content_type="text/html", **extra):
    msg = Message()
    msg["Content-Type"] = content_type
    for k, v in extra.items():
        msg[k] = v
    return msg


class Resp:
    def __init__(self, body=b"", content_type="text/html", status=200):
        self.status = status
        self.headers = headers(content_type)
        self._body = io.BytesIO(body)

    def read(self, n=-1):
        return self._body.read(n)

    def getcode(self):
        return self.status

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


class Opener:
    def __init__(self, routes):
        self.routes = routes
        self.requests = []

    def open(self, req, timeout=None):
        self.requests.append(req)
        result = self.routes[req.full_url]
        if isinstance(result, BaseException):
            raise result
        return result


def public(host, port):
    return ["93.184.215.14"]


def test_fetch_raw_reads_bytes_with_its_own_user_agent():
    op = Opener({URL: Resp(b"%PDF-1.7 x", "application/pdf")})
    raw = cap.fetch_raw(URL, opener=op, resolver=public)
    assert raw == Raw(200, "application/pdf", b"%PDF-1.7 x")
    assert op.requests[0].get_header("User-agent") == "cms-platform-media-archive/1"


def test_fetch_raw_rechecks_each_redirect_hop():
    hop = urllib.error.HTTPError(URL, 302, "Found", headers(Location="http://169.254.169.254/x"),
                                 io.BytesIO(b""))
    op = Opener({URL: hop})

    def resolver(host, port):
        return ["169.254.169.254"] if host == "169.254.169.254" else ["93.184.215.14"]

    assert cap.fetch_raw(URL, opener=op, resolver=resolver).status == 0
    assert len(op.requests) == 1


def test_fetch_raw_refuses_private_addresses_before_any_request():
    op = Opener({})
    assert cap.fetch_raw("https://intranet.example.com/", opener=op,
                         resolver=lambda h, p: ["10.0.0.5"]).status == 0
    assert op.requests == []


def test_fetch_raw_reports_http_errors_and_never_raises():
    gone = urllib.error.HTTPError(URL, 404, "Not Found", headers(), io.BytesIO(b""))
    assert cap.fetch_raw(URL, opener=Opener({URL: gone}), resolver=public).status == 404
    assert cap.fetch_raw(URL, opener=Opener({URL: OSError("x")}), resolver=public).status == 0


def test_fetch_raw_reads_one_byte_past_the_cap():
    op = Opener({URL: Resp(b"x" * 50, "application/pdf")})
    assert len(cap.fetch_raw(URL, opener=op, resolver=public, max_bytes=10).body) == 11


def test_browser_requests_skip_video_and_private_hosts():
    printer = cap.Printer(resolver=lambda h, p: ["10.0.0.5"] if h == "internal.example.com"
                          else ["93.184.215.14"])
    assert printer.allowed("https://news.example.com/a.png", "image")
    assert not printer.allowed("https://news.example.com/a.mp4", "media")
    assert not printer.allowed("https://internal.example.com/", "document")
    assert not printer.allowed("file:///etc/passwd", "document")


def test_no_playwright_means_no_browser(monkeypatch):
    import builtins
    real_import = builtins.__import__

    def fake_import(name, *a, **kw):
        if name.startswith("playwright"):
            raise ImportError(name)
        return real_import(name, *a, **kw)

    monkeypatch.setattr(builtins, "__import__", fake_import)
    with cap.Printer() as printer:
        assert printer.open(URL) is None
        assert printer.open(URL) is None


def test_provenance_is_set_with_text_content_never_html():
    assert ".textContent = line" in cap.PROVENANCE_JS
    assert "innerHTML" not in cap.PROVENANCE_JS and "insertAdjacentHTML" not in cap.PROVENANCE_JS

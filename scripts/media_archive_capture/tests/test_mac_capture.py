"""capture.py with fake fetches and a fake browser: no network, no Chromium."""

import io
import json
import urllib.error
from email.message import Message

import pytest

from mac_fixtures import (PERSON, Clock, FakeFetch, FakePage, FakePrinter, article, fake_gate,
                          make_pdf)

from media_archive_capture import capture as cap
from media_archive_capture.capture import Raw

URL = "https://news.example.com/story"
TITLE = "How Hospitals Share Records With Patient Apps"
TODAY = "2026-12-05"
STAMP = "20240102030405"
OLDER = "20200102030405"
CDX_PREFIX = cap.CDX + "?*"


def cdx(*stamps):
    rows = [["timestamp", "statuscode"]] + [[s, "200"] for s in (stamps or (STAMP,))]
    return Raw(200, "application/json", json.dumps(rows).encode())


def raw_url(stamp=STAMP):
    return f"{cap.WAYBACK}{stamp}id_/{URL}"


def page_url(stamp=STAMP):
    return f"{cap.WAYBACK}{stamp}if_/{URL}"


def run(fetch, printer, person=PERSON, gate=None):
    return cap.capture(URL, TITLE, "Example News", TODAY, person, fetch, printer,
                       gate or fake_gate())


def test_a_pdf_link_is_kept_byte_for_byte():
    pdf = make_pdf(article("Pat Rivera"))
    printer = FakePrinter({})
    got = run(FakeFetch({URL: Raw(200, "application/pdf", pdf)}), printer)
    assert got.pdf == pdf and got.failure is None and not got.from_archive and got.named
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


def test_a_cut_off_pdf_is_refused():
    whole = make_pdf(article("Pat Rivera"))
    assert cap.whole_pdf(whole)
    assert not cap.whole_pdf(whole[: len(whole) - 7])  # no %%EOF
    assert not cap.whole_pdf(b"%PDF-1.4\n%%EOF\n")  # no pages
    got = run(FakeFetch({URL: Raw(200, "application/pdf", whole[:-7]),
                         CDX_PREFIX: Raw(200, "application/json", b"[]")}), FakePrinter({}))
    assert (got.pdf, got.failure) == (None, "error")


def test_a_cut_off_archive_download_moves_on_to_the_next_capture():
    whole = make_pdf(article("Pat Rivera"))
    fetch = FakeFetch({URL: Raw(404), CDX_PREFIX: cdx(OLDER, STAMP),
                       raw_url(STAMP): Raw(200, "application/pdf", whole[: len(whole) // 2]),
                       raw_url(OLDER): Raw(200, "application/pdf", whole)})
    got = run(fetch, FakePrinter({}))
    assert got.pdf == whole and got.from_archive
    assert fetch.calls.index(raw_url(STAMP)) < fetch.calls.index(raw_url(OLDER))


def test_a_web_page_is_printed_with_provenance_inside_the_content():
    page = FakePage(200, article("Pat Rivera of Northwind"))
    printer = FakePrinter({URL: page})
    got = run(FakeFetch({URL: Raw(200, "text/html")}), printer)
    assert got.failure is None and got.pdf.startswith(b"%PDF-") and got.named
    assert page.printed_with == [
        "Archived copy for reference.",
        "Source: Example News",
        f"Original URL: {URL}",
        f"Retrieved: {TODAY}",
    ]
    assert page.placements == ["content"]
    assert page.closed


def test_a_print_that_lost_the_block_is_printed_again_with_it_on_top():
    page = FakePage(200, article("Pat Rivera"), lose_block_in={"content"})
    got = run(FakeFetch({URL: Raw(200, "text/html")}), FakePrinter({URL: page}))
    assert got.failure is None and page.placements == ["content", "body"]


def test_a_print_that_never_shows_the_block_is_refused():
    page = FakePage(200, article("Pat Rivera"), lose_block_in={"content", "body"})
    got = run(FakeFetch({URL: Raw(200, "text/html"), CDX_PREFIX: Raw(0)}),
              FakePrinter({URL: page}))
    assert (got.pdf, got.failure) == (None, "error")


def test_the_block_is_found_however_the_print_wraps_it():
    lines = cap.provenance("Example News", URL, TODAY)
    wrapped = "Archived copy for\nreference. Source: Example News Original URL: https://news.ex\nample.com/story Retrieved: 2026-12-05 Body text."
    assert cap.squash(cap.without_block(wrapped, lines)) == "Body text."
    assert cap.without_block("Body text only.", lines) is None


def test_the_blocks_url_never_satisfies_the_title_check():
    # A 404 page at a URL spelling out the title: the block's words do not count.
    url = "https://news.example.com/how-hospitals-share-records-with-patient-apps"
    lines = cap.provenance("Example News", url, TODAY)
    error_page = "Sorry, we could not find that page. Try the search box or the home page. " * 14
    pdf = make_pdf(" ".join(lines) + " " + error_page)
    assert cap.check_pdf(pdf, TITLE, PERSON, lines) == "name_not_found"
    assert cap.check_pdf(pdf, TITLE, PERSON) is None  # without stripping it would pass


def test_source_falls_back_to_the_host():
    assert cap.provenance("", URL, TODAY)[1] == "Source: news.example.com"


def test_a_urllib_refusal_still_tries_the_browser():
    printer = FakePrinter({URL: FakePage(200, article("Pat Rivera"))})
    got = run(FakeFetch({URL: Raw(403)}), printer)
    assert got.pdf is not None and printer.opened == [URL]


def test_a_paywall_stub_is_not_printed_and_the_archive_is_tried():
    stub = FakePage(200, "Subscribe to continue reading. " + article("Pat Rivera"))
    archived = FakePage(200, article("Pat Rivera"))
    printer = FakePrinter({URL: stub, page_url(): archived})
    fetch = FakeFetch({URL: Raw(200, "text/html"), CDX_PREFIX: cdx(),
                       raw_url(): Raw(200, "text/html")})
    got = run(fetch, printer)
    assert stub.printed_with is None and stub.closed
    assert got.from_archive and got.failure is None
    assert archived.printed_with[-1] == (
        f"Copied from the Internet Archive capture of 2024-01-02: {cap.WAYBACK}{STAMP}/{URL}")


def test_a_live_page_without_the_name_prefers_an_archive_capture_with_it():
    # The firm's blog now credits only the firm; an older capture shows the byline.
    live = FakePage(200, article(TITLE))
    newer = FakePage(200, article(TITLE))
    older = FakePage(200, article(TITLE + " By Pat Rivera"))
    printer = FakePrinter({URL: live, page_url(STAMP): newer, page_url(OLDER): older})
    fetch = FakeFetch({URL: Raw(200, "text/html"), CDX_PREFIX: cdx(STAMP, OLDER),
                       raw_url(STAMP): Raw(200, "text/html"),
                       raw_url(OLDER): Raw(200, "text/html")})
    got = run(fetch, printer)
    assert got.from_archive and got.named
    assert older.printed_with[-1].startswith("Copied from the Internet Archive capture of 2020")


def test_a_live_page_without_the_name_is_kept_when_no_capture_names_the_person():
    live = FakePage(200, article(TITLE))
    printer = FakePrinter({URL: live, page_url(): FakePage(200, article(TITLE))})
    fetch = FakeFetch({URL: Raw(200, "text/html"), CDX_PREFIX: cdx(),
                       raw_url(): Raw(200, "text/html")})
    got = run(fetch, printer)
    assert got.pdf is not None and not got.from_archive and not got.named


def test_without_a_person_the_live_copy_needs_no_archive():
    fetch = FakeFetch({URL: Raw(200, "text/html")})
    got = run(fetch, FakePrinter({URL: FakePage(200, article(TITLE))}), person=None)
    assert got.pdf is not None and fetch.calls == [URL]


def test_a_gone_page_comes_from_an_archived_pdf():
    pdf = make_pdf(article("Pat Rivera"))
    fetch = FakeFetch({URL: Raw(404), CDX_PREFIX: cdx(), raw_url(): Raw(200, "application/pdf", pdf)})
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


def test_captures_are_distinct_newest_first_and_capped():
    stamps = ["20190101000000", "20230101000000", "20210101000000", "20230101000000"]
    got = cap.archive_captures(URL, fake_gate(), FakeFetch({CDX_PREFIX: cdx(*stamps)}))
    assert got == ["20230101000000", "20210101000000", "20190101000000"]
    for body in (b"not json", json.dumps([["timestamp"], ["2024"]]).encode(), b"{}"):
        assert cap.archive_captures(URL, fake_gate(), FakeFetch({CDX_PREFIX: Raw(200, "", body)})) == []


def test_archive_requests_are_spaced_twelve_seconds_apart():
    clock = Clock()
    gate = fake_gate(clock)
    times = []

    def fetch(url, **kw):
        times.append(clock.now)
        return Raw(200)

    for _ in range(3):
        gate.fetch(fetch, cap.CDX)
    assert times == [0, 12, 24] and clock.slept == [12, 12]


def test_a_refused_request_is_retried_once_after_a_minute():
    clock = Clock()
    gate = fake_gate(clock)
    answers = iter([Raw(429), Raw(200)])
    assert gate.fetch(lambda url, **kw: next(answers), cap.CDX).status == 200
    assert clock.slept == [60] and not gate.down


def test_two_refusals_in_a_row_stop_the_archive_for_the_run():
    clock = Clock()
    gate = fake_gate(clock)
    calls = []
    assert gate.fetch(lambda url, **kw: calls.append(url) or Raw(429), cap.CDX).status == 429
    assert len(calls) == 2 and gate.down and clock.slept == [60]
    gate.stop_after(10_000, 180)  # a new item does not bring it back
    assert gate.fetch(lambda url, **kw: calls.append(url) or Raw(200), cap.CDX).status == 0
    assert gate.open(FakePrinter({}), page_url()) is None and len(calls) == 2


def test_refusals_count_across_requests_and_an_answer_resets_them():
    clock = Clock()
    gate = fake_gate(clock)
    answers = iter([Raw(503), Raw(200)])
    assert gate.fetch(lambda url, **kw: next(answers), cap.CDX).status == 200
    assert not gate.down  # the answer reset the count

    # An item whose time ends before its retry leaves one refusal counted ...
    gate.stop_after(10_000, 30)
    assert gate.fetch(lambda url, **kw: Raw(429), cap.CDX).status == 0
    assert gate.ran_out and not gate.down
    # ... and the next item's first refusal, in the browser too, is the second.
    gate.stop_after(10_000, 180)
    busy = FakePage(429, "")
    pages = iter([busy])

    class Printer:
        def open(self, url):
            return next(pages)

    assert gate.open(Printer(), page_url()) is None and busy.closed and gate.down


def test_an_item_gets_three_minutes_of_archive_time_waits_included():
    clock = Clock()
    gate = fake_gate(clock)
    gate.stop_after(10_000, 180)
    clock.now = 500  # the live page took 500 s: the item's archive time starts now
    times = []

    def fetch(url, **kw):
        times.append(clock.now)
        clock.now += 50  # each request takes 50 s to answer
        return Raw(200)

    while gate.fetch(fetch, cap.CDX).status == 200:
        pass
    # 500, 550, 600 start inside 680; the next would start at 650 and end at
    # its own timeout, so the gate lets it run, then refuses the one after.
    assert times == [500, 550, 600, 650] and gate.ran_out
    assert not gate.out_of_run_time and not gate.down
    assert clock.slept == []  # 50 s answers already pass the 12 s spacing


def test_an_item_cap_refuses_a_retry_wait_that_would_pass_it():
    clock = Clock()
    gate = fake_gate(clock)
    gate.stop_after(10_000, 50)
    calls = []
    assert gate.fetch(lambda url, **kw: calls.append(url) or Raw(429), cap.CDX).status == 0
    assert calls == [cap.CDX] and clock.slept == [] and gate.ran_out
    assert not gate.out_of_run_time and not gate.down
    gate.stop_after(10_000, 50)  # the next item has its own time
    assert gate.fetch(lambda url, **kw: Raw(200), cap.CDX).status == 200


def test_each_item_gets_its_own_archive_time():
    clock = Clock()
    gate = fake_gate(clock)
    gate.stop_after(10_000, 180)
    assert gate.fetch(lambda url, **kw: Raw(200), cap.CDX).status == 200
    clock.now = 500  # the next item starts long after the first one's three minutes
    gate.stop_after(10_000, 180)
    calls = []
    assert gate.fetch(lambda url, **kw: calls.append(url) or Raw(200), cap.CDX).status == 200
    assert calls == [cap.CDX] and not gate.ran_out


def test_no_answer_is_retried_but_does_not_stop_the_archive():
    # v0.1.210 review: a PDF too large to download in time, or an archived
    # page that never loads, answers status 0 on every run. Counted as a
    # refusal it set `down`, left its item uncharged, and recurred forever.
    clock = Clock()
    gate = fake_gate(clock)
    calls = []
    assert gate.fetch(lambda url, **kw: calls.append(url) or Raw(0), cap.CDX).status == 0
    assert len(calls) == 2 and clock.slept == [60] and not gate.down
    blank = [FakePage(0, ""), FakePage(0, "")]
    pages = iter(blank)

    class Printer:
        def open(self, url):
            return next(pages)

    assert gate.open(Printer(), page_url()) is None and not gate.down
    assert all(p.closed for p in blank)
    # Nor does it reset the count: 429, no answer, 429 is two refusals in a row.
    answers = iter([Raw(429), Raw(0)])
    gate.fetch(lambda url, **kw: next(answers), cap.CDX)
    assert not gate.down
    gate.stop_after(10_000, 30)  # no time for a retry: one more 429 only
    calls = []
    gate.fetch(lambda url, **kw: calls.append(url) or Raw(429), cap.CDX)
    assert len(calls) == 1 and gate.down


def test_a_new_item_clears_the_run_deadline_flag():
    clock = Clock()
    gate = fake_gate(clock)
    gate.stop_after(0, 180)
    assert gate.fetch(lambda url, **kw: Raw(200), cap.CDX).status == 0
    assert gate.ran_out and gate.out_of_run_time
    gate.stop_after(100, 180)
    assert not gate.ran_out and not gate.out_of_run_time


def test_a_busy_archive_waits_no_longer_than_the_run_has_left():
    # jodidaniel.com run 48015348293: the 60/120/240 s backoffs ran past the
    # run's budget and the job hit its 50-minute limit asleep.
    clock = Clock()
    gate = fake_gate(clock)
    gate.stop_after(50, 180)
    calls = []
    assert gate.fetch(lambda url, **kw: calls.append(url) or Raw(429), cap.CDX).status == 0
    assert clock.slept == [] and len(calls) == 1
    assert gate.ran_out and gate.out_of_run_time and not gate.down
    # Out of time, it asks nothing more, in the browser either.
    assert gate.fetch(lambda url, **kw: calls.append(url) or Raw(200), cap.CDX).status == 0
    assert gate.open(FakePrinter({}), page_url()) is None and len(calls) == 1


def test_no_archive_request_starts_once_the_time_is_up():
    clock = Clock()
    gate = fake_gate(clock)
    gate.stop_after(0)
    calls = []
    assert gate.fetch(lambda url, **kw: calls.append(url) or Raw(200), cap.CDX).status == 0
    assert calls == [] and gate.ran_out
    gate.stop_after(30)
    assert gate.fetch(lambda url, **kw: calls.append(url) or Raw(200), cap.CDX).status == 200
    assert not gate.ran_out


def test_capture_stops_reading_the_archive_when_its_time_runs_out():
    clock = Clock()
    gate = fake_gate(clock)
    gate.stop_after(5)  # time for the lookup, not for the 12 s spacing after it
    fetch = FakeFetch({URL: Raw(403), CDX_PREFIX: cdx(STAMP, OLDER)})
    printer = FakePrinter({})
    got = run(fetch, printer, gate=gate)
    assert got.pdf is None and gate.ran_out
    assert not [u for u in fetch.calls + printer.opened if u.startswith(cap.WAYBACK)]


def test_a_rate_limited_archive_page_is_retried_in_the_browser_too():
    clock = Clock()
    gate = fake_gate(clock)
    busy, ok = FakePage(429, ""), FakePage(200, article("Pat Rivera"))
    pages = iter([busy, ok])

    class Printer:
        def open(self, url):
            return next(pages)

    assert gate.open(Printer(), page_url()) is ok and busy.closed and 60 in clock.slept


def test_no_browser_is_a_setup_problem_not_the_items_failure():
    # Before: a browser that could not start was read as the page's own
    # failure (its download status, else "error"), so every HTML item burned a
    # retry on a setup fault (jodidaniel.com run 47996189885: Python playwright
    # 1.64.1 looks for Chromium build 1248; the e2e lock installs 1255).
    with pytest.raises(cap.BrowserUnavailable):
        run(FakeFetch({URL: Raw(403), CDX_PREFIX: Raw(0)}), FakePrinter(None))
    with pytest.raises(cap.BrowserUnavailable):
        run(FakeFetch({URL: Raw(200, "text/html"), CDX_PREFIX: Raw(0)}), FakePrinter(None))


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
        with pytest.raises(cap.BrowserUnavailable):
            printer.open(URL)
        with pytest.raises(cap.BrowserUnavailable):
            printer.open(URL)


def test_provenance_is_set_with_text_content_never_html():
    assert ".textContent = line" in cap.PROVENANCE_JS
    assert "innerHTML" not in cap.PROVENANCE_JS and "insertAdjacentHTML" not in cap.PROVENANCE_JS


class Trickle:
    """A response that hands out one byte per read while the clock runs."""

    def __init__(self, clock, seconds_per_read):
        self.status = 200
        self.headers = headers("application/pdf")
        self._clock = clock
        self._step = seconds_per_read

    def read(self, n=-1):
        self._clock.now += self._step
        return b"x"

    def getcode(self):
        return 200

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


class BufferedTrickle(Trickle):
    """Like http.client's response: read(n) waits for all n bytes (here, one
    per step), read1(n) returns what one receive gets (one byte)."""

    def __init__(self, clock, seconds_per_byte):
        super().__init__(clock, seconds_per_byte)
        self.read_calls = 0

    def read(self, n=-1):
        self.read_calls += 1
        self._clock.now += self._step * n
        return b"x" * n

    def read1(self, n=-1):
        self._clock.now += self._step
        return b"x"


def test_fetch_raw_reads_one_receive_at_a_time():
    # v0.1.210 review: read(64 KiB) on a real response kept receiving until it
    # had 64 KiB, so a server sending a byte every few seconds held one read
    # for hours, far past the 90 s deadline.
    clock = Clock()
    slow = BufferedTrickle(clock, 2)
    raw = cap.fetch_raw(URL, opener=Opener({URL: slow}), resolver=public, clock=clock)
    assert raw.status == 0 and slow.read_calls == 0
    assert clock.now <= cap.FETCH_DEADLINE_SECONDS + 2


def test_fetch_raw_gives_up_on_a_server_that_trickles_bytes():
    clock = Clock()
    op = Opener({URL: Trickle(clock, 29)})
    raw = cap.fetch_raw(URL, opener=op, resolver=public, clock=clock)
    assert raw.status == 0 and clock.now <= cap.FETCH_DEADLINE_SECONDS + 29


class Response:
    def __init__(self, status, location=None):
        self.status = status
        self.headers = {"location": location} if location else {}


class Route:
    """Shaped like Playwright's Route: request, fetch, fulfill, abort."""

    def __init__(self, url, resource_type="document", response=None):
        self.request = type("Req", (), {"url": url, "resource_type": resource_type})()
        self._response = response
        self.did = []

    def fetch(self, **kw):
        self.did.append(("fetch", kw.get("max_redirects")))
        return self._response

    def fulfill(self, response):
        self.did.append(("fulfill", response.status))

    def abort(self):
        self.did.append(("abort",))


def browser_resolver(host, port):
    return ["10.0.0.5"] if host == "internal.example.com" else ["93.184.215.14"]


def test_the_browser_fetches_one_hop_and_checks_where_a_redirect_goes():
    printer = cap.Printer(resolver=browser_resolver)
    ok = Route(URL, response=Response(200))
    printer._route(ok)
    assert ok.did == [("fetch", 0), ("fulfill", 200)]

    public_hop = Route(URL, response=Response(302, "/next"))
    printer._route(public_hop)
    assert public_hop.did == [("fetch", 0), ("fulfill", 302)]

    private_hop = Route(URL, response=Response(302, "http://internal.example.com/admin"))
    printer._route(private_hop)
    assert private_hop.did == [("fetch", 0), ("abort",)]

    nowhere = Route(URL, response=Response(301))
    printer._route(nowhere)
    assert nowhere.did == [("fetch", 0), ("abort",)]

    private = Route("http://internal.example.com/", response=Response(200))
    printer._route(private)
    assert private.did == [("abort",)]


def test_the_browser_runs_without_the_jobs_secrets():
    env = {"PATH": "/usr/bin", "HOME": "/home/runner", "MEDIA_ARCHIVE_GITHUB_TOKEN": "t",
           "MEDIA_ARCHIVE_ISSUES_TOKEN": "t",
           "AWS_SECRET_ACCESS_KEY": "s", "AWS_SESSION_TOKEN": "s", "GITHUB_TOKEN": "t"}
    assert cap.browser_env(env) == {"PATH": "/usr/bin", "HOME": "/home/runner"}


# An event page (cms.pdf_archive.name_required_categories): its host reuses
# the URL for next year's event, so the title alone does not identify it.
# jodidaniel.com's hlth-usa-2026 passed on the words "HLTH" and "USA" when the
# page already advertised 2027.

def event(fetch, printer, item_date="2024-01-05", gate=None):
    return cap.capture(URL, TITLE, "Example News", TODAY, PERSON, fetch, printer,
                       gate or fake_gate(), name_required=True, item_date=item_date)


def test_an_event_page_that_does_not_name_the_person_is_not_kept_live():
    printer = FakePrinter({URL: FakePage(200, article(TITLE))})
    fetch = FakeFetch({URL: Raw(200, "text/html"), CDX_PREFIX: cdx(STAMP, OLDER)})
    got = event(fetch, printer)
    assert got.pdf is None and got.failure == "name_not_found"
    assert run(fetch, printer).pdf is not None  # outside the rule the title is enough


def test_an_event_page_reads_only_captures_from_on_or_before_the_event():
    late = "20240106000000"  # the day after the event: the next year's page
    on_the_day = "20240105235959"
    printer = FakePrinter({URL: FakePage(200, article(TITLE)),
                           page_url(late): FakePage(200, article(TITLE)),
                           page_url(on_the_day): FakePage(200, article(TITLE))})
    fetch = FakeFetch({URL: Raw(200, "text/html"), CDX_PREFIX: cdx(late, on_the_day),
                       raw_url(late): Raw(200, "text/html"),
                       raw_url(on_the_day): Raw(200, "text/html")})
    got = event(fetch, printer)
    lookup = [u for u in fetch.calls if u.startswith(cap.CDX)]
    assert len(lookup) == 1 and "to=20240105" in lookup[0]
    # A capture from on or before the event is enough on its title ...
    assert got.from_archive and not got.named and got.pdf is not None
    # ... and a later one is never read, even when the archive answers with it.
    assert page_url(late) not in printer.opened and raw_url(late) not in fetch.calls


def test_an_event_without_a_date_needs_a_copy_that_names_the_person():
    printer = FakePrinter({URL: FakePage(200, article(TITLE)),
                           page_url(): FakePage(200, article(TITLE)),
                           page_url(OLDER): FakePage(200, article(TITLE + " Pat Rivera"))})
    fetch = FakeFetch({URL: Raw(200, "text/html"), CDX_PREFIX: cdx(STAMP, OLDER),
                       raw_url(): Raw(200, "text/html"), raw_url(OLDER): Raw(200, "text/html")})
    got = event(fetch, printer, item_date="")
    assert got.from_archive and got.named
    assert "to=" not in [u for u in fetch.calls if u.startswith(cap.CDX)][0]

    printer.routes[page_url(OLDER)] = FakePage(200, article(TITLE))
    assert event(fetch, printer, item_date="").pdf is None


def test_an_event_link_that_is_a_pdf_still_needs_the_name():
    title_only = make_pdf(article(TITLE))
    fetch = FakeFetch({URL: Raw(200, "application/pdf", title_only), CDX_PREFIX: cdx()})
    assert event(fetch, FakePrinter({})).failure == "name_not_found"
    assert run(fetch, FakePrinter({})).pdf == title_only  # outside the rule it passes

from datetime import date

from md_fixtures import CFG, PAGE_A, PAGE_B, make_candidate, page

from media_discovery.config import load_config
from media_discovery.corroborate import Problem, classify_timing, effective_kind, verify

PRIMARY = "https://events.example.com/talks/open-data"
SECOND = "https://news.example.org/summit-recap"


def pages(a=PAGE_A, b=PAGE_B, **kw):
    return {PRIMARY: page(PRIMARY, a), SECOND: page(SECOND, b, **kw)}


def test_two_different_pages_on_different_domains_confirm():
    v = verify(make_candidate(), pages(), CFG)
    assert v.confirmed, v.reasons
    assert [s.cluster for s in v.sources] == [0, 1]


def test_syndicated_copy_is_not_independent():
    v = verify(make_candidate(), pages(b=PAGE_A + " Syndicated."), CFG)
    assert not v.confirmed
    assert v.sources[0].cluster == v.sources[1].cluster
    assert "no independent second source" in v.reasons


def test_same_registrable_domain_is_not_independent():
    sup = "https://blog.example.com/recap"
    cand = make_candidate(supporting_urls=[sup])
    v = verify(cand, {PRIMARY: page(PRIMARY, PAGE_A), sup: page(sup, PAGE_B)}, CFG)
    assert not v.confirmed


def test_blocked_domain_does_not_count():
    sup = "https://www.blocked.example.net/recap"
    cand = make_candidate(supporting_urls=[sup])
    v = verify(cand, {PRIMARY: page(PRIMARY, PAGE_A), sup: page(sup, PAGE_B)}, CFG)
    assert not v.confirmed and v.sources[1].blocked


def test_blocked_via_final_url_does_not_count():
    v = verify(make_candidate(),
               pages(final="https://redirect.blocked.example.net/x"), CFG)
    assert not v.confirmed


def test_hostless_final_url_is_unusable_not_a_crash():
    v = verify(make_candidate(), pages(a=PAGE_A, b=PAGE_B) | {
        PRIMARY: page(PRIMARY, "", status=0, final="http:///x")}, CFG)
    assert not v.confirmed
    assert f"{PRIMARY}: unusable address" in v.reasons
    assert "http:///x" not in " ".join(v.reasons)


def test_blocked_primary_fails():
    cfg = load_config("person: {names: [Pat Rivera], identity_markers: [Northwind Legal]}\n"
                      "sources: {blocked_domains: [example.com]}")
    assert not verify(make_candidate(), pages(), cfg).confirmed


def test_primary_must_contain_title_not_just_outlet():
    text = "Example Summit 2026: Pat Rivera, Northwind Legal, was there."
    v = verify(make_candidate(), pages(a=text), CFG)
    assert not v.confirmed and v.reasons[0] == "primary source does not check out"


def test_supporting_may_match_outlet_for_talks_only():
    outlet_only = "Example Summit 2026 recap. Pat Rivera, Northwind Legal, spoke."
    assert verify(make_candidate(), pages(b=outlet_only), CFG).confirmed
    assert not verify(make_candidate(kind="press"), pages(b=outlet_only), CFG).confirmed


def test_missing_year_fails():
    v = verify(make_candidate(), pages(a=PAGE_A.replace("2026", "")), CFG)
    assert not v.confirmed


def test_non_2xx_and_missing_pages_fail():
    assert not verify(make_candidate(), pages(status=404), CFG).confirmed
    only_primary = {PRIMARY: page(PRIMARY, PAGE_A)}
    v = verify(make_candidate(), only_primary, CFG)
    assert not v.confirmed and any("not fetched" in r for r in v.reasons)


def test_identity_failure_on_supporting_fails():
    v = verify(make_candidate(), pages(b=PAGE_B.replace("Pat Rivera", "Pat Riveras")), CFG)
    assert not v.confirmed


def test_no_supporting_urls():
    v = verify(make_candidate(supporting_urls=[]), {PRIMARY: page(PRIMARY, PAGE_A)}, CFG)
    assert not v.confirmed


def test_timing_month_counts_as_last_day():
    c = make_candidate(date="2026-11")
    assert classify_timing(c, date(2026, 11, 30)) == "upcoming"
    assert classify_timing(c, date(2026, 12, 1)) == "past"


def test_timing_uses_end_date_and_day_precision():
    c = make_candidate(date="2026-11-02", end_date="2026-11-05")
    assert classify_timing(c, date(2026, 11, 5)) == "upcoming"
    assert classify_timing(c, date(2026, 11, 6)) == "past"
    assert classify_timing(make_candidate(date="2026-11-04"), date(2026, 11, 4)) == "upcoming"


def test_effective_kind_ignores_model_label_for_talks_only():
    assert effective_kind(make_candidate(kind="upcoming_talk", date="2020-01-01"),
                          date(2026, 11, 4)) == "past_talk"
    assert effective_kind(make_candidate(kind="past_talk", date="2030-01-01"),
                          date(2026, 11, 4)) == "upcoming_talk"
    assert effective_kind(make_candidate(kind="press", date="2030-01-01"),
                          date(2026, 11, 4)) == "press"


def test_problems_name_each_failure_for_the_digest():
    v = verify(make_candidate(), {PRIMARY: page(PRIMARY, PAGE_A),
                                  SECOND: page(SECOND, "Pat Rivera, Northwind Legal. 2026")}, CFG)
    assert v.problems == [Problem("no-match", SECOND), Problem("no-second-source")]
    unreadable = page(PRIMARY, "", status=415)
    unreadable.unreadable_type = True
    v = verify(make_candidate(), {PRIMARY: unreadable, SECOND: page(SECOND, PAGE_B, status=406)},
               CFG)
    assert v.problems == [Problem("unreadable-type", PRIMARY),
                          Problem("http-status", SECOND, "406")]
    v = verify(make_candidate(), pages(b=PAGE_B.replace("Northwind Legal", "")), CFG)
    assert v.problems == [Problem("identity", SECOND, "no-identity-marker"),
                          Problem("no-second-source")]
    v = verify(make_candidate(), {PRIMARY: page(PRIMARY, PAGE_A)}, CFG)
    assert v.problems == [Problem("not-fetched", SECOND), Problem("no-second-source")]


def test_most_title_words_name_the_item_when_the_exact_title_is_not_there():
    c = make_candidate(title="2026 SAU at AUA", outlet="Society of Academic Urologists")
    agenda = "SAU program at the AUA annual meeting, May 2026. Pat Rivera, Northwind Legal."
    v = verify(c, {PRIMARY: page(PRIMARY, agenda), SECOND: page(SECOND, PAGE_B)}, CFG)
    assert v.sources[0].supports_claim
    # One distinctive word of two is not enough.
    half = "AUA annual meeting, May 2026. Pat Rivera, Northwind Legal."
    v = verify(c, {PRIMARY: page(PRIMARY, half)}, CFG)
    assert not v.sources[0].supports_claim
    # Words match whole, not inside other words ("sausage" is not "SAU").
    v = verify(c, {PRIMARY: page(PRIMARY, "Sausage and AUAX 2026. Pat Rivera, Northwind Legal.")},
               CFG)
    assert not v.sources[0].supports_claim


def test_a_cited_quote_on_a_supporting_page_supports_the_claim():
    recap = ("Firm news 2026: Pat Rivera of Northwind Legal will speak on data rules at the "
             "AUA annual meeting.")
    quote = {"url": SECOND, "quote": "Pat Rivera of Northwind Legal will speak on data rules"}
    c = make_candidate(kind="press", title="2026 SAU at AUA", outlet="Society of Urologists",
                       evidence=[quote])
    agenda = "SAU at the AUA 2026. Pat Rivera, Northwind Legal."
    v = verify(c, {PRIMARY: page(PRIMARY, agenda), SECOND: page(SECOND, recap)}, CFG)
    assert v.sources[1].supports_claim and v.confirmed
    # The quote must be on the page, and come from that page's own evidence.
    other = make_candidate(kind="press", title="2026 SAU at AUA", outlet="Society of Urologists",
                           evidence=[dict(quote, url="https://elsewhere.example.net/x")])
    v = verify(other, {PRIMARY: page(PRIMARY, agenda), SECOND: page(SECOND, recap)}, CFG)
    assert not v.sources[1].supports_claim
    # A quote alone, with no word of the title or outlet on the page, is not enough.
    bare = "Firm news 2026: Pat Rivera of Northwind Legal will speak on data rules soon."
    v = verify(c, {PRIMARY: page(PRIMARY, agenda), SECOND: page(SECOND, bare)}, CFG)
    assert not v.sources[1].supports_claim


AUTH_CFG = load_config(
    "person: {names: [Pat Rivera], identity_markers: [Northwind Legal],"
    " exclusion_markers: [Bluebird Advisors], near_chars: 200}\n"
    "sources: {authoritative_domains: [insights.example.com]}")
BLOG = "https://www.insights.example.com/2026/03/open-data"
BLOG_PAGE = "Open Data in Practice. March 12, 2026. By Pat Rivera. " + "charlie " * 30


def blog_candidate(**kw):
    return make_candidate(**{"kind": "authored_article", "primary_url": BLOG,
                             "supporting_urls": [], **kw})


def test_authoritative_primary_confirms_alone_on_its_name():
    v = verify(blog_candidate(), {BLOG: page(BLOG, BLOG_PAGE)}, AUTH_CFG)
    assert v.confirmed, v.reasons
    assert v.problems == []


def test_authoritative_primary_still_needs_name_title_year_and_no_exclusion():
    for text in (BLOG_PAGE.replace("Pat Rivera", "Pat Riveras"),
                 BLOG_PAGE.replace("Open Data in Practice", "Something Else"),
                 BLOG_PAGE.replace("2026", "2019"),
                 BLOG_PAGE + " Pat Rivera of Bluebird Advisors."):
        if "Bluebird" in text:
            text = text.replace("By Pat Rivera", "By Pat Rivera of Bluebird Advisors")
        assert not verify(blog_candidate(), {BLOG: page(BLOG, text)}, AUTH_CFG).confirmed


def test_authoritative_trust_does_not_survive_a_redirect_off_the_site():
    moved = page(BLOG, BLOG_PAGE, final="https://elsewhere.example.org/open-data")
    assert not verify(blog_candidate(), {BLOG: moved}, AUTH_CFG).confirmed


def test_an_authoritative_supporting_page_cannot_rescue_a_primary_that_fails():
    cand = make_candidate(kind="authored_article", supporting_urls=[BLOG])
    v = verify(cand, {PRIMARY: page(PRIMARY, BLOG_PAGE), BLOG: page(BLOG, BLOG_PAGE)}, AUTH_CFG)
    assert not v.confirmed and "primary source does not check out" in v.reasons


def test_without_authoritative_domains_one_page_is_not_enough():
    text = BLOG_PAGE.replace("Rivera.", "Rivera, Northwind Legal.")
    v = verify(blog_candidate(), {BLOG: page(BLOG, text)}, CFG)
    assert v.sources and v.sources[0].identity.ok
    assert not v.confirmed and Problem("no-second-source") in v.problems


def test_authoritative_covers_subdomains_but_not_sibling_hosts():
    deeper = "https://news.insights.example.com/open-data"
    assert verify(blog_candidate(primary_url=deeper), {deeper: page(deeper, BLOG_PAGE)},
                  AUTH_CFG).confirmed
    sibling = "https://events.example.com/open-data"
    assert not verify(blog_candidate(primary_url=sibling), {sibling: page(sibling, BLOG_PAGE)},
                      AUTH_CFG).confirmed


BYLINE_CFG = load_config(
    "person: {names: [Pat Rivera, Patricia Rivera], identity_markers: [Northwind Legal],"
    " exclusion_markers: [Bluebird Advisors], near_chars: 200}\n"
    "sources: {byline_domains: [groupblog.example.com]}")
GROUP = "https://www.groupblog.example.com/2026/03/open-data"
GROUP_PAGE = ("Open Data in Practice. By Lee Park, Pat Rivera & Sam Ode on March 12, 2026. "
              + "charlie " * 30)


def group_candidate(**kw):
    return make_candidate(**{"kind": "authored_article", "primary_url": GROUP,
                             "supporting_urls": [], **kw})


def test_byline_site_confirms_alone_when_its_byline_names_the_person():
    for author in ("Lee Park, Pat Rivera, Sam Ode", "PATRICIA RIVERA"):
        v = verify(group_candidate(), {GROUP: page(GROUP, GROUP_PAGE, author=author)},
                   BYLINE_CFG)
        assert v.confirmed, (author, v.reasons)


def test_byline_site_needs_the_person_in_the_byline_not_just_on_the_page():
    # Named on the page (a sidebar, a co-author bio) but not in the byline.
    for author in ("", "Lee Park, Sam Ode", "Pat Riveras"):
        v = verify(group_candidate(), {GROUP: page(GROUP, GROUP_PAGE, author=author)},
                   BYLINE_CFG)
        assert not v.confirmed, author
        assert Problem("identity", GROUP, "no-identity-marker") in v.problems


def test_byline_site_still_needs_title_year_and_no_exclusion_and_stays_on_site():
    for text in (GROUP_PAGE.replace("Open Data in Practice", "Something Else"),
                 GROUP_PAGE.replace("2026", "2019"),
                 GROUP_PAGE.replace("Pat Rivera", "Pat Rivera of Bluebird Advisors")):
        assert not verify(group_candidate(), {GROUP: page(GROUP, text, author="Pat Rivera")},
                          BYLINE_CFG).confirmed
    moved = page(GROUP, GROUP_PAGE, final="https://elsewhere.example.org/x", author="Pat Rivera")
    assert not verify(group_candidate(), {GROUP: moved}, BYLINE_CFG).confirmed
    sibling = "https://events.example.com/open-data"
    assert not verify(group_candidate(primary_url=sibling),
                      {sibling: page(sibling, GROUP_PAGE, author="Pat Rivera")},
                      BYLINE_CFG).confirmed


def test_a_byline_off_a_byline_site_is_not_enough():
    v = verify(group_candidate(), {GROUP: page(GROUP, GROUP_PAGE, author="Pat Rivera")}, CFG)
    assert not v.confirmed

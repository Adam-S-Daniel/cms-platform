"""python3 -m media_discovery run --site-root DIR --repo OWNER/NAME --mode {email-only,live}

One discovery run: ask Claude for candidates, re-fetch and corroborate each,
open one Decap editorial-workflow PR per confirmed find (live mode) and email
one digest. See docs/MEDIA-DISCOVERY.md.

The repository and its Actions logs are public, so everything this prints is
a count or a fixed message: never a title, name, URL, quote or address. Those
go only into the PRs (written by safe_md) and the emailed digest.
"""

import argparse
import os
import sys
from datetime import date, datetime, timezone
from email.utils import getaddresses
from pathlib import Path
from urllib.parse import urlsplit

from . import llm
from .browser import BrowserSession
from .config import ConfigError, load_config
from .corroborate import Problem, effective_kind, source_notes, verify
from .dedupe import (POSSIBLE, POSSIBLE_MAX, SAME, candidate_item, describe_finding,
                     describe_site, finding_item, is_duplicate, load_existing, match,
                     site_item)
from .domains import normalize_url
from .fetch import fetch
from .github_api import GitHub, GitHubError
from .mailer import SMTPLoginError, send_digest
from .render import render_digest, render_entry, render_pr
from .results import build_finding, finding_id, merge_results, recheck_against_site

CONFIG_PATH = ".github/media-discovery.yml"
LABELS = ["decap-cms/pending_review", "media-discovery"]
SMTP_PORT = 587  # STARTTLS, as Fastmail's own client setups use
DEFAULT_SMTP_HOST = "smtp.fastmail.com"
MODES = ("email-only", "live")
DEFAULT_RESULTS_BRANCH = "persistent/media-search"
FINDINGS_PATH = "findings.json"
DECISIONS_PATH = "decisions.json"
RESULTS_COMMIT_MESSAGE = "Update media search results"
STALE_SHA_STATUSES = (409, 422)


def _single_address(value: str) -> str | None:
    """The one plain address in `value`, or None when it is not exactly one."""
    found = getaddresses([value])
    if len(found) != 1 or "," in value:
        return None
    address = found[0][1].strip()
    local, _, domain = address.partition("@")
    if not local or not domain or "@" in domain or any(c.isspace() for c in address):
        return None
    return address


def _is_owner_name(repo: str) -> bool:
    owner, _, name = repo.partition("/")
    return bool(owner and name and "/" not in name)


def _split(value: str | None) -> list[str]:
    return [p.strip() for p in (value or "").split(",") if p.strip()]


def _describe(exc: BaseException) -> str:
    """Exception class and HTTP status only: messages can quote a response."""
    status = getattr(exc, "status_code", None) or getattr(exc, "status", None)
    return f"{type(exc).__name__}, HTTP {status}" if status else type(exc).__name__


def _urls(candidate) -> set[str]:
    out = set()
    for url in [candidate.primary_url, *candidate.supporting_urls]:
        try:
            out.add(normalize_url(url))
        except ValueError:
            pass
    return out


def _site_label(admin_url: str, site_name: str) -> str:
    """The site's own host (jodidaniel.com) when the admin URL gives one, else its name."""
    host = urlsplit(admin_url).hostname or ""
    return host.removeprefix("www.") or site_name


BROWSER_STATUSES = frozenset({"403", "406", "429", "503"})


def browser_eligible(problems, pages) -> list[str]:
    """The sources worth a headless-browser retry: refused as a bot, showing no
    name (JavaScript-built text), or not matching the claim."""
    urls = []
    for p in problems:
        if p.url not in pages or p.url in urls:
            continue
        if ((p.code == "http-status" and p.detail in BROWSER_STATUSES)
                or (p.code == "identity" and p.detail == "no-name")
                or p.code == "no-match"):
            urls.append(p.url)
    return urls


class _LazyBrowser:
    """Starts the browser session on the first retry; fetch() is None without one."""

    def __init__(self, factory):
        self._factory, self._session = factory, None

    def fetch(self, url):
        if self._session is None:
            self._session = self._factory()
            self._session.__enter__()
        return self._session.fetch(url)

    def close(self):
        if self._session is not None:
            try:
                self._session.__exit__(None, None, None)
            except Exception:  # noqa: BLE001 - shutdown problems are not findings
                pass
            self._session = None


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(moment: datetime) -> str:
    return moment.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _valid_findings(doc) -> bool:
    return doc is None or (isinstance(doc, dict) and isinstance(doc.get("findings"), list))


class _Results:
    """The results file on the data branch: read before the run, merged and
    written after it. Built only by _open_results, so a run without a token or
    with an unreadable file has no _Results and works as before."""

    def __init__(self, client, repo, branch, prior, sha, decisions):
        self.client, self.repo, self.branch = client, repo, branch
        self.prior, self.sha, self.decisions = prior, sha, decisions
        self.skip_ids = set()
        self.touched = set()
        self.run_findings = []
        self.unrecorded = 0
        for f in (prior or {}).get("findings", []):
            if isinstance(f, dict) and isinstance(f.get("id"), str):
                if f.get("status") == "confirmed":
                    self.skip_ids.add(f["id"])
        decided = (decisions or {}).get("decisions") if isinstance(decisions, dict) else None
        if isinstance(decided, dict):
            self.skip_ids |= {k for k in decided if isinstance(k, str)}

    def _reread(self):
        self.prior, self.sha = self.client.read_json(self.repo, self.branch, FINDINGS_PATH)
        self.decisions, _ = self.client.read_json(self.repo, self.branch, DECISIONS_PATH)
        if not _valid_findings(self.prior) or (self.prior is None and self.sha):
            raise GitHubError(0, "GET /repos/{repo}/contents/{path}")

    def decision_of(self, fid):
        decided = (self.decisions or {}).get("decisions") if isinstance(self.decisions, dict) else None
        rec = decided.get(fid) if isinstance(decided, dict) else None
        return rec.get("decision") if isinstance(rec, dict) else None

    def prior_findings(self):
        return [f for f in (self.prior or {}).get("findings", [])
                if isinstance(f, dict) and isinstance(f.get("id"), str)]

    def publish(self, person: str, now: str, say, existing=()):
        """Merge this run into the file and write it. (findings that are new for
        the email, 1 when the file was written else 0). A refused write is a
        notice, never a failure: the digest still goes out."""
        if self.unrecorded:
            say(f"::notice::{self.unrecorded} find(s) could not be recorded and are left out "
                "of the results file and the email")
        branch_ready = False
        for attempt in range(2):
            doc, new = merge_results(self.prior, self.decisions, self.run_findings,
                                     now=now, person=person, touched=self.touched)
            recheck_against_site(doc, self.decisions, existing)
            try:
                if not branch_ready:
                    self.client.ensure_branch(self.repo, self.branch)
                    branch_ready = True
                self.client.write_json(self.repo, self.branch, FINDINGS_PATH, doc, self.sha,
                                       RESULTS_COMMIT_MESSAGE)
                return new, 1
            except GitHubError as exc:
                if attempt == 0 and exc.status in STALE_SHA_STATUSES:
                    try:  # someone wrote first: read what they wrote and merge again
                        self._reread()
                        continue
                    except GitHubError:
                        pass
                say("::notice::the results file could not be written; this run's finds are "
                    "not saved to it")
                return new, 0
        return new, 0  # pragma: no cover - the loop always returns


def _open_results(env, default_repo, github_factory, say):
    """The _Results for this run, or None (results disabled, with a notice when
    that is not just a missing token)."""
    token = env.get("MEDIA_DISCOVERY_RESULTS_TOKEN", "").strip()
    if not token:
        return None
    repo = env.get("MEDIA_DISCOVERY_RESULTS_REPO", "").strip() or default_repo
    branch = env.get("MEDIA_DISCOVERY_RESULTS_BRANCH", "").strip() or DEFAULT_RESULTS_BRANCH
    if not _is_owner_name(repo):
        say("::notice::MEDIA_DISCOVERY_RESULTS_REPO must be OWNER/NAME; continuing without "
            "the results file")
        return None
    try:
        client = github_factory(token)
        prior, sha = client.read_json(repo, branch, FINDINGS_PATH)
        decisions, _ = client.read_json(repo, branch, DECISIONS_PATH)
    except GitHubError as exc:
        say(f"::notice::earlier results could not be read (HTTP {exc.status}); continuing "
            "without the results file")
        return None
    if not _valid_findings(prior) or (prior is None and sha):
        # An existing file that could not be read is kept, never replaced: a
        # write would drop every earlier find and email them all again.
        say("::notice::the results file is not in the expected shape; continuing without it")
        return None
    return _Results(client, repo, branch, prior, sha, decisions)


def _parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="python3 -m media_discovery")
    sub = p.add_subparsers(dest="command", required=True)
    run = sub.add_parser("run", help="run one discovery pass")
    run.add_argument("--site-root", required=True, type=Path)
    run.add_argument("--repo", required=True, help="OWNER/NAME of the site repository")
    run.add_argument("--mode", required=True, choices=MODES)
    run.add_argument("--today", type=date.fromisoformat, help="YYYY-MM-DD (default: today)")
    run.add_argument("--no-email", action="store_true", help="do not send the digest")
    return p


def main(argv=None, *, env=None, client_factory=llm.default_client, fetcher=fetch,
         github_factory=GitHub, send=send_digest, out=None,
         browser_factory=BrowserSession, clock=_utc_now) -> int:
    args = _parser().parse_args(argv)
    env = os.environ if env is None else env
    out = out or sys.stdout

    def say(line: str) -> None:
        print(line, file=out, flush=True)

    if not _is_owner_name(args.repo):
        say("::error::--repo must be OWNER/NAME")
        return 2

    cfg_file = args.site_root / CONFIG_PATH
    if not cfg_file.is_file():
        say(f"::notice::media discovery is not configured for this site (no {CONFIG_PATH}); "
            "nothing to do")
        return 0
    try:
        cfg = load_config(cfg_file.read_text(encoding="utf-8"))
    except ConfigError as exc:
        say(f"::error::{CONFIG_PATH} is invalid: {exc}")
        return 1

    api_key = env.get("ANTHROPIC_API_KEY", "")
    if not api_key:
        say("::notice::media discovery is configured but ANTHROPIC_API_KEY is empty: add the "
            "MEDIA_DISCOVERY_ANTHROPIC_API_KEY repository secret (the caller passes it as "
            "anthropic_api_key); skipping this run")
        return 0

    today = args.today or date.today()
    mode = args.mode
    token = env.get("GITHUB_TOKEN", "")
    if mode == "live" and not token:
        say("::notice::live mode needs GITHUB_TOKEN (the PR-writing App token); "
            "running email-only")
        mode = "email-only"
    gh = github_factory(token) if token else None
    reviewers = _split(env.get("MEDIA_DISCOVERY_REVIEWERS"))
    admin_url = env.get("MEDIA_DISCOVERY_ADMIN_URL", "").strip()
    review_link = (admin_url.rstrip("/") + "/#/workflow" if admin_url
                   else f"https://github.com/{args.repo}/pulls?q=is%3Aopen+label%3Amedia-discovery")
    site_name = env.get("MEDIA_DISCOVERY_SITE_NAME", "").strip() or args.repo.partition("/")[2]

    existing = load_existing(args.site_root, cfg)
    if gh is None:
        say("::notice::no GITHUB_TOKEN: earlier discovery PRs are not checked for duplicates")
        prior = set()
    else:
        try:
            prior = gh.prior_pr_urls(args.repo)
        except GitHubError as exc:
            if mode == "live":
                say(f"::error::{exc}")
                return 1
            # Email-only writes nothing, so a token that cannot list PRs costs
            # at most a repeated line in the email, not a red weekly run.
            say(f"::notice::earlier discovery PRs could not be listed ({exc}); "
                "continuing without that duplicate check")
            prior = set()

    results = _open_results(env, args.repo, github_factory, say)

    try:
        candidates, notes = llm.find_candidates(cfg, existing, today, client_factory(api_key))
    except Exception as exc:  # noqa: BLE001 - reported without its message
        say(f"::error::the Claude API request failed ({_describe(exc)})")
        return 1
    for note in notes:
        if note in llm.OUTCOME_NOTES:
            say(f"::warning::{note}")
    dropped = sum(1 for n in notes if n not in llm.OUTCOME_NOTES)

    seen = set(prior)
    counts = dict(duplicates=0, confirmed=0, prs_opened=0, unconfirmed=0)
    repeats = 0
    browser_retries = browser_rescued = 0
    browser = _LazyBrowser(browser_factory)
    new_prs, would_open, unconfirmed = [], [], []
    failure = None
    reviewer_misses = 0
    notes = {}  # source URL -> SourceNote, for the digest
    possibles = {}  # finding id -> its possible_duplicates
    # What each candidate is compared with (dedupe.match): the site's items,
    # every finding already in the results file (decided or not) and every
    # earlier candidate of this run that got past this check.
    site_items = [(site_item(i), i) for i in existing]
    prior_items = [] if results is None else [
        (finding_item(f), f) for f in results.prior_findings()]
    run_items = []
    run_status = {}  # finding id -> "confirmed" | "unconfirmed", for this run's finds

    def compare(cand):
        """(SAME, the prior finding's id or None) when the candidate repeats an
        item that is decided or confirmed: drop it. Otherwise (weak, possible):
        `weak` is the description of an undecided, unconfirmed find it is the
        same as (verify it anyway: this one may confirm the mention), or None;
        `possible` is its possible_duplicates."""
        item, cid = candidate_item(cand), finding_id(cand.primary_url)
        possible = [describe_site(i) for s, i in site_items if match(item, s) == POSSIBLE]
        weak = None
        for other, f in prior_items:
            if f["id"] == cid:
                continue  # the same find again: merge_results refreshes it
            verdict = match(item, other)
            decision = results.decision_of(f["id"])
            if verdict == SAME:
                if decision or f.get("status") == "confirmed":
                    return SAME, f["id"]
                weak = weak or (describe_finding(f, None), f["id"])
            elif verdict == POSSIBLE:
                possible.append(describe_finding(f, decision))
        for other, f in run_items:
            if f["id"] == cid:
                continue
            verdict = match(item, other)
            if verdict == SAME:
                if run_status.get(f["id"]) == "confirmed":
                    return SAME, None
                weak = weak or (describe_finding(f, None), None)
            elif verdict == POSSIBLE:
                possible.append(describe_finding(f, None))
        if weak is not None:
            possible.insert(0, weak[0])
        return weak, possible[:POSSIBLE_MAX]

    def record(cand, kind, status, problems, entry, pages, verdict=None):
        run_status[finding_id(cand.primary_url)] = status
        try:
            found = source_notes(verdict, pages)
        except Exception:  # noqa: BLE001 - a find without notes is still listed
            found = {}
        notes.update(found)
        if results is None:
            return
        titles = {u: p.title for u, p in (pages or {}).items() if getattr(p, "title", "")}
        try:
            finding = build_finding(cand, kind, status, problems, entry, titles,
                                    cfg.person.names[0], found)
        except Exception:  # noqa: BLE001 - a find that cannot be recorded is not a failure
            results.unrecorded += 1
            return
        if possibles.get(finding["id"]):
            finding["possible_duplicates"] = possibles[finding["id"]]
        results.run_findings.append(finding)

    twin = {}  # the weak match of the candidate being checked (see compare)

    def reject(cand, kind, problems, entry, pages, verdict):
        if twin:
            # The same as a find already waiting to be double-checked, and this
            # one did not confirm it either (or confirmed but could not become
            # an entry): nothing new to list, the twin already is.
            counts["duplicates"] += 1
            run_status[finding_id(cand.primary_url)] = "unconfirmed"
            if twin["id"] is not None:
                results.touched.add(twin["id"])
            return
        unconfirmed.append((cand, problems))
        record(cand, kind, "unconfirmed", problems, entry, pages, verdict)

    def unconfirmed_entry(cand, kind):
        try:
            return render_entry(cand, kind, cfg)
        except Exception:  # noqa: BLE001 - no draft can be made for it; the file says so
            return None

    try:
        for cand in candidates:
            if results is not None and finding_id(cand.primary_url) in results.skip_ids:
                repeats += 1
                results.touched.add(finding_id(cand.primary_url))
                continue
            if is_duplicate(cand, existing, seen):
                counts["duplicates"] += 1
                continue
            weak, detail = compare(cand)
            if weak == SAME:
                counts["duplicates"] += 1
                if detail is not None:
                    results.touched.add(detail)
                continue
            twin.clear()
            if weak is not None:
                twin["id"] = weak[1]
            possibles[finding_id(cand.primary_url)] = detail
            run_items.append((candidate_item(cand), {
                "id": finding_id(cand.primary_url), "title": cand.title, "date": cand.date,
                "outlet": cand.outlet, "primary_url": cand.primary_url}))
            kind, final_pages, verdict = cand.kind, {}, None
            try:
                kind = effective_kind(cand, today)
                urls = list(dict.fromkeys([cand.primary_url, *cand.supporting_urls]))
                pages = {u: fetcher(u) for u in urls}
                final_pages = pages
                verdict = verify(cand, pages, cfg)
                if not verdict.confirmed:
                    retry = browser_eligible(verdict.problems, pages)
                    if retry:
                        browser_retries += 1
                        pages2, got = dict(pages), False
                        for u in retry:
                            fetched = browser.fetch(u)
                            if fetched is not None:
                                pages2[u], got = fetched, True
                        if got:
                            second = verify(cand, pages2, cfg)
                            verdict, final_pages = second, pages2
                            if second.confirmed:
                                browser_rescued += 1
                if not verdict.confirmed:
                    reject(cand, kind, verdict.problems, unconfirmed_entry(cand, kind),
                           final_pages, verdict)
                    continue
                try:
                    entry = render_entry(cand, kind, cfg)
                except ValueError as exc:
                    reject(cand, kind, [Problem("no-entry", detail=str(exc))], None,
                           final_pages, verdict)
                    continue
            except Exception:  # noqa: BLE001 - one bad candidate must not end the run; no text logged
                reject(cand, kind, [Problem("internal-error")], None, final_pages, verdict)
                continue
            seen |= _urls(cand)
            twin.clear()  # confirmed: listed (with the twin in possible_duplicates)
            counts["confirmed"] += 1
            if mode != "live":
                would_open.append(cand)
                record(cand, kind, "confirmed", [], entry, final_pages, verdict)
                continue
            title, body = render_pr(cand, kind, entry, verdict, review_link)
            try:
                opened = gh.open_entry_pr(args.repo, entry, title, body, LABELS, reviewers)
            except GitHubError as exc:
                failure = failure or str(exc)
                reject(cand, kind, [Problem("draft-failed", detail=str(exc.status))], entry,
                       final_pages, verdict)
                continue
            if opened is None:
                counts["duplicates"] += 1
                run_status[finding_id(cand.primary_url)] = "confirmed"  # its PR exists
                continue
            counts["prs_opened"] += 1
            reviewer_misses += not opened.reviewers_requested
            new_prs.append(cand)
            record(cand, kind, "confirmed", [], entry, final_pages, verdict)
    finally:
        browser.close()
    counts["unconfirmed"] = len(unconfirmed)

    results_written = 0
    if results is not None:
        # Only what the results file did not already hold is worth an email.
        now = _iso(clock())
        new_findings, results_written = results.publish(cfg.person.names[0], now, say,
                                                        existing)
        new_ids = {f["id"] for f in new_findings}

        def is_new(cand):
            return finding_id(cand.primary_url) in new_ids
        new_prs = [c for c in new_prs if is_new(c)]
        would_open = [c for c in would_open if is_new(c)]
        unconfirmed = [(c, p) for c, p in unconfirmed if is_new(c)]

    say(f"media-discovery: mode={mode} candidates={len(candidates)} dropped={dropped} "
        + " ".join(f"{k}={v}" for k, v in counts.items())
        + f" browser_retries={browser_retries} browser_rescued={browser_rescued}"
        + f" repeats={repeats} results_written={results_written}")
    if reviewer_misses:
        say(f"::warning::{reviewer_misses} pull request(s) opened without the requested reviewers "
            "(check MEDIA_DISCOVERY_REVIEWERS: each must be a collaborator)")

    digest = render_digest(_site_label(admin_url, site_name), cfg.person.names[0], new_prs,
                           unconfirmed, would_open, review_link=admin_url and review_link,
                           preview=mode != "live", notes=notes,
                           possible={c.primary_url: possibles.get(finding_id(c.primary_url))
                                     for c in [*new_prs, *would_open, *(c for c, _ in unconfirmed)]
                                     if possibles.get(finding_id(c.primary_url))},
                           page_link=(admin_url.rstrip("/") + "/media-search.html"
                                      if admin_url and results_written
                                      and results.repo.lower() == args.repo.lower() else ""))
    if digest is None:
        say("media-discovery: nothing new; no email")
    elif args.no_email:
        say("media-discovery: --no-email set; digest not sent")
    else:
        knobs = {"MEDIA_DISCOVERY_SMTP_USER": env.get("MEDIA_DISCOVERY_SMTP_USER", ""),
                 "MEDIA_DISCOVERY_SMTP_PASSWORD": env.get("MEDIA_DISCOVERY_SMTP_PASSWORD", ""),
                 "MEDIA_DISCOVERY_MAIL_TO": env.get("MEDIA_DISCOVERY_MAIL_TO", "")}
        missing = [k for k, v in knobs.items() if not v.strip()]
        recipients = _split(knobs["MEDIA_DISCOVERY_MAIL_TO"])
        if missing or not recipients:
            say("::notice::digest not emailed: set " + ", ".join(missing or
                ["MEDIA_DISCOVERY_MAIL_TO"]) + " (repository secrets)")
        else:
            smtp_user = knobs["MEDIA_DISCOVERY_SMTP_USER"].strip()
            mail_from = smtp_user
            requested_from = env.get("MEDIA_DISCOVERY_MAIL_FROM", "").strip()
            if requested_from:
                valid_from = _single_address(requested_from)
                if valid_from:
                    mail_from = valid_from
                else:
                    say("::warning::MEDIA_DISCOVERY_MAIL_FROM is not a single email address; "
                        "sending from the SMTP login")
            try:
                send(*digest, host=env.get("MEDIA_DISCOVERY_SMTP_HOST", "").strip()
                     or DEFAULT_SMTP_HOST, port=SMTP_PORT,
                     user=smtp_user,
                     password=knobs["MEDIA_DISCOVERY_SMTP_PASSWORD"],
                     mail_from=mail_from, mail_to=recipients)
            except SMTPLoginError as exc:
                # The mailer has already redacted addresses and credentials.
                for line in exc.lines:
                    say(f"media-discovery: smtp {line}")
                say("::error::sending the digest failed (SMTPLoginError: the server refused "
                    "the login; its replies are above)")
                return 1
            except Exception as exc:  # noqa: BLE001 - SMTP errors can quote addresses
                say(f"::error::sending the digest failed ({_describe(exc)})")
                return 1
            say(f"media-discovery: digest emailed to {len(recipients)} recipient(s)")

    if failure:
        say(f"::error::{failure}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

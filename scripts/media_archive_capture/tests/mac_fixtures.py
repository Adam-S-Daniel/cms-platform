"""Shared fakes: no network, no browser, no AWS, no clock."""

from __future__ import annotations

from media_discovery.config import PersonConfig

from media_archive_capture.capture import Raw

PERSON = PersonConfig(names=("Pat Rivera", "Patricia Rivera"), identity_markers=("Northwind",))

FILLER = ("The panel spent most of the hour on how hospitals share records with apps that "
          "patients choose, and what a reasonable consent screen should say. ")


def article(extra: str = "", repeat: int = 12) -> str:
    """Enough body text to pass the length check, naming nobody."""
    return extra + " " + FILLER * repeat


def make_pdf(text: str) -> bytes:
    """A one-page PDF whose content stream draws `text` (ASCII, no parentheses)."""
    stream = f"BT /F1 12 Tf 72 720 Td ({text}) Tj ET".encode()
    objs = [b"<< /Type /Catalog /Pages 2 0 R >>",
            b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
            b"/Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
            b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream",
            b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
    out, offsets = bytearray(b"%PDF-1.4\n"), []
    for i, body in enumerate(objs, 1):
        offsets.append(len(out))
        out += b"%d 0 obj\n" % i + body + b"\nendobj\n"
    xref = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1)
    out += b"".join(b"%010d 00000 n \n" % o for o in offsets)
    out += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, xref)
    return bytes(out)


class FakeFetch:
    """URL (or URL prefix ending in '*') -> Raw. Unknown URLs answer status 0."""

    def __init__(self, routes: dict):
        self.routes = routes
        self.calls: list[str] = []

    def __call__(self, url, max_bytes=None):
        self.calls.append(url)
        if url in self.routes:
            return self.routes[url]
        for key, value in self.routes.items():
            if key.endswith("*") and url.startswith(key[:-1]):
                return value
        return Raw(0)


class FakePage:
    """`lose_block_in`: placements whose print loses the provenance block, the
    way a print stylesheet that shows only the article hides one put at the
    top of body."""

    def __init__(self, status: int, text: str, pdf_text: str | None = None, pdf_bytes=None,
                 lose_block_in=()):
        self.status = status
        self.text = text
        self._pdf_text = pdf_text
        self._pdf_bytes = pdf_bytes
        self._lose = set(lose_block_in)
        self.printed_with = None
        self.placements: list[str] = []
        self.closed = False

    def pdf(self, lines, where="content"):
        self.printed_with = list(lines)
        self.placements.append(where)
        if self._pdf_bytes is not None:
            return self._pdf_bytes
        body = self._pdf_text if self._pdf_text is not None else self.text
        head = "" if where in self._lose else " ".join(lines) + " "
        return make_pdf(head + body)

    def close(self):
        self.closed = True


class FakePrinter:
    """URL (or prefix ending in '*') -> FakePage; None means the browser
    cannot start (open raises BrowserUnavailable, like the real Printer)."""

    def __init__(self, routes: dict | None):
        self.routes = routes
        self.opened: list[str] = []
        self.pages: list[FakePage] = []

    def open(self, url):
        self.opened.append(url)
        if self.routes is None:
            from media_archive_capture.capture import BrowserUnavailable
            raise BrowserUnavailable("no browser")
        page = self.routes.get(url)
        if page is None:
            for key, value in self.routes.items():
                if key.endswith("*") and url.startswith(key[:-1]):
                    page = value
        page = page or FakePage(0, "")
        self.pages.append(page)
        return page


class ClientError(Exception):
    """Shaped like botocore's ClientError: only `response` is read."""

    def __init__(self, code: str, status: int):
        super().__init__(code)
        self.response = {"Error": {"Code": code}, "ResponseMetadata": {"HTTPStatusCode": status}}


class FakeS3:
    def __init__(self, taken=(), fail: Exception | None = None):
        self.objects: dict[str, bytes] = {k: b"old" for k in taken}
        self.fail = fail
        self.calls: list[dict] = []

    def put_object(self, **kw):
        self.calls.append(kw)
        if self.fail is not None:
            raise self.fail
        if kw.get("IfNoneMatch") != "*":
            raise AssertionError("every put must send If-None-Match: *")
        if kw["Key"] in self.objects:
            raise ClientError("PreconditionFailed", 412)
        self.objects[kw["Key"]] = kw["Body"]


from media_discovery.github_api import GitHubError  # noqa: E402


class FakeGitHub:
    """read_json / write_json / ensure_branch plus the issue calls, in memory."""

    def __init__(self, status_doc=None, sha=None, issues=None, drop_labels=False,
                 refuse_labeling=False):
        # drop_labels: a create silently ignores `labels`, as GitHub does when the
        # caller may not set them. refuse_labeling: the separate labels call is a 403.
        self.drop_labels = drop_labels
        self.refuse_labeling = refuse_labeling
        self.next_number = 7
        self.comments: list[tuple[int, str]] = []
        self.closed: list[dict] = []
        self.files = {}
        if status_doc is not None or sha is not None:
            self.files[("persistent/media-archive", "capture-status.json")] = (status_doc, sha or "s1")
        self.writes: list[dict] = []
        self.branches: list[str] = []
        self.issues = issues if issues is not None else []
        self.calls: list[tuple] = []
        self.fail_write = None

    def read_json(self, repo, branch, path):
        return self.files.get((branch, path), (None, None))

    def write_json(self, repo, branch, path, data, sha, message):
        if self.fail_write:
            raise self.fail_write
        current = self.files.get((branch, path), (None, None))[1]
        if sha != current:
            # GitHub answers a stale blob sha with 409.
            from media_discovery.github_api import GitHubError
            raise GitHubError(409, "PUT /repos/{repo}/contents/{path}")
        new_sha = f"s{len(self.writes) + 2}"
        self.writes.append({"branch": branch, "path": path, "data": data, "sha": sha,
                            "message": message})
        self.files[(branch, path)] = (data, new_sha)
        return new_sha

    def ensure_branch(self, repo, branch):
        self.branches.append(branch)
        return False

    @staticmethod
    def _repo(repo):
        return repo

    def _call(self, method, path, endpoint, payload=None, ok=(200, 201), accept=None):
        self.calls.append((method, path, payload))
        if method == "GET" and "/issues?" in path:
            query = dict(p.split("=", 1) for p in path.split("?", 1)[1].split("&"))
            if "labels" in query:
                raise AssertionError("the issue lookup must not filter by label")
            per, page = int(query.get("per_page", 30)), int(query.get("page", 1))
            return 200, [dict(i) for i in self.issues][(page - 1) * per:page * per]
        if method == "POST" and path.endswith("/issues"):
            number = self.next_number
            self.next_number += 1
            kept = [] if self.drop_labels else [{"name": n} for n in payload.get("labels", [])]
            self.issues.append({"number": number, "body": payload["body"], "state": "open",
                                "labels": kept})
            return 201, {"number": number, "labels": list(kept)}
        if method == "POST" and path.endswith("/labels") and "/issues/" in path:
            if self.refuse_labeling:
                raise GitHubError(403, endpoint)
            number = int(path.split("/issues/")[1].split("/")[0])
            for issue in self.issues:
                if issue["number"] == number:
                    issue["labels"] = [{"name": n} for n in payload["labels"]]
            return 200, []
        if method == "POST" and path.endswith("/comments"):
            number = int(path.split("/issues/")[1].split("/")[0])
            self.comments.append((number, payload["body"]))
            return 201, {}
        if method == "PATCH":
            number = int(path.rsplit("/", 1)[1])
            for issue in self.issues:
                if issue["number"] == number:
                    issue.update(payload)
                    if payload.get("state") == "closed":
                        self.closed.append(dict(issue))
            self.issues[:] = [i for i in self.issues if i.get("state", "open") == "open"]
            return 200, {}
        return 201, {}


class Clock:
    """A fake monotonic clock; `sleep` only moves it forward."""

    def __init__(self, step: float = 0.0):
        self.now = 0.0
        self.step = step
        self.slept: list[float] = []

    def __call__(self):
        self.now += self.step
        return self.now

    def sleep(self, seconds: float) -> None:
        self.slept.append(seconds)
        self.now += seconds


def fake_gate(clock: Clock | None = None):
    """A real ArchiveGate on a fake clock: it spaces and backs off without
    sleeping."""
    from media_archive_capture.capture import ArchiveGate
    clock = clock or Clock()
    return ArchiveGate(clock=clock, sleep=clock.sleep)

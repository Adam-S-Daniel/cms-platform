// @lane: local — pure-Node unit test for theme/admin/media-search.js (vm sandbox, fake fetch, no network).
const { test, expect } = require("./base");
const { readAdmin, runInSandbox } = require("./test-support");
const fs = require("node:fs");
const path = require("node:path");


function load(extraWindow = {}) {
  const sandbox = {
    window: { CMS_REPO: "owner/site", CMS_PRODUCTION_BRANCH: "main", ...extraWindow },
    URL,
    TextEncoder,
    TextDecoder,
    btoa,
    atob,
    encodeURIComponent,
    decodeURIComponent,
    Uint8Array,
    Promise,
    JSON,
  };
  runInSandbox(readAdmin("media-search.js"), sandbox);
  return sandbox.window.MediaSearch;
}
const MS = load();
const plain = (v) => JSON.parse(JSON.stringify(v));
const rejection = async (promise) => {
  try {
    await promise;
  } catch (e) {
    return e;
  }
  throw new Error("expected a rejection");
};
const b64 = (s) => Buffer.from(s, "utf8").toString("base64");

const FINDING = {
  id: "f1",
  status: "confirmed",
  kind: "past_talk",
  title: "Health Policy Academy",
  outlet: "Alliance",
  date: "2026-03-24",
  end_date: null,
  primary_url: "https://www.example.com/a/?utm_source=x",
  other_urls: ["https://example.net/b", "javascript:alert(1)"],
  reasons: [],
  entry: {
    collection: "media",
    slug: "1-health-policy-academy",
    path: "_media/1-health-policy-academy.md",
    content: '---\ntitle: "Café"\n---\n',
  },
};

test.describe("media-search: dates", () => {
  test("formats full dates, months, ranges and timestamps", () => {
    expect(MS.formatDate("2026-03-24")).toBe("March 24, 2026");
    expect(MS.formatDate("2026-03")).toBe("March 2026");
    expect(MS.formatDate("2026-13-01")).toBe("");
    expect(MS.formatDate("soon")).toBe("");
    expect(MS.formatDate(null)).toBe("");
    expect(MS.formatDateRange("2026-03-24", "2026-03-26")).toBe("March 24 – 26, 2026");
    expect(MS.formatDateRange("2026-03-24", "2026-04-02")).toBe("March 24 – April 2, 2026");
    expect(MS.formatDateRange("2026-03-24", null)).toBe("March 24, 2026");
    expect(MS.formatTimestamp("2026-11-10T13:00:00Z")).toBe("November 10, 2026");
    expect(MS.formatTimestamp("")).toBe("");
  });
});

test.describe("media-search: safe links", () => {
  test("only http and https links survive", () => {
    expect(MS.safeUrl("https://example.com/a b")).toBe("https://example.com/a%20b");
    expect(MS.safeUrl("http://example.com")).toBe("http://example.com/");
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "//example.com", "example.com", "", null, "ftp://x.org", " JaVaScRiPt:1"]) {
      expect(MS.safeUrl(bad), String(bad)).toBeNull();
    }
  });
});

test.describe("media-search: what each page says", () => {
  const F = {
    primary_url: "https://www.example.com/talk",
    sources: [
      { url: "https://www.example.com/talk", author: "Sam  Writer", excerpt: "\u2026Pat Rivera of Northwind Legal\u2026" },
      { url: "https://news.example.org/recap", excerpt: "Pat Rivera, Northwind Legal" },
      { url: "javascript:alert(1)", author: "<img src=x onerror=alert(1)>" },
      { url: "https://empty.example.net/", author: "", excerpt: "   " },
    ],
  };

  test("lists each page with an author or a passage, main page first, links only http(s)", () => {
    expect(plain(MS.sourceNotes(F))).toEqual([
      { href: "https://www.example.com/talk", site: "example.com", main: true, author: "Sam Writer",
        excerpt: "\u2026Pat Rivera of Northwind Legal\u2026" },
      { href: "https://news.example.org/recap", site: "news.example.org", main: false, author: "",
        excerpt: "Pat Rivera, Northwind Legal" },
      // Untrusted text is kept as text (the page prints it with textContent); no link.
      { href: null, site: "", main: false, author: "<img src=x onerror=alert(1)>", excerpt: "" },
    ]);
  });

  test("caps long text and tolerates an older finding without sources", () => {
    const long = MS.sourceNotes({ sources: [{ url: "https://a.example.com/", excerpt: "w".repeat(900), author: "a".repeat(300) }] })[0];
    expect(long.excerpt.length).toBe(400);
    expect(long.author.length).toBe(120);
    expect(long.excerpt.endsWith("\u2026")).toBe(true);
    expect(plain(MS.sourceNotes({}))).toEqual([]);
    expect(plain(MS.sourceNotes({ sources: "nope" }))).toEqual([]);
    expect(plain(MS.sourceNotes(null))).toEqual([]);
  });
});

test.describe("media-search: grouping and decisions", () => {
  const mk = (id, status, date, title) => ({ id, status, date, title: title || id, kind: "press" });
  const findings = [
    mk("a", "unconfirmed", "2026-06-01"),
    mk("b", "confirmed", "2026-01-01"),
    mk("c", "confirmed", "2026-03"),
    mk("d", "unconfirmed", "2026-07-01"),
    mk("e", "confirmed", "2026-02-01"),
    mk("f", "confirmed", "2026-02-02"),
  ];
  const doc = {
    version: 1,
    decisions: {
      e: { decision: "skipped", at: "2026-11-01T10:00:00Z", by: "jodi" },
      f: { decision: "added", at: "2026-11-02T10:00:00Z", by: "jodi", draft: { number: 5, branch: "cms/media/x" } },
      gone: { decision: "skipped", at: "2026-11-03T10:00:00Z", by: "jodi" },
      weird: { decision: "maybe" },
    },
  };

  test("undecided first: ready-to-add before worth-a-look, newest first", () => {
    const g = MS.groupFindings(findings, doc);
    expect(g.fresh.map((f) => f.id)).toEqual(["c", "b", "d", "a"]);
    expect(g.added.map((i) => i.finding.id)).toEqual(["f"]);
    expect(g.skipped.map((i) => i.finding.id)).toEqual(["e"]);
  });

  test("handles missing data", () => {
    expect(plain(MS.groupFindings(undefined, null))).toEqual({ fresh: [], added: [], skipped: [], already: [] });
  });

  test("merging and undoing never mutate the input", () => {
    const before = JSON.stringify(doc);
    const merged = MS.mergeDecision(doc, "a", { decision: "skipped", at: "t", by: "j" });
    expect(merged.decisions.a.decision).toBe("skipped");
    expect(merged.decisions.e.decision).toBe("skipped");
    expect(merged.decisions.weird).toBeUndefined();
    expect(merged.version).toBe(1);
    const undone = MS.removeDecision(merged, "a");
    expect(undone.decisions.a).toBeUndefined();
    expect(JSON.stringify(doc)).toBe(before);
    expect(plain(MS.mergeDecision(null, "x", { decision: "added" }))).toEqual({
      version: 1,
      decisions: { x: { decision: "added" } },
    });
  });
});

test.describe("media-search: the match rule matches dedupe.py match", () => {
  const cases = JSON.parse(fs.readFileSync(
    path.join(__dirname, "..", "scripts", "media_discovery", "tests", "match_cases.json"), "utf8")).cases;
  const item = (x) => MS.matchItem(x.primary, x.others, x.title, x.date, x.outlet);
  test("the shared cases file is there", () => expect(cases.length).toBeGreaterThan(10));
  for (const c of cases) {
    test(c.name, () => expect(MS.matchItems(item(c.a), item(c.b))).toBe(c.expect));
  }
});

// The three findings one keynote became in 2026-12 (example hosts), and the
// two finds of one Second Opinion talk.
const AUA = {
  agenda: "https://example.org/uploads/2026/03/sau-aua-agenda.pdf",
  speaker: "https://example.org/uploads/2026/07/0850_speaker.pdf",
  events: "https://www.example.com/en/events/aua-annual-meeting-2026.html",
};
const aua = (id, title, primary, others) => ({
  id, status: "unconfirmed", kind: "past_talk", title, outlet: "Society of Academic Urologists",
  date: "2026-05-14", primary_url: primary, other_urls: others, reasons: [],
  entry: { collection: "media", slug: id, path: "_media/" + id + ".md", content: "---\ntitle: \"x\"\n---\n" },
});
const AUA_FINDINGS = [
  aua("8c22bf569a5d32e3", "2026 SAU at AUA", AUA.agenda, [AUA.events, AUA.speaker]),
  aua("3be489d57e1cf61f", "American Urological Association Annual Meeting 2026", AUA.speaker, [AUA.events]),
  aua("1b25fedd3fe117b9", "American Urological Association Annual Meeting 2026", AUA.events, [AUA.speaker]),
];
const ADDED = (at) => ({ decision: "added", at, by: "jodi", kind: "past_talk", live: true });

test.describe("media-search: the same mention twice", () => {
  test("with two of the keynote's finds added, the third is not New but Same as a find you added", () => {
    const doc = { version: 1, decisions: { "8c22bf569a5d32e3": ADDED("2026-12-04T17:16:50Z"), "3be489d57e1cf61f": ADDED("2026-12-04T17:17:16Z") } };
    const g = MS.groupFindings(AUA_FINDINGS, doc);
    expect(g.fresh.map((f) => f.id)).toEqual([]);
    expect(g.already.map((i) => i.finding.id)).toEqual(["1b25fedd3fe117b9"]);
    const have = g.already[0].already;
    expect(have.why).toBe("added");
    expect(have.title).toBe("2026 SAU at AUA");
    expect(have.href).toBe("/admin/#/collections/media/entries/8c22bf569a5d32e3");
    expect(have.external).toBe(false);
  });

  test("a find first seen after a skipped twin is not New and links that find's page", () => {
    const doc = { version: 1, decisions: { "3be489d57e1cf61f": { decision: "skipped", at: "2026-12-01T10:00:00Z", by: "j" } } };
    const later = { ...AUA_FINDINGS[2], first_seen: "2026-12-07T00:00:00Z" };
    const g = MS.groupFindings([AUA_FINDINGS[1], later], doc);
    expect(g.already[0].already).toEqual(expect.objectContaining({ why: "skipped", href: AUA.speaker, external: true }));
  });

  test("skipping one of two twins listed together keeps the other in New, with its note", () => {
    const a = { ...AUA_FINDINGS[1], first_seen: "2026-12-01T00:00:00Z" };
    const b = { ...AUA_FINDINGS[2], first_seen: "2026-12-01T00:00:00Z" };
    expect(MS.groupFindings([a, b], null).fresh.length).toBe(2);
    const doc = { version: 1, decisions: { [a.id]: { decision: "skipped", at: "2026-12-04T17:00:00Z", by: "j" } } };
    const g = MS.groupFindings([a, b], doc);
    expect(g.fresh.map((f) => f.id)).toEqual([b.id]);
    expect(g.already).toEqual([]);
    expect(MS.duplicateNotes(b, [a, b], doc).map((n) => n.title)).toEqual([a.title]);
    // No first_seen (an older file): a skip never hides a twin.
    expect(MS.groupFindings([AUA_FINDINGS[1], AUA_FINDINGS[2]], doc).fresh.length).toBe(1);
  });

  test("duplicate_of (on the site) takes it out of New and links the website editor entry", () => {
    const f = { ...AUA_FINDINGS[2], duplicate_of: { where: "site", title: "On the site", url: AUA.speaker, path: "_media/aua.md", collection: "media", slug: "aua" } };
    const g = MS.groupFindings([f], null);
    expect(g.fresh).toEqual([]);
    expect(plain(g.already[0].already)).toEqual({ why: "site", title: "On the site", href: "/admin/#/collections/media/entries/aua", external: false });
    const bad = { ...f, duplicate_of: { where: "site", title: "x", url: "javascript:alert(1)" } };
    expect(MS.groupFindings([bad], null).already[0].already.href).toBeNull();
  });

  test("two undecided finds of one keynote stay New, each noting the other", () => {
    const g = MS.groupFindings(AUA_FINDINGS.slice(1), null);
    expect(g.fresh.length).toBe(2);
    const notes = MS.duplicateNotes(AUA_FINDINGS[2], AUA_FINDINGS.slice(1), null);
    expect(plain(notes)).toEqual([{ title: "American Urological Association Annual Meeting 2026", href: AUA.speaker, external: true }]);
  });

  test("a possible match with an added find links its added entry; the search's notes follow", () => {
    const talk = {
      id: "so1", status: "confirmed", kind: "past_talk", title: "Privacy AI and the Future of HIPAA",
      outlet: "Second Opinion Media", date: "2026-06-03", primary_url: "https://www.example.net/privacy", other_urls: [],
      entry: { collection: "media", slug: "privacy", path: "_media/privacy.md", content: "---\ntitle: \"x\"\n---\n" },
    };
    const pod = {
      id: "so2", status: "unconfirmed", kind: "podcast", title: "Privacy, AI & the future of HIPAA with the former founding director of ONC",
      outlet: "Second Opinion Media", date: "2026-06-03", primary_url: "https://stream.example.com/watch/abc", other_urls: [],
      possible_duplicates: [
        { where: "site", title: "Site item", url: "https://example.com/s", path: "_media/site-item.md", collection: "media", slug: "site-item" },
        { where: "finding", title: "Gone", url: "javascript:alert(1)", id: "zz", decision: null },
        { where: "site", title: "Hidden one", url: "https://example.com/h" },
        { where: "site", title: "A fourth" },
      ],
    };
    const doc = { version: 1, decisions: { so1: ADDED("t") } };
    const g = MS.groupFindings([talk, pod], doc);
    expect(g.fresh.map((f) => f.id)).toEqual(["so2"]);
    expect(plain(MS.duplicateNotes(pod, [talk, pod], doc))).toEqual([
      { title: "Privacy AI and the Future of HIPAA", href: "/admin/#/collections/media/entries/privacy", external: false },
      { title: "Site item", href: "/admin/#/collections/media/entries/site-item", external: false },
      { title: "Gone", href: null, external: true },
    ]);
  });

  test("no match, no note; junk possible_duplicates are ignored", () => {
    const f = { ...AUA_FINDINGS[0], possible_duplicates: [null, "x", 3] };
    expect(plain(MS.duplicateNotes(f, [f], null))).toEqual([]);
  });
});

test.describe("media-search: URL normalization matches normalize_url in domains.py", () => {
  // Expected values were produced by scripts/media_discovery/domains.py.
  const cases = [
    ["https://WWW.Example.com:443/a/b/?utm_x=1&b=2&a=3&fbclid=z#frag", "https://example.com/a/b?a=3&b=2"],
    ["http://example.com:8080", "http://example.com:8080/"],
    ["https://example.com/Café é/x%20y/?q=a+b&q=a%26c&z", "https://example.com/Caf%C3%A9%20%C3%A9/x%20y?q=a+b&q=a%26c&z="],
    ["https://user:pw@news.example.org./p//", "https://news.example.org/p"],
    ["http://example.com/a?x", "http://example.com/a?x="],
    ["https://example.com/p?a=1&a=0&A=2", "https://example.com/p?A=2&a=0&a=1"],
  ];
  for (const [input, expected] of cases) {
    test(input, () => expect(MS.normalizeUrl(input)).toBe(expected));
  }
  test("refuses non-http(s)", () => {
    expect(() => MS.normalizeUrl("javascript:alert(1)")).toThrow();
    expect(() => MS.normalizeUrl("ftp://example.com/")).toThrow();
  });
});

test.describe("media-search: draft payloads mirror open_entry_pr and render_pr", () => {
  const r = MS.buildDraftRequests(FINDING, FINDING.entry, "main", "abc123", "https://site.test/admin/#/x", true);

  test("branch, ref and file", () => {
    expect(r.branch).toBe("cms/media/1-health-policy-academy");
    expect(plain(r.ref)).toEqual({ ref: "refs/heads/cms/media/1-health-policy-academy", sha: "abc123" });
    expect(r.file.branch).toBe(r.branch);
    expect(r.file.message).toBe("Create Media “1-health-policy-academy”");
    expect(Buffer.from(r.file.content, "base64").toString("utf8")).toBe(FINDING.entry.content);
  });

  test("pull request title, base, labels and marker first", () => {
    expect(r.pull.title).toBe("Create Media “1-health-policy-academy”");
    expect(r.pull.head).toBe(r.branch);
    expect(r.pull.base).toBe("main");
    expect(plain(r.labels)).toEqual({ labels: ["decap-cms/pending_publish", "cms/ready", "media-discovery"] });
    expect(r.pull.body.split("\n")[0]).toBe("<!-- media-discovery:v1 url=https://example.com/a -->");
    expect(r.pull.body.startsWith("<!-- media-discovery:v1 url=")).toBe(true);
    expect(r.pull.body).toContain("## TLDR");
    expect(r.pull.body).not.toContain("javascript:");
    expect(r.pull.body).toContain("<https://example.net/b>");
    expect(r.pull.body).toContain("It is added and shown on the site.");
    const hidden = MS.buildDraftRequests(FINDING, FINDING.entry, "main", "abc123", "https://site.test/admin/#/x", false);
    expect(hidden.pull.body).toContain("added but kept hidden, with the Hidden switch on");
  });

  test("events get the Events title and editor path", () => {
    const e = { collection: "events", slug: "2026-05-01-x", path: "_events/x.md", content: "" };
    expect(MS.draftTitle(e)).toBe("Create Events “2026-05-01-x”");
    expect(MS.editorEntryPath(e)).toBe("/admin/#/collections/events/entries/2026-05-01-x");
  });

  test("untrusted text cannot start markup, mentions or references", () => {
    const out = MS.safeMd("<img src=x> @bob #12 [a](http://e.com) **x**\nline");
    expect(out).not.toMatch(/(^|[^\\])[<>\[\]*]/);
    expect(out).toContain("@⁠bob");
    expect(out).toContain("#⁠12");
    expect(out).not.toContain("\n");
  });
});

test.describe("media-search: sign-in token", () => {
  test("reads decap-cms-user and tolerates junk", () => {
    const store = (v) => ({ getItem: () => v });
    expect(MS.readToken(store(JSON.stringify({ token: "t0k" })))).toBe("t0k");
    expect(MS.readToken(store("not json"))).toBe("");
    expect(MS.readToken(store(null))).toBe("");
    expect(MS.readToken(store(JSON.stringify({ token: 5 })))).toBe("");
    expect(MS.readToken(null)).toBe("");
  });
});

// A tiny GitHub: files per path, refs, pulls; scripted failures by key.
function fakeGitHub(opts = {}) {
  const files = new Map(Object.entries(opts.files || {}));
  const calls = [];
  const shas = new Map();
  let n = 1;
  const refs = new Set(opts.refs || []);
  const failOnce = new Set(opts.failOnce || []);
  const res = (status, body) => ({
    status,
    ok: status < 300,
    json: async () => body,
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
  });
  const fetch = async (url, init) => {
    const u = new URL(url);
    const key = `${init.method} ${u.pathname.replace("/repos/owner/site", "")}`;
    calls.push({ key, init, search: u.search });
    expect(init.headers.Authorization).toBe("token T");
    expect(init.cache).toBe("no-store");
    const body = init.body ? JSON.parse(init.body) : null;
    if (failOnce.delete(key)) return res(422, {});
    if (key === "GET /user") return res(200, { login: "jodi" });
    if (key.startsWith("GET /contents/")) {
      const p = decodeURIComponent(u.pathname.split("/contents/")[1]);
      const site = opts.site || {};
      const inDir = Object.keys(site).filter((f) => f.startsWith(p + "/"));
      if (inDir.length) {
        return res(200, inDir.map((f) => ({ type: "file", name: f.split("/").pop(), path: f, sha: "blob:" + f })));
      }
      if (!files.has(p)) return res(404, {});
      return res(200, { encoding: "base64", content: b64(files.get(p)), sha: "sha-" + (shas.get(p) || 0) });
    }
    if (key.startsWith("PUT /contents/")) {
      const p = decodeURIComponent(u.pathname.split("/contents/")[1]);
      if (p === "decisions.json") {
        const have = files.has(p);
        if (have && body.sha !== "sha-" + (shas.get(p) || 0)) return res(409, {});
        if (!have && body.sha) return res(422, {});
        files.set(p, Buffer.from(body.content, "base64").toString("utf8"));
        shas.set(p, (shas.get(p) || 0) + 1);
        return res(200, {});
      }
      return res(500, {});
    }
    if (key === "GET /git/ref/heads/main") return res(200, { object: { sha: "headsha" } });
    if (key.startsWith("GET /git/ref/heads/")) {
      return res(refs.has("refs/heads/" + decodeURIComponent(key.slice("GET /git/ref/heads/".length))) ? 200 : 404, {});
    }
    if (key.startsWith("GET /git/blobs/")) {
      const f = decodeURIComponent(key.slice("GET /git/blobs/".length)).replace(/^blob:/, "");
      return res(200, { encoding: "base64", content: b64(opts.site[f]) });
    }
    if (key === "GET /git/commits/headsha") return res(200, { tree: { sha: "basetree" } });
    if (key === "POST /git/trees") return res(201, { sha: "newtree" });
    if (key === "POST /git/commits") return res(201, { sha: "newcommit" });
    if (key === "POST /git/refs") {
      if (refs.has(body.ref)) return res(422, {});
      refs.add(body.ref);
      return res(201, {});
    }
    if (key === "GET /pulls") return res(200, opts.existingPull ? [{ number: 9 }] : []);
    if (key === "POST /pulls") return res(201, { number: 42 + n++ });
    if (key.startsWith("POST /issues/")) return res(200, []);
    if (key.startsWith("DELETE /git/refs/")) return res(204, null);
    return res(500, {});
  };
  return { fetch, calls, files, shas };
}

const apiFor = (gh, ms = MS) =>
  ms.createApi({ fetch: gh.fetch, token: "T", adminOrigin: "https://site.test", productionBranch: "main" });
const keys = (gh) => gh.calls.map((c) => c.key);

test.describe("media-search: GitHub flow with a fake fetch", () => {
  test("reads findings from the data branch (decoding UTF-8)", async () => {
    const gh = fakeGitHub({ files: { "findings.json": JSON.stringify({ version: 1, searched_at: "2026-11-10T13:00:00Z", findings: [{ id: "x", title: "Café" }] }) } });
    const got = await apiFor(gh).readFindings();
    expect(got.searchedAt).toBe("2026-11-10T13:00:00Z");
    expect(got.findings[0].title).toBe("Café");
    expect(gh.calls[0].search).toBe("?ref=persistent%2Fmedia-search");
  });

  test("missing files read as empty", async () => {
    const gh = fakeGitHub();
    const a = apiFor(gh);
    expect(await a.readFindings()).toBeNull();
    const d = await a.readDecisions();
    expect(plain(d)).toEqual({ doc: { version: 1, decisions: {} }, sha: null });
  });

  test("first decision creates decisions.json; later ones merge with the sha", async () => {
    const gh = fakeGitHub();
    const a = apiFor(gh);
    await a.recordDecision(FINDING, "skipped", "jodi", "2026-11-10T14:00:00Z");
    await a.recordDecision({ id: "f2" }, "added", "jodi", "2026-11-10T15:00:00Z", { number: 7, branch: "cms/media/y" });
    const saved = JSON.parse(gh.files.get("decisions.json"));
    expect(saved.decisions.f1).toEqual({ decision: "skipped", at: "2026-11-10T14:00:00Z", by: "jodi" });
    expect(saved.decisions.f2.draft).toEqual({ number: 7, branch: "cms/media/y" });
    const puts = gh.calls.filter((c) => c.key.startsWith("PUT"));
    expect(JSON.parse(puts[0].init.body).sha).toBeUndefined();
    expect(JSON.parse(puts[1].init.body).sha).toBe("sha-1");
    expect(JSON.parse(puts[1].init.body).branch).toBe("persistent/media-search");
  });

  test("a stale sha is re-read, merged and retried once", async () => {
    const gh = fakeGitHub({ files: { "decisions.json": JSON.stringify({ version: 1, decisions: {} }) }, failOnce: ["PUT /contents/decisions.json"] });
    const a = apiFor(gh);
    const out = await a.recordDecision(FINDING, "skipped", "jodi", "t");
    expect(out.decisions.f1.decision).toBe("skipped");
    expect(keys(gh).filter((k) => k === "PUT /contents/decisions.json")).toHaveLength(2);
    expect(keys(gh).filter((k) => k === "GET /contents/decisions.json")).toHaveLength(2);
  });

  test("a second conflict gives up", async () => {
    const failing = async (u, i) =>
      i.method === "PUT"
        ? { status: 409, ok: false, json: async () => ({}), text: async () => "" }
        : { status: 404, ok: false, json: async () => ({}), text: async () => "" };
    const b = MS.createApi({ fetch: failing, token: "T", adminOrigin: "x", productionBranch: "main" });
    expect((await rejection(b.recordDecision(FINDING, "skipped", "j", "t"))).status).toBe(409);
  });

  test("undo removes the decision", async () => {
    const gh = fakeGitHub({ files: { "decisions.json": JSON.stringify({ version: 1, decisions: { f1: { decision: "skipped", at: "t", by: "j" } } }) } });
    const out = await apiFor(gh).undoDecision(FINDING);
    expect(plain(out)).toEqual({ version: 1, decisions: {} });
  });

  test("Add makes one commit, then the branch, pull request and labels, in order", async () => {
    const gh = fakeGitHub();
    const got = await apiFor(gh).addEntry(FINDING, "past_talk", true);
    expect(got.already).toBe(false);
    expect(got.draft.branch).toBe("cms/media/1-health-policy-academy");
    expect(keys(gh)).toEqual([
      "GET /git/ref/heads/main",
      "GET /git/ref/heads/cms/media/1-health-policy-academy",
      "GET /contents/_media",
      "GET /git/commits/headsha",
      "POST /git/trees",
      "POST /git/commits",
      "POST /git/refs",
      "POST /pulls",
      `POST /issues/${got.draft.number}/labels`,
    ]);
    const tree = JSON.parse(gh.calls[4].init.body);
    expect(tree.base_tree).toBe("basetree");
    expect(tree.tree).toEqual([
      { path: "_media/1-health-policy-academy.md", mode: "100644", type: "blob", content: '---\ntitle: "Café"\npublished: true\n---\n' },
    ]);
    const commit = JSON.parse(gh.calls[5].init.body);
    expect(commit).toEqual({ message: "Create Media “1-health-policy-academy”", tree: "newtree", parents: ["headsha"] });
    expect(JSON.parse(gh.calls[6].init.body)).toEqual({
      ref: "refs/heads/cms/media/1-health-policy-academy",
      sha: "newcommit",
    });
    const pull = JSON.parse(gh.calls[7].init.body);
    expect(pull.title).toBe("Create Media “1-health-policy-academy”");
    expect(JSON.parse(gh.calls[8].init.body).labels).toEqual(["decap-cms/pending_publish", "cms/ready", "media-discovery"]);
  });

  test("an existing draft branch counts as already added and is not touched", async () => {
    const gh = fakeGitHub({ refs: ["refs/heads/cms/media/1-health-policy-academy"], existingPull: true });
    const got = await apiFor(gh).addEntry(FINDING, "past_talk", false);
    expect(got.draft).toEqual({ number: 9, branch: "cms/media/1-health-policy-academy" });
    expect(got.already).toBe(true);
    expect(keys(gh).some((k) => k.startsWith("PUT") || k.startsWith("POST"))).toBe(false);
  });

  test("an entry already on the live site makes nothing", async () => {
    const gh = fakeGitHub({ site: { "_media/1-health-policy-academy.md": "---\ntitle: x\n---\n" } });
    const got = await apiFor(gh).addEntry(FINDING, "past_talk", true);
    expect(got.draft).toBe(null);
    expect(got.already).toBe(true);
    expect(keys(gh).some((k) => k.startsWith("POST") || k.startsWith("PUT"))).toBe(false);
  });

  // jodidaniel.com#572: the search gave a May 2026 talk weight 1, above three
  // October 2026 talks, and the site's newest-first check failed the draft.
  test("a media item is placed by date, moving older items down in the same commit", async () => {
    const md = (cat, w, date) => `---\ncategory: "${cat}"\ntitle: "t"\ndate_display: "${date}"\nweight: ${w}\n---\n`;
    const site = {
      "_media/a.md": md("Talks & Panels", 1, "October 2026"),
      "_media/b.md": md("Talks & Panels", 2, "October 2026"),
      "_media/c.md": md("Talks & Panels", 3, "December 2025"),
      "_media/d.md": md("Talks & Panels", 4, "2016"),
      "_media/e.md": md("Press Coverage", 1, "2015"),
      "_media/notes.txt": "not an item",
    };
    const finding = {
      ...FINDING,
      entry: { ...FINDING.entry, content: md("Talks & Panels", 1, "May 2026") },
    };
    const gh = fakeGitHub({ site });
    await apiFor(gh).addEntry(finding, "past_talk", true);
    const tree = JSON.parse(gh.calls.find((c) => c.key === "POST /git/trees").init.body).tree;
    const byPath = Object.fromEntries(tree.map((t) => [t.path, t.content]));
    expect(Object.keys(byPath).sort()).toEqual(["_media/1-health-policy-academy.md", "_media/c.md", "_media/d.md"]);
    expect(byPath["_media/1-health-policy-academy.md"]).toBe(
      md("Talks & Panels", 3, "May 2026").replace(/---\n$/, "published: true\n---\n"));
    expect(byPath["_media/c.md"]).toBe(md("Talks & Panels", 4, "December 2025"));
    expect(byPath["_media/d.md"]).toBe(md("Talks & Panels", 5, "2016"));
  });

  test("a 401 surfaces with its status so the page can ask for sign-in", async () => {
    const a = MS.createApi({
      fetch: async () => ({ status: 401, ok: false, json: async () => ({}) }),
      token: "T",
      adminOrigin: "x",
      productionBranch: "main",
    });
    expect((await rejection(a.currentUser())).status).toBe(401);
  });
  test.describe("reasonParts: a reason about another page leads with that page's title", () => {
    const PRED = "mentions Jodi Daniel, but doesn't name this item the way the search expected.";
    test("a title becomes the link text and the predicate follows", () => {
      expect(
        MS.reasonParts({ url: "https://www.example.com/a", title: "Annual Meeting 2026", text: PRED }),
      ).toEqual({ lead: "Annual Meeting 2026", href: "https://www.example.com/a", predicate: PRED });
    });
    test("no title (or a blank one) falls back to the host without www.", () => {
      for (const title of [undefined, "", "   ", 5]) {
        expect(MS.reasonParts({ url: "https://www.example.com/a", title, text: PRED })).toEqual({
          lead: "A page on example.com",
          href: "https://www.example.com/a",
          predicate: PRED,
        });
      }
    });
    test("a non-http URL is plain text with no link", () => {
      const got = MS.reasonParts({ url: "javascript:alert(1)", title: "Evil", text: PRED });
      expect(got).toEqual({ lead: "Evil", href: null, predicate: PRED });
      expect(MS.reasonParts({ url: "ftp://example.com/x", text: PRED }).href).toBeNull();
      expect(MS.reasonParts({ url: "ftp://example.com/x", text: PRED }).lead).toBe("Another page");
    });
    test("older full sentences lose their 'Another page' or 'The main link' prefix", () => {
      expect(MS.reasonParts({ url: "https://example.com/", text: "Another page " + PRED }).predicate).toBe(PRED);
      expect(MS.reasonParts({ url: "https://example.com/", text: "another page " + PRED }).predicate).toBe(PRED);
      expect(MS.reasonParts({ main: true, text: "The main link " + PRED })).toEqual({
        lead: "The main link",
        href: null,
        predicate: PRED,
      });
    });
    test("a main-link reason never links, even with a url", () => {
      const got = MS.reasonParts({ main: true, url: "https://example.com/", text: PRED });
      expect(got).toEqual({ lead: "The main link", href: null, predicate: PRED });
    });
    test("a reason about the find as a whole has no lead and no link", () => {
      const text = "Only one website backed it up, and the search needs two separate ones.";
      for (const r of [
        { url: "", main: false, whole: true, code: "no-second-source", text },
        { url: "", main: false, code: "no-second-source", text },
        { whole: true, url: "https://example.com/", text },
      ]) {
        expect(MS.reasonParts(r)).toEqual({ lead: "", href: null, predicate: text });
      }
    });
    test("reason segments add no empty lead or leading space", () => {
      const text = "Something went wrong while checking it.";
      expect(plain(MS.reasonSegments(MS.reasonParts({ url: "", whole: true, text })))).toEqual([
        { text, href: null },
      ]);
      expect(
        plain(MS.reasonSegments(MS.reasonParts({ url: "https://example.com/a", title: "T", text: "is odd." }))),
      ).toEqual([
        { text: "T", href: "https://example.com/a" },
        { text: " is odd.", href: null },
      ]);
    });
    test("only a find with an entry can be added from the page", () => {
      expect(MS.canAdd(FINDING)).toBe(true);
      expect(MS.canAdd({ ...FINDING, entry: null })).toBe(false);
      expect(MS.canAdd({ ...FINDING, entry: {} })).toBe(false);
      expect(MS.canAdd(null)).toBe(false);
      expect(MS.NO_ENTRY_NOTE).toMatch(/by hand in the website editor/);
    });
    test("a long title is capped at 90 characters with an ellipsis", () => {
      const got = MS.reasonParts({ url: "https://example.com/", title: "x".repeat(200), text: PRED });
      expect(got.lead).toHaveLength(90);
      expect(got.lead.endsWith("\u2026")).toBe(true);
      expect(MS.reasonParts({ url: "https://example.com/", title: "y".repeat(90), text: PRED }).lead).toHaveLength(90);
    });
  });
});

test.describe("media-search: placeMedia keeps each category newest first", () => {
  const md = (cat, w, date) => `---\ncategory: ${cat}\ndate_display: '${date}'\nweight: ${w}\n---\nbody\n`;
  const sib = (p, cat, w, date) => ({ path: p, content: md(cat, w, date) });

  test("reads quoted and plain front matter values", () => {
    expect(plain(MS.frontMatter('---\ncategory: "A & B"\nweight: 7\ndate_display: \'It\'\'s\'\n---\n'))).toEqual({
      category: "A & B",
      weight: 7,
      date_display: "It's",
    });
    expect(plain(MS.frontMatter("no front matter"))).toEqual({});
    expect(MS.frontMatter("---\nweight: x\n---\n").weight).toBeNull();
  });

  test("date keys match the site's check", () => {
    expect(plain(MS.dateKey("May 2026"))).toEqual([2026, 5]);
    expect(plain(MS.dateKey("2016"))).toEqual([2016, null]);
    expect(MS.dateKey("Ongoing")).toBeNull();
    expect(MS.dateKey("")).toBeNull();
  });

  test("nothing older in the category: it goes last and nothing moves", () => {
    const got = MS.placeMedia(md("X", 1, "May 2020"), [sib("a", "X", 1, "May 2026"), sib("b", "X", 2, "")]);
    expect(got.content).toBe(md("X", 3, "May 2020"));
    expect(plain(got.moves)).toEqual([]);
  });

  test("an empty category keeps the entry's own weight", () => {
    const got = MS.placeMedia(md("X", 1, "May 2020"), [sib("a", "Y", 1, "May 2010")]);
    expect(got.content).toBe(md("X", 1, "May 2020"));
    expect(plain(got.moves)).toEqual([]);
  });

  test("the newest item goes first and every item moves down one", () => {
    const got = MS.placeMedia(md("X", 5, "2027"), [sib("a", "X", 0, "May 2026"), sib("b", "X", 1, "2020")]);
    expect(got.content).toBe(md("X", 0, "2027"));
    expect(plain(got.moves)).toEqual([
      { path: "a", content: md("X", 1, "May 2026") },
      { path: "b", content: md("X", 2, "2020") },
    ]);
  });

  test("a same-year bare year is not older, so the item goes after it", () => {
    const got = MS.placeMedia(md("X", 1, "May 2026"), [sib("a", "X", 1, "2026"), sib("b", "X", 2, "2025")]);
    expect(got.content).toBe(md("X", 2, "May 2026"));
    expect(plain(got.moves)).toEqual([{ path: "b", content: md("X", 3, "2025") }]);
  });

  test("an undated new item goes last", () => {
    const got = MS.placeMedia(md("X", 1, ""), [sib("a", "X", 1, "2026"), sib("b", "X", 2, "2025")]);
    expect(got.content).toBe(md("X", 3, ""));
    expect(plain(got.moves)).toEqual([]);
  });

  test("only the weight line in the front matter changes", () => {
    const text = "---\ncategory: X\ndate_display: '2020'\nweight: 4\n---\nweight: 4 stays in the body\n";
    const got = MS.placeMedia(text, [sib("a", "X", 4, "2019")]);
    expect(got.content).toBe("---\ncategory: X\ndate_display: '2020'\nweight: 4\n---\nweight: 4 stays in the body\n");
    expect(got.moves[0].content).toBe(md("X", 5, "2019"));
  });
});

// Adam, 2026-11-30: a site that does not run the search (no
// .github/media-discovery.yml, so window.CMS_MEDIA_SEARCH is false) shows
// neither the nav item nor the page.
test.describe("media-search: shown only on a site that runs the search", () => {
  function navInstalled(flag) {
    const window = { CMS_MEDIA_SEARCH: flag, addEventListener() {} };
    const document = {
      readyState: "complete",
      hidden: false,
      documentElement: {},
      addEventListener() {},
      querySelector: () => null,
      getElementById: () => null,
    };
    class MutationObserver {
      observe() {}
    }
    runInSandbox(readAdmin("media-search-nav-link.js"), {
      window,
      document,
      MutationObserver,
      requestAnimationFrame() {},
      setTimeout() {},
    });
    return window.__mediaSearchNavLinkInstalled === true;
  }

  test("the nav item installs only when the flag is exactly true", () => {
    expect(navInstalled(true)).toBe(true);
    expect(navInstalled(false)).toBe(false);
    expect(navInstalled(undefined)).toBe(false);
  });

  test("the page sends a site without the search back to the editor", () => {
    const replaced = [];
    const window = {
      CMS_REPO: "owner/site",
      CMS_MEDIA_SEARCH: false,
      location: { replace: (to) => replaced.push(to) },
    };
    const document = {
      getElementById: (id) => {
        if (id === "ms-app") return {};
        throw new Error(`the page must not render (#${id})`);
      },
    };
    runInSandbox(readAdmin("media-search.js"), { window, document, URL, Promise, JSON });
    expect(replaced).toEqual(["/admin/"]);
  });
});

// Adam (2026-12-04): the type is a menu, and a find is added either shown on
// the site or as a hidden draft (the site's Hidden switch, Jekyll's
// `published` key inverted).
test.describe("media-search: type menu and the Hidden switch", () => {
  const talk = {
    ...FINDING,
    entry: {
      ...FINDING.entry,
      content: '---\ncategory: "Talks & Panels"\ntitle: "Café"\nweight: 1\n---\n',
    },
  };

  test("slugify matches render.py", () => {
    // Values render.py slugify produced.
    expect(MS.slugify("Privacy, AI & the Future of HIPAA")).toBe("privacy-ai-the-future-of-hipaa");
    expect(MS.slugify("Straße café — Naïve résumé")).toBe("strasse-cafe-naive-resume");
    expect(MS.slugify("A".repeat(70))).toBe("a".repeat(60));
    expect(MS.slugify("word ".repeat(20))).toBe(Array(12).fill("word").join("-"));
    expect(MS.slugify("---")).toBe("item");
    expect(MS.slugify("Ünïcödé Ωmega")).toBe("unicode-mega");
  });

  test("an event needs a full date to be offered", () => {
    expect(plain(MS.kindOptions(talk))).toEqual([
      "upcoming_talk", "past_talk", "podcast", "press", "authored_article", "brief_testimony",
    ]);
    expect(MS.kindOptions({ ...talk, date: "2026-03" })).not.toContain("upcoming_talk");
  });

  test("the same type adds the entry as it came, with the switch set", () => {
    expect(MS.prepareEntry(talk, "past_talk", true).content).toBe(
      '---\ncategory: "Talks & Panels"\ntitle: "Café"\nweight: 1\npublished: true\n---\n');
    expect(MS.prepareEntry(talk, "past_talk", false).content).toContain("\npublished: false\n");
  });

  test("another media type changes only the category", () => {
    const e = MS.prepareEntry(talk, "press", false);
    expect(e.path).toBe(talk.entry.path);
    expect(e.content).toBe('---\ncategory: "Press Coverage"\ntitle: "Café"\nweight: 1\npublished: false\n---\n');
    expect(MS.frontMatter(e.content).category).toBe("Press Coverage");
  });

  test("an existing published line is replaced, not repeated", () => {
    const f = { ...talk, entry: { ...talk.entry, content: "---\ntitle: x\npublished: true\n---\nbody\n" } };
    expect(MS.prepareEntry(f, "past_talk", false).content).toBe("---\ntitle: x\npublished: false\n---\nbody\n");
  });

  // Expected text is what render.py render_entry produced for the same find.
  const odd = {
    ...talk,
    title: 'Privacy, AI & "the" Future: 1,000 Café',
    outlet: "HIMSS \\ NorCal",
    date: "2026-10-30",
    end_date: "2026-11-02",
    primary_url: "https://example.com/x?a=1",
  };

  test("a media find turned into an upcoming talk matches render.py's event", () => {
    const e = MS.prepareEntry(odd, "upcoming_talk", true);
    expect(e.collection).toBe("events");
    expect(e.slug).toBe("2026-10-30-privacy-ai-the-future-1-000-cafe");
    expect(e.path).toBe("_events/2026-10-30-privacy-ai-the-future-1-000-cafe.md");
    expect(e.content).toBe(
      '---\ntitle: "Privacy, AI & \\"the\\" Future: 1,000 Café"\norg: "HIMSS \\\\ NorCal"\n' +
        'start_date: "2026-10-30"\ndate_display: "October 30 – November 2, 2026"\nlocation: ""\n' +
        'session: ""\nevent_url: "https://example.com/x?a=1"\npublished: true\n---\n');
  });

  test("an upcoming talk turned into media matches render.py's media item", () => {
    const ev = { ...odd, kind: "upcoming_talk", entry: { collection: "events", slug: "s", path: "_events/s.md", content: "---\n---\n" } };
    const e = MS.prepareEntry(ev, "press", false);
    expect(e.collection).toBe("media");
    expect(e.path).toBe("_media/1-privacy-ai-the-future-1-000-cafe.md");
    expect(e.content).toBe(
      '---\ncategory: "Press Coverage"\ntitle: "Privacy, AI & \\"the\\" Future: 1,000 Café"\n' +
        'source: "HIMSS \\\\ NorCal"\ndate_display: "October 2026"\narticle_url: "https://example.com/x?a=1"\n' +
        "weight: 1\npublished: false\n---\n");
  });

  test("untrusted text cannot end its value or add a key", () => {
    const e = MS.prepareEntry({ ...odd, title: 'x"\npublished: true\nevil: "1' }, "upcoming_talk", false);
    const lines = e.content.split("\n");
    expect(lines.filter((l) => l.startsWith("published:"))).toEqual(["published: false"]);
    expect(lines.some((l) => l.startsWith("evil:"))).toBe(false);
  });

  test("a find with no entry, or an event with no exact day, cannot be prepared", () => {
    expect(MS.prepareEntry({ ...talk, entry: null }, "past_talk", true)).toBe(null);
    expect(MS.prepareEntry({ ...talk, date: "2026-10" }, "upcoming_talk", true)).toBe(null);
  });

  test("the decision records the type and the switch", async () => {
    const gh = fakeGitHub();
    const doc = await apiFor(gh).recordDecision(talk, "added", "jodi", "2026-12-04T00:00:00Z", null,
      { kind: "press", live: false });
    expect(plain(doc.decisions.f1)).toEqual({
      decision: "added", at: "2026-12-04T00:00:00Z", by: "jodi", kind: "press", live: false,
    });
  });

  test("a retyped add commits the new type's file", async () => {
    const gh = fakeGitHub();
    const got = await apiFor(gh).addEntry(odd, "upcoming_talk", false);
    expect(got.draft.branch).toBe("cms/events/2026-10-30-privacy-ai-the-future-1-000-cafe");
    const tree = JSON.parse(gh.calls.find((c) => c.key === "POST /git/trees").init.body).tree;
    expect(tree.map((t) => t.path)).toEqual(["_events/2026-10-30-privacy-ai-the-future-1-000-cafe.md"]);
    expect(tree[0].content).toContain("\npublished: false\n");
    expect(JSON.parse(gh.calls.find((c) => c.key === "POST /pulls").init.body).title).toBe(
      "Create Events “2026-10-30-privacy-ai-the-future-1-000-cafe”");
  });
});

// A site that orders media by date (`collections.media.order_by` in
// .github/media-discovery.yml, injected as window.CMS_MEDIA_ORDER_BY):
// the entry carries the date, no weight, a slug with no number prefix, and
// adding it changes one file (#1178).
test.describe("media-search: a site that orders media by date", () => {
  const odd = {
    ...FINDING,
    kind: "press",
    title: 'Privacy, AI & "the" Future: 1,000 Café',
    outlet: "HIMSS \\ NorCal",
    date: "2026-10-30",
    primary_url: "https://example.com/x?a=1",
  };
  // What render.py render_entry wrote for the same find with order_by: sort_date.
  const DATED =
    '---\ncategory: "Press Coverage"\ntitle: "Privacy, AI & \\"the\\" Future: 1,000 Café"\n' +
    'source: "HIMSS \\\\ NorCal"\nsort_date: "2026-10-30"\narticle_url: "https://example.com/x?a=1"\n' +
    "published: true\n---\n";

  test("only a plain front matter key is taken as the setting", () => {
    expect(MS.mediaOrderBy("sort_date")).toBe("sort_date");
    for (const bad of ["", "Sort", "1x", "a-b", "a:b", "a\nb", null, 3, {}]) {
      expect(MS.mediaOrderBy(bad), String(bad)).toBe("");
    }
  });

  test("a find the search wrote with a weight is written again with the date, matching render.py", () => {
    const f = { ...odd, entry: { collection: "media", slug: "1-x", path: "_media/1-x.md", content: '---\ncategory: "Press Coverage"\nweight: 1\n---\n' } };
    const e = MS.prepareEntry(f, "press", true, "sort_date");
    expect(e.slug).toBe("privacy-ai-the-future-1-000-cafe");
    expect(e.path).toBe("_media/privacy-ai-the-future-1-000-cafe.md");
    expect(e.content).toBe(DATED);
    expect(e.content).not.toContain("weight");
  });

  test("a find already written with the date keeps its entry; another type changes only the category", () => {
    const f = { ...odd, entry: { collection: "media", slug: "privacy-ai-the-future-1-000-cafe", path: "_media/privacy-ai-the-future-1-000-cafe.md", content: DATED } };
    expect(MS.prepareEntry(f, "press", true, "sort_date").content).toBe(DATED);
    const talk = MS.prepareEntry(f, "past_talk", false, "sort_date");
    expect(talk.path).toBe(f.entry.path);
    expect(talk.content).toBe(DATED.replace("Press Coverage", "Talks & Panels").replace("published: true", "published: false"));
  });

  test("a month-only find takes the first of the month; an event turned into media gets the date", () => {
    const month = { ...odd, date: "2026-03", entry: { collection: "media", slug: "1-x", path: "_media/1-x.md", content: "---\nweight: 1\n---\n" } };
    expect(MS.prepareEntry(month, "press", true, "sort_date").content).toContain('\nsort_date: "2026-03-01"\n');
    const ev = { ...odd, kind: "upcoming_talk", entry: { collection: "events", slug: "s", path: "_events/s.md", content: "---\n---\n" } };
    expect(MS.prepareEntry(ev, "press", true, "sort_date").content).toBe(DATED);
  });

  test("events are not touched by the setting", () => {
    const ev = { ...odd, kind: "upcoming_talk", entry: { collection: "events", slug: "s", path: "_events/s.md", content: "---\ntitle: x\n---\n" } };
    expect(MS.prepareEntry(ev, "upcoming_talk", true, "sort_date").content).toBe("---\ntitle: x\npublished: true\n---\n");
  });

  test("untrusted text cannot end its value or add a key", () => {
    const f = { ...odd, title: 'x"\npublished: true\nevil: "1', entry: { collection: "media", slug: "1-x", path: "_media/1-x.md", content: "---\nweight: 1\n---\n" } };
    const lines = MS.prepareEntry(f, "press", false, "sort_date").content.split("\n");
    expect(lines.filter((l) => l.startsWith("published:"))).toEqual(["published: false"]);
    expect(lines.some((l) => l.startsWith("evil:"))).toBe(false);
  });

  test("adding a find commits one file and reads no other item", async () => {
    const dated = load({ CMS_MEDIA_ORDER_BY: "sort_date" });
    const gh = fakeGitHub({
      site: {
        "_media/1-new.md": '---\ncategory: "Press Coverage"\ndate_display: "October 2026"\nweight: 1\n---\n',
        "_media/2-old.md": '---\ncategory: "Press Coverage"\ndate_display: "May 2025"\nweight: 2\n---\n',
      },
    });
    const f = { ...odd, entry: { collection: "media", slug: "1-x", path: "_media/1-x.md", content: "---\nweight: 1\n---\n" } };
    const got = await apiFor(gh, dated).addEntry(f, "press", true);
    expect(got.draft.branch).toBe("cms/media/privacy-ai-the-future-1-000-cafe");
    const tree = JSON.parse(gh.calls.find((c) => c.key === "POST /git/trees").init.body).tree;
    expect(tree.map((t) => t.path)).toEqual(["_media/privacy-ai-the-future-1-000-cafe.md"]);
    expect(tree[0].content).toBe(DATED);
    expect(keys(gh).some((k) => k.startsWith("GET /git/blobs/"))).toBe(false);
  });
});

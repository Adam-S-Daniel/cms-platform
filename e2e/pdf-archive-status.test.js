// @lane: local — pure-Node behavioral test for theme/admin/pdf-archive-status.js (vm sandbox), cms-platform#1192.
/*
 * The line under the Archived PDF field: the status-to-sentence mapping, the
 * status file read (no-cache, the editor's token, 404 = nothing tried yet),
 * the paint over a minimal fake DOM, and that the plain reasons match the
 * capture job's own (scripts/media_archive_capture/report.py REASONS, read
 * with Python's own parser).
 */
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { spawnSync } = require("node:child_process");
const { test, expect } = require("./base");

const REPO_ROOT = path.resolve(__dirname, "..");
const SHIM = fs.readFileSync(path.join(REPO_ROOT, "theme/admin/pdf-archive-status.js"), "utf8");
const REPORT_PY = path.join(REPO_ROOT, "scripts/media_archive_capture/report.py");

function makeEl(tag, attrs = {}) {
  return {
    tagName: tag.toUpperCase(),
    nodeType: 1,
    attrs: { ...attrs },
    style: {},
    children: [],
    parentElement: null,
    textContent: "",
    value: attrs.value || "",
    get id() { return this.attrs.id || ""; },
    set id(v) { this.attrs.id = v; },
    get isConnected() { return Boolean(this.parentElement); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); },
    appendChild(c) { c.parentElement = this; this.children.push(c); return c; },
    remove() {
      if (!this.parentElement) return;
      const sibs = this.parentElement.children;
      sibs.splice(sibs.indexOf(this), 1);
      this.parentElement = null;
    },
  };
}

function all(root) {
  const out = [];
  (function walk(n) { for (const c of n.children) { out.push(c); walk(c); } })(root);
  return out;
}

// Only the selector shape the shim uses: [id^="<prefix>"].
function matches(el, sel) {
  const m = /^\[id\^="([^"]+)"\]$/.exec(sel);
  return Boolean(m) && el.id.startsWith(m[1]);
}

function sandbox({ flag = true, hash = "#/collections/media/entries/talk", fields = {}, fetchImpl, storage } = {}) {
  const body = makeEl("body");
  const inputs = {};
  for (const [id, value] of Object.entries(fields)) {
    const wrap = body.appendChild(makeEl("div"));
    inputs[id] = wrap.appendChild(makeEl("input", { id, value }));
  }
  const document = {
    body,
    readyState: "complete",
    querySelector: (sel) => all(body).find((e) => matches(e, sel)) || null,
    getElementById: (id) => all(body).find((e) => e.id === id) || null,
    createElement: (tag) => makeEl(tag),
    addEventListener() {},
  };
  const calls = [];
  const window = {
    CMS_PDF_ARCHIVE: flag,
    CMS_REPO: "owner/site",
    location: { hash },
    addEventListener() {},
    localStorage: storage || { getItem: () => null },
    fetch: async (url, init) => {
      calls.push({ url, init });
      return fetchImpl ? fetchImpl(url, init) : { status: 404 };
    },
  };
  const ctx = {
    window, document, console, Date,
    MutationObserver: class { observe() {} },
    setTimeout: (fn) => fn(),
  };
  vm.createContext(ctx);
  vm.runInContext(SHIM, ctx);
  return { api: window.CMSPdfArchiveStatus, window, inputs, calls };
}

const settle = () => new Promise((r) => setImmediate(r));
const lineOf = (input) => input.parentElement.children.find((c) => c.hasAttribute("data-cms-pdf-archive-status"));
const statusDoc = (items) => ({ status: 200, json: async () => ({ version: 1, items }) });

test.describe("pdf-archive-status.js (#1192)", () => {
  test("the sentence for each status", () => {
    const { api } = sandbox({ flag: false });
    const saved = { state: "saved", attempts: 1, last_try: "2026-12-05", file: "talk.pdf", landed: true };
    expect(api.sentence(saved, true, "talk.pdf")).toBe("A private copy was saved automatically on Dec 5, 2026.");
    expect(api.sentence({ ...saved, landed: false }, true, "")).toBe(
      "A private copy was saved on Dec 5, 2026. Its file name appears here once that change is live.",
    );
    expect(api.sentence(saved, true, "")).toBe(
      "A private copy was saved on Dec 5, 2026, but its file name was removed here, so no new copy is made.",
    );
    expect(api.sentence(saved, true, "typed-by-hand.pdf")).toBeNull();
    expect(api.sentence(null, true, "")).toBe("A copy is saved automatically within a day of being published.");
    expect(api.sentence(null, false, "")).toBe("No link, so no copy is made automatically.");
    expect(api.sentence(null, true, "by-hand.pdf")).toBeNull();
    expect(api.sentence({ state: "retrying", failure: "blocked", last_try: "2026-12-05", next_try: "2026-12-06" }, true, ""))
      .toBe("Couldn't save a copy yet: the site turns away automated readers. It will try again on Dec 6, 2026.");
    // A try the Internet Archive's refusals put off (status.py note_deferred):
    // 0 attempts, no last_try, and an archive_deferrals count, which is ignored.
    expect(api.sentence({ state: "retrying", attempts: 0, failure: "not_found", next_try: "2026-12-11", archive_deferrals: 2 }, true, ""))
      .toBe("Couldn't save a copy yet: the page is gone. It will try again on Dec 11, 2026.");
    expect(api.sentence({ state: "stopped", failure: "paywall_or_sign_in", last_try: "2026-12-13" }, true, ""))
      .toBe("Couldn't save a copy: the page is behind a paywall or sign-in. It has stopped trying, so a copy has to be added by hand.");
    expect(api.sentence({ state: "stopped", failure: "<b>made up</b>" }, true, ""))
      .toBe("Couldn't save a copy: something went wrong while saving it. It has stopped trying, so a copy has to be added by hand.");
  });

  test("dates are read only from YYYY-MM-DD", () => {
    const { api } = sandbox({ flag: false });
    expect(api.formatDay("2027-01-31")).toBe("Jan 31, 2027");
    for (const bad of ["", "2027-13-01", "12/05/2026", "2026-12-05T00:00:00Z", null]) {
      expect(api.formatDay(bad)).toBe("");
    }
    expect(api.sentence({ state: "saved", last_try: "soon", file: "x.pdf" }, true, "")).toBe(
      "A copy is saved automatically within a day of being published.",
    );
  });

  test("the route gives the item's slug, or none for a new item", () => {
    const { api } = sandbox({ flag: false });
    expect(api.routeOf("#/collections/media/entries/a%20b")).toEqual({ collection: "media", slug: "a b" });
    expect(api.routeOf("#/collections/media/new")).toEqual({ collection: "media", slug: "" });
    expect(api.routeOf("#/collections/media")).toBeNull();
  });

  test("the reasons match the capture job's, read with Python's own parser", () => {
    const { api } = sandbox({ flag: false });
    const py = [
      "import ast, json, sys",
      "tree = ast.parse(open(sys.argv[1], encoding='utf-8').read())",
      "node = next(n for n in tree.body if isinstance(n, ast.Assign)",
      "            and any(getattr(t, 'id', '') == 'REASONS' for t in n.targets))",
      "print(json.dumps(ast.literal_eval(node.value)))",
    ].join("\n");
    const r = spawnSync("python3", ["-I", "-c", py, REPORT_PY], { encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
    expect({ ...api.REASONS }).toEqual(JSON.parse(r.stdout));
  });

  test("reads the status file without a cache, with the editor's token when signed in", async () => {
    const storage = { getItem: (k) => (k === "decap-cms-user" ? JSON.stringify({ token: "tok" }) : null) };
    const { api, calls } = sandbox({ flag: false, storage });
    const items = { talk: { state: "saved" } };
    const got = await api.loadStatus(async (url, init) => {
      calls.push({ url, init });
      return statusDoc(items);
    }, "owner/site", api.readToken(storage));
    expect(got).toEqual(items);
    expect(calls[0].url).toBe(
      "https://api.github.com/repos/owner/site/contents/capture-status.json?ref=persistent%2Fmedia-archive",
    );
    expect(calls[0].init.cache).toBe("no-cache");
    expect(calls[0].init.headers.Authorization).toBe("token tok");
    expect(calls[0].init.headers.Accept).toBe("application/vnd.github.raw+json");
  });

  test("a missing file is no record; any other failure is no line", async () => {
    const { api } = sandbox({ flag: false });
    expect(await api.loadStatus(async () => ({ status: 404 }), "o/r", "")).toEqual({});
    expect(await api.loadStatus(async () => ({ status: 401 }), "o/r", "")).toBeNull();
    expect(await api.loadStatus(async () => { throw new Error("offline"); }, "o/r", "")).toBeNull();
    expect(await api.loadStatus(async () => ({ status: 200, json: async () => ({ version: 2 }) }), "o/r", "")).toBeNull();
    expect(await api.loadStatus(async () => ({ status: 200 }), "not a repo", "")).toBeNull();
  });

  test("paints one line under the Archived PDF field, from the status file", async () => {
    const storage = { getItem: (k) => (k === "decap-cms-user" ? JSON.stringify({ token: "tok" }) : null) };
    const { api, inputs, calls } = sandbox({
      storage,
      fields: { "article_url-field-2": "https://news.example.com/a", "pdf_archive_file-field-5": "" },
      fetchImpl: () => statusDoc({ talk: { state: "stopped", failure: "blocked", last_try: "2026-12-13" } }),
    });
    await settle();
    api.paint();
    const field = inputs["pdf_archive_file-field-5"];
    const line = lineOf(field);
    expect(line.textContent).toBe(
      "Couldn't save a copy: the site turns away automated readers. It has stopped trying, so a copy has to be added by hand.",
    );
    expect(line.getAttribute("aria-live")).toBe("polite");
    expect(field.parentElement.children[0]).toBe(field);
    expect(calls).toHaveLength(1);

    // A file name typed by hand: the line goes away.
    field.value = "by-hand.pdf";
    api.paint();
    expect(lineOf(field)).toBeUndefined();
  });

  test("reads nothing from GitHub, and shows no line, until the editor is signed in", async () => {
    let user = null;
    const storage = { getItem: (k) => (k === "decap-cms-user" ? user : null) };
    const { api, inputs, calls } = sandbox({
      storage,
      fields: { "article_url-field-2": "https://news.example.com/a", "pdf_archive_file-field-5": "" },
      fetchImpl: () => statusDoc({}),
    });
    await settle();
    api.paint();
    await settle();
    api.paint();
    expect(calls).toEqual([]);
    expect(lineOf(inputs["pdf_archive_file-field-5"])).toBeUndefined();

    // A test-repo sign-in stores a user with no token: still nothing.
    user = JSON.stringify({ backendName: "test-repo" });
    api.paint();
    await settle();
    expect(calls).toEqual([]);

    // Signed in to GitHub: the next paint reads the file and shows the line.
    user = JSON.stringify({ token: "tok", backendName: "github" });
    api.paint();
    await settle();
    api.paint();
    expect(calls).toHaveLength(1);
    expect(lineOf(inputs["pdf_archive_file-field-5"]).textContent).toBe(
      "A copy is saved automatically within a day of being published.",
    );
  });

  test("does nothing on a site without automatic copies", async () => {
    const { api, inputs, calls } = sandbox({ flag: false, fields: { "pdf_archive_file-field-1": "" } });
    await settle();
    api.paint();
    expect(lineOf(inputs["pdf_archive_file-field-1"])).toBeUndefined();
    expect(calls).toEqual([]);
  });

  test("sets text only through textContent", () => {
    expect(SHIM).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  });
});

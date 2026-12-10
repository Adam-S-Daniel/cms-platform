// @lane: local — pure-Node behavioral test for publish-date-rules.js (vm sandbox, no browser)
/*
 * A post's Hidden switch and Publish Date must never say "on the site now"
 * and "not until later" at once. This runs the real
 * theme/admin/publish-date-rules.js in a vm sandbox with a stand-in CMS
 * (registerEventListener, and CMS.editor's onEditorChange/applyFieldPatch),
 * and checks the three edit rules, the save check, and that the editor API it
 * leans on is in the Decap bundle the shells pin. The job half (the scheduler
 * clearing the date when it shows a post) is publish-scheduled-posts.test.js.
 */
const fs = require("node:fs");
const path = require("node:path");
const YAML = require("yaml");
const { test, expect } = require("./base");
const { readAdmin, runInSandbox } = require("./test-support");

const SRC = readAdmin("publish-date-rules.js");
const STATUS_SRC = readAdmin("entry-status-model.js");

const NOW = Date.UTC(2026, 11, 9, 20, 0, 0);
const FUTURE = "2099-01-15 09:00:00 -0500";
const PAST = "1999-01-15 09:00:00 -0500";

// A stand-in for the Immutable Map Decap hands a preSave handler.
function imm(obj) {
  const data = { ...obj };
  return {
    data,
    get: (k) => data[k],
    has: (k) => Object.prototype.hasOwnProperty.call(data, k),
    set: (k, v) => imm({ ...data, [k]: v }),
    delete: (k) => {
      const next = { ...data };
      delete next[k];
      return imm(next);
    },
  };
}

function load({ editor = true } = {}) {
  const listeners = [];
  const patches = [];
  const warnings = [];
  let onChange = null;
  const sandbox = {
    document: { addEventListener() {} },
    console: { warn: (m) => warnings.push(m) },
    Promise,
    Date: class extends Date {
      static now() {
        return NOW;
      }
    },
    window: {},
  };
  sandbox.window = sandbox;
  let tryStart = null;
  sandbox.CMSAdminKit = { whenCMS: (fn) => { tryStart = fn; } };
  sandbox.CMS = {
    registerEventListener: (l) => listeners.push(l),
    editor: editor
      ? {
          onEditorChange: (fn) => { onChange = fn; return () => {}; },
          applyFieldPatch: (p) => { patches.push(p); return { applied: p.map((x) => x.path), rejected: [] }; },
        }
      : undefined,
  };
  runInSandbox(STATUS_SRC, sandbox);
  runInSandbox(SRC, sandbox);
  return {
    api: sandbox.CMSPublishDateRules,
    start: () => tryStart(),
    listeners,
    patches,
    warnings,
    emit: (snapshot) => onChange(snapshot),
  };
}

const post = (data, extra = {}) => ({ collection: "posts", newRecord: false, path: "_posts/2026-12-09-a.md", slug: "a", data, ...extra });
const settle = () => new Promise((r) => setImmediate(r));

// An open post driven the way Decap drives it: each edit is one snapshot, and
// each patch the script applies lands later as a snapshot of its own.
function openPost(initial) {
  const t = load();
  t.start();
  let data = { ...initial };
  let landed = 0;
  t.emit(post(data));
  const land = async () => {
    await settle();
    while (landed < t.patches.length) {
      for (const p of t.patches[landed++]) data = { ...data, [p.path]: p.value };
      t.emit(post(data));
      await settle();
    }
  };
  return {
    patches: t.patches,
    data: () => data,
    // An edit whose patches have not landed yet.
    type: (change) => {
      data = { ...data, ...change };
      t.emit(post(data));
    },
    edit: async (change) => {
      data = { ...data, ...change };
      t.emit(post(data));
      await land();
    },
    // A draft change that is not to these fields (a highlight, validation).
    other: () => t.emit(post(data)),
    land,
  };
}

test.describe("publish-date-rules.js", () => {
  test("rule 1: choosing a future Publish Date turns Hidden on", () => {
    const { api } = load();
    expect(api.patchesFor({ published: true }, { published: true, publish_date: FUTURE }, NOW)).toEqual([
      { path: "published", value: false },
    ]);
    // A post with no `published` key is shown, so it is hidden too.
    expect(api.patchesFor({}, { publish_date: FUTURE }, NOW)).toEqual([{ path: "published", value: false }]);
    // Already hidden, a past date, or the date cleared: nothing to do.
    expect(api.patchesFor({ published: false }, { published: false, publish_date: FUTURE }, NOW)).toEqual([]);
    expect(api.patchesFor({ published: true }, { published: true, publish_date: PAST }, NOW)).toEqual([]);
    expect(api.patchesFor({ published: true, publish_date: FUTURE }, { published: true, publish_date: "" }, NOW)).toEqual([]);
  });

  test("rule 2: turning Hidden off clears the Publish Date, future or past", () => {
    const { api } = load();
    for (const date of [FUTURE, PAST]) {
      expect(api.patchesFor({ published: false, publish_date: date }, { published: true, publish_date: date }, NOW), date).toEqual([
        { path: "publish_date", value: "" },
      ]);
    }
    expect(api.patchesFor({ published: false }, { published: true }, NOW)).toEqual([]);
    expect(api.patchesFor({ published: false, publish_date: "" }, { published: true, publish_date: "" }, NOW)).toEqual([]);
  });

  test("rule 3: turning Hidden on clears a passed date and keeps a future one", () => {
    const { api } = load();
    expect(api.patchesFor({ published: true, publish_date: PAST }, { published: false, publish_date: PAST }, NOW)).toEqual([
      { path: "publish_date", value: "" },
    ]);
    expect(api.patchesFor({ published: true, publish_date: FUTURE }, { published: false, publish_date: FUTURE }, NOW)).toEqual([]);
  });

  test("rule 1 takes back its own hide when the date stops being in the future", () => {
    const { api } = load();
    const hidden = { published: false, publish_date: FUTURE };
    for (const date of ["", PAST, "not a date"]) {
      expect(api.patchesFor(hidden, { published: false, publish_date: date }, NOW, true), date).toEqual([
        { path: "published", value: true },
      ]);
      // Hidden that someone chose stays.
      expect(api.patchesFor(hidden, { published: false, publish_date: date }, NOW, false), date).toEqual([]);
    }
    expect(api.patchesFor(hidden, { published: false, publish_date: "2098-01-01 09:00:00 -0500" }, NOW, true)).toEqual([]);
  });

  test("a change to both at once is a load, not an edit", () => {
    const { api } = load();
    expect(api.patchesFor({ published: true }, { published: false, publish_date: PAST }, NOW)).toEqual([]);
    expect(api.patchesFor(null, { published: true, publish_date: FUTURE }, NOW)).toEqual([]);
  });

  test("rule 4: every save hides a future-dated post and drops a stale or empty date", () => {
    const { api } = load();
    expect(api.saveFix({ published: true, publish_date: FUTURE }, NOW)).toEqual({ hide: true, dropDate: false });
    expect(api.saveFix({ publish_date: FUTURE }, NOW)).toEqual({ hide: true, dropDate: false });
    expect(api.saveFix({ published: true, publish_date: PAST }, NOW)).toEqual({ hide: false, dropDate: true });
    expect(api.saveFix({ published: false, publish_date: "" }, NOW)).toEqual({ hide: false, dropDate: true });
    // A hidden post keeps its date: future (scheduled) or passed (the job shows it next run).
    expect(api.saveFix({ published: false, publish_date: FUTURE }, NOW)).toBeNull();
    expect(api.saveFix({ published: false, publish_date: PAST }, NOW)).toBeNull();
    expect(api.saveFix({ published: true }, NOW)).toBeNull();
  });

  test("the preSave handler rewrites only posts, and only what rule 4 names", () => {
    const { api } = load();
    const entry = (collection, data) => imm({ collection, data: imm(data) });
    const hidden = api.preSave({ entry: entry("posts", { title: "T", published: true, publish_date: FUTURE }) });
    expect(hidden.data).toEqual({ title: "T", published: false, publish_date: FUTURE });
    const dropped = api.preSave({ entry: entry("posts", { title: "T", published: true, publish_date: PAST }) });
    expect(dropped.data).toEqual({ title: "T", published: true });
    expect(api.preSave({ entry: entry("posts", { title: "T", published: false, publish_date: FUTURE }) })).toBeUndefined();
    expect(api.preSave({ entry: entry("pages", { published: true, publish_date: FUTURE }) })).toBeUndefined();
    expect(api.preSave({})).toBeUndefined();
  });

  test("watches the open post and patches it after the change, not during it", async () => {
    const t = load();
    expect(t.start()).toBe(true);
    expect(t.listeners.map((l) => l.name)).toEqual(["preSave"]);
    t.emit(post({ published: true }));
    t.emit(post({ published: true, publish_date: FUTURE }));
    expect(t.patches).toEqual([]);
    await settle();
    expect(t.patches).toEqual([[{ path: "published", value: false }]]);
  });

  test("a date cleared or moved into the past after rule 1 shows the post again", async () => {
    for (const date of ["", PAST]) {
      const p = openPost({ published: true });
      await p.edit({ publish_date: FUTURE });
      expect(p.data().published, date).toBe(false);
      await p.edit({ publish_date: date });
      // Shown again, and the undo did not count as turning Hidden off: the
      // date stays for the save check to drop, rather than vanishing as typed.
      expect(p.data(), date).toEqual({ published: true, publish_date: date });
      expect(p.patches.length, date).toBe(2);
    }
  });

  test("Hidden someone chose stays on when the date goes", async () => {
    const chosen = openPost({ published: false });
    await chosen.edit({ publish_date: FUTURE });
    await chosen.edit({ publish_date: "" });
    expect(chosen.data()).toEqual({ published: false, publish_date: "" });
    expect(chosen.patches).toEqual([]);

    // Rule 1 hid it, then the editor turned it off and on again: theirs now.
    const moved = openPost({ published: true });
    await moved.edit({ publish_date: FUTURE });
    await moved.edit({ published: true });
    expect(moved.data()).toEqual({ published: true, publish_date: "" });
    await moved.edit({ published: false });
    await moved.edit({ publish_date: FUTURE });
    await moved.edit({ publish_date: "" });
    expect(moved.data()).toEqual({ published: false, publish_date: "" });
  });

  test("other draft changes before a patch lands do not make it look like an edit", async () => {
    const p = openPost({ published: true });
    p.type({ publish_date: FUTURE });
    p.other();
    await p.land();
    expect(p.data().published).toBe(false);
    // The undo is queued; a highlight lands first, then the undo itself.
    p.type({ publish_date: PAST });
    p.other();
    await p.land();
    expect(p.data()).toEqual({ published: true, publish_date: PAST });
  });

  test("opening another entry or leaving posts patches nothing", async () => {
    const t = load();
    t.start();
    t.emit(post({ published: false, publish_date: FUTURE }));
    t.emit(post({ published: true, publish_date: FUTURE }, { path: "_posts/2026-12-09-b.md", slug: "b" }));
    t.emit({ collection: "pages", newRecord: false, path: "pages/a.md", slug: "a", data: { published: true } });
    t.emit({ collection: "pages", newRecord: false, path: "pages/a.md", slug: "a", data: { published: true, publish_date: FUTURE } });
    t.emit(null);
    await settle();
    expect(t.patches).toEqual([]);
  });

  test("registers once, and still checks saves without CMS.editor", () => {
    const t = load({ editor: false });
    expect(t.start()).toBe(true);
    expect(t.start()).toBe(true);
    expect(t.listeners.map((l) => l.name)).toEqual(["preSave"]);
    expect(t.warnings.join(" ")).toMatch(/CMS\.editor is missing/);
  });

  test("posts and pages open with Hidden, and posts keep Date ahead of Publish Date", () => {
    // Hidden is the first field of every collection that has it, as in both
    // sites' own collections. Decap names a new post's file after the FIRST
    // datetime field called date/publishDate/publish_date, so a Publish Date
    // above Date named every unscheduled post after today instead of its Date.
    for (const file of ["config.base.yml", "config-local.base.yml", "config-test.yml"]) {
      // `{{CMS_REPO}}`-style placeholders are filled at render time; unquoted,
      // YAML would read them as flow mappings.
      const config = YAML.parse(readAdmin(file).replace(/\{\{\s*(\w+)\s*\}\}/g, "$1"));
      const names = (collection) => config.collections.find((c) => c.name === collection).fields.map((f) => f.name);
      const posts = names("posts");
      expect(posts[0], file).toBe("published");
      expect(names("pages")[0], file).toBe("published");
      expect(posts.indexOf("date"), file).toBeGreaterThan(-1);
      expect(posts.indexOf("date"), file).toBeLessThan(posts.indexOf("publish_date"));
    }
  });

  test("the Decap bundle the shells pin still ships CMS.editor", () => {
    const pkg = require.resolve("decap-cms/package.json");
    const version = JSON.parse(fs.readFileSync(pkg, "utf8")).version;
    const shell = readAdmin("index.html");
    const pinned = [...shell.matchAll(/decap-cms[@-](\d[\w.]*)\/dist\/decap-cms\.js/g)].map((m) => m[1]);
    expect(pinned).toEqual([version]);
    const bundle = fs.readFileSync(path.join(path.dirname(pkg), "dist", "decap-cms.js"), "utf8");
    for (const key of ["getCurrentEntry:", "applyFieldPatch:", "onEditorChange:"]) {
      expect(bundle, key).toContain(key);
    }
  });
});

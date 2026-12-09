// @lane: local — pure-fs anti-drift lint for the shared Decap editor helpers (#1723)
//
// The #1723 prod-mutate cleanup failed because its Published-toggle
// selector had drifted to `getByRole("checkbox")` while every other spec
// had moved to `getByRole("switch")` (Decap renders it as a switch) — the
// same copy-paste drift cms-unpublish-republish.spec.js hit and fixed in
// PR #407. The fix was to single-source the toggle in e2e/cms-editor-ui.js;
// this lint keeps it single-sourced. It is pure-fs (no browser, sub-second)
// so it runs in the local lane on every PR and fails LOUD the moment a spec
// hand-rolls the selector again — long before a scheduled prod loop would.
const { test, expect } = require("./base");
const fs = require("node:fs");
const path = require("node:path");
const walk = require("acorn-walk");
const { parse, stringValue } = require("./spec-ast");

const E2E_DIR = path.resolve(__dirname);
const HELPER = "cms-editor-ui.js";

// The site switch is "Hidden" (the platform's inverted switch), or a seam's
// plain boolean "Show on site" (current) or "Published" (old). Each query for
// it is found in the PARSED source (e2e/spec-ast.js), never by a regex over
// the text: a comment that mentions a selector is not a call, and a call
// spelled with a string, a looser regex or other spacing still is one.
const SWITCH_NAME = /\b(?:hidden|show on site|published)\b/i;

// The text a name argument matches on: a regex literal's pattern or a
// string's value. null for anything else (a variable, a function).
function nameText(node) {
  if (!node) return null;
  if (node.type === "Literal" && node.regex) return node.regex.pattern;
  return stringValue(node);
}

// Every query for the site switch in `src`: `kind` is "switch" or "checkbox"
// for getByRole(<role>, { name }) and "label" for getByLabel(<name>).
function switchQueries(src) {
  const found = [];
  walk.simple(parse(src), {
    CallExpression(node) {
      const callee = node.callee;
      if (callee.type !== "MemberExpression" || callee.computed) return;
      const method = callee.property.name;
      const [first, second] = node.arguments;
      if (method === "getByLabel") {
        const text = nameText(first);
        if (text !== null && SWITCH_NAME.test(text)) found.push({ kind: "label", line: node.loc.start.line });
        return;
      }
      if (method !== "getByRole") return;
      const role = stringValue(first);
      if (role !== "switch" && role !== "checkbox") return;
      if (!second || second.type !== "ObjectExpression") return;
      const name = second.properties.find(
        (p) => p.type === "Property" && !p.computed && (p.key.name === "name" || p.key.value === "name"),
      );
      const text = name ? nameText(name.value) : null;
      if (text !== null && SWITCH_NAME.test(text)) found.push({ kind: role, line: node.loc.start.line });
    },
  });
  return found;
}

function specFiles() {
  return fs.readdirSync(E2E_DIR).filter((f) => f.endsWith(".spec.js"));
}
function read(f) {
  return fs.readFileSync(path.join(E2E_DIR, f), "utf8");
}
const lines = (queries, kind) => queries.filter((q) => q.kind === kind).map((q) => q.line);

test.describe("cms-editor-ui shared helper — anti-drift lint (#1723)", () => {
  test("the Published switch selector lives ONLY in cms-editor-ui.js", () => {
    for (const f of specFiles()) {
      expect(
        lines(switchQueries(read(f)), "switch"),
        `${f} hand-rolls the Published switch selector — import setPublished / ` +
          `expectPublished / publishedSwitch from ./cms-editor-ui instead, so the ` +
          `selector stays single-sourced and can't drift (#1723).`,
      ).toEqual([]);
    }
    // The helper itself MUST own the canonical selector.
    expect(
      lines(switchQueries(read(HELPER)), "switch").length,
      "cms-editor-ui.js must define the canonical Published switch selector",
    ).toBeGreaterThan(0);
  });

  test("nothing queries Published as a checkbox — the exact #1723 / #407 bug", () => {
    for (const f of [...specFiles(), HELPER]) {
      expect(
        lines(switchQueries(read(f)), "checkbox"),
        `${f}: the Decap Published widget is role="switch", NOT a checkbox — ` +
          `a getByRole("checkbox", { name: /^Published$/ }) is the precise selector ` +
          `drift that silently broke the prod-mutate cleanup (#1723) and the unpublish ` +
          `spec (#407). Use the cms-editor-ui helpers.`,
      ).toEqual([]);
    }
  });

  // A click on the switch found by its label flips it whichever way it was
  // set; with the Hidden switch (on = kept off the site) a "turn it on" click
  // hides the entry. setPublished() reads the state and the inversion first.
  test("no spec clicks the site switch by its label", () => {
    for (const f of specFiles()) {
      expect(
        lines(switchQueries(read(f)), "label"),
        `${f} finds the site switch by its label — use setPublished(page, true|false) ` +
          `from ./cms-editor-ui, which knows the Hidden switch is inverted.`,
      ).toEqual([]);
    }
  });

  test("the switch queries are found however they are spelled, and comments are not queries", () => {
    const kinds = (src) => switchQueries(src).map((q) => q.kind);
    expect(kinds('page.getByRole("switch", { name: /^(Show on site|Published)$/i })')).toEqual(["switch"]);
    expect(kinds('page.getByRole("switch", { name: /^(Hidden|Show on site|Published)$/i })')).toEqual(["switch"]);
    expect(kinds('page.getByRole("switch", { name: "Hidden" })')).toEqual(["switch"]);
    expect(kinds("page.getByRole('checkbox', { name: /^Published$/i })")).toEqual(["checkbox"]);
    expect(kinds("page.getByLabel(/^(Show on site|Published)$/).first().click()")).toEqual(["label"]);
    expect(kinds('page.getByLabel("Hidden").click()')).toEqual(["label"]);
    expect(kinds("page.getByLabel(/Hidden/)")).toEqual(["label"]);
    expect(kinds("page.getByLabel(/^Title$/); page.getByLabel(/^Publish Date/)")).toEqual([]);
    expect(kinds('page.getByRole("switch", { name: /^Featured$/ })')).toEqual([]);
    expect(kinds("// do not write page.getByLabel(/^Hidden$/)\nconst x = 1;")).toEqual([]);
  });

  test("cms-editor-ui exports the shared editor interactions", () => {
    const m = require("./cms-editor-ui");
    for (const fn of [
      "publishedSwitch",
      "setPublished",
      "expectPublished",
      "saveEntry",
      "publishViaUi",
      "openMediaLibrary",
      "mediaLibraryTop",
      "mediaLibraryButton",
      "confirmEditorDelete",
      "deleteConfirmButton",
      "collectionNewLink",
    ]) {
      expect(typeof m[fn], `cms-editor-ui must export ${fn}()`).toBe("function");
    }
  });

  // ── #162 decap bump: the collection-top "new entry" control ───────────
  // The 3.14.1 bump attempt was reverted (v0.1.66 → v0.1.67) partly because
  // cms-smoke's `getByRole("link", {name: /new tag|new entry/i})` click timed
  // out 30 s, twice. Root cause found while retargeting to 3.15.1: Decap's EN
  // `collection.collectionTop.newButton` became "＋ %{collectionLabel}" and
  // 3.15.x sets `newButtonAriaLabel` ("Create entry of type %{collectionLabel}")
  // as `aria-label`, which WINS over the text for the accessible name. The
  // element never moved — only its NAME did — so a hand-rolled name regex is
  // the failure mode, and the fix is to single-source it.
  test("the collection-top new-entry locator lives ONLY in cms-editor-ui.js", () => {
    // A spec matching a link/button on a /new …/ or /create …/ accessible
    // name is hand-rolling collectionNewLink(). The workflow BOARD's own
    // "New Post" control is a different string (`workflow.workflow.newPost`,
    // verified unchanged from 3.12.2 to 3.15.1) and is matched by `/^New/`,
    // which this deliberately does not flag.
    const HAND_ROLLED =
      /getByRole\(\s*["'`](?:link|button)["'`]\s*,\s*\{\s*name:\s*\/[^/\n]*\bnew (?:tag|post|page|project|entry)\b/i;
    const offenders = [];
    for (const f of specFiles()) {
      if (f === HELPER) continue;
      if (HAND_ROLLED.test(read(f))) offenders.push(f);
    }
    expect(
      offenders,
      `these files hand-roll the collection-top new-entry name instead of importing collectionNewLink() from ${HELPER}: ${offenders.join(", ")}`,
    ).toEqual([]);
  });

  test("collectionNewLink tolerates BOTH the 3.12.2 and 3.15.x accessible names", () => {
    // Exercise the regex the helper builds, without a browser: capture the
    // options Playwright would receive. The two real strings are
    //   3.12.2 → "New Tag"                        (text, no aria-label)
    //   3.15.x → "Create entry of type Tag"       (newButtonAriaLabel)
    let captured = null;
    const fakePage = {
      getByRole(role, opts) {
        captured = { role, ...opts };
        return { first: () => "LOCATOR" };
      },
    };
    const { collectionNewLink } = require("./cms-editor-ui");
    expect(collectionNewLink(fakePage, "tag")).toBe("LOCATOR");
    expect(captured.role).toBe("link");
    expect(captured.name.test("New Tag"), "must match the 3.12.2 name").toBe(true);
    expect(
      captured.name.test("Create entry of type Tag"),
      "must match the 3.15.x aria-label name",
    ).toBe(true);
    // Must NOT match a same-page control that merely mentions the label.
    expect(captured.name.test("Tag"), "a bare collection label is not the New control").toBe(false);
  });

  test("mediaLibraryButton finds the library under BOTH the relabeled and Decap's own name", () => {
    // The production shell relabels Decap's "Media" tab "Images & files"
    // (theme/admin/media-library-labels.js, #1003); the local and test shells
    // keep "Media". An exact "Media" match timed out the prod media round trip
    // on adamdaniel.ai once v0.1.176 shipped the relabel.
    let captured = null;
    const fakePage = {
      getByRole(role, opts) {
        captured = { role, ...opts };
        return { first: () => "LOCATOR" };
      },
    };
    const { mediaLibraryButton } = require("./cms-editor-ui");
    expect(mediaLibraryButton(fakePage)).toBe("LOCATOR");
    expect(captured.role).toBe("button");
    expect(captured.name.test("Images & files"), "the production shell's name").toBe(true);
    expect(captured.name.test("Media"), "Decap's own name").toBe(true);
    expect(captured.name.test("Media search"), "a control that only mentions Media").toBe(false);
    expect(captured.name.test("New mentions"), "the New mentions link").toBe(false);
  });

  // ── #1815 delete-phase: prove the editor delete actually DISPATCHED ───
  // Prod runs 26996121665 / 26994473112 failed because the delete leg
  // clicked "Delete published entry", accepted the native window.confirm,
  // then SWALLOWED the optional in-page confirm-button miss — with NO proof
  // Decap had issued the git-data-API delete. onDelete silently no-op'd (no
  // POST /git/trees, no cms/* PR, no deploy) and the failure only surfaced
  // 900s later as "URL never 404s". confirmEditorDelete() now arms a
  // waitForRequest on POST /git/trees BEFORE the click and throws if it
  // never fires. These pure-fs assertions lock that proof-of-dispatch in.
  test("confirmEditorDelete arms a POST /git/trees dispatch proof (#1815)", () => {
    const src = read(HELPER);
    // KEYSTONE: the helper must await Decap's first delete-dispatch network
    // call. Goes red the moment confirmEditorDelete reverts to a
    // fire-and-forget click with no awaited proof — the exact regression.
    expect(
      /waitForRequest/.test(src),
      "confirmEditorDelete must waitForRequest on the delete dispatch (#1815)",
    ).toBe(true);
    expect(
      /git\/trees/.test(src),
      "confirmEditorDelete must match Decap's POST /git/trees delete write (#1815)",
    ).toBe(true);
  });

  test("the in-app delete-confirm selector is a ReDoS-safe flat alternation", () => {
    const src = read(HELPER);
    expect(
      /DELETE_CONFIRM_BUTTON_RE\s*=\s*\/\^\(delete\|confirm\|yes\|ok\)\$\/i/.test(src),
      "cms-editor-ui.js must define DELETE_CONFIRM_BUTTON_RE = /^(delete|confirm|yes|ok)$/i",
    ).toBe(true);
    // No nested quantifier (a `+`/`*`/`{…}` applied to a parenthesised group
    // that itself contains a quantifier) — the editorDeleteButton ReDoS rule.
    expect(
      /\([^)]*[+*][^)]*\)[+*]/.test(src),
      "the delete-confirm/selectors must not nest quantifiers (ReDoS lint)",
    ).toBe(false);
  });

  test("the delete helper does NOT register its own dialog handler (#1815 double-accept regr)", () => {
    // Loop run 27013147945 crashed `dialog.accept: Cannot accept dialog which is
    // already handled!`: cms-editor-ui.js registered a 2nd persistent
    // page.on("dialog", accept) on top of the spec's own. Playwright fires ALL
    // dialog listeners, so the 2nd accept() on a handled dialog rejects. The
    // helper must own NO dialog handler — the CALLER (each spec, at test start)
    // is the single accepter.
    // strip line + block comments so prose mentioning page.on("dialog") in the
    // helper's own docs doesn't false-trip the "no handler in code" check.
    const stripComments = (s) =>
      s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
    const helper = stripComments(read(HELPER));
    expect(
      /page\.on\(\s*["']dialog["']/.test(helper),
      "cms-editor-ui.js must NOT register a page.on(\"dialog\") in code — the spec owns it (#1815)",
    ).toBe(false);
    // ...and each prod-loop spec MUST own exactly that persistent accepter, so
    // the native confirm is accepted (Playwright auto-DISMISSES = cancel).
    for (const f of ["cms-publish-loop-prod-mutate.spec.js", "cms-media-roundtrip.spec.js"]) {
      const src = read(f);
      expect(
        /page\.on\(\s*["']dialog["']\s*,\s*\(?\s*d\s*\)?\s*=>\s*d\.accept\(\)/.test(src),
        `${f} must register a persistent page.on("dialog", d => d.accept()) (#1815)`,
      ).toBe(true);
    }
  });

  test("both prod-loop specs route the delete click through confirmEditorDelete", () => {
    for (const f of [
      "cms-publish-loop-prod-mutate.spec.js",
      "cms-media-roundtrip.spec.js",
    ]) {
      const src = read(f);
      expect(
        /confirmEditorDelete\(/.test(src),
        `${f} must dispatch-verify its delete via confirmEditorDelete (#1815)`,
      ).toBe(true);
    }
  });

  test("the media-library LibraryTop selector lives ONLY in cms-editor-ui.js", () => {
    // Mirrors the Published-switch anti-drift lint above: the brittle
    // `[class*="LibraryTop"]` selector + the open-and-wait sequence were
    // copy-pasted across cms-media-roundtrip.spec.js and
    // admin-no-occlusion.spec.js (#1815). They now live once in
    // cms-editor-ui.js (openMediaLibrary / mediaLibraryTop /
    // MEDIA_LIBRARY_TOP_SELECTOR). Callers that need the literal (e.g. a
    // page.evaluate DOM query) import the exported constant. Fail loud if
    // a spec re-hand-rolls the literal.
    const offenders = [];
    for (const f of specFiles()) {
      if (f === HELPER) continue;
      const src = fs.readFileSync(path.join(E2E_DIR, f), "utf8");
      if (/\[class\*=["']LibraryTop["']\]/.test(src)) offenders.push(f);
    }
    expect(
      offenders,
      `these files hand-roll the LibraryTop selector instead of importing it from ${HELPER}: ${offenders.join(", ")}`,
    ).toEqual([]);
  });
});

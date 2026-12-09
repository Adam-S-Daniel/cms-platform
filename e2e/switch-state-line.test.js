// @lane: local — pure-Node behavioral test for switch-state-line.js (vm sandbox), cms-platform#1177.
/*
 * The Hidden switch (or a seam's plain "Show on site" boolean over the same
 * `published` key) and the archived-PDF switch each get one line of
 * text that says their state in words. This drives the shim's paint() over a
 * minimal fake DOM: the words for each state, the accessible description,
 * the update on a flip, that nothing is re-parented and that a form with no
 * such switch is left alone.
 */
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test, expect } = require("./base");

const SHIM = fs.readFileSync(path.resolve(__dirname, "../theme/admin/switch-state-line.js"), "utf8");

function makeEl(tag, attrs = {}) {
  return {
    tagName: tag.toUpperCase(),
    nodeType: 1,
    attrs: { ...attrs },
    style: {},
    children: [],
    parentElement: null,
    textContent: "",
    scrolled: null,
    focused: false,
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
    // Only the one selector shape the shim uses: "[<attribute>]".
    closest(sel) {
      const m = /^\[([^\]=]+)\]$/.exec(sel);
      if (!m) throw new Error("unsupported selector " + sel);
      for (let n = this; n; n = n.parentElement) if (n.hasAttribute && n.hasAttribute(m[1])) return n;
      return null;
    },
    scrollIntoView(o) { this.scrolled = o || true; },
    focus() { this.focused = true; },
  };
}

function all(root) {
  const out = [];
  (function walk(n) { for (const c of n.children) { out.push(c); walk(c); } })(root);
  return out;
}

// Only the two selector shapes the shim uses: [role="switch"][id^="<prefix>"].
function matches(el, sel) {
  const m = /^\[role="switch"\]\[id\^="([^"]+)"\]$/.exec(sel);
  return Boolean(m) && el.getAttribute("role") === "switch" && el.id.startsWith(m[1]);
}

function sandbox({ hash = "#/collections/media/entries/x", switches = [] } = {}) {
  const body = makeEl("body");
  const toggles = {};
  for (const s of switches) {
    // `hidden: true` is hidden-switch.js's widget: its wrapper holds Decap's own.
    const outer = s.hidden ? body.appendChild(makeEl("div", { "data-cms-hidden-switch": "" })) : body;
    const wrap = outer.appendChild(makeEl("div"));
    toggles[s.id] = wrap.appendChild(makeEl("button", { role: "switch", id: s.id, "aria-checked": String(s.on) }));
  }
  const document = {
    body,
    readyState: "complete",
    querySelectorAll: (sel) => all(body).filter((e) => matches(e, sel)),
    querySelector: (sel) => all(body).find((e) => matches(e, sel)) || null,
    getElementById: (id) => all(body).find((e) => e.id === id) || null,
    createElement: (tag) => makeEl(tag),
    addEventListener() {},
  };
  const window = { location: { hash }, addEventListener() {} };
  const ctx = {
    window, document, console,
    MutationObserver: class { observe() {} },
    setTimeout: (fn) => fn(),
  };
  vm.createContext(ctx);
  vm.runInContext(SHIM, ctx);
  return { api: window.CMSSwitchState, body, toggles, document };
}

const lineOf = (t) => t.parentElement.children.find((c) => c.hasAttribute("data-cms-switch-state"));

test.describe("switch-state-line.js (#1177)", () => {
  test("the words for each switch and state", () => {
    const { api } = sandbox();
    expect(api.stateText("published", true, "media")).toBe("On: visitors see this item once you publish.");
    expect(api.stateText("published", false, "media")).toBe(
      "Off: hidden. Visitors never see this item, even after you publish.",
    );
    expect(api.stateText("published", true, "posts")).toBe("On: visitors see this post once you publish.");
    expect(api.stateText("published", false, "pages")).toContain("this page");
    expect(api.stateText("pdf_public", true, "media")).toBe("On: visitors can download this PDF once you publish.");
    expect(api.stateText("pdf_public", false, "media")).toBe("Off: the PDF stays private.");
    expect(api.stateText("weight", true, "media")).toBeNull();
    // The Hidden switch: on keeps the entry off the site.
    expect(api.stateText("hidden", true, "media")).toBe("On: visitors never see this item, even after you publish.");
    expect(api.stateText("hidden", false, "posts")).toBe("Off: visitors see this post once you publish.");
    // The model's words: no "draft", and "publish" only as the button's verb.
    for (const on of [true, false]) {
      expect(api.stateText("published", on, "media")).not.toMatch(/draft/i);
      expect(api.stateText("hidden", on, "media")).not.toMatch(/draft/i);
    }
  });

  test("the Hidden switch reads inverted: checked means kept off the site", () => {
    const { api, toggles } = sandbox({
      hash: "#/collections/posts/entries/x",
      switches: [{ id: "published-field-5", on: true, hidden: true }],
    });
    api.paint();
    const pub = toggles["published-field-5"];
    expect(lineOf(pub).textContent).toBe("On: visitors never see this post, even after you publish.");
    pub.setAttribute("aria-checked", "false");
    api.paint();
    expect(lineOf(pub).textContent).toBe("Off: visitors see this post once you publish.");
    expect(api.focusPublished()).toBe(true);
    expect(pub.focused).toBe(true);
  });

  test("paints a described, polite line beside each switch and follows a flip", () => {
    const { api, toggles } = sandbox({
      switches: [{ id: "published-field-3", on: true }, { id: "pdf_public-field-7", on: false }],
    });
    api.paint();
    const pub = toggles["published-field-3"];
    const line = lineOf(pub);
    expect(line.textContent).toBe("On: visitors see this item once you publish.");
    expect(line.getAttribute("aria-live")).toBe("polite");
    expect(pub.getAttribute("aria-describedby")).toBe(line.id);
    // Appended to the switch's own wrapper: the switch itself is not moved.
    expect(pub.parentElement.children[0]).toBe(pub);
    expect(lineOf(toggles["pdf_public-field-7"]).textContent).toBe("Off: the PDF stays private.");

    pub.setAttribute("aria-checked", "false");
    api.paint();
    expect(lineOf(pub)).toBe(line);
    expect(line.textContent).toBe("Off: hidden. Visitors never see this item, even after you publish.");
    // Repaints add neither a second line nor a second description token.
    api.paint();
    expect(pub.parentElement.children.filter((c) => c.hasAttribute("data-cms-switch-state"))).toHaveLength(1);
    expect(pub.getAttribute("aria-describedby")).toBe(line.id);
  });

  test("keeps a description Decap already set", () => {
    const { api, toggles } = sandbox({ switches: [{ id: "published-field-1", on: true }] });
    toggles["published-field-1"].setAttribute("aria-describedby", "published-field-1-hint");
    api.paint();
    expect(toggles["published-field-1"].getAttribute("aria-describedby")).toBe(
      "published-field-1-hint published-field-1-state",
    );
  });

  test("a form with no such switch is left alone", () => {
    const { api, body } = sandbox({ switches: [{ id: "featured-field-2", on: true }] });
    const before = all(body).length;
    api.paint();
    expect(all(body).length).toBe(before);
    expect(api.focusPublished()).toBe(false);
  });

  test("focusPublished scrolls to and focuses a plain Show on site switch too", () => {
    const { api, toggles } = sandbox({ switches: [{ id: "published-field-4", on: false }] });
    expect(api.focusPublished()).toBe(true);
    expect(toggles["published-field-4"].focused).toBe(true);
    expect(toggles["published-field-4"].scrolled).toBeTruthy();
  });
});

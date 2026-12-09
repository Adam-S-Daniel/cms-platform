// @lane: local — pure-Node vm sandbox test for hiding Decap's Unpublish item
/*
 * "Published ▾" on a live entry offers Decap's "Unpublish", which deletes the
 * entry and re-files it marked ready to publish, so this site's auto-merge
 * publishes it again; and it was a second way to take an entry off the site
 * beside the "Show on site" switch. publish-button.js CSS-hides that one item,
 * only inside the published-entry dropdown (`PublishedToolbarButton`), never the
 * Publish dropdown, and swallows a selection that arrow keys still reach.
 * Tiny fake DOM, no browser, no timers (the interval callback is captured and
 * driven by hand).
 */
const { test, expect } = require("./base");
const { readAdmin, runInSandbox } = require("./test-support");

const SHIM = readAdmin("publish-button.js");

class El {
  constructor(tag, attrs = {}, children = []) {
    this.tag = tag;
    this.attrs = attrs;
    this.children = [];
    this.parentElement = null;
    const styles = {};
    this.style = {
      getPropertyValue: (k) => styles[k] || "",
      setProperty: (k, v) => {
        this.writes += 1;
        styles[k] = v;
      },
    };
    this.writes = 0;
    for (const c of children) {
      c.parentElement = this;
      this.children.push(c);
    }
  }
  get textContent() {
    return (this.attrs.text || "") + this.children.map((c) => c.textContent).join("");
  }
  getAttribute(n) {
    return n in this.attrs ? this.attrs[n] : null;
  }
  setAttribute(n, v) {
    this.writes += 1;
    this.attrs[n] = String(v);
  }
  matches(sel) {
    const m = /^\[aria-haspopup="true"\]$/.test(sel);
    return m && this.attrs["aria-haspopup"] === "true";
  }
  closest(sel) {
    if (sel !== '[role="menuitem"]') return null;
    for (let el = this; el; el = el.parentElement) if (el.attrs.role === "menuitem") return el;
    return null;
  }
  all(out = []) {
    for (const c of this.children) {
      out.push(c);
      c.all(out);
    }
    return out;
  }
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] || null;
  }
  querySelectorAll(sel) {
    if (sel === '[aria-haspopup="true"]') return this.all().filter((e) => e.attrs["aria-haspopup"] === "true");
    if (sel === '[role="menuitem"]') return this.all().filter((e) => e.attrs.role === "menuitem");
    return [];
  }
}

function dropdown(triggerClass, labels) {
  const items = labels.map((text) => new El("div", { role: "menuitem" }, [new El("span", { text })]));
  const wrapper = new El("div", {}, [
    new El("div", {}, [new El("span", { role: "button", "aria-haspopup": "true", class: "css-1-" + triggerClass })]),
    new El("div", { role: "menu" }, [new El("ul", {}, items)]),
  ]);
  return { wrapper, items };
}

function load() {
  const published = dropdown("PublishedToolbarButton", ["Unpublish", "Duplicate"]);
  const publish = dropdown("PublishButton", ["Publish now", "Unpublish look-alike"]);
  const root = new El("div", {}, [published.wrapper, publish.wrapper]);
  const intervals = [];
  const listeners = [];
  const sandbox = {
    window: { addEventListener() {}, CMSPublishProgress: { get: () => null, subscribe() {} } },
    document: {
      readyState: "complete",
      addEventListener: (type, fn, capture) => listeners.push({ type, fn, capture }),
      getElementById: () => null,
      querySelector: (s) => root.querySelector(s),
      querySelectorAll: (s) => root.querySelectorAll(s),
      createElement: (tag) => new El(tag),
    },
    setInterval: (fn) => intervals.push(fn),
    setTimeout() {},
    console: { info() {}, warn() {} },
  };
  runInSandbox(SHIM, sandbox);
  const fire = (type, target, key) => {
    const ev = {
      type,
      key,
      target,
      prevented: false,
      stopped: false,
      preventDefault() {
        this.prevented = true;
      },
      stopPropagation() {
        this.stopped = true;
      },
    };
    for (const l of listeners) if (l.type === type && l.capture === true) l.fn(ev);
    return ev;
  };
  return { published, publish, fire, tick: () => intervals.forEach((fn) => fn()) };
}

const hidden = (el) =>
  el.style.getPropertyValue("display") === "none" &&
  el.getAttribute("aria-hidden") === "true" &&
  el.getAttribute("tabindex") === "-1";

test.describe("publish-button — Decap's Unpublish is hidden", () => {
  test("the Unpublish item in the published-entry dropdown is hidden; Duplicate stays", () => {
    const { published, tick } = load();
    tick();
    expect(hidden(published.items[0]), "Unpublish").toBe(true);
    expect(published.items[1].style.getPropertyValue("display"), "Duplicate").toBe("");
    expect(published.items[1].getAttribute("aria-hidden"), "Duplicate").toBeNull();
    expect(published.items[0].getAttribute("title"), "no tooltip promising a move to drafts").toBeNull();
  });

  test("the Publish dropdown is never touched, and steady ticks write nothing", () => {
    const { published, publish, tick } = load();
    tick();
    expect(publish.items[1].style.getPropertyValue("display")).toBe("");
    expect(publish.items[1].getAttribute("aria-hidden")).toBeNull();
    const writes = published.items[0].writes;
    tick();
    tick();
    expect(published.items[0].writes).toBe(writes);
  });

  test("a selection that still reaches the hidden item is swallowed; Duplicate passes through", () => {
    const { published, fire, tick } = load();
    tick();
    const label = published.items[0].children[0];
    for (const [type, key] of [["click"], ["keydown", "Enter"], ["keydown", " "]]) {
      const ev = fire(type, label, key);
      expect(ev.prevented && ev.stopped, `${type} ${key || ""}`).toBe(true);
    }
    expect(fire("keydown", label, "ArrowDown").stopped, "arrow keys still move").toBe(false);
    const dup = fire("click", published.items[1].children[0]);
    expect(dup.prevented || dup.stopped, "Duplicate").toBe(false);
  });
});

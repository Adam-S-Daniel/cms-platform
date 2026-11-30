// @lane: local — pure-Node behavioral test for admin-kit.js (vm sandbox)
/*
 * admin-kit.js holds the helpers several admin scripts used to copy:
 * whenCMS (wait for DOM, then poll until Decap is ready or give up) and
 * toast (the role=status pill). Timers and the clock are stubbed, so every
 * step is driven by hand.
 */
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test, expect } = require("./base");

const SRC = fs.readFileSync(path.join(__dirname, "../theme/admin/admin-kit.js"), "utf8");

function load(readyState) {
  const timers = [];
  const listeners = {};
  const appended = [];
  const clock = { now: 0 };
  const sandbox = {
    window: {},
    Date: { now: () => clock.now },
    setTimeout: (fn, ms) => timers.push({ fn, ms }),
    document: {
      readyState,
      addEventListener: (type, fn) => (listeners[type] = fn),
      createElement: () => {
        const el = { attrs: {}, style: {}, removed: false };
        el.setAttribute = (k, v) => (el.attrs[k] = v);
        el.remove = () => (el.removed = true);
        return el;
      },
      body: { appendChild: (el) => appended.push(el) },
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox);
  return { kit: sandbox.window.CMSAdminKit, timers, listeners, appended, clock, sandbox };
}

test("whenCMS runs at once on a parsed DOM and stops when tryFn succeeds", () => {
  const { kit, timers } = load("complete");
  let calls = 0;
  kit.whenCMS(() => ++calls === 3);
  expect(calls).toBe(1);
  expect(timers[0].ms).toBe(100);
  timers.shift().fn();
  timers.shift().fn();
  expect(calls).toBe(3);
  expect(timers).toHaveLength(0);
});

test("whenCMS waits for DOMContentLoaded while the document is loading", () => {
  const { kit, listeners } = load("loading");
  let calls = 0;
  kit.whenCMS(() => ++calls > 0);
  expect(calls).toBe(0);
  listeners.DOMContentLoaded();
  expect(calls).toBe(1);
});

test("whenCMS gives up silently once the timeout passes, measured from the first try", () => {
  const { kit, timers, clock } = load("complete");
  let calls = 0;
  kit.whenCMS(() => {
    calls++;
    return false;
  }, 1000, 250);
  expect(timers[0].ms).toBe(250);
  clock.now = 1000;
  timers.shift().fn(); // at the limit: one more try, then one more poll
  expect(timers).toHaveLength(1);
  clock.now = 1001;
  timers.shift().fn();
  expect(calls).toBe(3);
  expect(timers).toHaveLength(0);
});

test("whenCMS defaults to 30 s, polling every 100 ms", () => {
  const { kit, timers, clock } = load("complete");
  kit.whenCMS(() => false);
  clock.now = 30_000;
  timers.shift().fn();
  expect(timers).toHaveLength(1);
  expect(timers[0].ms).toBe(100);
  clock.now = 30_001;
  timers.shift().fn();
  expect(timers).toHaveLength(0);
});

test("toast appends a marked role=status pill in the shared look that removes itself after ms", () => {
  const { kit, timers, appended } = load("complete");
  kit.toast("Saved.", "data-x-toast", "position:fixed;", 7000);
  expect(appended).toHaveLength(1);
  const t = appended[0];
  expect(t.textContent).toBe("Saved.");
  expect(t.attrs).toEqual({ role: "status", "data-x-toast": "" });
  // The shared look first, so the caller's placement (and any override) wins.
  expect(t.style.cssText).toBe(kit.TOAST_CSS + "position:fixed;");
  expect(kit.TOAST_CSS).toContain("background:var(--cms-ui-toast-bg,#1f2937)");
  expect(kit.TOAST_CSS).toContain("color:var(--cms-ui-toast-text,#fff)");
  expect(timers[0].ms).toBe(7000);
  timers[0].fn();
  expect(t.removed).toBe(true);
});

test("toast never throws when the DOM is not ready", () => {
  const { kit, sandbox } = load("loading");
  sandbox.document.body = null;
  expect(() => kit.toast("x", "data-x", "", 1)).not.toThrow();
});

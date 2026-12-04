// @lane: local — pure-Node behavioral test for position-widget.js (vm sandbox, no browser)
/*
 * cms-platform#1179: the hand-typed Order number became a position picker.
 * This locks the math (midpoint, top, bottom, equal neighbors, the tie-break
 * on file name) and the save gate (isValid refuses a value another item has),
 * by running the real theme/admin/position-widget.js in a vm sandbox with a
 * stand-in createClass/h. The real-editor half is cms-position-widget.spec.js.
 */
const { test, expect } = require("./base");
const { readAdmin, runInSandbox } = require("./test-support");

const SRC = readAdmin("position-widget.js");

function load() {
  const registered = {};
  const sandbox = {
    console: { warn() {} },
    Number,
    String,
    Promise,
    document: { addEventListener() {}, getElementById: () => null, head: { appendChild() {} } },
    window: {},
  };
  sandbox.window.h = (type, props, ...children) => ({ type, props: props || {}, children });
  sandbox.window.createClass = (spec) => spec;
  sandbox.window.CMS = {
    getWidget: () => null,
    registerWidget: (name, control, preview) => {
      registered[name] = { control, preview };
    },
  };
  sandbox.window.CMSAdminKit = { whenCMS: (fn) => fn() };
  runInSandbox(SRC, sandbox);
  return { api: sandbox.window.__positionWidget, registered };
}

// A control instance from the createClass spec, with plain props and state.
function control(spec, props, state) {
  const c = Object.create(spec);
  c.props = Object.assign(
    { field: new Map([["label", "Position in the list"], ["name", "weight"]]), onChange() {} },
    props,
  );
  c.state = Object.assign(spec.getInitialState.call(c), state);
  c.setState = (next) => {
    c.state = Object.assign({}, c.state, next);
  };
  return c;
}

const ITEMS = [
  { title: "C", weight: 3, path: "_x/c.md" },
  { title: "A", weight: 1, path: "_x/a.md" },
  { title: "B", weight: 2, path: "_x/b.md" },
];

test.describe("position-widget.js math (#1179)", () => {
  test("registers the `position` widget and exposes its helpers", () => {
    const { api, registered } = load();
    expect(Object.keys(registered)).toEqual(["position"]);
    for (const k of ["order", "indexOf", "valueAt", "move", "clash"]) expect(typeof api[k]).toBe("function");
  });

  test("site order is by weight, a tie broken on file name, numberless items last", () => {
    const { order } = load().api;
    const o = order([
      { title: "Z", weight: 2, path: "_x/z.md" },
      { title: "none", weight: null, path: "_x/n.md" },
      { title: "Y", weight: "2", path: "_x/y.md" },
      { title: "X", weight: 1.5, path: "_x/x.md" },
    ]);
    expect(o.numbered.map((i) => i.title)).toEqual(["X", "Y", "Z"]);
    expect(o.unnumbered.map((i) => i.title)).toEqual(["none"]);
  });

  test("a move between two neighbors writes the midpoint, keeping the fraction", () => {
    const { order, move } = load().api;
    const { numbered } = order(ITEMS); // A1 B2 C3; edited item at the bottom (slot 3)
    expect(move(numbered, 3, -1)).toEqual({ index: 2, value: 2.5, blocked: null });
    expect(move(numbered, 2, -1).value).toBe(1.5);
    const tight = order([
      { title: "A", weight: 1, path: "a" },
      { title: "B", weight: 1.5, path: "b" },
    ]).numbered;
    expect(move(tight, 2, -1).value).toBe(1.25);
  });

  test("to the top writes the first value minus 1; to the bottom, the last plus 1", () => {
    const { order, move, valueAt } = load().api;
    const { numbered } = order(ITEMS);
    expect(move(numbered, 1, -1).value).toBe(0);
    expect(move(numbered, 2, 1).value).toBe(4);
    expect(move(numbered, 0, -1)).toBeNull();
    expect(move(numbered, 3, 1)).toBeNull();
    expect(valueAt([], 0)).toBe(1);
  });

  test("equal neighbors: no number fits, so the move lands on the nearest free place and says which pair", () => {
    const { order, move } = load().api;
    const { numbered } = order([
      { title: "A", weight: 1, path: "a" },
      { title: "B", weight: 2, path: "b" },
      { title: "C", weight: 2, path: "c" },
      { title: "D", weight: 3, path: "d" },
    ]);
    // From the bottom: slot 3 (between C and D) is free; slot 2 (B|C) is not.
    expect(move(numbered, 4, -1).value).toBe(2.5);
    const up = move(numbered, 3, -1);
    expect(up.index).toBe(1);
    expect(up.value).toBe(1.5);
    expect(up.blocked.map((i) => i.title)).toEqual(["B", "C"]);
    const down = move(numbered, 1, 1);
    expect(down.index).toBe(3);
    expect(down.value).toBe(2.5);
  });

  test("the edited item's slot: by value, a shared value placed by file name, none at the bottom", () => {
    const { order, indexOf } = load().api;
    const { numbered } = order(ITEMS);
    expect(indexOf(numbered, 2.5, "_x/q.md")).toBe(2);
    expect(indexOf(numbered, 2, "_x/a0.md")).toBe(1); // before b.md
    expect(indexOf(numbered, 2, "_x/bz.md")).toBe(2); // after b.md
    expect(indexOf(numbered, null, "")).toBe(3);
    expect(indexOf(numbered, "", "")).toBe(3);
  });
});

test.describe("position-widget.js save gate (#1179)", () => {
  test("isValid refuses a value another item has, naming it", () => {
    const { api, registered } = load();
    const spec = registered.position.control;
    const numbered = api.order([
      { title: "Alpha", weight: 1, path: "a" },
      { title: "Beta", weight: 2, path: "b" },
    ]).numbered;
    const bad = control(spec, { value: 2 }, { status: "loaded", numbered });
    const r = bad.isValid();
    expect(r.error.message).toContain("“Beta” already has this place");
    expect(control(spec, { value: 1.5 }, { status: "loaded", numbered }).isValid()).toBe(true);
  });

  test("equal-neighbor data: Move up never produces a value either neighbor has", () => {
    const { api, registered } = load();
    const spec = registered.position.control;
    const numbered = api.order([
      { title: "A", weight: 1, path: "a" },
      { title: "B", weight: 2, path: "b" },
      { title: "C", weight: 2, path: "c" },
    ]).numbered;
    const written = [];
    const c = control(spec, { value: 3, onChange: (v) => written.push(v) }, { status: "loaded", numbered });
    c.ownPath = "z";
    c.step(-1); // from the bottom: B and C share 2, so it skips to between A and B
    expect(written).toEqual([1.5]);
    expect(c.state.note).toContain("“B” and “C” have the same place number");
    expect(c.state.announce).toBe(`Moved up. Now 2 of 4. ${c.state.note}`);
    c.props.value = 1.5;
    expect(c.isValid()).toBe(true);
  });

  test("before the list loads, or when it failed, only the unchanged stored value saves", () => {
    const { registered } = load();
    const spec = registered.position.control;
    const kept = control(spec, { value: 4 }, { status: "failed" });
    kept.initial = 4;
    expect(kept.isValid()).toBe(true);
    const fresh = control(spec, { value: undefined }, { status: "failed" });
    expect(fresh.isValid().error.message).toContain("could not load the list");
    const loading = control(spec, { value: undefined }, { status: "loading" });
    expect(loading.isValid().error.message).toContain("still loading");
  });

  test("the failed state says the position is unchanged, and writes nothing", () => {
    const { registered } = load();
    const spec = registered.position.control;
    const written = [];
    const c = control(spec, { value: 4, forID: "f1", onChange: (v) => written.push(v) }, { status: "failed" });
    const tree = c.render();
    const text = JSON.stringify(tree);
    expect(text).toContain("Could not load the list; the position is unchanged.");
    c.step(-1);
    expect(written).toEqual([]);
  });

  test("titles go on the page as text children, never as markup", () => {
    const { api, registered } = load();
    const spec = registered.position.control;
    const evil = '<img src=x onerror="alert(1)">';
    const numbered = api.order([{ title: evil, weight: 1, path: "a" }]).numbered;
    const c = control(spec, { value: 2, forID: "f1" }, { status: "loaded", numbered });
    c.ownPath = "z";
    c.entry = () => null;
    const tree = c.render();
    const found = [];
    (function walk(node) {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) return node.forEach(walk);
      expect(node.props.dangerouslySetInnerHTML).toBeUndefined();
      for (const child of node.children.flat()) {
        if (child === evil) found.push(child);
        walk(child);
      }
    })(tree);
    expect(found).toEqual([evil]);
  });

  test("buttons carry their place in the label, and the ends are marked unavailable", () => {
    const { api, registered } = load();
    const spec = registered.position.control;
    const numbered = api.order(ITEMS).numbered;
    const c = control(spec, { value: 0, forID: "f1" }, { status: "loaded", numbered });
    c.ownPath = "z";
    c.entry = () => null;
    const labels = [];
    (function walk(node) {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) return node.forEach(walk);
      if (node.type === "button") labels.push([node.props["aria-label"], node.props["aria-disabled"]]);
      node.children.flat().forEach(walk);
    })(c.render());
    expect(labels).toEqual([
      ["Move up, now 1 of 4", "true"],
      ["Move down, now 1 of 4", "false"],
    ]);
  });
});

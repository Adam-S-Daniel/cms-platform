// @lane: local — pure-Node behavioral test for hidden-switch.js (vm sandbox, no browser)
/*
 * The site switch reads "Hidden", the same word as the list's status, and
 * stores Jekyll's own `published` key inverted. This runs the real
 * theme/admin/hidden-switch.js in a vm sandbox with a stand-in
 * createClass/h and Decap's boolean widget, and checks the two mappings, the
 * wrapper the other scripts read, and that it registers once. The editor
 * half is cms-editorial-workflow.spec.js and cms-editor-aria-contract.spec.js.
 */
const { test, expect } = require("./base");
const { readAdmin, runInSandbox } = require("./test-support");

const SRC = readAdmin("hidden-switch.js");

function load({ stock = { control: "StockBooleanControl", preview: "StockPreview" }, existing = null } = {}) {
  const registered = {};
  const widgets = { boolean: stock, "hidden-switch": existing };
  const sandbox = {
    document: { addEventListener() {} },
    window: {},
  };
  sandbox.window.h = (type, props, ...children) => ({ type, props: props || {}, children });
  sandbox.window.createClass = (spec) => spec;
  let tryRegister = null;
  sandbox.window.CMSAdminKit = { whenCMS: (fn) => { tryRegister = fn; } };
  sandbox.window.CMS = {
    getWidget: (name) => widgets[name] || null,
    registerWidget: (name, control, preview) => {
      registered[name] = { control, preview };
      widgets[name] = { control, preview };
    },
  };
  runInSandbox(SRC, sandbox);
  return { api: sandbox.window.CMSHiddenSwitch, registered, tryRegister };
}

// Render the control the way React would: a fresh instance per render.
function render(control, props) {
  const inst = Object.assign({}, control, { props });
  inst.handleChange = control.handleChange.bind(inst);
  return { tree: control.render.call(inst), inst };
}

test.describe("hidden-switch.js", () => {
  test("only an explicit published: false reads as Hidden", () => {
    const { api } = load();
    expect(api.isHidden(false)).toBe(true);
    for (const v of [true, undefined, null, "false", 0]) expect(api.isHidden(v), String(v)).toBe(false);
    expect(api.publishedFor(true)).toBe(false);
    expect(api.publishedFor(false)).toBe(true);
  });

  test("registers the hidden-switch widget over Decap's own switch, once", () => {
    const { registered, tryRegister } = load();
    expect(tryRegister()).toBe(true);
    expect(Object.keys(registered)).toEqual(["hidden-switch"]);
    expect(tryRegister()).toBe(true);
    expect(Object.keys(registered)).toEqual(["hidden-switch"]);
  });

  test("waits while Decap's boolean widget is not there yet", () => {
    const { registered, tryRegister } = load({ stock: null });
    expect(tryRegister()).toBe(false);
    expect(registered).toEqual({});
  });

  test("leaves a hidden-switch widget something else registered alone", () => {
    const { registered, tryRegister } = load({ existing: { control: "Other" } });
    expect(tryRegister()).toBe(true);
    expect(registered).toEqual({});
  });

  test("the control shows the stored value inverted and stores the flip inverted", () => {
    const { registered, tryRegister, api } = load();
    tryRegister();
    const control = registered["hidden-switch"].control;
    const sent = [];
    const base = { forID: "published-field-1", onChange: (v) => sent.push(v), classNameWrapper: "w" };

    const shown = render(control, { ...base, value: true }).tree;
    // The wrapper the state line and the live-URL reader look for.
    expect(Object.prototype.hasOwnProperty.call(shown.props, api.WRAP_ATTR)).toBe(true);
    const inner = shown.children[0];
    expect(inner.type).toBe("StockBooleanControl");
    expect(inner.props.value).toBe(false);
    expect(inner.props.forID).toBe("published-field-1");
    expect(inner.props.classNameWrapper).toBe("w");

    expect(render(control, { ...base, value: false }).tree.children[0].props.value).toBe(true);
    // No key at all: Jekyll renders it, so the switch is off.
    expect(render(control, { ...base, value: undefined }).tree.children[0].props.value).toBe(false);

    // Turning Hidden on stores published: false; off stores published: true.
    const { tree } = render(control, { ...base, value: true });
    tree.children[0].props.onChange(true);
    tree.children[0].props.onChange(false);
    expect(sent).toEqual([false, true]);
  });

  test("the preview says Hidden only when it is", () => {
    const { registered, tryRegister } = load();
    tryRegister();
    const preview = registered["hidden-switch"].preview;
    expect(preview({ value: false }).children).toEqual(["Hidden"]);
    expect(preview({ value: true }).children).toEqual([""]);
  });
});

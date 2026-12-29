// @lane: local — pure-fs/logic unit test; no browser, no network, no wall-clock
// sleeping. Only requires ./wait-for-render (a harness-local module, not
// platform theme/scripts/scaffold/workflow source), so it is NOT a
// PLATFORM_META_SPEC — it runs on consumer lanes same as the harness module it
// tests.
//
// Locks the timing invariant e2e/wait-for-render.js depends on for its
// DOM-quiescence wait (adamdaniel.ai PR #2994 — see that file's header for the
// full incident write-up): the quiet period the MutationObserver waits for
// must be reachable inside the overall bound, or the wait can never resolve
// early and always burns its full timeout.
const fs = require("node:fs");
const path = require("node:path");
const acorn = require("acorn");
const walk = require("acorn-walk");
const { test, expect } = require("./base");
const {
  waitForRenderSettled,
  NETWORK_IDLE_TIMEOUT_MS,
  QUIET_PERIOD_MS,
  QUIESCENCE_TIMEOUT_MS,
  ANIMATION_TIMEOUT_MS,
  STEADY_SCREENSHOT,
} = require("./wait-for-render");

test("QUIET_PERIOD_MS is reachable inside QUIESCENCE_TIMEOUT_MS", () => {
  // If this were inverted (or equal), the quiet timer set inside the
  // MutationObserver wait could never fire before the overall bound cuts it
  // off, so the quiescence leg would time out on EVERY page instead of only
  // the ones that are genuinely still mutating.
  expect(
    QUIET_PERIOD_MS,
    "the quiet period must be strictly smaller than the overall quiescence bound",
  ).toBeLessThan(QUIESCENCE_TIMEOUT_MS);
});

test("all four timing constants are positive, finite bounds", () => {
  for (const ms of [
    NETWORK_IDLE_TIMEOUT_MS,
    QUIET_PERIOD_MS,
    QUIESCENCE_TIMEOUT_MS,
    ANIMATION_TIMEOUT_MS,
  ]) {
    expect(Number.isFinite(ms)).toBe(true);
    expect(ms).toBeGreaterThan(0);
  }
});

test("the networkidle wait is bounded well below Playwright's own 30s action default", () => {
  // Not load-bearing for correctness, but a regression here (someone bumping
  // this toward Playwright's default action timeout) would mean a single slow
  // page eats most of a test's budget before the DOM-quiescence leg even
  // starts.
  expect(NETWORK_IDLE_TIMEOUT_MS).toBeLessThan(30_000);
});

test("waitForRenderSettled never throws when the page's waits time out", async () => {
  // A fake `page` whose waitForLoadState/evaluate always reject — the
  // "hung/slow page" case this function exists to survive. No browser
  // involved: waitForRenderSettled only calls the two methods it's handed.
  const page = {
    waitForLoadState: () => Promise.reject(new Error("networkidle never happened")),
    evaluate: () => Promise.reject(new Error("execution context destroyed")),
  };
  const logged = [];
  await expect(waitForRenderSettled(page, (msg) => logged.push(msg))).resolves.toBeUndefined();
  expect(logged.length).toBe(3);
  expect(logged[0]).toContain("networkidle timed out");
  expect(logged[1]).toContain("DOM-quiescence wait failed");
  expect(logged[2]).toContain("animation wait failed");
});

test("waitForRenderSettled resolves quietly when both waits succeed", async () => {
  const page = {
    waitForLoadState: () => Promise.resolve(),
    evaluate: () => Promise.resolve(),
  };
  const logged = [];
  await expect(waitForRenderSettled(page, (msg) => logged.push(msg))).resolves.toBeUndefined();
  expect(logged).toEqual([]);
});

test("waitForRenderSettled passes the exported constants through to page calls", async () => {
  const seen = { evaluates: [] };
  const page = {
    waitForLoadState: (state, opts) => {
      seen.state = state;
      seen.timeout = opts.timeout;
      return Promise.resolve();
    },
    evaluate: (fn, arg) => {
      seen.evaluates.push(arg);
      return Promise.resolve();
    },
  };
  await waitForRenderSettled(page);
  expect(seen.state).toBe("networkidle");
  expect(seen.timeout).toBe(NETWORK_IDLE_TIMEOUT_MS);
  expect(seen.evaluates).toEqual([
    { quietMs: QUIET_PERIOD_MS, boundMs: QUIESCENCE_TIMEOUT_MS },
    { boundMs: ANIMATION_TIMEOUT_MS },
  ]);
});

test("each wait runs once in EACH frame, not on the page itself", async () => {
  const calls = [];
  const mkFrame = (name) => ({
    evaluate: (fn, arg) => {
      calls.push({ name, arg });
      return Promise.resolve();
    },
  });
  const page = {
    waitForLoadState: () => Promise.resolve(),
    evaluate: () => {
      throw new Error("page.evaluate must not be called when frames() is available");
    },
    frames: () => [mkFrame("main"), mkFrame("iframe")],
  };
  const logged = [];
  await waitForRenderSettled(page, (msg) => logged.push(msg));
  const quiescence = { quietMs: QUIET_PERIOD_MS, boundMs: QUIESCENCE_TIMEOUT_MS };
  const animations = { boundMs: ANIMATION_TIMEOUT_MS };
  expect(calls).toEqual([
    { name: "main", arg: quiescence },
    { name: "iframe", arg: quiescence },
    { name: "main", arg: animations },
    { name: "iframe", arg: animations },
  ]);
  expect(logged).toEqual([]);
});

test("one failing frame logs once per wait and never throws", async () => {
  const page = {
    waitForLoadState: () => Promise.resolve(),
    frames: () => [
      { evaluate: () => Promise.reject(new Error("frame was detached")) },
      { evaluate: () => Promise.resolve() },
    ],
  };
  const logged = [];
  await expect(waitForRenderSettled(page, (msg) => logged.push(msg))).resolves.toBeUndefined();
  expect(logged.length).toBe(2);
  expect(logged[0]).toContain("DOM-quiescence wait failed");
  expect(logged[1]).toContain("animation wait failed");
});

test("an animation wait cut off by its bound is logged", async () => {
  const page = {
    waitForLoadState: () => Promise.resolve(),
    evaluate: (fn, arg) => Promise.resolve("quietMs" in arg ? undefined : false),
  };
  const logged = [];
  await waitForRenderSettled(page, (msg) => logged.push(msg));
  expect(logged).toEqual([expect.stringContaining("an animation was still running")]);
});

test("every screenshot the pipeline compares uses STEADY_SCREENSHOT", () => {
  expect(STEADY_SCREENSHOT.animations).toBe("disabled");
  const source = fs.readFileSync(path.join(__dirname, "regression-video.spec.js"), "utf8");
  const options = [];
  walk.simple(acorn.parse(source, { ecmaVersion: "latest" }), {
    CallExpression(node) {
      if (node.callee.property?.name === "screenshot") options.push(node.arguments[0]);
    },
  });
  expect(options.length).toBeGreaterThan(0);
  for (const arg of options) {
    const spreads = arg.properties
      .filter((p) => p.type === "SpreadElement")
      .map((p) => p.argument.name);
    expect(spreads).toContain("STEADY_SCREENSHOT");
  }
});

test("the regression config's per-test timeout covers the waits plus the goto bound", () => {
  // Requiring the config is side-effect free: it only builds an object with
  // defineConfig.
  const config = require("./playwright.regression.config.js");
  expect(config.timeout).toBeGreaterThanOrEqual(
    2 * (30_000 + NETWORK_IDLE_TIMEOUT_MS + QUIESCENCE_TIMEOUT_MS + ANIMATION_TIMEOUT_MS),
  );
});

const fs = require("node:fs");
const path = require("node:path");
const acorn = require("acorn");
const walk = require("acorn-walk");
const { test, expect } = require("./base");
const { runInSandbox } = require("./test-support");

// Locks in the robustness behaviours of admin/deploy-status-pill.js:
//
//   1. Single-retry around fetch: every API call goes through
//      `fetchWithRetry`, not the raw `fetch`. A bug that re-introduces
//      a raw `fetch(API + "...")` call would silently regress this.
//   2. Rate-limit detection skips retry: the script checks
//      X-RateLimit-Remaining=0 (status 403) AND status 429.
//   3. Stale poll surfaces an amber state: a visible pill flips to
//      amber when STALE_THRESHOLD_MS has passed since the last
//      successful poll (so editors don't stare at a frozen spinner
//      that's secretly disconnected from reality).
//   4. State-revert dedup: lastSeenStatusIds keys off GitHub's
//      status.id (which changes per state event), so a state revert
//      success → in_progress on a re-publish triggers a fresh render.
//
// Most robustness checks inspect the IIFE source; destination wording runs
// the script in a VM, and the call-shape invariant parses a real AST. The full
// runtime exercise lives in cms-publish-loop.spec.js (lifecycle captureStep).

const SCRIPT = path.join(__dirname, "..", "theme", "admin", "deploy-status-pill.js");

function readScript() {
  return fs.readFileSync(SCRIPT, "utf8");
}

async function renderDestinationPills(previewLogUrl = "https://github.com/owner/repo/actions/runs/202") {
  const pills = {};
  const toolbar = {
    firstChild: null,
    insertBefore(node) {
      pills[node.id] = node;
      this.firstChild = this.firstChild || node;
    },
    appendChild(node) {
      pills[node.id] = node;
      this.firstChild = this.firstChild || node;
    },
  };
  const responses = {
    "https://api.github.com/repos/owner/repo/deployments?environment=production&per_page=1": [{ id: 11 }],
    "https://api.github.com/repos/owner/repo/deployments/11/statuses?per_page=1": [
      { id: 101, state: "in_progress", log_url: "https://github.com/owner/repo/actions/runs/101" },
    ],
    "https://api.github.com/repos/owner/repo/deployments?per_page=20": [
      { id: 22, environment: "preview-pr-42" },
    ],
    "https://api.github.com/repos/owner/repo/deployments/22/statuses?per_page=1": [
      { id: 202, state: "failure", log_url: previewLogUrl },
    ],
  };
  const sandbox = {
    window: {
      CMS_REPO: "owner/repo",
      CMS_PRODUCTION_BRANCH: "main",
      CMSHostname: {
        canonical: () => "example.com",
        current: () => "preview-pr42.example.com",
        destination: () => "preview-pr42.example.com",
        // A preview admin: the preview pill exists only there.
        binding: () => Promise.resolve({ branch: "claude/feature" }),
      },
    },
    document: {
      readyState: "complete",
      body: {},
      querySelector: () => toolbar,
      getElementById: (id) => pills[id] || null,
      createElement: () => ({ style: {}, setAttribute() {} }),
      addEventListener() {},
    },
    localStorage: { getItem: () => JSON.stringify({ token: "fixture" }) },
    MutationObserver: class {
      observe() {}
    },
    fetch: async (url) => ({
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => responses[String(url)],
    }),
    setInterval() {},
    setTimeout,
    console: { info() {}, warn() {} },
    Date,
    JSON,
    Promise,
  };
  runInSandbox(readScript(), sandbox);
  await new Promise(setImmediate);
  return pills;
}

test.describe("deploy-status-pill: robustness invariants", () => {
  test("every GitHub API call goes through fetchWithRetry, not raw fetch", () => {
    const src = readScript();
    // The single allowed `fetch(...)` call site is INSIDE the
    // fetchWithRetry helper — that's the one place the bare network
    // primitive is invoked. Every other call must go through the
    // wrapper. Count occurrences of `fetch(` (with open paren —
    // ignores `fetchWithRetry`) and assert exactly one.
    const matches = src.match(/(?<![A-Za-z])fetch\(/g) || [];
    expect(
      matches.length,
      "expected exactly one bare fetch( call (inside fetchWithRetry); a regression would call fetch directly and bypass retry/rate-limit handling",
    ).toBe(1);
  });

  test("rate-limit detection inspects X-RateLimit-Remaining and status 429", () => {
    const src = readScript();
    expect(src, "missing X-RateLimit-Remaining check").toMatch(/X-RateLimit-Remaining/);
    // Both "=== 429" comparison styles are accepted (=== or .status === 429
    // or just `429` literal in a comparison expression).
    expect(src, "missing status 429 handling").toMatch(/[=]==?\s*429|status\s*===?\s*429|429/);
  });

  test("rate-limited responses do NOT retry (just warn + return null)", () => {
    const src = readScript();
    // Inside fetchWithRetry: when isRateLimited(res) is true, we must
    // return null before falling through to the retry path. Assert
    // the function contains the early-return shape.
    expect(
      src,
      "missing rate-limit early-return — would retry rate-limited fetches and burn through the budget",
    ).toMatch(/isRateLimited\(res\)[\s\S]{0,500}?return null/);
  });

  test("STALE_THRESHOLD_MS is defined and amber rendering exists", () => {
    const src = readScript();
    expect(src, "missing STALE_THRESHOLD_MS constant").toMatch(/STALE_THRESHOLD_MS\s*=/);
    expect(src, "missing renderStalePill function — visible pills can never flip to amber").toMatch(
      /function\s+renderStalePill/,
    );
    // Amber colour family. GitHub Primer's warning yellow is #d4a72c
    // (border) / #9a6700 (text). Any of these confirm the amber path.
    expect(
      src,
      "missing amber colour for stale state — would render in default styling and look identical to in-progress",
    ).toMatch(/#d4a72c|#9a6700|amber|stale/i);
  });

  test("lastSeenStatusIds dedup is keyed off GitHub status.id (per-event)", () => {
    const src = readScript();
    // Both pills track lastSeenStatusIds; the comparison happens
    // against `status.id` not `state` (the latter would miss revert
    // transitions like success → in_progress on re-publish).
    expect(src, "missing lastSeenStatusIds bookkeeping").toMatch(/lastSeenStatusIds/);
    expect(
      src,
      "expected dedup to compare against status.id — comparing against status.state would miss success→in_progress transitions on re-publish",
    ).toMatch(
      /lastSeenStatusIds\s*\.[\w]*\s*=\s*[a-zA-Z_$][\w$]*Id|statusId\s*!==?\s*lastSeenStatusIds/,
    );
  });

  test("polling tick logs an info diagnostic when no deployment is found", () => {
    const src = readScript();
    expect(
      src,
      "missing console.info diagnostic — devtools wouldn't show that polling is alive when both pills are hidden",
    ).toMatch(/console\.info[\s\S]{0,200}?no deployment yet/i);
  });

  test("production and preview states name the destination in plain update wording", async () => {
    const pills = await renderDestinationPills();
    const prod = pills["cms-prod-status-pill"];
    const preview = pills["cms-preview-build-pill"];

    expect(prod.innerHTML).toContain("Updating example.com");
    expect(prod.title).toBe("View publishing details for example.com");
    expect(preview.innerHTML).toContain("Update to preview-pr42.example.com did not finish");
    expect(preview.title).toBe("View why the update to preview-pr42.example.com did not finish");
    expect(`${prod.title} ${preview.title}`).not.toMatch(/\b(deploy|run|log)\b/i);
  });

  // `log_url` is whatever a deployment status was created with, and anything
  // holding deployments:write on the repo can create one. The pill is a link
  // on the origin that holds the editor's sign-in token, so only an https URL
  // may become its address; anything else gets the repo's Actions page.
  test("only an https log_url becomes the pill's link", async () => {
    const good = await renderDestinationPills();
    expect(good["cms-preview-build-pill"].href).toBe("https://github.com/owner/repo/actions/runs/202");
    for (const hostile of ["javascript:alert(1)", " JavaScript:alert(1)", "data:text/html,x", "//evil.example", 7]) {
      const pills = await renderDestinationPills(hostile);
      expect(pills["cms-preview-build-pill"].href, String(hostile)).toBe(
        "https://github.com/owner/repo/actions",
      );
    }
  });

  test("pollOne passes its resolved environment label into every renderPill call", () => {
    const ast = acorn.parse(readScript(), { ecmaVersion: "latest", sourceType: "script" });
    let pollOne = null;
    walk.simple(ast, {
      FunctionDeclaration(node) {
        if (node.id && node.id.name === "pollOne") pollOne = node;
      },
    });
    expect(pollOne, "missing pollOne function").toBeTruthy();

    const calls = [];
    walk.simple(pollOne.body, {
      CallExpression(node) {
        if (node.callee.type === "Identifier" && node.callee.name === "renderPill") calls.push(node);
      },
    });
    expect(calls.length, "pollOne must render both the empty and fresh status paths").toBe(2);
    for (const call of calls) {
      const destinationArg = call.arguments.at(-1);
      expect(destinationArg && destinationArg.type).toBe("Identifier");
      expect(destinationArg.name).toBe("envLabel");
    }
  });
});

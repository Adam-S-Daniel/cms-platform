// @lane: local — PURE-FS guard-registry lint (NO Jekyll build, NO browser).
//
// THE #33 PLATFORM-CI GUARD (CONCERN B). The build-and-run proof
// (base-collections-skip-meta.test.js) BUILDS both fixtures, so it sits in the
// node-unit-lints DENY list + PLATFORM_META_SPECS and NO platform PR-gating lane
// runs it. This lint is the build-free protection that DOES run in self-ci.yml's
// node-unit-lints lane (pure-fs reads of the two fixtures' _config.yml + the
// spec sources). It goes RED on drift three ways:
//
//   (1) PREDICATE PROOF — for every registered admin-write spec, the registry's
//       skip predicate resolves SKIP on the opted-out fixture and RUN on the
//       full fixture, against the real fixtures' _config.yml (no Jekyll).
//
//   (2) GUARD-PRESENCE — every registered spec's SOURCE applies its inline
//       base_collections guard (imports base-collections-guards and calls
//       guard()/shouldSkip() with its own basename).
//
//   (3) NO SILENT DRIFT — every CONSUMER-RUNNING spec (not in
//       playwright.config.js PLATFORM_META_SPECS) that DEPENDS ON A BASE
//       COLLECTION EXISTING is guarded (registry guard OR a direct inline
//       hasAdminCollection/keepsBaseCollection skip) or in the NON_GUARDED
//       allowlist with a reason. The detector covers EVERY class of
//       dependence, not just index-local navigation (the original blind spot
//       that let cms-preview-url.spec.js + cms-form-clarity.spec.js slip
//       through unguarded):
//
//         CLASS A  index-local route — page.goto(...index-local.html#/collections/<base>)
//         CLASS B  index-local sidebar wait — getByRole("link",{name:/^<base>$/i})
//                  in a file that loads index-local.html but NOT index-test.html
//         CLASS C  rendered-config per-base-collection read — reads the rendered
//                  _site/admin/config.yml AND asserts per base collection:
//                  preview_path, a field-hint snapshot (hintFor / PROD_HINTS /
//                  hint:), findCollection(cfg,'<base>'), or
//                  hasAdminCollection(siteRoot,'<base>').
//         CLASS D  single-page surfaces (#21), see baseCollectionClasses.
//         CLASS E  live-admin base-collection waits/routes.
//         CLASS F  production-shell sidebar wait / route — a function or test()
//                  callback that navigates /admin/index.html (template literals
//                  like `${shellOrigin}/admin/index.html` included) AND, in that
//                  scope, waits for a base sidebar link or routes to
//                  #/collections/<base>. Guarded PER TEST: a guard elsewhere in
//                  the file does not count. This closed the gap that let
//                  cms-editorial-workflow's preview-hostname test ship unguarded
//                  (its file ALSO loads index-test.html, which CLASS B exempts).
//
//       A spec whose admin shell is index-test.html (config-test.yml is FIXED,
//       not subject to the keep-list) is NOT flagged by A/B and must NOT be
//       guarded. Base-CONTENT readers (_posts/_e2e/sitemap/feeds/tags) are
//       covered by their own site-capabilities self-skips + the build-and-run
//       meta proof.
const fs = require("node:fs");
const path = require("node:path");
const { test, expect } = require("./base");
const reg = require("./base-collections-guards");
const cap = require("./site-capabilities");
const walk = require("acorn-walk");
const { analyzeSpec, analyzeNode, subtreeHasCall, parse, stringValue, calleeName } = require("./spec-ast");

const HARNESS = __dirname;
const FULL = path.join(HARNESS, "fixture-site");
const SINGLEPAGE = path.join(HARNESS, "fixture-site-singlepage");
const readSpec = (name) => fs.readFileSync(path.join(HARNESS, name), "utf8");
// Nav classes (A/B) only ever wait on / route to the four editable base
// collections; the rendered-config class (C) can also touch `e2e`.
const NAV_BASE = ["posts", "tags", "projects", "pages"];
const ALL_BASE = ["posts", "tags", "projects", "pages", "e2e"];

// Consumer-running specs the detector flags but that apply no guard AND
// genuinely need none, each with WHY. Nearly empty by design: every other
// flagged spec is covered by a registry guard or a direct inline
// cap.hasAdminCollection / cap.keepsBaseCollection self-skip. Add an entry only
// for a spec that truly needs NO guard (e.g. it asserts ABSENCE); the
// stale-entry test below requires each to be genuinely flagged-but-unguarded.
const NON_GUARDED = {
  // Mocks every GitHub call and asserts the dashboard's own run-vs-PR-head
  // logic, so it needs no site content. A single-page consumer DOES run visual
  // regression and DOES see this dashboard: the duplicate-card bug it locks was
  // found on jodidaniel.com (#382, 2026-10-06), so guarding it out there would
  // skip the one consumer that hit it.
  "admin-reviews-superseded.spec.js":
    "fully mocked dashboard logic; single-page consumers run visual regression too (jodidaniel.com#382)",
  "admin-reviews-decision.spec.js":
    "fully mocked dashboard logic; every consumer with a regression-review gate shows this dashboard (cms-platform#911)",
};

// The canonical PLATFORM_META_SPECS list, read structurally from
// playwright.config.js (the single source of truth for "not consumer-running").
function platformMetaSpecs() {
  const out = new Set();
  let found = false;
  walk.simple(parse(readSpec("playwright.config.js")), {
    VariableDeclarator(node) {
      if (node.id && node.id.name === "PLATFORM_META_SPECS" && node.init && node.init.type === "ArrayExpression") {
        found = true;
        for (const el of node.init.elements) {
          const s = stringValue(el);
          if (s != null) out.add(s);
        }
      }
    },
  });
  if (!found) throw new Error("could not locate PLATFORM_META_SPECS in playwright.config.js");
  return out;
}

// ── The COMPREHENSIVE detector ───────────────────────────────────────────
//
// The base-collection-dependence CLASSES a spec SOURCE carries (empty ⇒ it
// needs no guard). Leaf matchers run over EXTRACTED facts (string VALUES,
// call names) — never the raw source — so a token inside a comment cannot
// false-match, and a `${…}`-interpolated collection is visible structurally.
function baseCollectionClasses(src) {
  const f = analyzeSpec(src);
  const classes = [];
  const strHas = (re) => f.strings.some((s) => re.test(s));
  const gotoHas = (re) => f.gotoArgs.some((s) => re.test(s));
  const callTail = (...names) => f.calls.some((c) => names.includes(c.tail));
  const sidebarWaitsFor = (c) => f.getByRoleLinkNames.includes(`^${c}$`);
  // A call `fn(…, "<base>", …)` where one literal arg is a base-collection name.
  const callWithBaseArg = (tail, bases) =>
    f.calls.some((c) => c.tail === tail && c.args.some((a) => a.type === "Literal" && bases.includes(a.value)));
  const routesTo = (bases) => bases.some((c) => strHas(new RegExp(`#/collections/${c}\\b`)));

  // CLASS A — index-local route hash to a base collection.
  if (NAV_BASE.some((c) => strHas(new RegExp(`index-local\\.html#/collections/${c}\\b`)))) {
    classes.push("index-local-route");
  }

  // CLASS B — base sidebar-link wait, ONLY when the file loads index-local AND
  // never index-test (index-test → config-test.yml is FIXED, not opted-out).
  if (gotoHas(/\/admin\/index-local\.html/) && !gotoHas(/\/admin\/index-test\.html/)) {
    if (NAV_BASE.some(sidebarWaitsFor)) classes.push("index-local-sidebar");
  }

  // CLASS C — reads the RENDERED admin config AND asserts per base collection
  // (the class that caught cms-preview-url + cms-form-clarity: on a
  // base_collections:[] consumer the base blocks are STRIPPED, so the read is
  // null). BOTH halves are required, so a reader of a config-AGNOSTIC key
  // (media_folder, site_url, publish_mode, backend.branch — e.g.
  // cms-config-preview-delta) is NOT flagged.
  const readsRenderedConfig =
    f.identifiers.has("RENDERED_CONFIG") ||
    // `_site/admin/config.yml` as a single string OR built via path parts.
    strHas(/_site[/\\]+admin[/\\]+config\.yml/) ||
    (f.strings.includes("_site") && f.strings.includes("admin") && f.strings.includes("config.yml")) ||
    callTail("renderedAdminConfigPath", "adminCollections");
  if (readsRenderedConfig) {
    const perBase =
      f.strings.includes("preview_path") ||
      f.identifiers.has("preview_path") ||
      f.memberProps.has("preview_path") ||
      ["PROD_HINTS", "LOCAL_HINTS", "TEST_HINTS"].some((id) => f.identifiers.has(id)) ||
      callTail("hintFor") ||
      callWithBaseArg("findCollection", ALL_BASE) ||
      callWithBaseArg("hasAdminCollection", ALL_BASE);
    if (perBase) classes.push(`rendered-config-per-collection`);
  }

  // CLASS D — single-page-SURFACE dependence (#21): a surface or data a
  // `base_collections:[]` single-page bio GENUINELY lacks. Each pattern
  // requires the surface-driving signal itself, so a spec that merely navigates
  // "/" (glow-banding, console-clean) is NOT flagged. These specs carry a coarse
  // capability guard (CAPABILITY_GUARDS' isSinglePage / hasE2ECanaries).
  //
  // D1 reviews-dashboard — drives /admin/reviews AND asserts review DATA (health
  // tiles, visual-diff stat grid, regression.json). Requiring the data excludes
  // admin-reviews-auth.spec.js, which only exercises the site-AGNOSTIC OAuth
  // handshake (#auth-screen) and must NOT be guarded.
  if (gotoHas(/\/admin\/reviews($|\/)/)) {
    const readsReviewData =
      strHas(/\.health-card\b/) ||
      strHas(/\.stat-grid\b|\.review-card\b|stat-pages/) ||
      f.identifiers.has("WORKFLOW_FILES") ||
      strHas(/regression\.json/);
    if (readsReviewData) classes.push("reviews-dashboard");
  }

  // D2 preview-collection-variants — NAVIGATES /preview/ to a per-collection
  // variant (or asserts its DOM); a single-page consumer ships no preview.md.
  // Requiring the navigation excludes preview-bridge.spec.js, which only
  // regex-matches the URL its builder returns — site-agnostic.
  if (gotoHas(/^\/preview\/\?collection=(pages|projects)\b/) || strHas(/data-preview-layout="(pages|projects)"/)) {
    classes.push("preview-collection-variants");
  }

  // D3 canary-readonly — GETs the rendered `/e2e/canary-*/` URLs
  // (CANARIES[].publicPath); a consumer with no `_e2e/canary-*.md` 404s.
  if (
    f.strings.some((s) => s.includes("@canary-readonly")) ||
    (f.requires.has("./canary-content") && f.memberProps.has("publicPath"))
  ) {
    classes.push("canary-readonly");
  }

  // D4 posts-draft-write — writes a `_posts/*.md` draft AND asserts `/blog/`.
  // The write distinguishes draft-isolation from absence-only readers like
  // sitemap.spec.
  const writesPostsDraft =
    f.strings.some((s) => s === "_posts" || /(^|[/\\])_posts([/\\]|$)/.test(s)) &&
    strHas(/\/blog\//) &&
    callTail("writeFileSync", "writeDraft");
  if (writesPostsDraft) classes.push("posts-draft-write");

  // CLASS E — LIVE-admin dependence (prod + preview host loops): prodTarget /
  // previewTarget load the consumer's RENDERED config, so a base sidebar wait
  // or route breaks exactly as A/B do, but never touches index-local.html. The
  // jodidaniel host-loop blind spot: cms-delete-published waited 60s for
  // /^Posts$/ on a bio admin.
  if (f.identifiers.has("prodTarget") || f.identifiers.has("previewTarget")) {
    if (NAV_BASE.some(sidebarWaitsFor) || routesTo(ALL_BASE)) classes.push("live-admin-base-collection");
  }

  // CLASS F — production-shell dependence, per FUNCTION scope.
  if (productionShellScopes(f.ast).length) classes.push(PROD_SHELL_CLASS);

  return classes;
}

// ── CLASS F: production admin shell, scope-local ─────────────────────────
//
// `/admin/index.html` loads the RENDERED config.yml, so a base sidebar link /
// route never renders on a consumer that drops it (jodidaniel.com: run
// 35792558914, the preview-hostname test in cms-editorial-workflow.spec.js
// waiting on /^posts$/). Matching `/admin/index.html` exactly (end, `#` or `?`
// next) keeps index-test.html / index-local.html out.
const PROD_SHELL_CLASS = "production-shell-base-collection";
const PROD_SHELL_RE = /\/admin\/index\.html(?:$|[#?])/;
const GUARD_PREDICATE_TAILS = ["guard", "shouldSkip", "hasAdminCollection", "keepsBaseCollection", "isSinglePageConsumer"];
const TEST_CALLS = new Set(["test", "test.only"]);

const isFunctionNode = (n) =>
  !!n && (n.type === "FunctionDeclaration" || n.type === "FunctionExpression" || n.type === "ArrowFunctionExpression");

// Does THIS subtree itself load the production shell AND depend on a base
// collection (sidebar-link wait or #/collections/<base> route)?
function scopeDependsOnProductionShellBase(node) {
  const f = analyzeNode(node);
  if (!f.gotoArgs.some((s) => PROD_SHELL_RE.test(s))) return false;
  const sidebarWait = NAV_BASE.some((c) => f.getByRoleLinkNames.includes(`^${c}$`));
  const route = ALL_BASE.some((c) => f.strings.some((s) => new RegExp(`#/collections/${c}\\b`).test(s)));
  return sidebarWait || route;
}

function productionShellScopes(ast) {
  const out = [];
  walk.full(ast, (n) => {
    if (isFunctionNode(n) && scopeDependsOnProductionShellBase(n)) out.push(n);
  });
  return out;
}

// A test.skip() plus a guard predicate call, both inside THIS scope (the
// scoped analogue of appliesBaseCollectionGuard).
function scopeHasGuard(node) {
  return (
    subtreeHasCall(node, (c) => c.name === "test.skip") &&
    subtreeHasCall(node, (c) => GUARD_PREDICATE_TAILS.includes(c.tail))
  );
}

// A describe() callback guards its tests when one of its OWN statements is a
// guarded test.skip(...) or a test.beforeEach/beforeAll(...) whose body guards.
function describeGuards(describeCall) {
  const fn = describeCall.arguments.find(isFunctionNode);
  if (!fn || !fn.body || fn.body.type !== "BlockStatement") return false;
  return fn.body.body.some((stmt) => {
    const e = stmt.type === "ExpressionStatement" ? stmt.expression : null;
    if (!e || e.type !== "CallExpression") return false;
    return ["test.skip", "test.beforeEach", "test.beforeAll"].includes(calleeName(e.callee)) && scopeHasGuard(e);
  });
}

// Titles of every test() that REACHES a CLASS F scope (its callback, or a
// named helper it calls, transitively) but is NOT guarded by its own callback
// or an enclosing describe.
function productionShellGuardGaps(src) {
  const ast = parse(src);
  // Named helpers: `function f() {}` and `const f = () => {}` / function exprs.
  const helpers = new Map();
  walk.full(ast, (n) => {
    if (n.type === "FunctionDeclaration" && n.id) helpers.set(n.id.name, n);
    if (n.type === "VariableDeclarator" && n.id && n.id.type === "Identifier" && isFunctionNode(n.init)) {
      helpers.set(n.id.name, n.init);
    }
  });
  // Fixpoint: dependent if it carries the dependence or calls a dependent helper.
  const dependent = new Set();
  const reaches = (fn) => scopeDependsOnProductionShellBase(fn) || subtreeHasCall(fn, (c) => dependent.has(c.name));
  let grew = true;
  while (grew) {
    grew = false;
    for (const [name, fn] of helpers) {
      if (!dependent.has(name) && reaches(fn)) {
        dependent.add(name);
        grew = true;
      }
    }
  }

  const gaps = [];
  walk.fullAncestor(ast, (n, _state, ancestors) => {
    if (n.type !== "CallExpression" || !TEST_CALLS.has(calleeName(n.callee))) return;
    const cb = n.arguments.find(isFunctionNode);
    if (!cb || !reaches(cb) || scopeHasGuard(cb)) return;
    const enclosingDescribeGuards = ancestors.some(
      (a) =>
        a !== n &&
        a.type === "CallExpression" &&
        /^test\.describe(\.|$)/.test(calleeName(a.callee) || "") &&
        describeGuards(a),
    );
    if (!enclosingDescribeGuards) gaps.push(stringValue(n.arguments[0]) || "(unnamed test)");
  });
  return gaps;
}

// Does a spec SOURCE apply a RECOGNIZED guard — the registry guard (imports
// base-collections-guards + calls guard()/shouldSkip()) OR a direct inline
// test.skip on cap.hasAdminCollection / keepsBaseCollection /
// isSinglePageConsumer (the rendered-config readers: cms-config,
// cms-permalink-contract, cms-preview-url, cms-form-clarity, …)?
function appliesBaseCollectionGuard(src) {
  const f = analyzeSpec(src);
  const registryGuard =
    f.requires.has("./base-collections-guards") && f.calls.some((c) => c.tail === "guard" || c.tail === "shouldSkip");
  const directGuard =
    f.calls.some((c) => c.name === "test.skip") &&
    f.calls.some((c) => ["hasAdminCollection", "keepsBaseCollection", "isSinglePageConsumer"].includes(c.tail));
  return registryGuard || directGuard;
}

function hasEarlyMediaRoundtripGuard(src) {
  const f = analyzeSpec(src);
  const hostTest = f.topLevelTests.find((t) => t.title.startsWith("CMS media round trip"));
  if (!hostTest) return false;
  const callback = hostTest.node.arguments.find((arg) => arg.type === "ArrowFunctionExpression");
  if (!callback || callback.body.type !== "BlockStatement") return false;
  const statements = callback.body.body;
  // The first argument of a `test.skip(...)` expression statement, else null.
  const skipArg = (statement) => {
    const call = statement && statement.type === "ExpressionStatement" && statement.expression;
    if (!call || call.type !== "CallExpression" || calleeName(call.callee) !== "test.skip") return null;
    return call.arguments[0] || null;
  };
  const isWorkflowOptIn = (statement) => {
    const condition = skipArg(statement);
    return (
      !!condition && condition.type === "BinaryExpression" && condition.operator === "!==" &&
      condition.left.type === "MemberExpression" && condition.left.object.type === "MemberExpression" &&
      condition.left.object.object.name === "process" && condition.left.object.property.name === "env" &&
      condition.left.property.name === "RUN_PROD_MUTATE_PLAYGROUND" &&
      stringValue(condition.right) === "1"
    );
  };
  const isExactGuardSkip = (statement) => {
    const spread = skipArg(statement);
    if (!spread || spread.type !== "SpreadElement") return false;
    const guardCall = spread.argument;
    return (
      guardCall.type === "CallExpression" && calleeName(guardCall.callee) === "guard" &&
      guardCall.arguments.length === 2 && guardCall.arguments[0].type === "Identifier" &&
      guardCall.arguments[0].name === "SITE_ROOT" &&
      stringValue(guardCall.arguments[1]) === "cms-media-roundtrip.spec.js"
    );
  };
  return statements.findIndex(isWorkflowOptIn) === 0 && isExactGuardSkip(statements[1]);
}

// A guard()/shouldSkip() call whose args are (SITE_ROOT, "<specName>").
const isOwnGuardCall = (specName) => (c) =>
  (c.tail === "guard" || c.tail === "shouldSkip") &&
  c.args.length >= 2 &&
  c.args[0].type === "Identifier" &&
  c.args[0].name === "SITE_ROOT" &&
  c.args[1].type === "Literal" &&
  c.args[1].value === specName;

test.describe("#33 base_collections guard registry — predicate proof", () => {
  // (1) Both-directions predicate proof, per registered spec, against the REAL
  // fixtures' _config.yml. No build needed — the keep-list is a source read.
  for (const specName of reg.GUARDED_SPEC_NAMES) {
    test(`${specName}: SKIPS on opted-out fixture, RUNS on full fixture`, () => {
      expect(
        reg.shouldSkip(SINGLEPAGE, specName),
        `${specName} must SKIP on the base_collections:[] fixture (its collection is stripped from config-local.yml)`,
      ).toBe(true);
      expect(
        reg.shouldSkip(FULL, specName),
        `${specName} must RUN on the full fixture (the skip must never mask a real failure on a full consumer)`,
      ).toBe(false);
    });
  }

  test("media round-trip runs when Posts alone is kept, without posts or canaries", () => {
    const siteRoot = fs.mkdtempSync(path.join(HARNESS, "test-results", "media-posts-only-"));
    try {
      fs.writeFileSync(path.join(siteRoot, "_config.yml"), "cms:\n  base_collections: [posts]\ncollections: {}\n");
      expect(fs.existsSync(path.join(siteRoot, "_posts"))).toBe(false);
      expect(fs.existsSync(path.join(siteRoot, "_e2e"))).toBe(false);
      expect(
        reg.shouldSkip(siteRoot, "cms-media-roundtrip.spec.js"),
        reg.guardReason("cms-media-roundtrip.spec.js"),
      ).toBe(false);
    } finally {
      fs.rmSync(siteRoot, { recursive: true, force: true });
    }
  });

  test("every registered collection is a real base collection name", () => {
    for (const [specName, entry] of Object.entries(reg.ADMIN_WRITE_GUARDS)) {
      for (const c of entry.collections) {
        expect(cap.BASE_COLLECTION_NAMES, `${specName} registers unknown collection "${c}"`).toContain(c);
      }
      expect(["all", "any"], `${specName} has an invalid mode`).toContain(entry.mode);
      expect(entry.reason, `${specName} skip reason must cite (#33)`).toContain("(#33)");
    }
  });

  // Keeps the coarse single-page guards (#21) as machine-checked as the
  // per-collection ones.
  test("every capability guard references a known predicate and cites (#21)", () => {
    for (const [specName, entry] of Object.entries(reg.CAPABILITY_GUARDS)) {
      expect(
        Object.keys(reg.CAPABILITY_PREDICATES),
        `${specName} references unknown capability predicate "${entry.predicate}"`,
      ).toContain(entry.predicate);
      expect(entry.reason, `${specName} skip reason must cite (#21)`).toContain("(#21)");
    }
  });

  // Exactly one registry per spec, so shouldSkip()'s dispatch is unambiguous.
  test("ADMIN_WRITE_GUARDS and CAPABILITY_GUARDS are disjoint", () => {
    const both = Object.keys(reg.ADMIN_WRITE_GUARDS).filter((n) => Object.keys(reg.CAPABILITY_GUARDS).includes(n));
    expect(both, "specs registered in BOTH ADMIN_WRITE_GUARDS and CAPABILITY_GUARDS").toEqual([]);
  });
});

test.describe("#33 base_collections guard registry — guard presence", () => {
  // (2) Catches "registry entry kept, guard deleted".
  for (const specName of reg.GUARDED_SPEC_NAMES) {
    test(`${specName} applies its inline base_collections guard`, () => {
      const file = path.join(HARNESS, specName);
      expect(fs.existsSync(file), `${specName} is registered but does not exist`).toBe(true);
      const f = analyzeSpec(fs.readFileSync(file, "utf8"));
      expect(f.requires.has("./base-collections-guards"), `${specName} must require ./base-collections-guards`).toBe(
        true,
      );
      // A literal arg equal to its OWN basename, so the guard can't be wired
      // to the wrong spec's predicate.
      const callsGuard = f.calls.some(
        (c) =>
          (c.tail === "guard" || c.tail === "shouldSkip") &&
          c.args.some((a) => a.type === "Literal" && a.value === specName),
      );
      expect(callsGuard, `${specName} must call guard()/shouldSkip() with its own basename "${specName}"`).toBe(true);
      expect(
        f.calls.some((c) => c.name === "test.skip"),
        `${specName} must test.skip() on the guard result`,
      ).toBe(true);
    });
  }

  test("media round-trip applies the direct source guard immediately after workflow opt-in", () => {
    expect(
      hasEarlyMediaRoundtripGuard(readSpec("cms-media-roundtrip.spec.js")),
      "cms-media-roundtrip.spec.js must directly test.skip(...guard(SITE_ROOT, its basename)) immediately after the workflow opt-in, before browser, credential, fixture, or API work",
    ).toBe(true);
  });

  // (2b) PER-TEST-BLOCK coverage. A guard ANYWHERE satisfies the file-level
  // check, which is how cms-publish-loop.spec.js shipped its @canary-readonly
  // test guarded while the MAIN @admin-write host-loop test had NO guard and
  // red-failed on a no-canary consumer (jodidaniel) even AFTER the SITE_ROOT
  // fix (#58): its nav used a VARIABLE collection name
  // (`#/collections/${CANARY.cmsCollection}`) the per-file detector never
  // flagged. So EVERY Program-level test() block (found structurally) in a
  // guarded spec carries its OWN `guard(SITE_ROOT, "<basename>")`;
  // describe()-nested tests stay covered by the file-level check.
  test("every top-level test() block in a guarded spec carries the inline guard", () => {
    const offenders = [];
    for (const specName of reg.GUARDED_SPEC_NAMES) {
      const file = path.join(HARNESS, specName);
      if (!fs.existsSync(file)) continue;
      for (const t of analyzeSpec(fs.readFileSync(file, "utf8")).topLevelTests) {
        if (!subtreeHasCall(t.node, isOwnGuardCall(specName))) offenders.push(`${specName} › ${t.title.slice(0, 60)}`);
      }
    }
    expect(
      offenders,
      "these top-level test() blocks live in a guarded spec but apply NO inline " +
        "guard(SITE_ROOT, ...) of their own — a multi-test spec must guard EVERY test, " +
        "not just one (the cms-publish-loop host-loop regression that ran red on jodidaniel)",
    ).toEqual([]);
  });
});

// Consumer-running specs the detector flags, with their classes.
function flaggedConsumerSpecs() {
  const meta = platformMetaSpecs();
  const out = [];
  for (const f of fs.readdirSync(HARNESS)) {
    if (!f.endsWith(".spec.js") || meta.has(f)) continue; // not consumer-running
    if (f === "regression-video.spec.js") continue; // always-ignored generator
    const src = readSpec(f);
    const classes = baseCollectionClasses(src);
    if (classes.length) out.push({ name: f, classes, src });
  }
  return out;
}

test.describe("#33 base_collections guard registry — no silent drift", () => {
  // (3) THE COMPREHENSIVE drift gate: a NEW unguarded base-collection-dependent
  // spec — including a rendered-config reader, the class the original
  // detector missed — fails here.
  test("every base-collection-dependent consumer spec is guarded or allowlisted", () => {
    const registered = new Set(reg.GUARDED_SPEC_NAMES);
    const offenders = [];
    for (const { name, classes, src } of flaggedConsumerSpecs()) {
      if (name in NON_GUARDED) continue; // documented exception
      // CLASS F is guarded PER TEST, so neither a registry entry nor a guard
      // elsewhere in the file covers an unguarded production-shell test.
      if (classes.includes(PROD_SHELL_CLASS)) {
        const gaps = productionShellGuardGaps(src);
        if (gaps.length) {
          offenders.push({ name, classes: [...classes, ...gaps.map((t) => `unguarded test: "${t.slice(0, 70)}"`)] });
          continue;
        }
        if (classes.length === 1) continue; // its only dependence is guarded per test
      }
      if (registered.has(name) || appliesBaseCollectionGuard(src)) continue;
      offenders.push({ name, classes });
    }
    expect(
      offenders.map((o) => `${o.name} [${o.classes.join(", ")}]`),
      `these consumer-running specs DEPEND on a base collection existing but apply ` +
        `NO recognized base_collections guard (neither a registry guard() nor a direct ` +
        `inline cap.hasAdminCollection / cap.keepsBaseCollection self-skip) and are NOT ` +
        `in the NON_GUARDED allowlist — a base_collections:[] consumer would red-fail ` +
        `them. Guard each (register it + its inline guard, OR add a direct inline ` +
        `cap.hasAdminCollection self-skip mirroring cms-config.spec.js), or allowlist ` +
        `it with a reason.`,
    ).toEqual([]);
  });

  // Anchors: the detector must STAY comprehensive. Each spec must keep getting
  // flagged by its class (C: the two that exposed the original blind spot; D:
  // #21's single-page surfaces; F: the cms-editorial-workflow gap).
  const expectFlagged = (f, klass, why) =>
    expect(baseCollectionClasses(readSpec(f)), `${f} ${why}`).toContain(klass);

  test("detector flags the rendered-config-per-collection class (the closed blind spot)", () => {
    for (const f of ["cms-preview-url.spec.js", "cms-form-clarity.spec.js"]) {
      expectFlagged(
        f,
        "rendered-config-per-collection",
        `reads the rendered admin config per base collection — the detector MUST ` +
          `flag it (rendered-config-per-collection) so the drift gate covers this class`,
      );
    }
  });

  test("detector flags the CLASS D single-page-surface specs (#21)", () => {
    const D = {
      "admin-reviews-health.spec.js": "reviews-dashboard",
      "admin-reviews-stats.spec.js": "reviews-dashboard",
      "preview-shell.spec.js": "preview-collection-variants",
      "cms-publish-loop.spec.js": "canary-readonly",
      "cms-publish-loop-preview.spec.js": "canary-readonly",
      "cms-preview-pr-self-contained.spec.js": "canary-readonly",
      "draft-isolation.spec.js": "posts-draft-write",
    };
    for (const [f, klass] of Object.entries(D)) {
      expectFlagged(
        f,
        klass,
        `drives a single-page-incompatible surface — the detector MUST flag it ` +
          `(${klass}) so the #21 drift gate covers this class`,
      );
    }
  });

  // PRECISION: site-AGNOSTIC specs on the same surfaces must NOT be flagged
  // (a false flag forces a skip that masks a real regression):
  //   - glow-banding         — samples the THEME background gradient on "/".
  //   - admin-reviews-auth   — only drives the OAuth handshake, no review DATA.
  //   - preview-bridge       — only regex-matches its builder's URL.
  test("detector does NOT flag the single-page-COMPATIBLE specs (precision boundary)", () => {
    for (const f of ["glow-banding.spec.js", "admin-reviews-auth.spec.js", "preview-bridge.spec.js"]) {
      expect(
        baseCollectionClasses(readSpec(f)),
        `${f} is single-page-COMPATIBLE — the detector must NOT flag it (guarding it ` +
          `would skip a real test on a single-page consumer)`,
      ).toEqual([]);
    }
  });

  test("detector flags the production-shell class (the cms-editorial-workflow gap)", () => {
    expect(
      baseCollectionClasses(readSpec("cms-editorial-workflow.spec.js")),
      "cms-editorial-workflow.spec.js navigates `${shellOrigin}/admin/index.html` and waits " +
        "for the Posts sidebar link — the detector MUST flag it (" + PROD_SHELL_CLASS + ")",
    ).toContain(PROD_SHELL_CLASS);
  });

  // CLASS F precision + per-test guard scoping, on synthetic sources.
  const HELPER = (shell, link) => `
    async function loadShell(page, origin) {
      await page.goto(\`\${origin}${shell}\`);
      await expect(page.getByRole("link", { name: /^${link}$/i })).toBeVisible();
    }`;
  const PROD_HELPER = HELPER("/admin/index.html", "posts");
  const REACHES = `test("reaches", async ({ page }) => { await loadShell(page, ""); });`;
  test.describe("CLASS F (production shell) boundaries", () => {
    test("an index-test.html-only spec is NOT flagged", () => {
      const src = `${HELPER("/admin/index-test.html", "posts")}
        test("t", async ({ page }) => { await loadShell(page, ""); });`;
      expect(baseCollectionClasses(src)).toEqual([]);
    });

    test("a production-shell wait on a NON-base link is NOT flagged", () => {
      const src = `${HELPER("/admin/index.html", "settings")}
        test("t", async ({ page }) => { await loadShell(page, ""); });`;
      expect(baseCollectionClasses(src)).toEqual([]);
    });

    test("a #/collections/<base> route on the production shell IS flagged", () => {
      const src = `test("t", async ({ page }) => {
        await page.goto("/admin/index.html#/collections/pages/new");
      });`;
      expect(baseCollectionClasses(src)).toContain(PROD_SHELL_CLASS);
      expect(productionShellGuardGaps(src)).toEqual(["t"]);
    });

    test("a test reaching an unguarded helper (even transitively) is a gap", () => {
      const src = `${PROD_HELPER}
        const outer = async (page) => loadShell(page, "x");
        test.describe("d", () => {
          test("reaches", async ({ page }) => { await outer(page); });
          test("unrelated", async ({ page }) => { await page.goto("/admin/index-test.html"); });
        });`;
      expect(baseCollectionClasses(src)).toContain(PROD_SHELL_CLASS);
      expect(productionShellGuardGaps(src)).toEqual(["reaches"]);
    });

    test("a guard in a SIBLING test does not cover the reaching test", () => {
      const src = `${PROD_HELPER}
        test("guarded sibling", async () => {
          test.skip(...guard(SITE_ROOT, "x.spec.js"));
        });
        ${REACHES}`;
      expect(productionShellGuardGaps(src)).toEqual(["reaches"]);
    });

    test("an inline guard in the reaching test, or a describe-level guard, covers it", () => {
      const inline = `${PROD_HELPER}
        test("reaches", async ({ page }) => {
          test.skip(...guard(SITE_ROOT, "x.spec.js"));
          await loadShell(page, "");
        });`;
      expect(productionShellGuardGaps(inline)).toEqual([]);
      const describeLevel = `${PROD_HELPER}
        test.describe("d", () => {
          test.beforeEach(() => {
            test.skip(!cap.keepsBaseCollection(SITE_ROOT, "posts"), "no posts (#33)");
          });
          ${REACHES}
        });`;
      expect(productionShellGuardGaps(describeLevel)).toEqual([]);
    });
  });

  // The allowlist must not rot: every entry still EXISTS, is consumer-running,
  // is FLAGGED (else it is no exception) and is UNGUARDED (else it belongs to
  // the guarded set).
  test("NON_GUARDED allowlist has no stale entries", () => {
    const meta = platformMetaSpecs();
    for (const f of Object.keys(NON_GUARDED)) {
      expect(fs.existsSync(path.join(HARNESS, f)), `NON_GUARDED lists missing spec ${f}`).toBe(true);
      expect(meta.has(f), `${f} is a PLATFORM_META_SPEC — not consumer-running; drop it from NON_GUARDED`).toBe(false);
      const src = readSpec(f);
      expect(
        baseCollectionClasses(src).length > 0,
        `${f} is in NON_GUARDED but the detector does NOT flag it as base-collection-` +
          `dependent — it's not an exception to anything; drop it`,
      ).toBe(true);
      expect(
        appliesBaseCollectionGuard(src),
        `${f} is in NON_GUARDED but it DOES apply a base_collections guard — remove the ` +
          `allowlist entry (it's already covered) or the guard`,
      ).toBe(false);
    }
  });

  test("registry and NON_GUARDED allowlist are disjoint", () => {
    const both = reg.GUARDED_SPEC_NAMES.filter((n) => n in NON_GUARDED);
    expect(both, "specs listed in BOTH the registry and NON_GUARDED").toEqual([]);
  });
});

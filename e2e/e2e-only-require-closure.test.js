const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const walk = require("acorn-walk");
const { test, expect } = require("./base");
const { parse } = require("./spec-ast");

// A spec that runs on a CONSUMER must load from `e2e/` alone.
//
// A consumer's local e2e lane copies this directory to `<site>/e2e`
// (e2e-tests.yml, `cp -a .cms-platform/e2e "$GITHUB_WORKSPACE/e2e"`). Nothing
// else of the platform sits beside that copy: no `scripts/`, no `theme/`, no
// `.github/`. So a `consumer-*.test.js` whose require graph reaches a file
// outside `e2e/` passes every lane here, where the whole tree is present, and
// throws MODULE_NOT_FOUND at load on every consumer pull request.
//
// That is not hypothetical. The first cut of e2e/paths-ignore-route.js (loaded
// by consumer-required-check-mirrors.test.js) borrowed a parser from
// content-route.js, which requires `../scripts/content-pr-guard`. Self-CI was
// green; only running the lint from a copied `e2e/` showed it (2026-12-14).
//
// The check PARSES each file (acorn, via spec-ast.js) and follows every
// `require("<relative path>")` call it finds, wherever in the file it sits: a
// require inside a function still fails the consumer the day that function
// runs. Bare names (`yaml`, `node:fs`) are installed or built in and are not
// followed.

const E2E_DIR = __dirname;

// The relative `require()` targets written in one file, as given.
function relativeRequires(source) {
  const found = [];
  walk.simple(parse(source), {
    CallExpression(node) {
      const [arg] = node.arguments;
      if (node.callee.type !== "Identifier" || node.callee.name !== "require") return;
      if (!arg || arg.type !== "Literal" || typeof arg.value !== "string") return;
      if (arg.value.startsWith("./") || arg.value.startsWith("../")) found.push(arg.value);
    },
  });
  return found;
}

// The file a relative request names, or null when nothing is there.
function resolveRelative(fromFile, request) {
  const base = path.resolve(path.dirname(fromFile), request);
  for (const candidate of [base, `${base}.js`, `${base}.json`, path.join(base, "index.js")]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

// Every require edge reachable from `entry` that leaves `rootDir` or names a
// file that is not there, as `<from> -> <request>`.
function escapingRequires(entry, rootDir) {
  const problems = [];
  const seen = new Set();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    seen.add(file);
    if (!file.endsWith(".js")) continue;
    for (const request of relativeRequires(fs.readFileSync(file, "utf8"))) {
      const target = resolveRelative(file, request);
      const label = `${path.relative(rootDir, file)} -> ${request}`;
      if (target === null) {
        problems.push(`${label} (no such file)`);
      } else if (path.relative(rootDir, target).startsWith("..")) {
        problems.push(`${label} (outside e2e/)`);
      } else {
        queue.push(target);
      }
    }
  }
  return { problems, files: seen.size };
}

// Every spec a consumer's e2e lane loads: each `*.test.js` / `*.spec.js` that
// playwright.config.js does not testIgnore there (PLATFORM_META_SPECS, read
// from the config's AST). Playwright loads every one of them at collection, so
// one MODULE_NOT_FOUND anywhere fails every project on the consumer. That
// happened 2026-12-18: an unregistered loop-recent-green.test.js reached
// `../scripts/content-pr-guard` through content-route.js, passed here, and
// failed both v0.1.241 release candidates.
function metaSpecs() {
  const found = new Set();
  walk.simple(parse(fs.readFileSync(path.join(E2E_DIR, "playwright.config.js"), "utf8")), {
    VariableDeclarator(node) {
      if (node.id?.name !== "PLATFORM_META_SPECS" || node.init?.type !== "ArrayExpression") return;
      for (const el of node.init.elements) {
        if (el?.type === "Literal" && typeof el.value === "string") found.add(el.value);
      }
    },
  });
  return found;
}
const META = metaSpecs();
const ALWAYS_IGNORED = new Set(["regression-video.spec.js", "decap-caret-selection.spec.js"]);
const CONSUMER_LINTS = fs
  .readdirSync(E2E_DIR)
  .filter((f) => /\.(test|spec)\.js$/.test(f) && !META.has(f) && !ALWAYS_IGNORED.has(f))
  .sort();

test.describe("a consumer-run spec loads from e2e/ alone", () => {
  test("there are consumer specs to check, and the meta registry was read", () => {
    expect(CONSUMER_LINTS).toContain("consumer-required-check-mirrors.test.js");
    expect(META.size).toBeGreaterThan(50);
    expect(CONSUMER_LINTS).not.toContain("bump-when-quiet.test.js");
  });

  for (const name of CONSUMER_LINTS) {
    test(`${name}: no require reaches outside e2e/`, () => {
      const { problems, files } = escapingRequires(path.join(E2E_DIR, name), E2E_DIR);
      expect(files, "the entry file itself must have been read").toBeGreaterThan(0);
      expect(
        problems,
        "A consumer has only a copy of e2e/. Move what this needs into e2e/, or make the module " +
          "it loads self-contained.",
      ).toEqual([]);
    });
  }

  test("the walk flags an escape, a missing file and a lazy require, and follows the chain", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "require-closure-"));
    try {
      const dir = path.join(root, "e2e");
      fs.mkdirSync(dir);
      fs.mkdirSync(path.join(root, "scripts"));
      fs.writeFileSync(path.join(root, "scripts", "guard.js"), "module.exports = {};\n");
      fs.writeFileSync(path.join(dir, "entry.test.js"), 'const a = require("./a");\nconst y = require("yaml");\n');
      fs.writeFileSync(path.join(dir, "a.js"), 'function later() { return require("../scripts/guard"); }\nrequire("./gone");\n');
      const { problems, files } = escapingRequires(path.join(dir, "entry.test.js"), dir);
      expect(files).toBe(2);
      expect(problems).toEqual(["a.js -> ../scripts/guard (outside e2e/)", "a.js -> ./gone (no such file)"]);
      // A comment or a string that only LOOKS like a require is not one.
      expect(relativeRequires('// require("../scripts/x")\nconst s = \'require("../scripts/y")\';\n')).toEqual([]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

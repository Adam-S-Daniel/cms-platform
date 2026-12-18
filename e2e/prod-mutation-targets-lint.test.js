// @lane: local — lint: a prod test changes only content no public page renders (#1367); reads source, no network
/*
 * jodidaniel.com's loop edited the real Contact heading once a day. Nobody saw
 * it only because the site was behind its coming-soon page. This lint reads
 * every spec a prod-mutating workflow runs, and every harness module those
 * specs load, and fails on a content path that is not a test-only one
 * (./prod-fixture-paths.js).
 *
 * Paths are found in the AST, by value: constants, template literals, `+`,
 * `path.join` and constants imported from another harness module are resolved,
 * and a part known only at run time becomes `${…}`. So `_data/contact.yml`
 * fails however it is spelled, and `_posts/${…}.md` fails because nothing
 * shows it is a test's. Not judged: `index.html` and a path whose directory is
 * known only at run time, which shared helpers also read. A path known only at run time goes through
 * `assertTestOnlyPath(...)`, which checks it then.
 */
const fs = require("node:fs");
const path = require("node:path");
const walk = require("acorn-walk");
const { test, expect } = require("./base");
const { parse, calleeName, calleeTail } = require("./spec-ast");
const { listWorkflows, parseYaml, allStrings, jobs, runScripts } = require("./workflow-yaml-utils");
const { isTestOnlyPath } = require("./prod-fixture-paths");

const UNKNOWN = "${…}";
const CONTENT_PATH =
  /^\/?(?:(?:_[a-z][a-z0-9]*|pages)\/\S+\.(?:md|markdown|html|ya?ml|json|csv)|assets\/\S*(?:\.\w+|\$\{…\})|_config\.yml)$/;
// Calls that only read the file they name.
const READERS = new Set(["mainText", "readFileOnRef", "readFileSync", "existsSync"]);
const GUARD = "assertTestOnlyPath";
const FIXTURE_COLLECTION = "e2e_fixture";
// A slug known only at run time; its file path is checked where it is built.
const RUN_TIME_SLUG = /^(?:\d{4}-\d{2}-\d{2}-)?\$\{…\}$/;
// Collections whose entry slug is its file name.
const FOLDER_OF = { posts: "_posts", e2e: "_e2e", tags: "_tags", media: "_media" };

// ── A module's constants, resolved by value ────────────────────────────

// `load(name)` → the source of the harness module `./name`, or null.
function makeResolver(load) {
  const modules = new Map();

  function moduleOf(name) {
    if (modules.has(name)) return modules.get(name);
    const src = load(name);
    if (src === null) return null;
    const mod = { name, ast: parse(src), decls: new Map(), imports: new Map(), requires: new Set() };
    modules.set(name, mod);
    walk.full(mod.ast, (n) => {
      if (n.type === "CallExpression" && n.callee.name === "require" && n.arguments[0]?.type === "Literal") {
        const m = /^\.\/([\w.-]+?)(?:\.js)?$/.exec(n.arguments[0].value);
        if (m) mod.requires.add(m[1]);
      }
      if (n.type !== "VariableDeclarator" || !n.init) return;
      if (n.id.type === "Identifier") {
        mod.decls.set(n.id.name, [...(mod.decls.get(n.id.name) || []), n.init]);
      } else if (n.id.type === "ObjectPattern" && n.init.type === "CallExpression" && n.init.callee.name === "require") {
        const from = /^\.\/([\w.-]+?)(?:\.js)?$/.exec(n.init.arguments[0]?.value || "");
        for (const p of n.id.properties) {
          if (from && p.type === "Property" && p.value.type === "Identifier") {
            mod.imports.set(p.value.name, { from: from[1], name: p.key.name });
          }
        }
      } else if (n.id.type === "ObjectPattern" && n.init.type === "Identifier") {
        // const { filePath } = DATA_TARGET;
        for (const p of n.id.properties) {
          if (p.type !== "Property" || p.value.type !== "Identifier") continue;
          const member = { type: "MemberExpression", computed: false, object: n.init, property: p.key };
          mod.decls.set(p.value.name, [...(mod.decls.get(p.value.name) || []), member]);
        }
      }
    });
    return mod;
  }

  // The expressions a node may stand for, as [{ mod, node }].
  function definitions(mod, node, seen) {
    if (!mod || !node) return [];
    if (node.type === "AwaitExpression") return definitions(mod, node.argument, seen);
    if (node.type === "CallExpression" && calleeName(node.callee) === "Object.freeze") {
      return definitions(mod, node.arguments[0], seen);
    }
    if (node.type === "Identifier") {
      const key = `${mod.name}:${node.name}`;
      if (seen.has(key)) return [];
      const next = new Set(seen).add(key);
      const imported = mod.imports.get(node.name);
      if (imported) return definitions(moduleOf(imported.from), { type: "Identifier", name: imported.name }, next);
      return (mod.decls.get(node.name) || []).flatMap((init) => definitions(mod, init, next));
    }
    if (node.type === "MemberExpression" && !node.computed) {
      return definitions(mod, node.object, seen).flatMap(({ mod: m, node: obj }) => {
        if (obj.type !== "ObjectExpression") return [];
        const prop = obj.properties.find((p) => p.key && (p.key.name ?? p.key.value) === node.property.name);
        return prop ? definitions(m, prop.value, seen) : [];
      });
    }
    return [{ mod, node }];
  }

  // Every string a node may be; a part known only at run time is UNKNOWN.
  function values(mod, node, seen = new Set()) {
    const found = definitions(mod, node, seen).flatMap(({ mod: m, node: n }) => {
      if (n.type === "Literal") return [String(n.value)];
      if (n.type === "ConditionalExpression") return [...values(m, n.consequent, seen), ...values(m, n.alternate, seen)];
      if (n.type === "LogicalExpression") return [...values(m, n.left, seen), ...values(m, n.right, seen)];
      let parts = null;
      if (n.type === "TemplateLiteral") {
        parts = n.quasis.flatMap((q, i) => [[q.value.cooked], ...(n.expressions[i] ? [values(m, n.expressions[i], seen)] : [])]);
      } else if (n.type === "BinaryExpression" && n.operator === "+") {
        parts = [values(m, n.left, seen), values(m, n.right, seen)];
      } else if (n.type === "CallExpression" && /^path\.(?:posix\.)?join$/.test(calleeName(n.callee) || "")) {
        parts = n.arguments.flatMap((a, i) => [...(i ? [["/"]] : []), values(m, a, seen)]);
      }
      if (!parts) return [UNKNOWN];
      return parts.reduce((heads, tails) => heads.flatMap((h) => tails.map((t) => h + t)), [""]);
    });
    return found.length ? [...new Set(found)] : [UNKNOWN];
  }

  return { moduleOf, values };
}

const isText = (n) =>
  n.type === "TemplateLiteral" ||
  (n.type === "Literal" && typeof n.value === "string") ||
  (n.type === "BinaryExpression" && n.operator === "+") ||
  (n.type === "CallExpression" && /^path\.(?:posix\.)?join$/.test(calleeName(n.callee) || ""));

// Is this node the file argument of a call in `names`: f(x) or f({ filePath: x })?
function isArgumentOf(ancestors, names) {
  const up = ancestors.slice(0, -1).reverse();
  const at = up.findIndex((n) => !["Property", "ObjectExpression"].includes(n.type) && !isText(n));
  const call = isText(ancestors.at(-1)) || ancestors.at(-1).type === "Identifier" ? up[at] : null;
  return call?.type === "CallExpression" && names.has(calleeTail(calleeName(call.callee)));
}

// A constant every use of which only reads the file it names.
function onlyRead(mod, name) {
  const uses = [];
  walk.fullAncestor(mod.ast, (n, _state, ancestors) => {
    if (n.type !== "Identifier" || n.name !== name) return;
    const declared = ancestors.some((a) => a.type === "VariableDeclarator" && a.id === n);
    if (!declared) uses.push(isArgumentOf([...ancestors], READERS));
  });
  return uses.length > 0 && uses.every(Boolean);
}

// The content paths and editor routes one module names: { path, line, ok }.
function contentTargets(resolver, name) {
  const mod = resolver.moduleOf(name);
  const found = [];
  const folded = new Set();
  walk.fullAncestor(mod.ast, (n, _state, ancestors) => {
    if (!isText(n)) return;
    const chain = [...ancestors];
    // Judge the whole expression, not the pieces it is built from.
    if (chain.slice(0, -1).some((a) => isText(a))) return;
    if (folded.has(n)) return;
    folded.add(n);
    const guarded = isArgumentOf(chain, new Set([GUARD]));
    const declared = chain.at(-2)?.type === "VariableDeclarator" ? chain.at(-2).id.name : null;
    const read = isArgumentOf(chain, READERS) || (declared && onlyRead(mod, declared));
    for (const value of resolver.values(mod, n)) {
      const route = /\/collections\/([^/\s]+)\/(?:entries\/([^/\s?]+)|new)(?:\?\S*)?$/.exec(value);
      if (route) {
        const [, collection, slug] = route;
        // Built from a value that is checked where it is built.
        if (collection === UNKNOWN || collection === FIXTURE_COLLECTION) continue;
        // A new entry has no name yet; its file path is checked where it is built.
        if (slug === undefined) {
          found.push({ path: value, line: n.loc.start.line, ok: collection in FOLDER_OF });
          continue;
        }
        const file = `${FOLDER_OF[collection] || `(${collection})`}/${slug}.md`;
        found.push({ path: value, line: n.loc.start.line, ok: RUN_TIME_SLUG.test(slug) ? collection in FOLDER_OF : isTestOnlyPath(file) });
      } else if (CONTENT_PATH.test(value) && !read) {
        found.push({ path: value, line: n.loc.start.line, ok: guarded || isTestOnlyPath(value.replace(/^\//, "")) });
      }
    }
  });
  return found;
}

// `name` and every harness module it loads.
function closure(resolver, name) {
  const seen = new Set();
  const todo = [name];
  while (todo.length) {
    const next = todo.pop();
    if (seen.has(next)) continue;
    const mod = resolver.moduleOf(next);
    if (!mod) continue;
    seen.add(next);
    todo.push(...mod.requires);
  }
  return [...seen];
}

// Does the spec assert that the public cannot see its item:
// expect(await hiddenFixtureProblems(…)).toEqual([])?
function assertsInvisible(ast) {
  let yes = false;
  walk.full(ast, (n) => {
    if (n.type !== "CallExpression" || n.callee.type !== "MemberExpression" || n.callee.property.name !== "toEqual") return;
    const given = n.callee.object;
    const looked = given.type === "CallExpression" && given.callee.name === "expect" && given.arguments[0];
    const empty = n.arguments[0]?.type === "ArrayExpression" && n.arguments[0].elements.length === 0;
    if (empty && looked?.type === "AwaitExpression" && looked.argument.callee?.name === "hiddenFixtureProblems") yes = true;
  });
  return yes;
}

// ── The workflows that write to production, and the specs they run ─────

const PROD_GROUP = "prod-mutating-loop";
const groupOf = (concurrency) => (typeof concurrency === "string" ? concurrency : concurrency?.group);

// Does this workflow hold the prod lock, or turn prod-mutating mode on?
function changesProd(text) {
  const root = parseYaml(text) || {};
  const locked = [root.concurrency, ...jobs(text).map((j) => j.value.concurrency)].some((c) => groupOf(c) === PROD_GROUP);
  const envs = [root.env, ...jobs(text).flatMap((j) => [j.value.env, ...(j.value.steps || []).map((s) => s.env)])];
  return locked || envs.some((env) => env && "PROD_PLAYGROUND_MODE" in env);
}

// Spec names a workflow's steps hold, in a command or an env value.
function specsOf(text) {
  const names = allStrings(parseYaml(text)).flatMap((s) =>
    s
      .split("\n")
      .filter((line) => !line.trim().startsWith("#"))
      .flatMap((line) => line.match(/[\w.-]+\.spec\.js\b/g) || []),
  );
  return [...new Set(names)].map((n) => n.replace(/\.js$/, ""));
}

const harness = makeResolver((name) => {
  const file = path.join(__dirname, `${name}.js`);
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
});
const PROD_WORKFLOWS = listWorkflows()
  .map((file) => ({ file: path.basename(file), text: fs.readFileSync(file, "utf8") }))
  .filter(({ text }) => changesProd(text));
const PROD_SPECS = [...new Set(PROD_WORKFLOWS.flatMap(({ text }) => specsOf(text)))].sort();

// ── The tree as it is ──────────────────────────────────────────────────

test("the lint finds the prod workflows and every spec they run", () => {
  expect(PROD_WORKFLOWS.map((w) => w.file).sort()).toEqual([
    "cms-media-roundtrip.yml",
    "cms-publish-loop-host.yml",
    "cms-publish-loop-prod.yml",
    "cms-scheduled-publish-loop.yml",
    "e2e-tests.yml",
  ]);
  expect(PROD_SPECS).toEqual([
    "cms-delete-published.spec",
    "cms-media-roundtrip-single-page.spec",
    "cms-media-roundtrip.spec",
    "cms-publish-loop-prod-mutate.spec",
    "cms-publish-loop-single-page.spec",
    "cms-publish-loop.spec",
    "cms-scheduled-publish-loop.spec",
    "cms-tags-lifecycle.spec",
    "cms-unpublish-republish.spec",
  ]);
});

for (const spec of PROD_SPECS) {
  test(`${spec}.js changes only test-only content, and checks the public cannot see it (#1367)`, () => {
    const targets = closure(harness, spec).flatMap((name) => contentTargets(harness, name).map((t) => ({ name, ...t })));
    expect(targets.length, "the lint must see at least one content path, or it is blind").toBeGreaterThan(0);
    expect(
      targets.filter((t) => !t.ok).map((t) => `${t.name}.js:${t.line} ${t.path}`),
      'a prod test may change only a path in e2e/prod-fixture-paths.js (docs/CI-INVARIANTS.md, "A prod test is invisible to the public")',
    ).toEqual([]);
    expect(
      assertsInvisible(harness.moduleOf(spec).ast),
      "while its item is live, the spec must run expect(await hiddenFixtureProblems({ … })).toEqual([])",
    ).toBe(true);
  });
}

test("the prod workflows' own commands name no content file that is not test-only", () => {
  const named = PROD_WORKFLOWS.flatMap(({ file, text }) =>
    runScripts(text).flatMap(({ script }) =>
      script
        .split("\n")
        .filter((line) => !line.trim().startsWith("#"))
        .flatMap((line) => line.split(/[\s"'=:()]+/))
        .filter((word) => CONTENT_PATH.test(word) && !isTestOnlyPath(word))
        .map((word) => `${file}: ${word}`),
    ),
  );
  expect(named).toEqual([]);
});

// ── The lint itself: it fails on a spec that writes real content ───────

function problems(source, modules = {}) {
  const all = { subject: source, ...modules };
  const resolver = makeResolver((name) => all[name] ?? null);
  const bad = closure(resolver, "subject")
    .flatMap((name) => contentTargets(resolver, name))
    .filter((t) => !t.ok);
  return [...new Set(bad.map((t) => t.path))];
}

test.describe("a spec that writes a non-fixture path fails the lint", () => {
  for (const [how, source, bad] of [
    ["a literal", 'await seedFixtureViaPr({ filePath: "_data/contact.yml" });', "_data/contact.yml"],
    ["the pre-#1367 target", 'const T = Object.freeze({ filePath: "_data/contact.yml" }); put(T.filePath);', "_data/contact.yml"],
    ["a constant in a template", 'const DIR = "_data"; put(`${DIR}/contact.yml`);', "_data/contact.yml"],
    ["concatenation", 'put("_posts/" + "2026-01-01-real.md");', "_posts/2026-01-01-real.md"],
    ["path.join", 'put(path.join("_media", "1-fda-amicus.md"));', "_media/1-fda-amicus.md"],
    ["a name known only at run time", "put(`_posts/${slug}.md`);", "_posts/${…}.md"],
    ["an uploaded picture the site uses", 'put("assets/images/uploads/share-card.png");', "assets/images/uploads/share-card.png"],
    ["one branch of a choice", 'const p = live ? "_data/e2e_x.yml" : "_data/about.yml"; put(`${p}`);', "_data/about.yml"],
    ["a path it reads and also writes", 'const P = "_data/about.yml"; await mainText(P); put(P);', "_data/about.yml"],
    ["an upload named only at run time", "put(`assets/images/uploads/${name}`);", "assets/images/uploads/${…}"],
    ["a real entry's editor page", "page.goto(`${A}#/collections/site_contact/entries/contact`);", "${…}#/collections/site_contact/entries/contact"],
    ["a page", 'put("pages/about.md");', "pages/about.md"],
    ["the site's settings", 'put("_config.yml");', "_config.yml"],
    ["an editor page with a query", 'page.goto("/admin/#/collections/site_about/entries/about?x=1");', "/admin/#/collections/site_about/entries/about?x=1"],
    ["a new entry in a collection with no test names", 'page.goto("/admin/#/collections/books/new");', "/admin/#/collections/books/new"],
    ["a real post's editor page", 'page.goto("/admin/#/collections/posts/entries/2026-01-01-real");', "/admin/#/collections/posts/entries/2026-01-01-real"],
  ]) {
    test(how, () => expect(problems(source)).toEqual([bad]));
  }

  test("a constant from another harness module", () => {
    const modules = { targets: 'const DIR = "_data"; module.exports = { DIR };' };
    expect(problems('const { DIR } = require("./targets"); put(`${DIR}/about.yml`);', modules)).toEqual(["_data/about.yml"]);
    expect(problems('require("./targets");', { targets: 'put("_data/about.yml");' })).toEqual(["_data/about.yml"]);
  });
});

test.describe("what the lint allows", () => {
  for (const [how, source] of [
    ["a test post", "const slug = `e2e-x-${id}`; put(`_posts/2099-12-31-${slug}.md`);"],
    ["fixture data", 'put("_data/e2e_publish_loop.yml"); page.goto(`${A}#/collections/e2e_fixture/entries/publish_loop`);'],
    ["a run-time path checked at run time", "put(assertTestOnlyPath(`_media/${fileSlug}.md`));"],
    ["a file it only reads", 'const S = "_data/settings.yml"; await mainText(S); readFileSync(path.join(R, "_data/x.yml"));'],
    ["a path in a comment or a sentence", '// _data/contact.yml\ntest("edits _data/contact.yml no more", () => {});'],
  ]) {
    test(how, () => expect(problems(source)).toEqual([]));
  }

  test("only an asserted, empty result counts as checking the public cannot see the item", () => {
    const ok = "expect(await hiddenFixtureProblems({ host })).toEqual([]);";
    expect(assertsInvisible(parse(ok))).toBe(true);
    expect(assertsInvisible(parse("await hiddenFixtureProblems({ host });"))).toBe(false);
    expect(assertsInvisible(parse(`// ${ok}`))).toBe(false);
    expect(assertsInvisible(parse("expect(await hiddenFixtureProblems({})).toEqual(seen);"))).toBe(false);
  });

  test("a workflow changes prod by holding the lock or by its mode switch", () => {
    const wf = (extra) => `jobs:\n  a:\n    runs-on: x\n${extra}    steps: []\n`;
    expect(changesProd(wf("    concurrency:\n      group: prod-mutating-loop\n"))).toBe(true);
    expect(changesProd(wf('    env: { PROD_PLAYGROUND_MODE: "1" }\n'))).toBe(true);
    expect(changesProd(wf("    # prod-mutating-loop, PROD_PLAYGROUND_MODE\n"))).toBe(false);
  });
});

// Does a pull request change ONLY paths the site says its e2e suite cannot
// observe? `ignored` or `observed`.
//
// This is the in-job replacement for a trigger-level `paths-ignore` on the
// consumer's e2e caller. A path filter on the trigger skips the whole
// workflow, so the REQUIRED `e2e / e2e` context is never reported and the
// pull request waits forever; the companion stub that reported it instead
// fired on every mixed changeset too, and its success let two pull requests
// auto-merge before the real lane had started (adamdaniel.ai 5374 and
// jodidaniel.com 719, 2026-12-08). Now the trigger is broad, the caller hands
// the list to e2e-tests.yml as its `paths_ignore` input, and
// .github/actions/content-route asks this file. `ignored` skips the job's
// work the way a content-only pull request does; the job, and so the one
// required context, still reports.
//
// FAIL-SAFE, as in content-route.js: a wrong `observed` costs minutes, a wrong
// `ignored` skips tests. So: an empty list, an empty diff, a pattern of a
// shape this file does not know, input it cannot parse, all `observed`.
//
// A pattern is one of two shapes, which cover every entry both consumers
// carry. Anything else (a `*` inside a segment, `!`, `?`, `[`, a leading
// `/`, `..`) is not guessed at: the whole list is refused.
//   README.md      that exact path
//   docs/**        every path under that directory
//
// `.github/workflows/` is never ignored, whatever the list says. The list
// lives in the caller workflow, which a pull request can edit, so without
// this a pull request could add its own paths to the list it is judged by.
// The old trigger filter had the same reach; this closes it.

// SELF-CONTAINED: this file requires nothing but Node's own modules. A
// consumer's e2e lane runs from a COPY of this directory at `<site>/e2e`,
// with no `scripts/` beside it, and e2e/consumer-required-check-mirrors.test.js
// loads this file there. Requiring content-route.js (for its parser) would
// pull in `../scripts/content-pr-guard`, which that copy does not have.

const ALWAYS_OBSERVED_PREFIX = ".github/workflows/";
const LITERAL = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;

// One pattern per line; blank lines and `#` comment lines are skipped.
function parsePatterns(text) {
  return String(text == null ? "" : text)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));
}

// A predicate for one pattern, or a throw for a shape this file does not know.
function matcherFor(pattern) {
  const dir = pattern.endsWith("/**") ? pattern.slice(0, -3) : null;
  const literal = dir === null ? pattern : dir;
  if (!LITERAL.test(literal) || literal.split("/").some((seg) => seg === "." || seg === "..")) {
    throw new Error(`unsupported paths_ignore pattern: ${JSON.stringify(pattern)}`);
  }
  if (dir !== null) return (p) => p.startsWith(`${dir}/`);
  return (p) => p === pattern;
}

// `paths`: the changed paths. `patternsText`: the caller's `paths_ignore`.
function routePaths(paths, patternsText) {
  const observed = (reason) => ({ route: "observed", reason });
  const patterns = parsePatterns(patternsText);
  if (patterns.length === 0) return observed("no paths_ignore list was given");
  if (!Array.isArray(paths) || paths.length === 0) return observed("the pull request changes no path");
  let matchers;
  try {
    matchers = patterns.map(matcherFor);
  } catch (err) {
    return observed(err.message);
  }
  for (const p of paths) {
    if (typeof p !== "string" || p.length === 0) return observed("a changed path could not be read");
    if (p.startsWith(ALWAYS_OBSERVED_PREFIX)) return observed(`a workflow changed: ${JSON.stringify(p)}`);
    if (!matchers.some((m) => m(p))) return observed(`not on the paths_ignore list: ${JSON.stringify(p)}`);
  }
  return { route: "ignored", reason: `all ${paths.length} changed path(s) are on the paths_ignore list` };
}

// The paths of `git diff --raw -z --no-renames` output: records of a meta
// field then a path, each NUL-terminated (the format content-route.js's
// parseNulRaw reads). An odd field count or a meta field of another shape
// throws: truncated or unexpected input is never guessed at.
function pathsOfNulRaw(raw) {
  const fields = String(raw)
    .split("\0")
    .filter((f) => f.length > 0);
  if (fields.length % 2 !== 0) throw new Error("raw diff input has an odd number of fields");
  const paths = [];
  for (let i = 0; i < fields.length; i += 2) {
    if (!/^:[0-7]{6} [0-7]{6} [0-9a-f]+ [0-9a-f]+ [A-Z]$/.test(fields[i])) {
      throw new Error("raw diff input has a record this parser does not know");
    }
    paths.push(fields[i + 1]);
  }
  return paths;
}

module.exports = { parsePatterns, matcherFor, routePaths, pathsOfNulRaw, ALWAYS_OBSERVED_PREFIX };

// CLI: read `git diff --raw -z --no-renames --no-abbrev <base> HEAD` on stdin
// and the list from ROUTE_PATHS_IGNORE; print `ignored` or `observed` on
// stdout and the reason on stderr. Always exits 0 and always prints a route.
//   ... | ROUTE_PATHS_IGNORE="$list" node paths-ignore-route.js
if (require.main === module) {
  const fs = require("node:fs");
  let result;
  try {
    result = routePaths(pathsOfNulRaw(fs.readFileSync(0, "utf8")), process.env.ROUTE_PATHS_IGNORE || "");
  } catch (err) {
    result = { route: "observed", reason: `the classifier failed (${err && err.name ? err.name : "error"})` };
  }
  process.stderr.write(`paths-ignore=${result.route}: ${result.reason}\n`);
  process.stdout.write(result.route);
}

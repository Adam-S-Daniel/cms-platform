// Which files, when changed, make a site deploy? ONE definition, derived from
// the site's own `_config.yml`.
//
// Two lists used to answer that separately. `exclude:` in `_config.yml` says
// which files Jekyll never publishes; a hand-kept `paths-ignore` in each deploy
// caller said which files never need a deploy. Nothing tied them together, so
// they drifted: `skills.lock` was excluded from the build and still caused a
// full production deploy about 14 times a month per site (measured
// 2026-12-28), and jodidaniel.com ignored `tests/**`, which Jekyll would have
// published. Now the deploy callers' `on.<event>.paths` list is GENERATED from
// `exclude:` by this file, and e2e/consumer-deploy-paths.test.js fails a pull
// request that leaves the two apart.
//
// THE RULE. Every path deploys, except what Jekyll does not publish:
//   - a dotfile, or anything under a root-level dot directory;
//   - whatever `_config.yml` `exclude:` lists;
// and then these deploy after all, because the BUILD reads them although it
// never publishes them: BUILD_INPUTS below, and `_config.yml` `include:`.
// An unknown file deploys. Underscore directories (`_posts/`, `_layouts/`)
// are not published as they are but do make the pages, so they deploy too.
//
// WHY A TRIGGER FILTER, NOT A CHECK INSIDE THE DEPLOY RUN. The run could read
// `_config.yml` itself and stop early, with no list to generate. But deploys
// share one `concurrency` group in which a newer queued run replaces an older
// one: a skills.lock merge would replace the queued deploy of a post, find
// nothing to do, and the post would never go live. A filtered push starts no
// run, so it can replace nothing. The publish loops also read "no run for this
// commit" as "nothing to wait for" (.github/actions/await-prod-deploy).
//
// WHY `paths` WITH `!`, NOT `paths-ignore`. `paths-ignore` cannot take one file
// back out of an ignored directory, and `.github/media-discovery.yml` is a
// build input inside one. In `paths` the last matching pattern decides.
//
// SELF-CONTAINED within e2e/: a consumer's lane has only a copy of this
// directory, and platform-bump fetches this one file. Only `yaml` is required.
"use strict";

const fs = require("node:fs");
const path = require("node:path");

// Read by the build, published by nothing. Proven complete per site by the
// two-build comparison in e2e/consumer-deploy-paths.test.js: a plugin that
// starts reading some other unpublished file fails there.
const BUILD_INPUTS = [
  "Gemfile", // the gems, the theme among them
  "Gemfile.lock",
  "platform.lock", // the release shown in /admin
  ".gitattributes", // the bytes a checkout produces
  ".ruby-version",
  ".github/media-discovery.yml", // turns on "New mentions" in /admin (decap_config_hook.rb)
];

// The deploy callers, and the event whose filter each carries. A caller also
// deploys for a change to itself, so an edit to it is tried out at once.
const CALLERS = { "deploy-production.yml": "push", "deploy-preview.yml": "pull_request" };

const LITERAL = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;
const ANY_WITH_EXTENSION = /^\*\.[A-Za-z0-9]+$/;
const strings = (v) => (Array.isArray(v) ? v : []).filter((x) => typeof x === "string");
const trimmed = (entry) => entry.replace(/^\/+|\/+$/g, "");

// An `exclude:` entry as GitHub patterns. A name with an extension is a file;
// one without is a directory. A shape this does not know yields nothing: that
// file then deploys, which costs a minute and never leaves the site stale.
function excludePatterns(entry) {
  const name = trimmed(entry);
  // Jekyll's `*` crosses directories (File.fnmatch without FNM_PATHNAME).
  if (ANY_WITH_EXTENSION.test(name)) return [`**/${name}`];
  if (!LITERAL.test(name)) return [];
  const base = name.split("/").pop();
  return [base.replace(/^\.+/, "").includes(".") ? name : `${name}/**`];
}

// The ordered `paths` list for one deploy caller of a site with this config.
function deployPaths(config, callerFile) {
  const site = config && typeof config === "object" ? config : {};
  const alreadyOut = (p) => p.startsWith(".") || BUILD_INPUTS.includes(p.replace(/\/\*\*$/, ""));
  const out = [...new Set(strings(site.exclude).flatMap(excludePatterns))].filter((p) => !alreadyOut(p));
  const included = strings(site.include)
    .map(trimmed)
    .filter((p) => LITERAL.test(p))
    .flatMap((p) => [p, `${p}/**`]);
  return ["**", "!.*", "!.*/**", ...out.map((p) => `!${p}`), ...BUILD_INPUTS, `.github/workflows/${callerFile}`, ...included];
}

// One GitHub Actions path pattern as a RegExp: `*` stops at `/`, `**` does not,
// and a leading `**/` also matches at the root.
function patternRegExp(pattern) {
  let re = "";
  for (let i = 0; i < pattern.length; i++) {
    if (pattern.startsWith("**/", i) && i === 0) {
      re += "(?:.*/)?";
      i += 2;
    } else if (pattern.startsWith("**", i)) {
      re += ".*";
      i += 1;
    } else if (pattern[i] === "*") {
      re += "[^/]*";
    } else {
      re += pattern[i].replace(/[.+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${re}$`);
}

// Would a push or pull request changing `file` pass this `paths` list? The
// last matching pattern decides, as GitHub documents.
function pathsMatch(file, patterns) {
  let hit = false;
  for (const p of patterns) {
    const negated = p.startsWith("!");
    if (patternRegExp(negated ? p.slice(1) : p).test(file)) hit = !negated;
  }
  return hit;
}

// `on.<event>` of a parsed caller. `on` may surface as the boolean key `true`.
const triggerOf = (doc, event) => (((doc && (doc.on ?? doc.true)) || {})[event]) || {};

// Rewrite a caller's filter in place, touching only the `paths:` (or old
// `paths-ignore:`) entry, so its comments and layout stay. Throws rather than
// guess when the caller has no filter to replace.
function rewriteCaller(text, event, patterns) {
  const YAML = require("yaml");
  const doc = YAML.parseDocument(text);
  const trigger = doc.getIn(["on", event], true);
  const pair = ((trigger && trigger.items) || []).find((i) => i.key && ["paths", "paths-ignore"].includes(i.key.value));
  if (!pair || !pair.value || !pair.value.items || pair.value.items.length === 0) {
    throw new Error(`no on.${event}.paths or paths-ignore list to replace`);
  }
  const start = pair.key.range[0];
  const items = pair.value.items;
  const end = items[items.length - 1].range[1];
  const indent = " ".repeat(start - (text.lastIndexOf("\n", start - 1) + 1));
  const block = ["paths:", ...patterns.map((p) => `${indent}  - '${p}'`)].join("\n");
  const next = text.slice(0, start) + block + text.slice(end);
  const got = triggerOf(YAML.parse(next), event);
  if (JSON.stringify(got.paths) !== JSON.stringify(patterns) || got["paths-ignore"]) {
    throw new Error(`rewriting on.${event}.paths did not produce the expected list`);
  }
  return next;
}

// What each caller of the site at `root` says, and what it should say.
function auditSite(root) {
  const YAML = require("yaml");
  const config = YAML.parse(fs.readFileSync(path.join(root, "_config.yml"), "utf8"));
  return Object.entries(CALLERS).map(([name, event]) => {
    const file = path.join(root, ".github", "workflows", name);
    const text = fs.readFileSync(file, "utf8");
    const trigger = triggerOf(YAML.parse(text), event);
    return { name, event, file, text, actual: trigger.paths, stale: trigger["paths-ignore"], expected: deployPaths(config, name) };
  });
}

module.exports = { BUILD_INPUTS, CALLERS, deployPaths, pathsMatch, triggerOf, rewriteCaller, auditSite };

// CLI: node deploy-paths.js [--write] --site DIR
// Prints `UPDATED <caller>` / `STALE <caller>` per caller that differs.
// Exits 0 when every caller is (now) right, 1 when a check found one that is not.
if (require.main === module) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--site");
  const root = path.resolve(at >= 0 && args[at + 1] ? args[at + 1] : ".");
  const write = args.includes("--write");
  let stale = 0;
  for (const c of auditSite(root)) {
    if (!c.stale && JSON.stringify(c.actual) === JSON.stringify(c.expected)) continue;
    if (write) fs.writeFileSync(c.file, rewriteCaller(c.text, c.event, c.expected));
    else stale += 1;
    process.stdout.write(`${write ? "UPDATED" : "STALE"} ${c.name}\n`);
  }
  process.exitCode = stale ? 1 : 0;
}

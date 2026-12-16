/*
 * Shared YAML helpers for the workflow-lint test suite.
 *
 * Backed by the `yaml` parser (eemeli) so every lint sees the workflow
 * GitHub Actions actually evaluates — anchors and aliases resolved,
 * structure real — instead of a hand-rolled indentation scanner that
 * silently mis-reads an aliased value. GitHub enabled YAML anchors in
 * workflows on 2025-09-18, so `&anchor` / `*alias` are now legal here and
 * a line-based scanner would split on the wrong boundaries. The Document
 * API additionally gives us source ranges (for byte-identical drift
 * guards and run-block line numbers) and comments (for the dependabot
 * allow-list lint) — things a structure-only parse drops.
 *
 * Every helper takes the raw YAML text, so both `readWorkflow(name)` and
 * a path read via `listWorkflows()` feed them the same way.
 */
const fs = require("node:fs");
const path = require("node:path");
const YAML = require("yaml");

const WORKFLOW_DIR = path.resolve(__dirname, "..", ".github", "workflows");

function workflowPath(name) {
  return path.join(WORKFLOW_DIR, name);
}

function readWorkflow(name) {
  return fs.readFileSync(workflowPath(name), "utf8");
}

function listWorkflows() {
  return fs
    .readdirSync(WORKFLOW_DIR)
    .filter((f) => /\.ya?ml$/.test(f))
    .map((f) => path.join(WORKFLOW_DIR, f));
}

// Parse YAML text → plain JS object with anchors/aliases fully resolved.
// Use for any structural assertion (jobs, steps, on, permissions, …).
//
// `merge: true` resolves YAML MERGE KEYS (`<<: *anchor`). It is off by default in
// `yaml` v2 because merge keys are a YAML 1.1 feature, and leaving it off makes
// `<<` survive as a LITERAL KEY: a job written `<<: *defaults` parses to own keys
// `['<<', 'uses']`, so every structural lint that asks "does this job declare X?"
// answers no — for a key that a merge-key-honouring parser plainly sees. That is
// a parser-level blind spot underneath EVERY workflow lint here, not just one, so
// it is closed at the shared seam rather than per-spec.
//
// Whether GitHub Actions itself honours `<<` could not be verified from this
// sandbox (no network), and the fix is deliberately chosen to be correct either
// way: if GitHub honours it, this closes a real hole; if GitHub rejects it, the
// workflow never runs and reporting on it costs nothing. No workflow in this repo
// or in either consumer contains a merge key today (grepped), so enabling it is a
// behavioural no-op on the current tree — the verifier count is unchanged.
function parseYaml(text) {
  return YAML.parse(text, { merge: true });
}

// A platform workflow, parsed: loadWorkflow("deploy-preview.yml").
function loadWorkflow(name) {
  return parseYaml(readWorkflow(name));
}

// 1-based source line containing byte offset `off`.
function lineOf(text, off) {
  return text.slice(0, off).split("\n").length;
}

// Exact source text of a job-level `key:` sub-block — e.g. a loop job's
// `concurrency:` block: the key line plus the value and any inner comment
// between them. Used by the byte-identical drift guard that keeps the
// three prod-loop lanes from desynchronising. Located via the parser's
// node ranges (key start → value end), so it is independent of
// indentation and unaffected by anchors. "" when the job or key is
// absent.
function jobSubBlock(text, jobName, key) {
  const doc = YAML.parseDocument(text);
  const jobsPair = ((doc.contents && doc.contents.items) || []).find(
    (p) => String(p.key.value) === "jobs",
  );
  const jobsMap = jobsPair && jobsPair.value;
  if (!jobsMap || !jobsMap.items) return "";
  const jobPair = jobsMap.items.find((p) => String(p.key.value) === jobName);
  const jobMap = jobPair && jobPair.value;
  if (!jobMap || !jobMap.items) return "";
  const sub = jobMap.items.find((p) => String(p.key.value) === key);
  if (!sub || !sub.value || !sub.value.range) return "";
  return text.slice(sub.key.range[0], sub.value.range[2]).trim();
}

// Every job under `jobs:` as { name, value, comment }. `value` is the
// fully-resolved job object (from parse, so aliases are expanded);
// `comment` is the comment block immediately above the job head (the
// dependabot allow-list lint reads it). Returns [] when there are none.
function jobs(text) {
  // `merge: true` for the same reason as parseYaml() above — this is the read
  // that produces each job's VALUE, so a `concurrency:` arriving through a merge
  // key must be visible here too or a job-level lint sees a job that isn't there.
  const root = YAML.parse(text, { merge: true }) || {};
  const jobsObj = (root && root.jobs) || {};
  const doc = YAML.parseDocument(text);
  const jobsPair = ((doc.contents && doc.contents.items) || []).find(
    (p) => String(p.key.value) === "jobs",
  );
  const commentByName = {};
  if (jobsPair && jobsPair.value && jobsPair.value.items) {
    for (const jp of jobsPair.value.items) {
      commentByName[String(jp.key.value)] = [
        jp.key.commentBefore,
        jp.value && jp.value.commentBefore,
      ]
        .filter(Boolean)
        .join("\n");
    }
  }
  return Object.keys(jobsObj).map((name) => ({
    name,
    value: jobsObj[name],
    comment: commentByName[name] || "",
  }));
}

// Every `run:` script in the workflow as { script, line }, where `line`
// is the 1-based file line of the script's first body line. Driven by
// the parser, so it finds every run regardless of scalar style (`|`,
// `>`, plain) and is unaffected by anchors.
function runScripts(text) {
  const doc = YAML.parseDocument(text);
  const out = [];
  YAML.visit(doc, {
    Pair(_, pair) {
      const v = pair.value;
      if (pair.key && pair.key.value === "run" && v && typeof v.value === "string" && v.range) {
        const isBlock = v.type === "BLOCK_LITERAL" || v.type === "BLOCK_FOLDED";
        out.push({ script: v.value, line: lineOf(text, v.range[0]) + (isBlock ? 1 : 0) });
      }
    },
  });
  return out;
}

// Every `actions/github-script` step's `script:` body as { script, line },
// where `line` is the 1-based file line of the body's first line — the
// `run:` counterpart for the OTHER substitution sink a workflow has.
//
// STRUCTURAL, not textual, and deliberately so. The script node is found
// by walking to a mapping that IS a step — it carries a `uses:` — and
// only then reading `with.script` off that same mapping. Two things fall
// out of that which a text scan gets wrong:
//
//   • Attribution. Matching bodies by content (a Set of script strings)
//     misattributes two github-script steps that happen to share a body;
//     here each hit is anchored to the step mapping that owns it.
//   • Trust. The `uses:` matcher is ANCHORED (`^actions/github-script@`)
//     so `evilorg/actions-github-script@…` — a lookalike fork — is not
//     silently treated as the real action.
//
// `with:` keys other than `script` are skipped: they are runner-expression
// contexts (an `env:`-style value map), not JS source text.
function githubScriptBlocks(text) {
  const doc = YAML.parseDocument(text);
  const out = [];
  YAML.visit(doc, {
    Map(_, node) {
      const pairs = (node && node.items) || [];
      const at = (k) => pairs.find((p) => p.key && String(p.key.value) === k);
      const uses = at("uses");
      const usesVal = uses && uses.value ? String(uses.value.value || "") : "";
      if (!/^actions\/github-script@/.test(usesVal)) return;
      const withPair = at("with");
      const withMap = withPair && withPair.value;
      if (!withMap || !withMap.items) return;
      const scriptPair = withMap.items.find((p) => p.key && String(p.key.value) === "script");
      const sv = scriptPair && scriptPair.value;
      if (!sv || typeof sv.value !== "string" || !sv.range) return;
      const isBlock = sv.type === "BLOCK_LITERAL" || sv.type === "BLOCK_FOLDED";
      out.push({ script: sv.value, line: lineOf(text, sv.range[0]) + (isBlock ? 1 : 0) });
    },
  });
  return out;
}

// Every scalar string value reachable in `obj` (recursive). Content
// searches — expressions inside `if:`, JS inside `github-script`, shell
// inside `run:` — run against these instead of grepping raw file text,
// so an aliased value is still seen and a commented-out line never
// matches a token it only mentions in prose.
function allStrings(obj) {
  const out = [];
  (function walk(v) {
    if (typeof v === "string") out.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  })(obj);
  return out;
}

// Event names declared by a workflow's `on:` value (string | array |
// map all normalise to a name list).
function events(onValue) {
  if (onValue == null) return [];
  if (typeof onValue === "string") return [onValue];
  if (Array.isArray(onValue)) return onValue.map(String);
  return Object.keys(onValue);
}

// Shell words of every line that runs `<name>`, in order, from that word to
// the end of the line: continuations are joined, full-line comments dropped,
// and quotes stripped from each word. Words are split on whitespace only, so
// a trailing `;`, `|| true` or `fi` stays in the list for the caller to see.
// Lexical by design — it reads shell tokens, not code structure.
function shellCommands(script, name) {
  const joined = String(script || "").replace(/\\\r?\n/g, " ");
  const out = [];
  for (const raw of joined.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const words = (line.match(/"[^"]*"|'[^']*'|\S+/g) || []).map((w) =>
      w.replace(/^(["'])(.*)\1$/, "$2"),
    );
    const at = words.indexOf(name);
    if (at !== -1) out.push(words.slice(at));
  }
  return out;
}

function awsCommands(script) {
  return shellCommands(script, "aws");
}

function flagValues(words, flag) {
  const values = [];
  words.forEach((w, i) => {
    if (w === flag && i + 1 < words.length) values.push(words[i + 1]);
    else if (w.startsWith(flag + "=")) values.push(w.slice(flag.length + 1));
  });
  return values;
}

function isLongCache(value) {
  const v = String(value).toLowerCase();
  const m = /max-age\s*=\s*(\d+)/.exec(v);
  return !/no-cache|no-store/.test(v) && Boolean(m) && Number(m[1]) > 0;
}

function isUncacheable(value) {
  const v = String(value).toLowerCase();
  return /no-cache|no-store/.test(v) || /(^|[\s,])max-age\s*=\s*0(\b|$)/.test(v);
}

// The crons examples/site gives a caller, from its `.github/scheduler.yml`
// (the fleet workflow scheduler's file: callers carry no `on: schedule`).
// Empty when the file does not list the caller.
function exampleSchedulerCrons(name) {
  const file = path.resolve(__dirname, "..", "examples", "site", ".github", "scheduler.yml");
  const spec = (parseYaml(fs.readFileSync(file, "utf8")) || {})[name];
  return ((spec && spec.schedules) || []).map((s) => s.cron);
}

module.exports = {
  exampleSchedulerCrons,
  awsCommands,
  shellCommands,
  flagValues,
  isLongCache,
  isUncacheable,
  readWorkflow,
  listWorkflows,
  parseYaml,
  loadWorkflow,
  lineOf,
  jobSubBlock,
  jobs,
  runScripts,
  githubScriptBlocks,
  allStrings,
  events,
};

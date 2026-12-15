#!/usr/bin/env node
// Move each platform-dictated thin caller's `on: schedule` crons into the
// consumer's `.github/scheduler.yml`, for the fleet workflow scheduler.
//
// WHY THIS EXISTS. GitHub starts `on: schedule` runs hours late or not at all.
// The fleet scheduler (aws-estate docs/scheduler.md) dispatches each workflow
// on time as `asd-fleet-workflow-scheduler[bot]`, but only for crons listed in
// `.github/scheduler.yml`; a cron left in `on: schedule` stays with GitHub (the
// scheduler's audit warns `on-schedule`), and one in both places is a
// `two-sources` error. The examples/site callers carry no `on: schedule` any
// more, but that alone moves nothing: platform-bump seeds only MISSING callers,
// and pin-consistency's content parity deliberately ignores `on:` (a site tunes
// its own crons). So this pass rides the bump commit and, for every dictated
// caller the consumer already has:
//
//   - removes its `on: schedule` block (and the comment lines directly above
//     it), leaving every other byte alone;
//   - adds those crons, the SITE's values, to `.github/scheduler.yml`, with the
//     canonical entry's `max_runtime` and the `inputs` the caller declares
//     (a scheduled run never had dispatch inputs, so an input whose default
//     differs from scheduled behaviour, such as `dry_run: true`, is set there);
//   - adds a `workflow_dispatch:` trigger if the caller has none.
//
// A caller this bump SEEDED gets the canonical entry. A caller it RETIRED loses
// its entry. A site-authored workflow is never read.
//
// READ WITH A PARSER, WRITE WITH A SPLICE, THEN RE-PARSE. Every block is found
// with the `yaml` package's source ranges; the write removes or appends whole
// lines; the result must parse to the old document minus exactly what was
// meant to change, or the file is left alone and reported MANUAL.
//
// Usage:
//   node scripts/reconcile-caller-schedules.js --workflows-dir DIR
//     --scheduler-file FILE --canonical-scheduler FILE
//     --dictated a.yml,b.yml [--seeded c.yml] [--retired d.yml]
//
// Prints MOVED / ADDED / REMOVED / MANUAL lines and a closing SUMMARY, then
// exits 0 (nothing left to do by hand) or 3 (at least one MANUAL line).
"use strict";

const fs = require("node:fs");
const path = require("node:path");

function loadYaml() {
  for (const base of [undefined, path.resolve(__dirname, "..", "e2e", "node_modules"),
    path.resolve(__dirname, "..", "node_modules"), path.resolve(process.cwd(), "node_modules")]) {
    try {
      return require(base ? require.resolve("yaml", { paths: [base] }) : require.resolve("yaml"));
    } catch {
      /* try next */
    }
  }
  throw new Error("Cannot resolve the `yaml` parser (npm install yaml).");
}
const YAML = loadYaml();

class Manual extends Error {}

const SCHEDULER_BOT = "asd-fleet-workflow-scheduler[bot]";
const DEFAULT_HEADER = [
  "# Schedules for the fleet's workflow scheduler, which dispatches these",
  "# workflows on time as asd-fleet-workflow-scheduler[bot]. They carry no",
  "# `on: schedule` of their own, so GitHub never starts a second, late run.",
  "# Each workflow keeps a workflow_dispatch trigger for the scheduler to call.",
  "",
].join("\n");

const indentOf = (line) => line.length - line.trimStart().length;
const isComment = (line) => line.trimStart().startsWith("#");
const isBlank = (line) => line.trim() === "";

function stable(v) {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (!v || typeof v !== "object") return JSON.stringify(v);
  return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}`;
}

function lineStarts(src) {
  const starts = [0];
  for (let i = 0; i < src.length; i++) if (src[i] === "\n") starts.push(i + 1);
  return starts;
}
function lineOf(starts, offset) {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function parseDoc(src, label) {
  const doc = YAML.parseDocument(src);
  if (doc.errors.length) throw new Manual(`${label} does not parse`);
  return doc;
}
const toJS = (src) => YAML.parse(src);

// A block-map item's lines [first, end): the key line, every following line
// indented deeper than the key (blank lines inside included), and the comment
// lines directly above the key at the key's indent.
function blockSpan(lines, keyLine) {
  const col = indentOf(lines[keyLine]);
  let end = keyLine + 1;
  while (end < lines.length) {
    if (isBlank(lines[end])) {
      let next = end;
      while (next < lines.length && isBlank(lines[next])) next++;
      if (next >= lines.length || indentOf(lines[next]) <= col) break;
      end = next;
      continue;
    }
    if (indentOf(lines[end]) <= col) break;
    end++;
  }
  let first = keyLine;
  while (first > 0 && isComment(lines[first - 1]) && indentOf(lines[first - 1]) === col) first--;
  return { first, end, col };
}

// The `on:` pair of a workflow document, when it is a block map.
function onMap(doc) {
  const root = doc.contents;
  if (!YAML.isMap(root)) throw new Manual("the workflow is not a mapping");
  const pair = root.items.find((p) => YAML.isScalar(p.key) && p.key.value === "on");
  if (!pair) return null;
  if (!YAML.isMap(pair.value) || pair.value.flow) throw new Manual("`on:` is not a block map");
  return pair.value;
}

// The caller without its schedule block: { text, crons, comments }, or null
// when it has no `on: schedule`.
function removeSchedule(text) {
  const doc = parseDoc(text, "the caller");
  const on = onMap(doc);
  const sPair = on && on.items.find((p) => YAML.isScalar(p.key) && p.key.value === "schedule");
  if (!sPair) return null;
  const before = doc.toJS();
  const sched = before.on.schedule;
  if (!Array.isArray(sched) || !sched.length) throw new Manual("`on.schedule` is not a list of crons");
  const crons = sched.map((item) => {
    if (!item || typeof item !== "object" || !item.cron) throw new Manual("a schedule item has no cron");
    const c = { cron: String(item.cron).split(/\s+/).filter(Boolean).join(" ") };
    if (item.timezone) c.tz = String(item.timezone);
    return c;
  });

  const lines = text.split("\n");
  const keyLine = lineOf(lineStarts(text), sPair.key.range[0]);
  const { first, end, col } = blockSpan(lines, keyLine);
  const comments = lines.slice(first, end).filter(isComment).map((l) => l.trim());
  const kept = [...lines.slice(0, first), ...lines.slice(end)];
  const hasDispatch = on.items.some((p) => YAML.isScalar(p.key) && p.key.value === "workflow_dispatch");
  if (!hasDispatch) kept.splice(first, 0, `${" ".repeat(col)}workflow_dispatch:`);
  const out = kept.join("\n");

  const want = JSON.parse(JSON.stringify(before));
  delete want.on.schedule;
  if (!hasDispatch) want.on.workflow_dispatch = null;
  if (!Object.keys(want.on).length) throw new Manual("`on:` would be left empty");
  let after;
  try {
    after = toJS(out);
  } catch {
    throw new Manual("removing the schedule block left YAML that does not parse");
  }
  if (stable(after) !== stable(want)) throw new Manual("removing the schedule block changed more than on.schedule");
  return { text: out, crons, comments, addedDispatch: !hasDispatch };
}

// The workflow_dispatch input names a caller declares.
function dispatchInputs(text) {
  const on = (toJS(text) || {}).on;
  const wd = on && typeof on === "object" ? on.workflow_dispatch : null;
  return wd && typeof wd === "object" && wd.inputs && typeof wd.inputs === "object" ? Object.keys(wd.inputs) : [];
}

const SAFE_KEY = /^[A-Za-z0-9_.-]+$/;
const keyText = (k) => (SAFE_KEY.test(k) && !/^[0-9.]/.test(k) ? k : JSON.stringify(k));
const scalarText = (v) => JSON.stringify(typeof v === "boolean" ? String(v) : String(v));

// One scheduler.yml entry as text, in the scheduler's documented shape.
function entryText(name, { comments = [], crons, canonical = {}, inputNames = null }) {
  const out = [`${keyText(name)}:`];
  for (const c of comments) out.push(`  ${c}`);
  if (canonical.max_runtime !== undefined) out.push(`  max_runtime: ${scalarText(canonical.max_runtime)}`);
  out.push("  schedules:");
  for (const c of crons) {
    out.push(`    - cron: ${JSON.stringify(c.cron)}`);
    if (c.tz) out.push(`      tz: ${JSON.stringify(c.tz)}`);
    if (c.at !== undefined) throw new Manual(`${name}: a one-time \`at:\` schedule is the site's to add by hand`);
  }
  const inputs = canonical.inputs && typeof canonical.inputs === "object" ? canonical.inputs : {};
  const keep = Object.keys(inputs).filter((k) => inputNames === null || inputNames.includes(k));
  if (keep.length) {
    out.push("  # Dispatch inputs for a scheduled run, from cms-platform's examples/site.");
    out.push("  inputs:");
    for (const k of keep) out.push(`    ${keyText(k)}: ${scalarText(inputs[k])}`);
  }
  return out.join("\n") + "\n";
}

function canonicalCrons(spec) {
  const s = spec && Array.isArray(spec.schedules) ? spec.schedules : [];
  return s.map((x) => {
    if (x && x.at !== undefined) throw new Manual("the canonical entry has a one-time `at:` schedule");
    return { cron: String(x.cron), ...(x.tz ? { tz: String(x.tz) } : {}) };
  });
}

// The scheduler file without one top-level entry, verified by re-parse.
function removeEntry(text, name) {
  const doc = parseDoc(text, "scheduler.yml");
  if (!YAML.isMap(doc.contents)) throw new Manual("scheduler.yml is not a mapping");
  const pair = doc.contents.items.find((p) => YAML.isScalar(p.key) && String(p.key.value) === name);
  if (!pair) return text;
  const lines = text.split("\n");
  const keyLine = lineOf(lineStarts(text), pair.key.range[0]);
  const { first, end } = blockSpan(lines, keyLine);
  let stop = end;
  while (stop < lines.length && isBlank(lines[stop])) stop++;
  const out = [...lines.slice(0, first), ...lines.slice(stop)].join("\n");
  const want = doc.toJS();
  delete want[name];
  if (stable(toJS(out) || {}) !== stable(want)) throw new Manual(`removing ${name} from scheduler.yml changed more than that entry`);
  return out;
}

function headerOf(canonicalText) {
  if (!canonicalText) return DEFAULT_HEADER;
  const lines = canonicalText.split("\n");
  const head = [];
  for (const l of lines) {
    if (isComment(l) || isBlank(l)) head.push(l);
    else break;
  }
  while (head.length && isBlank(head[head.length - 1])) head.pop();
  return head.length ? `${head.join("\n")}\n` : DEFAULT_HEADER;
}

function reconcile({ workflowsDir, schedulerFile, canonicalSchedulerText, dictated, seeded = [], retired = [] }) {
  const report = [];
  let manual = 0;
  const say = (line) => report.push(line);
  const fail = (name, msg) => {
    manual += 1;
    say(`MANUAL ${name}: ${msg}`);
  };

  const canonical = (canonicalSchedulerText && toJS(canonicalSchedulerText)) || {};
  const existed = fs.existsSync(schedulerFile);
  let sched = existed ? fs.readFileSync(schedulerFile, "utf8") : "";
  let current;
  try {
    current = (sched && toJS(sched)) || {};
  } catch {
    say(`MANUAL ${path.basename(schedulerFile)}: does not parse; no caller was changed`);
    return { report, manual: 1, changed: false };
  }
  if (typeof current !== "object" || Array.isArray(current)) {
    say(`MANUAL ${path.basename(schedulerFile)}: is not a mapping; no caller was changed`);
    return { report, manual: 1, changed: false };
  }
  // The scheduler reads `off` and a YAML false alike (discovery.py `_is_off`).
  if (current.scheduler === false || (current.scheduler !== undefined && String(current.scheduler).toLowerCase() === "off")) {
    say(`SKIPPED ${path.basename(schedulerFile)}: the site turned the scheduler off (top-level \`scheduler: off\`); callers keep \`on: schedule\``);
    // A seeded caller came without `on: schedule`, so with the scheduler off
    // nothing would run it: a person must give it a cron.
    const orphans = seeded.filter((n) => dictated.includes(n) && canonical[n]);
    for (const n of orphans) say(`MANUAL ${n}: seeded without \`on: schedule\` while the scheduler is off; give it a cron`);
    return { report, manual: orphans.length, changed: false };
  }

  const appended = [];
  const writes = [];
  for (const name of [...dictated].sort()) {
    const file = path.join(workflowsDir, name);
    if (!fs.existsSync(file)) continue;
    const text = fs.readFileSync(file, "utf8");
    try {
      const moved = removeSchedule(text);
      const spec = canonical[name];
      if (moved) {
        if (current[name] !== undefined) {
          throw new Manual(
            `scheduler.yml already has an entry for it and the caller still has \`on: schedule\` ` +
            "(the scheduler's `two-sources` error): keep one and delete the other",
          );
        }
        appended.push(entryText(name, {
          comments: moved.comments, crons: moved.crons, canonical: spec || {}, inputNames: dispatchInputs(text),
        }));
        writes.push([file, moved.text]);
        say(`MOVED ${name}: ${moved.crons.map((c) => c.cron + (c.tz ? ` (${c.tz})` : "")).join(", ")}` +
          (moved.addedDispatch ? "; added workflow_dispatch" : ""));
      } else if (seeded.includes(name) && spec && current[name] === undefined) {
        appended.push(entryText(name, { crons: canonicalCrons(spec), canonical: spec, inputNames: dispatchInputs(text) }));
        say(`ADDED ${name}: seeded caller, canonical schedule`);
      }
    } catch (e) {
      if (!(e instanceof Manual)) throw e;
      fail(name, e.message);
    }
  }

  let next = sched;
  for (const name of retired) {
    if (current[name] === undefined) continue;
    try {
      next = removeEntry(next, name);
      say(`REMOVED ${name}: retired caller`);
    } catch (e) {
      if (!(e instanceof Manual)) throw e;
      fail(name, e.message);
    }
  }
  if (appended.length) {
    if (!next.trim()) next = headerOf(canonicalSchedulerText);
    if (!next.endsWith("\n")) next += "\n";
    next += appended.map((t) => `\n${t}`).join("");
  }

  // The scheduler file and every caller change together, or not at all: a
  // caller without its cron and no entry for it stops running on schedule.
  if (next !== sched) {
    let parsed;
    try {
      parsed = toJS(next) || {};
    } catch {
      say("MANUAL scheduler.yml: the merged file does not parse; nothing was written");
      return { report, manual: manual + 1, changed: false };
    }
    for (const [file] of writes) {
      const name = path.basename(file);
      const got = parsed[name] && parsed[name].schedules;
      if (!Array.isArray(got) || !got.length) {
        say(`MANUAL ${name}: its entry did not round-trip; nothing was written`);
        return { report, manual: manual + 1, changed: false };
      }
    }
    fs.mkdirSync(path.dirname(schedulerFile), { recursive: true });
    fs.writeFileSync(schedulerFile, next);
    for (const [file, text] of writes) fs.writeFileSync(file, text);
  }
  return { report, manual, changed: next !== sched };
}

function list(v) {
  return (v || "").split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
}

function argOf(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 ? process.argv[i + 1] : undefined;
}

function main() {
  const workflowsDir = argOf("workflows-dir");
  const schedulerFile = argOf("scheduler-file");
  const canonicalScheduler = argOf("canonical-scheduler");
  if (!workflowsDir || !schedulerFile || !canonicalScheduler) {
    console.error("usage: reconcile-caller-schedules.js --workflows-dir DIR --scheduler-file FILE " +
      "--canonical-scheduler FILE --dictated a.yml,b.yml [--seeded ...] [--retired ...]");
    return 2;
  }
  const dictated = list(argOf("dictated"));
  if (!dictated.length) {
    console.error("--dictated is empty: refusing to guess which callers are platform-dictated");
    return 2;
  }
  const res = reconcile({
    workflowsDir,
    schedulerFile,
    canonicalSchedulerText: fs.readFileSync(canonicalScheduler, "utf8"),
    dictated,
    seeded: list(argOf("seeded")),
    retired: list(argOf("retired")),
  });
  for (const line of res.report) console.log(line);
  console.log(`SUMMARY changed=${res.changed} manual=${res.manual}`);
  return res.manual ? 3 : 0;
}

module.exports = { reconcile, removeSchedule, entryText, removeEntry, SCHEDULER_BOT };

if (require.main === module) process.exit(main());

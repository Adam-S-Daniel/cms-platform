// @lane: local — pure-Node tests for scripts/reconcile-caller-schedules.js and
// the examples/site scheduler contract.
//
// WHY THIS EXISTS. The fleet workflow scheduler (aws-estate docs/scheduler.md)
// dispatches the crons listed in a repo's `.github/scheduler.yml`, on time, as
// `asd-fleet-workflow-scheduler[bot]`. A cron left in a workflow's
// `on: schedule` stays with GitHub (hours late); one in both places is the
// scheduler's `two-sources` error. platform-bump seeds only MISSING callers and
// pin-consistency ignores `on:`, so the move of a site's existing crons rides
// the bump commit through this reconciler. These tests drive it against
// synthetic consumers, then run the REAL pin-consistency checker's shape
// comparison over the result.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { test, expect } = require("./base");
const { parseYaml } = require("./workflow-yaml-utils");

const ROOT = path.resolve(__dirname, "..");
const RECONCILE = path.join(ROOT, "scripts/reconcile-caller-schedules.js");
const EXAMPLES = path.join(ROOT, "examples/site/.github");
const BOT = "asd-fleet-workflow-scheduler[bot]";
const { reconcile, removeSchedule } = require(RECONCILE);
const { structuralShape } = require(path.join(ROOT, "scripts/check-platform-pin-consistency.js"));

const CANON_SCHED = `# header line one
# header line two

page-frame-live.yml:
  schedules:
    - cron: "41 11 * * *"
  inputs:
    dry_run: "false"

new-thing.yml:
  max_runtime: 15m
  schedules:
    - cron: "7 3 * * *"
`;

// A consumer caller with a SITE-tuned cron, comments on the block, and a
// dispatch input the canonical entry sets.
const SITE_PFL = `name: Page frame (live)
run-name: >-
  \${{ github.event_name == 'schedule' && 'scheduled' || 'manual' }}

on:
  push:
    branches: [main]
  # Site-tuned: later than the template's slot.
  schedule:
    - cron: '9 12 * * *'
      timezone: America/New_York

  workflow_dispatch:
    inputs:
      dry_run:
        type: boolean
        default: true

permissions:
  contents: read

jobs:
  check:
    uses: Adam-S-Daniel/cms-platform/.github/workflows/page-frame-live.yml@v0.1.1
    with:
      dry_run: \${{ github.event_name == 'workflow_dispatch' && inputs.dry_run }}
`;

function tmpSite(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sched-reconcile-"));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}

function run(dir, opts = {}) {
  return reconcile({
    workflowsDir: path.join(dir, ".github/workflows"),
    schedulerFile: path.join(dir, ".github/scheduler.yml"),
    canonicalSchedulerText: CANON_SCHED,
    dictated: ["page-frame-live.yml", "new-thing.yml", "old-thing.yml"],
    ...opts,
  });
}

const read = (dir, rel) => fs.readFileSync(path.join(dir, rel), "utf8");

test("moves a site's tuned cron into scheduler.yml, with the canonical inputs, and drops on.schedule", () => {
  const dir = tmpSite({ ".github/workflows/page-frame-live.yml": SITE_PFL });
  const res = run(dir);
  expect(res.manual).toBe(0);
  expect(res.report).toContain("MOVED page-frame-live.yml: 9 12 * * * (America/New_York)");

  const caller = parseYaml(read(dir, ".github/workflows/page-frame-live.yml"));
  expect(Object.keys(caller.on).sort()).toEqual(["push", "workflow_dispatch"]);
  // Everything but on.schedule is untouched, call interface included.
  const before = parseYaml(SITE_PFL);
  delete before.on.schedule;
  expect(caller).toEqual(before);
  expect(structuralShape(read(dir, ".github/workflows/page-frame-live.yml")))
    .toEqual(structuralShape(SITE_PFL));
  expect(read(dir, ".github/workflows/page-frame-live.yml")).not.toContain("Site-tuned");

  const sched = read(dir, ".github/scheduler.yml");
  expect(sched.startsWith("# header line one\n# header line two\n")).toBe(true);
  expect(sched).toContain("# Site-tuned: later than the template's slot.");
  expect(parseYaml(sched)).toEqual({
    "page-frame-live.yml": {
      schedules: [{ cron: "9 12 * * *", tz: "America/New_York" }],
      inputs: { dry_run: "false" },
    },
  });
});

test("is idempotent: a second run changes nothing", () => {
  const dir = tmpSite({ ".github/workflows/page-frame-live.yml": SITE_PFL });
  run(dir);
  const a = read(dir, ".github/scheduler.yml");
  const b = read(dir, ".github/workflows/page-frame-live.yml");
  const res = run(dir);
  expect(res.changed).toBe(false);
  expect(res.manual).toBe(0);
  expect(read(dir, ".github/scheduler.yml")).toBe(a);
  expect(read(dir, ".github/workflows/page-frame-live.yml")).toBe(b);
});

test("drops a canonical input the caller does not declare (a dispatch would 422)", () => {
  const noInputs = SITE_PFL.replace(/ {2}workflow_dispatch:\n(?: {4}.*\n)+/, "  workflow_dispatch:\n");
  const dir = tmpSite({ ".github/workflows/page-frame-live.yml": noInputs });
  expect(run(dir).manual).toBe(0);
  expect(parseYaml(read(dir, ".github/scheduler.yml"))["page-frame-live.yml"].inputs).toBeUndefined();
});

test("adds workflow_dispatch when the caller has none", () => {
  const text = `on:\n  schedule:\n    - cron: "1 2 * * *"\njobs:\n  a:\n    uses: x/y/.github/workflows/z.yml@v1\n`;
  const out = removeSchedule(text);
  expect(out.addedDispatch).toBe(true);
  expect(parseYaml(out.text).on).toEqual({ workflow_dispatch: null });
});

test("a cron in both places is left for a person (the scheduler's two-sources error)", () => {
  const dir = tmpSite({
    ".github/workflows/page-frame-live.yml": SITE_PFL,
    ".github/scheduler.yml": `page-frame-live.yml:\n  schedules:\n    - cron: "1 1 * * *"\n`,
  });
  const res = run(dir);
  expect(res.manual).toBe(1);
  expect(res.report.join("\n")).toMatch(/MANUAL page-frame-live\.yml: .*two-sources/);
  expect(read(dir, ".github/workflows/page-frame-live.yml")).toBe(SITE_PFL);
});

test("a site-authored workflow with a cron is never touched", () => {
  const own = `on:\n  schedule:\n    - cron: "5 5 * * *"\n  workflow_dispatch:\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps: [{ run: "true" }]\n`;
  const dir = tmpSite({ ".github/workflows/site-own.yml": own });
  const res = run(dir);
  expect(res.changed).toBe(false);
  expect(read(dir, ".github/workflows/site-own.yml")).toBe(own);
  expect(fs.existsSync(path.join(dir, ".github/scheduler.yml"))).toBe(false);
});

test("a seeded caller gets the canonical entry; a retired caller loses its entry", () => {
  const seeded = `on:\n  workflow_dispatch:\njobs:\n  a:\n    uses: x/y/.github/workflows/z.yml@v1\n`;
  const dir = tmpSite({
    ".github/workflows/new-thing.yml": seeded,
    ".github/scheduler.yml": `# site header\n\nold-thing.yml:\n  # why\n  schedules:\n    - cron: "3 3 * * *"\n\nkeep-me.yml:\n  schedules:\n    - cron: "4 4 * * *"\n`,
  });
  const res = run(dir, { seeded: ["new-thing.yml"], retired: ["old-thing.yml"] });
  expect(res.manual).toBe(0);
  const sched = read(dir, ".github/scheduler.yml");
  expect(sched.startsWith("# site header\n")).toBe(true);
  expect(sched).not.toContain("# why");
  expect(parseYaml(sched)).toEqual({
    "keep-me.yml": { schedules: [{ cron: "4 4 * * *" }] },
    "new-thing.yml": { max_runtime: "15m", schedules: [{ cron: "7 3 * * *" }] },
  });
});

test("a repo that turned the scheduler off keeps its crons", () => {
  const dir = tmpSite({
    ".github/workflows/page-frame-live.yml": SITE_PFL,
    ".github/scheduler.yml": "scheduler: off\n",
  });
  const res = run(dir);
  expect(res.changed).toBe(false);
  expect(read(dir, ".github/workflows/page-frame-live.yml")).toBe(SITE_PFL);
});

test("`scheduler: false` is off too, and a seeded caller left without a cron is MANUAL", () => {
  const seeded = `on:\n  workflow_dispatch:\njobs:\n  a:\n    uses: x/y/.github/workflows/z.yml@v1\n`;
  const dir = tmpSite({
    ".github/workflows/page-frame-live.yml": SITE_PFL,
    ".github/workflows/new-thing.yml": seeded,
    ".github/scheduler.yml": "scheduler: false\n",
  });
  const res = run(dir, { seeded: ["new-thing.yml"] });
  expect(res.changed).toBe(false);
  expect(res.manual).toBe(1);
  expect(res.report.join("\n")).toContain("MANUAL new-thing.yml");
  expect(read(dir, ".github/workflows/page-frame-live.yml")).toBe(SITE_PFL);
});

test("the CLI exits 3 on a MANUAL line and 0 otherwise", () => {
  const canon = path.join(tmpSite({ "s.yml": CANON_SCHED }), "s.yml");
  const args = (dir) => [RECONCILE, "--workflows-dir", path.join(dir, ".github/workflows"),
    "--scheduler-file", path.join(dir, ".github/scheduler.yml"), "--canonical-scheduler", canon,
    "--dictated", "page-frame-live.yml", "--seeded", "", "--retired", ""];
  const ok = tmpSite({ ".github/workflows/page-frame-live.yml": SITE_PFL });
  const r0 = spawnSync(process.execPath, args(ok), { encoding: "utf8" });
  expect(r0.status).toBe(0);
  expect(r0.stdout).toContain("SUMMARY changed=true manual=0");
  const bad = tmpSite({
    ".github/workflows/page-frame-live.yml": SITE_PFL,
    ".github/scheduler.yml": `page-frame-live.yml:\n  schedules:\n    - cron: "1 1 * * *"\n`,
  });
  const r3 = spawnSync(process.execPath, args(bad), { encoding: "utf8" });
  expect(r3.status).toBe(3);
});

// ── The examples/site contract ───────────────────────────────────────────────

const exampleCallers = () => fs.readdirSync(path.join(EXAMPLES, "workflows")).filter((n) => /\.ya?ml$/.test(n));

test("no examples/site caller carries on.schedule; every scheduler.yml entry names a dispatchable caller", () => {
  const sched = parseYaml(fs.readFileSync(path.join(EXAMPLES, "scheduler.yml"), "utf8"));
  const callers = exampleCallers();
  for (const name of callers) {
    const doc = parseYaml(fs.readFileSync(path.join(EXAMPLES, "workflows", name), "utf8"));
    expect(Object.keys(doc.on || {}), `${name} still has on.schedule`).not.toContain("schedule");
  }
  for (const [name, spec] of Object.entries(sched)) {
    expect(callers, `scheduler.yml names ${name}, which examples/site does not ship`).toContain(name);
    const doc = parseYaml(fs.readFileSync(path.join(EXAMPLES, "workflows", name), "utf8"));
    expect(Object.keys(doc.on || {}), `${name} has no workflow_dispatch`).toContain("workflow_dispatch");
    expect(spec.schedules.length, `${name} has no schedules`).toBeGreaterThan(0);
    // A required dispatch input with no default needs a value here, or the
    // scheduler's audit errors and the dispatch is refused.
    const ins = (doc.on.workflow_dispatch && doc.on.workflow_dispatch.inputs) || {};
    for (const [k, v] of Object.entries(ins)) {
      if (v && v.required && v.default === undefined) {
        expect(Object.keys(spec.inputs || {}), `${name} needs scheduler input ${k}`).toContain(k);
      }
    }
    for (const k of Object.keys(spec.inputs || {})) {
      expect(Object.keys(ins), `${name}: scheduler input ${k} is not a dispatch input`).toContain(k);
    }
  }
});

// The fleet scheduler ticks at minutes 2, 7, 12, ... 57 (aws-estate
// docs/scheduler.md); a cron on any other minute waits for the next tick, and
// the scheduler's audit warns about it every day.
test("every scheduler.yml cron fires on the scheduler's 5-minute tick", () => {
  const minutesOf = (field) =>
    field.split(",").flatMap((part) => {
      const [base, step] = part.split("/");
      const [a, b] = base === "*" ? [0, 59] : base.split("-").map(Number);
      const end = b === undefined ? (step ? 59 : a) : b;
      const out = [];
      for (let m = a; m <= end; m += Number(step || 1)) out.push(m);
      return out;
    });
  expect(minutesOf("*/5").slice(0, 3)).toEqual([0, 5, 10]);
  expect(minutesOf("2-57/5")).toHaveLength(12);
  for (const file of [path.join(EXAMPLES, "scheduler.yml"), path.join(ROOT, ".github/scheduler.yml")]) {
    const crons = Object.entries(parseYaml(fs.readFileSync(file, "utf8"))).flatMap(([name, spec]) =>
      spec.schedules.map((s) => ({ name, cron: s.cron })),
    );
    expect(crons.length, file).toBeGreaterThan(0);
    for (const { name, cron } of crons) {
      const off = minutesOf(cron.split(" ")[0]).filter((m) => m % 5 !== 2);
      expect(off, `${file}: ${name} "${cron}" fires between ticks; use minutes ending in 2 or 7`).toEqual([]);
    }
  }
});

test("a dispatch input that defaults to a dry run is overridden for the scheduled run", () => {
  const sched = parseYaml(fs.readFileSync(path.join(EXAMPLES, "scheduler.yml"), "utf8"));
  for (const name of Object.keys(sched)) {
    const doc = parseYaml(fs.readFileSync(path.join(EXAMPLES, "workflows", name), "utf8"));
    const dry = ((doc.on.workflow_dispatch && doc.on.workflow_dispatch.inputs) || {}).dry_run;
    if (dry && String(dry.default) === "true") {
      expect(String((sched[name].inputs || {}).dry_run), `${name} would run dry on schedule`).toBe("false");
    }
  }
});

// Every reusable expression that tells a scheduled run apart must also accept
// the scheduler's dispatch. Reads parsed `if:` values and env values only, so a
// comment can never satisfy or trip it.
test("reusable `== 'schedule'` tests also accept the scheduler's bot", () => {
  const dir = path.join(ROOT, ".github/workflows");
  const offenders = [];
  const visit = (node, where) => {
    if (typeof node === "string") {
      if (/github\.event_name\s*[!=]=\s*'schedule'/.test(node) && !node.includes(BOT)) offenders.push(where);
      return;
    }
    if (Array.isArray(node)) node.forEach((v, i) => visit(v, `${where}[${i}]`));
    else if (node && typeof node === "object") {
      for (const [k, v] of Object.entries(node)) if (k !== "run-name") visit(v, `${where}.${k}`);
    }
  };
  for (const name of fs.readdirSync(dir).filter((n) => /\.ya?ml$/.test(n))) {
    const doc = parseYaml(fs.readFileSync(path.join(dir, name), "utf8"));
    if (!doc || !doc.on || !Object.prototype.hasOwnProperty.call(doc.on, "workflow_call")) continue;
    visit(doc.jobs, name);
  }
  expect(offenders).toEqual([]);
});

test("platform-bump runs the schedule reconciler from the release it bumps to", () => {
  const wf = fs.readFileSync(path.join(ROOT, ".github/workflows/platform-bump.yml"), "utf8");
  const steps = parseYaml(wf).jobs.bump.steps;
  const body = steps.map((s) => s.run || "").join("\n");
  expect(body).toContain("contents/scripts/reconcile-caller-schedules.js?ref=$LATEST");
  expect(body).toContain("contents/examples/site/.github/scheduler.yml?ref=$LATEST");
  // Before the commit, so the move rides the bump commit.
  expect(body.indexOf("reconcile-caller-schedules.js")).toBeLessThan(body.indexOf('git commit -m "chore: bump cms-platform'));
});

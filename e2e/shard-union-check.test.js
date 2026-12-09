// @lane: local — unit tests of e2e/shard-union-check.js and its wiring into the
// e2e reusable's required gate (#1197). Platform-internal: in PLATFORM_META_SPECS.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { test, expect } = require("@playwright/test");
const { checkShards } = require("./shard-union-check");
const { parseYaml, readWorkflow } = require("./workflow-yaml-utils");

const FILES = ["a.spec.js", "b.spec.js", "c.spec.js"];
const shard = (i, bin, files = FILES, project = "p") => ({ name: `s${i}`, project, shard: `${i}/3`, files, bin });

test("three shards that split the list cleanly pass", () => {
  const r = checkShards([shard(1, ["a.spec.js"]), shard(2, ["b.spec.js"]), shard(3, ["c.spec.js"])]);
  expect(r.problems).toEqual([]);
});

test("a spec no bin holds fails", () => {
  const r = checkShards([shard(1, ["a.spec.js"]), shard(2, ["b.spec.js"]), shard(3, [])]);
  expect(r.problems.join("\n")).toContain("c.spec.js ran in no shard");
});

test("two runners that listed differently fail, even when the bins cover each list", () => {
  const r = checkShards([
    shard(1, ["a.spec.js"], ["a.spec.js", "b.spec.js"]),
    shard(2, ["b.spec.js"], ["a.spec.js", "b.spec.js"]),
    shard(3, ["c.spec.js"]),
  ]);
  expect(r.problems.join("\n")).toContain("listed different spec files");
});

test("a spec in two bins, a missing shard and a malformed report each fail", () => {
  expect(checkShards([shard(1, ["a.spec.js", "b.spec.js"]), shard(2, ["b.spec.js"]), shard(3, ["c.spec.js"])]).problems.join("\n"))
    .toContain("b.spec.js is in shard 1/3 and shard 2/3");
  expect(checkShards([shard(1, ["a.spec.js", "b.spec.js"]), shard(3, ["c.spec.js"])]).problems.join("\n"))
    .toContain("shard 2/3 never reported");
  expect(checkShards([{ ...shard(1, null), bin: null }, shard(2, []), shard(3, FILES)]).problems.join("\n"))
    .toContain("wrote no bin.txt");
});

test("the CLI exits 1 on a gap, 0 on a clean split and on an empty directory", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "shards-"));
  try {
    const write = (slot, project, s, files, bin) => {
      const d = path.join(root, slot);
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, "project"), `${project}\n`);
      fs.writeFileSync(path.join(d, "shard"), `${s}\n`);
      fs.writeFileSync(path.join(d, "files.txt"), files.map((f) => `${f}\n`).join(""));
      fs.writeFileSync(path.join(d, "bin.txt"), bin.map((f) => `${f}\n`).join(""));
    };
    const run = () => spawnSync(process.execPath, [path.join(__dirname, "shard-union-check.js"), root], { encoding: "utf8" });
    expect(run().status).toBe(0);
    write("e2e-shard-p-1", "p", "1/2", ["a.spec.js", "b.spec.js"], ["a.spec.js"]);
    write("e2e-shard-p-2", "p", "2/2", ["a.spec.js", "b.spec.js"], []);
    const bad = run();
    expect(bad.status).toBe(1);
    expect(bad.stdout).toContain("b.spec.js ran in no shard");
    write("e2e-shard-p-2", "p", "2/2", ["a.spec.js", "b.spec.js"], ["b.spec.js"]);
    expect(run().status).toBe(0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("every admin shard job uploads its list and the required gate checks the union", () => {
  const wf = parseYaml(readWorkflow("e2e-tests.yml"));
  const upload = wf.jobs.project.steps.find((s) => s.name === "Upload this shard's spec list");
  expect(upload, "shard jobs upload no spec list").toBeTruthy();
  expect(upload.with.name).toBe("e2e-shard-${{ matrix.slot }}");
  expect(upload.with["if-no-files-found"], "an unsharded job uploads nothing").toBe("ignore");
  const pick = wf.jobs.project.steps.find((s) => s.id === "bin");
  expect(pick.run).toContain('"$dir/project"');
  expect(pick.run).toContain('"$dir/shard"');
  const gate = wf.jobs.e2e.steps;
  const dl = gate.find((s) => String(s.uses || "").startsWith("actions/download-artifact@"));
  expect(dl && dl.with.pattern).toBe("e2e-shard-*");
  const check = gate.find((s) => String(s.run || "").includes("shard-union-check.js"));
  expect(check, "the e2e gate never runs shard-union-check.js").toBeTruthy();
  expect(check["continue-on-error"], "a fail-open union check proves nothing").toBeFalsy();
  // The check comes after the matrix verdict, inside the same required job.
  expect(gate.indexOf(check)).toBeGreaterThan(gate.findIndex((s) => s.name === "Gate on the project matrix"));
});

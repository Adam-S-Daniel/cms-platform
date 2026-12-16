// @lane: local — unit tests of scripts/s3-sync-skip-unchanged.js on a temp
// directory with a fake `aws` (no AWS, no network), plus the deploy
// workflows' wiring of it; reads only platform files.
//
// A fresh build makes every file newer than its object, so `aws s3 sync`
// uploaded the whole site on every deploy (December 2026: about 525 uploads
// per production deploy and 600 per preview run on jodidaniel.com). The
// helper sets each file the bucket already holds byte for byte back to its
// object's time, so the sync skips it. This holds:
//   1. which files are skipped: same size and MD5 equal to a single-part
//      ETag only; changed, new and multipart objects are uploaded;
//   2. a failed listing skips nothing, and a second pass on another prefix
//      undoes what the first set back (deploy-preview's pr-<N>/ then
//      cms-<slug>/);
//   3. it logs counts, never a key;
//   4. every `aws s3 sync` in deploy-production.yml and deploy-preview.yml
//      runs the helper first on the same source and destination, and every
//      job that syncs passes `force_full_upload` through;
//   5. a changed `--cache-control` value is noticed: a skipped object keeps
//      its old header until a deploy with `force_full_upload`.
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test, expect } = require("./base");
const { loadWorkflow, awsCommands, flagValues } = require("./workflow-yaml-utils");
const { parseDest, planTouches, main } = require("../scripts/s3-sync-skip-unchanged.js");

const md5 = (text) => crypto.createHash("md5").update(text).digest("hex");
const OLD = "2026-12-01T10:00:00.000Z";
const NOW = Date.parse("2026-12-16T12:00:00.000Z");

function tree(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "skip-unchanged-"));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}
const object = (Key, text, extra = {}) => ({
  Key, ETag: `"${md5(text)}"`, Size: Buffer.byteLength(text), LastModified: OLD, ...extra,
});
const fakeAws = (contents) => () => JSON.stringify({ Contents: contents });
const mtime = (dir, rel) => fs.statSync(path.join(dir, rel)).mtimeMs;
function run(argv, opts = {}) {
  const lines = [];
  const code = main(argv, { env: {}, now: NOW, log: (l) => lines.push(l), ...opts });
  return { code, lines };
}

test.describe("skip-unchanged: what is skipped", () => {
  const local = [
    { rel: "same.css", size: 5 },
    { rel: "edited.html", size: 5 },
    { rel: "grown.html", size: 9 },
    { rel: "added.png", size: 5 },
    { rel: "big.mp4", size: 5 },
  ];
  const remote = [
    { Key: "p/same.css", ETag: `"${md5("aaaaa").toUpperCase()}"`, Size: 5, LastModified: OLD },
    { Key: "p/edited.html", ETag: `"${md5("bbbbb")}"`, Size: 5, LastModified: OLD },
    { Key: "p/grown.html", ETag: `"${md5("ccccc")}"`, Size: 5, LastModified: OLD },
    { Key: "p/big.mp4", ETag: `"${md5("x")}-3"`, Size: 5, LastModified: OLD },
    { Key: "p/elsewhere.js", ETag: `"${md5("z")}"`, Size: 1, LastModified: "2026-12-16T11:59:59.000Z" },
  ];
  const contents = { "same.css": "aaaaa", "edited.html": "XXXXX", "grown.html": "ccccccccc", "added.png": "ddddd", "big.mp4": "xxxxx" };

  test("only same size and MD5 equal to a single-part ETag are set back to the object's time", () => {
    const hashed = [];
    const { touches, counts } = planTouches({
      local, remote, prefix: "p/", now: NOW, md5: (rel) => { hashed.push(rel); return md5(contents[rel]); },
    });
    expect(counts).toEqual({ matched: 1, changed: 2, new: 1, multipart: 1 });
    const byRel = Object.fromEntries(touches.map((t) => [t.rel, t]));
    expect(byRel["same.css"]).toMatchObject({ skip: true, mtime: new Date(OLD) });
    for (const rel of ["edited.html", "grown.html", "added.png", "big.mp4"]) expect(byRel[rel].skip).toBe(false);
    // A size mismatch never reads the file.
    expect(hashed.sort()).toEqual(["edited.html", "same.css"]);
  });

  test("a file not skipped gets a time newer than every listed object, even one newer than the clock", () => {
    const { touches } = planTouches({ local, remote, prefix: "p/", now: Date.parse(OLD), md5: (rel) => md5(contents[rel]) });
    const newest = Date.parse("2026-12-16T11:59:59.000Z");
    for (const t of touches.filter((x) => !x.skip)) expect(t.mtime.getTime()).toBeGreaterThan(newest);
  });

  test("a key under another prefix does not match", () => {
    const { counts } = planTouches({ local: [{ rel: "same.css", size: 5 }], remote, prefix: "q/", now: NOW, md5: () => md5("aaaaa") });
    expect(counts.new).toBe(1);
  });

  test("destinations parse to bucket and a slash-ended prefix; anything else throws", () => {
    expect(parseDest("s3://site-production/")).toEqual({ bucket: "site-production", prefix: "" });
    expect(parseDest("s3://site-previews/pr-12")).toEqual({ bucket: "site-previews", prefix: "pr-12/" });
    expect(() => parseDest("site-production")).toThrow();
    expect(() => parseDest("s3:///x")).toThrow();
  });
});

test.describe("skip-unchanged: the command", () => {
  test("sets unchanged files back and leaves the rest fresh; logs counts, never a key", () => {
    const dir = tree({ "index.html": "home", "css/site.css": "body{}", "new.html": "new" });
    const { code, lines } = run([dir, "s3://site-production/"], {
      run: fakeAws([object("index.html", "old home"), object("css/site.css", "body{}")]),
    });
    expect(code).toBe(0);
    expect(mtime(dir, "css/site.css")).toBe(Date.parse(OLD));
    expect(mtime(dir, "index.html")).toBeGreaterThanOrEqual(NOW);
    expect(mtime(dir, "new.html")).toBeGreaterThanOrEqual(NOW);
    const out = lines.join("\n");
    expect(out).toContain("1 unchanged (skipped), 1 changed, 1 new, 0 not comparable");
    for (const name of ["index", "site.css", "new.html"]) expect(out).not.toContain(name);
  });

  test("lists the destination's bucket and prefix, and logs only the prefix's shape", () => {
    const dir = tree({ "a.html": "a" });
    let args;
    const { lines } = run([dir, "s3://site-previews/cms-posts-secret-title/"], {
      run: (cmd, a) => { args = [cmd, ...a]; return "{}"; },
    });
    expect(args).toEqual(["aws", "s3api", "list-objects-v2", "--bucket", "site-previews", "--output", "json", "--prefix", "cms-posts-secret-title/"]);
    expect(lines.join("\n")).toContain("cms-*/");
    expect(lines.join("\n")).not.toContain("secret");
  });

  for (const [name, fake] of [
    ["the listing fails", () => { const e = new Error("AccessDenied"); e.status = 254; throw e; }],
    ["the listing is not JSON", () => "<html>"],
    ["the listing has no Contents array", () => JSON.stringify({ Contents: "x" })],
  ]) {
    test(`when ${name}, nothing is skipped and the step still passes`, () => {
      const dir = tree({ "a.css": "same" });
      fs.utimesSync(path.join(dir, "a.css"), new Date(OLD), new Date(OLD)); // as a pass on another prefix left it
      const { code, lines } = run([dir, "s3://site-previews/cms-x/"], { run: fake });
      expect(code).toBe(0);
      expect(mtime(dir, "a.css")).toBe(NOW);
      expect(lines.join("\n")).toContain("::warning::");
    });
  }

  test("FORCE_FULL_UPLOAD=true skips nothing and does not list", () => {
    const dir = tree({ "a.css": "same" });
    let listed = false;
    const { code } = run([dir, "s3://site-production/"], {
      env: { FORCE_FULL_UPLOAD: "true" },
      run: () => { listed = true; return JSON.stringify({ Contents: [object("a.css", "same")] }); },
    });
    expect(code).toBe(0);
    expect(listed).toBe(false);
    expect(mtime(dir, "a.css")).toBe(NOW);
  });

  test("a second pass on another prefix uploads a file the first pass set back", () => {
    const dir = tree({ "post.html": "v2" });
    run([dir, "s3://site-previews/pr-12/"], { run: fakeAws([object("pr-12/post.html", "v2")]) });
    expect(mtime(dir, "post.html")).toBe(Date.parse(OLD));
    // The cms- prefix holds an older version of the same size, uploaded later.
    run([dir, "s3://site-previews/cms-posts-a/"], {
      run: fakeAws([object("cms-posts-a/post.html", "v1", { LastModified: "2026-12-10T00:00:00.000Z" })]),
    });
    expect(mtime(dir, "post.html")).toBeGreaterThan(Date.parse("2026-12-10T00:00:00.000Z"));
  });

  test("a bad destination or a missing tree fails the step instead of guessing", () => {
    expect(run(["/nonexistent-skip-unchanged", "s3://site-production/"], { run: fakeAws([]) }).code).toBe(1);
    expect(run([tree({ "a": "a" }), "site-production"], { run: fakeAws([]) }).code).toBe(1);
    expect(run([], { run: fakeAws([]) }).code).toBe(1);
  });
});

test.describe("skip-unchanged: the deploy workflows run it before every sync", () => {
  const HELPER = /(^|\/)scripts\/s3-sync-skip-unchanged\.js$/;

  // Shell words of each line of a run script, continuations joined.
  function lines(script) {
    return String(script || "").replace(/\\\r?\n/g, " ").split(/\r?\n/)
      .map((l) => (l.trim().match(/"[^"]*"|'[^']*'|\S+/g) || []).map((w) => w.replace(/^(["'])(.*)\1$/, "$2")))
      .filter((w) => w.length && !w[0].startsWith("#"));
  }
  // The helper's source and destination on one line, or null.
  function helperCall(words) {
    const at = words.indexOf("node");
    if (at === -1 || words[at + 1] !== "$SKIP_UNCHANGED") return null;
    return { src: words[at + 2], dest: words[at + 3] };
  }

  for (const file of ["deploy-production.yml", "deploy-preview.yml"]) {
    test(`${file}: each sync follows a helper call on its own source and destination`, () => {
      const wf = loadWorkflow(file);
      let syncs = 0;
      for (const [jobName, job] of Object.entries(wf.jobs || {})) {
        for (const step of job.steps || []) {
          const ls = lines(step.run);
          ls.forEach((words, i) => {
            const at = words.indexOf("aws");
            if (at === -1 || words[at + 1] !== "s3" || words[at + 2] !== "sync") return;
            syncs += 1;
            const where = `${file} ${jobName} "${step.name}"`;
            const call = ls.slice(0, i).map(helperCall).filter(Boolean).pop();
            expect(call, `${where}: no helper call before the sync`).toBeTruthy();
            expect(call, where).toEqual({ src: words[at + 3], dest: words[at + 4] });
            const helper = String((step.env || {}).SKIP_UNCHANGED || (job.env || {}).SKIP_UNCHANGED || "");
            const paths = helper.match(/[./\w-]*scripts\/s3-sync-skip-unchanged\.js/g) || [];
            expect(paths.length, `${where}: SKIP_UNCHANGED names the helper`).toBe(1);
            expect(paths[0]).toMatch(HELPER);
            expect(String((job.env || {}).FORCE_FULL_UPLOAD), `${where}: FORCE_FULL_UPLOAD`).toBe("${{ inputs.force_full_upload }}");
          });
        }
      }
      expect(syncs, `${file} has syncs`).toBeGreaterThanOrEqual(2);
      const input = wf.on.workflow_call.inputs.force_full_upload;
      expect(input).toMatchObject({ type: "boolean", default: false, required: false });
    });
  }

  test("production fetches the helper at the commit it was called at, and a failed fetch only skips it", () => {
    const steps = loadWorkflow("deploy-production.yml").jobs.deploy.steps;
    const self = steps.find((s) => s.id === "self");
    const helper = steps.find((s) => s.id === "helper");
    expect(self.env.JOB_CONTEXT).toBe("${{ toJSON(job) }}");
    expect(self.run).not.toMatch(/exit 1/);
    expect(helper).toMatchObject({ "continue-on-error": true });
    expect(helper.with.ref).toBe("${{ steps.self.outputs.sha }}");
    expect(helper.with["sparse-checkout"]).toBe("scripts/s3-sync-skip-unchanged.js");
    expect(steps.indexOf(self)).toBeLessThan(steps.indexOf(helper));
    for (const s of steps.filter((x) => x.env && "SKIP_UNCHANGED" in x.env)) {
      expect(s.env.SKIP_UNCHANGED).toContain("steps.helper.outcome == 'success'");
      expect(s.run).toMatch(/if \[ -n "\$SKIP_UNCHANGED" \]; then node "\$SKIP_UNCHANGED"/);
    }
  });

  // A skipped object keeps the header it was uploaded with. If this fails,
  // a `--cache-control` value changed: say in the release's VERSION-HISTORY
  // consumer effect that each site needs one deploy with
  // `force_full_upload: true`, then update the list below.
  test("the cache headers the syncs set are the ones recorded here", () => {
    const seen = [];
    for (const file of ["deploy-production.yml", "deploy-preview.yml"]) {
      for (const job of Object.values(loadWorkflow(file).jobs || {})) {
        for (const step of job.steps || []) {
          for (const words of awsCommands(step.run)) {
            if (words[1] === "s3" && words[2] === "sync") seen.push(...flagValues(words, "--cache-control"));
          }
        }
      }
    }
    expect([...new Set(seen)].sort()).toEqual([
      "no-cache, must-revalidate",
      "public, max-age=0, s-maxage=86400, must-revalidate",
      "public, max-age=86400",
    ]);
  });
});

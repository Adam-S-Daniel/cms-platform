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
//   5. a change to the upload rules uploads everything once, by itself: the
//      helper skips nothing unless the prefix's marker holds the current
//      fingerprint of the rules (the helper, both deploy workflows and the
//      Content-Type of each extension it may skip; never the runner's image,
//      kernel or AWS CLI release), and
//      each sync writes the marker only after it succeeds and never prunes it.
const { spawnSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test, expect } = require("./base");
const { loadWorkflow, parseYaml, awsCommands, shellCommands, flagValues } = require("./workflow-yaml-utils");
const {
  MARKER, MIME_TYPES, MIME_FILES, TYPED_EXTENSIONS, FINGERPRINT_FILES, extensionOf, typeRules, parseDest, planTouches, fingerprint, markerBody, main,
} = require("../scripts/s3-sync-skip-unchanged.js");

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
// The running rules' fingerprint in these tests, and the marker a prefix
// holds when it was last deployed under them.
const FP = "f".repeat(64);
const marker = (prefix = "", print = FP) => ({
  Key: prefix + MARKER, ETag: `"${md5(markerBody(print))}"`, Size: 65, LastModified: OLD,
});
const fakeAws = (contents) => () => JSON.stringify({ Contents: contents });
const mtime = (dir, rel) => fs.statSync(path.join(dir, rel)).mtimeMs;
function run(argv, opts = {}) {
  const lines = [];
  const code = main(argv, { env: {}, now: NOW, print: () => FP, log: (l) => lines.push(l), ...opts });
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
    expect(counts).toEqual({ matched: 1, changed: 2, new: 1, multipart: 1, untyped: 0 });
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
      run: fakeAws([marker(), object("index.html", "old home"), object("css/site.css", "body{}")]),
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
      run: (cmd, args) => { if (args[0] === "s3api") listed = true; return JSON.stringify({ Contents: [object("a.css", "same")] }); },
    });
    expect(code).toBe(0);
    expect(listed).toBe(false);
    expect(mtime(dir, "a.css")).toBe(NOW);
  });

  test("a second pass on another prefix uploads a file the first pass set back", () => {
    const dir = tree({ "post.html": "v2" });
    run([dir, "s3://site-previews/pr-12/"], { run: fakeAws([marker("pr-12/"), object("pr-12/post.html", "v2")]) });
    expect(mtime(dir, "post.html")).toBe(Date.parse(OLD));
    // The cms- prefix holds an older version of the same size, uploaded later.
    run([dir, "s3://site-previews/cms-posts-a/"], {
      run: fakeAws([marker("cms-posts-a/"), object("cms-posts-a/post.html", "v1", { LastModified: "2026-12-10T00:00:00.000Z" })]),
    });
    expect(mtime(dir, "post.html")).toBeGreaterThan(Date.parse("2026-12-10T00:00:00.000Z"));
  });

  test("a bad destination or a missing tree fails the step instead of guessing", () => {
    expect(run(["/nonexistent-skip-unchanged", "s3://site-production/"], { run: fakeAws([]) }).code).toBe(1);
    expect(run([tree({ "a": "a" }), "site-production"], { run: fakeAws([]) }).code).toBe(1);
    expect(run([], { run: fakeAws([]) }).code).toBe(1);
  });
  test("fresh times are set before any file is set back, and a failed fresh time stops it", () => {
    const dir = tree({ "same.css": "same", "edited.html": "new" });
    const order = [];
    const { code, lines } = run([dir, "s3://site-production/"], {
      run: fakeAws([marker(), object("same.css", "same"), object("edited.html", "old")]),
      utimes: (file) => {
        order.push(path.basename(file));
        if (file.endsWith("edited.html")) { const e = new Error("EPERM"); e.code = "EPERM"; throw e; }
      },
    });
    expect(code).toBe(1);
    expect(order).toEqual(["edited.html"]);
    expect(lines.join("\n")).toContain("::error::");
  });

  test("a failed set-back only uploads that file", () => {
    const dir = tree({ "same.css": "same" });
    const { code, lines } = run([dir, "s3://site-production/"], {
      run: fakeAws([marker(), object("same.css", "same")]),
      utimes: () => { const e = new Error("EPERM"); e.code = "EPERM"; throw e; },
    });
    expect(code).toBe(0);
    expect(lines.join("\n")).toContain("0 unchanged (skipped)");
  });

  test("a link to nothing is left alone; the rest still compares", () => {
    const dir = tree({ "same.css": "same" });
    fs.symlinkSync(path.join(dir, "missing.png"), path.join(dir, "dangling.png"));
    const { code, lines } = run([dir, "s3://site-production/"], { run: fakeAws([marker(), object("same.css", "same")]) });
    expect(code).toBe(0);
    expect(mtime(dir, "same.css")).toBe(Date.parse(OLD));
    expect(lines.join("\n")).toContain("1 unchanged (skipped), 0 changed, 0 new");
  });
});

test.describe("skip-unchanged: a change to the upload rules uploads everything once", () => {
  for (const [name, listing] of [
    ["the prefix has no marker", [object("a.css", "same")]],
    ["the marker was written under other rules", [marker("", "0".repeat(64)), object("a.css", "same")]],
    ["the marker belongs to another prefix", [marker("pr-1/"), object("a.css", "same")]],
  ]) {
    test(`when ${name}, nothing is skipped`, () => {
      const dir = tree({ "a.css": "same" });
      const { code, lines } = run([dir, "s3://site-production/"], { run: fakeAws(listing) });
      expect(code).toBe(0);
      expect(mtime(dir, "a.css")).toBeGreaterThan(Date.parse(OLD));
      expect(lines.join("\n")).toContain("upload rules changed");
    });
  }

  test("when the marker holds the running rules, unchanged files are skipped", () => {
    const dir = tree({ "a.css": "same" });
    run([dir, "s3://site-production/"], { run: fakeAws([marker(), object("a.css", "same")]) });
    expect(mtime(dir, "a.css")).toBe(Date.parse(OLD));
  });

  test("when the rules cannot be fingerprinted, nothing is skipped and the step passes", () => {
    const dir = tree({ "a.css": "same" });
    const { code, lines } = run([dir, "s3://site-production/"], {
      run: fakeAws([marker(), object("a.css", "same")]),
      print: () => { const e = new Error("gone"); e.code = "ENOENT"; throw e; },
    });
    expect(code).toBe(0);
    expect(mtime(dir, "a.css")).toBe(NOW);
    expect(lines.join("\n")).toContain("::warning::");
  });

  test("--commit writes the running fingerprint to the prefix's marker", () => {
    let call;
    const { code } = run(["--commit", "s3://site-previews/pr-12/"], { run: (cmd, args, opts) => { call = { cmd, args, input: opts.input }; return ""; } });
    expect(code).toBe(0);
    expect(call.cmd).toBe("aws");
    expect(call.args.slice(0, 4)).toEqual(["s3", "cp", "-", `s3://site-previews/pr-12/${MARKER}`]);
    expect(call.input).toBe(markerBody(FP));
    // What it writes is what the next run reads as a match.
    const dir = tree({ "a.css": "same" });
    run([dir, "s3://site-previews/pr-12/"], { run: fakeAws([marker("pr-12/"), object("pr-12/a.css", "same")]) });
    expect(mtime(dir, "a.css")).toBe(Date.parse(OLD));
  });

  test("a failed --commit is a warning; the next deploy then uploads in full", () => {
    const { code, lines } = run(["--commit", "s3://site-production/"], { run: () => { throw Object.assign(new Error("x"), { code: "EPIPE" }); } });
    expect(code).toBe(0);
    expect(lines.join("\n")).toContain("::warning::");
    expect(run(["--commit", "not-a-dest"], { run: () => "" }).code).toBe(0);
  });

  test("the marker key is outside anything a build or a sync can write", () => {
    expect(MARKER.startsWith(".cms-platform/")).toBe(true);
  });

  test("the fingerprint changes when any byte of the rules changes, a cache header included", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "skip-unchanged-rules-"));
    const scripts = path.join(root, "scripts");
    for (const rel of FINGERPRINT_FILES) {
      const to = path.join(scripts, rel);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(path.join(__dirname, "..", "scripts", rel), to);
    }
    const cli = () => "aws-cli/2.0.0 Python/3.13.1 Linux/7.0.0 exe/x86_64";
    const fp = (dir) => fingerprint(dir, fs.readFileSync, cli);
    const before = fp(scripts);
    expect(before).toBe(fp(path.join(__dirname, "..", "scripts")));
    const wf = path.join(scripts, "../.github/workflows/deploy-production.yml");
    const text = fs.readFileSync(wf, "utf8");
    fs.writeFileSync(wf, text.replace('"public, max-age=86400"', '"public, max-age=3600"'));
    expect(fp(scripts)).not.toBe(before);
    fs.writeFileSync(wf, text);
    expect(fp(scripts)).toBe(before);
    fs.appendFileSync(path.join(scripts, "s3-sync-skip-unchanged.js"), "\n");
    expect(fp(scripts)).not.toBe(before);
  });

  // `aws --version` as three GitHub runners printed it on 2026-12-18 UTC: two
  // images, and one image on two clouds.
  const RUNNERS = [
    "aws-cli/2.42.5 Python/3.14.10 Linux/7.0.0-1020-azure exe/x86_64.ubuntu.26",
    "aws-cli/2.44.0 Python/3.14.10 Linux/7.0.0-1021-aws exe/x86_64.ubuntu.26",
    "aws-cli/2.44.0 Python/3.14.10 Linux/7.0.0-1024-azure exe/x86_64.ubuntu.26",
  ];
  const scripts = path.join(__dirname, "..", "scripts");
  const enoent = () => Object.assign(new Error("x"), { code: "ENOENT" });
  // `files`: the mime.types files that exist, by path; rule files are real.
  const readWith = (files) => (file) => {
    if (!MIME_FILES.includes(file)) return fs.readFileSync(file);
    if (!(file in files)) throw enoent();
    return Buffer.from(files[file]);
  };
  // Ubuntu's table names every listed extension, so most of these do too.
  const NAMED = `text/x-all ${TYPED_EXTENSIONS.filter(Boolean).join(" ")}\n`;
  const MIME = `${NAMED}# a comment\nimage/png\t\tpng\ntext/html html htm # css\nchemical/x-cif cif\n`;
  const fpOn = (version, mime = MIME, more = {}) =>
    fingerprint(scripts, readWith({ [MIME_TYPES]: mime, ...more }), () => `${version}\n`);

  test("another runner image, cloud, kernel or AWS CLI release keeps the fingerprint", () => {
    expect(new Set(RUNNERS.map((v) => fpOn(v))).size).toBe(1);
    // With every extension named, not even the CLI's Python counts.
    expect(fpOn(RUNNERS[0].replace("3.14.10", "3.15.0"))).toBe(fpOn(RUNNERS[0]));
    // A mime table that differs only for types no skippable file has, or in layout.
    expect(fpOn(RUNNERS[0], `${NAMED}text/html   htm\nimage/png png\ntext/html html\nchemical/x-mop mop\n`)).toBe(fpOn(RUNNERS[0]));
  });

  test("anything that changes a skippable file's Content-Type changes the fingerprint", () => {
    const base = fpOn(RUNNERS[0]);
    const differs = {
      "a retyped extension": fpOn(RUNNERS[0], MIME.replace("image/png", "image/x-png")),
      "a dropped extension": fpOn(RUNNERS[0], MIME.replace(" md ", " ")),
      "a later line for the same extension": fpOn(RUNNERS[0], `${MIME}image/x-png png\n`),
      "a later mime.types file": fpOn(RUNNERS[0], MIME, { "/etc/apache2/mime.types": "image/x-png png\n" }),
      "a new AWS CLI major version": fpOn(RUNNERS[0].replace("aws-cli/2", "aws-cli/3")),
      "no mime.types at all": fingerprint(scripts, readWith({}), () => RUNNERS[0]),
    };
    for (const [name, print] of Object.entries(differs)) {
      expect(print, name).toMatch(/^[0-9a-f]{64}$/);
      expect(print, name).not.toBe(base);
    }
  });

  test("an extension mime.types does not name is tied to the CLI's exact Python", () => {
    // CPython changes its table in patch releases too: 3.12.5 added `md`.
    const rules = (python, mime) => typeRules(`aws-cli/2.1.0 Python/${python} Linux/x`, [mime]);
    const noMd = NAMED.replace(" md ", " ");
    expect(rules("3.12.5", noMd)).not.toBe(rules("3.12.4", noMd));
    expect(rules("3.12.5", NAMED)).toBe(rules("3.12.4", NAMED));
    // A name after `#` is a comment, not a type.
    expect(rules("3.12.5", `${noMd}text/html html # md\n`)).not.toBe(rules("3.12.4", `${noMd}text/html html # md\n`));
  });

  test("mime.types files are read in Python's order, the last one winning", () => {
    const python = "import mimetypes, json; print(json.dumps(mimetypes.knownfiles))";
    const found = spawnSync("python3", ["-I", "-c", python], { encoding: "utf8" });
    test.skip(found.status !== 0, "no python3 here");
    expect(MIME_FILES).toEqual(JSON.parse(found.stdout));
    const [first, last] = [MIME_FILES[0], MIME_FILES.at(-1)];
    const read = (a, b) => fingerprint(scripts, readWith({ [first]: `${NAMED}${a}`, [last]: b }), () => RUNNERS[0]);
    expect(read("image/a png", "image/b png")).toBe(read("image/c png", "image/b png"));
    expect(read("image/a png", "image/b png")).not.toBe(read("image/b png", "image/a png"));
  });

  test("a missing aws, an unknown version line or an unreadable mime table gives no fingerprint", () => {
    expect(() => fingerprint(scripts, fs.readFileSync, () => { throw new Error("no aws"); })).toThrow();
    for (const v of ["", "aws-cli/2.44.0", "something else"]) expect(() => fpOn(v), v).toThrow();
    const denied = (file) => {
      if (file === MIME_TYPES) throw Object.assign(new Error("x"), { code: "EACCES" });
      return readWith({})(file);
    };
    expect(() => fingerprint(scripts, denied, () => RUNNERS[0])).toThrow();
  });

  test("a file whose Content-Type the fingerprint does not cover is always uploaded", () => {
    const files = { "a.png": "1", "CNAME": "2", "x/.gitkeep": "3", "b.PNG": "4", "c.bib": "5", "d.json.gz": "6" };
    const dir = tree(files);
    const objects = Object.entries(files).map(([rel, text]) => object(rel, text));
    const { lines } = run([dir, "s3://site-production/"], { run: fakeAws([...objects, marker()]) });
    const skipped = Object.keys(files).filter((rel) => mtime(dir, rel) === Date.parse(OLD));
    expect(skipped).toEqual(["a.png", "CNAME", "x/.gitkeep"]);
    expect(lines.join("\n")).toContain("3 unchanged (skipped), 0 changed, 0 new, 3 not comparable.");
  });

  test("extensions are read as the AWS CLI reads them, and no compression suffix is skippable", () => {
    const cases = { "a/b.c/d": "", "a/b.tar.gz": "gz", ".gitkeep": "", "..x.css": "css", "a.": "", "A.PNG": "PNG", "x.css": "css" };
    for (const [rel, ext] of Object.entries(cases)) expect(extensionOf(rel), rel).toBe(ext);
    // Python's mimetypes strips or rewrites these before it looks at the type.
    const stripped = ["gz", "z", "bz2", "xz", "br", "svgz", "tgz", "taz", "tz", "tbz2", "txz"];
    expect(TYPED_EXTENSIONS.filter((e) => stripped.includes(e) || e !== e.toLowerCase())).toEqual([]);
    expect(new Set(TYPED_EXTENSIONS).size).toBe(TYPED_EXTENSIONS.length);
  });

  // A small fake bucket: list, rm and cp of the marker, as the helper calls them.
  function fakeBucket(objects) {
    const calls = [];
    const runner = (cmd, args, opts) => {
      calls.push(args.slice(0, 2).join(" "));
      if (args[0] === "s3api") {
        const prefix = args[args.indexOf("--prefix") + 1] || "";
        return JSON.stringify({ Contents: [...objects.values()].filter((o) => args.includes("--prefix") ? o.Key.startsWith(prefix) : true) });
      }
      const key = String(args[args[1] === "cp" ? 3 : 2]).replace(/^s3:\/\/[^/]+\//, "");
      if (args[1] === "rm") objects.delete(key);
      else if (args[1] === "cp") objects.set(key, { Key: key, ETag: `"${md5(opts.input)}"`, Size: opts.input.length, LastModified: OLD });
      return "";
    };
    return { runner, calls };
  }

  test("a deploy under new rules that fails before --commit leaves no record, so a rollback uploads in full", () => {
    const A = "a".repeat(64);
    const B = "b".repeat(64);
    const objects = new Map([["a.png", object("a.png", "png")], [MARKER, marker("", A)]]);
    const bucket = fakeBucket(objects);
    // Release B: the record says A, so B uploads everything (with B's
    // headers) and fails before --commit.
    const dirB = tree({ "a.png": "png" });
    run([dirB, "s3://site-production/"], { run: bucket.runner, print: () => B });
    expect(objects.has(MARKER)).toBe(false);
    expect(mtime(dirB, "a.png")).toBeGreaterThan(Date.parse(OLD));
    // Rolled back to A: no record, so nothing is skipped and A's headers return.
    const dirA = tree({ "a.png": "png" });
    const { lines } = run([dirA, "s3://site-production/"], { run: bucket.runner, print: () => A });
    expect(mtime(dirA, "a.png")).toBeGreaterThan(Date.parse(OLD));
    expect(lines.join("\n")).toContain("upload rules changed");
    // A completes and records A; the next A deploy skips again.
    run(["--commit", "s3://site-production/"], { run: bucket.runner, print: () => A });
    const dirA2 = tree({ "a.png": "png" });
    run([dirA2, "s3://site-production/"], { run: bucket.runner, print: () => A });
    expect(mtime(dirA2, "a.png")).toBe(Date.parse(OLD));
  });

  test("a forced full upload and a failed listing clear the record too", () => {
    for (const opts of [{ env: { FORCE_FULL_UPLOAD: "true" } }, { listFails: true }]) {
      const objects = new Map([["a.png", object("a.png", "png")], [MARKER, marker()]]);
      const bucket = fakeBucket(objects);
      const runner = opts.listFails
        ? (cmd, args, o) => { if (args[0] === "s3api") throw new Error("throttled"); return bucket.runner(cmd, args, o); }
        : bucket.runner;
      run([tree({ "a.png": "png" }), "s3://site-production/"], { env: opts.env || {}, run: runner });
      expect(objects.has(MARKER), JSON.stringify(opts)).toBe(false);
    }
  });

  test("a matching record is not touched before the sync", () => {
    const objects = new Map([["a.png", object("a.png", "png")], [MARKER, marker()]]);
    const bucket = fakeBucket(objects);
    run([tree({ "a.png": "png" }), "s3://site-production/"], { run: bucket.runner });
    expect(bucket.calls).toEqual(["s3api list-objects-v2"]);
  });

  test("the fingerprint covers every workflow that runs the helper", () => {
    const dir = path.join(__dirname, "..", ".github", "workflows");
    const covered = FINGERPRINT_FILES.filter((f) => f.startsWith("../.github/workflows/")).map((f) => path.basename(f));
    for (const name of fs.readdirSync(dir).filter((n) => /\.ya?ml$/.test(n))) {
      const runsHelper = Object.values(loadWorkflow(name).jobs || {}).some((job) =>
        (job.steps || []).some((step) => shellCommands(step.run, "node").some((w) => w[1] === "$SKIP_UNCHANGED")));
      if (runsHelper) expect(covered, name).toContain(name);
    }
  });
});

test.describe("skip-unchanged: the deploy workflows run it before every sync", () => {
  const HELPER = /^\.\/\.cms-platform(-sync)?\/scripts\/s3-sync-skip-unchanged\.js$/;
  const GUARD = ["if", "[", "-n", "$SKIP_UNCHANGED", "]", "&&", "[", "-f", "$SKIP_UNCHANGED", "];", "then"];
  const WARN = "::warning::The skip-unchanged helper is unavailable; every file will be uploaded.";

  // Shell words of every line of a run script, quotes stripped.
  const lineWords = (script) => String(script || "").replace(/\\\r?\n/g, " ").split(/\r?\n/)
    .map((l) => l.trim()).filter((l) => l && !l.startsWith("#"))
    .map((l) => (l.match(/"[^"]*"|'[^']*'|\S+/g) || []).map((w) => w.replace(/^(["'])(.*)\1$/, "$2")));

  for (const file of ["deploy-production.yml", "deploy-preview.yml"]) {
    test(`${file}: each sync follows a guarded helper call on its own source and destination`, () => {
      const wf = loadWorkflow(file);
      let syncs = 0;
      for (const [jobName, job] of Object.entries(wf.jobs || {})) {
        const steps = job.steps || [];
        steps.forEach((step, index) => {
          if (!awsCommands(step.run).some((w) => w[1] === "s3" && w[2] === "sync")) return;
          const where = `${file} ${jobName} "${step.name}"`;
          const ls = lineWords(step.run);
          const isCall = (w) => w[0] === "node" && w[2] !== "--commit";
          const isCommit = (w) => w[0] === "node" && w[2] === "--commit";
          // Each call is exactly `node "$SKIP_UNCHANGED" <src> <dest>` or
          // `node "$SKIP_UNCHANGED" --commit <dest>` (nothing after it, so no
          // `|| true`), inside the guard; a pre-sync call has the warning
          // branch.
          ls.forEach((w, at) => {
            if (!w.includes("node")) return;
            expect(w, where).toEqual(["node", "$SKIP_UNCHANGED", w[2], w[3]]);
            expect(w.length, where).toBe(4);
            expect(ls[at - 1], `${where}: guarded`).toEqual(GUARD);
            if (isCommit(w)) {
              expect(ls[at + 1], where).toEqual(["fi"]);
            } else {
              expect(ls[at + 1], where).toEqual(["else"]);
              expect(ls[at + 2], where).toEqual(["echo", WARN]);
              expect(ls[at + 3], where).toEqual(["fi"]);
            }
          });
          expect(shellCommands(step.run, "node").length, where).toBe(ls.filter((w) => w[0] === "node").length);
          // Each sync's nearest earlier helper call names its own source and
          // destination (the root's two passes share one listing).
          ls.forEach((w, i) => {
            const a = w.indexOf("aws");
            if (a === -1 || w[a + 1] !== "s3" || w[a + 2] !== "sync") return;
            syncs += 1;
            const call = ls.slice(0, i).filter(isCall).pop();
            expect(call, `${where}: a helper call before the sync`).toBeTruthy();
            expect([call[2], call[3]], where).toEqual([w[a + 3], w[a + 4]]);
            // The marker is never pruned or uploaded by a sync: its exclude
            // is the LAST filter, since the last matching filter wins.
            const filters = [];
            w.forEach((x, j) => { if (x === "--exclude" || x === "--include") filters.push([x, w[j + 1]]); });
            expect(filters[filters.length - 1], `${where}: marker excluded last`).toEqual(["--exclude", ".cms-platform/*"]);
            // Its record is written after this sync and every other sync to
            // the same destination, and not before any of them.
            const dest = w[a + 4];
            const syncsTo = ls.map((x, j) => [x, j]).filter(([x]) => x.includes("aws") && x.includes("sync") && x.includes(dest)).map(([, j]) => j);
            const commits = ls.map((x, j) => [x, j]).filter(([x]) => isCommit(x) && x[3] === dest).map(([, j]) => j);
            expect(commits.length, `${where}: one --commit for ${dest}`).toBe(1);
            expect(commits[0], `${where}: --commit after every sync to ${dest}`).toBeGreaterThan(Math.max(...syncsTo));
          });
          // The helper path is set only when Node was set up, by an earlier
          // soft step in the same job.
          const helper = String((step.env || {}).SKIP_UNCHANGED || "");
          const m = /^\$\{\{ steps\.node\.outcome == 'success' && '([^']+)' \|\| '' \}\}$/.exec(helper);
          expect(m, `${where}: SKIP_UNCHANGED`).toBeTruthy();
          expect(m[1]).toMatch(HELPER);
          const node = steps.findIndex((s) => s.id === "node");
          expect(node, `${where}: setup-node`).toBeGreaterThan(-1);
          expect(node).toBeLessThan(index);
          expect(steps[node]).toMatchObject({ "continue-on-error": true });
          expect(steps[node]["timeout-minutes"]).toBeGreaterThan(0);
          expect(String(job.env && job.env.FORCE_FULL_UPLOAD), where).toMatch(/^\$\{\{ inputs\.force_full_upload( \|\||\s\}\})/);
        });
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
    const node = steps.find((s) => s.id === "node");
    expect(self.env.JOB_CONTEXT).toBe("${{ toJSON(job) }}");
    expect(shellCommands(self.run, "exit")).toEqual([]);
    expect(helper).toMatchObject({ "continue-on-error": true });
    expect(helper.with.ref).toBe("${{ steps.self.outputs.sha }}");
    // The helper and every file its fingerprint reads, at the same commit.
    const want = FINGERPRINT_FILES.map((f) => path.posix.normalize(path.posix.join("scripts", f)));
    expect(helper.with["sparse-checkout"].split("\n").filter(Boolean).sort()).toEqual(want.sort());
    expect(node.if).toBe("steps.helper.outcome == 'success'");
    expect(steps.indexOf(self)).toBeLessThan(steps.indexOf(helper));
    expect(steps.indexOf(helper)).toBeLessThan(steps.indexOf(node));
  });

  test("a site can force a full production upload from its Run workflow form", () => {
    const wf = loadWorkflow("deploy-production.yml");
    for (const job of ["deploy", "launch-preview"]) {
      expect(wf.jobs[job].env.FORCE_FULL_UPLOAD).toBe(
        "${{ inputs.force_full_upload || github.event.inputs.force_full_upload == 'true' }}",
      );
    }
    const caller = parseYaml(fs.readFileSync(
      path.join(__dirname, "..", "examples", "site", ".github", "workflows", "deploy-production.yml"), "utf8"));
    expect(caller.on.workflow_dispatch.inputs.force_full_upload).toMatchObject({ type: "boolean", default: false });
    // Read from the event, not passed: a new `with:` key would be call-
    // interface drift on every site until it copied the line.
    expect(Object.keys(caller.jobs.deploy.with)).not.toContain("force_full_upload");
  });
});

#!/usr/bin/env node
/*
 * Make the next `aws s3 sync` skip files that have not changed.
 *
 * `aws s3 sync` uploads a file when its size differs from the object's or
 * its modification time is newer than the object's LastModified. A deploy
 * builds the site from a fresh checkout, so every file is newer, and every
 * deploy uploaded the whole site: in December 2026 that was about 525
 * uploads per production deploy and 600 per preview run on jodidaniel.com.
 *
 * This lists the destination once, and for each local file whose content is
 * already there (same size, and its MD5 equals the object's single-part
 * ETag) sets the file's modification time to the object's LastModified. The
 * sync then skips it. A file that differs, is new, or matches an object
 * with a multipart ETag (no MD5 to compare; `aws s3 sync` uses multipart
 * from 8 MiB) keeps its fresh time and is uploaded as before. `--delete` is
 * untouched: it works from the listing, not from times, so a removed or
 * renamed file still disappears from the bucket.
 *
 * An object the sync skips keeps the Cache-Control and Content-Type it was
 * uploaded with, so a change to how files are uploaded must reach every
 * object once. That is automatic. The UPLOAD RULES are this script and the
 * two reusable deploy workflows that hold every sync command, filter and
 * header (FINGERPRINT_FILES); their SHA-256 is the fingerprint. After every
 * sync to a prefix succeeds, `--commit` writes it to the marker object
 * `<prefix>.cms-platform/upload-policy` (MARKER). Before the next sync, a
 * marker that is missing, unreadable or different from the running
 * fingerprint means nothing is skipped: the whole build is uploaded under
 * the current rules; the marker is removed first, so a deploy that then
 * fails leaves no record and the next one uploads in full again (even a
 * rollback to the old rules). The fingerprint also covers the Content-Type
 * the runner gives each extension in TYPED_EXTENSIONS, not the runner itself:
 * a new image, kernel or AWS CLI that types files the same way skips as
 * usual (typeRules). A file with any other extension is always uploaded.
 * Every sync excludes `.cms-platform/*`, so
 * `--delete` never prunes the marker; no build writes there (Jekyll leaves
 * dot directories out of `_site`). The marker is public like the rest of
 * the bucket and holds only that hash of public files.
 *
 * The reusables' `force_full_upload` input (FORCE_FULL_UPLOAD=true here)
 * still forces a full upload by hand; nothing needs it after a rule change.
 *
 * It never makes the sync upload less than it should. Every file it does not
 * skip gets a time newer than the listing's newest object, set before any
 * file is set back. When the listing, its parse or a checksum read fails, it
 * prints a warning, gives every file the current time and exits 0, and the
 * sync uploads every file (as before this script). It exits 1 only when it
 * cannot read the local tree or cannot set a fresh time: an earlier pass on
 * another prefix might then leave a changed file looking unchanged. It logs
 * counts only.
 *
 * Usage:
 *   node s3-sync-skip-unchanged.js <local-dir> s3://<bucket>/<prefix>
 *     Before a sync; the destination must be the one that sync uploads to.
 *     FORCE_FULL_UPLOAD=true: skip nothing; every file gets the current time.
 *   node s3-sync-skip-unchanged.js --commit s3://<bucket>/<prefix>
 *     After EVERY sync to that destination has succeeded: write the marker.
 *     A failure is a warning and exit 0 (the next deploy uploads in full).
 */
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const BUCKET_RE = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
// Under the destination prefix. Every sync excludes `.cms-platform/*`.
const MARKER = ".cms-platform/upload-policy";
// The files Python's `mimetypes`, inside the AWS CLI, reads over its own
// table, in its order (mimetypes.knownfiles, which names one file twice); a
// later one wins. Only the first exists on Ubuntu.
const MIME_TYPES = "/etc/mime.types";
const MIME_FILES = [
  MIME_TYPES,
  "/etc/httpd/mime.types",
  "/etc/httpd/conf/mime.types",
  "/etc/apache/mime.types",
  "/etc/apache2/mime.types",
  "/usr/local/etc/httpd/conf/mime.types",
  "/usr/local/lib/netscape/mime.types",
  "/usr/local/etc/httpd/conf/mime.types",
  "/usr/local/etc/mime.types",
];
// The only extensions (lower case, "" for none) whose files can be skipped:
// the fingerprint covers the Content-Type of each. Adding one uploads every
// file once, like any edit here. Never add a compression suffix (gz, svgz):
// the CLI types those by the name beneath it. Prefer extensions Ubuntu's
// mime.types names (it has no `map`): typeRules ties any other to the exact
// Python in the CLI, so two images with different ones would upload it all.
const TYPED_EXTENSIONS = [
  "", "avif", "css", "csv", "eot", "gif", "htm", "html", "ico", "ics", "jpeg", "jpg", "js", "json",
  "md", "mjs", "mp3", "mp4", "otf", "pdf", "png", "svg", "ttf", "txt", "vcf", "wasm", "webm",
  "webmanifest", "webp", "woff", "woff2", "xml", "xsl", "yaml", "yml",
];
// Relative to this script. Changing any byte of these re-uploads every file
// once per prefix: they hold every sync command, filter and header.
const FINGERPRINT_FILES = [
  "s3-sync-skip-unchanged.js",
  "../.github/workflows/deploy-production.yml",
  "../.github/workflows/deploy-preview.yml",
];
const MD5_ETAG_RE = /^[0-9a-f]{32}$/;

// s3://bucket/prefix -> { bucket, prefix }, prefix "" or ending in "/".
function parseDest(dest) {
  const m = /^s3:\/\/([^/]+)\/?(.*)$/.exec(String(dest || ""));
  if (!m || !BUCKET_RE.test(m[1])) throw new Error("destination is not s3://<bucket>/<prefix>");
  let prefix = m[2];
  if (prefix && !prefix.endsWith("/")) prefix += "/";
  return { bucket: m[1], prefix };
}

// Every regular file under dir, as paths relative to it with "/" separators.
function listLocal(dir) {
  const out = [];
  const walk = (rel) => {
    for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      const full = path.join(dir, child);
      let stat;
      try {
        stat = fs.statSync(full); // follows links, as `aws s3 sync` does
      } catch (err) {
        // A link to nothing: the sync cannot upload it either. Leave it alone.
        if (err.code === "ENOENT" && entry.isSymbolicLink()) continue;
        throw err;
      }
      if (stat.isDirectory()) walk(child);
      else if (stat.isFile()) out.push({ rel: child, size: stat.size });
    }
  };
  walk("");
  return out;
}

function md5Of(file) {
  return crypto.createHash("md5").update(fs.readFileSync(file)).digest("hex");
}

// The time every local file gets: an unchanged one its object's
// LastModified, so the sync skips it; every other one a time newer than any
// object in the listing, so the sync uploads it even when an earlier pass
// against another prefix (deploy-preview's pr-<N>/ then cms-<slug>/) set it
// back. Pure: `md5` is called only for a file whose size already matches a
// single-part object. A file whose Content-Type the fingerprint does not
// cover is "untyped", and uploaded.
function planTouches({ local, remote, prefix, md5, now }) {
  const byKey = new Map();
  let newest = 0;
  for (const o of remote) {
    if (!o || typeof o.Key !== "string") continue;
    byKey.set(o.Key, o);
    const t = Date.parse(o.LastModified);
    if (!Number.isNaN(t) && t > newest) newest = t;
  }
  const fresh = new Date(Math.max(now, newest + 2000));
  const touches = [];
  const counts = { matched: 0, changed: 0, new: 0, multipart: 0, untyped: 0 };
  for (const f of local) {
    const o = byKey.get(prefix + f.rel);
    const etag = o ? String(o.ETag || "").replace(/^"|"$/g, "").toLowerCase() : "";
    const when = o ? Date.parse(o.LastModified) : NaN;
    let kind;
    if (!o) kind = "new";
    else if (!TYPED_EXTENSIONS.includes(extensionOf(f.rel))) kind = "untyped";
    else if (!MD5_ETAG_RE.test(etag) || Number.isNaN(when)) kind = "multipart";
    else if (Number(o.Size) !== f.size || md5(f.rel) !== etag) kind = "changed";
    else kind = "matched";
    counts[kind] += 1;
    touches.push({ rel: f.rel, mtime: kind === "matched" ? new Date(when) : fresh, skip: kind === "matched" });
  }
  return { touches, counts };
}

// A file's extension as Python's os.path.splitext sees it, without the dot
// and in its own case: "" for `CNAME` and `.gitkeep`.
function extensionOf(rel) {
  const base = rel.slice(rel.lastIndexOf("/") + 1).replace(/^\.+/, "");
  const dot = base.lastIndexOf(".");
  return dot < 0 ? "" : base.slice(dot + 1);
}

// What decides the Content-Type of each TYPED_EXTENSIONS file, as text.
//
// The AWS CLI guesses it with Python's `mimetypes`: the runner's mime.types
// files first (the last line for an extension wins), then the table of the
// Python built into the CLI. So an extension those files name is pinned by
// its type there, and only one they do not name by the CLI's exact Python
// (3.12.5, a patch release, added `md`). Nothing else in `aws --version` may
// count: it also holds the CLI's release and the host's kernel, and GitHub
// runs one image on two clouds with two kernels, so hashing the whole line
// uploaded every file whenever a deploy landed on the other one (December
// 2026: about half of all deploys). The CLI's major version stays in, for a
// rewrite that stores objects differently.
function typeRules(version, mimeTexts) {
  const m = /^aws-cli\/(\d+)\.\S+ Python\/(\d+\.\S+) /.exec(`${version} `);
  if (!m) throw new Error("unrecognized aws --version");
  const types = new Map(TYPED_EXTENSIONS.filter(Boolean).map((ext) => [ext, `python${m[2]}`]));
  for (const text of mimeTexts) {
    for (const line of text.split("\n")) {
      const words = line.split(/\s+/).filter(Boolean);
      const comment = words.findIndex((w) => w.startsWith("#"));
      const [type, ...exts] = comment < 0 ? words : words.slice(0, comment);
      for (const ext of exts) if (types.has(ext)) types.set(ext, type);
    }
  }
  return [`aws-cli/${m[1]}`, ...[...types].map(([ext, type]) => `${ext}=${type}`)].join("\n");
}

// SHA-256 over the upload rules: their files and typeRules, each
// length-prefixed. Throws when one cannot be read: no fingerprint, no
// skipping.
function fingerprint(scriptDir = __dirname, read = fs.readFileSync, run = execFileSync) {
  const h = crypto.createHash("sha256");
  const part = (name, bytes) => {
    h.update(`${name}\0${bytes.length}\0`);
    h.update(bytes);
  };
  for (const rel of FINGERPRINT_FILES) part(rel, read(path.join(scriptDir, rel)));
  const version = String(run("aws", ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })).trim();
  const mimeTexts = [];
  for (const file of MIME_FILES) {
    try {
      mimeTexts.push(String(read(file)));
    } catch (err) {
      if (err.code !== "ENOENT" && err.code !== "ENOTDIR") throw err;
    }
  }
  part("content types", Buffer.from(typeRules(version, mimeTexts)));
  return h.digest("hex");
}

// The marker's body; its single-part ETag is the MD5 of these bytes.
const markerBody = (print) => `${print}\n`;

// Before a full upload: remove the prefix's marker, so a deploy that fails
// midway leaves no record. Otherwise the old rules' marker would survive a
// run that re-uploaded files under new rules, and a later deploy under the
// old rules (a rollback) would trust it and skip those files with the new
// rules' headers. A failure here is a warning: this run still uploads
// everything, and only a failed run followed by a rollback is exposed.
function clearMarker(dest, run, log) {
  try {
    run("aws", ["s3", "rm", `s3://${dest.bucket}/${dest.prefix}${MARKER}`, "--only-show-errors"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (err) {
    log(`::warning::skip-unchanged: could not clear the upload-rules record (${err.code || err.name}).`);
  }
}

// Whether the listing shows a marker written under this fingerprint.
function markerMatches(remote, prefix, print) {
  const o = remote.find((x) => x && x.Key === prefix + MARKER);
  if (!o) return false;
  const etag = String(o.ETag || "").replace(/^"|"$/g, "").toLowerCase();
  return etag === crypto.createHash("md5").update(markerBody(print)).digest("hex");
}

// The destination's objects. `aws` v2 follows every page itself when the
// output is JSON, so one call returns the whole prefix.
function listRemote({ bucket, prefix }, run = execFileSync) {
  const args = ["s3api", "list-objects-v2", "--bucket", bucket, "--output", "json"];
  if (prefix) args.push("--prefix", prefix);
  const text = run("aws", args, { encoding: "utf8", maxBuffer: 512 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
  const doc = text.trim() ? JSON.parse(text) : {};
  if (doc.Contents !== undefined && !Array.isArray(doc.Contents)) throw new Error("listing has no Contents array");
  return doc.Contents || [];
}

function commit(argv, { run, log, print }) {
  try {
    if (argv.length !== 1) throw new Error("usage: s3-sync-skip-unchanged.js --commit s3://<bucket>/<prefix>");
    const dest = parseDest(argv[0]);
    run("aws", [
      "s3", "cp", "-", `s3://${dest.bucket}/${dest.prefix}${MARKER}`,
      "--content-type", "text/plain; charset=utf-8", "--cache-control", "no-store", "--only-show-errors",
    ], { input: markerBody(print()), encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
    log("skip-unchanged: recorded the upload rules for this prefix.");
  } catch (err) {
    log(`::warning::skip-unchanged: could not record the upload rules (${err.code || err.name}); the next deploy uploads every file.`);
  }
  return 0;
}

function main(argv = process.argv.slice(2), { env = process.env, run = execFileSync, log = console.log, now = Date.now(), utimes = fs.utimesSync, print = () => fingerprint(__dirname, fs.readFileSync, run) } = {}) {
  if (argv[0] === "--commit") return commit(argv.slice(1), { run, log, print });
  let dir;
  let dest;
  let local;
  let shape = "";
  try {
    if (argv.length !== 2) throw new Error("usage: s3-sync-skip-unchanged.js <local-dir> s3://<bucket>/<prefix>");
    dir = argv[0];
    dest = parseDest(argv[1]);
    // The prefix's shape, never its value: a preview slug comes from a branch name.
    shape = dest.prefix ? `${dest.prefix.split("/")[0].replace(/-.*/, "-*")}/` : "(bucket root)";
    local = listLocal(dir);
  } catch (err) {
    log(`::error::skip-unchanged: could not read the local tree or the destination (${err.code || err.name}).`);
    return 1;
  }
  // Every file gets a fresh time when nothing is provably unchanged, which
  // also undoes what an earlier pass on another prefix set back.
  // With a listing, "fresh" is also newer than its newest object.
  const everyFile = (remote = []) => {
    const newest = remote.reduce((m, o) => {
      const t = Date.parse(o && o.LastModified);
      return Number.isNaN(t) ? m : Math.max(m, t);
    }, 0);
    const fresh = new Date(Math.max(now, newest + 2000));
    return {
      touches: local.map((f) => ({ rel: f.rel, mtime: fresh, skip: false })),
      counts: { matched: 0, changed: local.length, new: 0, multipart: 0, untyped: 0 },
    };
  };
  let plan;
  if (String(env.FORCE_FULL_UPLOAD || "").toLowerCase() === "true") {
    log("skip-unchanged: FORCE_FULL_UPLOAD is set; every file will be uploaded.");
    clearMarker(dest, run, log);
    plan = everyFile();
  } else {
    try {
      const current = print();
      const remote = listRemote(dest, run);
      if (markerMatches(remote, dest.prefix, current)) {
        plan = planTouches({ local, remote, prefix: dest.prefix, md5: (rel) => md5Of(path.join(dir, rel)), now });
      } else {
        log("skip-unchanged: the upload rules changed since this prefix was last deployed (or it has no record); every file will be uploaded.");
        if (remote.some((o) => o && o.Key === dest.prefix + MARKER)) clearMarker(dest, run, log);
        plan = everyFile(remote);
      }
    } catch (err) {
      log(`::warning::skip-unchanged: could not compare with the bucket (${err.code || err.name}); every file will be uploaded.`);
      clearMarker(dest, run, log);
      plan = everyFile();
    }
  }
  // Fresh times first: if one cannot be set, stop before any file is set back.
  const ordered = [...plan.touches.filter((t) => !t.skip), ...plan.touches.filter((t) => t.skip)];
  let failedSkips = 0;
  for (const t of ordered) {
    try {
      utimes(path.join(dir, t.rel), t.mtime, t.mtime);
    } catch (err) {
      if (!t.skip) {
        // An earlier pass may have set this file back; the sync could skip a
        // changed file. Fail the step rather than deploy stale content.
        log(`::error::skip-unchanged: could not mark a changed file for upload (${err.code || err.name}).`);
        return 1;
      }
      // Left with its fresh time, the file is uploaded: safe.
      failedSkips += 1;
      if (failedSkips === 1) log(`::warning::skip-unchanged: could not set a file's time (${err.code || err.name}); it will be uploaded.`);
    }
  }
  const c = plan.counts;
  log(`skip-unchanged ${shape}: ${c.matched - failedSkips} unchanged (skipped), ${c.changed} changed, ${c.new} new, ${c.multipart + c.untyped} not comparable.`);
  return 0;
}

module.exports = { MARKER, MIME_TYPES, MIME_FILES, TYPED_EXTENSIONS, extensionOf, typeRules, clearMarker, FINGERPRINT_FILES, parseDest, listLocal, planTouches, listRemote, fingerprint, markerBody, markerMatches, main };

if (require.main === module) {
  process.exitCode = main();
}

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
 * uploaded with. A change to a `--cache-control` value reaches unchanged
 * files only through one deploy with the reusable's `force_full_upload`
 * input, which sets FORCE_FULL_UPLOAD=true here.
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
 * Usage: node s3-sync-skip-unchanged.js <local-dir> s3://<bucket>/<prefix>
 *   The destination must be the one the following sync uploads to.
 *   FORCE_FULL_UPLOAD=true: skip nothing; every file gets the current time.
 */
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const BUCKET_RE = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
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
// single-part object.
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
  const counts = { matched: 0, changed: 0, new: 0, multipart: 0 };
  for (const f of local) {
    const o = byKey.get(prefix + f.rel);
    const etag = o ? String(o.ETag || "").replace(/^"|"$/g, "").toLowerCase() : "";
    const when = o ? Date.parse(o.LastModified) : NaN;
    let kind;
    if (!o) kind = "new";
    else if (!MD5_ETAG_RE.test(etag) || Number.isNaN(when)) kind = "multipart";
    else if (Number(o.Size) !== f.size || md5(f.rel) !== etag) kind = "changed";
    else kind = "matched";
    counts[kind] += 1;
    touches.push({ rel: f.rel, mtime: kind === "matched" ? new Date(when) : fresh, skip: kind === "matched" });
  }
  return { touches, counts };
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

function main(argv = process.argv.slice(2), { env = process.env, run = execFileSync, log = console.log, now = Date.now(), utimes = fs.utimesSync } = {}) {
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
  const everyFile = () => ({
    touches: local.map((f) => ({ rel: f.rel, mtime: new Date(now), skip: false })),
    counts: { matched: 0, changed: local.length, new: 0, multipart: 0 },
  });
  let plan;
  if (String(env.FORCE_FULL_UPLOAD || "").toLowerCase() === "true") {
    log("skip-unchanged: FORCE_FULL_UPLOAD is set; every file will be uploaded.");
    plan = everyFile();
  } else {
    try {
      const remote = listRemote(dest, run);
      plan = planTouches({ local, remote, prefix: dest.prefix, md5: (rel) => md5Of(path.join(dir, rel)), now });
    } catch (err) {
      log(`::warning::skip-unchanged: could not compare with the bucket (${err.code || err.name}); every file will be uploaded.`);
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
  log(`skip-unchanged ${shape}: ${c.matched - failedSkips} unchanged (skipped), ${c.changed} changed, ${c.new} new, ${c.multipart} not comparable.`);
  return 0;
}

module.exports = { parseDest, listLocal, planTouches, listRemote, main };

if (require.main === module) {
  process.exitCode = main();
}

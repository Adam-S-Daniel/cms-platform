#!/usr/bin/env node
"use strict";
/*
 * check-security-txt — is the live /.well-known/security.txt valid and far
 * enough from its Expires date?
 *
 * The theme publishes the file (theme/lib/cms-platform-theme/security_txt.rb)
 * with Expires = build date + 180 days, so every production deploy renews it.
 * The one way it goes stale is a site that stops deploying. canary-prod.yml
 * runs this daily against production; a red run opens the site's
 * `production-canary` issue, so the owner hears about it once fewer than
 * WARN_DAYS remain, months before the date passes.
 *
 *   ok        200, text/plain; charset=utf-8, a GitHub Contact, a
 *             parseable Expires at least WARN_DAYS away            exit 0
 *   problem   anything else; each problem is printed              exit 1
 *   skipped   the site opted out (`cms.security_txt: false`)      exit 0
 *
 * Nothing from the response body is printed except the Expires value, which
 * is a date the check has already parsed. No redirect is followed: the file
 * must be served at the apex itself.
 *
 * Usage: node scripts/check-security-txt.js --url https://example.com
 *          [--site-config _config.yml]
 */
const fs = require("node:fs");

const PATH = "/.well-known/security.txt";
const WARN_DAYS = 60;
const MAX_BODY_BYTES = 32 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;
const CONTACT = /^https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9._-]+\/security\/advisories\/new$/;

function fieldValues(body, name) {
  const prefix = `${name.toLowerCase()}:`;
  return body
    .split(/\r?\n/)
    .filter((line) => line.toLowerCase().startsWith(prefix))
    .map((line) => line.slice(prefix.length).trim());
}

// Pure: what is wrong with this response, if anything.
function evaluate({ status, contentType, body, now }) {
  const problems = [];
  if (status !== 200) {
    return { problems: [`expected HTTP 200, got ${status}`], expires: null, daysLeft: null };
  }
  const type = String(contentType || "").toLowerCase().replace(/\s+/g, "");
  if (!type.startsWith("text/plain") || !type.split(";").includes("charset=utf-8")) {
    problems.push("Content-Type must be text/plain; charset=utf-8 (RFC 9116 section 3)");
  }
  const contacts = fieldValues(body, "Contact");
  if (contacts.length === 0) problems.push("no Contact field");
  else if (!contacts.every((c) => CONTACT.test(c))) {
    problems.push("Contact is not a GitHub private vulnerability reporting URL");
  }
  const expiresValues = fieldValues(body, "Expires");
  let expires = null;
  let daysLeft = null;
  if (expiresValues.length !== 1) {
    problems.push(`expected exactly one Expires field, found ${expiresValues.length}`);
  } else if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/.test(expiresValues[0])) {
    problems.push("Expires is not an RFC 3339 date-time");
  } else {
    expires = new Date(expiresValues[0]);
    daysLeft = Math.floor((expires.getTime() - now.getTime()) / DAY_MS);
    if (daysLeft < 0) problems.push(`Expires passed ${-daysLeft} day(s) ago`);
    else if (daysLeft < WARN_DAYS) {
      problems.push(
        `Expires is ${daysLeft} day(s) away (warning starts at ${WARN_DAYS}); ` +
          "the site has not deployed to production in months. Run deploy-production to renew it.",
      );
    }
  }
  return { problems, expires: expires && expires.toISOString(), daysLeft };
}

async function readCapped(res) {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      throw new Error(`body is larger than ${MAX_BODY_BYTES} bytes`);
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parseUrl(raw) {
  let url;
  try {
    url = new URL(String(raw || ""));
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return null;
  if (url.pathname !== "/" && url.pathname !== "") return null;
  return url.origin;
}

function optedOut(configPath, readFile) {
  if (!configPath) return false;
  let text;
  try {
    text = readFile(configPath, "utf8");
  } catch (err) {
    if (err && err.code === "ENOENT") return false;
    throw err;
  }
  const { parseYaml } = require("../e2e/workflow-yaml-utils");
  const config = parseYaml(text) || {};
  return Boolean(config.cms && config.cms.security_txt === false);
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    if (!key || !key.startsWith("--") || argv[i + 1] === undefined) throw new Error(`bad argument: ${key}`);
    args[key.slice(2)] = argv[i + 1];
  }
  return args;
}

async function main(argv, deps = {}) {
  const fetchImpl = deps.fetch || globalThis.fetch;
  const log = deps.log || ((line) => console.log(line));
  const now = deps.now || new Date();
  const readFile = deps.readFile || fs.readFileSync;
  const args = parseArgs(argv);
  if (optedOut(args["site-config"], readFile)) {
    log("security.txt: skipped (the site set cms.security_txt: false)");
    return 0;
  }
  const origin = parseUrl(args.url);
  if (!origin) {
    log("::error::security.txt: --url must be a plain https origin, e.g. https://example.com");
    return 1;
  }
  const target = origin + PATH;
  let result;
  try {
    const res = await fetchImpl(target, { redirect: "manual", credentials: "omit", cache: "no-store" });
    const body = res.status === 200 ? await readCapped(res) : "";
    result = evaluate({ status: res.status, contentType: res.headers.get("content-type"), body, now });
  } catch (err) {
    log(`::error::security.txt: could not read ${target} (${err && err.name ? err.name : "error"})`);
    return 1;
  }
  if (result.problems.length === 0) {
    log(`security.txt: ok at ${target}; expires ${result.expires} (${result.daysLeft} days)`);
    return 0;
  }
  for (const problem of result.problems) log(`::error::security.txt at ${target}: ${problem}`);
  return 1;
}

module.exports = { evaluate, parseUrl, main, WARN_DAYS, MAX_BODY_BYTES, PATH };

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(`::error::security.txt: ${err && err.message ? err.message : err}`);
      process.exit(1);
    },
  );
}

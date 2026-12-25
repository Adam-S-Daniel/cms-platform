#!/usr/bin/env node
// Only aggregate Playwright counts, plus where each failed or flaky test lives, belong in
// the public Actions log. Titles and errors can contain rendered page content
// (docs/CI-INVARIANTS.md #539), so they stay in the JSON report and artifacts.
const fs = require("node:fs");
const { stripVTControlCharacters } = require("node:util");

const UNAVAILABLE = "Playwright summary unavailable; inspect artifacts.";
const FIELDS = ["expected", "unexpected", "flaky", "skipped"];

// `--max-failures=N` ends a run at its Nth failed test, and Playwright reports
// that through `errors[]` with no location. Counted as a fatal error it read
// "1 fatal errors" plus "Fatal error outside a test: no location" on a run
// whose only problem was its failed tests. Only this exact message (color
// codes aside) is the cap; anything else in `errors[]` stays a fatal error.
const CAP = /^Testing stopped early after (\d+) maximum allowed failures\.$/;

// The cap's N when `err` is Playwright's failure-cap notice, else null.
function failureCap(err) {
  const message = err && typeof err === "object" ? err.message : null;
  if (typeof message !== "string") return null;
  const match = CAP.exec(stripVTControlCharacters(message));
  const cap = match ? Number(match[1]) : NaN;
  return Number.isSafeInteger(cap) ? cap : null;
}

function fatalErrors(report) {
  const errors = Array.isArray(report && report.errors) ? report.errors : [];
  return errors.filter((err) => failureCap(err) === null);
}

function summarize(report) {
  const stats = report && report.stats;
  if (!stats || typeof stats !== "object" || Array.isArray(stats) ||
      !Array.isArray(report.errors)) return UNAVAILABLE;
  if (!FIELDS.every((field) => Number.isSafeInteger(stats[field]) && stats[field] >= 0)) {
    return UNAVAILABLE;
  }
  return `Playwright: ${stats.expected} passed, ${stats.unexpected} failed, ` +
    `${stats.flaky} flaky, ${stats.skipped} skipped, ` +
    `${fatalErrors(report).length} fatal errors.`;
}

// Says why the skipped count is high on a capped run. Only the number parsed
// from the message is printed, never the message (the rule at the top).
function capLines(report, annotate) {
  const errors = Array.isArray(report && report.errors) ? report.errors : [];
  const cap = errors.map(failureCap).find((n) => n !== null);
  if (cap === undefined) return [];
  const text = `Stopped early after ${cap} failed tests (the failure cap); ` +
    "tests not reached are counted as skipped";
  return [annotate ? `::notice title=Failure cap reached::${text}` : text];
}

// Workflow-command data escaping, so a hostile file name stays one log line.
function escapeData(value) {
  return String(value).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}

// CI retries a failed test once, and a pass on retry turns the leg green with
// only "N flaky" to show for it. Name each one by its source location (spec
// file, line, project), never its title or error, so it can be fixed.
function flakyTests(report) {
  return testsWithStatus(report, "flaky");
}

// A failed test is named the same way. Without it the public log said only
// "1 failed", and whoever triaged a red scheduled loop had to download the
// results artifact just to learn WHICH spec failed (adamdaniel.ai #4800,
// #5114: the artifact host was unreachable from the session, so the
// failures went undiagnosed for days).
function failedTests(report) {
  return testsWithStatus(report, "unexpected");
}

// What KIND of failure ended a test, so a red loop can be told apart (a refused
// network call, a timeout, a failed check) without its artifact (issue 1274
// item 3). An error's text can hold page content, so none of it is printed: the
// result is one of these fixed words, a Chromium net:: code or a 3-digit status.
// The net:: code comes first: it is the cause of the timeout or check it ends in.
function failureKind(result) {
  const errors = result && Array.isArray(result.errors) && result.errors.length
    ? result.errors : [result && result.error];
  const text = errors
    .map((err) => (err && typeof err.message === "string" ? stripVTControlCharacters(err.message) : ""))
    .join("\n");
  const net = /\bnet::ERR_[A-Z0-9_]{1,40}\b/.exec(text);
  if (net) return net[0];
  const http = /\bHTTP ([45]\d{2})\b/.exec(text);
  if (http) return `HTTP ${http[1]}`;
  if ((result && result.status === "timedOut") || /\bTest timeout of \d+ms exceeded\b/.test(text)) {
    return "test timeout";
  }
  if (/^(?:Error: )?expect[.(]/m.test(text)) return "failed check";
  if (/\bTimeout \d+ms exceeded\b|\bTimed out\b/.test(text)) return "timed-out wait";
  return "other error";
}

function testsWithStatus(report, status) {
  const found = [];
  const walk = (suite) => {
    if (!suite || typeof suite !== "object") return;
    for (const spec of Array.isArray(suite.specs) ? suite.specs : []) {
      for (const t of Array.isArray(spec && spec.tests) ? spec.tests : []) {
        if (!t || t.status !== status) continue;
        const results = Array.isArray(t.results) ? t.results : [];
        const failures = results.filter((r) => r && r.status !== "passed" && r.status !== "skipped");
        found.push({
          file: String(spec.file || suite.file || "unknown"),
          line: Number.isSafeInteger(spec.line) ? spec.line : 0,
          project: String(t.projectName || ""),
          failed: failures.length,
          kinds: [...new Set(failures.map(failureKind))],
        });
      }
    }
    for (const child of Array.isArray(suite.suites) ? suite.suites : []) walk(child);
  };
  for (const suite of Array.isArray(report && report.suites) ? report.suites : []) walk(suite);
  return found;
}

// Where each test failure, and each fatal error outside a test, came from:
// location only (plus a failed test's kind, above), for the reason at the top
// of this file. The error itself is in the run's results artifact.
function failureLines(report, annotate) {
  const lines = failedTests(report).map(({ file, line, project, failed, kinds }) => {
    const text = escapeData(`${file}:${line} [${project}] failed ${failed} ` +
      `attempt(s)${kinds.length ? ` (${kinds.join(", ")})` : ""}; the error is in this run's results artifact`);
    return annotate ? `::error title=Failed test::${text}` : `Failed test: ${text}`;
  });
  for (const err of fatalErrors(report)) {
    const loc = err && typeof err === "object" ? err.location : null;
    const where = loc && typeof loc === "object" && loc.file
      ? `${loc.file}:${Number.isSafeInteger(loc.line) ? loc.line : 0}`
      : "no location";
    const text = escapeData(`${where}; the error is in this run's results artifact`);
    lines.push(annotate ? `::error title=Fatal error outside a test::${text}`
      : `Fatal error outside a test: ${text}`);
  }
  return lines;
}

function flakyLines(report, annotate) {
  return flakyTests(report).map(({ file, line, project, failed }) => {
    const text = escapeData(`${file}:${line} [${project}] failed ${failed} ` +
      `attempt(s), then passed on retry; fix it, do not ignore it`);
    return annotate ? `::warning title=Flaky test (passed on retry)::${text}`
      : `Flaky test (passed on retry): ${text}`;
  });
}

// The summary line, then the failure-cap line when the run was capped, then one
// line per failed test or fatal error, then one per flaky test.
function summarizeFile(file, annotate = false) {
  let report;
  try {
    report = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (_) {
    // Do not print the parse error or its input: either may contain page data.
    return UNAVAILABLE;
  }
  const summary = summarize(report);
  if (summary === UNAVAILABLE) return summary;
  return [summary, ...capLines(report, annotate), ...failureLines(report, annotate),
    ...flakyLines(report, annotate)].join("\n");
}

// A loop that ran no test proved nothing. Playwright counts a self-skipped
// spec as "skipped" and exits 0, so a site whose cms.base_collections is []
// (jodidaniel.com) read as a green publish loop that published nothing (#1068).
// Returns null when something ran, else the reason, aggregate counts only.
function nothingRan(report) {
  if (summarize(report) === UNAVAILABLE) {
    return "the Playwright report is unavailable, so it cannot show a test ran";
  }
  const { expected, unexpected, flaky, skipped } = report.stats;
  if (expected + unexpected + flaky > 0) return null;
  return `executed 0 tests (${skipped} skipped); the specs self-skip when the ` +
    "site has no collection they publish through (cms.base_collections: []), " +
    "so this loop did not exercise a real publish";
}

function nothingRanFile(file) {
  try {
    return nothingRan(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch (_) {
    return "the Playwright report is unavailable, so it cannot show a test ran";
  }
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const requireRan = args[0] === "--require-ran";
  const file = requireRan ? args[1] : args[0];
  process.stdout.write(summarizeFile(file, Boolean(process.env.GITHUB_ACTIONS)) + "\n");
  if (requireRan) {
    const reason = nothingRanFile(file);
    // An empty CMS_E2E_PAT is the specs' documented self-skip only for Dependabot
    // and fork runs. Anywhere else it is a missing secret, and green with nothing
    // run is exactly what --require-ran exists to refuse (#1068).
    const noSecretOk = !process.env.CMS_E2E_PAT &&
      (process.env.GITHUB_ACTOR === "dependabot[bot]" || process.env.CMS_E2E_FORK === "true");
    if (reason && noSecretOk) {
      process.stdout.write("::notice::no CMS_E2E_PAT on a fork or Dependabot run; the loop specs self-skip by design, so --require-ran is not enforced\n");
    } else if (reason) {
      const site = String(process.env.GITHUB_REPOSITORY || "this site")
        .replace(/[^A-Za-z0-9._\/-]/g, "");
      const hint = process.env.CMS_E2E_PAT ? "" : " (CMS_E2E_PAT is missing or empty)";
      process.stdout.write(`::error title=Loop published nothing::${site}: ${reason}${hint}\n`);
      process.exitCode = 1;
    }
  }
}

module.exports = { summarize, summarizeFile, flakyTests, failedTests, failureKind, nothingRan, UNAVAILABLE };

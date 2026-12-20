// @lane: local — pure-fs lint. Keeps the repo-root AGENTS.md well under the
// byte limit at which Codex silently truncates project instructions.
//
// Codex reads AGENTS.md up to `project_doc_max_bytes` (32 KiB = 32,768 bytes by
// default) and drops the rest WITHOUT a warning, so whatever sits at the end of
// the file — this repo's own additions — is the part that disappears. On
// 2026-10-03 the file measured 32,097 bytes, 671 under that cut
// (cms-platform#538), and any one more rule would have fallen off the end.
//
// Two numbers, one per half of the file (cms-platform#1382). Everything above
// the `## Repo-specific additions` heading line is the `_agent-guidance`
// managed block, rewritten by its sync; this repo cannot edit it. Until
// 2026-12-20 one 28 KiB budget covered the whole file, so growth in the
// managed block spent this repo's budget and the failure landed on the sync
// pull request, whose author cannot act on it (sync PR 1349 sat armed and red
// for two days).
//
// - REPO_HALF_BUDGET_BYTES caps this repo's half, from the heading line to the
//   end: 25 KiB, about 1.3 KB above its trimmed size. A repo-side addition
//   fails against this number.
// - HARD_CAP_BYTES caps the whole file at 31 KiB, 1 KiB under Codex's cut. Only
//   a managed-block change that would really get this repo's rules cut fails
//   here; the managed block may grow to ~6.5 KB before it does.
//
// When this fails, do NOT raise the budget. Move detail into the matching
// `docs/*.md` file (AGENTS.md's "Deeper references" table names it) and leave
// a one-line rule plus a pointer — the pattern the rest of the file follows.
//
// Bytes, not characters: the limit is a UTF-8 byte count, and this file is
// full of multi-byte em dashes and arrows.
//
// PLATFORM-INTERNAL: on a consumer lane the harness sits at the site root, so
// `..` would resolve to the CONSUMER's AGENTS.md, which carries its own budget.
// Registered in PLATFORM_META_SPECS for that reason.
const { test, expect } = require("./base");
const fs = require("node:fs");
const path = require("node:path");

const REPO_ROOT = path.resolve(__dirname, "..");
const AGENTS_MD = path.join(REPO_ROOT, "AGENTS.md");

// Codex's default `project_doc_max_bytes`.
const CODEX_TRUNCATION_BYTES = 32 * 1024;
// See the header for both numbers.
const HARD_CAP_BYTES = 31 * 1024;
const REPO_HALF_BUDGET_BYTES = 25 * 1024;

// The header that splits the managed block from this repo's half. `\r?\n` on
// both sides: a Windows checkout with core.autocrlf has CRLF line endings, and
// a `\n`-only match would report the header missing there.
const HEADER_RE = /(?:^|\r?\n)## Repo-specific additions\r?\n/;

// This repo's half of AGENTS.md, or null when the header is missing.
function repoHalf(text) {
  const m = HEADER_RE.exec(text);
  return m ? text.slice(m.index) : null;
}

// The docs/*.md FILES a text points at, in the two pointer shapes AGENTS.md
// uses: a backticked path (`docs/X.md`, optionally `docs/X.md#anchor`) and a
// Markdown link target ([text](docs/X.md), optionally with `#anchor`). Only the
// file part is returned. Anchors are NOT verified — a pointer to a renamed
// heading in an existing file passes. A lexical token match is the right tool
// here: these are paths in prose, not code shape.
function docPointers(text) {
  const out = new Set();
  for (const m of text.matchAll(/`(docs\/[\w./-]+?\.md)(?:#[^`\s]*)?`/g)) out.add(m[1]);
  for (const m of text.matchAll(/\]\((docs\/[\w./-]+?\.md)(?:#[^)\s]*)?\)/g)) out.add(m[1]);
  return [...out];
}

// The budget failures for a whole AGENTS.md (a Buffer or a string), as
// messages that say which half grew. Empty when both numbers hold.
function budgetFailures(content) {
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
  const total = buf.length;
  const half = repoHalf(buf.toString("utf8"));
  if (half === null) return ["AGENTS.md lost its `## Repo-specific additions` heading line"];
  const repoBytes = Buffer.byteLength(half, "utf8");
  const managedBytes = total - repoBytes;
  const out = [];
  if (repoBytes > REPO_HALF_BUDGET_BYTES) {
    out.push(
      `The repo-owned half of AGENTS.md (from \`## Repo-specific additions\`) is ` +
        `${repoBytes} bytes, over its ${REPO_HALF_BUDGET_BYTES}-byte budget. Do not raise ` +
        "the budget: move detail into the matching docs/*.md file and leave a one-line " +
        "rule plus a pointer. See this file's header.",
    );
  }
  if (total > HARD_CAP_BYTES) {
    out.push(
      `AGENTS.md is ${total} bytes (managed block ${managedBytes}, repo half ${repoBytes}), ` +
        `over the ${HARD_CAP_BYTES}-byte hard cap, ${CODEX_TRUNCATION_BYTES - HARD_CAP_BYTES} ` +
        `under Codex's ${CODEX_TRUNCATION_BYTES}-byte cut. ` +
        (repoBytes > REPO_HALF_BUDGET_BYTES
          ? "The repo half is over its own budget too: trim it first."
          : "The managed block grew: trim the repo half to make room, or shrink the " +
            "block in `_agent-guidance`."),
    );
  }
  return out;
}

function missingDocs(pointers) {
  return pointers.filter((rel) => !fs.existsSync(path.join(REPO_ROOT, rel)));
}

test.describe("AGENTS.md stays under its byte budget", () => {
  test("the hard cap sits below Codex's truncation point and leaves the managed block room", () => {
    expect(HARD_CAP_BYTES).toBeLessThan(CODEX_TRUNCATION_BYTES);
    expect(HARD_CAP_BYTES - REPO_HALF_BUDGET_BYTES).toBeGreaterThanOrEqual(4 * 1024);
  });

  test("AGENTS.md is within both its repo-half budget and the hard cap", () => {
    expect(budgetFailures(fs.readFileSync(AGENTS_MD))).toEqual([]);
  });

  test("every docs/*.md file AGENTS.md points at exists", () => {
    // A pointer is the only trace a moved rule leaves in AGENTS.md, so a
    // pointer to a missing file loses the rule. Only this repo's half is
    // checked: the managed block above the header names `_agent-guidance`'s
    // own docs.
    const src = repoHalf(fs.readFileSync(AGENTS_MD, "utf8"));
    expect(src, "AGENTS.md lost its `## Repo-specific additions` header").not.toBeNull();
    const named = docPointers(src);
    expect(named.length, "AGENTS.md should point at its docs/ long forms").toBeGreaterThan(0);
    expect(missingDocs(named), "AGENTS.md points at docs that do not exist").toEqual([]);
  });
});

test.describe("the budget check's own logic", () => {
  // A file the size of today's halves, then 2 KB more in one half or the other.
  const managed = (n) => "# AGENTS.md\n\nSee `## Repo-specific additions` below.\n" + "m".repeat(n) + "\n";
  const repo = (n) => "## Repo-specific additions\n" + "r".repeat(n) + "\n";
  const base = { managed: 2800, repo: 24300 };

  test("2 KB of growth in the managed half passes", () => {
    expect(budgetFailures(managed(base.managed) + repo(base.repo))).toEqual([]);
    expect(budgetFailures(managed(base.managed + 2048) + repo(base.repo))).toEqual([]);
  });

  test("the same 2 KB in the repo half fails and names that half", () => {
    const failures = budgetFailures(managed(base.managed) + repo(base.repo + 2048));
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain("repo-owned half");
  });

  test("a managed block big enough to reach the hard cap fails and names the managed block", () => {
    const failures = budgetFailures(managed(8 * 1024) + repo(base.repo));
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain("The managed block grew");
  });

  test("the split is the heading LINE, not the same words in the intro", () => {
    // The intro sentence above names the heading inline; only a line of its own splits.
    const text = managed(10) + repo(10);
    expect(repoHalf(text).trimStart().startsWith("## Repo-specific additions\n")).toBe(true);
    expect(repoHalf(text)).not.toContain("m");
  });

  test("bytes, not characters", () => {
    const emDashes = "\u2014".repeat(REPO_HALF_BUDGET_BYTES / 3 + 10);
    expect(emDashes.length).toBeLessThan(REPO_HALF_BUDGET_BYTES);
    expect(budgetFailures(managed(10) + repo(0) + emDashes)[0]).toContain("repo-owned half");
  });
});

test.describe("the pointer check's own parsing", () => {
  test("finds the header in a CRLF checkout", () => {
    const managed = "# AGENTS.md\r\n\r\nmanaged `docs/upstream-only.md`\r\n";
    const crlf = managed + "## Repo-specific additions\r\n\r\nSee `docs/SYNC.md`.\r\n";
    const half = repoHalf(crlf);
    expect(half, "a CRLF header must be found").not.toBeNull();
    expect(docPointers(half)).toEqual(["docs/SYNC.md"]);
  });

  test("finds the header in an LF checkout and excludes the managed block", () => {
    const lf = "managed `docs/upstream-only.md`\n## Repo-specific additions\nSee `docs/SYNC.md`.\n";
    expect(docPointers(repoHalf(lf))).toEqual(["docs/SYNC.md"]);
    expect(repoHalf("no header here\n")).toBeNull();
  });

  test("a backticked pointer with an #anchor is checked by its file part", () => {
    expect(docPointers("see `docs/NOPE.md#some-heading`")).toEqual(["docs/NOPE.md"]);
    expect(missingDocs(docPointers("see `docs/NOPE.md#some-heading`"))).toEqual(["docs/NOPE.md"]);
    expect(missingDocs(docPointers("see `docs/SYNC.md#skills`"))).toEqual([]);
  });

  test("a Markdown link pointer is checked, with or without an #anchor", () => {
    expect(docPointers("[a](docs/NOPE.md) and [b](docs/GONE.md#x)").sort()).toEqual([
      "docs/GONE.md",
      "docs/NOPE.md",
    ]);
    expect(missingDocs(docPointers("[sync](docs/SYNC.md#skills)"))).toEqual([]);
  });
});

// @lane: local — pure-Node unit tests for the e2e spec selector
const { test, expect } = require("./base");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const {
  selectSpecs,
  ALWAYS_RUN,
  HEAVY,
  parseSpecDirectives,
  pickShardCount,
  selectParityPreviewSpecs,
  PARITY_PREVIEW_SPECS,
  FANOUT_PATTERNS,
  RENDER_FANOUT_PATTERNS,
  TEST_INFRA_FANOUT_PATTERNS,
} = require("./select-specs");

// Pure functions and CLI tests under a sealed stub git. No browser or network.

test.describe("select-specs CLI — failed diff runs all tests", () => {
  let scratch;
  test.beforeEach(() => {
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), "select-cli-"));
  });
  test.afterEach(() => fs.rmSync(scratch, { recursive: true, force: true }));

  function cli({ diffStatus = 0, diff = "", status = "", missingGit = false, parity = false }) {
    const bin = path.join(scratch, "bin");
    fs.mkdirSync(bin);
    const log = path.join(scratch, "calls");
    if (!missingGit) {
      fs.writeFileSync(path.join(bin, "git"), `#!/bin/sh
printf '%s\\n' "$1" >> "$STUB_LOG"
case "$1" in
  diff) if [ "$DIFF_STATUS" != 0 ]; then printf '%s\\n' 'PRIVATE-GIT-ERROR-BODY' >&2; exit "$DIFF_STATUS"; fi
        printf '%s' "$DIFF_FILES" | /usr/bin/tr '\\n' '\\000' ;;
  status) printf '%s' "$STATUS_FILES" | /usr/bin/tr '\\n' '\\000' ;;
  *) exit 99 ;;
esac
`, { mode: 0o755 });
    }
    const r = spawnSync(process.execPath, [path.join(__dirname, "select-specs.js"), "--base", "origin/missing", ...(parity ? ["--parity-preview"] : [])], {
      cwd: scratch,
      encoding: "utf8",
      env: { PATH: bin, HOME: scratch, STUB_LOG: log, DIFF_STATUS: String(diffStatus), DIFF_FILES: diff, STATUS_FILES: status, GITHUB_HEAD_REF: "cms/example" },
    });
    return { ...r, calls: fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n") : [] };
  }

  for (const [label, setup] of [
    ["failed diff with clean status", { diffStatus: 128 }],
    ["failed diff with partial docs-only status", { diffStatus: 128, status: "?? docs/example.md\n" }],
    ["missing git", { missingGit: true }],
  ]) {
    for (const parity of [false, true]) {
      test(`${label} (${parity ? "parity-preview" : "normal"}): valid full-selection JSON and sanitized warning`, () => {
        const r = cli({ ...setup, parity });
        expect(r.status, r.stderr).toBe(0);
        const result = JSON.parse(r.stdout);
        expect(r.stderr).toMatch(/warning:.*changed files.*all/i);
        expect(r.stdout + r.stderr).not.toContain("PRIVATE-GIT-ERROR-BODY");
        expect(r.calls).not.toContain("status");
        for (const [diff, scope] of [["", "skip"], ["docs/example.md\n", "skip"], ["_layouts/post.html\n", "all"]]) {
          // The same fallback test also protects successful empty/docs/salient diffs.
          fs.rmSync(path.join(scratch, "bin"), { recursive: true });
          fs.rmSync(path.join(scratch, "calls"), { force: true });
          const control = cli({ diff, parity });
          expect(control.status, control.stderr).toBe(0);
          expect(control.stderr).toBe("");
          expect(control.calls).toEqual(["diff"]);
          const selected = JSON.parse(control.stdout);
          expect(selected.changedFiles).toEqual(diff.split("\n").filter(Boolean));
          expect(selected.scope).toBe(parity && scope === "all" ? "subset" : scope);
          if (parity) expect(selected.files).toEqual(scope === "all" ? [...PARITY_PREVIEW_SPECS].sort() : []);
        }
        if (parity) {
          expect(result.scope).toBe("subset");
          expect(result.files).toEqual([...PARITY_PREVIEW_SPECS]);
        } else {
          expect(result.scope).toBe("all");
          expect(result.shard_count).toBe(pickShardCount("all"));
        }
      });
    }
  }
});

// selectSpecs(changed, opts), asserted to `scope`, selecting every file in
// `has` and none in `lacks`.
function sel(changed, opts, scope, has = [], lacks = []) {
  const r = selectSpecs(changed, opts);
  expect(r.scope).toBe(scope);
  for (const f of has) expect(r.files).toContain(f);
  for (const f of lacks) expect(r.files).not.toContain(f);
  return r;
}

const LOOP = "e2e/cms-publish-loop.spec.js";
const LOOP_PREVIEW = "e2e/cms-publish-loop-preview.spec.js";
const DELETE = "e2e/cms-delete-published.spec.js";
const DELETE_PREVIEW = "e2e/cms-delete-published-preview.spec.js";
const REAL = { lane: "real" };
const CMS_REAL = { headRef: "cms/foo", lane: "real" };

// Runs `fn` with GITHUB_HEAD_REF set to `value` (undefined: unset), restoring it.
function withHeadRefEnv(value, fn) {
  const prev = process.env.GITHUB_HEAD_REF;
  try {
    if (value === undefined) delete process.env.GITHUB_HEAD_REF;
    else process.env.GITHUB_HEAD_REF = value;
    fn();
  } finally {
    if (prev === undefined) delete process.env.GITHUB_HEAD_REF;
    else process.env.GITHUB_HEAD_REF = prev;
  }
}

// parseSpecDirectives on a tmp fixture of `lines`, not a real spec file, so
// the test stays stable when the in-tree directive list changes.
function directivesOf(name, lines) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "select-directives-"));
  try {
    const fixture = path.join(tmp, name);
    fs.writeFileSync(fixture, lines.join("\n"));
    return parseSpecDirectives(fixture);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

test.describe("select-specs", () => {
  for (const [title, changed, scope] of [
    ["empty changeset → skip with baseline", [], "skip"],
    ["only docs → skip with baseline", ["README.md", "AGENTS.md", "docs/CONTENT_GUIDE.md"], "skip"],
    ["layout change → fanout to all specs", ["_layouts/post.html"], "all"],
    ["_config.yml change → fanout", ["_config.yml"], "all"],
    ["CSS change → fanout (visual regression covers it)", ["assets/css/main.css"], "all"],
  ]) {
    test(title, () => sel(changed, undefined, scope));
  }

  test("single post change → posts-related specs only", () => {
    const r = sel(["_posts/2026-04-25-something.md"], undefined, "subset", [
      "e2e/cms-smoke.spec.js",
      "e2e/cms-editorial-workflow.spec.js",
      "e2e/blog-post.spec.js",
      "e2e/visual-regression.spec.js",
      // CMS preview-url is post-specific
      "e2e/cms-preview-url.spec.js",
    ], ["e2e/cloudfront-preview-router.spec.js"]); // infrastructure isn't relevant
    // Always-run baseline included
    for (const a of ALWAYS_RUN) expect(r.files).toContain(a);
  });

  test("admin/reviews change → reviews specs only", () => {
    sel(["admin/reviews/index.html"], undefined, "subset",
      ["e2e/admin-reviews-auth.spec.js", "e2e/admin-reviews-stats.spec.js"],
      ["e2e/blog-post.spec.js", "e2e/cloudfront-preview-router.spec.js"]);
  });

  test("oauth-proxy change → reviews-auth spec runs (proxy is the popup)", () => {
    sel(["oauth-proxy/lambda.py"], undefined, "subset", ["e2e/admin-reviews-auth.spec.js"]);
  });

  test("admin/config.yml change → CMS specs only", () => {
    // Layouts aren't touched, so no fanout to e.g. CloudFront specs.
    sel(["admin/config.yml"], undefined, "subset",
      ["e2e/cms-smoke.spec.js", "e2e/cms-editorial-workflow.spec.js", "e2e/cms-config.spec.js", "e2e/cms-preview-url.spec.js"],
      ["e2e/cloudfront-preview-router.spec.js"]);
  });

  test("admin/config-test.yml change → editorial workflow + config specs", () => {
    sel(["admin/config-test.yml"], undefined, "subset", ["e2e/cms-editorial-workflow.spec.js", "e2e/cms-config.spec.js"]);
  });

  test("infrastructure change → cloudfront specs only", () => {
    sel(["infrastructure/bootstrap/template.yaml"], undefined, "subset",
      ["e2e/cloudfront-preview-router.spec.js", "e2e/cloudfront-preview-location-fixer.spec.js"],
      ["e2e/admin-cms.spec.js"]);
  });

  test("a spec file's own change → that spec runs", () => {
    sel(["e2e/glow-banding.spec.js"], undefined, "subset", ["e2e/glow-banding.spec.js"]);
  });

  test("compute-visual-diffs JS change → diff-related specs run", () => {
    sel(["e2e/compute-visual-diffs.js"], undefined, "subset",
      ["e2e/compute-visual-diffs.test.js", "e2e/admin-reviews-stats.spec.js"]);
  });

  test("plugin change → fanout (plugins affect rendered output)", () => {
    sel(["_plugins/auto_tag_pages.rb"], undefined, "all");
  });

  test("mixed: tag + post change → CMS smoke + blog/tags page specs", () => {
    sel(["_tags/python.md", "_posts/2026-01-01-hi.md"], undefined, "subset",
      ["e2e/cms-smoke.spec.js", "e2e/blog-post.spec.js", "e2e/tags.spec.js"]);
  });

  test("disableSkip: docs change still runs baseline rather than skip", () => {
    // Baseline only — none of the CRUD specs.
    expect(sel(["README.md"], { disableSkip: true }, "subset").files).toEqual(ALWAYS_RUN.slice().sort());
  });

  test("non-doc change that matches no SPEC_RULES collapses to skip", () => {
    // The skills-mirror unification PR's signature: many files touched
    // (tests/, scripts/, .githooks/, .claude/, _plugins_test/) but none match
    // a spec rule or fanout pattern. Without the collapse this returns
    // subset = ALWAYS_RUN, identical to skip but paying for a 4-way matrix.
    sel(["tests/test_bootstrap.py", "scripts/bootstrap.sh", ".githooks/pre-commit", "pyproject.toml"], undefined, "skip");
  });

  test("disableSkip: baseline-only collapse is also bypassed", () => {
    expect(sel(["tests/test_bootstrap.py"], { disableSkip: true }, "subset").files).toEqual(ALWAYS_RUN.slice().sort());
  });

  test("canary collection edit on default (local) lane → baseline-only collapse to skip", () => {
    // _e2e/* matches publish-loop (real) + canary-content (always-run
    // baseline, local). Local-lane filtering drops the real specs, leaving
    // only the baseline, which collapses to skip. The next test asserts the
    // real-lane view of the same change.
    sel(["_e2e/canary-post.md"], undefined, "skip");
  });

  test("canary collection edit on lane=real → publish-loop specs only", () => {
    // canary-content.test.js is @lane: local so it doesn't survive.
    sel(["_e2e/canary-post.md"], REAL, "subset", [LOOP, LOOP_PREVIEW], ["e2e/canary-content.test.js"]);
  });

  test("canary layout change → canary invariants run", () => {
    // _layouts/* is a fanout pattern, so we expect scope=all here.
    sel(["_layouts/canary.html"], undefined, "all");
  });

  test("github-actions-poll helper change → publish-loop specs (lane=real)", () => {
    // The publish-loop specs are @lane: real, so the default-lane run
    // collapses to skip; the real-lane view selects them.
    sel(["e2e/github-actions-poll.js"], REAL, "subset", [LOOP, LOOP_PREVIEW]);
  });

  test("decap-pat helper change → publish-loop specs (lane=real)", () => {
    sel(["e2e/decap-pat.js"], REAL, "subset", [LOOP, LOOP_PREVIEW]);
  });

  // #185 — HOST_REPO must stay env-derived; the local-lane unit test
  // (e2e/decap-pat.test.js) that locks this is a `local`-lane spec, so it
  // shows up on the DEFAULT lane, not the `real`-lane view checked above.
  test("decap-pat helper change → its own HOST_REPO unit test (default lane)", () => {
    sel(["e2e/decap-pat.js"], undefined, "subset", ["e2e/decap-pat.test.js"]);
  });

  // ── Preview delete-published spec (issue #1004) ────────────────────

  test("cms-delete-published-preview is registered HEAVY (shard-budget neutral)", () => {
    expect(HEAVY.has(DELETE_PREVIEW)).toBe(true);
  });

  test("admin/ change selects the preview delete spec (lane=real)", () => {
    sel(["admin/index.html"], REAL, "subset", [DELETE_PREVIEW]);
  });

  test("its dedicated workflow change selects the preview delete spec (lane=real)", () => {
    sel([".github/workflows/cms-delete-published-preview.yml"], REAL, "subset", [DELETE_PREVIEW]);
  });

  test("run-cms-loop spine change → preview delete spec (real) + run-cms-loop unit test (local)", () => {
    sel(["e2e/run-cms-loop.js"], REAL, "subset", [DELETE_PREVIEW]);
    sel(["e2e/run-cms-loop.js"], { lane: "local" }, "subset", ["e2e/run-cms-loop.test.js"]);
  });

  test("cms/* head ref drops the preview delete spec (self-skips at runtime anyway)", () => {
    // admin/ change selects it; the @select-skip-when-head-ref-prefix: cms/
    // directive takes it back out on cms/* head refs. lane=real keeps it in
    // play pre-directive (see the publish-loop directive tests).
    const r = sel(["admin/index.html"], CMS_REAL, "subset", [], [DELETE_PREVIEW]);
    expect(r.skippedByDirective).toContain(DELETE_PREVIEW);
  });

  // ── Spec-header directives (Layer 3.A) ──────────────────────────────
  // The directive parser reads ~500 bytes from the head of a spec file and
  // extracts `// @key: value` lines. select-skip-when-head-ref-prefix lets a
  // spec opt out of selection on certain branch prefixes (e.g. `cms/*`
  // Decap-opened editorial PRs), saving the bring-up cost of specs that
  // self-skip at runtime anyway.

  test("parseSpecDirectives extracts skipWhenHeadRefPrefix from a spec header", () => {
    const d = directivesOf("fixture.spec.js", [
      "// @select-skip-when-head-ref-prefix: cms/, dependabot/",
      "//",
      "// Stub spec used by select-specs.test.js.",
      "const { test } = require('./base');",
      "test('noop', () => {});",
      "",
    ]);
    expect(d.skipWhenHeadRefPrefix).toEqual(["cms/", "dependabot/"]);
  });

  test("parseSpecDirectives also matches inside a JSDoc-style block comment", () => {
    // Real spec files in this repo use leading `/* ... */` blocks; the
    // parser must recognize ` * @key: value` lines as well.
    const d = directivesOf("fixture-block.spec.js", [
      "/*",
      " * Block-comment header.",
      " * @select-skip-when-head-ref-prefix: cms/",
      " */",
      "const x = 1;",
      "",
    ]);
    expect(d.skipWhenHeadRefPrefix).toEqual(["cms/"]);
  });

  test("parseSpecDirectives returns {} when no directives are present", () => {
    expect(directivesOf("fixture-empty.spec.js", ["const x = 1;", ""])).toEqual({});
  });

  test("selectSpecs with headRef='cms/foo' excludes annotated CMS publish-loop specs", () => {
    // An admin/ change, so non-annotated specs also hit the rule pass
    // (otherwise dropping the publish-loop specs collapses to baseline-only
    // → skip; see the next test). lane=real puts the @lane:real publish-loop
    // specs in play pre-directive, the only state in which the directive
    // can drop them (on lane=local the lane filter removes them first, with
    // no skippedByDirective entry).
    const r = sel(["admin/index.html"], CMS_REAL, "subset",
      // admin-bundle-parity is also @lane:real and survives the rule pass.
      ["e2e/admin-bundle-parity.spec.js"],
      // cms-smoke is @lane:local — won't appear on a real-lane subset.
      [LOOP, LOOP_PREVIEW, "e2e/cms-publish-loop-prod-mutate.spec.js", DELETE, "e2e/cms-smoke.spec.js"]);
    // Traceability output records what got dropped.
    expect(Array.isArray(r.skippedByDirective)).toBe(true);
    expect(r.skippedByDirective).toContain(LOOP);
    expect(r.skippedByDirective).toContain(DELETE);
  });

  test("cms/* head ref + canary-only changeset collapses to skip after directive filtering", () => {
    // `_e2e/canary-post.md` matches the publish-loop + delete +
    // canary-content specs. canary-content.test.js is in ALWAYS_RUN and
    // stays; the directive filters the publish-loop specs out. Only the
    // baseline remains → skip, the outcome we want for this PR shape on a
    // cms/* branch (the publish-loop workflow runs them nightly).
    sel(["_e2e/canary-post.md"], { headRef: "cms/foo" }, "skip");
  });

  test("selectSpecs with headRef='cms/foo' also excludes cms-delete-published spec", () => {
    // admin/ selects cms-delete-published.spec.js; the directive takes it
    // back out on cms/* head refs. admin-bundle-parity carries no
    // head-ref-prefix directive, so it stays for both lane filters.
    sel(["admin/index.html"], CMS_REAL, "subset", ["e2e/admin-bundle-parity.spec.js"], [DELETE, LOOP]);
  });

  // A non-cms head ref (a maintenance branch off main), an empty one
  // (GITHUB_HEAD_REF is empty for `schedule` and `workflow_dispatch`, so
  // cron runs keep full coverage) or an unmatched prefix (annotated specs
  // declare only `cms/`) fires no directive. lane=real puts the publish-loop
  // @lane:real specs in play.
  for (const [title, headRef, has] of [
    ["selectSpecs with headRef='main' includes annotated specs", "main", [LOOP, LOOP_PREVIEW]],
    ["selectSpecs with empty headRef includes annotated specs (cron / dispatch)", "", [LOOP]],
    ["selectSpecs with headRef='dependabot/foo' (unmatched prefix) keeps cms-only directives", "dependabot/npm/playwright-1.60", [LOOP]],
  ]) {
    test(title, () => {
      expect(sel(["_e2e/canary-post.md"], { headRef, lane: "real" }, "subset", has).skippedByDirective).toBeUndefined();
    });
  }

  test("selectSpecs without headRef option falls back to GITHUB_HEAD_REF env var", () => {
    // The CLI wires process.env.GITHUB_HEAD_REF as the headRef option; for
    // library callers the same fallback applies when the option is omitted.
    withHeadRefEnv("cms/some-branch", () => sel(["admin/index.html"], REAL, "subset", [], [LOOP, DELETE]));
  });

  test("selectSpecs without headRef option and no env var includes annotated specs", () => {
    withHeadRefEnv(undefined, () => sel(["admin/index.html"], REAL, "subset", [LOOP, DELETE]));
  });

  test("ALWAYS_RUN baseline is exempt from directive filtering", () => {
    // Even on a cms/* head ref the baseline survives: those tests are tiny
    // and the directive filters only rule-matched specs. admin/ keeps other
    // rule-matched specs, so scope stays subset (not the baseline-only skip).
    sel(["admin/index.html"], { headRef: "cms/foo" }, "subset", ALWAYS_RUN);
  });
});

// Layer 2: shard-count heuristic. The matrix size scales with the subset's
// *light* (non-HEAVY) browser-spec count — heavy specs self-skip on PR runs
// and consume no browser time. Required check `e2e (1)` is preserved because
// shard_count never returns 0 (skip → 1 is the floor) and the workflow
// always builds [1..shard_count].
const LIGHT = [
  "e2e/blog-post.spec.js",
  "e2e/tags.spec.js",
  "e2e/cms-smoke.spec.js",
  "e2e/cms-editorial-workflow.spec.js",
  "e2e/cms-preview-url.spec.js",
  "e2e/visual-regression.spec.js",
  "e2e/cms-publish-flow.spec.js",
];
const subsetShards = (files) => pickShardCount("subset", files);

test.describe("pickShardCount", () => {
  test("skip scope → 1 shard", () => {
    expect(pickShardCount("skip", undefined)).toBe(1);
    expect(pickShardCount("skip", [])).toBe(1);
  });

  test("all scope → 4 shards (full matrix)", () => {
    expect(pickShardCount("all", undefined)).toBe(4);
    expect(pickShardCount("all", [])).toBe(4);
  });

  test("subset with 0-2 browser specs → 1 shard", () => {
    for (const n of [0, 1, 2]) expect(subsetShards(LIGHT.slice(0, n))).toBe(1);
  });

  test("subset with 3-6 browser specs → 2 shards", () => {
    expect(subsetShards(LIGHT.slice(0, 3))).toBe(2);
    expect(subsetShards(LIGHT.slice(0, 6))).toBe(2);
  });

  test("subset with 7+ browser specs → 4 shards (full matrix)", () => {
    expect(subsetShards(LIGHT)).toBe(4);
  });

  test("non-spec files in the list don't count toward shard budget", () => {
    // The always-run baseline includes .test.js entries — pure-node
    // invariants, no browser. They don't justify extra shards.
    expect(subsetShards(["e2e/compute-visual-diffs.test.js", "e2e/canary-content.test.js", "e2e/cms-config.spec.js"])).toBe(1);
  });

  test("subset with 5 HEAVY specs + 0 light → 1 shard (HEAVY excluded)", () => {
    // Built to exceed the 7+ threshold if HEAVY weren't excluded. HEAVY has
    // only 4 entries; the repeat pads to 5 (the intent: even if every spec
    // is HEAVY, we still scale down).
    expect(subsetShards([...HEAVY, LOOP])).toBe(1);
  });

  test("subset with 2 HEAVY + 1 light → 1 shard (1 light is in 0-2 bucket)", () => {
    expect(subsetShards([LOOP, LOOP_PREVIEW, "e2e/blog-post.spec.js"])).toBe(1);
  });

  test("mixed: 2 HEAVY + 4 light → 2 shards (only light counts)", () => {
    expect(subsetShards([LOOP, LOOP_PREVIEW, ...LIGHT.slice(0, 4)])).toBe(2);
  });

  test("required-check safety: shard_count is never 0", () => {
    // The required GitHub check is `e2e (1)`. The workflow turns
    // shard_count=N into [1..N], so as long as N >= 1, shard 1 always
    // fires. An unknown scope falls through to 4, never 0.
    for (const scope of ["skip", "subset", "all", "garbage"]) {
      expect(pickShardCount(scope, [])).toBeGreaterThanOrEqual(1);
    }
  });
});

test.describe("selectParityPreviewSpecs — render-only fanout (#1723 follow-up)", () => {
  const ALL_PARITY = [...PARITY_PREVIEW_SPECS].sort();

  test("FANOUT_PATTERNS is exactly RENDER + TEST_INFRA, render first (main selector unchanged)", () => {
    // The local-matrix selector still fans out on BOTH sets; the split must
    // not drop or reorder a pattern (the 'first fanout file' reason string
    // in selectSpecs depends on the order).
    expect(FANOUT_PATTERNS.map(String)).toEqual(
      [...RENDER_FANOUT_PATTERNS, ...TEST_INFRA_FANOUT_PATTERNS].map(String),
    );
    // The render set must NOT contain any of the test-infra patterns.
    const renderStr = RENDER_FANOUT_PATTERNS.map(String);
    for (const p of TEST_INFRA_FANOUT_PATTERNS.map(String)) {
      expect(renderStr).not.toContain(p);
    }
  });

  test("render-affecting change fans out to ALL parity-preview specs", () => {
    for (const f of ["_layouts/post.html", "_config.yml", "assets/css/main.css", "Gemfile.lock"]) {
      expect(
        selectParityPreviewSpecs([f]).sort(),
        `${f} should select every parity-preview spec (it changes the rendered tree)`,
      ).toEqual(ALL_PARITY);
    }
  });

  test("test/CI-infra change selects NO parity-preview spec (no preview to probe)", () => {
    // Exactly the files that (a) don't change the deployed site and (b)
    // deploy-preview path-ignores, so no preview exists. Forcing
    // parity-preview here was the spurious-hard-fail bug.
    for (const f of [
      ".github/workflows/e2e-tests.yml",
      "package-lock.json",
      "package.json",
      "playwright.config.js",
      "playwright.regression.config.js",
      "e2e/base.js",
      "e2e/fixture-baseline.js",
      "e2e/fixture-baseline.test.js",
    ]) {
      expect(
        selectParityPreviewSpecs([f]),
        `${f} must NOT select any parity-preview spec — it changes no deployed output`,
      ).toEqual([]);
    }
  });

  test("a parity-preview spec's OWN file change selects NOTHING (probe-less, #1815)", () => {
    // PROBE-LESS: bare-editing a @parity-preview spec deploys no preview
    // (e2e/** is in deploy-preview's paths-ignore), so it must NOT demand a
    // parity-preview probe — the ~20-min hard-fail this fix removes. The
    // spec still runs in the normal e2e matrix (selectSpecs' direct-edit
    // rule, UNCHANGED); we only drop its *preview* probe.
    expect(selectParityPreviewSpecs(["e2e/sitemap.spec.js"])).toEqual([]);
    expect(selectSpecs(["e2e/sitemap.spec.js"]).files).toContain("e2e/sitemap.spec.js");
  });

  test("a SPEC_RULES test-helper (e2e/public-content.js) selects NO parity-preview spec (#1815)", () => {
    // A SPEC_RULES trigger for sitemap / console-clean / image-alt-text, but
    // test code under deploy-preview's e2e/** paths-ignore: it deploys no
    // preview, so it must not force a parity-preview probe.
    expect(selectParityPreviewSpecs(["e2e/public-content.js"])).toEqual([]);
  });

  test("a deployed-content change (_posts/) DOES still select the relevant parity specs", () => {
    // _posts/ IS deployed (and triggers deploy-preview), so the posts-driven
    // parity-preview specs must still be selected.
    const selected = selectParityPreviewSpecs(["_posts/2024-01-01-x.md"]);
    for (const f of ["e2e/sitemap.spec.js", "e2e/console-clean.spec.js", "e2e/image-alt-text.spec.js"]) {
      expect(selected).toContain(f);
    }
  });

  test("an admin/-only change selects NO parity-preview spec, so the probe early-skips", () => {
    // This assertion used to say the opposite — that `admin/` selects
    // e2e/admin-bundle-parity.spec.js "via its SPEC_RULE (deployed surface)",
    // because admin/ is deployed and a preview will exist. Both halves are
    // true and the conclusion still did not follow: that spec is registered in
    // playwright.config.js's PLATFORM_META_SPECS (it reads the platform's own
    // theme/admin tree, which admin-spec-source-read-lint forbids a
    // consumer-lane spec from doing), and parity-preview.yml — the ONLY caller
    // of this selector — always sets SITE_ROOT. So the config testIgnored the
    // spec on the only lane that could ever select it.
    //
    // Selecting it ALONE, which is exactly what an admin-only diff did, left
    // `npx playwright test <path>` nothing to collect: exit 1, "No tests
    // found", and a red `parity / parity` — a REQUIRED context on both
    // consumers. Latent since the spec joined PLATFORM_META_SPECS; it surfaced
    // the first time a PR changed admin/ and nothing else (jodidaniel.com#247,
    // 2026-09-04).
    //
    // The correct verdict for an admin-only diff is this selector's own
    // early-skip: no RUNNABLE parity-preview spec covers the admin bundle, so
    // there is nothing to probe. The e2e matrix still covers such a PR.
    expect(selectParityPreviewSpecs(["admin/index.html"])).toEqual([]);
  });

  test("a mixed render + test-infra change still fans out (render wins)", () => {
    expect(selectParityPreviewSpecs(["_layouts/post.html", "e2e/base.js"]).sort()).toEqual(ALL_PARITY);
  });
});

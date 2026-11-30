// @lane: local — pure-fs unit + wiring lint for the content PR conformance guard.
//
// Goal: PRs that touch CMS-managed content paths but were NOT created by
// Decap must fail the already-required `editorial / validate-content`
// check, with a clear PR comment explaining the restriction and the
// escape hatch (the `content-guard/override` label). No new required
// check, no ruleset change.
//
// Two layers:
//   1. UNIT — scripts/content-pr-guard.js's pure decision logic on synthetic
//      fixtures. The Decap branch prefix is derived from e2e/cms-fixture-pr.js's
//      FIXTURE_BRANCH_PREFIX exactly as cms-editorial-workflow.yml's guard step
//      does, so a change to that constant can't silently desync the two.
//   2. WIRING — cms-editorial-workflow.yml calls the module the way the unit
//      tests assume: workflow_call inputs and defaults, validate-content has NO
//      `concurrency` key (#1815), the platform-module checkout + github-script
//      steps, action pins identical across the file, and the override label
//      NOT re-typed as a literal in the workflow.
const fs = require("node:fs");
const path = require("node:path");
const { test, expect } = require("./base");
const { readWorkflow, parseYaml, jobs, githubScriptBlocks } = require("./workflow-yaml-utils");
const { parse: parseJs, subtreeHasCall } = require("./spec-ast");
const {
  COMMENT_MARKER,
  OVERRIDE_LABEL,
  DECAP_BODY_MARKER,
  seamContentDirs,
  seamContentFiles,
  isContentPath,
  shouldApplyDraftLabel,
  isDecapShaped,
  evaluateContentGuard,
} = require("../scripts/content-pr-guard.js");
const { FIXTURE_BRANCH_PREFIX } = require("./cms-fixture-pr.js");

// Derived exactly as the workflow's "Content PR conformance guard" step
// derives it — the lockstep proof.
const DECAP_BRANCH_PREFIX = `${FIXTURE_BRANCH_PREFIX.split("/")[0]}/`;

const ADMIN_URL = "https://example.test/admin/";

function pr({ ref = "feature/some-branch", body = "", labels = [], sha = "abc1234" } = {}) {
  return { number: 42, head: { ref, sha }, body, labels };
}
// evaluateContentGuard on one PR shape and changed-file list.
const evaluate = (prOpts, changedFiles, extra = {}) =>
  evaluateContentGuard({
    pr: pr(prOpts),
    changedFiles,
    seamYamlText: null,
    decapBranchPrefix: DECAP_BRANCH_PREFIX,
    adminUrl: ADMIN_URL,
    ...extra,
  });
const POST = ["_posts/2026-01-01-hello.md"];

test.describe("content-pr-guard unit — decision logic", () => {
  test("non-cms branch + _posts change fails, with a complete comment", () => {
    const result = evaluate({ ref: "claude/some-fix", body: "manual edit" }, [...POST, "README.md"]);
    expect(result.verdict).toBe("fail");
    expect(result.reason).toBe("non-decap-content-change");
    expect(result.contentFiles).toEqual(POST);
    expect(result.commentBody.startsWith(COMMENT_MARKER)).toBe(true);
    for (const text of [POST[0], ADMIN_URL, OVERRIDE_LABEL]) expect(result.commentBody).toContain(text);
  });

  for (const [title, prOpts, reason] of [
    ["cms/-prefixed head branch passes as decap-shaped", { ref: `${DECAP_BRANCH_PREFIX}posts/hello` }, "decap-shaped"],
    ["Decap body-marker-only PR passes as decap-shaped", { ref: "some-random-branch", body: `${DECAP_BODY_MARKER}\n\nrest of body` }, "decap-shaped"],
    ["decap-cms/draft label passes as decap-shaped", { ref: "some-random-branch", labels: [{ name: "decap-cms/draft" }] }, "decap-shaped"],
    ["content-guard/override label passes with reason override", { ref: "some-random-branch", labels: [{ name: OVERRIDE_LABEL }] }, "override"],
  ]) {
    test(title, () => {
      const result = evaluate(prOpts, POST);
      expect(result.verdict).toBe("pass");
      expect(result.reason).toBe(reason);
    });
  }

  test("a non-content diff passes regardless of provenance", () => {
    const result = evaluate({ ref: "claude/some-fix" }, ["README.md", "scripts/foo.js"]);
    expect(result.verdict).toBe("pass");
    expect(result.reason).toBe("no-content-changes");
    expect(result.contentFiles).toEqual([]);
  });

  const seamNotes = [
    "  - name: notes",
    "    label: Notes",
    "    folder: _notes",
    "    fields:",
    "      - { name: title, label: Title, widget: string, required: true }",
    "",
  ].join("\n");
  for (const [title, file, extra, before] of [
    ["uploaded media path counts as content", "assets/images/uploads/photo.png", {}],
    [
      "a site's seam-derived collection folder is flagged as content",
      "_notes/a.md",
      { seamYamlText: seamNotes },
      () => expect(seamContentDirs(seamNotes)).toEqual(["_notes/"]),
    ],
    ["extraContentDirs is honored", "docs/x.md", { extraContentDirs: ["docs/"] }],
  ]) {
    test(title, () => {
      if (before) before();
      const result = evaluate({ ref: "claude/some-fix" }, [file], extra);
      expect(result.verdict).toBe("fail");
      expect(result.contentFiles).toEqual([file]);
    });
  }

  test("seamContentDirs returns [] for null/empty input", () => {
    expect(seamContentDirs(null)).toEqual([]);
    expect(seamContentDirs("")).toEqual([]);
  });

  test("file list caps at 20 with a '+N more' suffix", () => {
    const changedFiles = Array.from({ length: 25 }, (_, i) => `_posts/post-${i}.md`);
    const result = evaluate({ ref: "claude/some-fix" }, changedFiles);
    expect(result.verdict).toBe("fail");
    expect(result.contentFiles.length).toBe(25);
    for (let i = 0; i < 20; i++) expect(result.commentBody).toContain(`_posts/post-${i}.md`);
    for (let i = 20; i < 25; i++) expect(result.commentBody).not.toContain(`\`_posts/post-${i}.md\``);
    expect(result.commentBody).toMatch(/\+5 more/);
  });

  test("isDecapShaped mirrors the label-non-decap-prs.yml triad", () => {
    expect(isDecapShaped(pr({ ref: `${DECAP_BRANCH_PREFIX}posts/x` }), DECAP_BRANCH_PREFIX)).toBe(true);
    expect(isDecapShaped(pr({ body: DECAP_BODY_MARKER }), DECAP_BRANCH_PREFIX)).toBe(true);
    expect(isDecapShaped(pr({ labels: [{ name: "decap-cms/pending_review" }] }), DECAP_BRANCH_PREFIX)).toBe(true);
    expect(isDecapShaped(pr({ ref: "claude/x", body: "" }), DECAP_BRANCH_PREFIX)).toBe(false);
  });
});

test.describe("content-pr-guard unit — draft label decision", () => {
  const seam = [
    "- name: header",
    "  files:",
    '    - file: "_data/header.yml"',
    '    - file: pages/settings.yml',
    "- name: experience",
    '  folder: "_experience"',
  ].join("\n");

  test("seamContentFiles extracts file: values, unquoted, no slash added", () => {
    expect(seamContentFiles(null)).toEqual([]);
    expect(seamContentFiles("")).toEqual([]);
    expect(seamContentFiles(seam)).toEqual(["_data/header.yml", "pages/settings.yml"]);
  });

  test("isContentPath classifies content versus code and instruction files", () => {
    const yes = ["_posts/a.md", "_experience/a.md", "_data/header.yml", "_brandnew/x.md", "_drafts/x.md", "assets/images/uploads/p.png"];
    const no = [
      "_includes/x.html", "_layouts/x.html", "_sass/x.scss", "_config.yml", "CLAUDE.md",
      "AGENTS.md", "docs/a.md", "scripts/x.js", ".github/workflows/x.yml", "assets/css/x.css",
    ];
    for (const f of yes) expect(isContentPath(f), f).toBe(true);
    for (const f of no) expect(isContentPath(f), f).toBe(false);
  });

  test("isContentPath honors seam file paths outside underscore dirs", () => {
    expect(isContentPath("config/site.yml")).toBe(false);
    expect(isContentPath("config/site.yml", { seamYamlText: 'file: "config/site.yml"' })).toBe(true);
    expect(isContentPath("pages/settings.yml", { seamYamlText: seam })).toBe(true);
    expect(isContentPath("extra/a.md", { extraContentDirs: ["extra/"] })).toBe(true);
  });

  for (const [title, ref, changedFiles, labeled] of [
    ["shouldApplyDraftLabel: instruction-only non-Decap PR gets no label", "claude/x", ["CLAUDE.md", "AGENTS.md"], false],
    ["shouldApplyDraftLabel: agent content PR on a non-Decap branch is labeled", "claude/x", ["_posts/x.md"], true],
    ["shouldApplyDraftLabel: Decap-shaped PR is labeled even with no content files", "cms/posts/x", [], true],
    ["shouldApplyDraftLabel: dependabot Gemfile.lock PR gets no label", "dependabot/bundler/x", ["Gemfile.lock"], false],
  ]) {
    test(title, () => {
      expect(shouldApplyDraftLabel({ pr: pr({ ref }), changedFiles, decapBranchPrefix: DECAP_BRANCH_PREFIX })).toBe(labeled);
    });
  }
});

test.describe("content-pr-guard wiring — cms-editorial-workflow.yml", () => {
  const raw = readWorkflow("cms-editorial-workflow.yml");
  const parsed = parseYaml(raw);
  const validateContent = () => jobs(raw).find((j) => j.name === "validate-content");
  const steps = () => validateContent().value.steps || [];

  test("workflow_call declares platform_repo/platform_ref with the expected defaults", () => {
    const inputs = parsed.on.workflow_call.inputs;
    expect(inputs).toBeTruthy();
    expect(inputs.platform_repo.type).toBe("string");
    expect(inputs.platform_repo.default).toBe("Adam-S-Daniel/cms-platform");
    expect(inputs.platform_ref.type).toBe("string");
    expect(inputs.platform_ref.default).toBe("main");
  });

  test("validate-content has NO concurrency key (#1815 invariant)", () => {
    const job = validateContent();
    expect(job).toBeTruthy();
    expect(Object.prototype.hasOwnProperty.call(job.value, "concurrency")).toBe(false);
  });

  test("validate-content checks out the platform module into .cms-platform", () => {
    const step = steps().find((s) => s.with && s.with.repository === "${{ inputs.platform_repo }}");
    expect(step).toBeTruthy();
    expect(step.with.ref).toBe("${{ inputs.platform_ref }}");
    expect(step.with.path).toBe(".cms-platform");
  });

  test("validate-content has a github-script step requiring content-pr-guard.js and cms-fixture-pr.js", () => {
    const step = steps().find(
      (s) =>
        s.uses &&
        s.uses.startsWith("actions/github-script@") &&
        s.with &&
        typeof s.with.script === "string" &&
        s.with.script.includes("content-pr-guard.js"),
    );
    expect(step).toBeTruthy();
    expect(step.with.script).toContain("cms-fixture-pr.js");
    expect(step.with.script).toContain("evaluateContentGuard");
  });

  test("Apply draft label step requires content-pr-guard.js and calls shouldApplyDraftLabel", () => {
    // Locate the step by its name via the YAML parser, then inspect its script
    // with an AST: a call node, not a substring, so a comment cannot satisfy it.
    const step = steps().find((s) => s.name === "Apply draft label on new PR");
    expect(step).toBeTruthy();
    const block = githubScriptBlocks(raw).find((b) => b.script === step.with.script);
    expect(block).toBeTruthy();
    // Wrapped in an async function: github-script bodies use top-level await/return.
    const ast = parseJs(`(async () => {\n${block.script}\n})`);
    expect(subtreeHasCall(ast, ({ name, args }) => name === "shouldApplyDraftLabel" && args.length === 1)).toBe(true);
    expect(
      subtreeHasCall(
        ast,
        ({ name, args }) =>
          name === "require" &&
          args.some(
            (a) =>
              a.type === "CallExpression" &&
              a.arguments.some((x) => x.type === "Literal" && x.value === "content-pr-guard.js"),
          ),
      ),
    ).toBe(true);
    // The decision must come before the first label write (AST positions).
    const starts = (pred) => {
      const out = [];
      subtreeHasCall(ast, (c) => {
        if (pred(c)) out.push(c.node.start);
        return false;
      });
      return out;
    };
    const decide = starts(({ name }) => name === "shouldApplyDraftLabel");
    const writes = starts(({ tail }) => tail === "createLabel" || tail === "addLabels");
    expect(decide.length).toBe(1);
    expect(writes.length).toBeGreaterThan(0);
    expect(decide[0]).toBeLessThan(Math.min(...writes));
  });

  test("the guard's action pins are byte-identical to the rest of the file", () => {
    // Every step `uses:` in every job, from the parsed YAML (not a line scan).
    const uses = Object.values(parsed.jobs || {}).flatMap((j) => (j.steps || []).map((s) => String(s.uses || "")));
    const pins = (action) => new Set(uses.filter((u) => u.startsWith(`actions/${action}@`)));
    expect(pins("checkout").size).toBe(1);
    expect(pins("github-script").size).toBe(1);
  });

  test("the raw workflow text does not hardcode the override label literal", () => {
    // The label name comes from scripts/content-pr-guard.js (the destructured
    // OVERRIDE_LABEL), never re-typed, so the two can never drift.
    expect(raw).not.toContain("content-guard/override");
  });
});

test.describe("content-pr-guard wiring — example caller", () => {
  test("examples/site pins platform_ref to match its uses: ref", () => {
    const callerPath = path.resolve(__dirname, "..", "examples", "site", ".github", "workflows", "cms-editorial-workflow.yml");
    const job = parseYaml(fs.readFileSync(callerPath, "utf8")).jobs.editorial;
    const usesMatch = job.uses.match(/@([^@]+)$/);
    expect(usesMatch).toBeTruthy();
    expect(job.with).toBeTruthy();
    expect(job.with.platform_ref).toBe(usesMatch[1]);
  });
});

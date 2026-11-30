// @lane: local — pure-fs lint of workflow YAML; no browser, no network
/*
 * THE INVARIANT: a `${{ … }}` expression must never be expanded into text
 * that is later PARSED as code — neither a `run:` shell body nor an
 * `actions/github-script` `with.script` JS body.
 *
 * WHY IT IS A SUBSTITUTION SINK, NOT A VARIABLE. The runner expands
 * `${{ … }}` into the command TEXT before bash (or the github-script eval)
 * sees it, so the value is source, not data. Measured: a `base.ref` of
 * `evil$(id -un)x` interpolated into
 *
 *     git fetch --no-tags origin "${{ github.event.pull_request.base.ref }}"
 *
 * renders as `git fetch --no-tags origin "evil$(id -un)x"` and bash runs
 * the `$(id -un)` — INSIDE the double quotes. Binding the value through
 * `env:` and writing `"$BASE_REF"` leaves the command text byte-identical
 * whatever the value is, which is why `env:` (shell) / `process.env`
 * (github-script) is the fix and this lint has no "quote it harder" escape.
 *
 * `git check-ref-format` accepts `$( )`, backticks, `;`, `|`, `&` in a
 * branch name, and `${IFS}` substitutes for the rejected space. A PR
 * `number` and a `head.sha` cannot carry a metacharacter, so those sinks are
 * hygiene rather than a live hole — but they look identical to the dangerous
 * shape at review time and are one `env:` line from safe. Hence: default-deny
 * on the SHAPE.
 *
 * ── ARM 1 — `run:` bodies ────────────────────────────────────────────
 * Red on any interpolation that REFERENCES `github.event`, `github.head_ref`
 * or `github.base_ref` (the attacker-authored free strings) in ANY spelling,
 * plus `env.*` and `matrix.*` (the LAUNDERING contexts; see UNSAFE_ROOTS).
 * The matcher lexes expression PATHS rather than testing expression text
 * (`contextPaths`). `github.event_name` is a closed runner-set enum in use
 * today (repo-settings-audit.yml, secrets-scan.yml, the loop workflows) and
 * stays unflagged by segment-wise comparison, not by a trailing dot.
 *
 * ── WHERE THE GUARANTEE ENDS — READ THIS BEFORE TRUSTING ARM 1 ───────
 * ARM 1 MATCHES A ROOT **NAME SET**, NOT DATAFLOW, and is not going to do
 * dataflow. Four adversarial rounds made WHERE the expression sits (parsed
 * bodies), HOW it is spelled (lexed segments) and WHERE it ends (a lexed
 * occurrence boundary) general by construction. THE ROOT SET IS THE ONE AXIS
 * THAT REMAINS AN APPROXIMATION: **a dangerous value laundered through a root
 * outside the set will not be caught here.** Deliberately outside it are
 * `github.run_id` and `github.repository` (runner-set), `needs.*`,
 * `inputs.*` and `steps.*.outputs.*` — NOT because those are inherently safe
 * (`e2e/select-specs.js` does `specs.add(f)` on a changed FILE NAME), but
 * because each current site was traced to a closed value space (see
 * docs/CI-INVARIANTS.md, "Workflow interpolation sinks"). `steps.*.outputs.*`
 * keeps its own coverage in deploy-preview-cms-slug.test.js, which this lint
 * does NOT subsume. Do not delete that guard. `env`/`matrix` were added and
 * those five were not as a COST call: the two have zero live sites. A new
 * site under any of the five owes the trace again — this lint will not ask.
 *
 * ── ARM 2 — `actions/github-script` `with.script` bodies ─────────────
 * Red on ANY interpolation. Every dynamic value is reachable through
 * `process.env` or `context`, which is how 18 of the repo's 20 github-script
 * steps (and all composite actions) read theirs, so this arm has no allowlist.
 *
 * SCOPE. Only `run:` and `with.script` bodies. `if:`, `env:` and every other
 * `with:` key are runner-EXPRESSION contexts (the value never becomes code):
 * binding there is the fix, and scanning them would make it un-expressible.
 *
 * WAIVER. An occurrence is permitted only when `# injection-allow: <reason>`
 * sits on its own source line or the line immediately above, matched against
 * ABSOLUTE FILE lines: a one-line plain `run:` scalar puts its interpolation
 * at body offset 0, so a body-relative "line above" cannot see a comment
 * above the `run:` key and the waiver silently failed to apply (measured).
 * An `env:` binding read back as `"$NAME"` needs no waiver; read back as
 * `"${{ env.NAME }}"` it is the sink again with an extra hop, and arm 1 flags
 * it — `$` vs `${{` is the whole fix. (An earlier wording said a binding
 * needs no waiver full stop; that was FALSE whenever the body read it back,
 * and the shape it blessed passed both gates at exit 0.)
 */
const fs = require("node:fs");
const path = require("node:path");
const { test, expect } = require("./base");
const { listWorkflows, runScripts, githubScriptBlocks } = require("./workflow-yaml-utils");

const { ANY, interpolations, contextPaths } = require("./gha-expression-lexer");

// The attacker-authored free strings, as folded segment paths, plus the two
// LAUNDERING contexts.
//
// `env` is here because the fix is the `env:` KEY, not the `env` CONTEXT:
// binding `BASE: ${{ …base.ref }}` and reading `${{ env.BASE }}` re-opens the
// identical sink. Measured in `visual-regression.yml`'s `Fetch base ref`, its
// `run:` respelled as `git fetch --no-tags origin "${{ env.BASE }}"`: this
// lint exit 0 (`hits: []`) and actionlint v1.7.7 exit 0. ACTIONLINT IS NO
// BACKSTOP: in that same step `run: … "${{ …pull_request.title }}"` exits 1
// (*potentially untrusted*), while `env: {T: ${{ …title }}}` + `run: …
// "${{ env.T }}"` exits 0 — it has no dataflow rule, so one `env:` hop
// launders a value straight off its own list.
//
// `matrix` is the same shape: a DYNAMIC matrix (`fromJSON(needs.x.outputs.y)`)
// can carry anything. Included because it costs nothing, not because a sink
// exists.
//
// COST, MEASURED ON THE TREE: 42 files, 149 code bodies, 21 interpolations;
// root heads `github.event_name` x2, `github.repository` x2, `github.run_id`
// x2, `inputs.*` x7, `needs.generate` x4, `steps.*` x5 — ZERO `env.*` and ZERO
// `matrix.*`. Both appear elsewhere (`e2e-tests.yml`'s `PW_PROJECT:
// ${{ matrix.project }}`, `repo-settings-apply.yml`'s `OWNER:
// ${{ matrix.owner }}`) only in `env:` / `with:` / `name:` keys this lint does
// not scan. Every `env.` inside a code body is JavaScript `process.env.X`,
// which never enters a `${{ }}` span.
const UNSAFE_ROOTS = [
  ["github", "event"],
  ["github", "head_ref"],
  ["github", "base_ref"],
  ["env"],
  ["matrix"],
];

// A path is unsafe when it sits on the same branch as an unsafe root, in
// EITHER direction. Descendant: `github.event.pull_request.base.ref`.
// Ancestor: `toJSON(github.event)`, `toJSON(github)` and a bare `${{ github }}`
// serialise the whole attacker payload into the body. The text regex's
// trailing dot missed all three (measured: `${{ toJSON(github.event) }}`
// passed it at exit 0, and actionlint reports nothing for it either).
//
// Comparison is SEGMENT-WISE, which keeps the `github.event_name` carve-out
// structural: `event_name` is not the segment `event` in ANY spelling
// (`github['event_name']`, `GITHUB.EVENT_NAME`).
function onUnsafeBranch(path) {
  return UNSAFE_ROOTS.some((root) => {
    const shared = Math.min(path.length, root.length);
    for (let i = 0; i < shared; i += 1) {
      if (path[i] !== root[i] && path[i] !== ANY) return false;
    }
    return true;
  });
}

function runUnsafe(interpolation) {
  return contextPaths(interpolation).some(onUnsafeBranch);
}

// A bare `# injection-allow:` with no reason after it does not count.
const WAIVER = /#\s*injection-allow:\s*\S/;

function isWaived(fileLines, absLine) {
  return WAIVER.test(fileLines[absLine - 1] || "") || WAIVER.test(fileLines[absLine - 2] || "");
}

// `blocks` are {script, line} pairs where `line` is the 1-based FILE line of
// the body's first line, so `block.line` plus the newlines before a match is
// its absolute line — the anchor for the waiver window and the message.
//
// SCANNED OVER THE WHOLE PARSED BODY, NEVER LINE BY LINE. A `${{ … }}` may
// straddle a source line break and the runner substitutes it as ONE
// expression, but a per-line scan matches neither half. Measured: `base.ref`
// reinstated into visual-regression.yml's `Fetch base ref` as
//
//     run: |
//       git fetch --no-tags origin "${{
//         github.event.pull_request.base.ref
//       }}"
//
// passed the per-line form of this lint AND actionlint, both exit 0. `abs`
// anchors to the line the `${{` OPENS on, the strict direction for the
// waiver: a marker above the CLOSING `}}` grants nothing.
//
// An occurrence the boundary lexer could not read is unsafe on its own
// account (see `interpolations`); a waiver still applies to it.
function scan(blocks, fileLines, isUnsafe, kind) {
  const hits = [];
  for (const block of blocks) {
    const body = block.script;
    for (const occ of interpolations(body)) {
      if (!occ.unreadable && !isUnsafe(occ.text)) continue;
      const abs = block.line + body.slice(0, occ.index).split("\n").length - 1;
      if (isWaived(fileLines, abs)) continue;
      hits.push(`line ${abs} (${kind}): ${occ.text.replace(/\s+/g, " ").trim()}`);
    }
  }
  return hits;
}

// Both arms over one workflow's text → the sorted offender list. The
// per-file assertion and the regression canary BOTH go through here, so the
// canary exercises the shipped detector, not a copy that could drift.
function offenders(yaml) {
  const fileLines = yaml.split("\n");
  return [
    ...scan(runScripts(yaml), fileLines, runUnsafe, "run:"),
    ...scan(githubScriptBlocks(yaml), fileLines, () => true, "with.script"),
  ].sort();
}

const HOWTO =
  "Bind the value through `env:` on the step (or its job) and read it as " +
  '`"$NAME"` in a run: body, or `process.env.NAME` in a github-script body — ' +
  "the command/JS text then stays byte-identical whatever the value is. " +
  "When binding is genuinely impossible, waive the line with a trailing (or " +
  "preceding) `# injection-allow: <reason>` comment.";

test.describe("workflow interpolation sinks are env-bound", () => {
  // One test per FILE, not per offender: per-offender emits ZERO tests once
  // the tree is clean, and Playwright exits 1 on "No tests found" (measured).
  for (const file of listWorkflows()) {
    const base = path.basename(file);
    const hits = offenders(fs.readFileSync(file, "utf8"));

    test(`no expression is substituted into a code body (${base})`, () => {
      expect(
        hits,
        `${base} expands a \${{ }} expression into text that is then PARSED as ` +
          `code — a run: shell body or an actions/github-script with.script JS ` +
          `body. The runner substitutes the value before bash/eval parses, so the ` +
          `value becomes SOURCE, not data. ${HOWTO}`,
      ).toEqual([]);
    });
  }
});

// ── PERMANENT REGRESSION CANARY — the evasion axes ───────────────────
//
// Synthetic workflow text driven through `offenders()`. Each axis below let
// the SAME live, charset-injectable `base.ref` sink in visual-regression.yml's
// `Fetch base ref` step through BOTH this lint and actionlint at exit 0:
//
//   1. WHERE the expression sits: a `${{ }}` split across a line break.
//      Reverting `scan()` to iterate body lines turns those cases green.
//   2. HOW it is SPELLED: index syntax, mixed dot-and-index, whitespace and
//      CASE are runtime-identical spellings the `/github\.event\./` regex
//      missed. Reverting `runUnsafe` to that regex turns them green.
//   3. WHERE it ENDS: a `}}` inside a single-quoted literal is DATA, so the
//      non-greedy `/\$\{\{[\s\S]*?\}\}/g` cut the span short. Reverting
//      `interpolations()` to that regex turns those cases green.
//   4. THE ROOT: `env`/`matrix` read back as an expression.
//
// The axes COMPOSE, which is the argument for parsed bodies and lexed
// boundaries and segments over enumerating spellings: each enumeration lost
// to the next spelling (the case form beat a draft closing only the three
// spellings named in review — measured; the literal-brace form survived the
// round that closed every spelling).
//
// The CONTROL cases carry as much weight as the red ones: they must stay
// SILENT, or the canary would pass on a detector that flagged everything.
function wf(stepLines) {
  return ["on: push", "jobs:", "  j:", "    runs-on: ubuntu-latest", "    steps:"]
    .concat(stepLines.map((l) => "      " + l))
    .join("\n");
}
// One step whose `run: |` body is `lines`; its first body line is file line 8.
const runStep = (...lines) => wf(["- name: s", "  run: |", ...lines.map((l) => "    " + l)]);

const CANARY = [
  {
    name: "a run: expression split across source lines is caught",
    yaml: runStep('git fetch --no-tags origin "${{', "  github.event.pull_request.base.ref", '}}"'),
    hits: ["line 8 (run:): ${{ github.event.pull_request.base.ref }}"],
  },
  {
    name: "a with.script expression split across source lines is caught",
    yaml: wf([
      "- name: split script",
      "  uses: actions/github-script@v7",
      "  with:",
      "    script: |",
      '      core.info("${{',
      "        github.event.pull_request.title",
      '      }}")',
    ]),
    hits: ["line 10 (with.script): ${{ github.event.pull_request.title }}"],
  },
  {
    // A folded scalar rejoins the split with SPACES rather than newlines.
    name: "a split expression in a FOLDED (>) scalar is caught",
    yaml: wf([
      "- name: folded",
      "  run: >",
      '    git fetch --no-tags origin "${{',
      "    github.event.pull_request.base.ref",
      '    }}"',
    ]),
    hits: ["line 8 (run:): ${{ github.event.pull_request.base.ref }}"],
  },
  {
    // CONTROL. `env:` is a runner-expression context, never scanned.
    name: "an env-bound value is silent",
    yaml: wf([
      "- name: bound",
      "  env:",
      "    BASE: ${{ github.event.pull_request.base.ref }}",
      '  run: git fetch --no-tags origin "$BASE"',
    ]),
    hits: [],
  },
  {
    // CONTROL. The waiver window anchors to the line the `${{` OPENS on.
    name: "a waiver above the OPENING line still grants",
    yaml: runStep("# injection-allow: measured closed value space", 'echo "${{', "  github.event.pull_request.base.ref", '}}"'),
    hits: [],
  },
  {
    // …and an interior line of the split span (above the closing `}}`)
    // grants nothing, so splitting buys no waiver.
    name: "a waiver above the CLOSING brace grants nothing",
    yaml: runStep('echo "${{', "  github.event.pull_request.base.ref", "# injection-allow: interior line", '}}"'),
    hits: ["line 8 (run:): ${{ github.event.pull_request.base.ref # injection-allow: interior line }}"],
  },
  {
    // A comment cannot span lines and WAIVER is matched per raw line, so
    // half a marker grants nothing.
    name: "a waiver marker split across two lines grants nothing",
    yaml: runStep("# injection-", "# allow: marker split across lines", 'echo "${{ github.head_ref }}"'),
    hits: ["line 10 (run:): ${{ github.head_ref }}"],
  },
  {
    // Index syntax is documented as interchangeable with dereference. This
    // exact body, in the real `Fetch base ref` step, passed both this lint
    // and actionlint at exit 0 before the lexer.
    name: "an INDEX-syntax reference is caught",
    yaml: runStep("git fetch --no-tags origin \"${{ github['event']['pull_request']['base']['ref'] }}\""),
    hits: ["line 8 (run:): ${{ github['event']['pull_request']['base']['ref'] }}"],
  },
  {
    name: "a MIXED dot-and-index reference is caught",
    yaml: runStep("git fetch --no-tags origin \"${{ github.event['pull_request'].base['ref'] }}\""),
    hits: ["line 8 (run:): ${{ github.event['pull_request'].base['ref'] }}"],
  },
  {
    // Axes 1 and 2 COMPOSE: index syntax straddling a line break.
    name: "an index reference SPLIT across source lines is caught",
    yaml: runStep('git fetch --no-tags origin "${{ github[', "  'event']['pull_request']['base'][", "  'ref'] }}\""),
    hits: ["line 8 (run:): ${{ github[ 'event']['pull_request']['base'][ 'ref'] }}"],
  },
  {
    name: "a SPACED dot reference is caught",
    yaml: runStep('echo "${{ github . event . pull_request . base . ref }}"'),
    hits: ["line 8 (run:): ${{ github . event . pull_request . base . ref }}"],
  },
  {
    // TABS are whitespace too, so `/ /` would not have been enough.
    name: "a TAB-separated reference is caught",
    yaml: runStep('echo "${{ github\t.\tevent\t.\tpull_request\t.\tbase\t.\tref }}"'),
    hits: ["line 8 (run:): ${{ github . event . pull_request . base . ref }}"],
  },
  {
    // THE FOURTH SPELLING. Names are case-insensitive (actionlint resolves
    // this to `github.event.pull_request.base.ref`), and a fix closing only
    // index/mixed/spaced still passed it (measured). Hence folding segments.
    name: "a CASE-VARIED reference is caught",
    yaml: runStep('echo "${{ GitHub.Event.Pull_Request.Base.Ref }}"'),
    hits: ["line 8 (run:): ${{ GitHub.Event.Pull_Request.Base.Ref }}"],
  },
  {
    // Case folds index literals too; this reaches `github.base_ref`.
    name: "a case-varied INDEX reference is caught",
    yaml: runStep("echo \"${{ GITHUB['Event'].BASE_REF }}\""),
    hits: ["line 8 (run:): ${{ GITHUB['Event'].BASE_REF }}"],
  },
  {
    // An UNRESOLVABLE segment: default-deny treats it as the unsafe one.
    name: "a DYNAMIC index segment is caught",
    yaml: runStep("echo \"${{ github[inputs.key]['pull_request']['base']['ref'] }}\""),
    hits: ["line 8 (run:): ${{ github[inputs.key]['pull_request']['base']['ref'] }}"],
  },
  {
    // `format('{0}',…)` is the readiest way to spell a name without writing it.
    name: "a function-computed index segment is caught",
    yaml: runStep("echo \"${{ github[format('{0}', 'event')].pull_request.base.ref }}\""),
    hits: ["line 8 (run:): ${{ github[format('{0}', 'event')].pull_request.base.ref }}"],
  },
  {
    // A star LATE in the path leaves `github.event.` standing, so the old
    // regex caught it by accident; a star AT `event` erased the only thing
    // that regex could see (measured — old matcher green). Both pinned.
    name: "a STAR filter segment is caught at any position",
    yaml: runStep('echo "${{ github.*.pull_request.base.ref }}"', 'echo "${{ github.event.pull_request.*.ref }}"'),
    hits: [
      "line 8 (run:): ${{ github.*.pull_request.base.ref }}",
      "line 9 (run:): ${{ github.event.pull_request.*.ref }}",
    ],
  },
  {
    // An UNTERMINATED index literal must fall through to `ANY`, never
    // resolve: `endOfString` used to return end-of-input for an unclosed
    // quote, so `github['ev` resolved to the segment `"ev }"` and was called
    // safe; hence the -1 sentinel. The FIRST line is the witness (unclosed
    // QUOTE); the second is coverage only (just the `]` is missing).
    //
    // Since `interpolations()` lexes boundaries with the same `endOfString`,
    // the boundary lexer convicts any span it cannot terminate, so the
    // sentinel is witnessed by SPAN EXTENT, not verdict: reverting it to
    // `return k` merges both lines into one occurrence (measured: the hits
    // become `${{ github['ev }}" echo "${{ github['event' }}"`).
    name: "an unterminated index literal is caught, not resolved",
    yaml: runStep("echo \"${{ github['ev }}\"", "echo \"${{ github['event' }}\""),
    hits: ["line 8 (run:): ${{ github['ev }}", "line 9 (run:): ${{ github['event' }}"],
  },
  {
    // Parenthesised grouping: the lexer stops the path at `)`, so the
    // ANCESTOR half of the branch rule catches it. Pinned so a future
    // "tighten the ancestor rule" cannot quietly reopen it.
    name: "a PARENTHESISED root reference is caught",
    yaml: runStep('echo "${{ (github).event.pull_request.base.ref }}"'),
    hits: ["line 8 (run:): ${{ (github).event.pull_request.base.ref }}"],
  },
  {
    // DELIBERATE WIDENING. The two `toJSON` forms pass actionlint at exit 0;
    // a bare `${{ github }}` is rejected at exit 1 (*object, array, and null
    // values should not be evaluated in template*) — all three measured.
    name: "toJSON of the event object, and a bare github, are caught",
    yaml: runStep('echo "${{ toJSON(github.event) }}"', "echo \"${{ toJSON(github['event']) }}\"", 'echo "${{ github }}"'),
    hits: [
      "line 10 (run:): ${{ github }}",
      "line 8 (run:): ${{ toJSON(github.event) }}",
      "line 9 (run:): ${{ toJSON(github['event']) }}",
    ],
  },
  {
    // CONTROL. `github.event_name` is live in repo-settings-audit.yml and
    // secrets-scan.yml; a matcher rewriting `['x']` to `.x` and
    // substring-testing `github.event` would flag all three and red them.
    name: "github.event_name stays silent in every spelling",
    yaml: runStep('echo "${{ github.event_name }}"', "echo \"${{ github['event_name'] }}\"", 'echo "${{ GITHUB . EVENT_NAME }}"'),
    hits: [],
  },
  {
    // CONTROL. A path inside a string LITERAL references nothing.
    name: "a path inside a string literal is silent",
    yaml: runStep("echo \"${{ inputs.q == 'github.event.pull_request.base.ref' }}\""),
    hits: [],
  },
  {
    // CONTROL for the ANCESTOR half: it must not spill onto `github`'s
    // runner-set siblings. The third line is the HYPHEN witness: if
    // `NAME_CHAR` loses `-`, `base_ref-ish` lexes as `base_ref`, a FALSE
    // POSITIVE. actionlint agrees `github.event-name` is one token and
    // rejects `github.run_number - 1` as a lex error. The live
    // `visually-different` line (visual-regression.yml) is coverage only:
    // it stays green either way (measured).
    name: "runner-set github members and hyphenated names are silent",
    yaml: runStep(
      'echo "${{ github.repository }} ${{ github.run_id }}"',
      'echo "${{ needs.generate.outputs.visually-different }}"',
      'echo "${{ github.base_ref-ish }} ${{ github.event-name }}"',
    ),
    hits: [],
  },
  {
    // Two occurrences must not merge into the span between them.
    name: "two interpolations on one line stay two hits",
    yaml: runStep('echo "${{ github.head_ref }}" "${{ github.base_ref }}"'),
    hits: ["line 8 (run:): ${{ github.base_ref }}", "line 8 (run:): ${{ github.head_ref }}"],
  },
  {
    // AXIS 3. A literal brace written FIRST hid everything after it from the
    // non-greedy regex; all three passed this lint AND actionlint at exit 0,
    // the first reinstated verbatim into `Fetch base ref` (measured).
    name: "a literal }} inside the expression does not end it",
    yaml: runStep(
      "git fetch --no-tags origin \"${{ '}}' != '' && github.event.pull_request.base.ref }}\"",
      "echo \"${{ format('{1}', '}}', github.event.pull_request.base.ref) }}\"",
      "echo \"${{ '}}' == '' && 'x' || github.event.pull_request.base.ref }}\"",
    ),
    hits: [
      "line 10 (run:): ${{ '}}' == '' && 'x' || github.event.pull_request.base.ref }}",
      "line 8 (run:): ${{ '}}' != '' && github.event.pull_request.base.ref }}",
      "line 9 (run:): ${{ format('{1}', '}}', github.event.pull_request.base.ref) }}",
    ],
  },
  {
    // `''` is the grammar's ONLY escape; `endOfString` consumes the pair.
    name: "an escaped quote inside the literal does not end it",
    yaml: runStep("echo \"${{ 'it''s }}' != '' && github.event.pull_request.base.ref }}\""),
    hits: ["line 8 (run:): ${{ 'it''s }}' != '' && github.event.pull_request.base.ref }}"],
  },
  {
    // Axes 1 and 3 compose.
    name: "a literal }} in an expression SPLIT across lines is caught",
    yaml: runStep("git fetch --no-tags origin \"${{ '}}' != '' &&", "  github.event.pull_request.base.ref }}\""),
    hits: ["line 8 (run:): ${{ '}}' != '' && github.event.pull_request.base.ref }}"],
  },
  {
    // DEFAULT-DENY AT THE BOUNDARY, enforced by `interpolations()`: NEITHER
    // line references attacker context. Line 1's literal never closes; line
    // 2's span never reaches `}}` (the old regex emitted NO occurrence). Not
    // a false positive on a parsing workflow: actionlint rejects both at
    // exit 1 (measured).
    name: "a span the boundary lexer cannot read is flagged, not skipped",
    yaml: runStep("echo \"${{ 'x }}\"", 'echo "${{ github.repository"'),
    hits: ["line 8 (run:): ${{ 'x }}", 'line 9 (run:): ${{ github.repository"'],
  },
  {
    // Occurrence SEPARATION under the lexer:
    //   L8  a self-contained `${{ '}}' }}` must not swallow its neighbour.
    //       COVERAGE ONLY — green under the old regex too (measured).
    //   L9  the literal brace in the SECOND span: the regex truncated it to
    //       `${{ 'a}}`, losing `github.base_ref` ENTIRELY — the WITNESS.
    //   L10 a `${{` INSIDE a literal opens nothing; resuming at `open + 3`
    //       instead of the span END FALSE-POSITIVES on `base.ref` (measured).
    name: "adjacent spans separate, and a quoted ${{ opens nothing",
    yaml: runStep(
      "echo \"${{ '}}' }}\" \"${{ github.head_ref }}\"",
      "echo \"${{ '}}' }}\" \"${{ 'a}}b' != '' && github.base_ref }}\"",
      "echo \"${{ '${{ github.event.pull_request.base.ref' }}\"",
    ),
    hits: ["line 8 (run:): ${{ github.head_ref }}", "line 9 (run:): ${{ 'a}}b' != '' && github.base_ref }}"],
  },
  {
    // CONTROL for axis 3: a `}}` inside a literal (line 3: a `format()`
    // escape) before runner-set context must stay SILENT (all three pass
    // actionlint at exit 0 — measured). It fails only if the boundary lexer
    // is widened into flagging any span containing a quote.
    name: "a literal }} in front of a safe reference is silent",
    yaml: runStep(
      "echo \"${{ '}}' != '' && github.repository }}\"",
      "echo \"${{ '}}' != '' && github.event_name }}\"",
      "echo \"${{ format('{0}}}{1}', github.run_id, github.event_name) }}\"",
    ),
    hits: [],
  },
  {
    // AXIS 4, THE ROOT (the one approximation; see the header). Measured: this
    // shape in `Fetch base ref` passed this lint AND actionlint at exit 0,
    // and actionlint stayed silent with `pull_request.title` bound instead
    // (direct: exit 1; one `env:` hop: exit 0).
    name: "an env- or matrix-bound value read BACK as an expression is caught",
    yaml: wf([
      "- name: rebound",
      "  env:",
      "    BASE: ${{ github.event.pull_request.base.ref }}",
      "  run: |",
      '    git fetch --no-tags origin "${{ env.BASE }}"',
      '    npx playwright test --project="${{ matrix.project }}"',
    ]),
    hits: ["line 10 (run:): ${{ env.BASE }}", "line 11 (run:): ${{ matrix.project }}"],
  },
  {
    // CONTROL for axis 4, keeping the FIX EXPRESSIBLE: the sanctioned shell
    // read stays silent, and the match is SEGMENT-WISE (`environment`,
    // `matrixed` are not `env` / `matrix`).
    name: "the env: KEY and env-lookalike segments stay silent",
    yaml: wf([
      "- name: bound properly",
      "  env:",
      "    BASE: ${{ github.event.pull_request.base.ref }}",
      "  run: |",
      '    git fetch --no-tags origin "$BASE"',
      '    echo "${{ needs.environment.outputs.name }}"',
      '    echo "${{ steps.matrixed.outputs.v }}"',
    ]),
    hits: [],
  },
  {
    // THE LAST BOUNDARY RESIDUAL. Each span ends at a `}}` inside a construct
    // the lexer does NOT model (double quotes, backticks, a nested `${{`), so
    // it came back SHORT and was skipped before `LEXABLE`. All three are
    // actionlint lex errors, an EXTERNAL dependency on a tool this file proves
    // is no backstop, so the character is convicted here.
    name: "a span stopped by an unlexable character is flagged, not skipped",
    yaml: runStep(
      'echo "${{ "}}" && github.event.pull_request.base.ref }}"',
      "echo \"${{ `}}` && github.event.pull_request.base.ref }}\"",
      'echo "${{ ${{ github.head_ref }} }}"',
    ),
    hits: ["line 10 (run:): ${{ ${{ github.head_ref }}", 'line 8 (run:): ${{ "}}', "line 9 (run:): ${{ `}}"],
  },
];

test.describe("the detector reads parsed bodies and lexed paths", () => {
  for (const c of CANARY) {
    test(c.name, () => {
      expect(
        offenders(c.yaml),
        `${c.name} — a \${{ }} may straddle a source line break, and ONE ` +
          `context reference has many runtime-identical spellings (index, ` +
          `mixed, spaced, tabbed, case-varied, dynamic). The runner resolves ` +
          `them all to the same value, so scanning the PARSED body (where the ` +
          `span is contiguous) and comparing LEXED, case-folded path SEGMENTS ` +
          `(where the spellings converge) is what makes the sink visible. A ` +
          `per-line scan, or any regex over expression text, is a silent hole ` +
          `— not a style choice.`,
      ).toEqual(c.hits);
    });
  }
});

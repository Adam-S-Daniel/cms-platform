// @lane: local — pure-fs lint of the platform-bump reusable workflow.
//
// Locks the two halves of issue #13 so the automated down-sync can't regress
// to a state that either (a) can't push or (b) produces a PR that fails the
// single-version pin-consistency guard (#29):
//
//   1. PUSH AUTH — the bump rewrites `.github/workflows/*` (the `uses:@` pins +
//      `platform_ref:` inputs), so the push needs `workflows` permission. The
//      default Actions GITHUB_TOKEN's App lacks it, so the checkout MUST use the
//      App installation token as the persisted push credential (the
//      `secrets.gh_token` PAT fallback was removed in v0.1.103).
//      Without it: "refusing to allow a GitHub App to ... update workflow ...
//      without 'workflows' permission" → the whole bump fails.
//   2. ATOMIC BUMP — the bump must move EVERY pinned reference in one PR, not
//      just `platform_ref:`: the `uses:@<tag>` pins, the `cms-platform-theme`
//      Gemfile `tag:`, and `Gemfile.lock` (`tag:` + git `revision:`). A
//      `platform_ref:`-only PR fails pin-consistency until Dependabot's piecemeal
//      PRs land. So the run script must resolve the release COMMIT sha and
//      rewrite the Gemfile / Gemfile.lock revision too.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { test, expect } = require("./base");
const { readWorkflow, parseYaml } = require("./workflow-yaml-utils");

const wf = parseYaml(readWorkflow("platform-bump.yml"));
const steps = wf.jobs.bump.steps;
const checkout = steps.find((s) => typeof s.uses === "string" && /actions\/checkout/.test(s.uses));
// The bump step, by `id: bump`: since #238 the App-token mint step ahead of it
// reads /releases/latest too, so content no longer identifies it. It calls
// `gh api repos/$PLATFORM/releases/latest` (cms-platform#244), NOT
// `gh release view` (locked below to stay gone).
const runStep = steps.find((s) => s.id === "bump");

// Drop full-line `#` comments before checking that a call does NOT reappear:
// the run script's header quotes the OLD `gh release view` line verbatim as
// incident documentation, and only EXECUTABLE text matters to the guard.
function stripBashComments(script) {
  return script
    .split("\n")
    .filter((line) => !/^\s*#/.test(line))
    .join("\n");
}

// Lift a loop out of the run script: from the line `isStart` matches to the
// `done` at that line's own indent.
function liftLoop(isStart, startWhat, loopWhat) {
  const lines = runStep.run.split("\n");
  const start = lines.findIndex(isStart);
  expect(start, `the run script must ${startWhat}`).toBeGreaterThan(-1);
  const indent = lines[start].match(/^\s*/)[0];
  const end = lines.findIndex((l, i) => i > start && l === `${indent}done`);
  expect(end, `the ${loopWhat} loop must close with \`done\` at its own indent`).toBeGreaterThan(start);
  return lines.slice(start, end + 1).join("\n");
}

// A scratch dir with `bin/gh` holding `ghLines`; `fn(dir, bin)` runs inside it.
function withStubGh(prefix, ghLines, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "gh"), ["#!/usr/bin/env bash", ...ghLines].join("\n"), { mode: 0o755 });
    return fn(dir, bin);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test.describe("platform-bump reusable — pushable + atomic (#13)", () => {
  test("checks out with a workflows:write credential so the workflow-file push is authorised", () => {
    expect(checkout, "an actions/checkout step must exist").toBeTruthy();
    expect(checkout.with, "checkout must pass a token").toBeTruthy();
    // The App-first ORDER of the chain is locked in app-token-platform-writers.test.js (#238).
    expect(
      String(checkout.with.token),
      "checkout MUST persist the App installation token (workflows:write) " +
        "in its push-credential chain — the default GITHUB_TOKEN can't push .github/workflows/* changes",
    ).toMatch(/steps\.app\.outputs\.token/);
  });

  test("the bump step exists and resolves the latest release", () => {
    expect(runStep, "the bump run-step must exist").toBeTruthy();
    expect(runStep.run).toMatch(/releases\/latest/);
  });

  test("a release lookup FAILURE is loud, not a green no-op (#244)", () => {
    expect(runStep, "the bump run-step must exist").toBeTruthy();
    const run = runStep.run;

    // The endpoint (not `gh release view`) makes "no release yet" a 404
    // DISTINGUISHABLE from every other failure: cms-platform is public, so a
    // 404 can only mean "nothing published yet", which is a quiet GREEN no-op.
    expect(run, "must query the /releases/latest endpoint so 404 is unambiguous").toMatch(/gh api "repos\/\$PLATFORM\/releases\/latest"/);
    expect(run, "a 404 (no release yet) must still exit 0, not fail the job").toMatch(/REL_CODE" = "404"[\s\S]{0,200}exit 0/);
    // Every OTHER failure (an expired/under-scoped CMS_PLATFORM_PAT, a revoked
    // grant, an outage) must explain itself in an `::error::` and exit non-zero,
    // as must an empty tag_name from a call that succeeded.
    expect(run, "a non-404 lookup failure must emit ::error:: naming the token to check, and exit 1").toMatch(
      /::error::could not read the latest release[\s\S]{0,400}exit 1/,
    );
    expect(run, "an empty tag_name response must also be loud, not silently swallowed").toMatch(/returned no tag_name[\s\S]{0,100}exit 1/);
    // The old swallow-into-green form must not return as EXECUTABLE code in THIS
    // step (release.yml has its own, unrelated `gh release view`).
    expect(
      stripBashComments(run),
      "the old 'gh release view ... || echo \"\"' swallow must not come back as executable code in this step",
    ).not.toMatch(/gh\s+release\s+view/);
  });

  test("it bumps EVERY reference atomically (not just platform_ref)", () => {
    const run = runStep.run;
    // Resolves the release tag -> commit sha (deref annotated) for the revision.
    expect(run, "must resolve the release tag's commit sha").toMatch(/git\/refs\/tags/);
    expect(run, "must dereference annotated tags").toMatch(/object\.type/);
    // The pins (and the Gemfile.lock revision, via --new-sha) are moved by
    // scripts/rewrite-platform-pins.js, fetched at the release commit
    // ($NEW_SHA, not the movable tag) and handed the old ref, the new ref and the new commit (#530).
    const script = stripBashComments(run);
    expect(script).toMatch(/contents\/scripts\/rewrite-platform-pins\.js\?ref=\$NEW_SHA/);
    expect(script).toMatch(
      /node "\$PIN_TOOLS\/scripts\/rewrite-platform-pins\.js" \\\n\s*--root \. --slug "\$PLATFORM" --from "\$CUR" --to "\$LATEST" --new-sha "\$NEW_SHA"/,
    );
    // A rewrite that fails must fail the step, never leave a half-moved tree
    // to be committed.
    expect(script).toMatch(/if ! node "\$PIN_TOOLS\/scripts\/rewrite-platform-pins\.js"[\s\S]{0,300}exit 1/);
  });

  test("no text-wide version replace survives (#530)", () => {
    // `s/\Q$ENV{CUR}\E/$ENV{LATEST}/g` over whole files re-dated every comment
    // naming the current version (jodidaniel/jodidaniel.com#303). Only the
    // seeding stamp below may still edit a file as text, and it is anchored
    // to the platform slug and a line-leading `platform_ref:`.
    const script = stripBashComments(runStep.run);
    expect(script).not.toMatch(/\\Q\$ENV\{CUR\}\\E/);
    expect(script).not.toMatch(/\\Q\$ENV\{OLD_SHA\}\\E/);
  });

  test("opens the bump PR", () => {
    expect(runStep.run).toMatch(/gh pr create/);
  });
});

test.describe("platform-bump reusable — seeds newly-dictated workflow callers", () => {
  test("fetches the platform-dictated set from examples/site AT THE NEW ref", () => {
    expect(runStep.run).toMatch(/examples\/site\/\.github\/workflows/);
    expect(runStep.run).toMatch(/ref=\$LATEST/);
  });

  test("only seeds a caller that's wholly MISSING — never touches one that already exists", () => {
    expect(runStep.run, "must skip seeding when the destination file already exists").toMatch(/\[ -f "\$dest" \] && continue/);
  });

  test("stamps the seeded file's platform-ref pin to $LATEST (not the example's own, possibly stale, pin)", () => {
    expect(runStep.run).toMatch(/ENV\{LATEST\}/);
  });

  test("logs which workflows were seeded", () => {
    expect(runStep.run).toMatch(/seeded.*newly platform-dictated workflow/i);
  });

  test("detects an add-only diff (untracked seeded file), not just a modified-file diff", () => {
    expect(runStep.run, "git diff --quiet alone misses brand-new untracked files").toMatch(/git status --porcelain/);
  });
});

test.describe("platform-bump reusable — closes superseded platform/bump-* PRs", () => {
  // Each bump PR is an ATOMIC absolute rewrite (#13), so it supersedes any older
  // `platform/bump-*` PR; without closure they pile up (a consumer once had 4
  // open at once). Cosmetic cleanup, so it is fail-open: never fail the bump.
  test("closes other open PRs, scoped to the platform/bump- prefix", () => {
    const run = runStep.run;
    expect(run, "must list open PRs to find other bump PRs").toMatch(/gh pr list --state open/);
    expect(run, "must filter the enumeration to the platform/bump- prefix").toMatch(/startswith\(\\"platform\/bump-\\"\)/);
    expect(run, "must close the matched PRs").toMatch(/gh pr close/);
  });

  test("excludes the current $BRANCH from the closure candidates", () => {
    expect(runStep.run, "must select .headRefName != the current bump's own $BRANCH").toMatch(/select\(\.headRefName\s*!=\s*\\"\$\{BRANCH\}\\"\)/);
  });

  test("the closure step is fail-open under set -euo pipefail", () => {
    const run = runStep.run;
    expect(run, "the run block must be strict (set -euo pipefail)").toMatch(/set -euo pipefail/);
    // A bare `gh pr close` would fail the job on the first stale PR; it is
    // guarded inline like the `gh pr merge --auto` line it follows, and so is
    // the `gh pr list` enumeration.
    expect(run, "gh pr close must degrade to a warning, not fail the job").toMatch(/gh pr close[\s\S]{0,300}\|\|\s*echo "::warning::/);
    expect(run, "the gh pr list enumeration must also be fail-open").toMatch(/2>\/dev\/null \|\| true/);
  });
});

test.describe("platform-bump reusable — closes superseded release-candidate drafts", () => {
  // Candidate mode opens a `candidate/vX.Y.Z` draft per release for
  // release.yml's gate, and the gate needs it open until the tag is cut, so
  // candidate mode never closes one. Nothing else did either, so each release
  // left one open draft per consumer (adamdaniel.ai had five on 2026-10-29). A
  // stable bump now closes the drafts at or below the release it targets. This
  // EXECUTES the loop, lifted out of the run script, with a stub `gh` whose
  // `pr list` applies the script's own --jq filter (real jq) to a fixture.
  const GH = [
    'if [ "$1 $2" = "pr list" ]; then',
    '  [ -n "$LIST_FAILS" ] && exit 1',
    '  while [ $# -gt 0 ]; do [ "$1" = "--jq" ] && { jq -r "$2" "$FIXTURE"; exit; }; shift; done',
    "  exit 1",
    "fi",
    'if [ "$1 $2" = "pr close" ]; then',
    '  printf "%s\\n" "$*" >> "$CLOSE_LOG"',
    '  [ -n "$CLOSE_FAILS" ] && exit 1',
    "  exit 0",
    "fi",
    "exit 1",
  ];

  function runLoop({ prs, latest = "v0.1.167", newPr = "4489", listFails = false, closeFails = false }) {
    const loop = liftLoop((l) => /^\s*mapfile -t OLD_CANDIDATES < <\($/.test(l), "enumerate OLD_CANDIDATES", "candidate");
    return withStubGh("bump-candidates-", GH, (dir, bin) => {
      const fixture = path.join(dir, "prs.json");
      const log = path.join(dir, "closed.log");
      fs.writeFileSync(fixture, JSON.stringify(prs));
      const res = spawnSync("bash", ["-euo", "pipefail", "-c", loop], {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          FIXTURE: fixture,
          CLOSE_LOG: log,
          LATEST: latest,
          NEW_PR: newPr,
          LIST_FAILS: listFails ? "1" : "",
          CLOSE_FAILS: closeFails ? "1" : "",
        },
      });
      const closed = fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean) : [];
      return { res, closed, closedNums: closed.map((l) => l.split(" ")[2]) };
    });
  }

  const pr = (number, headRefName, isDraft = true) => ({ number, headRefName, isDraft });

  test("closes drafts at and below $LATEST, deleting their branches, and keeps a newer one", () => {
    const { res, closed, closedNums } = runLoop({
      prs: [
        pr(4178, "candidate/v0.1.162"),
        pr(4365, "candidate/v0.1.164"),
        pr(4488, "candidate/v0.1.167"),
        pr(4499, "candidate/v0.1.168"),
        pr(4500, "candidate/v0.2.0"),
      ],
    });
    expect(res.status, res.stderr).toBe(0);
    expect(closedNums).toEqual(["4178", "4365", "4488"]);
    for (const line of closed) {
      expect(line).toContain("--delete-branch");
      expect(line).toContain("Superseded by the stable bump to v0.1.167 (#4489)");
    }
  });

  test("compares versions numerically, not as strings", () => {
    const { res, closedNums } = runLoop({
      prs: [pr(1, "candidate/v0.1.99"), pr(2, "candidate/v0.1.100"), pr(3, "candidate/v0.1.101")],
      latest: "v0.1.100",
    });
    expect(res.status, res.stderr).toBe(0);
    expect(closedNums).toEqual(["1", "2"]);
  });

  test("leaves non-draft PRs and other branches alone", () => {
    const { res, closedNums } = runLoop({
      prs: [
        pr(10, "candidate/v0.1.160", false),
        pr(11, "platform/bump-v0.1.160"),
        pr(12, "candidate/v0.1.160-hotfix"),
        pr(13, "feature/candidate/v0.1.160"),
        pr(14, "candidate/v0.1.160"),
      ],
    });
    expect(res.status, res.stderr).toBe(0);
    expect(closedNums).toEqual(["14"]);
  });

  test("is fail-open: a failed list or close warns and never fails the bump", () => {
    const listed = runLoop({ prs: [pr(1, "candidate/v0.1.160")], listFails: true });
    expect(listed.res.status, listed.res.stderr).toBe(0);
    expect(listed.closed).toEqual([]);
    const closing = runLoop({ prs: [pr(1, "candidate/v0.1.160"), pr(2, "candidate/v0.1.161")], closeFails: true });
    expect(closing.res.status, closing.res.stderr).toBe(0);
    expect(closing.closedNums).toEqual(["1", "2"]);
    expect(closing.res.stdout).toContain("::warning::could not close superseded candidate PR #1");
  });

  test("runs only in stable mode: the candidate-mode branch exits before it", () => {
    const run = runStep.run;
    const candidateExit = run.indexOf('echo "Release candidate $CANDIDATE_VERSION: draft PR');
    expect(candidateExit, "candidate mode's summary line must exist").toBeGreaterThan(-1);
    expect(run.indexOf("mapfile -t OLD_CANDIDATES")).toBeGreaterThan(candidateExit);
  });
});

// #315. Two consumer-side changes a release can require had no mechanism, and
// both reddened a required check on both consumers: (1) a caller that LEFT the
// canonical set was re-pinned to a tag where its reusable no longer exists
// instead of being deleted; (2) a dictated input inside an EXISTING caller
// (`required_contexts`) went stale in the very commit that moved the pin.
// Neither can be its own PR: pin-consistency compares against the platform at
// the consumer's OWN pinned ref, so each must ride the bump commit.
test.describe("platform-bump reusable — retires de-dictated callers (#315)", () => {
  test("it reads the canonical set at the OLD ref, not just the new one", () => {
    // "Was this file ever platform-dictated?" is answered by the set at $CUR;
    // "a file we don't recognize" would delete site-authored workflows.
    expect(runStep.run).toMatch(/contents\/examples\/site\/\.github\/workflows\?ref=\$CUR/);
    expect(runStep.run, "the new set is still read at the NEW ref").toMatch(
      /contents\/examples\/site\/\.github\/workflows\?ref=\$LATEST/,
    );
  });

  test("a file still in the new set is kept; one that left it is git rm'd", () => {
    const script = stripBashComments(runStep.run);
    expect(script).toMatch(/for name in "\$\{WAS_DICTATED\[@\]\}"/);
    expect(
      script,
      "membership of the NEW set must be an exact whole-line match — a substring " +
        "test would spare `e2e-tests.yml` on the strength of `e2e-tests.yml.bak`",
    ).toMatch(/grep -qxF -- "\$name"/);
    expect(script).toMatch(/git rm -q --ignore-unmatch -- "\$dest"/);
  });

  test("an unreadable canonical set on EITHER side deletes nothing", () => {
    // "Could not tell" must never become "not in the new set, so retire it".
    // An empty listing is exactly what a $CUR predating examples/site returns.
    const script = stripBashComments(runStep.run);
    expect(script).toMatch(/if \[ "\$\{#DICTATED\[@\]\}" -eq 0 \] \|\| \[ "\$\{#WAS_DICTATED\[@\]\}" -eq 0 \]; then/);
    // …and the guard must come BEFORE the loop it guards, or it guards nothing.
    expect(script.indexOf('-eq 0 ] || [ "${#WAS_DICTATED[@]}" -eq 0 ]')).toBeLessThan(
      script.indexOf('for name in "${WAS_DICTATED[@]}"'),
    );
  });

  test("membership is tested with `if`, never `cmd && continue`", () => {
    // GitHub runs `run:` under `bash -e`, so a false AND-list as a loop body's
    // last command exits the step — the trap scheduled-run-health.yml's header
    // already records. A `continue` reached that way would abort the bump.
    const script = stripBashComments(runStep.run);
    expect(script).not.toMatch(/grep -qxF[^\n]*&&\s*continue/);
    expect(script).toMatch(/if grep -qxF -- "\$name" <<<"\$\(printf '%s\\n' "\$\{DICTATED\[@\]\}"\)"; then continue; fi/);
  });

  test("membership is never a pipe into `grep -q`", () => {
    // `grep -q` exits at its first match; past the pipe buffer the writer dies
    // with SIGPIPE and pipefail turns a present member into an absent one, so
    // the caller would be retired. The set goes in as a here-string.
    const script = stripBashComments(runStep.run);
    expect(script).not.toMatch(/\|\s*grep -q[^\n]*"\$name"/);
  });

  test("the PR body names what was retired, so the diff is never a surprise", () => {
    expect(runStep.run).toMatch(/Retired de-dictated workflow caller\(s\)/);
  });
});

test.describe("platform-bump reusable — reconciles dictated caller inputs (#315)", () => {
  test("it derives the list from the MANIFEST at the new ref, not from the template", () => {
    // A consumer may map `main` to another library entry; the template's list
    // would impose the wrong set, and a SHORTER one asks the nudge for a merge
    // it has not established (jodidaniel.com#156).
    expect(runStep.run).toMatch(/contents\/repo-settings\.yml\?ref=\$LATEST/);
    expect(runStep.run).toMatch(/contents\/scripts\/reconcile-nudge-contexts\.py\?ref=\$LATEST/);
    expect(runStep.run, "the consumer's own slug is what selects the ruleset").toMatch(/SLUG="\$GITHUB_REPOSITORY"/);
  });

  test("a caller the consumer does not have is not conjured up", () => {
    expect(stripBashComments(runStep.run)).toMatch(/if \[ -f "\$NUDGE" \]; then/);
  });

  test("every non-success outcome reaches the PR body instead of passing quietly", () => {
    // Direction 3 of #315: what cannot be done automatically the PR must SAY;
    // a silent skip is the failure the issue exists to end.
    const script = stripBashComments(runStep.run);
    for (const arm of ["UPDATED*", "MANUAL*"]) {
      expect(script, `the ${arm} outcome must be handled explicitly`).toContain(arm);
    }
    expect(script).toMatch(/CONTEXT_NOTE=/);
    expect(script, "and the note must actually reach the PR body").toMatch(/SEED_NOTE="\$\{SEED_NOTE\}\$\{CONTEXT_NOTE\}/);
  });

  test("the reconciler exists, parses both sides, and verifies its own splice", () => {
    // The three properties that make a text splice of a YAML block scalar defensible.
    const src = fs.readFileSync(path.resolve(__dirname, "..", "scripts", "reconcile-nudge-contexts.py"), "utf8");
    expect(src, "both sides are read with a real parser, never line-scanned").toMatch(/yaml\.safe_load/);
    expect(
      src,
      "the write is a splice so the caller's comments survive — including the " +
        "block telling the next reader to DERIVE this list rather than copy it",
    ).toMatch(/def splice_block_scalar/);
    expect(
      src,
      "and the splice is re-parsed and compared before anything is saved: a " +
        "splice nobody checks is how a mangled workflow ships",
    ).toMatch(/sorted\(verified\) != sorted\(contexts\)/);
  });
});

test.describe("platform-bump reusable — seeds a missing delegating deploy wrapper (#518)", () => {
  // jodidaniel.com was scaffolded at v0.1.0, before the wrappers existed
  // (v0.1.29), and nothing delivered them later, so it has neither. The bump
  // seeds a wholly-missing one. This EXECUTES the loop, lifted out of the run
  // script, in a scratch repo with a stub `gh` on PATH: base64 of "WRAPPER
  // <path>" for a contents call at v9.9.9, failing (as a 404 would) for a path
  // listed in UNREADABLE.
  const GH = [
    'for u in $UNREADABLE; do [[ "$2" == *"/contents/$u.delegating?"* ]] && exit 1; done',
    '[[ "$2" =~ ^repos/example/platform/contents/(.+)\\.delegating\\?ref=v9\\.9\\.9$ ]] || exit 1',
    'printf "WRAPPER %s\\n" "${BASH_REMATCH[1]}" | base64',
  ];

  // Runs the loop, then `check(res, work)` while the scratch tree still exists.
  function runLoop({ existing = {}, unreadable = [] }, check) {
    const loop = liftLoop((l) => l.trim() === "SEEDED_WRAPPERS=()", "declare SEEDED_WRAPPERS=()", "wrapper");
    return withStubGh("bump-wrappers-", GH, (dir, bin) => {
      const work = path.join(dir, "work");
      fs.mkdirSync(work);
      for (const [rel, body] of Object.entries(existing)) {
        fs.mkdirSync(path.join(work, path.dirname(rel)), { recursive: true });
        fs.writeFileSync(path.join(work, rel), body);
      }
      const res = spawnSync("bash", ["-euo", "pipefail", "-c", `${loop}\necho "seeded=\${SEEDED_WRAPPERS[*]}"`], {
        cwd: work,
        encoding: "utf8",
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, PLATFORM: "example/platform", LATEST: "v9.9.9", UNREADABLE: unreadable.join(" ") },
      });
      expect(res.status, res.stderr).toBe(0);
      check(res, work);
    });
  }

  test("a missing wrapper is written from <path>.delegating at $LATEST, executable", () => {
    runLoop({}, (res, work) => {
      for (const rel of ["oauth-proxy/deploy.sh", "infrastructure/bootstrap/deploy.sh"]) {
        expect(fs.readFileSync(path.join(work, rel), "utf8")).toBe(`WRAPPER ${rel}\n`);
        expect(fs.statSync(path.join(work, rel)).mode & 0o111).not.toBe(0);
      }
      expect(res.stdout).toContain("seeded=oauth-proxy/deploy.sh infrastructure/bootstrap/deploy.sh");
    });
  });

  test("an existing wrapper is left byte-for-byte alone", () => {
    runLoop({ existing: { "oauth-proxy/deploy.sh": "SITE-OWNED\n" } }, (res, work) => {
      expect(fs.readFileSync(path.join(work, "oauth-proxy/deploy.sh"), "utf8")).toBe("SITE-OWNED\n");
      expect(res.stdout).toContain("seeded=infrastructure/bootstrap/deploy.sh");
    });
  });

  test("an unreadable template warns and seeds nothing for that path, without failing the bump", () => {
    runLoop({ unreadable: ["oauth-proxy/deploy.sh"] }, (res, work) => {
      expect(fs.existsSync(path.join(work, "oauth-proxy/deploy.sh"))).toBe(false);
      expect(res.stdout).toMatch(/::warning::could not read oauth-proxy\/deploy\.sh\.delegating/);
    });
  });

  test("the PR body names the seeded wrappers", () => {
    expect(runStep.run).toMatch(/Seeded missing delegating deploy wrapper\(s\): \$\{SEEDED_WRAPPERS\[\*\]\}/);
  });
});

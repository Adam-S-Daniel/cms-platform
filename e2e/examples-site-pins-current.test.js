// @lane: local — PURE-FS single-version guard for the SCAFFOLD TEMPLATE's
// platform pins (NO Jekyll build, NO browser, NO network, no child process).
// Runs in self-ci.yml's node-unit-lints lane (built by EXCLUSION, so no registration).
//
// WHAT ROTTED: `examples/site` is the tree `scaffold/create-site.js` copies into
// every NEW site (32 thin callers + `dependabot.yml`), carrying 54 platform
// version REFERENCES (32 `uses: …@vX.Y.Z`, 22 `platform_ref:`). Measured on the
// pre-fix tree they held NINE DISTINCT versions (v0.1.1 ×40, v0.1.59 ×2, v0.1.52,
// v0.1.46 ×2, v0.1.0, v0.1.6 ×2, v0.1.8 ×2, v0.1.3 ×2, v0.1.58 ×2), up to 83
// releases stale, and nothing read them: check-platform-pin-consistency.js
// NORMALIZES `@vX.Y.Z` → `@vREF` (to compare pin SHAPES), so both consumers
// passed at v0.1.84 against the fully-rotted template. The victim is a human:
// docs/SYNC.md says to re-copy callers FROM this tree, importing a v0.1.1 pin
// that the consumer's own gate then reds, far from the cause.
//
// WHAT THIS PROVES (not "every version token a new site inherits": two earlier
// rounds claimed that and measurement refuted it twice): every template
// WORKFLOW, as written AND as `substitute()` rewrites it, is clean under the
// SAME code the consumer's `scripts/verify-consumer-pins.sh` runs — RULE A is
// `scripts/stale-platform-refs.js`, `require`d; RULE B parses, mirroring the
// checker that script shells out to. So a drift shape that would red a
// scaffolded site reds THIS lint first. Rounds 1 and 2 each shipped a
// re-derived detector that a NEW spelling split (a composite's trailing
// comment, then a reusable's, then a `platform_ref:` line's): see
// e2e/template-pin-rules.js, and examples-site-scaffold-agreement.test.js for
// the end-to-end proof (a DRIFTED template through the real shell gate).
//
// ── THE CONTRACTS ─────────────────────────────────────────────────────────
//   1. `plugin.json` and `.claude-plugin/plugin.json` versions agree.
//   2. FLOOR: every template workflow yields at least one platform `uses:` ref.
//   3. Every template workflow, AS WRITTEN, is clean under Rule A ∪ Rule B.
//   4. Every template workflow, AS `substitute()` WOULD EMIT IT, likewise —
//      the bytes a new site actually receives, scanned by the scanner that
//      site's own gate will run.
//   5. `substitute()` is ANCHORED to the platform slug: it rewrites a platform
//      `@vX.Y.Z` — in ANY owner casing — and leaves every other `@vX.Y.Z` alone.
//   6. `scaffold/create-site.js`'s `PLATFORM_VERSION` fallback equals
//      `v<version>` — the value an OFFLINE scaffold stamps into every pin.
//   7. `scaffold/README.md` names no platform version but the canonical one.
//   8. AGENTS.md's "Current release: `vX.Y.Z` (`v0.1.0`–`vX.Y.Z` are tagged"
//      sentence names the canonical version in BOTH positions.
//
// Contract 3 also rejects a MIS-CASED platform slug (`adam-s-daniel/…`, which
// GitHub resolves) with "fix the casing": every case-sensitive tool downstream
// (classifyUses(), the consumer gate's slug test, platform-bump.yml's `\Q…\E`
// rewrite) silently stops version-checking such a ref, for `@main` / `@v1` too.
//
// (4) AND (5), THE sub() HAZARD: `substitute()`'s pin rule used to be
// version-shaped, so it clobbered ANY `@vX.Y.Z` — `- run: pip install
// some-tool@v2.3.4` shipped as `some-tool@v0.1.84` into every new site, seen by
// nothing (measured: guard 0, actionlint 0, new site's gate 0, site broken).
// Round 2 listed the positions where that could happen and missed `run:`. The
// transform is now anchored, and contract 5 tests the TRANSFORM, not the
// template, so it holds whatever a future caller contains.
//
// plugin.json IS CANONICAL: locked to its twin by plugin-manifests.test.js and
// to the tag by release.yml. AGENTS.md's "Current release:" line is PROSE, a
// guarded COPY (contract 8), never the anchor.
//
// NO RELEASE DEADLOCK: IN-REPO VALUES ONLY, never resolving a ref, so a release
// PR bumping manifests, template and scaffolder together goes green BEFORE the
// tag exists (verified against an unpublished version). Asserting against the
// LATEST PUBLISHED release is deliberately rejected: vNEXT would be
// unpublishable, and the lint would need the network.
//
// NON-DEGRADATION: a lint that finds NOTHING passes vacuously (why
// `--require-canonical` exists), so contract 2 is a structural FLOOR and
// contract 3 also asserts a non-zero ref count.
//
// OUTSIDE THE CONTRACT (measured, deliberate, NOT claimed complete: two rounds
// of "complete" gap lists were refuted; all are outside the CONSUMER GATE too):
//   • `examples/site/.github/dependabot.yml` — not a workflow, so outside this
//     read set and `verify-consumer-pins.sh`'s scan set; `substitute()` rewrites
//     neither shape it uses, so a stale `versions:` entry reaches a new site unseen.
//   • A THIRD-PARTY `uses:` at full semver is deliberately no longer an offense:
//     the anchored rule ships `actions/checkout@v5.0.0` verbatim (measured), and
//     contract 5 tests the TRANSFORM, covering the `run:` position too.
//   • Rule A's LINE predicate is slug-cased (its `platform_ref` /
//     `cms-platform-theme` / `tag:` clauses are not), inherited from the gate; a
//     mis-cased slug in a non-`uses:` position with a stale token is seen by
//     neither. examples-site-scaffold-agreement.test.js's end-to-end table is
//     what holds the line.
const fs = require("node:fs");
const path = require("node:path");
const { test, expect } = require("./base");
const { formatOffence, offences, pinNodes, classifyUses } = require("./template-pin-rules");

const REPO_ROOT = path.resolve(__dirname, "..");
const TEMPLATE_WORKFLOWS = path.join(REPO_ROOT, "examples", "site", ".github", "workflows");
const ROOT_MANIFEST = path.join(REPO_ROOT, "plugin.json");
const CLAUDE_MANIFEST = path.join(REPO_ROOT, ".claude-plugin", "plugin.json");
const SCAFFOLD_README = path.join(REPO_ROOT, "scaffold", "README.md");
const AGENTS_MD = path.join(REPO_ROOT, "AGENTS.md");
const { PLATFORM_REPO, substitute } = require("../scaffold/create-site.js");

const rel = (p) => path.relative(REPO_ROOT, p);

const readVersion = (file) => String(JSON.parse(fs.readFileSync(file, "utf8")).version || "");
const canonicalRef = () => `v${readVersion(ROOT_MANIFEST)}`;
const templateFiles = () => fs.readdirSync(TEMPLATE_WORKFLOWS).filter((f) => /\.ya?ml$/.test(f)).sort();
const readTemplate = (file) => fs.readFileSync(path.join(TEMPLATE_WORKFLOWS, file), "utf8");
const pinCount = (text) => {
  const n = pinNodes(text);
  return n.uses.length + n.platformRefs.length;
};

// The bytes a scaffolded site receives: the REAL transform, with the default
// domain (an identity rewrite) so only the pin rules move.
const asScaffolded = (text, platformVersion) =>
  substitute(text, { prefix: "example-com", domain: "example.com", platformVersion });

const REPORT_TAIL =
  `\n\nEach line names its own remedy — follow it rather than generalising. EVERY ` +
  `cross-repo platform ref — reusable workflow AND composite action — is pinned ` +
  `by TAG, so every remedy names the @ref (including when that ref is a SHA: the ` +
  `pin checker fails a SHA-pinned platform ref, so "fix the comment instead" ` +
  `would make this lint green where the consumer gate is red). A composite was ` +
  `SHA-pinned with its gate in a trailing comment until 2026-08-20; that comment ` +
  `is retired and a uses: line now ends at its ref.\n` +
  `A maintainer hand-copies callers OUT of this tree (docs/SYNC.md), so a stale ` +
  `pin here becomes a stale pin in a live consumer. If you are cutting a ` +
  `release, bump the manifests, this template and scaffold/create-site.js's ` +
  `PLATFORM_VERSION in the SAME PR — this lint never resolves the tag, so it ` +
  `goes green before the tag exists.`;

test.describe("examples/site template pins the CANONICAL platform version", () => {
  test("the two plugin manifests agree on a well-formed version", () => {
    const root = readVersion(ROOT_MANIFEST);
    const claude = readVersion(CLAUDE_MANIFEST);

    expect(
      root,
      `${rel(ROOT_MANIFEST)} version "${root}" is not a bare X.Y.Z — this lint derives the ` +
        `canonical platform ref from it, so an unparseable value would silently weaken every ` +
        `assertion below.`,
    ).toMatch(/^\d+\.\d+\.\d+$/);

    expect(
      claude,
      `the plugin manifests disagree: ${rel(ROOT_MANIFEST)} has "${root}", ` +
        `${rel(CLAUDE_MANIFEST)} has "${claude}". They describe ONE plugin; bump them together ` +
        `(plugin-manifests.test.js owns this invariant — this is its precondition).`,
    ).toBe(root);
  });

  test("every template workflow yields at least one platform uses: ref (no vacuous pass)", () => {
    const files = templateFiles();

    expect(
      files.length,
      `no workflow YAML under ${rel(TEMPLATE_WORKFLOWS)} — the template tree is the thing this ` +
        `lint guards; an empty read means it is asserting nothing.`,
    ).toBeGreaterThan(0);

    const barren = files.filter(
      (f) =>
        !pinNodes(readTemplate(f)).uses.some((u) => classifyUses(u.uses).kind !== "third-party"),
    );

    expect(
      barren,
      `these template workflows yielded NO platform 'uses:' ref: ${barren.join(", ")}.\n\n` +
        `This floor exists so a parser or layout change that stops the walk seeing refs REDS ` +
        `instead of passing vacuously — so first ask which of these two you are looking at:\n` +
        `  (a) The file DOES call a platform reusable and the walk missed it — a parse or ` +
        `classification bug. Fix the walk, not the expectation.\n` +
        `  (b) The file is a legitimate site-local workflow with no platform caller at all ` +
        `(nothing says every template workflow must call one). Then the floor's premise, not ` +
        `the file, is what is stale: narrow it to exempt this file BY NAME, with a comment ` +
        `saying why, so the floor still holds for the other 32. Do not weaken it to "some file ` +
        `somewhere has a ref" — that is the vacuous pass this exists to prevent.`,
    ).toEqual([]);
  });

  test("every template workflow AS WRITTEN is clean under the consumer gate's own rules", () => {
    const canonical = canonicalRef();
    const found = [];
    let refs = 0;

    for (const file of templateFiles()) {
      const text = readTemplate(file);
      refs += pinCount(text);
      for (const o of offences(text, { canonical, file })) {
        found.push(`${file} ${formatOffence(o, canonical)}`);
      }
    }

    expect(
      refs,
      `walked ${rel(TEMPLATE_WORKFLOWS)} and found ZERO 'uses:' / 'platform_ref:' nodes — this ` +
        `lint would pass vacuously. Investigate the walk before trusting a green run.`,
    ).toBeGreaterThan(0);

    expect(
      found,
      `${found.length} platform version reference(s) in ${rel(TEMPLATE_WORKFLOWS)} disagree with ` +
        `the canonical ${canonical} (from ${rel(ROOT_MANIFEST)}):\n  ${found.join("\n  ")}` +
        REPORT_TAIL,
    ).toEqual([]);
  });

  test("every template workflow AS SCAFFOLDED is clean under those same rules", () => {
    const canonical = canonicalRef();
    const found = [];
    let before = 0;
    let after = 0;

    for (const file of templateFiles()) {
      const template = readTemplate(file);
      const scaffolded = asScaffolded(template, canonical);
      before += pinCount(template);
      after += pinCount(scaffolded);
      for (const o of offences(scaffolded, { canonical, file })) {
        found.push(`${file} ${formatOffence(o, canonical)}`);
      }
    }

    // FLOOR, as on the AS-WRITTEN test; the equality is the sharper half:
    // substitute() rewrites VALUES, so it never adds or drops a pin node.
    expect(
      after,
      `substitute() changed the NUMBER of pin nodes: ${before} in the template, ${after} in the ` +
        `scaffolded output. It rewrites VALUES only, so this means it mangled the YAML (or this ` +
        `test scanned the wrong text and is now passing vacuously). Investigate before trusting ` +
        `a green run.`,
    ).toBe(before);
    expect(after, "no pin nodes scanned — this test would pass vacuously").toBeGreaterThan(0);

    expect(
      found,
      `${found.length} platform version reference(s) survive scaffold/create-site.js's ` +
        `substitute() into a NEW SITE:\n  ${found.join("\n  ")}\n\n` +
        `These are the actual bytes a scaffolded site receives, checked with the same module ` +
        `that site's own scripts/verify-consumer-pins.sh runs — so each of these is a site that ` +
        `would be BORN failing its own pin gate. substitute() normalises a platform '@vX.Y.Z' ` +
        `and a 'platform_ref:' VALUE and nothing else (deliberately: repairing comments would ` +
        `hide template rot from the test above), so the fix belongs in the TEMPLATE, not in the ` +
        `transform.`,
    ).toEqual([]);
  });

  test("substitute() rewrites ONLY a platform @ref (the sub() hazard, fixed at the source)", () => {
    const V = "v9.9.9";
    const sub = (s) => asScaffolded(s, V);

    // Platform refs — every subpath shape, plus the bare repo — are rewritten.
    for (const suffix of ["/.github/workflows/e2e-tests.yml", "/.github/actions/recursion-gate", ""]) {
      expect(sub(`uses: ${PLATFORM_REPO}${suffix}@v0.1.1`)).toBe(`uses: ${PLATFORM_REPO}${suffix}@${V}`);
    }
    expect(sub("      platform_ref: v0.1.1")).toBe(`      platform_ref: ${V}`);

    // …and NOTHING else is. Each of these was rewritten by the version-shaped
    // rule this anchor replaced; the `run:` one shipped a broken new site.
    const untouched = [
      "      - uses: actions/checkout@v5.0.0",
      "      - run: pip install some-tool@v2.3.4",
      "      # pattern lifted from some-org/some-repo@v1.2.3",
      "      IMAGE: ghcr.io/example/tool@v3.0.0",
    ];
    for (const line of untouched) {
      expect(
        sub(line),
        `substitute() rewrote a NON-platform '@vX.Y.Z':\n  in:  ${line}\n  out: ${sub(line)}\n\n` +
          `Its pin rule must stay ANCHORED to '${PLATFORM_REPO}'. A version-shaped rule clobbers ` +
          `third-party pins and any version-shaped text, in EVERY scaffolded site, and nothing ` +
          `downstream sees it: actionlint does not resolve tags, the pin checker ignores ` +
          `non-platform refs, and a non-platform token is not a platform ref to the new site's ` +
          `own verify-consumer-pins.sh. Fix the transform — a lint enumerating the positions ` +
          `where this can happen is what this assertion replaced.`,
      ).toBe(line);
    }
  });

  test("the scaffolder's offline PLATFORM_VERSION fallback is the canonical version", () => {
    const canonical = canonicalRef();
    const { PLATFORM_VERSION } = require("../scaffold/create-site.js");

    expect(
      PLATFORM_VERSION,
      `scaffold/create-site.js PLATFORM_VERSION is "${PLATFORM_VERSION}", canonical is ` +
        `"${canonical}". This constant is what an OFFLINE scaffold (no gh, no network) stamps ` +
        `into a new site's platform.lock, Gemfile tag: and every workflow pin — a stale value ` +
        `silently births a site pinned releases back. Bump it with the manifests. ` +
        `(scaffold-platform-version.test.js guards its SHAPE; this guards its VALUE.)`,
    ).toBe(canonical);
  });

  test("scaffold/README.md names no platform version but the canonical one", () => {
    const canonical = canonicalRef();
    const text = fs.readFileSync(SCAFFOLD_README, "utf8");
    const stale = (text.match(/\bv\d+\.\d+\.\d+\b/g) || []).filter((v) => v !== canonical);

    expect(
      stale,
      `${rel(SCAFFOLD_README)} names ${stale.length} non-canonical platform version(s): ` +
        `${[...new Set(stale)].join(", ")} (canonical is ${canonical}).\n\n` +
        `This file used to describe the offline fallback as "currently v0.1.52" — a SECOND copy ` +
        `of PLATFORM_VERSION, in prose, that no guard read. It sat 32 releases stale, and the ` +
        `commit that bumped the constant to v0.1.84 left it behind, which is how this ` +
        `assertion came to exist.\n` +
        `Remedy depends on what you wrote:\n` +
        `  • Describing the fallback? Do not repeat its value — name the PLATFORM_VERSION ` +
        `constant instead. The value has exactly one home, and the test above guards it.\n` +
        `  • A historical note ("since vX.Y.Z …")? It belongs in docs/VERSION-HISTORY.md, ` +
        `which is where this repo keeps release-indexed prose. This file is a 60-line ` +
        `how-to and is version-free by policy.\n` +
        `  • Genuinely the current version? Then it must read ${canonical}, and you have ` +
        `signed up to bump it in every release PR — prefer one of the two above.`,
    ).toEqual([]);
  });

  test("AGENTS.md's 'Current release' sentence names the canonical version twice", () => {
    const canonical = canonicalRef();
    const text = fs.readFileSync(AGENTS_MD, "utf8");
    // One lexical token of prose, which wraps across a line break: the bolded
    // current version, then the upper end of the "`v0.1.0`–`vX.Y.Z` are tagged"
    // range. Whitespace is \s+ so a re-wrap of the paragraph does not matter.
    const match = text.match(
      /\*\*Current release: `(v\d+\.\d+\.\d+)`\*\*\s+\(`v0\.1\.0`\u2013`(v\d+\.\d+\.\d+)`\s+are\s+tagged/,
    );

    expect(
      match,
      `${rel(AGENTS_MD)} no longer carries the "**Current release: \`vX.Y.Z\`** (\`v0.1.0\`\u2013` +
        `\`vX.Y.Z\` are tagged" sentence this guard reads. If you reworded it on purpose, update ` +
        `the pattern here in the same PR — do not delete the assertion, or the release bump ` +
        `loses its only lock on this line.`,
    ).not.toBeNull();

    const [, current, newestTag] = match;
    expect(
      { current, newestTag },
      `${rel(AGENTS_MD)}'s "Current release" sentence is stale: the plugin manifests say ` +
        `${canonical}. The release PR bumps this line with the manifests — update BOTH ` +
        `versions in the sentence (the bolded current release and the top of the ` +
        `"\`v0.1.0\`\u2013\`vX.Y.Z\` are tagged" range) to ${canonical}.`,
    ).toEqual({ current: canonical, newestTag: canonical });
  });
});

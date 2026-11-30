// @lane: local — pure-fs, CONSUMER-ONLY lint (parses with the `yaml` library,
// never regex) binding a live cms-platform consumer's OWN
// `cms-automerge-nudge.yml` `required_contexts` to the required-status-check
// set its OWN `main` ruleset declares.
//
// WHY (#284): `required_contexts` is the nudge's entire notion of "green": the
// reusable gates `pulls.merge()` on every member being green, so a list SHORTER
// than the repo's real required set asks for a merge it has not established.
// jodidaniel.com's caller passed ONE context (`editorial / validate-content`)
// while its live `main` ruleset required six, since the value was seeded (every
// commit touching it since was a `chore: bump cms-platform to vX`) — harmless
// only because that site is gated and `pulls.merge()` answered 405: safe by
// accident. Fixed in jodidaniel.com#156. The guidance only ever warned about the
// other direction: a WRONG entry makes the nudge wait forever, silently
// disabling stuck-PR recovery.
//
// WHY NOTHING CAUGHT IT: `e2e/cms-automerge-nudge.test.js` locks the list on the
// platform TEMPLATE only (a consumer may legitimately differ: "DERIVE THESE,
// don't copy them"); consumer pin-consistency compares `with:` KEY-SETS, not
// values; and a consumer keeps no authoritative copy (a `.github/rulesets/main.json`
// in one consumer is a dead vestige nothing reads).
//
// THE ORACLE: the platform's `repo-settings.yml` — `repos[<owner/repo>].rulesets.main`
// names a `ruleset_library` entry whose `required_status_checks` the applier PUTs
// live. Every lane running this harness against a site checks the WHOLE platform
// out to `.cms-platform` and exports `SITE_ROOT` and `CMS_REPO`, so a site can
// look ITSELF up.
//
// TWO OBJECTIONS, RESOLVED:
// 1. THE MANIFEST IS PINNED, NOT LIVE: the copy at the site's `platform_ref`
//    lags in the false-GREEN direction. Accepted and stated (a live read needs
//    the network). The window is one release wide (a bump moves `platform_ref`
//    and every `uses:@` together, and the template lock tracks the manifest),
//    and it WOULD have caught jodidaniel.com#156: the manifest converged that
//    site onto `consumer-main` on 2026-07-22, months before the caller was fixed.
// 2. A SITE ABSENT FROM `repos:` FAILS rather than skipping: rulesets change
//    ONLY through a `repo-settings.yml` PR, so such a site has no MANAGED
//    ruleset and its nudge's green is anchored to nothing — exactly what this
//    lint makes loud. The message names the fix.
//
// CONSUMER ONLY, deliberately NOT in PLATFORM_META_SPECS: `playwright.config.js`
// testIgnores registered names on a CONSUMER lane, which would void it where it
// matters (the cms-platform#244 lesson, as with
// `e2e/consumer-required-check-mirrors.test.js`, whose shape this follows, and
// `e2e/dependabot-theme-gem-ignored.test.js`). Checked, not assumed:
// `e2e/admin-spec-source-read-lint.test.js` scans only `*.spec.js` and forbids
// `theme/admin` / `../admin`, not `.cms-platform`; and the meta-spec registry's
// `workflows-def` detector flags a `.github` + `workflows` join unless EVERY
// such join is SITE_ROOT-rooted, and any require of the shared workflow-YAML
// helper, so the one join below is SITE_ROOT-rooted and `yaml` is required
// directly (as `e2e/dependabot-config-utils.js` does).
//
// Skip semantics: `test.skip()` fires ONLY when SITE_ROOT is unset (platform
// self-CI, covered by `e2e/cms-automerge-nudge.test.js`). A SITE_ROOT run
// missing the caller or the platform checkout FAILS: an input that vanished is
// not a finding of "nothing wrong".
const fs = require("node:fs");
const path = require("node:path");
const YAML = require("yaml");
const { test, expect } = require("./base");

const CONSUMER = !!process.env.SITE_ROOT;
const SITE_ROOT = process.env.SITE_ROOT || null;

// The consumer's own thin caller: the ONE workflows-dir join, SITE_ROOT-rooted (header).
const CALLER_PATH = CONSUMER ? path.join(SITE_ROOT, ".github", "workflows", "cms-automerge-nudge.yml") : null;
// The platform manifest pinned at this site's `platform_ref` (header, objection 1).
const MANIFEST_PATH = CONSUMER ? path.join(SITE_ROOT, ".cms-platform", "repo-settings.yml") : null;
// The site's own Jekyll config, the last-resort identity source.
const SITE_CONFIG_PATH = CONSUMER ? path.join(SITE_ROOT, "_config.yml") : null;

const NUDGE_REUSABLE_MARKER = "cms-automerge-nudge.yml@";

const SKIP_REASON =
  "SITE_ROOT is unset (platform self-CI) — no consuming site's .github/workflows tree and no " +
  ".cms-platform checkout are present here; see e2e/cms-automerge-nudge.test.js for the " +
  "platform-mode coverage of this same invariant against the examples template caller.";

// Read + parse one YAML file, asserting a real MAPPING. No try/catch: an
// ENOENT surfaces as itself, never as tolerated malformed input.
function parseMapping(label, file, missingHint) {
  expect(fs.existsSync(file), `${file} does not exist. ${missingHint}`).toBe(true);
  const doc = YAML.parse(fs.readFileSync(file, "utf8"), { merge: true });
  expect(
    doc !== null && typeof doc === "object" && !Array.isArray(doc),
    `${label}: must parse to a YAML MAPPING (got ${JSON.stringify(doc)}). An empty or scalar ` +
      `file parses to null/a string, and every lookup below would then compare two absences ` +
      `and pass vacuously.`,
  ).toBe(true);
  return doc;
}

function callerDoc() {
  return parseMapping(
    "cms-automerge-nudge.yml",
    CALLER_PATH,
    "This site is missing the auto-merge nudge caller. It is part of the platform-dictated " +
      "workflow set (the pin-consistency check reports it as MISSING), and without it a stuck " +
      "editorial PR is never recovered. Ship the caller, or drop the nudge from the " +
      "platform-dictated set deliberately.",
  );
}

function manifestDoc() {
  return parseMapping(
    "repo-settings.yml",
    MANIFEST_PATH,
    "The platform checkout this lint reads its oracle from is absent. Every lane that runs this " +
      "harness against a site checks the WHOLE platform out to `.cms-platform` (no " +
      "`sparse-checkout:`), so its absence means the harness is running outside such a lane — " +
      "not that there is nothing to check.",
  );
}

// `owner/repo` for the site under test: `CMS_REPO` (every lane exports
// `github.repository`), `GITHUB_REPOSITORY`, then the site's own
// `cms.repository` (which makes a local run work). No default — a guess would
// compare the site against some OTHER repo's ruleset.
function siteSlug() {
  const fromEnv = process.env.CMS_REPO || process.env.GITHUB_REPOSITORY;
  if (fromEnv && fromEnv.includes("/")) return String(fromEnv).trim();
  if (fs.existsSync(SITE_CONFIG_PATH)) {
    const cfg = YAML.parse(fs.readFileSync(SITE_CONFIG_PATH, "utf8"), { merge: true });
    const declared = cfg && cfg.cms && cfg.cms.repository;
    if (declared && String(declared).includes("/")) return String(declared).trim();
  }
  return null;
}

// The `required_contexts` block the site passes, normalized as the reusable
// does: split on newlines, trim, drop blanks.
function passedContexts(doc) {
  const jobs = (doc && doc.jobs) || {};
  const nudgeJobs = Object.keys(jobs).filter(
    (name) => jobs[name] && typeof jobs[name].uses === "string" && jobs[name].uses.includes(NUDGE_REUSABLE_MARKER),
  );
  expect(
    nudgeJobs,
    "cms-automerge-nudge.yml must contain exactly ONE job calling the platform's auto-merge " +
      "nudge reusable. The job is located by its `uses:` rather than by name so a renamed job " +
      "is still checked; zero means this file is not the caller this lint thinks it is, and " +
      "more than one means two nudges race on the same PRs with independent notions of green.",
  ).toHaveLength(1);
  const withBlock = (jobs[nudgeJobs[0]] && jobs[nudgeJobs[0]].with) || {};
  return String(withBlock.required_contexts == null ? "" : withBlock.required_contexts)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

// The contexts this repo's OWN `main` ruleset declares: `repos[slug].rulesets.main`
// names a `ruleset_library` entry whose `required_status_checks` rule is found
// BY TYPE, not position. Every step navigates PARSED YAML.
function declaredContexts(manifest, slug) {
  const repos = manifest.repos || {};
  const entry = repos[slug];
  expect(
    entry,
    `${slug} is not declared under \`repos:\` in the platform's repo-settings manifest. The ` +
      `fleet contract is that rulesets change ONLY through a PR to that file, so a site absent ` +
      `from it has no MANAGED ruleset and this caller's notion of "green" is anchored to ` +
      `nothing — which is exactly the condition this lint exists to make loud, not a case to ` +
      `wave through. Add the repo to repo-settings.yml (mapping its \`main\` ruleset to the ` +
      `library entry its branch protection should enforce) and re-pin this site's ` +
      `platform_ref. Declared repos at this pin: ${Object.keys(repos).sort().join(", ") || "(none)"}.`,
  ).toBeTruthy();

  const rulesetName = entry.rulesets && entry.rulesets.main;
  expect(
    rulesetName,
    `${slug} declares no \`rulesets.main\` in the platform's repo-settings manifest. The nudge ` +
      `merges into \`main\`, so the \`main\` ruleset is the only declaration that can say what ` +
      `"green" means for it.`,
  ).toBeTruthy();

  const ruleset = (manifest.ruleset_library || {})[rulesetName];
  expect(
    ruleset,
    `${slug}'s \`main\` ruleset names the library entry \`${rulesetName}\`, which the manifest ` +
      `does not define. The mapping and the library must move together.`,
  ).toBeTruthy();

  const rule = (ruleset.rules || []).filter(Boolean).find((r) => r && r.type === "required_status_checks");
  expect(
    rule,
    `ruleset_library.${rulesetName} carries no \`required_status_checks\` rule. With none, ` +
      `${slug}'s main branch is gated on nothing and binding the nudge to it would mean nothing ` +
      `either — the nudge would be free to merge on no evidence at all.`,
  ).toBeTruthy();

  const contexts = ((rule.parameters || {}).required_status_checks || []).filter(Boolean).map((c) => String(c && c.context));
  return { rulesetName, contexts };
}

test.describe("consumer auto-merge nudge: required_contexts equals this repo's own main ruleset", () => {
  // Fail-on-zero: the count's only source is what actually parsed.
  test("this consumer's nudge caller and the pinned platform manifest both parsed", () => {
    test.skip(!CONSUMER, SKIP_REASON);

    const docs = [callerDoc(), manifestDoc()];
    const parsed = docs.filter((d) => d && typeof d === "object" && !Array.isArray(d));
    expect(parsed.length, "this lint must examine a non-zero number of files").toBeGreaterThan(0);
    expect(
      parsed.length,
      "both inputs must parse — the site's own nudge caller and the platform manifest its lane " +
        "checked out. Either one absent leaves the comparison below vacuous.",
    ).toBe(2);
  });

  test("the site under test resolves to an `owner/repo` identity", () => {
    test.skip(!CONSUMER, SKIP_REASON);

    expect(
      siteSlug(),
      "could not determine which repo this site IS. Every lane that runs this harness against a " +
        "site exports CMS_REPO = github.repository; GITHUB_REPOSITORY and the site's own " +
        "`cms.repository` in _config.yml are the fallbacks. Without one of the three this lint " +
        "cannot look the site up in the manifest, and GUESSING would compare it against some " +
        "other repo's ruleset — a green that means nothing.",
    ).toBeTruthy();
  });

  // The reusable already fails loudly on an EMPTY list, so this is the cheap
  // half of the pair; the malformed-entry test below is the silent one.
  test("required_contexts is non-empty", () => {
    test.skip(!CONSUMER, SKIP_REASON);

    expect(
      passedContexts(callerDoc()).length,
      "this site passes an empty `required_contexts`. The reusable refuses to run on that (it " +
        "sets the job failed), so the nudge is dead: no stuck editorial PR is ever recovered, " +
        "and the daily run reports the failure into a lane nobody reads.",
    ).toBeGreaterThan(0);
  });

  // The SILENT case: the reusable matches by EXACT name (check-run, then a
  // legacy status), so a mangled entry never goes green and the nudge waits
  // forever. A check-run context is always `<workflow> / <job>`; if a slashless
  // legacy status is ever REQUIRED, the manifest and this expectation move
  // together in one PR, never by this lint quietly widening.
  test("every required_contexts entry is ` / `-shaped", () => {
    test.skip(!CONSUMER, SKIP_REASON);

    const malformed = passedContexts(callerDoc()).filter((c) => !c.includes(" / "));
    expect(
      malformed,
      "these `required_contexts` entries are not `<workflow> / <job>`-shaped. The nudge matches " +
        "a required context by EXACT name against the head sha's check-runs, so a mangled entry " +
        "(a stray list dash, a wrapped line, a comment that leaked into the block) matches " +
        "nothing, never goes green, and silently disables stuck-PR recovery — the failure mode " +
        "with no error anywhere.",
    ).toEqual([]);
  });

  // THE #284 GATE.
  test("required_contexts SET equals this repo's declared main-ruleset required checks", () => {
    test.skip(!CONSUMER, SKIP_REASON);

    const slug = siteSlug();
    expect(slug, "identity must resolve before the set comparison can mean anything").toBeTruthy();

    const { rulesetName, contexts: declared } = declaredContexts(manifestDoc(), slug);
    expect(
      declared.length,
      `ruleset_library.${rulesetName}'s \`required_status_checks\` list is empty, so ${slug}'s ` +
        `main branch requires nothing and the nudge would be free to merge on no evidence.`,
    ).toBeGreaterThan(0);

    const passed = passedContexts(callerDoc());

    // SET, not sequence: order churn must not red this lint. A DUPLICATE does,
    // deliberately: a hand-edit accident the reusable's Set silently swallows.
    expect(
      [...passed].sort(),
      `${slug}'s \`required_contexts\` must equal the \`required_status_checks\` contexts its ` +
        `own \`main\` ruleset declares (\`ruleset_library.${rulesetName}\`), as a set. A SHORT ` +
        `list is the jodidaniel.com#156 defect: the nudge calls pulls.merge() having established ` +
        `only some of what branch protection requires, and is safe only for as long as the ` +
        `ruleset answers 405 on its behalf. An EXTRA or WRONG entry is the opposite failure — ` +
        `the nudge waits forever for a context no run reports, and stuck-PR recovery is silently ` +
        `off. Change repo-settings.yml and this caller together. NOTE the manifest read here is ` +
        `the copy pinned at this site's platform_ref, so if you have just changed it, this site ` +
        `sees the change only once its platform_ref is bumped.`,
    ).toEqual([...declared].sort());
  });
});

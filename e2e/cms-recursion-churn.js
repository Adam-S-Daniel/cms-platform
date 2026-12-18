// @lane: local — pure data + decision; no browser, no network, no fs
/*
 * Single source of truth for each real-prod loop's *self-churn* set —
 * the paths a loop's own specs mutate and that Decap then auto-merges
 * back to `main` as a normal part of running the loop. The
 * `.github/actions/cms-recursion-gate` composite calls `shouldRunLoop()`
 * to decide, on a `push` to main, whether the push is the loop feeding
 * itself (every changed file ∈ this set ⇒ SKIP) or carries a real
 * machinery change (anything else ⇒ RUN).
 *
 * Why this replaces the old `publish: ` head-commit guard: the guard
 * assumed every loop merge lands via cms-editorial-workflow.yml's
 * `enablePullRequestAutoMerge` `commitHeadline: "publish: …"`. It does
 * not. Decap's synchronous "Publish Now" squash and its git-data-API
 * delete land the canary on `main` with Decap's own
 * `Update {{collection}} "{{slug}}"` / `Delete …` template — no
 * `publish: ` prefix — so the guard never matched and the loop re-fired
 * itself (e.g. cms-unpublish-republish.spec.js's
 * `_posts/2024-01-02-e2e-unpublish-canary.md` merges land as
 * `Update Post "…"`). A changed-files gate is message-format
 * independent and also closes the symmetric latent false-skip the
 * message guard had on a real `publish: ` squash that also touched
 * machinery.
 *
 * Keep each entry annotated with the spec that churns it; the
 * cross-check in e2e/cms-recursion-churn.test.js asserts every spec's
 * FIXTURE_PATH is covered so this can't silently drift.
 */
const { CANARIES } = require("./canary-content");

// _e2e/canary-{post,page,project}.md — reuse the descriptors so this
// list can never drift from canary-content.js (single source).
const CANARY_PATHS = CANARIES.map((c) => c.path);

// loop key → glob patterns. `*` matches WITHIN one path segment only
// (never `/`); every pattern is full-path anchored. The only globs
// here are exact paths plus one `prefix-*.<ext>` form per throw-away
// fixture, so a tiny in-module matcher beats pulling in minimatch for
// this handful of trivial patterns.
const SELF_CHURN = {
  // cms-publish-loop-host.yml runs FIVE specs serially:
  host: [
    ...CANARY_PATHS, //                              cms-publish-loop.spec.js
    "_e2e/canary-delete-*.md", //                    cms-delete-published.spec.js (throw-away)
    "_posts/2024-01-02-e2e-unpublish-canary.md", //  cms-unpublish-republish.spec.js
    "_tags/e2e-tags-canary-*.md", //                 cms-tags-lifecycle.spec.js (throw-away)
    "_media/e2e-publish-loop-*.md", //              cms-publish-loop-single-page.spec.js (throw-away, #1068; `{{slug}}` names)
    "_media/0-e2e-publish-loop-*.md", //            the same, under a `{{weight}}-{{slug}}` media slug
    "_data/e2e_publish_loop.yml", //                cms-publish-loop-single-page.spec.js Leg B (#1367)
  ],
  // cms-media-roundtrip.yml runs cms-media-roundtrip.spec.js. Ephemeral
  // per-run post + throw-away upload, both segment-anchored prefix globs
  // (#1771 step 4): the spec CREATES + DELETES them within a run, so each
  // create/delete auto-merge to main is the loop feeding itself.
  media: [
    "_posts/2099-12-31-e2e-media-roundtrip-*.md", //         ephemeral per-run post
    "assets/images/uploads/e2e-media-roundtrip-*.png", //    throw-away upload
    "_data/e2e_publish_loop.yml", //                         cms-media-roundtrip-single-page.spec.js (#1367)
  ],
  // cms-publish-loop-prod.yml runs cms-publish-loop-prod-mutate.spec.js.
  // Ephemeral per-run born-published post (#1771 step 4) — the create AND
  // delete auto-merges back to main are the loop's own self-churn.
  prod: [
    "_posts/2099-12-31-e2e-prod-mutate-*.md", //             ephemeral per-run post
  ],
};

function globToRegExp(glob) {
  // Escape regex metachars (NOT `*`), then `*` → `[^/]*` so a pattern
  // can only match within a single path segment.
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  return new RegExp("^" + escaped.replace(/\*/g, "[^/]*") + "$");
}

const COMPILED = Object.fromEntries(
  Object.entries(SELF_CHURN).map(([loop, globs]) => [loop, globs.map(globToRegExp)]),
);

// Is a single repo-relative path part of `loop`'s self-churn set?
function isSelfChurn(loop, p) {
  const res = COMPILED[loop];
  if (!res) throw new Error(`Unknown loop: ${loop}`);
  return res.some((re) => re.test(p));
}

// A single repo-relative path that a PLATFORM-VERSION BUMP touches: the
// canonical pin (platform.lock), the gem tag (Gemfile / Gemfile.lock), a
// reusable `uses:@<ref>` / composite-SHA pin under .github/workflows/, or the
// crons it moves into .github/scheduler.yml (read by the fleet scheduler, never
// by the site build; jodidaniel.com's v0.1.228 bump fired all three loops). (The
// bump-only gate below additionally requires platform.lock to be present, so
// this set is deliberately broad — a workflow-LOGIC edit alone, with no
// platform.lock, won't trip the gate.)
function isBumpArtifact(p) {
  return (
    p === "platform.lock" ||
    p === "Gemfile" ||
    p === "Gemfile.lock" ||
    p === ".github/scheduler.yml" ||
    /^\.github\/workflows\/.+\.ya?ml$/.test(p)
  );
}

// A doc that CANNOT change the built site, so its presence in a bump push does
// not make the push "a real machinery change". These are exactly the paths the
// deploy workflows already `paths-ignore`, so nothing the loops verify can
// differ because of them.
//
// WHY THIS EXISTS (observed live, adamdaniel.ai 2026-08-07). The bump-only gate
// below required EVERY changed path to be a version pin. A bump PR is the natural
// place to land a doc correction that goes with the bump — and one AGENTS.md
// commit was enough to fail `every(isBumpArtifact)`, so the gate said RUN, all
// THREE prod loops fired on the same push, and because they share the
// `prod-mutating-loop` concurrency group (which holds an in-flight run but DROPS
// a co-arriving sibling), media-roundtrip's heavy job was CANCELLED outright
// (run 31185014802) while host-loop's survived. #70's disjoint-push-trigger fix
// cannot prevent that: a bump rewrites the @ref in EVERY loop's own workflow
// file, which is each loop's own trigger path, so a bump always fires all three.
// The skip is the only thing standing between a bump and a cancelled loop.
function isNonDeployingDoc(p) {
  return (
    p === "AGENTS.md" ||
    p === "CLAUDE.md" ||
    p === "README.md" ||
    p === "LICENSE" ||
    p.startsWith("docs/")
  );
}

// Is this push a PLATFORM-VERSION BUMP and nothing else that could change the
// site? A bump always rewrites platform.lock and touches the version pins
// (workflows @ref + gem tag); a doc that the deploy already ignores rides along
// harmlessly. Requiring platform.lock to be present distinguishes a real bump
// from an unrelated workflow-logic edit (which would NOT touch platform.lock and
// so must still RUN the loop) — and a bump PR that also changes real site
// content or a script still fails this and correctly RUNS.
function isBumpOnlyPush(changedPaths) {
  return (
    changedPaths.includes("platform.lock") &&
    changedPaths.every((p) => isBumpArtifact(p) || isNonDeployingDoc(p))
  );
}

// The one loop a platform-version-bump-only push runs. A bump rewrites the
// @ref pin in EVERY loop's own workflow file, so all of them fire on it; they
// share the `prod-mutating-loop` group, which drops a co-arriving sibling, so
// at most one may run. The host loop is the one every consumer has (the
// single-page bio runs cms-publish-loop-single-page.spec.js through it), and
// it loads the production admin, publishes, deletes and checks the live URL.
// The cms-recursion-gate composite skips even this one when the bump is off
// the publish path (e2e/publish-path.js).
const BUMP_LOOP = "host";

// RUN (true) iff the push carries a real machinery change. SKIP (false) when
// either (a) every changed file ∈ the loop's self-churn set (the loop fed
// itself), OR (b) the push is a platform-version-bump-only change and this is
// not BUMP_LOOP.
//
// Case (b) used to skip EVERY loop, on the theory that the bump PR's own e2e
// and deploy validated it. They run against the preview build, never against
// production's admin host or the real publish chain, so three releases broke
// production and nothing noticed until the next day's scheduled run:
// v0.1.96 hid the Status menu four write specs still clicked (#382), v0.1.99's
// admin read GitHub through a 60 s browser cache (#386), and v0.1.215's
// vendored Decap path held an "@" the admin host answers 404 to, leaving
// /admin blank on both sites (adamdaniel.ai #5456). The manual
// "dispatch a real cycle after a bump" rule (docs/CONTRIBUTING.md) was not
// followed for any of them. So the host loop now runs on the bump push itself;
// it waits for the bump's deploy-production first (await-prod-deploy), which is
// what the old skip's "racing canary" (the jodidaniel host-loop reflect-race)
// needed. The other loops still skip, so only one enters the shared lane.
// `changedPaths` MUST be a non-empty array of repo-relative paths: the composite
// handles the branch-create / unreachable-before / diff-error / empty-set cases
// by failing OPEN (run) *before* calling this, so this function stays pure.
function shouldRunLoop(loop, changedPaths) {
  if (!COMPILED[loop]) throw new Error(`Unknown loop: ${loop}`);
  if (!Array.isArray(changedPaths) || changedPaths.length === 0) {
    throw new Error("shouldRunLoop: changedPaths must be a non-empty array");
  }
  if (isBumpOnlyPush(changedPaths)) return loop === BUMP_LOOP; // (b) bump only
  return changedPaths.some((p) => !isSelfChurn(loop, p)); // (a) self-churn skip
}

module.exports = {
  SELF_CHURN,
  BUMP_LOOP,
  shouldRunLoop,
  isSelfChurn,
  isBumpArtifact,
  isBumpOnlyPush,
};

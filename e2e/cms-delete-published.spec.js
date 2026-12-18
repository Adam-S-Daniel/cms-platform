// @lane: real — drives Decap delete UI end-to-end against prod
// @select-skip-when-head-ref-prefix: cms/
//
// On `cms/*` PRs (Decap-opened editorial PRs) this spec self-skips at
// runtime — RUN_HOST_REPO_PUBLISH_LOOP is unset on the standard PR
// matrix — so selecting + bringing it up just to no-op is pure waste.
// The dedicated cms-publish-loop-host workflow runs it nightly.

/*
 * UI-driven coverage for the "Delete published entry" path. Decap's
 * delete UI uses the GitHub git data API directly (POST /git/trees →
 * POST /git/commits → PATCH /git/refs/heads/main); auto-merge engages
 * on the resulting `cms/<col>/<slug>` PR exactly like Save does, and
 * cms-editorial-workflow.yml's `auto-merge-when-ready` job lands the
 * delete once required checks pass.
 *
 * (Historical note: Decap was previously assumed to call
 * DELETE /repos/.../contents/{path}, hit the main-branch ruleset's
 * 422 "rule violations", and bounce off a shim → delete-via-pr.yml
 * recovery path. That recovery never fired because Decap's actual
 * code uses the git data API. The shim's DELETE intercept and the
 * workflow were removed once the spec confirmed the user-facing
 * contract — URL 404s — held without them.)
 *
 * Gating: identical to cms-publish-loop.spec.js's host loop —
 * RUN_HOST_REPO_PUBLISH_LOOP=1 plus a CMS_E2E_PAT must be set.
 * Runs against the same prod admin (https://adamdaniel.ai/admin/) so
 * a single dedicated workflow can drive both this and the publish
 * loop nightly.
 *
 * Fixture model: this spec creates and then deletes its own throw-
 * away `_e2e/canary-delete-<runId>.md` file. A crash mid-flow leaves
 * a recognisable, dated stub on main rather than damaging a checked-
 * in fixture. Both the seed and the delete go through the Decap UI:
 *
 *   - Seed: click "+ New E2E Canary" in the e2e collection list,
 *     fill Title + Body, Save → cms/e2e/<slug> PR opens, drive
 *     Status:Draft → Ready and Publish → Publish Now to engage
 *     auto-merge. Lands on main; deploy-production publishes the
 *     URL.
 *   - Delete: navigate to the just-created entry, click "Delete
 *     published entry", confirm via native confirm() (persistent
 *     dialog handler), wait for the URL to 404.
 *
 * No back doors — both halves are UI-driven per AGENTS.md "Never
 * bypass the UI in a UI test." On test failure, the afterAll
 * harness closes this run's in-flight create PR, checks main, and opens a parallel
 * `cms/e2e-fixture/remove-…` PR if the throw-away fixture is still
 * on main.
 */
const path = require("node:path");
const { test, expect } = require("./base");
const { seedDecapAuth, getPat, HOST_REPO } = require("./decap-pat");
const {
  gh,
  addLabel,
  getPullRequest,
  waitForCmsPullRequest,
  waitForMerge,
  makeDeployQueueExtender,
  describeError,
} = require("./github-actions-poll");
const { closeOpenPrsAddingFile, readFileOnRef, removeFixtureViaPr } = require("./cms-fixture-pr");
const {
  reopenForPublishedDelete,
  confirmEditorDelete,
  clickEditorDelete,
  publishViaUi,
} = require("./cms-editor-ui");
const { waitForChangeReflected } = require("./deploy-pill");
const { prodTarget } = require("./cms-host");
const { hiddenFixtureProblems } = require("./public-surface-check");
const { guard } = require("./base-collections-guards");

// #33/#21 — resolved the same way the registered specs do so the guard reads
// identically and the drift lint can match it.
const SITE_ROOT = process.env.SITE_ROOT || path.resolve(__dirname, "..");

// Fixed-prod loop, resolved through the shared cms-host resolver
// (byte-identical to the old literals) so prod/preview can't drift.
const { host: PROD_HOST, adminUrl: PROD_ADMIN, pillId: PILL_PROD } = prodTarget();

// The delete spec runs two editorial-workflow auto-merge cycles end
// to end:
//   1. The cms/e2e/<slug> PR Decap opens when Save is clicked on the
//      "+ New E2E Canary" form (replaces the earlier seedFixtureViaPr
//      back door).
//   2. The cms/<col>/<slug> PR Decap opens when "Delete published
//      entry" is clicked — Decap PATCHes the git ref directly via
//      the data API; auto-merge engages once required checks pass.
//      This is the real subject of the test.
// Each is roughly the same shape (validate-content + auto-merge +
// deploy-production + CloudFront propagation), capping out around
// 12-15 min. Plus the in-browser drive of two full publish chains.
// 80 min envelope (bumped from 40): the delete leg now waits for the
// create PR to actually MERGE (waitForMerge, 30-min budget) and reopens
// the entry in the PUBLISHED state (reopenForPublishedDelete, up to a
// 25-min resync) before deleting -- mirroring
// cms-publish-loop-prod-mutate.spec.js -- which lengthens the serial
// runtime. Also accommodates concurrent CI on busy days where the
// required-check matrix queues up.
//
// Retries stay disabled — this test mutates real state, so a retry
// just re-runs the same broken chain after wasting another 30 min.
// Failures here are almost never transient.
const TEST_TIMEOUT_MS = 80 * 60 * 1000;

test.describe.configure({
  mode: "serial",
  timeout: TEST_TIMEOUT_MS,
  retries: 0,
});

// Module-scoped handle so the afterAll safety-net harness can see the
// runId/slug/filePath generated inside the test. The forward leg is the
// delete itself; if it succeeds the file is gone from main and the
// harness no-ops. If it fails (test threw mid-flow), the harness opens
// a fixture-cleanup PR so the next run starts clean.
let pendingFixture = null;

async function fileExistsOnMain(filePath) {
  return (await readFileOnRef({ ref: "main", filePath })) !== null;
}

async function tryHardDelete(filePath, slug, runId, message) {
  // Cleanup fallback; throws if the removal PR fails. The Decap UI's delete normally removes the
  // fixture via the cms/<col>/<slug> auto-merge path during the test
  // flow; this fallback runs only on test failure when the file is
  // still on main. Direct DELETE /contents/{path} on main is blocked
  // by the ruleset, so we open a labelled fixture-removal PR and let
  // auto-merge land it (same path the success case uses, just
  // initiated from cleanup).
  try {
    await removeFixtureViaPr({
      slug,
      runId,
      filePath,
      message,
      prTitle: message,
      prBody:
        `Cleanup PR opened by \`cms-delete-published.spec.js\` after a test ` +
        `failure left the throw-away fixture on main. Auto-merges via ` +
        `\`cms/ready\`.`,
    });
    console.warn(`[cleanup] removed ${filePath} via fixture-cleanup PR`);
  } catch (e) {
    // Loud: the fixture is on main and nothing is removing it.
    throw new Error(
      `[cleanup] ${filePath} is on main and the fixture-cleanup PR failed: ${describeError(e)}`,
    );
  }
}

test(
  "Delete published entry — UI click → public URL 404s",
  { tag: ["@admin-write"] },
  async ({ page }) => {
    test.skip(!getPat(), "CMS_E2E_PAT not set — host-repo delete-published spec disabled.");
    // Same opt-in as cms-publish-loop.spec.js so this also only fires
    // inside the dedicated cms-publish-loop-host workflow.
    test.skip(
      process.env.RUN_HOST_REPO_PUBLISH_LOOP !== "1",
      "RUN_HOST_REPO_PUBLISH_LOOP not set — delete-published spec is opt-in.",
    );
    // #33/#21 — a base_collections:[] consumer (single-page bio) renders no Posts
    // sidebar link / e2e canary collection, so "Load production admin" would wait
    // 60s for a /^Posts$/ link that never appears. Skip green on such a consumer;
    // run in full where the e2e+posts collections are kept.
    test.skip(...guard(SITE_ROOT, "cms-delete-published.spec.js"));

    // Title shape is chosen so Decap's title→slug derivation matches the
    // slug we predict client-side. Lowercase + spaces only — Decap's
    // default slugify lowercases and replaces non-alphanumerics with `-`,
    // so `Canary delete 1234567890` → `canary-delete-1234567890`. Keep
    // the title to plain ASCII letters/digits/spaces; otherwise the
    // derived slug may not match the predicted one and downstream URL
    // assertions break.
    const runId = Date.now();
    const slug = `canary-delete-${runId}`;
    const filePath = `_e2e/${slug}.md`;
    const title = `Canary delete ${runId}`;
    const publicUrl = `${PROD_HOST}/e2e/${slug}/`;
    pendingFixture = { runId, slug, filePath };

    test.info().annotations.push({
      type: "fixture-path",
      description: filePath,
    });

    // ── Set up persistent dialog + network trace listeners up-front ────
    //
    // PERSISTENT dialog handler — Decap's "Delete published entry" path
    // uses a native confirm() dialog. Playwright's default behavior is
    // to AUTO-DISMISS dialogs that have no listener, which Decap
    // interprets as "user cancelled" and aborts the delete chain. The
    // earlier `page.once("dialog", ...)` was set AFTER the trigger
    // click, so any dialog that appeared during the click was already
    // auto-dismissed by the time the listener registered. Set the
    // persistent listener BEFORE any user interaction so every dialog
    // any flow (create, publish, delete) raises gets accepted.
    page.on("dialog", (d) => d.accept());

    // Broad network trace: log every GitHub API request + response
    // during the spec, plus any console / page error. This is the
    // diagnostic surface a future failure points at — narrower filters
    // previously hid the fact that Decap wasn't calling DELETE /contents
    // at all because the confirm() was being auto-rejected.
    page.on("request", (req) => {
      const method = req.method();
      const url = req.url();
      if (/api\.github\.com\/repos\/Adam-S-Daniel\/adamdaniel\.ai\//.test(url)) {
        console.info(`[trace] ${method} → ${url}`);
      }
    });
    page.on("response", (res) => {
      const url = res.url();
      if (/api\.github\.com\/repos\/Adam-S-Daniel\/adamdaniel\.ai\//.test(url)) {
        console.info(`[trace] ${res.status()} ${res.request().method()} ← ${url}`);
      }
    });
    page.on("console", (msg) => {
      const t = msg.type();
      if (t === "error" || t === "warning") {
        console.info(`[trace] console.${t}: ${msg.text()}`);
      }
    });
    page.on("pageerror", (err) => {
      console.warn(`[trace] pageerror: ${err && err.message}`);
    });

    await seedDecapAuth(page);

    // ── 0. Open admin ──────────────────────────────────────────────
    await test.step("Load production admin", async () => {
      await page.goto(PROD_ADMIN, { waitUntil: "domcontentloaded" });
      await expect(page.getByRole("link", { name: /^Posts$/i })).toBeVisible({
        timeout: 60_000,
      });
    });

    // ── 1. Create the throw-away canary via UI ─────────────────────
    //
    // Direct URL nav to the e2e collection's "new entry" form is more
    // deterministic than clicking "+ New E2E Canary" from the
    // collection list (no listing-render race). The route is the same
    // one the button would navigate to. Editorial workflow is on, so
    // Save creates a cms/e2e/<slug> PR — auto-merge engages once
    // Status:Ready is set. The slug Decap derives MUST match the slug
    // we predicted from the title (see comment above).
    await test.step("Open + New E2E Canary form (collections/e2e/new)", async () => {
      await page.goto(`${PROD_ADMIN}#/collections/e2e/new`, {
        waitUntil: "domcontentloaded",
      });
      await expect(page.getByRole("textbox", { name: /^Title$/i })).toBeVisible({
        timeout: 30_000,
      });
    });

    await test.step("Fill Title and Body", async () => {
      await page.getByRole("textbox", { name: /^Title$/i }).fill(title);
      // The e2e collection's body is `widget: text` (plain textarea),
      // NOT `widget: markdown`. The switch happened in commit 0346acc
      // ("fix(cms): canary e2e body uses widget: text to defeat Slate
      // newline-doubling") — see PR #882 for the case study and
      // `e2e/canary-content.test.js` for the lock-down lint. The old
      // contenteditable selector left here pointed at the Slate
      // markdown editor; on a `widget: text` form it matches nothing
      // and `body.click()` times out at 30s.
      //
      // The `:visible` filter is required on the NEW-entry form (this
      // spec navigates to `#/collections/e2e/new`) — that form renders
      // an extra `<textarea tabindex="-1" aria-hidden="true">` clipboard
      // shadow input, and an unqualified `textarea.last()` picks that
      // hidden textarea up instead of the visible body field. Sibling
      // specs (cms-publish-loop) navigate to
      // an EXISTING entry edit page (`/collections/e2e/entries/<slug>`)
      // which doesn't render that hidden textarea, so a plain
      // `textarea.last()` works there. The `:visible` pseudo-class is
      // a Playwright built-in (precedent: cms-smoke.spec.js:250).
      const body = page.locator("textarea:visible").last();
      await body.click();
      await body.pressSequentially(
        `Throw-away fixture from run ${runId}. Used by cms-delete-published.spec.js to exercise the editorial-workflow delete path.`,
      );
    });

    await test.step("Save → opens cms/e2e/<slug> PR via editorial workflow", async () => {
      await page.getByRole("button", { name: /^Save$/i }).click();
      // editorial_workflow Save: stays disabled after, toolbar swaps to
      // a Status:<state> button. Wait for the "Changes saved" toast as
      // the canonical signal the cms PR was opened.
      await expect(page.getByText(/Changes saved/i).first()).toBeVisible({
        timeout: 60_000,
      });
    });

    // Publish THROUGH THE ONE DOOR the production shell actually offers (#382).
    // This spec drives PROD_ADMIN — `index.html`, the only shell that loads
    // one-door-publish.js + publish-button.js — so Decap's `Status: Draft`
    // dropdown is CSS-hidden and `getByRole` cannot see it. The hand-rolled
    // Status→Ready + Publish→Publish Now pair that used to live here timed out
    // on every run for that reason. publishViaUi() picks the platform button on
    // this shell and keeps Decap's own controls for the shells that still have
    // them. The downstream contract is unchanged: the platform button arms
    // `cms/ready`, which is exactly what auto-merge-when-ready fires on.
    await test.step("Publish via the editor's one Publish control (arms cms/ready)", async () => {
      await publishViaUi(page);
    });

    // -- 1b. Find the create cms/... PR Decap opened; label cms/ready.
    // Capturing the create PR number lets the delete leg wait for its REAL
    // merge before reopening the entry for the published-delete path
    // (mirrors cms-publish-loop-prod-mutate.spec.js). addLabel is
    // belt-and-braces; the Publish-Now shim already labels cms/ready.
    let createPrNumber = null;
    // The cms/* delete PR found (and labelled) in step 4b, if Decap opened one.
    let deletePrNumber = null;
    await test.step("Wait for Decap to open the create cms/... PR, label cms/ready", async () => {
      const pr = await waitForCmsPullRequest({
        base: "main",
        filePath,
        // The marker must appear in the file's DIFF CONTENT (waitForCmsPullRequest
        // checks f.patch.includes), not the path. This spec drives Decap's UI
        // (no composePost), so the hyphenated `slug` lands only in the FILENAME,
        // never the frontmatter; the runId IS in the title + body. Use it.
        canaryMarker: String(runId),
        timeoutMs: 5 * 60 * 1000,
      });
      expect(pr.number, "Decap create PR number").toBeGreaterThan(0);
      createPrNumber = pr.number;
      await addLabel({ prNumber: pr.number, label: "cms/ready" });
    });

    // ── 2. Wait for the canary URL to land on the public site ──────
    //
    // The cms/e2e/<slug> PR auto-merges, deploy-production runs, and
    // the URL becomes 200 with the title rendered. waitForChangeReflected
    // also pins the prod pill in its terminal-hidden state so we don't
    // confuse "deploy in progress" with "deploy never ran." The runtime
    // budget covers the full chain (validate-content + auto-merge +
    // deploy-production + CDN propagation).
    await test.step("Wait for /e2e/<slug>/ to publish (and pill terminal-hidden)", async () => {
      await waitForChangeReflected({
        page,
        pillId: PILL_PROD,
        urlCheck: async () => {
          const res = await page.request.get(publicUrl, {
            maxRedirects: 0,
            failOnStatusCode: false,
          });
          if (res.status() !== 200) return false;
          return (await res.text()).includes(title);
        },
        // Cms PR cycle (validate-content + auto-merge + deploy-production
        // + CDN propagation), generous margin for queued runners.
        urlTimeoutMs: 15 * 60 * 1000,
        // #215: the create PR is captured above, so a still-unmerged PR is
        // reported as "awaiting <check>" instead of "the chain never fired"
        // (an idle deploy lane is EXPECTED before the merge).
        onBudgetExhausted: makeDeployQueueExtender({
          getPr: () => getPullRequest({ prNumber: createPrNumber }),
        }),
      });
    });

    await test.step("The public cannot find it: no page, sitemap or feed shows it (#1367)", async () => {
      expect(
        await hiddenFixtureProblems({
          host: PROD_HOST,
          markers: [slug, title],
          fixturePath: `/e2e/${slug}/`,
        }),
      ).toEqual([]);
    });

    // -- 2b. Wait for the create PR to actually merge (not just the
    // synthetic Publish-Now ack). The delete leg must not reopen the entry
    // until the create PR's cms/* branch is truly gone, else Decap reloads
    // it as an OPEN editorial draft ("Delete unpublished entry", drops only
    // the draft branch, never main) and the URL never 404s. Mirrors
    // cms-publish-loop-prod-mutate.spec.js.
    await test.step("Wait for the create PR to actually merge (not just the synthetic Publish-Now ack)", async () => {
      expect(createPrNumber, "create PR number captured for merge wait").toBeTruthy();
      await waitForMerge({ prNumber: createPrNumber, timeoutMs: 30 * 60 * 1000 });
    });

    // ── 3. Re-open the canary entry editor for the delete leg ──────
    //
    // CRITICAL (mirrors cms-publish-loop-prod-mutate.spec.js): after the
    // Publish-Now shim's synthetic merged:true, the create PR's cms/*
    // branch lingers until the REAL auto-merge lands. Re-navigating during
    // that window reloads the entry as an OPEN editorial draft ("Delete
    // unpublished entry" -> drops only the draft branch, never main) and
    // the URL never 404s. reopenForPublishedDelete poll-reloads until Decap
    // drops the (now-merged) editorial entry and shows the PUBLISHED file
    // ("Delete published entry", no Status chip), and only THEN returns.
    await test.step("Re-open the throw-away canary entry in PUBLISHED state for the delete leg", async () => {
      await reopenForPublishedDelete(page, `${PROD_ADMIN}#/collections/e2e/entries/${slug}`, {
        crossCheck: () => fileExistsOnMain(filePath),
        adminUrl: PROD_ADMIN,
      });
    });

    // ── 4. Click "Delete published entry" (hits the shim) ──────────
    await test.step("Click the editor's Delete button -> opens delete-from-main cms/... PR", async () => {
      // confirmEditorDelete arms a POST /git/trees watcher BEFORE the click
      // and AWAITS it as positive proof Decap dispatched the delete -- a
      // silent no-op throws HERE (the real fault site) instead of 900s later
      // in the URL-404 wait (#1815 delete-phase). It also installs the
      // native-confirm auto-accept + forward-compat in-app modal-confirm, so
      // no inline confirm click is needed. The persistent page.on("dialog")
      // accepter set at the top of the test accepts the native confirm().
      // Mirrors cms-publish-loop-prod-mutate.spec.js.
      await confirmEditorDelete(page, () => clickEditorDelete(page));
    });

    // -- 4b. Label the delete cms/... PR cms/ready if Decap opened one.
    // Decap's "Delete published entry" commits the delete via the git data
    // API; the terminal ref update is 422'd by branch protection and
    // admin/publish-via-auto-merge.js recovers it by opening a cms/* delete
    // PR labelled cms/ready. Re-label it (idempotent) so auto-merge lands +
    // deploys the delete. Mirrors cms-publish-loop-prod-mutate.spec.js.
    await test.step("Label the delete cms/... PR cms/ready if Decap opened one", async () => {
      const deadline = Date.now() + 90_000;
      while (Date.now() < deadline) {
        let prs = [];
        try {
          prs = await gh(`/repos/${HOST_REPO}/pulls?state=open&base=main&per_page=50`);
        } catch (_) {
          /* transient -- retry */
        }
        const cmsPrs = (prs || []).filter(
          (pr) => pr.head && typeof pr.head.ref === "string" && pr.head.ref.startsWith("cms/"),
        );
        let labelled = false;
        for (const pr of cmsPrs) {
          let files;
          try {
            files = await gh(`/repos/${HOST_REPO}/pulls/${pr.number}/files?per_page=100`);
          } catch (_) {
            continue;
          }
          const removesPost = files.some((f) => f.filename === filePath && f.status === "removed");
          if (removesPost) {
            try {
              await addLabel({ prNumber: pr.number, label: "cms/ready" });
            } catch (e) {
              console.warn(`[delete-published] could not label PR #${pr.number}: ${describeError(e)}`);
            }
            labelled = true;
            deletePrNumber = pr.number;
            break;
          }
        }
        if (labelled) break;
        await new Promise((r) => setTimeout(r, 6000));
      }
      // Not finding a PR is fine -- Decap committed the delete straight to main.
    });

    // ── 5. Wait for the URL to 404 (and pill terminal-hidden) ──────
    //
    // After the delete click, Decap may unmount the deleted entry's
    // editor and navigate to the collection list. The pill is only
    // injected into an entry editor's toolbar, so navigate to a SIBLING
    // entry (canary-page is stable and unmutated) for a stable pill
    // mount point. Then poll the public URL until it 404s, watching
    // the pill for failure transitions and finally asserting it lands
    // in its terminal hidden state.
    await test.step("Wait for the URL to 404 (and pill terminal-hidden)", async () => {
      await page.goto(`${PROD_ADMIN}#/collections/e2e/entries/canary-page`, {
        waitUntil: "domcontentloaded",
      });
      await expect(page.getByRole("textbox", { name: /^Title$/i })).toBeVisible({
        timeout: 60_000,
      });
      await waitForChangeReflected({
        page,
        pillId: PILL_PROD,
        urlCheck: async () => {
          const res = await page.request.get(publicUrl, {
            maxRedirects: 0,
            failOnStatusCode: false,
          });
          const status = res.status();
          return status >= 400 && status < 500;
        },
        // 12 min covers the long delete chain (dispatch + PR open +
        // validate-content + auto-merge + deploy-production + CDN
        // propagation) with margin, in case runners are saturated.
        urlTimeoutMs: 12 * 60 * 1000,
        // The 12 min include the delete PR's whole required-check run
        // (site-verify alone took 10.5 min in adamdaniel.ai run 39299445166).
        // With the delete PR captured, an unmerged PR extends instead of
        // reading as "the chain never fired" (#215), and a merge seconds
        // before the probe waits for GitHub to create the deploy run.
        onBudgetExhausted: makeDeployQueueExtender(
          deletePrNumber ? { getPr: () => getPullRequest({ prNumber: deletePrNumber }) } : {},
        ),
      });
    });

    // Defensive: throw if the delete didn't actually land. The
    // urlCheck above is the gate; this is just a clearer error if
    // something raced past it.
    await test.step("Confirm the canary's public URL 404s", async () => {
      const res = await page.request.get(publicUrl, {
        maxRedirects: 0,
        failOnStatusCode: false,
      });
      const status = res.status();
      if (status < 400 || status >= 500) {
        throw new Error(`${publicUrl} returned ${status} — expected 4xx after delete + deploy.`);
      }
    });
  },
);

// Safety-net harness: the spec's forward leg IS the cleanup (UI delete
// removes the file from main). If the test body completes successfully,
// the file is gone from main and no open PR adds it — harness
// no-ops. If the test failed mid-flow (workflow stuck, shim 422 not
// caught, etc.), the throw-away fixture is still on main and the
// harness opens a fixture-cleanup PR so the next run starts clean.
// Direct DELETE /contents on main is blocked by the ruleset; the
// fixture-PR path mirrors the success case.
test.afterAll(async () => {
  if (!pendingFixture) return; // test never ran (skipped)
  if (!getPat()) return; // PAT-less runs can't write anyway
  const { filePath, slug, runId } = pendingFixture;

  // #689 — stop this run's in-flight create PR FIRST. The seed leg labels
  // it cms/ready, so a run that fails before the merge leaves it armed: a
  // main-only check reads "gone" and the PR merges the fixture afterwards.
  // The path carries this run's runId, so only this run's own PR can match;
  // the delete leg's PR only REMOVES the file and is left alone. Strict: an
  // API error throws instead of reading as "nothing in flight".
  const { closed, merged } = await closeOpenPrsAddingFile({ base: "main", filePath });
  if (closed.length > 0) {
    console.warn(
      `[cleanup-harness] closed in-flight PR(s) ${closed.map((n) => `#${n}`).join(", ")} still adding ${filePath}`,
    );
  }
  if (merged.length > 0) {
    console.warn(
      `[cleanup-harness] PR(s) ${merged.map((n) => `#${n}`).join(", ")} merged ${filePath} before the close took effect`,
    );
  }

  // Then check main. Only a 404 means absent; any other error throws.
  const stillThere = (await readFileOnRef({ ref: "main", filePath })) !== null;
  if (!stillThere) {
    console.log(
      `[cleanup-harness] ${filePath} not on main and no open PR adds it — no safety net needed`,
    );
    return;
  }
  console.warn(
    `[cleanup-harness] ${filePath} still on main after the test; opening fixture-cleanup PR to remove it`,
  );
  await tryHardDelete(
    filePath,
    slug,
    runId,
    `test(canary): cleanup throw-away delete fixture run ${runId}`,
  );
});

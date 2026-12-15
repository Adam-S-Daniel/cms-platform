// @lane: real — uploads a real image into a single-page site's settings entry on prod through Decap → GitHub, then restores and deletes it
// @select-skip-when-head-ref-prefix: cms/
//
// On `cms/*` PRs (Decap-opened editorial PRs) this spec self-skips at
// runtime — CMS_E2E_PAT and the RUN_* gate aren't wired into the standard PR
// matrix — so selecting it just to no-op is pure waste. The media round-trip
// workflow (cms-media-roundtrip.yml) runs it on a single-page site.

/*
 * Real media round trip for a SINGLE-PAGE site (#1068).
 *
 * cms-media-roundtrip.spec.js uploads its image into a throw-away post. A
 * single-page consumer (`cms.base_collections: []`, jodidaniel.com) has no
 * posts collection and no folder collection with an image field, so this spec
 * round-trips an image through the image field of the FILE entry that holds
 * the site's coming-soon switch (`cms.site_gate.path`): on jodidaniel.com,
 * Site Settings' "Link Preview Image" (`share.image` in _data/settings.yml).
 * That picture only ever reaches og:image meta, never the visible page, so a
 * daily test picture stays off the page after go-live too. The field, its
 * labels and the entry route come from the site's own seam and _config.yml
 * (single-page-media-fixture.js), not from this file.
 *
 *   1. Open the entry, upload a per-run-unique PNG through the field's media
 *      library ("Choose different image" → Upload → Choose selected).
 *   2. Save → Status:Ready → Publish now → cms PR → auto-merge → deploy.
 *   3. The image URL on prod serves 200 with real bytes.
 *   4. Re-open the entry as a published entry, choose the ORIGINAL picture back
 *      in the media library (or "Remove image" when the field was empty),
 *      publish again, wait for the merge and its deploy.
 *   5. The parsed data file equals the original; the coming-soon switch above
 *      all is unchanged.
 *   6. Delete the upload through the "Images & files" library modal → cms PR
 *      → auto-merge → deploy; the image URL 404s.
 *
 * Resting state: the data file's data as it was, no upload, no open PR, no
 * `cms/` branch. Decap re-serializes a data file it saves, so the restore is
 * judged on the parsed data (sameData), never on bytes, and YAML comments in
 * that file do not survive the first run.
 *
 * What the spec asserts through the API is read-only observation of merged
 * state. Every write to the site goes through the editor UI. The afterAll
 * safety net is the one API writer: harness hygiene for a run that died
 * mid-flow (a restore PR with the original bytes, a removal PR for a leftover
 * upload), through `cms/ready`.
 *
 * Gating:
 *   - `RUN_PROD_MUTATE_PLAYGROUND=1` (cms-media-roundtrip.yml sets it).
 *   - The site must be single-page (`cms.base_collections: []`); a site that
 *     keeps `posts` runs cms-media-roundtrip.spec.js instead.
 *   - `CMS_E2E_PAT` must be set.
 *   - `chromium-desktop-3k` only.
 *
 * IMPORTANT: do NOT run this spec locally against a live site. It mutates the
 * real production tree. The workflow runs it daily.
 */
const fs = require("node:fs");
const path = require("node:path");
const cap = require("./site-capabilities");
const SITE_ROOT = process.env.SITE_ROOT || path.resolve(__dirname, "..");
const { test, expect } = require("./base");
const { seedDecapAuth, getPat } = require("./decap-pat");
const { readFileOnRef, removeFixtureViaPr, seedFixtureViaPr } = require("./cms-fixture-pr");
const {
  getFileTextAtRef,
  getPullRequest,
  waitForMerge,
  waitForWorkflowRun,
  makeDeployQueueExtender,
  describeError,
} = require("./github-actions-poll");
const { waitForChangeReflected } = require("./deploy-pill");
const {
  saveEntry,
  publishViaUi,
  reopenForPublishedDelete,
  openMediaLibrary,
  closeMediaLibrary,
  mediaLibraryTop,
} = require("./cms-editor-ui");
const { prodTarget } = require("./cms-host");
const { loudBail } = require("./fixture-baseline");
const { sameData } = require("./single-page-loop-fixture");
const {
  imageRoundtripTarget,
  readFieldPath,
  buildImageRoundtrip,
  restorePlan,
} = require("./single-page-media-fixture");
const {
  labelPrRemoving,
  findCmsPr,
  labelIfOpen,
  closePr,
  deleteBranch,
  closeOpenPrsRemovingFile,
  openPrsOnBranchWithMarker,
  openPrNumbersOnBranch,
} = require("./single-page-cms-prs");

const { host: PROD_HOST, adminUrl: PROD_ADMIN, pillId: PILL_PROD } = prodTarget();

const SOURCE_FIXTURE_PNG = path.join(__dirname, "fixtures", "tiny-pixel.png");

// Budgets as in cms-media-roundtrip.spec.js (#1815): a real-prod auto-merge
// regularly takes 15-30 min, and each reflect leg spans it. Two publish
// cycles plus the media delete fit inside 130 min, inside the job's 150.
// Retries are off: this mutates a real site, and a retry re-runs the same
// broken chain.
const REFLECT_TIMEOUT_MS = 30 * 60 * 1000;
const MERGE_TIMEOUT_MS = 30 * 60 * 1000;
const DEPLOY_TIMEOUT_MS = 25 * 60 * 1000;
const REOPEN_TIMEOUT_MS = 15 * 60 * 1000;
const TEST_TIMEOUT_MS = 130 * 60 * 1000;

test.describe.configure({ mode: "serial", timeout: TEST_TIMEOUT_MS, retries: 0 });

// Module-scoped handle for the afterAll safety net.
let pending = null;

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// A field's label as Decap names its control: an optional field gains an
// "(optional)" suffix, so match the label as a prefix.
function labelRe(label) {
  return new RegExp(`^${escapeRegExp(label)}(?:\\s|$)`);
}

function decodeContents(file) {
  return Buffer.from(file.content, "base64").toString("utf8");
}

// Text of a file on main, or null when it is not there. Read-only.
async function mainText(filePath) {
  const file = await readFileOnRef({ ref: "main", filePath });
  return file === null ? null : decodeContents(file);
}

function siteTarget() {
  return imageRoundtripTarget({
    seamText: fs.readFileSync(path.join(SITE_ROOT, "admin", "collections.site.yml"), "utf8"),
    configText: fs.readFileSync(path.join(SITE_ROOT, "_config.yml"), "utf8"),
  });
}

// The target image field's widget buttons ("Choose an image", "Choose
// different image", "Remove image"), by index among the entry's image fields.
function imageButton(page, target, name) {
  return page.getByRole("button", { name }).nth(target.imageIndex);
}
const CHOOSE_IMAGE = /^choose (an |different )?image$/i;
const REMOVE_IMAGE = /^remove image$/i;
const CHOOSE_SELECTED = /^(choose selected|insert)$/i;

// Pick an existing library file by name and confirm it into the field. The
// library's search box narrows a long, virtualized grid when it has one.
async function chooseFromLibrary(page, fileName) {
  const top = mediaLibraryTop(page);
  const search = top.getByPlaceholder(/search/i).first();
  if (await search.isVisible().catch(() => false)) await search.fill(fileName);
  const card = page.getByText(fileName, { exact: true }).first();
  await expect(card, `${fileName} must be listed in the media library`).toBeVisible({
    timeout: 30_000,
  });
  const choose = page.getByRole("button", { name: CHOOSE_SELECTED }).first();
  await card.click();
  // A click on an already-selected card deselects it; one more click selects it.
  if (await choose.isDisabled().catch(() => false)) await card.click();
  await expect(choose).toBeEnabled({ timeout: 10_000 });
  await choose.click();
}

test(
  "single-page media round trip — upload into a settings image field → live → restore → delete → 404",
  { tag: ["@admin-write"] },
  async ({ page }) => {
    test.skip(
      process.env.RUN_PROD_MUTATE_PLAYGROUND !== "1",
      "RUN_PROD_MUTATE_PLAYGROUND not set — only cms-media-roundtrip.yml runs this spec.",
    );
    test.skip(
      !cap.isSinglePageConsumer(SITE_ROOT),
      "site keeps the base collections (cms.base_collections is not []) — cms-media-roundtrip.spec.js covers it; this loop is for a single-page site (#1068).",
    );
    if (!getPat()) {
      loudBail(test, "CMS_E2E_PAT not set — the single-page media round trip cannot run.");
      return;
    }
    // The media library's delete and Decap's leave-page prompts are native dialogs.
    page.on("dialog", (d) => d.accept());

    const target = siteTarget();
    const runId = Date.now();
    const upload = buildImageRoundtrip({ runId });
    const imageUrlAbs = `${PROD_HOST}${upload.imageValue}`;
    const entryUrl = `${PROD_ADMIN}#${target.entryRoute}`;
    const navLink = new RegExp(`^${escapeRegExp(target.collectionLabel)}$`, "i");
    const anchor = labelRe(target.anchorLabel);
    const fieldName = target.fieldPath.join(".");

    const originalText = await mainText(target.filePath);
    expect(originalText, `${target.filePath} must exist on main`).not.toBeNull();
    const original = readFieldPath(originalText, target.fieldPath);
    const originalGate = readFieldPath(originalText, [target.gateField]);
    // Throws (and so fails the run before any write) when the original value
    // cannot be chosen back through the editor.
    const plan = restorePlan(original);
    pending = { target, upload, runId, originalText, original };
    test.info().annotations.push({ type: "fixture-path", description: target.filePath });
    test.info().annotations.push({ type: "fixture-path", description: upload.imagePath });

    await test.step("No editor already has the entry open as a draft", async () => {
      // The entry is the site owner's real content: refuse to run over, or
      // close, a draft that is theirs.
      expect(
        await openPrNumbersOnBranch(target.branch),
        `${target.branch} already has an open PR; the loop will not touch an editor's draft`,
      ).toEqual([]);
    });

    await test.step("The original picture is on main and the upload's URL 404s (unique per-run name)", async () => {
      if (plan.kind === "library") {
        expect(
          await readFileOnRef({ ref: "main", filePath: plan.filePath }),
          `${plan.filePath} (the original ${target.fieldLabel}) must be on main to be chosen back`,
        ).not.toBeNull();
      }
      const res = await fetch(imageUrlAbs, { cache: "no-store" });
      expect(res.status, `${imageUrlAbs} must not exist yet`).toBe(404);
    });

    await test.step("Load the production admin and open the entry", async () => {
      await seedDecapAuth(page);
      await page.goto(PROD_ADMIN, { waitUntil: "domcontentloaded" });
      await expect(page.getByRole("link", { name: navLink })).toBeVisible({ timeout: 60_000 });
      await page.goto(entryUrl, { waitUntil: "domcontentloaded" });
      await expect(page.getByRole("textbox", { name: anchor })).toBeVisible({ timeout: 30_000 });
    });

    await test.step(`Upload a unique image through the ${target.fieldLabel} field's media library`, async () => {
      await imageButton(page, target, CHOOSE_IMAGE).click();
      const fileInput = page.locator('input[type="file"][accept*="image"]').first();
      await fileInput.waitFor({ state: "attached", timeout: 30_000 });
      await fileInput.setInputFiles({
        name: upload.imageName,
        mimeType: "image/png",
        buffer: fs.readFileSync(SOURCE_FIXTURE_PNG),
      });
      const choose = page.getByRole("button", { name: CHOOSE_SELECTED }).first();
      await expect(choose).toBeVisible({ timeout: 30_000 });
      await expect(choose).toBeEnabled({ timeout: 30_000 });
      await choose.click();
      await expect
        .poll(async () => (await page.locator("body").innerText()).includes(upload.imageName), {
          message: `the ${target.fieldLabel} field must show the upload before Save`,
          timeout: 30_000,
        })
        .toBe(true);
    });

    await test.step("Save, Status:Ready → Publish now", async () => {
      await saveEntry(page);
      await publishViaUi(page);
    });

    let editPr = null;
    await test.step("Find the edit PR, label cms/ready, check the committed value and upload", async () => {
      editPr = await findCmsPr({
        filePath: target.filePath,
        marker: upload.imageName,
        timeoutMs: 5 * 60 * 1000,
      });
      await labelIfOpen(editPr);
      const committed = await getFileTextAtRef({ filePath: target.filePath, ref: editPr.head.sha });
      expect(readFieldPath(committed, target.fieldPath), `the PR head's ${fieldName}`).toBe(
        upload.imageValue,
      );
      expect(
        readFieldPath(committed, [target.gateField]),
        `the PR must not change ${target.gateField}`,
      ).toEqual(originalGate);
    });

    await test.step("Wait for the edit to merge", async () => {
      await waitForMerge({ prNumber: editPr.number, timeoutMs: MERGE_TIMEOUT_MS });
      expect(readFieldPath(await mainText(target.filePath), target.fieldPath), "main carries the upload").toBe(
        upload.imageValue,
      );
      expect(
        await readFileOnRef({ ref: "main", filePath: upload.imagePath }),
        `${upload.imagePath} must be on main with the edit`,
      ).not.toBeNull();
    });

    await test.step("The image URL on the live site serves 200 with real bytes", async () => {
      await waitForChangeReflected({
        page,
        pillId: PILL_PROD,
        urlCheck: async () => {
          const res = await page.request.get(imageUrlAbs, { failOnStatusCode: false });
          return res.status() === 200;
        },
        urlTimeoutMs: REFLECT_TIMEOUT_MS,
        onBudgetExhausted: makeDeployQueueExtender({
          getPr: () => getPullRequest({ prNumber: editPr.number }),
        }),
      });
      const res = await page.request.get(imageUrlAbs, { failOnStatusCode: false });
      expect(res.status(), `${imageUrlAbs} must resolve 200 on the live site`).toBe(200);
      expect((res.headers()["content-type"] || "").toLowerCase()).toContain("image");
      expect((await res.body()).length, "live image response must have bytes").toBeGreaterThan(0);
    });

    await test.step("Re-open the entry as a published entry", async () => {
      await reopenForPublishedDelete(page, entryUrl, {
        titleName: anchor,
        navLinkName: navLink,
        requireDeleteButton: false,
        totalTimeoutMs: REOPEN_TIMEOUT_MS,
        crossCheck: async () =>
          readFieldPath(await mainText(target.filePath), target.fieldPath) === upload.imageValue,
        adminUrl: PROD_ADMIN,
      });
    });

    await test.step(`Put the original ${target.fieldLabel} back, Save, Status:Ready → Publish now`, async () => {
      if (plan.kind === "remove") {
        await imageButton(page, target, REMOVE_IMAGE).click();
      } else {
        await imageButton(page, target, CHOOSE_IMAGE).click();
        await chooseFromLibrary(page, plan.fileName);
      }
      await saveEntry(page);
      await publishViaUi(page);
    });

    let restorePr = null;
    await test.step("Find the restore PR, label cms/ready", async () => {
      restorePr = await findCmsPr({
        filePath: target.filePath,
        marker: upload.imageName, // the diff removes the upload's line
        timeoutMs: 5 * 60 * 1000,
        excludeNumbers: [editPr.number],
      });
      await labelIfOpen(restorePr);
    });

    await test.step("Wait for the restore to merge and deploy", async () => {
      const merged = await waitForMerge({ prNumber: restorePr.number, timeoutMs: MERGE_TIMEOUT_MS });
      await waitForWorkflowRun({
        workflow: "deploy-production.yml",
        branch: "main",
        headSha: merged.merge_commit_sha,
        timeoutMs: DEPLOY_TIMEOUT_MS,
      });
    });

    await test.step("The data is as it was, the coming-soon switch above all", async () => {
      const restored = await mainText(target.filePath);
      expect(readFieldPath(restored, [target.gateField]), `${target.gateField} is unchanged`).toEqual(
        originalGate,
      );
      expect(readFieldPath(restored, target.fieldPath), `${fieldName} is back`).toEqual(original);
      // Decap re-serializes the file, so compare the data, not the bytes.
      expect(sameData(restored, originalText), `${target.filePath} must hold the original data`).toBe(
        true,
      );
    });

    await test.step("Delete the upload through the media library modal", async () => {
      await page.goto(PROD_ADMIN, { waitUntil: "domcontentloaded" });
      await expect(page.getByRole("link", { name: navLink })).toBeVisible({ timeout: 60_000 });
      const top = await openMediaLibrary(page);
      const search = top.getByPlaceholder(/search/i).first();
      if (await search.isVisible().catch(() => false)) await search.fill(upload.imageName);
      const card = page.getByText(upload.imageName, { exact: false }).first();
      await expect(card, `${upload.imageName} must be listed in the media library`).toBeVisible({
        timeout: 30_000,
      });
      await card.click();
      const deleteBtn = page.getByRole("button", { name: /^delete( selected)?$/i }).first();
      await expect(deleteBtn, "the library must offer Delete for the selected file").toBeVisible({
        timeout: 30_000,
      });
      await deleteBtn.click();
      await expect
        .poll(async () => (await page.locator("body").innerText()).includes(upload.imageName), {
          timeout: 30_000,
        })
        .toBe(false);
      await closeMediaLibrary(page);
    });

    await test.step("Label the media-delete PR cms/ready if the shim opened one", async () => {
      await labelPrRemoving(upload.imagePath, { logPrefix: "[single-page-media]" });
    });

    await test.step("Wait for the image URL to 404 on the live site", async () => {
      await page.goto(entryUrl, { waitUntil: "domcontentloaded" });
      await expect(page.getByRole("textbox", { name: anchor })).toBeVisible({ timeout: 60_000 });
      await waitForChangeReflected({
        page,
        pillId: PILL_PROD,
        urlCheck: async () => {
          const res = await page.request.get(imageUrlAbs, { failOnStatusCode: false });
          return res.status() === 404;
        },
        urlTimeoutMs: REFLECT_TIMEOUT_MS,
        onBudgetExhausted: makeDeployQueueExtender(),
      });
    });

    await test.step("Nothing is left behind", async () => {
      expect(
        await readFileOnRef({ ref: "main", filePath: upload.imagePath }),
        `${upload.imagePath} must be gone from main`,
      ).toBeNull();
      expect(sameData(await mainText(target.filePath), originalText)).toBe(true);
      const res = await fetch(imageUrlAbs, { cache: "no-store" });
      expect(res.status, `${imageUrlAbs} must 404 after the delete`).toBe(404);
    });
  },
);

// ── Harness hygiene — the only API writer ─────────────────────────────────
// A run that died mid-flow can leave the upload in the data file, or the
// upload on main. The data file is repaired first, through a restore PR with
// the original bytes; the upload is removed only once nothing on main points
// at it, because removing a picture the settings still name would fail the
// site's own build checks. An upload left behind because a restore is still
// in flight is reaped by sweep-stale-cms-prs.yml (`e2e-media-roundtrip-*.png`
// older than its threshold). Both PRs auto-merge in the background
// (skipWaitForMerge: the hook's timeout is far shorter than a merge).
test.afterAll(async () => {
  if (!getPat()) return;
  if (process.env.RUN_PROD_MUTATE_PLAYGROUND !== "1") return;
  if (!pending) return; // the test never got as far as naming its upload
  test.setTimeout(3 * 60 * 1000);

  const { target, upload, runId, originalText, original } = pending;
  const problems = [];
  let restoreInFlight = false;

  try {
    // Close only THIS run's open PRs on the entry's branch (their diff names
    // the upload), never an editor's draft on the same branch.
    const ours = await openPrsOnBranchWithMarker({
      branch: target.branch,
      filePath: target.filePath,
      marker: upload.imageName,
    });
    for (const pr of ours) {
      await closePr(pr.number);
      console.warn(`[cleanup-harness] closed in-flight PR #${pr.number} editing ${target.filePath}`);
    }
    if (ours.length > 0) {
      // A closed PR leaves its branch, which can make the owner's next save fail.
      try {
        await deleteBranch(target.branch);
      } catch (e) {
        problems.push(`branch ${target.branch}: ${describeError(e)}`);
      }
    }
    const current = await mainText(target.filePath);
    const value = current === null ? undefined : readFieldPath(current, target.fieldPath);
    if (value === upload.imageValue) {
      console.warn(`[cleanup-harness] ${target.filePath} still names the upload; opening a restore PR`);
      await seedFixtureViaPr({
        slug: "e2e-media-roundtrip-restore",
        runId,
        filePath: target.filePath,
        bodyText: originalText,
        message: `test(media-roundtrip): restore ${target.filePath}, run ${runId}`,
        prTitle: `test(media-roundtrip): restore ${target.filePath}, run ${runId}`,
        prBody:
          "Restore PR opened by `cms-media-roundtrip-single-page.spec.js` after a failure left its " +
          "test picture in this file on main. Auto-merges via `cms/ready`.",
        skipWaitForMerge: true,
      });
      restoreInFlight = true;
    } else if (current !== null && JSON.stringify(value) !== JSON.stringify(original)) {
      console.warn(
        `[cleanup-harness] ${target.filePath} ${target.fieldPath.join(".")} is neither the upload nor the original; leaving it`,
      );
    }
  } catch (e) {
    problems.push(`data file ${target.filePath}: ${describeError(e)}`);
  }

  try {
    if (restoreInFlight) {
      console.warn(
        `[cleanup-harness] leaving ${upload.imagePath} until the restore merges; the stale-PR sweep removes it`,
      );
    } else if ((await readFileOnRef({ ref: "main", filePath: upload.imagePath })) === null) {
      console.log(`[cleanup-harness] ${upload.imagePath} is not on main; nothing to remove`);
    } else {
      // A delete PR the shim opened only REMOVES the file; close it first so
      // the two do not race and strand one.
      const closed = await closeOpenPrsRemovingFile(upload.imagePath);
      if (closed.length > 0) {
        console.warn(`[cleanup-harness] closed in-flight delete PR(s) ${closed.join(", ")}`);
      }
      console.warn(`[cleanup-harness] ${upload.imagePath} is still on main; opening a removal PR`);
      await removeFixtureViaPr({
        slug: "e2e-media-roundtrip-upload",
        runId,
        filePath: upload.imagePath,
        message: `test(media-roundtrip): remove leftover upload ${upload.imageName}`,
        prTitle: `test(media-roundtrip): remove leftover upload, run ${runId}`,
        prBody:
          "Removal PR opened by `cms-media-roundtrip-single-page.spec.js` after a failure left its " +
          "per-run upload on main. Auto-merges via `cms/ready`.",
        skipWaitForMerge: true,
      });
    }
  } catch (e) {
    problems.push(`upload ${upload.imagePath}: ${describeError(e)}`);
  }

  if (problems.length > 0) {
    // Loud: something this run created may still be on main.
    throw new Error(`[cleanup-harness] could not repair: ${problems.join("; ")}`);
  }
});

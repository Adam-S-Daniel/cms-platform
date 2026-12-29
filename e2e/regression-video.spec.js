// @lane: local — pulls visual-diff frames from disk to assemble a regression video
const { test } = require("@playwright/test");
const fs = require("fs");
const path = require("path");
// Bounded "let the page finish rendering" wait — see that file's header for
// the full incident (adamdaniel.ai PR #2994, /blog/introducing-gha-bench/).
// MUST be called at BOTH capture sites below (PR side + prod side): prod is
// the slow side over the network, but a wait on only one side just moves the
// race instead of removing it.
const { waitForRenderSettled, STEADY_SCREENSHOT } = require("./wait-for-render");

const { PNG } = require("pngjs");
const { classifyDiff, pixelDiffRatio, textDiffFor } = require("./compute-visual-diffs");
const { captureOrder } = require("./visreg-capture-order");
const { captureSides } = require("./visreg-sides");
// The reviews dashboard toggles at most this many differing pages; once the run
// has found that many, the rest cannot change what a reviewer is shown or that
// the PR needs review, so they are left unchecked.
const { MAX_COMPARISONS } = require("../theme/admin/reviews/compare.js");

const STOP_AFTER_DIFFERENT = MAX_COMPARISONS;

const changesPath = process.env.PAGE_CHANGES_PATH || "/tmp/page-changes.json";

let changes;
try {
  changes = JSON.parse(fs.readFileSync(changesPath, "utf-8"));
} catch {
  changes = { changed: [], new: [], unchanged: [] };
}

const allPages = captureOrder(changes);
// Production baseline origin, the FALLBACK "before" side (visreg-sides.js:
// normally the merge-base build served on the runner). Derived from the
// CONSUMING site's apex (CMS_APEX, exported as APEX_DOMAIN by
// visual-regression.yml's job-level env) so every consumer compares its PR
// against ITS OWN production. A hardcoded "https://adamdaniel.ai" here made
// every non-adamdaniel consumer diff against Adam's site → always "visually
// different" (issue #123). The adamdaniel.ai literal remains only as a
// last-resort fallback.
const PROD_BASE =
  process.env.PROD_BASE_URL ||
  (process.env.APEX_DOMAIN ? `https://${process.env.APEX_DOMAIN}` : "https://adamdaniel.ai");
const SIDES = captureSides();
const BEFORE_BASE = SIDES.beforeIsLocal ? SIDES.beforeOrigin : PROD_BASE;
const OUTPUT_DIR = path.join(__dirname, "..", "screenshots", "regression");

fs.mkdirSync(path.join(OUTPUT_DIR, "pr"), { recursive: true });
fs.mkdirSync(path.join(OUTPUT_DIR, "prod"), { recursive: true });

// Deployment-metadata exclusion for the text dumps — two layers, both
// load-bearing:
//   - [data-visreg-ignore]: the extensible marker carried by the PAGE
//     markup (#151; the admin commit/deploy pills set it).
//   - The known metadata element IDs, excluded UNCONDITIONALLY: the prod
//     side of the diff serves the PREVIOUS release's markup, so a marker
//     added to a pre-existing element doesn't exist on prod until prod
//     itself ships it. Attribute-only exclusion therefore leaked the
//     commit pill's "<sha> <time>" into prod's dump and flagged /admin/
//     on the very bump PR that shipped the marker (adamdaniel.ai#2560) —
//     and would repeat on every consumer's first bump past that release.
//     This spec runs at the PR's pin on BOTH sides, so an id list here
//     covers both regardless of page version. A brand-NEW metadata
//     element needs only the attribute (element + this spec ship in the
//     same release); only a marker RETROFITTED onto a pre-existing
//     element needs its id added here. Ids drift-locked to the theme
//     sources by e2e/visreg-ignore-lint.test.js.
const VISREG_IGNORE_SELECTOR = [
  "[data-visreg-ignore]",
  "#cms-commit-pill",
  "#cms-prod-status-pill",
  "#cms-preview-build-pill",
].join(", ");

function safeFileName(pagePath) {
  const name = pagePath.replace(/\//g, "_").replace(/^_/, "").replace(/_$/, "");
  return name || "index";
}

// Admin shells need a brief settle window after navigation so the
// Decap CMS bundle finishes mounting before we screenshot.
// The custom #cms-loading splash that this used to wait for was
// retired with the cobalt theme; Decap's own first paint is fast,
// but a small fixed delay keeps screenshots deterministic.
async function waitForAdminBootIfApplicable(page, pagePath) {
  if (!pagePath.startsWith("/admin/")) return;
  await page.waitForTimeout(1500);
}

// Visible-text capture for the text-regression check: the screenshot is
// viewport-only, so a text change below the fold — or one too small to
// clear the pixel threshold (a nav link, a typo fix) — never trips the
// pixel diff. compute-visual-diffs.js compares these dumps (whitespace-
// normalized) and escalates any real page whose text changed. innerText
// deliberately excludes iframe content (separate documents), so embedded
// tools don't re-review their own synced content here.
// A goto that resolved at domcontentloaded can still be settling a
// redirect chain when we get here, destroying the execution context
// mid-evaluate — one settle-and-retry absorbs that. Persistent failure
// skips the dump: compute-visual-diffs tolerates a missing side (the
// text check just doesn't run for that page), the same fail-open shape
// as its no-baseline handling.
async function writeVisibleText(page, side, safeName) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      // visibility:hidden excludes a node from innerText; restore afterwards
      // so the (already-taken or later) screenshot and live page are
      // untouched. See VISREG_IGNORE_SELECTOR above for what's excluded and why.
      const text = await page.evaluate((sel) => {
        const ignored = Array.from(document.querySelectorAll(sel));
        const saved = ignored.map((el) => el.style.visibility);
        ignored.forEach((el) => (el.style.visibility = "hidden"));
        const t = (document.body && document.body.innerText) || "";
        ignored.forEach((el, i) => (el.style.visibility = saved[i]));
        return t;
      }, VISREG_IGNORE_SELECTOR);
      fs.writeFileSync(path.join(OUTPUT_DIR, side, `${safeName}.txt`), text);
      return;
    } catch (e) {
      if (attempt === 1) {
        console.warn(`[visreg] text capture skipped for ${side} ${safeName}: ${e.message}`);
        return;
      }
      await page
        .waitForLoadState("domcontentloaded")
        .catch((e) => console.warn(`[visreg] settle wait failed (retrying anyway): ${e.message}`));
      await page.waitForTimeout(1000);
    }
  }
}

// Pages whose BEFORE fetch (the merge-base build, or production in the
// fallback) came back 404/410 — CONFIRMED absent before this PR (vs. a
// transient capture gap, which stays tolerated). compute-visual-diffs.js
// treats these as "new". New pages are recorded but do not count toward the
// manual review gate (owner decision 2026-12-05). This is what finds
// brand-new pages with ZERO per-collection mapping knowledge: the before
// side's HTTP status is ground truth, and `changes.new` is not consulted.
//
// Pages run in parallel worker processes, so every shared record is an
// append-only text file, one path per line (a single small append is not
// interleaved with another).
const PROD_MISSING_PATH = path.join(OUTPUT_DIR, "prod-missing.txt");
const DIFFERENT_PATH = path.join(OUTPUT_DIR, "different.txt");
const NOT_CHECKED_PATH = path.join(OUTPUT_DIR, "not-checked.txt");

function appendLine(file, line) {
  fs.appendFileSync(file, `${line}\n`);
}

function countLines(file) {
  if (!fs.existsSync(file)) return 0;
  return fs.readFileSync(file, "utf-8").split("\n").filter(Boolean).length;
}

function recordProdMissing(pagePath) {
  appendLine(PROD_MISSING_PATH, pagePath);
}

// The same verdict compute-visual-diffs.js will reach for this page, taken
// now so the early stop can count it. A missing "after" picture counts as
// different (the PR may have broken the page); a missing "before" one does not.
function differsNow(safeName) {
  const read = (side) => {
    const f = path.join(OUTPUT_DIR, side, `${safeName}.png`);
    return fs.existsSync(f) ? PNG.sync.read(fs.readFileSync(f)) : null;
  };
  const after = read("pr");
  const before = read("prod");
  if (!before) return false;
  if (!after) return true;
  if (classifyDiff(pixelDiffRatio(after, before)) === "different") return true;
  return Boolean(textDiffFor(path.join(OUTPUT_DIR, "pr"), path.join(OUTPUT_DIR, "prod"), safeName));
}

const NEW_PAGE_PLACEHOLDER = (pagePath) => `
  <html><body style="margin:0;background:#1a1a2e;color:#8ab0e8;
    display:flex;align-items:center;justify-content:center;
    min-height:100vh;font-family:'Helvetica Neue',Arial,sans-serif;
    text-align:center;">
    <div>
      <div style="font-size:3rem;margin-bottom:1.5rem;opacity:0.3;">+</div>
      <h1 style="font-weight:200;font-size:1.8rem;color:#d8e4ff;
        margin:0 0 1rem;">New Page</h1>
      <p style="margin:0 0 0.5rem;font-size:1rem;">
        No previous version of this page exists.</p>
      <p style="margin:0;font-family:'SF Mono','Fira Code',monospace;
        font-size:0.8rem;opacity:0.6;">${pagePath}</p>
    </div>
  </body></html>
`;

test.describe("Regression video screenshots", () => {
  // Pages are independent: each test captures one page on both sides and
  // compares it on the spot, and the config's workers run several at once.
  test.describe.configure({ mode: "parallel" });

  for (const pagePath of allPages) {
    const safeName = safeFileName(pagePath);

    test(`compare: ${pagePath}`, async ({ page }) => {
      // Early stop: enough differing pages to fill the reviewer's viewer are
      // already known, so this page cannot change the outcome. Recorded so the
      // PR comment can say what was not checked. Tests already running finish.
      if (countLines(DIFFERENT_PATH) >= STOP_AFTER_DIFFERENT) {
        appendLine(NOT_CHECKED_PATH, pagePath);
        test.skip(true, `stopped after ${STOP_AFTER_DIFFERENT} visually different pages`);
        return;
      }
      await page.setViewportSize({ width: 1920, height: 1080 });

      // AFTER (this PR) capture, from the local "after" server (baseURL).
      // A failure here must not end the test: the before side still has to
      // be captured, so the missing after picture scores "different" (the PR
      // may have broken the page) instead of the page dropping out as
      // "no-baseline", which counts toward nothing.
      try {
        const resp = await page.goto(pagePath, {
          waitUntil: "domcontentloaded",
          timeout: 30000,
        });
        if (resp && resp.ok()) {
          await page.waitForTimeout(500);
        }
        await waitForAdminBootIfApplicable(page, pagePath);
        // Settle BOTH sides before either is screenshotted (adamdaniel.ai PR
        // #2994): a wait on only one side just moves the race.
        await waitForRenderSettled(page);
        await page.screenshot({
          path: path.join(OUTPUT_DIR, "pr", `${safeName}.png`),
          ...STEADY_SCREENSHOT,
        });
        await writeVisibleText(page, "pr", safeName);
      } catch (e) {
        console.warn(`[visreg] after-side capture failed for ${pagePath}: ${e.message}`);
        fs.rmSync(path.join(OUTPUT_DIR, "pr", `${safeName}.png`), { force: true });
      }

      // BEFORE capture: the merge-base build, or production in the fallback.
      const beforeMissing = await captureBefore(page, pagePath, safeName);
      if (!beforeMissing && differsNow(safeName)) appendLine(DIFFERENT_PATH, pagePath);
    });
  }
});

// Returns true when the before side confirmed the page absent (404/410).
async function captureBefore(page, pagePath, safeName) {
  try {
    const resp = await page.goto(`${BEFORE_BASE}${pagePath}`, {
      waitUntil: "domcontentloaded",
      timeout: 30000,
    });
    // 404/410 is the before side CONFIRMING the page did not exist: the ONLY
    // thing that makes a page "new", whether or not the changed-file mapper
    // listed it (a mapper-new page can be a renamed file at a live address,
    // so every page, mapper-new included, is fetched). Record it (compute
    // scores it "new", which is not a regression) and shoot the New Page
    // placeholder instead of a 404 page. Other non-OK statuses (5xx etc.)
    // fall through and screenshot whatever rendered, as before — transient
    // trouble must not classify pages.
    if (resp && [404, 410].includes(resp.status())) {
      recordProdMissing(pagePath);
      await page.setContent(NEW_PAGE_PLACEHOLDER(pagePath));
      await page.screenshot({
        path: path.join(OUTPUT_DIR, "prod", `${safeName}.png`),
        ...STEADY_SCREENSHOT,
      });
      return true;
    }
    await page.waitForTimeout(500);
    await waitForAdminBootIfApplicable(page, pagePath);
    // BEFORE-SIDE settle. In the production fallback this is the slow side:
    // a CloudFront round trip, so a page whose content is built by
    // client-side JS is far likelier to still be mid-render here
    // (adamdaniel.ai PR #2994: /blog/introducing-gha-bench/'s JS-built widget
    // table was captured missing on prod on a bump that changed no rendering
    // code). Removing this call — or "simplifying" the fix to only the after
    // side — restores that exact asymmetry; it must stay on both captures.
    await waitForRenderSettled(page);
    await writeVisibleText(page, "prod", safeName);
  } catch (e) {
    console.warn(`[visreg] before-side capture failed for ${pagePath}: ${e.message}`);
    // The page can still be (re)navigating when we land here — e.g.
    // Chromium's net-error page auto-retrying — and setContent throws
    // "context destroyed" mid-flight. about:blank cancels any pending
    // navigation deterministically.
    await page
      .goto("about:blank")
      .catch((err) => console.warn(`[visreg] about:blank cancel failed: ${err.message}`));
    await page.setContent(`
      <html><body style="margin:0;background:#1a1a2e;color:#8ab0e8;
        display:flex;align-items:center;justify-content:center;
        min-height:100vh;font-family:'Helvetica Neue',Arial,sans-serif;
        text-align:center;">
        <div>
          <h1 style="font-weight:200;font-size:1.8rem;color:#d8e4ff;
            margin:0 0 1rem;">Before Version Unavailable</h1>
          <p style="margin:0;font-size:0.9rem;">
            Could not load the version of this page before this change.</p>
          <p style="margin:0.5rem 0 0;font-family:'SF Mono','Fira Code',monospace;
            font-size:0.8rem;opacity:0.6;">${pagePath}</p>
        </div>
      </body></html>
    `);
  }
  await page.screenshot({
    path: path.join(OUTPUT_DIR, "prod", `${safeName}.png`),
    ...STEADY_SCREENSHOT,
  });
  return false;
}

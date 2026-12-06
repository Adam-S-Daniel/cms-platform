// @lane: local — mocks GitHub API + regression.json fetches via page.route; no auth
const path = require("node:path");
const { test, expect } = require("./base");
const { captureStep } = require("./manual-capture");
const { guard } = require("./base-collections-guards");

// SITE_ROOT — the consuming site's repo root; the #21 guard-registry meta-proof
// overrides it to point at a fixture.
const SITE_ROOT = process.env.SITE_ROOT || path.resolve(__dirname, "..");

// The dashboard builds the preview-deploy hostname from window.CMS_APEX (the
// consuming site's _config.yml url host), so the regression.json route must
// match ANY apex, not a hardcoded one (AGENTS.md: never hardcode adamdaniel
// identity). `preview-pr<N>.<apex>/regression.json` for any <apex>.
const REGRESSION_JSON_RE = (prNumber) =>
  new RegExp(`^https://preview-pr${prNumber}\\.[^/]+/regression\\.json$`);

// Verifies that the /admin/reviews/ dashboard renders the visual-diff
// stats (visuallyDifferent vs potentiallyAffected, plus the per-page
// list) once a card is on screen. Mocks the GitHub API and the
// regression.json fetch so the test runs hermetically with no auth.

const { PNG } = require("pngjs");

// A solid 16:9 picture standing in for one side's capture.
function solidPng(rgb) {
  const png = new PNG({ width: 160, height: 90 });
  for (let i = 0; i < png.data.length; i += 4) png.data.set([...rgb, 255], i);
  return PNG.sync.write(png);
}

const FAKE_TOKEN = "ghp_fake_token_for_test";
const PR_NUMBER = 123;
const REGRESSION_JSON = {
  totals: {
    identical: 7,
    different: 2,
    new: 1,
    visuallyDifferent: 2,
    potentiallyAffected: 10,
  },
  pages: [
    { path: "/", status: "identical", diffRatio: 0 },
    { path: "/blog/", status: "identical", diffRatio: 0 },
    // allowed: literal slug used for known fixture (synthetic regression-stats payload)
    { path: "/blog/test-post/", status: "different", diffRatio: 0.123 },
    { path: "/projects/foo/", status: "different", diffRatio: 0.05 },
    // allowed: literal slug used for known fixture (synthetic regression-stats payload)
    { path: "/blog/brand-new/", status: "new", diffRatio: null },
  ],
};

test.describe(
  "/admin/reviews/ visual-diff stats",
  // Tagged @admin-read: drives /admin/* but is read-only (DOM contract,
  // mocked APIs, byte parity, etc.). Runs on chromium-desktop-3k +
  // webkit-iphone16. See playwright.config.js.
  { tag: ["@admin-read"] },
  () => {
    // #21 — a single-page consumer (cms.base_collections:[]) has no posts/
    // projects content + no visual-regression review for this stats dashboard
    // to summarise. Guard via the shared registry on the build-INDEPENDENT
    // isSinglePage signal. Full consumer → RUNS (the dashboard is site-agnostic
    // — it reads window.CMS_APEX).
    test.skip(...guard(SITE_ROOT, "admin-reviews-stats.spec.js"));

    test("renders stat grid and per-page list from regression.json", async ({ page }) => {
      // Pre-seed the auth token so the dashboard skips the sign-in screen.
      await page.addInitScript((token) => {
        localStorage.setItem("gh_reviews_token", token);
      }, FAKE_TOKEN);

      // Mock GitHub API responses the dashboard issues during init().
      await page.route("https://api.github.com/**", async (route) => {
        const url = route.request().url();
        const path = new URL(url).pathname;

        if (path === "/user") {
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ login: "stat-spec-user" }),
          });
        }

        if (path.endsWith("/actions/runs")) {
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              workflow_runs: [
                {
                  id: 9999,
                  name: "Visual Regression",
                  // The dashboard keys run discovery on the workflow PATH,
                  // not the (consumer-dynamic) run name — mirror the real
                  // API shape or the mocked run is filtered out (#151).
                  path: ".github/workflows/visual-regression.yml",
                  head_sha: "abcdef1234567890",
                  pull_requests: [{ number: PR_NUMBER }],
                },
              ],
            }),
          });
        }

        if (path.endsWith("/pending_deployments")) {
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify([{ environment: { id: 7 } }]),
          });
        }

        if (path.endsWith(`/pulls/${PR_NUMBER}`)) {
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              title: "Test PR title",
              head: { ref: "cms/draft-test" },
            }),
          });
        }

        return route.fulfill({ status: 404, body: "{}" });
      });

      // Mock the regression.json fetch the dashboard makes per card.
      await page.route(REGRESSION_JSON_RE(PR_NUMBER), async (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(REGRESSION_JSON),
        }),
      );

      await page.goto("/admin/reviews/");
      await expect(page.locator("#dashboard")).toBeVisible();

      // The stat-grid renders three headline stats; new pages have no card.
      const grid = page.locator(".review-card .stat-grid");
      await expect(grid).toBeVisible();

      // Visually different — 2 (the new page does not count)
      await expect(grid.locator(".stat-card.stat-different .stat-value")).toHaveText("2");
      await expect(grid.locator(".stat-card")).toHaveCount(3);

      // Potentially affected — 10
      await expect(grid.locator(".stat-card.stat-affected .stat-value")).toHaveText("10");

      // Identical — 7
      await expect(grid.locator(".stat-card.stat-identical .stat-value")).toHaveText("7");

      // The per-page list of visually-different paths must include each
      // different entry and never the new one. We don't assert order — the implementation
      // is free to reorder.
      const pagesLine = page.locator(".review-card .stat-pages");
      // allowed: literal slug used for known fixture (matches the synthetic payload above)
      await expect(pagesLine).toContainText("/blog/test-post/");
      await expect(pagesLine).toContainText("/projects/foo/");
      // allowed: literal slug used for known fixture (matches the synthetic payload above)
      await expect(pagesLine).not.toContainText("/blog/brand-new/");
      // Identical pages must NOT appear in the per-page list. Match on
      // the exact path (terminated by space-dot-space delimiter or end)
      // so `/blog/` doesn't false-match the `/blog/test-post/` prefix.
      const pagesText = await pagesLine.textContent();
      expect(pagesText.split(/\s·\s/)).not.toContain("/blog/");
      expect(pagesText.split(/\s·\s/)).not.toContain("/");
      await captureStep(page, {
        section: "Reviewing visual regressions",
        step: "11.1",
        title: "Visual-diff dashboard",
        body: "The `/admin/reviews/` dashboard shows one card per open visual-regression review. The stat grid summarises how many pages are visually different vs. potentially affected vs. identical, and the per-page line lists every URL that changed — click through to compare the before/after on the preview deploy.",
      });
    });

    // #982: regression.json is fetched from a preview deploy, so its values
    // are data, never markup. A string where a count belongs renders as text.
    test("renders regression.json values as text, not markup", async ({ page }) => {
      await page.addInitScript((token) => {
        localStorage.setItem("gh_reviews_token", token);
      }, FAKE_TOKEN);

      await page.route("https://api.github.com/**", async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === "/user") {
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ login: "escape-spec-user" }),
          });
        }
        if (path.endsWith("/actions/runs")) {
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              workflow_runs: [
                {
                  id: 7777,
                  name: "Visual Regression",
                  path: ".github/workflows/visual-regression.yml",
                  head_sha: "fedcba9876543210",
                  pull_requests: [{ number: PR_NUMBER }],
                },
              ],
            }),
          });
        }
        if (path.endsWith("/pending_deployments")) {
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify([{ environment: { id: 3 } }]),
          });
        }
        if (path.endsWith(`/pulls/${PR_NUMBER}`)) {
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ title: "Escaping PR", head: { ref: "cms/draft-escape" } }),
          });
        }
        return route.fulfill({ status: 404, body: "{}" });
      });

      const markup = '<img id="injected-stat" src="x">';
      await page.route(REGRESSION_JSON_RE(PR_NUMBER), async (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            totals: { visuallyDifferent: markup, potentiallyAffected: 0, new: 0, identical: 0 },
            pages: [],
          }),
        }),
      );

      await page.goto("/admin/reviews/");
      const value = page.locator(".review-card .stat-card.stat-different .stat-value");
      await expect(value).toHaveText(markup);
      await expect(page.locator("#injected-stat")).toHaveCount(0);
    });

    test("falls back gracefully when regression.json is unavailable", async ({ page }) => {
      await page.addInitScript((token) => {
        localStorage.setItem("gh_reviews_token", token);
      }, FAKE_TOKEN);

      await page.route("https://api.github.com/**", async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === "/user") {
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ login: "fallback-spec-user" }),
          });
        }
        if (path.endsWith("/actions/runs")) {
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              workflow_runs: [
                {
                  id: 8888,
                  name: "Visual Regression",
                  path: ".github/workflows/visual-regression.yml",
                  head_sha: "0123456789abcdef",
                  pull_requests: [{ number: PR_NUMBER }],
                },
              ],
            }),
          });
        }
        if (path.endsWith("/pending_deployments")) {
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify([{ environment: { id: 1 } }]),
          });
        }
        if (path.endsWith(`/pulls/${PR_NUMBER}`)) {
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              title: "Older PR",
              head: { ref: "cms/draft-older" },
            }),
          });
        }
        return route.fulfill({ status: 404, body: "{}" });
      });

      await page.route(REGRESSION_JSON_RE(PR_NUMBER), async (route) =>
        route.fulfill({ status: 404, body: "" }),
      );

      await page.goto("/admin/reviews/");
      await expect(page.locator("#dashboard")).toBeVisible();

      // Card still renders — only the stats area shows a polite
      // placeholder. The video is off unless regression.json says
      // `video: true`, so none is offered here.
      await expect(page.locator(".review-card")).toBeVisible();
      await expect(page.locator(".review-card .review-video")).toBeHidden();
      await expect(page.locator(".review-card .review-compare")).toBeHidden();
      await expect(page.locator(".review-card .stat-pages-loading")).toContainText(
        /not available/i,
      );
      await captureStep(page, {
        section: "Reviewing visual regressions",
        step: "11.2",
        title: "Review card without regression data",
        body: "When a preview deploy hasn't published `regression.json` yet (or the file 404s for any other reason), the card still renders but the stats area shows a polite placeholder. Re-run the visual-regression workflow on the PR to repopulate the data.",
      });
    });

    // The main way to review is one full-width picture switched between
    // before and after in place; the side-by-side video is one tap away.
    test("switches full-width before and after pictures of each page that differs", async ({ page }) => {
      await page.addInitScript((token) => {
        localStorage.setItem("gh_reviews_token", token);
      }, FAKE_TOKEN);

      await page.route("https://api.github.com/**", async (route) => {
        const path = new URL(route.request().url()).pathname;
        const json = (body) =>
          route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
        if (path === "/user") return json({ login: "compare-spec-user" });
        if (path.endsWith("/actions/runs")) {
          return json({
            workflow_runs: [
              {
                id: 6666,
                name: "Visual Regression",
                path: ".github/workflows/visual-regression.yml",
                head_sha: "1111111222222233",
                pull_requests: [{ number: PR_NUMBER }],
              },
            ],
          });
        }
        if (path.endsWith("/pending_deployments")) return json([{ environment: { id: 5 } }]);
        if (path.endsWith(`/pulls/${PR_NUMBER}`)) {
          return json({ title: "Compare PR", head: { ref: "cms/draft-compare" } });
        }
        return route.fulfill({ status: 404, body: "{}" });
      });

      await page.route(REGRESSION_JSON_RE(PR_NUMBER), async (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            video: true,
            totals: { identical: 1, different: 2, new: 1, visuallyDifferent: 2, potentiallyAffected: 4 },
            pages: [
              { path: "/", status: "identical", diffRatio: 0, shots: true },
              {
                path: "/about/",
                status: "different",
                diffRatio: 0.2,
                shots: true,
                textChanged: true,
                textDiff: { prod: "Hello <b>there</b>", pr: "Hello again" },
              },
              { path: "/contact/", status: "different", diffRatio: 0.1, shots: true },
              { path: "/added/", status: "new", diffRatio: null, shots: true },
            ],
          }),
        }),
      );
      const requested = [];
      await page.route(
        new RegExp(`^https://preview-pr${PR_NUMBER}\\.[^/]+/regression/(prod|pr)/[^/]+\\.png$`),
        async (route) => {
          const url = new URL(route.request().url());
          requested.push(url.pathname);
          const prod = url.pathname.includes("/prod/");
          return route.fulfill({
            status: 200,
            contentType: "image/png",
            body: solidPng(prod ? [20, 30, 60] : [240, 240, 240]),
          });
        },
      );

      await page.goto("/admin/reviews/");
      const compare = page.locator(".review-card .review-compare");
      const stage = compare.locator(".compare-stage");
      const pressed = compare.locator('.compare-side[aria-pressed="true"]');
      const shown = compare.locator(".compare-shot:not(.compare-hidden)");

      // Only the two pages that differ are offered; the identical and new ones are not.
      await expect(compare.locator(".compare-path")).toHaveText("/about/");
      await expect(compare.locator(".compare-count")).toHaveText("1 of 2");
      await expect(compare.locator(".compare-text")).toHaveText(
        "Words changed: \u201CHello <b>there</b>\u201D became \u201CHello again\u201D",
      );

      // Opens on the change; a tap on the picture switches, in place.
      await expect(pressed).toHaveText("After");
      await expect(shown).toHaveAttribute("src", /\/regression\/pr\/about\.png$/);
      await expect(shown).toBeVisible();
      // In view first: a click that had to scroll would move the box.
      await stage.scrollIntoViewIfNeeded();
      const before = await stage.boundingBox();
      await stage.click();
      await expect(pressed).toHaveText("Before");
      await expect(shown).toHaveAttribute("src", /\/regression\/prod\/about\.png$/);
      expect(await stage.boundingBox()).toEqual(before);
      await stage.press("Space");
      await expect(pressed).toHaveText("After");

      // The picture is as wide as the card allows: the whole screen on a phone.
      const viewport = page.viewportSize();
      const minWidth = viewport.width <= 600 ? viewport.width : Math.min(viewport.width, 960) * 0.8;
      expect(before.width).toBeGreaterThanOrEqual(minWidth - 1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        viewport.width,
      );

      // Next page, by button and by key; it wraps.
      await compare.getByRole("button", { name: "Next page" }).click();
      await expect(compare.locator(".compare-path")).toHaveText("/contact/");
      await expect(compare.locator(".compare-count")).toHaveText("2 of 2");
      await expect(compare.locator(".compare-status")).toHaveText("Looks different");
      await stage.press("ArrowRight");
      await expect(compare.locator(".compare-path")).toHaveText("/about/");

      // Actual size keeps the side and makes the box pannable.
      await compare.getByRole("button", { name: "Actual size" }).click();
      await expect(stage).toHaveClass(/compare-actual/);
      await expect(pressed).toHaveText("After");

      // The identical and new pages' pictures are never fetched.
      expect(requested.some((p) => p.endsWith("/index.png"))).toBe(false);
      expect(requested.some((p) => p.endsWith("/added.png"))).toBe(false);

      // The video is kept, one tap away.
      const video = page.locator(".review-card .review-video");
      await expect(video.locator("video")).toBeHidden();
      await video.locator("summary").click();
      await expect(video.locator("video")).toBeVisible();
    });

    // Defensive lock-in for the cobalt theme: if the reviews dashboard ever
    // grows a Decap-styled `ControlHint` (helper text under a form input),
    // its colour MUST stay readable on the cobalt background. Decap's
    // default `rgb(93, 98, 111)` is too dark and was the chat finding #12
    // motivator. Today the dashboard uses its own form controls (no Decap),
    // so the assertion skips when no `ControlHint` is visible — but if one
    // ever appears, contrast gets enforced automatically.
    test("any rendered ControlHint has ≥ 4.5:1 contrast on its background", async ({ page }) => {
      await page.addInitScript((token) => {
        localStorage.setItem("gh_reviews_token", token);
      }, FAKE_TOKEN);

      // Bare-bones GitHub mocks — we only need the dashboard to render.
      await page.route("https://api.github.com/**", async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === "/user") {
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ login: "controlhint-spec-user" }),
          });
        }
        if (path.endsWith("/actions/runs")) {
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ workflow_runs: [] }),
          });
        }
        return route.fulfill({ status: 404, body: "{}" });
      });

      await page.goto("/admin/reviews/");
      await expect(page.locator("#dashboard")).toBeVisible();

      // Look for any element whose class contains `ControlHint` (Decap's
      // emotion-CSS-in-JS naming convention). The reviews dashboard
      // currently doesn't ship Decap, so this is expected to be empty —
      // but if a future change embeds a Decap widget (or copy-pastes
      // its class names), we want the assertion to fire.
      const hints = page.locator('[class*="ControlHint"]:visible');
      const count = await hints.count();

      test.skip(
        count === 0,
        "No ControlHint elements on /admin/reviews/ — skipping contrast assertion",
      );

      for (let i = 0; i < count; i++) {
        const ratio = await hints.nth(i).evaluate((el) => {
          // Walk to the first ancestor that has a non-transparent background
          // colour — that's the surface this hint actually paints onto.
          function rgbToLuma(rgb) {
            // rgb / rgba string → 0..1 relative luminance per WCAG.
            const m = rgb.match(/\d+(?:\.\d+)?/g);
            if (!m || m.length < 3) return null;
            const [r, g, b] = m.slice(0, 3).map(Number);
            const norm = [r, g, b].map((c) => {
              const v = c / 255;
              return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
            });
            return 0.2126 * norm[0] + 0.7152 * norm[1] + 0.0722 * norm[2];
          }
          function isOpaque(rgb) {
            const m = rgb.match(/[\d.]+/g);
            if (!m) return false;
            // rgb(...) → 3 values, opaque. rgba(...) with alpha 1 also opaque.
            if (m.length === 3) return true;
            return Number(m[3]) >= 0.999;
          }
          const fg = getComputedStyle(el).color;
          let cur = el;
          let bg = "";
          while (cur && cur !== document.documentElement) {
            const c = getComputedStyle(cur).backgroundColor;
            if (c && isOpaque(c)) {
              bg = c;
              break;
            }
            cur = cur.parentElement;
          }
          if (!bg) bg = getComputedStyle(document.body).backgroundColor || "rgb(4,6,15)";

          const lFg = rgbToLuma(fg);
          const lBg = rgbToLuma(bg);
          if (lFg == null || lBg == null) return null;
          const [lighter, darker] = lFg > lBg ? [lFg, lBg] : [lBg, lFg];
          return (lighter + 0.05) / (darker + 0.05);
        });

        expect(
          ratio,
          `ControlHint #${i} contrast ratio against its background must be ≥ 4.5:1`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    });
  },
);

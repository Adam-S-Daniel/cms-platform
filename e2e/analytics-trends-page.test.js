// The Trends section of /admin/analytics/ (theme/admin/analytics/trends.js,
// docs/SITE-ANALYTICS.md): shown only when the API has trends, drawn from the
// shape scripts/analytics_modules/trends_athena.py writes, and never as HTML.
// The page, its scripts and the API are all served by the test; no network.
const fs = require("fs");
const path = require("path");
const { test, expect } = require("./base");

const ADMIN = path.join(__dirname, "..", "theme", "admin");
const ORIGIN = "https://admin.example.com";
const API = "https://analytics-api.example.com";
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };

const MONTHS = ["2026-10", "2026-11", "2026-12"];
const LABEL = '/<img src=x onerror="window.pwned=1">/';
const series = (a) => ({ page_views: a, uniques: a.map((n) => Math.ceil(n / 3)) });
const items = (label, views) => ({
  version: 1, months: MONTHS, other: [1, 0, 2],
  items: [
    { label, first_month: "2026-11", total: 42, views: [null, 42, null] },
    { label: "second", first_month: "2026-10", total: views.reduce((a, b) => a + b, 0), views },
  ],
});
function trends(months = MONTHS) {
  const n = months.length;
  return {
    "trends/index.json": { version: 1, engine: "athena", first_day: "2026-10-05", last_day: "2026-12-15" },
    "trends/monthly.json": {
      version: 1, months, days: [27, 30, 15].slice(0, n),
      segments: {
        people: series([120, 340, 95].slice(0, n)), crawlers: series([900, 800, 700].slice(0, n)),
        tests: series([0, 4, 9].slice(0, n)), scanners: series([3, 3, 3].slice(0, n)), all: series([1023, 1147, 807].slice(0, n)),
      },
    },
    "trends/pages.json": items(LABEL, [10, 20, 30]),
    "trends/referrers.json": items("news.example.net", [5, 6, 7]),
  };
}

async function open(page, files) {
  const asked = [];
  const all = {
    "rollups/index.json": { version: 1, days: [{ date: "2026-12-15", page_views: 5, uniques: 2, bot_page_views: 1 }] },
    "rollups/2026-12-15.json": { version: 1, date: "2026-12-15", pages: [["/", 5]] },
    ...files,
  };
  await page.addInitScript(() => sessionStorage.setItem("gh_reviews_token", "example-value"));
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin === API) {
      const name = url.pathname.slice(1);
      asked.push(name);
      const headers = { "access-control-allow-origin": ORIGIN, "access-control-allow-headers": "authorization" };
      if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers });
      return name in all ? route.fulfill({ json: all[name], headers }) : route.fulfill({ status: 404, json: {}, headers });
    }
    if (url.pathname === "/admin/cms-globals.js") {
      return route.fulfill({ contentType: TYPES[".js"], body: `window.CMS_ANALYTICS_API_URL=${JSON.stringify(API)};` });
    }
    const rel = url.pathname.replace(/^\/admin\//, "").replace(/\/$/, "/index.html");
    const file = path.join(ADMIN, rel);
    if (url.origin !== ORIGIN || !fs.existsSync(file)) return route.fulfill({ status: 404, body: "" });
    // The admin's policy allows no inline script.
    const headers = { "content-security-policy": "script-src 'self'" };
    return route.fulfill({ headers, contentType: TYPES[path.extname(file)] || "application/octet-stream", body: fs.readFileSync(file) });
  });
  await page.goto(`${ORIGIN}/admin/analytics/`);
  await expect(page.locator("#dashboard")).toBeVisible();
  return asked;
}

test("draws months, segments and one page over time", async ({ page }) => {
  await open(page, trends());
  await expect(page.locator("#trends")).toBeVisible();
  await expect(page.locator("#trends-monthly .an-bar")).toHaveCount(3);
  await expect(page.locator("#trends-monthly .an-dot")).toHaveCount(3);
  await expect(page.locator("#trends-stats")).toContainText("555"); // 120 + 340 + 95
  await expect(page.locator("#trends-stats")).toContainText("15 of 31 days");
  await expect(page.locator("#trends-monthly-table tbody tr")).toHaveCount(3);

  await page.locator("#trends-segments button", { hasText: "Crawlers" }).click();
  await expect(page.locator("#trends-stats")).toContainText("2,400");
  await expect(page.locator("#trends-segments button[aria-pressed=true]")).toHaveText("Crawlers");

  // From its first month on: the page that appeared in November has no October.
  await expect(page.locator("#trends-pages .an-hit")).toHaveCount(2);
  await expect(page.locator("#trends-pages .an-hit").nth(1)).toHaveAttribute("aria-label", /Fewer than 3 views/);
  await page.locator("#trends-pages-select").selectOption("1");
  await expect(page.locator("#trends-pages .an-hit")).toHaveCount(3);
  await expect(page.locator("#trends-pages-note")).toHaveText(/^60 views since /);

  await page.locator("#trends-monthly .an-hit").first().hover();
  await expect(page.locator("#trends-monthly .an-tip")).toContainText("900 page views");
});

test("a path from a log is shown as text, never as markup", async ({ page }) => {
  await open(page, trends());
  await expect(page.locator("#trends-pages-table tbody tr").first().locator("td").first()).toHaveText(LABEL);
  await expect(page.locator("#trends img")).toHaveCount(0);
  expect(await page.evaluate(() => window.pwned)).toBeUndefined();
});

test("one month is numbers, not a one-bar chart", async ({ page }) => {
  await open(page, { ...trends(["2026-12"]) });
  await expect(page.locator("#trends-stats")).toContainText("120");
  await expect(page.locator("#trends-monthly .an-bar")).toHaveCount(0);
  await expect(page.locator("#trends-monthly")).toContainText("two months");
});

test("a month with no data breaks the line and says so", async ({ page }) => {
  const files = trends();
  files["trends/monthly.json"].days = [27, 0, 15];
  await open(page, files);
  await expect(page.locator("#trends-monthly .an-hit").nth(1)).toHaveAttribute("aria-label", /: No data$/);
  await expect(page.locator("#trends-monthly .an-dot")).toHaveCount(2);
  expect(await page.locator("#trends-monthly .an-line").getAttribute("d")).toMatch(/^M[^ML]+M[^ML]+$/);
  // The page that first appeared that month, and the month after it.
  await expect(page.locator("#trends-pages .an-hit").nth(0)).toHaveAttribute("aria-label", /: No data$/);
  await expect(page.locator("#trends-pages .an-hit").nth(1)).toHaveAttribute("aria-label", /: Fewer than 3 views$/);
});

test("the section fits a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await open(page, trends());
  await expect(page.locator("#trends")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});

test("without trends the section stays hidden and the page is whole", async ({ page }) => {
  const asked = await open(page, {});
  await expect.poll(() => asked.includes("trends/index.json")).toBe(true);
  await expect(page.locator("#trends")).toBeHidden();
  await expect(page.locator("#chart svg")).toBeVisible();
  expect(asked).not.toContain("trends/monthly.json");
});

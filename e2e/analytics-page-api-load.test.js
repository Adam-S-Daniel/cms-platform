// How /admin/analytics/ (theme/admin/analytics/analytics.js) reads its API
// (docs/SITE-ANALYTICS.md): at most four requests at a time across the page,
// and a request the API refuses (429 or 503, which a throttle sends without
// CORS headers, so the browser sees a network error) is tried again after a
// wait, instead of replacing the page with "unavailable". The page, its
// scripts and the API are all served by the test; no network. The page's
// clock is Playwright's, so the waits between tries take no real time.
const fs = require("fs");
const path = require("path");
const { test, expect } = require("./base");

const ADMIN = path.join(__dirname, "..", "theme", "admin");
const ORIGIN = "https://admin.example.com";
const API = "https://analytics-api.example.com";
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
const CORS = { "access-control-allow-origin": ORIGIN, "access-control-allow-headers": "authorization" };

const DAYS = Array.from({ length: 12 }, (_, i) => `2026-12-${String(i + 1).padStart(2, "0")}`);
function files() {
  const out = {
    "rollups/index.json": {
      version: 1,
      days: DAYS.map((date) => ({ date, page_views: 5, uniques: 2, bot_page_views: 1 })),
    },
  };
  for (const date of DAYS) out[`rollups/${date}.json`] = { version: 1, date, pages: [["/", 5]] };
  return out;
}

// refuse(name, tries): how many of `name`'s first tries to refuse, and how.
// hold: true, or a test of the file's name; such answers wait until the test
// calls release().
async function open(page, { refuse = () => null, hold = false } = {}) {
  const holds = typeof hold === "function" ? hold : () => hold;
  const all = files();
  const tries = new Map();
  const asked = [];
  let inFlight = 0;
  let mostInFlight = 0;
  const held = [];
  await page.clock.install();
  await page.addInitScript(() => sessionStorage.setItem("gh_reviews_token", "example-value"));
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === API) {
      const name = url.pathname.slice(1);
      if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
      const n = (tries.get(name) || 0) + 1;
      tries.set(name, n);
      asked.push(name);
      inFlight++;
      mostInFlight = Math.max(mostInFlight, inFlight);
      if (holds(name)) await new Promise((resolve) => held.push(resolve));
      inFlight--;
      const refusal = refuse(name, n);
      if (refusal === "throttle") return route.fulfill({ status: 503, json: { message: "Service Unavailable" } });
      if (refusal === "429") return route.fulfill({ status: 429, json: {}, headers: CORS });
      return name in all ? route.fulfill({ json: all[name], headers: CORS }) : route.fulfill({ status: 404, json: {}, headers: CORS });
    }
    if (url.pathname === "/admin/cms-globals.js") {
      return route.fulfill({ contentType: TYPES[".js"], body: `window.CMS_ANALYTICS_API_URL=${JSON.stringify(API)};` });
    }
    const rel = url.pathname.replace(/^\/admin\//, "").replace(/\/$/, "/index.html");
    const file = path.join(ADMIN, rel);
    if (url.origin !== ORIGIN || !fs.existsSync(file)) return route.fulfill({ status: 404, body: "" });
    const headers = { "content-security-policy": "script-src 'self'" };
    return route.fulfill({ headers, contentType: TYPES[path.extname(file)] || "application/octet-stream", body: fs.readFileSync(file) });
  });
  await page.goto(`${ORIGIN}/admin/analytics/`);
  return {
    asked,
    tries,
    mostInFlight: () => mostInFlight,
    held,
    release() { for (const resolve of held.splice(0)) resolve(); },
  };
}

// Moves the page's clock on until `done()` holds, so every wait between tries
// passes; fails if it never does.
async function runUntil(page, done) {
  await expect.poll(async () => {
    if (await done()) return true;
    await page.clock.runFor(1000);
    return done();
  }, { timeout: 20000 }).toBe(true);
}

const listed = (page) => page.locator("#list-pages").textContent().then((t) => /\//.test(t || ""));

test("refused and unanswered requests are tried again, and the page fills in", async ({ page }) => {
  // Every other day is refused twice: once as a CORS-less 503, once as a 429.
  const refuse = (name, n) => {
    const day = Number((name.match(/-(\d\d)\.json$/) || [])[1]);
    if (!day || day % 2) return null;
    return n === 1 ? "throttle" : n === 2 ? "429" : null;
  };
  const api = await open(page, { refuse });
  await runUntil(page, () => listed(page));
  await expect(page.locator("#dashboard")).toBeVisible();
  await expect(page.locator("body")).not.toContainText("Analytics are unavailable");
  expect(api.tries.get("rollups/2026-12-02.json")).toBe(3);
  expect(api.tries.get("rollups/2026-12-01.json")).toBe(1);
  await expect(page.locator("#list-pages")).toContainText("60"); // 12 days of 5
});

test("a request still refused after every try shows the unavailable notice", async ({ page }) => {
  const api = await open(page, { refuse: (name) => (name === "rollups/2026-12-05.json" ? "throttle" : null) });
  await runUntil(page, () => page.getByText("Analytics are unavailable").isVisible());
  expect(api.tries.get("rollups/2026-12-05.json")).toBe(5); // the first try and four more
});

test("the page has at most four API requests open at once", async ({ page }) => {
  const api = await open(page, { hold: true });
  // Answer whatever is open until the lists are drawn.
  await runUntil(page, async () => {
    api.release();
    return listed(page);
  });
  expect(api.asked.length).toBeGreaterThan(DAYS.length);
  expect(api.mostInFlight()).toBeLessThanOrEqual(4);
  expect(api.mostInFlight()).toBeGreaterThan(1);
  api.release();
});

test("a new range reuses the days already asked for, and the old range's failure does not show", async ({ page }) => {
  // Dec 1 is in the 30-day range only, and refused on every try.
  const api = await open(page, {
    hold: (name) => /^rollups\/2026-12-\d\d\.json$/.test(name),
    refuse: (name) => (name === "rollups/2026-12-01.json" ? "throttle" : null),
  });
  await expect(page.locator("#dashboard")).toBeVisible();
  await expect.poll(() => api.held.length).toBeGreaterThan(0);
  await page.locator('.an-range [data-days="7"]').click();
  await runUntil(page, async () => {
    api.release();
    return listed(page);
  });
  await expect(page.locator("#list-pages")).toContainText("35"); // 7 days of 5
  // Let the 30-day render's last try on Dec 1 fail, and more.
  for (let i = 0; i < 4; i++) {
    api.release();
    await page.clock.runFor(5000);
  }
  await expect(page.locator("body")).not.toContainText("Analytics are unavailable");
  for (const day of DAYS.slice(5)) expect(api.tries.get(`rollups/${day}.json`)).toBe(1);
  api.release();
});

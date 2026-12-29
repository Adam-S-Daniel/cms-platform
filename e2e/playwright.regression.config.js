const { defineConfig } = require("@playwright/test");
const { AFTER_PORT, BEFORE_PORT, captureSides } = require("./visreg-sides");

// Which builds the two sides serve: visreg-sides.js. When the platform is
// CONSUMED, this config runs from <site>/.cms-platform/e2e, so the site's
// build is resolved from SITE_ROOT / GITHUB_WORKSPACE there, never from a
// path relative to here (that served an empty dir, so every PR-side page
// 404'd and every page diffed ~100% against styled prod).
const SIDES = captureSides();

const serve = (dir, port) => ({
  command: `npx serve "${dir}" -l ${port} --no-clipboard`,
  port,
  reuseExistingServer: !process.env.CI,
});

module.exports = defineConfig({
  testDir: ".",
  // Each test captures BOTH sides of one page: per side up to goto (30s) +
  // 0.5s + 20s networkidle + 5s quiescence + 5s animations, which exceeds Playwright's 30s
  // default; a timed-out test would lose its screenshots and be scored
  // "different".
  timeout: 150_000,
  testMatch: /regression-video\.spec\.js/,
  globalSetup: require.resolve("./regression-video.global-setup.js"),
  // Pages are independent, so several run at once; VISREG_WORKERS overrides
  // the default. Measured on 120 jodidaniel.com pages on a 4-CPU machine
  // (2026-12-08): 1 worker 360 s, 4 workers 100 s, 8 workers 62 s, 12 and 16
  // no faster (CPU-bound). ubuntu-latest has 4 vCPUs.
  fullyParallel: true,
  workers: Number(process.env.VISREG_WORKERS) || 8,
  webServer: [
    serve(SIDES.afterDir, AFTER_PORT),
    ...(SIDES.beforeDir ? [serve(SIDES.beforeDir, BEFORE_PORT)] : []),
  ],
  use: {
    baseURL: process.env.CMS_BASE_URL || `http://localhost:${AFTER_PORT}`,
    viewport: { width: 1920, height: 1080 },
  },
  projects: [
    {
      name: "regression-video",
      use: { browserName: "chromium" },
    },
  ],
});

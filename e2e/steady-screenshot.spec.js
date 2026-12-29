// @lane: local — renders inline HTML with setContent; no network
// The visual-regression pipeline compares two captures of a page, so a capture
// must not depend on how far an animation had got (jodidaniel.com PR #1133: two
// identical pages were reported different because one side was shot mid-fade).
const { test, expect } = require("./base");
const { waitForRenderSettled, STEADY_SCREENSHOT } = require("./wait-for-render");

const html = (css) => `<!doctype html><html><head><style>
  body { margin: 0; background: #fff }
  #box { width: 200px; height: 200px; background: #ff5530 }
  @keyframes fade { from { opacity: 0 } }
  @keyframes bounce { to { transform: translateY(300px) } }
  ${css}
</style></head><body><div id="box"></div></body></html>`;

async function settledShot(page, css) {
  await page.setContent(html(css));
  await waitForRenderSettled(page);
  return page.screenshot(STEADY_SCREENSHOT);
}

test.describe("steady visual-regression captures", () => {
  // The pipeline captures in Chromium only (playwright.regression.config.js).
  test.skip(({ browserName }) => browserName !== "chromium", "the pipeline captures in Chromium");

  test("a load animation is waited for, not caught part-way", async ({ page }) => {
    await page.setContent(html("#box { animation: fade 1s linear 1s both }"));
    await waitForRenderSettled(page);
    const opacity = await page.evaluate(
      () => getComputedStyle(document.getElementById("box")).opacity,
    );
    expect(opacity).toBe("1");
  });

  test("an animation started when another ends is waited for too", async ({ page }) => {
    await page.setContent(html("#box { animation: fade 1s linear 0.5s both }"));
    await page.evaluate(() => {
      const box = document.getElementById("box");
      box.addEventListener("animationend", () => {
        box.style.transition = "margin-left 1s linear";
        box.style.marginLeft = "300px";
      });
    });
    await waitForRenderSettled(page);
    const left = await page.evaluate(
      () => getComputedStyle(document.getElementById("box")).marginLeft,
    );
    expect(left).toBe("300px");
  });

  test("a never-ending animation does not hold the capture and is shot at rest", async ({
    page,
  }) => {
    const still = await settledShot(page, "");
    const bouncing = await settledShot(
      page,
      "#box { animation: bounce 0.7s linear infinite alternate }",
    );
    expect(bouncing.equals(still)).toBe(true);
  });

  test("an animation longer than the wait is shot in its final state", async ({ page }) => {
    const still = await settledShot(page, "");
    const slow = await settledShot(page, "#box { animation: fade 60s linear both }");
    expect(slow.equals(still)).toBe(true);
  });
});

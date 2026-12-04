// @lane: local — drives the in-browser test-repo Decap admin (index-test.html); no network, no GitHub
const { test, expect } = require("./base");
const { readDraftContent } = require("./cms-test-backend");
const { HINT, openRanked, shownOrder, widget } = require("./position-widget-fixture");

// ── What this proves (cms-platform#1179) ──────────────────────────────────
// The `position` widget replaces a hand-typed Order number. In the real Decap
// bundle: it lists the collection in site order with the edited item in
// place; Move up writes ONE file with the midpoint between its new
// neighbors; the saved fraction comes back through Decap's front-matter
// parse in the same place; equal neighbors are skipped, never collided with;
// a stored value another item has cannot be saved; a new item starts at the
// bottom; and a failed load says so and leaves the stored value alone. The
// math alone is position-widget.test.js (vm sandbox).

const ITEMS = [
  ["alpha", "Alpha", 1],
  ["beta", "Beta", 2],
  ["gamma", "Gamma", 3],
  ["delta", "Delta", 4],
];

const saveButton = (page) => page.getByRole("button", { name: /^save$/i }).first();
const expectSaved = (page) => expect(page.getByText("Entry saved", { exact: true })).toBeVisible({ timeout: 30_000 });

// Site order as the layouts build it: weight, then file name.
function siteOrder(items) {
  return [...items].sort((a, b) => a[2] - b[2] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map((i) => i[1]);
}

function savedWeight(content) {
  const m = /^weight: (.+)$/m.exec(content || "");
  return m ? Number(m[1]) : null;
}

async function unpublishedKeys(page) {
  return page.evaluate(() => Object.keys(window.repoFilesUnpublished || {}));
}

test.describe("Position in the list (#1179)", { tag: ["@admin-write"] }, () => {
  // Each test seeds its own in-browser backend in a fresh page.
  test.describe.configure({ timeout: 180_000 });

  test("Move up writes one file with the midpoint, and the rebuilt order matches the picker", async ({ page }) => {
    await openRanked(page, { items: ITEMS, route: "#/collections/ranked/entries/delta" });
    await expect.poll(() => shownOrder(page), { timeout: 30_000 }).toEqual(["Alpha", "Beta", "Gamma", "Delta"]);
    await expect(page.getByText(HINT)).toBeVisible();

    const up = widget(page).getByRole("button", { name: "Move up, now 4 of 4" });
    await expect(up).toBeVisible();
    await up.click();
    await expect.poll(() => shownOrder(page)).toEqual(["Alpha", "Beta", "Delta", "Gamma"]);
    await expect(widget(page).getByRole("button", { name: "Move up, now 3 of 4" })).toBeFocused();
    await expect(widget(page).getByRole("status").last()).toHaveText("Moved up. Now 3 of 4.");

    await saveButton(page).click();
    await expectSaved(page);
    expect(await unpublishedKeys(page)).toEqual(["ranked/delta"]);
    const content = await readDraftContent(page, { collection: "ranked", slug: "delta" });
    expect(savedWeight(content)).toBe(2.5);
    expect(content).toMatch(/^weight: 2\.5$/m);

    const rebuilt = ITEMS.map((i) => (i[0] === "delta" ? [i[0], i[1], savedWeight(content)] : i));
    expect(siteOrder(rebuilt)).toEqual(["Alpha", "Beta", "Delta", "Gamma"]);
  });

  test("a saved fraction round-trips: reopened, the item is where it was put", async ({ page }) => {
    const items = ITEMS.map((i) => (i[0] === "delta" ? [i[0], i[1], 2.5] : i));
    await openRanked(page, { items, route: "#/collections/ranked/entries/delta" });
    await expect.poll(() => shownOrder(page), { timeout: 30_000 }).toEqual(["Alpha", "Beta", "Delta", "Gamma"]);
    await widget(page).getByRole("button", { name: "Move up, now 3 of 4" }).click();
    await expect.poll(() => shownOrder(page)).toEqual(["Alpha", "Delta", "Beta", "Gamma"]);
    await saveButton(page).click();
    await expectSaved(page);
    const content = await readDraftContent(page, { collection: "ranked", slug: "delta" });
    expect(savedWeight(content)).toBe(1.5);
  });

  test("equal neighbors are skipped with a plain note, never collided with", async ({ page }) => {
    const items = [
      ["alpha", "Alpha", 1],
      ["beta", "Beta", 2],
      ["gamma", "Gamma", 2],
      ["delta", "Delta", 4],
    ];
    await openRanked(page, { items, route: "#/collections/ranked/entries/delta" });
    await expect.poll(() => shownOrder(page), { timeout: 30_000 }).toEqual(["Alpha", "Beta", "Gamma", "Delta"]);
    await widget(page).getByRole("button", { name: "Move up, now 4 of 4" }).click();
    await expect.poll(() => shownOrder(page)).toEqual(["Alpha", "Delta", "Beta", "Gamma"]);
    await expect(widget(page).locator("[data-position-note]")).toHaveText(
      "“Beta” and “Gamma” have the same place number, so this item cannot go between them. It moved to the nearest free place instead.",
    );
    await saveButton(page).click();
    await expectSaved(page);
    const content = await readDraftContent(page, { collection: "ranked", slug: "delta" });
    expect(savedWeight(content)).toBe(1.5);
  });

  test("a stored value another item has cannot be saved", async ({ page }) => {
    const items = [
      ["alpha", "Alpha", 1],
      ["beta", "Beta", 2],
      ["gamma", "Gamma", 2],
    ];
    await openRanked(page, { items, route: "#/collections/ranked/entries/gamma" });
    await expect.poll(() => shownOrder(page), { timeout: 30_000 }).toEqual(["Alpha", "Beta", "Gamma"]);
    await expect(widget(page).locator("[data-position-clash]")).toContainText("“Beta” already has this item's place number");
    // An unrelated edit, so Save is a real attempt.
    await page.getByLabel(/^Title$/).fill("Gamma two");
    await saveButton(page).click();
    await expect(page.getByText(/already has this place in the list/).first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText("Entry saved", { exact: true })).toHaveCount(0);
    expect(await unpublishedKeys(page)).toEqual([]);

    // Moving it clears the clash and the save goes through.
    await expect(widget(page).getByRole("button", { name: "Move down, now 3 of 3" })).toHaveAttribute("aria-disabled", "true");
    await widget(page).getByRole("button", { name: "Move up, now 3 of 3" }).click();
    await expect(widget(page).locator("[data-position-clash]")).toHaveCount(0);
    await saveButton(page).click();
    await expectSaved(page);
    const content = await readDraftContent(page, { collection: "ranked", slug: "gamma" });
    expect(savedWeight(content)).toBe(1.5);
  });

  // The edited row reads "This item" until the title is saved: the widget
  // re-renders on its own value, not on every keystroke in another field.
  test("a new item starts at the bottom", async ({ page }) => {
    await openRanked(page, { items: ITEMS, route: "#/collections/ranked/new" });
    await page.getByLabel(/^Title$/).fill("Epsilon");
    await expect.poll(() => shownOrder(page), { timeout: 30_000 }).toEqual(["Alpha", "Beta", "Gamma", "Delta", "This item"]);
    await expect(widget(page).getByRole("button", { name: "Move down, now 5 of 5" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await saveButton(page).click();
    await expectSaved(page);
    const content = await readDraftContent(page, { collection: "ranked", slug: "epsilon" });
    expect(savedWeight(content)).toBe(5);
  });

  test("a failed load says so and leaves the stored value alone", async ({ page }) => {
    await openRanked(page, { items: ITEMS, route: "#/collections/ranked/entries/beta", failList: true });
    await expect(widget(page).locator("[data-position-failed]")).toHaveText(
      "Could not load the list; the position is unchanged.",
      { timeout: 30_000 },
    );
    await expect(widget(page).getByRole("button")).toHaveCount(0);
    await page.getByLabel(/^Title$/).fill("Beta renamed");
    await saveButton(page).click();
    await expectSaved(page);
    const content = await readDraftContent(page, { collection: "ranked", slug: "beta" });
    expect(content).toContain("title: Beta renamed");
    expect(savedWeight(content)).toBe(2);
  });
});

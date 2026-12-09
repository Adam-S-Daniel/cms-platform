// @lane: local — uses the in-browser test-repo backend (admin/index-test.html); no real GitHub
const { test, expect } = require("./base");
const { loadTestAdmin } = require("./cms-test-backend");

// Every collection list, and global search, says an entry's status in one
// chip with one word: Draft, Hidden or Scheduled (Publishing… and Needs
// attention need GitHub, which this backend has none of), and a live entry
// has no chip. The chip replaces Decap's own Draft / In review / Ready badge
// and the "Unpublished Entries" heading, so a card never says its status
// twice.
//
// admin/posts-list-enhance.js reads each card's entry from the props React
// keeps on the card's <li> (entryFromCard). That is the one part a vm
// sandbox cannot prove, because it depends on the real bundle's component
// tree, so this spec drives the REAL Decap bundle. If a Decap bump moves the
// props, the chips here disappear and Decap's badges come back.
//
// Seeded through `window.repoFiles` / `window.repoFilesUnpublished`, like
// cms-posts-list-front-matter.spec.js; the shell is admin/index-test.html,
// whose config-test.yml is fixed (never opted out by a consumer's
// base_collections), so this spec is not guarded.

const post = (title, { published = true, publishDate = "" } = {}) =>
  [
    "---",
    `title: ${title}`,
    "slug: ''",
    "date: 2026-03-01 09:00:00 -0400",
    "excerpt: ''",
    "tags: []",
    "featured_image: ''",
    `published: ${published}`,
    `publish_date: '${publishDate}'`,
    "---",
    "",
    "Body",
    "",
  ].join("\n");

const page = (title, { published = true } = {}) =>
  ["---", `title: ${title}`, `published: ${published}`, "---", "", "Body", ""].join("\n");

const draft = (collection, slug, path, content, status) => ({
  slug,
  collection,
  status,
  diffs: [{ path, newFile: true, content }],
});

const SEED = {
  repoFiles: {
    _posts: {
      "2026-03-01-chip-live.md": { content: post("Chip live post") },
      "2026-03-02-chip-hidden.md": { content: post("Chip hidden post", { published: false }) },
      "2026-03-03-chip-scheduled.md": {
        content: post("Chip scheduled post", { published: false, publishDate: "2099-01-15 09:00:00 -0500" }),
      },
    },
    _tags: {},
    _projects: {},
    pages: {
      "chip-about.md": { content: page("Chip about page") },
      "chip-uses.md": { content: page("Chip uses page", { published: false }) },
    },
  },
  repoFilesUnpublished: {
    "posts/2026-03-04-chip-draft": draft(
      "posts",
      "2026-03-04-chip-draft",
      "_posts/2026-03-04-chip-draft.md",
      post("Chip draft post", { published: false }),
      "draft",
    ),
    "posts/2026-03-05-chip-review": draft(
      "posts",
      "2026-03-05-chip-review",
      "_posts/2026-03-05-chip-review.md",
      post("Chip review post"),
      "pending_review",
    ),
    "pages/chip-now": draft("pages", "chip-now", "pages/chip-now.md", page("Chip now page"), "draft"),
  },
};

const NEW_BUTTON = '[class*="CollectionTopNewButton"]';
const card = (pg, collection, slug) => pg.locator(`li:has(> a[href$="#/collections/${collection}/entries/${slug}"])`);

// Stand on a list without reloading: see cms-posts-list-front-matter.spec.js's
// openPostsList for why the route is set by hash after Decap has rendered.
async function openList(pg, collection) {
  await expect(pg.locator(NEW_BUTTON)).toBeVisible({ timeout: 60_000 });
  await pg.evaluate((c) => {
    location.hash = `#/collections/${c}`;
  }, collection);
  await expect(pg.locator(NEW_BUTTON)).toBeVisible();
}

async function expectChip(pg, collection, slug, word) {
  const li = card(pg, collection, slug);
  await expect(li, `${collection}/${slug} is listed`).toHaveCount(1, { timeout: 60_000 });
  const chips = li.locator(".cms-ple-pill");
  if (word === null) {
    await expect(li).toHaveAttribute("data-cms-status", "1", { timeout: 30_000 });
    await expect(chips, `${collection}/${slug} is live: no chip`).toHaveCount(0);
  } else {
    await expect(chips, `${collection}/${slug}`).toHaveText([word], { timeout: 30_000 });
  }
  // Decap's own badge is gone from every card whose entry was read.
  await expect(li.locator("[class*='WorkflowBadge']")).toBeHidden();
}

test.describe(
  "Collection lists: one status chip per entry, on the real Decap bundle",
  // Tagged @admin-read: drives /admin/* but is read-only. See playwright.config.js.
  { tag: ["@admin-read"] },
  () => {
    test.describe.configure({ timeout: 180_000 });

    test("the Posts list says Draft, Hidden or Scheduled once per card, and nothing for a live post", async ({
      page: pg,
    }) => {
      await loadTestAdmin(pg, { seed: SEED });
      await openList(pg, "posts");

      await expectChip(pg, "posts", "2026-03-01-chip-live", null);
      await expectChip(pg, "posts", "2026-03-02-chip-hidden", "Hidden");
      await expectChip(pg, "posts", "2026-03-03-chip-scheduled", "Scheduled for January 15, 2099");
      await expectChip(pg, "posts", "2026-03-04-chip-draft", "Draft");
      // Decap called this one "In review"; nothing is published until Publish.
      await expectChip(pg, "posts", "2026-03-05-chip-review", "Draft");

      await expect(pg.getByText("Unpublished Entries", { exact: true })).toBeHidden();
      // The summary's " — Hidden" data carrier never reaches the title.
      await expect(card(pg, "posts", "2026-03-02-chip-hidden").locator("h2")).toHaveText("Chip hidden post");
    });

    test("another collection's list uses the same chips", async ({ page: pg }) => {
      await loadTestAdmin(pg, { seed: SEED });
      await openList(pg, "pages");

      await expectChip(pg, "pages", "chip-about", null);
      await expectChip(pg, "pages", "chip-uses", "Hidden");
      await expectChip(pg, "pages", "chip-now", "Draft");
      await expect(pg.getByText("Unpublished Entries", { exact: true })).toBeHidden();
    });

    test("global search results carry the chip, and the title loses the Hidden suffix", async ({ page: pg }) => {
      await loadTestAdmin(pg, { seed: SEED, route: "#/search/Chip%20hidden" });
      const li = pg.locator('li:has(a[href$="#/collections/posts/entries/2026-03-02-chip-hidden"])');
      await expect(li.locator(".cms-ple-pill")).toHaveText(["Hidden"], { timeout: 60_000 });
      await expect(li).not.toContainText("— Hidden");
    });

    // Search keys its cards by index, so a second search reuses the first
    // one's <li>s; React's fiber on a reused node can still hold the
    // previous result's entry. Each card must say its OWN entry's status.
    test("a second search does not carry the first one's statuses", async ({ page: pg }) => {
      await loadTestAdmin(pg, { seed: SEED, route: "#/search/Chip%20hidden" });
      const hidden = pg.locator('li:has(a[href$="#/collections/posts/entries/2026-03-02-chip-hidden"])');
      await expect(hidden.locator(".cms-ple-pill")).toHaveText(["Hidden"], { timeout: 60_000 });
      for (const [term, slug, word] of [
        ["Chip%20live", "2026-03-01-chip-live", null],
        ["Chip", "2026-03-02-chip-hidden", "Hidden"],
        ["Chip%20post", "2026-03-01-chip-live", null],
        ["Chip%20scheduled", "2026-03-03-chip-scheduled", "Scheduled for January 15, 2099"],
        ["Chip", "2026-03-01-chip-live", null],
        ["Chip%20page", "chip-uses", "Hidden"],
      ]) {
        await pg.evaluate((h) => {
          location.hash = h;
        }, `#/search/${term}`);
        const li = pg.locator(`li:has(a[href$="/entries/${slug}"])`);
        await expect(li).toBeVisible({ timeout: 60_000 });
        if (word === null) await expect(li.locator(".cms-ple-pill")).toHaveCount(0);
        else await expect(li.locator(".cms-ple-pill")).toHaveText([word]);
      }
    });
  },
);

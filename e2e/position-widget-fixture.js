// Shared setup for the specs that drive the `position` widget (cms-platform#1179)
// on admin/index-test.html: Decap's in-browser test-repo backend, no network.
//
// config-test.yml ships no collection that uses the widget, so the setup
// appends one (`ranked`, folder `_ranked`) to the served config, the way
// cms-validation-feedback.spec.js appends fields. `collections:` is the
// file's last key, so a two-space `- name:` item lands in that list.

const { expect } = require("./base");
const { signInAt } = require("./cms-test-backend");

const HINT = "Use the arrows to move this item up or down. The site lists the items in this order.";

const RANKED_COLLECTION = `
  - name: ranked
    label: Ranked
    label_singular: Ranked item
    folder: _ranked
    create: true
    delete: true
    slug: "{{slug}}"
    fields:
      - { name: title, label: Title, widget: string, required: true }
      - { name: weight, label: "Position in the list", widget: position, label_field: title, hint: "${HINT}" }
      - { name: body, label: Body, widget: markdown, required: false }
`;

function rankedFile(title, weight) {
  const w = weight === null ? "" : `weight: ${weight}\n`;
  return { content: `---\ntitle: ${title}\n${w}---\n\nAbout ${title}.\n` };
}

// `items` is [[slug, title, weight], ...]. `failList` makes listing the
// folder throw while a direct read of one file still works, which is how a
// failed load of the neighbors looks to the widget (Decap's query rejects).
async function openRanked(page, { items, route, failList = false }) {
  await page.route(/\/admin\/config-test\.yml$/, async (r) => {
    const res = await r.fetch();
    const config = (await res.text()) + RANKED_COLLECTION;
    await r.fulfill({ status: 200, contentType: "text/yaml", body: config });
  });
  const ranked = {};
  for (const [slug, title, weight] of items) ranked[`${slug}.md`] = rankedFile(title, weight);
  await page.addInitScript(
    ({ seed, fail }) => {
      let folder = seed;
      if (fail) {
        folder = new Proxy(seed, {
          ownKeys() {
            throw new Error("listing refused (test)");
          },
        });
      }
      window.repoFiles = { _posts: {}, _tags: {}, _projects: {}, pages: {}, _ranked: folder };
      window.repoFilesUnpublished = [];
      window.__AUTOSAVE_IDLE_MS = 3_600_000;
    },
    { seed: ranked, fail: failList },
  );
  page.on("pageerror", (err) => console.log(`[pageerror] ${err.name}: ${err.message}`));
  await signInAt(page, route);
  await expect(page.locator("[data-position-widget]")).toBeVisible({ timeout: 60_000 });
}

const widget = (page) => page.locator("[data-position-widget]");

// The titles in the order the picker shows them.
async function shownOrder(page) {
  return widget(page)
    .locator("[data-position-row] .cms-position-title")
    .allTextContents();
}

module.exports = { HINT, RANKED_COLLECTION, openRanked, rankedFile, shownOrder, widget };

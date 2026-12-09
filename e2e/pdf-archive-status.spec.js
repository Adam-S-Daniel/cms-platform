// @lane: local — drives the in-browser test-repo Decap admin (index-test.html); the GitHub status read is mocked via page.route
const { test, expect } = require("./base");
const YAML = require("yaml");
const { signInAt } = require("./cms-test-backend");
const cap = require("./site-capabilities");

// ── What this proves ──────────────────────────────────────────────────────
// theme/admin/pdf-archive-status.js (cms-platform#1192) puts one line under
// the Archived PDF field saying whether the daily job saved a private copy.
// The unit half (vm sandbox, fake DOM) is pdf-archive-status.test.js; this is
// the half only the real Decap bundle can give: the field's DOM id, the line
// landing in the field's own wrapper, and the words on a phone screen.
//
// Harness: index-test.html (Decap's in-browser test-repo backend) with the
// site's own rendered config, so whichever folder collection carries the
// shared archived-PDF fields is the one opened. A site without those fields
// (a consumer without a media collection) skips. The collection gains an
// `article_url` field when it has none (the capture job reads that key), the
// shell is told the site saves copies (window.CMS_PDF_ARCHIVE), and the
// status file on persistent/media-archive is answered by page.route once a
// stand-in GitHub token is stored (without one the line reads nothing).
// Nothing is saved; nothing reaches GitHub.

const SLUG = "pdf-status-probe";
const STATES = [
  {
    name: "saved",
    record: { state: "saved", attempts: 1, last_try: "2026-12-05", file: `${SLUG}.pdf`, landed: true },
    file: `${SLUG}.pdf`,
    text: "A private copy was saved automatically on Dec 5, 2026.",
  },
  {
    name: "waiting",
    record: null,
    file: "",
    text: "A copy is saved automatically the morning after this is published.",
  },
  {
    name: "gave-up",
    record: { state: "stopped", attempts: 3, last_try: "2026-12-13", failure: "blocked" },
    file: "",
    text:
      "Couldn't save a copy: the site turns away automated readers. It has stopped trying, " +
      "so a copy has to be added by hand.",
  },
];

function archivedCollection(config) {
  return (
    (config.collections || []).find((collection) => {
      const names = new Set((collection.fields || []).map((field) => field && field.name));
      return collection.folder && cap.ARCHIVED_PDF_FIELD_NAMES.every((name) => names.has(name));
    }) || null
  );
}

function testConfig(config, collection) {
  const out = { ...config, backend: { name: "test-repo" } };
  delete out.local_backend;
  delete out.publish_mode;
  out.collections = (config.collections || []).map((c) => {
    if (c.name !== collection.name) return c;
    const names = (c.fields || []).map((f) => f && f.name);
    if (names.includes("article_url")) return c;
    return {
      ...c,
      fields: [
        ...(c.fields || []).slice(0, 1),
        { name: "article_url", label: "Link", widget: "string", required: false },
        ...(c.fields || []).slice(1),
      ],
    };
  });
  return YAML.stringify(out);
}

function seed(config, collection, file) {
  const lines = ["---", "title: PDF status probe", "article_url: https://news.example.com/story"];
  if (file) lines.push(`pdf_archive_file: "${file}"`, "pdf_public: false");
  lines.push("---", "");
  const tree = {};
  for (const c of config.collections || []) if (c.folder) tree[c.folder] = tree[c.folder] || {};
  let cursor = tree;
  const parts = collection.folder.split("/").filter(Boolean);
  for (const part of parts) cursor = cursor[part] = cursor[part] || {};
  cursor[`${SLUG}.${collection.extension || "md"}`] = { content: lines.join("\n") };
  return tree;
}

test.describe("Archived PDF copy status line (#1192)", { tag: ["@admin-read"] }, () => {
  test.describe.configure({ timeout: 180_000 });

  for (const state of STATES) {
    test(`says the ${state.name} state under the Archived PDF field`, async ({ page }, testInfo) => {
      const res = await page.request.get("/admin/config.yml");
      expect(res.ok(), "rendered /admin/config.yml should be readable").toBe(true);
      const config = YAML.parse(await res.text()) || {};
      const collection = archivedCollection(config);
      test.skip(!collection, "this site opts no collection into archived_pdf_fields (no media collection)");

      await page.route(/\/admin\/config-test\.yml$/, (route) =>
        route.fulfill({ status: 200, contentType: "text/yaml", body: testConfig(config, collection) }),
      );
      // The site identity is admin/cms-globals.js (#1197).
      await page.route(/\/admin\/cms-globals\.js$/, async (route) => {
        const response = await route.fetch();
        const body = (await response.text()).replace(
          /window\.CMS_PDF_ARCHIVE=(?:true|false);/,
          "window.CMS_PDF_ARCHIVE=true;",
        );
        await route.fulfill({ response, body });
      });
      const reads = [];
      await page.route("https://api.github.com/**", async (route) => {
        const url = route.request().url();
        if (!/\/contents\/capture-status\.json\?ref=persistent%2Fmedia-archive$/.test(url)) {
          await route.fulfill({ status: 404, body: "" });
          return;
        }
        reads.push(route.request());
        const items = state.record ? { [SLUG]: state.record } : {};
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ version: 1, items }) });
      });
      await page.addInitScript((tree) => {
        window.repoFiles = JSON.parse(tree);
        window.repoFilesUnpublished = [];
        window.__AUTOSAVE_IDLE_MS = 3_600_000;
      }, JSON.stringify(seed(config, collection, state.file)));

      await signInAt(page, `#/collections/${collection.name}/entries/${SLUG}`);
      const field = page.getByRole("textbox", {
        name: /^Archived PDF \(file name in the private archive\)(?: \(optional\))?$/i,
      });
      await expect(field).toBeVisible({ timeout: 60_000 });
      await expect(field).toHaveValue(state.file);

      // The test-repo sign-in stores no GitHub token, so nothing is read and
      // no line is shown (the admin specs that forbid GitHub requests rely on
      // this). A GitHub token then makes the next paint read the status file.
      const line = page.locator("[data-cms-pdf-archive-status]");
      await expect(line).toHaveCount(0);
      expect(reads).toHaveLength(0);
      await page.evaluate(() => {
        const user = JSON.parse(localStorage.getItem("decap-cms-user") || "{}");
        localStorage.setItem("decap-cms-user", JSON.stringify({ ...user, token: "test-token" }));
        document.dispatchEvent(new Event("input"));
      });
      await expect(line).toHaveText(state.text);
      await expect(line).toHaveCount(1);
      // In the field's own wrapper, after Decap's children: the field is not moved.
      expect(
        await line.evaluate((el) => {
          const input = el.parentElement.querySelector('[id^="pdf_archive_file-field-"]');
          return Boolean(input) && el.parentElement.lastElementChild === el;
        }),
      ).toBe(true);
      expect(reads.length).toBeGreaterThan(0);
      expect(reads[0].headers()["cache-control"] || "").not.toMatch(/max-age=[1-9]/);

      await line.scrollIntoViewIfNeeded();
      const shot = testInfo.outputPath(`pdf-archive-${state.name}.png`);
      await page.screenshot({ path: shot });
      await testInfo.attach(`archived PDF status: ${state.name}`, { path: shot, contentType: "image/png" });
    });
  }
});

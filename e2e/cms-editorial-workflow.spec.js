// @lane: local — drives the in-browser test-repo backend; never touches real GitHub
const { test, expect } = require("./base");
const { captureStep } = require("./manual-capture");
const { publishedSwitch, markEphemeralTestPost, setPublished, expectPublished } = require("./cms-editor-ui");
const { EPHEMERAL_DATE, TEST_POST_MARKERS } = require("./prod-mutate-fixture");
const YAML = require("yaml");
const path = require("node:path");
const { guard } = require("./base-collections-guards");
const { signInAt } = require("./cms-test-backend");
const cap = require("./site-capabilities");
// SITE_ROOT for the #33 base_collections guard (build-INDEPENDENT source signal).
const SITE_ROOT = process.env.SITE_ROOT || path.resolve(__dirname, "..");

// Editorial-workflow + GitHub-style backend e2e coverage.
//
// Why this exists: cms-smoke and cms-publish-flow both drive
// admin/index-local.html, which sets `local_backend: true`.
// Decap's local backend forces SIMPLE MODE regardless of
// `publish_mode: editorial_workflow` (cms-publish-flow.spec.js:19-22).
// That means the entire editorial-workflow code path — load an
// EXISTING entry, render the form for that entry, fire the
// per-field disabled gate, route Save through the workflow
// instead of straight-to-disk — has zero coverage. A regression
// where every field opens read-only in production is invisible
// to those tests.
//
// This spec uses Decap's official `test-repo` backend
// (admin/config-test.yml + admin/index-test.html) with
// editorial_workflow ON. The test-repo backend runs entirely
// in-browser and reads its initial file tree from the globals
// `window.repoFiles` and `window.repoFilesUnpublished`, which
// we seed via Playwright's `addInitScript` — so the editor
// mounts on a deterministic repo state every run.
//
// Source for the seeding shape:
//   https://github.com/decaporg/decap-cms/blob/main/packages/decap-cms-backend-test/src/implementation.ts
//   https://github.com/decaporg/decap-cms/blob/main/dev-test/index.html

const SEED_POST_SLUG = "2026-04-25-replacement-test-post-1";
const SEED_POST_TITLE = "Replacement test post 1";
const RESERVED_PREVIEW_ORIGIN = "https://preview-pr0.example.com";
const RESERVED_CANONICAL_HOST = "example.com";
const PREVIEW_PROBE_BRANCH = "preview-hostname-browser-probe";
const PDF_FIELD_NAMES = cap.ARCHIVED_PDF_FIELD_NAMES;
const AUTHORED_HOST_TOKEN = "Authored {{CMS_CURRENT_HOST}}";
const PDF_ARCHIVE_HINT =
  'Optional. When the item has a link, a private copy of the linked page is saved automatically the morning after it is published, and its file name appears here. To add one by hand, enter the PDF file name from the private media archive, for example "example-article.pdf". Leave blank when there is no archived copy.';

// Front matter intentionally mirrors the real entry the bug was
// reported against — empty-string `slug`, `excerpt`, `featured_image`,
// `publish_date`; null `reading_time`. If any of those values trip
// a widget into a stuck/disabled state, this spec catches it.
const SEED_POST_CONTENT = `---
title: ${SEED_POST_TITLE}
slug: ''
date: 2026-04-25 16:33:00 -0400
excerpt: ''
tags: []
featured_image: ''
published: true
publish_date: ''
reading_time: null
---

Wow, a post
`;

// Decap's test-repo backend reads `window.repoFiles` recursively
// (top-level keys → folders, leaf objects → `{ content }`). We
// seed exactly the file under test plus the empty collection
// folders so the dashboard renders without 404 noise.
function buildSeed({ postContent = SEED_POST_CONTENT } = {}) {
  return {
    repoFiles: {
      _posts: {
        "2026-04-25-replacement-test-post-1.md": {
          content: postContent,
        },
      },
      _tags: {},
      _projects: {},
      pages: {},
    },
    // No open editorial-workflow drafts — entry is fully published,
    // so opening it should land on the editable published-entry view
    // with the "Delete published entry" button rendered.
    repoFilesUnpublished: [],
  };
}

// Seeds the backend and signs in on `route`; the caller waits for its screen.
async function loadAdmin(page, { route, ...options }) {
  const seed = buildSeed(options);
  // Run BEFORE any document scripts — Decap reads window.repoFiles
  // at backend-initialise time. addInitScript fires on each new
  // browsing context; serialised JSON keeps the data stable.
  await page.addInitScript((seedJson) => {
    const s = JSON.parse(seedJson);
    window.repoFiles = s.repoFiles;
    window.repoFilesUnpublished = s.repoFilesUnpublished;
  }, JSON.stringify(seed));

  page.on("pageerror", (err) => console.log(`[pageerror] ${err.name}: ${err.message}`));
  page.on("console", (msg) => {
    if (msg.type() === "error") console.log(`[console.error] ${msg.text()}`);
  });

  await signInAt(page, route);
}

function asTestRepoConfig(source, shellOrigin) {
  const config = YAML.parse(source) || {};
  config.backend = { name: "test-repo", branch: PREVIEW_PROBE_BRANCH };
  config.publish_mode = "editorial_workflow";
  config.site_url = shellOrigin;
  config.display_url = shellOrigin;
  delete config.local_backend;
  return YAML.stringify(config);
}

function archivedPdfCollection(source) {
  const config = YAML.parse(source) || {};
  return (
    (config.collections || []).find((collection) => {
      const names = new Set((collection.fields || []).map((field) => field && field.name));
      return collection.folder && PDF_FIELD_NAMES.every((name) => names.has(name));
    }) || null
  );
}

function seedFileTree(filePath, content) {
  const root = {};
  const parts = filePath.split("/").filter(Boolean);
  let cursor = root;
  for (const part of parts.slice(0, -1)) {
    cursor[part] = {};
    cursor = cursor[part];
  }
  cursor[parts.at(-1)] = { content };
  return root;
}

async function loadPreviewPdfEditor(page, baseURL, configSource, collection) {
  const upstreamURL = new URL(baseURL);
  const local =
    (process.env.TARGET || "local").toLowerCase() === "local" ||
    ["localhost", "127.0.0.1"].includes(upstreamURL.hostname);
  const shellOrigin = local ? RESERVED_PREVIEW_ORIGIN : upstreamURL.origin;

  await page.route("**/*", async (route) => {
    if (["GET", "HEAD"].includes(route.request().method())) {
      await route.fallback();
    } else {
      await route.abort();
    }
  });

  if (local) {
    const upstreamOrigin = upstreamURL.origin;
    await page.route(`${RESERVED_PREVIEW_ORIGIN}/**`, async (route) => {
      const requested = new URL(route.request().url());
      if (!["GET", "HEAD"].includes(route.request().method())) {
        await route.abort();
        return;
      }
      const upstream = new URL(requested.pathname + requested.search, upstreamOrigin);
      const response = await route.fetch({ url: upstream.href });
      if (requested.pathname === "/admin/config.yml") {
        await route.fulfill({
          response,
          body: asTestRepoConfig(configSource, shellOrigin),
        });
      } else if (requested.pathname === "/admin/cms-globals.js") {
        await route.fulfill({ response, body: replaceInjectedCanonicalHost(await response.text()) });
      } else {
        await route.fulfill({ response });
      }
    });
  } else {
    await page.route("**/admin/config.yml", async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, body: asTestRepoConfig(configSource, shellOrigin) });
    });
  }

  const slug = "pdf-fields-probe";
  const content = [
    "---",
    "title: PDF fields probe",
    "pdf_archive_file: example-article.pdf",
    `pdf_label: "${AUTHORED_HOST_TOKEN}"`,
    "---",
    "",
  ].join("\n");
  const extension = collection.extension || "md";
  const repoFiles = seedFileTree(`${collection.folder}/${slug}.${extension}`, content);
  await page.addInitScript((seedJson) => {
    window.repoFiles = JSON.parse(seedJson);
    window.repoFilesUnpublished = [];
  }, JSON.stringify(repoFiles));

  // The entry route before signing in: Decap boots once and lands there.
  await page.goto(`${shellOrigin}/admin/index.html#/collections/${collection.name}/entries/${slug}`);
  await page.getByRole("button", { name: /login/i }).click();
  return { currentHost: new URL(shellOrigin).hostname };
}

// The site identity is admin/cms-globals.js (#1197), not an inline block.
function replaceInjectedCanonicalHost(globalsJs) {
  return globalsJs
    .replace(
      /window\.CMS_SITE_ORIGIN=(?:"(?:[^"\\]|\\.)*"|null);/,
      'window.CMS_SITE_ORIGIN="https://example.com";',
    )
    .replace(
      /window\.CMS_APEX=(?:"(?:[^"\\]|\\.)*"|null);/,
      `window.CMS_APEX="${RESERVED_CANONICAL_HOST}";`,
    );
}

async function loadPreviewProductionAdmin(page, baseURL) {
  const target = (process.env.TARGET || "local").toLowerCase();
  const local = target === "local";
  const shellOrigin = local ? RESERVED_PREVIEW_ORIGIN : new URL(baseURL).origin;

  if (local) {
    const upstreamOrigin = new URL(baseURL).origin;
    await page.route(`${RESERVED_PREVIEW_ORIGIN}/**`, async (route) => {
      const requested = new URL(route.request().url());
      const upstream = new URL(requested.pathname + requested.search, upstreamOrigin);
      const response = await route.fetch({ url: upstream.href });
      if (requested.pathname === "/admin/config.yml") {
        const body = asTestRepoConfig(await response.text(), shellOrigin);
        await route.fulfill({ response, body });
      } else if (requested.pathname === "/admin/cms-globals.js") {
        const body = replaceInjectedCanonicalHost(await response.text());
        await route.fulfill({ response, body });
      } else {
        await route.fulfill({ response });
      }
    });
  } else {
    await page.route("**/admin/config.yml", async (route) => {
      const response = await route.fetch();
      const body = asTestRepoConfig(await response.text(), shellOrigin);
      await route.fulfill({ response, body });
    });
  }

  const seed = buildSeed();
  await page.addInitScript((seedJson) => {
    const parsed = JSON.parse(seedJson);
    window.repoFiles = parsed.repoFiles;
    window.repoFilesUnpublished = parsed.repoFilesUnpublished;
  }, JSON.stringify(seed));

  // The entry route before signing in: Decap boots once and lands there.
  await page.goto(`${shellOrigin}/admin/index.html#/collections/posts/entries/${SEED_POST_SLUG}`);
  await page.getByRole("button", { name: /login/i }).click();
  await expect(page.getByLabel(/^Title$/)).toBeVisible({ timeout: 60_000 });
  return { shellOrigin, currentHost: new URL(shellOrigin).hostname };
}

test.describe(
  "Decap editorial workflow — existing-entry editor is editable",
  // Tagged @admin-read: drives /admin/* but is read-only (DOM contract,
  // mocked APIs, byte parity, etc.). Runs on chromium-desktop-3k +
  // webkit-iphone16. See playwright.config.js.
  { tag: ["@admin-read"] },
  () => {
    // Not serial (2026-10-22): each test seeds its own in-browser test-repo
    // backend in a fresh page and writes no file, so no test depends on another.
    test.describe.configure({ timeout: 180_000 });

    test.beforeEach(async () => {});

    // ── Regression test for the read-only-form bug ─────────────────────
    //
    // Reported state: every field on /admin/#/collections/posts/entries/
    // <slug> renders read-only and the "Delete published entry" button
    // is disabled.
    //
    // Decap implements per-field disabling by injecting
    // `pointer-events: none; opacity: 0.5` onto each widget wrapper
    // (EditorControl.js: styleStrings.disabled). That style is the
    // ONLY way the core EditorControlPane produces a form-wide
    // disabled appearance, and it fires when isDisabled prop is true
    // (driven by `isFieldDuplicate` — typically i18n-related).
    //
    // We assert against the actual style + the toolbar button
    // states, since both modes (CSS-disabled and DOM-disabled)
    // feel equally broken to an editor.
    test("opening an existing post renders all fields editable + Delete button enabled", async ({
      page,
    }) => {
      // Drive directly to the entry URL the user reported the bug on.
      await loadAdmin(page, { route: `#/collections/posts/entries/${SEED_POST_SLUG}` });

      // Title is the canary — if Decap can't mount the form for this
      // entry at all, this fails fast with a clear message.
      const titleField = page.getByLabel(/^Title$/);
      await expect(titleField).toBeVisible({ timeout: 60_000 });
      await expect(titleField).toBeEnabled();
      await expect(titleField).toHaveValue(SEED_POST_TITLE);
      await captureStep(page, {
        section: "Editing a post",
        step: "3.2",
        title: "Open an existing post in the editorial workflow",
        body: "Editorial workflow mode loads the existing entry into a fully editable form. Every widget — Title, URL Slug, Date, Body, Tags, Featured Image — is enabled.",
      });

      // ── Per-widget disabled-style audit ───────────────────────────────
      // Walk every widget wrapper in the form and assert NONE of them
      // carry pointer-events:none / opacity ≤ 0.5. If the bug ever
      // re-appears, the failure points at the exact widget that's
      // locked rather than just "form is broken somewhere".
      const widgetReport = await page.evaluate(() => {
        // Decap wraps each field in a div with class containing
        // "ControlContainer". The disabled class injects inline
        // `pointer-events: none; opacity: 0.5` (see styleStrings.disabled
        // in decap-cms-core's EditorControl.js).
        const wrappers = Array.from(document.querySelectorAll('[class*="ControlContainer"]'));
        return wrappers.map((el) => {
          const cs = getComputedStyle(el);
          // The label text is the most useful identifier for failures.
          const labelEl = el.querySelector("label, h3, h4, legend");
          const label = labelEl ? labelEl.textContent.trim() : "(unknown field)";
          return {
            label,
            pointerEvents: cs.pointerEvents,
            opacity: parseFloat(cs.opacity),
          };
        });
      });
      expect(
        widgetReport.length,
        "EditorControlPane should render at least one widget wrapper",
      ).toBeGreaterThan(0);
      for (const w of widgetReport) {
        expect(
          w.pointerEvents,
          `Widget "${w.label}" should accept pointer events (got pointer-events: ${w.pointerEvents}). This is the exact CSS Decap injects when EditorControlPane passes isDisabled=true.`,
        ).not.toBe("none");
        expect(
          w.opacity,
          `Widget "${w.label}" should render at full opacity (got ${w.opacity}). Decap's disabled style sets opacity: 0.5.`,
        ).toBeGreaterThan(0.6);
      }

      // ── Toolbar button audit ──────────────────────────────────────────
      // "Delete published entry" should render AND be clickable. In
      // editorial_workflow mode with no open draft, Decap shows that
      // exact label (EditorToolbar.js: deletePublishedEntry).
      const deleteBtn = page.getByRole("button", {
        name: /delete published entry/i,
      });
      await expect(deleteBtn).toBeVisible();
      await expect(deleteBtn).toBeEnabled();

      // Save button can be `disabled={!hasChanged}` on initial load —
      // that's expected. Type one character and assert it goes live.
      await titleField.click();
      await titleField.press("End");
      await titleField.type(" (edited)");
      const saveBtn = page.getByRole("button", { name: /^save$/i }).first();
      await expect(saveBtn).toBeEnabled({ timeout: 5_000 });
    });

    // ── Edit + Save round-trip ─────────────────────────────────────────
    //
    // Closes the "tests never edit existing entries" gap. Drives the
    // form, saves, then asserts the change landed in the test backend
    // (workflow draft) — which is exactly what production would do.
    test("editing an existing post and saving creates a workflow draft", async ({ page }) => {
      await loadAdmin(page, { route: `#/collections/posts/entries/${SEED_POST_SLUG}` });

      const titleField = page.getByLabel(/^Title$/);
      await expect(titleField).toBeVisible({ timeout: 60_000 });

      const NEW_TITLE = `${SEED_POST_TITLE} — edited by spec`;
      await titleField.fill(NEW_TITLE);

      await captureStep(page, {
        section: "Marking ready and publishing",
        step: "5.1",
        title: "Save in editorial workflow",
        body: "With `publish_mode: editorial_workflow`, the toolbar's primary action is **Save** rather than Publish. The first Save creates a `cms/posts/<slug>` branch and opens a PR; subsequent Saves push commits onto that branch. The PR appears with the `cms/draft` label and stays in draft until you change the Status.",
      });
      // Save → with editorial_workflow on, Decap routes this into a
      // draft (Status: draft), NOT a publish. Button label is "Save"
      // not "Publish" in workflow mode.
      await page
        .getByRole("button", { name: /^save$/i })
        .first()
        .click();

      // Wait for the in-memory backend to register the unpublished
      // draft. The test-repo backend stores workflow entries on
      // window.repoFilesUnpublished keyed by `${collection}/${slug}`.
      await expect
        .poll(
          () =>
            page.evaluate(() => {
              const map = window.repoFilesUnpublished || {};
              const key = `posts/${"2026-04-25-replacement-test-post-1"}`;
              const entry = map[key];
              if (!entry || !entry.diffs || !entry.diffs.length) return null;
              return entry.diffs[0].content;
            }),
          { timeout: 30_000 },
        )
        .toContain(NEW_TITLE);
    });

    test("editing a title preserves an existing explicit website path", async ({ page }) => {
      const explicitSlug = "kept-explicit-website-path";
      const postContent = SEED_POST_CONTENT.replace("slug: ''", `slug: ${explicitSlug}`);
      await loadAdmin(page, { postContent, route: `#/collections/posts/entries/${SEED_POST_SLUG}` });

      const titleField = page.getByLabel(/^Title$/);
      await expect(titleField).toBeVisible({ timeout: 60_000 });
      const slugField = page.getByRole("textbox", {
        name: /^URL Slug(?: \(optional\))?$/i,
      });
      await expect(slugField).toBeVisible();
      await expect(slugField).toBeEditable();
      await expect(slugField).toHaveValue(explicitSlug);

      const editedTitle = "A completely different replacement title";
      await titleField.fill(editedTitle);
      await expect(page.getByTestId("cms-live-url-banner-link")).toHaveAttribute(
        "href",
        new RegExp(`/blog/${explicitSlug}/$`),
      );
      await page.getByRole("button", { name: /^save$/i }).first().click();

      let saved = null;
      await expect
        .poll(
          async () => {
            saved = await page.evaluate(
              (slug) =>
                window.repoFilesUnpublished?.[`posts/${slug}`]?.diffs?.[0]?.content || null,
              SEED_POST_SLUG,
            );
            return saved;
          },
          { timeout: 30_000 },
        )
        .toContain(editedTitle);
      const frontMatter = saved.match(/^---\r?\n([\s\S]*?)\r?\n---/);
      expect(frontMatter, "saved entry should retain YAML front matter").not.toBeNull();
      expect(YAML.parse(frontMatter[1]).slug).toBe(explicitSlug);
    });

    test("preview editor names its preview and canonical hosts in the UI", async (
      { page, baseURL },
      testInfo,
    ) => {
      test.skip(
        (process.env.TARGET || "local").toLowerCase() === "prod",
        "hostname preview contract requires a preview origin",
      );
      // The production shell renders config.yml, which honours the consumer's
      // cms.base_collections keep-list — no Posts link on an opted-out site.
      test.skip(...guard(SITE_ROOT, "cms-editorial-workflow.spec.js"));

      const { currentHost } = await loadPreviewProductionAdmin(page, baseURL);
      const identity = await page.evaluate(() => ({
        current: window.CMSHostname.current(),
        canonical: window.CMSHostname.canonical(),
      }));
      expect(identity.current).toBe(currentHost);
      if ((process.env.TARGET || "local").toLowerCase() === "local") {
        expect(identity.current).toBe("preview-pr0.example.com");
        expect(identity.canonical).toBe(RESERVED_CANONICAL_HOST);
      }

      const slugField = page.getByRole("textbox", {
        name: /^URL Slug(?: \(optional\))?$/i,
      });
      await expect(slugField).toBeVisible();
      await expect(slugField).toBeEditable();
      const slugControl = slugField.locator(
        'xpath=ancestor::div[contains(@class,"ControlContainer")][1]',
      );
      await expect(slugControl).toContainText(`The post's address on ${currentHost}`);

      const published = publishedSwitch(page);
      const publishedControl = published.locator(
        'xpath=ancestor::div[contains(@class,"ControlContainer")][1]',
      );
      await expect(publishedControl).toContainText(
        `Turn this on to keep the post off ${currentHost}, even after you publish, without deleting it.`,
      );
      // The posts form's switch is the Hidden switch (on = kept off the site).
      await expect(published).toHaveAccessibleName("Hidden");
      // #1177: the switch says its state in words, as its accessible description.
      const stateLine = publishedControl.locator("[data-cms-switch-state]");
      await expect(stateLine).toHaveText(
        (await published.getAttribute("aria-checked")) === "true"
          ? "On: visitors never see this post, even after you publish."
          : "Off: visitors see this post once you publish.",
      );
      await expect(published).toHaveAttribute("aria-describedby", new RegExp(`(^| )${await stateLine.getAttribute("id")}($| )`));

      const publishDate = page.getByLabel(/^Publish Date/);
      const publishDateControl = publishDate.locator(
        'xpath=ancestor::div[contains(@class,"ControlContainer")][1]',
      );
      await expect(publishDateControl).toContainText(
        `show this post on ${currentHost} automatically`,
      );

      const liveURL = page.getByTestId("cms-live-url-banner-link");
      await expect(liveURL).toBeVisible();
      await expect(liveURL).toContainText(currentHost);

      const previewWarning = page.locator("#cms-branch-binding-banner");
      await expect(previewWarning).toBeVisible();
      await expect(previewWarning).toContainText(currentHost);
      await expect(previewWarning).toContainText(identity.canonical);

      const screenshot = testInfo.outputPath("preview-hostname-editor.png");
      await page.screenshot({ path: screenshot, fullPage: true });
      await testInfo.attach("preview hostname editor", {
        path: screenshot,
        contentType: "image/png",
      });
    });

    test("opted-in archived PDF fields render host-specific copy and stay private by default", async (
      { page, baseURL },
      testInfo,
    ) => {
      const configResponse = await page.request.get("/admin/config.yml");
      expect(configResponse.ok(), "rendered /admin/config.yml should be readable").toBe(true);
      const configSource = await configResponse.text();
      const collection = archivedPdfCollection(configSource);
      if (!collection) {
        // #527: absence is a legitimate SKIP only for a site that does not opt
        // in. On the local target the rendered config is built from this very
        // SITE_ROOT, so a seam that DECLARES the shared PDF fields while the
        // render carries none is a lost opt-in — fail it, never skip it. (A
        // deployed target may lag the checked-out source, so it keeps the skip.)
        const declared = cap.archivedPdfSourceCollections(SITE_ROOT);
        const local = (process.env.TARGET || "local").toLowerCase() === "local";
        expect(
          local ? declared : [],
          `${path.join(SITE_ROOT, "admin", "collections.site.yml")} opts ` +
            `${declared.join(", ")} into archived_pdf_fields, but the rendered ` +
            `/admin/config.yml has no folder collection carrying ${PDF_FIELD_NAMES.join(", ")} (#527)`,
        ).toEqual([]);
        test.skip(
          true,
          "this site's admin/collections.site.yml opts no collection into archived_pdf_fields (a non-PDF consumer)",
        );
      }

      const { currentHost } = await loadPreviewPdfEditor(
        page,
        baseURL,
        configSource,
        collection,
      );

      const archiveFile = page.getByRole("textbox", {
        name: /^Archived PDF \(file name in the private archive\)(?: \(optional\))?$/i,
      });
      await expect(archiveFile).toBeVisible({ timeout: 60_000 });
      await expect(archiveFile).toHaveValue("example-article.pdf");
      const archiveControl = archiveFile.locator(
        'xpath=ancestor::div[contains(@class,"ControlContainer")][1]',
      );
      await expect(archiveControl).toContainText(PDF_ARCHIVE_HINT);

      const publicPdf = page
        .getByRole("switch", { name: /^Let visitors download this PDF(?: \(optional\))?$/i })
        .first();
      await expect(publicPdf).toBeVisible();
      await expect(publicPdf, "archived PDFs should default to private").toHaveAttribute(
        "aria-checked",
        "false",
      );
      const publicControl = publicPdf.locator(
        'xpath=ancestor::div[contains(@class,"ControlContainer")][1]',
      );
      await expect(publicControl).toContainText(
        `Leave OFF unless you have permission to republish this document — for example, you or your organization own the rights, it is in the public domain, or the publisher has given permission. While OFF, the PDF stays in the private archive: no download button appears and the file is not available on ${currentHost}.`,
      );

      const buttonLabel = page.getByRole("textbox", {
        name: /^PDF Button Label(?: \(optional\))?$/i,
      });
      await expect(buttonLabel).toBeVisible();
      await expect(buttonLabel).toHaveValue(AUTHORED_HOST_TOKEN);
      const buttonLabelControl = buttonLabel.locator(
        'xpath=ancestor::div[contains(@class,"ControlContainer")][1]',
      );
      await expect(buttonLabelControl).toContainText(
        `Optional. Leave blank to use the default "Download PDF". Set this only to override that default. This button appears only when "Let visitors download this PDF" is on.`,
      );
      await expect(buttonLabel).toHaveValue(
        AUTHORED_HOST_TOKEN,
        "runtime hostname replacement must not rewrite editor-authored field values",
      );

      const screenshot = testInfo.outputPath("archived-pdf-fields.png");
      await page.screenshot({ path: screenshot, fullPage: true });
      await testInfo.attach("archived PDF fields", {
        path: screenshot,
        contentType: "image/png",
      });
    });

    // ── The Hidden switch and Publish Date never disagree ─────────────
    //
    // publish-date-rules.js: a future Publish Date turns Hidden on (and a
    // past one before the switch is touched turns it back off), turning
    // Hidden off clears the date, and a save drops a date that has passed
    // on a shown post. The decisions are publish-date-rules.test.js; this
    // checks they reach the real form and the saved file.
    test("a future Publish Date turns Hidden on, turning Hidden off clears it, and a save drops a passed date", async ({
      page,
    }) => {
      await loadAdmin(page, { route: "#/collections/posts/new" });
      const title = "E2E Publish Date Rules";
      const titleField = page.getByRole("textbox", { name: /^Title$/i });
      await expect(titleField).toBeVisible({ timeout: 60_000 });
      await titleField.fill(title);
      await page.getByLabel(/^URL Slug/).fill("e2e-publish-date-rules");
      const bodyEditor = page.locator('[role="textbox"][contenteditable="true"]').last();
      await bodyEditor.click();
      await bodyEditor.pressSequentially("Publish date rules probe.");

      // A new post starts shown; choosing a future date hides it.
      await expectPublished(page, true);
      const publishDate = page.getByLabel(/^Publish Date/);
      await publishDate.fill("2099-01-15T09:00");
      await expectPublished(page, false, { timeout: 10_000 });

      // Moving the date into the past before touching the switch shows it
      // again, and that is not read as turning Hidden off: the date stays.
      // The store read settles it, since a wrongly cleared date lands a
      // microtask after the switch moves.
      await publishDate.fill("2000-01-15T09:00");
      await expectPublished(page, true, { timeout: 10_000 });
      await expect(publishDate).toHaveValue("2000-01-15T09:00");
      expect(await page.evaluate(() => window.CMS.editor.getCurrentEntry().data.publish_date)).toBeTruthy();
      await publishDate.fill("2099-01-15T09:00");
      await expectPublished(page, false, { timeout: 10_000 });

      // Turning Hidden off clears the date: the post shows when published.
      await setPublished(page, true);
      await expect(publishDate).toHaveValue("", { timeout: 10_000 });

      // A passed date on a shown post changes nothing in the form, and the
      // save drops it.
      await publishDate.fill("2000-01-15T09:00");
      await expectPublished(page, true);
      await page.getByRole("button", { name: /^save$/i }).first().click();

      let saved = null;
      await expect
        .poll(
          async () => {
            saved = await page.evaluate(
              (t) =>
                Object.values(window.repoFilesUnpublished || {})
                  .map((entry) => entry?.diffs?.[0]?.content || "")
                  .find((content) => content.includes(`title: ${t}`)) || null,
              title,
            );
            return saved;
          },
          { timeout: 30_000 },
        )
        .not.toBeNull();
      const frontMatter = YAML.parse(saved.match(/^---\r?\n([\s\S]*?)\r?\n---/)[1]);
      expect(frontMatter.published).toBe(true);
      expect(frontMatter).not.toHaveProperty("publish_date");
    });

    // ── #531: the UI-created disposable post's OWN front matter ─────────
    //
    // The real-lane specs that publish a post on a live site type it into
    // "+ New Post", whose form has no robots/sitemap widget and a hidden
    // test_fixture defaulting to false. markEphemeralTestPost stamps the three
    // markers through Decap's preSave; these two tests read what the editor
    // actually SAVED (the test-repo backend's file), not what a builder wrote.
    test("a UI-created disposable post saves robots noindex, sitemap:false and test_fixture:true (#531)", async ({
      page,
    }) => {
      await loadAdmin(page, { route: "#/collections/posts/new" });
      const title = "E2E Marker Probe 531";
      const titleField = page.getByRole("textbox", { name: /^Title$/i });
      await expect(titleField).toBeVisible({ timeout: 60_000 });
      await titleField.fill(title);
      await page.getByLabel(/^URL Slug/).fill("e2e-marker-probe-531");
      await page.getByLabel(/^Date/).fill(`${EPHEMERAL_DATE}T00:00`);
      const bodyEditor = page.locator('[role="textbox"][contenteditable="true"]').last();
      await bodyEditor.click();
      await bodyEditor.pressSequentially("Disposable marker probe.");
      await markEphemeralTestPost(page, { title });
      await setPublished(page, true);
      await page.getByRole("button", { name: /^save$/i }).first().click();

      let saved = null;
      await expect
        .poll(
          async () => {
            saved = await page.evaluate(
              (t) =>
                Object.values(window.repoFilesUnpublished || {})
                  .map((entry) => entry?.diffs?.[0]?.content || "")
                  .find((content) => content.includes(`title: ${t}`)) || null,
              title,
            );
            return saved;
          },
          { timeout: 30_000 },
        )
        .not.toBeNull();
      const frontMatter = YAML.parse(saved.match(/^---\r?\n([\s\S]*?)\r?\n---/)[1]);
      expect(frontMatter.published, "the probe is born published, like the prod loops").toBe(true);
      for (const [key, value] of Object.entries(TEST_POST_MARKERS)) {
        expect(frontMatter[key], `UI-saved front matter ${key}`).toBe(value);
      }
    });

    test("the test-post markers survive a later edit of the saved post, with no listener installed (#531)", async ({
      page,
    }) => {
      // Seed the published post WITH the markers, then edit it the way an
      // editor (or a later loop leg) would — no markEphemeralTestPost. Decap
      // re-serializes every key of the entry's data, so the markers ride along.
      const markerLines = Object.entries(TEST_POST_MARKERS)
        .map(([key, value]) => `${key}: ${value}`)
        .join("\n");
      await loadAdmin(page, {
        postContent: SEED_POST_CONTENT.replace("published: true\n", `published: true\n${markerLines}\n`),
        route: `#/collections/posts/entries/${SEED_POST_SLUG}`,
      });
      const titleField = page.getByRole("textbox", { name: /^Title$/i });
      await expect(titleField).toBeVisible({ timeout: 60_000 });
      const editedTitle = "Replacement test post 1, edited";
      await titleField.fill(editedTitle);
      await page.getByRole("button", { name: /^save$/i }).first().click();

      let saved = null;
      await expect
        .poll(
          async () => {
            saved = await page.evaluate(
              (slug) => window.repoFilesUnpublished?.[`posts/${slug}`]?.diffs?.[0]?.content || null,
              SEED_POST_SLUG,
            );
            return saved;
          },
          { timeout: 30_000 },
        )
        .toContain(editedTitle);
      const frontMatter = YAML.parse(saved.match(/^---\r?\n([\s\S]*?)\r?\n---/)[1]);
      for (const [key, value] of Object.entries(TEST_POST_MARKERS)) {
        expect(frontMatter[key], `re-saved front matter ${key}`).toBe(value);
      }
    });

    // ── Create-new through the workflow ────────────────────────────────
    //
    // Mirrors what production does on every editor "New post" click:
    // the entry lands on a `cms/<collection>/<slug>` branch and opens
    // a PR. Tags is the simplest collection schema (name + description),
    // so we use it for the speed; the persistEntry code path is shared
    // across all collections.
    test("creating a new tag through the editorial workflow", async ({ page }) => {
      await loadAdmin(page, { route: "#/collections/tags/new" });

      const NEW_TAG_NAME = "Editorial Workflow Smoke";
      const NEW_TAG_SLUG = "editorial-workflow-smoke";

      const nameField = page.getByLabel(/^Name$/);
      await expect(nameField).toBeVisible({ timeout: 60_000 });
      await expect(nameField).toBeEnabled();
      await nameField.fill(NEW_TAG_NAME);

      // In editorial workflow, the primary toolbar button is "Save"
      // (writes to the workflow draft branch). Simple mode shows
      // "Publish" with a split menu instead.
      await page
        .getByRole("button", { name: /^save$/i })
        .first()
        .click();

      await expect
        .poll(
          () =>
            page.evaluate((slug) => {
              const map = window.repoFilesUnpublished || {};
              const key = `tags/${slug}`;
              const entry = map[key];
              if (!entry || !entry.diffs || !entry.diffs.length) return null;
              return entry.diffs[0].content;
            }, NEW_TAG_SLUG),
          { timeout: 30_000 },
        )
        .toContain(`name: ${NEW_TAG_NAME}`);
    });

    // ── Status dropdown drives Draft → In Review → Ready ──────────────
    //
    // Each pick rewrites the unpublished entry's `status` field — the
    // same field the cms/draft / cms/ready PR labels are derived from in
    // cms-editorial-workflow.yml. Decap's internal keys are
    // "draft" | "pending_review" | "pending_publish".
    test("Status dropdown cycles Draft → In Review → Ready on the saved draft", async ({
      page,
    }) => {
      await loadAdmin(page, { route: "#/collections/tags/new" });
      const NEW_TAG_NAME = "Status Cycle Tag";
      const NEW_TAG_SLUG = "status-cycle-tag";
      const nameField = page.getByLabel(/^Name$/);
      await expect(nameField).toBeVisible({ timeout: 60_000 });
      await nameField.fill(NEW_TAG_NAME);
      await page
        .getByRole("button", { name: /^save$/i })
        .first()
        .click();

      const readStatus = (slug) =>
        page.evaluate((s) => window.repoFilesUnpublished?.[`tags/${s}`]?.status, slug);

      // Wait for the workflow draft to land — initial status is "draft".
      await expect.poll(() => readStatus(NEW_TAG_SLUG), { timeout: 30_000 }).toBe("draft");

      const STATUS_FLOW = [
        { menuLabel: /in review/i, expected: "pending_review" },
        { menuLabel: /ready/i, expected: "pending_publish" },
        { menuLabel: /^draft$/i, expected: "draft" },
      ];
      for (const step of STATUS_FLOW) {
        // Decap renders the Status control as a DropdownButton whose label
        // is the i18n template "Status: %{status}". Match on the prefix so
        // we don't have to know the current status before each click.
        const trigger = page.getByText(/^Status:\s/i).first();
        await expect(trigger).toBeVisible({ timeout: 15_000 });
        await trigger.click();
        const menuItem = page.getByRole("menuitem", { name: step.menuLabel }).first();
        await expect(menuItem).toBeVisible({ timeout: 5_000 });
        await menuItem.click();
        await expect.poll(() => readStatus(NEW_TAG_SLUG), { timeout: 10_000 }).toBe(step.expected);
      }
    });

    // ── Diagnostic banner self-verification ────────────────────────────
    //
    // admin/index-test.html ships its own status banner that walks the
    // rendered DOM and reports EDITABLE / FIELDS DISABLED. The whole
    // point of that banner is letting a non-developer (the site owner)
    // hit a single URL and immediately see whether the rendering path
    // is healthy on their environment. If we ever ship a regression
    // that visually appears fine but disables widgets — the exact
    // mode of the read-only bug — the banner must catch it.
    test("diagnostic banner reports EDITABLE on the seeded post", async ({ page }) => {
      await loadAdmin(page, { route: `#/collections/posts/entries/${SEED_POST_SLUG}` });

      const titleField = page.getByLabel(/^Title$/);
      await expect(titleField).toBeVisible({ timeout: 60_000 });

      // The banner inspects on every MutationObserver tick + every
      // hashchange. Wait for it to settle on a non-PENDING verdict.
      const badge = page.locator("#cms-diagnostic-status");
      await expect(badge).toBeVisible();
      await expect(badge).toHaveText(/^EDITABLE$/i, { timeout: 30_000 });
      await expect(badge).toHaveClass(/green/);
    });
  },
);

// ── #647: the image picker on a tab whose FIRST route is the editor ─────
//
// Decap builds an editor's draft from the media library before the library
// has loaded when the editor is the first screen a tab opens, and the picker
// lists the draft's copy: "No images found", where the same picker opened
// after the collection list lists every upload. theme/admin/
// media-library-draft-sync.js holds the draft until the library has loaded.
// These seed uploads and an open draft, then navigate STRAIGHT to the editor
// route and open the picker, which is the case the bug needs.
const PICKER_UPLOADS = ["picker-alpha.png", "picker-beta.png"];
const PICKER_DRAFT_SLUG = "2026-05-01-open-draft";
const PICKER_DRAFT_CONTENT = `---
title: Open draft
date: 2026-05-01 10:00:00 -0400
published: true
---

Draft body
`;

// Seeds the test-repo backend with two uploads (the backend's media entries
// carry a File, which JSON cannot, hence built in the page) and one entry
// with an open editorial-workflow draft, then opens `route` directly.
async function openEditorDirectly(page, route) {
  await page.addInitScript(
    ({ uploads, postName, postContent, draftSlug, draftContent }) => {
      const media = {};
      for (const name of uploads) {
        media[name] = {
          content: {
            path: `assets/images/uploads/${name}`,
            fileObj: new File([new Uint8Array([137, 80, 78, 71])], name, { type: "image/png" }),
          },
        };
      }
      window.repoFiles = {
        _posts: { [postName]: { content: postContent } },
        _tags: {},
        _projects: {},
        pages: {},
        assets: { images: { uploads: media } },
      };
      const draftPath = `_posts/${draftSlug}.md`;
      window.repoFilesUnpublished = {
        [`posts/${draftSlug}`]: {
          slug: draftSlug,
          collection: "posts",
          status: "draft",
          updatedAt: "2026-05-01T14:00:00.000Z",
          diffs: [
            { id: draftPath, originalPath: draftPath, path: draftPath, newFile: true, status: "added", content: draftContent },
          ],
        },
      };
    },
    {
      uploads: PICKER_UPLOADS,
      postName: `${SEED_POST_SLUG}.md`,
      postContent: SEED_POST_CONTENT,
      draftSlug: PICKER_DRAFT_SLUG,
      draftContent: PICKER_DRAFT_CONTENT,
    },
  );
  page.on("pageerror", (err) => console.log(`[pageerror] ${err.name}: ${err.message}`));

  await signInAt(page, route);
  await expect(page.getByLabel(/^Title$/)).toBeVisible({ timeout: 60_000 });
}

async function expectPickerListsUploads(page) {
  await page
    .getByRole("button", { name: /choose (an |different )?image/i })
    .first()
    .click();
  for (const name of PICKER_UPLOADS) {
    await expect(page.getByText(name, { exact: true })).toBeVisible({ timeout: 30_000 });
  }
  await expect(page.getByText(/no (assets|images) found/i)).toHaveCount(0);
}

test.describe(
  "Decap image picker lists the media library when the editor is the first route (#647)",
  // Tagged @admin-read: drives /admin/* on the in-browser test-repo backend
  // and saves nothing. Runs on chromium-desktop-3k + webkit-iphone16.
  { tag: ["@admin-read"] },
  () => {
    test.describe.configure({ timeout: 180_000 });

    test("a tab opened straight to /new lists the uploads in the Featured Image picker", async ({ page }) => {
      await openEditorDirectly(page, "#/collections/posts/new");
      await expectPickerListsUploads(page);
    });

    test("a tab opened straight to an entry with an open draft lists the uploads too", async ({ page }) => {
      await openEditorDirectly(page, `#/collections/posts/entries/${PICKER_DRAFT_SLUG}`);
      await expect(page.getByLabel(/^Title$/)).toHaveValue("Open draft");
      await expectPickerListsUploads(page);
    });
  },
);

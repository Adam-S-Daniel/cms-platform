// @lane: local — builds a disposable copy of a single-page site with the publish loops' items in it; no browser, no network

/*
 * Would the public see the single-page loops' test items once the site is live? (#1367)
 *
 * The real loops (cms-publish-loop-single-page.spec.js,
 * cms-media-roundtrip-single-page.spec.js) run against production, where
 * `site_live: false` shows every visitor the coming-soon page, so a leak would
 * stay hidden until launch day. This spec builds a copy of the site twice, with
 * `site_live` false and then true, holding exactly what the loops publish: the
 * media item Leg A types, the marker Leg B types and the picture name the media
 * round trip chooses. It then asks the question those loops ask of production,
 * with the same code (public-surface-check.js), reading the built files.
 *
 * It runs on the platform's own single-page fixture (self-fixture-e2e.yml) and
 * on a single-page site's own pull requests, where it covers the site's real
 * layouts. The site's own tree is never written.
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const YAML = require("yaml");
const { test, expect } = require("./base");
const { jekyllBuild } = require("./jekyll-build");
const { isSinglePageConsumer } = require("./site-capabilities");
const { hiddenFixtureProblems } = require("./public-surface-check");
const { buildImageRoundtrip } = require("./single-page-media-fixture");
const {
  TEST_MEDIA_MARKERS,
  DATA_TARGET,
  mediaEditorShape,
  buildSinglePageMedia,
  buildEditedValue,
} = require("./single-page-loop-fixture");

const SITE_ROOT = process.env.SITE_ROOT || path.resolve(__dirname, "..");
const HOST = "https://site.example";
const RUN_ID = 1790000000000;
const NOT_SITE_SOURCE = new Set([
  "_site", ".git", ".bundle", ".cms-platform", ".jekyll-cache", "e2e", "node_modules", "vendor",
]);

const frontMatter = (data) => `---\n${YAML.stringify(data)}---\n`;

function editYaml(file, changes) {
  const data = YAML.parse(fs.readFileSync(file, "utf8"));
  fs.writeFileSync(file, YAML.stringify({ ...data, ...changes }));
  return data;
}

// The built site as the `fetch` public-surface-check.js reads pages with.
function builtSiteFetch(out) {
  return async (url) => {
    const { pathname } = new URL(url);
    const file = path.join(out, decodeURIComponent(pathname), pathname.endsWith("/") ? "index.html" : "");
    const found = fs.existsSync(file) && fs.statSync(file).isFile();
    return { ok: found, status: found ? 200 : 404, text: async () => fs.readFileSync(file, "utf8") };
  };
}

for (const siteLive of [false, true]) {
  test(`no public page shows the loops' test items while site_live is ${siteLive}`, async ({}, testInfo) => {
    test.skip(testInfo.project.name !== "chromium-desktop-1080", "no browser involved; one project is enough");
    test.skip(!isSinglePageConsumer(SITE_ROOT), "only a single-page site (cms.base_collections: []) runs these loops");
    test.setTimeout(180_000);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "live-invisible-"));
    try {
      const src = path.join(dir, "src");
      const out = path.join(dir, "out");
      fs.cpSync(SITE_ROOT, src, {
        recursive: true,
        filter: (from) => !NOT_SITE_SOURCE.has(path.relative(SITE_ROOT, from)),
      });

      const dataFile = path.join(src, DATA_TARGET.filePath);
      expect(
        fs.existsSync(dataFile),
        `${DATA_TARGET.filePath} is missing: the publish loops edit it, never real content (docs/CI-INVARIANTS.md, "A prod test is invisible to the public")`,
      ).toBe(true);

      const media = buildSinglePageMedia({
        runId: RUN_ID,
        shape: mediaEditorShape(fs.readFileSync(path.join(SITE_ROOT, "admin", "collections.site.yml"), "utf8")),
      });
      const upload = buildImageRoundtrip({ runId: RUN_ID });
      const control = "Ordinary item 1790000000001";
      fs.writeFileSync(
        path.join(src, media.filePath),
        frontMatter({ published: true, title: media.title, ...media.fields, ...TEST_MEDIA_MARKERS }),
      );
      // The same item without the loop's name and flag: ordinary content.
      fs.writeFileSync(
        path.join(src, "_media", "ordinary-item.md"),
        frontMatter({ published: true, title: control, ...media.fields, article_url: "https://example.com/ordinary" }),
      );
      const original = YAML.parse(fs.readFileSync(dataFile, "utf8"))[DATA_TARGET.field];
      editYaml(dataFile, {
        [DATA_TARGET.field]: buildEditedValue({ original, runId: RUN_ID }),
        image: upload.imageValue,
      });
      editYaml(path.join(src, "_data", "settings.yml"), { site_live: siteLive });

      jekyllBuild({ cwd: SITE_ROOT, source: src, destination: out });

      const look = { host: HOST, fetchImpl: builtSiteFetch(out) };
      for (const fixturePath of [media.publicPath, DATA_TARGET.publicPath]) {
        expect(await hiddenFixtureProblems({ ...look, markers: [`${RUN_ID}`], fixturePath })).toEqual([]);
      }
      const shown = fs.readFileSync(path.join(out, DATA_TARGET.publicPath, "index.html"), "utf8");
      expect(shown, "the fixture's own page is where Leg B sees its edit").toContain(`e2e ${RUN_ID}`);

      // The check can see a leak: live, the ordinary item is on the home page.
      const seen = await hiddenFixtureProblems({ ...look, markers: [control] });
      expect(seen.includes(`/ shows ${control}`)).toBe(siteLive);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

// @lane: local — pure builders for the single-page publish loop (#1068); no browser, no network
const vm = require("node:vm");
const { test, expect } = require("./base");
const { installTestEntryMarkers } = require("./cms-editor-ui");
const { isSelfChurn } = require("./cms-recursion-churn");
const { isTestOnlyPath } = require("./prod-fixture-paths");
const {
  MEDIA_WEIGHT,
  MEDIA_SORT_DATE,
  TEST_MEDIA_MARKERS,
  SELF_CHURN_GLOBS,
  DATA_TARGET,
  isPlainAscii,
  slugifyTitle,
  buildSinglePageMedia,
  mediaEditorShape,
  leakedMarkers,
  missingMediaFields,
  readDataField,
  buildEditedValue,
  sameData,
} = require("./single-page-loop-fixture");

const YAML = require("yaml");

// A site seam's media collection, in the shape jodidaniel.com uses since its
// 2026-12-04 move to date order (`{{slug}}` names, no weight), and the older
// weight-ordered shape. Labels are the site's own; the spec fills by them.
const DATE_ORDER_SEAM = `
  - name: media
    folder: "_media"
    slug: "{{slug}}"
    fields:
      - { name: published, label: "Show on site", widget: boolean }
      - { name: category, label: "Category", widget: select, options: ["Articles & Commentary"] }
      - { name: title, label: "Title", widget: string }
      - { name: sort_date, label: "Date", widget: datetime, required: false }
      - { name: date_display, label: "Show the date as", widget: string, required: false }
      - { name: source, label: "Source", widget: string }
      - { name: article_url, label: "Article URL", widget: string, required: false }
`;
const WEIGHT_ORDER_SEAM = `
  - name: media
    folder: "_media"
    slug: "{{weight}}-{{slug}}"
    fields:
      - { name: category, label: "Category", widget: select, options: ["Articles & Commentary"] }
      - { name: title, label: "Title", widget: string }
      - { name: date_display, label: "When (month and year)", widget: string }
      - { name: source, label: "Source", widget: string }
      - { name: article_url, label: "Article URL", widget: string }
      - { name: weight, label: "Order within category", widget: number }
`;
const SHAPE = mediaEditorShape(DATE_ORDER_SEAM);
const WEIGHT_SHAPE = mediaEditorShape(WEIGHT_ORDER_SEAM);

test.describe("single-page publish loop fixture (#1068)", () => {
  test("buildSinglePageMedia is a pure function of runId", () => {
    const a = buildSinglePageMedia({ runId: 1790000000001, shape: SHAPE });
    expect(a).toEqual(buildSinglePageMedia({ runId: 1790000000001, shape: SHAPE }));
    expect(a.title).toBe("E2E publish loop 1790000000001");
    expect(a.slug).toBe("e2e-publish-loop-1790000000001");
    expect(a.fileSlug).toBe("e2e-publish-loop-1790000000001");
    expect(a.filePath).toBe("_media/e2e-publish-loop-1790000000001.md");
    expect(a.branch).toBe("cms/media/e2e-publish-loop-1790000000001");
    expect(a.publicPath).toBe("/media/e2e-publish-loop-1790000000001/");
    expect(a.entryPath).toBe("/collections/media/entries/e2e-publish-loop-1790000000001");
    expect(a.fields).not.toHaveProperty("weight");
    // The site orders media by date and fails an undated item, so it gets one.
    expect(a.fields.sort_date).toBe(MEDIA_SORT_DATE);
    expect(buildSinglePageMedia({ runId: 2, shape: SHAPE }).filePath).not.toBe(a.filePath);
    expect(() => buildSinglePageMedia({ shape: SHAPE })).toThrow(/runId/);
    expect(() => buildSinglePageMedia({ runId: 1 })).toThrow(/media shape/);
  });

  test("a weight-ordered media collection gets the weight prefix and field", () => {
    const w = buildSinglePageMedia({ runId: 1790000000001, shape: WEIGHT_SHAPE });
    expect(w.fileSlug).toBe(`${MEDIA_WEIGHT}-e2e-publish-loop-1790000000001`);
    expect(w.filePath).toBe("_media/0-e2e-publish-loop-1790000000001.md");
    expect(w.fields.weight).toBe(MEDIA_WEIGHT);
    expect(w.labels.date_display).toBe("When (month and year)");
    expect(w.fields).not.toHaveProperty("sort_date");
  });

  test("mediaEditorShape reads labels and the slug template from the site's seam", () => {
    expect(SHAPE.slugTemplate).toBe("{{slug}}");
    expect(SHAPE.labels.date_display).toBe("Show the date as");
    expect(SHAPE.labels).not.toHaveProperty("weight");
    expect(() => mediaEditorShape("- name: posts\n  fields: []\n")).toThrow(/no `media`/);
    expect(() => mediaEditorShape("- [unclosed")).toThrow(/does not parse/);
  });

  test("a slug placeholder the loop cannot fill, or a missing field, is refused loudly", () => {
    const odd = mediaEditorShape(DATE_ORDER_SEAM.replace('slug: "{{slug}}"', 'slug: "{{year}}-{{slug}}"'));
    expect(() => buildSinglePageMedia({ runId: 1, shape: odd })).toThrow(/\{\{year\}\}/);
    const noSource = mediaEditorShape(DATE_ORDER_SEAM.replace(/^.*name: source.*\n/m, ""));
    expect(() => buildSinglePageMedia({ runId: 1, shape: noSource })).toThrow(/`source`/);
  });

  test("the media fields satisfy what jodidaniel.com's verifier accepts (issues 338 and 339)", () => {
    const m = buildSinglePageMedia({ runId: 1790000000001, shape: SHAPE });
    for (const text of [m.title, m.fields.source, m.fields.date_display, m.fields.category]) {
      expect(isPlainAscii(text), `"${text}" must be plain ASCII (no em dash)`).toBe(true);
    }
    // A real, non-blank date in the field's own "Month YYYY" shape.
    expect(m.fields.date_display).toMatch(/^[A-Z][a-z]+ \d{4}$/);
    expect(m.fields.article_url).toMatch(/^https:\/\/example\.com\//);
  });

  test("isPlainAscii rejects an em dash, a curly quote and non-strings", () => {
    expect(isPlainAscii("plain title 1")).toBe(true);
    expect(isPlainAscii("a — b")).toBe(false);
    expect(isPlainAscii("it’s")).toBe(false);
    expect(isPlainAscii(7)).toBe(false);
  });

  test("under a weight-ordered collection the item sorts before every real item", () => {
    // Lower weight meant newer within a category, and real items started at 1,
    // so a disposable dated 2099 carries a weight below them.
    const m = buildSinglePageMedia({ runId: 3, shape: WEIGHT_SHAPE });
    expect(m.fields.weight).toBeLessThan(1);
    expect(m.filePath).toMatch(/^_media\/0-/);
  });

  test("the title, used to find the create PR, appears in the committed front matter but the slug does not", () => {
    // A PR's file patch holds only content lines, never the file name, so the spec must search
    // for a string inside the file. Decap writes `title: <title>` (jodidaniel.com run
    // 45532549161: the slug marker never matched).
    const m = buildSinglePageMedia({ runId: 1795573442435, shape: SHAPE });
    const written = `---\n${YAML.stringify({ category: m.fields.category, title: m.title, ...m.fields })}---\n`;
    expect(written).toContain(m.title);
    expect(written).not.toContain(m.slug);
  });

  test("slugifyTitle lowercases and dashes", () => {
    expect(slugifyTitle("E2E publish loop 12")).toBe("e2e-publish-loop-12");
    expect(slugifyTitle("  A -- B  ")).toBe("a-b");
  });

  test("the media file path is covered by the host loop's self-churn set", () => {
    const m = buildSinglePageMedia({ runId: 1790000000001, shape: SHAPE });
    expect(isSelfChurn("host", m.filePath)).toBe(true);
    for (const glob of SELF_CHURN_GLOBS) {
      expect(isSelfChurn("host", glob.split("*").join("1790000000001"))).toBe(true);
    }
    // A real media item is NOT swallowed by the gate.
    expect(isSelfChurn("host", "_media/1-fda-amicus.md")).toBe(false);
  });

  test("leakedMarkers finds the item's own copy in a gated page and nothing else", () => {
    const m = buildSinglePageMedia({ runId: 5, shape: SHAPE });
    expect(leakedMarkers("<h1>Coming soon</h1>", m)).toEqual([]);
    expect(leakedMarkers(`<h1>${m.title}</h1>`, m)).toEqual([m.title]);
    expect(leakedMarkers(`<a href="${m.fields.article_url}">x</a>`, m)).toEqual([
      m.fields.article_url,
    ]);
  });

  test("missingMediaFields reports what Decap did not commit", () => {
    const m = buildSinglePageMedia({ runId: 5, shape: SHAPE });
    const good =
      "---\n" +
      `category: "${m.fields.category}"\n` +
      `title: "${m.title}"\n` +
      `source: "${m.fields.source}"\n` +
      `date_display: "${m.fields.date_display}"\n` +
      `article_url: "${m.fields.article_url}"\n` +
      `sort_date: ${m.fields.sort_date}\n` +
      "test_fixture: true\n" +
      "---\n";
    expect(missingMediaFields(good, m)).toEqual([]);
    // The day counts, however the picker saved it.
    expect(missingMediaFields(good.replace(/sort_date: .*\n/, `sort_date: ${m.fields.sort_date}T00:00:00Z\n`), m)).toEqual([]);
    expect(missingMediaFields(good.replace(/sort_date: .*\n/, ""), m)).toEqual(["sort_date"]);
    expect(missingMediaFields(good.replace("test_fixture: true\n", ""), m)).toEqual([
      "test_fixture",
    ]);
    expect(missingMediaFields(good.replace(/date_display: .*\n/, 'date_display: ""\n'), m)).toEqual([
      "date_display",
    ]);
    expect(missingMediaFields("no front matter", m).length).toBeGreaterThan(5);
    expect(missingMediaFields("---\n: : :\n---\n", m).length).toBeGreaterThan(5);
  });

  test("buildEditedValue appends a run marker, stays ASCII and differs from the original", () => {
    const v = buildEditedValue({ original: "Connect", runId: 17 });
    expect(v).toBe("Connect e2e 17");
    expect(v).not.toBe("Connect");
    expect(isPlainAscii(v)).toBe(true);
    expect(() => buildEditedValue({ original: "", runId: 1 })).toThrow(/original/);
    expect(() => buildEditedValue({ original: "x" })).toThrow(/runId/);
  });

  test("readDataField and sameData compare parsed data, not bytes", () => {
    const flow = 'heading: "Connect"\nlinks:\n  - { label: "A", url: "https://example.com/a" }\n';
    const block = "heading: Connect\nlinks:\n  - label: A\n    url: https://example.com/a\n";
    expect(readDataField(flow, "heading")).toBe("Connect");
    expect(readDataField("- a\n- b\n", "heading")).toBeUndefined();
    expect(readDataField(": : :", "heading")).toBeUndefined();
    expect(sameData(flow, block)).toBe(true);
    expect(sameData(flow, block.replace("Connect", "Connect e2e 1"))).toBe(false);
    expect(sameData(flow, ": : :")).toBe(false);
  });

  test("the data target is the hidden fixture entry, never the site's own content (#1367)", () => {
    expect(DATA_TARGET).toEqual({
      collection: "e2e_fixture",
      entry: "publish_loop",
      filePath: "_data/e2e_publish_loop.yml",
      field: "marker",
      fieldLabel: "Marker",
      publicPath: "/e2e/data/e2e-publish-loop/",
    });
    expect(isTestOnlyPath(DATA_TARGET.filePath)).toBe(true);
    // Its edits merge to main; neither loop that makes them may start again for them.
    expect(isSelfChurn("host", DATA_TARGET.filePath)).toBe(true);
    expect(isSelfChurn("media", DATA_TARGET.filePath)).toBe(true);
  });

  test("a slug template that would name a non-test media file is refused", () => {
    const shape = mediaEditorShape(DATE_ORDER_SEAM.replace('slug: "{{slug}}"', 'slug: "item-{{slug}}"'));
    expect(() => buildSinglePageMedia({ runId: 1, shape })).toThrow(/not a test-only path/);
  });

  test("the preSave listener stamps test_fixture on exactly this run's media entry", () => {
    class FakeMap {
      constructor(obj) {
        this.obj = { ...obj };
      }
      get(key) {
        return this.obj[key];
      }
      set(key, value) {
        return new FakeMap({ ...this.obj, [key]: value });
      }
    }
    const registered = [];
    const window = { CMS: { registerEventListener: (l) => registered.push(l) } };
    const m = buildSinglePageMedia({ runId: 9, shape: SHAPE });
    const arg = { collection: "media", title: m.title, markers: { ...TEST_MEDIA_MARKERS } };
    expect(vm.runInNewContext(`(${installTestEntryMarkers.toString()})(arg)`, { window, arg })).toBe(
      true,
    );
    expect(registered).toHaveLength(1);
    expect(registered[0].name).toBe("preSave");
    const entry = (collection, title) => ({
      get: (k) => (k === "collection" ? collection : new FakeMap({ title })),
    });
    const stamped = registered[0].handler({ entry: entry("media", m.title) });
    expect(stamped.get("test_fixture")).toBe(true);
    // Another entry, another collection, or no entry: "no change".
    expect(registered[0].handler({ entry: entry("media", "Some real item") })).toBeUndefined();
    expect(registered[0].handler({ entry: entry("expertise", m.title) })).toBeUndefined();
    expect(registered[0].handler({})).toBeUndefined();
  });

  test("the installer fails loudly when Decap's CMS API is not loaded", () => {
    const arg = { collection: "media", title: "t", markers: {} };
    expect(() =>
      vm.runInNewContext(`(${installTestEntryMarkers.toString()})(arg)`, { window: {}, arg }),
    ).toThrow(/registerEventListener is unavailable/);
  });
});

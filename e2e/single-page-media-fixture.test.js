// @lane: local — pure builders for the single-page media round trip (#1068); no browser, no network
const { test, expect } = require("./base");
const { isSelfChurn } = require("./cms-recursion-churn");
const {
  UPLOADS_DIR,
  imageRoundtripTarget,
  readFieldPath,
  buildImageRoundtrip,
  withoutLeftover,
  restorePlan,
} = require("./single-page-media-fixture");

// A seam in the shape jodidaniel.com has: the site's own entries first, with
// image fields of their own, then the hidden entry the loops edit.
const SEAM = `
- name: e2e_hidden_first
  label: "Hidden"
  hide: true
  files: []
- name: site_settings
  label: "Site Settings"
  files:
    - name: settings
      label: "Settings & Launch"
      file: "_data/settings.yml"
      fields:
        - { name: tagline, label: "Coming Soon Tagline", widget: string }
        - { name: image, label: "Link Preview Image", widget: image, required: false }
- name: e2e_fixture
  label: "Test fixtures"
  hide: true
  files:
    - name: publish_loop
      label: "Publish loop"
      file: "_data/e2e_publish_loop.yml"
      fields:
        - { name: test_fixture, label: "Test fixture", widget: hidden, default: true }
        - { name: marker, label: "Marker", widget: string }
        - { name: image, label: "Test Image", widget: image, required: false }
        - { name: names, label: "Names", widget: list, field: { name: name, label: "Name", widget: string } }
`;

test.describe("single-page media round trip fixture (#1068)", () => {
  test("targets the hidden fixture entry's image, never a picture the site uses (#1367)", () => {
    const t = imageRoundtripTarget({ seamText: SEAM });
    expect(t).toMatchObject({
      collection: "e2e_fixture",
      navLabel: "Site Settings",
      entry: "publish_loop",
      filePath: "_data/e2e_publish_loop.yml",
      entryRoute: "/collections/e2e_fixture/entries/publish_loop",
      branch: "cms/e2e_fixture/publish_loop",
      fieldLabel: "Test Image",
      imageIndex: 0,
      anchorLabel: "Marker",
    });
    expect([...t.fieldPath]).toEqual(["image"]);
  });

  test("refuses a site with no fixture entry, no visible collection, no image, or an image inside a list", () => {
    const target = (seamText) => () => imageRoundtripTarget({ seamText });
    expect(target(SEAM.replace("_data/e2e_publish_loop.yml", "_data/other.yml"))).toThrow(/no file collection/);
    expect(target(SEAM.replace('label: "Site Settings"', "hide: true"))).toThrow(/shows no collection/);
    expect(target(SEAM.replace('label: "Test Image", widget: image', 'label: "T", widget: string'))).toThrow(/no image field/);
    expect(target(SEAM.replace('label: "Name", widget: string', 'label: "Pic", widget: image'))).toThrow(/inside a list/);
  });

  test("readFieldPath walks nested mappings and is undefined off the map", () => {
    const text = "site_live: false\nshare:\n  image: /assets/images/uploads/a.png\n";
    expect(readFieldPath(text, ["share", "image"])).toBe("/assets/images/uploads/a.png");
    expect(readFieldPath(text, ["site_live"])).toBe(false);
    expect(readFieldPath(text, ["share", "missing"])).toBeUndefined();
    expect(readFieldPath("- a\n", ["share"])).toBeUndefined();
    expect(readFieldPath(": : :", ["x"])).toBeUndefined();
  });

  test("the upload is per-run unique, in the uploads folder, and is media-loop self-churn", () => {
    const u = buildImageRoundtrip({ runId: 1781234567890 });
    expect(u.imageName).toBe("e2e-media-roundtrip-1781234567890.png");
    expect(u.imagePath).toBe(`${UPLOADS_DIR}/e2e-media-roundtrip-1781234567890.png`);
    expect(u.imageValue).toBe(`/${u.imagePath}`);
    expect(isSelfChurn("media", u.imagePath)).toBe(true);
    expect(() => buildImageRoundtrip({})).toThrow(/runId/);
  });

  test("withoutLeftover: clears a killed run's picture, and nothing else", () => {
    const text = (image) => `test_fixture: true\nmarker: idle\nimage: ${image}\n`;
    expect(withoutLeftover(text("/assets/images/uploads/e2e-media-roundtrip-1.png"), ["image"])).toBe(text('""'));
    for (const kept of [text('""'), text("/assets/images/uploads/share-card.png"), "marker: idle\n"]) {
      expect(withoutLeftover(kept, ["image"])).toBe(kept);
    }
  });

  test("restorePlan: empty → remove, an uploads file → choose it, anything else refuses", () => {
    expect(restorePlan(undefined)).toEqual({ kind: "remove" });
    expect(restorePlan("")).toEqual({ kind: "remove" });
    expect(restorePlan("/assets/images/uploads/share-card.png")).toEqual({
      kind: "library",
      fileName: "share-card.png",
      filePath: "assets/images/uploads/share-card.png",
    });
    expect(() => restorePlan("https://example.com/x.png")).toThrow(/cannot choose it back/);
    expect(() => restorePlan("/assets/images/uploads/sub/x.png")).toThrow(/cannot choose it back/);
    expect(() => restorePlan("/assets/images/uploads/e2e-media-roundtrip-1.png")).toThrow(/leftover/);
    expect(() => restorePlan(3)).toThrow(/not a string/);
  });
});

// @lane: local — pure builders for the single-page media round trip (#1068); no browser, no network
const { test, expect } = require("./base");
const { isSelfChurn } = require("./cms-recursion-churn");
const {
  UPLOADS_DIR,
  siteGate,
  imageRoundtripTarget,
  readFieldPath,
  buildImageRoundtrip,
  restorePlan,
} = require("./single-page-media-fixture");

// A settings entry in the shape jodidaniel.com's seam has: the coming-soon
// switch, nested objects, an image inside an object, lists of strings.
const SEAM = `
- name: site_about
  label: "About"
  files:
    - name: about
      label: "About Section"
      file: "_data/about.yml"
      fields:
        - { name: photo, label: "Profile Photo", widget: image, required: false }
- name: site_settings
  label: "Site Settings"
  delete: false
  files:
    - name: settings
      label: "Settings & Launch"
      file: "_data/settings.yml"
      fields:
        - { name: site_live, label: "Show the full site", widget: boolean }
        - name: coming_soon
          label: "Coming-soon page"
          widget: object
          fields:
            - { name: tagline, label: "Coming Soon Tagline", widget: string }
        - name: share
          label: "Link Previews"
          widget: object
          fields:
            - { name: image, label: "Link Preview Image", widget: image, required: false }
            - { name: alternate_names, label: "Other Names", widget: list, field: { name: name, label: "Name", widget: string } }
`;
const CONFIG = `
title: x
cms:
  base_collections: []
  site_gate:
    path: _data/settings.yml
    field: site_live
`;

test.describe("single-page media round trip fixture (#1068)", () => {
  test("targets the first image field of the coming-soon switch's entry, not another entry's", () => {
    const t = imageRoundtripTarget({ seamText: SEAM, configText: CONFIG });
    expect(t).toMatchObject({
      collection: "site_settings",
      collectionLabel: "Site Settings",
      entry: "settings",
      filePath: "_data/settings.yml",
      entryRoute: "/collections/site_settings/entries/settings",
      branch: "cms/site_settings/settings",
      gateField: "site_live",
      fieldLabel: "Link Preview Image",
      imageIndex: 0,
      anchorLabel: "Coming Soon Tagline",
    });
    expect([...t.fieldPath]).toEqual(["share", "image"]);
  });

  test("refuses a site with no gate, no matching entry, no image, or an image inside a list", () => {
    expect(() => imageRoundtripTarget({ seamText: SEAM, configText: "cms: {}\n" })).toThrow(/site_gate/);
    expect(() =>
      imageRoundtripTarget({
        seamText: SEAM,
        configText: "cms:\n  site_gate: { path: _data/other.yml, field: site_live }\n",
      }),
    ).toThrow(/no file collection/);
    const noImage = SEAM.replace("widget: image, required: false }\n            - { name: alternate", "widget: string }\n            - { name: alternate");
    expect(() => imageRoundtripTarget({ seamText: noImage, configText: CONFIG })).toThrow(/no image field/);
    const inList = SEAM.replace(
      'field: { name: name, label: "Name", widget: string }',
      'field: { name: pic, label: "Pic", widget: image }',
    );
    expect(() => imageRoundtripTarget({ seamText: inList, configText: CONFIG })).toThrow(/inside a list/);
  });

  test("siteGate reads path and field, and null without both", () => {
    expect(siteGate(CONFIG)).toEqual({ path: "_data/settings.yml", field: "site_live" });
    expect(siteGate("cms:\n  site_gate: { path: _data/s.yml }\n")).toBeNull();
    expect(siteGate("title: x\n")).toBeNull();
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

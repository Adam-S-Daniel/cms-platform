/*
 * Pure builders and checks for the single-page publish loop (#1068).
 *
 * A single-page consumer (`cms.base_collections: []`, jodidaniel.com) has no
 * `posts` or `e2e` collection, so every publish loop that drives them
 * self-skips there. `cms-publish-loop-single-page.spec.js` publishes through
 * the site's OWN collections instead:
 *
 *   Leg A: a `media` folder-collection entry (create, publish, delete).
 *   Leg B: one field of the hidden fixture entry, `_data/e2e_publish_loop.yml`
 *          (edit, publish, restore).
 *
 * Everything a run names (title, slug, file path, branch, public path, the
 * edited value) is a pure function of the run id, so the spec and its
 * unit test agree on it. Pure Node, no `require("./base")`: a plain library,
 * like ./prod-mutate-fixture.js.
 *
 * The values are constrained by what the consumer's own verifier accepts
 * (jodidaniel.com issues 338 and 339): a media title is plain ASCII (an em
 * dash fails site-verify) and `date_display` is never blank.
 */
const YAML = require("yaml");
const { assertTestOnlyPath } = require("./prod-fixture-paths");

const SINGLE_PAGE_SLUG_PREFIX = "e2e-publish-loop";

// The `weight` the throw-away media item carries when the site's media
// collection still has a `weight` field. A slug template of
// `{{weight}}-{{slug}}` makes it the file name's prefix too.
const MEDIA_WEIGHT = 0;

// Month and year as the editor field's hint asks ("April 2025"). Far-future so
// it can never read as a real appearance if the page ever shows it.
const MEDIA_DATE_DISPLAY = "December 2099";
// The same day as a date, for a site whose media collection orders by a
// `sort_date` date field: jodidaniel.com's verifier (test-content-copy.rb)
// fails an undated item unless it is shown as "Ongoing".
const MEDIA_SORT_DATE = "2099-12-01";
const MEDIA_CATEGORY = "Articles & Commentary";
const MEDIA_SOURCE = "E2E publish loop";

// The media front-matter markers that make an item disposable. The media
// collection declares no widget for it, so the spec stamps it with a Decap
// `preSave` listener (cms-editor-ui.js markEphemeralMediaItem), the way posts
// get TEST_POST_MARKERS.
const TEST_MEDIA_MARKERS = Object.freeze({ test_fixture: true });

// Leg B's target: a data file that exists only for these loops (#1367). The
// site's seam gives it an entry in a file collection with `hide: true`, so the
// editor's sidebar does not list it, and no layout reads the file. The theme
// prints it on one page of its own, `publicPath` (noindex, in no sitemap, feed
// or listing), which is where the loop sees an edit reach production.
// cms-media-roundtrip-single-page.spec.js uses the same entry's image field.
const DATA_TARGET = Object.freeze({
  collection: "e2e_fixture",
  entry: "publish_loop",
  filePath: "_data/e2e_publish_loop.yml",
  field: "marker",
  fieldLabel: "Marker",
  publicPath: "/e2e/data/e2e-publish-loop/",
});

function requireRunId(runId, who) {
  if (runId == null || `${runId}`.length === 0) {
    throw new Error(`${who} requires a runId.`);
  }
  return `${runId}`;
}

// Plain printable ASCII only: no em dash, no curly quote, no control byte.
function isPlainAscii(text) {
  return typeof text === "string" && /^[\x20-\x7e]*$/.test(text);
}

// The Decap slug for a title: lower case, runs of other characters become one
// dash. Enough for the ASCII, alphanumeric titles built here.
function slugifyTitle(title) {
  return String(title)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

// The site's media collection as its editor shows it, read from the site's own
// seam (`admin/collections.site.yml`, a bare YAML sequence): the slug template
// and each field's label by name. The spec fills fields by these labels, so a
// label or slug the owner changes on the site is followed, not hard-coded
// (jodidaniel.com moved media to date order on 2026-12-04: `{{slug}}` names,
// no `weight`, and the date field relabeled, which failed every run).
function mediaEditorShape(seamText) {
  let doc;
  try {
    doc = YAML.parse(String(seamText));
  } catch (e) {
    throw new Error(`mediaEditorShape: the seam does not parse: ${e.message}`);
  }
  const media = Array.isArray(doc) ? doc.find((c) => c && c.name === "media") : null;
  if (!media || !Array.isArray(media.fields)) {
    throw new Error("mediaEditorShape: the seam declares no `media` folder collection with fields.");
  }
  const labels = {};
  for (const f of media.fields) {
    if (f && typeof f.name === "string") labels[f.name] = String(f.label ?? f.name);
  }
  return Object.freeze({
    slugTemplate: String(media.slug ?? "{{slug}}"),
    labels: Object.freeze(labels),
  });
}

// The fields the spec types, by name. Always: category, source, date_display,
// article_url. `weight` only when the collection still has that field.
const MEDIA_TYPED_FIELDS = Object.freeze(["category", "source", "date_display", "article_url"]);

function renderSlug(template, values) {
  const out = template.replace(/\{\{\s*([A-Za-z_]+)\s*\}\}/g, (whole, key) => {
    if (!(key in values)) {
      throw new Error(`buildSinglePageMedia: slug template ${JSON.stringify(template)} uses {{${key}}}, which the loop does not set.`);
    }
    return String(values[key]);
  });
  return out;
}

// Everything Leg A needs, a pure function of `runId` and the site's media shape.
function buildSinglePageMedia({ runId, shape } = {}) {
  const id = requireRunId(runId, "buildSinglePageMedia");
  if (!shape || typeof shape.slugTemplate !== "string" || !shape.labels) {
    throw new Error("buildSinglePageMedia requires the site's media shape (mediaEditorShape).");
  }
  for (const name of ["title", ...MEDIA_TYPED_FIELDS]) {
    if (!(name in shape.labels)) {
      throw new Error(`buildSinglePageMedia: the site's media collection has no \`${name}\` field.`);
    }
  }
  const hasWeight = "weight" in shape.labels;
  const title = `E2E publish loop ${id}`;
  const slug = slugifyTitle(title);
  const fileSlug = renderSlug(shape.slugTemplate, hasWeight ? { slug, weight: MEDIA_WEIGHT } : { slug });
  const fields = {
    category: MEDIA_CATEGORY,
    source: MEDIA_SOURCE,
    date_display: MEDIA_DATE_DISPLAY,
    article_url: `https://example.com/e2e-publish-loop/${id}`,
  };
  if (hasWeight) fields.weight = MEDIA_WEIGHT;
  if ("sort_date" in shape.labels) fields.sort_date = MEDIA_SORT_DATE;
  return {
    runId: id,
    title,
    slug,
    fileSlug,
    filePath: assertTestOnlyPath(`_media/${fileSlug}.md`),
    // Decap's editorial branch for a folder entry is cms/<collection>/<file slug>.
    branch: `cms/media/${fileSlug}`,
    entryPath: `/collections/media/entries/${fileSlug}`,
    // _config.yml: media is `output: true` with permalink /media/:slug/.
    publicPath: `/media/${fileSlug}/`,
    fields,
    labels: shape.labels,
  };
}

// The strings a gated page must not leak: the item's own title, source and
// outbound link. While `site_live` is false only the coming-soon shell renders.
function leakMarkers(media) {
  return [media.title, media.fields.article_url];
}

// Does the page text carry any of the item's own copy?
function leakedMarkers(pageText, media) {
  const text = String(pageText);
  return leakMarkers(media).filter((m) => text.includes(m));
}

// The media front-matter keys that are missing or wrong: the TEST_MEDIA_MARKERS
// plus the values the spec typed. An empty list means the file Decap committed
// is exactly what the spec meant to publish. Front matter that does not parse
// is missing everything.
function missingMediaFields(fileText, media) {
  let data = null;
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(String(fileText));
  if (match) {
    try {
      data = YAML.parse(match[1]);
    } catch {
      data = null;
    }
  }
  const present = data && typeof data === "object" ? data : {};
  const want = { ...TEST_MEDIA_MARKERS, title: media.title, ...media.fields };
  // A date picker may save the day with a time or as a YAML date; compare the day.
  const same = (key, have, value) =>
    key === "sort_date" && have != null
      ? (have instanceof Date ? have.toISOString() : String(have)).slice(0, 10) === value
      : have === value;
  return Object.entries(want)
    .filter(([key, value]) => !same(key, present[key], value))
    .map(([key]) => key);
}

// Leg B: the value read back from a data file's text, or undefined when the
// file does not parse to a mapping or lacks the field.
function readDataField(fileText, field) {
  let data;
  try {
    data = YAML.parse(String(fileText));
  } catch {
    return undefined;
  }
  return data && typeof data === "object" && !Array.isArray(data) ? data[field] : undefined;
}

// The edited value for Leg B: the original with a run marker appended, plain
// ASCII, and never equal to the original.
function buildEditedValue({ original, runId } = {}) {
  const id = requireRunId(runId, "buildEditedValue");
  if (typeof original !== "string" || original.length === 0) {
    throw new Error("buildEditedValue requires the original field value (a non-empty string).");
  }
  return `${original} e2e ${id}`;
}

// Do two data files hold the same data? Decap re-serializes a file it saves
// (flow lists become block lists, quoting changes), so the restore check is on
// the parsed value, never the bytes. Unparseable text is never "the same".
function sameData(a, b) {
  try {
    return JSON.stringify(YAML.parse(String(a))) === JSON.stringify(YAML.parse(String(b)));
  } catch {
    return false;
  }
}

// The loop's own self-churn globs (cms-recursion-churn.js `host`).
const SELF_CHURN_GLOBS = Object.freeze([
  `_media/${SINGLE_PAGE_SLUG_PREFIX}-*.md`,
  `_media/${MEDIA_WEIGHT}-${SINGLE_PAGE_SLUG_PREFIX}-*.md`,
]);

module.exports = {
  SINGLE_PAGE_SLUG_PREFIX,
  MEDIA_WEIGHT,
  MEDIA_TYPED_FIELDS,
  mediaEditorShape,
  MEDIA_DATE_DISPLAY,
  MEDIA_SORT_DATE,
  MEDIA_CATEGORY,
  MEDIA_SOURCE,
  TEST_MEDIA_MARKERS,
  DATA_TARGET,
  SELF_CHURN_GLOBS,
  isPlainAscii,
  slugifyTitle,
  buildSinglePageMedia,
  leakMarkers,
  leakedMarkers,
  missingMediaFields,
  readDataField,
  buildEditedValue,
  sameData,
};

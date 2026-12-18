/*
 * Pure builders and checks for the single-page media round trip (#1068).
 *
 * cms-media-roundtrip.spec.js drives the `posts` collection: it uploads an
 * image through the Featured Image widget of a throw-away post. A single-page
 * consumer (`cms.base_collections: []`, jodidaniel.com) has no posts, and none
 * of its folder collections has an image field, so
 * cms-media-roundtrip-single-page.spec.js round-trips an image through an
 * image field of a FILE collection entry instead: upload, publish, check the
 * live URL, put the original picture back, publish, delete the upload.
 *
 * Which field. The image field of the loops' own hidden entry
 * (`_data/e2e_publish_loop.yml`, DATA_TARGET in ./single-page-loop-fixture.js),
 * so a test picture is never the site's link-preview picture, not even for the
 * half hour each run holds it (#1367). Labels are read from the site's own seam
 * at run time: no site's identity is written here.
 *
 * Pure Node, no `require("./base")`: a plain library, like
 * ./single-page-loop-fixture.js.
 */
const YAML = require("yaml");
const { assertTestOnlyPath } = require("./prod-fixture-paths");
const { DATA_TARGET } = require("./single-page-loop-fixture");

// The media folder the platform's Decap config uploads to, as
// cms-media-roundtrip.spec.js and content-route.js name it.
const UPLOADS_DIR = "assets/images/uploads";

// The per-run upload's name prefix. Shared with cms-media-roundtrip.spec.js on
// purpose: the media loop's recursion self-churn glob, the hide-fixture-media
// shim's narrow `e2e-preview-` prefix, and sweep-stale-cms-prs.yml's orphan
// sweep all already know `e2e-media-roundtrip-*.png`.
const UPLOAD_PREFIX = "e2e-media-roundtrip-";

function requireRunId(runId, who) {
  if (runId == null || `${runId}`.length === 0) {
    throw new Error(`${who} requires a runId.`);
  }
  return `${runId}`;
}

function parseOrThrow(text, what) {
  try {
    return YAML.parse(String(text));
  } catch (e) {
    throw new Error(`${what} does not parse: ${e.message}`);
  }
}

// Walk an entry's fields in the order Decap renders them. Objects render
// their fields inline (expanded); a list's items are dynamic, so an image
// inside a list makes the DOM order of image widgets unknowable.
function walkFields(fields, trail, visit) {
  for (const f of fields || []) {
    if (!f || typeof f !== "object" || typeof f.name !== "string") continue;
    const at = [...trail, f.name];
    visit(f, at, false);
    if (f.widget === "object" && Array.isArray(f.fields)) walkFields(f.fields, at, visit);
    if (f.widget === "list") {
      const inner = Array.isArray(f.fields) ? f.fields : f.field ? [f.field] : [];
      walkFields(inner, at, (g, p) => visit(g, p, true));
    }
  }
}

function labelOf(f) {
  return String(f.label ?? f.name);
}

// The image field this loop round-trips, from the site's seam text
// (`admin/collections.site.yml`). Throws, naming what is missing, rather than
// picking a field a site did not mean.
function imageRoundtripTarget({ seamText } = {}) {
  const filePath = assertTestOnlyPath(DATA_TARGET.filePath);
  const seam = parseOrThrow(seamText, "the seam");
  if (!Array.isArray(seam)) throw new Error("imageRoundtripTarget: the seam is not a list of collections.");
  const visible = seam.find((c) => c && typeof c.name === "string" && c.hide !== true);
  if (!visible) throw new Error("imageRoundtripTarget: the seam shows no collection, so a signed-in editor cannot be recognized.");
  for (const collection of seam) {
    if (!collection || !Array.isArray(collection.files)) continue;
    for (const entry of collection.files) {
      if (!entry || entry.file !== filePath) continue;
      const images = [];
      let anchorLabel = null;
      let imageInList = false;
      walkFields(entry.fields, [], (f, at, inList) => {
        if (f.widget === "image") {
          if (inList) imageInList = true;
          else images.push({ fieldPath: at, fieldLabel: labelOf(f) });
        }
        if (!inList && f.widget === "string" && anchorLabel === null) anchorLabel = labelOf(f);
      });
      if (imageInList) {
        throw new Error(
          `imageRoundtripTarget: ${filePath} has an image field inside a list, so the editor's image controls cannot be told apart.`,
        );
      }
      if (images.length === 0) {
        throw new Error(`imageRoundtripTarget: the ${filePath} entry has no image field to round-trip.`);
      }
      if (anchorLabel === null) {
        throw new Error(`imageRoundtripTarget: the ${filePath} entry has no text field to recognize its editor by.`);
      }
      return Object.freeze({
        collection: String(collection.name),
        // The entry's own collection is hidden from the sidebar; this one is in it.
        navLabel: labelOf(visible),
        entry: String(entry.name),
        filePath,
        entryRoute: `/collections/${collection.name}/entries/${entry.name}`,
        // Decap's editorial branch for a file entry is cms/<collection>/<entry>.
        branch: `cms/${collection.name}/${entry.name}`,
        // The first image field in render order; its index among the entry's
        // image controls is 0, so `.first()` of the widget buttons is it.
        fieldPath: Object.freeze(images[0].fieldPath),
        fieldLabel: images[0].fieldLabel,
        imageIndex: 0,
        anchorLabel,
      });
    }
  }
  throw new Error(`imageRoundtripTarget: no file collection in the seam edits ${filePath}.`);
}

// The value at a field path in a data file's text; undefined when the file
// does not parse or the path is absent.
function readFieldPath(fileText, fieldPath) {
  let node;
  try {
    node = YAML.parse(String(fileText));
  } catch {
    return undefined;
  }
  for (const key of fieldPath) {
    if (!node || typeof node !== "object" || Array.isArray(node)) return undefined;
    node = node[key];
  }
  return node;
}

// What this run uploads: a per-run-unique name, so the before/after 404 checks
// are unambiguous and two runs never share an asset.
function buildImageRoundtrip({ runId } = {}) {
  const id = requireRunId(runId, "buildImageRoundtrip");
  const imageName = `${UPLOAD_PREFIX}${id}.png`;
  const imagePath = `${UPLOADS_DIR}/${imageName}`;
  return {
    runId: id,
    imageName,
    imagePath,
    // The value Decap writes into the field (public_folder + name).
    imageValue: `/${imagePath}`,
  };
}

// The data file without a picture a killed run left in the field, so the next
// run clears it instead of refusing to start. Any other text comes back as is.
function withoutLeftover(fileText, fieldPath) {
  const value = readFieldPath(fileText, fieldPath);
  if (typeof value !== "string" || !value.startsWith(`/${UPLOADS_DIR}/${UPLOAD_PREFIX}`)) return fileText;
  const doc = YAML.parseDocument(String(fileText));
  doc.setIn(fieldPath, "");
  return doc.toString();
}

// How the editor puts the original value back:
//   { kind: "remove" }                     the field was empty: "Remove image"
//   { kind: "library", fileName, filePath } pick that file in the media library
// Anything else (an outside URL, another folder) cannot be chosen from the
// library, so the loop refuses to start rather than leave a value it cannot
// restore through the editor.
function restorePlan(original) {
  if (original === undefined || original === null || original === "") return { kind: "remove" };
  if (typeof original !== "string") {
    throw new Error(`restorePlan: the original image value is not a string (${JSON.stringify(original)}).`);
  }
  const prefix = `/${UPLOADS_DIR}/`;
  const name = original.startsWith(prefix) ? original.slice(prefix.length) : "";
  if (!name || name.includes("/")) {
    throw new Error(
      `restorePlan: the original image ${JSON.stringify(original)} is not a file in /${UPLOADS_DIR}/, so the media library cannot choose it back.`,
    );
  }
  if (name.startsWith(UPLOAD_PREFIX)) {
    throw new Error(
      `restorePlan: the original image ${JSON.stringify(original)} is a leftover from an earlier run; restore the real picture first.`,
    );
  }
  return { kind: "library", fileName: name, filePath: original.slice(1) };
}

module.exports = {
  UPLOADS_DIR,
  UPLOAD_PREFIX,
  imageRoundtripTarget,
  readFieldPath,
  buildImageRoundtrip,
  withoutLeftover,
  restorePlan,
};

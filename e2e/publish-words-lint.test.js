// @lane: local — pure-Node lint: "Publish" and "Draft" each keep one meaning in the website editor (#1177).
/*
 * The model (docs/PUBLISHING-UX.md §2.6):
 *   Publish          the button only. It sends saved changes to the site.
 *   Draft            saved changes that have not been published.
 *   Hidden / shown   the state of the "Show on site" switch (`published`).
 *
 * Two rules, over every Decap YAML file under theme/admin/, parsed with
 * `yaml` (never a regex over the text):
 *   1. No field label, and no list-filter label, contains "publish", except
 *      the Publish Date field's (`publish_date`).
 *   2. No `published` field's label or hint, no list-filter label on the
 *      `published` field, and no `summary` clause that reads `published`
 *      contains "draft".
 *
 * jodidaniel.com runs the same two rules on its own seam in
 * scripts/verify-build-artifacts.rb.
 */
const fs = require("node:fs");
const path = require("node:path");
const YAML = require("yaml");
const { test, expect } = require("./base");

const ADMIN = path.resolve(__dirname, "../theme/admin");
const FILES = ["config.base.yml", "config-local.base.yml", "config-test.yml", "field_library.yml", "collections.site.yml.example"];

const PUBLISH = /publish/i;
const DRAFT = /draft/i;
const PUBLISH_OK = new Set(["publish_date"]);

// Unquoted {{placeholders}} parse as flow maps (a map KEY that is itself a
// map); they carry no label, so maps are read as Maps and non-string keys
// dropped, as e2e/plain-names-lint.js does.
function plain(v) {
  if (Array.isArray(v)) return v.map(plain);
  if (!(v instanceof Map)) return v;
  const o = {};
  for (const [k, val] of v) if (typeof k === "string") o[k] = plain(val);
  return o;
}

function parse(text) {
  return plain(YAML.parseDocument(text, { prettyErrors: false }).toJS({ maxAliasCount: -1, mapAsMap: true }));
}

function check(text) {
  const out = [];
  (function visit(node, trail) {
    if (Array.isArray(node)) return node.forEach((n, i) => visit(n, `${trail}[${i}]`));
    if (!node || typeof node !== "object") return;
    const isField = typeof node.name === "string" && typeof node.widget === "string";
    if (isField && typeof node.label === "string" && PUBLISH.test(node.label) && !PUBLISH_OK.has(node.name)) {
      out.push(`${trail}.label (${node.name}): ${JSON.stringify(node.label)} says "publish"`);
    }
    if (isField && node.name === "published") {
      for (const k of ["label", "hint"]) {
        if (typeof node[k] === "string" && DRAFT.test(node[k])) {
          out.push(`${trail}.${k} (published): ${JSON.stringify(node[k])} says "draft"`);
        }
      }
    }
    if (Array.isArray(node.view_filters)) {
      node.view_filters.forEach((f, i) => {
        if (!f || typeof f.label !== "string") return;
        if (PUBLISH.test(f.label)) out.push(`${trail}.view_filters[${i}]: ${JSON.stringify(f.label)} says "publish"`);
        if (f.field === "published" && DRAFT.test(f.label)) {
          out.push(`${trail}.view_filters[${i}]: ${JSON.stringify(f.label)} says "draft"`);
        }
      });
    }
    if (typeof node.summary === "string") {
      for (const clause of node.summary.match(/\{\{[^}]*\}\}/g) || []) {
        if (/\bpublished\b/.test(clause) && DRAFT.test(clause)) {
          out.push(`${trail}.summary: ${JSON.stringify(clause)} says "draft"`);
        }
      }
    }
    for (const [k, v] of Object.entries(node)) visit(v, `${trail}.${k}`);
  })(parse(text), "$");
  return out;
}

test.describe("Publish and Draft each mean one thing (#1177)", () => {
  for (const f of FILES) {
    test(`${f}: no "publish" label but Publish Date, no "draft" on the Show on site switch`, () => {
      const bad = check(fs.readFileSync(path.join(ADMIN, f), "utf8"));
      expect(bad, bad.join("\n")).toEqual([]);
    });
  }

  test("the lint fails on each string it exists to stop", () => {
    // The strings this issue replaced, one per rule, so a revert goes red.
    expect(check('fields:\n  - {name: pdf_public, label: "Publish this PDF on {{CMS_CURRENT_HOST}}", widget: boolean}\n')).toHaveLength(1);
    expect(check("fields:\n  - {name: published, label: Show on site, widget: boolean, hint: Turn off to keep it here as a draft}\n")).toHaveLength(1);
    expect(check("view_filters:\n  - {label: Published, field: published, pattern: true}\n  - {label: Drafts, field: published, pattern: false}\n")).toHaveLength(2);
    expect(check("summary: \"{{title}}{{published | ternary('', ' — DRAFT')}}\"\n")).toHaveLength(1);
    // And allows what it should.
    expect(check("fields:\n  - {name: publish_date, label: Publish Date, widget: datetime}\n")).toEqual([]);
    expect(check("summary: \"{{title}}{{published | ternary('', ' — Hidden')}}\"\n")).toEqual([]);
  });
});


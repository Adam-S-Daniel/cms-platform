// @lane: local — pure-fs static invariant on the admin bundle pin
const fs = require("node:fs");
const path = require("node:path");
const { test, expect } = require("./base");

// Static guard against CDN drift in the admin bundle.
//
// Audit finding #11: every `<script src="vendor/decap-cms-…">` reference in
// admin/index*.html must carry a fully pinned, three-segment version
// (`decap-cms-X.Y.Z`). (Until #1197 the bundle came from unpkg, where a `^`,
// `~`, or floating major resolved to whatever release was latest; it is now
// vendored under theme/admin/vendor/ and served from the admin origin, so the
// admin Content-Security-Policy names no CDN.) The publish loop is built around the EXACT bundle the test
// suite covers — drift here turns "passes locally" into "broken in prod
// next Tuesday".
//
// Subresource Integrity: this bundle runs with the editor's GitHub token in
// reach, so the vendored bytes must be the reviewed release's. So every Decap `<script>` tag also carries
// `integrity="sha384-…"` plus `crossorigin="anonymous"` (SRI needs a CORS
// fetch), and every shell pinning the same version carries the SAME hash, so a
// version bump that recomputes it in one shell cannot leave another unchecked.
//
// Audit finding #5: the Sveltia bundle silently dropped editorial-workflow
// support, so any reference to `sveltia-cms` is also forbidden.
//
// Pure node test — no browser, no webServer dependency.

const REPO_ROOT = path.join(__dirname, "..");
const ADMIN_DIR = path.join(REPO_ROOT, "theme", "admin");

function adminHtmlFiles() {
  return fs
    .readdirSync(ADMIN_DIR)
    .filter((f) => /^index.*\.html$/.test(f))
    .map((f) => path.join(ADMIN_DIR, f));
}

// The opening `<script …>` tags that load the vendored Decap bundle. Comments are
// stripped first so prose about a tag is never mistaken for one.
function decapScriptTags(html) {
  let live = html;
  for (let prev; prev !== live; ) {
    prev = live;
    live = live.replace(/<!--[\s\S]*?-->/g, "");
  }
  return [...live.matchAll(/<script\b[^>]*\bsrc="vendor\/decap-cms-[^"]*"[^>]*>/g)].map(
    (m) => m[0],
  );
}

function attr(tag, name) {
  const m = new RegExp(`\\b${name}="([^"]*)"`).exec(tag);
  return m ? m[1] : null;
}

test.describe("admin/index*.html bundle invariants", () => {
  for (const file of adminHtmlFiles()) {
    const label = path.relative(REPO_ROOT, file);

    test(`${label}: loads Decap from no CDN`, () => {
      const html = fs.readFileSync(file, "utf8");
      expect(html, `${label}: the admin policy names no unpkg.com (#1197)`).not.toMatch(/unpkg\.com/);
    });

    test(`${label}: every vendored decap-cms URL is pinned to X.Y.Z`, () => {
      const html = fs.readFileSync(file, "utf8");
      const decapMatches = [...html.matchAll(/vendor\/decap-cms-[^"']*/g)].map((m) => m[0]);
      expect(decapMatches.length, `${label} should load the vendored decap-cms bundle`).toBeGreaterThan(
        0,
      );
      for (const url of decapMatches) {
        // Must contain `decap-cms-X.Y.Z/dist/` — exact three-segment semver,
        // no range operator, no `latest`.
        expect(
          url,
          `${label}: decap-cms URL ${url} must pin to a full X.Y.Z version (no ^, ~, or floating major)`,
        ).toMatch(/decap-cms-\d+\.\d+\.\d+\/dist\//);
      }
    });

    test(`${label}: every decap-cms script tag carries SRI (sha384 + crossorigin)`, () => {
      const tags = decapScriptTags(fs.readFileSync(file, "utf8"));
      expect(tags.length, `${label} should load the vendored decap-cms bundle`).toBeGreaterThan(0);
      for (const tag of tags) {
        expect(
          attr(tag, "integrity"),
          `${label}: ${tag} must carry integrity="sha384-<64 base64 chars>"`,
        ).toMatch(/^sha384-[A-Za-z0-9+/]{64}$/);
        expect(
          attr(tag, "crossorigin"),
          `${label}: ${tag} must carry crossorigin="anonymous" (the same SRI request mode in every shell)`,
        ).toBe("anonymous");
      }
    });

    test(`${label}: no sveltia-cms reference remains`, () => {
      const html = fs.readFileSync(file, "utf8");
      // Sveltia 0.158 silently dropped editorial-workflow support and
      // routed every Save straight to main, where branch protection
      // rejected it. Decap is the only supported bundle.
      expect(html.toLowerCase(), `${label} must not reference sveltia-cms`).not.toMatch(
        /sveltia-cms/,
      );
    });
  }

  test("shells pinning the same decap-cms version carry the same integrity hash", () => {
    const hashesByVersion = new Map();
    for (const file of adminHtmlFiles()) {
      for (const tag of decapScriptTags(fs.readFileSync(file, "utf8"))) {
        const version = /decap-cms-(\d+\.\d+\.\d+)\//.exec(attr(tag, "src") || "")?.[1];
        if (!version) continue;
        const seen = hashesByVersion.get(version) || new Map();
        seen.set(path.relative(REPO_ROOT, file), attr(tag, "integrity"));
        hashesByVersion.set(version, seen);
      }
    }
    expect(hashesByVersion.size, "no shell pins an exact decap-cms version").toBeGreaterThan(0);
    for (const [version, byFile] of hashesByVersion) {
      expect(
        new Set(byFile.values()).size,
        `decap-cms@${version} has different integrity values across shells: ${JSON.stringify([...byFile])}`,
      ).toBe(1);
    }
  });
  // The vendored copy (scripts/vendor-decap.js) is the release the shells pin:
  // the directory names e2e/package.json's exact decap-cms version, the main
  // bundle's sha384 is the shells' integrity value, and every lazily loaded
  // chunk the bundle can request is present.
  test("the vendored Decap bundle is the pinned release, whole", () => {
    const { isServedDistFile, sri } = require("../scripts/vendor-decap.js");
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "package.json"), "utf8"));
    const version = pkg.dependencies?.["decap-cms"] || pkg.devDependencies?.["decap-cms"];
    expect(version, "e2e/package.json pins decap-cms exactly").toMatch(/^\d+\.\d+\.\d+$/);
    const vendorRoot = path.join(ADMIN_DIR, "vendor");
    expect(fs.readdirSync(vendorRoot).filter((d) => d.startsWith("decap-cms-"))).toEqual([
      `decap-cms-${version}`,
    ]);
    const dist = path.join(vendorRoot, `decap-cms-${version}`, "dist");
    for (const file of adminHtmlFiles()) {
      for (const tag of decapScriptTags(fs.readFileSync(file, "utf8"))) {
        expect(attr(tag, "src"), path.relative(REPO_ROOT, file)).toBe(
          `vendor/decap-cms-${version}/dist/decap-cms.js`,
        );
        expect(sri(fs.readFileSync(path.join(dist, "decap-cms.js"))), "vendored bytes vs integrity").toBe(
          attr(tag, "integrity"),
        );
      }
    }
    const vendored = fs.readdirSync(dist).sort();
    expect(vendored.filter((n) => !isServedDistFile(n)), "nothing but served dist files").toEqual([]);
    expect(vendored.filter((n) => /^\d+\.decap-cms\.js$/.test(n)).length, "lazy chunks").toBeGreaterThan(50);
    const installed = path.join(__dirname, "node_modules", "decap-cms", "dist");
    if (fs.existsSync(installed)) {
      const want = fs.readdirSync(installed).filter(isServedDistFile).sort();
      expect(vendored, "vendored set == the installed package's served files").toEqual(want);
    }
  });
});

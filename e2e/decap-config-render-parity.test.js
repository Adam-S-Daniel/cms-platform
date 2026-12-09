// @lane: local — pure-Node lint: the two Decap-config render paths must stay in lockstep.
const fs = require("node:fs");
const path = require("node:path");
const { test, expect } = require("./base");

// The platform renders the live Decap admin config + injects the window.CMS_*
// identity globals from TWO implementations that MUST agree — otherwise a
// gem-built site and a deploy-script-built site diverge (e.g. one gets
// CMS_SITE_TITLE / reviews-dashboard identity, the other a placeholder; that
// exact drift is why this lint exists):
//   - scripts/render-decap-config.rb                       (deploy-time CLI / post-build step)
//   - theme/lib/cms-platform-theme/decap_config_hook.rb    (Jekyll :post_write hook, gem path)
const ROOT = path.join(__dirname, "..");
const SCRIPT = path.join(ROOT, "scripts", "render-decap-config.rb");
const HOOK = path.join(ROOT, "theme", "lib", "cms-platform-theme", "decap_config_hook.rb");

// The window.CMS_* keys assigned in the file's injected <script> string
// (only real assignments — `window.CMS_X=` — not the prose comments or the
// `"CMS_X" =>` token map).
function injectedGlobals(src) {
  return new Set([...src.matchAll(/window\.CMS_([A-Z0-9_]+)\s*=/g)].map((m) => m[1]));
}
// Since #1197 both write the globals to admin/cms-globals.js, which every
// shell loads with a <script src>, instead of splicing an inline <script>
// into each shell (the admin Content-Security-Policy has no 'unsafe-inline').
const writesGlobalsFile = (src) => /File\.write\(File\.join\(\w+, ['"]cms-globals\.js['"]\)/.test(src);
// Both copy the vendored Decap bundle (vendor/) along with reviews/.
const copiesVendor = (src) => /File\.join\(\w+, ['"]vendor['"]\)/.test(src);

test.describe("Decap-config render parity (deploy script vs theme-gem hook)", () => {
  // The two render-decap sources are PLATFORM-only (scripts/, theme/). In a
  // CONSUMER site (harness placed at the site root) they're absent, so the
  // eager readFileSync below ENOENT-aborted the whole describe collection.
  // Self-skip instead: this is a platform-internal parity lint with nothing
  // to assert against a consumer checkout. The existence check + skip MUST
  // come BEFORE the reads, and the reads are deferred to each test so they
  // never run when skipped.
  const havePlatformSources = fs.existsSync(SCRIPT) && fs.existsSync(HOOK);
  test.skip(!havePlatformSources, "platform render-decap sources absent — platform-only parity lint");

  const scriptSrc = () => fs.readFileSync(SCRIPT, "utf8");
  const hookSrc = () => fs.readFileSync(HOOK, "utf8");

  test("both inject the SAME set of window.CMS_* globals", () => {
    const s = injectedGlobals(scriptSrc());
    const h = injectedGlobals(hookSrc());
    expect(s.size, "render-decap-config.rb should inject window.CMS_* globals").toBeGreaterThan(0);
    expect(
      [...h].sort(),
      "decap_config_hook.rb must inject the SAME window.CMS_* keys as render-decap-config.rb (update both)",
    ).toEqual([...s].sort());
  });

  test("both write the globals to admin/cms-globals.js and splice nothing into a shell", () => {
    for (const [name, src] of [
      ["render-decap-config.rb", scriptSrc()],
      ["decap_config_hook.rb", hookSrc()],
    ]) {
      expect(writesGlobalsFile(src), `${name} must write admin/cms-globals.js`).toBe(true);
      expect(src, `${name} must not splice a <script> into the shells`).not.toMatch(/<script>window\.CMS_/);
    }
  });

  test("both copy the vendored Decap bundle", () => {
    expect(copiesVendor(scriptSrc()), "render-decap-config.rb must copy admin/vendor").toBe(true);
    expect(copiesVendor(hookSrc()), "decap_config_hook.rb must copy admin/vendor").toBe(true);
  });
});

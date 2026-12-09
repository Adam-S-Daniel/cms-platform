/*
 * Shared boilerplate for the pure-fs `*.test.js` lints that run a
 * `theme/admin/*.js` shim in a `vm` sandbox. Nothing here reads the theme
 * tree at require time: the harness ships to consumers, which have no
 * `theme/admin`, so a read happens only when a lint calls `readAdmin()`.
 * A lint whose fake DOM behaves differently keeps its own fake.
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { execFileSync } = require("node:child_process");

const REPO_ROOT = path.resolve(__dirname, "..");

// The source of one platform admin file, e.g. readAdmin("publish-button.js").
function readAdmin(name) {
  return fs.readFileSync(path.join(REPO_ROOT, "theme", "admin", name), "utf8");
}

// An admin shell (e.g. "index.html", "reviews/index.html") with each of its
// own platform scripts, `<script src="x.js">`, replaced in place by an inline
// <script> holding that file's source. The shells carry no inline script
// since #1197 (the admin Content-Security-Policy has no 'unsafe-inline'), so
// a lint that reads a shell's code reads it this way. The vendored Decap
// bundle and the generated cms-globals.js are left as they are.
function readAdminInlined(name) {
  const dir = path.dirname(path.join(REPO_ROOT, "theme", "admin", name));
  return readAdmin(name).replace(
    /<script src="([^":]+\.js)"( defer)?><\/script>/g,
    (tag, src) => {
      if (src.startsWith("vendor/") || path.basename(src) === "cms-globals.js") return tag;
      return `<script>\n${fs.readFileSync(path.join(dir, src), "utf8")}</script>`;
    },
  );
}

// The theme's public stylesheet, parsed by postcss.
function mainCss() {
  const css = fs.readFileSync(path.join(REPO_ROOT, "theme", "assets", "css", "main.css"), "utf8");
  return require("postcss").parse(css);
}

// A site from scaffold/create-site.js in a fresh temp dir (the scaffolder
// rejects a non-empty target); returns its path. --platform-ref pins the
// version so the scaffolder never hits the network.
function scaffoldSite(prefix) {
  const target = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const args = ["--yes", "--domain", "test.local", "--repo", "test", "--owner", "test-owner", "--platform-ref", "v0.1.52"];
  execFileSync("node", [path.join(REPO_ROOT, "scaffold", "create-site.js"), target, ...args], { stdio: "pipe" });
  return target;
}

// Run `src` with `sandbox` as its global object; returns the sandbox.
function runInSandbox(src, sandbox) {
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  return sandbox;
}

// One macrotask turn: every promise a shim chained on a resolved fetch settles.
const flush = () => new Promise((resolve) => setImmediate(resolve));

// The real entry-status model (window.CMSEntryStatus), loaded alone.
function loadEntryStatusModel() {
  return runInSandbox(readAdmin("entry-status-model.js"), { window: {}, Date, isFinite, Math, JSON }).window
    .CMSEntryStatus;
}

// The `<script src="<basename>" ...></script>` tag in an admin shell:
// its offset and whether it defers, or null when the shell lacks it.
function scriptTag(html, basename) {
  const escaped = basename.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`<script\\s+src="${escaped}"([^>]*)>\\s*</script>`).exec(html);
  return m ? { index: m.index, defer: /\bdefer\b/.test(m[1]) } : null;
}

// [tab origin, publication origin] pairs every host-aware shim must honor:
// apex, www, a CloudFront default name, a preview host and localhost.
const HOST_PAIRS = [
  ["https://example.com", "https://example.com"],
  ["https://www.example.com", "https://example.com"],
  ["https://d1234abcd.example.net", "https://example.com"],
  ["https://preview-pr7.example.com", "https://example.com"],
  ["https://example.com", "https://preview-pr7.example.com"],
  ["https://preview-pr7.example.com", "https://preview-pr7.example.com"],
  ["http://localhost:4000", "https://example.com"],
  ["http://localhost:4000", "http://localhost:4000"],
];

module.exports = {
  readAdmin,
  readAdminInlined,
  runInSandbox,
  flush,
  loadEntryStatusModel,
  scriptTag,
  HOST_PAIRS,
  mainCss,
  scaffoldSite,
};

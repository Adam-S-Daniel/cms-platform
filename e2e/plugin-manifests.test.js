// @lane: local — pure-fs lint (no browser, no build, no network) over this
// repo's TWO plugin manifests and the skills they publish.
//
// WHY HERE AND NOT IN `adam-agentskills`. `skills/` ships as a FEDERATED bundle
// whose marketplace entry's source is
// `{"source":"github","repo":"Adam-S-Daniel/cms-platform"}` with NO
// subdirectory, so THIS repo's root is the plugin root, and the manifests plus
// every `skills/<name>/SKILL.md` are files only this repo can see. If this repo
// doesn't lint them, nothing does: both repos stay green while the pair drifts.
//
// THE TWO-MANIFEST MODEL (mirrors the fleet shape in `adam-agentskills`)
//   .claude-plugin/plugin.json   Claude Code
//   plugin.json  (repo root)     Agent Plugins 1.0.0 — Codex >= 0.147.0,
//                                VS Code, Cursor, Copilot
// Each client reads only its own, so `name` and `version`, carried twice by
// hand, are a standing drift hazard; hence the cross-check below (the contract
// `adam-agentskills`' scripts/check_agent_plugins.py enforces for its bundles).
//
// WHY `version` IS PRESENT AT ALL. A manifest with no `version` is the single
// warning that makes `claude plugin validate --strict` FAIL. It tracks
// AGENTS.md's "Current release:" and shipped WRONG the first time (0.1.82
// inside the v0.1.83 change that introduced them). Two locks: this file locks
// the copies to EACH OTHER, and `.github/workflows/release.yml` refuses a tag
// the manifests disagree with. The release job cannot rewrite-and-push them
// (`main` is PR-only by ruleset), so the bump belongs in the release PR.
//
// THE SKILL ITEMS. A frontmatter `name` that disagrees with its directory, and
// a `description` past the 1024-character Agent Skills cap, are the two defects
// that reached a consumer PAST a green CI; neither is visible from a manifest.
//
// WHY THE ROOT MANIFEST IS SCHEMA-VALIDATED HERE. check_agent_plugins.py prints,
// for this bundle, "federated from Adam-S-Daniel/cms-platform — its Agent
// Plugins manifests are validated by that repo's own CI, not here": a PROMISE
// only this file can keep. `claude plugin validate` never reads the root
// plugin.json (measured 2026-08-14: a 2.0.0 `$schema` plus `category`/
// `defaultEnabled`/`skills`/`author.github` still exits 0).
//
// WHY THE self-ci `claude plugin validate` LANE IS NON-STRICT. Do NOT "fix" it
// by deleting CLAUDE.md: `--strict` promotes warnings to errors, and this root
// permanently warns "CLAUDE.md at the plugin root is not loaded as project
// context" for a file the _agent-guidance sync owns. The CLI is still gated: it
// is the only check that parses each SKILL.md as the runtime does (unparseable
// frontmatter => exit 1), the defect that once shipped in a since-removed skill.
//
// PARSE, NEVER REGEX. Frontmatter goes through `yaml`: a `>-` folded
// description would hand a regex the literal ">-" to measure against the cap.
//
// SKIP DISCIPLINE. PLATFORM-ONLY: everything skips when SITE_ROOT is set (the
// harness is copied to the SITE root, which ships none of this). Never skip on
// "the file wasn't there": a missing manifest is the failure this lint catches.
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const YAML = require("yaml");
const { test, expect } = require("./base");

// The repo root IS the plugin root: `.claude-plugin/plugin.json` sits beside
// `skills/`, which is what lets the marketplace entry name no subdirectory.
const PLUGIN_ROOT = path.resolve(__dirname, "..");
const CLAUDE_MANIFEST = path.join(PLUGIN_ROOT, ".claude-plugin", "plugin.json");
const ROOT_MANIFEST = path.join(PLUGIN_ROOT, "plugin.json");
const SKILLS_DIR = path.join(PLUGIN_ROOT, "skills");

// The marketplace entry's name. Skills namespace by bundle, so this is also the
// `/cms-platform:<skill>` prefix an editor types (see skills/README.md) —
// changing it orphans every existing invocation, so it is pinned, not derived.
const BUNDLE_NAME = "cms-platform";

// The GitHub repo the marketplace `source` resolves the bundle from.
const BUNDLE_REPO = "Adam-S-Daniel/cms-platform";

// Agent Skills caps a skill's frontmatter `description` at 1024 characters.
const DESCRIPTION_MAX = 1024;

// ── The Agent Plugins 1.0.0 manifest schema, VENDORED ───────────────────
//   file        e2e/fixtures/agent-plugins-1.0.0-plugin.schema.json
//   source      https://agent-plugins.org/schemas/1.0.0/plugin.schema.json
//   mirror      https://raw.githubusercontent.com/agentplugins/
//               agent-plugins-spec/main/schemas/1.0.0/plugin.schema.json
//   size        1805 bytes
//   sha256      0a4aad95ce337878ad38802ebf0daa3fde76abe3f65400c86bcbb1ec0b3ab883
//   retrieved   2026-08-14, byte-for-byte from agentskills' (now archived)
//               schemas/agent-plugins-1.0.0-plugin.schema.json (same digest),
//               which is where the provenance above was established.
//
// VENDORED, not fetched: the spec repo publishes no tags or releases, so a fetch
// would track whatever `main` says, and a pure-fs lint takes no network. JSON has
// no comments, so the provenance lives here and SCHEMA_SHA256 makes it an
// assertion: tampered bytes FAIL the run (a swapped schema is the one way this
// check could pass while asserting nothing; same posture as adam-agentskills').
const SCHEMA_FILE = path.join(__dirname, "fixtures", "agent-plugins-1.0.0-plugin.schema.json");
const SCHEMA_SHA256 = "0a4aad95ce337878ad38802ebf0daa3fde76abe3f65400c86bcbb1ec0b3ab883";

// The vendored schema, parsed, or a failed expectation: never other bytes.
function loadSchema() {
  expect(
    fs.existsSync(SCHEMA_FILE),
    `${rel(SCHEMA_FILE)} must exist — it is the contract the root manifest is validated against.`,
  ).toBe(true);
  const raw = fs.readFileSync(SCHEMA_FILE);
  expect(
    crypto.createHash("sha256").update(raw).digest("hex"),
    `${rel(SCHEMA_FILE)}: sha256 mismatch. The vendored schema was modified; re-fetch it from ` +
      `https://agent-plugins.org/schemas/1.0.0/plugin.schema.json and update SCHEMA_SHA256 only ` +
      `after reviewing the diff.`,
  ).toBe(SCHEMA_SHA256);
  return JSON.parse(raw.toString("utf8"));
}

// "a"/"an" for a derived schema type name ("must be an array").
const article = (type) => (/^[aeiou]/.test(type) ? "an" : "a");

// JSON-Schema's type name for a runtime value (arrays are not "object" here).
function jsonTypeOf(value) {
  if (Array.isArray(value)) return "array";
  if (value === null) return "null";
  return typeof value === "object" ? "object" : typeof value;
}

// EVERY problem `doc` has against the vendored schema (empty ⇒ conformant). No
// JSON-Schema library (a big supply-chain surface for a five-rule closed
// schema), but nothing is RETYPED: the `$schema` URI, required list, allowed
// top-level and `author` keys and declared types are READ OUT OF the schema,
// so a re-fetched schema moves this check with it. Only the ROOT manifest is
// validated: `.claude-plugin/plugin.json` is Claude Code's own format.
function agentPluginsProblems(doc, schema) {
  const problems = [];
  const props = (schema && schema.properties) || {};

  // Deriving "allowed keys" from `properties` is sound only while the schema is
  // CLOSED; if a re-fetch opens it, say so.
  if (schema.additionalProperties !== false) {
    problems.push(
      "vendored schema is no longer closed (additionalProperties !== false) — the allowed-key " +
        "derivation below is unsound against it; re-review the schema before trusting this check",
    );
    return problems;
  }

  for (const key of schema.required || []) {
    if (!Object.prototype.hasOwnProperty.call(doc, key)) problems.push(`missing required key '${key}'`);
  }

  // `$schema` is pinned by `const`; Codex rejects anything else outright
  // ("unsupported Agent Plugins schema"). An absent one is reported above.
  const pinned = props.$schema && props.$schema.const;
  if (Object.prototype.hasOwnProperty.call(doc, "$schema") && doc.$schema !== pinned) {
    problems.push(`'$schema' must be exactly ${JSON.stringify(pinned)}, got ${JSON.stringify(doc.$schema)}`);
  }

  for (const key of Object.keys(doc)) {
    if (!Object.prototype.hasOwnProperty.call(props, key)) {
      problems.push(
        `unknown top-level key '${key}' — the schema is closed (additionalProperties: false); ` +
          `client-specific data belongs under 'extensions', keyed by reverse domain`,
      );
    }
  }

  // Declared types, read off the schema (`keywords` and every scalar key).
  for (const [key, value] of Object.entries(doc)) {
    const declared = props[key] && props[key].type;
    if (typeof declared !== "string") continue;
    const actual = jsonTypeOf(value);
    if (actual !== declared) {
      problems.push(`'${key}' must be ${article(declared)} ${declared}, got ${actual}`);
      continue;
    }
    const itemType = declared === "array" && props[key].items && props[key].items.type;
    if (typeof itemType === "string") {
      value.forEach((item, i) => {
        if (jsonTypeOf(item) !== itemType) {
          problems.push(`'${key}[${i}]' must be ${article(itemType)} ${itemType}, got ${jsonTypeOf(item)}`);
        }
      });
    }
  }

  // `author` is a closed sub-object too (name/email/url only).
  const authorSchema = props.author || {};
  if (doc.author && jsonTypeOf(doc.author) === "object") {
    if (authorSchema.additionalProperties !== false) {
      problems.push("vendored schema's 'author' is no longer closed — its allowed-key derivation is unsound");
    } else {
      const allowed = Object.keys(authorSchema.properties || {});
      for (const key of Object.keys(doc.author)) {
        if (!allowed.includes(key)) {
          problems.push(`unknown 'author' key '${key}' — author is closed too (allowed: ${allowed.join(", ")})`);
        }
      }
    }
  }

  return problems;
}

const CONSUMER = !!process.env.SITE_ROOT;
const SKIP_REASON =
  "SITE_ROOT is set (CONSUMER lane) — the harness is copied to the SITE root there, so " +
  "`path.resolve(__dirname, '..')` is the consuming site, which ships no plugin manifests " +
  "and no skills/. This lint asserts the PLATFORM repo's own plugin shape and runs in " +
  "self-ci.yml's node-unit-lints lane.";

function rel(file) {
  return path.relative(PLUGIN_ROOT, file);
}

function loadManifest(file, client) {
  const label = `${rel(file)} (the ${client} manifest)`;
  expect(
    fs.existsSync(file),
    `${label} must exist — without it this repo is not a plugin root and the federated ` +
      `marketplace entry cannot resolve the bundle.`,
  ).toBe(true);

  let doc;
  let parseError = null;
  try {
    doc = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    parseError = err;
  }
  expect(parseError, `${label} must be valid JSON` + (parseError ? ` (got: ${parseError.message})` : "")).toBeNull();
  return { label, doc };
}

const bothManifests = () => [loadManifest(CLAUDE_MANIFEST, "Claude Code"), loadManifest(ROOT_MANIFEST, "Agent Plugins 1.0.0")];

// Every `skills/<name>/` directory, from the filesystem (never a hardcoded
// list), so a new or half-built skill is covered the moment it lands.
function skillDirs() {
  // No existsSync guard on purpose: an absent skills/ must throw ENOENT and
  // FAIL the run, never turn this file green on a bundle with no skills.
  const dirs = fs
    .readdirSync(SKILLS_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
  // A floor: with zero skills every per-skill assertion passes vacuously.
  expect(
    dirs.length,
    `${rel(SKILLS_DIR)} must hold at least one skill directory — an empty bundle would make ` +
      `every per-skill assertion in this file pass vacuously.`,
  ).toBeGreaterThan(0);
  return dirs;
}

// The leading `---`-fenced block of a SKILL.md, parsed by `yaml`. Which line
// is a fence is a lexical question, so a line scan answers only that.
function frontmatter(file) {
  const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
  if (lines[0].trim() !== "---") return { error: "must open with a `---` frontmatter fence on line 1" };
  const close = lines.findIndex((line, i) => i > 0 && line.trim() === "---");
  if (close === -1) return { error: "has no closing `---` frontmatter fence" };
  let doc;
  try {
    doc = YAML.parse(lines.slice(1, close).join("\n"));
  } catch (err) {
    return { error: `has frontmatter that is not valid YAML (${err.message})` };
  }
  if (doc === null || typeof doc !== "object" || Array.isArray(doc)) {
    return { error: "has frontmatter that does not parse as a YAML mapping" };
  }
  return { doc };
}

// One record per skill, { dir, label, error|null, doc|null }, so each per-skill
// test reports EVERY offender; a directory with NO SKILL.md is labeled as such.
function parsedSkills() {
  return skillDirs().map((dir) => {
    const file = path.join(SKILLS_DIR, dir, "SKILL.md");
    if (!fs.existsSync(file)) return { dir, label: `${dir}/`, error: "ships no SKILL.md", doc: null };
    const { doc, error } = frontmatter(file);
    return { dir, label: `${dir}/SKILL.md`, error: error || null, doc: doc || null };
  });
}

test.describe("plugin manifests: this repo is a publishable federated bundle", () => {
  test.skip(CONSUMER, SKIP_REASON);

  test("both manifests exist and are valid JSON", () => {
    bothManifests();
  });

  test(`both manifests name the bundle \`${BUNDLE_NAME}\` at the plugin root`, () => {
    const [claude, root] = bothManifests();
    for (const { label, doc } of [claude, root]) {
      expect(
        doc.name,
        `${label}: 'name' must be "${BUNDLE_NAME}" — it has to equal the marketplace entry's ` +
          `name in adam-agentskills, which is also the /${BUNDLE_NAME}:<skill> prefix editors type.`,
      ).toBe(BUNDLE_NAME);
    }

    // The entry names NO subdirectory, so `.claude-plugin/` and `skills/` must be
    // SIBLINGS at the repo root, or the bundle resolves with zero skills while
    // every JSON assertion passes. Read off the DISK deliberately: asserting
    // `path.dirname(path.dirname(CLAUDE_MANIFEST))` equals PLUGIN_ROOT is a
    // tautology (derived by path.join), and against a nested-skills fixture it
    // MASKED the two real checks below.
    for (const dir of [path.dirname(CLAUDE_MANIFEST), SKILLS_DIR]) {
      expect(
        fs.existsSync(dir) && fs.statSync(dir).isDirectory(),
        `${rel(dir)} must be a directory directly under the plugin root, alongside its ` +
          `sibling — the marketplace entry names no subdirectory path, so the manifest is ` +
          `read from <plugin-root>/.claude-plugin/ and skills are discovered by convention ` +
          `at <plugin-root>/skills/.`,
      ).toBe(true);
    }

    expect(
      String(root.doc.repository || ""),
      `${root.label}: 'repository' must name ${BUNDLE_REPO} — the marketplace source resolves ` +
        `the bundle from that repo, and a conformant client follows this field instead.`,
    ).toContain(BUNDLE_REPO);
  });

  test("the version is present in both manifests and the two agree", () => {
    const [claude, root] = bothManifests();
    for (const { label, doc } of [claude, root]) {
      expect(
        typeof doc.version === "string" && doc.version.length > 0,
        `${label}: 'version' must be a non-empty string — an absent version is the single ` +
          `warning that makes \`claude plugin validate --strict\` fail.`,
      ).toBe(true);
    }

    expect(
      root.doc.version,
      `'version' disagrees between the manifests — ${rel(ROOT_MANIFEST)} has ` +
        `"${root.doc.version}", ${rel(CLAUDE_MANIFEST)} has "${claude.doc.version}". Both ship; ` +
        `they describe ONE plugin, and whichever client reads the stale copy reports the wrong ` +
        `version forever. Bump them together.`,
    ).toBe(claude.doc.version);
  });

  test("the vendored schema is the reviewed one and the root manifest obeys it", () => {
    const schema = loadSchema();
    const root = loadManifest(ROOT_MANIFEST, "Agent Plugins 1.0.0");

    expect(
      agentPluginsProblems(root.doc, schema),
      `${root.label} must satisfy Agent Plugins 1.0.0. This is the check adam-agentskills' ` +
        `check_agent_plugins.py DELEGATES here — it prints "federated from ` +
        `${BUNDLE_REPO} — its Agent Plugins manifests are validated by that repo's own CI, ` +
        `not here", and structurally cannot reach this file. \`claude plugin validate\` does ` +
        `not cover it either: it never reads the root manifest at all.`,
    ).toEqual([]);
  });

  // SABOTAGE PROOF — one case per assertion in agentPluginsProblems(), each
  // mutating the REAL shipping manifest; every one ships GREEN without the
  // schema check. `category` + `defaultEnabled` are the two keys the
  // marketplace ENTRY carries (copy-paste is the likely mistake). Each case
  // asserts its SPECIFIC problem; the `extensions` control proves the
  // closed-key rule is not simply rejecting everything.
  test("the Agent Plugins check rejects each way the manifest can go wrong", () => {
    const schema = loadSchema();
    const base = loadManifest(ROOT_MANIFEST, "Agent Plugins 1.0.0").doc;
    // [name, mutation as top-level fields (undefined deletes), expected problem]
    const cases = [
      ["$schema deleted", { $schema: undefined }, /missing required key '\$schema'/],
      ["$schema pointing at a 2.0.0 path", { $schema: "https://agent-plugins.org/schemas/2.0.0/plugin.schema.json" }, /'\$schema' must be exactly/],
      ["marketplace-only 'category' copied in", { category: "development" }, /unknown top-level key 'category'/],
      ["marketplace-only 'defaultEnabled' copied in", { defaultEnabled: true }, /unknown top-level key 'defaultEnabled'/],
      ["a top-level 'skills' key (skills are discovered by convention)", { skills: ["admin-config-render"] }, /unknown top-level key 'skills'/],
      ["author.github (author is closed: name/email/url only)", { author: { ...base.author, github: "Adam-S-Daniel" } }, /unknown 'author' key 'github'/],
      ["keywords as a bare string instead of an array", { keywords: "jekyll" }, /'keywords' must be an array/],
      ["keywords holding a non-string element", { keywords: ["jekyll", 42] }, /'keywords\[1\]' must be a string/],
    ].map(([name, fields, match]) => ({ name, fields, match }));

    const misses = [];
    for (const c of cases) {
      const doc = JSON.parse(JSON.stringify(base));
      for (const [k, v] of Object.entries(c.fields)) {
        if (v === undefined) delete doc[k];
        else doc[k] = v;
      }
      const problems = agentPluginsProblems(doc, schema);
      if (!problems.some((p) => c.match.test(p))) {
        misses.push(
          `${c.name}: expected a problem matching ${c.match}, got ` +
            `[${problems.join(" | ") || "NO PROBLEMS AT ALL"}]`,
        );
      }
    }
    expect(
      misses,
      `each sabotage case must be REJECTED by agentPluginsProblems(). A miss means the check ` +
        `has regressed toward a green assertion that asserts nothing — which is the exact hole ` +
        `this file was added to close.`,
    ).toEqual([]);

    // The control: `extensions` IS in the schema, so adding one must stay clean.
    const withExtensions = JSON.parse(JSON.stringify(base));
    withExtensions.extensions = { "ai.anthropic.claude-code": { note: "allowed by the schema" } };
    expect(
      agentPluginsProblems(withExtensions, schema),
      `'extensions' is schema-allowed — rejecting it would mean the allowed-key set is being ` +
        `invented here rather than derived from the vendored schema.`,
    ).toEqual([]);
  });

  test("every skill's frontmatter parses as YAML and its `name` matches its directory", () => {
    const offenders = [];
    for (const { dir, label, error, doc } of parsedSkills()) {
      if (error) {
        offenders.push(`${label} ${error}`);
        continue;
      }
      if (doc.name !== dir) {
        offenders.push(`${label} declares name: ${JSON.stringify(doc.name)} (expected "${dir}")`);
      }
    }
    expect(
      offenders,
      `every skills/<name>/SKILL.md must carry YAML frontmatter whose 'name' equals its ` +
        `DIRECTORY basename. The directory basename is what keys the marketplace upload and ` +
        `the /${BUNDLE_NAME}:<skill> invocation, so a disagreeing frontmatter name ships a ` +
        `skill nobody can invoke under the name they see:\n  ${offenders.join("\n  ")}`,
    ).toEqual([]);
  });

  test(`every skill description is a non-empty string within ${DESCRIPTION_MAX} characters`, () => {
    const offenders = [];
    for (const { label, error, doc } of parsedSkills()) {
      if (error) {
        offenders.push(`${label} ${error}`);
        continue;
      }
      // Require the string before measuring it: "" passes any length check.
      if (typeof doc.description !== "string" || doc.description.length === 0) {
        offenders.push(`${label} has no non-empty 'description'`);
        continue;
      }
      if (doc.description.length > DESCRIPTION_MAX) {
        offenders.push(`${label} description is ${doc.description.length} chars (${doc.description.length - DESCRIPTION_MAX} over)`);
      }
    }
    expect(
      offenders,
      `Agent Skills caps a skill's frontmatter 'description' at ${DESCRIPTION_MAX} characters; ` +
        `past it the skill is rejected on upload. Note the description is measured AFTER YAML ` +
        `parsing, so a folded (\`>-\`) block scalar counts its resolved text, not its source ` +
        `lines:\n  ${offenders.join("\n  ")}`,
    ).toEqual([]);
  });
});

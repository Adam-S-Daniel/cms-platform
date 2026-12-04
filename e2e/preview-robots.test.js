// @lane: local — PURE-FS lint: every preview upload serves scripts/preview-robots.txt
/*
 * A preview host must not hand its copy to AI and training crawlers, and must
 * stay out of search results. Each preview is a Jekyll build of the site, and
 * the site's own robots.txt is written for production (it names the
 * production sitemap). Before this lint,
 * https://preview-pr611.jodidaniel.com/robots.txt served exactly that file.
 *
 * Two mechanisms, each for what it can do (owner's request, 2026-12-02):
 *   - the PreviewDistribution Function's `X-Robots-Tag: noindex, nofollow`
 *     header keeps previews out of search. A crawler sees it only if it may
 *     fetch the page, so search crawlers must NOT be disallowed: a blanket
 *     `Disallow: /` would let a linked preview URL be listed bare;
 *   - scripts/preview-robots.txt turns away the named AI and training
 *     crawlers, which follow robots.txt but read noindex as a search rule.
 *
 * The rule, per job: every `aws s3 sync` of a site build (`_site*`) into the
 * preview bucket is preceded, in the same job, by a step that copies
 * `.cms-platform/scripts/preview-robots.txt` over that build's robots.txt,
 * and the sync uploads it uncacheable and does not exclude it. The production
 * deploy job writes no robots.txt: production keeps the site's own file.
 *
 * The crawler list lives in scripts/preview-robots.txt alone; this test reads
 * it from there. Structure comes from the `yaml` parser
 * (workflow-yaml-utils.js); the shell inside each `run:` is split into words
 * with comment lines and continuations handled, so a comment that MENTIONS
 * the command satisfies nothing.
 */
const fs = require("node:fs");
const path = require("node:path");
const { test, expect } = require("./base");
const {
  readWorkflow,
  parseYaml,
  awsCommands,
  flagValues,
  isUncacheable,
} = require("./workflow-yaml-utils");

const ROBOTS_FILE = path.resolve(__dirname, "..", "scripts", "preview-robots.txt");
const ROBOTS_SRC = ".cms-platform/scripts/preview-robots.txt";
const PREVIEW_DEST = "s3://${PREVIEW_BUCKET}/";

// The crawlers the owner named; the file may add more, never drop one.
const REQUIRED_BLOCKED = [
  "GPTBot", "OAI-SearchBot", "ClaudeBot", "anthropic-ai", "Claude-Web",
  "Claude-SearchBot", "CCBot", "Google-Extended", "Applebot-Extended", "PerplexityBot", "Bytespider",
  "meta-externalagent", "Amazonbot", "cohere-ai",
];
// Search crawlers that must be able to fetch a preview to see its noindex.
const SEARCH_CRAWLERS = ["Googlebot", "Bingbot", "DuckDuckBot", "Applebot", "YandexBot"];
// Fetchers a person triggers by asking an assistant to read a URL. They are
// not training crawlers, and a preview exists to be read, so the file must not
// turn them away ("read this preview" would be refused).
const PERSON_TRIGGERED = ["ChatGPT-User", "Claude-User"];

// robots.txt → [{ agents: [...], rules: [{ field, value }] }], per RFC 9309:
// consecutive user-agent lines open one group, rules follow.
function parseRobots(text) {
  const groups = [];
  let current = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    if (!line) continue;
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) throw new Error(`unparseable robots.txt line: ${raw}`);
    const field = m[1].toLowerCase();
    const value = m[2].trim();
    if (field === "user-agent") {
      if (!lastWasAgent) groups.push((current = { agents: [], rules: [] }));
      current.agents.push(value);
      lastWasAgent = true;
    } else {
      if (!current) throw new Error(`rule before any user-agent: ${raw}`);
      current.rules.push({ field, value });
      lastWasAgent = false;
    }
  }
  return groups;
}

// The group a crawler obeys (RFC 9309: the most specific matching
// product token, else `*`).
function groupFor(groups, agent) {
  const named = groups.find((g) => g.agents.some((a) => a.toLowerCase() === agent.toLowerCase()));
  return named || groups.find((g) => g.agents.includes("*"));
}
const blocksAll = (g) => g && g.rules.some((r) => r.field === "disallow" && r.value === "/");
const allowsAll = (g) =>
  g && !g.rules.some((r) => r.field === "disallow" && r.value !== "") &&
  g.rules.some((r) => r.field === "allow" && r.value === "/");

// Shell words of every non-comment line of a run script (lexical, like
// awsCommands, which keeps only `aws` lines).
function shellLines(script) {
  const joined = String(script || "").replace(/\\\r?\n/g, " ");
  return joined
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"))
    .map((l) => (l.match(/"[^"]*"|'[^']*'|\S+/g) || []).map((w) => w.replace(/^(["'])(.*)\1$/, "$2")));
}

const norm = (p) => String(p).replace(/^\.\//, "").replace(/\/+$/, "");

// Does `step` copy the platform's preview robots.txt over `<dir>/robots.txt`?
function copiesPreviewRobots(step, dir) {
  return shellLines(step && step.run).some(
    (w) => w.length === 3 && w[0] === "cp" && norm(w[1]) === ROBOTS_SRC &&
      norm(w[2]) === `${norm(dir)}/robots.txt`,
  );
}

// { problems, destinations } for a workflow's text.
function audit(text) {
  const root = parseYaml(text) || {};
  const problems = [];
  const destinations = [];
  for (const [jobName, job] of Object.entries(root.jobs || {})) {
    const steps = (job && job.steps) || [];
    steps.forEach((step, index) => {
      for (const words of awsCommands(step && step.run)) {
        if (words[1] !== "s3" || words[2] !== "sync") continue;
        const src = words[3] || "";
        const dest = words[4] || "";
        if (!/^_site/.test(norm(src)) || !dest.startsWith(PREVIEW_DEST)) continue;
        destinations.push(dest);
        const label = `${jobName} / ${step.name || `step ${index}`}`;
        const target = `${norm(src)}/robots.txt`;
        // The LAST earlier copy counts, and it must run whenever the sync
        // does: no `if:` of its own, or the very same `if:` as the sync.
        let writer = -1;
        steps.slice(0, index).forEach((s, i) => {
          if (copiesPreviewRobots(s, src)) writer = i;
        });
        if (writer === -1) {
          problems.push(`${label}: no earlier step copies ${ROBOTS_SRC} to ${target}`);
        } else {
          const cond = steps[writer].if;
          if (cond !== undefined && cond !== step.if) {
            problems.push(`${label}: the robots.txt copy runs under its own if: (${cond})`);
          }
          // The copy's source is the platform checkout, so that checkout must
          // come first and run whenever the copy does.
          const checkout = steps.slice(0, writer).some(
            (s) => /^actions\/checkout@/.test(String(s.uses || "")) &&
              s.with && norm(s.with.path || "") === ".cms-platform" &&
              (s.if === undefined || s.if === cond),
          );
          if (!checkout) {
            problems.push(`${label}: no unconditional .cms-platform checkout precedes the robots.txt copy`);
          }
          // Nothing between the copy and the sync may write robots.txt again.
          steps.slice(writer + 1, index + 1).forEach((s) => {
            if (shellLines(s.run).some((w) => w.slice(1).some((x) => norm(x) === target))) {
              problems.push(`${label}: step "${s.name}" touches ${target} after the copy`);
            }
          });
        }
        if (!flagValues(words, "--cache-control").some(isUncacheable)) {
          problems.push(`${label}: the preview sync is not uploaded no-cache`);
        }
        if (flagValues(words, "--exclude").some((e) => /robots/.test(e))) {
          problems.push(`${label}: the preview sync excludes robots.txt`);
        }
      }
    });
  }
  return { problems, destinations };
}

test.describe("scripts/preview-robots.txt: AI crawlers out, search crawlers in", () => {
  const text = fs.readFileSync(ROBOTS_FILE, "utf8");
  const groups = parseRobots(text);

  test("every named AI or training crawler is disallowed everywhere", () => {
    for (const bot of REQUIRED_BLOCKED) {
      const g = groupFor(groups, bot);
      expect(g && g.agents.includes("*") ? null : g, `${bot} needs its own group`).toBeTruthy();
      expect(blocksAll(g), `${bot} must get Disallow: /`).toBe(true);
    }
  });

  test("every other crawler may fetch, so it can see the noindex header", () => {
    const star = groups.find((g) => g.agents.includes("*"));
    expect(allowsAll(star)).toBe(true);
    for (const bot of SEARCH_CRAWLERS) {
      expect(allowsAll(groupFor(groups, bot)), `${bot} must be allowed`).toBe(true);
    }
  });

  test("a fetch a person asks an assistant to make is allowed", () => {
    for (const bot of PERSON_TRIGGERED) {
      expect(allowsAll(groupFor(groups, bot)), `${bot} must be allowed`).toBe(true);
    }
  });

  test("it names no sitemap and ends with a newline", () => {
    expect(text).not.toMatch(/^\s*sitemap\s*:/im);
    expect(text.endsWith("\n")).toBe(true);
  });

  test("the parser rejects a blanket Disallow for `*` (negative control)", () => {
    const bad = parseRobots("User-agent: *\nDisallow: /\n");
    expect(allowsAll(groupFor(bad, "Googlebot"))).toBe(false);
  });
});

test.describe("every preview upload serves it; production keeps its own", () => {
  test("deploy-preview.yml: the pr-<N> and cms-<slug> uploads both carry it", () => {
    const { problems, destinations } = audit(readWorkflow("deploy-preview.yml"));
    expect(problems).toEqual([]);
    expect(destinations.sort()).toEqual([
      "s3://${PREVIEW_BUCKET}/cms-${SLUG}/",
      "s3://${PREVIEW_BUCKET}/pr-${PR_NUMBER}/",
    ]);
  });

  test("deploy-production.yml: the launch preview upload carries it", () => {
    const { problems, destinations } = audit(readWorkflow("deploy-production.yml"));
    expect(problems).toEqual([]);
    expect(destinations).toEqual(["s3://${PREVIEW_BUCKET}/cms-${PREVIEW_SLUG}/"]);
  });

  test("deploy-production.yml: the production deploy job leaves robots.txt alone", () => {
    const job = parseYaml(readWorkflow("deploy-production.yml")).jobs.deploy;
    const touches = job.steps.filter((s) =>
      shellLines(s.run).some((w) => w.some((x) => /robots\.txt$/.test(x))),
    );
    expect(touches.map((s) => s.name)).toEqual([]);
  });

  const workflow = (steps) => ["jobs:", "  p:", "    steps:", ...steps].join("\n");
  const SYNC = [
    "      - name: Sync",
    "        run: |",
    '          aws s3 sync ./_site_preview "s3://${PREVIEW_BUCKET}/pr-${PR_NUMBER}/" \\',
    '            --delete --cache-control "no-cache, must-revalidate"',
  ];
  const PLATFORM = [
    "      - name: Platform",
    "        uses: actions/checkout@0000000000000000000000000000000000000000",
    "        with:",
    "          path: .cms-platform",
  ];
  const COPY = (src = `./${ROBOTS_SRC}`, target = "./_site_preview/robots.txt") => [
    ...PLATFORM,
    "      - name: Robots",
    `        run: cp ${src} ${target}`,
  ];

  test("the detector accepts the fixed shape", () => {
    expect(audit(workflow([...COPY(), ...SYNC])).problems).toEqual([]);
  });

  test("the detector rejects a missing, late, wrong-source or misdirected copy", () => {
    expect(audit(workflow(SYNC)).problems).toHaveLength(1);
    expect(audit(workflow([...SYNC, ...COPY()])).problems).toHaveLength(1);
    expect(audit(workflow([...COPY("./robots.txt"), ...SYNC])).problems).toHaveLength(1);
    expect(audit(workflow([...COPY(undefined, "./_site/robots.txt"), ...SYNC])).problems).toHaveLength(1);
  });

  test("the detector rejects a conditional copy and a later overwrite", () => {
    const conditional = [...PLATFORM, "      - name: Robots", "        if: env.X == '1'", `        run: cp ./${ROBOTS_SRC} ./_site_preview/robots.txt`];
    expect(audit(workflow([...conditional, ...SYNC])).problems).toHaveLength(1);
    const overwrite = ["      - name: Clobber", "        run: cp robots.txt ./_site_preview/robots.txt"];
    expect(audit(workflow([...COPY(), ...overwrite, ...SYNC])).problems).toHaveLength(1);
  });

  test("the detector rejects a copy with no platform checkout, or a conditional one", () => {
    const bare = ["      - name: Robots", `        run: cp ./${ROBOTS_SRC} ./_site_preview/robots.txt`];
    expect(audit(workflow([...bare, ...SYNC])).problems).toHaveLength(1);
    const gated = [PLATFORM[0], "        if: inputs.media_archive_bucket != ''", ...PLATFORM.slice(1), ...bare];
    expect(audit(workflow([...gated, ...SYNC])).problems).toHaveLength(1);
  });

  test("the detector ignores a comment that only mentions the copy", () => {
    const commented = [
      ...PLATFORM,
      "      - name: Robots",
      "        run: |",
      `          # cp ./${ROBOTS_SRC} ./_site_preview/robots.txt`,
      "          true",
    ];
    expect(audit(workflow([...commented, ...SYNC])).problems).toHaveLength(1);
  });

  test("the detector rejects a cacheable preview upload", () => {
    const cached = SYNC.map((l) => l.replace("no-cache, must-revalidate", "public, max-age=86400"));
    expect(audit(workflow([...COPY(), ...cached])).problems).toHaveLength(1);
  });
});

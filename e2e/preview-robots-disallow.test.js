// @lane: local — PURE-FS lint: every preview upload serves a disallow-all robots.txt
/*
 * A preview host must never invite a crawler in. Each preview is a Jekyll
 * build of the site, and the site's own robots.txt is written for production:
 * it allows everything and names the production sitemap. Before this lint,
 * https://preview-pr611.jodidaniel.com/robots.txt served exactly that file.
 * The PreviewDistribution Function's `X-Robots-Tag: noindex, nofollow` header
 * keeps preview pages out of the index; this keeps crawlers from fetching
 * them at all (owner's request, 2026-12-02).
 *
 * The rule, per job: every `aws s3 sync` of a site build (`_site*`) into the
 * preview bucket is preceded, in the same job, by a step that writes the
 * build's robots.txt from an `env:` value that is EXACTLY the disallow-all
 * file, and the sync uploads it uncacheable and does not exclude it. The
 * production deploy job, by contrast, writes no robots.txt: production keeps
 * the site's own file.
 *
 * Structure comes from the `yaml` parser (workflow-yaml-utils.js); the shell
 * inside each `run:` is split into words with comment lines and continuations
 * handled, so a comment that MENTIONS the command satisfies nothing.
 */
const { test, expect } = require("./base");
const {
  readWorkflow,
  parseYaml,
  awsCommands,
  flagValues,
  isUncacheable,
} = require("./workflow-yaml-utils");

const ROBOTS = "User-agent: *\nDisallow: /\n";
const PREVIEW_DEST = "s3://${PREVIEW_BUCKET}/";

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

const norm = (dir) => String(dir).replace(/^\.\//, "").replace(/\/+$/, "");

// Does `step` write `<dir>/robots.txt` from an env value equal to ROBOTS?
function writesDisallowRobots(step, dir) {
  const env = (step && step.env) || {};
  const names = Object.keys(env).filter((k) => env[k] === ROBOTS);
  return shellLines(step && step.run).some(
    (w) =>
      w.length === 5 &&
      w[0] === "printf" &&
      w[1] === "%s" &&
      names.some((n) => w[2] === `$${n}` || w[2] === `\${${n}}`) &&
      w[3] === ">" &&
      norm(w[4]) === `${norm(dir)}/robots.txt`,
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
        if (!steps.slice(0, index).some((s) => writesDisallowRobots(s, src))) {
          problems.push(`${label}: no earlier step writes the disallow-all ${norm(src)}/robots.txt`);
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

test.describe("previews serve a disallow-all robots.txt; production keeps its own", () => {
  test("deploy-preview.yml: the pr-<N> and cms-<slug> uploads both carry it", () => {
    const { problems, destinations } = audit(readWorkflow("deploy-preview.yml"));
    expect(problems).toEqual([]);
    expect(destinations.sort()).toEqual([
      "s3://${PREVIEW_BUCKET}/cms-${SLUG}/",
      "s3://${PREVIEW_BUCKET}/pr-${PR_NUMBER}/",
    ]);
  });

  test("deploy-production.yml: the ungated sign-off upload carries it", () => {
    const { problems, destinations } = audit(readWorkflow("deploy-production.yml"));
    expect(problems).toEqual([]);
    expect(destinations).toEqual(["s3://${PREVIEW_BUCKET}/cms-${PREVIEW_SLUG}/"]);
  });

  test("deploy-production.yml: the production deploy job leaves robots.txt alone", () => {
    const job = parseYaml(readWorkflow("deploy-production.yml")).jobs.deploy;
    const touches = job.steps.filter(
      (s) =>
        Object.values(s.env || {}).includes(ROBOTS) ||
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
  const WRITE = (value, target = "./_site_preview/robots.txt") => [
    "      - name: Robots",
    "        env:",
    `          PREVIEW_ROBOTS_TXT: ${JSON.stringify(value)}`,
    `        run: printf '%s' "$PREVIEW_ROBOTS_TXT" > ${target}`,
  ];

  test("the detector accepts the fixed shape", () => {
    expect(audit(workflow([...WRITE(ROBOTS), ...SYNC])).problems).toEqual([]);
  });

  test("the detector rejects a missing, late, wrong or misdirected robots.txt", () => {
    expect(audit(workflow(SYNC)).problems).toHaveLength(1);
    expect(audit(workflow([...SYNC, ...WRITE(ROBOTS)])).problems).toHaveLength(1);
    expect(audit(workflow([...WRITE("User-agent: *\nAllow: /\n"), ...SYNC])).problems).toHaveLength(1);
    expect(audit(workflow([...WRITE(ROBOTS, "./_site/robots.txt"), ...SYNC])).problems).toHaveLength(1);
  });

  test("the detector ignores a comment that only mentions the write", () => {
    const commented = [
      "      - name: Robots",
      "        env:",
      `          PREVIEW_ROBOTS_TXT: ${JSON.stringify(ROBOTS)}`,
      "        run: |",
      `          # printf '%s' "$PREVIEW_ROBOTS_TXT" > ./_site_preview/robots.txt`,
      "          true",
    ];
    expect(audit(workflow([...commented, ...SYNC])).problems).toHaveLength(1);
  });

  test("the detector rejects a cacheable preview upload", () => {
    const cached = SYNC.map((l) => l.replace("no-cache, must-revalidate", "public, max-age=86400"));
    expect(audit(workflow([...WRITE(ROBOTS), ...cached])).problems).toHaveLength(1);
  });
});

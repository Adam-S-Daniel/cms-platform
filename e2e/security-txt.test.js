// @lane: local — pure-fs + in-process: runs scripts/check-security-txt.js
// against canned responses through an injected fetch (no network), and parses
// the canary-prod.yml and deploy-production.yml reusables. No browser, no build.
//
// /.well-known/security.txt (RFC 9116): the theme writes it with
// Expires = build date + 180 days (theme/spec/security_txt_test.rb covers the
// writer). This file proves the other half:
//   - the daily canary's check passes a valid file and fails, with a reason,
//     a missing file, the wrong content type, a non-GitHub contact, a bad or
//     missing Expires, and an Expires under 60 days away;
//   - no redirect is followed, no credentials are sent, and the body is never
//     read past its cap or printed;
//   - a site that opted out (`cms.security_txt: false`) is skipped;
//   - canary-prod.yml runs the check even when the Playwright probe failed,
//     and files the issue when only the check failed;
//   - deploy-production.yml re-uploads the file as text/plain; charset=utf-8
//     before the CloudFront invalidation.
//
// PLATFORM-INTERNAL, registered in PLATFORM_META_SPECS: it reads scripts/ and
// this repo's workflow definitions, which a consumer does not ship.
const path = require("node:path");
const { test, expect } = require("./base");
const { readWorkflow, parseYaml } = require("./workflow-yaml-utils");

const REPO_ROOT = path.resolve(__dirname, "..");
const { evaluate, parseUrl, main, WARN_DAYS, MAX_BODY_BYTES } = require(
  path.join(REPO_ROOT, "scripts", "check-security-txt.js"),
);

const NOW = new Date("2026-12-18T12:00:00Z");
const CONTACT = "https://github.com/owner/site/security/advisories/new";
const SENTINEL = "BODY-SENTINEL-must-not-be-printed";
const fileWith = ({ contact = CONTACT, expires = "2027-06-16T00:00:00Z" } = {}) =>
  [
    `# ${SENTINEL}`,
    contact === null ? null : `Contact: ${contact}`,
    expires === null ? null : `Expires: ${expires}`,
    "Preferred-Languages: en",
    "Canonical: https://example.com/.well-known/security.txt",
    "",
  ]
    .filter((l) => l !== null)
    .join("\n");
const TEXT = "text/plain; charset=utf-8";

async function run(response, { url = "https://example.com", config = null } = {}) {
  const calls = [];
  const lines = [];
  const fetch = async (target, init) => {
    calls.push({ target, init });
    return typeof response === "function" ? response() : response;
  };
  const argv = ["--url", url];
  if (config !== null) argv.push("--site-config", "/site/_config.yml");
  const code = await main(argv, {
    fetch,
    now: NOW,
    log: (l) => lines.push(l),
    readFile: () => config,
  });
  return { code, output: lines.join("\n"), calls };
}

test.describe("check-security-txt: evaluate", () => {
  const ok = (over = {}) => evaluate({ status: 200, contentType: TEXT, body: fileWith(), now: NOW, ...over });

  test("a valid, fresh file has no problems", () => {
    const r = ok();
    expect(r.problems).toEqual([]);
    expect(r.daysLeft).toBe(179);
  });

  test("each defect is reported", () => {
    expect(ok({ status: 404 }).problems).toEqual(["expected HTTP 200, got 404"]);
    expect(ok({ contentType: "text/plain" }).problems.join()).toContain("charset=utf-8");
    expect(ok({ contentType: "text/html; charset=utf-8" }).problems.join()).toContain("text/plain");
    expect(ok({ body: fileWith({ contact: null }) }).problems).toContain("no Contact field");
    expect(ok({ body: fileWith({ contact: "mailto:someone@example.com" }) }).problems.join()).toContain(
      "GitHub private vulnerability reporting",
    );
    expect(ok({ body: fileWith({ expires: null }) }).problems.join()).toContain("exactly one Expires");
    expect(ok({ body: fileWith({ expires: "next June" }) }).problems.join()).toContain("RFC 3339");
  });

  test("the warning starts WARN_DAYS before Expires and stays red after it passes", () => {
    const at = (days) => new Date(NOW.getTime() + days * 86400000).toISOString().replace(/\.\d+Z$/, "Z");
    expect(ok({ body: fileWith({ expires: at(WARN_DAYS) }) }).problems).toEqual([]);
    expect(ok({ body: fileWith({ expires: at(WARN_DAYS - 1) }) }).problems.join()).toContain("deploy-production");
    expect(ok({ body: fileWith({ expires: at(-3) }) }).problems.join()).toContain("passed 3 day(s) ago");
    expect(WARN_DAYS).toBeLessThan(180);
  });

  test("only a plain https origin is accepted", () => {
    expect(parseUrl("https://example.com")).toBe("https://example.com");
    expect(parseUrl("https://example.com/")).toBe("https://example.com");
    for (const bad of ["http://example.com", "https://u:p@example.com", "https://example.com/x", "https://example.com/?a=1", "", "nope"]) {
      expect(parseUrl(bad), bad).toBeNull();
    }
  });
});

test.describe("check-security-txt: main", () => {
  test("ok: one GET of the apex path, no redirect, no credentials", async () => {
    const r = await run(new Response(fileWith(), { status: 200, headers: { "content-type": TEXT } }));
    expect(r.code).toBe(0);
    expect(r.output).toMatch(/^security\.txt: ok at https:\/\/example\.com\/\.well-known\/security\.txt/);
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0].target).toBe("https://example.com/.well-known/security.txt");
    expect(r.calls[0].init).toMatchObject({ redirect: "manual", credentials: "omit" });
    expect(r.output).not.toContain(SENTINEL);
  });

  test("a redirect is a failure, not followed", async () => {
    const r = await run(new Response(null, { status: 302, headers: { location: "https://elsewhere.example.net/" } }));
    expect(r.code).toBe(1);
    expect(r.output).toContain("expected HTTP 200, got 302");
    expect(r.output).not.toContain("elsewhere");
  });

  test("an oversized body is refused without printing it", async () => {
    const big = `${SENTINEL}\n`.repeat(Math.ceil((MAX_BODY_BYTES * 2) / SENTINEL.length));
    const r = await run(new Response(big, { status: 200, headers: { "content-type": TEXT } }));
    expect(r.code).toBe(1);
    expect(r.output).not.toContain(SENTINEL);
  });

  test("a network error fails with no detail from the error message", async () => {
    const r = await run(() => {
      throw new TypeError(`fetch failed ${SENTINEL}`);
    });
    expect(r.code).toBe(1);
    expect(r.output).toContain("could not read");
    expect(r.output).not.toContain(SENTINEL);
  });

  test("a site that opted out is skipped without a request", async () => {
    const r = await run(new Response("", { status: 404 }), { config: "cms:\n  security_txt: false\n" });
    expect(r.code).toBe(0);
    expect(r.output).toContain("skipped");
    expect(r.calls).toHaveLength(0);
  });

  test("a site config without the opt-out is checked", async () => {
    const r = await run(new Response("", { status: 404 }), { config: "cms:\n  repository: owner/site\n" });
    expect(r.code).toBe(1);
    expect(r.calls).toHaveLength(1);
  });

  test("a bad --url fails before any request", async () => {
    const r = await run(new Response(fileWith(), { status: 200, headers: { "content-type": TEXT } }), {
      url: "http://example.com",
    });
    expect(r.code).toBe(1);
    expect(r.calls).toHaveLength(0);
  });
});

test.describe("security.txt: workflow wiring", () => {
  test("canary-prod runs the check after the probe, whatever the probe did, and files the issue on it", () => {
    const wf = parseYaml(readWorkflow("canary-prod.yml"));
    const steps = wf.jobs.probe.steps;
    const probeIdx = steps.findIndex((s) => s.id === "probe");
    const checkIdx = steps.findIndex((s) => s.id === "security_txt");
    expect(checkIdx).toBeGreaterThan(probeIdx);
    const check = steps[checkIdx];
    expect(check.if).toBe("${{ !cancelled() }}");
    expect(check.run).toContain("node .cms-platform/scripts/check-security-txt.js");
    expect(check.run).toContain('--url "$PROD_URL"');
    expect(check.run).not.toContain("${{");
    expect(check.env.PROD_URL).toBe("${{ inputs.prod_url }}");
    const issue = steps.find((s) => s.name === "Open issue on canary failure");
    expect(issue.if).toContain("steps.security_txt.outcome == 'failure'");
    expect(issue.if).toContain("steps.probe.outcome == 'failure'");
  });

  test("deploy-production uploads the file as UTF-8 text before invalidating", () => {
    const wf = parseYaml(readWorkflow("deploy-production.yml"));
    const jobs = Object.values(wf.jobs);
    const job = jobs.find((j) => (j.steps || []).some((s) => s.name === "Upload security.txt as UTF-8 text"));
    expect(job).toBeTruthy();
    const names = job.steps.map((s) => s.name);
    const upload = job.steps[names.indexOf("Upload security.txt as UTF-8 text")];
    expect(upload.run).toContain('--content-type "text/plain; charset=utf-8"');
    expect(upload.run).toContain('"s3://${PRODUCTION_BUCKET}/.well-known/security.txt"');
    expect(names.indexOf("Upload security.txt as UTF-8 text")).toBeGreaterThan(names.indexOf("Sync to S3"));
    expect(names.indexOf("Invalidate CloudFront cache")).toBeGreaterThan(
      names.indexOf("Upload security.txt as UTF-8 text"),
    );
  });
});

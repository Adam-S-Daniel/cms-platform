// @lane: local — pure-Node: parses publish-scheduled-posts.yml, the
// examples/site caller and the bootstrap template with the real `yaml` parser.
//
// Locks the security shape of automatic PDF capture (cms-platform#1192,
// docs/MEDIA-ARCHIVE.md "Automatic capture"):
//
//   1. Only the pdf-archive job may mint an OIDC token, and it is inert
//      without both the site's `cms.pdf_archive` block and the role secret.
//   2. Its PR is a Decap-shaped `cms/<collection>/pdf-archive-<run>` branch,
//      at most one in flight, labeled for auto-merge, as past-events does.
//   3. The bootstrap stack's capture role trusts ONLY runs on refs/heads/main,
//      may only PutObject under media-pdfs/, and is denied any put without
//      If-None-Match, so it can never overwrite or read a capture.
//   4. The deploy role's archive grant stays read-only (also locked by
//      media-archive-publish-gate.test.js).
//
// Platform-internal (reads the platform's workflow DEFINITIONS and infra), so
// it is registered in PLATFORM_META_SPECS.
const fs = require("node:fs");
const path = require("node:path");
const YAML = require("yaml");
const { test, expect } = require("./base");
const { loadWorkflow, parseYaml } = require("./workflow-yaml-utils");

const REPO_ROOT = path.resolve(__dirname, "..");
const TEMPLATE = path.join(REPO_ROOT, "infrastructure", "bootstrap", "template.yaml");
const CALLER = path.join(REPO_ROOT, "examples", "site", ".github", "workflows", "publish-scheduled-posts.yml");
const WF = "publish-scheduled-posts.yml";
const SECRET = "MEDIA_ARCHIVE_CAPTURE_ROLE_ARN";

function job() {
  return loadWorkflow(WF).jobs["pdf-archive"];
}

function step(name) {
  return (job().steps || []).find((s) => (s.name || "") === name);
}

// CloudFormation short-form tags (`!Sub`, `!If`, ...) as their long form.
function toCfn(node) {
  let value;
  if (YAML.isMap(node)) {
    value = {};
    for (const pair of node.items) value[String(pair.key.value)] = toCfn(pair.value);
  } else if (YAML.isSeq(node)) {
    value = node.items.map(toCfn);
  } else if (YAML.isScalar(node)) {
    value = node.value;
  } else {
    value = node == null ? null : node;
  }
  if (node && typeof node.tag === "string" && node.tag.startsWith("!")) {
    const name = node.tag.slice(1);
    if (name === "GetAtt" && typeof value === "string") value = value.split(".");
    return { [name === "Ref" ? "Ref" : `Fn::${name}`]: value };
  }
  return value;
}

function template() {
  const doc = YAML.parseDocument(fs.readFileSync(TEMPLATE, "utf8"), { logLevel: "silent" });
  expect(doc.errors, "template.yaml must parse").toEqual([]);
  return toCfn(doc.contents);
}

test.describe("the pdf-archive job", () => {
  test("declares the role secret on workflow_call", () => {
    const secrets = loadWorkflow(WF).on.workflow_call.secrets || {};
    expect(Object.keys(secrets)).toContain(SECRET);
    expect(secrets[SECRET].required).toBe(false);
  });

  test("is the only job that may mint an OIDC token or write issues", () => {
    const doc = loadWorkflow(WF);
    expect(doc.permissions).toEqual({ contents: "read" });
    for (const [name, j] of Object.entries(doc.jobs)) {
      const perms = j.permissions || {};
      if (name === "pdf-archive") {
        expect(perms).toEqual({ contents: "read", "id-token": "write", issues: "write" });
      } else {
        expect(perms["id-token"], `${name} must not request id-token`).toBeUndefined();
        expect(perms.issues, `${name} must not request issues`).toBeUndefined();
      }
    }
  });

  test("is inert without the settings block or the role secret", () => {
    const steps = job().steps || [];
    const at = steps.findIndex((s) => s.name === "Read the PDF copy settings");
    const settings = steps[at];
    expect(settings.env.HAS_ROLE).toBe(`\${{ secrets.${SECRET} != '' }}`);
    expect(settings.run).toContain("media_archive_capture settings");
    expect(settings.run).toContain('echo "enabled=false" >> "$GITHUB_OUTPUT"');
    const gated = steps.slice(at + 1);
    expect(gated.length).toBeGreaterThan(5);
    for (const s of gated) {
      expect(String(s.if || ""), `step "${s.name}" must be gated`).toMatch(
        /steps\.settings\.outputs\.enabled == 'true'|steps\.check\.(outputs|outcome)/,
      );
    }
  });

  test("assumes the capture role only in the capture step's job, after the PAT check", () => {
    const names = (job().steps || []).map((s) => s.name);
    const aws = step("Configure AWS credentials (capture role)");
    expect(aws.with["role-to-assume"]).toBe(`\${{ secrets.${SECRET} }}`);
    expect(aws.with["aws-region"]).toBe("${{ steps.settings.outputs.region }}");
    expect(names.indexOf("Fail loud when CMS_E2E_PAT is missing (no degraded mode)"))
      .toBeLessThan(names.indexOf("Configure AWS credentials (capture role)"));
    expect(names.indexOf("Configure AWS credentials (capture role)"))
      .toBeLessThan(names.indexOf("Save PDF copies"));
  });

  test("no run block interpolates an expression a site or page could shape", () => {
    for (const s of job().steps || []) {
      if (!s.run) continue;
      expect(s.run, `step "${s.name}"`).not.toMatch(/\$\{\{/);
    }
  });

  test("keeps one pdf-archive PR in flight and skips items an open cms/ PR is changing", () => {
    const script = step("Read open CMS pull requests").with.script;
    expect(script).toContain("/^cms\\/[^/]+\\/pdf-archive-\\d+$/");
    expect(script).toContain("core.setOutput('slugs'");
    expect(step("Save PDF copies").env.SKIP_SLUGS).toBe("${{ steps.open.outputs.slugs }}");
  });

  test("warns when a pdf-archive PR has sat open for days", () => {
    expect(step("Read open CMS pull requests").with.script).toContain("core.warning(");
  });

  test("leaves no token in .git/config for the browser to find", () => {
    for (const s of job().steps || []) {
      if (!String(s.uses || "").startsWith("actions/checkout@")) continue;
      expect((s.with || {})["persist-credentials"], `step "${s.name}"`).toBe(false);
    }
    const push = step("Commit the file names to a pdf-archive branch and push");
    expect(push.env.PUSH_TOKEN).toBe("${{ secrets.CMS_E2E_PAT }}");
    expect(push.run).toContain('echo "::add-mask::$auth"');
  });

  test("lands the names on a Decap-shaped branch labeled for auto-merge", () => {
    expect(step("Commit the file names to a pdf-archive branch and push").run)
      .toContain('branch="cms/${COLLECTION}/pdf-archive-${RUN_ID}"');
    const open = step("Open the pdf-archive PR and label it for auto-merge");
    expect(open.with["github-token"]).toBe("${{ secrets.CMS_E2E_PAT }}");
    expect(open.with.script).toContain("labels: ['cms/draft', 'cms/ready', 'decap-cms/pending_publish']");
  });

  test("fails the run after the PR when a follow-up did not finish", () => {
    const names = (job().steps || []).map((s) => s.name);
    const last = names[names.length - 1];
    expect(last).toBe("Fail when a follow-up step did not finish");
    expect(step(last).if).toContain("steps.check.outputs.followup_ok == 'false'");
  });

  // #1381: the site PAT could open the stopped-items issue but not edit or
  // close it, so a new one opened every day.
  test("keeps its issue with the job's own token, not the PAT", () => {
    const env = step("Save PDF copies").env;
    expect(env.MEDIA_ARCHIVE_ISSUES_TOKEN).toBe("${{ github.token }}");
    expect(env.MEDIA_ARCHIVE_GITHUB_TOKEN).toBe("${{ secrets.CMS_E2E_PAT }}");
  });

  // A reusable job asking for more than its caller grants fails at startup.
  test("the examples/site caller grants what the job asks for and passes the secret", () => {
    const caller = parseYaml(fs.readFileSync(CALLER, "utf8"));
    expect(caller.permissions).toEqual(job().permissions);
    expect(caller.jobs.publish.secrets[SECRET]).toBe(`\${{ secrets.${SECRET} }}`);
  });
});

test.describe("the bootstrap capture role", () => {
  const role = () => template().Resources.MediaArchiveCaptureRole;

  test("exists only with the archive bucket and outputs its ARN", () => {
    const t = template();
    expect(role().Condition).toBe("ShouldCreateMediaArchive");
    expect(t.Outputs.MediaArchiveCaptureRoleArn.Condition).toBe("ShouldCreateMediaArchive");
    expect(t.Outputs.MediaArchiveCaptureRoleArn.Value).toEqual({ "Fn::GetAtt": ["MediaArchiveCaptureRole", "Arn"] });
    expect(role().Properties.RoleName).toEqual({ "Fn::Sub": "${ResourcePrefix}-media-archive-capture" });
  });

  test("trusts only GitHub OIDC runs on refs/heads/main with the STS audience", () => {
    const [stmt, ...rest] = role().Properties.AssumeRolePolicyDocument.Statement;
    expect(rest).toEqual([]);
    expect(stmt.Action).toBe("sts:AssumeRoleWithWebIdentity");
    expect(Object.keys(stmt.Condition)).toEqual(["StringEquals"]);
    expect(stmt.Condition.StringEquals).toEqual({
      "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
      "token.actions.githubusercontent.com:sub": { "Fn::Sub": "repo:${GitHubOrg}/${GitHubRepo}:ref:refs/heads/main" },
    });
  });

  // One managed policy carries the create-only grant for the role and the
  // optional uploader user, so the two cannot drift apart.
  const grant = () => template().Resources.MediaArchiveCreateOnlyPolicy;

  test("may only create objects under media-pdfs/, and never without If-None-Match", () => {
    expect(grant().Type).toBe("AWS::IAM::ManagedPolicy");
    expect(grant().Condition).toBe("ShouldCreateMediaArchive");
    const statements = grant().Properties.PolicyDocument.Statement;
    const allows = statements.filter((s) => s.Effect === "Allow");
    expect(allows).toEqual([{
      Effect: "Allow",
      Action: ["s3:PutObject"],
      Resource: [{ "Fn::Sub": "arn:aws:s3:::${MediaArchiveBucketName}/media-pdfs/*" }],
    }]);
    const denies = statements.filter((s) => s.Effect === "Deny");
    expect(denies).toEqual([{
      Effect: "Deny",
      Action: ["s3:PutObject"],
      Resource: [{ "Fn::Sub": "arn:aws:s3:::${MediaArchiveBucketName}/*" }],
      Condition: { Null: { "s3:if-none-match": "true" } },
    }]);
    expect(statements).toHaveLength(2);
    // The role gets that grant and nothing else.
    expect(grant().Properties.Roles).toEqual([{ Ref: "MediaArchiveCaptureRole" }]);
    expect(role().Properties.Policies).toBeUndefined();
    expect(role().Properties.ManagedPolicyArns).toBeUndefined();
    // No other policy in the template names the role or the user.
    const others = Object.entries(template().Resources).filter(([name, r]) =>
      name !== "MediaArchiveCreateOnlyPolicy" && /Policy$/.test(r.Type || "") &&
      /MediaArchive(CaptureRole|UploaderUser)/.test(JSON.stringify(r.Properties)));
    expect(others).toEqual([]);
  });
});

test.describe("the bootstrap archive uploader user", () => {
  const user = () => template().Resources.MediaArchiveUploaderUser;

  test("is opt-in, and only with the archive bucket", () => {
    const t = template();
    expect(t.Parameters.MediaArchiveUploader.Default).toBe("false");
    expect(t.Parameters.MediaArchiveUploader.AllowedValues).toEqual(["true", "false"]);
    expect(t.Conditions.ShouldCreateMediaArchiveUploader).toEqual({ "Fn::And": [
      { "Fn::Condition": "ShouldCreateMediaArchive" },
      { "Fn::Equals": [{ Ref: "MediaArchiveUploader" }, "true"] },
    ] });
    expect(user().Condition).toBe("ShouldCreateMediaArchiveUploader");
    expect(user().Properties.UserName).toEqual({ "Fn::Sub": "${ResourcePrefix}-media-archive-uploader" });
  });

  test("has only the create-only grant, and the stack makes no access key", () => {
    const props = user().Properties;
    expect(props.ManagedPolicyArns).toEqual([{ Ref: "MediaArchiveCreateOnlyPolicy" }]);
    expect(props.Policies).toBeUndefined();
    expect(props.Groups).toBeUndefined();
    expect(props.LoginProfile).toBeUndefined();
    const keys = Object.values(template().Resources).filter((r) => r.Type === "AWS::IAM::AccessKey");
    expect(keys).toEqual([]);
  });
});

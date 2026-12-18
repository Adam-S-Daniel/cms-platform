// @lane: local — pure-fs lint, parses the CloudFormation template with the
// real `yaml` package (never a regex over source); no network, no browser.
//
// Security pass 2026-11-30 — the bootstrap template's GitHub Actions roles.
// Before it, one role trusted `repo:<owner>/<repo>:*` (any branch, any event),
// served previews AND production, and held IAM/Lambda/CloudFormation/ACM/
// Route53 grants that let it make itself account admin. Now:
//   - GitHubActionsRole (AWS_ROLE_ARN): production deploys, trusted only on
//     refs/heads/main (plus pull_request while DeployRoleTrust=shared).
//   - GitHubActionsPreviewRole (AWS_PREVIEW_ROLE_ARN): pull_request only, and
//     can write nothing but the preview bucket.
// Each role may hold only the actions the deploy workflows call, so a new
// grant has to be added here on purpose.
const fs = require("node:fs");
const path = require("node:path");
const YAML = require("yaml");
const { test, expect } = require("./base");

const TEMPLATE_PATH = path.join(__dirname, "..", "infrastructure/bootstrap/template.yaml");

function intrinsic(name) {
  const key = `Fn::${name}`;
  return [
    { tag: `!${name}`, resolve: (s) => ({ [key]: s }) },
    { tag: `!${name}`, collection: "seq", resolve: (seq) => ({ [key]: seq.toJSON() }) },
    { tag: `!${name}`, collection: "map", resolve: (map) => ({ [key]: map.toJSON() }) },
  ];
}
const CFN_TAGS = [
  { tag: "!Ref", resolve: (s) => ({ Ref: s }) },
  ...["Sub", "If", "GetAtt", "Equals", "Not", "Join", "Select", "Split"].flatMap(intrinsic),
];
const template = YAML.parse(fs.readFileSync(TEMPLATE_PATH, "utf8"), { customTags: CFN_TAGS });

const NO_VALUE = Symbol("AWS::NoValue");
function render(node, params) {
  const ev = (n) => render(n, params);
  if (Array.isArray(node)) return node.map(ev).filter((v) => v !== NO_VALUE);
  if (!node || typeof node !== "object") return node;
  if ("Ref" in node) {
    if (node.Ref === "AWS::NoValue") return NO_VALUE;
    if (node.Ref in params) return params[node.Ref];
    if (template.Resources[node.Ref]) return `<ref:${node.Ref}>`;
    throw new Error(`unresolved Ref ${node.Ref}`);
  }
  if ("Fn::Sub" in node) {
    return String(node["Fn::Sub"]).replace(/\$\{([^}]+)\}/g, (_, k) => {
      if (k in params) return params[k];
      if (template.Resources[k]) return `<ref:${k}>`;
      throw new Error(`unresolved \${${k}} in Fn::Sub`);
    });
  }
  if ("Fn::Equals" in node) return String(ev(node["Fn::Equals"][0])) === String(ev(node["Fn::Equals"][1]));
  if ("Fn::Not" in node) return !ev(node["Fn::Not"][0]);
  if ("Fn::If" in node) {
    const [cond, yes, no] = node["Fn::If"];
    return ev(ev(template.Conditions[cond]) ? yes : no);
  }
  if ("Fn::GetAtt" in node) return `<getatt:${node["Fn::GetAtt"]}>`;
  const out = {};
  for (const [k, v] of Object.entries(node)) {
    const r = ev(v);
    if (r !== NO_VALUE) out[k] = r;
  }
  return out;
}

const PARAMS = {
  "AWS::AccountId": "000000000000",
  GitHubOrg: "example-org",
  GitHubRepo: "example-repo",
  ResourcePrefix: "example-test",
  ArtifactBucketName: "example-test-cfn-artifacts",
  PreviewBucketName: "example-test-previews",
  ProductionBucketName: "example-test-production",
  CreateOIDCProvider: "false",
};
const MAIN = "repo:example-org/example-repo:ref:refs/heads/main";
const PULL_REQUEST = "repo:example-org/example-repo:pull_request";
const PROD = ["arn:aws:s3:::example-test-production", "arn:aws:s3:::example-test-production/*"];
const PREVIEW = ["arn:aws:s3:::example-test-previews", "arn:aws:s3:::example-test-previews/*"];
const ARCHIVE = ["arn:aws:s3:::example-test-media-archive", "arn:aws:s3:::example-test-media-archive/*"];
const S3_WRITE = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject", "s3:ListBucket", "s3:GetBucketLocation"];
const INVALIDATE = ["cloudfront:CreateInvalidation", "cloudfront:GetInvalidation", "cloudfront:ListInvalidations"];
const READ = ["s3:GetObject", "s3:ListBucket"];

const asList = (v) => (Array.isArray(v) ? v : [v]);
// The media archive's create-only capture role has its own lint
// (pdf-archive-capture.test.js); every other role is a deploy role.
const OTHER_ROLES = ["MediaArchiveCaptureRole"];
const roleNames = () =>
  Object.entries(template.Resources)
    .filter(([name, r]) => r.Type === "AWS::IAM::Role" && !OTHER_ROLES.includes(name))
    .map(([name]) => name)
    .sort();

const DEFAULTS = Object.fromEntries(
  Object.entries(template.Parameters)
    .filter(([, def]) => "Default" in def)
    .map(([k, def]) => [k, def.Default]),
);
function role(name, overrides) {
  return render(template.Resources[name].Properties, { ...DEFAULTS, ...PARAMS, ...overrides });
}
// Every statement of every inline policy, flattened, with Action/Resource as sorted lists.
function statements(r) {
  return r.Policies.flatMap((p) => p.PolicyDocument.Statement).map((s) => ({
    Effect: s.Effect,
    Action: asList(s.Action).slice().sort(),
    Resource: asList(s.Resource).slice().sort(),
    ...(s.Condition ? { Condition: s.Condition } : {}),
  }));
}
function trust(r) {
  const [stmt, ...rest] = r.AssumeRolePolicyDocument.Statement;
  expect(rest, "one trust statement").toEqual([]);
  expect(stmt.Action).toBe("sts:AssumeRoleWithWebIdentity");
  expect(Object.keys(stmt.Condition), "only StringEquals: no wildcard match on sub").toEqual(["StringEquals"]);
  expect(stmt.Condition.StringEquals["token.actions.githubusercontent.com:aud"]).toBe("sts.amazonaws.com");
  return asList(stmt.Condition.StringEquals["token.actions.githubusercontent.com:sub"]).slice().sort();
}
const sorted = (xs) => xs.map((s) => ({ ...s, Action: s.Action.slice().sort(), Resource: s.Resource.slice().sort() }));
const allow = (Action, Resource, Condition) => ({ Effect: "Allow", Action, Resource, ...(Condition ? { Condition } : {}) });
// deploy-production.yml's launch-preview job publishes main to
// `cms-<slug>/` in the preview bucket, under the production role.
const LAUNCH_PREVIEW = [
  allow(["s3:GetObject", "s3:PutObject", "s3:DeleteObject"], ["arn:aws:s3:::example-test-previews/cms-*"]),
  allow(["s3:ListBucket"], ["arn:aws:s3:::example-test-previews"], { StringLike: { "s3:prefix": "cms-*" } }),
];

// With a bucket of its own (LaunchPreviewBucketName) the production role gets the
// same two grants there, on top of what it had.
const LAUNCH_BUCKET = "example-test-launch-preview";
const LAUNCH_BUCKET_GRANTS = [
  allow(["s3:GetObject", "s3:PutObject", "s3:DeleteObject"], [`arn:aws:s3:::${LAUNCH_BUCKET}/cms-*`]),
  allow(["s3:ListBucket"], [`arn:aws:s3:::${LAUNCH_BUCKET}`], { StringLike: { "s3:prefix": "cms-*" } }),
];

for (const mode of ["split", "shared"]) {
  test(`${mode}: a launch preview bucket adds only its cms-* grants, and only to the production role`, () => {
    const key = (s) => JSON.stringify(s);
    const before = statements(role("GitHubActionsRole", { DeployRoleTrust: mode })).map(key);
    const after = statements(role("GitHubActionsRole", { DeployRoleTrust: mode, LaunchPreviewBucketName: LAUNCH_BUCKET })).map(key);
    expect(after.filter((s) => !before.includes(s))).toEqual(sorted(LAUNCH_BUCKET_GRANTS).map(key));
    expect(before.filter((s) => !after.includes(s))).toEqual([]);
    expect(statements(role("GitHubActionsPreviewRole", { DeployRoleTrust: mode, LaunchPreviewBucketName: LAUNCH_BUCKET })))
      .toEqual(statements(role("GitHubActionsPreviewRole", { DeployRoleTrust: mode })));
  });
}

test("the template defines exactly the two deploy roles", () => {
  expect(
    Object.entries(template.Resources).filter(([, r]) => r.Type === "AWS::IAM::Role").map(([n]) => n).sort(),
  ).toEqual(["GitHubActionsPreviewRole", "GitHubActionsRole", ...OTHER_ROLES].sort());
  expect(roleNames()).toEqual(["GitHubActionsPreviewRole", "GitHubActionsRole"]);
  expect(template.Parameters.DeployRoleTrust.Default).toBe("split");
  expect(template.Parameters.DeployRoleTrust.AllowedValues.sort()).toEqual(["shared", "split"]);
});

test("role names: production keeps its name (and so AWS_ROLE_ARN), preview is its own", () => {
  expect(role("GitHubActionsRole", {}).RoleName).toBe("example-test-github-actions");
  expect(role("GitHubActionsPreviewRole", {}).RoleName).toBe("example-test-github-actions-preview");
});

for (const archive of ["", "example-test-media-archive"]) {
  const label = archive ? "with a media archive" : "without a media archive";

  test(`split, ${label}: production trusts only main and writes production plus the launch preview prefix`, () => {
    const r = role("GitHubActionsRole", { DeployRoleTrust: "split", MediaArchiveBucketName: archive });
    expect(trust(r)).toEqual([MAIN]);
    const expected = [
      allow(S3_WRITE, PROD),
      allow(INVALIDATE, ["arn:aws:cloudfront::000000000000:distribution/<ref:ProductionDistribution>"]),
      ...LAUNCH_PREVIEW,
      ...(archive ? [allow(READ, ARCHIVE)] : []),
    ];
    expect(statements(r)).toEqual(sorted(expected));
  });

  test(`shared, ${label}: production also trusts pull_request and writes the preview bucket`, () => {
    const r = role("GitHubActionsRole", { DeployRoleTrust: "shared", MediaArchiveBucketName: archive });
    expect(trust(r)).toEqual([MAIN, PULL_REQUEST].sort());
    const expected = [
      allow(S3_WRITE, [...PROD, ...PREVIEW]),
      allow(INVALIDATE, ["arn:aws:cloudfront::000000000000:distribution/<ref:ProductionDistribution>"]),
      ...(archive ? [allow(READ, ARCHIVE)] : []),
    ];
    expect(statements(r)).toEqual(sorted(expected));
  });

  for (const mode of ["split", "shared"]) {
    test(`${mode}, ${label}: preview trusts only pull_request and writes only the preview bucket`, () => {
      const r = role("GitHubActionsPreviewRole", { DeployRoleTrust: mode, MediaArchiveBucketName: archive });
      expect(trust(r)).toEqual([PULL_REQUEST]);
      // Never the media archive (#1197): any branch pusher's pull request
      // runs under this role; a preview serves a placeholder PDF instead.
      expect(statements(r)).toEqual(sorted([allow(S3_WRITE, PREVIEW)]));
    });
  }
}

test("no role holds a wildcard, a managed policy, or anything but S3 and CloudFront", () => {
  for (const name of roleNames()) {
    for (const mode of ["split", "shared"]) {
      for (const s of statements(role(name, { DeployRoleTrust: mode, MediaArchiveBucketName: "x" }))) {
        expect(s.Effect).toBe("Allow");
        for (const a of s.Action) expect(a, `${name}: ${a}`).not.toContain("*");
        for (const res of s.Resource) expect(res, `${name}: ${res}`).not.toBe("*");
        for (const a of s.Action) expect(a, `${name}: ${a}`).toMatch(/^(s3|cloudfront):/);
      }
      expect(role(name, { DeployRoleTrust: mode }).ManagedPolicyArns, `${name}: managed policies`).toBeUndefined();
    }
  }
});

test("the outputs name both secrets", () => {
  expect(template.Outputs.RoleArn.Value).toEqual({ "Fn::GetAtt": "GitHubActionsRole.Arn" });
  expect(template.Outputs.RoleArn.Description).toContain("AWS_ROLE_ARN");
  expect(template.Outputs.PreviewRoleArn.Value).toEqual({ "Fn::GetAtt": "GitHubActionsPreviewRole.Arn" });
  expect(template.Outputs.PreviewRoleArn.Description).toContain("AWS_PREVIEW_ROLE_ARN");
});

// The callers decide which role a run gets, so they are locked too: a revert
// of either preview caller would pass every other check and break previews
// only once a site moves to `split`.
const EXAMPLES = path.join(__dirname, "..", "examples/site/.github/workflows");
const callerSecrets = (file) => {
  const wf = YAML.parse(fs.readFileSync(path.join(EXAMPLES, file), "utf8"));
  const jobs = Object.values(wf.jobs).filter((j) => j.secrets && "AWS_ROLE_ARN" in j.secrets);
  expect(jobs, `${file}: one job passes AWS_ROLE_ARN`).toHaveLength(1);
  return jobs[0].secrets.AWS_ROLE_ARN;
};

for (const file of ["deploy-preview.yml", "visual-regression.yml"]) {
  test(`${file} hands the reusable the preview role, falling back to AWS_ROLE_ARN`, () => {
    expect(callerSecrets(file)).toBe("${{ secrets.AWS_PREVIEW_ROLE_ARN || secrets.AWS_ROLE_ARN }}");
  });
}

test("deploy-production.yml hands the reusable the production role only", () => {
  expect(callerSecrets("deploy-production.yml")).toBe("${{ secrets.AWS_ROLE_ARN }}");
});

// The split production role reaches the preview bucket only under `cms-*`,
// so the launch-preview job must keep publishing there and keep assuming the
// production role (it runs on main, which the preview role does not trust).
test("deploy-production.yml's launch-preview job writes under cms- with AWS_ROLE_ARN", () => {
  const wf = YAML.parse(
    fs.readFileSync(path.join(__dirname, "..", ".github/workflows/deploy-production.yml"), "utf8"),
  );
  const steps = wf.jobs["launch-preview"].steps;
  const creds = steps.filter((s) => String(s.uses || "").startsWith("aws-actions/configure-aws-credentials@"));
  expect(creds.map((s) => s.with["role-to-assume"])).toEqual(["${{ secrets.AWS_ROLE_ARN }}"]);
  const targets = steps.flatMap((s) => String(s.run || "").match(/s3:\/\/\$\{PREVIEW_BUCKET\}\/[^"\s]*/g) || []);
  expect(targets.length, "one preview bucket target").toBeGreaterThan(0);
  for (const t of targets) expect(t).toMatch(/^s3:\/\/\$\{PREVIEW_BUCKET\}\/cms-/);
});

// #1343: the account's one GitHub OIDC provider outlives any site stack that
// created it. Without Retain, CreateOIDCProvider=false or a stack delete would
// delete it and break every GitHub-trusted role in the account.
test("the GitHub OIDC provider is retained on delete and on replacement", () => {
  const provider = template.Resources.GitHubOIDCProvider;
  expect(provider.Type).toBe("AWS::IAM::OIDCProvider");
  expect(provider.DeletionPolicy).toBe("Retain");
  expect(provider.UpdateReplacePolicy).toBe("Retain");
});

// @lane: local — pure-fs lint, parses the CloudFormation templates with the
// real `yaml` package (never a regex over template source); no network, no
// browser.
//
// AWS access strategy (aws-estate docs/access-strategy.md, rollout step 3):
// site stacks deploy through a CloudFormation service role that may create or
// change a role only when it carries one permissions boundary. Every role the
// site templates create therefore takes the boundary from a
// PermissionsBoundaryArn parameter (empty: none), and each deploy script can
// pass that parameter and run as the service role (CFN_SERVICE_ROLE_ARN).
// A new role without the boundary would fail every service-role deploy.
const fs = require("node:fs");
const path = require("node:path");
const YAML = require("yaml");
const { test, expect } = require("./base");

const ROOT = path.join(__dirname, "..");
const TEMPLATES = [
  "infrastructure/bootstrap/template.yaml",
  "infrastructure/rum/template.yaml",
  "oauth-proxy/template.yaml",
  "infrastructure/analytics/template.yaml",
  "analytics-api/template.yaml",
];
const DEPLOY_SCRIPTS = [
  "infrastructure/bootstrap/deploy.sh",
  "infrastructure/rum/deploy.sh",
  "oauth-proxy/deploy.sh",
  "infrastructure/analytics/deploy.sh",
  "analytics-api/deploy.sh",
];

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
  ...["Sub", "If", "GetAtt", "Equals", "Not", "Join", "Select", "Split", "And", "Or", "FindInMap", "Base64", "ImportValue", "GetAZs", "Cidr"].flatMap(intrinsic),
];

function load(rel) {
  return YAML.parse(fs.readFileSync(path.join(ROOT, rel), "utf8"), { customTags: CFN_TAGS });
}

const BOUNDARY = {
  "Fn::If": ["HasPermissionsBoundary", { Ref: "PermissionsBoundaryArn" }, { Ref: "AWS::NoValue" }],
};
const ROLE_TYPES = new Set(["AWS::IAM::Role", "AWS::Serverless::Function"]);

for (const rel of TEMPLATES) {
  test(`${rel}: every role it creates carries the permissions boundary`, () => {
    const tpl = load(rel);
    expect(tpl.Parameters.PermissionsBoundaryArn.Default).toBe("");
    expect(tpl.Conditions.HasPermissionsBoundary).toEqual({
      "Fn::Not": [{ "Fn::Equals": [{ Ref: "PermissionsBoundaryArn" }, ""] }],
    });
    const roles = Object.entries(tpl.Resources).filter(([, r]) => ROLE_TYPES.has(r.Type));
    expect(roles.length).toBeGreaterThan(0);
    for (const [name, r] of roles) {
      // A function with an explicit Role gets no SAM-generated role.
      if (r.Type === "AWS::Serverless::Function" && r.Properties.Role) continue;
      expect(r.Properties.PermissionsBoundary, `${rel} ${name}`).toEqual(BOUNDARY);
    }
  });
}

for (const rel of DEPLOY_SCRIPTS) {
  test(`${rel}: can pass the boundary and run as the service role`, () => {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    expect(src).toContain('"PermissionsBoundaryArn=${PERMISSIONS_BOUNDARY_ARN}"');
    expect(src).toContain("CFN_SERVICE_ROLE_ARN");
    expect(src).toContain("--role-arn");
  });
}

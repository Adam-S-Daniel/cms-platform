// @lane: local — pure-Node: parses the bootstrap template with the real `yaml`
// package and runs PreviewRouterFunction's code in Node; no network.
//
// The launch preview's own bucket. Every production deploy of a site in
// coming-soon mode also uploads a launch preview. While that went to the
// previews bucket, the AWS bill could not tell a production deploy's uploads
// from a pull-request preview's. With LaunchPreviewBucketName set it has a
// bucket of its own, and what this holds is:
//   (a) the bucket is private: Block Public Access on, encrypted, retained, and
//       readable only by PreviewDistribution, through origin access control;
//   (b) with the parameters empty nothing exists and nothing is routed there;
//   (c) the router sends ONLY the launch slug's host to the new origin, maps
//       index documents (the REST endpoint resolves none), and redirects an
//       extensionless path on the same host;
//   (d) every cache behavior still targets the previews bucket, which is where
//       CloudFront is documented to fetch the shared /preview-404.html from.
const fs = require("node:fs");
const path = require("node:path");
const YAML = require("yaml");
const { test, expect } = require("./base");

const TEMPLATE_PATH = path.join(__dirname, "..", "infrastructure/bootstrap/template.yaml");
const APEX = "example.test";
const RESOURCES = ["LaunchPreviewBucket", "LaunchPreviewBucketPolicy", "LaunchPreviewOriginAccessControl"];

const tag = (name) => {
  const key = name === "Ref" ? "Ref" : `Fn::${name}`;
  return [
    { tag: `!${name}`, resolve: (s) => ({ [key]: s }) },
    { tag: `!${name}`, collection: "seq", resolve: (seq) => ({ [key]: seq.toJSON() }) },
  ];
};
const template = YAML.parse(fs.readFileSync(TEMPLATE_PATH, "utf8"), {
  customTags: ["Ref", "Sub", "If", "GetAtt", "Equals", "Not"].flatMap(tag),
});
const res = template.Resources;

// Runs the router as CloudFront would: `import cf from 'cloudfront'` becomes a
// recorder, and !Sub's parameters are filled in.
function route(host, uri, slug = "launch") {
  const code = res.PreviewRouterFunction.Properties.FunctionCode["Fn::Sub"];
  // `import cf` exists only in the 2.0 runtime.
  expect(res.PreviewRouterFunction.Properties.FunctionConfig.Runtime).toBe("cloudfront-js-2.0");
  expect(code.startsWith("import cf from 'cloudfront';\n"), "the import must be the first line").toBe(true);
  const src = code
    .replace("import cf from 'cloudfront';\n", "")
    .replace(/\$\{(\w+)\}/g, (_, name) => ({ ProductionDomainName: APEX, LaunchPreviewSlug: slug })[name]);
  const origins = [];
  const cf = { selectRequestOriginById: (id) => origins.push(id) };
  // eslint-disable-next-line no-new-func
  const handler = new Function("cf", `${src}\nreturn handler;`)(cf);
  const out = handler({ request: { method: "GET", uri, querystring: {}, headers: { host: { value: host } } } });
  return { out, origins };
}
const LAUNCH_HOST = `preview-cms-launch.${APEX}`;

test("the bucket is private, encrypted, retained, and exists only when named", () => {
  for (const name of RESOURCES) expect(res[name].Condition, name).toBe("HasLaunchPreviewBucket");
  expect(template.Conditions.HasLaunchPreviewBucket).toEqual({
    "Fn::Not": [{ "Fn::Equals": [{ Ref: "LaunchPreviewBucketName" }, ""] }],
  });
  for (const name of ["LaunchPreviewBucketName", "LaunchPreviewSlug"]) expect(template.Parameters[name].Default).toBe("");
  const bucket = res.LaunchPreviewBucket;
  expect(bucket.DeletionPolicy).toBe("RetainExceptOnCreate");
  expect(bucket.UpdateReplacePolicy).toBe("Retain");
  expect(bucket.Properties.PublicAccessBlockConfiguration).toEqual({
    BlockPublicAcls: true, BlockPublicPolicy: true, IgnorePublicAcls: true, RestrictPublicBuckets: true,
  });
  // Not aws:kms: neither the deploy role nor CloudFront is granted a key.
  expect(bucket.Properties.BucketEncryption.ServerSideEncryptionConfiguration).toEqual([
    { ServerSideEncryptionByDefault: { SSEAlgorithm: "AES256" } },
  ]);
  expect(bucket.Properties.WebsiteConfiguration).toBeUndefined();
});

test("only the preview distribution may read it, through origin access control", () => {
  const statements = res.LaunchPreviewBucketPolicy.Properties.PolicyDocument.Statement;
  expect(statements).toHaveLength(1);
  expect(statements[0]).toMatchObject({
    Effect: "Allow",
    Principal: { Service: "cloudfront.amazonaws.com" },
    Action: "s3:GetObject",
    Resource: { "Fn::Sub": "arn:aws:s3:::${LaunchPreviewBucketName}/cms-*" },
    Condition: {
      StringEquals: {
        "AWS:SourceArn": { "Fn::Sub": "arn:aws:cloudfront::${AWS::AccountId}:distribution/${PreviewDistribution}" },
      },
    },
  });
  expect(res.LaunchPreviewOriginAccessControl.Properties.OriginAccessControlConfig).toMatchObject({
    OriginAccessControlOriginType: "s3", SigningBehavior: "always", SigningProtocol: "sigv4",
  });
});

test("the distribution gains one conditional origin, and no cache behavior targets it", () => {
  const config = res.PreviewDistribution.Properties.DistributionConfig;
  const [website, launch, ...rest] = config.Origins;
  expect(rest).toEqual([]);
  expect(website.Id).toBe("s3-website");
  const [condition, origin, otherwise] = launch["Fn::If"];
  expect(condition).toBe("HasLaunchPreviewBucket");
  expect(otherwise).toEqual({ Ref: "AWS::NoValue" });
  expect(origin).toEqual({
    Id: "launch-preview",
    DomainName: { "Fn::GetAtt": "LaunchPreviewBucket.RegionalDomainName" },
    OriginAccessControlId: { "Fn::GetAtt": "LaunchPreviewOriginAccessControl.Id" },
    S3OriginConfig: { OriginAccessIdentity: "" },
  });
  for (const b of [config.DefaultCacheBehavior, ...config.CacheBehaviors]) {
    expect(b.TargetOriginId, b.PathPattern || "default").toBe("s3-website");
  }
});

for (const [uri, key] of [
  ["/", "/cms-launch/index.html"],
  ["/about/", "/cms-launch/about/index.html"],
  ["/assets/css/main.css", "/cms-launch/assets/css/main.css"],
  ["/launch-preview.json", "/cms-launch/launch-preview.json"],
  ["//other.example/", "/cms-launch//other.example/index.html"],
]) {
  test(`launch host ${uri} is read from the launch bucket at ${key}`, () => {
    const { out, origins } = route(LAUNCH_HOST, uri);
    expect(out.uri).toBe(key);
    expect(origins).toEqual(["launch-preview"]);
  });
}

for (const uri of ["/about", "/a/b", "//other.example/x", "//other"]) {
  test(`launch host ${uri} redirects to its / form on the same host`, () => {
    const { out, origins } = route(LAUNCH_HOST, uri);
    expect(out.statusCode).toBe(302);
    expect(out.headers.location.value).toBe(`https://${LAUNCH_HOST}${uri}/`);
    expect(new URL(out.headers.location.value).host).toBe(LAUNCH_HOST);
    // viewer-response functions do not run on a response made here.
    expect(out.headers["x-robots-tag"].value).toBe("noindex, nofollow");
    expect(origins).toEqual([]);
  });
}

test("every other preview host, and the launch host with no slug set, stays on the previews bucket", () => {
  for (const [host, uri, slug, expected] of [
    [`preview-pr7.${APEX}`, "/about", "launch", "/pr-7/about"],
    [`preview-cms-posts-launch.${APEX}`, "/about", "launch", "/cms-posts-launch/about"],
    [`preview-cms-launch-2.${APEX}`, "/", "launch", "/cms-launch-2/"],
    [LAUNCH_HOST, "/about", "", "/cms-launch/about"],
  ]) {
    const { out, origins } = route(host, uri, slug);
    expect(out.uri, host).toBe(expected);
    expect(origins, host).toEqual([]);
  }
});

test("the slug parameter accepts exactly what the deploy workflow accepts", () => {
  const ok = new RegExp(template.Parameters.LaunchPreviewSlug.AllowedPattern);
  for (const good of ["", "launch", "a", "a-b9", "x".repeat(51)]) expect(ok.test(good), good).toBe(true);
  for (const bad of ["-x", "x-", "Launch", "a_b", "a.b", "a'b", "x".repeat(52)]) expect(ok.test(bad), bad).toBe(false);
});

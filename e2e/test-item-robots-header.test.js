// @lane: local — runs a CloudFront Function out of the bootstrap template in Node; no network
/*
 * The production distribution asks search engines to ignore the publish tests'
 * items by header as well as by meta tag (#1367): only a header can say it for
 * an uploaded test picture. The function is read from the template, the only
 * source; its wiring on every production behavior is locked by
 * admin-host-router.test.js and cloudfront-security-headers.test.js.
 */
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const YAML = require("yaml");
const { test, expect } = require("./base");
const { CANARIES } = require("./canary-content");
const { DATA_TARGET } = require("./single-page-loop-fixture");
const { buildImageRoundtrip } = require("./single-page-media-fixture");

const template = YAML.parse(
  fs.readFileSync(path.join(__dirname, "..", "infrastructure", "bootstrap", "template.yaml"), "utf8"),
  { logLevel: "silent" },
);
const fn = template.Resources.TestItemRobotsFunction.Properties;

function robotsFor(uri, headers = {}) {
  const event = { request: { uri }, response: { statusCode: 200, headers: { ...headers } } };
  const out = vm.runInNewContext(`${fn.FunctionCode}; handler(event)`, { event });
  expect(out, "the function returns the response it was given").toBe(event.response);
  for (const [name, value] of Object.entries(headers)) expect(out.headers[name]).toEqual(value);
  return out.headers["x-robots-tag"]?.value;
}

test("every publish test's item and upload says noindex, nofollow (#1367)", () => {
  const items = [
    ...CANARIES.map((c) => c.publicPath),
    DATA_TARGET.publicPath,
    buildImageRoundtrip({ runId: 1790000000001 }).imageValue,
    "/blog/e2e-prod-mutate-1790000000001/",
    "/blog/e2e-prod-mutate-1790000000001/index.html",
    "/media/e2e-publish-loop-1790000000001/",
    "/media/0-e2e-publish-loop-1790000000001/",
    "/tags/e2e-tags-canary-1790000000001/",
    "/tags/e2e-tags-canary-1790000000001/feed.xml",
    "/e2e",
  ];
  for (const uri of items) expect(robotsFor(uri), uri).toBe("noindex, nofollow");
});

test("the site's own pages and files are left alone", () => {
  const cache = { "cache-control": { value: "max-age=60" } };
  for (const uri of [
    "/",
    "/index.html",
    "/sitemap.xml",
    "/blog/",
    "/blog/why-e2e-tests-matter/",
    "/blog/e2eology/",
    "/media/1-fda-amicus/",
    "/media/1-not-e2e-here/",
    "/assets/images/uploads/share-card.png",
    "/assets/images/uploads/2026-e2e.png",
  ]) {
    expect(robotsFor(uri, cache), uri).toBeUndefined();
  }
});

test("it is an always-created function, published on deploy", () => {
  expect(template.Resources.TestItemRobotsFunction).not.toHaveProperty("Condition");
  expect(fn.AutoPublish).toBe(true);
  expect(fn.FunctionConfig.Runtime).toBe("cloudfront-js-2.0");
});

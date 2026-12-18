// @lane: local — the prod loops' "can the public see it?" check (#1367), over a fake site; no network
const { test, expect } = require("./base");
const { saysNoindexNofollow, linkedFeeds, hiddenFixtureProblems } = require("./public-surface-check");

const HOST = "https://example.com";
const SLUG = "e2e-publish-loop-1790000000001";
const ITEM = `/media/${SLUG}/`;
const HIDDEN = `<html><head><meta name="robots" content="noindex,nofollow"></head><body>${SLUG}</body></html>`;
const sitemap = (...paths) => `<urlset>${paths.map((p) => `<url><loc>${HOST}${p}</loc></url>`).join("")}</urlset>`;

// A site as { path: body }; anything else answers 404.
function look(pages, extra = {}) {
  const fetched = [];
  const fetchImpl = async (url) => {
    const path = new URL(url).pathname;
    fetched.push(path);
    const body = pages[path];
    if (typeof body === "number") return { status: body, ok: false, text: async () => "" };
    return body === undefined
      ? { status: 404, ok: false, text: async () => "not found" }
      : { status: 200, ok: true, text: async () => body };
  };
  return { fetched, args: { host: HOST, markers: [SLUG], fixturePath: ITEM, fetchImpl, ...extra } };
}
const CLEAN = { "/": "<h1>Home</h1>", "/sitemap.xml": sitemap("/", "/about/"), "/about/": "<p>About</p>", [ITEM]: HIDDEN };

test.describe("hiddenFixtureProblems (#1367)", () => {
  test("a hidden item is no problem, and every sitemap page was read", async () => {
    const { fetched, args } = look(CLEAN);
    expect(await hiddenFixtureProblems(args)).toEqual([]);
    expect(fetched).toEqual(expect.arrayContaining(["/", "/sitemap.xml", "/about/", "/feed.xml", "/media/", ITEM]));
    expect(new Set(fetched).size, "no page is read twice").toBe(fetched.length);
  });

  for (const [where, pages, problem] of [
    ["home", { "/": `<li>${SLUG}</li>` }, `/ shows ${SLUG}`],
    ["a page only the sitemap lists", { "/about/": SLUG }, `/about/ shows ${SLUG}`],
    ["the sitemap", { "/sitemap.xml": sitemap("/", ITEM) }, `/sitemap.xml shows ${SLUG}`],
    ["a well-known feed", { "/feed.json": `{"title":"${SLUG}"}` }, `/feed.json shows ${SLUG}`],
  ]) {
    test(`an item on ${where} is reported`, async () => {
      expect(await hiddenFixtureProblems(look({ ...CLEAN, ...pages }).args)).toContain(problem);
    });
  }

  test("a feed only a page's head links is read", async () => {
    const home = '<link rel="alternate" type="application/atom+xml" href="/tags/odd/feed.xml">';
    expect(linkedFeeds(home, HOST)).toEqual(["/tags/odd/feed.xml"]);
    const site = { ...CLEAN, "/": home, "/tags/odd/feed.xml": `<feed>${SLUG}</feed>` };
    expect(await hiddenFixtureProblems(look(site).args)).toEqual([`/tags/odd/feed.xml shows ${SLUG}`]);
  });

  test("the item's own page must answer and say noindex,nofollow", async () => {
    expect(await hiddenFixtureProblems(look({ ...CLEAN, [ITEM]: "<p>x</p>" }).args)).toEqual([`${ITEM} does not say noindex,nofollow`]);
    expect((await hiddenFixtureProblems(look({ ...CLEAN, [ITEM]: undefined }).args))[0]).toMatch(/answered 404/);
    expect(await hiddenFixtureProblems(look({ ...CLEAN, [ITEM]: undefined }, { fixturePath: null }).args)).toEqual([]);
  });

  test("a site that does not answer is an error, never a pass", async () => {
    await expect(hiddenFixtureProblems(look({ ...CLEAN, "/sitemap.xml": undefined }).args)).rejects.toThrow(/sitemap\.xml answered 404/);
    await expect(hiddenFixtureProblems(look({ ...CLEAN, "/about/": 503 }).args)).rejects.toThrow(/HTTP 503/);
  });

  test("a marker too short to be unique is refused", async () => {
    for (const markers of [[], ["idle"], undefined]) {
      await expect(hiddenFixtureProblems(look(CLEAN, { markers }).args)).rejects.toThrow(/8 or more/);
    }
  });

  test("the robots tag is read as a browser reads it", () => {
    expect(saysNoindexNofollow('<META NAME="Robots" CONTENT="NOINDEX, NOFOLLOW">')).toBe(true);
    expect(saysNoindexNofollow('<meta name="robots" content="noindex">')).toBe(false);
    expect(saysNoindexNofollow('<!-- <meta name="robots" content="noindex,nofollow"> -->')).toBe(false);
  });
});

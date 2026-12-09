// @lane: local — pure-Node behavioral test for posts-list-enhance.js (vm sandbox) + posts sort config (#650)
/*
 * Posts list, issue #650:
 *   1. a card says its status ONCE (no " — Hidden" in the visible title, no
 *      Live + Hidden pair);
 *   2. an all-fixture list says "No posts match" instead of going blank;
 *   3. a live post's path is a link at once and never carries the
 *      "once published" tooltip;
 *   4. the Posts collection sorts by date, newest first, by default (Decap's
 *      own `default_sort` on an ARRAY-shaped `sortable_fields`);
 *   5. the printed date is the front-matter date, not the file name's.
 */
const YAML = require("yaml");
const { test, expect } = require("./base");
const { readAdmin, runInSandbox } = require("./test-support");

const SRC = readAdmin("posts-list-enhance.js");
const MODEL = readAdmin("entry-status-model.js");

function load({ fetch } = {}) {
  const sandbox = {
    window: {
      CMS_REPO: "owner/repo",
      CMS_SITE_ORIGIN: "https://example.com",
      CMS_APEX: "example.com",
      location: { hash: "#/" },
      addEventListener() {},
    },
    document: { readyState: "complete", body: {}, addEventListener() {} },
    requestAnimationFrame: () => 0,
    MutationObserver: class {
      observe() {}
    },
    localStorage: { getItem: () => null },
    sessionStorage: { getItem: () => null, setItem() {} },
    fetch: fetch || (() => Promise.resolve({ ok: false, json: () => Promise.resolve({}) })),
    console: { info() {}, warn() {} },
  };
  runInSandbox(MODEL, sandbox);
  runInSandbox(SRC, sandbox);
  return sandbox.window.__postsListEnhance;
}

function card(over = {}) {
  const slug = over.slug || "2026-05-12-hello";
  return {
    slug,
    filePath: `_posts/${slug}.md`,
    isFixture: false,
    postDate: "2026-05-12",
    state: { live: true },
    ...over,
  };
}

const ON_MAIN = (fmDate) => ({
  lastEdited: { "_posts/2026-05-12-hello.md": { date: "2026-05-13T12:00:00Z", fmDate } },
  prBySlug: {},
  checksFailedBySha: {},
});

test.describe("one status per card (#650 problem 1)", () => {
  test("the visible title loses the summary's Hidden suffix but the raw state survives re-reads", () => {
    const hook = load();
    expect(hook.stripSummarySuffix("Hello — Hidden")).toBe("Hello");
    expect(hook.stripSummarySuffix("Hello — Hidden — Scheduled")).toBe("Hello");
    expect(hook.stripSummarySuffix("Hello")).toBe("Hello");
    // A config rendered before #1177 still says DRAFT.
    expect(hook.stripSummarySuffix("Hello — DRAFT")).toBe("Hello");

    const node = { nodeType: 3, nodeValue: "Hello — Hidden" };
    const h2 = { childNodes: [node] };
    const a = {};
    expect(hook.hideSummarySuffix(a, h2, "Hello — Hidden")).toBe("Hello — Hidden");
    expect(node.nodeValue, "the suffix is removed from the visible text").toBe("Hello");
    // The next pass sees the stripped text and must still know it was hidden.
    expect(hook.hideSummarySuffix(a, h2, "Hello")).toBe("Hello — Hidden");
    expect(node.nodeValue).toBe("Hello");
  });

  test("a title that merely contains the word Hidden is neither hidden nor trimmed (#1177)", () => {
    const hook = load();
    expect(hook.stripSummarySuffix("Travel — Hidden gems of Lisbon")).toBe("Travel — Hidden gems of Lisbon");
    expect(hook.stateFromSummary("Travel — Hidden gems of Lisbon").live).toBe(true);
    expect(hook.stateFromSummary("Travel — Hidden gems of Lisbon — Hidden").live).toBe(false);
  });

  test("a set publish_date alone does not take a post off the site", () => {
    const hook = load();
    // The summary adds " — Scheduled" for ANY publish_date, so only Hidden
    // means the switch is off.
    expect(hook.stateFromSummary("Hello — Scheduled").live).toBe(true);
    expect(hook.stateFromSummary("Hello — Hidden — Scheduled").live).toBe(false);
  });

  test("a hidden entry with nothing in flight shows one Hidden chip: not Live, not Draft (#650, #1177)", () => {
    const hook = load();
    const hidden = card({ state: { live: false } });
    const badge = hook.badgeFor(hidden, ON_MAIN("2026-05-12"));
    expect(badge.status).toBe("hidden");
    expect(badge.label).toBe("Hidden");
    const html = hook.metaHTML(hidden, ON_MAIN("2026-05-12"));
    expect(html.match(/cms-ple-pill/g)).toHaveLength(1);
    expect(html).not.toContain("View ↗");
  });

  test("a hidden entry with saved, unpublished changes says Draft, and only Draft", () => {
    const hook = load();
    const hidden = card({ state: { live: false } });
    const remote = { ...ON_MAIN("2026-05-12"), prBySlug: { [hidden.slug]: { number: 9, sha: "abc", armed: false } } };
    expect(hook.badgeFor(hidden, remote).label).toBe("Draft");
    const html = hook.metaHTML(hidden, remote);
    expect(html.match(/cms-ple-pill/g)).toHaveLength(1);
    expect(html).not.toContain("Hidden");
  });

  test("a switched-off post with a future date read from its entry is Scheduled, with the date", () => {
    const hook = load();
    const sched = card({
      state: { live: false },
      entry: { collection: "posts", slug: "2026-05-12-hello", draft: false, onMain: true, published: false, publishDate: "2099-01-15T09:00" },
    });
    expect(hook.badgeFor(sched, ON_MAIN("2026-05-12")).label).toBe("Scheduled for January 15, 2099");
  });

  test("a live entry has a status but no chip", () => {
    const hook = load();
    const badge = hook.badgeFor(card(), ON_MAIN("2026-05-12"));
    expect(badge.status).toBe("live");
    expect(badge.label).toBe("");
    expect(hook.metaHTML(card(), ON_MAIN("2026-05-12"))).not.toContain("cms-ple-pill");
  });
});

test.describe("empty list says so (#650 problem 2)", () => {
  test("all-fixture list with the toggle off explains itself; toggle on or real posts: silent", () => {
    const hook = load();
    const fx = (n) => Array.from({ length: n }, () => card({ isFixture: true }));
    expect(hook.emptyStateText(fx(2), false)).toMatch(/^No posts match\./);
    expect(hook.emptyStateText(fx(2), false)).toContain("2 automated-test posts are hidden");
    expect(hook.emptyStateText(fx(1), false)).toContain("1 automated-test post is hidden");
    expect(hook.emptyStateText(fx(2), true)).toBe("");
    expect(hook.emptyStateText([card(), ...fx(2)], false)).toBe("");
    expect(hook.emptyStateText([], false)).toBe("");
  });
});

test.describe("live post link and tooltip (#650 problem 3)", () => {
  test("a live post is a link on first render, before any remote data", () => {
    const html = load().metaHTML(card(), null);
    expect(html).toContain("View ↗");
    expect(html).not.toContain("once published");
  });

  test("a live post with no open PR stays a link even when the history lookup missed it", () => {
    const html = load().metaHTML(card(), { lastEdited: {}, prBySlug: {}, checksFailedBySha: {} });
    expect(html).toContain("View ↗");
    expect(html).not.toContain("once published");
  });

  test("a post whose only version is still in an open PR is a Draft with no View link", () => {
    const remote = {
      lastEdited: {},
      prBySlug: { "2026-05-12-hello": { number: 7, url: "https://github.com/owner/repo/pull/7" } },
      checksFailedBySha: {},
    };
    const html = load().metaHTML(card(), remote);
    expect(html).toContain(">Draft</span>");
    expect(html).not.toContain("View ↗");
    expect(html, "no grey not-yet-live address").not.toContain("once published");
  });
});

test.describe("date comes from front matter (#650 problem 5)", () => {
  test("frontMatterDate reads the calendar day in the written offset", () => {
    const hook = load();
    const text = "---\ntitle: X\ndate: 2026-05-13 08:51:00 -0400\n---\nbody\ndate: 1999-01-01\n";
    expect(hook.frontMatterDate(text)).toBe("2026-05-13");
    expect(hook.frontMatterDate('---\r\ndate: "2026-05-13 08:51 -0400"\r\n---\r\n')).toBe(
      "2026-05-13",
    );
    expect(hook.frontMatterDate("no front matter\ndate: 2026-05-13")).toBeNull();
    expect(hook.frontMatterDate("---\ntitle: X\n---\n")).toBeNull();
  });

  test("the card prints the front-matter date, falling back to the file name's", () => {
    const hook = load();
    const withFm = hook.metaHTML(card(), ON_MAIN("2026-05-13"));
    expect(withFm).toContain(">2026-05-13<");
    expect(withFm).toContain("front matter");
    expect(withFm).not.toContain(">2026-05-12<");
    const without = hook.metaHTML(card(), ON_MAIN(null));
    expect(without).toContain(">2026-05-12<");
    expect(without).toContain("file name");
  });

  test("fetchLastEdited reads the blobs in the same single GraphQL request", async () => {
    const bodies = [];
    const hook = load({
      fetch: (url, init) => {
        bodies.push(JSON.parse(init.body).query);
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              data: {
                repository: {
                  ref: {
                    target: {
                      f0: {
                        nodes: [
                          {
                            committedDate: "2026-05-13T12:00:00Z",
                            url: "u",
                            associatedPullRequests: { nodes: [] },
                          },
                        ],
                      },
                    },
                  },
                  b0: { text: "---\ndate: 2026-05-13 08:51 -0400\n---\n" },
                },
              },
            }),
        });
      },
    });
    const out = await hook.fetchLastEdited("t0k3n", [card()]);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain(
      'b0: object(expression: "refs/heads/main:_posts/2026-05-12-hello.md")',
    );
    expect(out["_posts/2026-05-12-hello.md"].fmDate).toBe("2026-05-13");
  });
});

test.describe("default sort is newest first (#650 problem 4)", () => {
  // Decap 3.15.1 rejects an object-shaped `sortable_fields` ("must be array")
  // and never loads the admin; the supported default is an array item with
  // `default_sort`, which the bundle's loadEntries applies when no sort is
  // stored yet (admin-config-sortable-fields-schema.test.js checks the full
  // schema). The date field is a string in the stored offset, so a descending
  // sort on it is newest first.
  for (const f of ["config.base.yml", "config-local.base.yml", "config-test.yml"]) {
    test(`${f}: posts sort by date, descending, by default, as an array`, () => {
      const cfg = YAML.parse(readAdmin(f));
      const posts = cfg.collections.find((c) => c.name === "posts");
      expect(Array.isArray(posts.sortable_fields)).toBe(true);
      expect(posts.sortable_fields).toEqual([{ field: "date", default_sort: "desc" }, "title"]);
      expect(posts.fields.map((x) => x.name)).toEqual(expect.arrayContaining(["date", "title"]));
    });
  }
});

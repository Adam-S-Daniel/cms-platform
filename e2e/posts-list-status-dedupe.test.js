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

function load({ fetch, localStorage } = {}) {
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
    localStorage: localStorage || { getItem: () => null },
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

// ── The card's entry, read off React (one status per entry, 2026-12-09) ──
//
// A Decap entry record: `get(key)` and `getIn(["data", key])`, as Immutable
// gives them.
function decapEntry({ collection = "posts", slug = "2026-05-12-hello", data = {}, status, isModification } = {}) {
  const fields = { collection, slug, status, isModification };
  return {
    get: (k) => fields[k],
    getIn: (path) => (path[0] === "data" ? data[path[1]] : undefined),
  };
}
// A card <li> whose React fiber props carry `entry` and `workflowStatus`,
// with the card link Decap renders inside it.
function cardLi({ fiberProps, currentProps, alternateProps, href }) {
  const fiber = { memoizedProps: fiberProps, return: null, alternate: null };
  if (alternateProps) fiber.alternate = { memoizedProps: alternateProps, return: null, alternate: fiber };
  const li = {
    "__reactFiber$abc": fiber,
    querySelector: (sel) => (sel === 'a[href*="/entries/"]' && href ? { getAttribute: () => href } : null),
  };
  if (currentProps) li["__reactProps$abc"] = currentProps;
  return li;
}

test.describe("the card's entry comes from the current render", () => {
  // Global search keys its cards by index and reuses the <li>s, and React
  // sets __reactFiber$ only when it creates the node, so after every other
  // commit that fiber holds the PREVIOUS search's props.
  test("a stale fiber yields to its alternate, whose props are the node's current ones", () => {
    const hook = load();
    const old = { entry: decapEntry({ slug: "old-entry" }), workflowStatus: "draft" };
    const cur = { entry: decapEntry({ slug: "new-entry", data: { published: true } }), workflowStatus: null };
    const li = cardLi({
      fiberProps: old,
      alternateProps: cur,
      currentProps: cur,
      href: "#/collections/posts/entries/new-entry",
    });
    const got = hook.entryFromCard(li);
    expect(got && got.slug).toBe("new-entry");
    expect(got.draft).toBe(false);
  });

  test("an entry that is not the one the card links to lends no status", () => {
    const hook = load();
    const old = { entry: decapEntry({ slug: "old-entry" }), workflowStatus: "draft" };
    const li = cardLi({ fiberProps: old, href: "#/collections/posts/entries/new-entry" });
    expect(hook.entryFromCard(li)).toBeNull();
    const elsewhere = cardLi({ fiberProps: old, href: "#/collections/pages/entries/old-entry" });
    expect(hook.entryFromCard(elsewhere), "same slug, another collection").toBeNull();
  });

  test("the matching entry is read, with Decap's workflow status kept", () => {
    const hook = load();
    const props = { entry: decapEntry({ slug: "hello", data: { published: false } }), workflowStatus: "pending_publish" };
    const got = hook.entryFromCard(cardLi({ fiberProps: props, href: "#/collections/posts/entries/hello" }));
    expect(got).toMatchObject({ slug: "hello", draft: true, workflowStatus: "pending_publish", published: false });
  });
});

test.describe("Decap's draft record vs the open-PR map", () => {
  // publish-button.js publishes over REST and auto-merge merges, so Decap's
  // own list of drafts still names an entry after it went live, until a
  // reload. A PR map asked for after the editor reached this list decides.
  const published = (over = {}) => ({
    slug: "hello",
    collection: "pages",
    entry: { collection: "pages", slug: "hello", draft: true, workflowStatus: "draft", published: true, ...over },
  });

  test("a fresh PR map with no PR for the entry reads it live, whatever Decap remembers", () => {
    const hook = load();
    const fresh = { prByKey: {}, prBySlug: {}, prsAskedAt: Number.MAX_SAFE_INTEGER };
    expect(hook.chipFacts(published(), fresh).hasOpenPr).toBe(false);
    expect(hook.badgeFor(published(), fresh).status).toBe("live");
    expect(hook.badgeFor(published(), fresh).label).toBe("");
  });

  test("a PR map from before this visit, or none yet, lets Decap's draft stand", () => {
    const hook = load();
    const stale = { prByKey: {}, prBySlug: {}, prsAskedAt: 0 };
    expect(hook.badgeFor(published(), stale).label).toBe("Draft");
    expect(hook.badgeFor(published(), null).label).toBe("Draft");
    const legacyCache = { prByKey: {}, prBySlug: {} };
    expect(hook.badgeFor(published(), legacyCache).label, "a cache written before prsAskedAt").toBe("Draft");
  });

  test("an open PR in a fresh map still reads Draft", () => {
    const hook = load();
    const fresh = { prByKey: { "pages/hello": { number: 7, sha: "abc" } }, prBySlug: {}, prsAskedAt: Number.MAX_SAFE_INTEGER };
    expect(hook.badgeFor(published({ draft: false, workflowStatus: null }), fresh).label).toBe("Draft");
  });

  test("with no GitHub data, Decap's Ready (pending_publish) reads Publishing…, not Draft", () => {
    const hook = load();
    const ready = published({ workflowStatus: "pending_publish" });
    expect(hook.chipFacts(ready, null).armed).toBe(true);
    expect(hook.badgeFor(ready, null).status).toBe("publishing");
  });
});

test.describe("a failed open-PR read is not an empty one", () => {
  const signedIn = { getItem: (k) => (k === "decap-cms-user" ? JSON.stringify({ token: "t0k3n" }) : null) };
  const draftEntry = {
    slug: "hello",
    collection: "pages",
    entry: { collection: "pages", slug: "hello", draft: true, workflowStatus: "draft", published: true },
  };

  test("GitHub refusing the read leaves no fresh map, so a draft still reads Draft", async () => {
    const refused = () => Promise.resolve({ ok: false, status: 403, json: () => Promise.resolve({}) });
    const hook = load({ fetch: refused, localStorage: signedIn });
    const remote = await hook.refreshRemote([], { chipsOnly: true });
    expect(remote.prsAskedAt, "no time is recorded for a read that failed").toBeUndefined();
    expect(hook.badgeFor(draftEntry, remote).label).toBe("Draft");
  });

  test("a network error does the same", async () => {
    const offline = () => Promise.reject(new Error("offline"));
    const hook = load({ fetch: offline, localStorage: signedIn });
    const remote = await hook.refreshRemote([], { chipsOnly: true });
    expect(hook.badgeFor(draftEntry, remote).label).toBe("Draft");
  });

  test("a read that answers with a list is fresh and decides", async () => {
    const answered = (url) =>
      Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(/\/pulls\?/.test(url) ? [] : []) });
    const hook = load({ fetch: answered, localStorage: signedIn });
    const remote = await hook.refreshRemote([], { chipsOnly: true });
    expect(typeof remote.prsAskedAt).toBe("number");
    expect(hook.badgeFor(draftEntry, remote).label, "no open PR: Decap's stale draft record is overruled").toBe("");
  });
});

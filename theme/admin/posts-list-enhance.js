/*
 * admin/posts-list-enhance.js — turns Decap's bare Posts collection
 * list into an at-a-glance dashboard, and hides the E2E-canary noise
 * by default. Issue #1042 ("Improve admin UI related to posts").
 *
 * Decap 3.15.1's list view renders one `<li>` per entry containing a
 * single `<a href="#/collections/posts/entries/<slug>">` whose only
 * child is an `<h2>` holding the `summary:` string. There is no
 * supported `window`/Redux path to the entries' frontmatter, and the
 * `summary:` template is a single plain-text line — no columns, no
 * links. This script therefore AUGMENTS the native cards in place
 * (it never replaces the `<a>`, so every existing e2e selector
 * `a[href*="#/collections/posts/entries/"]` keeps working) and adds:
 *
 *   - the entry's status chip, the same word the editor's bar uses
 *     (entry-status-model.js): Draft, Publishing…, Needs attention, Hidden
 *     or Scheduled. A Live entry has no chip. EVERY collection list and
 *     search result gets the chip (see "One status chip on every list"),
 *     and it replaces Decap's own Draft / In review / Ready badge;
 *   - the post's date, parsed from its file name's `YYYY-MM-DD-` prefix
 *     (the summary template can no longer safely carry it on WebKit —
 *     see config.base.yml's summary comment);
 *   - a one-click "View ↗" link to the live post URL (computed
 *     from the slug, mirroring admin/live-url-derive.js's math);
 *   - "edited <ago>" — the last commit that touched the post's file
 *     on `main` (one batched GitHub GraphQL query, `history`, for every
 *     visible post);
 *   - "Preview ↗" — the per-PR preview environment for the post's open
 *     editorial-workflow PR, if any (GitHub REST, one `pulls` call) —
 *     `https://preview-pr<N>.adamdaniel.ai/blog/<slug>/`. Only a PR into
 *     the default branch gets one (a draft saved on a preview admin,
 *     `cms/preview-only`, has none, #642), and only a draft that is shown
 *     on the site: a preview follows the site's rules, so a switched-off
 *     draft renders nowhere and gets no link. Developer links to GitHub
 *     diffs are not on the card: the list is for the site's owner (#649).
 *   - a control bar showing when the site itself last deployed
 *     (GitHub REST, one `deployments` call) plus a manual ↻ Refresh.
 *     On a preview admin (served branch ≠ window.CMS_PRODUCTION_BRANCH,
 *     the branch-binding-banner.js verdict) "the site" is that preview:
 *     its `preview-pr-<N>` deployment, found through the open PR whose
 *     head is the served branch (one more `pulls` call), never production.
 *
 * Batched remote data (the three calls above, never one-per-row) is
 * cached in sessionStorage and refreshed (a) on the ↻ button and
 * (b) every time the user navigates back to the list from an entry
 * (issue #1042: "Update when returning to post list from edit post").
 * Auth reuses the operator's Decap token at
 * localStorage["decap-cms-user"].token (same pattern as
 * admin/deploy-status-pill.js). With no token / on any API error the
 * remote columns are simply omitted — the local columns still render.
 *
 * ── Automated-test fixtures ──────────────────────────────────────
 * The E2E canary posts (_posts/*-e2e-*.md, `test_fixture: true`) are
 * hidden BY DEFAULT (issue #1042: the new "Automated tests" Filter-by
 * entry "default to not checked, pre-existing options checked").
 * Decap 3.15.1 has no declarative default for `view_filters`, so the
 * default-off behaviour lives here. The hide is NON-DESTRUCTIVE: the
 * fixture `<li>`s are moved to the END of the list and then
 * collapsed, so a spec that clicks `a[href*="…/entries/"]`.first()
 * (cms-smoke, manual-walkthrough-contributor) still lands on a
 * VISIBLE real post rather than a hidden fixture. A "Show
 * automated-test posts (N)" toggle (state persisted in localStorage)
 * reveals them. Specs that need a canary navigate to it directly by
 * URL — the deterministic pattern this repo already prefers (see
 * cms-unpublish-republish.spec.js).
 *
 * ── Quick add ────────────────────────────────────────────────────
 * The `_e2e` collection is `create: true` (test-locked — UI-driven
 * CRUD specs depend on the `#/collections/e2e/new` route), which makes
 * Decap list "E2E Canary" in the header Quick-add menu (and the
 * `[E2E TEST FIXTURES …]` item on the /workflow board). Decap has no
 * config to drop a creatable collection from Quick-add only, so this
 * script CSS-hides just that menu item when the menu opens. The
 * `#/collections/e2e/new` route is untouched, so the seed specs and
 * `e2e/canary-content.test.js` (which asserts `create: true`) stay
 * green.
 *
 * Robustness: same shape as admin/deploy-status-pill.js /
 * native-preview-href.js — a single IIFE, a rAF-debounced
 * MutationObserver on document.body, idempotent re-application on
 * Decap's React re-renders, every external call wrapped so a failure
 * degrades instead of throwing into Decap.
 *
 * Test contract: e2e/cms-posts-list-enhance.spec.js (static, @lane
 * local) locks the load wiring + fixture-detection contract; the
 * existing cms-smoke / manual-walkthrough specs exercise that the
 * native card anchors still resolve with this script active.
 */
(function () {
  "use strict";

  if (typeof window === "undefined") return;
  if (window.__postsListEnhanceInstalled) return;
  window.__postsListEnhanceInstalled = true;

  var REPO = window.CMS_REPO;
  var REST = "https://api.github.com/repos/" + REPO;
  var GQL = "https://api.github.com/graphql";
  var SITE_ORIGIN = window.CMS_SITE_ORIGIN;
  var SHOW_FIXTURES_KEY = "cms-ple-show-fixtures";
  var CACHE_KEY = "cms-ple-remote-cache-v1";
  var CACHE_TTL_MS = 5 * 60 * 1000;
  var MAX_GQL_FILES = 60;

  // A post is an automated-test fixture if its on-disk slug looks like
  // a dated e2e canary (`YYYY-MM-DD-e2e-…`) or its title leads with
  // "E2E ". This mirrors the `test_fixture: true` frontmatter the
  // canary _posts now carry (which the `Automated tests` view_filter
  // keys off) — but the list DOM exposes no frontmatter, so detection
  // here is slug/title-based and survives a harness run that
  // momentarily rewrites a canary's frontmatter.
  var FIXTURE_SLUG_RE = /^\d{4}-\d{2}-\d{2}-e2e-/i;
  var FIXTURE_TITLE_RE = /^\s*E2E\s/i;

  // ── small helpers ────────────────────────────────────────────────
  function getToken() {
    try {
      var raw = localStorage.getItem("decap-cms-user");
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      return parsed && parsed.token ? parsed.token : null;
    } catch {
      return null;
    }
  }

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function isPostsListRoute() {
    var h = window.location.hash || "";
    return (
      /^#\/collections\/posts\/?$/.test(h) ||
      /^#\/collections\/posts\/filter\//.test(h) ||
      /^#\/collections\/posts\/search\//.test(h)
    );
  }

  // url slug = on-disk slug minus Jekyll's `YYYY-MM-DD-` _posts prefix,
  // THEN run through Jekyll's slugify. `permalink: /blog/:slug/` strips the
  // date prefix AND passes the result through `Jekyll::Utils.slugify`
  // (lowercase + collapse non-[a-z0-9] runs to single `-` + trim). Posts
  // created through Decap arrive pre-slugified, but a post committed outside
  // Decap (e.g. the `2026-05-28-quoting-anthropic-opus-4-8-safety-"somewhat-
  // less-robust".md` content post, #1815) keeps its raw punctuation in the
  // filename; date-stripping alone produced a `View ↗` link with the
  // curly quotes that 404s, because the live URL drops them. Reuse the SINGLE
  // slugify owned by admin/live-url-derive.js (loaded first, `defer`, so
  // `window.LiveURL` is always defined here — same load-order contract
  // live-url-banner.js relies on). The cross-runtime twin in
  // e2e/public-content.js is drift-locked to it by e2e/slugify-parity.test.js.
  // This is only the FILENAME half of the rule; urlPath() below puts the
  // front-matter `slug:` ahead of it, as Jekyll does.
  function slugifyUrl(s) {
    var L = window.LiveURL;
    return L && L.slugify ? L.slugify(s) : String(s == null ? "" : s);
  }

  function urlSlug(fileSlug) {
    return slugifyUrl(String(fileSlug || "").replace(/^\d{4}-\d{2}-\d{2}-/, ""));
  }

  // The path a post is served at, by Jekyll's rules (`permalink: /blog/:slug/`):
  //   1. a front-matter `permalink:` is the URL, with `:slug` expanded (and a
  //      leading `/` added, as Jekyll does). Any other placeholder (`:year`,
  //      `:categories`, ...) is not reproduced here, so the address is
  //      UNKNOWN: null, and the list shows no link rather than a guessed one.
  //   2. otherwise `:slug` is the front-matter `slug:` run through Jekyll's
  //      slugify (Drops::UrlDrop#slug), and only when that is empty the
  //      file name minus its date prefix. A post whose `slug:` differs from
  //      its file name (adamdaniel.ai's quoting-simon-willison post) is live
  //      at the `slug:` address; the file-name address is a 404.
  // `fmSlug`/`fmPermalink` come off the card (collectCards), where the summary
  // template carries them (see splitSummary). A card without them — Decap
  // gave no front matter — falls back to the file name.
  // e2e/public-content.js postPublicPath is the Node twin; the two are
  // drift-locked by e2e/posts-list-preview-host.test.js.
  function urlPath(card) {
    var slug = slugifyUrl(String((card && card.fmSlug) || "").trim()) || urlSlug(card && card.slug);
    var permalink = String((card && card.fmPermalink) || "").trim();
    if (permalink) {
      if (/:(?!slug(?![A-Za-z0-9_]))[A-Za-z_]/.test(permalink)) return null;
      var expanded = permalink.replace(/:slug(?![A-Za-z0-9_])/g, slug);
      if (expanded.charAt(0) !== "/") expanded = "/" + expanded;
      return expanded.replace(/\/{2,}/g, "/");
    }
    return slug ? "/blog/" + slug + "/" : null;
  }

  // Where a publish from THIS admin goes — the preview on a preview admin,
  // production otherwise (site-hostname.js's destination*()). Linking a
  // preview admin's posts to production sent editors to the wrong site (#642).
  function destinationOrigin() {
    var names = window.CMSHostname;
    return names && typeof names.destinationOrigin === "function" ? names.destinationOrigin(SITE_ORIGIN) : SITE_ORIGIN;
  }

  function destinationName() {
    return window.CMSHostname ? window.CMSHostname.destination() : "the published destination";
  }

  function publicUrl(card) {
    var path = urlPath(card);
    return path ? destinationOrigin() + path : null;
  }

  // The summary template is
  //   "{{title}}{{… — Hidden}}{{… — Scheduled}}"
  // (no date — see config.base.yml's summary comment) so the rendered
  // card text still encodes the Hidden/Scheduled state; the date comes
  // from the slug prefix instead (collectCards's postDate).
  //
  // "Hidden" (it was "DRAFT" until #1177) is the `published: false` state,
  // the word docs/PUBLISHING-UX.md §3.1 gives it; "Draft" means only saved
  // changes that are not published yet. Because "Hidden" is an ordinary
  // word a title can contain ("Hidden gems"), the suffix is matched only at
  // the END of the summary text, before the carried front matter, never
  // anywhere in the title. "DRAFT" is still read, so a config rendered
  // before #1177 keeps working beside this script.
  var SUMMARY_SUFFIX_RE = /\s*—\s*(?:(?:Hidden|DRAFT)(?:\s*—\s*Scheduled)?|Scheduled)\s*$/;
  var HIDDEN_SUFFIX_RE = /—\s*(?:Hidden|DRAFT)(?:\s*—\s*Scheduled)?\s*$/;

  // The switch as the summary carries it: a FALLBACK for when the card's own
  // entry cannot be read (entryFromCard). Only " — Hidden" means the switch
  // is off. " — Scheduled" follows ANY set publish_date, past dates and
  // switched-on posts included, so it says nothing about whether the post is
  // on the site, and without the date a scheduled post read this way is
  // only Hidden.
  function stateFromSummary(text) {
    return { live: !HIDDEN_SUFFIX_RE.test(splitSummary(text).text) };
  }

  // ── The card's own entry ─────────────────────────────────────────
  // Decap hands each card its entry (front matter included) and its
  // editorial `workflowStatus` as React props, and exposes neither any
  // other way. React keeps a node's fiber on the node under
  // `__reactFiber$<random>`; the card component's props are a few `return`
  // hops up from the card's <li>. Measured on decap-cms 3.17.3 (React 19):
  // two hops, props `entry` (an Immutable Map) and `workflowStatus` (null,
  // "draft", "pending_review" or "pending_publish"). The bundle is pinned by
  // SRI, so this changes only with a deliberate Decap bump, and
  // e2e/cms-list-status-chip.spec.js drives the real bundle to catch that.
  // Anything unexpected returns null and the card keeps Decap's own badge.
  //
  // `draft` is true when the entry has saved changes not yet published: an
  // open editorial PR, which Decap knows without a GitHub call. `onMain` is
  // false only for an entry that exists solely as a draft (Decap lists those
  // apart, as unpublished entries carrying their own `status`). `published`
  // and `publishDate` are the card's front matter: the draft's own for a new
  // entry, the site's version for an entry already published.
  var FIBER_KEY_PREFIX = "__reactFiber$";
  var FIBER_HOPS = 8;

  function frontMatterValue(entry, key) {
    var v = entry.getIn(["data", key]);
    if (v instanceof Date) return isNaN(v.getTime()) ? undefined : v.toISOString();
    return v === null ? undefined : v;
  }

  // React sets `__reactFiber$` once, when it creates the node, and then
  // flips between that fiber and its `alternate` on every commit. A list that
  // reuses its <li>s (global search keys its cards by index) therefore hands
  // back the PREVIOUS render's props after every other commit. The node's
  // `__reactProps$` is rewritten on each commit, so the fiber whose props
  // match it is the current one.
  var PROPS_KEY_PREFIX = "__reactProps$";

  function currentFiber(el) {
    var fiberKey = null;
    var propsKey = null;
    for (var k in el) {
      if (fiberKey === null && k.indexOf(FIBER_KEY_PREFIX) === 0) fiberKey = k;
      else if (propsKey === null && k.indexOf(PROPS_KEY_PREFIX) === 0) propsKey = k;
    }
    var fiber = fiberKey ? el[fiberKey] : null;
    if (!fiber || !propsKey) return fiber;
    var props = el[propsKey];
    if (fiber.memoizedProps === props) return fiber;
    if (fiber.alternate && fiber.alternate.memoizedProps === props) return fiber.alternate;
    return fiber;
  }

  // The card's own link names the entry it opens; an entry read off the
  // fiber that names another one is stale and must not lend its status.
  function cardRoute(el) {
    if (typeof el.querySelector !== "function") return null;
    var a = el.querySelector('a[href*="/entries/"]');
    var href = a && typeof a.getAttribute === "function" ? a.getAttribute("href") : null;
    var m = href ? /#\/collections\/([^/]+)\/entries\/(.+)$/.exec(href) : null;
    if (!m) return null;
    var slug = m[2];
    try {
      slug = decodeURIComponent(slug);
    } catch {
      /* keep it as written */
    }
    return { collection: m[1], slug: slug, raw: m[2] };
  }

  function entryFromCard(el) {
    try {
      if (!el) return null;
      var route = cardRoute(el);
      var fiber = currentFiber(el);
      for (var hop = 0; fiber && hop < FIBER_HOPS; hop++, fiber = fiber.return) {
        var props = fiber.memoizedProps;
        var entry = props && props.entry;
        if (!entry || typeof entry.getIn !== "function" || typeof entry.get !== "function") continue;
        var collection = String(entry.get("collection") || "");
        var slug = String(entry.get("slug") || "");
        if (route && (route.collection !== collection || (route.slug !== slug && route.raw !== slug))) return null;
        var published = frontMatterValue(entry, "published");
        var publishDate = frontMatterValue(entry, "publish_date");
        return {
          collection: collection,
          slug: slug,
          draft: Boolean(props.workflowStatus),
          workflowStatus: props.workflowStatus ? String(props.workflowStatus) : null,
          onMain: !(entry.get("status") && entry.get("isModification") !== true),
          published: typeof published === "boolean" ? published : undefined,
          publishDate: typeof publishDate === "string" ? publishDate : undefined,
        };
      }
    } catch (e) {
      console.warn("[posts-list-enhance] could not read a card's entry: " + (e && e.message ? e.message : e));
    }
    return null;
  }

  // The summary template's " — Hidden" / " — Scheduled" clauses are a DATA
  // carrier for stateFromSummary() (Decap exposes no front-matter path to
  // this list), not copy for the editor: the status chip says it once.
  // The same template also carries the post's front-matter `slug:` and
  // `permalink:` — the only way the list can know the post's real address
  // (a card's href is the file name; Decap exposes no front-matter path to
  // this list, and the GitHub reads below need a token the local backend
  // does not have). Each rides after an INVISIBLE SEPARATOR (U+2063), which
  // no title contains: `<title>[ — Hidden][ — Scheduled]<SEP><slug><SEP><permalink>`.
  // config*.yml's `summary:` writes it as `{{fields.slug}}`/`{{fields.permalink}}`.
  var CARRIER = "\u2063";

  function splitSummary(text) {
    var parts = String(text || "").split(CARRIER);
    return {
      text: parts[0],
      slug: (parts[1] || "").trim(),
      permalink: (parts[2] || "").trim(),
    };
  }

  function stripSummarySuffix(text) {
    return splitSummary(text).text.replace(SUMMARY_SUFFIX_RE, "").trim();
  }

  // The heading that holds a card's summary. Decap's global search renders each
  // result as <h2>Posts</h2> (the collection label) then the title <h2>, so it
  // is the LAST heading, not the first.
  function titleHeading(a) {
    var hs = a.querySelectorAll("h2");
    return hs.length ? hs[hs.length - 1] : null;
  }

  // The text node that holds the summary. Decap 3.15.1 renders the card
  // heading as [summary text, <TitleIcons>] — two children — so it is the
  // first TEXT child, never "the only child". Its nodeValue is the summary
  // alone: h2.textContent also carries the workflow badge text ("In review").
  function summaryNode(h2) {
    var kids = h2 && h2.childNodes;
    if (!kids) return null;
    for (var i = 0; i < kids.length; i++) {
      if (kids[i] && kids[i].nodeType === 3) return kids[i];
    }
    return null;
  }

  // Remove the suffix from the card's visible title in place, remembering
  // the raw summary on the anchor so a later pass (the title text no longer
  // carries the suffix) still reads the original state. React only rewrites
  // the text node when the summary string changes, and then it brings the
  // suffix back for the next pass to strip again.
  function hideSummarySuffix(a, h2, current) {
    var prev = a.__plePrev;
    var raw = prev && current === prev.stripped ? prev.raw : current;
    var stripped = stripSummarySuffix(raw);
    var node = summaryNode(h2);
    if (node && node.nodeValue !== stripped) node.nodeValue = stripped;
    a.__plePrev = { raw: raw, stripped: stripped };
    return raw;
  }

  // Every other route that lists posts — Decap's global search
  // (`#/search/<q>`) renders the same cards — gets no dashboard. The carried
  // front matter, which is data and not copy, always comes off; the status
  // suffix comes off a card whose chip says it (`data-cms-status`, set by
  // decorateStatusOnly), and stays on one whose entry could not be read,
  // where nothing else says Hidden.
  function hideCarrierOutsideList() {
    var anchors = document.querySelectorAll('a[href*="#/collections/posts/entries/"]');
    for (var i = 0; i < anchors.length; i++) {
      var node = summaryNode(titleHeading(anchors[i]));
      if (!node) continue;
      var text = node.nodeValue;
      var at = text.indexOf(CARRIER);
      if (at !== -1) text = text.slice(0, at).replace(/\s+$/, "");
      var li = anchors[i].closest ? anchors[i].closest("li") : null;
      if (li && li.getAttribute("data-cms-status")) text = stripSummarySuffix(text);
      if (text !== node.nodeValue) node.nodeValue = text;
    }
  }

  // The post's front-matter `date:` calendar day (`2026-05-13 08:51 -0400`
  // -> `2026-05-13`), read in the offset the editor wrote it in — the same
  // day the site prints. Null when the text has no front matter or date.
  function frontMatterDate(text) {
    var fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(String(text || ""));
    if (!fm) return null;
    var d = /^date:\s*["']?(\d{4}-\d{2}-\d{2})/m.exec(fm[1]);
    return d ? d[1] : null;
  }

  function timeAgo(iso) {
    if (!iso) return "";
    var then = new Date(iso).getTime();
    if (isNaN(then)) return "";
    var mins = Math.round((Date.now() - then) / 60000);
    if (mins < 1) return "just now";
    if (mins < 60) return mins + "m ago";
    var hrs = Math.round(mins / 60);
    if (hrs < 24) return hrs + "h ago";
    var days = Math.round(hrs / 24);
    if (days < 30) return days + "d ago";
    var mos = Math.round(days / 30);
    return mos < 12 ? mos + "mo ago" : Math.round(mos / 12) + "y ago";
  }

  // ── card discovery ───────────────────────────────────────────────
  function collectCards() {
    var anchors = document.querySelectorAll('a[href*="#/collections/posts/entries/"]');
    var cards = [];
    for (var i = 0; i < anchors.length; i++) {
      var a = anchors[i];
      var m = /#\/collections\/posts\/entries\/([^?#]+)/.exec(a.getAttribute("href") || "");
      if (!m) continue;
      var slug;
      try {
        slug = decodeURIComponent(m[1]);
      } catch {
        slug = m[1];
      }
      var li = a.closest("li") || a.parentElement;
      var h2 = titleHeading(a);
      var textNode = summaryNode(h2);
      var summaryText = hideSummarySuffix(
        a,
        h2,
        (textNode ? textNode.nodeValue : h2 ? h2.textContent : a.textContent || "").trim(),
      );
      // Title is only used for fixture detection (leading-anchored), so
      // stripping the trailing status suffix is enough — there's no
      // parenthesized date to strip anymore.
      var title = stripSummarySuffix(summaryText) || slug;
      var isFixture = FIXTURE_SLUG_RE.test(slug) || FIXTURE_TITLE_RE.test(title);
      // The on-disk slug's YYYY-MM-DD- prefix is the engine-proof date
      // source (see config.base.yml's summary comment for why the
      // summary template itself can't carry it on WebKit); Jekyll's
      // _posts/ naming contract guarantees the prefix is there.
      var dm = /^(\d{4}-\d{2}-\d{2})-/.exec(slug);
      cards.push({
        a: a,
        li: li,
        slug: slug,
        fmSlug: splitSummary(summaryText).slug,
        fmPermalink: splitSummary(summaryText).permalink,
        filePath: "_posts/" + slug + ".md",
        title: title,
        summaryText: summaryText,
        state: stateFromSummary(summaryText),
        entry: entryFromCard(li),
        isFixture: isFixture,
        postDate: dm ? dm[1] : null,
      });
    }
    return cards;
  }

  // ── remote (batched) ─────────────────────────────────────────────
  // Three calls TOTAL regardless of post count:
  //   1. GraphQL — last commit on main for every visible post file.
  //   2. REST    — latest `production` deployment (site last-deployed).
  //   3. REST    — open PRs, to map a post slug → its editorial PR.
  function readCache() {
    try {
      var raw = sessionStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      var c = JSON.parse(raw);
      if (!c || Date.now() - c.at > CACHE_TTL_MS) return null;
      return c;
    } catch {
      return null;
    }
  }

  function writeCache(data) {
    try {
      sessionStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), data: data }));
    } catch {
      /* sessionStorage full / disabled — in-memory only */
    }
  }

  var memCache = null;

  async function safeJson(res) {
    if (!res || !res.ok) return null;
    try {
      return await res.json();
    } catch {
      return null;
    }
  }

  async function fetchLastEdited(token, cards) {
    var files = [];
    var seen = Object.create(null);
    for (var i = 0; i < cards.length && files.length < MAX_GQL_FILES; i++) {
      var fp = cards[i].filePath;
      if (seen[fp]) continue;
      seen[fp] = true;
      files.push(fp);
    }
    if (!files.length) return {};
    var parts = files.map(function (fp, idx) {
      return (
        "f" +
        idx +
        ": history(first: 1, path: " +
        JSON.stringify(fp) +
        ") { nodes { committedDate } }"
      );
    });
    // The front-matter `date:` is the date the site prints; the file name's
    // prefix can differ from it. One aliased blob read per file, in the SAME
    // request (still one GraphQL call regardless of post count).
    var blobs = files.map(function (fp, idx) {
      return (
        "b" +
        idx +
        ": object(expression: " +
        JSON.stringify("refs/heads/main:" + fp) +
        ") { ... on Blob { text } }"
      );
    });
    var query =
      "query {\n  repository(owner: " +
      JSON.stringify(REPO.split("/")[0]) +
      ", name: " +
      JSON.stringify(REPO.split("/")[1]) +
      ') {\n    ref(qualifiedName: "refs/heads/main") {\n      target {\n        ... on Commit {\n          ' +
      parts.join("\n          ") +
      "\n        }\n      }\n    }\n    " +
      blobs.join("\n    ") +
      "\n  }\n}";
    var out = {};
    try {
      var res = await fetch(GQL, {
        method: "POST",
        headers: {
          Authorization: "bearer " + token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ query: query }),
      });
      var j = await safeJson(res);
      var commit =
        j && j.data && j.data.repository && j.data.repository.ref && j.data.repository.ref.target
          ? j.data.repository.ref.target
          : null;
      if (commit) {
        files.forEach(function (fp, idx) {
          var node = commit["f" + idx] && commit["f" + idx].nodes && commit["f" + idx].nodes[0];
          if (!node) return;
          var blob = j.data.repository["b" + idx];
          out[fp] = {
            fmDate: frontMatterDate(blob && blob.text),
            date: node.committedDate,
          };
        });
      }
    } catch (e) {
      console.warn(
        "[posts-list-enhance] last-edited query failed: " + (e && e.message ? e.message : e),
      );
    }
    return out;
  }

  // Which GitHub deployment environment is "the site" for this admin, and
  // whether this admin is a preview. A preview admin's served branch differs
  // from the production branch (the branch-binding-banner.js verdict, read
  // from config, never from the hostname); its site is the `preview-pr-<N>`
  // environment deploy-preview.yml registers for the open PR whose head is
  // that branch. `environment` is null when that PR cannot be found — the
  // bar then says it does not know, rather than reporting production.
  async function deployTarget(token) {
    var production = { environment: "production", onPreview: false };
    var names = window.CMSHostname;
    var productionBranch = window.CMS_PRODUCTION_BRANCH;
    if (!names || typeof names.binding !== "function" || !productionBranch) return production;
    var bound = null;
    try {
      bound = await names.binding();
    } catch {
      return production;
    }
    if (!bound || !bound.branch || bound.branch === productionBranch) return production;
    var owner = String(REPO || "").split("/")[0];
    try {
      var res = await fetch(
        REST + "/pulls?state=open&head=" + encodeURIComponent(owner + ":" + bound.branch) + "&per_page=1",
        {
          cache: "no-cache",
          headers: {
            Authorization: "token " + token,
            Accept: "application/vnd.github+json",
          },
        },
      );
      var prs = await safeJson(res);
      if (Array.isArray(prs) && prs.length && prs[0].number) {
        return { environment: "preview-pr-" + prs[0].number, onPreview: true };
      }
    } catch {
      /* degrade — unknown, never production */
    }
    return { environment: null, onPreview: true };
  }

  async function fetchSiteDeploy(token, environment) {
    if (!environment) return null;
    try {
      var dRes = await fetch(REST + "/deployments?environment=" + encodeURIComponent(environment) + "&per_page=1", {
        cache: "no-cache",
        headers: {
          Authorization: "token " + token,
          Accept: "application/vnd.github+json",
        },
      });
      var deps = await safeJson(dRes);
      if (!Array.isArray(deps) || !deps.length) return null;
      var sRes = await fetch(REST + "/deployments/" + deps[0].id + "/statuses?per_page=1", {
        cache: "no-cache",
        headers: {
          Authorization: "token " + token,
          Accept: "application/vnd.github+json",
        },
      });
      var st = await safeJson(sRes);
      if (!Array.isArray(st) || !st.length) return null;
      return {
        state: st[0].state,
        at: st[0].created_at,
        url: st[0].log_url || st[0].target_url || null,
      };
    } catch {
      return null;
    }
  }

  // Every draft branch's TIP sha, keyed by full ref, in ONE request. A PR's
  // `head.sha` in the /pulls list lags a push (GitHub updates it
  // asynchronously; the ref moves at once), so right after a re-save the
  // list names the previous commit — and if that one's checks failed, the
  // chip would say "Needs attention" for a publish already under way
  // (adamdaniel.ai#3857). Any failure returns {} and every row keeps the
  // list's sha, which is the behavior before this read existed.
  async function fetchBranchTips(token) {
    var tips = {};
    try {
      var res = await fetch(REST + "/git/matching-refs/heads/cms/", {
        cache: "no-cache",
        headers: {
          Authorization: "token " + token,
          Accept: "application/vnd.github+json",
        },
      });
      var refs = await safeJson(res);
      if (!Array.isArray(refs)) return tips;
      refs.forEach(function (r) {
        if (r && r.ref && r.object && r.object.sha) tips[r.ref] = r.object.sha;
      });
    } catch {
      /* degrade */
    }
    return tips;
  }

  // The file slug a posts editorial branch names, or "" for any other ref.
  // decodeURIComponent-safe: a ref with a stray `%` is kept as written.
  var POSTS_BRANCH_PREFIX = "cms/posts/";
  function branchSlug(ref) {
    var key = branchKey(ref);
    return key.indexOf("posts/") === 0 ? key.slice("posts/".length) : "";
  }

  // `<collection>/<slug>` for any editorial branch `cms/<collection>/<slug>`,
  // or "" for any other ref: the key every collection's status chip reads.
  var BRANCH_PREFIX = "cms/";
  function branchKey(ref) {
    ref = String(ref || "");
    if (ref.indexOf(BRANCH_PREFIX) !== 0) return "";
    var tail = ref.slice(BRANCH_PREFIX.length);
    if (tail.indexOf("/") <= 0) return "";
    try {
      return decodeURIComponent(tail);
    } catch {
      return tail;
    }
  }

  // Every open editorial PR, keyed `<collection>/<slug>` (`byKey`, what every
  // list's chip reads) and, for posts, by slug alone (`bySlug`, the shape
  // live-url-banner.js reads from the shared cache).
  async function fetchOpenPrBySlug(token) {
    return (await fetchOpenPrs(token)).bySlug;
  }

  // `ok` is false when GitHub did not answer with a list (refused, rate
  // limited, offline): that is not "no open PRs", and must not be read as one.
  async function fetchOpenPrs(token) {
    var map = {};
    var byKey = {};
    var ok = false;
    // In parallel with the /pulls read below; awaited only once it is needed.
    var tipsReady = fetchBranchTips(token);
    try {
      var res = await fetch(REST + "/pulls?state=open&per_page=100", {
        cache: "no-cache",
        headers: {
          Authorization: "token " + token,
          Accept: "application/vnd.github+json",
        },
      });
      var prs = await safeJson(res);
      if (!Array.isArray(prs)) return { bySlug: map, byKey: byKey, ok: false };
      ok = true;
      var tips = await tipsReady;
      prs.forEach(function (pr) {
        var ref = (pr.head && pr.head.ref) || "";
        // Decap editorial-workflow branches are `cms/posts/<slug>`, the
        // on-disk file slug — the convention publish-progress.js's
        // matchesEntry reads for the editor bar. Key on the WHOLE ref after
        // that prefix, decoded, which is what collectCards decodes a card's
        // slug from. An ASCII-only pattern here once dropped every draft
        // whose name kept an em dash, curly quotes or an emoji, and a draft
        // with no PR found reads as Live (#635); branches saved before
        // config.base.yml's `slug: {encoding: ascii}` still carry such names.
        var key = branchKey(ref);
        if (key) {
          // `labels`, `auto_merge` and the head sha come free in this same
          // response — they are what entry-status-model.js needs to tell a
          // Draft from a publish that is already on its way, so reading them
          // here costs nothing and saves a request per card.
          var labels = (pr.labels || []).map(function (l) {
            return typeof l === "string" ? l : l.name;
          });
          // No per-PR preview is built for a PR whose base is not the
          // default branch — publish-progress.js's `previewOnly` signal.
          var baseRef = (pr.base && pr.base.ref) || null;
          var defaultBranch = (pr.base && pr.base.repo && pr.base.repo.default_branch) || null;
          byKey[key] = {
            number: pr.number,
            url: pr.html_url,
            sha: tips["refs/heads/" + ref] || (pr.head && pr.head.sha) || null,
            armed:
              Boolean(pr.auto_merge) ||
              labels.indexOf("cms/ready") !== -1 ||
              labels.indexOf("decap-cms/pending_publish") !== -1,
            previewOnly:
              labels.indexOf("cms/preview-only") !== -1 ||
              Boolean(baseRef && defaultBranch && baseRef !== defaultBranch),
          };
          var slug = branchSlug(ref);
          if (slug) map[slug] = byKey[key];
        }
      });
    } catch (e) {
      console.warn("[posts-list-enhance] open pull requests unread: " + (e && e.message ? e.message : e));
      ok = false;
    }
    return { bySlug: map, byKey: byKey, ok: ok };
  }

  // Whether each open editorial PR's checks have already FAILED. Without
  // this the list can only ever say "Going live…", and an entry parked on
  // the manual regression-review gate would spin that phrase forever — the
  // §2.4 defect (claiming progress that is not happening) reintroduced on a
  // new surface.
  //
  // Bounded at CHECK_FETCH_CAP PRs per refresh. A collection with more open
  // drafts than that is not a normal state, and the degradation is in the
  // safe direction: the uncapped ones fall back to no check facts, so they
  // read as Draft / Going live rather than as a failure nobody can see.
  // Refreshes are cached for CACHE_TTL_MS and happen on nav-back or the ↻
  // button, never on a timer, so this is a handful of requests per session.
  var CHECK_FETCH_CAP = 10;
  async function fetchChecksForPrs(token, prBySlug) {
    // Any map of PRs: `byKey` covers every collection, `bySlug` only posts.
    var out = {};
    var seen = {};
    var slugs = Object.keys(prBySlug || {}).filter(function (slug) {
      var pr = prBySlug[slug];
      if (!pr || !pr.sha || seen[pr.sha]) return false;
      seen[pr.sha] = true;
      return true;
    });
    // In parallel: each read is independent, and one after another they held
    // the whole refresh for up to ten round trips.
    await Promise.all(
      slugs.slice(0, CHECK_FETCH_CAP).map(async function (slug) {
        var pr = prBySlug[slug];
        try {
          var res = await fetch(REST + "/commits/" + pr.sha + "/check-runs?per_page=100", {
            cache: "no-cache",
            headers: {
              Authorization: "token " + token,
              Accept: "application/vnd.github+json",
            },
          });
          var body = await safeJson(res);
          var runs = body && Array.isArray(body.check_runs) ? body.check_runs : [];
          out[pr.sha] = runs.some(function (r) {
            return (
              r.status === "completed" &&
              ["failure", "timed_out", "cancelled", "action_required", "stale"].indexOf(
                r.conclusion,
              ) !== -1
            );
          });
        } catch {
          /* degrade — no check facts for this PR */
        }
      }),
    );
    return out;
  }

  // The three groups of reads run at once, and the list repaints as each one
  // lands. A partial result is shown only once the open-PR map is known
  // (fresh, or from the previous refresh): without it badgeFor would call an
  // unpublished draft Live. The final result is the same as before.
  // Off the posts list only the open-PR reads run: they are all any other
  // list's chips need, and the post history and deploy reads are the posts
  // list's own.
  async function refreshRemote(cards, options) {
    var token = getToken();
    if (!token) return null;
    var postsList = !(options && options.chipsOnly);
    var data = Object.assign({}, memCache || (readCache() ? readCache().data : null) || {});
    function land(fields) {
      Object.assign(data, fields);
      if (data.prBySlug) {
        memCache = Object.assign({}, data);
        scheduleAugment();
      }
    }
    var prsAskedAt = Date.now();
    var reads = [
      fetchOpenPrs(token).then(function (prs) {
        // A failed read keeps the last map, which is not fresh, so Decap's
        // own draft record still counts; an empty one would call every
        // draft live.
        if (!prs.ok) return;
        land({ prBySlug: prs.bySlug, prByKey: prs.byKey, prsAskedAt: prsAskedAt });
        return fetchChecksForPrs(token, prs.byKey).then(function (checksFailedBySha) {
          land({ checksFailedBySha: checksFailedBySha });
        });
      }),
    ];
    if (postsList) {
      reads.push(
        fetchLastEdited(token, cards).then(function (lastEdited) {
          land({ lastEdited: lastEdited });
        }),
        deployTarget(token).then(function (target) {
          return fetchSiteDeploy(token, target.environment).then(function (siteDeploy) {
            land({ siteDeploy: siteDeploy, onPreview: target.onPreview });
          });
        }),
      );
    }
    await Promise.all(reads);
    data = {
      lastEdited: data.lastEdited,
      siteDeploy: data.siteDeploy,
      onPreview: data.onPreview,
      prBySlug: data.prBySlug,
      prByKey: data.prByKey,
      prsAskedAt: data.prsAskedAt,
      checksFailedBySha: data.checksFailedBySha,
    };
    memCache = data;
    writeCache(data);
    return data;
  }

  // ── rendering ────────────────────────────────────────────────────
  function ensureStyle() {
    if (document.getElementById("cms-ple-style")) return;
    var s = document.createElement("style");
    s.id = "cms-ple-style";
    s.textContent = [
      // The meta row sits under Decap's card link, outside that link's
      // 16px 20px padding, so it takes the same 20px inset (the badge was
      // flush with the card edge, clipped by its rounded corner); the
      // negative top margin tucks it under the title.
      ".cms-ple-meta{display:flex;flex-wrap:wrap;gap:var(--cms-ui-space-1) var(--cms-ui-space-3);",
      "align-items:center;margin:calc(-1 * var(--cms-ui-space-2)) 0 0;",
      "padding:0 20px var(--cms-ui-space-3);font-size:var(--cms-ui-text-sm);",
      "font-family:var(--cms-ui-font);color:var(--cms-ui-muted);}",
      // The status chip: the editor bar's own tint, word and rule, small.
      ".cms-ple-pill{display:inline-block;padding:0.0625rem var(--cms-ui-space-2);",
      "border:1px solid;border-radius:999px;font-weight:600;font-size:var(--cms-ui-text-xs);",
      "line-height:1.5;letter-spacing:0.01em;white-space:nowrap;}",
      // A card whose entry was read says its status in that chip, so Decap's
      // Draft / In review / Ready badge on the same card goes (see
      // "One status chip on every list").
      "li[data-cms-status] [class*='WorkflowBadge']{display:none !important;}",
      ".cms-ple-meta a{color:var(--cms-ui-accent);text-decoration:none;}",
      ".cms-ple-meta a:hover{text-decoration:underline;}",
      ".cms-ple-fixture-tag{color:#8250df;font-weight:600;}",
      // The "Advanced" disclosure keeps developer-facing links (GitHub diffs,
      // build logs) out of the owner's way (#649).
      ".cms-ple-advanced{display:inline-block;}",
      ".cms-ple-advanced>summary{cursor:pointer;color:var(--cms-ui-muted);}",
      ".cms-ple-advanced>span{display:inline-flex;flex-wrap:wrap;",
      "gap:var(--cms-ui-space-1) var(--cms-ui-space-3);margin-left:var(--cms-ui-space-2);}",
      // Decap's list cards are `calc(100% - 12px)` wide, up to its 682px
      // top-card width; the bar takes the same box so its edges line up
      // with the cards on a desktop and on a phone.
      "#cms-ple-bar{display:flex;flex-wrap:wrap;align-items:center;",
      "gap:var(--cms-ui-space-2) var(--cms-ui-space-4);box-sizing:border-box;",
      "width:calc(100% - 12px);max-width:682px;margin:0 0 var(--cms-ui-space-2);",
      "padding:var(--cms-ui-space-2) var(--cms-ui-space-3);",
      "border:1px solid var(--cms-ui-line);border-radius:var(--cms-ui-radius);",
      "background:var(--cms-ui-bg);font-family:var(--cms-ui-font);",
      "font-size:var(--cms-ui-text-sm);color:var(--cms-ui-muted);}",
      "#cms-ple-bar button{font:inherit;cursor:pointer;color:var(--cms-ui-accent);",
      "background:var(--cms-ui-surface);border:1px solid var(--cms-ui-line);",
      "border-radius:var(--cms-ui-radius);padding:var(--cms-ui-space-1) var(--cms-ui-space-3);}",
      "#cms-ple-bar button:hover{border-color:var(--cms-ui-accent);}",
      "#cms-ple-bar label{display:flex;align-items:center;gap:var(--cms-ui-space-2);",
      "cursor:pointer;}",
      // A finger needs a 44px target; a mouse keeps the compact row.
      "@media (pointer:coarse){#cms-ple-bar button,#cms-ple-bar label,",
      ".cms-ple-meta a{min-height:var(--cms-ui-tap);}",
      ".cms-ple-meta a{display:inline-flex;align-items:center;}",
      ".cms-ple-advanced>summary{line-height:var(--cms-ui-tap);}}",
      "body.cms-ple-hide-fixtures li[data-cms-ple-fixture='1']",
      "{display:none !important;}",
      // Drafts first: in editorial-workflow mode Decap renders the published
      // CardsGrid, then a SectionSeparator ("Unpublished Entries") and the
      // drafts' CardsGrid, all siblings in one plain <div>. Flex `order`
      // lifts the drafts above the published grid without moving a React
      // node; the bar and empty note stay on top. Trade-off: tab and screen
      // reader order still follow the DOM (published first).
      "div:has(>[class*='SectionSeparator']){display:flex;flex-direction:column;}",
      "div:has(>[class*='SectionSeparator'])>#cms-ple-bar,",
      "div:has(>[class*='SectionSeparator'])>#cms-ple-empty{order:-3;}",
      "div:has(>[class*='SectionSeparator'])>[class*='CardsGrid']{order:1;}",
      "div:has(>[class*='SectionSeparator'])>[class*='SectionSeparator']~[class*='CardsGrid']",
      "{order:-1;}",
      // No group headings: Decap's "Unpublished Entries" was a fourth word
      // for Draft, and every card in that group says Draft already.
      "div:has(>[class*='SectionSeparator'])>[class*='SectionSeparator']{display:none;}",
    ].join("");
    document.head.appendChild(s);
  }

  function showFixtures() {
    try {
      return localStorage.getItem(SHOW_FIXTURES_KEY) === "1";
    } catch {
      return false;
    }
  }

  function applyHideClass() {
    document.body.classList.toggle("cms-ple-hide-fixtures", !showFixtures());
  }

  function listUl(cards) {
    for (var i = 0; i < cards.length; i++) {
      var ul = cards[i].li && cards[i].li.closest("ul");
      if (ul) return ul;
    }
    return null;
  }

  // Cache the last-rendered bar HTML and only rewrite when changed.
  // Without this guard the document.body MutationObserver fires on every
  // `bar.innerHTML = …` write, schedules another augment(), which writes
  // identical HTML again — a self-sustaining ~60 Hz re-parse loop that
  // detaches the checkbox / Refresh button mid-tap on iOS Safari so the
  // synthesized click lands on a disconnected element (issue: posts
  // list looked read-only — taps did nothing). Same pattern decorate()
  // below and live-url-banner.js use.
  var lastBarHTML = null;

  function publishingBarCopy() {
    return {
      signedOut: "Sign in to see publishing details",
      loading: "Loading publishing details…",
      refreshTitle: "Refresh latest edits and publishing details",
    };
  }

  // The words that follow the destination in the bar's summary, e.g.
  // "example.com updated 5m ago". The time is when GitHub recorded this
  // state, so each phrase must read true with "<n> ago" after it. Covers
  // every deployment status GitHub documents: `inactive` is the state an
  // earlier update moves to once a newer one replaces it. Anything else is a
  // state this code does not know, and the honest answer is that it does not
  // know (#534) — never a phrase that reads as if something happened.
  var UNKNOWN_STATE_WORD = "update status unknown";
  var SAFE_LINK_URL = /^https:\/\/[^\/?#@\\\s]+(?:[\/?#]|$)/i;

  function publishingStateWord(state) {
    if (state === "success") return "updated";
    if (state === "failure" || state === "error") return "update did not finish";
    if (state === "in_progress") return "update started";
    if (state === "queued" || state === "pending") return "update requested";
    if (state === "inactive") return "update replaced by a newer one";
    return UNKNOWN_STATE_WORD;
  }

  // A small disclosure for links meant for developers. `inner` is
  // already-escaped markup built by the caller.
  function advancedHTML(inner) {
    return (
      '<details class="cms-ple-advanced" data-testid="cms-ple-advanced">' +
      "<summary>Advanced</summary><span>" +
      inner +
      "</span></details>"
    );
  }

  function publishingSummaryHTML(deploy, destination) {
    var copy = publishingBarCopy();
    if (!deploy) return '<span style="color:var(--cms-ui-subtle)">' + copy.signedOut + "</span>";
    var word = publishingStateWord(deploy.state);
    var stateWord = word;
    var advanced = "";
    // The URL is whatever a workflow wrote as the status's log_url or
    // target_url; only an https: one becomes a link (no javascript:, no
    // http:), and anything else leaves the words plain. The authority may
    // not carry userinfo (`https://user:pw@host/`), which can disguise the
    // real host; `\` is excluded because browsers read it as `/`.
    if (typeof deploy.url === "string" && SAFE_LINK_URL.test(deploy.url)) {
      // The link goes to a build log, not a page the owner can use, so it
      // sits behind "Advanced" and the words stay plain (#649).
      advanced = advancedHTML(
        '<a href="' + esc(deploy.url) + '" target="_blank" rel="noopener">View technical details</a>',
      );
    }
    // "unknown 5m ago" would read as if the status became unknown then; the
    // time is only when GitHub last reported something.
    var ago = timeAgo(deploy.at);
    var when = !ago ? "" : word === UNKNOWN_STATE_WORD ? " (last reported " + ago + ")" : " " + ago;
    return esc(destination) + " " + stateWord + esc(when) + advanced;
  }

  // The bar's summary. "Sign in" only when there IS no token: a signed-in
  // editor whose first read has not landed, or whose read found no
  // deployment (a failed read, or a deployment with no status yet), was told
  // to sign in — the false negative #642 reported after a delete, which
  // lands on the list before any read for it has finished.
  function publishingBarHTML(remote, signedIn) {
    var copy = publishingBarCopy();
    if (!signedIn) return publishingSummaryHTML(null);
    if (!remote) return '<span style="color:var(--cms-ui-subtle)">' + copy.loading + "</span>";
    var names = window.CMSHostname;
    var host = names ? (remote.onPreview ? names.destination() : names.canonical()) : "Published destination";
    if (!remote.siteDeploy) return esc(host) + " " + UNKNOWN_STATE_WORD;
    return publishingSummaryHTML(remote.siteDeploy, host);
  }

  function ensureBar(cards, fixtureCount) {
    var ul = listUl(cards);
    if (!ul || !ul.parentNode) return;
    var bar = document.getElementById("cms-ple-bar");
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "cms-ple-bar";
      ul.parentNode.insertBefore(bar, ul);
      lastBarHTML = null;
    } else if (bar.nextElementSibling !== ul && bar.parentNode === ul.parentNode) {
      ul.parentNode.insertBefore(bar, ul);
    }
    var cached = readCache();
    var deployHtml = publishingBarHTML(memCache || (cached && cached.data) || null, Boolean(getToken()));
    var copy = publishingBarCopy();
    var nextHTML =
      '<strong style="color:var(--cms-ui-text)">Posts</strong>' +
      '<label title="Test posts the site uses to check itself. ' +
      'They are hidden unless you tick this box.">' +
      '<input type="checkbox" id="cms-ple-show-fixtures"' +
      (showFixtures() ? " checked" : "") +
      " /> Show automated-test posts (" +
      fixtureCount +
      ")</label>" +
      '<button type="button" id="cms-ple-refresh" title="' +
      copy.refreshTitle +
      '">↻ Refresh</button>' +
      '<span id="cms-ple-deploy">' +
      deployHtml +
      "</span>";
    if (nextHTML !== lastBarHTML) {
      // eslint-disable-next-line no-unsanitized/property -- every dynamic value in `nextHTML` (deploy state/url/age) is run through the HTML-escaping `esc()` helper; the rest is static markup.
      bar.innerHTML = nextHTML;
      lastBarHTML = nextHTML;
    }

    var cb = bar.querySelector("#cms-ple-show-fixtures");
    if (cb && !cb.__wired) {
      cb.__wired = true;
      cb.addEventListener("change", function () {
        try {
          localStorage.setItem(SHOW_FIXTURES_KEY, cb.checked ? "1" : "0");
        } catch {
          /* ignore */
        }
        applyHideClass();
      });
    }
    var rb = bar.querySelector("#cms-ple-refresh");
    if (rb && !rb.__wired) {
      rb.__wired = true;
      rb.addEventListener("click", function () {
        rb.disabled = true;
        rb.textContent = "↻ …";
        refreshRemote(collectCards())
          .catch(function (e) {
            console.warn("[posts-list-enhance] refresh failed: " + (e && e.message ? e.message : e));
          })
          .then(function () {
            rb.disabled = false;
            rb.textContent = "↻ Refresh";
            // Invalidate the bar cache so the next augment() repaints
            // the deploy/PR spans with the freshly-fetched data even if
            // the rest of the HTML hash happens to match.
            lastBarHTML = null;
            scheduleAugment();
          });
      });
    }
  }

  // ── ONE vocabulary (docs/PUBLISHING-UX.md §3.1) ────────────────────────
  //
  // A card says its status once, in the word the editor's bar uses for the
  // same entry: entry-status-model.js derives it from the card's own entry
  // (entryFromCard: has it a draft, is it switched off, is it scheduled) and
  // the open-PR facts fetchOpenPrs + fetchChecksForPrs carry (is a publish
  // on its way, did a check fail). Decap's Draft / In review / Ready badge
  // and a separate Hidden chip used to sit beside it; both are gone.
  //
  // A Live entry gets no chip: it is the ordinary state, and a list where
  // every row says "Live" hides the rows that need something.
  //
  // With no entry (the card could not be read) the summary's Hidden suffix
  // is the fallback for posts, and nothing at all is claimed otherwise; the
  // card then keeps Decap's own badge (`data-cms-status` stays unset).
  //
  // Only posts are ever Scheduled: scripts/publish_scheduled_posts.py scans
  // `_posts/` alone, so a date on any other collection shows nothing.
  var SCHEDULABLE = "posts";

  // When the editor last arrived on a list or search (page load counts).
  var visitStartedAt = Date.now();

  function prMapIsFresh(remote) {
    return Boolean(
      remote && remote.prByKey && typeof remote.prsAskedAt === "number" && remote.prsAskedAt >= visitStartedAt,
    );
  }

  function chipFacts(card, remote) {
    var entry = card.entry;
    var collection = (entry && entry.collection) || card.collection || "posts";
    var slug = (entry && entry.slug) || card.slug;
    var pr = null;
    if (remote) {
      pr = (remote.prByKey && remote.prByKey[collection + "/" + slug]) || null;
      if (!pr && collection === "posts" && remote.prBySlug) {
        pr = remote.prBySlug[slug] || remote.prBySlug[urlSlug(slug)] || null;
      }
    }
    var published = entry ? entry.published : card.state && card.state.live === false ? false : undefined;
    // Decap's own list of drafts is read once per page load and never hears
    // of a publish: publish-button.js arms the PR over REST and auto-merge
    // merges it, so Decap still calls the entry a draft until a reload. A PR
    // map asked for after the editor came back to this list is newer than
    // any save, so it alone decides. Until one lands (a cold load, the
    // moment back from the editor, the local backend) Decap's word counts
    // too, or a draft saved a moment ago would read live.
    var fresh = prMapIsFresh(remote);
    var draft = Boolean(entry && entry.draft);
    return {
      hasOpenPr: fresh ? Boolean(pr) : Boolean(pr) || draft,
      armed: pr ? Boolean(pr.armed) : !fresh && Boolean(entry && entry.workflowStatus === "pending_publish"),
      merged: false,
      checksFailed: Boolean(pr && pr.sha && remote.checksFailedBySha && remote.checksFailedBySha[pr.sha]),
      mergeConflict: false,
      awaitingReviewGate: false,
      deployState: null,
      startedAt: null,
      published: published,
      publishDate: entry && collection === SCHEDULABLE ? entry.publishDate : undefined,
    };
  }

  // { status, label, tone } for the card, or null when nothing is known.
  // `label` is "" for a Live entry: it has a status but no chip.
  function badgeFor(card, remote) {
    var model = window.CMSEntryStatus;
    if (!model || (!card.entry && !card.state)) return null;
    var facts = chipFacts(card, remote);
    // The publication host, so every sentence derive() builds names the site
    // this admin publishes to, like the editor bar's.
    var status = model.derive(
      facts,
      Object.assign(
        { now: Date.now(), contact: window.CMS_SUPPORT_CONTACT || null },
        window.CMSHostname
          ? {
              currentHostname: window.CMSHostname.destination(),
              canonicalHostname: window.CMSHostname.canonical(),
            }
          : {},
      ),
    ).status;
    return {
      status: status,
      label: status === model.STATUS.LIVE ? "" : model.statusLabel(status, facts),
      tone: model.STATUS_TONES[status],
    };
  }

  function chipHTML(badge) {
    if (!badge || !badge.label) return "";
    var t = badge.tone || {};
    return (
      '<span class="cms-ple-pill" data-status="' + esc(badge.status) + '" style="background:' + t.bg +
      ";color:" + t.fg + ";border-color:" + t.rule + '">' + esc(badge.label) + "</span>"
    );
  }

  // Is the card's entry shown on the site once its changes are published?
  // The card's own entry when it could be read, the summary otherwise.
  function shownOnSite(card) {
    if (card.entry) return card.entry.published !== false;
    return Boolean(card.state && card.state.live);
  }

  // The card's meta-row markup. Pure (no DOM), so the unit test can pin it.
  function metaHTML(card, remote) {
    var bits = [];
    var chip = chipHTML(badgeFor(card, remote));
    if (chip) bits.push(chip);
    // Prefer the front-matter date (what the site prints); the file name's
    // prefix is only the fallback while that has not been read yet.
    var fmDate = remote && remote.lastEdited && remote.lastEdited[card.filePath];
    fmDate = fmDate && fmDate.fmDate;
    if (fmDate) {
      bits.push('<span title="Post date (from the post\'s front matter)">' + esc(fmDate) + "</span>");
    } else if (card.postDate) {
      bits.push('<span title="Post date (from the post\'s file name)">' + esc(card.postDate) + "</span>");
    }
    if (card.isFixture) {
      bits.push('<span class="cms-ple-fixture-tag">automated test</span>');
    }
    var pub = publicUrl(card);
    var shown = shownOnSite(card);
    // A post can carry `published: true` while its only version still sits
    // in an unmerged editorial PR (never reached `main`), and a View link
    // there would 404. The card's own entry knows (`onMain`); without it,
    // `le` — this file's entry in remote.lastEdited, which exists only once
    // GraphQL's `history` finds a commit for this path on `main` — confirms
    // a post that has an open PR, and with no remote data at all the
    // pre-existing summary-only view is kept.
    var le = remote && remote.lastEdited && remote.lastEdited[card.filePath];
    var pr =
      remote &&
      remote.prBySlug &&
      (remote.prBySlug[card.slug] || remote.prBySlug[urlSlug(card.slug)]);
    var onMain = card.entry ? card.entry.onMain : !remote || le || !pr;
    if (pub && shown && onMain) {
      bits.push(
        '<a href="' +
          esc(pub) +
          '" target="_blank" rel="noopener" ' +
          'title="Open the post on ' +
          esc(destinationName()) +
          '">View ↗</a>',
      );
    }
    if (le && le.date) {
      bits.push(
        '<span title="When this post was last changed">edited ' +
          esc(timeAgo(le.date)) +
          "</span>",
      );
    }
    // The per-PR preview build mirrors production's publish semantics (see
    // e2e/cms-unpublish-republish-preview.spec.js): a `published: false`
    // entry is built at NEITHER prod NOR the preview env, so a switched-off
    // draft gets no link. A preview-only PR has no preview-pr<N> at all
    // (#642): Live Preview in the editor is its preview. An address the list
    // cannot work out (urlPath → null) gets no link either.
    var previewPath = urlPath(card);
    if (pr && !pr.previewOnly && shown && previewPath) {
      bits.push(
        '<a href="https://preview-pr' +
          esc(pr.number) +
          "." +
          window.CMS_APEX +
          esc(previewPath) +
          '" target="_blank" rel="noopener" title="Opens a preview of ' +
          'your unpublished changes">Preview ↗</a>',
      );
    }
    return bits.join("");
  }

  function decorate(card, remote) {
    var li = card.li;
    if (!li) return;
    markStatus(li, card.entry);
    var meta = li.querySelector(":scope > .cms-ple-meta");
    if (!meta) {
      meta = document.createElement("div");
      meta.className = "cms-ple-meta";
      li.appendChild(meta);
    }
    var next = metaHTML(card, remote);
    // eslint-disable-next-line no-unsanitized/property -- every dynamic value in `metaHTML`'s markup (PR numbers, URLs, slugs, dates, timestamps) is run through the HTML-escaping `esc()` helper; the rest is static markup.
    if (meta.innerHTML !== next) meta.innerHTML = next;
  }

  // ── One status chip on every list ───────────────────────────────────
  // Every other collection list, and global search, gets the same chip in
  // the same place (a row under the title), so a Page, a Tag or a jodidaniel
  // .com Event says its status in the same word as a Post. A card whose
  // entry was read is marked `data-cms-status`, which is what hides Decap's
  // own badge on it (ensureStyle); an unread card keeps that badge.
  function markStatus(li, entry) {
    var want = entry ? "1" : null;
    if (li.getAttribute("data-cms-status") !== want) {
      if (want) li.setAttribute("data-cms-status", want);
      else li.removeAttribute("data-cms-status");
    }
  }

  function decorateStatusOnly(remote) {
    var anchors = document.querySelectorAll('a[href*="#/collections/"][href*="/entries/"]');
    for (var i = 0; i < anchors.length; i++) {
      var a = anchors[i];
      var li = a.closest("li");
      if (!li) continue;
      var entry = entryFromCard(li);
      markStatus(li, entry);
      var next = entry ? chipHTML(badgeFor({ entry: entry, slug: entry.slug, collection: entry.collection }, remote)) : "";
      var row = li.querySelector(":scope > .cms-ple-meta");
      if (!next) {
        if (row) row.parentNode.removeChild(row);
        continue;
      }
      if (!row) {
        row = document.createElement("div");
        row.className = "cms-ple-meta";
        li.appendChild(row);
      }
      // eslint-disable-next-line no-unsanitized/property -- chipHTML escapes the status and label with `esc()`; the tone values are fixed CSS variables from entry-status-model.js.
      if (row.innerHTML !== next) row.innerHTML = next;
    }
  }

  // The list's own empty state. Every card is a hidden automated-test
  // fixture (the default, or the "Automated tests" filter while the toggle
  // is off), so the list would otherwise be blank with no explanation (#650).
  function emptyStateText(cards, show) {
    if (show || !cards.length) return "";
    for (var i = 0; i < cards.length; i++) if (!cards[i].isFixture) return "";
    return (
      "No posts match. " +
      cards.length +
      " automated-test " +
      (cards.length === 1 ? "post is" : "posts are") +
      " hidden — tick “Show automated-test posts” to see " +
      (cards.length === 1 ? "it." : "them.")
    );
  }

  function ensureEmptyState(cards) {
    var ul = listUl(cards);
    if (!ul || !ul.parentNode) return;
    var text = emptyStateText(cards, showFixtures());
    var el = document.getElementById("cms-ple-empty");
    if (!text) {
      if (el && el.parentNode) el.parentNode.removeChild(el);
      return;
    }
    if (!el) {
      el = document.createElement("div");
      el.id = "cms-ple-empty";
      el.setAttribute("data-testid", "posts-list-empty");
      el.setAttribute("role", "status");
      el.setAttribute("style", "margin:0 0 var(--cms-ui-space-2);padding:var(--cms-ui-space-2) var(--cms-ui-space-3);color:var(--cms-ui-muted);font-size:var(--cms-ui-text-sm);");
      ul.parentNode.insertBefore(el, ul);
    }
    if (el.textContent !== text) el.textContent = text;
  }

  // Move fixture rows to the END of the list (still in the DOM, still
  // navigable by direct URL) so that with fixtures hidden the FIRST
  // `a[href*="…/entries/"]` is a visible real post — the contract
  // cms-smoke / manual-walkthrough-contributor rely on.
  function reorderFixturesLast(cards) {
    var ul = listUl(cards);
    if (!ul) return;
    // Tag fixtures (and untag former ones), collecting them in list order.
    var fixtureLis = [];
    for (var i = 0; i < cards.length; i++) {
      var c = cards[i];
      if (!c.li) continue;
      if (c.isFixture) {
        c.li.setAttribute("data-cms-ple-fixture", "1");
        fixtureLis.push(c.li);
      } else if (c.li.getAttribute("data-cms-ple-fixture") === "1") {
        c.li.removeAttribute("data-cms-ple-fixture");
      }
    }
    // Idempotency guard — only mutate when the fixtures are NOT already a
    // contiguous tail (i.e. some non-fixture <li> still follows a fixture).
    // The earlier "append every fixture whose li !== lastElementChild"
    // form never reached a fixed point with ≥2 fixtures: it moved the
    // second-to-last fixture to last on every pass, swapping the final two
    // forever. Each move mutated the list, re-firing the document.body
    // MutationObserver → scheduleAugment() → reorderFixturesLast() again, a
    // ~60 Hz reorder/reflow loop that pegged the main thread (worst at the
    // 3K admin viewport, where Decap never settled and the post-login
    // sidebar links never became visible within the e2e step budget).
    var kids = ul.children;
    var seenFixture = false;
    var settled = true;
    for (var k = 0; k < kids.length; k++) {
      var isFixtureLi =
        kids[k].getAttribute && kids[k].getAttribute("data-cms-ple-fixture") === "1";
      if (isFixtureLi) {
        seenFixture = true;
      } else if (seenFixture) {
        settled = false;
        break;
      }
    }
    if (settled) return;
    for (var j = 0; j < fixtureLis.length; j++) ul.appendChild(fixtureLis[j]);
  }

  // Global search (`#/search/<q>`) lists the same automated-test posts, plus
  // the E2E collection's entries, that the posts list hides. Tag their rows
  // with the list's own marker so the same rule, and the same "Show
  // automated-test posts" choice, hides them there too.
  function tagSearchFixtures() {
    var anchors = document.querySelectorAll('a[href*="#/collections/"]');
    var found = false;
    for (var i = 0; i < anchors.length; i++) {
      var a = anchors[i];
      var m = /#\/collections\/([^/?#]+)\/entries\/([^?#]+)/.exec(a.getAttribute("href") || "");
      if (!m) continue;
      var slug;
      try {
        slug = decodeURIComponent(m[2]);
      } catch {
        slug = m[2];
      }
      var node = summaryNode(titleHeading(a));
      var fixture =
        m[1] === "e2e" ||
        (m[1] === "posts" &&
          (FIXTURE_SLUG_RE.test(slug) || FIXTURE_TITLE_RE.test(node ? node.nodeValue : "")));
      var li = a.closest("li") || a.parentElement;
      if (!li) continue;
      if (fixture) {
        found = true;
        if (li.getAttribute("data-cms-ple-fixture") !== "1") li.setAttribute("data-cms-ple-fixture", "1");
      } else if (li.getAttribute("data-cms-ple-fixture") === "1") {
        li.removeAttribute("data-cms-ple-fixture");
      }
    }
    if (found) {
      ensureStyle();
      applyHideClass();
    }
  }

  // ── Quick-add: hide the E2E item only ────────────────────────────
  function hideE2EQuickAdd() {
    var items = document.querySelectorAll('[role="menuitem"]');
    for (var i = 0; i < items.length; i++) {
      var el = items[i];
      var txt = (el.textContent || "").trim();
      // Header Quick-add uses label_singular ("E2E Canary"); the
      // /workflow board "New Post" menu uses the collection label
      // ("[E2E TEST FIXTURES — DO NOT EDIT]"). Match either, and
      // nothing else (Post / Tag / Project / Page / the Filter-by
      // items are untouched).
      if (txt === "E2E Canary" || /E2E TEST FIXTURES/i.test(txt)) {
        el.style.setProperty("display", "none", "important");
      }
    }
  }

  // ── orchestration ────────────────────────────────────────────────
  // requestAnimationFrame never fires in a background tab, so a pass scheduled
  // there, or scheduled just before the tab went to the back, waited until the
  // editor returned (#644). A hidden tab paints nothing, so the next task is
  // as good as the next frame; `pending` makes whichever runs first the only
  // pass.
  var pending = false;
  function runAugment() {
    if (!pending) return;
    pending = false;
    try {
      augment();
    } catch (e) {
      console.warn("[posts-list-enhance] augment error: " + (e && e.message ? e.message : e));
    }
  }
  function scheduleAugment() {
    if (pending) return;
    pending = true;
    if (document.hidden) setTimeout(runAugment, 0);
    else requestAnimationFrame(runAugment);
  }
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) runAugment();
  });

  // Any route that lists entry cards: a collection's list, its filtered or
  // searched list, and global search.
  function isAnyListRoute() {
    var h = window.location.hash || "";
    return /^#\/collections\/[^/]+(\/?$|\/filter\/|\/search\/)/.test(h) || /^#\/search\//.test(h);
  }

  function augment() {
    hideE2EQuickAdd();
    if (!isPostsListRoute()) {
      if (isAnyListRoute()) {
        // Every list gets the drafts-first order and the chip styles.
        ensureStyle();
        // A chip that cannot be drawn must not stop the carrier trim and the
        // search-fixture tagging below.
        try {
          decorateStatusOnly(memCache || (readCache() ? readCache().data : null));
        } catch (e) {
          console.warn("[posts-list-enhance] could not draw the status chips: " + (e && e.message ? e.message : e));
        }
      }
      hideCarrierOutsideList();
      if (/^#\/search\//.test(window.location.hash || "")) tagSearchFixtures();
      return;
    }
    var cards = collectCards();
    if (!cards.length) return;
    if (refreshArmed) refreshWhenCards();
    ensureStyle();
    applyHideClass();

    var remote = memCache || (readCache() ? readCache().data : null);

    var fixtureCount = 0;
    for (var i = 0; i < cards.length; i++) {
      if (cards[i].isFixture) fixtureCount++;
      decorate(cards[i], remote);
    }
    reorderFixturesLast(cards);
    ensureBar(cards, fixtureCount);
    ensureEmptyState(cards);
  }

  // First land on the list (incl. returning from an entry editor):
  // refresh the batched remote data, per issue #1042 ("Update when
  // returning to post list from edit post").
  var lastWasList = false;
  // A cold load reaches the list before Decap has rendered a card. A refresh
  // then would read no post history and cache that empty answer for
  // CACHE_TTL_MS, so it waits for the first pass that finds cards.
  var refreshArmed = false;
  function refreshWhenCards() {
    var cards = collectCards();
    if (!cards.length) {
      refreshArmed = true;
      return;
    }
    refreshArmed = false;
    refreshRemote(cards)
      .catch(function (e) {
        console.warn("[posts-list-enhance] refresh failed: " + (e && e.message ? e.message : e));
      })
      .then(scheduleAugment);
  }
  // Any other list needs only the open-PR facts for its chips, read once on
  // the way in (from an entry, or on first load); moving between lists
  // reuses them.
  var lastWasAnyList = false;
  function refreshChips() {
    refreshRemote([], { chipsOnly: true })
      .catch(function (e) {
        console.warn("[posts-list-enhance] status refresh failed: " + (e && e.message ? e.message : e));
      })
      .then(scheduleAugment);
  }
  function onRoute() {
    var nowList = isPostsListRoute();
    var nowAnyList = isAnyListRoute();
    if (nowAnyList && !lastWasAnyList) visitStartedAt = Date.now();
    if (nowList && !lastWasList) {
      // entered the list — kick a remote refresh, then re-render.
      refreshWhenCards();
    } else if (nowAnyList && !nowList && !lastWasAnyList) {
      refreshChips();
    }
    if (!nowList) refreshArmed = false;
    lastWasList = nowList;
    lastWasAnyList = nowAnyList;
    scheduleAugment();
  }

  // Synchronous fixture-reorder pre-pass: runs inside the
  // MutationObserver callback BEFORE the rAF-debounced full augment.
  // Without this, Decap's React renders the entries list, our
  // scheduleAugment queues an rAF, and there's a ~16 ms window where
  // a fixture `<li>` sits at the head of the list — long enough for
  // an e2e spec doing `a[href*="…/entries/"]`.first().click() to
  // resolve to (and try to click) a CSS-hidden fixture anchor. The
  // reorder is idempotent — `c.li !== ul.lastElementChild` short-
  // circuits, so an already-correct order produces no DOM mutation
  // and no observer re-fire. Full augment (decorate, ensureBar) keeps
  // its rAF debounce.
  // The same pre-pass takes the carried front matter off a card title on
  // global search before the browser paints it. Only there: any other route
  // does no work inline (e2e/admin-hidden-tab.test.js).
  function syncFixtureReorder() {
    if (!isPostsListRoute()) {
      if (/^#\/search\//.test(window.location.hash || "")) hideCarrierOutsideList();
      return;
    }
    var cards = collectCards();
    if (cards.length) reorderFixturesLast(cards);
  }

  // Test hook (e2e/posts-list-branch-tip.test.js), the same shape as
  // publish-button.js's window.__publishButton.
  window.__postsListEnhance = {
    badgeFor: badgeFor,
    chipFacts: chipFacts,
    chipHTML: chipHTML,
    entryFromCard: entryFromCard,
    decorateStatusOnly: decorateStatusOnly,
    branchKey: branchKey,
    fetchOpenPrs: fetchOpenPrs,
    metaHTML: metaHTML,
    emptyStateText: emptyStateText,
    stripSummarySuffix: stripSummarySuffix,
    stateFromSummary: stateFromSummary,
    splitSummary: splitSummary,
    collectCards: collectCards,
    urlPath: urlPath,
    hideSummarySuffix: hideSummarySuffix,
    hideCarrierOutsideList: hideCarrierOutsideList,
    frontMatterDate: frontMatterDate,
    fetchLastEdited: fetchLastEdited,
    fetchOpenPrBySlug: fetchOpenPrBySlug,
    publishingBarCopy: publishingBarCopy,
    publishingBarHTML: publishingBarHTML,
    publishingSummaryHTML: publishingSummaryHTML,
    decorate: decorate,
    deployTarget: deployTarget,
    refreshRemote: refreshRemote,
  };

  window.addEventListener("hashchange", onRoute);
  new MutationObserver(function () {
    try {
      syncFixtureReorder();
    } catch {
      /* swallow — never let our hook block Decap's own updates */
    }
    scheduleAugment();
  }).observe(document.body, {
    childList: true,
    subtree: true,
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", onRoute, { once: true });
  } else {
    onRoute();
  }
})();

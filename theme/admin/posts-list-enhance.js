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
 *   - a status pill (Published / Draft / Scheduled), derived from the
 *     summary text the `summary:` template already encodes;
 *   - the post's date, parsed from its file name's `YYYY-MM-DD-` prefix
 *     (the summary template can no longer safely carry it on WebKit —
 *     see config.base.yml's summary comment);
 *   - a one-click "View ↗" link to the live post URL (computed
 *     from the slug, mirroring admin/live-url-derive.js's math);
 *   - "edited <ago>" — the last commit that touched the post's file
 *     on `main`, plus the PR that commit was merged in (one batched
 *     GitHub GraphQL query, `history` + `associatedPullRequests`, for
 *     every visible post);
 *   - "view published changes" — the GitHub diff (Files-changed tab)
 *     of that merged PR. Shown only when the post is actually live on
 *     `main` (an unpublished draft has no merged PR, so it is omitted
 *     there); rendered BEFORE "preview draft" when both are present;
 *   - "preview draft ↗" — the per-PR preview environment for the
 *     post's open editorial-workflow PR, if any (GitHub REST, one
 *     `pulls` call) — `https://preview-pr<N>.adamdaniel.ai/blog/<slug>/`.
 *     Only a PR into the default branch gets one: a draft saved on a
 *     preview admin (`cms/preview-only`) gets a pointer to Live Preview
 *     instead of a link to a host that is never built (#642);
 *   - "view draft changes" — the GitHub diff (Files-changed tab) of
 *     that same open editorial-workflow PR;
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
  var SCHEDULED_SUFFIX_RE = /—\s*Scheduled\s*$/;

  function stateFromSummary(text) {
    var t = splitSummary(text).text;
    if (SCHEDULED_SUFFIX_RE.test(t)) return { label: "Scheduled", color: "var(--cms-ui-warning, #9a6700)", live: false };
    if (HIDDEN_SUFFIX_RE.test(t)) return { label: "Hidden", color: "var(--cms-ui-muted, #57606a)", live: false };
    return { label: "Published", color: "var(--cms-ui-success, #1a7f37)", live: true };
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
  // (`#/search/<q>`) renders the same cards — gets no dashboard, so there
  // the status suffix stays (nothing else says Hidden) and only the carried
  // front matter, which is data and not copy, comes off.
  function hideCarrierOutsideList() {
    var anchors = document.querySelectorAll('a[href*="#/collections/posts/entries/"]');
    for (var i = 0; i < anchors.length; i++) {
      var node = summaryNode(titleHeading(anchors[i]));
      if (!node) continue;
      var at = node.nodeValue.indexOf(CARRIER);
      if (at !== -1) node.nodeValue = node.nodeValue.slice(0, at).replace(/\s+$/, "");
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
        ") { nodes { committedDate url" +
        " associatedPullRequests(first: 1) { nodes { number url } } } }"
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
          // associatedPullRequests(first:1) on the last main commit =
          // the PR whose merge published the current live version of
          // this file. GraphQL `PullRequest.url` is the html URL
          // (https://github.com/<repo>/pull/<n>); appending `/files`
          // in decorate() yields its Files-changed diff.
          var prNode =
            node.associatedPullRequests &&
            node.associatedPullRequests.nodes &&
            node.associatedPullRequests.nodes[0];
          var blob = j.data.repository["b" + idx];
          out[fp] = {
            fmDate: frontMatterDate(blob && blob.text),
            date: node.committedDate,
            url: node.url,
            pr: prNode ? { number: prNode.number, url: prNode.url } : null,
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
      var res = await fetch(REST + "/git/matching-refs/heads/cms/posts/", {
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
    ref = String(ref || "");
    if (ref.indexOf(POSTS_BRANCH_PREFIX) !== 0) return "";
    var tail = ref.slice(POSTS_BRANCH_PREFIX.length);
    try {
      return decodeURIComponent(tail);
    } catch {
      return tail;
    }
  }

  async function fetchOpenPrBySlug(token) {
    var map = {};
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
      if (!Array.isArray(prs)) return map;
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
        var slug = branchSlug(ref);
        if (slug) {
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
          map[slug] = {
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
        }
      });
    } catch {
      /* degrade */
    }
    return map;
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
  async function refreshRemote(cards) {
    var token = getToken();
    if (!token) return null;
    var data = Object.assign({}, memCache || (readCache() ? readCache().data : null) || {});
    function land(fields) {
      Object.assign(data, fields);
      if (data.prBySlug) {
        memCache = Object.assign({}, data);
        scheduleAugment();
      }
    }
    await Promise.all([
      fetchOpenPrBySlug(token).then(function (prBySlug) {
        land({ prBySlug: prBySlug });
        return fetchChecksForPrs(token, prBySlug).then(function (checksFailedBySha) {
          land({ checksFailedBySha: checksFailedBySha });
        });
      }),
      fetchLastEdited(token, cards).then(function (lastEdited) {
        land({ lastEdited: lastEdited });
      }),
      deployTarget(token).then(function (target) {
        return fetchSiteDeploy(token, target.environment).then(function (siteDeploy) {
          land({ siteDeploy: siteDeploy, onPreview: target.onPreview });
        });
      }),
    ]);
    data = {
      lastEdited: data.lastEdited,
      siteDeploy: data.siteDeploy,
      onPreview: data.onPreview,
      prBySlug: data.prBySlug,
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
      ".cms-ple-pill{display:inline-block;padding:0.125rem var(--cms-ui-space-2);",
      "border-radius:999px;font-weight:600;font-size:var(--cms-ui-text-xs);",
      "letter-spacing:0.02em;color:var(--cms-ui-on-accent, #fff);}",
      // A modifier is the editor's OWN choice, not the system's state, so it
      // reads as an outlined chip rather than a second filled pill — one
      // filled pill per row keeps "which one is the status" unambiguous.
      ".cms-ple-modifier{display:inline-block;padding:0.0625rem var(--cms-ui-space-2);",
      "border-radius:999px;font-weight:600;font-size:var(--cms-ui-text-xs);",
      "letter-spacing:0.02em;color:var(--cms-ui-muted);border:1px solid var(--cms-ui-line);}",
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
      "div:has(>[class*='SectionSeparator'])>[class*='SectionSeparator']{order:-2;}",
      "div:has(>[class*='SectionSeparator'])>[class*='SectionSeparator']~[class*='CardsGrid']",
      "{order:-1;}",
      // Decap gives the published grid no heading of its own; below the
      // drafts it needs one, or published cards read as more drafts.
      "div:has(>[class*='SectionSeparator'])::after{content:'Published';order:0;",
      "font-size:16px;font-weight:600;margin:24px 0 8px 12px;}",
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
          .catch(function () {})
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

  // ── ONE vocabulary (docs/PUBLISHING-UX.md §3.1, phase 5) ────────────────
  //
  // The pill used to read Published / Draft / Scheduled, derived from the
  // summary text alone — which is the FRONT-MATTER axis (`published`,
  // `publish_date`), not the "is it on the website" axis. Two different
  // questions sharing one word is exactly the §2.6 trap: an entry can be
  // published in Decap's sense (merged, deployed) and render nowhere
  // because `published: false`, and the old pill called that "Draft" —
  // the same word it used for an entry that had never left its branch.
  //
  // So the pill is now the BADGE (Live / Draft / Going live… / Needs
  // attention), derived by the shared entry-status-model.js from the PR
  // facts fetchOpenPrBySlug + fetchChecksForPrs already carry, and the
  // front-matter axis renders BESIDE it as the two modifiers (Hidden,
  // Scheduled). Same component, same words, same colours as the editor
  // bar — see publish-step-hint.js.
  //
  // With no remote data at all (signed out, or the batched fetch has not
  // landed) there is no way to tell Live from Draft, so the legacy
  // summary-only pill is kept for that case rather than guessing. Guessing
  // "Live" for an entry that never left its branch is the one wrong answer
  // that would actively mislead.
  function badgeFor(card, remote) {
    var model = window.CMSEntryStatus;
    if (!model || !remote) {
      return { label: card.state.label, color: card.state.color, modifiers: [] };
    }
    var pr =
      remote.prBySlug && (remote.prBySlug[card.slug] || remote.prBySlug[urlSlug(card.slug)]);
    var checksFailed = Boolean(
      pr && pr.sha && remote.checksFailedBySha && remote.checksFailedBySha[pr.sha],
    );
    var derived = model.derive(
      {
        hasOpenPr: Boolean(pr),
        armed: Boolean(pr && pr.armed),
        merged: false,
        checksFailed: checksFailed,
        mergeConflict: false,
        awaitingReviewGate: false,
        deployState: null,
        waitingOn: null,
        startedAt: null,
      },
      Object.assign(
        { now: Date.now(), contact: window.CMS_SUPPORT_CONTACT || null },
        window.CMSHostname
          ? {
              currentHostname: window.CMSHostname.destination(),
              canonicalHostname: window.CMSHostname.canonical(),
            }
          : {},
      ),
    );
    // The modifiers come from the summary text, which is the only place
    // this list can read the entry's own front matter from — Decap exposes
    // no supported path to it (see this file's header).
    var modifiers = [];
    var badge = derived.badge;
    // `published: false` with nothing in flight is Hidden, full stop. The
    // derived badge reads "Live" for an entry that merged long ago and was
    // later hidden, which beside a "Hidden" chip said two things about one
    // card (#650), so the pill itself says "Hidden" and there is no chip.
    // With changes in flight the pill keeps the pipeline word ("Draft" is
    // saved changes not yet published, #1177) and the chip adds "Hidden".
    if (card.state.label === "Hidden") {
      if (badge === model.BADGE.LIVE) {
        return { label: model.MODIFIER_LABELS.hidden, color: card.state.color, modifiers: [] };
      }
      modifiers.push(model.MODIFIER_LABELS.hidden);
    }
    if (card.state.label === "Scheduled") modifiers.push(model.MODIFIER_LABELS.scheduled);
    return {
      label: model.SHORT_LABELS[badge] || derived.label,
      color: model.BADGE_COLORS[badge] || card.state.color,
      modifiers: modifiers,
    };
  }

  // The card's meta-row markup. Pure (no DOM), so the unit test can pin it.
  function metaHTML(card, remote) {
    var bits = [];
    var badge = badgeFor(card, remote);
    bits.push(
      '<span class="cms-ple-pill" style="background:' +
        badge.color +
        '">' +
        esc(badge.label) +
        "</span>",
    );
    badge.modifiers.forEach(function (m) {
      bits.push('<span class="cms-ple-modifier">' + esc(m) + "</span>");
    });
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
    // `card.state.live` alone is NOT "is it live on prod": a post can carry
    // `published: true` while its edit still sits in an unmerged editorial
    // PR (never reached `main`), the same summary-state-vs-reality mismatch
    // live-url-banner.js's preview-vs-prod origin fix addresses (see that
    // file's "Preview-aware origin" header) and the "accurate is-it-live
    // test" comment below on `publishedPr`. `le` — this file's entry in
    // remote.lastEdited — is the on-main confirmation: it only exists once
    // GraphQL's `history` finds a commit for this path on `main`. With no
    // remote data yet (signed out, or the batched fetch hasn't landed) we
    // can't compute `le` at all, so fall back to the summary-only signal
    // (the pre-existing degraded view) rather than treating every card as
    // unconfirmed.
    var le = remote && remote.lastEdited && remote.lastEdited[card.filePath];
    var pr =
      remote &&
      remote.prBySlug &&
      (remote.prBySlug[card.slug] || remote.prBySlug[urlSlug(card.slug)]);
    // A live-per-summary post with NO open editorial PR is on `main` whether
    // or not the (capped, best-effort) history lookup answered, so it keeps
    // its link and never gets the "once published" tooltip, which is only
    // true of a post whose edit is still in an open PR (#650).
    var confirmedOnMain = !remote || le || !pr;
    if (pub && card.state.live && confirmedOnMain) {
      bits.push(
        '<a href="' +
          esc(pub) +
          '" target="_blank" rel="noopener" ' +
          'title="Open the post on ' +
          esc(destinationName()) +
          '">View ↗</a>',
      );
    } else if (pub) {
      bits.push(
        '<span title="Available on ' +
          esc(destinationName()) +
          ' once published" style="color:var(--cms-ui-subtle)">' +
          esc(urlPath(card)) +
          "</span>",
      );
    }
    // Developer links (GitHub change views, the commit behind "edited") are
    // collected here and rendered once, behind "Advanced" (#649).
    var advancedLinks = [];
    if (le && le.date) {
      bits.push(
        '<span title="When this post was last changed">edited ' +
          esc(timeAgo(le.date)) +
          "</span>",
      );
      if (le.url) {
        advancedLinks.push(
          '<a href="' + esc(le.url) + '" target="_blank" rel="noopener">view last change on GitHub</a>',
        );
      }
    }
    // "view published changes" — the GitHub diff (Files-changed tab)
    // of the PR whose merge put the current live version of this post
    // on the production site (`le.pr`, the PR associated with the last
    // commit to the file on `main`; see fetchLastEdited). Visibility:
    //   - unpublished draft (never merged → no `main` history → no
    //     `le.pr`): omitted — nothing has been published yet;
    //   - published, no open draft: shown;
    //   - published + open draft changes: shown, and — because this
    //     block precedes the open-PR block below — it renders BEFORE
    //     "preview draft".
    // The merged-PR-on-`main` signal is deliberately used instead of
    // the frontmatter `published` flag the summary encodes: a post can
    // carry `published: true` while still sitting in an unmerged
    // editorial PR (not on production at all — the same mismatch the
    // live-url-banner preview fix addresses), so "does a merged PR for
    // this file exist on main" is the accurate "is it live" test.
    var publishedPr = le && le.pr;
    if (publishedPr) {
      advancedLinks.push(
        '<a href="' +
          esc(publishedPr.url) +
          '/files" target="_blank" rel="noopener" title="Opens GitHub to show exactly what changed when this version went live on ' +
          esc(window.CMSHostname ? window.CMSHostname.canonical() : "the published destination") +
          '">view published changes on GitHub</a>',
      );
    }

    if (pr) {
      // The per-PR preview build mirrors production's publish semantics
      // (see this file's header + e2e/cms-unpublish-republish-preview.spec.js):
      // a `published: false` entry is built at NEITHER prod NOR the preview
      // env. `card.state.live` is exactly "published: true" for THIS PR's
      // content (the summary is rendered from the entry as Decap has it
      // open), so it's the correct gate for whether preview-pr<N> actually
      // serves this slug — unlike the "View ↗" gate above (which needs
      // the separate on-main confirmation), there's no unmerged-PR ambiguity
      // here: `pr` IS that PR. A preview-only PR has no preview-pr<N> at all
      // (#642), so it points at Live Preview, which renders it on Save.
      if (pr.previewOnly) {
        bits.push(
          '<span style="color:var(--cms-ui-subtle)" title="Drafts saved here have no preview link. ' +
            "Open the post and use Live Preview; publishing puts it on " +
            esc(destinationName()) +
            '">draft — open to preview</span>',
        );
      } else if (card.state.live) {
        // An address the list cannot work out (urlPath → null) gets no link.
        var previewPath = urlPath(card);
        if (previewPath) {
          bits.push(
            '<a href="https://preview-pr' +
              esc(pr.number) +
              "." +
              window.CMS_APEX +
              esc(previewPath) +
              '" target="_blank" rel="noopener" title="Opens a private preview of ' +
              'your unpublished changes">See how your draft will look ↗</a>',
          );
        }
      } else {
        bits.push(
          '<span style="color:var(--cms-ui-subtle)" title="Turn on “Show on site” to preview this draft. ' +
            "A preview follows the same rules as " +
            esc(window.CMSHostname ? window.CMSHostname.canonical() : "the published destination") + ", so " +
            'with it off the entry shows nowhere">draft — Show on site off</span>',
        );
      }
      advancedLinks.push(
        '<a href="' +
          esc(pr.url) +
          '/files" target="_blank" rel="noopener" title="Opens GitHub to show exactly ' +
          'what changed in your draft">view draft changes on GitHub</a>',
      );
    }
    if (advancedLinks.length) bits.push(advancedHTML(advancedLinks.join("")));
    return bits.join("");
  }

  function decorate(card, remote) {
    var li = card.li;
    if (!li) return;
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

  function augment() {
    hideE2EQuickAdd();
    // Every collection list gets the drafts-first rule (see ensureStyle).
    if (/^#\/collections\/[^/]+(\/?$|\/filter\/)/.test(window.location.hash || "")) ensureStyle();
    if (!isPostsListRoute()) {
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
  function onRoute() {
    var nowList = isPostsListRoute();
    if (nowList && !lastWasList) {
      // entered the list — kick a remote refresh, then re-render.
      refreshWhenCards();
    }
    if (!nowList) refreshArmed = false;
    lastWasList = nowList;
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

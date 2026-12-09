/*
 * admin/live-url-banner.js — renders a "View page on site:" banner at
 * the top of every entry-edit page in the Decap admin.
 *
 * The whole banner row is a single anchor when there's a destination
 * to click through to — `data-testid="cms-live-url-banner-link"` is the
 * stable hook e2e specs use to find it (e2e/cms-banner-clickable.spec.js).
 *
 * URL computation lives in `admin/live-url-derive.js` so the native
 * "View Live" toolbar override (`admin/native-preview-href.js`) can
 * compute the same URL without bundling. This file owns rendering, plus
 * the production-vs-preview ORIGIN decision described next.
 *
 * ── Preview-aware origin ──────────────────────────────────────────
 * `window.LiveURL.compute()` builds the URL from the served config's
 * `CMSHostname.destinationOrigin()`, preserving its protocol and port.
 * An editorial-workflow draft lives on a `cms/<collection>/<file-slug>`
 * PR branch until it merges. While that PR is open this script swaps the
 * URL's host for `preview-pr<N>.<apex>`; the visible label names that actual
 * URL. Without an open PR, or when lookup fails, it keeps the configured
 * publication URL. With no derivable URL the label uses destination().
 *
 * A PR whose base is NOT the repo's default branch never gets a
 * `preview-pr<N>` host: deploy-preview's caller builds only PRs into the
 * default branch. That is every draft saved on a preview admin (base = the
 * preview's own branch, labeled `cms/preview-only`), so such a PR keeps the
 * configured publication URL — the preview this admin is bound to (#642).
 * Same signal as publish-progress.js's `previewOnly`: the label, or
 * base.ref !== base.repo.default_branch.
 *
 * The open-PR map is read from admin/posts-list-enhance.js's shared
 * sessionStorage cache when it's warm (an editor who reached the post
 * via the list pays zero extra network); otherwise one `pulls?state=
 * open` REST call (operator's Decap token, same auth pattern as
 * deploy-status-pill.js) is made and cached. With no token / on any API
 * error the banner degrades to the configured publication URL.
 *
 * Stateful sources (read inside `live-url-derive.js`):
 *   - `<input id="title-field-N">` — title text
 *   - `<input id="slug-field-N">` — editable explicit URL slug (optional)
 *   - `<input id="name-field-N">` — for tags (label is the slug source)
 *   - `<input id="permalink-field-N">` — for pages
 *   - `<button role="switch">` inside the Published field's
 *     ControlContainer — aria-checked = "true" / "false"
 *
 * Robust against Decap class churn: the only emotion-class anchors
 * are `ControlPaneContainer` (insertion point) and `ControlContainer`
 * (Published toggle's wrapper) — both stable component names.
 */
(function () {
  "use strict";

  var BANNER_ID = "cms-live-url";
  var REPO = window.CMS_REPO;
  var REST = "https://api.github.com/repos/" + REPO;
  // admin/posts-list-enhance.js writes { at, data:{ prBySlug, … } }
  // under this key whenever the operator visits the Posts list. Sharing
  // it means an editor who opened a post from the list incurs zero
  // extra network here.
  var PLE_CACHE_KEY = "cms-ple-remote-cache-v1";
  // Our own fallback cache for the deep-linked-straight-to-an-entry
  // case where the shared cache is cold.
  var PR_CACHE_KEY = "cms-live-url-pr-cache-v1";
  var CACHE_TTL_MS = 5 * 60 * 1000;

  // window.LiveURL is provided by admin/live-url-derive.js, which MUST be
  // loaded before this script (see admin/index*.html ordering).
  function compute() {
    return window.LiveURL ? window.LiveURL.compute() : null;
  }

  // ── open-PR lookup (preview-vs-prod origin) ──────────────────────
  function getToken() {
    try {
      var raw = localStorage.getItem("decap-cms-user");
      if (!raw) return null;
      var p = JSON.parse(raw);
      return p && p.token ? p.token : null;
    } catch {
      return null;
    }
  }

  function freshCache(key) {
    try {
      var raw = sessionStorage.getItem(key);
      if (!raw) return null;
      var c = JSON.parse(raw);
      if (!c || Date.now() - c.at > CACHE_TTL_MS) return null;
      return c;
    } catch {
      return null;
    }
  }

  // file-slug of the entry currently open in the editor, from Decap's
  // hash route `#/collections/<col>/entries/<slug>`. null on the
  // "new entry" route (no PR can exist yet) and the list route.
  function currentEntrySlug() {
    var m = /#\/collections\/[^/]+\/entries\/([^?#]+)/.exec(window.location.hash || "");
    if (!m) return null;
    try {
      return decodeURIComponent(m[1]);
    } catch {
      return m[1];
    }
  }

  var PREVIEW_ONLY_LABEL = "cms/preview-only";

  // True when no per-PR preview is ever built for this PR (see the header).
  function isPreviewOnlyPr(pr) {
    var labels = (pr.labels || []).map(function (l) {
      return typeof l === "string" ? l : l && l.name;
    });
    var baseRef = (pr.base && pr.base.ref) || null;
    var defaultBranch = (pr.base && pr.base.repo && pr.base.repo.default_branch) || null;
    return labels.indexOf(PREVIEW_ONLY_LABEL) !== -1 || Boolean(baseRef && defaultBranch && baseRef !== defaultBranch);
  }

  function stripDate(slug) {
    return String(slug || "").replace(/^\d{4}-\d{2}-\d{2}-/, "");
  }

  // slug → open-PR number. null until a lookup resolves.
  var prBySlug = null;
  var fetchInFlight = false;

  function adoptCache() {
    if (prBySlug) return true;
    var ple = freshCache(PLE_CACHE_KEY);
    if (ple && ple.data && ple.data.prBySlug) {
      // posts-list-enhance stores { number, url, previewOnly }; we only
      // need the number, and only for a PR that gets a per-PR preview.
      var m = {};
      Object.keys(ple.data.prBySlug).forEach(function (k) {
        var v = ple.data.prBySlug[k];
        if (v && typeof v === "object" && v.previewOnly) return;
        m[k] = v && typeof v === "object" ? v.number : v;
      });
      prBySlug = m;
      return true;
    }
    var own = freshCache(PR_CACHE_KEY);
    if (own && own.data) {
      prBySlug = own.data;
      return true;
    }
    return false;
  }

  function fetchOpenPrs() {
    if (fetchInFlight || prBySlug) return;
    var token = getToken();
    if (!token) return; // not signed in → degrade to current origin
    fetchInFlight = true;
    fetch(REST + "/pulls?state=open&per_page=100", {
      cache: "no-cache",
      headers: {
        Authorization: "token " + token,
        Accept: "application/vnd.github+json",
      },
    })
      .then(function (r) {
        return r.ok ? r.json() : null;
      })
      .then(function (prs) {
        var map = {};
        if (Array.isArray(prs)) {
          prs.forEach(function (pr) {
            var ref = (pr.head && pr.head.ref) || "";
            // Decap editorial-workflow branches: cms/<col>/<file-slug>.
            // Key by the trailing slug (with optional date prefix), the
            // same shape posts-list-enhance.js's fetchOpenPrBySlug uses.
            var mm = /(?:^|\/)((?:\d{4}-\d{2}-\d{2}-)?[a-z0-9-]+)$/i.exec(ref);
            if (/^cms\//i.test(ref) && mm && !isPreviewOnlyPr(pr)) {
              map[mm[1]] = pr.number;
            }
          });
        }
        prBySlug = map;
        try {
          sessionStorage.setItem(PR_CACHE_KEY, JSON.stringify({ at: Date.now(), data: map }));
        } catch {
          /* sessionStorage full/disabled — in-memory only */
        }
      })
      .catch(function () {
        /* network / API error — leave prBySlug null, current origin */
      })
      .then(function () {
        fetchInFlight = false;
        scheduleRender();
      });
  }

  // The open PR for the entry on screen per publish-progress.js, which
  // re-reads it every 30 s: a number, null for "no open PR", or undefined
  // when the poller is absent (shells that do not load it) or has not yet
  // answered for THIS entry. The one-shot lookup below never refreshes, so
  // after a publish merged the link stayed on the torn-down preview host
  // until a reload (adamdaniel.ai#3857); the poller's answer wins when it has
  // one. A preview-only PR answers null: it has no per-PR preview host.
  function pollerPrNumber(slug) {
    var p = window.CMSPublishProgress;
    var snap = p && typeof p.get === "function" ? p.get() : null;
    if (!snap || !snap.ready || !snap.entry || snap.entry.slug !== slug) return undefined;
    if (snap.facts && snap.facts.previewOnly) return null;
    return snap.prNumber == null ? null : snap.prNumber;
  }

  // Swap the production URL's host for the per-PR preview host when the
  // open entry has an editorial-workflow PR; otherwise return the URL
  // unchanged (the post is genuinely on the current origin).
  function previewAwareURL(prodUrl) {
    if (!prodUrl) return prodUrl;
    var slug = currentEntrySlug();
    if (!slug) return prodUrl; // new / unsaved entry → no PR yet
    var n = pollerPrNumber(slug);
    if (n === undefined) {
      adoptCache();
      if (!prBySlug) {
        fetchOpenPrs(); // one-shot; scheduleRender() fires on resolve
        return prodUrl;
      }
      n = prBySlug[slug];
      if (n == null) n = prBySlug[stripDate(slug)];
    }
    if (n == null) return prodUrl; // no open PR → genuinely live on prod
    try {
      var u = new URL(prodUrl);
      u.protocol = "https:";
      u.hostname = "preview-pr" + n + "." + window.CMS_APEX;
      return u.toString();
    } catch {
      return prodUrl;
    }
  }

  function ensureBanner() {
    var existing = document.getElementById(BANNER_ID);
    if (existing) return existing;
    // Inner ControlPaneContainer = the form area; outer is the split-pane
    // parent that contains both form + preview panes. We want the inner.
    var panes = document.querySelectorAll('[class*="ControlPaneContainer"]');
    var pane = null;
    for (var i = 0; i < panes.length; i++) {
      if (panes[i].className.indexOf("PreviewPaneContainer") === -1) {
        pane = panes[i];
        break;
      }
    }
    if (!pane) return null;

    var b = document.createElement("div");
    b.id = BANNER_ID;
    b.style.cssText =
      [
        "padding:var(--cms-ui-space-2) var(--cms-ui-space-3)",
        // Left edge lines up with the form's fields (the pane already
        // insets them); the right margin keeps clear of the preview
        // pane's floating buttons on a phone.
        "margin:var(--cms-ui-space-3) 5rem var(--cms-ui-space-4) 0",
        "border:1px solid var(--cms-ui-info-line, #8fb8e8)",
        "border-radius:var(--cms-ui-radius)",
        "background:var(--cms-ui-info-bg, #e7f0fb)",
        "font-family:var(--cms-ui-font)",
        "font-size:var(--cms-ui-text-sm)",
        "line-height:1.4",
        "color:var(--cms-ui-info-text, #10345f)",
        "display:flex",
        "align-items:baseline",
        "gap:0.25em 0.5em",
        "flex-wrap:wrap",
      ].join(";") + ";";
    pane.insertBefore(b, pane.firstChild);
    return b;
  }

  // Cache the last-rendered markup so unchanged re-renders are no-ops.
  // Without this, the MutationObserver on document.body would observe
  // every `banner.innerHTML = …` write and schedule another render,
  // detaching the anchor mid-click and producing a "click → element
  // detached" flake against the very thing this banner is for.
  // The cache belongs to ONE banner element: Decap unmounts the form on a
  // /new -> /entries/<slug> route change, so ensureBanner() builds a fresh,
  // empty node and an identical nextHTML must still be written into it.
  var lastHTML = null;
  var lastBanner = null;

  function render() {
    var banner = ensureBanner();
    if (!banner) return;
    if (banner !== lastBanner) {
      lastBanner = banner;
      lastHTML = null;
    }
    var data = compute();
    // A switched-off entry has no page to view, and the status bar and the
    // switch's own line already say it is hidden; a third "Hidden" here was
    // the same fact again, under a "View page on" heading with nothing to
    // view.
    if (!data || data.published === false) {
      if (banner.style.display !== "none") banner.style.display = "none";
      return;
    }
    if (banner.style.display === "none") banner.style.display = "";

    // Label span — same styling whether or not the row is wrapped in an
    // anchor. Color stays even on the anchor case (the outer anchor uses
    // `color:inherit` so children render their own colors).
    var nextHTML;
    var liveURL = data.url ? previewAwareURL(data.url) : null;
    var labelHost =
      (window.CMSHostname && window.CMSHostname.fromURL(liveURL || data.url)) ||
      (window.CMSHostname && window.CMSHostname.destination()) ||
      "this address";
    var safeHost = String(labelHost).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
    var labelHTML =
      "<span style=\"font-weight:600;\">View page on " +
      safeHost +
      ":</span>";
    if (!data.url) {
      nextHTML =
        labelHTML + ' <span>Add a title to see its address.</span>';
    } else {
      // Live URL state: wrap the *entire row* in a single anchor so any
      // click in the banner opens the live URL. The URL span keeps the
      // accent color + underline so it still LOOKS like a link, but the
      // label and any whitespace between them are part of the same
      // clickable surface. data-testid is the contract e2e tests assert
      // on. When the entry is an unmerged editorial-workflow draft the
      // host is the per-PR preview env (it 404s on prod until merge).
      var safeURL = String(liveURL).replace(/[<>"']/g, function (c) {
        return { "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
      });
      var urlSpanHTML =
        '<span style="color:var(--cms-ui-accent, #0969da);text-decoration:underline;overflow-wrap:anywhere;min-width:0;">' +
        safeURL +
        "</span>";
      nextHTML =
        '<a id="cms-live-url-banner-link" data-testid="cms-live-url-banner-link" ' +
        'target="_blank" rel="noopener" href="' +
        safeURL +
        '" ' +
        'style="display:flex;align-items:baseline;gap:0.25em 0.5em;flex-wrap:wrap;color:inherit;text-decoration:none;width:100%;">' +
        labelHTML +
        urlSpanHTML +
        "</a>";
    }

    if (nextHTML !== lastHTML) {
      // eslint-disable-next-line no-unsanitized/property -- the only dynamic value (the live URL) is HTML-entity-escaped into `safeURL` above; the rest of `nextHTML` is static markup.
      banner.innerHTML = nextHTML;
      lastHTML = nextHTML;
    }
  }

  // requestAnimationFrame never fires in a background tab, so a pass scheduled
  // there, or scheduled just before the tab went to the back, waited until the
  // editor returned (#644). A hidden tab paints nothing, so the next task is
  // as good as the next frame; `pending` makes whichever runs first the only
  // pass.
  var pending = false;
  function runRender() {
    if (!pending) return;
    pending = false;
    render();
  }
  function scheduleRender() {
    if (pending) return;
    pending = true;
    if (document.hidden) setTimeout(runRender, 0);
    else requestAnimationFrame(runRender);
  }
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) runRender();
  });

  // Mutations re-render the banner when the form mounts / fields update.
  new MutationObserver(scheduleRender).observe(document.body, {
    childList: true,
    subtree: true,
  });
  // Input / change events catch toggle flips and typed values immediately.
  document.addEventListener("input", scheduleRender, true);
  document.addEventListener("change", scheduleRender, true);
  // Hash changes navigate between entries — refresh the banner.
  window.addEventListener("hashchange", scheduleRender);
  // publish-progress.js loads BEFORE this script on every shell that has it
  // (all `defer`, document order), so it is already defined here.
  if (window.CMSPublishProgress && typeof window.CMSPublishProgress.subscribe === "function") {
    window.CMSPublishProgress.subscribe(scheduleRender);
  }
  // Test hook (e2e/live-url-banner-follows-poller.test.js).
  window.__liveUrlBanner = { previewAwareURL: previewAwareURL };
  scheduleRender();
})();

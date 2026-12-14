/*
 * admin/analytics-nav-link.js — PRODUCTION SHELL ONLY. Puts "Analytics" in
 * Decap's top app-bar nav, after "New mentions" (or "Reviews", or
 * "Contents"), at every width, when the site has turned analytics on.
 *
 * It is media-search-nav-link.js's twin and follows reviews-nav-link.js's
 * rules (read that header): the item is an <li><a> that borrows the Contents
 * link's classes minus `header-link-active`; a MutationObserver pass
 * re-inserts it when Decap re-creates the header; nothing of Decap's is
 * removed or moved; every write is conditional; the pass coalesces on a
 * frame, or the next task in a hidden tab (#644).
 *
 * The page it links to is /admin/analytics/ (docs/SITE-ANALYTICS.md). Only
 * a site with `cms.analytics.api_url` in _config.yml gets the link: both
 * render paths write it to window.CMS_ANALYTICS_API_URL ("" when unset).
 *
 * Scope: index.html ONLY.
 */
(function () {
  "use strict";

  if (typeof window === "undefined" || typeof document === "undefined") return;
  // Only a site with an analytics API has numbers to show.
  if (typeof window.CMS_ANALYTICS_API_URL !== "string" || !window.CMS_ANALYTICS_API_URL) return;
  if (window.__analyticsNavLinkInstalled) return;
  window.__analyticsNavLinkInstalled = true;

  var ITEM_ID = "cms-analytics-nav-item";
  var LINK_ID = "cms-analytics-nav";
  // Placed after the last of these that is present.
  var AFTER_IDS = ["cms-media-search-nav-item", "cms-reviews-nav-item"];
  var HREF = "/admin/analytics/";
  var NAV_LIST = '[class*="AppHeaderNavList"]';
  var ACTIVE_CLASS = "header-link-active";
  // A bar chart (Material "bar_chart").
  var ICON_PATH = "M5 9.2h3V19H5V9.2zM10.6 5h2.8v14h-2.8V5zm5.6 8H19v6h-2.8v-6z";

  function contentsLink(list) {
    var anchors = list.querySelectorAll("a[href]");
    for (var i = 0; i < anchors.length; i++) {
      if (anchors[i].getAttribute("href") === "#/") return anchors[i];
    }
    return null;
  }

  function linkClass(contents) {
    return String(contents.className || "")
      .split(/\s+/)
      .filter(function (c) {
        return c && c !== ACTIVE_CLASS;
      })
      .join(" ");
  }

  function build(contents) {
    var li = document.createElement("li");
    li.id = ITEM_ID;
    var a = document.createElement("a");
    a.id = LINK_ID;
    var iconSource = contents.querySelector("span");
    if (iconSource) {
      var icon = document.createElement("span");
      icon.className = iconSource.className;
      icon.setAttribute("aria-hidden", "true");
      var svgNS = "http://www.w3.org/2000/svg";
      var svg = document.createElementNS(svgNS, "svg");
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.setAttribute("fill", "currentColor");
      var path = document.createElementNS(svgNS, "path");
      path.setAttribute("d", ICON_PATH);
      svg.appendChild(path);
      icon.appendChild(svg);
      a.appendChild(icon);
    }
    a.appendChild(document.createTextNode("Analytics"));
    li.appendChild(a);
    return li;
  }

  function apply() {
    var list;
    try {
      list = document.querySelector(NAV_LIST);
    } catch (e) {
      return;
    }
    if (!list) return;
    var contents = contentsLink(list);
    if (!contents) return;
    var contentsItem = contents.closest("li");
    if (!contentsItem || contentsItem.parentNode !== list) return;

    var anchor = contentsItem;
    for (var i = 0; i < AFTER_IDS.length; i++) {
      var el = document.getElementById(AFTER_IDS[i]);
      if (el && el.parentNode === list) {
        anchor = el;
        break;
      }
    }

    var item = document.getElementById(ITEM_ID);
    if (!item || item.parentNode !== list) {
      if (item && item.parentNode) item.parentNode.removeChild(item);
      item = build(contents);
      list.insertBefore(item, anchor.nextSibling);
    } else if (item.previousElementSibling !== anchor) {
      list.insertBefore(item, anchor.nextSibling);
    }

    var link = item.firstChild;
    var cls = linkClass(contents);
    if (link.className !== cls) link.className = cls;
    if (link.getAttribute("href") !== HREF) link.setAttribute("href", HREF);
  }

  // Coalesce to one pass per frame (the collection-controls-trim.js idiom).
  var pending = false;
  function run() {
    if (!pending) return;
    pending = false;
    apply();
  }
  function schedule() {
    if (pending) return;
    pending = true;
    // A background tab fires no animation frame (#644), so there the next
    // task runs the pass; a tab hidden with a frame pending runs it at once.
    if (document.hidden) setTimeout(run, 0);
    else if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
    else setTimeout(run, 16);
  }
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) run();
  });

  try {
    new MutationObserver(schedule).observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
  } catch (e) {
    /* MutationObserver unavailable — the hashchange hook below still runs */
  }
  window.addEventListener("hashchange", schedule);

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", schedule, { once: true });
  } else {
    schedule();
  }
})();

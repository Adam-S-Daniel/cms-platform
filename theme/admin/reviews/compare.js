/*
 * Before/after viewer for one visual review card (reviews/index.html).
 *
 * The comparison video puts production and the pull request side by side,
 * which on a phone makes each half about 180px wide. This viewer shows ONE
 * full-width picture at a time and switches between the two in place, so the
 * eye sees what moved:
 *
 *   tap the picture, or Space          switch before / after
 *   swipe, the arrows, or Left/Right   previous / next page
 *   "Actual size"                      1:1 pixels in a box you can pan
 *
 * Both pictures of a page sit in the same grid cell, so a switch keeps the
 * zoom and the scroll position.
 *
 * Input is regression.json (e2e/compute-visual-diffs.js). It is fetched from
 * a preview deploy, so every value is data: text goes through textContent,
 * and a picture's file name is derived here from the page path, never read
 * from the JSON. The pictures are the capture's own PNGs, uploaded by
 * visual-regression.yml to <preview>/regression/{prod,pr}/<name>.png.
 *
 * At most MAX_COMPARISONS pages are toggled. Any other page that looks
 * different (past the cap, or without `shots: true`, an older run or a
 * missing capture) is listed below the viewer as links.
 */
(function (root) {
  "use strict";

  var CHANGED = { different: true };
  var STATUS_LABEL = { different: "Looks different" };
  var SIDES = {
    prod: { button: "Before", label: "Before: without this change" },
    pr: { button: "After", label: "After: this change" },
  };
  var MAX_COMPARISONS = 5;
  var SWIPE_MIN_PX = 48;
  // A swipe can end in a click on the same element; one this soon after is it.
  var CLICK_AFTER_SWIPE_MS = 500;

  // Same rule as safeFileName in e2e/compute-visual-diffs.js, which named
  // the files; e2e/compute-visual-diffs.test.js holds the two together.
  function shotName(pagePath) {
    var name = String(pagePath).replace(/\//g, "_").replace(/^_/, "").replace(/_$/, "");
    return name || "index";
  }

  function changedPages(diffs) {
    return ((diffs && diffs.pages) || []).filter(function (p) {
      return p && typeof p.path === "string" && CHANGED[p.status] === true;
    });
  }

  // The pages that can be toggled: different, with both pictures. A page that
  // looks the same, or is new (no live version to compare), is left out, since
  // switching it shows nothing. Not capped; see splitForReview.
  function viewablePages(diffs) {
    return changedPages(diffs).filter(function (p) { return p.shots === true; });
  }

  // `shown`: the first MAX_COMPARISONS toggleable pages. `more`: every other
  // page that looks different, in the order the run listed them.
  function splitForReview(diffs) {
    var shown = viewablePages(diffs).slice(0, MAX_COMPARISONS);
    var more = changedPages(diffs).filter(function (p) { return shown.indexOf(p) === -1; });
    return { shown: shown, more: more };
  }

  // origin + page path as an http(s) URL, or "" for anything else. The path
  // comes from a preview deploy's JSON, so it is parsed, never concatenated
  // into markup.
  function pageHref(origin, pagePath) {
    try {
      var base = new URL(String(origin));
      if (base.protocol !== "https:" && base.protocol !== "http:") return "";
      var u = new URL(String(pagePath), base);
      if (u.origin !== base.origin) return "";
      return u.href;
    } catch (e) {
      return "";
    }
  }

  function moreList(more, urls) {
    if (!more.length) return null;
    var box = el("div", "compare-more");
    box.append(el("p", "compare-more-title",
      more.length + (more.length === 1 ? " more page looks" : " more pages look") + " different"));
    var list = el("ul", "compare-more-list");
    more.forEach(function (page) {
      var item = el("li");
      var links = [["Preview", urls.previewUrl], ["Live", urls.prodUrl]].map(function (pair) {
        var href = pageHref(pair[1], page.path);
        if (!href) return null;
        var a = el("a", "", pair[0]);
        a.href = href;
        a.target = "_blank";
        a.rel = "noopener";
        return a;
      }).filter(Boolean);
      item.append(el("span", "", page.path));
      links.forEach(function (a) { item.append(" · ", a); });
      list.append(item);
    });
    box.append(list);
    return box;
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function button(className, text, label) {
    var node = el("button", "btn " + className, text);
    node.type = "button";
    if (label) node.setAttribute("aria-label", label);
    return node;
  }

  // Builds the viewer inside `host`. `baseUrl` is the preview deploy's
  // regression/ directory, with a trailing slash. `state` is an object the
  // caller keeps for the card, so a re-render opens where the reviewer was.
  // `opts`: previewUrl and prodUrl (site origins, for the links to pages past
  // the cap) and video (whether the run also made a comparison video).
  // Returns false when no page has pictures; `host` then holds only the links
  // to any pages that look different.
  function mount(host, diffs, baseUrl, state, opts) {
    opts = opts || {};
    var split = splitForReview(diffs);
    var pages = split.shown;
    var more = moreList(split.more, opts);
    if (!pages.length) {
      if (more) host.replaceChildren(more);
      else host.replaceChildren();
      return false;
    }
    state = state || {};
    if (state.side !== "prod") state.side = "pr";

    var bar = el("div", "compare-bar");
    var prev = button("compare-step", "‹", "Previous page");
    var next = button("compare-step", "›", "Next page");
    var where = el("div", "compare-where");
    var pathLine = el("span", "compare-path");
    var countLine = el("span", "compare-count");
    where.append(pathLine, countLine);
    bar.append(prev, where, next);

    var stage = el("div", "compare-stage");
    stage.tabIndex = 0;
    stage.setAttribute("role", "group");
    var imgs = {};
    // The address each picture should be showing. A failed load of a page
    // the reviewer has already left must not mark the next one missing.
    var want = {};
    Object.keys(SIDES).forEach(function (side) {
      var img = el("img", "compare-shot");
      img.alt = "";
      img.draggable = false;
      img.addEventListener("error", function () {
        if (img.getAttribute("src") === want[side]) stage.classList.add("compare-missing");
      });
      imgs[side] = img;
      stage.append(img);
    });
    var missing = el("p", "compare-missing-note",
      "This picture could not be loaded." + (opts.video ? " The video below has it." : ""));
    var frame = el("div", "compare-frame");
    frame.append(stage, missing);

    var controls = el("div", "compare-controls");
    var sideGroup = el("div", "compare-sides");
    sideGroup.setAttribute("role", "group");
    sideGroup.setAttribute("aria-label", "Which picture to show");
    var sideButtons = {};
    Object.keys(SIDES).forEach(function (side) {
      var b = button("compare-side", SIDES[side].button);
      b.addEventListener("click", function () { setSide(side); });
      sideButtons[side] = b;
      sideGroup.append(b);
    });
    var zoom = button("compare-zoom", "Actual size");
    controls.append(sideGroup, zoom);

    var status = el("p", "compare-status");
    var textNote = el("p", "compare-text");
    var hint = el("p", "compare-hint", "Tap the picture to switch. Swipe for the next page.");

    function src(side, page) {
      return baseUrl + side + "/" + encodeURIComponent(shotName(page.path)) + ".png";
    }

    function setSide(side) {
      state.side = side;
      Object.keys(SIDES).forEach(function (s) {
        imgs[s].classList.toggle("compare-hidden", s !== side);
        sideButtons[s].setAttribute("aria-pressed", String(s === side));
      });
      stage.dataset.side = side;
      stage.setAttribute("aria-label", SIDES[side].label + ". Press Space to switch.");
    }

    function show(index) {
      state.index = (index + pages.length) % pages.length;
      var page = pages[state.index];
      stage.classList.remove("compare-missing");
      Object.keys(SIDES).forEach(function (side) {
        want[side] = src(side, page);
        imgs[side].src = want[side];
      });
      pathLine.textContent = page.path;
      countLine.textContent = (state.index + 1) + " of " + pages.length;
      status.textContent = STATUS_LABEL[page.status] || "";
      status.dataset.status = page.status;
      var d = page.textChanged && page.textDiff;
      textNote.textContent = d
        ? "Words changed: “" + (d.prod || "") + "” became “" + (d.pr || "") + "”"
        : "";
      textNote.hidden = !d;
      prev.disabled = next.disabled = pages.length < 2;
      // Warm the next page so a swipe lands on a loaded picture.
      if (pages.length > 1) {
        var ahead = pages[(state.index + 1) % pages.length];
        new Image().src = src("prod", ahead);
        new Image().src = src("pr", ahead);
      }
    }

    function setZoom(on) {
      state.zoom = on;
      stage.classList.toggle("compare-actual", on);
      zoom.setAttribute("aria-pressed", String(on));
    }

    function flip() { setSide(state.side === "pr" ? "prod" : "pr"); }

    prev.addEventListener("click", function () { show(state.index - 1); });
    next.addEventListener("click", function () { show(state.index + 1); });
    zoom.addEventListener("click", function () { setZoom(!state.zoom); });

    var touch = null;
    var swipedAt = -Infinity;
    stage.addEventListener("click", function (e) {
      if (e.timeStamp - swipedAt < CLICK_AFTER_SWIPE_MS) return;
      flip();
    });
    stage.addEventListener("keydown", function (e) {
      if (e.key === " " || e.key === "Enter") { e.preventDefault(); flip(); }
      // At actual size the arrow keys pan the picture instead.
      else if (state.zoom) return;
      else if (e.key === "ArrowLeft") { e.preventDefault(); show(state.index - 1); }
      else if (e.key === "ArrowRight") { e.preventDefault(); show(state.index + 1); }
    });
    stage.addEventListener("touchstart", function (e) {
      touch = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
    }, { passive: true });
    stage.addEventListener("touchend", function (e) {
      // At actual size a horizontal drag pans the picture instead.
      if (!touch || state.zoom) return;
      var dx = e.changedTouches[0].clientX - touch.x;
      var dy = e.changedTouches[0].clientY - touch.y;
      touch = null;
      if (Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) < 2 * Math.abs(dy)) return;
      swipedAt = e.timeStamp;
      show(state.index + (dx < 0 ? 1 : -1));
    }, { passive: true });

    setZoom(Boolean(state.zoom));
    setSide(state.side);
    show(Math.min(state.index || 0, pages.length - 1));
    host.replaceChildren(bar, controls, frame, status, textNote, hint);
    if (more) host.append(more);
    return true;
  }

  var api = {
    mount: mount,
    viewablePages: viewablePages,
    splitForReview: splitForReview,
    pageHref: pageHref,
    shotName: shotName,
    MAX_COMPARISONS: MAX_COMPARISONS,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.CmsReviewCompare = api;
})(typeof window !== "undefined" ? window : globalThis);

/*
 * admin/switch-state-line.js — cms-platform#1177.
 *
 * ── The problem ─────────────────────────────────────────────────────────
 * The site switch (then "Show on site", now "Hidden") sat beside a Publish
 * button and read as a second way to publish: a switch that never said which
 * way it was set or what it did to Publish. The same went for the
 * archived-PDF switch.
 *
 * ── The fix ─────────────────────────────────────────────────────────────
 * One line of text beside each such switch says its state in words, and
 * changes the moment the switch flips:
 *
 *   Hidden, on         "On: visitors never see this item, even after you
 *                       publish."
 *   Hidden, off        "Off: visitors see this item once you publish."
 *   PDF switch, on     "On: visitors can download this PDF once you publish."
 *   PDF switch, off    "Off: the PDF stays private."
 *
 * The switches are found by the id Decap gives a boolean widget,
 * `<field name>-field-<n>` (the selector live-url-derive.js already uses),
 * so the label text can change without breaking this. The `published` switch
 * is the Hidden switch when hidden-switch.js's wrapper holds it (on =
 * hidden); a seam still declaring it `widget: boolean` gets the old wording
 * for its own label ("Show on site": on = shown). The line is the switch's
 * accessible description (aria-describedby) and a polite live region, so a
 * screen reader hears the new state on a flip.
 *
 * Rules it keeps (docs/PUBLISHING-UX.md §2.3): no Decap node is moved or
 * re-parented (the line is APPENDED to the switch's own wrapper, after
 * React's children), nothing is `position: fixed`, and every string is set
 * with textContent. No field value is ever read into the text: the words
 * come from the fixed table below. On a collection with neither field there
 * is no switch to match, and the script does nothing.
 *
 * Exposed as window.CMSSwitchState for e2e/switch-state-line.test.js and for
 * publish-step-hint.js, whose status-bar mention of "Hidden" calls
 * focusPublished() to scroll to and focus the switch.
 */
(function () {
  "use strict";

  var LINE_ATTR = "data-cms-switch-state";
  // hidden-switch.js's wrapper around the inverted `published` switch.
  var HIDDEN_WRAP_ATTR = "data-cms-hidden-switch";
  var SWITCHES = [
    { field: "published", selector: '[role="switch"][id^="published-field-"]' },
    { field: "pdf_public", selector: '[role="switch"][id^="pdf_public-field-"]' },
  ];

  // The collection's own noun where it is known cheaply, "item" otherwise.
  var NOUNS = { posts: "post", pages: "page" };

  function nounFor(collection) {
    return Object.prototype.hasOwnProperty.call(NOUNS, collection) ? NOUNS[collection] : "item";
  }

  // Pure: the words for one switch. null for a field this does not know.
  // "hidden" is the Hidden switch (on = kept off the site); "published" is
  // the same key under a seam's plain boolean (on = shown).
  function stateText(field, on, collection) {
    var noun = nounFor(collection);
    if (field === "hidden") {
      return on
        ? "On: visitors never see this " + noun + ", even after you publish."
        : "Off: visitors see this " + noun + " once you publish.";
    }
    if (field === "published") {
      return on
        ? "On: visitors see this " + noun + " once you publish."
        : "Off: hidden. Visitors never see this " + noun + ", even after you publish.";
    }
    if (field === "pdf_public") {
      return on ? "On: visitors can download this PDF once you publish." : "Off: the PDF stays private.";
    }
    return null;
  }

  function currentCollection() {
    var m = /#\/collections\/([^/?#]+)/.exec(String(window.location && window.location.hash) || "");
    return m ? decodeURIComponent(m[1]) : "";
  }

  function addToken(el, attr, token) {
    var tokens = (el.getAttribute(attr) || "").split(/\s+/).filter(Boolean);
    if (tokens.indexOf(token) !== -1) return;
    tokens.push(token);
    el.setAttribute(attr, tokens.join(" "));
  }

  var LINE_CSS =
    "display:inline-block;vertical-align:middle;max-width:calc(100% - 88px);" +
    "margin-left:var(--cms-ui-space-3,12px);font-family:var(--cms-ui-font,inherit);" +
    "font-size:var(--cms-ui-text-md,15px);font-weight:600;line-height:1.35;" +
    "color:var(--cms-ui-text,#1f2937);";

  function lineFor(toggle) {
    var id = toggle.id + "-state";
    var line = document.getElementById(id);
    if (line && line.isConnected && line.parentElement === toggle.parentElement) return line;
    if (line) line.remove();
    line = document.createElement("span");
    line.id = id;
    line.setAttribute(LINE_ATTR, "");
    line.setAttribute("aria-live", "polite");
    line.style.cssText = LINE_CSS;
    toggle.parentElement.appendChild(line);
    return line;
  }

  function paint() {
    var collection = currentCollection();
    for (var i = 0; i < SWITCHES.length; i++) {
      var nodes = document.querySelectorAll(SWITCHES[i].selector);
      for (var j = 0; j < nodes.length; j++) {
        var toggle = nodes[j];
        if (!toggle.id || !toggle.parentElement) continue;
        var field = SWITCHES[i].field;
        if (field === "published" && toggle.closest && toggle.closest("[" + HIDDEN_WRAP_ATTR + "]")) field = "hidden";
        var text = stateText(field, toggle.getAttribute("aria-checked") === "true", collection);
        var line = lineFor(toggle);
        if (line.textContent !== text) line.textContent = text;
        addToken(toggle, "aria-describedby", line.id);
      }
    }
  }

  // Scroll the Hidden switch into view and focus it. false when the
  // form has no such switch (the caller then leaves the click alone).
  function focusPublished() {
    var toggle = document.querySelector(SWITCHES[0].selector);
    if (!toggle) return false;
    try {
      toggle.scrollIntoView({ block: "center", behavior: "smooth" });
    } catch {
      toggle.scrollIntoView();
    }
    try {
      toggle.focus({ preventScroll: true });
    } catch {
      toggle.focus();
    }
    return true;
  }

  var queued = false;
  function schedule() {
    if (queued) return;
    queued = true;
    var run = function () {
      queued = false;
      try {
        paint();
      } catch (e) {
        console.warn("[switch-state-line] could not label a switch:", e);
      }
    };
    if (typeof window.requestAnimationFrame === "function") window.requestAnimationFrame(run);
    else setTimeout(run, 0);
  }

  function start() {
    if (!document.body || typeof MutationObserver !== "function") return;
    new MutationObserver(function (records) {
      for (var i = 0; i < records.length; i++) {
        var t = records[i].target;
        // Our own line changing is not a reason to repaint.
        if (t && t.nodeType === 1 && t.hasAttribute(LINE_ATTR)) continue;
        if (t && t.parentElement && t.parentElement.hasAttribute && t.parentElement.hasAttribute(LINE_ATTR)) continue;
        schedule();
        return;
      }
    }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-checked"] });
    window.addEventListener("hashchange", schedule);
    schedule();
  }

  window.CMSSwitchState = {
    stateText: stateText,
    nounFor: nounFor,
    focusPublished: focusPublished,
    paint: paint,
    LINE_ATTR: LINE_ATTR,
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();

/*
 * admin/validation-feedback.js — cms-platform#730.
 *
 * ── What an editor saw (reproduced live against Decap 3.15.1) ─────────
 * A field with a `pattern: [regex, message]` that fails blocks Save and
 * Publish, and:
 *   1. Nothing happens where she clicked. Decap raises its red "you missed
 *      a required field" toast ONLY for a missing-value error
 *      (`ui.toast.missingRequiredField`, raised in persistEntry when a
 *      field error has type PRESENCE); a pattern error (type PATTERN)
 *      just rejects the save. The message sits under the field, usually
 *      off screen on a long form.
 *   2. The message read "URL SLUG DIDN'T MATCH THE PATTERN: USE LOWERCASE
 *      LETTERS ... EXAMPLE MY-TOOL.." — Decap's `regexPattern` phrase
 *      (`%{fieldLabel} didn't match the pattern: %{pattern}.`) wrapped
 *      around the site's own sentence, which already says what is
 *      expected (and often ends in its own period, hence "..").
 *   3. The error text is upper-cased by Decap's styling, which does worse
 *      than shout: "/pages/about/" is shown as "/PAGES/ABOUT/", the wrong
 *      thing to type.
 *
 * ── The fix ───────────────────────────────────────────────────────────
 *   1. Replace the `regexPattern` phrase with `%{fieldLabel}: %{pattern}`,
 *      so the site's message (the part that says what to type) shows
 *      alone, after the field's name. Only the English phrase is replaced;
 *      a site that sets another `locale` keeps that locale's wording.
 *   2. Turn the upper-casing off for field error lists.
 *   3. After a click on Save or Publish, if a field error list is on
 *      screen and Decap raised no toast of its own, scroll the first one
 *      into view and show a toast with its message. Decap's own toast
 *      still covers the missing-value case, so there is never a second one.
 *
 * ── Follow-ups (cms-platform#750) ─────────────────────────────────────
 *   4. The toast used to sit fixed at the bottom for 10 s, over the field
 *      it named (the last field cannot scroll any higher) and swallowing
 *      clicks. It now sits on whichever edge the field is NOT near, lets
 *      every click through except on its own close button, and can be
 *      dismissed.
 *   5. A field inside a list row names the row ("Item 2 (Beta): URL: ..."),
 *      by its position and its summary; a collapsed row is opened so the
 *      field the message is about is on screen.
 *   6. Decap raises "you missed a required field" ONLY for an empty
 *      required field (PRESENCE), but its toast outlives the click that
 *      raised it by 8 s. A format error fixed-and-retried inside those 8 s
 *      used to find that stale toast, stand down, and leave the editor
 *      reading "missed a required field" for a format error (reproduced
 *      against Decap 3.15.1). Only a toast that appeared AFTER the click
 *      counts as Decap's answer to it; a stale error toast is closed when
 *      this one is shown.
 *
 * ── Follow-ups (cms-platform#752) ─────────────────────────────────────
 *   7. Item 6 used to close EVERY error toast that predated the click,
 *      which also closed unrelated persistent ones ("logged out",
 *      "backend unavailable") the editor may not have read; Decap raises
 *      some only from the collection Header, which the editor view does not
 *      show. Only the stale "missed a required field" toast is closed now:
 *      one whose text is `ui.toast.missingRequiredField`, which Decap renders
 *      in the site's configured `locale` (config.yml `locale:`, default
 *      en). The shim cannot read that config, so it compares with the phrase
 *      of every locale Decap ships (read through `CMS.getLocale`), the
 *      page's `lang` and the browser's languages; a toast in none of them
 *      stays open.
 *   8. The "Dismiss" button is at least 24 x 24 px (44 x 44 on a touch
 *      screen) and its "\u00d7" glyph is aria-hidden, so the alert reads as its
 *      message alone. The toast is centered with auto margins instead of
 *      `left:50%`, which shrank it to about half the width on a phone.
 *
 * ── Follow-ups (keyboard Publish, UX round 3) ─────────────────────────
 *   9. Publish by keyboard (Enter or Space on "Publish now") gave no
 *      feedback at all: the Publish menu is react-aria-menubutton, whose
 *      items select on `keydown` and never fire a `click`, so the click
 *      listener above never ran. A keydown on a menu item now counts as the
 *      same attempt (a `<button>` is left to its own click: Enter on one
 *      fires a click, and it must not report twice).
 *  10. Focus moves to the first invalid field after the scroll, also when
 *      Decap raised its own "missed a required field" toast: it used to stay
 *      on the Publish button with the field's message off screen. Only for
 *      an event the editor made (`isTrusted`): autosave-on-hide.js clicks Save
 *      from a script on tab hide, page hide and idle, and that must never
 *      move focus out from under her typing, nor scroll the page (the toast
 *      stays). Ctrl+S is the editor's own attempt (autosave-on-hide.js
 *      flags its click with `window.__cmsSaveByKey`). A successful save
 *      (Decap's postSave) closes a leftover "missed a required field" toast. A held key (`repeat`) is not a second attempt. The toast's
 *      close button is a real <button>, so it is already reachable by Tab.
 *
 * ── Save failure copy (cms-platform#658) ───────────────────────────────
 * Decap 3.15.1 interpolates any persist error into one locale phrase. Only
 * its exact English network failure is rewritten here; the fetch error does
 * not identify an image as the cause or prove that anything reached storage.
 * The observer changes one text node inside the toast body, leaving Decap's
 * close button and every unrelated or translated error untouched.
 *
 * Everything keys on Decap's public surface (`CMS.getLocale`, the button
 * text) or on the `ControlErrorsList` Emotion label; if Decap changes any of
 * them the affected part is a silent no-op and Decap behaves as before.
 */
(function () {
  "use strict";

  var PHRASE = "%{fieldLabel}: %{pattern}";
  var ERROR_LIST = '[class*="ControlErrorsList"]';
  // Decap's own toasts are react-toastify; see raisedByDecap().
  var DECAP_TOAST = '[class*="Toastify__toast"]';
  var CLICK_TARGET = 'button, [role="menuitem"], [role="button"]';
  var SAVE_OR_PUBLISH = /^(save|publish)\b/i;
  var TOAST_MS = 10000;
  // A list row, its summary (kept in the DOM, shown only while the row is
  // collapsed), and the row's own expand/collapse button.
  var ROW = '[class*="SortableListItem"]';
  var ROW_LABEL = '[class*="NestedObjectLabel"]';
  var ROW_TOGGLE = '[class*="StyledListItemTopBar"] button';
  var CONTROL = '[class*="ControlContainer"]';
  // What an editor types into: the control to focus inside a failing field.
  var FOCUSABLE =
    'input:not([type="hidden"]):not([disabled]), textarea:not([disabled]), select:not([disabled]), [contenteditable="true"]';
  var DECAP_CLOSE = '[class*="Toastify__close-button"]';
  var FETCH_FAILURE = "Failed to persist entry: TypeError: Failed to fetch";
  var FETCH_FAILURE_COPY =
    "Couldn't save. Your changes are still in this editor. Check your connection and try again before leaving this page.";
  var DECAP_ERROR_TOAST = '[class*="Toastify__toast--error"]';
  var DECAP_TOAST_BODY = '[class*="Toastify__toast-body"]';
  // The locale codes Decap 3.15.1 registers (its bundled phrase sets). A code
  // it lacks is a locale this shim cannot see: that toast just stays open.
  var DECAP_LOCALES = [
    "bg", "ca", "cs", "da", "de", "en", "es", "fa", "fr", "gr", "he", "hr", "hu", "it", "ja", "ko", "lt", "mk",
    "nb_no", "nl", "nn_no", "pl", "pt", "ro", "ru", "sk", "sl", "sr_Cyrl", "sv", "th", "tr", "ua", "uk", "vi",
    "zh_Hans", "zh_Hant",
  ];
  // Frames to let Decap validate and re-render after a click before looking.
  var SETTLE_FRAMES = 3;
  // Frames to wait for a field in a just-opened list row to show before focusing it.
  var FOCUS_FRAMES = 5;

  function setLocalePhrase() {
    try {
      var en = window.CMS && typeof window.CMS.getLocale === "function" ? window.CMS.getLocale("en") : null;
      var widget = en && en.editor && en.editor.editorControlPane && en.editor.editorControlPane.widget;
      if (widget && typeof widget.regexPattern === "string") widget.regexPattern = PHRASE;
    } catch {
      /* Decap's locale shape changed — keep its wording. */
    }
  }

  function addStyle() {
    var s = document.createElement("style");
    s.setAttribute("data-validation-feedback", "");
    s.textContent = ERROR_LIST + " { text-transform: none !important; }";
    (document.head || document.documentElement).appendChild(s);
  }

  // The toolbar's "Publish" control only opens a menu (aria-haspopup); the
  // menu items inside it ("Publish now", ...) are what publish.
  function isSaveOrPublish(el) {
    var btn = el && el.closest ? el.closest(CLICK_TARGET) : null;
    if (!btn || btn.getAttribute("aria-haspopup") === "true") return false;
    return SAVE_OR_PUBLISH.test(String(btn.textContent || "").trim());
  }

  // One error list holds one <li> per failed rule on that field; read them
  // apart, since their textContent runs together with no space. Each ends in
  // a period so the toast reads as sentences, whatever the site wrote.
  function messageOf(list) {
    var items = list.querySelectorAll ? list.querySelectorAll("li") : [];
    var texts = [];
    for (var i = 0; i < items.length; i++) {
      var t = String(items[i].textContent || "").trim();
      if (t) texts.push(/[.!?)]$/.test(t) ? t : t + ".");
    }
    return texts.length ? texts.join(" ") : String(list.textContent || "").trim();
  }

  function removeToast() {
    try {
      var old = document.querySelector("[data-validation-feedback-toast]");
      if (old) old.remove();
    } catch {
      /* ignore */
    }
  }

  function decapToasts() {
    return Array.prototype.slice.call(document.querySelectorAll(DECAP_TOAST));
  }

  // Decap's toast lives 8 s, so one left over from an earlier click is not
  // an answer to this one: only a toast that was not there at the click is.
  function raisedByDecap(before) {
    var now = decapToasts();
    for (var i = 0; i < now.length; i++) if (before.indexOf(now[i]) < 0) return true;
    return false;
  }

  // Every spelling of Decap's "you missed a required field" toast the page
  // could be showing: the configured locale is not readable from here, so
  // take each shipped locale's phrase plus any locale the page or browser
  // names (a site may have registered its own with CMS.registerLocale).
  function missingFieldPhrases() {
    var phrases = [];
    try {
      var codes = DECAP_LOCALES.slice();
      var nav = window.navigator || {};
      var hints = [document.documentElement && document.documentElement.lang, nav.language].concat(nav.languages || []);
      for (var h = 0; h < hints.length; h++) {
        if (!hints[h]) continue;
        var hint = String(hints[h]);
        codes.push(hint, hint.replace("-", "_"), hint.split(/[-_]/)[0]);
      }
      for (var i = 0; i < codes.length; i++) {
        var loc = window.CMS.getLocale(codes[i]);
        var text = loc && loc.ui && loc.ui.toast && loc.ui.toast.missingRequiredField;
        if (typeof text === "string" && text && phrases.indexOf(text) < 0) phrases.push(text);
      }
    } catch {
      /* Decap's locale shape changed: nothing is recognized, nothing closed */
    }
    return phrases;
  }

  // An earlier "you missed a required field" would sit beside a message that
  // says something else; close it through Decap's own close button. Any
  // other leftover toast (logged out, backend unavailable) is not ours to close.
  function closeStaleDecapToasts(before) {
    var phrases = missingFieldPhrases();
    for (var i = 0; i < before.length; i++) {
      try {
        if (!/Toastify__toast--error/.test(String(before[i].className || ""))) continue;
        var said = String(before[i].textContent || "");
        var missing = false;
        for (var p = 0; p < phrases.length; p++) if (said.indexOf(phrases[p]) >= 0) missing = true;
        if (!missing) continue;
        var x = before[i].querySelector(DECAP_CLOSE);
        if (x) x.click();
      } catch {
        /* the stale toast is only noise; leave it */
      }
    }
  }

  function rewriteFetchFailure() {
    var errors = document.querySelectorAll(DECAP_ERROR_TOAST);
    for (var i = 0; i < errors.length; i++) {
      var body = errors[i].querySelector(DECAP_TOAST_BODY);
      if (!body || String(body.textContent || "").trim() !== FETCH_FAILURE) continue;
      // react-toastify 3.15.1 wraps the message in a div. Edit only its
      // single text leaf; replacing body.textContent would discard children.
      var stack = [body];
      var leaf = null;
      while (stack.length) {
        var node = stack.pop();
        if (node.nodeType === 3) {
          if (String(node.nodeValue || "").trim() !== FETCH_FAILURE || leaf) {
            leaf = null;
            break;
          }
          leaf = node;
        } else if (node.childNodes) {
          for (var j = node.childNodes.length - 1; j >= 0; j--) stack.push(node.childNodes[j]);
        }
      }
      if (leaf && leaf.nodeValue !== FETCH_FAILURE_COPY) leaf.nodeValue = FETCH_FAILURE_COPY;
    }
  }

  // The list rows around a field, outermost first.
  function rowsOf(el) {
    var rows = [];
    var n = el && el.closest ? el.closest(ROW) : null;
    while (n) {
      rows.unshift(n);
      var up = n.parentElement;
      n = up && up.closest ? up.closest(ROW) : null;
    }
    return rows;
  }

  function summaryOf(row) {
    var label = row.querySelector(ROW_LABEL);
    return label ? String(label.textContent || "").trim() : "";
  }

  // "Item 2 (Beta)": the row's 1-based position among its siblings and the
  // summary Decap shows for it. The summary is the editor's own name for it,
  // the position is what is left when the summary is blank.
  function rowName(row) {
    var sibs = row.parentElement ? row.parentElement.children : [];
    var pos = 0;
    for (var i = 0; i < sibs.length; i++) {
      if (sibs[i].matches && sibs[i].matches(ROW)) {
        pos++;
        if (sibs[i] === row) break;
      }
    }
    var summary = summaryOf(row);
    return "Item " + (pos || "?") + (summary ? " (" + summary + ")" : "");
  }

  function rowPath(list) {
    try {
      return rowsOf(list).map(rowName).join(" > ");
    } catch {
      return "";
    }
  }

  // A collapsed row keeps its fields in the DOM but hidden, so the message
  // would point at nothing. Open each collapsed row around the field (a
  // collapsed row is the one whose summary is showing).
  function expandRowsAround(list) {
    try {
      var rows = rowsOf(list);
      for (var i = 0; i < rows.length; i++) {
        var label = rows[i].querySelector(ROW_LABEL);
        var toggle = rows[i].querySelector(ROW_TOGGLE);
        if (label && label.offsetParent !== null && toggle) toggle.click();
      }
    } catch {
      /* Decap's list markup changed: the toast still names the row */
    }
  }

  // Keyboard and screen-reader editors land on the field, not on the Publish
  // button they pressed. Called after any collapsed row is open and the field
  // is scrolled to; preventScroll keeps that scroll position. A row opened a
  // moment ago may not have re-rendered yet, and a hidden control cannot take
  // focus: wait a few frames for it to show, then scroll to it again.
  function focusField(list, framesLeft) {
    try {
      var box = list.closest && list.closest(CONTROL);
      var control = box && box.querySelector ? box.querySelector(FOCUSABLE) : null;
      if (!control || typeof control.focus !== "function") return;
      if (control.offsetParent === null && framesLeft > 0) {
        window.requestAnimationFrame(function () {
          focusField(list, framesLeft - 1);
        });
        return;
      }
      if (framesLeft < FOCUS_FRAMES) list.scrollIntoView({ block: "center", behavior: "auto" });
      control.focus({ preventScroll: true });
    } catch {
      /* Decap's markup changed: the toast still names the field */
    }
  }

  // The toast goes on the edge of the screen the field is not near. Called
  // after the (instant) scroll, so the field is where it will stay.
  function fieldInLowerHalf(list) {
    try {
      var box = list.closest && list.closest(CONTROL) ? list.closest(CONTROL) : list;
      var r = box.getBoundingClientRect();
      return r.top + r.height / 2 > window.innerHeight / 2;
    } catch {
      return false;
    }
  }

  // A touch screen needs a bigger target than a pointer (WCAG 2.5.8 asks for
  // 24 px; 44 is the usual touch size).
  function closeSize() {
    try {
      return window.matchMedia && window.matchMedia("(pointer: coarse)").matches ? 44 : 24;
    } catch {
      return 24;
    }
  }

  function toast(msg, atTop) {
    try {
      removeToast();
      var t = document.createElement("div");
      t.setAttribute("role", "alert");
      t.setAttribute("data-validation-feedback-toast", "");
      // Inline style, as the other admin toasts: admin-css-banned-patterns
      // scans .css files and <style> blocks only. pointer-events:none lets
      // every click through to the form; only the close button takes one.
      t.style.cssText =
        "position:fixed;" +
        (atTop ? "top:12px;" : "bottom:24px;") +
        "left:0;right:0;margin:0 auto;width:fit-content;pointer-events:none;" +
        "display:flex;align-items:flex-start;gap:12px;" +
        "background:var(--cms-ui-danger-solid,#7f1d1d);color:var(--cms-ui-toast-text,#fff);" +
        "padding:var(--cms-ui-space-3) var(--cms-ui-space-3) var(--cms-ui-space-3) var(--cms-ui-space-4);" +
        "border-radius:var(--cms-ui-radius-lg);font-family:var(--cms-ui-font);font-size:var(--cms-ui-text-sm);" +
        "line-height:1.4;max-width:min(560px,calc(100vw - 32px));z-index:2147483647;" +
        "box-shadow:0 8px 24px var(--cms-ui-scrim);";
      var text = document.createElement("span");
      text.textContent = msg;
      var close = document.createElement("button");
      close.setAttribute("type", "button");
      close.setAttribute("aria-label", "Dismiss");
      // The glyph is decoration: the button's name is its aria-label.
      var glyph = document.createElement("span");
      glyph.setAttribute("aria-hidden", "true");
      glyph.textContent = "\u00d7";
      close.appendChild(glyph);
      var size = closeSize();
      // Negative vertical margins keep a bigger target from making the toast
      // taller than its text (the message line is about 20 px).
      var pull = Math.round((size - 20) / 2);
      close.style.cssText =
        "pointer-events:auto;cursor:pointer;background:none;border:0;color:inherit;" +
        "font-family:var(--cms-ui-font);font-size:20px;line-height:1;padding:0;flex:none;" +
        "display:inline-flex;align-items:center;justify-content:center;" +
        "min-width:" + size + "px;min-height:" + size + "px;" +
        "margin:-" + pull + "px -6px -" + pull + "px 0;";
      close.addEventListener("click", function () {
        try {
          t.remove();
        } catch {
          /* ignore */
        }
      });
      t.appendChild(text);
      t.appendChild(close);
      document.body.appendChild(t);
      setTimeout(function () {
        try {
          t.remove();
        } catch {
          /* ignore */
        }
      }, TOAST_MS);
    } catch {
      /* DOM not ready — nothing to show on. */
    }
  }

  // `moveFocus` is true only for an attempt the editor made: autosave-on-hide.js
  // clicks Save from a script (tab hidden, page hide, idle), and focus jumping
  // to another field while she types would be worse than the silence.
  function report(before, moveFocus) {
    // An earlier "Not saved yet" must not outlive a save that went through.
    removeToast();
    var lists = document.querySelectorAll(ERROR_LIST);
    if (!lists.length) return;
    var first = lists[0];
    expandRowsAround(first);
    try {
      // Instant, so the toast can be placed against where the field ends up.
      // Not for a scripted Save (autosave): the page must not jump while she reads.
      if (moveFocus) first.scrollIntoView({ block: "center", behavior: "auto" });
    } catch {
      /* old browser: the toast still says what is wrong */
    }
    if (moveFocus) focusField(first, FOCUS_FRAMES);
    if (raisedByDecap(before)) return;
    closeStaleDecapToasts(before);
    var where = rowPath(first);
    var msg = (where ? where + ": " : "") + messageOf(first);
    var more = lists.length - 1;
    toast("Not saved yet. " + msg + (more > 0 ? " (" + more + " more below.)" : ""), fieldInLowerHalf(first));
  }

  function afterClick(e) {
    if (!isSaveOrPublish(e.target)) return;
    // Taken before Decap handles the click (this listener is in the capture
    // phase), so a toast raised BY the click is told from one left over.
    var before = decapToasts();
    // A scripted click (autosave) is not an editor's attempt: isTrusted is
    // false for it, and for a keydown only a real key press is true.
    // Ctrl+S (autosave-on-hide.js) clicks Save from a script for a real key
    // press, and flags it for the length of that click.
    var moveFocus = e.isTrusted === true || window.__cmsSaveByKey === true;
    var frames = SETTLE_FRAMES;
    function tick() {
      if (--frames > 0) window.requestAnimationFrame(tick);
      else report(before, moveFocus);
    }
    window.requestAnimationFrame(tick);
  }

  // react-aria-menubutton selects a Publish menu item on Enter or Space with
  // no click. A <button> is skipped: its own Enter and Space fire a click.
  function afterKeydown(e) {
    if ((e.key !== "Enter" && e.key !== " ") || e.repeat) return;
    var item = e.target && e.target.closest ? e.target.closest('[role="menuitem"]') : null;
    if (!item || String(item.tagName || "").toUpperCase() === "BUTTON") return;
    afterClick(e);
  }

  setLocalePhrase();
  addStyle();
  try {
    new MutationObserver(rewriteFetchFailure).observe(document.documentElement, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    rewriteFetchFailure();
  } catch {
    /* Decap keeps its own message if the toast surface is unavailable. */
  }
  // A save that went through answers any earlier "you missed a required
  // field": close it (and our own "Not saved yet") instead of leaving it
  // stacked over the form beside Decap's "Entry saved".
  try {
    window.CMS.registerEventListener({
      name: "postSave",
      // Must never throw: Decap awaits it inside the save.
      handler: function () {
        try {
          removeToast();
          closeStaleDecapToasts(decapToasts());
        } catch (err) {
          console.warn("[validation-feedback] could not close the old toast", err);
        }
      },
    });
  } catch {
    /* no CMS event API: the stale toast times out on its own, as before */
  }
  document.addEventListener("click", afterClick, true);
  document.addEventListener("keydown", afterKeydown, true);
})();

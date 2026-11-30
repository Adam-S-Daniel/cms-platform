/*
 * admin-kit.js — helpers several admin scripts had each copied.
 *
 * Non-deferred and first in every shell, so both the pre-Decap shims and the
 * deferred enhancers can use window.CMSAdminKit. A publish or save path never
 * depends on it: a caller there checks for it, so a cached shell without this
 * file costs only an advisory toast (its console.warn still fires).
 */
(function () {
  "use strict";

  // Polls tryFn (true = done) every intervalMs once the DOM is parsed, and
  // gives up silently after timeoutMs: the admin works without the extra.
  function whenCMS(tryFn, timeoutMs, intervalMs) {
    var limit = timeoutMs || 30_000;
    var every = intervalMs || 100;
    function poll() {
      var start = Date.now();
      (function tick() {
        if (tryFn()) return;
        if (Date.now() - start > limit) return;
        setTimeout(tick, every);
      })();
    }
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", poll);
    } else {
      poll();
    }
  }

  // The look every admin toast shares, from admin-tokens.css (fallbacks for
  // a cached shell without it). validation-feedback.js paints its own error
  // toast with the same values; keep the two in step.
  var TOAST_CSS =
    "box-sizing:border-box;background:var(--cms-ui-toast-bg,#1f2937);color:var(--cms-ui-toast-text,#fff);" +
    "padding:var(--cms-ui-space-3) var(--cms-ui-space-4);border-radius:var(--cms-ui-radius-lg);" +
    "font-family:var(--cms-ui-font);font-size:var(--cms-ui-text-sm);line-height:1.4;" +
    "max-width:min(560px,calc(100vw - 32px));z-index:2147483647;box-shadow:0 8px 24px var(--cms-ui-scrim);";

  // A role=status pill in the shared look: attr marks it for specs, css
  // places it (and may override the look), and it removes itself after ms.
  function toast(msg, attr, css, ms) {
    try {
      var t = document.createElement("div");
      t.textContent = msg;
      t.setAttribute("role", "status");
      t.setAttribute(attr, "");
      t.style.cssText = TOAST_CSS + css;
      document.body.appendChild(t);
      setTimeout(function () {
        try {
          t.remove();
        } catch {
          /* already gone */
        }
      }, ms);
    } catch {
      /* DOM not ready: the caller's console line is the record */
    }
  }

  window.CMSAdminKit = { whenCMS: whenCMS, toast: toast, TOAST_CSS: TOAST_CSS };
})();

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

  // A role=status pill: attr marks it for specs, css places it (each caller
  // owns its look), and it removes itself after ms.
  function toast(msg, attr, css, ms) {
    try {
      var t = document.createElement("div");
      t.textContent = msg;
      t.setAttribute("role", "status");
      t.setAttribute(attr, "");
      t.style.cssText = css;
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

  window.CMSAdminKit = { whenCMS: whenCMS, toast: toast };
})();

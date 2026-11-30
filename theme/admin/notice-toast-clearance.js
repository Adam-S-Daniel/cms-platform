/* Keep Decap's top-right toasts below the in-flow sign-in, branch and
 * site-gate notices. Their height changes with viewport width and translated copy, so
 * a fixed offset can put "Entry saved" over the coming-soon message. */
(function () {
  "use strict";

  var ids = ["cms-sign-in-expired-banner", "cms-branch-binding-banner", "cms-site-gate-banner"];
  var prop = "--cms-admin-notice-bottom";

  function sync() {
    var bottom = 0;
    for (var i = 0; i < ids.length; i++) {
      var el = document.getElementById(ids[i]);
      if (!el || typeof el.getBoundingClientRect !== "function") continue;
      var edge = el.getBoundingClientRect().bottom;
      if (typeof edge === "number" && isFinite(edge)) bottom = Math.max(bottom, edge);
    }
    if (!document.body || !document.body.style) return;
    var value = bottom ? Math.ceil(bottom) + "px" : "";
    if (document.body.style.getPropertyValue(prop) === value) return;
    if (value) document.body.style.setProperty(prop, value);
    else document.body.style.removeProperty(prop);
  }

  // Coalesce to one pass per frame: every keystroke in the editor is a
  // mutation, and a pass per mutation re-measured or re-queried the page.
  var pending = false;
  function run() {
    if (!pending) return;
    pending = false;
    sync();
  }
  function schedule() {
    if (pending) return;
    pending = true;
    // A background tab fires no animation frame (#644), so there the next
    // task runs the pass, and a tab hidden with a frame still pending runs it
    // at once (below). The guard in run() keeps it to one pass.
    if (document.hidden) setTimeout(run, 0);
    else if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
    else setTimeout(run, 16);
  }
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) run();
  });

  try {
    // No characterData: the banners set their copy with textContent, which is
    // a childList change, and a text edit in the editor cannot move them.
    new MutationObserver(schedule).observe(document.body, {
      childList: true,
      subtree: true,
    });
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, { capture: true, passive: true });
    sync();
  } catch {
    /* Leave Decap's default placement if its DOM surface changes. */
  }
})();

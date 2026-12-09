// The floating Live Preview and Reviews links of admin/index.html. Loaded
// right after those links in <body>, so both elements exist when it runs.
// A file rather than an inline script so the admin Content-Security-Policy
// needs no 'unsafe-inline' (#1197).

// Keep the Live Preview link's `?collection=…` in sync with the
// collection the editor is currently inside, and only SHOW the link
// while an entry editor is open ON A COLLECTION /preview/ CAN ACTUALLY
// RENDER. Decap uses hash routing, so we listen on hashchange (and call
// updateHref once directly for the initial load).
(function () {
  var link = document.getElementById('live-preview-link');
  // Collections with a REAL /preview/ template — see the
  // data-preview-layout variants in theme/_layouts/preview.html. Any
  // OTHER collection falls back there to the "posts" variant and
  // renders as a generic dark blog article with "1 MIN READ" chrome —
  // nothing like the entry actually is on the site. A wrong preview is
  // worse than none (it teaches distrust of the real one), so those
  // collections get no Live Preview button at all rather than a
  // misleading one (cms-platform#328.1). Keep this in lockstep with
  // preview.html's variants — e2e/live-preview-gating-lint.test.js
  // locks both.
  var PREVIEWABLE_COLLECTIONS = { posts: true, pages: true, projects: true };
  // On a separate admin origin (cms.admin_origin, #517) /preview/ is a
  // public page on another origin, which this tab's same-origin Save
  // broadcasts cannot reach — so it could never fill. Hidden there.
  var ADMIN_ORIGIN = !!window.CMS_ADMIN_ORIGIN && location.origin === window.CMS_ADMIN_ORIGIN;
  function updateHref() {
    var h = location.hash || '';
    var m = /#\/collections\/([^\/]+)/.exec(h);
    var col = m ? m[1] : '';
    link.href = '/preview/' + (col ? '?collection=' + encodeURIComponent(col) : '');
    // Only useful while EDITING: /preview/ fills from the editor's
    // Save broadcasts (preview-bridge.js), so on the list / login /
    // workflow routes the button opened a canvas that can never
    // fill. Editor routes: #/collections/<c>/entries/<slug> and
    // #/collections/<c>/new. display:'' restores the stylesheet's
    // flex; the anchor stays in the DOM (link crawler + native-view
    // -live specs address it by id/href, not visibility).
    var editing = /^#\/collections\/[^\/]+\/(entries\/|new(\?|$))/.test(h);
    link.style.display = editing && PREVIEWABLE_COLLECTIONS[col] && !ADMIN_ORIGIN ? '' : 'none';
  }
  window.addEventListener('hashchange', updateHref);
  updateHref();
})();

// Reviews -> "Back to CMS" must land on the screen the owner left, not
// the admin front page (#625.9). Carry the current Decap hash route in
// ?return=; the dashboards validate it (same-origin "#/…" only) before
// using it, so this side only has to keep it current.
(function () {
  var rl = document.getElementById('reviews-link');
  if (!rl) return;
  function syncReviewsReturn() {
    var h = window.location.hash;
    rl.setAttribute('href', '/admin/reviews/' + (h && h.length > 1 ? '?return=' + encodeURIComponent(h) : ''));
  }
  window.addEventListener('hashchange', syncReviewsReturn);
  syncReviewsReturn();
})();

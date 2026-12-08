// The order the visual-regression run captures pages in, so that its early
// stop (regression-video.spec.js) finds differences as soon as possible and
// shows the reviewer a spread of them.
//
//   1. Pages whose built HTML this PR did NOT change. When they differ, it is
//      through a shared file (CSS, JS, an image): the unintended change a
//      reviewer most needs to see, and the cheapest way to reach the stop.
//   2. Pages whose HTML changed: the intended edits.
//   3. The admin shells.
//   4. New pages last: they are never regressions and never count toward the
//      stop.
//
// Within 1 and 2, pages are dealt round-robin by first path segment
// (/, /media/, /blog/, /tags/ ...), so the first few captures are not 500
// pages of one layout. `htmlChanged` comes from build-identical-pages.js;
// without it (the prefilter failed) every page falls in group 1.

function section(pagePath) {
  const first = pagePath.split("/").filter(Boolean)[0];
  return first || "";
}

function spreadBySection(pages) {
  const groups = new Map();
  for (const p of pages) {
    const key = section(p);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(p);
  }
  const queues = [...groups.values()];
  const out = [];
  for (let i = 0; out.length < pages.length; i++) {
    for (const q of queues) if (i < q.length) out.push(q[i]);
  }
  return out;
}

function captureOrder(changes) {
  const htmlChanged = new Set(changes.htmlChanged || []);
  const isAdmin = (p) => p.startsWith("/admin/");
  const seen = new Set();
  const listed = [...(changes.changed || []), ...(changes.unchanged || [])].filter((p) => {
    if (seen.has(p)) return false;
    seen.add(p);
    return true;
  });
  const fresh = (changes.new || []).filter((p) => !seen.has(p));
  return [
    ...spreadBySection(listed.filter((p) => !isAdmin(p) && !htmlChanged.has(p))),
    ...spreadBySection(listed.filter((p) => !isAdmin(p) && htmlChanged.has(p))),
    ...listed.filter(isAdmin),
    ...fresh,
  ];
}

module.exports = { captureOrder, spreadBySection };

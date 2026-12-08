// @lane: local — pure-Node unit tests for the visual-regression capture order
const { test, expect } = require("./base");
const { captureOrder, spreadBySection } = require("./visreg-capture-order");

// The early stop in regression-video.spec.js only pays off if pages likely to
// differ come first, and the order must never DROP a page: the stop, not the
// order, decides what is skipped.

test("spreads pages round-robin by first path segment", () => {
  expect(spreadBySection(["/", "/media/a/", "/media/b/", "/media/c/", "/blog/x/", "/blog/y/"])).toEqual([
    "/",
    "/media/a/",
    "/blog/x/",
    "/media/b/",
    "/blog/y/",
    "/media/c/",
  ]);
});

test("unchanged HTML first, then changed HTML, then admin, then new; nothing lost", () => {
  const changes = {
    changed: ["/", "/admin/", "/admin/reviews/", "/media/a/", "/media/b/", "/blog/x/"],
    new: ["/media/new/"],
    unchanged: ["/media/c/"],
    htmlChanged: ["/media/a/", "/"],
  };
  const order = captureOrder(changes);
  expect(order).toEqual([
    "/media/b/",
    "/blog/x/",
    "/media/c/",
    "/",
    "/media/a/",
    "/admin/",
    "/admin/reviews/",
    "/media/new/",
  ]);
  const all = [...changes.changed, ...changes.new, ...changes.unchanged];
  expect([...order].sort()).toEqual([...all].sort());
});

test("without htmlChanged (prefilter failed) every listed page is kept", () => {
  const changes = { changed: ["/a/", "/b/"], new: [], unchanged: ["/c/"] };
  expect(captureOrder(changes).sort()).toEqual(["/a/", "/b/", "/c/"]);
});

test("a page listed twice is captured once", () => {
  const changes = { changed: ["/a/"], new: ["/a/"], unchanged: ["/a/"] };
  expect(captureOrder(changes)).toEqual(["/a/"]);
});

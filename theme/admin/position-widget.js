/*
 * position-widget.js — the "position" field widget (cms-platform#1179).
 *
 * A collection the site lists in `weight` order used to ask the editor to type
 * a number, with nothing keeping it unique. This widget shows the collection's
 * other items in site order, with the edited item highlighted in place and
 * two buttons, Move up and Move down. Seam usage:
 *
 *   - { name: weight, label: "Position in the list", widget: position,
 *       label_field: title }            # group_field: <name> is optional
 *
 * What it stores: a number in the same key, so layouts keep sorting on it.
 * A move writes a value strictly between the two new neighbors (halfway); to
 * the top, the first item's value minus 1; to the bottom, the last plus 1.
 * Only the edited entry changes, so one save moves one item. It never saves a
 * value another item has (isValid), and when two neighbors share a value it
 * says so and moves to the nearest free place instead.
 *
 * Neighbors come from Decap's own `query` prop (the entries Decap lists for
 * the collection, from whichever backend is configured, test-repo included),
 * never a GitHub request of its own. A failed load shows "could not load the
 * list; the position is unchanged" and leaves the stored value alone.
 *
 * Neighbor titles are content: they reach the page only as React text
 * children (text nodes, the same as textContent); no HTML is built from them.
 * The value is handed to Decap's onChange, so Decap's front-matter serializer
 * writes it.
 *
 * The math is pure and exposed as window.__positionWidget for the vm unit test
 * (e2e/position-widget.test.js); the real-editor half is
 * e2e/cms-position-widget.spec.js.
 */
(function () {
  "use strict";

  // ── Pure helpers ─────────────────────────────────────────────────────────

  function toNumber(v) {
    if (typeof v === "number") return Number.isFinite(v) ? v : null;
    if (typeof v === "string" && v.trim() !== "") {
      var n = Number(v);
      return Number.isFinite(n) ? n : null;
    }
    return null;
  }

  function byName(a, b) {
    var x = String(a.path || "");
    var y = String(b.path || "");
    return x < y ? -1 : x > y ? 1 : 0;
  }

  // Site order: by weight, a tie broken on file name, items with no number
  // after every numbered one (Liquid's sort puts nil last).
  function order(items) {
    var numbered = [];
    var unnumbered = [];
    items.forEach(function (it) {
      var w = toNumber(it.weight);
      var copy = { title: it.title, weight: w, path: it.path };
      (w === null ? unnumbered : numbered).push(copy);
    });
    numbered.sort(function (a, b) {
      return a.weight - b.weight || byName(a, b);
    });
    unnumbered.sort(byName);
    return { numbered: numbered, unnumbered: unnumbered };
  }

  // Where the edited item sits among the numbered others (0 = top). A new or
  // unnumbered item sits at the bottom.
  function indexOf(numbered, value, path) {
    var v = toNumber(value);
    if (v === null) return numbered.length;
    var i = 0;
    while (
      i < numbered.length &&
      (numbered[i].weight < v || (numbered[i].weight === v && byName(numbered[i], { path: path }) < 0))
    ) {
      i++;
    }
    return i;
  }

  // The value for slot k (0..n) between numbered[k-1] and numbered[k], or
  // null when the two share a value (or no number fits between them).
  function valueAt(numbered, k) {
    var n = numbered.length;
    if (n === 0) return 1;
    if (k <= 0) return numbered[0].weight - 1;
    if (k >= n) return numbered[n - 1].weight + 1;
    var a = numbered[k - 1].weight;
    var b = numbered[k].weight;
    var mid = (a + b) / 2;
    return mid > a && mid < b ? mid : null;
  }

  // A move one step up (dir -1) or down (+1) from slot `from`. Skips past any
  // pair of neighbors with no room between them, so it lands on the nearest
  // free place; `blocked` names the first pair skipped.
  function move(numbered, from, dir) {
    var n = numbered.length;
    var k = from + dir;
    if (k < 0 || k > n) return null;
    var blocked = null;
    var value = valueAt(numbered, k);
    while (value === null) {
      if (!blocked) blocked = [numbered[k - 1], numbered[k]];
      k += dir;
      value = valueAt(numbered, k);
    }
    return { index: k, value: value, blocked: blocked };
  }

  // The other item already holding `value`, or null.
  function clash(numbered, value) {
    var v = toNumber(value);
    if (v === null) return null;
    for (var i = 0; i < numbered.length; i++) {
      if (numbered[i].weight === v) return numbered[i];
    }
    return null;
  }

  window.__positionWidget = {
    toNumber: toNumber,
    order: order,
    indexOf: indexOf,
    valueAt: valueAt,
    move: move,
    clash: clash,
  };

  // ── The Decap control ────────────────────────────────────────────────────

  var STYLE_ID = "cms-position-style";
  var CSS = [
    ".cms-position{font-family:var(--cms-ui-font);font-size:var(--cms-ui-text-sm);color:var(--cms-ui-text);max-width:100%;}",
    ".cms-position-list{list-style:none;margin:0;padding:0;border:1px solid var(--cms-ui-line);border-radius:var(--cms-ui-radius);background:var(--cms-ui-surface);max-height:22rem;overflow-y:auto;overflow-x:hidden;}",
    ".cms-position-row{display:flex;align-items:center;gap:var(--cms-ui-space-3);padding:var(--cms-ui-space-2) var(--cms-ui-space-3);border-top:1px solid var(--cms-ui-line);color:var(--cms-ui-muted);min-width:0;}",
    ".cms-position-row:first-child{border-top:0;}",
    ".cms-position-num{flex:0 0 auto;min-width:1.5em;text-align:right;font-variant-numeric:tabular-nums;}",
    ".cms-position-title{flex:1 1 auto;min-width:0;overflow-wrap:anywhere;}",
    ".cms-position-row.is-current{background:var(--cms-ui-info-bg);color:var(--cms-ui-text);}",
    ".cms-position-row.is-current .cms-position-title{font-weight:600;}",
    ".cms-position-buttons{flex:0 0 auto;display:flex;gap:var(--cms-ui-space-2);}",
    ".cms-position-btn{box-sizing:border-box;width:var(--cms-ui-tap);height:var(--cms-ui-tap);min-width:var(--cms-ui-tap);min-height:var(--cms-ui-tap);display:inline-flex;align-items:center;justify-content:center;padding:0;border:1px solid var(--cms-ui-line);border-radius:var(--cms-ui-radius);background:var(--cms-ui-surface);color:var(--cms-ui-text);font:inherit;font-size:var(--cms-ui-text-md);line-height:1;cursor:pointer;}",
    ".cms-position-btn:hover{border-color:var(--cms-ui-accent);}",
    ".cms-position-btn:focus-visible{outline:2px solid var(--cms-ui-focus);outline-offset:2px;}",
    ".cms-position-btn[aria-disabled='true']{color:var(--cms-ui-subtle);cursor:default;border-color:var(--cms-ui-line);}",
    ".cms-position-note{margin:var(--cms-ui-space-2) 0 0;color:var(--cms-ui-muted);}",
    ".cms-position-note.is-problem{padding:var(--cms-ui-space-2) var(--cms-ui-space-3);border:1px solid var(--cms-ui-warn-line);border-radius:var(--cms-ui-radius);background:var(--cms-ui-warn-bg);color:var(--cms-ui-warn-text);}",
    ".cms-position-sr{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0;}",
  ].join("\n");

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var s = document.createElement("style");
    s.id = STYLE_ID;
    s.textContent = CSS;
    document.head.appendChild(s);
  }

  function quoted(title) {
    return "“" + (title || "Untitled") + "”";
  }

  function getIn(map, keys) {
    if (!map) return undefined;
    if (typeof map.getIn === "function") return map.getIn(keys);
    return keys.reduce(function (o, k) {
      return o == null ? undefined : o[k];
    }, map);
  }

  function makeControl(h, createClass) {
    return createClass({
      getInitialState: function () {
        return { status: "loading", numbered: [], unnumbered: [], note: "", problem: false, announce: "" };
      },

      componentDidMount: function () {
        ensureStyle();
        this.initial = this.props.value;
        this.load();
      },

      componentWillUnmount: function () {
        this.gone = true;
      },

      // A move re-orders the rows, and React may move the edited row's node,
      // which drops focus. Put it back on the button that was pressed, and
      // keep the row in view inside the list.
      componentDidUpdate: function () {
        var pending = this.refocus;
        // Wait for the render that carries the new value (the re-ordered one).
        if (!pending || toNumber(this.props.value) !== pending.value) return;
        this.refocus = null;
        var dir = pending.dir;
        var b = dir < 0 ? this.upButton : this.downButton;
        if (!b) return;
        try {
          if (document.activeElement !== b) b.focus({ preventScroll: true });
          var row = b.closest && b.closest("li");
          if (row && row.scrollIntoView) row.scrollIntoView({ block: "nearest" });
        } catch (err) {
          console.warn("[position] could not restore focus after a move", err);
        }
      },

      field: function (key, fallback) {
        var f = this.props.field;
        var v = f && typeof f.get === "function" ? f.get(key) : undefined;
        return v == null ? fallback : v;
      },

      entry: function () {
        var p = this.props;
        try {
          if (typeof p.getEntry === "function") return p.getEntry() || p.entry;
        } catch (err) {
          console.warn("[position] getEntry failed; using the entry prop", err);
        }
        return p.entry;
      },

      load: function () {
        var self = this;
        var p = this.props;
        var labelField = this.field("label_field", "title");
        var groupField = this.field("group_field", null);
        var weightField = this.field("name", "weight");
        var entry = this.entry();
        var ownSlug = getIn(entry, ["slug"]) || "";
        var ownPath = getIn(entry, ["path"]) || "";
        var group = groupField ? getIn(entry, ["data", groupField]) : undefined;
        var collectionName = p.collection && p.collection.get ? p.collection.get("name") : "";
        var failed = function (err) {
          if (self.gone) return;
          console.warn("[position] could not load the list", err);
          self.setState({ status: "failed" });
        };
        if (typeof p.query !== "function" || !collectionName) {
          failed(new Error("no query prop"));
          return;
        }
        var pending;
        try {
          pending = Promise.resolve(p.query(p.forID, collectionName, [labelField], ""));
        } catch (err) {
          failed(err);
          return;
        }
        pending.then(function (action) {
          if (self.gone) return;
          var hits = action && action.payload && action.payload.hits;
          if (!Array.isArray(hits)) {
            failed((action && action.payload && action.payload.error) || new Error("no hits"));
            return;
          }
          var items = [];
          hits.forEach(function (hit) {
            if (!hit || (ownSlug && hit.slug === ownSlug)) return;
            var data = hit.data || {};
            if (groupField && String(data[groupField]) !== String(group)) return;
            items.push({ title: data[labelField], weight: data[weightField], path: hit.path || hit.slug });
          });
          var ordered = order(items);
          self.ownPath = ownPath;
          self.setState({ status: "loaded", numbered: ordered.numbered, unnumbered: ordered.unnumbered });
          // A new (or unnumbered) item starts at the bottom.
          if (toNumber(p.value) === null) {
            var bottom = valueAt(ordered.numbered, ordered.numbered.length);
            p.onChange(bottom);
          }
        }, failed);
      },

      // Decap calls this before a save. Never a value another item has.
      isValid: function () {
        var s = this.state;
        var label = this.field("label", "Position");
        var value = toNumber(this.props.value);
        if (s.status === "loaded") {
          var other = clash(s.numbered, value);
          if (other) {
            return {
              error: {
                type: "CUSTOM",
                message:
                  label + ": " + quoted(other.title) + " already has this place in the list. Use Move up or Move down to pick a free place.",
              },
            };
          }
          if (value === null) {
            return { error: { type: "CUSTOM", message: label + ": use Move up or Move down to place this item." } };
          }
          return true;
        }
        // Not loaded: only an unchanged, existing value may be saved.
        if (value !== null && toNumber(this.initial) === value) return true;
        return {
          error: {
            type: "CUSTOM",
            message:
              s.status === "failed"
                ? label + ": could not load the list, so this item has no place yet. Reload the page and try again."
                : label + ": the list is still loading. Try again in a moment.",
          },
        };
      },

      focus: function () {
        var b = this.upButton || this.downButton;
        if (b && typeof b.focus === "function") b.focus();
      },

      step: function (dir) {
        var s = this.state;
        if (s.status !== "loaded") return;
        var from = indexOf(s.numbered, this.props.value, this.ownPath);
        var result = move(s.numbered, from, dir);
        if (!result) return;
        var total = s.numbered.length + 1;
        var place = result.index + 1;
        var note = "";
        if (result.blocked) {
          note =
            quoted(result.blocked[0].title) +
            " and " +
            quoted(result.blocked[1].title) +
            " have the same place number, so this item cannot go between them. It moved to the nearest free place instead.";
        }
        this.refocus = { dir: dir, value: result.value };
        this.setState({
          note: note,
          problem: !!result.blocked,
          announce: "Moved " + (dir < 0 ? "up" : "down") + ". Now " + place + " of " + total + "." + (note ? " " + note : ""),
        });
        this.props.onChange(result.value);
      },

      render: function () {
        var self = this;
        var p = this.props;
        var s = this.state;
        var label = this.field("label", "Position");
        var kids = [];

        if (s.status === "loading") {
          kids.push(h("p", { key: "msg", className: "cms-position-note", role: "status" }, "Loading the list…"));
        } else if (s.status === "failed") {
          kids.push(
            h(
              "p",
              { key: "msg", className: "cms-position-note is-problem", role: "alert", "data-position-failed": "" },
              "Could not load the list; the position is unchanged.",
            ),
          );
        } else {
          var numbered = s.numbered;
          var own = indexOf(numbered, p.value, this.ownPath);
          var total = numbered.length + 1 + s.unnumbered.length;
          var placed = numbered.length + 1;
          var ownTitle = getIn(this.entry(), ["data", this.field("label_field", "title")]);
          var taken = clash(numbered, p.value);
          var rows = [];
          var num = 0;
          var addRow = function (key, title, current) {
            num += 1;
            var cells = [
              h("span", { key: "n", className: "cms-position-num", "aria-hidden": "true" }, String(num)),
              h("span", { key: "t", className: "cms-position-title" }, title),
            ];
            if (current) {
              var here = num;
              var upOff = here === 1;
              var downOff = here === placed;
              cells.push(
                h("span", { key: "b", className: "cms-position-buttons" }, [
                  h(
                    "button",
                    {
                      key: "up",
                      type: "button",
                      className: "cms-position-btn",
                      "aria-label": "Move up, now " + here + " of " + placed,
                      "aria-disabled": upOff ? "true" : "false",
                      "data-position-move": "up",
                      ref: function (el) {
                        self.upButton = el;
                      },
                      onClick: function () {
                        if (!upOff) self.step(-1);
                      },
                    },
                    "▲",
                  ),
                  h(
                    "button",
                    {
                      key: "down",
                      type: "button",
                      className: "cms-position-btn",
                      "aria-label": "Move down, now " + here + " of " + placed,
                      "aria-disabled": downOff ? "true" : "false",
                      "data-position-move": "down",
                      ref: function (el) {
                        self.downButton = el;
                      },
                      onClick: function () {
                        if (!downOff) self.step(1);
                      },
                    },
                    "▼",
                  ),
                ]),
              );
            }
            rows.push(
              h(
                "li",
                {
                  key: key,
                  className: "cms-position-row" + (current ? " is-current" : ""),
                  "aria-current": current ? "true" : undefined,
                  "data-position-row": current ? "current" : "other",
                },
                cells,
              ),
            );
          };
          for (var i = 0; i <= numbered.length; i++) {
            if (i === own) addRow("__self", ownTitle || "This item", true);
            if (i < numbered.length) addRow("n:" + numbered[i].path, numbered[i].title || "Untitled", false);
          }
          s.unnumbered.forEach(function (it) {
            addRow("u:" + it.path, (it.title || "Untitled") + " (no place yet)", false);
          });
          kids.push(
            h(
              "ol",
              {
                key: "list",
                className: "cms-position-list",
                "aria-label": label + ", " + total + " items",
              },
              rows,
            ),
          );
          if (taken) {
            kids.push(
              h(
                "p",
                { key: "clash", className: "cms-position-note is-problem", "data-position-clash": "" },
                quoted(taken.title) +
                  " already has this item's place number, so the order between them is not fixed. Use Move up or Move down to pick a free place.",
              ),
            );
          } else if (s.note) {
            kids.push(
              h("p", { key: "note", className: "cms-position-note" + (s.problem ? " is-problem" : ""), "data-position-note": "" }, s.note),
            );
          }
        }
        // Always present and empty until a move, so each change is announced.
        kids.push(h("p", { key: "live", className: "cms-position-sr", role: "status", "aria-live": "polite" }, s.announce));

        return h(
          "div",
          {
            id: p.forID,
            tabIndex: -1,
            role: "group",
            "aria-label": label,
            className: "cms-position",
            "data-position-widget": "",
          },
          kids,
        );
      },
    });
  }

  function makePreview(h) {
    return function PositionPreview(props) {
      var v = toNumber(props.value);
      return h("span", null, v === null ? "" : String(v));
    };
  }

  function tryRegister() {
    var cms = window.CMS;
    if (!cms || typeof cms.registerWidget !== "function") return false;
    if (typeof window.h !== "function" || typeof window.createClass !== "function") return false;
    if (typeof cms.getWidget === "function" && cms.getWidget("position")) return true;
    cms.registerWidget("position", makeControl(window.h, window.createClass), makePreview(window.h));
    return true;
  }

  if (window.CMSAdminKit && typeof window.CMSAdminKit.whenCMS === "function") {
    window.CMSAdminKit.whenCMS(tryRegister);
  } else if (typeof document !== "undefined" && document.addEventListener) {
    // A cached shell without admin-kit.js: try once the DOM is parsed.
    document.addEventListener("DOMContentLoaded", tryRegister);
  }
})();

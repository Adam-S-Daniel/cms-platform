/*
 * hidden-switch.js — the "Hidden" switch (the `hidden-switch` field widget).
 *
 * The list, search and the editor bar call an entry kept off the site
 * "Hidden", so the switch that does it is called Hidden too: one word for one
 * thing. It is on to keep an entry off the site and off (the default) to show
 * it. Seam usage:
 *
 *   - { name: published, label: Hidden, widget: hidden-switch, default: true }
 *
 * What it stores: Jekyll's own `published` key, inverted. On writes
 * `published: false`, which Jekyll leaves out of the build; off writes
 * `published: true`. Only an explicit `false` reads as on, so an entry with
 * no `published` key (which Jekyll renders) shows the switch off. `default:
 * true` is the stored value, so a new entry starts shown.
 *
 * The control is Decap's own boolean switch with the value inverted on the way
 * in and out, wrapped in an element carrying WRAP_ATTR. The switch keeps
 * Decap's `published-field-<n>` id, so switch-state-line.js and
 * live-url-derive.js find it as before and read the wrapper to know that
 * aria-checked="true" means hidden. A seam still declaring
 * `{ name: published, widget: boolean }` keeps working: no wrapper, not
 * inverted.
 *
 * The two value mappings are pure and exposed as window.CMSHiddenSwitch for
 * e2e/hidden-switch.test.js.
 */
(function () {
  "use strict";

  // Not "hidden": that is Decap's own widget for a field the form never shows.
  var WIDGET = "hidden-switch";
  var WRAP_ATTR = "data-cms-hidden-switch";

  // The switch's position for a stored `published` value. Only an explicit
  // false is hidden: Jekyll renders an entry without the key.
  function isHidden(published) {
    return published === false;
  }

  // The `published` value to store for a switch position.
  function publishedFor(hidden) {
    return !hidden;
  }

  function makeControl(h, createClass, StockControl) {
    return createClass({
      handleChange: function (hidden) {
        this.props.onChange(publishedFor(hidden === true));
      },
      render: function () {
        var props = Object.assign({}, this.props, {
          value: isHidden(this.props.value),
          onChange: this.handleChange,
        });
        var wrap = {};
        wrap[WRAP_ATTR] = "";
        return h("div", wrap, h(StockControl, props));
      },
    });
  }

  function makePreview(h) {
    return function HiddenPreview(props) {
      return h("span", null, isHidden(props.value) ? "Hidden" : "");
    };
  }

  function tryRegister() {
    var cms = window.CMS;
    if (!cms || typeof cms.registerWidget !== "function" || typeof cms.getWidget !== "function") return false;
    if (typeof window.h !== "function" || typeof window.createClass !== "function") return false;
    if (cms.getWidget(WIDGET)) return true;
    var stock = cms.getWidget("boolean");
    if (!stock || !stock.control) return false;
    cms.registerWidget(WIDGET, makeControl(window.h, window.createClass, stock.control), makePreview(window.h));
    return true;
  }

  window.CMSHiddenSwitch = { isHidden: isHidden, publishedFor: publishedFor, WIDGET: WIDGET, WRAP_ATTR: WRAP_ATTR };

  if (window.CMSAdminKit && typeof window.CMSAdminKit.whenCMS === "function") {
    window.CMSAdminKit.whenCMS(tryRegister);
  } else if (typeof document !== "undefined" && document.addEventListener) {
    // A cached shell without admin-kit.js: try once the DOM is parsed.
    document.addEventListener("DOMContentLoaded", tryRegister);
  }
})();

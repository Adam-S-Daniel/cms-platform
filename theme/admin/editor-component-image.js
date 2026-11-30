/*
 * admin/editor-component-image.js — stops an untouched Image block from
 * being saved as a literal `![]()` line (cms-platform#648).
 *
 * Decap's built-in Image editor component serializes its fields as
 * `![alt](image "title")` with every missing field coerced to "", so an
 * Image block the author inserted and left empty is written to the file as
 * `![]()`, which renders as a broken image. This re-registers the component
 * under the same id ("image") with the stock fields, pattern and parser, and
 * a `toBlock` that writes nothing when no image was chosen.
 *
 * Loaded after `decap-cms.js` in admin/index*.html so `window.CMS` exists
 * and Decap's own registration has already run (a later registration with
 * the same id replaces it).
 */
(function () {
  "use strict";

  var component = {
    id: "image",
    label: "Image",
    fields: [
      { label: "Image", name: "image", widget: "image", media_library: { allow_multiple: false } },
      {
        label: "Alt Text",
        name: "alt",
        hint: "Describe the image for people who can't see it. Leave blank if it's purely decorative.",
      },
      {
        label: "Title",
        name: "title",
        hint: "Text shown when the pointer rests on the image. Most images don't need one.",
      },
    ],
    // Same pattern and parser as Decap's stock Image component.
    pattern: /^!\[([^\]]*)\]\((.*?)(\s"([^"]*)")?\)/,
    fromBlock: function (match) {
      return match && { image: match[2], alt: match[1], title: match[4] };
    },
    toBlock: function (data) {
      var image = data && data.image;
      if (!image) return "";
      var alt = data.alt || "";
      var title = data.title ? ' "' + data.title.replace(/[\\"]/g, "\\$&") + '"' : "";
      return "![" + alt + "](" + image + title + ")";
    },
    // Same preview as the stock component; `window.h` is Decap's
    // createElement.
    toPreview: function (data, getAsset, fields) {
      var field = fields && fields.find(function (f) { return f.get("widget") === "image"; });
      var src = data && data.image ? getAsset(data.image, field) : "";
      return window.h("img", {
        src: src || "",
        alt: (data && data.alt) || "",
        title: (data && data.title) || "",
      });
    },
  };

  function tryRegister() {
    if (window.CMS && typeof window.CMS.registerEditorComponent === "function") {
      window.CMS.registerEditorComponent(component);
      return true;
    }
    return false;
  }

  window.CMSAdminKit.whenCMS(tryRegister);
})();

/*
 * publish-date-rules.js — keeps a post's Hidden switch and Publish Date from
 * contradicting each other.
 *
 * A Publish Date means "hidden until then, shown from then on", and the daily
 * scheduled-posts job (scripts/publish_scheduled_posts.py) acts on it. Two
 * states made no sense and both bit: a future date with Hidden off put the
 * post on the site early, and a date left behind after the post went live made
 * the job show it again the next time someone hid it. So:
 *
 *   1. Choosing a future Publish Date turns Hidden on.
 *   2. Turning Hidden off clears the Publish Date: the post shows now.
 *   3. Turning Hidden on clears a Publish Date that has already passed.
 *   4. Every save checks again, as a backstop for an entry saved before these
 *      rules or edited where 1-3 could not run: a future date turns Hidden on,
 *      and a passed date on a shown post is dropped. An empty date is dropped
 *      too, so the file never carries `publish_date: ""`.
 *
 * A hidden post whose date has passed keeps it: the job has not run yet and
 * shows it next time (clearing the date itself as it does).
 *
 * Posts only: the job scans `_posts/` alone, so a date on any other collection
 * schedules nothing, and hiding such an entry for a date would hide it for good.
 *
 * Rules 1-3 change the open entry through Decap's `CMS.editor` (getCurrentEntry,
 * onEditorChange, applyFieldPatch), which upstream marks experimental. The
 * bundle is pinned to one version with an SRI hash, so it cannot change under
 * us; e2e/publish-date-rules.test.js checks the API is still in that bundle.
 * The changed field is highlighted the way Decap highlights any outside edit.
 * Without `CMS.editor`, rule 4 still runs (`registerEventListener` is stable).
 *
 * The decisions are pure and exposed as window.CMSPublishDateRules for
 * e2e/publish-date-rules.test.js.
 */
(function () {
  "use strict";

  var COLLECTION = "posts";
  var TOGGLE = "published";
  var DATE = "publish_date";

  function parseDate(value) {
    var model = window.CMSEntryStatus;
    if (model && typeof model.parseDate === "function") return model.parseDate(value);
    if (typeof value !== "string" || value.trim() === "") return null;
    var ms = Date.parse(value);
    return isFinite(ms) ? ms : null;
  }

  function hasDate(value) {
    return typeof value === "string" ? value.trim() !== "" : value !== null && value !== undefined;
  }

  // Only an explicit false is hidden, as in hidden-switch.js: Jekyll renders
  // an entry without the key.
  function isHidden(data) {
    return Boolean(data) && data[TOGGLE] === false;
  }

  // Rules 1-3: what to change after one edit, from the entry before and after
  // it. A change to both at once (loading another entry) changes nothing.
  function patchesFor(before, after, now) {
    if (!before || !after) return [];
    var dateChanged = before[DATE] !== after[DATE];
    var hiddenChanged = isHidden(before) !== isHidden(after);
    if (dateChanged === hiddenChanged) return [];
    var when = parseDate(after[DATE]);
    if (dateChanged) {
      return when !== null && when > now && !isHidden(after) ? [{ path: TOGGLE, value: false }] : [];
    }
    if (!hasDate(after[DATE])) return [];
    if (!isHidden(after)) return [{ path: DATE, value: "" }];
    return when === null || when <= now ? [{ path: DATE, value: "" }] : [];
  }

  // Rule 4: what a save must change. { hide, dropDate }, or null for nothing.
  function saveFix(data, now) {
    if (!data || !(DATE in data)) return null;
    if (!hasDate(data[DATE])) return { hide: false, dropDate: true };
    var when = parseDate(data[DATE]);
    if (when !== null && when > now) return isHidden(data) ? null : { hide: true, dropDate: false };
    return isHidden(data) ? null : { hide: false, dropDate: true };
  }

  // The open entry's identity, so an edit is told apart from opening another.
  function keyOf(snapshot) {
    return snapshot.collection + "\u0000" + (snapshot.newRecord ? "\u0000new" : snapshot.path || snapshot.slug);
  }

  function watchEditor(editor) {
    var last = null;
    editor.onEditorChange(function (snapshot) {
      if (!snapshot || snapshot.collection !== COLLECTION) {
        last = null;
        return;
      }
      var current = { key: keyOf(snapshot), data: snapshot.data || {} };
      var before = last && last.key === current.key ? last.data : null;
      last = current;
      var patches = patchesFor(before, current.data, Date.now());
      if (patches.length === 0) return;
      // After the dispatch that called us has finished, not inside it.
      Promise.resolve().then(function () {
        editor.applyFieldPatch(patches);
      });
    });
  }

  function preSave(payload) {
    var entry = payload && payload.entry;
    if (!entry || typeof entry.get !== "function" || entry.get("collection") !== COLLECTION) return undefined;
    var data = entry.get("data");
    if (!data || typeof data.get !== "function" || !data.has(DATE)) return undefined;
    var plain = {};
    plain[TOGGLE] = data.get(TOGGLE);
    plain[DATE] = data.get(DATE);
    var fix = saveFix(plain, Date.now());
    if (!fix) return undefined;
    var out = data;
    if (fix.hide) out = out.set(TOGGLE, false);
    if (fix.dropDate) out = out.delete(DATE);
    return out;
  }

  var started = false;
  function tryStart() {
    var cms = window.CMS;
    if (!cms || typeof cms.registerEventListener !== "function") return false;
    if (started) return true;
    started = true;
    cms.registerEventListener({ name: "preSave", handler: preSave });
    var editor = cms.editor;
    if (editor && typeof editor.onEditorChange === "function" && typeof editor.applyFieldPatch === "function") {
      watchEditor(editor);
    } else if (window.console && typeof window.console.warn === "function") {
      window.console.warn("publish-date-rules: CMS.editor is missing, so only the save check runs.");
    }
    return true;
  }

  window.CMSPublishDateRules = { patchesFor: patchesFor, saveFix: saveFix, preSave: preSave };

  if (window.CMSAdminKit && typeof window.CMSAdminKit.whenCMS === "function") {
    window.CMSAdminKit.whenCMS(tryStart);
  } else if (typeof document !== "undefined" && document.addEventListener) {
    document.addEventListener("DOMContentLoaded", tryStart);
  }
})();

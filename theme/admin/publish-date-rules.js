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
 *   1. Choosing a future Publish Date turns Hidden on. If the date is then
 *      cleared or moved into the past before anyone touches the switch or
 *      the post is saved, Hidden goes back off: rule 1 put it there, so
 *      rule 1 takes it away. After a save or a reload, Hidden is the saved
 *      state, and only the switch changes it.
 *   2. Turning Hidden off clears the Publish Date: the post shows now.
 *   3. Turning Hidden on clears a Publish Date that has already passed.
 *   4. Every save checks again, as a backstop for an entry saved before these
 *      rules or edited where 1-3 could not run: a future date turns Hidden on,
 *      and a passed date on a shown post is dropped. An empty date is dropped
 *      too, so the file never carries `publish_date: ""`. Decap keeps the
 *      form it saved from, so on an entry that already existed the form
 *      shows what rule 4 changed only after a reload; the file is right.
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
  // `autoHidden`: rule 1 turned Hidden on and nobody has moved the switch
  // since, so a date that stops being in the future turns it back off.
  function patchesFor(before, after, now, autoHidden) {
    if (!before || !after) return [];
    var dateChanged = before[DATE] !== after[DATE];
    var hiddenChanged = isHidden(before) !== isHidden(after);
    if (dateChanged === hiddenChanged) return [];
    var when = parseDate(after[DATE]);
    if (dateChanged) {
      var future = when !== null && when > now;
      if (future && !isHidden(after)) return [{ path: TOGGLE, value: false }];
      if (!future && autoHidden === true && isHidden(after)) return [{ path: TOGGLE, value: true }];
      return [];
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

  // Whether the change from `before` to `after` is exactly `patch` landing,
  // and nothing else.
  function isEcho(before, after, patch) {
    if (patch.path === TOGGLE) {
      return isHidden(after) === (patch.value === false) && before[DATE] === after[DATE];
    }
    return (after[DATE] === patch.value || !hasDate(after[DATE])) && isHidden(before) === isHidden(after);
  }

  // The open entry's edits, one store change at a time. A change this script
  // made is not an edit: rule 2 must not clear the date because rule 1's undo
  // turned Hidden off.
  function makeWatcher(apply, now) {
    var last = null;
    var autoHidden = false;
    var own = null;
    return function onChange(snapshot) {
      if (!snapshot || snapshot.collection !== COLLECTION) {
        last = null;
        autoHidden = false;
        own = null;
        return;
      }
      var current = { key: keyOf(snapshot), data: snapshot.data || {} };
      var before = last && last.key === current.key ? last.data : null;
      last = current;
      if (!before) {
        autoHidden = false;
        own = null;
        return;
      }
      // Decap reports every draft change (highlights, validation, other
      // fields); only a change to these two can be our patch landing.
      if (before[DATE] === current.data[DATE] && isHidden(before) === isHidden(current.data)) return;
      var mine = own;
      own = null;
      if (mine && isEcho(before, current.data, mine)) return;
      var patches = patchesFor(before, current.data, now(), autoHidden);
      // Someone moved the switch: what it says now is theirs.
      if (isHidden(before) !== isHidden(current.data)) autoHidden = false;
      if (patches.length === 0) return;
      if (patches[0].path === TOGGLE) autoHidden = patches[0].value === false;
      own = patches[0];
      apply(patches);
    };
  }

  function watchEditor(editor) {
    editor.onEditorChange(
      makeWatcher(function (patches) {
        // After the dispatch that called us has finished, not inside it.
        Promise.resolve().then(function () {
          editor.applyFieldPatch(patches);
        });
      }, Date.now),
    );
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

  window.CMSPublishDateRules = { patchesFor: patchesFor, saveFix: saveFix, preSave: preSave, makeWatcher: makeWatcher };

  if (window.CMSAdminKit && typeof window.CMSAdminKit.whenCMS === "function") {
    window.CMSAdminKit.whenCMS(tryStart);
  } else if (typeof document !== "undefined" && document.addEventListener) {
    document.addEventListener("DOMContentLoaded", tryStart);
  }
})();

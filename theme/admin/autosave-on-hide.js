/*
 * autosave-on-hide.js — admin/ shim that AUTOSAVES the open entry by
 * clicking the toolbar Save button on tab-hide + idle (issues #161 / #160,
 * Decision 2).
 *
 * ── Why ───────────────────────────────────────────────────────────────
 * confirm-wrap-local-backup.js disables Decap's misleading "restore local
 * backup" dialog (that feature silently drops work — see its header). To
 * replace the lost safety net with a RELIABLE one, this shim autosaves "the
 * way the Save button saves": it clicks the real toolbar Save button, so it
 * inherits Save's exact semantics. Under `publish_mode: editorial_workflow`
 * that commits to the entry's own `cms/<collection>/<slug>` PR branch — NOT
 * `main` — so autosaved changes are NOT on the live site until the editor
 * hits Publish/Republish (which merges the PR).
 *
 * ── The Save seam (verbatim from the pinned decap-cms bundle) ─────────
 *   renderWorkflowControls: jsx(SaveButton,{disabled:!i,onClick:()=>i&&e(),
 *     children:t(l?"editor.editorToolbar.saving":"editor.editorToolbar.save")},"save-button")
 * where `i` = hasChanged, `e` = onPersist. (On 3.12.2 the same call read
 * `_n(SaveButton,{disabled:!i,key:"save-button",onClick:()=>i&&e()}, t(...))`
 * — 3.15.x moved to React 19's automatic JSX runtime, so `children` is now a
 * prop and `key` is the third argument. The props that matter are unchanged,
 * and nothing here matches on the markup: we locate Save by its rendered
 * text, so this note is documentation only.) The onClick is a BUILT-IN NO-OP
 * when there are no unsaved changes (`i && e()`), so a Save click on a clean
 * entry produces no commit / no empty PR — we rely on that: tab-hide / idle
 * clicks on a non-dirty entry do nothing. We locate the Save button by its
 * trimmed textContent === "Save" (which EXCLUDES the "Saving..." — three
 * ASCII dots — persisting state). The Save button only exists in
 * editorial_workflow mode; on the simple/local backend (Publish-only) this
 * shim finds no button and is harmlessly inert.
 *
 * ── Cadence: tab-hide + idle (NOT a fast per-keystroke timer) ─────────
 *  (a) `visibilitychange` → document.visibilityState === "hidden"
 *  (b) `pagehide`
 *  (c) idle: after IDLE_MS with no user input (keydown / mousedown / input
 *      reset the timer). Fires ONCE per idle period, not per keystroke — the
 *      timer only elapses after the editor stops typing for IDLE_MS, and is
 *      not re-armed until the next input. IDLE_MS defaults to 120000ms (2min)
 *      and is overridable via `window.__AUTOSAVE_IDLE_MS` (a TEST SEAM — the
 *      @admin-write e2e spec sets it low to exercise the idle path; also
 *      documented in theme/admin/README.md's window.CMS_* / contract table).
 *
 * ── Incomplete-entry guard (#625 item 3) ──────────────────────────────
 * No trigger clicks Save while a required text field is empty: Decap's Save
 * would only paint validation errors + a toast the owner never asked for.
 * See hasEmptyRequiredField() below.
 *
 * ── Route gate ────────────────────────────────────────────────────────
 * Acts only on entry-editor routes — hash `#/collections/<c>/entries/<slug>`
 * or `#/collections/<c>/new` — mirroring the entry-route logic the admin
 * shells + native-preview-href.js use. Off an entry route (list / login /
 * workflow board) there is nothing to save.
 *
 * Loaded via a DEFERRED <script> tag AFTER decap-cms.js (post-load behaviour;
 * it clicks a button Decap renders). It wraps NOTHING (no fetch, no confirm),
 * so it composes with publish-via-auto-merge.js + confirm-wrap-local-backup.js.
 */
(function () {
  "use strict";

  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (window.__autosaveOnHideInstalled) return;
  window.__autosaveOnHideInstalled = true;

  var DEFAULT_IDLE_MS = 120000;

  // Entry-editor routes only: #/collections/<c>/entries/<slug> or /new.
  // Mirrors the shells' live-preview-link route gate + native-preview-href.js.
  function onEntryEditorRoute() {
    var h = location.hash || "";
    return /^#\/collections\/[^/]+\/(entries\/|new(\?|$))/.test(h);
  }

  // The toolbar Save button = a <button> whose trimmed textContent is exactly
  // "Save". The exact match EXCLUDES the persisting "Saving..." label (three
  // ASCII dots) and any other toolbar button (Publish, Delete...).
  function findSaveButton() {
    var buttons = document.querySelectorAll("button");
    for (var i = 0; i < buttons.length; i++) {
      var b = buttons[i];
      if ((b.textContent || "").trim() === "Save") return b;
    }
    return null;
  }

  // True when a REQUIRED text field on the open entry is still empty.
  //
  // Why (cms-platform#625 item 3): Decap's Save validates before it persists.
  // On a half-filled entry (typically a brand-new one the owner stepped away
  // from) the idle-timer click made Decap paint every empty required field red
  // ("TITLE IS REQUIRED.") and raise the "you've missed a required field"
  // toast — to the owner, being told off for a Save she never pressed. And the
  // click could not have saved anything: validation fails, nothing persists.
  // So an incomplete entry is skipped: nothing is lost, and the errors stay
  // hidden until the owner presses Save herself. Tab-hide / pagehide use the
  // same guard (the same failed Save would flash errors on return).
  //
  // How: Decap renders <label for=ID> per field and appends " (optional)" to
  // the label of every `required: false` field, so a label without that suffix
  // is a required field and #ID is its control. Plain <input>/<textarea>/
  // <select> controls and an empty rich-text editor (emptyRichText) are judged.
  // Widgets whose input value does not mirror the field value (react-select /
  // relation comboboxes, an unlocatable id) are "unknown", never "empty" — otherwise a
  // filled Category would block autosave forever. A bad format (e.g. a URL
  // pattern) is not detected here; Decap still reports that if it is saved.
  function hasEmptyRequiredField() {
    var labels = document.querySelectorAll("label[for]");
    for (var i = 0; i < labels.length; i++) {
      var label = labels[i];
      if (/\(optional\)\s*$/i.test((label.textContent || "").trim())) continue;
      if (emptyRichText(label)) return true;
      var el = document.getElementById(label.getAttribute("for"));
      if (!el) continue;
      var tag = (el.tagName || "").toUpperCase();
      if (tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT") continue;
      var role = el.getAttribute && el.getAttribute("role");
      if (role === "combobox" || role === "listbox") continue;
      if (el.getAttribute && el.getAttribute("aria-autocomplete")) continue;
      var type = ((el.getAttribute && el.getAttribute("type")) || "").toLowerCase();
      if (type === "checkbox" || type === "radio" || type === "hidden") continue;
      if (String(el.value == null ? "" : el.value).trim() === "") return true;
    }
    return false;
  }

  // A required rich-text Body sits beside its label as a Slate
  // contenteditable, not under the label's id. Judged only when the label's
  // own box holds one label, so a parent object's box (whose children may be
  // optional) never counts. Slate pads an empty line with a zero-width
  // character and may show a placeholder; neither is text.
  function emptyRichText(label) {
    var box = label.parentElement;
    if (!box || !box.querySelector || box.querySelectorAll("label[for]").length !== 1) return false;
    var ce = box.querySelector('[contenteditable="true"]');
    if (!ce) return false;
    var text = String(ce.textContent || "");
    var ph = ce.querySelectorAll ? ce.querySelectorAll("[data-slate-placeholder]") : [];
    for (var p = 0; p < ph.length; p++) text = text.replace(String(ph[p].textContent || ""), "");
    return text.replace(/[​﻿]/g, "").trim() === "";
  }

  // The save-click fire function. Route-gated; clicks Save iff we're on an
  // entry editor and a "Save" button exists. Decap's own onClick guard
  // (()=>hasChanged&&onPersist()) makes a click on a clean entry a no-op, so
  // this never produces an empty commit / empty PR.
  function fire() {
    if (!onEntryEditorRoute()) return;
    var btn = findSaveButton();
    if (!btn) return;
    if (hasEmptyRequiredField()) return;
    btn.click();
    // Always log (error/warn are the levels the host-loop trace captures);
    // the e2e spec can assert the fire via this tag too.
    console.warn("[autosave-on-hide] clicked Save (tab-hide / idle autosave)");
  }

  function idleMs() {
    var v = window.__AUTOSAVE_IDLE_MS;
    return typeof v === "number" && v > 0 ? v : DEFAULT_IDLE_MS;
  }

  // Idle timer: reset on user input; fires ONCE when IDLE_MS elapses with no
  // input (then stays un-armed until the next input — once per idle period).
  var idleTimer = null;
  function resetIdle() {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(function () {
      idleTimer = null;
      fire();
    }, idleMs());
  }

  // Tab-hide + close.
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "hidden") fire();
  });
  window.addEventListener("pagehide", fire);

  // User-input listeners drive the idle cadence (capture phase so we see the
  // event even if Decap stops propagation). keydown/mousedown/input reset the
  // timer — so the idle save fires after the editor pauses, not per keystroke.
  ["keydown", "mousedown", "input"].forEach(function (evt) {
    document.addEventListener(evt, resetIdle, true);
  });

  function inOverlay(el) {
    return Boolean(el && typeof el.closest === "function" && el.closest('[role="dialog"], [class*="MediaLibrary"]'));
  }

  // Ctrl+S / Cmd+S in the editor saves the entry instead of opening the
  // browser's "save page" dialog. An explicit save skips the empty-field
  // guard: the editor asked, so Decap should show what is missing.
  // validation-feedback.js reads __cmsSaveByKey during the click and treats
  // it as the editor's own attempt (focus moves to the failing field). With
  // no Save button (the local shell's Publish-only toolbar) nothing is clicked.
  document.addEventListener(
    "keydown",
    function (e) {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || String(e.key).toLowerCase() !== "s") return;
      if (!onEntryEditorRoute()) return;
      if (typeof e.preventDefault === "function") e.preventDefault();
      if (e.repeat) return;
      // In an open dialog or the media library the editor is not looking at
      // the entry, so a save there would act on something they cannot see.
      if (inOverlay(e.target) || inOverlay(document.activeElement)) return;
      var btn = findSaveButton();
      if (!btn) return;
      window.__cmsSaveByKey = e.isTrusted === true;
      try {
        btn.click();
      } finally {
        window.__cmsSaveByKey = false;
      }
    },
    true,
  );

  // Small test surface — lets a spec assert the shim is installed and drive
  // the save-click directly if needed.
  window.__autosaveOnHide = {
    installed: true,
    fire: fire,
  };
})();

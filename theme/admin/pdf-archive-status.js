/*
 * admin/pdf-archive-status.js — cms-platform#1192.
 *
 * ── The problem ─────────────────────────────────────────────────────────
 * A site that turns on automatic PDF copies (`cms.pdf_archive` in
 * _config.yml; docs/MEDIA-ARCHIVE.md "Automatic capture") saves a private
 * copy of each media item's linked page within a day of the item being
 * published (a daily job that GitHub can start hours late). Without a word in the editor, an empty "Archived PDF" field
 * reads as "nobody did this", and a page that turns automated readers away
 * fails silently.
 *
 * ── The fix ─────────────────────────────────────────────────────────────
 * One line of text under the Archived PDF field says what happened, from the
 * capture status file the daily job keeps on the site repository's
 * `persistent/media-archive` branch (scripts/media_archive_capture/status.py):
 *
 *   saved      "A private copy was saved automatically on Dec 5, 2026."
 *   waiting    "A copy is saved automatically within a day of being published."
 *   retrying   "Couldn't save a copy yet: <reason>. It will try again on Dec 6, 2026."
 *              (also a try the Internet Archive's refusals put off, which has
 *              0 attempts and an `archive_deferrals` count; other keys are
 *              ignored)
 *   gave up    "Couldn't save a copy: <reason>. It has stopped trying, so a copy
 *               has to be added by hand."
 *   no link    "No link, so no copy is made automatically."
 *
 * The reasons are the same plain sentences as the "stopped" issue the job
 * keeps (report.py REASONS; e2e/pdf-archive-status.test.js holds them in
 * lockstep). A file name someone typed by hand gets no line.
 *
 * Rules it keeps: only when the site injected window.CMS_PDF_ARCHIVE=true
 * (both render paths); the line is APPENDED to the field's own wrapper, after
 * React's children, never re-parenting a Decap node; nothing is `position:
 * fixed`; every string is set with textContent; no field value is ever
 * written into the text (the link and the file name are only tested for
 * being there). The status file is read only with the signed-in editor's
 * GitHub token, as every other GitHub read under theme/admin is: with no
 * token (the test-repo and local backends) nothing reaches GitHub and no line
 * is shown, which the admin specs that forbid GitHub requests rely on. The
 * read uses `cache: "no-cache"` like every GitHub GET under theme/admin (#386).
 *
 * Exposed as window.CMSPdfArchiveStatus for e2e/pdf-archive-status.test.js.
 */
(function () {
  "use strict";

  var LINE_ATTR = "data-cms-pdf-archive-status";
  var FIELD_SELECTOR = '[id^="pdf_archive_file-field-"]';
  var LINK_SELECTOR = '[id^="article_url-field-"]';
  var API = "https://api.github.com";
  var BRANCH = "persistent/media-archive";
  var STATUS_PATH = "capture-status.json";
  var TOKEN_STORAGE_KEY = "decap-cms-user";
  var STALE_MS = 60 * 1000;
  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  // The same words as scripts/media_archive_capture/report.py REASONS.
  var REASONS = {
    blocked: "the site turns away automated readers",
    paywall_or_sign_in: "the page is behind a paywall or sign-in",
    not_found: "the page is gone",
    too_short: "the page had too little text to be the full piece",
    name_not_found: "the page names neither the person nor the item's title",
    error: "something went wrong while saving it",
  };

  function reasonFor(failure) {
    return Object.prototype.hasOwnProperty.call(REASONS, failure) ? REASONS[failure] : REASONS.error;
  }

  // "2026-12-05" -> "Dec 5, 2026"; "" for anything else.
  function formatDay(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ""));
    if (!m) return "";
    var month = Number(m[2]);
    var day = Number(m[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return "";
    return MONTHS[month - 1] + " " + day + ", " + m[1];
  }

  // Pure: the line for one item. `record` is its entry in the status file
  // (or null), `hasLink` whether the form's link field holds anything, and
  // `fileName` what the Archived PDF field holds ("" when empty; compared,
  // never shown). null means "no line".
  function sentence(record, hasLink, fileName) {
    var rec = record && typeof record === "object" ? record : null;
    var state = rec ? rec.state : "";
    var file = String(fileName || "").trim();
    var saved = formatDay(rec && rec.last_try);
    if (state === "saved" && saved) {
      // A name someone typed over the saved one is theirs: no line.
      if (file) return file === rec.file ? "A private copy was saved automatically on " + saved + "." : null;
      if (!rec.landed) {
        return "A private copy was saved on " + saved + ". Its file name appears here once that change is live.";
      }
      return "A private copy was saved on " + saved + ", but its file name was removed here, so no new copy is made.";
    }
    if (file) return null;
    if (!hasLink) return "No link, so no copy is made automatically.";
    if (state === "retrying") {
      var next = formatDay(rec.next_try);
      return "Couldn't save a copy yet: " + reasonFor(rec.failure) + "." +
        (next ? " It will try again on " + next + "." : "");
    }
    if (state === "stopped") {
      return "Couldn't save a copy: " + reasonFor(rec.failure) +
        ". It has stopped trying, so a copy has to be added by hand.";
    }
    return "A copy is saved automatically within a day of being published.";
  }

  // { collection, slug } from the editor route; slug "" on a new entry.
  function routeOf(hash) {
    var h = String(hash || "");
    var m = /^#\/collections\/([^/?#]+)\/entries\/([^?#]+)/.exec(h);
    if (m) return { collection: decodeURIComponent(m[1]), slug: decodeURIComponent(m[2]) };
    m = /^#\/collections\/([^/?#]+)\/new/.exec(h);
    if (m) return { collection: decodeURIComponent(m[1]), slug: "" };
    return null;
  }

  function readToken(storage) {
    try {
      var raw = storage && storage.getItem(TOKEN_STORAGE_KEY);
      var user = raw ? JSON.parse(raw) : null;
      return user && typeof user.token === "string" && user.token ? user.token : "";
    } catch (e) {
      return "";
    }
  }

  // The status file's items, {} when it does not exist yet, or null when it
  // could not be read (no line is better than a wrong one).
  async function loadStatus(doFetch, repo, token) {
    if (!/^[^/\s]+\/[^/\s]+$/.test(String(repo || ""))) return null;
    var url = API + "/repos/" + repo.split("/").map(encodeURIComponent).join("/") +
      "/contents/" + encodeURIComponent(STATUS_PATH) + "?ref=" + encodeURIComponent(BRANCH);
    var headers = { Accept: "application/vnd.github.raw+json" };
    if (token) headers.Authorization = "token " + token;
    var res;
    try {
      res = await doFetch(url, { method: "GET", cache: "no-cache", headers: headers });
    } catch (e) {
      return null;
    }
    if (res.status === 404) return {};
    if (res.status !== 200) return null;
    try {
      var doc = await res.json();
      return doc && doc.version === 1 && doc.items && typeof doc.items === "object" ? doc.items : null;
    } catch (e) {
      return null;
    }
  }

  var LINE_CSS =
    "display:block;margin-top:var(--cms-ui-space-2,8px);font-family:var(--cms-ui-font,inherit);" +
    "font-size:var(--cms-ui-text-md,15px);font-weight:600;line-height:1.35;" +
    "color:var(--cms-ui-text,#1f2937);overflow-wrap:anywhere;";

  var state = { items: undefined, loadedAt: 0, loading: false };

  function enabled() {
    return Boolean(window.CMS_PDF_ARCHIVE);
  }

  function refresh() {
    if (state.loading || !enabled()) return;
    if (state.items !== undefined && Date.now() - state.loadedAt < STALE_MS) return;
    var token = "";
    try {
      token = readToken(window.localStorage);
    } catch (e) {
      token = "";
    }
    // Not signed in to GitHub: read nothing (state stays unloaded, so the
    // next paint after sign-in reads it).
    if (!token) return;
    state.loading = true;
    loadStatus(window.fetch.bind(window), window.CMS_REPO, token).then(function (items) {
      state.items = items;
      state.loadedAt = Date.now();
      state.loading = false;
      schedule();
    });
  }

  function lineFor(field) {
    var id = field.id + "-archive-status";
    var line = document.getElementById(id);
    if (line && line.isConnected && line.parentElement === field.parentElement) return line;
    if (line) line.remove();
    line = document.createElement("span");
    line.id = id;
    line.setAttribute(LINE_ATTR, "");
    line.setAttribute("aria-live", "polite");
    line.style.cssText = LINE_CSS;
    field.parentElement.appendChild(line);
    return line;
  }

  function valueOf(el) {
    return el && typeof el.value === "string" ? el.value.trim() : "";
  }

  function paint() {
    if (!enabled()) return;
    var field = document.querySelector(FIELD_SELECTOR);
    var route = routeOf(window.location && window.location.hash);
    if (!field || !field.parentElement || !route) return;
    if (state.items === undefined || state.items === null) {
      refresh();
      return;
    }
    var record = route.slug ? state.items[route.slug] || null : null;
    var text = sentence(record, Boolean(valueOf(document.querySelector(LINK_SELECTOR))), valueOf(field));
    var existing = document.getElementById(field.id + "-archive-status");
    if (text === null) {
      if (existing) existing.remove();
      return;
    }
    var line = lineFor(field);
    if (line.textContent !== text) line.textContent = text;
  }

  var queued = false;
  function schedule() {
    if (queued) return;
    queued = true;
    var run = function () {
      queued = false;
      try {
        paint();
      } catch (e) {
        console.warn("[pdf-archive-status] could not show the copy status:", e);
      }
    };
    if (typeof window.requestAnimationFrame === "function") window.requestAnimationFrame(run);
    else setTimeout(run, 0);
  }

  function start() {
    if (!enabled() || !document.body || typeof MutationObserver !== "function") return;
    new MutationObserver(function (records) {
      for (var i = 0; i < records.length; i++) {
        var t = records[i].target;
        if (t && t.nodeType === 1 && t.hasAttribute(LINE_ATTR)) continue;
        if (t && t.parentElement && t.parentElement.hasAttribute && t.parentElement.hasAttribute(LINE_ATTR)) continue;
        schedule();
        return;
      }
    }).observe(document.body, { subtree: true, childList: true });
    document.addEventListener("input", schedule, true);
    window.addEventListener("hashchange", function () {
      refresh();
      schedule();
    });
    refresh();
    schedule();
  }

  window.CMSPdfArchiveStatus = {
    sentence: sentence,
    formatDay: formatDay,
    routeOf: routeOf,
    reasonFor: reasonFor,
    loadStatus: loadStatus,
    readToken: readToken,
    paint: paint,
    REASONS: REASONS,
    LINE_ATTR: LINE_ATTR,
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();

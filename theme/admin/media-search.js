/*
 * admin/media-search.js — the "New mentions" page (/admin/media-search.html).
 *
 * The weekly search for new mentions writes its finds to a data file on a results
 * branch. This page lets the site owner decide, find by find, whether it
 * belongs on the site. The type menu changes what the find is added as.
 * "Add and show on site" and "Add, but keep it hidden" open the same kind of
 * pull request the website editor's own "new entry" flow opens, already
 * marked for publishing, so it merges once the checks pass; the two differ
 * only in the entry's `published` key (the site's Hidden switch, inverted).
 * "Not for the site" only records the decision.
 *
 * ── Shape ──────────────────────────────────────────────────────────────
 * Everything that decides something is a pure function on `MediaSearch`
 * (dates, link safety, grouping, merging decisions, building the draft
 * requests) and is unit-tested in e2e/media-search.test.js. `createApi`
 * wraps GitHub's REST API around an injected `fetch`, so the tests run it
 * against a fake. The DOM code at the bottom only runs on the page itself
 * (it needs #ms-app) and builds every node with createElement/textContent:
 * the finds come from the open web and are untrusted, so no data ever goes
 * through innerHTML.
 *
 * ── Sign-in ────────────────────────────────────────────────────────────
 * Reuses the website editor's session (localStorage `decap-cms-user`,
 * `.token`), sent as `Authorization: token …` like reviews/index.html. No
 * token, or a 401, means "please sign in to the website editor first".
 *
 * ── The draft ──────────────────────────────────────────────────────────
 * Mirrors scripts/media_discovery/github_api.py `open_entry_pr` and
 * render.py `render_pr`: branch cms/<collection>/<slug> from the production
 * branch head, the entry file committed on it, a pull request to the
 * production branch titled `Create Media “slug”` (or Events), labels
 * decap-cms/pending_publish + cms/ready + media-discovery (the search's own
 * pull requests stay pending_review), and the dedupe marker
 * `<!-- media-discovery:v1 url=… -->` on the body's first line.
 * `normalizeUrl`, `safeMd`, `slugify` and `renderEntry` are ports of
 * domains.py `normalize_url` and render.py `safe_md`, `slugify` and
 * `render_entry`; e2e/media-search.test.js pins them to values the Python
 * produced.
 *
 * ── The same mention twice ─────────────────────────────────────────────
 * `matchItems` is a port of dedupe.py `match` (the rule is written out
 * there); both test suites run the cases in
 * scripts/media_discovery/tests/match_cases.json. An undecided find that is
 * "same" as a find already added or skipped, or that the search marked
 * `duplicate_of` an item already on the site, is not New: the Skipped tab
 * lists it, with no Undo. One that only might repeat something carries a
 * "Possible duplicate of …" note (`duplicateNotes`).
 */
(function () {
  "use strict";

  // ── Where the data lives ─────────────────────────────────────────────
  // The ONE place to change if the results move (for example to a separate
  // private data repository).
  var DATA_SOURCE = {
    repo: (typeof window !== "undefined" && window.CMS_REPO) || "",
    branch: "persistent/media-search",
    findingsPath: "findings.json",
    decisionsPath: "decisions.json",
  };
  // The draft's production branch: the site's configured one, else the
  // repository's default branch (what the weekly search itself uses).
  var PRODUCTION_BRANCH = (typeof window !== "undefined" && window.CMS_PRODUCTION_BRANCH) || "";
  // `decap-cms/pending_publish` + `cms/ready` are what the editor's own
  // Publish leaves on a pull request (publish-via-auto-merge.js): the
  // site's auto-merge-when-ready job merges it once the checks pass.
  var ADD_LABELS = ["decap-cms/pending_publish", "cms/ready", "media-discovery"];
  var TOKEN_STORAGE_KEY = "decap-cms-user";
  var API = "https://api.github.com";
  var EDITOR_PATH = "/admin/";

  var MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August",
    "September", "October", "November", "December"];
  var KIND_LABELS = {
    upcoming_talk: "Upcoming talk",
    past_talk: "Talk or panel",
    podcast: "Podcast or interview",
    press: "In the press",
    authored_article: "Article you wrote",
    brief_testimony: "Report or testimony",
  };

  // ── Dates ────────────────────────────────────────────────────────────
  function parseDate(s) {
    var m = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(String(s || "").trim());
    if (!m) return null;
    var month = Number(m[2]);
    var day = m[3] === undefined ? null : Number(m[3]);
    if (month < 1 || month > 12) return null;
    if (day !== null && (day < 1 || day > 31)) return null;
    return { year: Number(m[1]), month: month, day: day };
  }

  // "2026-03-24" -> "March 24, 2026"; "2026-03" -> "March 2026"; else "".
  function formatDate(s) {
    var d = parseDate(s);
    if (!d) return "";
    if (d.day === null) return MONTHS[d.month - 1] + " " + d.year;
    return MONTHS[d.month - 1] + " " + d.day + ", " + d.year;
  }

  // A start and an optional end, the way the site shows an event's dates.
  function formatDateRange(start, end) {
    var a = parseDate(start);
    var b = parseDate(end);
    if (!a) return "";
    if (!b || a.day === null || b.day === null || String(end) <= String(start)) return formatDate(start);
    var mon = function (d) { return MONTHS[d.month - 1]; };
    if (a.year === b.year && a.month === b.month) return mon(a) + " " + a.day + " – " + b.day + ", " + a.year;
    if (a.year === b.year) return mon(a) + " " + a.day + " – " + mon(b) + " " + b.day + ", " + a.year;
    return formatDate(start) + " – " + formatDate(end);
  }

  // An ISO time such as 2026-11-10T13:00:00Z. Only the calendar date is
  // shown, read from the text so the viewer's time zone cannot move it.
  function formatTimestamp(iso) {
    var m = /^(\d{4}-\d{2}-\d{2})/.exec(String(iso || ""));
    return m ? formatDate(m[1]) : "";
  }

  // ── Links ────────────────────────────────────────────────────────────
  // The href to render for an untrusted URL, or null when it is not a plain
  // http(s) link (javascript:, data:, relative text, and so on).
  function safeUrl(u) {
    if (typeof u !== "string" || !u.trim()) return null;
    var parsed;
    try {
      parsed = new URL(u.trim());
    } catch (e) {
      return null;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (!parsed.hostname) return null;
    return parsed.href;
  }

  // ── Reasons ──────────────────────────────────────────────────────────
  // One line of "Why we're not sure", as { lead, href, predicate }: the
  // sentence is `lead` (linked to `href` when there is one) then `predicate`.
  // A reason about the main link leads with "The main link" and never links
  // (the card already has "Open the page"). A reason about another page leads
  // with that page's title, linked. `text` is a bare predicate, or an older
  // full sentence starting "Another page " or "The main link ". Title and
  // URL are untrusted: the title is capped for display and the URL must pass
  // safeUrl, else the lead is plain text.
  var TITLE_MAX = 90;
  function reasonParts(r) {
    var predicate = String((r && r.text) || "").trim().replace(/^(Another page|The main link)\s+/i, "");
    if (r && r.main) return { lead: "The main link", href: null, predicate: predicate };
    // A reason about the find as a whole (no page): the sentence is all predicate.
    if (r && (r.whole || !String(r.url || "").trim())) return { lead: "", href: null, predicate: predicate };
    var href = safeUrl(r && r.url);
    var title = typeof (r && r.title) === "string" ? r.title.replace(/\s+/g, " ").trim() : "";
    if (title.length > TITLE_MAX) title = title.slice(0, TITLE_MAX - 1).trimEnd() + "\u2026";
    var lead = title;
    if (!lead) {
      var host = href ? new URL(href).hostname.replace(/^www\./i, "") : "";
      lead = host ? "A page on " + host : "Another page";
    }
    return { lead: lead, href: href, predicate: predicate };
  }

  // The pieces of one reason line, in order: [{ text, href }]. An empty lead
  // adds no segment, so a whole-find reason never starts with a stray space.
  function reasonSegments(parts) {
    var out = [];
    if (parts.lead) out.push({ text: parts.lead, href: parts.href || null });
    out.push({ text: (parts.lead ? " " : "") + parts.predicate, href: null });
    return out;
  }

  // ── What each page says ─────────────────────────────────────────────
  // The finding's `sources` (results.py `_sources`): for each page, main one
  // first, its listed author and the passage around the person's name. The
  // search quotes a passage only where the name sits next to one of the
  // person's markers, so a page about someone else with the same name shows
  // at most its author. Each piece is untrusted: capped here, printed with
  // textContent, and the link must pass safeUrl (else no link).
  var EXCERPT_MAX = 400;
  var AUTHOR_MAX = 120;
  function oneLine(s, cap) {
    var text = typeof s === "string" ? s.replace(/\s+/g, " ").trim() : "";
    return text.length > cap ? text.slice(0, cap - 1).trimEnd() + "\u2026" : text;
  }
  function sourceNotes(f) {
    var main = f && f.primary_url;
    return (f && Array.isArray(f.sources) ? f.sources : []).map(function (s) {
      var href = safeUrl(s && s.url);
      return {
        href: href,
        site: href ? new URL(href).hostname.replace(/^www\./i, "") : "",
        main: !!s && s.url === main,
        author: oneLine(s && s.author, AUTHOR_MAX),
        excerpt: oneLine(s && s.excerpt, EXCERPT_MAX),
      };
    }).filter(function (n) { return n.author || n.excerpt; });
  }

  // Only a find that came with a ready-made entry can become a draft; one
  // without (say, an event with no exact date) has to be added by hand.
  var NO_ENTRY_NOTE = "Add it by hand in the website editor if it\u2019s yours.";
  function canAdd(f) {
    return !!(f && f.entry && typeof f.entry === "object" && f.entry.collection && f.entry.path);
  }

  // ── Findings and decisions ───────────────────────────────────────────
  function emptyDecisions() {
    return { version: 1, decisions: {} };
  }

  function normalizeDecisions(doc) {
    var out = emptyDecisions();
    if (doc && typeof doc === "object" && doc.decisions && typeof doc.decisions === "object") {
      Object.keys(doc.decisions).forEach(function (id) {
        var rec = doc.decisions[id];
        if (rec && (rec.decision === "added" || rec.decision === "skipped")) out.decisions[id] = rec;
      });
    }
    return out;
  }

  function mergeDecision(doc, id, record) {
    var out = normalizeDecisions(doc);
    out.decisions[id] = record;
    return out;
  }

  function removeDecision(doc, id) {
    var out = normalizeDecisions(doc);
    delete out.decisions[id];
    return out;
  }

  function byDateDesc(a, b) {
    var x = String(a.date || "");
    var y = String(b.date || "");
    if (x !== y) return x < y ? 1 : -1;
    return String(a.title || "").localeCompare(String(b.title || ""));
  }

  // Undecided finds first-class: ready-to-add ones before the "worth a look"
  // ones, newest first within each. The two done lists are newest decision
  // first. A decision about a find that is no longer in the results is
  // ignored.
  // An undecided find the site or an earlier decision already covers
  // (alreadyHave) is not New: it is listed in `already`, shown with the
  // skipped ones.
  function groupFindings(findings, decisionsDoc) {
    var decisions = normalizeDecisions(decisionsDoc).decisions;
    var list = Array.isArray(findings) ? findings : [];
    var fresh = [];
    var added = [];
    var skipped = [];
    var already = [];
    list.forEach(function (f) {
      if (!f || typeof f.id !== "string") return;
      var rec = decisions[f.id];
      var have = rec ? null : alreadyHave(f, list, decisions);
      if (have) already.push({ finding: f, already: have });
      else if (!rec) fresh.push(f);
      else if (rec.decision === "added") added.push({ finding: f, record: rec });
      else skipped.push({ finding: f, record: rec });
    });
    var rank = function (f) { return f.status === "confirmed" ? 0 : 1; };
    fresh.sort(function (a, b) { return rank(a) - rank(b) || byDateDesc(a, b); });
    var byAt = function (a, b) {
      var x = String(a.record.at || "");
      var y = String(b.record.at || "");
      return x === y ? byDateDesc(a.finding, b.finding) : x < y ? 1 : -1;
    };
    added.sort(byAt);
    skipped.sort(byAt);
    already.sort(function (a, b) { return byDateDesc(a.finding, b.finding); });
    return { fresh: fresh, added: added, skipped: skipped, already: already };
  }

  function kindLabel(kind) {
    return KIND_LABELS[kind] || "Mention";
  }

  // ── The same mention twice (port of dedupe.py match) ────────────────
  var SMALL_WORDS = { a: 1, an: 1, and: 1, at: 1, "for": 1, "in": 1, of: 1, on: 1, the: 1, to: 1, "with": 1 };
  var NOTES_MAX = 3;

  // dedupe.py _fold: NFKC, lowercased, "ß" as "ss".
  function foldText(s) {
    return String(s == null ? "" : s).normalize("NFKC").toLowerCase().replace(/\u00df/g, "ss");
  }

  // dedupe.py _title_key: casefolded letters and digits only.
  function titleKey(s) {
    return foldText(s).replace(/[^\p{L}\p{N}]+/gu, "");
  }

  function titleWords(s) {
    var out = {};
    (foldText(s).match(/[\p{L}\p{N}]+/gu) || []).forEach(function (w) {
      if (!Object.prototype.hasOwnProperty.call(SMALL_WORDS, w)) out["w:" + w] = true;
    });
    return Object.keys(out).map(function (k) { return k.slice(2); });
  }

  function similarTitles(a, b) {
    var wa = titleWords(a);
    var wb = titleWords(b);
    var shared = wa.filter(function (w) { return wb.indexOf(w) !== -1; }).length;
    return shared >= 2 && 5 * shared >= 3 * Math.min(wa.length, wb.length);
  }

  // dedupe.py period: YYYY-MM-DD, YYYY-MM or YYYY, else "".
  function periodOf(v) {
    var text = typeof v === "string" ? v.trim() : "";
    return /^\d{4}(-\d{2}(-\d{2})?)?$/.test(text) ? text : "";
  }

  function normOrNull(u) {
    try {
      return typeof u === "string" && u ? normalizeUrl(u) : null;
    } catch (e) {
      return null;
    }
  }

  // dedupe.py make_item. `primary` is null for an item on the site.
  function matchItem(primary, others, title, date, outlet) {
    var urls = {};
    [primary].concat(Array.isArray(others) ? others : []).forEach(function (u) {
      var n = normOrNull(u);
      if (n) urls[n] = true;
    });
    return {
      urls: urls,
      primary: primary ? normOrNull(primary) : null,
      title: String(title == null ? "" : title),
      date: periodOf(date),
      outlet: String(outlet == null ? "" : outlet),
    };
  }

  // Each finding's item is built once: the page compares every find with
  // every other on each redraw.
  var ITEM_CACHE = typeof WeakMap === "function" ? new WeakMap() : null;
  function findingItem(f) {
    var hit = ITEM_CACHE && f && typeof f === "object" ? ITEM_CACHE.get(f) : undefined;
    if (hit) return hit;
    var item = matchItem(f && f.primary_url, f && f.other_urls, f && f.title, f && f.date, f && f.outlet);
    if (ITEM_CACHE && f && typeof f === "object") ITEM_CACHE.set(f, item);
    return item;
  }

  // "same", "possible" or null for `cand` (a find) against `other`.
  function matchItems(cand, other) {
    var a = cand.date;
    var b = other.date;
    var datesAgree = !a || !b || a.indexOf(b) === 0 || b.indexOf(a) === 0;
    var sameDay = a.length === 10 && a === b;
    var shared = Object.keys(cand.urls).some(function (u) { return other.urls[u]; });
    if (cand.primary && other.urls[cand.primary]) return "same";
    if (shared && sameDay) return "same";
    var key = titleKey(cand.title);
    if (key && key === titleKey(other.title) && datesAgree) return "same";
    if (shared) return "possible";
    var outlet = titleKey(cand.outlet);
    if (sameDay && ((outlet && outlet === titleKey(other.outlet)) || similarTitles(cand.title, other.title))) {
      return "possible";
    }
    return null;
  }

  // Where a site item opens in the website editor, or null.
  function siteEntry(d) {
    if (!d || typeof d.collection !== "string" || !d.collection || typeof d.slug !== "string" || !d.slug) return null;
    return { collection: d.collection, slug: d.slug };
  }

  // The entry as it was added: the type it was added as decides where it is.
  function addedEntry(f, record) {
    if (!canAdd(f)) return null;
    return (record && record.kind && prepareEntry(f, record.kind, record.live)) || f.entry;
  }

  // Why an undecided find is not New, or null: { why, title, href, external }.
  // `why` is "site" (the search found it on the site: `duplicate_of`),
  // "added" (the same as a find already added) or "skipped" (the same as a
  // find skipped BEFORE this one was first seen). A skip made while both
  // were listed does not hide the other: skipping the weaker of two twins
  // must leave the one meant to be added in New.
  function alreadyHave(f, findings, decisions) {
    var dup = f && f.duplicate_of;
    if (dup && typeof dup === "object") {
      var entry = siteEntry(dup);
      return {
        why: "site",
        title: oneLine(dup.title, TITLE_MAX) || "the item on the site",
        href: entry ? editorEntryPath(entry) : safeUrl(dup.url),
        external: !entry,
      };
    }
    var item = findingItem(f);
    var found = null;
    findings.some(function (g) {
      var rec = g && g.id !== f.id && decisions[g.id];
      if (!rec) return false;
      if (rec.decision === "skipped" &&
          !(typeof rec.at === "string" && typeof f.first_seen === "string" && rec.at < f.first_seen)) return false;
      if (matchItems(item, findingItem(g)) !== "same") return false;
      found = { finding: g, record: rec };
      return true;
    });
    if (!found) return null;
    return Object.assign({ why: found.record.decision }, findingLink(found.finding, found.record));
  }

  // The link for another find: its added entry in the website editor, else its page.
  function findingLink(g, rec) {
    var entry = rec && rec.decision === "added" ? addedEntry(g, rec) : null;
    return {
      title: oneLine(g.title, TITLE_MAX) || "another find",
      href: entry ? editorEntryPath(entry) : safeUrl(g.primary_url),
      external: !entry,
    };
  }

  // The "Possible duplicate of …" notes for an undecided find, up to three:
  // other finds that match it ("possible", or "same" while both are
  // undecided), then what the search noted (possible_duplicates). Each is
  // { title, href, external }; href is null when there is nothing safe to
  // link to.
  function duplicateNotes(f, findings, decisionsDoc) {
    var decisions = normalizeDecisions(decisionsDoc).decisions;
    var list = Array.isArray(findings) ? findings : [];
    var item = findingItem(f);
    var notes = [];
    var seen = {};
    list.forEach(function (g) {
      if (!g || typeof g.id !== "string" || g.id === f.id || seen[g.id]) return;
      var rec = decisions[g.id];
      var verdict = matchItems(item, findingItem(g));
      if (verdict === "possible" || (verdict === "same" && (!rec || rec.decision === "skipped"))) {
        seen[g.id] = true;
        notes.push(findingLink(g, rec));
      }
    });
    (Array.isArray(f.possible_duplicates) ? f.possible_duplicates : []).forEach(function (d) {
      if (!d || typeof d !== "object") return;
      if (d.where === "site") {
        var entry = siteEntry(d);
        var key = "site:" + (d.path || d.url || d.title);
        if (seen[key]) return;
        seen[key] = true;
        notes.push({
          title: oneLine(d.title, TITLE_MAX) || "an item on the site",
          href: entry ? editorEntryPath(entry) : safeUrl(d.url),
          external: !entry,
        });
      } else if (typeof d.id === "string" && !seen[d.id]) {
        seen[d.id] = true;
        var g = null;
        list.some(function (x) { return x && x.id === d.id && (g = x); });
        notes.push(g ? findingLink(g, decisions[d.id]) : {
          title: oneLine(d.title, TITLE_MAX) || "another find", href: safeUrl(d.url), external: true,
        });
      }
    });
    return notes.slice(0, NOTES_MAX);
  }

  // ── Changing a find's type ──────────────────────────────────────────
  // Port of render.py KIND_TARGET: kind -> [collection, media category].
  var KIND_TARGET = {
    upcoming_talk: ["events", null],
    past_talk: ["media", "Talks & Panels"],
    podcast: ["media", "Podcasts & Interviews"],
    press: ["media", "Press Coverage"],
    authored_article: ["media", "Articles & Commentary"],
    brief_testimony: ["media", "Briefs, Testimony & Reports"],
  };
  var VALUE_MAX = 300;
  var URL_MAX = 2000;
  // The slug prefix render.py takes from the search's
  // `collections.media.weight` (default 1). Only the file name uses it:
  // placeMedia sets the real weight when the item is added.
  var MEDIA_SLUG_WEIGHT = 1;
  // A site that orders its media by a date (newest first) instead of a
  // hand-typed weight names the date's front matter key in
  // `.github/media-discovery.yml` (`collections.media.order_by`); the admin
  // build injects it as window.CMS_MEDIA_ORDER_BY ("" when unset). Port of
  // config.py ORDER_BY_KEY: anything else reads as unset.
  var ORDER_BY_KEY = /^[a-z][a-z0-9_]{0,39}$/;
  function mediaOrderBy(v) {
    return typeof v === "string" && ORDER_BY_KEY.test(v) ? v : "";
  }
  var MEDIA_ORDER_BY = mediaOrderBy(typeof window !== "undefined" && window.CMS_MEDIA_ORDER_BY);

  // "2026-05-14" for a day, "2026-05-01" for a month (render.py's
  // parse_date(...).isoformat()).
  function sortDate(d) {
    var pad = function (n) { return (n < 10 ? "0" : "") + n; };
    return d.year + "-" + pad(d.month) + "-" + pad(d.day === null ? 1 : d.day);
  }

  // Whether `content`'s front matter has a top-level `key:` line. `key` has
  // passed ORDER_BY_KEY, so it is safe inside the pattern.
  function hasFrontMatterKey(content, key) {
    var m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(String(content || ""));
    return !!m && new RegExp("^" + key + ":", "m").test(m[1]);
  }

  // The types a find can be added as. An event needs an exact day, so
  // "Upcoming talk" is offered only for a find with a full date.
  function kindOptions(f) {
    var full = !!parseDate(f && f.date) && String(f.date).length === 10;
    return Object.keys(KIND_LABELS).filter(function (k) {
      return k !== "upcoming_talk" || full || (f && f.kind === k);
    });
  }

  // Port of render.py slugify (NFKD, casefold, ASCII letters and digits,
  // capped at a word boundary).
  function slugify(s, maxLen) {
    var cap = maxLen == null ? 60 : maxLen;
    var folded = String(s == null ? "" : s).toLowerCase().replace(/\u00df/g, "ss")
      .normalize("NFKD").replace(/\p{M}/gu, "");
    var slug = folded.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    if (slug.length > cap) {
      if (slug.charAt(cap) === "-") {
        slug = slug.slice(0, cap);
      } else {
        var cut = slug.slice(0, cap);
        slug = cut.indexOf("-") !== -1 ? cut.slice(0, cut.lastIndexOf("-")) : cut;
      }
      slug = slug.replace(/^-+|-+$/g, "");
    }
    return slug || "item";
  }

  // Port of render.py _event_display.
  function eventDisplay(start, end) {
    var m = function (d) { return MONTHS[d.month - 1]; };
    var after = end && (end.year * 10000 + end.month * 100 + end.day) > (start.year * 10000 + start.month * 100 + start.day);
    if (!after) return m(start) + " " + start.day + ", " + start.year;
    if (end.year === start.year && end.month === start.month) {
      return m(start) + " " + start.day + " \u2013 " + end.day + ", " + start.year;
    }
    if (end.year === start.year) return m(start) + " " + start.day + " \u2013 " + m(end) + " " + end.day + ", " + end.year;
    return m(start) + " " + start.day + ", " + start.year + " \u2013 " + m(end) + " " + end.day + ", " + end.year;
  }

  // One front matter line. A string value is written by JSON.stringify,
  // whose double-quoted output is a valid YAML double-quoted scalar (the
  // values are already one line with no control characters), so the find's
  // untrusted text cannot end the value or add a key.
  function yamlLine(key, value) {
    return key + ": " + (typeof value === "number" ? String(value) : JSON.stringify(value));
  }

  // Port of render.py render_entry, for a find whose type the editor changed
  // to the other collection, or a media find the search wrote before the site
  // ordered media by date. `orderBy` is the site's date key ("" for weight).
  function renderEntry(f, kind, orderBy) {
    var target = KIND_TARGET[kind];
    var lines;
    var collection = target[0];
    var slug;
    var folder;
    if (collection === "events") {
      var start = parseDate(f.date);
      if (!start || String(f.date).length !== 10) return null;
      var end = parseDate(f.end_date);
      slug = f.date + "-" + slugify(f.title);
      folder = "_events";
      lines = [
        yamlLine("title", cleanText(f.title, VALUE_MAX)),
        yamlLine("org", cleanText(f.outlet, VALUE_MAX)),
        yamlLine("start_date", cleanText(f.date, VALUE_MAX)),
        yamlLine("date_display", cleanText(eventDisplay(start, end && end.day ? end : null), VALUE_MAX)),
        yamlLine("location", ""),
        yamlLine("session", ""),
        yamlLine("event_url", cleanText(f.primary_url, URL_MAX)),
        yamlLine("published", true),
      ];
    } else if (orderBy) {
      var day = parseDate(f.date);
      if (!day) return null;
      slug = slugify(f.title);
      folder = "_media";
      lines = [
        yamlLine("category", target[1]),
        yamlLine("title", cleanText(f.title, VALUE_MAX)),
        yamlLine("source", cleanText(f.outlet, VALUE_MAX)),
        yamlLine(orderBy, sortDate(day)),
        yamlLine("article_url", cleanText(f.primary_url, URL_MAX)),
        yamlLine("published", true),
      ];
    } else {
      var d = parseDate(f.date);
      slug = MEDIA_SLUG_WEIGHT + "-" + slugify(f.title);
      folder = "_media";
      lines = [
        yamlLine("category", target[1]),
        yamlLine("title", cleanText(f.title, VALUE_MAX)),
        yamlLine("source", cleanText(f.outlet, VALUE_MAX)),
        yamlLine("date_display", d ? MONTHS[d.month - 1] + " " + d.year : ""),
        yamlLine("article_url", cleanText(f.primary_url, URL_MAX)),
        yamlLine("weight", MEDIA_SLUG_WEIGHT),
        yamlLine("published", true),
      ];
    }
    return {
      collection: collection,
      slug: slug,
      path: folder + "/" + slug + ".md",
      content: "---\n" + lines.join("\n") + "\n---\n",
    };
  }

  // Set one top-level front matter key: replace its line, or add it last.
  function setFrontMatter(content, key, value) {
    var text = String(content);
    var m = /^---\r?\n([\s\S]*?\r?\n)?---(\r?\n|$)/.exec(text);
    if (!m) return text;
    var body = m[1] || "";
    var line = yamlLine(key, value);
    var re = new RegExp("^" + key + ":[^\\r\\n]*$", "m");
    body = re.test(body) ? body.replace(re, function () { return line; }) : body + line + "\n";
    return "---\n" + body + "---" + m[2] + text.slice(m[0].length);
  }

  // The find as it will be added: its entry for the chosen type, with the
  // site's Hidden switch (Jekyll's own `published` key, inverted) off or on.
  // Within media only the category changes, so the slug, path and the
  // search's own wording stay as they were. On a site that orders media by
  // date (`orderBy`, default the injected setting), a media entry the search
  // wrote with a weight is written again with the date instead, so a find
  // from before the switch adds no weight. Null when it cannot be added.
  function prepareEntry(f, kind, live, orderBy) {
    if (!canAdd(f)) return null;
    var by = orderBy === undefined ? MEDIA_ORDER_BY : mediaOrderBy(orderBy);
    var want = KIND_TARGET[kind] ? kind : f.kind;
    var target = KIND_TARGET[want];
    var entry = f.entry;
    var stale = !!by && !!target && target[0] === "media" && entry.collection === "media" &&
      (!hasFrontMatterKey(entry.content, by) || hasFrontMatterKey(entry.content, "weight"));
    if (stale) {
      entry = renderEntry(f, want, by);
      if (!entry) return null;
    } else if (target && want !== f.kind) {
      if (target[0] === "media" && entry.collection === "media") {
        entry = {
          collection: entry.collection, slug: entry.slug, path: entry.path,
          content: setFrontMatter(entry.content, "category", target[1]),
        };
      } else {
        entry = renderEntry(f, want, by);
        if (!entry) return null;
      }
    }
    return {
      collection: entry.collection,
      slug: entry.slug,
      path: entry.path,
      content: setFrontMatter(entry.content, "published", !!live),
    };
  }

  // ── Text for a pull request body (ports of render.py) ────────────────
  var WORD_JOINER = "⁠";

  // One line, no control or format characters, capped (render.py _clean).
  function cleanText(s, cap) {
    var out = "";
    var str = String(s == null ? "" : s);
    for (var ch of str) {
      if (/[\p{Cc}\p{Cf}]/u.test(ch)) {
        if (ch === "\n" || ch === "\r" || ch === "\t") out += " ";
        continue;
      }
      out += /[\p{Zl}\p{Zp}]/u.test(ch) ? " " : ch;
    }
    out = out.split(/\s+/).filter(Boolean).join(" ");
    return Array.from(out).slice(0, cap).join("").replace(/\s+$/, "");
  }

  // Backslash-escape every ASCII punctuation character and keep GitHub from
  // turning text into mentions, issue references or autolinks (render.py
  // safe_md has the reasoning).
  function safeMd(s, cap) {
    var text = cleanText(s, cap == null ? 600 : cap);
    text = text.replace(/@/g, "@" + WORD_JOINER);
    text = text.replace(/(#|gh-)(?=\d)/gi, function (m) { return m + WORD_JOINER; });
    text = text.split("://").join(":/" + WORD_JOINER + "/");
    return text.replace(/[!-/:-@[-`{-~]/g, "\\$&");
  }

  function mdLink(url) {
    var href = safeUrl(url);
    if (!href) return safeMd(url);
    return "<" + percentEncode(href, ":/?#[]@!$&'()*+,;=%-._~") + ">";
  }

  // ── URL normalization (port of domains.py normalize_url) ─────────────
  var PATH_SAFE = "/%:@!$&'()*+,;=~-._";
  var TRACKING_PARAMS = { fbclid: true, gclid: true };

  // Python's urllib.parse.quote: UTF-8 bytes, everything but letters,
  // digits, "_.-~" and `safe` becomes %XX.
  function percentEncode(str, safe) {
    var bytes = new TextEncoder().encode(String(str));
    var out = "";
    for (var i = 0; i < bytes.length; i++) {
      var c = String.fromCharCode(bytes[i]);
      if (/[A-Za-z0-9_.\-~]/.test(c) || (bytes[i] < 128 && safe.indexOf(c) !== -1)) out += c;
      else out += "%" + (bytes[i] < 16 ? "0" : "") + bytes[i].toString(16).toUpperCase();
    }
    return out;
  }

  function percentDecode(s) {
    try {
      return decodeURIComponent(s);
    } catch (e) {
      return s;
    }
  }

  // The dedupe key the weekly search stores in a draft's body. Throws on a
  // URL that is not http(s), like the Python.
  function normalizeUrl(url) {
    var m = /^([A-Za-z][A-Za-z0-9+.\-]*):\/\/([^\/?#]*)([^?#]*)(?:\?([^#]*))?(?:#.*)?$/.exec(String(url).trim());
    var scheme = m ? m[1].toLowerCase() : "";
    if (scheme !== "http" && scheme !== "https") throw new Error("only http(s) URLs are allowed");
    var netloc = m[2].slice(m[2].lastIndexOf("@") + 1);
    var host = netloc;
    var port = null;
    var pm = /^(\[[^\]]*\]|[^:]*):(\d*)$/.exec(netloc);
    if (pm) {
      host = pm[1];
      port = pm[2] === "" ? null : Number(pm[2]);
    }
    host = host.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
    if (host.indexOf("www.") === 0) host = host.slice(4);
    if (!host) throw new Error("no host in URL");
    var defaultPort = scheme === "https" ? 443 : 80;
    var authority = port === null || port === defaultPort ? host : host + ":" + port;
    var pairs = [];
    String(m[4] || "").split("&").forEach(function (part) {
      if (!part) return;
      var eq = part.indexOf("=");
      var k = percentDecode((eq < 0 ? part : part.slice(0, eq)).replace(/\+/g, " "));
      var v = eq < 0 ? "" : percentDecode(part.slice(eq + 1).replace(/\+/g, " "));
      var lk = k.toLowerCase();
      if (lk.indexOf("utm_") === 0 || TRACKING_PARAMS[lk]) return;
      pairs.push([k, v]);
    });
    pairs.sort(function (a, b) {
      return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0;
    });
    var plus = function (s) { return percentEncode(s, "").replace(/%20/g, "+"); };
    var query = pairs.map(function (p) { return plus(p[0]) + "=" + plus(p[1]); }).join("&");
    var path = percentEncode(m[3], PATH_SAFE).replace(/\/+$/, "") || "/";
    return scheme + "://" + authority + path + (query ? "?" + query : "");
  }

  function prMarker(url) {
    return "<!-- media-discovery:v1 url=" + normalizeUrl(url) + " -->";
  }

  // ── Building the draft's requests ────────────────────────────────────
  function draftBranch(entry) {
    return "cms/" + entry.collection + "/" + entry.slug;
  }

  function editorEntryPath(entry) {
    return EDITOR_PATH + "#/collections/" + encodeURIComponent(entry.collection) + "/entries/" +
      encodeURIComponent(entry.slug);
  }

  function draftTitle(entry) {
    return "Create " + (entry.collection === "media" ? "Media" : "Events") + " “" + entry.slug + "”";
  }

  function toBase64(text) {
    var bytes = new TextEncoder().encode(text);
    var bin = "";
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  function fromBase64(b64) {
    var bin = atob(String(b64).replace(/\s+/g, ""));
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  function draftBody(finding, adminUrl, live) {
    var lines = [
      prMarker(finding.primary_url),
      "",
      "## TLDR",
      "",
      "Found by the weekly search for new mentions and added from the New mentions page: " + safeMd(finding.title, 300) +
        ", " + safeMd(finding.outlet, 300) + ", " + safeMd(finding.date, 300) +
        ". " + (live ? "It is added and shown on the site." : "It is added but kept hidden, with the Hidden switch on.") +
        " This pull request merges on its own once the checks pass.",
      "",
      "## Sources",
      "",
      "- " + mdLink(finding.primary_url),
    ];
    (finding.other_urls || []).forEach(function (u) {
      if (safeUrl(u)) lines.push("- " + mdLink(u));
    });
    lines.push("", "Open it in the website editor: " + mdLink(adminUrl), "");
    return lines.join("\n");
  }

  // The writes that add the find, as data. `entry` is prepareEntry's;
  // `baseSha` is the production branch's head commit.
  function buildDraftRequests(finding, entry, baseBranch, baseSha, adminUrl, live) {
    var branch = draftBranch(entry);
    var title = draftTitle(entry);
    return {
      branch: branch,
      ref: { ref: "refs/heads/" + branch, sha: baseSha },
      file: { message: title, branch: branch, content: toBase64(entry.content) },
      pull: { title: title, body: draftBody(finding, adminUrl, live), head: branch, base: baseBranch },
      labels: { labels: ADD_LABELS.slice() },
    };
  }

  // ── Where a new media item goes in its category ────────────────────
  // A site lists each media category by `weight`, lowest first, and checks
  // that a lower weight is never an older date (jodidaniel.com's
  // test_media_lists_newest_first_within_each_category). The weekly search
  // cannot pick the weight: the site changes between the search and the
  // click. So the click places it: before the first item in its category
  // that is strictly older, moving that item and everything after it down
  // one, all in the draft's one commit. jodidaniel.com#572 was a May 2026
  // talk given weight 1, above three October 2026 talks.
  var FM_KEYS = ["category", "weight", "date_display"];

  // The three scalar keys this needs, read off the front matter's top-level
  // lines. Not a YAML parser: anything it cannot read is left unread, and an
  // item with no readable weight is never moved.
  function frontMatter(text) {
    var m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(String(text || ""));
    var out = {};
    if (!m) return out;
    m[1].split(/\r?\n/).forEach(function (line) {
      var kv = /^([a-z_]+):[ \t]*(.*?)[ \t]*$/.exec(line);
      if (!kv || FM_KEYS.indexOf(kv[1]) === -1 || kv[1] in out) return;
      var v = kv[2];
      if (v.charAt(0) === '"') {
        try { v = JSON.parse(v); } catch (e) { return; }
      } else if (v.charAt(0) === "'") {
        if (v.length < 2 || v.charAt(v.length - 1) !== "'") return;
        v = v.slice(1, -1).replace(/''/g, "'");
      }
      out[kv[1]] = v;
    });
    if ("weight" in out) {
      out.weight = /^-?\d+$/.test(String(out.weight)) ? parseInt(out.weight, 10) : null;
    }
    return out;
  }

  // [year, month] for "May 2026", [year, null] for "2026", else null. The
  // same keys the site's check uses.
  function dateKey(display) {
    var s = String(display || "").trim();
    var y = /^(\d{4})$/.exec(s);
    if (y) return [parseInt(y[1], 10), null];
    var m = /^([A-Z][a-z]+) (\d{4})$/.exec(s);
    var month = m ? MONTHS.indexOf(m[1]) : -1;
    return month === -1 ? null : [parseInt(m[2], 10), month + 1];
  }

  // True when `a` is strictly older than `b`; a bare year compares on the year.
  function olderThan(a, b) {
    if (a[0] !== b[0]) return a[0] < b[0];
    if (a[1] === null || b[1] === null) return false;
    return a[1] < b[1];
  }

  function withWeight(text, weight) {
    return String(text).replace(/^(---\r?\n[\s\S]*?^)weight:[^\r\n]*/m, "$1weight: " + weight);
  }

  // `content` is the new entry; `siblings` is [{ path, content }] for every
  // item already in the folder. Returns the entry's content with its weight
  // set, and [{ path, content }] for each item that moves down.
  function placeMedia(content, siblings) {
    var fm = frontMatter(content);
    var key = dateKey(fm.date_display);
    var peers = (siblings || [])
      .map(function (f) { return { path: f.path, content: f.content, fm: frontMatter(f.content) }; })
      .filter(function (f) { return f.fm.category === fm.category && typeof f.fm.weight === "number"; })
      .sort(function (a, b) { return a.fm.weight - b.fm.weight; });
    if (!peers.length || typeof fm.weight !== "number") return { content: content, moves: [] };
    var weight = null;
    if (key) {
      for (var i = 0; i < peers.length; i++) {
        var k = dateKey(peers[i].fm.date_display);
        if (k && olderThan(k, key)) { weight = peers[i].fm.weight; break; }
      }
    }
    if (weight === null) {
      // Nothing older: it goes last.
      return { content: withWeight(content, peers[peers.length - 1].fm.weight + 1), moves: [] };
    }
    var moves = peers
      .filter(function (f) { return f.fm.weight >= weight; })
      .map(function (f) { return { path: f.path, content: withWeight(f.content, f.fm.weight + 1) }; });
    return { content: withWeight(content, weight), moves: moves };
  }

  // ── Sign-in ──────────────────────────────────────────────────────────
  function readToken(storage) {
    try {
      var raw = storage && storage.getItem(TOKEN_STORAGE_KEY);
      var user = raw ? JSON.parse(raw) : null;
      return user && typeof user.token === "string" && user.token ? user.token : "";
    } catch (e) {
      return "";
    }
  }

  // ── GitHub ───────────────────────────────────────────────────────────
  // Thrown for any answer that is not a success. `status` 401 means the
  // editor's sign-in has lapsed; the page never shows `message` to the owner
  // (it is plain English for the tests and the console).
  function ApiError(status, what) {
    this.name = "ApiError";
    this.status = status;
    this.message = what + " (" + status + ")";
  }
  ApiError.prototype = Object.create(Error.prototype);

  function pathOf(p) {
    return String(p).split("/").map(encodeURIComponent).join("/");
  }

  function createApi(opts) {
    var doFetch = opts.fetch;
    var token = opts.token;
    var source = opts.source || DATA_SOURCE;
    var repo = source.repo;
    var base = API + "/repos/" + repo.split("/").map(encodeURIComponent).join("/");
    var adminOrigin = opts.adminOrigin || "";
    var prodBranch = opts.productionBranch || "";

    async function call(method, url, body, accept) {
      var init = {
        method: method,
        cache: "no-store",
        headers: {
          Authorization: "token " + token,
          Accept: accept || "application/vnd.github+json",
        },
      };
      if (body !== undefined) {
        init.body = JSON.stringify(body);
        init.headers["Content-Type"] = "application/json";
      }
      var res;
      try {
        res = await doFetch(url, init);
      } catch (e) {
        throw new ApiError(0, method + " failed");
      }
      return res;
    }

    async function json(res) {
      try {
        return await res.json();
      } catch (e) {
        return null;
      }
    }

    function must(res, what, okStatuses) {
      if ((okStatuses || [200, 201]).indexOf(res.status) === -1) throw new ApiError(res.status, what);
    }

    // { data, sha } for a JSON file on the data branch, or { data: null,
    // sha: null } when it does not exist yet.
    async function readFile(path) {
      var url = base + "/contents/" + pathOf(path) + "?ref=" + encodeURIComponent(source.branch);
      var res = await call("GET", url);
      if (res.status === 404) return { data: null, sha: null };
      must(res, "read " + path, [200]);
      var meta = await json(res);
      var text;
      if (meta && meta.encoding === "base64" && typeof meta.content === "string") {
        text = fromBase64(meta.content);
      } else {
        // Larger than the contents endpoint inlines: ask for the raw text.
        var raw = await call("GET", url, undefined, "application/vnd.github.raw+json");
        must(raw, "read " + path, [200]);
        text = await raw.text();
      }
      try {
        return { data: JSON.parse(text), sha: meta && meta.sha ? meta.sha : null };
      } catch (e) {
        throw new ApiError(0, path + " is not readable");
      }
    }

    async function readFindings() {
      var file = await readFile(source.findingsPath);
      var d = file.data;
      if (!d || !Array.isArray(d.findings)) return null;
      return { searchedAt: d.searched_at || "", findings: d.findings };
    }

    async function readDecisions() {
      var file = await readFile(source.decisionsPath);
      return { doc: normalizeDecisions(file.data), sha: file.sha };
    }

    // GET the file for its sha, apply `change`, PUT. A stale sha (409/422)
    // re-reads and re-applies the change once; the result is the document
    // that was written.
    async function updateDecisions(change, message) {
      for (var attempt = 0; attempt < 2; attempt++) {
        var current = await readDecisions();
        var next = change(current.doc);
        var body = {
          message: message,
          branch: source.branch,
          content: toBase64(JSON.stringify(next, null, 2) + "\n"),
        };
        if (current.sha) body.sha = current.sha;
        var res = await call("PUT", base + "/contents/" + pathOf(source.decisionsPath), body);
        if ((res.status === 409 || res.status === 422) && attempt === 0) continue;
        must(res, "save decisions", [200, 201]);
        return next;
      }
      throw new ApiError(409, "save decisions");
    }

    // `added` is { kind, live } for an add: the type it was added as and
    // whether it was shown (the Hidden switch off).
    function recordDecision(finding, decision, by, now, draft, added) {
      var record = { decision: decision, at: now, by: by || "" };
      if (draft) record.draft = draft;
      if (added) {
        record.kind = added.kind;
        record.live = !!added.live;
      }
      return updateDecisions(function (doc) {
        return mergeDecision(doc, finding.id, record);
      }, (decision === "added" ? "Added: " : "Skipped: ") + finding.id);
    }

    function undoDecision(finding) {
      return updateDecisions(function (doc) {
        return removeDecision(doc, finding.id);
      }, "Put back: " + finding.id);
    }

    async function productionBranch() {
      if (prodBranch) return prodBranch;
      var res = await call("GET", base);
      must(res, "read site", [200]);
      var info = await json(res);
      if (!info || !info.default_branch) throw new ApiError(0, "site has no main branch");
      prodBranch = info.default_branch;
      return prodBranch;
    }

    // Adds one find as `kind`, shown on the site (`live`) or as a hidden
    // draft. Resolves { draft: {number, branch}, already, entry }: the pull
    // request that merges it once the checks pass. The branch is created
    // pointing at ONE commit that holds the entry and, for media, every item
    // it moves down (see placeMedia), so an add is never half made. A branch
    // that already exists means an earlier run or the editor got there
    // first: it is reported as already added, never overwritten.
    async function addEntry(finding, kind, live) {
      var entry = prepareEntry(finding, kind, live);
      if (!entry) throw new ApiError(0, "prepare entry");
      var result = await openEntryPull(finding, entry, !!live);
      result.entry = entry;
      return result;
    }

    async function openEntryPull(finding, entry, live) {
      var branchName = await productionBranch();
      var headRes = await call("GET", base + "/git/ref/heads/" + pathOf(branchName));
      must(headRes, "read site", [200]);
      var head = await json(headRes);
      var headSha = head && head.object && head.object.sha;
      var reqs = buildDraftRequests(finding, entry, branchName, headSha, adminOrigin + editorEntryPath(entry), live);

      var branchRes = await call("GET", base + "/git/ref/heads/" + pathOf(reqs.branch));
      must(branchRes, "read site", [200, 404]);
      if (branchRes.status === 200) {
        var existing = await findDraftPull(reqs.branch);
        if (existing) return { draft: { number: existing, branch: reqs.branch }, already: true };
        // A branch with no pull request (an earlier attempt stopped part way):
        // open the pull request for what is there rather than touch it.
        return openPull(reqs);
      }

      var folder = entry.path.split("/").slice(0, -1).join("/");
      var listRes = await call("GET", base + "/contents/" + pathOf(folder) + "?ref=" + encodeURIComponent(headSha));
      must(listRes, "read site", [200, 404]);
      var listing = listRes.status === 200 ? await json(listRes) : [];
      listing = Array.isArray(listing) ? listing : [];
      if (listing.some(function (f) { return f && f.path === entry.path; })) {
        // The entry is already on the live site.
        return { draft: null, already: true };
      }

      var placed = { content: entry.content, moves: [] };
      // An entry with no weight (a site that orders media by date) moves
      // nothing, so the other items are not read.
      if (entry.collection === "media" && typeof frontMatter(entry.content).weight === "number") {
        var files = listing.filter(function (f) {
          return f && f.type === "file" && /\.md$/.test(f.name || "") && f.sha;
        });
        var siblings = await Promise.all(files.map(async function (f) {
          var blobRes = await call("GET", base + "/git/blobs/" + encodeURIComponent(f.sha));
          must(blobRes, "read site", [200]);
          var blob = await json(blobRes);
          return { path: f.path, content: fromBase64((blob && blob.content) || "") };
        }));
        placed = placeMedia(entry.content, siblings);
      }

      var commitRes = await call("GET", base + "/git/commits/" + encodeURIComponent(headSha));
      must(commitRes, "read site", [200]);
      var baseCommit = await json(commitRes);
      var blobs = [{ path: entry.path, content: placed.content }].concat(placed.moves);
      var treeRes = await call("POST", base + "/git/trees", {
        base_tree: baseCommit && baseCommit.tree && baseCommit.tree.sha,
        tree: blobs.map(function (b) {
          return { path: b.path, mode: "100644", type: "blob", content: b.content };
        }),
      });
      must(treeRes, "save draft", [201]);
      var tree = await json(treeRes);
      var newCommitRes = await call("POST", base + "/git/commits", {
        message: reqs.file.message,
        tree: tree && tree.sha,
        parents: [headSha],
      });
      must(newCommitRes, "save draft", [201]);
      var newCommit = await json(newCommitRes);

      var refRes = await call("POST", base + "/git/refs", { ref: reqs.ref.ref, sha: newCommit && newCommit.sha });
      must(refRes, "create draft", [201, 422]);
      if (refRes.status === 422) {
        var found = await findDraftPull(reqs.branch);
        return { draft: found ? { number: found, branch: reqs.branch } : null, already: true };
      }

      return openPull(reqs);
    }

    async function openPull(reqs) {
      var prRes = await call("POST", base + "/pulls", reqs.pull);
      must(prRes, "open draft", [201]);
      var pr = await json(prRes);
      var number = pr && pr.number;
      var labelRes = await call("POST", base + "/issues/" + number + "/labels", reqs.labels);
      must(labelRes, "label draft", [200, 201]);
      return { draft: { number: number, branch: reqs.branch }, already: false };
    }

    async function findDraftPull(branch) {
      var owner = repo.split("/")[0];
      var res = await call("GET", base + "/pulls?state=all&head=" + encodeURIComponent(owner + ":" + branch));
      if (res.status !== 200) return null;
      var list = await json(res);
      return Array.isArray(list) && list.length && list[0].number ? list[0].number : null;
    }

    async function currentUser() {
      var res = await call("GET", API + "/user");
      must(res, "check sign-in", [200]);
      var user = await json(res);
      return user && user.login ? String(user.login) : "";
    }

    return {
      readFindings: readFindings,
      readDecisions: readDecisions,
      currentUser: currentUser,
      addEntry: addEntry,
      recordDecision: recordDecision,
      undoDecision: undoDecision,
    };
  }

  var api = {
    DATA_SOURCE: DATA_SOURCE,
    ADD_LABELS: ADD_LABELS,
    ApiError: ApiError,
    formatDate: formatDate,
    formatDateRange: formatDateRange,
    formatTimestamp: formatTimestamp,
    safeUrl: safeUrl,
    reasonParts: reasonParts,
    reasonSegments: reasonSegments,
    canAdd: canAdd,
    sourceNotes: sourceNotes,
    NO_ENTRY_NOTE: NO_ENTRY_NOTE,
    normalizeDecisions: normalizeDecisions,
    mergeDecision: mergeDecision,
    removeDecision: removeDecision,
    groupFindings: groupFindings,
    matchItem: matchItem,
    matchItems: matchItems,
    duplicateNotes: duplicateNotes,
    kindLabel: kindLabel,
    kindOptions: kindOptions,
    slugify: slugify,
    renderEntry: renderEntry,
    setFrontMatter: setFrontMatter,
    prepareEntry: prepareEntry,
    safeMd: safeMd,
    normalizeUrl: normalizeUrl,
    prMarker: prMarker,
    draftBranch: draftBranch,
    draftTitle: draftTitle,
    editorEntryPath: editorEntryPath,
    draftBody: draftBody,
    buildDraftRequests: buildDraftRequests,
    frontMatter: frontMatter,
    dateKey: dateKey,
    placeMedia: placeMedia,
    mediaOrderBy: mediaOrderBy,
    readToken: readToken,
    createApi: createApi,
  };
  if (typeof window !== "undefined") window.MediaSearch = api;

  // ═══ The page ═══════════════════════════════════════════════════════
  // Below this line is DOM only. It runs just on /admin/media-search.html.
  if (typeof document === "undefined" || !document.getElementById("ms-app")) return;
  // A site that does not run the search has nothing here: back to the editor.
  if (window.CMS_MEDIA_SEARCH !== true) {
    window.location.replace(EDITOR_PATH);
    return;
  }

  var root = document.getElementById("ms-app");
  var state = {
    api: null,
    login: "",
    findings: [],
    searchedAt: "",
    decisions: emptyDecisions(),
    tab: "new",
    busy: {},
    kind: {},
    message: null,
  };
  // Decision writes go one at a time, so two quick taps cannot race.
  var queue = Promise.resolve();

  function el(tag, attrs, kids) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === "text") node.textContent = attrs[k];
      else node.setAttribute(k, attrs[k]);
    });
    (kids || []).forEach(function (kid) {
      if (kid) node.appendChild(kid);
    });
    return node;
  }

  function extLink(url, text, cls) {
    var href = safeUrl(url);
    if (!href) return null;
    return el("a", { href: href, target: "_blank", rel: "noopener noreferrer", class: cls || "ms-link", text: text });
  }

  function button(text, cls, onClick, label) {
    var b = el("button", { type: "button", class: "ms-btn " + cls, text: text });
    if (label) b.setAttribute("aria-label", label);
    b.addEventListener("click", onClick);
    return b;
  }

  function reducedMotion() {
    return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  function say(text, link) {
    state.message = text ? { text: text, link: link || null } : null;
    var box = document.getElementById("ms-status");
    box.textContent = "";
    if (!state.message) return;
    box.appendChild(document.createTextNode(text));
    if (link) {
      box.appendChild(document.createTextNode(" "));
      box.appendChild(el("a", { href: link.href, class: "ms-link", text: link.text }));
    }
  }

  function showScreen(name) {
    ["ms-signin", "ms-loading", "ms-problem", "ms-main"].forEach(function (id) {
      document.getElementById(id).hidden = id !== name;
    });
  }

  function showProblem(text) {
    document.getElementById("ms-problem-text").textContent = text;
    showScreen("ms-problem");
  }

  function failure(err) {
    if (err && err.status === 401) {
      showScreen("ms-signin");
      return;
    }
    say("That didn't work. Nothing was changed. Please try again in a moment.");
  }

  // ── Cards ────────────────────────────────────────────────────────────
  function whenLine(f) {
    var parts = [f.outlet, formatDateRange(f.date, f.end_date)].filter(Boolean);
    return parts.join(" · ");
  }

  function cardHead(f, badgeText, badgeClass, kindNode) {
    return el("div", { class: "ms-card-head" }, [
      kindNode || el("p", { class: "ms-kind", text: kindLabel(f.kind) }),
      el("span", { class: "ms-badge " + badgeClass, text: badgeText }),
    ]);
  }

  // The type, as a menu the editor can change before adding the find.
  function kindPicker(f, disabled) {
    var select = el("select", { class: "ms-kind-select", "aria-label": "Type" });
    var chosen = state.kind[f.id] || f.kind;
    kindOptions(f).forEach(function (k) {
      var opt = el("option", { value: k, text: kindLabel(k) });
      if (k === chosen) opt.selected = true;
      select.appendChild(opt);
    });
    select.disabled = disabled;
    select.addEventListener("change", function () { state.kind[f.id] = select.value; });
    return select;
  }

  function reasonList(f) {
    var items = (f.reasons || []).filter(function (r) { return r && r.text; }).map(function (r) {
      var li = el("li", {});
      reasonSegments(reasonParts(r)).forEach(function (seg) {
        li.appendChild(seg.href ? extLink(seg.href, seg.text) : document.createTextNode(seg.text));
      });
      return li;
    });
    if (!items.length) return null;
    return el("div", { class: "ms-why" }, [
      el("p", { class: "ms-why-title", text: "Why we're not sure" }),
      el("ul", {}, items),
    ]);
  }

  // "What the pages say": per page, the passage (quoted) and a line naming the
  // author and the page, linked. Built with textContent only.
  function notesBlock(f) {
    var items = sourceNotes(f).map(function (n) {
      var li = el("li", {});
      if (n.excerpt) li.appendChild(el("p", { class: "ms-excerpt", text: "\u201c" + n.excerpt + "\u201d" }));
      var cite = el("p", { class: "ms-cite" });
      if (n.author) cite.appendChild(document.createTextNode("By " + n.author + " \u00b7 "));
      var label = n.main ? "Main page" : n.site || "Another page";
      var link = n.href ? extLink(n.href, label) : null;
      cite.appendChild(link || document.createTextNode(label));
      li.appendChild(cite);
      return li;
    });
    if (!items.length) return null;
    return el("div", { class: "ms-notes" }, [
      el("p", { class: "ms-why-title", text: "What the pages say" }),
      el("ul", {}, items),
    ]);
  }

  // A link to the item a note names: in the website editor (same tab, like
  // editorLink) or, for a page elsewhere, through extLink. Plain text when
  // there is nothing safe to link to.
  function dupLink(d) {
    if (!d.href) return document.createTextNode(d.title);
    if (d.external) return extLink(d.href, d.title) || document.createTextNode(d.title);
    return el("a", { href: d.href, class: "ms-link", text: d.title });
  }

  // "Possible duplicate of <title>", one line per item, linked.
  function duplicateBlock(f) {
    var items = duplicateNotes(f, state.findings, state.decisions).map(function (d) {
      return el("li", {}, [document.createTextNode("Possible duplicate of "), dupLink(d)]);
    });
    if (!items.length) return null;
    return el("ul", { class: "ms-dup" }, items);
  }

  var ALREADY_TEXT = {
    site: "Already on the site: ",
    added: "Same as a find you added: ",
    skipped: "Same as a find you skipped: ",
  };

  // An undecided find something already covers: no buttons, no Undo.
  function alreadyCard(item) {
    var f = item.finding;
    var card = el("article", { class: "ms-card ms-done", "data-id": f.id });
    card.appendChild(el("h3", { class: "ms-title", text: f.title || "Untitled" }));
    card.appendChild(el("p", { class: "ms-when", text: whenLine(f) }));
    card.appendChild(el("p", { class: "ms-when ms-already" }, [
      document.createTextNode(ALREADY_TEXT[item.already.why] || ALREADY_TEXT.site),
      dupLink(item.already),
    ]));
    return card;
  }

  function newCard(f) {
    var sure = f.status === "confirmed";
    var busy = !!state.busy[f.id];
    var card = el("article", { class: "ms-card", "data-id": f.id });
    var addable = canAdd(f);
    card.appendChild(cardHead(f, sure ? "Ready to add" : "Worth a look", sure ? "ms-ok" : "ms-look",
      addable ? kindPicker(f, busy) : null));
    card.appendChild(el("h3", { class: "ms-title", text: f.title || "Untitled" }));
    card.appendChild(el("p", { class: "ms-when", text: whenLine(f) }));
    var dups = duplicateBlock(f);
    if (dups) card.appendChild(dups);
    var open = extLink(f.primary_url, "Open the page");
    if (open) card.appendChild(el("p", { class: "ms-open" }, [open]));
    var notes = notesBlock(f);
    if (notes) card.appendChild(notes);
    // reasonList is null when a find carries no readable reason; appending
    // null threw and the whole page said it could not load.
    var why = sure ? null : reasonList(f);
    if (why) card.appendChild(why);
    var skipBtn = button(sure ? "Not for the site" : "Not me / skip", "ms-secondary",
      function () { decide(f, "skipped", card); });
    skipBtn.disabled = busy;
    var buttons = [skipBtn];
    if (addable) {
      var how = state.busy[f.id];
      var liveBtn = button(how === "live" ? "Adding…" : sure ? "Add and show on site" : "It's me — show it on the site",
        "ms-primary", function () { decide(f, "added", card, true); });
      var draftBtn = button(how === "draft" ? "Adding…" : sure ? "Add, but keep it hidden" : "It's me — add, but keep it hidden",
        "ms-secondary", function () { decide(f, "added", card, false); });
      liveBtn.disabled = busy;
      draftBtn.disabled = busy;
      buttons.unshift(liveBtn, draftBtn);
    } else {
      card.appendChild(el("p", { class: "ms-when", text: NO_ENTRY_NOTE }));
    }
    card.appendChild(el("div", { class: "ms-actions" }, buttons));
    return card;
  }

  function editorLink(entry) {
    if (!entry) return null;
    return el("a", { href: editorEntryPath(entry), class: "ms-link", text: "Open in the website editor" });
  }

  function addedText(record) {
    if (!record || record.live === undefined) return "Added";
    return record.live ? "Added and shown on the site" : "Added, kept hidden";
  }

  function doneCard(item, skipped) {
    var f = item.finding;
    var when = formatTimestamp(item.record.at);
    var card = el("article", { class: "ms-card ms-done", "data-id": f.id });
    card.appendChild(el("h3", { class: "ms-title", text: f.title || "Untitled" }));
    card.appendChild(el("p", { class: "ms-when", text: whenLine(f) }));
    if (!skipped && item.record.kind) card.appendChild(el("p", { class: "ms-kind", text: kindLabel(item.record.kind) }));
    card.appendChild(el("p", { class: "ms-when", text: (skipped ? "Skipped" : addedText(item.record)) + (when ? " on " + when : "") }));
    if (skipped) {
      var busy = !!state.busy[f.id];
      var undo = button(busy ? "Putting back…" : "Undo", "ms-secondary", function () { undoSkip(f); },
        "Undo: put " + (f.title || "this find") + " back in New");
      undo.disabled = busy;
      card.appendChild(el("div", { class: "ms-actions" }, [undo]));
    } else {
      var link = editorLink(addedEntry(f, item.record));
      if (link) card.appendChild(el("p", { class: "ms-open" }, [link]));
    }
    return card;
  }

  // ── Page ─────────────────────────────────────────────────────────────
  function render() {
    var groups = groupFindings(state.findings, state.decisions);
    var counts = {
      new: groups.fresh.length,
      added: groups.added.length,
      skipped: groups.skipped.length + groups.already.length,
    };
    var searched = formatTimestamp(state.searchedAt);
    document.getElementById("ms-searched").textContent = searched ? "Last searched " + searched : "";

    var tabs = document.getElementById("ms-tabs");
    tabs.textContent = "";
    [["new", "New"], ["added", "Added"], ["skipped", "Skipped"]].forEach(function (t) {
      var b = el("button", { type: "button", class: "ms-tab", "aria-pressed": String(state.tab === t[0]) }, [
        document.createTextNode(t[1] + " "),
        el("span", { class: "ms-count", text: String(counts[t[0]]) }),
      ]);
      b.addEventListener("click", function () {
        state.tab = t[0];
        render();
      });
      tabs.appendChild(b);
    });

    var list = document.getElementById("ms-list");
    list.textContent = "";
    var items;
    var empty;
    if (state.tab === "new") {
      items = groups.fresh.map(newCard);
      empty = ["You're all caught up.", "The next search runs Monday."];
    } else if (state.tab === "added") {
      items = groups.added.map(function (i) { return doneCard(i, false); });
      empty = ["Nothing added yet.", "Finds you add will be listed here."];
    } else {
      items = groups.skipped.map(function (i) { return doneCard(i, true); })
        .concat(groups.already.map(alreadyCard));
      empty = ["Nothing skipped.", "Finds you skip will be listed here, in case you change your mind."];
    }
    if (!items.length) {
      list.appendChild(el("div", { class: "ms-empty" }, [
        el("p", { class: "ms-empty-title", text: empty[0] }),
        el("p", { class: "ms-empty-text", text: empty[1] }),
      ]));
    }
    items.forEach(function (c) { list.appendChild(c); });
  }

  // Slide the card away, then redraw without it.
  function leave(card) {
    if (!card || reducedMotion()) {
      render();
      return;
    }
    var finished = false;
    var done = function () {
      if (finished) return;
      finished = true;
      render();
    };
    card.style.maxHeight = card.offsetHeight + "px";
    void card.offsetHeight;
    card.classList.add("ms-leaving");
    card.addEventListener("transitionend", function (e) {
      if (e.target === card && e.propertyName === "max-height") done();
    });
    setTimeout(done, 700);
  }

  function enqueue(task) {
    var run = queue.then(task, task);
    queue = run.catch(function () {});
    return run;
  }

  // `live` (adds only): true shows it on the site, false adds it kept hidden.
  function decide(f, decision, card, live) {
    if (state.busy[f.id]) return;
    state.busy[f.id] = decision === "added" ? (live ? "live" : "draft") : "skip";
    var kind = state.kind[f.id] || f.kind;
    say("");
    render();
    var cardNow = function () { return document.querySelector('[data-id="' + f.id + '"]'); };
    enqueue(async function () {
      try {
        var draft = null;
        var already = false;
        var entry = null;
        if (decision === "added") {
          var opened = await state.api.addEntry(f, kind, live);
          draft = opened.draft;
          already = opened.already;
          entry = opened.entry;
        }
        state.decisions = await state.api.recordDecision(f, decision, state.login, new Date().toISOString(), draft,
          decision === "added" ? { kind: kind, live: live } : null);
        delete state.busy[f.id];
        delete state.kind[f.id];
        if (decision === "added") {
          say(already ? "That one was already added." : live
            ? "Added. It shows on the site in about 5 minutes, once the automatic checks pass."
            : "Added, kept hidden. Turn off \u201cHidden\u201d in the website editor when you want it shown.",
          entry ? { href: editorEntryPath(entry), text: "Open it in the website editor" } : null);
        } else {
          say("Skipped. You can undo this on the Skipped tab.");
        }
        leave(cardNow());
      } catch (err) {
        delete state.busy[f.id];
        render();
        failure(err);
      }
    });
  }

  function undoSkip(f) {
    if (state.busy[f.id]) return;
    state.busy[f.id] = true;
    say("");
    render();
    enqueue(async function () {
      try {
        state.decisions = await state.api.undoDecision(f);
        delete state.busy[f.id];
        say("Put back in New.");
        leave(document.querySelector('[data-id="' + f.id + '"]'));
      } catch (err) {
        delete state.busy[f.id];
        render();
        failure(err);
      }
    });
  }

  async function load() {
    showScreen("ms-loading");
    var token = readToken(window.localStorage);
    if (!token) {
      showScreen("ms-signin");
      return;
    }
    state.api = createApi({
      fetch: window.fetch.bind(window),
      token: token,
      adminOrigin: window.location.origin,
      productionBranch: PRODUCTION_BRANCH,
    });
    try {
      state.login = await state.api.currentUser();
      var results = await state.api.readFindings();
      var decided = await state.api.readDecisions();
      state.decisions = decided.doc;
      state.findings = results ? results.findings : [];
      state.searchedAt = results ? results.searchedAt : "";
      showScreen("ms-main");
      render();
    } catch (err) {
      if (err && err.status === 401) showScreen("ms-signin");
      else showProblem("We couldn't load the search results just now. Please try again in a moment.");
    }
  }

  document.getElementById("ms-retry").addEventListener("click", load);
  load();
})();

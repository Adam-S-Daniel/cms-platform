/*
 * admin/entry-status-model.js — ONE vocabulary for "is this on the website?".
 *
 * ── Why this file exists ───────────────────────────────────────────────
 * An editor on these sites currently meets NINE overlapping notions of
 * "published" across four systems, in three different vocabularies for the
 * same three states (docs/PUBLISHING-UX.md §2.9):
 *
 *   editor toolbar   Draft / In review / Ready
 *   workflow board   Drafts / In Review / Ready
 *   Decap core       Draft / Waiting for Review / Waiting to go live
 *   posts-list pill  Published / Draft / Scheduled   ← a different axis entirely
 *
 * This module is the single derivation every admin surface reads from, so
 * the collection list, the editor bar and the toolbar pill cannot drift into
 * saying different things about the same entry.
 *
 * ── The model (docs/PUBLISHING-UX.md §3.1) ─────────────────────────────
 * An entry has exactly ONE status, and every surface says it in the same
 * word: the collection list's chip, the editor's bar, their colors.
 *
 *   draft            Saved changes that are not on the site yet.
 *   publishing       Publish clicked, on its way.
 *   needs-attention  Something stopped the publish.
 *   live             On the site.
 *   hidden           Published, but the Hidden switch is on.
 *   scheduled        Hidden until its Publish Date, then shown by the
 *                    scheduled-posts job (posts only: it scans `_posts/`).
 *
 * Underneath sits the pipeline `badge` (live / draft / going-live /
 * needs-attention), which the poller's facts decide and the tests key on;
 * `status` splits its `live` by the entry's own `published` and
 * `publish_date`. Those two used to be "modifiers" shown BESIDE the badge,
 * which put "Draft", "Hidden" and a third line saying the same thing on one
 * card. Pending changes outrank the switch: a draft of a hidden entry
 * is a Draft, and the sentence says what publishing it will do.
 *
 * "Live" is the ordinary state, so the list marks only the others (an entry
 * with no chip is on the site) and the bar stays out of the way.
 *
 * ── Two additions from #371, both about not spinning forever ───────────
 * 1. THE STALL. `armed` meant "queued to merge itself", and the going-live
 *    branch believed it indefinitely — so every failure of the merge
 *    machinery rendered as "Going live…" for as long as the tab stayed open.
 *    publish-progress.js now reports `settledSince`: when the PR first had
 *    NOTHING LEFT TO WAIT FOR (armed, every check complete, nothing red, no
 *    conflict, no review-gate park) while still being open. Past
 *    STALL_GRACE_MIN of that, the honest badge is Needs attention, because a
 *    merge that was going to happen on its own had everything it needed and
 *    did not happen. The grace exists because native auto-merge fires a
 *    moment after the last check completes, and calling that a stall would
 *    be the mirror-image lie.
 *
 * 2. THE DESTINATION. A PR-preview admin edits a feature branch, not the
 *    live site — `scripts/patch-preview-config.sh` rewrites the preview
 *    admin's `backend.branch` on purpose, and cms-editorial-workflow.yml
 *    then labels the PR `cms/preview-only`. Publishing there merges the edit
 *    into that feature branch, so it is not on the live site now, and it
 *    reaches the live site later only when that branch does: nothing removes
 *    it on the way (#532). So on that surface every sentence containing "the
 *    website" was false, and so was any sentence promising the edit would
 *    never get there. §2.8 measured the only thing distinguishing that admin
 *    from the real one as a 0.65rem pill in a corner; this puts it in the
 *    sentence the editor is already reading, where it cannot be missed.
 *
 * ── Deliberately pure ──────────────────────────────────────────────────
 * No DOM, no network, no clock of its own — `now` is a parameter. That is
 * what lets e2e/entry-status-model.test.js exercise every branch in a Node
 * vm sandbox with no browser and no fixed wall-clock dependency (the house
 * rule: tests must be deterministic, no reliance on wall-clock time). The
 * facts it consumes are gathered by publish-progress.js, which owns all the
 * polling.
 *
 * Exposed as `window.CMSEntryStatus`; the assignment is the only thing that
 * runs on load, mirroring live-url-derive.js and
 * oauth-app-restriction-detector.js.
 */
(function () {
  "use strict";

  var BADGE = {
    LIVE: "live",
    DRAFT: "draft",
    GOING_LIVE: "going-live",
    NEEDS_ATTENTION: "needs-attention",
  };

  // Nominal durations for the ETA, MEASURED on the 15 most recent merged
  // cms/* PRs on adamdaniel.ai (#3841-#3857, 2026-09-28): first check start →
  // merged, median 3.9 min (p80 5.0); merged → production deployed, median
  // 0.67 min (p80 0.72); the whole trip, median 4.6 min (p80 5.5, max 6.3).
  // The old figures (12 + 2, from a "5-15 min" guess) put the first reading
  // near three times the truth, and counted down to the MERGE rather than to
  // the page being live (#3857). A countdown that runs past zero reads as
  // broken, so an overrun says "taking a little longer than usual" instead.
  var CHECKS_NOMINAL_MIN = 4;
  var DEPLOY_NOMINAL_MIN = 1;
  var TYPICAL_PHRASE = "about " + (CHECKS_NOMINAL_MIN + DEPLOY_NOMINAL_MIN) + " minutes";
  var MS_PER_MIN = 60 * 1000;
  // How long "nothing left to wait for, still not merged" has to hold before
  // it is a stall rather than the ordinary few seconds between the last check
  // completing and native auto-merge firing. Generous on purpose: reporting a
  // healthy publish as stopped is the same class of lie as reporting a stopped
  // one as in flight, and this module's whole job is to tell neither.
  var STALL_GRACE_MIN = 3;

  // The six statuses (see the header). Their words are exported so the list
  // and the editor bar cannot drift into two spellings of one thing — the
  // §2.9 defect this module exists to end. Nobody else repeats the strings.
  var STATUS = {
    DRAFT: "draft",
    PUBLISHING: "publishing",
    NEEDS_ATTENTION: "needs-attention",
    LIVE: "live",
    HIDDEN: "hidden",
    SCHEDULED: "scheduled",
  };
  var STATUS_LABELS = {};
  STATUS_LABELS[STATUS.DRAFT] = "Draft";
  STATUS_LABELS[STATUS.PUBLISHING] = "Publishing…";
  STATUS_LABELS[STATUS.NEEDS_ATTENTION] = "Needs attention";
  STATUS_LABELS[STATUS.LIVE] = "Live";
  STATUS_LABELS[STATUS.HIDDEN] = "Hidden";
  STATUS_LABELS[STATUS.SCHEDULED] = "Scheduled";

  // One palette, shared by the bar and the list chip, so a glance at the
  // color is the same information as a read of the word.
  function tone(kind) {
    return {
      bg: "var(--cms-ui-" + kind + "-bg)",
      fg: "var(--cms-ui-" + kind + "-text)",
      rule: "var(--cms-ui-" + kind + "-line)",
    };
  }
  var NEUTRAL = { bg: "var(--cms-ui-bg)", fg: "var(--cms-ui-muted)", rule: "var(--cms-ui-line)" };
  var STATUS_TONES = {};
  STATUS_TONES[STATUS.DRAFT] = tone("warn");
  STATUS_TONES[STATUS.PUBLISHING] = tone("info");
  STATUS_TONES[STATUS.NEEDS_ATTENTION] = tone("error");
  STATUS_TONES[STATUS.LIVE] = tone("ok");
  STATUS_TONES[STATUS.HIDDEN] = NEUTRAL;
  STATUS_TONES[STATUS.SCHEDULED] = NEUTRAL;

  // ── What a publish of THIS entry will do (#636) ───────────────────────
  // The four badges say where the edit is in the pipeline. They said
  // nothing about what arrives at the end of it, so an entry saved with
  // `published: false` read "Going live…" and then "Live" over a page that
  // 404s, and a post switched OFF read "Click Publish to put it on …" while
  // the publish was taking it DOWN. The badge key is unchanged (it is still
  // the pipeline state the list, the colors and the tests key on); the
  // words come from the intent, which reads the SAVED `published` value:
  //
  //   show      `published` is not false (or the collection has no such
  //             field): the ordinary publish, every sentence as before.
  //   takedown  saved `published: false` where the live version had
  //             `published: true` — publishing takes the page down.
  //   hidden    saved `published: false` otherwise — publishing saves the
  //             entry and it stays hidden.
  //   scheduled saved `published: false` with a future `publish_date`, never
  //             shown before — publishing saves it, and it appears on that
  //             date. Only posts carry the date (the job scans `_posts/`).
  //
  // `publishedBefore` is read by publish-progress.js off the PR's own diff
  // (a `-published: true` line). Unknown is NOT a takedown: the hidden
  // wording is still true of a takedown ("it will not show"), whereas
  // take-down wording on a never-shown entry would be false.
  var TOGGLE_LABEL = "Hidden";
  // In the hidden and takedown intents the bar's mention of the switch is a
  // link that scrolls to it and focuses it (#1177): an in-page ACTION, not
  // an address, which publish-step-hint.js's setDetail() renders as a link
  // calling window.CMSSwitchState.focusPublished().
  var FOCUS_TOGGLE = "focus-published";
  function toggleLink() {
    return { text: TOGGLE_LABEL, action: FOCUS_TOGGLE };
  }
  var INTENT = { SHOW: "show", TAKEDOWN: "takedown", HIDDEN: "hidden", SCHEDULED: "scheduled" };
  var INTENT_WORDS = {
    show: {
      gerund: "going live",
      done: "gone live",
      finish: "putting it live",
      finishThis: "putting this live",
      before: "it goes live",
    },
    takedown: {
      gerund: "coming off the site",
      done: "come off the site",
      finish: "taking it off the site",
      finishThis: "taking this off the site",
      before: "it comes off the site",
    },
    hidden: {
      gerund: "being saved",
      done: "been saved",
      finish: "saving it",
      finishThis: "saving this",
      before: "it is saved",
    },
  };
  INTENT_WORDS.scheduled = INTENT_WORDS.hidden;

  // A `publish_date` still ahead of `now`. Unknown `now` is not the future.
  function isFuture(publishDate, now) {
    var when = parseDate(publishDate);
    return when !== null && isFiniteNumber(now) && when > now;
  }

  function intentFor(facts, now) {
    var f = facts || {};
    if (f.published !== false) return INTENT.SHOW;
    if (f.publishedBefore === true) return INTENT.TAKEDOWN;
    return isFuture(f.publishDate, now) ? INTENT.SCHEDULED : INTENT.HIDDEN;
  }

  // The SAVED toggle (and Publish Date), merged in by the surfaces that can
  // read them (the editor's own fields while nothing is unsaved). A value
  // the poller read off the PR's diff wins, because that is what was
  // actually committed; anything of the wrong type leaves the facts as they
  // are.
  function withSavedToggle(facts, toggle, publishDate) {
    var f = facts || {};
    var setToggle = typeof f.published !== "boolean" && typeof toggle === "boolean";
    var setDate = f.publishDate === undefined && typeof publishDate === "string";
    if (!setToggle && !setDate) return f;
    var out = {};
    for (var k in f) {
      if (Object.prototype.hasOwnProperty.call(f, k)) out[k] = f[k];
    }
    if (setToggle) out.published = toggle;
    if (setDate) out.publishDate = publishDate;
    return out;
  }

  // publish-button.js's question, for the two intents that are not an
  // ordinary publish; null means "ask the ordinary question". Only the
  // question changes — the buttons keep their names, because the
  // shared publishViaUi() helper and every loop spec select them by name.
  function confirmNote(facts, options) {
    var intent = intentFor(facts, (options || {}).now);
    if (intent === INTENT.SHOW) return null;
    var dest = destination(facts, options);
    var later = dest.preview ? " " + dest.laterNote : "";
    if (intent === INTENT.TAKEDOWN) {
      return (
        "Take this off " + dest.noun + "? It will disappear " + (dest.preview ? "there " : "") +
        "in about 5 minutes." + later
      );
    }
    if (intent === INTENT.SCHEDULED) {
      return (
        "This will appear on " + dest.noun + " automatically on " +
        formatPublishDate((facts || {}).publishDate) + ". Publish it now?" + later
      );
    }
    return (
      "“" + TOGGLE_LABEL + "” is on, so you don’t need to publish this. Publishing will not show it on " +
      dest.noun + ", only change it from " + STATUS_LABELS[STATUS.DRAFT] + " to " +
      STATUS_LABELS[STATUS.HIDDEN] + ". To show it instead, click Cancel, turn off “" + TOGGLE_LABEL + "” and Save, then Publish. " +
      "Publish it hidden?" + later
    );
  }

  function isFiniteNumber(n) {
    return typeof n === "number" && isFinite(n);
  }

  // Minutes elapsed since `startedAt` (ms epoch), or null when unknown.
  function elapsedMinutes(startedAt, now) {
    if (!isFiniteNumber(startedAt) || !isFiniteNumber(now)) return null;
    if (now < startedAt) return 0;
    return (now - startedAt) / MS_PER_MIN;
  }

  // How much longer until LIVE, in whole minutes, or null when we cannot tell
  // (no start time) or the estimate has run out (see `overran`). Returning
  // null is REQUIRED behavior, not a gap: a made-up number here would be the
  // §2.4 defect in a new costume. Before the merge the remaining trip is the
  // rest of the checks PLUS the deploy; after it, the deploy alone.
  //
  // It never goes back up and never runs out early (#643). It rounds UP, so
  // "about 1 minute" lasts the whole last minute: rounding to nearest
  // declared the estimate run out with half a minute of it left, and after a
  // merge (a one-minute deploy estimate) that meant "longer than usual" 30 s
  // in. And after the merge it is also capped by what was left of the whole
  // trip, from `checksStartedAt`, so a switch of clock at the merge cannot
  // turn "longer than usual" back into "about 1 minute".
  function remainingMinutes(facts, now) {
    var f = facts || {};
    var elapsed = elapsedMinutes(f.startedAt, now);
    if (elapsed === null) return null;
    var trip = CHECKS_NOMINAL_MIN + DEPLOY_NOMINAL_MIN;
    var left = (f.merged ? DEPLOY_NOMINAL_MIN : trip) - elapsed;
    var sinceTripStart = f.merged ? elapsedMinutes(f.checksStartedAt, now) : null;
    if (sinceTripStart !== null) left = Math.min(left, trip - sinceTripStart);
    return left > 0 ? Math.ceil(left) : null;
  }

  function overran(facts, now) {
    return elapsedMinutes((facts || {}).startedAt, now) !== null && remainingMinutes(facts, now) === null;
  }

  // ── The checks, in words ──────────────────────────────────────────────
  // Keyed by the part of a check's name before " / " — the caller JOB id each
  // consumer's thin caller dictates (examples/site/.github/workflows), so one
  // workflow's matrix of jobs is ONE check to the editor. The value names
  // what the check does, in words the editor already uses; a raw id such as
  // "e2e / e2e" in the bar was #3857's complaint.
  //
  // Each name says what the check actually tests. `prerelease-guard`
  // (platform-prerelease-guard.yml → scripts/assert-release-pin.js) fails
  // when the site's platform.lock pins a trial build (`vX.Y.Z-rc.N`) of the
  // shared publishing system, and its caller runs only on changes headed for
  // the main branch — so it guards against the live site being built with an
  // unfinished version of that system, not anything about the post (#534).
  var DESTINATION_TOKEN = "{{destination}}";
  var CHECK_NAMES = {
    e2e: "the check that {{destination}} works on phones, tablets and computers",
    parity: "the check that the preview page loads without errors",
    "preview-media": "the check that images show on the preview",
    "site-verify": "the check that {{destination}} has every page and file it needs",
    "visual-regression": "the check for unexpected changes to how pages look",
    editorial: "the check that the post's details are filled in correctly",
    scan: "the scan for passwords or keys pasted in by mistake",
    "prerelease-guard":
      "the check that {{destination}} will be built with a finished version of its publishing system, not a trial one",
    "agent-checks": "a housekeeping check on how the change is described",
    reap: "a housekeeping step",
    preview: "building the preview",
    "auto-merge": "the automatic publish step",
  };
  var UNKNOWN_CHECK = "an automatic safety check";

  function checkName(key, destinationName) {
    var name = Object.prototype.hasOwnProperty.call(CHECK_NAMES, key) ? CHECK_NAMES[key] : UNKNOWN_CHECK;
    return name.split(DESTINATION_TOKEN).join(destinationName || "the destination");
  }

  function joinNames(names) {
    if (names.length <= 1) return names.join("");
    return names.slice(0, -1).join(", ") + ", and " + names[names.length - 1];
  }

  // What an in-flight, not-yet-merged publish is waiting on, as "x of y".
  function waitingOnChecks(checks, destinationName) {
    var total = checks.total || 0;
    var pending = Array.isArray(checks.pending) ? checks.pending : [];
    if (!total) return "the automatic safety checks to start";
    var names = pending.map(function (key) {
      return checkName(key, destinationName);
    });
    if (pending.length === 1) {
      return "the last of " + total + " automatic safety checks (" + names[0] + ")";
    }
    return pending.length + " of " + total + " automatic safety checks to finish (" + joinNames(names) + ")";
  }

  // Every check passed and only the merge is left: a finished fact, so it is
  // its own sentence rather than the object of "It is waiting for", which
  // read "It is waiting for all 2 automatic safety checks passed" (#643).
  // Null while any check is pending or none has started.
  function checksPassed(checks, words) {
    var total = checks.total || 0;
    var pending = Array.isArray(checks.pending) ? checks.pending : [];
    if (!total || pending.length) return null;
    var subject =
      total === 1
        ? "The automatic safety check"
        : (total === 2 ? "Both " : "All " + total + " ") + "automatic safety checks";
    return subject + " passed; now " + (words || INTENT_WORDS.show).finish;
  }

  // ── The status ────────────────────────────────────────────────────────
  // The pipeline badge, split by the entry's own switch when nothing is
  // pending. `published === false` is Hidden; `undefined` is NOT: collections
  // without a `published` field (jodidaniel.com's section collections, every
  // file collection) must not acquire a state they have no control over. A
  // future `publish_date` on a hidden entry is Scheduled.
  function statusFor(badge, facts, now) {
    if (badge === BADGE.DRAFT) return STATUS.DRAFT;
    if (badge === BADGE.GOING_LIVE) return STATUS.PUBLISHING;
    if (badge === BADGE.NEEDS_ATTENTION) return STATUS.NEEDS_ATTENTION;
    var f = facts || {};
    if (f.published !== false) return STATUS.LIVE;
    return isFuture(f.publishDate, now) ? STATUS.SCHEDULED : STATUS.HIDDEN;
  }

  // The status word with what belongs beside it: the date a scheduled entry
  // appears. Exactly what the list chip shows; the bar adds the sentence.
  function statusLabel(status, facts) {
    var label = STATUS_LABELS[status] || "";
    if (status === STATUS.SCHEDULED) {
      label += " for " + formatPublishDate((facts || {}).publishDate);
    }
    return label;
  }

  // Tolerant of the shapes Decap writes: the datetime widget's configured
  // `YYYY-MM-DD HH:mm:ss ZZ` ("2099-01-15 09:00:00 -0500"), an ISO datetime,
  // the input's own `YYYY-MM-DDTHH:mm`, a bare YYYY-MM-DD, and the empty
  // string that means "unset". Those shapes are read here by hand, because
  // Safari's Date.parse returns NaN for the first one: on an iPhone every
  // scheduled post read "Hidden". Date.parse only sees anything else.
  // Anything unparseable is treated as unset — never as an epoch-0 date,
  // which would silently read as "scheduled in the past" and drop the
  // status for the wrong reason. A bare date is UTC midnight and a time
  // with no zone is local, as Date.parse reads them.
  var DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i;

  function parseKnownDate(m) {
    var y = Number(m[1]);
    var mo = Number(m[2]) - 1;
    var d = Number(m[3]);
    var timed = m[4] !== undefined;
    var h = timed ? Number(m[4]) : 0;
    var mi = timed ? Number(m[5]) : 0;
    var sec = m[6] !== undefined ? Number(m[6]) : 0;
    var msec = m[7] !== undefined ? Number((m[7] + "00").slice(0, 3)) : 0;
    if (mo > 11 || d < 1 || h > 23 || mi > 59 || sec > 59) return null;
    var utc = Date.UTC(y, mo, d, h, mi, sec, msec);
    // Date.UTC rolls February 30 over into March; that is not a date.
    var check = new Date(utc);
    if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo || check.getUTCDate() !== d) return null;
    var zone = m[8];
    if (!zone) return timed ? new Date(y, mo, d, h, mi, sec, msec).getTime() : utc;
    if (/^z$/i.test(zone)) return utc;
    var digits = zone.replace(":", "");
    var offset = (Number(digits.slice(1, 3)) * 60 + Number(digits.slice(3, 5))) * 60 * 1000;
    return digits.charAt(0) === "-" ? utc + offset : utc - offset;
  }

  function parseDate(value) {
    if (value === null || value === undefined) return null;
    var s = String(value).trim();
    if (!s) return null;
    var m = DATE_RE.exec(s);
    if (m) return parseKnownDate(m);
    var ms = Date.parse(s);
    return isFiniteNumber(ms) && !isNaN(ms) ? ms : null;
  }

  // A bare YYYY-MM-DD is a calendar day, read as UTC midnight above. Shown
  // in the viewer's zone it is the day before anywhere west of UTC: an
  // editor in US Eastern scheduling December 25 read "December 24". So a
  // bare date is named in UTC, the day the editor typed; a value with a
  // time keeps the viewer's zone.
  function formatPublishDate(value) {
    var ms = parseDate(value);
    if (ms === null) return formatDate(ms);
    var m = DATE_RE.exec(String(value).trim());
    return m && m[4] === undefined ? formatDate(ms, "UTC") : formatDate(ms);
  }

  function formatDate(ms, timeZone) {
    try {
      var options = { year: "numeric", month: "long", day: "numeric" };
      if (timeZone) options.timeZone = timeZone;
      return new Date(ms).toLocaleDateString(undefined, options);
    } catch (e) {
      return new Date(ms).toISOString().slice(0, 10);
    }
  }

  // ── The stall ─────────────────────────────────────────────────────────
  // Pure and clock-free: `settledSince` is gathered by publish-progress.js,
  // `now` is the caller's. With either unknown this is false — an unknown
  // must never manufacture a failure report.
  function isStalled(facts, now) {
    var f = facts || {};
    if (!isFiniteNumber(f.settledSince) || !isFiniteNumber(now)) return false;
    return now - f.settledSince >= STALL_GRACE_MIN * MS_PER_MIN;
  }

  // ── Where this entry is actually going ────────────────────────────────
  // "the website" is a lie on a preview surface (see the header). Naming the
  // branch rather than inventing a preview URL follows publish-button.js's
  // targetUrl() rule: naming the wrong URL would be worse than naming none.
  //
  // `laterNote` is the one sentence every preview surface uses for the live
  // site. "It will not go there" was false: publishing on a preview merges
  // the edit into that branch, and it reaches the live site whenever that
  // branch does (#532). So it says "not until", which is true whether or not
  // the branch ever goes live, and promises nothing in either direction.
  function destination(facts, options) {
    var f = facts || {};
    var opts = options || {};
    var canonical = opts.canonicalHostname || "the published destination";
    if (!f.previewOnly) return { noun: canonical, canonical: canonical, preview: false };
    var current = opts.currentHostname;
    var branch = f.baseRef ? "“" + f.baseRef + "”" : "this branch";
    var previewNoun = current && current !== canonical ? current : "the preview for " + branch;
    return {
      noun: previewNoun,
      canonical: canonical,
      preview: true,
      laterNote: "It will not reach " + canonical + " until the work on " + branch + " goes live there.",
    };
  }

  // ── The run link ──────────────────────────────────────────────────────
  // One phrase in the sentence may link to the check's workflow run
  // (`checksUrl`, found by publish-progress.js). It is for whoever the editor
  // asks for help, so the sentence still names that person; the link only
  // saves them the hunt. The URL comes off a check run a GitHub App wrote, so
  // nothing but an https://github.com/ URL is ever handed to an href.
  var GITHUB_URL = /^https:\/\/github\.com\//;

  function checksLink(url, text) {
    if (typeof url !== "string" || !GITHUB_URL.test(url) || !text) return null;
    return { text: text, href: url };
  }

  // ── Needs-attention copy ──────────────────────────────────────────────
  // Every branch names ONE thing a non-technical person can actually do.
  // A raw Actions URL is not an action for this audience (§4 phase 4), so
  // the contact is named instead; `contact` comes from the site's own
  // window.CMS_SUPPORT_CONTACT, falling back to a generic noun rather than
  // to a broken link. The failed-check branch also links "did not pass" to
  // the run (see "The run link"), for the person the editor asks.
  function attentionCopy(facts, contact, stalled, dest, words) {
    var f = facts || {};
    var w = words || INTENT_WORDS.show;
    var host = dest.canonical;
    var who = contact || "whoever looks after " + host;
    // Ordered before the generic fallback but AFTER every specific cause: a
    // PR is only ever `settled` when none of those hold, so the ordering here
    // is documentation rather than arbitration.
    if (f.mergeConflict) {
      return {
        detail:
          "This was edited in two places at once, so " + dest.noun + " could not work " +
          "out which version to use. Ask " + who + " to sort it out — nothing you " +
          "typed has been lost.",
        waitingOn: "a person to resolve two conflicting edits",
      };
    }
    if (f.awaitingReviewGate) {
      return {
        detail:
          "This is waiting for a person to look at how the pages will change before " +
          w.before + ". Ask " + who + " to approve the visual review.",
        waitingOn: "a person to approve the visual review",
      };
    }
    if (f.checksFailed && f.armed) {
      return {
        detail:
          "One of the automatic safety checks did not pass, so this has not " + w.done +
          ". Nothing you typed has been lost. Ask " + who + " to take a look.",
        waitingOn: "an automatic safety check that did not pass",
        link: checksLink(f.checksUrl, "did not pass"),
      };
    }
    if (f.deployState === "failure" || f.deployState === "error") {
      return {
        detail:
          "The update to " + dest.noun + " did not finish. Nothing you typed has been lost. " +
          "Ask " + who + " to take a look.",
        waitingOn: "the update to " + dest.noun + ", which did not finish",
      };
    }
    if (stalled) {
      // Two genuinely different situations, and conflating them is what made
      // the preview case invisible for as long as it was. On a preview the
      // stalled merge is the one into the feature branch, so that is what a
      // person is asked to finish; the live site comes later, with the
      // branch, in the same `laterNote` words as every other preview state
      // (#532).
      if (f.previewOnly) {
        return {
          detail:
            "Every check passed, but this has not been added to " + dest.noun +
            " yet. Nothing you typed has been lost — ask " + who +
            " to finish adding it. " + dest.laterNote,
          waitingOn: "a person to finish adding this to " + dest.noun,
        };
      }
      return {
        detail:
          "Every check passed, but " + host + " did not take the update. Nothing " +
          "you typed has been lost — ask " + who + " to finish " + w.finish + ".",
        waitingOn: "a person to finish " + w.finishThis,
      };
    }
    return {
      detail:
        "Something stopped this from " + w.gerund + ". Nothing you typed has been lost. " +
        "Ask " + who + " to take a look.",
      waitingOn: "a person to take a look",
    };
  }

  // ── The derivation ────────────────────────────────────────────────────
  // Precedence is deliberate and load-bearing: a stopped publish outranks an
  // in-flight one, because an entry whose checks failed IS technically still
  // "armed" and would otherwise spin "Going live…" forever — the §2.4 defect
  // (claiming progress that is not happening) rather than the §2.4 defect of
  // claiming failure that is not real. Both are lies; this orders them so
  // neither is told.
  // ── Coming-soon mode (#625 item 1) ───────────────────────────────────────
  // A site can be GATED (coming-soon mode): everything published is kept, but
  // visitors see only the coming-soon page until the site is switched on, so
  // "it then takes about 5 minutes to appear" would promise what they never
  // see. site-gate-banner.js already resolves that state (branch-aware, cached)
  // and shows its banner exactly while the site is gated; the banner's presence
  // IS the state, so every publishing surface reads it from there instead of
  // making a second GitHub request. No banner (not gated, no gate declared,
  // not yet resolved) reads as not gated: saying nothing is the safe default.
  var GATE_BANNER_ID = "cms-site-gate-banner";
  var GATED_NOTE =
    "visitors keep seeing the coming-soon page until the site is switched on";

  function isSiteGated(doc) {
    try {
      var d = arguments.length ? doc : typeof document !== "undefined" ? document : null;
      return Boolean(d && typeof d.getElementById === "function" && d.getElementById(GATE_BANNER_ID));
    } catch (e) {
      return false;
    }
  }

  function derive(facts, options) {
    var f = facts || {};
    var opts = options || {};
    var now = isFiniteNumber(opts.now) ? opts.now : null;
    var contact = opts.contact || null;
    var dest = destination(f, opts);
    var later = dest.preview ? " " + dest.laterNote : "";
    // See "What a publish of THIS entry will do" above.
    var intent = intentFor(f, now);
    var words = INTENT_WORDS[intent];
    var showOn = intent === INTENT.SCHEDULED ? formatPublishDate(f.publishDate) : null;
    var toggleOn = "because “" + TOGGLE_LABEL + "” is on";

    // A stall is a stopped publish (see the header): the merge had everything
    // it needed and did not happen, so believing `armed` past that point is
    // the "Going live… forever" defect #371 measured.
    var stalled = isStalled(f, now);
    // A failed check stops a PUBLISH, not a draft. An unarmed draft (saved,
    // never published: a Decap save, or a draft the New mentions page opened)
    // with a red check is still a draft; saying "Needs attention" and "Try
    // publishing again" there tells the editor a publish failed that nobody
    // asked for. The red check is named in the draft's own sentence instead.
    var stopped =
      Boolean(f.mergeConflict) ||
      Boolean(f.awaitingReviewGate) ||
      (Boolean(f.checksFailed) && Boolean(f.armed)) ||
      f.deployState === "failure" ||
      f.deployState === "error" ||
      stalled;

    if (stopped) {
      var copy = attentionCopy(f, contact, stalled, dest, words);
      return {
        badge: BADGE.NEEDS_ATTENTION,
        status: STATUS.NEEDS_ATTENTION,
        label: STATUS_LABELS[STATUS.NEEDS_ATTENTION],
        detail: copy.detail,
        detailLink: copy.link || null,
        waitingOn: copy.waitingOn,
        minutesLeft: null,
      };
    }

    var inFlight =
      Boolean(f.armed) || Boolean(f.merged) || f.deployState === "in_progress" ||
      f.deployState === "queued" || f.deployState === "pending";

    if (inFlight) {
      var mins = remainingMinutes(f, now);
      var passed = !f.merged && f.checks ? checksPassed(f.checks, words) : null;
      var waiting = f.merged
        ? dest.noun + " to finish updating"
        : passed
          ? passed
          : f.checks
            ? waitingOnChecks(f.checks, dest.noun)
            : f.waitingOn || "the automatic safety checks to finish";
      var when =
        mins !== null
          ? "about " + mins + " minute" + (mins === 1 ? "" : "s") + " left"
          : overran(f, now)
            ? "taking a little longer than usual"
            : TYPICAL_PHRASE;
      // One word for every publish, whatever it will do; the sentence says
      // whether the entry will show, stay hidden or come off.
      var flightLead = {
        show: "This is on its way to " + dest.noun + ".",
        takedown: "This is on its way off " + dest.noun + ".",
        hidden:
          "This is being saved to " + dest.noun + ", but it will stay off the site " + toggleOn + ".",
        scheduled:
          "This is being saved to " + dest.noun + ". It appears there automatically on " + showOn + ".",
      }[intent];
      return {
        badge: BADGE.GOING_LIVE,
        status: STATUS.PUBLISHING,
        label: STATUS_LABELS[STATUS.PUBLISHING] + " (" + when + ")",
        detail:
          flightLead + " " + (passed ? "" : "It is waiting for ") + waiting + ". " +
          "You can close this tab — it carries on without you." + later,
        // Checks phase only: once merged, `waiting` is the deploy, not a check.
        // Links `waiting` — the phrase actually in `detail` — not the raw
        // `waitingOn` fact, which the poller no longer sets (it reports
        // `checks` and the words are made here).
        detailLink: f.merged ? null : checksLink(f.checksUrl, waiting),
        waitingOn: waiting,
        minutesLeft: mins,
      };
    }

    if (f.hasOpenPr) {
      var draftDetail;
      if (intent === INTENT.TAKEDOWN) {
        draftDetail =
          "“" + TOGGLE_LABEL + "” is now on, but this is still on " + dest.noun +
          ". Click Publish to take it off " + dest.noun + "." + later;
      } else if (intent === INTENT.HIDDEN) {
        draftDetail =
          "“" + TOGGLE_LABEL + "” is on, so you don’t need to publish this. Publish would not show it on " +
          dest.noun + ", only change it from " + STATUS_LABELS[STATUS.DRAFT] + " to " +
          STATUS_LABELS[STATUS.HIDDEN] + ". To show it, turn off “" + TOGGLE_LABEL +
          "” and Save first, then Publish." + later;
      } else if (intent === INTENT.SCHEDULED) {
        draftDetail =
          "This is saved. Click Publish, and it appears on " + dest.noun + " automatically on " +
          showOn + "." + later;
      } else if (f.entryIsNew === false) {
        // An edit to an entry that already exists: the entry may well be on
        // the site; what is not there yet is this edit.
        draftDetail = opts.gated
          ? "Your changes are saved, but they are not on " + dest.noun + " yet. Click Publish " +
            "to add them to the site — " + GATED_NOTE + "."
          : "Your changes are saved, but they are not on " + dest.noun + " yet. Click Publish " +
            "to put them on " + dest.noun + "." + later;
      } else {
        draftDetail = opts.gated
          ? "This is saved, but it is not on " + dest.noun + " yet. Click Publish to add it to " +
            "the site — " + GATED_NOTE + "."
          : "This is saved, but it is not on " + dest.noun + " yet. Click Publish to " +
            "put it on " + dest.noun + "." + later;
      }
      var draftLink = intent === INTENT.TAKEDOWN || intent === INTENT.HIDDEN ? toggleLink() : null;
      if (f.checksFailed) {
        draftDetail =
          "This draft is saved. One of the automatic safety checks did not pass on it, so it " +
          "cannot be published until that is fixed. Nothing you typed has been lost. Ask " +
          (contact || "whoever looks after " + dest.canonical) + " to take a look.";
        draftLink = checksLink(f.checksUrl, "did not pass");
      }
      return {
        badge: BADGE.DRAFT,
        status: STATUS.DRAFT,
        label: STATUS_LABELS[STATUS.DRAFT],
        detail: draftDetail,
        detailLink: draftLink,
        waitingOn: null,
        minutesLeft: null,
      };
    }

    // The pipeline is done, and the entry's own switch decides what that
    // means. For a switched-off entry "Live" would be the lie this block
    // exists to stop: the page is not on the site.
    var doneStatus = statusFor(BADGE.LIVE, f, now);
    var doneLink = null;
    var doneDetail = opts.gated
      ? "This is saved on " + dest.noun + ", but " + GATED_NOTE + "."
      : "This is on " + dest.noun + " now." + later;
    if (doneStatus === STATUS.SCHEDULED) {
      doneDetail = "This appears on " + dest.noun + " automatically on " + formatPublishDate(f.publishDate) +
        "." + later;
    } else if (doneStatus === STATUS.HIDDEN) {
      doneLink = toggleLink();
      doneDetail =
        "This is not on " + dest.noun + ", " + toggleOn + ". Turn off “" + TOGGLE_LABEL +
        "”, Save and publish to show it." + later;
    }
    return {
      badge: BADGE.LIVE,
      status: doneStatus,
      label: statusLabel(doneStatus, f),
      detail: doneDetail,
      detailLink: doneLink,
      waitingOn: null,
      minutesLeft: null,
    };
  }

  var api = {
    BADGE: BADGE,
    STATUS: STATUS,
    STATUS_LABELS: STATUS_LABELS,
    STATUS_TONES: STATUS_TONES,
    statusFor: statusFor,
    statusLabel: statusLabel,
    CHECKS_NOMINAL_MIN: CHECKS_NOMINAL_MIN,
    CHECK_NAMES: CHECK_NAMES,
    TYPICAL_PHRASE: TYPICAL_PHRASE,
    DEPLOY_NOMINAL_MIN: DEPLOY_NOMINAL_MIN,
    STALL_GRACE_MIN: STALL_GRACE_MIN,
    derive: derive,
    TOGGLE_LABEL: TOGGLE_LABEL,
    FOCUS_TOGGLE: FOCUS_TOGGLE,
    INTENT: INTENT,
    intentFor: intentFor,
    withSavedToggle: withSavedToggle,
    confirmNote: confirmNote,
    isSiteGated: isSiteGated,
    GATED_NOTE: GATED_NOTE,
    isStalled: isStalled,
    destination: destination,
    remainingMinutes: remainingMinutes,
    parseDate: parseDate,
    formatDate: formatDate,
    formatPublishDate: formatPublishDate,
  };

  if (typeof window !== "undefined") window.CMSEntryStatus = api;
})();

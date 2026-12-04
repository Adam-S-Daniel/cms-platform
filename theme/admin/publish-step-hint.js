/*
 * admin/publish-step-hint.js — the publish-state bar.
 *
 * (Filename kept from its first shipped version — issue #329 item 2 —
 * so the three admin shells, the lint and the gem's file digests don't
 * churn. What it renders is `#cms-publish-state`.)
 *
 * ── What an editor cannot tell from Decap's own toolbar ─────────────────
 * Two facts, both load-bearing, neither stated anywhere on screen:
 *
 *   1. A SAVED entry is not on the website. Under
 *      `publish_mode: editorial_workflow` a Save commits to the entry's
 *      own `cms/<collection>/<slug>` branch and opens a PR; nothing
 *      reaches the public site until it is published. The toolbar says
 *      "Changes saved", which a non-technical owner reads as "done".
 *   2. The one obvious teal "Publish" control is a DROPDOWN TRIGGER, not
 *      a button — clicking it opens a menu ("Publish now" etc.). A user
 *      who clicks it once, sees the menu and clicks away has published
 *      nothing and gets no error. (On the production shell
 *      publish-button.js now hides that control and renders a real
 *      button into this bar's actions slot; this bar is where the
 *      replacement lives.)
 *
 * A third, discovered while fixing the placement below: while the entry
 * has UNSAVED changes there is no Publish control in the toolbar at all
 * (Decap renders it only when `!hasChanged` — measured in
 * decap-cms-core's EditorToolbar `renderWorkflowControls`), and nothing
 * says why it went away. So this bar reports that state too.
 *
 * ── ONE vocabulary, four states (docs/PUBLISHING-UX.md §3.1) ────────────
 * The bar no longer invents its own words. It renders whatever
 * entry-status-model.js derives from the facts publish-progress.js polls:
 * Live / Draft / Going live… / Needs attention, plus the two modifiers
 * (Hidden, Scheduled) that sit ALONGSIDE the badge rather than inside it.
 * posts-list-enhance.js renders the same derivation in the collection
 * list, which is what stops the two surfaces drifting into three
 * vocabularies for three states again (§2.9).
 *
 * When the poller has no facts yet — the first second after load, or a
 * shell that does not load it at all — the bar falls back to the
 * DOM-only draft/unsaved reading it has always had. Degrading to less
 * information is fine; claiming information we do not have is not.
 *
 * ── Why this shim does NOT forward the click for them ───────────────────
 * Tried live: programmatically activating the single `[role="menuitem"]`
 * inside the open dropdown — both via a plain `.click()` and a full
 * synthetic pointer/mouse event sequence — does NOT publish the entry and
 * raises a page error. Auto-invoking the menu item is also the branch
 * that risks a double-publish if it ever did work intermittently. So this
 * shim implements only the safe half: an unmissable state readout, never
 * a forwarded click. publish-button.js does not forward one either — it
 * replaces the control and talks to the GitHub API directly.
 *
 * ── PLACEMENT: in flow, never an overlay (this is the 2026-08-31 fix) ───
 * The first version was a `position: fixed`, top-centre notice. On a real
 * instance it sat ON TOP of the toolbar it was pointing at: measured at
 * 1280×800 against Decap 3.15.1, it covered 68% of the Publish button and
 * 47% of the Status control. It was reported from a live preview session
 * with a screenshot showing exactly that.
 *
 * `pointer-events: none` is why nothing caught it. The repo's occlusion
 * guard (`e2e/ui-visibility.js`'s `expectReachable`) decides "covered" with
 * `document.elementFromPoint` at the control's centre — a HIT test, which
 * a `pointer-events: none` overlay is invisible to. The control stayed
 * clickable and the guard stayed green while the label on it was
 * unreadable. `e2e/admin-no-occlusion.spec.js` now also asserts the
 * geometric case ("nothing this admin injects may OVERLAP a toolbar
 * control"), which is the assertion that can actually see this.
 *
 * So the bar is a full-width block in normal flow, inserted as the
 * toolbar's next sibling inside Decap's `EditorContainer`. Measured on a
 * live 3.15.1 instance, before/after, at both admin resolutions:
 *
 *            overlap with Save / Status / Publish / Delete
 *   before   0 / 2520px² (47%) / 2682px² (68%) / 0     (1280×800)
 *   after    0 / 0 / 0 / 0                             (1280×800 and 393×852)
 *
 * That placement works at both because Decap's own layout does the work:
 * on desktop `ToolbarContainer` is `position: absolute` and
 * `EditorContainer` carries a matching `padding-top`, so an in-flow
 * sibling lands directly beneath the toolbar and pushes the editor pane
 * down. On supported phone browsers the toolbar sticks to the viewport,
 * and admin-mobile.css sticks this sibling directly beneath its measured
 * height. Both rows remain in flow without a hard-coded offset, so native
 * controls and extra shim chips can change the toolbar's height safely.
 * Verified to survive a React
 * re-render (leave the entry, come back) and to be removed on the collection-list route.
 *
 * It is ALSO why the Publish button lives here rather than in the toolbar:
 * a fifth toolbar control squeezes the other four at 1024 wide, and this
 * row is structurally incapable of covering anything.
 *
 * ── Copy rules (read before editing a string here) ─────────────────────
 * Same honesty constraint `local-save-indicator.js` documents. The bar
 * may only claim what is true on the shell it is running in:
 *
 *   - The "about 5–15 minutes" clause is PRODUCTION-ONLY. It describes
 *     the real chain (required checks → auto-merge → deploy-production).
 *     On `index-local.html` (decap-server writes your working copy) and
 *     `index-test.html` (an in-browser fake repo) there is no deploy at
 *     all, and a timing promise there would be a worse defect than
 *     silence. The discriminator is the shell's own `deploy-status-pill.js`
 *     script tag — the one shell with a real deploy to report is the one
 *     that loads the pill that reports it.
 *   - It names ONE route to publish. Setting Status → Ready also
 *     publishes on this platform, because Decap applies the
 *     `decap-cms/pending_publish` label and cms-editorial-workflow.yml's
 *     `auto-merge-when-ready` job arms auto-merge on it. Teaching two
 *     doors to a non-technical owner is the confusion, not the cure —
 *     which is why one-door-publish.js now CLOSES the second door on the
 *     production shell instead of the copy tiptoeing around it.
 *
 * ── Why BOTH a MutationObserver AND a setInterval re-sync ───────────────
 * Driven by a MutationObserver on `document.documentElement` for the
 * common case (toolbar re-renders on entry switches, save, field edits).
 * The interval is NOT belt-and-braces — verified live that after a real
 * publish the observer alone did not fire again and the bar stayed on
 * screen (stale, pointing at a state that no longer existed). Both paths
 * call the same idempotent `render()`, so neither path can leave the bar
 * in a state the other wouldn't also produce.
 *
 * `render()` COMPARES BEFORE IT WRITES. Assigning `textContent` replaces
 * the child text node even when the string is identical — a `childList`
 * mutation inside `document.documentElement`, the exact subtree this
 * shim's own observer watches with `subtree: true`. An unconditional
 * write feeds the observer that called it, and because observer callbacks
 * are microtasks the loop never yields; the same mistake in
 * `local-save-indicator.js` killed the page target outright on a live
 * instance while every pure-fs lint stayed green. Do not "simplify" the
 * comparison away. The actions slot is exempt from that rule and MUST
 * stay exempt: publish-button.js owns its children and rebuilds them only
 * on a state change or a click, never on an observer pass.
 *
 * ── Selector strategy / Decap-upgrade safety ────────────────────────────
 * Same substring convention as native-preview-href.js,
 * publish-baseline-refresh.js and deploy-status-pill.js: Emotion's class
 * hash churns between releases but the trailing component-name segment
 * does not, so `[class*="PublishButton"]`, `[class*="SaveButton"]` and
 * `[class*="oolbar"]` (the container's label has been observed as both
 * `EditorToolbar` and `ToolbarContainer`) survive minor-version churn.
 * Public DOM only — no `window.CMS` internals and no Decap Redux store.
 * If a future release removes any of these, `render()` simply never shows
 * the bar: a silent no-op, never a page error.
 */
(function () {
  "use strict";

  var BAR_ID = "cms-publish-state";
  var BADGE_ID = "cms-publish-state-badge";
  var TEXT_ID = "cms-publish-state-text";
  var MODIFIERS_ID = "cms-publish-state-modifiers";
  var ACTIONS_ID = "cms-publish-state-actions";
  var PUBLISH_TRIGGER = '[role="button"][aria-haspopup="true"][class*="PublishButton"]';
  var SAVE_BUTTON = 'button[class*="SaveButton"]';
  var TOOLBAR = '[class*="oolbar"]';
  var SYNC_INTERVAL_MS = 500;

  // PRODUCTION-ONLY timing clause — see the copy rules above.
  var HAS_REAL_DEPLOY = !!document.querySelector('script[src*="deploy-status-pill"]');

  // The saved `published` toggle (#636), read off the editor's own switch.
  // Only ever called when nothing is unsaved (currentView() returns early on
  // "unsaved"), so the switch IS the saved value. null when the collection
  // has no such field or live-url-derive.js has not loaded.
  function savedToggle() {
    try {
      var L = window.LiveURL;
      return L && typeof L.readPublishedSwitch === "function" ? L.readPublishedSwitch() : null;
    } catch (e) {
      return null;
    }
  }

  // The DOM-only fallback copy, used before the poller has any facts and on
  // every shell that does not load it.
  var FALLBACK = {
    unsaved: {
      // Decap already renders its native UNSAVED CHANGES status in the
      // toolbar. Repeating it here creates two status badges for one fact.
      label: "",
      detail: "Save your changes to enable Publish.",
    },
    draft: {
      label: "Draft — not on the site yet",
      // Saved with “Show on site” off: publishing keeps it hidden (#636).
      hiddenLabel: "Draft — will stay hidden",
      // The served config can settle after startup; read its destination
      // each time the bar renders rather than caching the access host.
      detail: function (hidden) {
        var where = window.CMSHostname ? window.CMSHostname.destination() : "this address";
        if (hidden) {
          return (
            "This is saved, but it will stay hidden on " + where + " even after you publish, " +
            "because “Show on site” is off. Turn on “Show on site” and Save to show it."
          );
        }
        // Site in coming-soon mode: the 5-minute promise would be false for
        // visitors. Same sentence entry-status-model.js uses (#625 item 1).
        if (HAS_REAL_DEPLOY && siteGated()) {
          return (
            "Your saved changes are not on " + where + " yet. Click Publish to add them to the site, " +
            "but visitors keep seeing the coming-soon page until the site is switched on."
          );
        }
        return HAS_REAL_DEPLOY
          ? // "Your saved changes", not "this": the draft may be an edit to
            // an entry that is already on the site (#636).
            "Your saved changes are not on " +
              where +
              " yet. Click Publish to put them there. They then take about 5 minutes to appear."
          : "Your saved changes are not published yet. To publish them, click Publish.";
      },
    },
  };

  // Badge → the bar's colours. One palette, four states, so a glance at the
  // colour is the same information as a read of the words.
  var TONE = {
    live: { bg: "var(--cms-ui-ok-bg, #e6f4ea)", fg: "var(--cms-ui-ok-text, #14532d)", rule: "var(--cms-ui-ok-line)" },
    draft: { bg: "var(--cms-ui-warn-bg, #fdf3d8)", fg: "var(--cms-ui-warn-text, #5c4813)", rule: "var(--cms-ui-warn-line)" },
    "going-live": { bg: "var(--cms-ui-info-bg, #e7f0fb)", fg: "var(--cms-ui-info-text, #10345f)", rule: "var(--cms-ui-info-line)" },
    "needs-attention": { bg: "var(--cms-ui-error-bg, #fdecea)", fg: "var(--cms-ui-error-text, #7a1c12)", rule: "var(--cms-ui-error-line)" },
    unsaved: { bg: "var(--cms-ui-warn-bg, #fdf3d8)", fg: "var(--cms-ui-warn-text, #5c4813)", rule: "var(--cms-ui-warn-line)" },
    // A settled live entry can collapse the row when it has no action.
    idle: { bg: "transparent", fg: "inherit", rule: "transparent" },
  };

  // The bar's own row height: one line of the Publish button (0.8rem line,
  // 2 x 0.45rem padding, 2px border) inside the bar's 2 x 0.5rem padding and
  // 1px rule. Reserve it while a new entry or an unresolved editor state can
  // still acquire a status. A settled, unmodified Live entry needs no blank
  // band; its next unsaved edit may bring the bar back into flow.
  var ROW_MIN_HEIGHT = "calc(2.7rem + 3px)";

  // Decap's toolbar says "Changes saved" whenever Save is disabled, which on a
  // brand-new entry nobody has saved is untrue (#625 item 2). Hidden with
  // visibility (not display) so the toolbar does not reflow, and only while the
  // route is a new-entry route and the text is that status — restored the
  // moment either stops being true. Matched by the BackStatus component-name
  // substring (same Emotion-hash-churn rule as the selectors below); a Decap
  // release that renames it makes this a silent no-op, never a page error.
  var NEW_ENTRY_ROUTE = /#\/collections\/[^/?#]+\/new(?:[/?]|$)/;
  var SAVED_STATUS = '[class*="BackStatus"]';
  var SAVED_HIDDEN_ATTR = "data-cms-saved-status-hidden";

  function onNewEntryRoute() {
    var hash = window.location && window.location.hash;
    return typeof hash === "string" && NEW_ENTRY_ROUTE.test(hash);
  }

  function syncSavedStatus() {
    var nodes;
    try {
      nodes = document.querySelectorAll(SAVED_STATUS);
    } catch (e) {
      return;
    }
    var fresh = onNewEntryRoute();
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      var saved = /^\s*changes saved\s*$/i.test(node.textContent || "");
      var hidden = node.getAttribute(SAVED_HIDDEN_ATTR) === "1";
      // Compare before writing: this runs inside the shim's own observer.
      if (fresh && saved && !hidden) {
        node.style.setProperty("visibility", "hidden");
        node.setAttribute(SAVED_HIDDEN_ATTR, "1");
      } else if (hidden && !(fresh && saved)) {
        node.style.removeProperty("visibility");
        node.setAttribute(SAVED_HIDDEN_ATTR, "0");
      }
    }
  }

  // Is the site in coming-soon mode? site-gate-banner.js resolves that and
  // shows its banner exactly while it applies, so the banner's presence is the
  // state — no second request (#625 item 1). Not gated / unknown → false.
  function siteGated() {
    var model = window.CMSEntryStatus;
    if (model && typeof model.isSiteGated === "function") return model.isSiteGated(document);
    return Boolean(document.getElementById("cms-site-gate-banner"));
  }

  function q(selector) {
    try {
      return document.querySelector(selector);
    } catch (e) {
      return null;
    }
  }

  // The DOM half of the state. An enabled Save button means Decap's
  // `hasChanged` is true, which is also exactly why the Publish control is
  // absent — so "unsaved" is checked first and takes precedence over
  // anything the poller says, because it is the fact the editor is
  // currently acting on.
  function domState() {
    var save = q(SAVE_BUTTON);
    if (save && !save.disabled) return "unsaved";
    // Simple mode (no editorial workflow) has no Save button and keeps its
    // Publish menu on screen while edits are unsaved: nothing is saved yet.
    if (!save && q('[class*="BackStatusChanged"]')) return null;
    if (q(PUBLISH_TRIGGER)) return "draft";
    return null;
  }

  // Merge the DOM half with the polled half into one view-model:
  // { state, label, detail, modifiers: [string] }.
  function currentView() {
    var dom = domState();
    if (dom === "unsaved") {
      return {
        state: "unsaved",
        label: FALLBACK.unsaved.label,
        detail: FALLBACK.unsaved.detail,
        modifiers: [],
      };
    }

    var progress = window.CMSPublishProgress;
    var model = window.CMSEntryStatus;
    var snapshot = progress && typeof progress.get === "function" ? progress.get() : null;
    // Right after a switch between entries the poller can still hold the
    // previous entry's facts; never describe this entry with them.
    var entry = snapshot && snapshot.entry;
    var routed = Boolean(progress && typeof progress.currentEntry === "function");
    var cur = routed ? progress.currentEntry() : null;
    var entryKey = cur ? cur.collection + "/" + cur.slug : null;
    if (entry && routed && entryKey !== entry.collection + "/" + entry.slug) snapshot = null;
    // A pull request found only by a tail match may be another entry's.
    if (snapshot && snapshot.prExact === false && snapshot.facts && snapshot.facts.hasOpenPr) snapshot = null;
    if (model && snapshot && snapshot.ready && snapshot.facts) {
      // The words follow the SAVED `published` value (#636): the poller reads
      // it off the PR's diff when it changed, the switch fills it otherwise.
      var facts =
        typeof model.withSavedToggle === "function"
          ? model.withSavedToggle(snapshot.facts, savedToggle())
          : snapshot.facts;
      var derived = model.derive(facts, {
        now: Date.now(),
        contact: window.CMS_SUPPORT_CONTACT || null,
        currentHostname: window.CMSHostname && window.CMSHostname.destination(),
        canonicalHostname: window.CMSHostname && window.CMSHostname.canonical(),
        gated: siteGated(),
      });
      // "Live" with no toolbar publish control and no open PR is the steady
      // state of an entry nobody is publishing. Showing a green bar on every
      // such entry is noise, not information — the bar earns its row only
      // when there is something to say.
      // Except right after THIS tab watched it go live: say so once, until the
      // route changes, rather than collapse the bar as if nothing happened.
      if (derived.badge === "going-live") wentLive = entryKey;
      // A closed-unmerged PR also ends in Live; only a seen merge confirms it.
      if (snapshot.facts.merged) wentLiveMerged = entryKey;
      if (derived.badge === "live" && !derived.modifiers.length) {
        if (wentLive && wentLive === entryKey && wentLiveMerged === entryKey && !siteGated() && typeof model.destination === "function") {
          var dest = model.destination(facts, {
            currentHostname: window.CMSHostname && window.CMSHostname.destination(),
            canonicalHostname: window.CMSHostname && window.CMSHostname.canonical(),
          });
          // LiveURL computes the LIVE site's path, so a preview gets no link.
          var url = dest.preview ? null : liveUrl();
          return {
            state: "live",
            label: derived.label,
            detail: "Live on " + dest.noun + " now.",
            detailLink: url ? { text: dest.noun, href: url } : null,
            modifiers: [],
          };
        }
        return { state: "idle", label: "", detail: "", modifiers: [], settledLive: true };
      }
      // The Draft sentence ends "Click Publish to put it on <site>", and
      // publish-button.js's confirmation beside it asks "Put this on <site>?".
      // Both at once say the same thing twice, so the sentence steps aside
      // while the question (or the send it leads to) is on screen.
      var asking =
        derived.badge === "draft" &&
        window.CMSPublishButton &&
        typeof window.CMSPublishButton.isConfirming === "function" &&
        window.CMSPublishButton.isConfirming();
      return {
        state: derived.badge,
        label: derived.label,
        detail: asking ? "" : derived.detail,
        detailLink: asking ? null : derived.detailLink || null,
        modifiers: derived.modifiers.map(function (m) {
          return m.label;
        }),
      };
    }

    if (dom === "draft") {
      var hidden = savedToggle() === false;
      return {
        state: "draft",
        label: hidden ? FALLBACK.draft.hiddenLabel : FALLBACK.draft.label,
        detail: FALLBACK.draft.detail(hidden),
        detailLink: hidden ? { text: "Show on site", action: "focus-published" } : null,
        modifiers: [],
      };
    }
    return null;
  }

  // The entry (`<collection>/<slug>`) this tab saw Going live…, so its Live
  // that follows can be confirmed; cleared when the route changes.
  var wentLive = null;
  var wentLiveMerged = null;
  window.addEventListener("hashchange", function () {
    wentLive = null;
    wentLiveMerged = null;
  });

  // The entry's public URL from live-url-derive.js, or null. Only an http(s)
  // URL may reach an href.
  function liveUrl() {
    try {
      var c = window.LiveURL && typeof window.LiveURL.compute === "function" ? window.LiveURL.compute() : null;
      return c && typeof c.url === "string" && /^https?:\/\//.test(c.url) ? c.url : null;
    } catch (e) {
      return null;
    }
  }

  function span(id, css) {
    var el = document.createElement("span");
    if (id) el.id = id;
    el.style.cssText = css;
    return el;
  }

  function createBar() {
    var el = document.createElement("div");
    el.id = BAR_ID;
    el.setAttribute("role", "status");
    // Deployment/UI chrome, not content: the visual-regression text check
    // strips [data-visreg-ignore] nodes before diffing, and this bar's
    // presence depends on the entry's workflow state rather than on
    // anything a page render should be compared on.
    el.setAttribute("data-visreg-ignore", "");
    el.style.cssText =
      [
        // NO position:fixed. This bar is in normal flow so it can never
        // paint over the controls it describes — see the PLACEMENT block
        // above, and the lint in e2e/admin-329-shims.test.js.
        "box-sizing:border-box",
        "width:100%",
        "display:flex",
        "flex-wrap:wrap",
        "align-items:center",
        "gap:0.5rem 0.75rem",
        "padding:0.5rem 1rem",
        "min-height:" + ROW_MIN_HEIGHT,
        "font-family:var(--cms-ui-font);font-size:var(--cms-ui-text-sm);line-height:1.45;font-weight:600",
      ].join(";") + ";";

    el.appendChild(
      span(
        BADGE_ID,
        "display:inline-block;padding:0.1rem 0.5rem;border-radius:999px;" +
          "background:rgba(255,255,255,0.7);font-weight:700;white-space:nowrap;",
      ),
    );
    el.appendChild(span(TEXT_ID, "font-weight:500;flex:1 1 16rem;min-width:12rem;max-width:80ch;"));
    el.appendChild(span(MODIFIERS_ID, "font-weight:600;opacity:0.85;white-space:nowrap;"));
    // publish-button.js owns everything inside this slot.
    el.appendChild(
      span(ACTIONS_ID, "display:flex;flex-wrap:wrap;align-items:center;gap:0.5rem;"),
    );
    return el;
  }

  // Compare before writing — an unconditional textContent assignment feeds
  // this shim's own MutationObserver. See the header.
  function setText(el, text) {
    if (!el) return;
    if (el.textContent !== text) el.textContent = text;
  }

  function setStyle(el, prop, value) {
    if (!el) return;
    if (el.style.getPropertyValue(prop) !== value) el.style.setProperty(prop, value);
  }

  // The detail sentence, with at most one phrase linked to a workflow run
  // (entry-status-model.js's `detailLink`, which only ever carries a
  // github.com URL). Same compare-before-write rule as setText(): the nodes
  // are rebuilt only when the sentence or the link changes, and the link is
  // built from text nodes, never markup — the phrase can hold a check name.
  var DETAIL_SIG_ATTR = "data-detail-sig";

  // A link is either an address ({text, href}, opened in a new tab) or an
  // in-page action ({text, action: "focus-published"}, #1177): the bar's
  // mention of "Show on site" scrolls to that switch and focuses it.
  function linkTarget(link) {
    if (!link || !link.text) return "";
    if (link.href) return link.href;
    if (link.action === "focus-published") return "#" + link.action;
    return "";
  }

  function setDetail(el, text, link) {
    if (!el) return;
    var target = linkTarget(link);
    var at = target ? text.indexOf(link.text) : -1;
    var sig = at === -1 ? text : text + "\n" + target;
    if (el.getAttribute(DETAIL_SIG_ATTR) === sig) return;
    el.setAttribute(DETAIL_SIG_ATTR, sig);
    if (at === -1) {
      while (el.firstChild) el.removeChild(el.firstChild);
      setText(el, text);
      return;
    }
    while (el.firstChild) el.removeChild(el.firstChild);
    var a = document.createElement("a");
    a.setAttribute("href", target);
    if (link.href) {
      // A new tab: following it must not unload the editor.
      a.setAttribute("target", "_blank");
      a.setAttribute("rel", "noopener noreferrer");
    } else {
      // The href is a placeholder; a click must not change Decap's hash route.
      a.setAttribute("data-cms-focus-switch", "");
      a.addEventListener("click", function (e) {
        e.preventDefault();
        var api = window.CMSSwitchState;
        if (api && typeof api.focusPublished === "function") api.focusPublished();
      });
    }
    a.style.cssText = "color:inherit;font-weight:600;text-decoration:underline;";
    a.textContent = link.text;
    if (at > 0) el.appendChild(document.createTextNode(text.slice(0, at)));
    el.appendChild(a);
    var rest = text.slice(at + link.text.length);
    if (rest) el.appendChild(document.createTextNode(rest));
  }

  function render() {
    if (!document.body) return;
    syncSavedStatus();
    var view = currentView();
    var existing = document.getElementById(BAR_ID);
    var toolbar = q(TOOLBAR);
    if (!toolbar || !toolbar.parentElement) {
      // No editor toolbar on this route (collection list, login, the
      // workflow board). Nothing to annotate.
      if (existing) existing.remove();
      return;
    }

    var el = existing;
    if (!el || !el.isConnected || el.parentElement !== toolbar.parentElement) {
      // React rebuilt the editor and dropped (or re-parented) the bar.
      if (el) el.remove();
      el = createBar();
      toolbar.parentElement.insertBefore(el, toolbar.nextSibling);
    }

    // The phone toolbar can wrap, resize, or gain a deploy pill. Measure its
    // current height on every sync instead of assuming a fixed row count.
    // Compare before writing: this style change also wakes our observer.
    if (typeof toolbar.getBoundingClientRect === "function") {
      var toolbarHeight = toolbar.getBoundingClientRect().height;
      if (typeof toolbarHeight === "number" && isFinite(toolbarHeight) && toolbarHeight >= 0) {
        setStyle(el, "--cms-editor-toolbar-height", toolbarHeight + "px");
      }
    }

    // An unknown state may still become Draft; reserve its row until facts
    // settle. A confirmed Live entry with no action collapses it below.
    if (!view) view = { state: "idle", label: "", detail: "", modifiers: [] };
    var tone = TONE[view.state] || TONE.draft;
    setStyle(el, "background", tone.bg);
    setStyle(el, "color", tone.fg);
    // An idle row is invisible — unless publish-button.js has put a control in
    // its slot, which must never be hidden with the row.
    var slotEl = document.getElementById(ACTIONS_ID);
    var idleEmpty = view.state === "idle" && !(slotEl && slotEl.firstChild);
    var collapsed = idleEmpty && view.settledLive && !onNewEntryRoute();
    setStyle(el, "min-height", collapsed ? "0px" : ROW_MIN_HEIGHT);
    setStyle(el, "height", collapsed ? "0px" : "auto");
    setStyle(el, "padding", collapsed ? "0px" : "0.5rem 1rem");
    setStyle(el, "overflow", collapsed ? "hidden" : "visible");
    setStyle(el, "border-bottom", collapsed ? "0px solid transparent" : "1px solid " + tone.rule);
    setStyle(el, "visibility", idleEmpty ? "hidden" : "visible");

    var badge = document.getElementById(BADGE_ID);
    setText(badge, view.label);
    // Keep the badge node stable for saved-state transitions, but do not
    // render an empty pill beside Decap's native UNSAVED CHANGES status.
    // setStyle compares before writing so the observer cannot feed itself.
    setStyle(badge, "display", view.label ? "inline-block" : "none");
    var text = document.getElementById(TEXT_ID);
    setDetail(text, view.detail, view.detailLink);
    // An empty sentence gives its flex room back to the confirmation.
    setStyle(text, "display", view.detail ? "" : "none");
    setText(document.getElementById(MODIFIERS_ID), view.modifiers.join(" · "));

    if (el.getAttribute("data-state") !== view.state) el.setAttribute("data-state", view.state);
  }

  // Coalesce observer passes to one per frame (the one-door-publish.js
  // idiom): each render() queries the DOM and measures the toolbar, which
  // forced a layout on every keystroke when run per mutation.
  var pending = false;
  function run() {
    if (!pending) return;
    pending = false;
    render();
  }
  function schedule() {
    if (pending) return;
    pending = true;
    // A background tab fires no animation frame (#644), so there the next
    // task runs the pass, and a tab hidden with a frame pending runs it now.
    if (document.hidden) setTimeout(run, 0);
    else if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
    else setTimeout(run, 16);
  }
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) run();
  });

  try {
    new MutationObserver(schedule).observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
    });
  } catch (e) {
    /* MutationObserver unavailable — the interval re-sync below still runs */
  }

  // REQUIRED re-sync, not belt-and-braces — see the block comment above.
  setInterval(render, SYNC_INTERVAL_MS);
  window.addEventListener("resize", render);

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", render);
  } else {
    render();
  }
})();

/*
 * admin/publish-progress.js — the facts behind "is this on the website?".
 *
 * ── The defect this closes (docs/PUBLISHING-UX.md §2.4) ────────────────
 * After "Publish now" an editor's complete feedback is:
 *
 *   1. a toast from publish-via-auto-merge.js, removed after 14 s;
 *   2. Decap's own red "failed to publish" error, which is WRONG — the
 *      shim hands Decap a deliberate 422 so it never deletes the head ref;
 *   3. then nothing at all, for five to fifteen minutes;
 *   4. and only THEN deploy-status-pill.js has something to show, because
 *      it polls GitHub Deployments and deploy-production registers one
 *      only AFTER the merge.
 *
 * So the longest phase of the most consequential action in the product —
 * the required checks — has no signal whatsoever, and the one signal it
 * does have says the opposite of the truth.
 *
 * This module is the missing half: it polls the ENTRY'S OWN PULL REQUEST,
 * which exists from the moment of Save, and reports the whole window. It
 * gathers facts only; the words are entry-status-model.js's job and the
 * rendering is publish-step-hint.js's, so a single derivation feeds every
 * surface and they cannot drift (§2.9).
 *
 * ── Public DOM + public REST only ──────────────────────────────────────
 * The house rule for everything in theme/admin/: no window.CMS internals,
 * no Decap Redux store. The entry is identified from `location.hash`, which
 * is Decap's own public route, and the PR from the `cms/<collection>/<slug>`
 * branch convention that publish-via-auto-merge.js creates and
 * posts-list-enhance.js already queries. Auth is the editor's own Decap
 * token out of localStorage — the same one deploy-status-pill.js uses. No
 * CMS_E2E_PAT, no second credential.
 *
 * ── The facts, and where each comes from ───────────────────────────────
 *   hasOpenPr         an open PR whose head ref is cms/<collection>/<slug>
 *   armed             cms/ready or decap-cms/pending_publish on that PR, or
 *                     native auto_merge already enabled
 *   merged            the PR merged; the deploy is the only step left
 *   checksFailed      any check run on the BRANCH TIP (git ref, not the
 *                     PR list's lagging head.sha — adamdaniel.ai#3857)
 *                     concluded failure /
 *                     timed_out / cancelled  (cancelled counts: a cancelled
 *                     REQUIRED context blocks the merge and nothing
 *                     overrides it — docs/CI-INVARIANTS.md, #1815/#285/#289)
 *   awaitingReviewGate a workflow run on the head sha is `waiting`, which is
 *                     exactly and only GitHub's state for a run parked on a
 *                     manual environment approval — the regression-review
 *                     gate of §2.7, the failure mode that presents to an
 *                     editor as "pressed Publish, nothing happened, forever"
 *   previewOnly       the PR's base is NOT the repo's default branch — i.e.
 *                     this admin is a PR-preview deploy, whose config.yml
 *                     scripts/patch-preview-config.sh rewrote to the preview
 *                     branch. Both signals come free out of the /pulls LIST
 *                     response, so this costs no extra request: the
 *                     `cms/preview-only` label cms-editorial-workflow.yml
 *                     applies, OR base.ref !== base.repo.default_branch. The
 *                     label alone would be racy (it is applied a few seconds
 *                     after `opened`); the branch compare alone would miss a
 *                     site whose default branch is not what the ruleset
 *                     protects. Neither hardcodes `main`.
 *   settledSince      ms epoch at which this PR FIRST looked settled-but-
 *                     unmerged, or null. See "The stall" below.
 *   checksUrl         the workflow run behind a failed check, else behind the
 *                     running ones, or null. Free out of the check-runs read
 *                     this tick already makes. See checksUrlFor().
 *   published         the `published:` value the PR commits, when its diff
 *                     shows that line (changed, or as context); otherwise
 *                     absent, and the editor surfaces fill it from the saved
 *                     toggle (entry-status-model.js's withSavedToggle()).
 *   publishedBefore   the value the PR REPLACES (a `-published:` line), or
 *                     null. `true` here with `published: false` is a take-down
 *                     (#636). See "What the PR changes" below.
 *   entryIsNew        true when the PR only ADDS the entry's text file, false
 *                     when it modifies one that already exists, else null.
 *   armedAt           ms epoch at which the PR was armed (its arming label
 *                     added, or native auto-merge enabled), or null. Read from
 *                     the PR's issue events, once per change of the PR. See
 *                     "Publishing a draft whose checks already ran" below.
 *   checksStartedAt   after a merge, the oldest `started_at` among the check
 *                     runs on the merged PR's head, or null: the start of the
 *                     whole trip, so the model's countdown never goes back
 *                     up when its clock switches to the merge (#643).
 *
 * ── What the PR changes (#636) ─────────────────────────────────────────
 * Without these three facts every surface worded a publish as "put this on
 * the site", including one that saves a `published: false` entry (stays
 * hidden) and one that switches a live post off (takes it down). They come
 * from the PR's own file list, `/pulls/<n>/files`, whose `patch` carries the
 * front matter's `published:` line whenever it changed — and switching an
 * entry from `published: true` to `false` always changes it. Only text files
 * are read (an image upload has no front matter), and only an exact
 * `published: true|false` line counts; an entry whose live version had no
 * `published:` key at all reads as `publishedBefore: null`, which words the
 * publish as "stays hidden" — true of a take-down too, where the reverse
 * guess would tell an editor a never-shown entry is on the site.
 * The read is cached per PR and head sha, so it costs one request per save,
 * not one per tick; a failed read is not cached and reports nothing, which
 * the model words as an ordinary publish (never as a take-down).
 *
 * ── The stall: an armed publish with nothing left to wait for (#371) ────
 * `armed` says the PR is queued to merge itself. Nothing said whether that
 * queue ever moves, so every failure of the merge machinery presented as
 * "Going live…" FOREVER — honest about what it knew and, after ten minutes,
 * indistinguishable from a lie. Measured instance: jodidaniel.com#233, armed
 * at 22:05, every check green by 22:06, still open and unmerged twenty
 * minutes later when a human merged it by hand.
 *
 * The signal is POSITIVE and needs no timer and no threshold guess: a PR that
 * is armed, has at least one check run, has NO incomplete check run, nothing
 * red, no conflict and no review-gate park has NOTHING LEFT TO WAIT FOR — so
 * if it is still open, the merge is not coming on its own. That is a fact
 * about the PR, not an elapsed-time heuristic.
 *
 * One timestamp is still recorded rather than reporting the stall instantly,
 * because there is a legitimate seconds-wide window in which it holds: native
 * auto-merge fires a moment AFTER the last check completes. `settledSince`
 * is when the condition first held CONTINUOUSLY (reset on any change of PR or
 * head sha, and on the condition lapsing); entry-status-model.js applies the
 * grace period, so the threshold lives in the pure, unit-tested module and
 * this one stays a fact-gatherer.
 *
 * `startedAt` for the ETA is the OLDEST `started_at` among ALL the check
 * runs on the tip — deliberately not "when this tab noticed", so a
 * reload mid-flight does not restart the estimate, and not the label's own
 * timestamp, which would cost an extra timeline request per tick.
 *
 * ── Publishing a draft whose checks already ran ──────────────────────
 * A draft saved a while ago has a full set of finished checks on its tip
 * before anyone presses Publish. Measured on jodidaniel.com#651
 * (2026-12-04): saved 16:53, every check green by 17:00, Publish pressed
 * 17:29:53. The first read after the press saw an armed PR whose checks
 * started 36 minutes earlier, so the bar read "Going live… (taking a little
 * longer than usual)" at once, and "All N automatic safety checks passed"
 * before the checks the arming label itself starts (17:30:00) turned up and
 * read "1 of N checks to finish".
 *
 * Both now key on `armedAt`. The clock starts at the LATER of the arm and the
 * first check, so the estimate starts at the press, not at the save. And while
 * no check run has started since the arm, the publish's own checks have not
 * started: `checks.total` is reported as 0, which words as "waiting for the
 * automatic safety checks to start", never as a pass the editor then sees
 * undone. The stall timer (`settledSince`) ignores this: a publish whose
 * checks never start still turns into a stall after the grace period. With
 * `armedAt` unknown (the events read failed) both behave as before. After
 * the merge `checksStartedAt` takes the same rule, from the merged PR's own
 * events (read once per merge): the merged head's checks are the draft's old
 * ones, since arming pushes no commit, so without it the bar flipped to
 * "longer than usual" at the merge.
 *
 * The arm time is the latest `labeled` event for an arming label the PR
 * carries now (publish-button.js removes `cms/ready` before re-adding it, so
 * the latest is this publish's), else, for a PR armed only by native
 * auto-merge, the latest `auto_*_enabled` event. Never the auto-merge event
 * when a label is present: auto-merge-when-ready enables it AFTER its own
 * checks start (jodidaniel.com#651: label 17:29:53, checks 17:30:00, auto-merge
 * 17:30:06), so it would hide the checks the arm started. The read is cached
 * per PR and `updated_at`, which a label change moves, so it costs one
 * request per arm, not one per tick. Events come oldest first, 100 per page;
 * a CMS PR has a couple of dozen, so the first page is read and no more.
 *
 * ── Budget ─────────────────────────────────────────────────────────────
 * At most five GitHub requests per 30 s tick (open PR: pulls, branch ref,
 * check-runs, pull, workflow runs, plus the issue events once per change of
 * an armed PR; no open PR: pulls, merged pulls,
 * deployments, deployment statuses), and only while the tab is VISIBLE and
 * the route is an entry route. That is ~600/hour against an authenticated
 * 5000/hour budget, alongside deploy-status-pill.js's own ~480. Inside the
 * merge watch, the merged head's check runs and a preview branch's PR number
 * cost one request each, once per merge: both are remembered, as neither
 * changes after the merge. The PR's file list (see "What the PR changes") is
 * read once per PR and head sha on top of that, so it adds one request per
 * save rather than one per tick.
 *
 * ── After the merge (adamdaniel.ai#3857) ──────────────────────────────
 * Once the PR merges it is no longer open, and deploy-production registers
 * its deployment a few seconds later. In that window the newest production
 * deployment is the PREVIOUS one, state `success`, so the entry read as Live
 * and the bar — which hides a plain Live — vanished mid-publish. The entry's
 * own most recent merged PR is now read on this path, and "going live" holds
 * until a production deployment covering the merge has succeeded.
 *
 * Only a merge into the default branch goes to production. A merge into a
 * feature branch reaches that branch and its preview, not the live site, so
 * for MERGE_WATCH_MS that path reports the merge as in flight to the preview
 * (`merged` + `previewOnly` with the merge's base) and never reads the
 * production deployment: "Going live… on <apex>" for it was false (#532).
 * It reads the PREVIEW's deployment instead (#643): deploy-preview.yml
 * registers one per push to the preview PR, in the environment
 * `preview-pr-<N>`, where N is the open PR whose head is the merge's base.
 * One covering the merge (as for production) that succeeded means the merge
 * is on the preview, and the entry reads Live there. Before #643 nothing read
 * it, so "Going live…" held for the whole watch, long after the preview had
 * the change. After the window the merge is ignored, as an old
 * default-branch merge is.
 *
 * Which branch the merge went into, in order (mergeIsPreview()):
 *   - a KNOWN base equal to the repo's default branch is production, even
 *     with the `cms/preview-only` label: GitHub retargets a PR to main when
 *     its feature branch merges and is deleted, and the label stays;
 *   - a known base that is not the default branch is a preview;
 *   - otherwise (base or default branch unknown) it is treated as a preview
 *     with no named branch, labeled or not. That understates ("not on the
 *     live site yet") rather than claiming the live site without evidence.
 *
 * A hidden tab polls nothing: an admin left open in a background tab
 * overnight must not spend the editor's rate limit on an entry nobody is
 * looking at. A refresh() the editor asked for is not a background poll,
 * though: publish-button.js calls it after a Publish press, and an editor who
 * pressed Publish and switched to the Live Preview tab before the PR was
 * found used to get "could not be published right now" with no Publish
 * control on screen, because every re-read it asked for was skipped (#644).
 * So refresh() reads whether the tab is hidden or not; only the timer and
 * event ticks honor the guard.
 *
 * Every fetch degrades to "no facts" rather than throwing — a rate limit, a
 * revoked token or an offline laptop leaves the surfaces showing their last
 * known state, never a page error.
 *
 * ── Why every read says `cache: "no-cache"` (#386) ────────────────────
 * GitHub REST responses carry `Cache-Control: private, max-age=60`, and a
 * browser fetch() honours it: for 60 s after any GET the same URL is
 * answered from Chromium's HTTP cache without touching the network. For a
 * poller that is fatal — every refresh() inside that minute returned the
 * snapshot from BEFORE the label it was polling for landed, so the bar sat
 * on "Publish" for a full minute after the PR was armed (measured:
 * adamdaniel.ai host-loop run 33580693718, every /pulls read for 58 s
 * answered in 1 ms). `no-cache` still lets the browser revalidate with
 * If-None-Match, and a 304 does not count against the rate limit, so the
 * budget above is unchanged. e2e/admin-github-fetch-cache.test.js holds
 * the line for every shim.
 */
(function () {
  "use strict";

  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (window.__publishProgressInstalled) return;
  window.__publishProgressInstalled = true;

  var REPO = window.CMS_REPO;
  var API = "https://api.github.com/repos/" + REPO;
  var POLL_MS = 30 * 1000;
  // Labels that mean "this PR is queued to merge itself". Both are real
  // arming signals on this platform: publish-via-auto-merge.js writes
  // `cms/ready`, and Decap's own Status→Ready writes
  // `decap-cms/pending_publish` — the same auto-merge-when-ready job fires
  // on either (§2.2). one-door-publish.js hides the second route on the
  // production shell, but a PR armed that way BEFORE the shim shipped is
  // still in flight and must still read as in flight.
  var ARMED_LABELS = ["cms/ready", "decap-cms/pending_publish"];
  var FAILED_CONCLUSIONS = ["failure", "timed_out", "cancelled", "action_required", "stale"];
  // Applied by cms-editorial-workflow.yml's "Apply draft label on new PR" step
  // to every CMS PR whose base is not `main`.
  var PREVIEW_ONLY_LABEL = "cms/preview-only";
  // How long after a merge a production deploy that has not picked it up
  // still reads as "on its way" rather than as the older reading (Live).
  // Deploys start within seconds of a merge and take under a minute
  // (measured: adamdaniel.ai#3857 merged 13:40:14, deploy 13:40:14–13:40:46),
  // so 30 minutes only ever expires on a deploy chain that is broken.
  var MERGE_WATCH_MS = 30 * 60 * 1000;

  // When the settled-but-unmerged condition first held, and for which
  // <pr>:<sha>. Any change of either resets it, so a re-save (Decap
  // force-pushes the same branch) starts the clock over rather than
  // inheriting a stall reading from the previous head.
  var settled = { key: null, since: null };

  function noteSettled(key, isSettled, now) {
    if (!isSettled) {
      settled = { key: null, since: null };
      return null;
    }
    if (settled.key !== key) settled = { key: key, since: now };
    return settled.since;
  }

  var listeners = [];
  var state = { ready: false, facts: null, prNumber: null, prUrl: null, entry: null };

  function getToken() {
    try {
      var raw = localStorage.getItem("decap-cms-user");
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      return parsed && parsed.token ? parsed.token : null;
    } catch (e) {
      return null;
    }
  }

  function headers(token) {
    return {
      Authorization: "token " + token,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    };
  }

  // Every call site treats null as "no facts this tick" and keeps the last
  // render. Never throws.
  async function getJson(url, token, label) {
    try {
      var res = await fetch(url, { headers: headers(token), cache: "no-cache" });
      if (!res.ok) {
        console.info("[publish-progress] " + label + " HTTP " + res.status + " — skipping tick.");
        return null;
      }
      return await res.json();
    } catch (err) {
      console.info(
        "[publish-progress] " + label + " unavailable: " +
          (err && err.message ? err.message : String(err)),
      );
      return null;
    }
  }

  // ── Route → entry ─────────────────────────────────────────────────────
  // Decap's own hash routes. `#/collections/<name>/entries/<slug>` is an
  // existing entry; `/new` has no branch yet and no PR, so it is not an
  // entry for this module's purposes.
  function currentEntry() {
    var hash = location.hash || "";
    var m = /#\/collections\/([^/]+)\/entries\/([^/?]+)/.exec(hash);
    if (!m) return null;
    return { collection: decodeURIComponent(m[1]), slug: decodeURIComponent(m[2]) };
  }

  // Decap's editorial-workflow branch for an entry is
  // `cms/<contentKey>` where contentKey is `<collection>/<slug>` — the
  // convention publish-via-auto-merge.js's delete-recovery also writes.
  function branchFor(entry) {
    return "cms/" + entry.collection + "/" + entry.slug;
  }

  function matchesEntry(ref, entry) {
    if (!ref) return false;
    var want = branchFor(entry);
    if (ref === want) return true;
    // Lenient tail match: Decap sanitizes some slugs on the way into a
    // branch name, so an exact compare alone would silently report "no PR"
    // (which renders as Live) for an entry that has one. Erring toward
    // matching is the safe direction here — the wrong answer in the other
    // direction tells an editor a draft is already on the website. Only on
    // a `/` boundary, though: `cms/posts/big-a-post` is ANOTHER entry's
    // branch, not `a-post`'s. gather() prefers an exact match, and
    // publish-button.js never arms a tail match (`prExact`).
    return ref.indexOf("cms/" + entry.collection + "/") === 0 && ref.slice(-(entry.slug.length + 1)) === "/" + entry.slug;
  }

  // A branch name as a URL path: each `/`-separated segment encoded on its
  // own, so `cms/posts/<slug>` stays three path segments rather than one
  // `%2F` blob the git refs endpoint does not resolve.
  function refPath(ref) {
    return String(ref || "")
      .split("/")
      .map(encodeURIComponent)
      .join("/");
  }

  // ── The run behind the sentence ───────────────────────────────────────
  // Where the bar links "did not pass" / "waiting for one last check".
  // A failed check wins: that is the run somebody has to open. Otherwise the
  // running checks — one workflow run's page when they all belong to one,
  // else the PR's Checks tab, which lists them all. For an Actions check,
  // `details_url` is the job inside its workflow run; `html_url` (always on
  // github.com) is the fallback for a check some other app wrote.
  // entry-status-model.js re-checks the origin before anything reaches an href.
  var GITHUB_URL = /^https:\/\/github\.com\//;
  var WORKFLOW_RUN_URL = /^(https:\/\/github\.com\/[^/]+\/[^/]+\/actions\/runs\/\d+)(?:\/|$)/;

  function runLink(r) {
    if (r && GITHUB_URL.test(r.details_url || "")) return r.details_url;
    if (r && GITHUB_URL.test(r.html_url || "")) return r.html_url;
    return null;
  }

  function checksUrlFor(pr, failedRuns, incomplete) {
    if (failedRuns.length) return runLink(failedRuns[0]);
    if (!incomplete.length) return null;
    if (incomplete.length === 1) return runLink(incomplete[0]);
    var runUrls = incomplete.map(function (r) {
      var m = WORKFLOW_RUN_URL.exec(r.details_url || "");
      return m ? m[1] : null;
    });
    var one = runUrls.every(function (u) {
      return u && u === runUrls[0];
    });
    if (one) return runUrls[0];
    return pr.html_url ? pr.html_url + "/checks" : null;
  }

  // ── What the PR changes (#636) ────────────────────────────────────────
  // See the header. Pure over GitHub's `/pulls/<n>/files` list, so a test can
  // feed it canned files.
  var TEXT_FILE = /\.(md|markdown|mdx|html?|ya?ml|json|toml)$/i;
  var PUBLISHED_LINE = /^([-+ ])published:[ \t]*(true|false)[ \t]*$/;
  var NO_CHANGE = { published: null, publishedBefore: null, entryIsNew: null };

  function readEntryChange(files) {
    var out = { published: null, publishedBefore: null, entryIsNew: null };
    (Array.isArray(files) ? files : []).forEach(function (file) {
      if (!file || typeof file.filename !== "string" || !TEXT_FILE.test(file.filename)) return;
      if (file.status === "added") {
        if (out.entryIsNew === null) out.entryIsNew = true;
      } else if (file.status !== "removed") {
        out.entryIsNew = false;
      }
      if (typeof file.patch !== "string") return;
      file.patch.split("\n").forEach(function (line) {
        var m = PUBLISHED_LINE.exec(line.replace(/\r$/, ""));
        if (!m) return;
        var value = m[2] === "true";
        if (m[1] !== "+" && out.publishedBefore === null) out.publishedBefore = value;
        if (m[1] !== "-" && out.published === null) out.published = value;
      });
    });
    return out;
  }

  var entryChangeCache = { key: null, value: NO_CHANGE };

  async function entryChange(token, prNumber, sha) {
    if (!prNumber) return NO_CHANGE;
    var key = prNumber + ":" + (sha || "");
    if (entryChangeCache.key === key) return entryChangeCache.value;
    var files = await getJson(API + "/pulls/" + prNumber + "/files?per_page=100", token, "pull files");
    if (!Array.isArray(files)) return NO_CHANGE; // not cached: the next tick retries
    entryChangeCache = { key: key, value: readEntryChange(files) };
    return entryChangeCache.value;
  }

  // Copies the change onto a facts object. `published` is set only when the
  // diff showed it, so the editor surfaces can fill it from the saved toggle.
  function withChange(facts, change) {
    if (typeof change.published === "boolean") facts.published = change.published;
    facts.publishedBefore = change.publishedBefore;
    facts.entryIsNew = change.entryIsNew;
    return facts;
  }

  // ── When the PR was armed ─────────────────────────────────────────────
  // See "Publishing a draft whose checks already ran" in the header. Pure
  // over GitHub's `/issues/<n>/events` list, so a test can feed it events.
  var AUTO_MERGE_EVENTS = ["auto_merge_enabled", "auto_squash_enabled", "auto_rebase_enabled"];

  function readArmedAt(events, labels) {
    var armingLabels = ARMED_LABELS.filter(function (name) {
      return labels.indexOf(name) !== -1;
    });
    var latest = null;
    (Array.isArray(events) ? events : []).forEach(function (e) {
      if (!e) return;
      var hit = armingLabels.length
        ? e.event === "labeled" && e.label && armingLabels.indexOf(e.label.name) !== -1
        : AUTO_MERGE_EVENTS.indexOf(e.event) !== -1;
      if (!hit) return;
      var t = Date.parse(e.created_at || "");
      if (!isNaN(t) && (latest === null || t > latest)) latest = t;
    });
    return latest;
  }

  var armedAtCache = { key: null, value: null };

  async function armedAtFor(token, pr, labels) {
    var key = pr.number + ":" + (pr.updated_at || "");
    if (armedAtCache.key === key) return armedAtCache.value;
    var events = await getJson(API + "/issues/" + pr.number + "/events?per_page=100", token, "pull events");
    if (!Array.isArray(events)) return null; // not cached: the next tick retries
    armedAtCache = { key: key, value: readArmedAt(events, labels) };
    return armedAtCache.value;
  }

  // ── Fact gathering ────────────────────────────────────────────────────
  async function gather(token, entry) {
    var prs = await getJson(API + "/pulls?state=open&per_page=100", token, "open pulls");
    if (prs === null) return null;

    var matching = (Array.isArray(prs) ? prs : []).filter(function (p) {
      return matchesEntry(p.head && p.head.ref, entry);
    });
    var pr =
      matching.filter(function (p) {
        return p.head.ref === branchFor(entry);
      })[0] || matching[0];

    if (!pr) {
      // No open PR. Either it merged and is deploying (or about to), or it is
      // live, or it was never saved as a draft. See "After the merge" in the
      // header for why the entry's own merged PR is read here.
      var merge = await recentMerge(token, entry);
      var now = Date.now();
      var watching = Boolean(merge) && now - merge.mergedAt < MERGE_WATCH_MS;
      var checksStartedAt = watching ? await checksStartFor(token, merge.headSha) : null;
      // The same press-not-save rule after the merge: a draft whose checks
      // ran long before Publish must not flip to "longer than usual" the
      // moment it merges (see "Publishing a draft whose checks already ran").
      var mergeArmedAt = watching ? await mergeArmedAtFor(token, merge) : null;
      if (mergeArmedAt !== null && (checksStartedAt === null || checksStartedAt < mergeArmedAt)) {
        checksStartedAt = mergeArmedAt;
      }
      // What that merge did (#636): a take-down in flight is "Taking down…",
      // not "Going live…". Only inside the watch window, where it is news.
      var mergedChange = watching ? await entryChange(token, merge.number, merge.sha) : NO_CHANGE;
      if (watching && merge.previewOnly) {
        // Merged into a feature branch: on its way to that branch's preview,
        // and the live site only when the branch gets there, so production's
        // deployment says nothing about it; the preview's does (see "After
        // the merge").
        var preview = await previewDeployment(token, merge.baseRef);
        var previewState =
          preview && (preview.sha === merge.sha || preview.createdAt >= merge.mergedAt) ? preview.state : null;
        var previewSettled = previewState === "success" || previewState === "failure" || previewState === "error";
        return {
          facts: withChange({
            hasOpenPr: false,
            armed: false,
            merged: !previewSettled,
            checksFailed: false,
            mergeConflict: false,
            awaitingReviewGate: false,
            deployState: previewState,
            waitingOn: null,
            startedAt: previewSettled ? null : merge.mergedAt,
            checksStartedAt: previewSettled ? null : checksStartedAt,
            previewOnly: true,
            baseRef: merge.baseRef,
            settledSince: noteSettled(null, false, now),
            checksUrl: null,
          }, mergedChange),
          prNumber: null,
          prUrl: null,
        };
      }
      var dep = await latestProductionDeployment(token);
      var depState = dep ? dep.state : null;
      var deploying = depState === "in_progress" || depState === "queued" || depState === "pending";
      // A deploy in flight is THIS entry's only when the entry's own merge is
      // inside the watch, or when that could not be read (`undefined`). An
      // entry with no recent merge is already on the site: another entry's
      // deploy says nothing about it, and reading it as one put "Going live…
      // about 1 minute left" on every entry an editor opened while anything
      // else was deploying (jodidaniel.com, 2026-12-04: an event untouched
      // since the day before, opened during two other entries' deletes).
      if (deploying && merge !== undefined && !watching) {
        deploying = false;
        depState = null;
      }
      var startedAt = dep && deploying ? dep.createdAt : null;
      var inFlight = Boolean(deploying);
      var fromMerge = false;
      if (watching && !merge.previewOnly) {
        // A deployment covers the merge if it IS the merge commit, or was
        // created after it (deploys run per push to the default branch, in
        // order, so a later one carries this commit too).
        var covers = dep && (dep.sha === merge.sha || dep.createdAt >= merge.mergedAt);
        if (!covers) {
          // Merged, and production has not started on it yet: the bar used
          // to read the PREVIOUS deploy's `success` here and go blank.
          inFlight = true;
          depState = "pending";
          startedAt = merge.mergedAt;
          fromMerge = true;
        } else if (deploying) {
          startedAt = merge.mergedAt;
          fromMerge = true;
        }
      }
      return {
        facts: withChange({
          hasOpenPr: false,
          armed: false,
          merged: inFlight,
          checksFailed: false,
          mergeConflict: false,
          awaitingReviewGate: false,
          deployState: depState,
          waitingOn: null,
          startedAt: inFlight ? startedAt : null,
          checksStartedAt: fromMerge ? checksStartedAt : null,
          previewOnly: false,
          baseRef: null,
          settledSince: noteSettled(null, false, now),
          checksUrl: null,
        }, mergedChange),
        prNumber: null,
        prUrl: null,
      };
    }

    var labels = (pr.labels || []).map(function (l) {
      return typeof l === "string" ? l : l.name;
    });
    var armed =
      Boolean(pr.auto_merge) ||
      ARMED_LABELS.some(function (name) {
        return labels.indexOf(name) !== -1;
      });

    // Free out of the list response — `base.repo` is a full repository
    // object, so `default_branch` costs nothing. OR-ing the two signals errs
    // toward "this is a preview", which is the safe direction: the wrong
    // answer the other way tells an editor on a preview that their change is
    // going to the live website.
    var baseRef = (pr.base && pr.base.ref) || null;
    var defaultBranch = (pr.base && pr.base.repo && pr.base.repo.default_branch) || null;
    var previewOnly =
      labels.indexOf(PREVIEW_ONLY_LABEL) !== -1 ||
      Boolean(baseRef && defaultBranch && baseRef !== defaultBranch);

    // The commit whose checks decide the verdict is the BRANCH TIP, read off
    // the git ref — not `pr.head.sha`. GitHub updates a PR's head sha
    // asynchronously after a push while the ref moves at once, so right after
    // Save → Publish the list still names the PREVIOUS commit, whose checks may
    // have failed: adamdaniel.ai#3857 read eb9ffb8's failures for over a minute
    // after 60716fc landed and told the editor "a safety check did not pass"
    // for a publish that was under way. A failed ref read falls back to the
    // list's sha, which is exactly the behavior before this read existed.
    var tip = await getJson(API + "/git/ref/heads/" + refPath(pr.head && pr.head.ref), token, "branch ref");
    var sha = (tip && tip.object && tip.object.sha) || (pr.head && pr.head.sha);
    var checks = sha ? await getJson(API + "/commits/" + sha + "/check-runs?per_page=100", token, "check-runs") : null;
    var runs = checks && Array.isArray(checks.check_runs) ? checks.check_runs : [];

    var failedRuns = runs.filter(function (r) {
      return r.status === "completed" && FAILED_CONCLUSIONS.indexOf(r.conclusion) !== -1;
    });
    var failed = failedRuns.length > 0;

    var incomplete = runs.filter(function (r) {
      return r.status !== "completed";
    });
    // The ETA clock starts at the FIRST check to start, completed ones
    // included: that is when this commit's run of checks began, and it does
    // not jump later each time an early check finishes.
    var startedAt = null;
    var latestStart = null;
    runs.forEach(function (r) {
      var t = Date.parse(r.started_at || "");
      if (!isNaN(t) && (startedAt === null || t < startedAt)) startedAt = t;
      if (!isNaN(t) && (latestStart === null || t > latestStart)) latestStart = t;
    });

    // See "Publishing a draft whose checks already ran" in the header.
    var armedAt = armed ? await armedAtFor(token, pr, labels) : null;
    var checksBeforeArm = false;
    if (armedAt !== null) {
      if (startedAt === null || startedAt < armedAt) startedAt = armedAt;
      checksBeforeArm =
        runs.length > 0 && incomplete.length === 0 && (latestStart === null || latestStart < armedAt);
    }

    // One entry per WORKFLOW, not per job: "e2e / project (chromium-laptop)"
    // and its thirteen siblings are one check to an editor. The key is the caller job
    // id before " / "; entry-status-model.js turns it into words (#3857).
    var groups = [];
    var pendingGroups = [];
    runs.forEach(function (r) {
      var key = String(r.name || "").split(" / ")[0];
      if (groups.indexOf(key) === -1) groups.push(key);
      if (r.status !== "completed" && pendingGroups.indexOf(key) === -1) pendingGroups.push(key);
    });

    // `mergeable` is NOT in the /pulls LIST response — only the single-PR
    // endpoint carries it, and GitHub computes it lazily (null until it has).
    // Reading it off the list would have left the merge-conflict branch dead
    // code that looked alive. One extra request, and only while a publish is
    // actually in flight, which is the only time a conflict can block one.
    var mergeConflict = false;
    if (armed) {
      var full = await getJson(API + "/pulls/" + pr.number, token, "pull " + pr.number);
      // Only an EXPLICIT false is a conflict. `null` means "not computed yet",
      // and reporting that as a conflict would tell an editor their work is
      // broken every time GitHub is a second behind.
      if (full && full.mergeable === false) mergeConflict = true;
    }

    // The park (§2.7). GitHub sets a workflow run's status to `waiting`
    // exactly and only while it is pending a manual environment approval,
    // so this is a positive signal rather than an inference from silence.
    var awaitingReviewGate = false;
    if (armed && sha && incomplete.length) {
      var wf = await getJson(API + "/actions/runs?head_sha=" + sha + "&per_page=20", token, "workflow runs");
      var wfRuns = wf && Array.isArray(wf.workflow_runs) ? wf.workflow_runs : [];
      awaitingReviewGate = wfRuns.some(function (r) {
        return r.status === "waiting";
      });
    }

    // See "The stall" in the header. `runs.length` guards the window between
    // a push and GitHub creating the check runs for it: an empty list is "not
    // known yet", never "nothing left to wait for".
    var settledSince = noteSettled(
      pr.number + ":" + (sha || ""),
      armed &&
        runs.length > 0 &&
        incomplete.length === 0 &&
        !failed &&
        !mergeConflict &&
        !awaitingReviewGate,
      Date.now(),
    );

    // What this PR does to the entry (#636); cached per PR and head sha.
    var change = await entryChange(token, pr.number, sha);

    return {
      facts: withChange({
        hasOpenPr: true,
        armed: armed,
        merged: false,
        checksFailed: failed,
        mergeConflict: mergeConflict,
        awaitingReviewGate: awaitingReviewGate,
        deployState: null,
        waitingOn: null,
        checks: checksBeforeArm ? { total: 0, pending: [] } : { total: groups.length, pending: pendingGroups },
        startedAt: startedAt,
        armedAt: armedAt,
        previewOnly: previewOnly,
        baseRef: baseRef,
        settledSince: settledSince,
        checksUrl: checksUrlFor(pr, failedRuns, incomplete),
      }, change),
      prNumber: pr.number,
      prUrl: pr.html_url,
      prExact: pr.head.ref === branchFor(entry),
    };
  }

  // The entry's most recent MERGED PR, null when it has none, or undefined
  // when the read failed. Head-filtered, so one small
  // request; newest first, so a slug reused after a delete finds its latest.
  async function recentMerge(token, entry) {
    var owner = String(REPO || "").split("/")[0];
    var prs = await getJson(
      API + "/pulls?state=closed&head=" + encodeURIComponent(owner + ":" + branchFor(entry)) + "&per_page=5",
      token,
      "closed pulls",
    );
    // `undefined`, not null, when the read failed: gather() then keeps the
    // old reading of a deploy in flight, rather than calling it not this
    // entry's on no evidence.
    if (!Array.isArray(prs)) return undefined;
    for (var i = 0; i < prs.length; i++) {
      var t = Date.parse(prs[i].merged_at || "");
      if (isNaN(t)) continue;
      var pr = prs[i];
      var baseRef = (pr.base && pr.base.ref) || null;
      var defaultBranch = (pr.base && pr.base.repo && pr.base.repo.default_branch) || null;
      return {
        number: pr.number || null,
        labels: (pr.labels || []).map(function (l) {
          return typeof l === "string" ? l : l.name;
        }),
        autoMerge: Boolean(pr.auto_merge),
        mergedAt: t,
        sha: pr.merge_commit_sha || null,
        headSha: (pr.head && pr.head.sha) || null,
        baseRef: baseRef,
        previewOnly: mergeIsPreview(baseRef, defaultBranch),
      };
    }
    return null;
  }

  // Whether a MERGED PR went into a preview branch; see "After the merge".
  // Unlike an open PR's `previewOnly`, the label never overrides a known
  // default-branch base (a retargeted PR keeps it), and when the base is
  // unknown the answer is "preview" whatever the label says, so the label
  // changes no outcome here and is not read.
  function mergeIsPreview(baseRef, defaultBranch) {
    if (baseRef && defaultBranch) return baseRef !== defaultBranch;
    return true;
  }

  // When the merged head's checks began (see `checksStartedAt` in the
  // header), or null. A merged head's check runs no longer change, so a
  // known answer is remembered per sha rather than re-read every tick.
  var checksStarts = {};
  async function checksStartFor(token, sha) {
    if (!sha) return null;
    if (Object.prototype.hasOwnProperty.call(checksStarts, sha)) return checksStarts[sha];
    var checks = await getJson(API + "/commits/" + sha + "/check-runs?per_page=100", token, "merged check-runs");
    if (!checks || !Array.isArray(checks.check_runs)) return null;
    var startedAt = null;
    checks.check_runs.forEach(function (r) {
      var t = Date.parse(r.started_at || "");
      if (!isNaN(t) && (startedAt === null || t < startedAt)) startedAt = t;
    });
    checksStarts[sha] = startedAt;
    return startedAt;
  }

  // When the merged PR was armed, or null; read once per merge, as a merged
  // PR's events no longer change. Not cached on a failed read.
  var mergeArmedAts = {};
  async function mergeArmedAtFor(token, merge) {
    if (!merge.number) return null;
    if (Object.prototype.hasOwnProperty.call(mergeArmedAts, merge.number)) return mergeArmedAts[merge.number];
    var events = await getJson(API + "/issues/" + merge.number + "/events?per_page=100", token, "merged pull events");
    if (!Array.isArray(events)) return null;
    mergeArmedAts[merge.number] = readArmedAt(events, merge.labels || []);
    return mergeArmedAts[merge.number];
  }

  // The newest deployment of a preview branch and its latest state, or null.
  // deploy-preview.yml registers each push to a preview PR in the
  // environment `preview-pr-<N>` (the same name deploy-status-pill.js reads),
  // so the PR is found by its head branch — once, as a branch's open PR
  // number does not change under it.
  var previewPrs = {};
  async function previewDeployment(token, branch) {
    if (!branch) return null;
    if (!Object.prototype.hasOwnProperty.call(previewPrs, branch)) {
      var owner = String(REPO || "").split("/")[0];
      var prs = await getJson(
        API + "/pulls?state=open&head=" + encodeURIComponent(owner + ":" + branch) + "&per_page=5",
        token,
        "preview pull",
      );
      var pr = (Array.isArray(prs) ? prs : []).filter(function (p) {
        return p.head && p.head.ref === branch;
      })[0];
      if (!pr) return null;
      previewPrs[branch] = pr.number;
    }
    return latestDeployment(token, "preview-pr-" + previewPrs[branch]);
  }

  // The newest production deployment and its latest state, or null.
  function latestProductionDeployment(token) {
    return latestDeployment(token, "production");
  }

  // The newest deployment to `environment` and its latest state, or null.
  async function latestDeployment(token, environment) {
    var deps = await getJson(
      API + "/deployments?environment=" + encodeURIComponent(environment) + "&per_page=1",
      token,
      "deployments",
    );
    if (!Array.isArray(deps) || !deps.length) return null;
    var st = await getJson(API + "/deployments/" + deps[0].id + "/statuses?per_page=1", token, "deployment statuses");
    if (!Array.isArray(st) || !st.length) return null;
    return { sha: deps[0].sha || null, createdAt: Date.parse(deps[0].created_at || ""), state: st[0].state };
  }

  // ── Loop ──────────────────────────────────────────────────────────────
  function publish() {
    for (var i = 0; i < listeners.length; i++) {
      try {
        listeners[i](state);
      } catch (e) {
        /* one bad subscriber must never stop the others */
      }
    }
  }

  function sameEntry(a, b) {
    return Boolean(a && b && a.collection === b.collection && a.slug === b.slug);
  }

  // A tick asked for while one is in flight is not dropped: it sets `rerun`
  // and shares the in-flight promise, which resolves only after a follow-up
  // read. Dropping it lost the hashchange tick of a quick entry switch, and
  // made publish-button.js's refresh() return before reading anything.
  var running = null;
  var rerun = false;
  // `requested` is true only from refresh(). setInterval and the event
  // listeners pass nothing or an Event, so the strict compare keeps them on
  // the hidden-tab guard.
  function tick(requested) {
    if (document.hidden && requested !== true) return Promise.resolve(); // see "Budget" in the header
    if (running) {
      rerun = true;
      return running;
    }
    running = (async function () {
      try {
        do {
          rerun = false;
          await readOnce();
        } while (rerun);
      } finally {
        running = null;
      }
    })();
    return running;
  }

  async function readOnce() {
    var entry = currentEntry();
    if (!entry) {
      if (state.entry !== null) {
        state = { ready: true, facts: null, prNumber: null, prUrl: null, entry: null };
        publish();
      }
      return;
    }
    var token = getToken();
    if (!token) return;
    var result = await gather(token, entry);
    if (result === null) return; // keep the last known state
    // The editor moved to another entry while this read was out: these facts
    // describe the previous entry's PR, so they must not be stored as current.
    if (!sameEntry(entry, currentEntry())) return;
    state = {
      ready: true,
      facts: result.facts,
      prNumber: result.prNumber,
      prUrl: result.prUrl,
      prExact: result.prExact === true,
      entry: entry,
    };
    publish();
  }

  window.CMSPublishProgress = {
    get: function () {
      return state;
    },
    subscribe: function (fn) {
      if (typeof fn === "function") listeners.push(fn);
      return function () {
        var i = listeners.indexOf(fn);
        if (i !== -1) listeners.splice(i, 1);
      };
    },
    // Called by publish-button.js the moment it arms a PR, so the editor
    // sees "Going live…" immediately rather than up to 30 s later. Reads even
    // in a hidden tab — see "Budget" in the header.
    refresh: function () {
      return tick(true);
    },
    currentEntry: currentEntry,
    branchFor: branchFor,
    matchesEntry: matchesEntry,
    getToken: getToken,
    // Pure; exported for e2e/publish-takedown-wording.test.js.
    readEntryChange: readEntryChange,
    // Pure; exported for e2e/publish-progress-armed-draft.test.js.
    readArmedAt: readArmedAt,
  };

  function start() {
    tick();
    setInterval(tick, POLL_MS);
    window.addEventListener("hashchange", function () {
      // Another entry's facts are not this entry's: report "not known yet"
      // until the read for the new route answers.
      var next = currentEntry();
      if (next && state.ready && !sameEntry(state.entry, next)) {
        state = { ready: false, facts: null, prNumber: null, prUrl: null, entry: null };
        publish();
      }
      tick();
    });
    // A tab brought back to the front re-polls at once rather than waiting
    // out the remainder of a tick it skipped while hidden.
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden) tick();
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
})();

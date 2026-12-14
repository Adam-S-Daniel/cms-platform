// @lane: local — pure-Node sandbox unit tests for the shared publish-status model
/*
 * Unit tests for theme/admin/entry-status-model.js — the single derivation of
 * "is this on the website?" that BOTH the editor bar (publish-step-hint.js)
 * and the collection list (posts-list-enhance.js) render.
 *
 * WHY THIS FILE MATTERS MORE THAN A STRUCTURAL LINT
 * The rest of the publishing-UX work is DOM and network, which only a live
 * Decap instance can really exercise. This module is the one piece that is
 * pure — no DOM, no fetch, and `now` is a parameter rather than a clock — so
 * every branch of the model is reachable here, deterministically, with no
 * browser and no wall-clock dependency (the house rule: tests must be
 * deterministic — no sleeps, no network, no reliance on wall-clock time).
 *
 * That purity was a design constraint, not a happy accident: the alternative
 * shape, where each surface derives its own words from whatever facts it
 * happens to hold, is exactly how one product ended up with three
 * vocabularies for three states (docs/PUBLISHING-UX.md §2.9), and it is not
 * testable at all without a browser.
 *
 * Loaded in a vm sandbox — the same pure-Node pattern
 * oauth-app-restriction-detector.test.js uses. The module's only side effect
 * at load is the `window.CMSEntryStatus = api` assignment.
 */
const { test, expect } = require("./base");
const { loadEntryStatusModel, readAdmin, runInSandbox } = require("./test-support");

function loadModel() {
  const api = loadEntryStatusModel();
  expect(
    api && typeof api,
    "theme/admin/entry-status-model.js must expose window.CMSEntryStatus",
  ).toBe("object");
  return api;
}

// A fixed instant, so nothing here depends on when the suite runs.
const NOW = Date.parse("2026-08-31T12:00:00Z");
const MIN = 60 * 1000;

function facts(overrides) {
  return Object.assign(
    {
      hasOpenPr: false,
      armed: false,
      merged: false,
      checksFailed: false,
      mergeConflict: false,
      awaitingReviewGate: false,
      deployState: null,
      waitingOn: null,
      startedAt: null,
    },
    overrides || {},
  );
}

test.describe("entry-status-model — the four badges", () => {
  test("no open PR and nothing in flight is Live", () => {
    const m = loadModel();
    const got = m.derive(facts(), { now: NOW });
    expect(got.badge).toBe(m.BADGE.LIVE);
    expect(got.status).toBe(m.STATUS.LIVE);
    expect(got.label).toBe("Live");
  });

  // #625 item 5: a draft lives on a public PR, so "only you can see this" was
  // untrue. The label says only what is certain: it is not on the site yet.
  test("an open PR that is not armed is a Draft, and says it is not on the site yet", () => {
    const m = loadModel();
    const got = m.derive(facts({ hasOpenPr: true }), { now: NOW, canonicalHostname: "example.com" });
    expect(got.badge).toBe(m.BADGE.DRAFT);
    expect(got.status).toBe(m.STATUS.DRAFT);
    expect(got.label).toBe("Draft");
    expect(got.detail).toContain("it is not on example.com yet");
    expect(got.detail).not.toMatch(/only you/i);
  });

  // #625 item 1: on a site in coming-soon mode "It then takes about 5 minutes
  // to appear" is a promise the visitors' page will not keep.
  test("a Draft on a site in coming-soon mode says visitors keep seeing the coming-soon page", () => {
    const m = loadModel();
    const live = m.derive(facts({ hasOpenPr: true }), { now: NOW, canonicalHostname: "example.com" });
    const gated = m.derive(facts({ hasOpenPr: true }), {
      now: NOW,
      canonicalHostname: "example.com",
      gated: true,
    });
    expect(gated.badge).toBe(m.BADGE.DRAFT);
    expect(gated.detail).toMatch(/visitors keep seeing the coming-soon page until the site is switched on/);
    expect(gated.detail).not.toMatch(/minutes/);
    expect(live.detail).not.toMatch(/coming-soon/);
    expect(live.detail).toBe(
      "This is saved, but it is not on example.com yet. Click Publish to put it on example.com.",
    );
  });

  test("a Live entry on a gated site does not claim visitors can see it", () => {
    const m = loadModel();
    const got = m.derive(facts(), { now: NOW, canonicalHostname: "example.com", gated: true });
    expect(got.badge).toBe(m.BADGE.LIVE);
    expect(got.detail).toMatch(/coming-soon page/);
  });

  test("isSiteGated reads the site-gate banner the admin already shows", () => {
    const m = loadModel();
    expect(m.isSiteGated({ getElementById: () => null })).toBe(false);
    expect(
      m.isSiteGated({ getElementById: (id) => (id === "cms-site-gate-banner" ? {} : null) }),
    ).toBe(true);
    expect(m.isSiteGated(undefined)).toBe(false);
  });

  test("an armed PR is Going live, and names what it is waiting on", () => {
    const m = loadModel();
    const got = m.derive(
      facts({ hasOpenPr: true, armed: true, waitingOn: "3 automatic safety checks to finish" }),
      { now: NOW },
    );
    expect(got.badge).toBe(m.BADGE.GOING_LIVE);
    expect(got.waitingOn).toBe("3 automatic safety checks to finish");
    expect(got.detail).toContain("3 automatic safety checks to finish");
  });

  test("a merged PR mid-deploy is Going live and waits on the website, not on checks", () => {
    const m = loadModel();
    const got = m.derive(facts({ merged: true, deployState: "in_progress" }), { now: NOW });
    expect(got.badge).toBe(m.BADGE.GOING_LIVE);
    expect(got.waitingOn).toMatch(/published destination/i);
  });

  // Each of the four stopping conditions independently, because each one
  // presents to an editor as the same thing — "I pressed Publish and nothing
  // happened" — and each needs its own sentence naming a different remedy.
  for (const [key, pattern] of [
    ["checksFailed", /safety check/i],
    ["mergeConflict", /two places at once/i],
    ["awaitingReviewGate", /approve the visual review/i],
  ]) {
    test(`${key} is Needs attention, with copy naming what to do`, () => {
      const m = loadModel();
      const got = m.derive(facts({ hasOpenPr: true, armed: true, [key]: true }), { now: NOW });
      expect(got.badge).toBe(m.BADGE.NEEDS_ATTENTION);
      expect(got.detail).toMatch(pattern);
    });
  }

  test("a failed deploy is Needs attention too", () => {
    const m = loadModel();
    const got = m.derive(facts({ deployState: "failure" }), { now: NOW });
    expect(got.badge).toBe(m.BADGE.NEEDS_ATTENTION);
  });

  // THE PRECEDENCE THAT MATTERS. A PR whose checks failed is still `armed`
  // — the label is still on it — so an in-flight-first ordering would spin
  // "Going live…" forever over a publish that stopped ten minutes ago. That
  // is the §2.4 defect (a progress claim that outlives the operation) with
  // the sign flipped, and it is the single most likely way this model gets
  // "simplified" into lying.
  test("stopped outranks in-flight: an armed PR whose checks failed is Needs attention", () => {
    const m = loadModel();
    const got = m.derive(facts({ hasOpenPr: true, armed: true, checksFailed: true }), {
      now: NOW,
    });
    expect(got.badge).toBe(m.BADGE.NEEDS_ATTENTION);
    expect(got.minutesLeft).toBeNull();
  });

  test("the needs-attention copy names the site's contact when one is configured", () => {
    const m = loadModel();
    const got = m.derive(facts({ hasOpenPr: true, armed: true, checksFailed: true }), {
      now: NOW,
      contact: "Adam",
    });
    expect(got.detail).toContain("Adam");
    const generic = m.derive(facts({ hasOpenPr: true, armed: true, checksFailed: true }), { now: NOW });
    expect(generic.detail).toMatch(/whoever looks after the published destination/i);
  });

  // A draft nobody has published (no cms/ready, no auto-merge) whose check
  // went red is still a draft: "Needs attention" there reports a failed
  // publish that was never asked for (jodidaniel.com#572, a draft the New
  // mentions page opened). The red check is still named, in the draft's
  // sentence, with the same contact and run link.
  test("an unpublished draft with a failed check stays a Draft and says why it cannot publish", () => {
    const m = loadModel();
    const JOB = "https://github.com/o/r/actions/runs/1/job/2";
    const got = m.derive(facts({ hasOpenPr: true, checksFailed: true, checksUrl: JOB }), {
      now: NOW,
      contact: "Adam",
    });
    expect(got.badge).toBe(m.BADGE.DRAFT);
    expect(got.detail).toMatch(/safety checks did not pass/);
    expect(got.detail).toContain("Adam");
    expect(got.detail).not.toMatch(/Click Publish/);
    expect(got.detailLink).toEqual({ text: "did not pass", href: JOB });
  });
});

test.describe("entry-status-model — the ETA", () => {
  // The countdown is to LIVE — the rest of the checks plus the deploy —
  // not to the merge (#3857). Nominals are measured; see
  // entry-status-model-progress.test.js for the numbers.
  test("counts down from the nominal checks + deploy duration once a start time is known", () => {
    const m = loadModel();
    const got = m.derive(facts({ hasOpenPr: true, armed: true, startedAt: NOW - 2 * MIN }), {
      now: NOW,
    });
    const want = m.CHECKS_NOMINAL_MIN + m.DEPLOY_NOMINAL_MIN - 2;
    expect(got.minutesLeft).toBe(want);
    expect(got.label).toContain(String(want));
  });

  test("uses the shorter deploy nominal once the PR has merged", () => {
    const m = loadModel();
    const got = m.derive(facts({ merged: true, startedAt: NOW }), { now: NOW });
    expect(got.minutesLeft).toBe(m.DEPLOY_NOMINAL_MIN);
  });

  // An ETA that reaches zero and keeps counting reads as broken, and one
  // that sits on "1 minute left" for ten minutes reads as a lie (#3857). Past
  // the estimate it says so instead of giving a number.
  test("never goes to zero or negative: past the estimate it gives no number", () => {
    const m = loadModel();
    const got = m.derive(facts({ hasOpenPr: true, armed: true, startedAt: NOW - 90 * MIN }), {
      now: NOW,
    });
    expect(got.minutesLeft).toBeNull();
    expect(got.label).toMatch(/longer than usual/);
  });

  // The honest degradation. With no start time there is no number to give,
  // and inventing one would be the §2.4 defect in a new costume.
  test("with no start time it gives the typical duration, not a made-up countdown", () => {
    const m = loadModel();
    const got = m.derive(facts({ hasOpenPr: true, armed: true }), { now: NOW });
    expect(got.minutesLeft).toBeNull();
    expect(got.label).toContain(m.TYPICAL_PHRASE);
  });
});

test.describe("entry-status-model — the switch decides a settled entry's status", () => {
  // The §2.6 trap: "Hidden" the switch and "Publish" the button are
  // different things. Once nothing is waiting to publish, the switch alone
  // says whether the entry is on the site, so a switched-off entry is never
  // called Live, and pending work always outranks the switch.
  test("published:false with nothing pending is Hidden, not Live", () => {
    const m = loadModel();
    const got = m.derive(facts({ published: false }), { now: NOW, canonicalHostname: "example.com" });
    expect(got.badge, "the pipeline is done").toBe(m.BADGE.LIVE);
    expect(got.status).toBe(m.STATUS.HIDDEN);
    expect(got.label).toBe("Hidden");
    expect(got.detail).toBe(
      "This is not on example.com, because “Hidden” is on. Turn off “Hidden”, Save and publish to show it.",
    );
    expect(got.detailLink).toEqual({ text: "Hidden", action: m.FOCUS_TOGGLE });
  });

  test("a collection with no published field is Live, never Hidden", () => {
    const m = loadModel();
    // undefined, NOT false — jodidaniel.com's switchless section collections
    // and every file collection have no such field, and must not be reported
    // as hidden by something they cannot control.
    expect(m.derive(facts(), { now: NOW }).status).toBe(m.STATUS.LIVE);
    expect(m.derive(facts({ published: true }), { now: NOW }).status).toBe(m.STATUS.LIVE);
  });

  test("switched off with a FUTURE publish_date is Scheduled, naming the date", () => {
    const m = loadModel();
    const got = m.derive(facts({ published: false, publishDate: "2026-12-25" }), {
      now: NOW,
      canonicalHostname: "example.com",
    });
    expect(got.status).toBe(m.STATUS.SCHEDULED);
    expect(got.label).toBe("Scheduled for December 25, 2026");
    expect(got.detail).toBe("This appears on example.com automatically on December 25, 2026.");
  });

  // An editor west of UTC read "December 24" for a post dated 2026-12-25: a
  // bare date is UTC midnight and was formatted in the editor's own zone.
  // Run in a child process per zone, so the assertion does not depend on the
  // machine's zone or on changing TZ inside this one.
  for (const zone of ["UTC", "America/New_York", "Pacific/Kiritimati", "Pacific/Pago_Pago"]) {
    test(`a bare publish_date names the same calendar day in ${zone}`, () => {
      const { execFileSync } = require("node:child_process");
      const probe = [
        'const { loadEntryStatusModel } = require("./test-support");',
        "const m = loadEntryStatusModel();",
        'const f = { published: false, publishDate: "2026-12-25" };',
        'const got = m.derive(f, { now: Date.parse("2026-08-31T12:00:00Z"), canonicalHostname: "example.com" });',
        'process.stdout.write(JSON.stringify([Intl.DateTimeFormat().resolvedOptions().timeZone, got.label, got.detail]));',
      ].join("\n");
      const out = execFileSync(process.execPath, ["-e", probe], {
        cwd: __dirname,
        env: { ...process.env, TZ: zone },
        encoding: "utf8",
      });
      const [resolved, label, detail] = JSON.parse(out);
      // The probe really ran in that zone, or this test proves nothing.
      expect(resolved).toBe(zone);
      expect(label).toBe("Scheduled for December 25, 2026");
      expect(detail).toBe("This appears on example.com automatically on December 25, 2026.");
    });
  }

  test("a publish_date with a time keeps the editor's own day", () => {
    const m = loadModel();
    // 2026-12-25T02:00Z is still December 24 in New York; the instant is real,
    // so the local day is the right one to show. Compared against the same
    // local formatting, so it holds in any zone the suite runs in.
    const value = "2026-12-25T02:00:00Z";
    const local = new Date(Date.parse(value)).toLocaleDateString(undefined, {
      year: "numeric", month: "long", day: "numeric",
    });
    expect(m.formatPublishDate(value)).toBe(local);
  });

  test("a bare publish_date names the day typed, in every time zone", () => {
    // A bare date is UTC midnight; shown in a zone west of UTC it read as
    // the day before ("December 24" for 2026-12-25 in US Eastern).
    const m = loadModel();
    expect(m.formatPublishDate("2026-12-25")).toBe("December 25, 2026");
    expect(m.formatPublishDate("2026-01-01")).toBe("January 1, 2026");
  });

  test("a publish_date is ignored while the switch is on: the entry is Live", () => {
    const m = loadModel();
    expect(m.derive(facts({ publishDate: "2026-12-25" }), { now: NOW }).status).toBe(m.STATUS.LIVE);
  });

  test("switched off with a PAST publish_date is Hidden", () => {
    const m = loadModel();
    const got = m.derive(facts({ published: false, publishDate: "2020-01-01" }), { now: NOW });
    expect(got.status).toBe(m.STATUS.HIDDEN);
  });

  // An unparseable date must be treated as UNSET. `Date.parse` on junk
  // returns NaN, and a naive `new Date(x) > now` comparison silently reads
  // NaN as "not in the future" — same answer here by luck, but the empty
  // string is the shape that actually occurs (Decap writes "" for an unset
  // date field) and a coercion bug would turn it into epoch 0.
  test("an empty or unparseable publish_date is treated as unset", () => {
    const m = loadModel();
    for (const value of ["", "   ", "not-a-date", null, undefined]) {
      expect(
        m.derive(facts({ published: false, publishDate: value }), { now: NOW }).status,
        `publishDate ${JSON.stringify(value)} must not schedule anything`,
      ).toBe(m.STATUS.HIDDEN);
      expect(m.parseDate(value)).toBeNull();
    }
  });

  test("pending work outranks the switch: one status per entry", () => {
    const m = loadModel();
    const off = { published: false, publishDate: "2026-12-25" };
    expect(m.derive(facts({ ...off, hasOpenPr: true }), { now: NOW }).status).toBe(m.STATUS.DRAFT);
    expect(m.derive(facts({ ...off, hasOpenPr: true, armed: true }), { now: NOW }).status).toBe(
      m.STATUS.PUBLISHING,
    );
    expect(m.derive(facts({ ...off, hasOpenPr: true, mergeConflict: true }), { now: NOW }).status).toBe(
      m.STATUS.NEEDS_ATTENTION,
    );
  });

  test("statusFor gives the list the same answer derive gives the bar", () => {
    const m = loadModel();
    const cases = [
      {},
      { published: false },
      { published: false, publishDate: "2026-12-25" },
      { hasOpenPr: true },
      { hasOpenPr: true, armed: true },
      { mergeConflict: true, hasOpenPr: true },
    ];
    for (const c of cases) {
      const got = m.derive(facts(c), { now: NOW });
      expect(m.statusFor(got.badge, c, NOW), JSON.stringify(c)).toBe(got.status);
    }
  });
});

test.describe("entry-status-model — one vocabulary", () => {
  // The whole point of the module. If the list and the editor bar ever
  // cover different sets of states, they start disagreeing again.
  test("every status has one word and one color, and nothing else does", () => {
    const m = loadModel();
    const statuses = Object.keys(m.STATUS).map((k) => m.STATUS[k]);
    expect(statuses.sort()).toEqual(["draft", "hidden", "live", "needs-attention", "publishing", "scheduled"]);
    expect(Object.keys(m.STATUS_LABELS).sort()).toEqual(statuses.slice().sort());
    expect(Object.keys(m.STATUS_TONES).sort()).toEqual(statuses.slice().sort());
    expect(m.STATUS_LABELS).toEqual({
      draft: "Draft",
      publishing: "Publishing…",
      "needs-attention": "Needs attention",
      live: "Live",
      hidden: "Hidden",
      scheduled: "Scheduled",
    });
    for (const s of statuses) {
      for (const k of ["bg", "fg", "rule"]) expect(m.STATUS_TONES[s][k], `${s}.${k}`).toMatch(/^var\(--cms-ui-/);
    }
  });

  test("the retired words are gone from the model", () => {
    const m = loadModel();
    for (const gone of ["SHORT_LABELS", "BADGE_COLORS", "MODIFIER_LABELS", "modifiersFor"]) {
      expect(m[gone], gone).toBeUndefined();
    }
  });

  test("derive always returns one of the six statuses, and its label starts with that word", () => {
    const m = loadModel();
    const badges = Object.keys(m.BADGE).map((k) => m.BADGE[k]);
    const combos = [
      {},
      { published: false },
      { published: false, publishDate: "2026-12-25" },
      { hasOpenPr: true },
      { hasOpenPr: true, armed: true },
      { hasOpenPr: true, armed: true, checksFailed: true },
      { merged: true },
      { deployState: "in_progress" },
      { deployState: "failure" },
      { mergeConflict: true },
      { awaitingReviewGate: true },
    ];
    for (const c of combos) {
      const got = m.derive(facts(c), { now: NOW });
      expect(badges).toContain(got.badge);
      expect(m.STATUS_LABELS[got.status], JSON.stringify(c)).toBeTruthy();
      expect(got.label.startsWith(m.STATUS_LABELS[got.status]), got.label).toBe(true);
    }
  });
});

/*
 * #371 — the two additions, and the two lies each of them avoids.
 *
 * These are the branches that decide whether an editor who pressed Publish on
 * a PR-preview environment is told the truth. Measured instance:
 * jodidaniel.com#233 — armed, every check green a minute later, still open and
 * unmerged twenty minutes on. The old model rendered that as "Going live…
 * (about 1 minute left)" for as long as the tab stayed open.
 */
const GRACE = 3 * MIN; // entry-status-model.js's STALL_GRACE_MIN

test.describe("entry-status-model — the stall (#371)", () => {
  const armedAndSettled = (sinceMsAgo) =>
    facts({
      hasOpenPr: true,
      armed: true,
      settledSince: NOW - sinceMsAgo,
    });

  test("the module's own grace constant is the one these tests use", () => {
    const m = loadModel();
    expect(m.STALL_GRACE_MIN * MIN).toBe(GRACE);
  });

  test("armed with nothing left to wait for, past the grace, is Needs attention", () => {
    const m = loadModel();
    const got = m.derive(armedAndSettled(GRACE + MIN), { now: NOW });
    expect(got.badge).toBe(m.BADGE.NEEDS_ATTENTION);
    expect(got.minutesLeft).toBe(null);
  });

  // The mirror-image lie. Native auto-merge fires a moment AFTER the last check
  // completes, so a publish that is about to land must not be reported stopped.
  test("inside the grace it is still Going live", () => {
    const m = loadModel();
    const got = m.derive(armedAndSettled(GRACE - MIN), { now: NOW });
    expect(got.badge).toBe(m.BADGE.GOING_LIVE);
  });

  test("exactly at the grace boundary it is a stall", () => {
    const m = loadModel();
    expect(m.derive(armedAndSettled(GRACE), { now: NOW }).badge).toBe(
      m.BADGE.NEEDS_ATTENTION,
    );
  });

  // An unknown must never manufacture a failure report: no settledSince means
  // the poller has not seen the condition hold, not that it has.
  test("no settledSince is never a stall", () => {
    const m = loadModel();
    const got = m.derive(facts({ hasOpenPr: true, armed: true }), { now: NOW });
    expect(got.badge).toBe(m.BADGE.GOING_LIVE);
    expect(m.isStalled(facts({ settledSince: null }), NOW)).toBe(false);
  });

  test("an unknown `now` is never a stall either", () => {
    const m = loadModel();
    expect(m.isStalled(facts({ settledSince: NOW - GRACE - MIN }), null)).toBe(false);
    expect(m.derive(armedAndSettled(GRACE + MIN), {}).badge).toBe(m.BADGE.GOING_LIVE);
  });

  // A named cause outranks the generic stall copy: the poller only ever sets
  // settledSince when no specific cause holds, but the model must not depend on
  // that to say the right thing.
  test("a named failure keeps its own copy even alongside a stall", () => {
    const m = loadModel();
    const got = m.derive(
      facts({ hasOpenPr: true, armed: true, checksFailed: true, settledSince: NOW - GRACE - MIN }),
      { now: NOW },
    );
    expect(got.badge).toBe(m.BADGE.NEEDS_ATTENTION);
    expect(got.detail).toMatch(/automatic safety checks did not pass/);
  });

  test("a stall on the live site names the site, not a branch", () => {
    const m = loadModel();
    const got = m.derive(armedAndSettled(GRACE + MIN), {
      now: NOW, contact: "Adam", canonicalHostname: "example.com",
    });
    expect(got.detail).toMatch(/example\.com did not take the update/);
    expect(got.detail).toMatch(/Adam/);
    expect(got.detail).not.toMatch(/preview/i);
  });

  test("a stall on a preview asks for the merge into its branch, and names the live site as later", () => {
    const m = loadModel();
    const got = m.derive(
      facts({
        hasOpenPr: true,
        armed: true,
        previewOnly: true,
        baseRef: "claude/issue-26-site-live-on",
        settledSince: NOW - GRACE - MIN,
      }),
      {
        now: NOW,
        contact: "Adam",
        currentHostname: "preview-pr0.example.com",
        canonicalHostname: "example.com",
      },
    );
    expect(got.badge).toBe(m.BADGE.NEEDS_ATTENTION);
    expect(got.detail).toBe(
      "Every check passed, but this has not been added to preview-pr0.example.com yet. " +
        "Nothing you typed has been lost — ask Adam to finish adding it. " +
        "It will not reach example.com until the work on “claude/issue-26-site-live-on” goes live there.",
    );
    expect(got.detail).not.toMatch(/on its own|does not reach/);
    expect(got.waitingOn).toBe("a person to finish adding this to preview-pr0.example.com");
  });
});

test.describe("entry-status-model — the destination (#371)", () => {
  test("production copy names the canonical hostname", () => {
    const m = loadModel();
    const options = { now: NOW, currentHostname: "example.com", canonicalHostname: "example.com" };
    expect(m.destination(facts(), options)).toEqual({ noun: "example.com", canonical: "example.com", preview: false });
    expect(m.derive(facts(), options).detail).toBe("This is on example.com now.");
    expect(m.derive(facts({ hasOpenPr: true }), options).detail).toMatch(/not on example\.com yet/);
  });

  test("a preview names its own branch and never promises the live site", () => {
    const m = loadModel();
    const options = { now: NOW, currentHostname: "preview-pr0.example.com", canonicalHostname: "example.com" };
    const dest = m.destination(facts({ previewOnly: true, baseRef: "claude/x" }), options);
    expect(dest.preview).toBe(true);
    expect(dest.noun).toBe("preview-pr0.example.com");

    const going = m.derive(
      facts({ hasOpenPr: true, armed: true, previewOnly: true, baseRef: "claude/x" }),
      options,
    );
    expect(going.badge).toBe(m.BADGE.GOING_LIVE);
    expect(going.detail).toMatch(/preview-pr0\.example\.com/);
    expect(going.detail).toMatch(/will not reach example\.com until/);

    const draft = m.derive(
      facts({ hasOpenPr: true, previewOnly: true, baseRef: "claude/x" }),
      options,
    );
    expect(draft.badge).toBe(m.BADGE.DRAFT);
    expect(draft.detail).toMatch(/will not reach example\.com until/);
  });

  // #532: publishing on a preview merges the edit into that feature branch,
  // and nothing removes it again, so it reaches the live site when the
  // branch does. "It will not go to example.com" promised the opposite.
  // Every preview sentence about the live site says "not until", with the
  // branch named, and never "will not go" or "is not going".
  const PREVIEW_CASES = [
    ["Draft", { hasOpenPr: true }],
    ["Going live", { hasOpenPr: true, armed: true }],
    ["Going live, merged", { hasOpenPr: true, merged: true }],
    // The stall used to say the edit "does not reach example.com on its own",
    // contradicting this note (review of #558, S1).
    ["Needs attention, stalled", { hasOpenPr: true, armed: true, settledSince: NOW - GRACE - MIN }],
    // Merged into the feature branch (publish-progress.js reports it as a
    // preview with no open PR): on the preview now, the live site later.
    ["Live on the preview", { hasOpenPr: false }],
  ];
  for (const [label, extra] of PREVIEW_CASES) {
    for (const [baseRef, branch] of [
      ["claude/x", "“claude/x”"],
      [null, "this branch"],
    ]) {
      test(`${label} on a preview of ${branch}: the live site is "not until", never "never"`, () => {
        const m = loadModel();
        const options = { now: NOW, currentHostname: "preview-pr0.example.com", canonicalHostname: "example.com" };
        const got = m.derive(facts({ ...extra, previewOnly: true, baseRef }), options);
        const note = `It will not reach example.com until the work on ${branch} goes live there.`;
        expect(m.destination(facts({ previewOnly: true, baseRef }), options).laterNote).toBe(note);
        expect(got.detail.endsWith(` ${note}`), got.detail).toBe(true);
        expect(got.detail).not.toMatch(/will not go to|not going to|\bnever\b|\bdrop/i);
      });
    }
  }

  test("production copy carries no preview note", () => {
    const m = loadModel();
    const options = { now: NOW, currentHostname: "example.com", canonicalHostname: "example.com" };
    expect(m.destination(facts(), options).laterNote).toBeUndefined();
    for (const extra of [{ hasOpenPr: true }, { hasOpenPr: true, armed: true }]) {
      expect(m.derive(facts(extra), options).detail).not.toMatch(/until the work on/);
    }
  });

  // A preview whose base ref we somehow do not know must still not claim the
  // live site — the honest degradation is a vaguer noun, never a wrong one.
  test("a preview with no known branch degrades to a vague noun, not a wrong one", () => {
    const m = loadModel();
    const dest = m.destination(facts({ previewOnly: true, baseRef: null }), {
      currentHostname: "example.com", canonicalHostname: "example.com",
    });
    expect(dest.preview).toBe(true);
    expect(dest.noun).toBe("the preview for this branch");
  });
});

test.describe("entry-status-model — dates on every browser", () => {
  // Safari's Date.parse returns NaN for the datetime widget's saved format
  // ("YYYY-MM-DD HH:mm:ss ZZ"), so a scheduled post read "Hidden" on an
  // iPhone (fixture-e2e webkit-iphone16, 2026-12-09). This Date accepts only
  // strict ISO-8601, as Safari does; the model must not need more.
  const STRICT_ISO = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;
  function loadWithStrictDate() {
    const StrictDate = function (...args) {
      return new Date(...args);
    };
    StrictDate.parse = (s) => (STRICT_ISO.test(String(s)) ? Date.parse(s) : NaN);
    StrictDate.UTC = Date.UTC;
    StrictDate.now = Date.now;
    StrictDate.prototype = Date.prototype;
    const src = readAdmin("entry-status-model.js");
    return runInSandbox(src, { window: {}, Date: StrictDate, isFinite, Math, JSON }).window.CMSEntryStatus;
  }

  test("the saved widget format parses without the browser's lenient parser", () => {
    const model = loadWithStrictDate();
    expect(model.parseDate("2099-01-15 09:00:00 -0500")).toBe(Date.UTC(2099, 0, 15, 14, 0, 0));
    expect(model.parseDate("2099-01-15 09:00:00 +05:30")).toBe(Date.UTC(2099, 0, 15, 3, 30, 0));
    expect(model.parseDate("2099-01-15T14:00:00Z")).toBe(Date.UTC(2099, 0, 15, 14, 0, 0));
    expect(model.parseDate("2099-01-15")).toBe(Date.UTC(2099, 0, 15));
    // A time with no zone is local, as every browser reads it.
    expect(model.parseDate("2099-01-15T09:00")).toBe(new Date(2099, 0, 15, 9, 0).getTime());
  });

  test("a switched-off post with that date is Scheduled, not Hidden", () => {
    const model = loadWithStrictDate();
    const settled = facts({ published: false, publishDate: "2099-01-15 09:00:00 -0500" });
    const derived = model.derive(settled, { now: NOW });
    expect(derived.status).toBe("scheduled");
    expect(derived.label).toMatch(/^Scheduled for /);
  });

  test("an impossible or unreadable date is unset, not epoch 0", () => {
    const model = loadWithStrictDate();
    expect(model.parseDate("2026-02-30")).toBeNull();
    expect(model.parseDate("2026-13-01 09:00:00 -0500")).toBeNull();
    expect(model.parseDate("2026-01-01 24:00:00 -0500")).toBeNull();
    expect(model.parseDate("not a date")).toBeNull();
  });
});

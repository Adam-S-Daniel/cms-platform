/*
 * Bounded "has this page finished rendering?" wait for the visual-regression
 * video pipeline's two screenshot capture sites (e2e/regression-video.spec.js).
 *
 * THE BUG (adamdaniel.ai PR #2994): that spec screenshots each changed page
 * TWICE — once served locally (a `jekyll build` on the runner) and once served
 * over the network from PROD_BASE (CloudFront) — and pixel-diffs the two. Any
 * page whose visible content is built by client-side JS on load can be
 * captured MID-RENDER: localhost paints almost instantly, a CloudFront round
 * trip does not, so the two captures can land on opposite sides of the JS
 * paint, with PROD systematically the slow side. PR #2994 was a pins-only
 * platform bump that changed ZERO files under theme/ — rendering could not
 * have changed — yet it reported `/blog/introducing-gha-bench/` (the site's
 * only page with a JS-built html-embed widget) as visually different: the
 * video showed the widget's table present on the PR side and MISSING on the
 * prod side. The page was healthy in production the whole time; it was purely
 * a capture-timing artifact.
 *
 * THE FIX is generic render-settledness, not a per-widget contract: wait for
 * the network to go idle, then wait for the DOM to stop mutating for a short
 * quiet period. No `data-*` "I am rendered" opt-in — no current widget emits
 * one, and a page-agnostic pipeline that screenshots arbitrary pages can't
 * require widgets to cooperate.
 *
 * MUST be called at BOTH capture sites — the prod-side goto AND the PR-side
 * goto. Prod is the slow side that actually needs the wait, but a future
 * editor who notices that and "simplifies" this to one call site would bring
 * the exact asymmetry PR #2994 exposed right back: the point is that BOTH
 * captures settle before either is screenshotted, so neither can win a race
 * the other loses.
 *
 * SECOND INCIDENT (adamdaniel.ai PR #4658, also pins-only): `/tools/evals/`
 * embeds `<iframe src="/assets/tools/skills-evals/">` whose JS fetches a ~2.3 MB
 * JSON file. Prod's networkidle wait timed out at 8s and the DOM-quiescence leg
 * only observed the MAIN frame, so the iframe was never waited on and prod was
 * captured still showing "Loading the latest results." (21% diff). Fixes: the
 * network bound is now 20s, and quiescence runs in EVERY frame.
 *
 * THIRD INCIDENT (jodidaniel.com PR #1133): two byte-identical pages were
 * reported different because a capture landed part-way through their load
 * fade. A CSS animation or transition mutates no DOM, so the quiescence leg
 * cannot see one. Hence the last leg: wait for every animation that ends to
 * finish. One that never ends (or outlasts the bound) cannot be waited for, so
 * both captures also use STEADY_SCREENSHOT, with which Playwright jumps a
 * finite animation to its end and shows an endless one at rest.
 *
 * Bounded and NON-FATAL by construction: every wait here has an upper bound
 * and never throws. A page that never settles (a polling widget, a stalled
 * prod round trip) just falls back to today's un-settled screenshot — it must
 * never fail the visual-regression job, which gates a required check.
 */

// Bound on the initial "let the network go quiet" wait. Raised from 8s to 20s
// after adamdaniel.ai PR #4658: the `/tools/evals/` page embeds a tool that
// fetches a multi-MB JSON file, which took longer than 8s over the network on
// the prod side, so networkidle timed out and prod was captured mid-load. A
// page still fetching after this long is not going to finish before the job
// needs its screenshot anyway.
const NETWORK_IDLE_TIMEOUT_MS = 20_000;

// How long the DOM must go without a mutation before we call it settled.
const QUIET_PERIOD_MS = 400;

// Upper bound on the whole DOM-quiescence wait, regardless of how often the
// quiet timer keeps getting reset by fresh mutations.
const QUIESCENCE_TIMEOUT_MS = 5_000;

// Upper bound on waiting for finite CSS animations and transitions. The longest
// load motion on either site ends about 2 s after load.
const ANIMATION_TIMEOUT_MS = 5_000;

// Options for every page.screenshot() that gets compared. The wait below cannot
// cover an animation that never ends; "disabled" does.
const STEADY_SCREENSHOT = { fullPage: false, animations: "disabled" };

// The quiet period must be reachable inside the overall bound, or the
// mutation observer could never report "quiet" before its own wait gives up
// and the quiescence leg would time out on every single page.
if (QUIET_PERIOD_MS >= QUIESCENCE_TIMEOUT_MS) {
  throw new Error(
    `[wait-for-render] QUIET_PERIOD_MS (${QUIET_PERIOD_MS}) must be smaller than ` +
      `QUIESCENCE_TIMEOUT_MS (${QUIESCENCE_TIMEOUT_MS}), or the quiet window is unreachable`,
  );
}

// Serialized into the browser and run in each frame: it must not reference any
// outer-scope variable. `document` is the frame's own document.
function observeQuiescence({ quietMs, boundMs }) {
  return new Promise((resolve) => {
    let timer = setTimeout(resolve, quietMs);
    const observer = new MutationObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(resolve, quietMs);
    });
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      characterData: true,
    });
    // The overall bound: fires regardless of how often mutations keep
    // resetting the quiet timer above, so a page that never stops
    // mutating (a ticking clock widget, a polling script) still
    // resolves instead of hanging this evaluate indefinitely.
    setTimeout(() => {
      observer.disconnect();
      clearTimeout(timer);
      resolve();
    }, boundMs);
  });
}

// Serialized into the browser, like observeQuiescence. Resolves true once no
// finite animation is running, false if the bound cut it off. Looks again after
// each batch, because one animation's end can start another. Skipped: endless
// animations, paused ones, and scroll-driven ones (their timeline is not the
// clock), none of which would ever finish by waiting.
async function waitForAnimations({ boundMs }) {
  const pending = () =>
    document
      .getAnimations()
      .filter(
        (a) =>
          a.playState === "running" &&
          a.timeline instanceof DocumentTimeline &&
          a.effect &&
          Number.isFinite(a.effect.getComputedTiming().endTime),
      );
  let expired = false;
  const bound = new Promise((resolve) => {
    setTimeout(() => {
      expired = true;
      resolve();
    }, boundMs);
  });
  for (let running = pending(); running.length > 0 && !expired; running = pending()) {
    // A canceled animation rejects `finished`; allSettled treats it as over.
    await Promise.race([Promise.allSettled(running.map((a) => a.finished)), bound]);
    // Two frames, so an animationend handler's own changes have started.
    await Promise.race([
      new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      bound,
    ]);
  }
  return !expired;
}

// Wait for `page` to look settled before it is screenshotted: network idle,
// then no DOM mutations for QUIET_PERIOD_MS, then no finite animation running. Page-agnostic — no selectors, no
// widget cooperation required. `log` defaults to console.warn so a stalled
// wait is visible in CI output without failing the job; every branch below is
// caught, so this function itself never throws.
async function waitForRenderSettled(page, log = (msg) => console.warn(msg)) {
  await page
    .waitForLoadState("networkidle", { timeout: NETWORK_IDLE_TIMEOUT_MS })
    .catch((e) => log(`[wait-for-render] networkidle timed out (${e.message}) — capturing anyway`));

  // Every frame, not just the main one: an iframe (an embedded tool) paints its
  // own content after its own fetch, and the main frame's observer cannot see
  // it. A fake page without `frames` falls back to itself.
  const frames = typeof page.frames === "function" ? page.frames() : [page];
  await Promise.all(
    frames.map((frame) =>
      frame
        .evaluate(observeQuiescence, { quietMs: QUIET_PERIOD_MS, boundMs: QUIESCENCE_TIMEOUT_MS })
        .catch((e) =>
          log(`[wait-for-render] DOM-quiescence wait failed (${e.message}) — capturing anyway`),
        ),
    ),
  );

  await Promise.all(
    frames.map((frame) =>
      frame
        .evaluate(waitForAnimations, { boundMs: ANIMATION_TIMEOUT_MS })
        .then((finished) => {
          if (finished === false) {
            log(
              `[wait-for-render] an animation was still running after ${ANIMATION_TIMEOUT_MS} ms — capturing anyway`,
            );
          }
        })
        .catch((e) =>
          log(`[wait-for-render] animation wait failed (${e.message}) — capturing anyway`),
        ),
    ),
  );
}

module.exports = {
  waitForRenderSettled,
  NETWORK_IDLE_TIMEOUT_MS,
  QUIET_PERIOD_MS,
  QUIESCENCE_TIMEOUT_MS,
  ANIMATION_TIMEOUT_MS,
  STEADY_SCREENSHOT,
};

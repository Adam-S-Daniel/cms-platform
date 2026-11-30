/*
 * Helpers that wait on real GitHub PR / Actions state for the publish-loop
 * end-to-end test. They poll the GitHub REST API directly (not via the
 * `gh` CLI) so a host without `gh` can still run the spec.
 *
 * Auth: re-uses CMS_E2E_PAT — the same fine-grained token Decap is using
 * for the publish dance — which already has `pull-requests: r/w` and
 * `contents: r/w` permissions on the host repo.
 *
 * Each poll function returns the resolved object on success and throws a
 * clear `Timed out waiting for …` message on timeout.
 */
const { HOST_REPO, getPat } = require("./decap-pat");
const { augmentTimeoutError } = require("./with-stuck-pr-diagnostic");

const API_ROOT = "https://api.github.com";

function authHeaders() {
  return {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${getPat()}`,
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "adamdaniel-ai-e2e-publish-loop",
  };
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// Epoch ms from an epoch-ms number or an ISO string (NaN when unparseable).
const toMs = (v) => (typeof v === "number" ? v : Date.parse(v || ""));
const labelNames = (labels) => (Array.isArray(labels) ? labels.map((l) => (l && l.name) || l) : []);
const isGreen = (c) => c === "SUCCESS" || c === "NEUTRAL" || c === "SKIPPED";

// Poll `step` every `pollMs` until it returns something other than
// undefined; after `timeoutMs`, throw `onTimeout()`'s [message, hint]
// through the stuck-PR diagnostic.
async function pollUntil(timeoutMs, pollMs, step, onTimeout) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const done = await step();
    if (done !== undefined) return done;
    await sleep(pollMs);
  }
  const [message, hint] = onTimeout();
  throw await augmentTimeoutError(new Error(message), hint);
}

// Is this a TRANSIENT failure worth retrying? (#1771 step 1 / Plan A
// Lever 1.) Everything else (404 missing, 401 auth, 409 optimistic-
// concurrency conflict, other 4xx) is a real, caller-meaningful error
// that MUST surface immediately — the 409 retry stays in the writer's
// own re-fetch-SHA loop, not here.
function isTransientStatus(status, body) {
  if (status >= 500 || status === 429) return true;
  // A 403 is normally permission-denied (do not retry), EXCEPT GitHub's
  // secondary-rate-limit / abuse-detection responses, which ARE transient.
  return status === 403 && /secondary rate limit|abuse/i.test(body || "");
}

// `Retry-After` (RFC 7231: delta-seconds or an HTTP-date) → ms, or null.
function parseRetryAfterMs(headerValue) {
  if (headerValue == null) return null;
  const raw = String(headerValue).trim();
  if (/^\d+$/.test(raw)) return Number(raw) * 1000;
  const when = Date.parse(raw);
  return Number.isFinite(when) ? Math.max(0, when - Date.now()) : null;
}

// Exponential backoff with full jitter (a uniform sample in [0, ceiling]
// de-synchronizes concurrent retriers), capped per-attempt. For retries:5
// the caps are 1,2,4,8,16s → ~31s worst-case total of pure backoff, which
// matches the budget the issue calls out.
const RETRY_BASE_MS = 1000;
const RETRY_MAX_PER_ATTEMPT_MS = 16_000;
function backoffDelayMs(attempt, baseMs = RETRY_BASE_MS, maxMs = RETRY_MAX_PER_ATTEMPT_MS) {
  return Math.round(Math.random() * Math.min(baseMs * 2 ** attempt, maxMs));
}

// The only form in which a caught error may be logged, warned, put in a
// thrown message or a PR comment: `HTTP <status> <type>` when it carries a
// numeric status (a gh() error), else just its type. Never the message,
// stack or body: a gh() error keeps the raw response in `responseBody`,
// and other errors can quote data too (a JSON SyntaxError quotes the text
// it failed to parse). Output from this harness is public on a consumer.
function describeError(e) {
  const type = (e && e.constructor && e.constructor.name) || typeof e;
  return e && Number.isInteger(e.status) ? `HTTP ${e.status} ${type}` : type;
}

async function gh(pathname, init = {}) {
  const url = pathname.startsWith("http") ? pathname : `${API_ROOT}${pathname}`;
  // Our own options are not valid fetch options and must not leak through.
  // `retryBaseMs` / `retryMaxMs` stretch the backoff for a call where a
  // longer GitHub outage is worth riding out (a workflow dispatch, #1130).
  const {
    retries = 0,
    retryBaseMs = RETRY_BASE_MS,
    retryMaxMs = RETRY_MAX_PER_ATTEMPT_MS,
    _sleep = sleep,
    ...fetchInit
  } = init;
  const maxRetries = Number.isInteger(retries) && retries > 0 ? retries : 0;

  // At most maxRetries+1 passes; the default retries:0 is exactly the
  // pre-#1771 single fetch: no sleep, no extra reads.
  for (let attempt = 0; ; ) {
    const res = await fetch(url, {
      ...fetchInit,
      headers: { ...authHeaders(), ...(fetchInit.headers || {}) },
    });
    if (res.ok) {
      try {
        return await res.json();
      } catch (e) {
        if (!(e instanceof SyntaxError)) throw e;
        // A JSON SyntaxError's message quotes the body it failed to parse,
        // so rethrow one that carries only the status. Still a SyntaxError:
        // a caller treats an empty 204 (`/dispatches`) as success that way.
        const err = new SyntaxError(`GitHub API ${res.status} on ${url}: body is not JSON`);
        err.status = res.status;
        throw err;
      }
    }

    const body = await res.text();
    // The numeric `status` lets callers branch without parsing the message.
    // The message carries NO response body: this harness runs in the
    // public CI of consumer repos, and an uncaught error's message lands
    // in the job log (the `list` reporter), the live-failure PR comment
    // and the media-roundtrip artifact. A caller that needs the body
    // reads `err.responseBody`, which none of those print.
    const err = new Error(`GitHub API ${res.status} ${res.statusText} on ${url}`);
    err.status = res.status;
    err.responseBody = body;
    if (!(attempt < maxRetries && isTransientStatus(res.status, body))) throw err;

    // Honor Retry-After when sent (rate limits do), capped to the
    // per-attempt ceiling so a pathological header can't park us
    // indefinitely; otherwise jittered exponential backoff.
    const retryAfterMs = parseRetryAfterMs(res.headers && res.headers.get("retry-after"));
    const delayMs =
      retryAfterMs != null
        ? Math.min(retryAfterMs, retryMaxMs)
        : backoffDelayMs(attempt, retryBaseMs, retryMaxMs);
    attempt += 1;
    console.warn(
      `[gh] transient ${res.status} on ${url}; retry ${attempt}/${maxRetries} after ${delayMs}ms`,
    );
    await _sleep(delayMs);
  }
}

/**
 * Poll until a PR is opened (or updated) by Decap on the configured branch.
 *
 * Decap's editorial_workflow sets a fixed PR body and a title derived from
 * the collection + slug — neither carries our run-unique marker — so
 * matching looks at the *diff*: the pulls/{N}/files patch on `filePath`
 * must contain `canaryMarker`. That is also how a stale orphan PR is told
 * apart from one Decap just refreshed for THIS run (Decap reuses the same
 * `cms/<collection>/<slug>` branch across runs, force-pushing on each save).
 */
async function waitForCmsPullRequest({
  repo = HOST_REPO,
  base,
  headBranchPrefix = "cms/",
  // Repo-relative path Decap should commit (e.g.
  // "_posts/2099-12-31-e2e-prod-mutate-<runId>.md"). Required.
  filePath,
  // A unique-per-run string embedded in the file content. Required.
  canaryMarker,
  timeoutMs = 180_000,
  pollMs = 4_000,
  // Auto-label the matched PR `automated-test` so sweep-stale-cms-prs.yml
  // can safely close it if the test that opened it crashes before
  // auto-merge fires: without it the sweep has to be conservative about
  // cms/posts/*, cms/tags/*, etc. where real editor drafts can live (run
  // #25473398494 / PR #305 was exactly this case: prod-mutate spec opened a
  // cms/posts/2099-… PR, auto-merge couldn't fire because of unrelated
  // check failures, PR sat 30+ min). Failure to label is non-fatal.
  autoLabelTest = true,
} = {}) {
  if (!canaryMarker) {
    throw new Error("waitForCmsPullRequest needs a canaryMarker to disambiguate the PR.");
  }
  if (!filePath) {
    throw new Error("waitForCmsPullRequest needs a filePath to identify the right cms/... PR.");
  }
  return pollUntil(
    timeoutMs,
    pollMs,
    async () => {
      const prs = await gh(
        `/repos/${repo}/pulls?state=open&base=${encodeURIComponent(base)}&per_page=50`,
      );
      const candidates = prs.filter(
        (pr) => pr.head && typeof pr.head.ref === "string" && pr.head.ref.startsWith(headBranchPrefix),
      );
      for (const pr of candidates) {
        const files = await gh(`/repos/${repo}/pulls/${pr.number}/files?per_page=100`);
        const hit = files.find(
          (f) => f.filename === filePath && typeof f.patch === "string" && f.patch.includes(canaryMarker),
        );
        if (!hit) continue;
        if (autoLabelTest) {
          try {
            // Marker semantics, not event semantics: no workflow
            // `on: labeled`-triggers off `automated-test`, and this routinely
            // re-matches an ALREADY-labeled PR, so a remove+re-add would only
            // burn extra editorial-workflow runs.
            await addLabel({ repo, prNumber: pr.number, label: "automated-test", refireIfPresent: false });
          } catch (e) {
            console.warn(
              `[waitForCmsPullRequest] could not label PR #${pr.number} automated-test: ${describeError(e)}`,
            );
          }
        }
        return pr;
      }
      return undefined;
    },
    () => [
      `Timed out waiting for Decap to open a ${headBranchPrefix}* PR with a ${filePath} change containing marker ${canaryMarker}`,
      {
        waitingFor: `Decap to open ${headBranchPrefix}* PR (marker ${canaryMarker} on ${filePath})`,
        kind: "pr-open",
      },
    ],
  );
}

async function addLabel({
  repo = HOST_REPO,
  prNumber,
  label,
  // Verify-and-retry (run 28761772021 / PR #2469 investigation): every
  // label writer in this repo is additive and a genuine clobber of
  // `cms/ready` has never been observed; what #2469 DID turn up was a
  // diagnostic (scripts/diagnose-stuck-pr.js) that claimed the label was
  // missing without ever checking. So don't just trust the POST's 2xx —
  // re-read the issue and confirm `label` stuck, so a genuine application
  // failure (a future racing writer, or a slow GitHub read replica)
  // surfaces here immediately with a clear error, instead of silently,
  // 25 minutes later, as a mystifying waitForMerge timeout.
  verifyRetries = 3,
  verifyDelayMs = 2_000,
  // Event re-fire (adamdaniel PR #2484): POSTing a label that is ALREADY on
  // the issue emits NO `labeled` webhook — and cms-editorial-workflow.yml's
  // auto-merge-when-ready job triggers ONLY on `labeled`. Decap re-saves
  // force-push a NEW head into the already-open, already-cms/ready PR
  // (#2484's timeline: `cms/ready` labeled 04:29:39, `head_ref_force_pushed`
  // 05:16:08 with NO subsequent labeled event), so the new head got no
  // auto-merge evaluation at all and waitForMerge timed out at 05:42. So
  // the default contract is "guarantee a fresh labeled event": if `label`
  // is already present, remove it and re-add it. Callers that want pure
  // marker semantics (the `automated-test` sweep flag) pass false.
  refireIfPresent = true,
  _gh = gh,
} = {}) {
  // Mutating POST — opt into the bounded transient-retry (#1771 step 1).
  // The read-pollers keep retries:0 because they loop on their own deadlines.
  const post = () =>
    _gh(`/repos/${repo}/issues/${prNumber}/labels`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ labels: [label] }),
      retries: 5,
    });
  const readNames = async () => labelNames((await _gh(`/repos/${repo}/issues/${prNumber}`)).labels);

  if (refireIfPresent) {
    let names = [];
    try {
      names = await readNames();
    } catch (e) {
      // Best-effort: worst case we reproduce the old no-event behavior once,
      // and the verify loop below still guarantees the label itself.
      console.warn(
        `[addLabel] pre-read of #${prNumber} labels failed (${describeError(e)}); POSTing without re-fire check.`,
      );
    }
    if (names.includes(label)) {
      console.warn(
        `[addLabel] "${label}" already on #${prNumber} — removing and re-adding so a ` +
          `fresh labeled event fires for the current head (PR #2484 class: a re-save ` +
          `force-push emits no labeled event when the label is already present).`,
      );
      try {
        await _gh(`/repos/${repo}/issues/${prNumber}/labels/${encodeURIComponent(label)}`, {
          method: "DELETE",
          retries: 5,
        });
      } catch (e) {
        // 404 = someone removed it between our read and this DELETE — the
        // POST below then fires a fresh labeled event anyway.
        if (!e || e.status !== 404) throw e;
      }
    }
  }

  const result = await post();
  for (let attempt = 1; attempt <= verifyRetries; attempt++) {
    if ((await readNames()).includes(label)) return result;
    if (attempt === verifyRetries) break;
    console.warn(
      `[addLabel] "${label}" not yet visible on #${prNumber} after POST ` +
        `(attempt ${attempt}/${verifyRetries}); re-POSTing and retrying.`,
    );
    await sleep(verifyDelayMs);
    await post();
  }
  throw new Error(
    `addLabel: POST for "${label}" on #${prNumber} returned success ${verifyRetries} ` +
      `time(s) but the label never became visible on a re-read afterward — a genuine ` +
      `application failure, not a read-after-write lag.`,
  );
}

async function getPullRequest({ repo = HOST_REPO, prNumber }) {
  return gh(`/repos/${repo}/pulls/${prNumber}`);
}

// POST a workflow_dispatch for `workflow` on `ref`, riding out a burst of
// GitHub 5xx. adamdaniel.ai run 45642923359 got three 500s in a row with
// the old retries:2 on gh()'s 1s/2s backoff (about 3s in all), so this
// retries four times on a 5s base capped at 30s per attempt: up to 65s of
// backoff (5, 10, 20, 30s ceilings, full jitter). A 5xx can still have
// been accepted, so a caller must identify its run by id ordering, not
// count runs. The endpoint answers 204 with an empty body; gh() surfaces
// that as a SyntaxError, which here is the success it is (#1130 item 4).
const DISPATCH_RETRIES = 4;
const DISPATCH_RETRY_BASE_MS = 5000;
const DISPATCH_RETRY_MAX_MS = 30_000;
// Worst case a dispatchWorkflow call can spend before returning: the sum of
// the backoff ceilings plus a generous allowance for the five requests. A
// caller that must finish before a deadline budgets for this.
const DISPATCH_WORST_CASE_MS =
  Array.from({ length: DISPATCH_RETRIES }, (_, i) =>
    Math.min(DISPATCH_RETRY_BASE_MS * 2 ** i, DISPATCH_RETRY_MAX_MS),
  ).reduce((a, b) => a + b, 0) +
  60_000;
async function dispatchWorkflow({ repo = HOST_REPO, workflow, ref = "main", inputs, _sleep } = {}) {
  if (!workflow) throw new Error("dispatchWorkflow needs a workflow file name.");
  try {
    await gh(`/repos/${repo}/actions/workflows/${encodeURIComponent(workflow)}/dispatches`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(inputs ? { ref, inputs } : { ref }),
      retries: DISPATCH_RETRIES,
      retryBaseMs: DISPATCH_RETRY_BASE_MS,
      retryMaxMs: DISPATCH_RETRY_MAX_MS,
      ...(_sleep ? { _sleep } : {}),
    });
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
  }
}

// The newest PR (any state) whose head is `branch` and that was created at or
// after `createdAfter` (epoch ms or ISO), as the single-PR GET response, or
// null when there is none. For a spec that publishes through Decap without
// learning the PR number: it gives makeDeployQueueExtender a `getPr`, so a
// timeout can say "the PR never merged" instead of blaming the deploy chain
// (#1130 item 3). `createdAfter` keeps a stale PR from an earlier run on the
// same `cms/<collection>/<slug>` branch from being mistaken for this one.
async function getLatestPrForBranch({ repo = HOST_REPO, branch, createdAfter, _gh = gh }) {
  if (!branch) throw new Error("getLatestPrForBranch needs a branch.");
  const owner = repo.split("/")[0];
  const prs = await _gh(
    `/repos/${repo}/pulls?head=${encodeURIComponent(`${owner}:${branch}`)}&state=all&sort=created&direction=desc&per_page=10`,
  );
  const since = toMs(createdAfter);
  const match = (Array.isArray(prs) ? prs : []).find((pr) => {
    if (!Number.isFinite(since)) return true;
    const created = Date.parse((pr && pr.created_at) || "");
    return Number.isFinite(created) && created >= since;
  });
  // The list response lacks `merged`; the single-PR GET carries it (and
  // merged_at, labels, auto_merge, head.sha), which is what the extender reads.
  return match ? _gh(`/repos/${repo}/pulls/${match.number}`) : null;
}

// A file's text as it exists at `ref` (a branch, or the head sha of a PR),
// read through the contents API. Read-only. The ref is encoded; the path is
// encoded per segment so its `/` separators survive.
async function getFileTextAtRef({ repo = HOST_REPO, filePath, ref }) {
  if (!filePath || !ref) throw new Error("getFileTextAtRef needs a filePath and a ref.");
  const file = await gh(
    `/repos/${repo}/contents/${filePath.split("/").map(encodeURIComponent).join("/")}?ref=${encodeURIComponent(ref)}`,
  );
  if (!file || typeof file.content !== "string" || file.encoding !== "base64") {
    throw new Error(`getFileTextAtRef: ${filePath}@${ref} did not come back as a base64 file.`);
  }
  return Buffer.from(file.content, "base64").toString("utf8");
}

async function waitForMerge({
  repo = HOST_REPO,
  prNumber,
  // 5 minutes — happy-path auto-merges fire in <1 min once required checks
  // settle; when something IS broken, a faster failure beats a longer wait
  // that ends in the same error. Callers that go through the full
  // editorial-workflow chain (cms-fixture-pr.js helpers) pass their own.
  timeoutMs = 300_000,
  pollMs = 8_000,
} = {}) {
  return pollUntil(
    timeoutMs,
    pollMs,
    async () => {
      const pr = await getPullRequest({ repo, prNumber });
      if (pr.merged) return pr;
      if (pr.state === "closed") throw new Error(`PR #${prNumber} was closed without merging.`);
      return undefined;
    },
    () => [
      `Timed out waiting for PR #${prNumber} to merge.`,
      { waitingFor: `PR #${prNumber} to merge`, kind: "merge", waitPrNumber: prNumber },
    ],
  );
}

async function waitForAutoMergeEnabled({
  repo = HOST_REPO,
  prNumber,
  // The cms-editorial-workflow.yml `auto-merge-when-ready` job runs on the
  // `labeled` event addLabel fires; its cold start regularly exceeds 90s.
  timeoutMs = 180_000,
  pollMs = 4_000,
} = {}) {
  return pollUntil(
    timeoutMs,
    pollMs,
    async () => {
      const pr = await getPullRequest({ repo, prNumber });
      return pr.auto_merge && pr.auto_merge.enabled_by ? pr : undefined;
    },
    () => [
      `Timed out waiting for auto-merge to be enabled on PR #${prNumber}.`,
      {
        waitingFor: `auto-merge to be enabled on PR #${prNumber}`,
        kind: "auto-merge-enabled",
        waitPrNumber: prNumber,
      },
    ],
  );
}

async function waitForWorkflowRun({
  repo = HOST_REPO,
  workflow,
  headSha,
  branch,
  timeoutMs = 600_000,
  pollMs = 12_000,
  expectedConclusion = "success",
} = {}) {
  // `cms-editorial-workflow.yml` has `cancel-in-progress: true` keyed on PR
  // number, so every Decap force-push while saving cancels the in-flight
  // validate-content run and starts a new one. Treating the first
  // `cancelled` as a hard failure made the publish-loop spec a coin flip,
  // so remember cancelled run IDs and keep polling for a NEWER run. Only
  // other terminal conclusions are hard failures.
  let lastSeen = null;
  const cancelledSeen = new Set();
  const on = branch || headSha;
  return pollUntil(
    timeoutMs,
    pollMs,
    async () => {
      const params = new URLSearchParams();
      if (branch) params.set("branch", branch);
      if (headSha) params.set("head_sha", headSha);
      params.set("per_page", "20");
      const data = await gh(`/repos/${repo}/actions/workflows/${workflow}/runs?${params}`);
      const runs = data.workflow_runs || [];
      if (runs.length === 0) return undefined;
      // Search the whole page, not runs[0]: when two runs share a created_at
      // (the opened+labeled webhook race), the API consistently returns one
      // ordering, and if the cancelled one is first, polling runs[0] would
      // never see the success sibling at runs[1].
      const success = runs.find((r) => r.status === "completed" && r.conclusion === expectedConclusion);
      if (success) return success;
      lastSeen = runs[0];
      if (lastSeen.status !== "completed") return undefined;
      if (lastSeen.conclusion !== "cancelled") {
        throw new Error(
          `Workflow ${workflow} on ${on} completed with conclusion=${lastSeen.conclusion} (expected ${expectedConclusion}).`,
        );
      }
      cancelledSeen.add(lastSeen.id);
      console.info(
        `[waitForWorkflowRun] ${workflow} run ${lastSeen.id} on ${on} was cancelled — waiting for a newer run to land.`,
      );
      return undefined;
    },
    () => [
      `Timed out waiting for ${workflow} on ${on}; last seen ${
        lastSeen ? `${lastSeen.status}/${lastSeen.conclusion}` : "no runs"
      }${
        cancelledSeen.size > 0
          ? ` (also saw ${cancelledSeen.size} cancelled run(s) before timeout)`
          : ""
      }.`,
      { waitingFor: `${workflow} on ${on} (expected ${expectedConclusion})`, kind: "workflow" },
    ],
  );
}

async function fetchPublicUrl(url, { timeoutMs = 240_000, pollMs = 6_000, expectContent } = {}) {
  return pollUntil(
    timeoutMs,
    pollMs,
    async () => {
      try {
        const res = await fetch(url, { cache: "no-store" });
        if (res.ok) {
          const body = await res.text();
          if (!expectContent || body.includes(expectContent)) return body;
        }
      } catch (_) {
        /* network blip — keep polling */
      }
      return undefined;
    },
    () => [
      `Timed out waiting for ${url} to expose ${expectContent ? JSON.stringify(expectContent) : "200 OK"}.`,
      { waitingFor: `URL ${url} to serve ${expectContent ? "expected content" : "200 OK"}`, kind: "url" },
    ],
  );
}

async function getDefaultBranchHeadSha({ repo = HOST_REPO, branch = "main" } = {}) {
  const ref = await gh(`/repos/${repo}/git/refs/heads/${encodeURIComponent(branch)}`);
  return ref.object && ref.object.sha;
}

// #1723 Cat 1: lane ACTIVITY for makeDeployQueueExtender. The `production`
// lane (deploy-production.yml, `cancel-in-progress: false`) serializes
// EVERY deploy repo-wide, so a loop spec's own canary deploy can sit queued
// behind a backlog far longer than the per-spec URL-reflect budget — the
// dominant in-spec timeout flake.
//
// A SINGLE-INSTANT in_progress+queued count is too blunt: this repo deploys
// every few minutes, so a probe landing in a gap between deploys wrongly
// concludes "the chain never fired" (observed: prod-mutate run 26487434047
// — deploys ran at :41/:47/:56 but the probe at :56:19 caught a gap). So:
//   inFlight = in_progress + queued right now
//   recent   = runs created/updated within `recentWindowMs`
// "Genuinely idle" = inFlight 0 AND recent 0.
//
// #21: `recent` is anchored to "now", so once the budget elapses
// >recentWindowMs AFTER the spec's OWN deploy completed, the lane reads
// quiescent and a real URL-not-served failure is mis-diagnosed as "chain
// never fired" (adamdaniel.ai run 26926552300). Pass `mergedAt` (epoch ms
// or ISO = the create PR's merged_at) and the result also carries
//   runsSinceMerge            = runs with created_at >= mergedAt
//   deployCompletedSinceMerge = at least one of those has COMPLETED
// which is conclusive (the deploy fired + finished — the failure is an
// S3/CloudFront problem) regardless of the window. An unparseable
// mergedAt falls back to the window-only signal (runsSinceMerge 0).
async function deployLaneActivity({
  repo = HOST_REPO,
  workflow = "deploy-production.yml",
  recentWindowMs = 5 * 60 * 1000,
  mergedAt,
} = {}) {
  const runsUrl = `/repos/${repo}/actions/workflows/${encodeURIComponent(workflow)}/runs`;
  let inFlight = 0;
  for (const status of ["in_progress", "queued"]) {
    inFlight += ((await gh(`${runsUrl}?status=${status}&per_page=50`)).workflow_runs || []).length;
  }
  const since = Date.now() - recentWindowMs;
  const runs = (await gh(`${runsUrl}?per_page=20`)).workflow_runs || [];
  const recent = runs.filter((r) => {
    const t = Date.parse(r.updated_at || r.created_at || "");
    return Number.isFinite(t) && t >= since;
  }).length;

  let runsSinceMerge = 0;
  let deployCompletedSinceMerge = false;
  const mergedAtMs = toMs(mergedAt);
  if (Number.isFinite(mergedAtMs)) {
    for (const r of runs) {
      const created = Date.parse(r.created_at || "");
      if (!Number.isFinite(created) || created < mergedAtMs) continue;
      runsSinceMerge += 1;
      if (r.status === "completed") deployCompletedSinceMerge = true;
    }
  }
  return { inFlight, recent, runsSinceMerge, deployCompletedSinceMerge };
}

// Build an `onBudgetExhausted` callback for deploy-pill.js's
// waitForChangeReflected (#1723 Cat 1 + #21). When the per-spec
// URL-reflect budget elapses, this probes the deploy lane's ACTIVITY and
// decides whether to extend (backlog draining) or give up (real failure).
//
// #21 — judge against the SPEC'S OWN deploy, not a sliding wall-clock
// window. Pass `mergedAt` (the create PR's merged_at — epoch ms or ISO
// string) or `getMergedAt` (an async getter, for a merge that lands
// DURING the reflect wait). Verdicts, in priority order:
//   1. a deploy-production run created_at>=mergedAt that COMPLETED
//      → CONCLUSIVE: the chain is healthy and the failure is URL-not-served
//        (S3 sync / CloudFront): { kind: 'deploy-completed-url-missing',
//        realMiss: false }, stop extending. (The pre-#21 false negative:
//        this used to read "lane QUIESCENT" once >recentWindowMs had
//        elapsed and wrongly declared a real miss.)
//   2. a deploy for this merge still in-flight/queued (or, without a
//      mergedAt, a lane that's in-flight OR recently-active) → a
//      proportional extension: waiting longer is correct, not flaky.
//   3. NO deploy run created_at>=mergedAt AND the lane idle → the chain
//      never fired: { kind: 'no-deploy-fired', realMiss: true }, stop.
//   - probe error → grant ONE conservative extension rather than
//     false-failing on a transient API blip.
// The latest verdict is `extender.verdict`, so deploy-pill.js's timeout
// message can self-report the true failure leg. Bounded by
// `maxTotalExtendMs` (and by waitForChangeReflected's own `maxExtensions`
// round cap). `activity` is injectable for unit tests.
//
// #215 — DON'T BLAME THE DEPLOY CHAIN WHILE THE PR IS STILL UNMERGED: the
// lane is LEGITIMATELY idle until the cms PR merges. That's the live #1815
// media-roundtrip failure (~907s, "NO deploy-production run fired") when
// the canary auto-merge was merely slow. Pass `getPr` (an async getter for
// the PR object) and the extender asks the LIST-FREE question "has it
// merged?" before recording a real miss:
//   - unmerged + a not-completed check-run → 'pr-awaiting-required-check'
//   - unmerged + a completed non-green check-run → 'pr-required-check-red'
//   - unmerged + everything green → 'pr-awaiting-required-check' (the
//     merge mechanism itself hasn't landed it yet)
// all `realMiss: false`, each with a bounded extension.
//
// Deliberately NOT the `requiredContexts` list #215 proposed: there is no
// single source of that list in this repo (the harness default is the bare
// ['validate-content'] feature-branch subset; one consumer's nudge caller
// lists 6 contexts in `<caller job> / <reusable job>` form, another lists
// 1, and the platform's own example caller still ships a stale 9-context
// list matching no real check-run name), and headChecksTrulyGreen THROWS
// on an empty list. Check-run STATE alone distinguishes "awaiting" from
// "red" with no list at all.
//
// BACK-COMPAT: with `getPr` ABSENT the extender behaves EXACTLY as before
// — every one of the 13 bare call sites keeps today's verdicts.
//
// DISPATCH GRACE — a merge anchor younger than `dispatchGraceMs` with no
// deploy run for it yet is 'merged-awaiting-deploy-dispatch' (realMiss
// false, bounded extension), not 'no-deploy-fired': GitHub creates the
// push-triggered deploy run asynchronously. Unanchored calls are unaffected.
function makeDeployQueueExtender({
  repo = HOST_REPO,
  workflow = "deploy-production.yml",
  perDeployMs = 5 * 60 * 1000,
  minExtendMs = 3 * 60 * 1000,
  maxTotalExtendMs = 30 * 60 * 1000,
  recentWindowMs = 5 * 60 * 1000,
  // adamdaniel.ai run 39299445166 merged its delete PR at 18:24:58 and
  // deploy-production's run appeared at 18:27:02 (124s later), after the
  // spec's budget had already expired at 18:26:10.
  dispatchGraceMs = 5 * 60 * 1000,
  mergedAt,
  getMergedAt,
  // #215: async () => PR object | null. When supplied it is the single
  // source for the merge anchor too (mergedAt is derived from
  // pr.merged_at), so a caller need only pass this one thing.
  getPr,
  activity,
  _gh = gh,
  _now = Date.now,
} = {}) {
  let extendedTotal = 0;
  // A failed getter means "no info", never a louder verdict.
  const quietly = async (fn) => {
    try {
      return await fn();
    } catch (_) {
      return undefined;
    }
  };
  const resolveMergedAt = async (pr) => {
    // getPr wins when supplied — an unmerged PR has no merged_at, which is
    // exactly the unanchored state the #215 verdicts then explain.
    if (typeof getPr === "function") return (pr && pr.merged_at) || undefined;
    if (mergedAt != null && mergedAt !== "") return mergedAt;
    return typeof getMergedAt === "function" ? quietly(getMergedAt) : undefined;
  };
  // Same paginated check-runs read headChecksTrulyGreen uses (NOT that
  // helper itself — it throws on an empty requiredContexts, and #215 is
  // deliberately list-free).
  const fetchCheckRuns = async (sha) => {
    if (!sha) return [];
    const out = [];
    for (let page = 1; ; page++) {
      const data = await _gh(
        `/repos/${repo}/commits/${encodeURIComponent(sha)}/check-runs?per_page=100&page=${page}`,
      );
      const runs = (data && data.check_runs) || [];
      out.push(...runs);
      if (runs.length < 100) return out;
    }
  };
  // #215: the PR-state verdict, or null when there is no PR info or the PR
  // HAS merged — in which case the caller keeps today's 'no-deploy-fired'.
  //
  // #386: "all checks green, awaiting the merge mechanism" is what a publish
  // stuck on GitHub's own merge queue produces — and ALSO what a
  // `doPublish()` that never armed at all (the toolbar's two silent failure
  // outcomes, see e2e/cms-editor-ui.js's
  // PUBLISH_NOT_READY_TEXT/PUBLISH_REJECTED_TEXT) looks like: an open PR
  // with green checks and no `cms/ready`. Carrying the PR's own LABELS and
  // `auto_merge` state (free on the single-PR GET) lets the failure message
  // tell them apart instead of one 34-minute mystery (adamdaniel.ai run
  // 33573287045).
  const unmergedPrVerdict = async (pr) => {
    if (!pr || pr.merged || pr.merged_at) return null;
    const prNumber = pr.number;
    const verdict = (kind, why) => ({
      kind,
      realMiss: false,
      prNumber,
      why,
      labels: labelNames(pr.labels),
      autoMerge: Boolean(pr.auto_merge),
    });
    const awaiting = (why) => verdict("pr-awaiting-required-check", why);
    let runs;
    try {
      runs = await fetchCheckRuns(pr.head && pr.head.sha);
    } catch (e) {
      // A probe failure must never be upgraded to a real miss — we already
      // know the load-bearing fact (the PR has not merged).
      return awaiting(
        `PR #${prNumber} has not merged; its check-run probe failed (${describeError(e)}), so which check is pending is unknown`,
      );
    }
    const pending = runs.find((r) => r.status !== "completed");
    if (pending) {
      return awaiting(`PR #${prNumber} has not merged: check "${pending.name}" is ${pending.status}`);
    }
    const red = runs.find((r) => !isGreen(String(r.conclusion || "").toUpperCase()));
    if (red) {
      return verdict(
        "pr-required-check-red",
        `PR #${prNumber} cannot merge: check "${red.name}" concluded ${red.conclusion}`,
      );
    }
    return awaiting(
      `PR #${prNumber} has not merged although all ${runs.length} check-run(s) on its head sha are green — it is awaiting the merge mechanism (auto-merge / nudge)`,
    );
  };
  const secs = (ms) => Math.round(ms / 1000);
  const extender = async ({ elapsedMs = 0, extensionCount = 0 } = {}) => {
    const remaining = maxTotalExtendMs - extendedTotal;
    const extend = (ms) => {
      const grant = Math.min(ms, remaining);
      extendedTotal += grant;
      return grant;
    };
    const ext = `ext #${extensionCount + 1}`;
    const pr = typeof getPr === "function" ? await quietly(getPr) : undefined;
    // Resolved before the ceiling check so a 'no-deploy-fired' verdict on
    // either path can say whether a merge was actually seen (#1130 item 3).
    const ma = await resolveMergedAt(pr);
    const anchored = ma != null && ma !== "";
    // #1130 item 3: `mergeConfirmed` is false when nothing proved the cms PR
    // merged (a bare call site, or getPr found no PR). deploy-pill.js then
    // must not say "no deploy fired for your merge" about a PR that may
    // never have merged (adamdaniel.ai run 45494556461).
    const noDeployFired = () => ({ kind: "no-deploy-fired", realMiss: true, mergeConfirmed: anchored });
    if (remaining <= 0) {
      console.warn(
        `[deploy-queue] hit the ${secs(maxTotalExtendMs)}s extension ceiling for the ${workflow} lane; failing as a real miss.`,
      );
      // Preserve any verdict already recorded; otherwise a stuck lane is a
      // real miss — unless the PR is still unmerged, in which case only the
      // verdict TEXT improves (the budget is spent either way). #215.
      if (!extender.verdict) extender.verdict = (await unmergedPrVerdict(pr)) || noDeployFired();
      return 0;
    }
    let act;
    try {
      act = activity ? await activity() : await deployLaneActivity({ repo, workflow, recentWindowMs, mergedAt: ma });
    } catch (e) {
      const grant = extend(minExtendMs);
      console.warn(
        `[deploy-queue] could not probe the ${workflow} lane (${describeError(e)}); granting a conservative ${secs(grant)}s extension (${ext}).`,
      );
      return grant;
    }
    const count = (k) => (act && Number.isFinite(act[k]) && act[k]) || 0;
    const inFlight = count("inFlight");
    const recent = count("recent");
    const runsSinceMerge = count("runsSinceMerge");

    // (1) CONCLUSIVE — the spec's own deploy fired + finished (#21).
    if (anchored && act && act.deployCompletedSinceMerge) {
      extender.verdict = { kind: "deploy-completed-url-missing", realMiss: false, runsSinceMerge };
      console.warn(
        `[deploy-queue] URL still not reflected after ${secs(elapsedMs)}s, but a ${workflow} run created after the merge has COMPLETED — the deploy fired + finished; this is URL-not-served (S3 sync / CloudFront), NOT a chain miss. Failing fast with the right diagnosis (#21).`,
      );
      return 0;
    }

    // (3) Nothing deploying. Anchored, "nothing for THIS merge" is the
    // precise signal (a PRIOR unrelated deploy in the window does not
    // count); unanchored, the legacy inFlight/recent quiescence test.
    if (inFlight <= 0 && (anchored ? runsSinceMerge : recent) <= 0) {
      // #215: an idle lane is EXPECTED while the cms PR is unmerged, so ask
      // before blaming the chain. The extension is double-bounded (here and
      // by waitForChangeReflected's maxExtensions), so it CANNOT be endless.
      const pending = await unmergedPrVerdict(pr);
      if (pending) {
        extender.verdict = pending;
        const grant = extend(minExtendMs);
        console.warn(
          `[deploy-queue] URL still not reflected after ${secs(elapsedMs)}s and the ${workflow} lane is idle, but ${pending.why} — an unmerged PR cannot have a deploy, so this is NOT a chain miss; extending ${secs(grant)}s (${ext}, ${secs(extendedTotal)}s total) (#215).`,
        );
        return grant;
      }
      // The PR merged only moments ago: GitHub may not have created the
      // push-triggered deploy run yet (observed lag: 124s).
      const mergedAtMs = toMs(ma);
      const sinceMergeMs = _now() - mergedAtMs;
      if (anchored && Number.isFinite(mergedAtMs) &&sinceMergeMs >= 0 && sinceMergeMs < dispatchGraceMs) {
        extender.verdict = { kind: "merged-awaiting-deploy-dispatch", realMiss: false, sinceMergeMs };
        const grant = extend(minExtendMs);
        console.warn(
          `[deploy-queue] URL still not reflected after ${secs(elapsedMs)}s and no ${workflow} run exists for this merge yet, but the merge landed only ${secs(sinceMergeMs)}s ago — the push-triggered run may not be created yet; extending ${secs(grant)}s (${ext}, ${secs(extendedTotal)}s total).`,
        );
        return grant;
      }
      // A merged PR (or no getPr) with an idle lane and no deploy for it IS
      // the genuine chain miss. This path MUST stay reachable — if
      // 'no-deploy-fired' became unreachable a real miss would turn into
      // silence, the opposite of #215's intent.
      extender.verdict = noDeployFired();
      console.warn(
        `[deploy-queue] URL still not reflected after ${secs(elapsedMs)}s and ${
          anchored
            ? `NO ${workflow} run fired for this merge`
            : `the ${workflow} lane is QUIESCENT (0 in flight, 0 in the last ${secs(recentWindowMs)}s)`
        } — the deploy-triggering chain never fired; failing as a real miss.`,
      );
      return 0;
    }

    // (2) Active or recently-cycling / deploy queued for the merge: extend.
    extender.verdict = { kind: "deploy-in-flight", realMiss: false, runsSinceMerge };
    const units = Math.max(inFlight, anchored ? runsSinceMerge : 0, 1);
    const grant = extend(Math.max(perDeployMs * units, minExtendMs));
    console.warn(
      `[deploy-queue] URL not yet reflected after ${secs(elapsedMs)}s, but the ${workflow} lane is active (${inFlight} in flight, ${recent} recent, ${runsSinceMerge} for this merge) — extending ${secs(grant)}s (${ext}, ${secs(extendedTotal)}s total).`,
    );
    return grant;
  };
  extender.verdict = null; // until the extender first runs
  return extender;
}

// Port of cms-automerge-nudge.yml's headIsTrulyGreen (:205-260) as a pure
// JS helper, using the raw gh() fetch wrapper. Returns { ok, why? }.
// `requiredContexts` is the FEATURE-BRANCH ruleset's required check set
// (the cms-feature-branches ruleset stores it as the BARE name
// 'validate-content') — deliberately a strict subset/different list from
// main.json; callers must NOT pass the larger cron-nudge/main list
// (e2e-admin, preview-media, finalize…), which the feature-branch ruleset
// never enforces and which would never appear on a cms/* sub-PR head sha →
// permanent "missing on head sha".
//
// CORRECTION #1 — suffix-tolerant context matching. The ruleset stores the
// bare context `validate-content`, but the check-RUN posted on a cms/* PR
// head sha is named `editorial / validate-content` (workflow / job), so an
// EXACT match would find nothing and recovery would never fire. A required
// context `ctx` matches a check-run (or legacy status) whose name === ctx
// OR whose last ` / `-separated segment === ctx.
async function headChecksTrulyGreen({ repo = HOST_REPO, sha, requiredContexts, _gh = gh } = {}) {
  const required = (requiredContexts || []).filter(Boolean);
  if (!sha) return { ok: false, why: "no head sha" };
  if (required.length === 0) throw new Error("headChecksTrulyGreen needs a non-empty requiredContexts.");
  const matchesCtx = (name, ctx) => name === ctx || String(name).split(" / ").pop().trim() === ctx;

  const byName = new Map();
  for (let page = 1; ; page++) {
    const data = await _gh(
      `/repos/${repo}/commits/${encodeURIComponent(sha)}/check-runs?per_page=100&page=${page}`,
    );
    const runs = data.check_runs || [];
    for (const r of runs) {
      if (!byName.has(r.name)) byName.set(r.name, []);
      byName.get(r.name).push(r);
    }
    if (runs.length < 100) break;
  }
  const legacy = new Map();
  try {
    const data = await _gh(`/repos/${repo}/commits/${encodeURIComponent(sha)}/status`);
    for (const s of data.statuses || []) legacy.set(s.context, (s.state || "").toUpperCase());
  } catch (_) { /* no legacy statuses */ }

  for (const ctx of required) {
    const runs = [];
    for (const [name, list] of byName) {
      if (matchesCtx(name, ctx)) runs.push(...list);
    }
    if (runs.length) {
      // (A) STUB HAZARD: never merge while a required run is queued/in-progress.
      const pending = runs.find((r) => r.status !== "completed");
      if (pending) return { ok: false, why: `${ctx} still ${pending.status}` };
      // Ignore CANCELLED (same-sha label-burst residue); decide on latest non-cancelled.
      const decisive = runs
        .filter((r) => (r.conclusion || "").toLowerCase() !== "cancelled")
        .sort((a, b) => new Date(a.started_at || 0) - new Date(b.started_at || 0))
        .pop();
      if (!decisive) return { ok: false, why: `${ctx}: all runs cancelled` };
      if (!isGreen((decisive.conclusion || "").toUpperCase())) return { ok: false, why: `${ctx}=${decisive.conclusion}` };
      continue;
    }
    // No check-run matched — fall back to the legacy commit-status API.
    const st = [...legacy].find(([context]) => matchesCtx(context, ctx))?.[1];
    if (st === undefined) return { ok: false, why: `${ctx} missing on head sha` };
    if (!isGreen(st)) return { ok: false, why: `${ctx}=${st}` };
  }
  return { ok: true };
}

// onBudgetExhausted recoverer for the PREVIEW loops (#82). When the URL
// hasn't reflected and the budget elapsed, fresh-requery the loop's OWN
// canary sub-PR and, if it's green-but-stuck-BLOCKED, force a synchronous
// SQUASH merge into the preview branch (its own base) — the proven nudge
// recovery for the #1812/#1815 stale snapshot. Mirrors makeDeployQueueExtender's
// (ctx)=>Promise<number> contract + .verdict self-report.
function makePreviewCanaryRecoverer({
  repo = HOST_REPO,
  base, // PR_HEAD_REF — the preview branch (for the D guard)
  requiredContexts = ["validate-content"],
  getPrNumber, // number | () => number | Promise<number>
  perDeployMs = 5 * 60 * 1000,
  minExtendMs = 3 * 60 * 1000,
  maxTotalExtendMs = 30 * 60 * 1000,
  _gh = gh,
  _headChecksTrulyGreen = headChecksTrulyGreen,
} = {}) {
  if (!base) throw new Error("makePreviewCanaryRecoverer requires base (the preview head branch).");
  if (getPrNumber == null) throw new Error("makePreviewCanaryRecoverer requires getPrNumber.");
  let extendedTotal = 0;
  const recoverer = async () => {
    const remaining = maxTotalExtendMs - extendedTotal;
    if (remaining <= 0) {
      recoverer.verdict = { kind: "no-deploy-fired", realMiss: true };
      return 0;
    }
    // Record the verdict and grant at least minExtendMs of what remains.
    const extend = (verdict, ms) => {
      recoverer.verdict = verdict;
      const g = Math.min(Math.max(ms, minExtendMs), remaining);
      extendedTotal += g;
      return g;
    };

    let prNumber;
    try {
      prNumber = typeof getPrNumber === "function" ? await getPrNumber() : getPrNumber;
    } catch (_) {
      prNumber = null;
    }
    if (!prNumber) return extend({ kind: "no-pr-yet", realMiss: false }, minExtendMs);

    let pr;
    try {
      pr = await _gh(`/repos/${repo}/pulls/${prNumber}`);
    } catch (_) {
      return extend({ kind: "probe-error", realMiss: false }, minExtendMs);
    }

    // (B) idempotency — already landed: ride out deploy-preview + CDN, never re-merge.
    if (pr.merged || pr.merged_at) return extend({ kind: "merged-awaiting-deploy", realMiss: false }, perDeployMs);
    if (pr.state === "closed") {
      recoverer.verdict = { kind: "canary-closed", realMiss: true };
      return 0;
    }

    // (D) OUR canary only: cms/* head, base === preview branch, automated-test label.
    const head = (pr.head && pr.head.ref) || "";
    const baseRef = (pr.base && pr.base.ref) || "";
    if (!head.startsWith("cms/") || baseRef !== base || !labelNames(pr.labels).includes("automated-test")) {
      return extend({ kind: "not-our-canary", realMiss: false }, minExtendMs);
    }

    // (A) fresh authority gate — every required preview context COMPLETED+green, none pending.
    let fresh;
    try {
      fresh = await _headChecksTrulyGreen({ repo, sha: pr.head && pr.head.sha, requiredContexts });
    } catch (_) {
      return extend({ kind: "probe-error", realMiss: false }, minExtendMs);
    }
    if (!fresh.ok) return extend({ kind: "checks-not-green", why: fresh.why, realMiss: false }, perDeployMs);

    // Green-but-open ⇒ the #82 stuck-BLOCKED canary. Explicit SQUASH merge
    // into its own base (the preview branch) re-evaluates mergeability fresh.
    let verdict;
    try {
      await _gh(`/repos/${repo}/pulls/${prNumber}/merge`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ merge_method: "squash" }),
        retries: 3,
      });
      verdict = { kind: "recovery-merged", realMiss: false };
    } catch (err) {
      // gh() keeps the response body ("Pull Request is already merged")
      // out of the message, in err.responseBody.
      const text = `${(err && err.message) || ""} ${(err && err.responseBody) || ""}`;
      verdict = /already merged/i.test(text)
        ? { kind: "merged-awaiting-deploy", realMiss: false }
        : { kind: "merge-retry", why: describeError(err), realMiss: false }; // transient 405/409 → next round retries
    }
    return extend(verdict, perDeployMs); // await deploy-preview + URL reflect
  };
  recoverer.verdict = null;
  return recoverer;
}

module.exports = {
  addLabel,
  deployLaneActivity,
  describeError,
  DISPATCH_WORST_CASE_MS,
  dispatchWorkflow,
  fetchPublicUrl,
  getDefaultBranchHeadSha,
  getFileTextAtRef,
  getLatestPrForBranch,
  getPullRequest,
  gh,
  headChecksTrulyGreen,
  makeDeployQueueExtender,
  makePreviewCanaryRecoverer,
  waitForAutoMergeEnabled,
  waitForCmsPullRequest,
  waitForMerge,
  waitForWorkflowRun,
};

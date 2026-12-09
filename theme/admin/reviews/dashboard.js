// The Visual Regression Reviews dashboard (index.html). A file rather than an
// inline script so the admin Content-Security-Policy needs no
// 'unsafe-inline' (#1197). Loaded last in <body>; ../cms-globals.js (the
// window.CMS_* site identity) loads first in <head>.

// window.CMS_SITE_TITLE comes from cms-globals.js, loaded first (see
// render-decap-config.rb). When present, brand the tab from the site's
// configured title; otherwise keep the neutral placeholder above.
if (window.CMS_SITE_TITLE) {
  document.title = 'Visual Regression Reviews — ' + window.CMS_SITE_TITLE;
}

// Site identity is injected at build by scripts/render-decap-config.rb
// (window.CMS_REPO / CMS_APEX / CMS_OAUTH_BASE_URL — derived from
// _config.yml's cms.repository, url host, and cms.oauth_base_url),
// mirroring how admin/index.html consumes the same globals. No
// hardcoded site identity here so the platform stays site-agnostic.
const REPO_PARTS = String(window.CMS_REPO || '').split('/');
const REPO_OWNER = REPO_PARTS[0] || '';
const REPO_NAME = REPO_PARTS[1] || '';
const APEX_DOMAIN = window.CMS_APEX || '';
const API = 'https://api.github.com';
const OAUTH_URL = (window.CMS_OAUTH_BASE_URL || '') + '/prod/auth';
// The login popup is served by the OAuth proxy, so a login message is only
// genuine if it comes from that origin AND from the popup window this page
// opened — never from any other window that can postMessage here.
const OAUTH_ORIGIN = new URL(OAUTH_URL, window.location.href).origin;
const TOKEN_KEY = 'gh_reviews_token';

// "Back to CMS" returns to the exact admin screen the owner left, not the
// admin front page (#625.9). The admin shell's Reviews link carries the
// hash it was clicked from as ?return=<hash>. Only a same-origin Decap
// route ("#/…", no whitespace/quotes/angle brackets) is honoured and it is
// always appended to the fixed "/admin/" path, so the value can never name
// another origin or path — anything else falls back to the front page.
function cmsReturnHash(search) {
  let raw = '';
  try { raw = new URLSearchParams(search || '').get('return') || ''; } catch { return ''; }
  return /^#\/[A-Za-z0-9\/_.~%:@!$()*+,;=&?-]*$/.test(raw) && raw.length <= 512 ? raw : '';
}
function cmsReturnHref(search) { return '/admin/' + cmsReturnHash(search); }
(function wireCmsReturnLinks() {
  const hash = cmsReturnHash(window.location.search);
  const back = document.getElementById('back-to-cms');
  if (back) back.setAttribute('href', cmsReturnHref(window.location.search));
  const sibling = document.getElementById('sibling-dashboard');
  if (sibling && hash) {
    sibling.setAttribute('href', sibling.getAttribute('href') + '?return=' + encodeURIComponent(hash));
  }
})();

let refreshTimer = null;

// The token (#1196): this page's own sign-in lives in sessionStorage (gone
// with the tab) and is read first, so a visitor can always replace a Decap
// token that fails; otherwise Decap's session (localStorage
// `decap-cms-user`) is used, which leaves a signed-in editor no second copy.
// Never localStorage: Decap's sign-out does not clear this page's key there.
const DECAP_USER_KEY = 'decap-cms-user';
function decapToken() {
  try {
    const user = JSON.parse(localStorage.getItem(DECAP_USER_KEY) || 'null');
    return user && typeof user.token === 'string' && user.token ? user.token : '';
  } catch { return ''; }
}
function sessionToken() {
  try { return sessionStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; }
}
function getToken() { return sessionToken() || decapToken() || null; }
function setToken(t) {
  try { sessionStorage.setItem(TOKEN_KEY, t); } catch { /* private mode: sign in again */ }
}
// Drops the copy that held the REJECTED token. The Decap session goes only
// if it still holds that exact token (a newer sign-in is kept), which also
// signs the editor out of Decap in this browser: the token is dead anyway.
function clearToken(rejected) {
  if (sessionToken() === rejected) {
    try { sessionStorage.removeItem(TOKEN_KEY); } catch { /* ignore */ }
  }
  if (decapToken() === rejected) {
    try { localStorage.removeItem(DECAP_USER_KEY); } catch { /* ignore */ }
  }
}
// Pages before #1196 left a copy in localStorage that Decap's sign-out never
// cleared: move it into sessionStorage (if none is there) and delete it.
(function migrateLegacyToken() {
  try {
    const legacy = localStorage.getItem(TOKEN_KEY);
    if (legacy === null) return;
    if (legacy && !sessionToken()) sessionStorage.setItem(TOKEN_KEY, legacy);
    localStorage.removeItem(TOKEN_KEY);
  } catch { /* storage blocked: nothing to migrate */ }
})();

async function ghFetch(path, opts = {}) {
  const token = getToken();
  const res = await fetch(`${API}${path}`, {
    ...opts,
    headers: {
      'Authorization': `token ${token}`,
      'Accept': 'application/vnd.github+json',
      ...(opts.headers || {}),
    },
  });
  if (res.status === 401) {
    clearToken(token);
    showAuth();
    throw new Error('Token expired');
  }
  return res;
}

function show(id) {
  ['auth-screen', 'dashboard', 'loading'].forEach(x => {
    document.getElementById(x).style.display = x === id ? '' : 'none';
  });
}

function showAuth() {
  show('auth-screen');
  if (refreshTimer) { clearInterval(refreshTimer); refreshTimer = null; }
}

function showToast(msg, duration) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('visible');
  setTimeout(() => el.classList.remove('visible'), duration || 3000);
}

let authHandler = null;

document.getElementById('login-btn').addEventListener('click', () => {
  const w = 600, h = 700;
  const left = (screen.width - w) / 2;
  const top = (screen.height - h) / 2;
  const popup = window.open(OAUTH_URL, 'github-auth',
    `width=${w},height=${h},left=${left},top=${top}`);

  // Decap / Netlify CMS handshake. The OAuth proxy popup
  // (oauth-proxy/lambda.py) won't release the token until it sees the
  // opener echo back its "authorizing:<provider>" message. Skipping the
  // reply leaves the popup spinning on "Completing authorisation…"
  // forever, which is what the original `e.data?.token` listener did.
  if (authHandler) window.removeEventListener('message', authHandler);
  authHandler = function handler(e) {
    if (e.origin !== OAUTH_ORIGIN || e.source !== popup) return;
    const data = e.data;
    if (typeof data !== 'string') return;

    if (data === 'authorizing:github') {
      if (popup && !popup.closed) popup.postMessage(data, OAUTH_ORIGIN);
      return;
    }

    const m = data.match(/^authorization:github:(success|error):(.*)$/s);
    if (!m) return;

    window.removeEventListener('message', handler);

    if (m[1] === 'error') {
      showToast('Authorization failed', 5000);
      if (popup && !popup.closed) popup.close();
      return;
    }

    let token;
    try { token = JSON.parse(m[2]).token; }
    catch { showToast('Authorization response was malformed', 5000); return; }

    if (!token) { showToast('Authorization succeeded but no token returned', 5000); return; }

    setToken(token);
    if (popup && !popup.closed) popup.close();
    init();
  };
  window.addEventListener('message', authHandler);
});

document.getElementById('refresh-btn').addEventListener('click', () => loadReviews(true));

async function init() {
  const token = getToken();
  if (!token) { showAuth(); return; }

  show('loading');
  try {
    const res = await ghFetch('/user');
    if (!res.ok) { showAuth(); return; }
    const user = await res.json();
    document.getElementById('user-info').textContent = `Signed in as ${user.login}`;
    show('dashboard');
    await loadReviews();
    if (refreshTimer) clearInterval(refreshTimer);
    refreshTimer = setInterval(loadReviews, 60000);
  } catch {
    showAuth();
  }
}

// Run ids decided from this page. GitHub may keep listing them as waiting
// for a few seconds, so the list hides them and the refresh is delayed.
const decidedRuns = new Set();
const REFRESH_AFTER_DECISION_MS = 4000;

// The list markup last written, and each card's place in its before/after
// viewer by run id. The 60s refresh leaves an unchanged list alone, so it
// cannot restart a video or reload a picture mid-review; when the list
// does change, the viewers reopen where they were.
let renderedList = '';
const compareState = new Map();

async function loadReviews(force) {
  const list = document.getElementById('reviews-list');

  try {
    const runsRes = await ghFetch(
      `/repos/${REPO_OWNER}/${REPO_NAME}/actions/runs?status=waiting&per_page=20`
    );
    const runsData = await runsRes.json();
    // Key on the workflow PATH, not the run's name: consumers set a
    // dynamic `run-name:` on the thin caller (per-PR titles), and the
    // API returns THAT as `name` — a name filter silently drops every
    // run, so the dashboard showed "No pending reviews" while a run
    // sat waiting (observed live on adamdaniel.ai#2554).
    // A run this tab just decided can still read `waiting` for a few
    // seconds; keep its card marked as decided instead of offering it again.
    const runs = (runsData.workflow_runs || []).filter(r =>
      r.path === '.github/workflows/visual-regression.yml' && !decidedRuns.has(r.id)
    );

    if (runs.length === 0) {
      renderedList = '';
      list.innerHTML = `
        <div class="empty-state">
          <p>&#10003;</p>
          <p>No pending regression reviews.</p>
        </div>`;
      return;
    }

    let html = '';
    let notes = '';
    // One GET /pulls/{n} per PR, shared by every waiting run of that PR.
    const prCache = new Map();
    for (const run of runs) {
      if (!Number.isSafeInteger(run.id) || run.id <= 0) continue;
      const prNum = run.pull_requests?.[0]?.number;
      if (!Number.isSafeInteger(prNum) || prNum <= 0) continue;

      if (!prCache.has(prNum)) {
        prCache.set(prNum, ghFetch(`/repos/${REPO_OWNER}/${REPO_NAME}/pulls/${prNum}`)
          .then(r => r.json()).catch(() => ({})));
      }
      const prData = await prCache.get(prNum);
      const prTitle = prData.title || `PR #${prNum}`;
      const prBranch = prData.head?.ref || '';
      const prHeadSha = prData.head?.sha || '';
      const prSha = run.head_sha?.slice(0, 7) || '';

      // Pushing a branch past a head whose run still waits at the gate
      // leaves BOTH runs waiting. Only the run for the PR's CURRENT head
      // is offered for review; an older one becomes a quiet note with no
      // Approve, so nobody approves a deploy of code the PR no longer
      // points at (jodidaniel.com#382: cards for 6a0d723 and f0064cb).
      // If the PR could not be read there is no head to compare with, so
      // the run keeps its card, as before.
      if (prHeadSha && run.head_sha !== prHeadSha) {
        const runUrl = `https://github.com/${REPO_OWNER}/${REPO_NAME}/actions/runs/${run.id}`;
        notes += `
        <p class="superseded-note" data-run-id="${run.id}" data-pr-num="${prNum}">
          #${prNum}: the waiting run for ${escapeHtml(prSha)} is superseded by
          ${escapeHtml(prHeadSha.slice(0, 7))}, the PR's current head, so it is not offered for review.
          <a href="${runUrl}" target="_blank" rel="noopener">View run</a>
        </p>`;
        continue;
      }

      let pendingDeps = [];
      try {
        const depRes = await ghFetch(
          `/repos/${REPO_OWNER}/${REPO_NAME}/actions/runs/${run.id}/pending_deployments`
        );
        pendingDeps = await depRes.json();
      } catch { continue; }

      if (!pendingDeps.length) continue;

      const videoUrl = `https://preview-pr${prNum}.${APEX_DOMAIN}/regression.mp4`;
      const diffsUrl = `https://preview-pr${prNum}.${APEX_DOMAIN}/regression.json`;
      const shotsUrl = `https://preview-pr${prNum}.${APEX_DOMAIN}/regression/`;
      const previewUrl = `https://preview-pr${prNum}.${APEX_DOMAIN}/`;
      const siteUrl = previewUrl;
      const prodUrl = `https://${APEX_DOMAIN}/`;
      const prUrl = `https://github.com/${REPO_OWNER}/${REPO_NAME}/pull/${prNum}`;
      const envId = pendingDeps[0]?.environment?.id;
      // envId lands in the card's data-env-id attribute, so it must
      // be the integer the API documents, like run.id and prNum above.
      if (!Number.isSafeInteger(envId) || envId <= 0) continue;

      html += `
        <div class="review-card" data-run-id="${run.id}" data-env-id="${envId}" data-pr-num="${prNum}">
          <div class="review-header">
            <div>
              <h3 class="review-title">
                <a href="${prUrl}" target="_blank" rel="noopener">#${prNum} ${escapeHtml(prTitle)}</a>
              </h3>
              <div class="review-meta">
                <span>${escapeHtml(prBranch)}</span>
                <span>${escapeHtml(prSha)}</span>
                <a href="${previewUrl}" target="_blank" rel="noopener" style="color:var(--primary);">Preview</a>
              </div>
            </div>
            <span class="status-badge status-waiting">Awaiting Review</span>
          </div>
          <div class="review-stats" data-diffs-url="${diffsUrl}">
            <p class="stat-pages-loading">Loading visual-diff stats…</p>
          </div>
          <div class="review-compare" data-shots-url="${shotsUrl}" data-site-url="${siteUrl}" data-prod-url="${prodUrl}"></div>
          <!-- #t=0.1: iOS Safari paints nothing for preload="metadata"
               until play; seeking a hair in makes it show a first frame. -->
          <!-- Off by default (the workflow's comparison_video input):
               shown, and its src set, only when regression.json says
               video: true; see renderCompare. -->
          <details class="review-video" hidden data-video-src="${videoUrl}#t=0.1">
            <summary>Watch as a video</summary>
            <video controls preload="none"></video>
          </details>
          <div class="review-actions">
            <button class="btn btn-approve" data-review-action="approve">Approve</button>
            <button class="btn btn-reject" data-review-action="toggle-reject">Request Changes</button>
          </div>
          <div class="reject-form">
            <label for="review-comment-${run.id}">Changes needed</label>
            <textarea id="review-comment-${run.id}" name="comment" placeholder="Describe the changes needed..."></textarea>
            <div class="reject-form-actions">
              <button class="btn btn-reject" data-review-action="reject">Submit Rejection</button>
              <button class="btn" data-review-action="toggle-reject">Cancel</button>
            </div>
          </div>
        </div>`;
    }

    const markup = (html || `
      <div class="empty-state">
        <p>&#10003;</p>
        <p>No pending regression reviews.</p>
      </div>`) + notes;
    if (!force && markup === renderedList) {
      // Nothing to redraw; only retry the stats reads that failed.
      list.querySelectorAll('.review-stats[data-failed]').forEach(renderStats);
      return;
    }
    renderedList = markup;
    // eslint-disable-next-line no-unsanitized/property -- `html` and `notes` are built above from static markup, validated integers (run.id, prNum, envId) and escapeHtml()'d API strings.
    list.innerHTML = markup;

    // Per-card visual-diff stats. Fetched separately because each
    // PR has its own regression.json on its preview subdomain — no
    // GitHub auth required, just a cross-origin GET.
    for (const node of list.querySelectorAll('.review-stats')) {
      renderStats(node);
    }
  } catch (err) {
    renderedList = '';
    list.innerHTML = `
      <div class="empty-state">
        <p>!</p>
        <p>Failed to load reviews: ${escapeHtml(err.message)}</p>
      </div>`;
  }
}

// The before/after viewer is the review. The comparison video exists only
// when the run rendered it (regression.json says video: true); then it
// stays one tap away, open when there are no pictures to compare.
function renderCompare(card, diffs) {
  const host = card.querySelector('.review-compare');
  const runId = Number(card.dataset.runId);
  if (!compareState.has(runId)) compareState.set(runId, {});
  const mounted = Boolean(diffs) &&
    window.CmsReviewCompare?.mount(host, diffs, host.dataset.shotsUrl, compareState.get(runId), {
      previewUrl: host.dataset.siteUrl,
      prodUrl: host.dataset.prodUrl,
      video: diffs.video === true,
    });
  if (diffs && diffs.video === true) {
    const details = card.querySelector('.review-video');
    const video = details.querySelector('video');
    if (!video.getAttribute('src')) video.src = details.dataset.videoSrc;
    details.hidden = false;
    if (!mounted) details.open = true;
  }
}

async function renderStats(node) {
  const url = node.dataset.diffsUrl;
  const card = node.closest('.review-card');
  let diffs = null;
  try {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    diffs = await res.json();
    const t = diffs.totals || {};
    const visuallyDifferentPages = (diffs.pages || [])
      .filter(p => p.status === 'different')
      .map(p => p.path);

    const cards = [
      { label: 'Visually different', value: t.visuallyDifferent ?? 0, cls: 'stat-different' },
      { label: 'Potentially affected', value: t.potentiallyAffected ?? 0, cls: 'stat-affected' },
      { label: 'Identical', value: t.identical ?? 0, cls: 'stat-identical' },
      // Pages the run skipped once enough differences were found: shown
      // so an approver knows how much was never compared.
      ...(t.notChecked ? [{ label: 'Not checked', value: t.notChecked, cls: 'stat-affected' }] : []),
    ];

    const grid = cards.map(c => `
      <div class="stat-card ${c.cls}">
        <p class="stat-label">${escapeHtml(c.label)}</p>
        <p class="stat-value">${escapeHtml(c.value)}</p>
      </div>`).join('');

    const pagesLine = visuallyDifferentPages.length
      ? `<p class="stat-pages">${visuallyDifferentPages.map(escapeHtml).join(' · ')}</p>`
      : '';

    // eslint-disable-next-line no-unsanitized/property -- `grid` and `pagesLine` hold static markup plus escapeHtml()'d values from regression.json; every class name is a literal above.
    node.innerHTML = `<div class="stat-grid">${grid}</div>${pagesLine}`;
    delete node.dataset.failed;
  } catch {
    // Don't make the dashboard scary just because the JSON 404s — older
    // PRs won't have one. Fall back to a quiet placeholder; the mark has
    // the next refresh retry this read without redrawing the list.
    node.innerHTML = `<p class="stat-pages-loading">Visual-diff stats not available for this run.</p>`;
    node.dataset.failed = '';
    diffs = null;
  }
  renderCompare(card, diffs);
}

function toggleReject(btn) {
  const card = btn.closest('.review-card');
  const form = card.querySelector('.reject-form');
  form.style.display = form.style.display === 'none' || !form.style.display
    ? 'block' : 'none';
}

// Shared by Approve and Submit Rejection. Both buttons are disabled for
// the whole request so a second tap cannot send a second POST, and a
// success marks the card locally rather than trusting an immediate reload.
async function decideRun(card, runId, envId, state, comment, doneToast, doneLabel) {
  const buttons = card.querySelectorAll('button');
  buttons.forEach(b => { b.disabled = true; });
  const markDecided = (label) => {
    decidedRuns.add(runId);
    const badge = card.querySelector('.status-badge');
    if (badge) {
      badge.textContent = label;
      badge.classList.remove('status-waiting');
      badge.classList.add('status-decided');
    }
    setTimeout(loadReviews, REFRESH_AFTER_DECISION_MS);
  };
  try {
    const res = await ghFetch(
      `/repos/${REPO_OWNER}/${REPO_NAME}/actions/runs/${runId}/pending_deployments`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ environment_ids: [envId], state, comment }),
      }
    );
    if (res.ok) {
      showToast(doneToast);
      markDecided(doneLabel);
      return;
    }
    const data = await res.json().catch(() => ({}));
    if (res.status === 422) {
      // Typically a gate someone already decided (a repeat tap, or another
      // tab). If the run no longer waits, say so instead of "Failed".
      const runRes = await ghFetch(`/repos/${REPO_OWNER}/${REPO_NAME}/actions/runs/${runId}`);
      const run = runRes.ok ? await runRes.json().catch(() => null) : null;
      if (run && run.status !== 'waiting') {
        showToast('Already decided');
        markDecided('Already decided');
        return;
      }
    }
    showToast(`Failed: ${data.message || res.status}`, 5000);
  } catch (err) {
    showToast(`Error: ${err.message}`, 5000);
  }
  buttons.forEach(b => { b.disabled = false; });
}

function approveRun(runId, envId, btn) {
  return decideRun(
    btn.closest('.review-card'), runId, envId, 'approved',
    'Approved via admin review dashboard', 'Regression approved', 'Approved'
  );
}

function rejectRun(runId, envId, btn) {
  const card = btn.closest('.review-card');
  const comment = card.querySelector('.reject-form textarea').value.trim()
    || 'Changes requested via admin review dashboard';
  return decideRun(card, runId, envId, 'rejected', comment, 'Changes requested', 'Changes requested');
}

// Encodes all five characters, quotes included: the values land in
// double-quoted attributes as well as text. (A textContent/innerHTML
// round trip encodes neither quote, so it is not an attribute escaper.)
function escapeHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// The review buttons carry data-review-action instead of onclick="..."
// attributes, which the admin Content-Security-Policy would block (#1197).
// The run and environment ids come from the enclosing card's data-run-id and
// data-env-id, which loadReviews writes only after checking each is a
// positive integer.
document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-review-action]');
  if (!btn) return;
  const card = btn.closest('.review-card');
  if (!card) return;
  const runId = Number(card.dataset.runId);
  const envId = Number(card.dataset.envId);
  switch (btn.dataset.reviewAction) {
    case 'approve': approveRun(runId, envId, btn); break;
    case 'reject': rejectRun(runId, envId, btn); break;
    case 'toggle-reject': toggleReject(btn); break;
  }
});

init();

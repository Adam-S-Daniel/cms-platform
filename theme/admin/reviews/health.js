// The QA Health dashboard (health.html). A file rather than an
// inline script so the admin Content-Security-Policy needs no
// 'unsafe-inline' (#1197). Loaded last in <body>; ../cms-globals.js (the
// window.CMS_* site identity) loads first in <head>.

// window.CMS_SITE_TITLE comes from cms-globals.js, loaded first (see
// render-decap-config.rb). When present, brand the tab from the site's
// configured title; otherwise keep the neutral placeholder above.
if (window.CMS_SITE_TITLE) {
  document.title = 'QA Health — ' + window.CMS_SITE_TITLE;
}

// Site identity is injected at build by scripts/render-decap-config.rb
// (window.CMS_REPO / CMS_OAUTH_BASE_URL — derived from _config.yml's
// cms.repository and cms.oauth_base_url), mirroring how admin/index.html
// consumes the same globals. No hardcoded site identity here so the
// platform stays site-agnostic.
const REPO_PARTS = String(window.CMS_REPO || '').split('/');
const REPO_OWNER = REPO_PARTS[0] || '';
const REPO_NAME = REPO_PARTS[1] || '';
const API = 'https://api.github.com';
const OAUTH_URL = (window.CMS_OAUTH_BASE_URL || '') + '/prod/auth';
// The login popup is served by the OAuth proxy, so a login message is only
// genuine if it comes from that origin AND from the popup window this page
// opened — never from any other window that can postMessage here.
const OAUTH_ORIGIN = new URL(OAUTH_URL, window.location.href).origin;
// Same key the reviews dashboard uses (sessionStorage, #1196) — sign-in there carries over.
const TOKEN_KEY = 'gh_reviews_token';
const CACHE_PREFIX = 'gh_health_cache:';
const CACHE_TTL_MS = 60 * 1000;
const REFRESH_INTERVAL_MS = 60 * 1000;

// Each workflow is identified by its filename in `.github/workflows/`.
// The label is what we render in the card header. Keep this list in
// sync with the actual workflows we care about — adding a new entry
// here adds a new tile, no other code changes needed.
const WORKFLOWS = [
  { file: 'e2e-tests.yml', label: 'E2E Tests' },
  { file: 'cms-editorial-workflow.yml', label: 'Validate Content' },
  { file: 'deploy-production.yml', label: 'Deploy to Production' },
  { file: 'canary-prod.yml', label: 'Production Canary' },
  { file: 'cms-publish-loop-prod.yml', label: 'CMS Publish Loop (prod)' },
];

let refreshTimer = null;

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

function cacheKey(file) { return `${CACHE_PREFIX}${file}`; }

function readCache(file) {
  try {
    const raw = localStorage.getItem(cacheKey(file));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.cachedAt !== 'number') return null;
    if (Date.now() - parsed.cachedAt > CACHE_TTL_MS) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeCache(file, payload) {
  try {
    localStorage.setItem(
      cacheKey(file),
      JSON.stringify({ cachedAt: Date.now(), ...payload }),
    );
  } catch {
    // localStorage quota errors aren't worth surfacing.
  }
}

function clearAllCache() {
  for (const wf of WORKFLOWS) {
    localStorage.removeItem(cacheKey(wf.file));
  }
}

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

  // Decap / Netlify CMS handshake — same handler shape as the
  // reviews dashboard. The OAuth proxy popup won't release the
  // token until it sees the opener echo back its
  // "authorizing:<provider>" message.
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

document.getElementById('refresh-btn').addEventListener('click', () => {
  // Manual refresh busts the cache so the user gets fresh data.
  clearAllCache();
  loadHealth();
});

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
    await loadHealth();
    if (refreshTimer) clearInterval(refreshTimer);
    refreshTimer = setInterval(loadHealth, REFRESH_INTERVAL_MS);
  } catch {
    showAuth();
  }
}

async function fetchWorkflowStatus(workflow) {
  const cached = readCache(workflow.file);
  if (cached) return cached;

  const path = `/repos/${REPO_OWNER}/${REPO_NAME}/actions/workflows/${workflow.file}/runs?per_page=1`;
  try {
    const res = await ghFetch(path);
    if (res.status === 404) {
      const payload = { state: 'missing' };
      writeCache(workflow.file, payload);
      return payload;
    }
    if (!res.ok) {
      // Don't cache transient errors — let the next refresh retry.
      return { state: 'error', message: `HTTP ${res.status}` };
    }
    const body = await res.json();
    const run = (body.workflow_runs || [])[0];
    if (!run) {
      const payload = { state: 'no-runs' };
      writeCache(workflow.file, payload);
      return payload;
    }
    const payload = { state: 'ok', run };
    writeCache(workflow.file, payload);
    return payload;
  } catch (err) {
    return { state: 'error', message: err.message || 'Network error' };
  }
}

function indicatorFor(run) {
  // Map the GitHub Actions run state onto our three traffic-light
  // colours. `status` differentiates queued/in_progress/completed;
  // `conclusion` is set once the run finishes (success/failure/...).
  if (!run) return { cls: 'health-unknown', label: 'unknown' };
  const status = run.status;
  if (status && status !== 'completed') {
    return { cls: 'health-progress', label: status.replace(/_/g, ' ') };
  }
  const conclusion = run.conclusion;
  if (conclusion === 'success') return { cls: 'health-success', label: 'success' };
  if (conclusion === 'failure' || conclusion === 'timed_out' || conclusion === 'startup_failure') {
    return { cls: 'health-failure', label: conclusion.replace(/_/g, ' ') };
  }
  if (conclusion === 'cancelled' || conclusion === 'skipped' || conclusion === 'neutral') {
    return { cls: 'health-unknown', label: conclusion };
  }
  return { cls: 'health-unknown', label: conclusion || 'unknown' };
}

function formatTimestamp(iso) {
  if (!iso) return '—';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    // Locale string is fine for an internal dashboard.
    return d.toLocaleString();
  } catch {
    return iso;
  }
}

function renderCard(workflow, payload) {
  if (payload.state === 'missing') {
    return `
      <div class="health-card health-card-error" data-workflow="${escapeHtml(workflow.file)}" data-state="missing">
        <div class="health-card-header">
          <h3 class="health-card-title">${escapeHtml(workflow.label)}</h3>
          <span class="health-indicator health-unknown" data-status="missing">not deployed</span>
        </div>
        <p class="health-card-message">Workflow not yet deployed to <code>${escapeHtml(workflow.file)}</code>.</p>
      </div>`;
  }
  if (payload.state === 'no-runs') {
    return `
      <div class="health-card health-card-error" data-workflow="${escapeHtml(workflow.file)}" data-state="no-runs">
        <div class="health-card-header">
          <h3 class="health-card-title">${escapeHtml(workflow.label)}</h3>
          <span class="health-indicator health-unknown" data-status="no-runs">no runs</span>
        </div>
        <p class="health-card-message">No runs recorded yet for this workflow.</p>
      </div>`;
  }
  if (payload.state === 'error') {
    return `
      <div class="health-card health-card-error" data-workflow="${escapeHtml(workflow.file)}" data-state="error">
        <div class="health-card-header">
          <h3 class="health-card-title">${escapeHtml(workflow.label)}</h3>
          <span class="health-indicator health-failure" data-status="error">API error</span>
        </div>
        <p class="health-card-message">${escapeHtml(payload.message || 'API error')}</p>
      </div>`;
  }

  const run = payload.run;
  const indicator = indicatorFor(run);
  const runNumber = run.run_number != null ? `#${run.run_number}` : '—';
  const timestamp = formatTimestamp(run.created_at);
  const url = run.html_url || `https://github.com/${REPO_OWNER}/${REPO_NAME}/actions/workflows/${encodeURIComponent(workflow.file)}`;

  return `
    <div class="health-card" data-workflow="${escapeHtml(workflow.file)}" data-state="ok">
      <div class="health-card-header">
        <h3 class="health-card-title">${escapeHtml(workflow.label)}</h3>
        <span class="health-indicator ${indicator.cls}" data-status="${escapeHtml(indicator.label)}">${escapeHtml(indicator.label)}</span>
      </div>
      <div class="health-card-meta">
        <div class="health-card-meta-row">
          <span class="health-card-meta-label">Run</span>
          <span class="health-card-meta-value">${escapeHtml(runNumber)}</span>
        </div>
        <div class="health-card-meta-row">
          <span class="health-card-meta-label">Created</span>
          <span class="health-card-meta-value">${escapeHtml(timestamp)}</span>
        </div>
      </div>
      <a class="health-card-link" href="${escapeHtml(url)}" target="_blank" rel="noopener">View on GitHub &rarr;</a>
    </div>`;
}

async function loadHealth() {
  const list = document.getElementById('health-list');

  // Kick off all five fetches concurrently. Each handles its own
  // errors so one slow / failing workflow doesn't block the rest.
  const results = await Promise.all(
    WORKFLOWS.map((wf) => fetchWorkflowStatus(wf).then((payload) => ({ wf, payload }))),
  );

  // eslint-disable-next-line no-unsanitized/property -- renderCard() returns static markup with every API or config value passed through escapeHtml(); indicator.cls is one of indicatorFor()'s literal class names.
  list.innerHTML = results.map(({ wf, payload }) => renderCard(wf, payload)).join('');

  const lastRefresh = document.getElementById('last-refresh');
  if (lastRefresh) {
    lastRefresh.textContent = ` · refreshed ${new Date().toLocaleTimeString()}`;
  }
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

init();

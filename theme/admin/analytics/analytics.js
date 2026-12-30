// The Analytics page (admin/analytics/index.html, docs/SITE-ANALYTICS.md).
// A file, not an inline script, so the admin Content-Security-Policy needs
// no 'unsafe-inline' (#1197). ../cms-globals.js loads first in <head>.
//
// Data: the site analytics API at window.CMS_ANALYTICS_API_URL serves
// rollups/index.json (headline counts per day) and rollups/<day>.json (top
// lists). It checks the editor's GitHub token server-side: the same people
// who can publish the site can read these numbers. Counts are aggregates
// only; nothing here identifies a visitor.
//
// Everything from the API is written with textContent or SVG attributes,
// never as HTML.
(function () {
  'use strict';

  if (window.CMS_SITE_TITLE) document.title = 'Analytics — ' + window.CMS_SITE_TITLE;

  const API = typeof window.CMS_ANALYTICS_API_URL === 'string' ? window.CMS_ANALYTICS_API_URL.replace(/\/+$/, '') : '';
  const REPO = String(window.CMS_REPO || '');
  const OAUTH_URL = (window.CMS_OAUTH_BASE_URL || '') + '/prod/auth';
  const OAUTH_ORIGIN = new URL(OAUTH_URL, window.location.href).origin;
  // The reviews dashboards' key (sessionStorage, #1196): a sign-in there
  // carries over, and Decap's own session is used when this tab has none.
  const TOKEN_KEY = 'gh_reviews_token';
  const DECAP_USER_KEY = 'decap-cms-user';
  const RANGES = [7, 30, 90];
  // The API refuses bursts: its route throttle answers 429, and a function
  // with no free capacity 503, without CORS headers, so the browser reports
  // a bare network error. Each request also costs a preflight. So every
  // request on the page (trends.js and reports.js too) waits for one of
  // API_CONCURRENCY slots, and a refused or unanswered one is tried again
  // after each of RETRY_DELAYS_MS. Before this, one refused request replaced
  // the whole page with "unavailable" (jodidaniel.com, Dec 2026).
  const API_CONCURRENCY = 4;
  const RETRY_DELAYS_MS = [500, 1000, 2000, 4000];
  const RETRY_STATUSES = new Set([429, 502, 503, 504]);
  const LIST_ROWS = 10;
  const LISTS = ['pages', 'referrers', 'countries', 'devices', 'browsers', 'not_found'];
  const DEVICE_NAMES = { desktop: 'Desktop', mobile: 'Phone', tablet: 'Tablet' };

  let range = 30;
  let index = null;
  const dayCache = new Map(); // date -> rollup object, or null when missing
  let loadSeq = 0;

  // ── Back link (#625.9): only a same-origin Decap route is honored. ──────
  function cmsReturnHash(search) {
    let raw = '';
    try { raw = new URLSearchParams(search || '').get('return') || ''; } catch { return ''; }
    return /^#\/[A-Za-z0-9\/_.~%:@!$()*+,;=&?-]*$/.test(raw) && raw.length <= 512 ? raw : '';
  }
  const back = document.getElementById('back-to-cms');
  if (back) back.setAttribute('href', '/admin/' + cmsReturnHash(window.location.search));

  // ── Token: this tab's own sign-in first, then Decap's (#1196). ──────────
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
    try { sessionStorage.setItem(TOKEN_KEY, t); } catch { /* private mode: sign in again next time */ }
  }
  function clearToken(rejected) {
    if (sessionToken() === rejected) {
      try { sessionStorage.removeItem(TOKEN_KEY); } catch { /* storage blocked: nothing to remove */ }
    }
    if (decapToken() === rejected) {
      try { localStorage.removeItem(DECAP_USER_KEY); } catch { /* storage blocked: nothing to remove */ }
    }
  }

  // ── Screens ─────────────────────────────────────────────────────────────
  function show(id) {
    ['auth-screen', 'notice-screen', 'dashboard', 'loading'].forEach((x) => {
      document.getElementById(x).style.display = x === id ? '' : 'none';
    });
  }
  function notice(title, text) {
    document.getElementById('notice-title').textContent = title;
    document.getElementById('notice-text').textContent = text;
    show('notice-screen');
  }
  function toast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('visible');
    setTimeout(() => el.classList.remove('visible'), 4000);
  }

  // ── Sign-in popup: the Decap handshake the reviews dashboards use. ──────
  let authHandler = null;
  document.getElementById('login-btn').addEventListener('click', () => {
    const w = 600, h = 700;
    const popup = window.open(OAUTH_URL, 'github-auth',
      `width=${w},height=${h},left=${(screen.width - w) / 2},top=${(screen.height - h) / 2}`);
    if (authHandler) window.removeEventListener('message', authHandler);
    authHandler = function handler(e) {
      // Only the proxy's origin AND the popup this page opened (ADMIN-AUTH-SECURITY.md).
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
      if (popup && !popup.closed) popup.close();
      if (m[1] === 'error') { toast('Sign-in failed'); return; }
      let token = '';
      try { token = JSON.parse(m[2]).token || ''; } catch { toast('Sign-in answer was malformed'); return; }
      if (!token) { toast('Sign-in returned no token'); return; }
      setToken(token);
      init();
    };
    window.addEventListener('message', authHandler);
  });

  // ── API ─────────────────────────────────────────────────────────────────
  class ApiError extends Error {
    constructor(status, cause) { super('analytics API ' + status, cause ? { cause } : undefined); this.status = status; }
  }
  function apiGet(name) { return apiFetch(`rollups/${name}.json`, 'json'); }
  // Other scripts on this page (trends.js, reports.js) read the API through this, with
  // the same sign-in. `path` is a file under the API root, such as
  // 'reports/index.json'; null means 404. `as` is 'json' or 'text'.
  async function apiFetch(path, as) {
    if (!/^(rollups|reports|trends)\/[A-Za-z0-9_-]+\.(json|html|link)$/.test(path)) throw new ApiError(404);
    if (!getToken()) throw new ApiError(401);
    await takeSlot();
    try {
      // Read again: a 401 or a new sign-in may have come while this waited.
      const token = getToken();
      if (!token) throw new ApiError(401);
      for (let attempt = 0; ; attempt++) {
        let res = null;
        let failure = null;
        try {
          res = await fetch(`${API}/${path}`, {
            headers: { Authorization: 'Bearer ' + token },
            cache: 'no-cache',
            credentials: 'omit',
          });
        } catch (err) {
          // A refusal without CORS headers, or no answer at all.
          failure = err;
        }
        if (res && !(RETRY_STATUSES.has(res.status) && attempt < RETRY_DELAYS_MS.length)) {
          if (res.status === 404) return null;
          if (res.status === 401) clearToken(token);
          if (!res.ok) throw new ApiError(res.status);
          // Awaited here, so the slot is held until the body is in.
          return await (as === 'text' ? res.text() : res.json());
        }
        if (!res && attempt >= RETRY_DELAYS_MS.length) throw new ApiError(0, failure);
        // The refusal's body is not wanted: free its connection now.
        if (res && res.body) res.body.cancel().catch(() => {});
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
      }
    } finally {
      giveSlot();
    }
  }
  let slotsInUse = 0;
  const slotQueue = [];
  function takeSlot() {
    if (slotsInUse < API_CONCURRENCY) { slotsInUse++; return Promise.resolve(); }
    return new Promise((resolve) => slotQueue.push(resolve));
  }
  function giveSlot() {
    const next = slotQueue.shift();
    if (next) next(); else slotsInUse--;
  }
  function handleApiError(err) {
    const status = err && err.status;
    if (status === 401) { show('auth-screen'); return; }
    if (status === 403) {
      notice('No access', `Analytics are for people who can publish ${REPO || 'this site'}. Your GitHub account cannot.`);
      return;
    }
    notice('Analytics are unavailable', 'The analytics service did not answer. Try again in a few minutes.');
  }

  // ── Dates (UTC days; the range ends on the newest day with a rollup) ────
  function addDays(iso, n) {
    const d = new Date(iso + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }
  function daysInRange() {
    const days = (index && Array.isArray(index.days)) ? index.days.filter((d) => d && /^\d{4}-\d{2}-\d{2}$/.test(d.date)) : [];
    if (!days.length) return [];
    const byDate = new Map(days.map((d) => [d.date, d]));
    const end = days[days.length - 1].date;
    const out = [];
    for (let i = range - 1; i >= 0; i--) {
      const date = addDays(end, -i);
      const d = byDate.get(date);
      out.push({ date, page_views: num(d && d.page_views), uniques: num(d && d.uniques), bot_page_views: num(d && d.bot_page_views), has: !!d });
    }
    return out;
  }
  function num(v) { return Number.isFinite(v) && v >= 0 ? v : 0; }
  const fmt = new Intl.NumberFormat();
  const dayFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const longDayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  const asDate = (iso) => new Date(iso + 'T00:00:00Z');

  // ── Stats ───────────────────────────────────────────────────────────────
  function renderStats(series) {
    const withData = series.filter((d) => d.has);
    const views = withData.reduce((a, d) => a + d.page_views, 0);
    const bots = withData.reduce((a, d) => a + d.bot_page_views, 0);
    const visitors = withData.length ? withData.reduce((a, d) => a + d.uniques, 0) / withData.length : 0;
    const peak = withData.reduce((best, d) => (!best || d.page_views > best.page_views ? d : best), null);
    document.getElementById('stat-views').textContent = fmt.format(views);
    document.getElementById('stat-visitors').textContent = fmt.format(Math.round(visitors));
    document.getElementById('stat-peak').textContent = peak ? dayFmt.format(asDate(peak.date)) : '–';
    document.getElementById('stat-bots').textContent = views + bots ? Math.round((100 * bots) / (views + bots)) + '%' : '–';
    const note = document.getElementById('range-note');
    note.textContent = series.length
      ? `${longDayFmt.format(asDate(series[0].date))} to ${longDayFmt.format(asDate(series[series.length - 1].date))} (UTC), ${withData.length} of ${series.length} days with data`
      : '';
  }

  // ── Chart: hand-rolled SVG, one y-axis (both series are counts). ────────
  const SVG_NS = 'http://www.w3.org/2000/svg';
  function svg(tag, attrs, parent) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, String(v));
    if (parent) parent.appendChild(el);
    return el;
  }
  function niceMax(v) {
    if (v <= 4) return 4;
    const pow = Math.pow(10, Math.floor(Math.log10(v)));
    for (const m of [1, 2, 2.5, 5, 10]) if (m * pow >= v) return m * pow;
    return 10 * pow;
  }
  function renderChart(series) {
    const host = document.getElementById('chart');
    host.textContent = '';
    // Drawn at the box's own width, so text stays 11px on a phone.
    const W = Math.max(280, Math.round(host.clientWidth || 720)), H = 240, L = 40, R = 8, T = 8, B = 24;
    const plotW = W - L - R, plotH = H - T - B;
    const max = niceMax(Math.max(1, ...series.map((d) => Math.max(d.page_views, d.uniques))));
    const y = (v) => T + plotH - (v / max) * plotH;
    const step = plotW / series.length;
    const gap = series.length > 45 ? 1 : 2;
    const barW = Math.max(1, step - gap);

    const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-labelledby': 'chart-title' }, host);
    for (let i = 0; i <= 4; i++) {
      const v = (max / 4) * i;
      svg('line', { class: 'an-grid-line', x1: L, x2: W - R, y1: y(v), y2: y(v) }, root);
      const t = svg('text', { class: 'an-axis-text', x: L - 6, y: y(v) + 4, 'text-anchor': 'end' }, root);
      t.textContent = fmt.format(v);
    }
    const labelIdx = new Set([0, Math.floor((series.length - 1) / 2), series.length - 1]);

    const tip = document.createElement('div');
    tip.className = 'an-tip';
    tip.hidden = true;
    host.appendChild(tip);

    const points = [];
    series.forEach((d, i) => {
      const x = L + i * step + gap / 2;
      const col = svg('g', { class: 'an-col' }, root);
      const top = y(d.page_views);
      const h = T + plotH - top;
      if (d.page_views > 0) {
        // 4px rounded top, square on the baseline.
        const r = Math.min(4, barW / 2, h);
        svg('path', {
          class: 'an-bar',
          d: `M${x},${T + plotH}V${top + r}Q${x},${top} ${x + r},${top}H${x + barW - r}Q${x + barW},${top} ${x + barW},${top + r}V${T + plotH}Z`,
        }, col);
      } else if (!d.has) {
        svg('rect', { class: 'an-bar-empty', x, y: T + plotH - 1, width: barW, height: 1 }, col);
      }
      points.push(d.has ? [x + barW / 2, y(d.uniques)] : null);
      if (labelIdx.has(i)) {
        const t = svg('text', { class: 'an-axis-text', x: x + barW / 2, y: H - 6, 'text-anchor': i === 0 ? 'start' : i === series.length - 1 ? 'end' : 'middle' }, root);
        t.textContent = dayFmt.format(asDate(d.date));
      }
      // Hit target: the whole column, taller and wider than the bar.
      const hit = svg('rect', { class: 'an-hit', x: L + i * step, y: T, width: step, height: plotH, tabindex: 0 }, col);
      const label = `${longDayFmt.format(asDate(d.date))}: ${d.has ? `${fmt.format(d.page_views)} page views, ${fmt.format(d.uniques)} visitors` : 'no data'}`;
      hit.setAttribute('aria-label', label);
      if (d.has) svg('circle', { class: 'an-hover', cx: x + barW / 2, cy: y(d.uniques), r: 4 }, col);
      const on = () => {
        root.querySelectorAll('.an-col.is-active').forEach((c) => c.classList.remove('is-active'));
        col.classList.add('is-active');
        tip.textContent = '';
        const strong = document.createElement('strong');
        strong.textContent = longDayFmt.format(asDate(d.date));
        tip.appendChild(strong);
        tip.appendChild(document.createTextNode(d.has ? `${fmt.format(d.page_views)} page views · ${fmt.format(d.uniques)} visitors` : 'No data'));
        tip.hidden = false;
        const box = host.getBoundingClientRect();
        const px = ((x + barW / 2) / W) * box.width;
        const left = Math.min(Math.max(0, px - tip.offsetWidth / 2), box.width - tip.offsetWidth);
        tip.style.transform = `translate(${left}px, ${-tip.offsetHeight - 4}px)`;
      };
      const off = () => { col.classList.remove('is-active'); tip.hidden = true; };
      hit.addEventListener('mouseenter', on);
      hit.addEventListener('focus', on);
      hit.addEventListener('mouseleave', off);
      hit.addEventListener('blur', off);
    });
    // The visitors line breaks at a day with no data instead of dropping to 0.
    let d = '';
    points.forEach((p, i) => {
      if (!p) return;
      d += (i > 0 && points[i - 1] ? 'L' : 'M') + p[0].toFixed(1) + ',' + p[1].toFixed(1);
    });
    if (d) svg('path', { class: 'an-line', d }, root);
    if (series.length <= 31) {
      points.forEach((p) => p && svg('circle', { class: 'an-dot', cx: p[0], cy: p[1], r: 3 }, root));
    }

    const tbody = document.querySelector('#day-table tbody');
    tbody.textContent = '';
    for (const d of series.slice().reverse()) {
      const tr = document.createElement('tr');
      for (const v of [d.date, d.has ? fmt.format(d.page_views) : '–', d.has ? fmt.format(d.uniques) : '–', d.has ? fmt.format(d.bot_page_views) : '–']) {
        const td = document.createElement('td');
        td.textContent = v;
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
  }

  // ── Top lists: summed across the days in range. ─────────────────────────
  let regionNames = null;
  try { regionNames = new Intl.DisplayNames(undefined, { type: 'region' }); } catch { regionNames = null; }
  function displayName(list, key) {
    if (key === 'other') return 'Other';
    if (list === 'countries') {
      if (key === 'unknown') return 'Unknown';
      try { return (regionNames && regionNames.of(key)) || key; } catch { return key; }
    }
    if (list === 'devices') return DEVICE_NAMES[key] || key;
    return key;
  }
  function renderList(list, rows) {
    const ol = document.getElementById('list-' + list);
    ol.textContent = '';
    if (!rows.length) {
      const li = document.createElement('li');
      li.className = 'an-list-empty';
      li.textContent = 'Nothing yet.';
      ol.appendChild(li);
      return;
    }
    const max = rows.reduce((m, r) => Math.max(m, r[1]), 1);
    for (const [key, count] of rows) {
      const li = document.createElement('li');
      const name = document.createElement('span');
      name.className = 'an-name' + (key === 'other' ? ' is-other' : (list === 'pages' || list === 'not_found') ? ' is-path' : '');
      name.textContent = displayName(list, key);
      name.title = name.textContent;
      const c = document.createElement('span');
      c.className = 'an-count';
      c.textContent = fmt.format(count);
      const meter = document.createElement('span');
      meter.className = 'an-meter';
      meter.setAttribute('aria-hidden', 'true');
      const fill = document.createElement('span');
      fill.style.width = ((100 * count) / max).toFixed(1) + '%';
      meter.appendChild(fill);
      li.append(name, c, meter);
      ol.appendChild(li);
    }
  }
  function mergeLists(rollups) {
    const totals = Object.fromEntries(LISTS.map((l) => [l, new Map()]));
    for (const r of rollups) {
      for (const l of LISTS) {
        for (const pair of Array.isArray(r[l]) ? r[l] : []) {
          if (!Array.isArray(pair) || typeof pair[0] !== 'string' || !Number.isFinite(pair[1])) continue;
          totals[l].set(pair[0], (totals[l].get(pair[0]) || 0) + pair[1]);
        }
      }
    }
    const out = {};
    for (const l of LISTS) {
      const rows = [...totals[l].entries()].filter(([k]) => k !== 'other').sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
      let other = totals[l].get('other') || 0;
      for (const [, n] of rows.slice(LIST_ROWS)) other += n;
      out[l] = rows.slice(0, LIST_ROWS);
      if (other) out[l].push(['other', other]);
    }
    return out;
  }
  // A day already on its way is not asked for twice, and a render that a
  // newer range replaced, or whose first day failed, stops taking the API's
  // slots.
  const dayLoads = new Map(); // date -> its pending request
  async function loadDays(dates, seq) {
    const missing = dates.filter((d) => !dayCache.has(d));
    let next = 0;
    let failed = false;
    async function worker() {
      while (next < missing.length && seq === loadSeq && !failed) {
        const date = missing[next++];
        if (!dayLoads.has(date)) {
          dayLoads.set(date, apiGet(date)
            .then((rollup) => { dayCache.set(date, rollup); })
            .finally(() => dayLoads.delete(date)));
        }
        try {
          await dayLoads.get(date);
        } catch (err) {
          failed = true;
          throw err;
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(API_CONCURRENCY, missing.length) }, worker));
    return dates.map((d) => dayCache.get(d)).filter(Boolean);
  }

  async function render() {
    const seq = ++loadSeq;
    const series = daysInRange();
    renderStats(series);
    renderChart(series);
    for (const l of LISTS) document.getElementById('list-' + l).textContent = '';
    try {
      const rollups = await loadDays(series.filter((d) => d.has).map((d) => d.date), seq);
      if (seq !== loadSeq) return; // a newer range was picked meanwhile
      const merged = mergeLists(rollups);
      for (const l of LISTS) renderList(l, merged[l]);
    } catch (err) {
      // A range picked since then has its own requests and its own outcome.
      if (seq !== loadSeq && !(err && err.status === 401)) return;
      handleApiError(err);
    }
  }

  // Redraw the chart (only) at a new width.
  let resizeTimer = null;
  let lastWidth = 0;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      const w = document.getElementById('chart').clientWidth;
      if (index && w && w !== lastWidth) { lastWidth = w; renderChart(daysInRange()); }
    }, 150);
  });

  document.querySelectorAll('.an-range [data-days]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const days = Number(btn.getAttribute('data-days'));
      if (!RANGES.includes(days) || days === range) return;
      range = days;
      document.querySelectorAll('.an-range [data-days]').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
      render();
    });
  });

  async function init() {
    if (!/^https:\/\//.test(API)) {
      notice('Analytics are not turned on', 'This site has no analytics service configured (cms.analytics.api_url in _config.yml).');
      return;
    }
    if (!getToken()) { show('auth-screen'); return; }
    show('loading');
    try {
      index = await apiGet('index');
    } catch (err) {
      handleApiError(err);
      return;
    }
    if (!index || !Array.isArray(index.days) || !index.days.length) {
      notice('No numbers yet', 'The first daily summary appears the morning after logging is turned on.');
      return;
    }
    show('dashboard');
    render();
    // Optional sections (trends.js, reports.js) start here; without them this page is
    // whole. They get the API reader and the shared error screens.
    window.CMS_ANALYTICS = Object.freeze({ apiFetch, handleApiError, toast });
    document.dispatchEvent(new CustomEvent('cms-analytics:ready'));
  }

  init();
})();

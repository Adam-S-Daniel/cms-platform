// Detailed reports on the Analytics page: the optional report module's
// output (cms.analytics.modules.report, docs/SITE-ANALYTICS.md).
//
// Optional on purpose. analytics.js knows nothing about this file; it only
// hands over its API reader on `cms-analytics:ready`. Without this file, or
// when the site has no reports (reports/index.json is missing), the section
// stays hidden and the page is exactly as before.
//
// Reads the engine-neutral shape (scripts/analytics_modules/report_schema.py),
// so a different report engine needs no change here. Everything from the API
// is written with textContent or SVG attributes, never as HTML. The engine's
// own report page opens in a new tab on the report bucket's host, never here:
// the admin Content-Security-Policy would block its scripts, and it should not
// run inside the admin origin anyway.
(function () {
  'use strict';

  const SEGMENT_NOTES = {
    people: 'Requests from ordinary browsers, after test runs, scanners and crawlers are taken out.',
    crawlers: 'Search engines, link previews, monitors and other programs that say what they are.',
    tests: 'Automated browser test runs, such as the platform’s own, which visit the live site.',
    scanners: 'Clients probing for files such as .env or wp-login.php, or getting many pages not found in a day.',
    all: 'Every request, before anything is taken out.',
  };
  const SEGMENT_TITLES = { people: 'People', crawlers: 'Crawlers', tests: 'Test runs', scanners: 'Scanners', all: 'Everything' };
  const NAME_RE = /^[1-9][0-9]{0,2}d-[a-z]{1,20}$/;
  const PATH_PANELS = new Set(['pages', 'not_found', 'files']);
  const ROWS_SHOWN = 10;

  const fmt = new Intl.NumberFormat();
  const dayFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const stampFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const isDay = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
  const count = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);

  let api = null;
  let index = null;
  let segment = 'people';
  let windowDays = 30;
  let seq = 0;
  const cache = new Map();

  const $ = (id) => document.getElementById(id);

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function validIndex(raw) {
    if (!raw || raw.version !== 1 || typeof raw.reports !== 'object' || !raw.reports) return null;
    const windows = (Array.isArray(raw.windows) ? raw.windows : []).filter((w) => Number.isInteger(w) && w > 0 && w < 1000);
    const segments = (Array.isArray(raw.segments) ? raw.segments : []).filter((s) => typeof s === 'string' && /^[a-z]{1,20}$/.test(s));
    if (!windows.length || !segments.length) return null;
    return {
      engine: typeof raw.engine === 'string' && /^[a-z0-9-]{1,20}$/.test(raw.engine) ? raw.engine : 'report',
      engineVersion: typeof raw.engine_version === 'string' && /^[0-9][0-9.]{0,15}$/.test(raw.engine_version) ? raw.engine_version : '',
      generatedAt: typeof raw.generated_at === 'string' ? raw.generated_at : '',
      source: raw.source === 'archive' ? 'archive' : 'logs',
      lastDay: isDay(raw.last_day) ? raw.last_day : '',
      windows,
      segments,
      reports: raw.reports,
    };
  }

  function entry(name) {
    const e = index.reports[name];
    if (!e || typeof e !== 'object') return null;
    return {
      download: typeof e.download === 'string' && /^[1-9][0-9]{0,2}d-[a-z]{1,20}\.html$/.test(e.download) ? e.download : null,
      requests: count(e.requests),
    };
  }

  function engineName() {
    const name = index.engine === 'goaccess' ? 'GoAccess' : index.engine;
    return index.engineVersion ? `${name} ${index.engineVersion}` : name;
  }

  // ── Controls ──────────────────────────────────────────────────────────
  function buttons(host, values, label, current, onPick) {
    host.textContent = '';
    for (const v of values) {
      const b = el('button', 'btn', label(v));
      b.type = 'button';
      b.setAttribute('aria-pressed', String(v === current));
      b.addEventListener('click', () => {
        if (v === current) return;
        current = v;
        host.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
        onPick(v);
      });
      host.appendChild(b);
    }
  }

  // ── Panels ────────────────────────────────────────────────────────────
  const SVG_NS = 'http://www.w3.org/2000/svg';
  function bars(rows, labelOf, title) {
    const W = 640, H = 120, B = 18, gap = rows.length > 60 ? 0.5 : 1.5;
    const max = Math.max(1, ...rows.map((r) => r.hits));
    const step = W / Math.max(1, rows.length);
    const root = document.createElementNS(SVG_NS, 'svg');
    root.setAttribute('viewBox', `0 0 ${W} ${H}`);
    root.setAttribute('role', 'img');
    root.setAttribute('aria-label', title);
    rows.forEach((r, i) => {
      const h = ((H - B) * r.hits) / max;
      const rect = document.createElementNS(SVG_NS, 'rect');
      rect.setAttribute('class', 'an-bar');
      rect.setAttribute('x', String(i * step + gap / 2));
      rect.setAttribute('y', String(H - B - h));
      rect.setAttribute('width', String(Math.max(0.5, step - gap)));
      rect.setAttribute('height', String(h));
      const tip = document.createElementNS(SVG_NS, 'title');
      tip.textContent = `${labelOf(r.label)}: ${fmt.format(r.hits)} requests, ${fmt.format(r.visitors)} visitors`;
      rect.appendChild(tip);
      root.appendChild(rect);
    });
    [0, rows.length - 1].forEach((i, k) => {
      if (!rows[i]) return;
      const t = document.createElementNS(SVG_NS, 'text');
      t.setAttribute('class', 'an-axis-text');
      t.setAttribute('x', String(k ? W : 0));
      t.setAttribute('y', String(H - 4));
      t.setAttribute('text-anchor', k ? 'end' : 'start');
      t.textContent = labelOf(rows[i].label);
      root.appendChild(t);
    });
    return root;
  }

  function list(panel) {
    const ol = el('ol', 'an-list');
    const rows = panel.rows.slice(0, ROWS_SHOWN);
    if (!rows.length) {
      ol.appendChild(el('li', 'an-list-empty', 'Nothing in this range.'));
      return ol;
    }
    const max = rows.reduce((m, r) => Math.max(m, r.hits), 1);
    for (const r of rows) {
      const li = el('li');
      const name = el('span', 'an-name' + (PATH_PANELS.has(panel.id) ? ' is-path' : ''), r.label);
      name.title = r.label;
      const c = el('span', 'an-count', fmt.format(r.hits));
      c.title = `${fmt.format(r.visitors)} visitors`;
      const meter = el('span', 'an-meter');
      meter.setAttribute('aria-hidden', 'true');
      const fill = el('span');
      fill.style.width = ((100 * r.hits) / max).toFixed(1) + '%';
      meter.appendChild(fill);
      li.append(name, c, meter);
      ol.appendChild(li);
    }
    return ol;
  }

  function cleanPanels(raw) {
    const out = [];
    for (const p of Array.isArray(raw) ? raw : []) {
      if (!p || typeof p.id !== 'string' || typeof p.title !== 'string' || !Array.isArray(p.rows)) continue;
      const rows = p.rows
        .filter((r) => r && typeof r.label === 'string')
        .map((r) => ({ label: r.label, hits: count(r.hits), visitors: count(r.visitors) }));
      out.push({ id: p.id, title: p.title, rows });
    }
    return out;
  }

  function stat(label, value) {
    const box = el('div', 'an-stat');
    box.append(el('p', 'an-stat-label', label), el('p', 'an-stat-value', value));
    return box;
  }

  function renderReport(report) {
    const stats = $('reports-stats');
    const grid = $('reports-panels');
    stats.textContent = '';
    grid.textContent = '';
    const totals = report && report.totals ? report.totals : {};
    stats.append(
      stat('Requests', fmt.format(count(totals.requests))),
      stat('Visitors', fmt.format(count(totals.visitors))),
      stat('Not found', fmt.format(count(totals.not_found))),
      stat('Days with data', report ? `${fmt.format(count(report.days_with_data))} of ${fmt.format(windowDays)}` : '–'),
    );
    const panels = cleanPanels(report && report.panels);
    if (!panels.length || !count(totals.requests)) {
      grid.appendChild(el('p', 'an-list-empty', 'No requests from this group in this range.'));
      return;
    }
    for (const p of panels) {
      const card = el('section', 'an-card');
      card.appendChild(el('h3', 'an-panel-title', p.title));
      if (p.id === 'days' && p.rows.length > 1) {
        card.classList.add('an-wide');
        card.appendChild(bars(p.rows, (d) => (isDay(d) ? dayFmt.format(new Date(d + 'T00:00:00Z')) : d), p.title));
      } else if (p.id === 'hours' && p.rows.length > 1) {
        card.appendChild(bars(p.rows, (h) => `${h}:00`, p.title));
      } else {
        card.appendChild(list(p));
      }
      grid.appendChild(card);
    }
  }

  // ── Loading ───────────────────────────────────────────────────────────
  async function show() {
    const mine = ++seq;
    const name = `${windowDays}d-${segment}`;
    $('reports-segment-note').textContent = SEGMENT_NOTES[segment] || '';
    const dl = $('reports-download');
    const e = NAME_RE.test(name) ? entry(name) : null;
    dl.disabled = !(e && e.download);
    dl.textContent = `Open the full ${engineName()} report`;
    if (!e) { renderReport(null); return; }
    try {
      if (!cache.has(name)) cache.set(name, await api.apiFetch(`reports/${name}.json`, 'json'));
      if (mine !== seq) return;
      renderReport(cache.get(name));
    } catch (err) {
      api.handleApiError(err);
    }
  }

  // GoAccess's page runs inline scripts, which the admin's content security
  // policy refuses, and it must never run on the admin origin, where the
  // editor's GitHub token lives. The API hands back a short-lived address on
  // the report bucket's own host, and the page opens there in a new tab.
  async function openReport() {
    const e = entry(`${windowDays}d-${segment}`);
    if (!e || !e.download) return;
    const dl = $('reports-download');
    dl.disabled = true;
    // Opened now, inside the click, so no pop-up blocker stops it; it is
    // sent to the report once the address arrives.
    const tab = window.open('', '_blank');
    if (tab) tab.opener = null;
    try {
      const link = await api.apiFetch(`reports/${e.download.replace(/\.html$/, '.link')}`, 'json');
      const url = link && typeof link.url === 'string' && /^https:\/\/[a-z0-9.-]+\.amazonaws\.com\//.test(link.url) ? link.url : null;
      if (!url) {
        if (tab) tab.close();
        api.toast('That report could not be opened. Reload the page and try again.');
        return;
      }
      if (tab) tab.location.replace(url);
      else window.open(url, '_blank', 'noopener');
    } catch (err) {
      if (tab) tab.close();
      api.handleApiError(err);
    } finally {
      dl.disabled = false;
    }
  }

  async function start() {
    api = window.CMS_ANALYTICS;
    if (!api || typeof api.apiFetch !== 'function') return;
    let raw;
    try {
      raw = await api.apiFetch('reports/index.json', 'json');
    } catch {
      return; // the rollup dashboard is up; leave the optional section hidden
    }
    index = validIndex(raw);
    if (!index) return;
    if (!index.segments.includes(segment)) segment = index.segments[0];
    if (!index.windows.includes(windowDays)) windowDays = index.windows[Math.min(1, index.windows.length - 1)];

    const generated = Date.parse(index.generatedAt);
    $('reports-note').textContent = [
      `Made nightly by ${engineName()}`,
      index.lastDay ? `data to ${dayFmt.format(new Date(index.lastDay + 'T00:00:00Z'))} (UTC)` : '',
      Number.isFinite(generated) ? `updated ${stampFmt.format(new Date(generated))}` : '',
      index.source === 'archive' ? 'from the long-term archive' : 'from the last 90 days of logs',
    ].filter(Boolean).join(', ') + '.';
    buttons($('reports-segments'), index.segments, (s) => SEGMENT_TITLES[s] || s, segment, (s) => { segment = s; show(); });
    buttons($('reports-windows'), index.windows, (w) => (w === 365 ? '1 year' : `${w} days`), windowDays, (w) => { windowDays = w; show(); });
    $('reports-download').addEventListener('click', openReport);
    $('reports').hidden = false;
    show();
  }

  if (window.CMS_ANALYTICS) start();
  else document.addEventListener('cms-analytics:ready', start, { once: true });
})();

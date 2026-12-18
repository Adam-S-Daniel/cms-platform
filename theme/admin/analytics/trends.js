// Trends on the Analytics page: the optional trends module's output
// (cms.analytics.modules.trends, docs/SITE-ANALYTICS.md), counts per month
// over the site's whole archive.
//
// Optional on purpose, like reports.js: analytics.js hands over its API
// reader on `cms-analytics:ready`. Without this file, or when the site has no
// trends (trends/index.json is missing), the section stays hidden and the
// page is exactly as before.
//
// Reads the shape scripts/analytics_modules/trends_athena.py describes.
// Everything from the API is written with textContent or SVG attributes,
// never as HTML.
(function () {
  'use strict';

  const SEGMENT_TITLES = { people: 'People', crawlers: 'Crawlers', tests: 'Test runs', scanners: 'Scanners', all: 'Everything' };
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const MAX_BAR = 24;

  const fmt = new Intl.NumberFormat();
  const monthFmt = new Intl.DateTimeFormat(undefined, { month: 'short', year: 'numeric', timeZone: 'UTC' });
  const dayFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  const isDay = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
  const isMonth = (v) => typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
  const monthName = (m) => monthFmt.format(new Date(m + '-01T00:00:00Z'));
  const dayName = (d) => dayFmt.format(new Date(d + 'T00:00:00Z'));
  const count = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);
  const $ = (id) => document.getElementById(id);

  let api = null;
  const redraws = [];

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function svg(tag, attrs, parent) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    if (parent) parent.appendChild(node);
    return node;
  }
  function niceMax(v) {
    if (v <= 4) return 4;
    const pow = Math.pow(10, Math.floor(Math.log10(v)));
    for (const m of [1, 2, 4, 6, 8, 10]) if (m * pow >= v && Number.isInteger((m * pow) / 4)) return m * pow;
    return 20 * pow;
  }

  // Bars for `bar`, and a line for `line` when a point has one. Both are
  // counts, on the one y-axis. The line breaks where a point has none.
  // points: [{ month, bar, line, text }].
  function chart(host, points, title) {
    host.textContent = '';
    const W = Math.max(280, Math.round(host.clientWidth || 720)), H = 220, L = 44, R = 8, T = 8, B = 24;
    const plotW = W - L - R, floor = H - B;
    const max = niceMax(Math.max(1, ...points.map((p) => Math.max(p.bar, p.line || 0))));
    const y = (v) => floor - (v / max) * (floor - T);
    const step = plotW / points.length;
    const barW = Math.max(1, Math.min(MAX_BAR, step - 2));
    const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'group', 'aria-label': title }, host);
    for (let i = 0; i <= 4; i++) {
      const v = (max / 4) * i;
      svg('line', { class: 'an-grid-line', x1: L, x2: W - R, y1: y(v), y2: y(v) }, root);
      svg('text', { class: 'an-axis-text', x: L - 6, y: y(v) + 4, 'text-anchor': 'end' }, root).textContent = fmt.format(v);
    }
    const tip = el('div', 'an-tip');
    tip.hidden = true;

    // As many month names as fit, counted back from the newest.
    const every = Math.max(1, Math.ceil(72 / step));
    const line = [];
    points.forEach((p, i) => {
      const mid = L + (i + 0.5) * step, x = mid - barW / 2, top = y(p.bar);
      const col = svg('g', { class: 'an-col' }, root);
      if (p.bar > 0) {
        const r = Math.min(4, barW / 2, floor - top);
        svg('path', {
          class: 'an-bar',
          d: `M${x},${floor}V${top + r}Q${x},${top} ${x + r},${top}H${x + barW - r}Q${x + barW},${top} ${x + barW},${top + r}V${floor}Z`,
        }, col);
      }
      if ((points.length - 1 - i) % every === 0) {
        svg('text', { class: 'an-axis-text', x: mid, y: H - 6, 'text-anchor': 'middle' }, root).textContent = monthName(p.month);
      }
      line.push(p.line === undefined ? null : [mid, y(p.line)]);
      const hit = svg('rect', { class: 'an-hit', x: L + i * step, y: T, width: step, height: floor - T, tabindex: 0, role: 'img', 'aria-label': `${monthName(p.month)}: ${p.text}` }, col);
      const on = () => {
        col.classList.add('is-active');
        tip.textContent = '';
        tip.append(el('strong', '', monthName(p.month)), document.createTextNode(p.text));
        tip.hidden = false;
        const left = Math.min(Math.max(0, (mid / W) * host.clientWidth - tip.offsetWidth / 2), host.clientWidth - tip.offsetWidth);
        tip.style.transform = `translate(${left}px, ${-tip.offsetHeight - 4}px)`;
      };
      const off = () => { col.classList.remove('is-active'); tip.hidden = true; };
      hit.addEventListener('mouseenter', on);
      hit.addEventListener('focus', on);
      hit.addEventListener('mouseleave', off);
      hit.addEventListener('blur', off);
    });
    const d = line.map((p, i) => (p ? (line[i - 1] ? 'L' : 'M') + p.map((n) => n.toFixed(1)).join(',') : '')).join('');
    if (d) svg('path', { class: 'an-line an-through', d }, root);
    // A month between two gaps has no line through it, so it always gets its dot.
    line.forEach((p, i) => {
      if (p && (line.length <= 36 || (!line[i - 1] && !line[i + 1]))) svg('circle', { class: 'an-dot an-through', cx: p[0], cy: p[1], r: 4 }, root);
    });
    host.appendChild(tip);
  }

  // One month is one number, not a chart.
  function chartOrNote(host, points, title) {
    if (points.length > 1) { chart(host, points, title); return; }
    host.textContent = '';
    host.appendChild(el('p', 'an-list-empty', 'The chart starts once there are two months to compare.'));
  }

  function table(body, rows) {
    body.textContent = '';
    for (const cells of rows) {
      const tr = el('tr');
      for (const c of cells) tr.appendChild(el('td', '', c));
      body.appendChild(tr);
    }
  }
  function stat(label, value) {
    const box = el('div', 'an-stat');
    box.append(el('p', 'an-stat-label', label), el('p', 'an-stat-value', value));
    return box;
  }

  // ── Reading the files: anything of another shape hides its card. ────────
  function cleanMonths(raw) {
    return raw && raw.version === 1 && Array.isArray(raw.months) && raw.months.length && raw.months.every(isMonth) ? raw.months : null;
  }
  function cleanMonthly(raw) {
    const months = cleanMonths(raw);
    if (!months || !raw.segments || typeof raw.segments !== 'object') return null;
    const list = (v) => months.map((_, i) => count(Array.isArray(v) ? v[i] : 0));
    const segments = {};
    for (const s of Object.keys(SEGMENT_TITLES)) {
      const seg = raw.segments[s];
      if (seg && typeof seg === 'object') segments[s] = { views: list(seg.page_views), visitors: list(seg.uniques) };
    }
    return segments.people ? { months, days: list(raw.days), segments } : null;
  }
  function cleanItems(raw) {
    const months = cleanMonths(raw);
    if (!months) return null;
    const items = [];
    for (const it of Array.isArray(raw.items) ? raw.items : []) {
      if (!it || typeof it.label !== 'string' || !Array.isArray(it.views) || !months.includes(it.first_month)) continue;
      // null: fewer than 3 that month, counted under "other" in the file.
      items.push({ label: it.label, first: it.first_month, total: count(it.total), views: months.map((_, i) => (Number.isInteger(it.views[i]) ? count(it.views[i]) : null)) });
    }
    return items.length ? { months, items } : null;
  }

  // ── Views and visitors per month ────────────────────────────────────────
  function renderMonthly(data) {
    let segment = 'people';
    const last = data.months.length - 1;
    const daysIn = (m) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5)), 0)).getUTCDate();
    const partial = (i) => (data.days[i] < daysIn(data.months[i]) ? ` (${fmt.format(data.days[i])} of ${daysIn(data.months[i])} days)` : '');
    function draw() {
      const s = data.segments[segment];
      const stats = $('trends-stats');
      stats.textContent = '';
      stats.append(
        stat(`Page views, ${monthName(data.months[last])}${partial(last)}`, fmt.format(s.views[last])),
        stat(`Visitors, ${monthName(data.months[last])}${partial(last)}`, fmt.format(s.visitors[last])),
        stat('Page views, all time', fmt.format(s.views.reduce((a, b) => a + b, 0))),
      );
      chartOrNote($('trends-monthly'), data.months.map((month, i) => ({
        month,
        bar: s.views[i],
        line: data.days[i] ? s.visitors[i] : undefined,
        text: !data.days[i] ? 'No data' : `${fmt.format(s.views[i])} page views · ${fmt.format(s.visitors[i])} visitors${partial(i)}`,
      })), 'Page views and visitors per month');
      table($('trends-monthly-table').tBodies[0], data.months.map((m, i) => [
        monthName(m), data.days[i] ? fmt.format(s.views[i]) : '–', data.days[i] ? fmt.format(s.visitors[i]) : '–', `${data.days[i]} of ${daysIn(m)}`,
      ]).reverse());
    }
    const host = $('trends-segments');
    for (const s of Object.keys(data.segments)) {
      const b = el('button', 'btn', SEGMENT_TITLES[s]);
      b.type = 'button';
      b.setAttribute('aria-pressed', String(s === segment));
      b.addEventListener('click', () => {
        segment = s;
        host.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
        draw();
      });
      host.appendChild(b);
    }
    redraws.push(draw);
  }

  // ── One page, or one referring site, since it first appeared ────────────
  function renderItems(name, data, hasData) {
    const select = $(`trends-${name}-select`);
    data.items.forEach((it, i) => {
      const o = el('option', '', it.label);
      o.value = String(i);
      select.appendChild(o);
    });
    function draw() {
      const it = data.items[Number(select.value)] || data.items[0];
      const from = data.months.indexOf(it.first);
      $(`trends-${name}-note`).textContent = `${fmt.format(it.total)} views since ${monthName(it.first)}.`;
      chartOrNote($(`trends-${name}`), data.months.slice(from).map((month, i) => {
        const v = it.views[from + i];
        return { month, bar: v || 0, text: !hasData(month) ? 'No data' : v === null ? 'Fewer than 3 views' : `${fmt.format(v)} views` };
      }), `Views per month: ${it.label}`);
    }
    select.addEventListener('change', draw);
    table($(`trends-${name}-table`).tBodies[0], data.items.map((it) => [it.label, monthName(it.first), fmt.format(it.total)]));
    $(`trends-${name}-card`).hidden = false;
    redraws.push(draw);
  }

  async function start() {
    api = window.CMS_ANALYTICS;
    if (!api || typeof api.apiFetch !== 'function') return;
    let index, files;
    try {
      index = await api.apiFetch('trends/index.json', 'json');
      if (!index || index.version !== 1) return;
      files = await Promise.all(['monthly', 'pages', 'referrers'].map((f) => api.apiFetch(`trends/${f}.json`, 'json')));
    } catch {
      return; // the rollup dashboard is up; leave the optional section hidden
    }
    const monthly = cleanMonthly(files[0]);
    if (!monthly) return;
    $('trends-note').textContent = isDay(index.first_day) && isDay(index.last_day)
      ? `${dayName(index.first_day)} to ${dayName(index.last_day)} (UTC), updated nightly.`
      : 'Updated nightly.';
    renderMonthly(monthly);
    const hasData = (month) => monthly.days[monthly.months.indexOf(month)] > 0;
    for (const [i, name] of [[1, 'pages'], [2, 'referrers']]) {
      const data = cleanItems(files[i]);
      if (data) renderItems(name, data, hasData);
    }
    $('trends').hidden = false; // shown first: a chart is drawn at its box's width
    redraws.forEach((draw) => draw());

    let timer = null, width = $('trends').clientWidth;
    window.addEventListener('resize', () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const w = $('trends').clientWidth;
        if (w && w !== width) { width = w; redraws.forEach((draw) => draw()); }
      }, 150);
    });
  }

  if (window.CMS_ANALYTICS) start();
  else document.addEventListener('cms-analytics:ready', start, { once: true });
})();

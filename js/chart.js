/* Our own chart (no DexScreener): the coin's market cap in dollars as a line (its price × its supply), with a point every minute, 5 minutes, hour,
   day or week, from /api/chart. Hover or touch the line to read the market cap at any moment. In the design preview it draws example
   data, and says so. */
import { el } from './common.js';

export const RANGES = [['1m', '1m'], ['5m', '5m'], ['1h', '1h'], ['24h', '24h'], ['7d', '7d']];
const NS = 'http://www.w3.org/2000/svg';
const svgEl = (tag, attrs = {}) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
const PAD = { top: 16, bottom: 28, left: 0 };
const CH = 6.7;                                             // one character of the 11px mono labels

const secs = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const dayClock = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
/* the time format that fits how much time the line covers: seconds for a few minutes, dates for days */
const tickFmt = span => span < 600 ? secs : span < 20 * 3600 ? clock : span < 3 * 86400 ? dayClock : day;
const tipFmt = span => span < 600 ? secs : span < 20 * 3600 ? clock : dayClock;
/* how long the line covers, in words: "over 12h" */
function overSpan(s) {
  if (s < 3600) return `over ${Math.max(1, Math.round(s / 60))}m`;
  if (s < 2 * 86400) return `over ${Math.round(s / 3600)}h`;
  return `over ${Math.round(s / 86400)}d`;
}
/* a market cap like $92.6K, to `sig` significant digits */
export function fmtMc(v, sig = 3) {
  if (!(v > 0)) return '—';
  const [d, u] = v >= 1e9 ? [1e9, 'B'] : v >= 1e6 ? [1e6, 'M'] : v >= 1e3 ? [1e3, 'K'] : [1, ''];
  return '$' + Number((v / d).toPrecision(sig)).toString() + u;
}
/* market caps with enough digits that every label on the axis differs */
function mcLabels(vals) {
  for (let sig = 3; sig <= 8; sig++) {
    const labs = vals.map(v => fmtMc(v, sig));
    if (new Set(labs).size === labs.length) return labs;
  }
  return vals.map(v => fmtMc(v, 8));
}
const pct = v => `${v >= 0 ? '+' : '−'}${Math.abs(v) < 10 ? Math.abs(v).toFixed(2) : Math.abs(v).toFixed(1)}%`;

/* load(range) → Promise<{ points: [[unixSeconds, price], …], reason? }>; supply() → how many coins there are, to turn
   each price into a market cap */
export function mountChart(root, { load, range = '5m', example = false, supply = () => 1e9 }) {
  let cur = range, data = null, ask = 0;
  const price = el('b', { class: 'pc-price', text: '—' });
  const chg = el('span', { class: 'pc-chg' });
  const when = el('span', { class: 'pc-when' });
  const tabs = el('div', { class: 'pc-tabs', role: 'group', 'aria-label': 'Chart range' });
  const plot = el('div', { class: 'pc-plot' });
  const msg = el('div', { class: 'pc-msg', role: 'status' });
  const tip = el('div', { class: 'pc-tip', 'aria-hidden': 'true', hidden: true });
  root.replaceChildren(
    el('div', { class: 'pc-head' },
      el('div', { class: 'pc-now' }, el('span', { class: 'pc-lbl', text: 'Market cap' }), price, chg, when, example ? el('span', { class: 'pc-ex', text: 'Example data' }) : null),
      tabs),
    el('div', { class: 'pc-box' }, plot, tip, msg));
  root.classList.add('pc');

  for (const [k, label] of RANGES) {
    const b = el('button', { type: 'button', 'data-r': k, 'aria-pressed': String(k === cur), text: label });
    b.addEventListener('click', () => { if (k !== cur) { cur = k; paintTabs(); fetchRange(); } });
    tabs.append(b);
  }
  const paintTabs = () => { for (const b of tabs.children) b.setAttribute('aria-pressed', String(b.dataset.r === cur)); };

  async function fetchRange() {
    const n = ++ask;
    msg.textContent = 'Loading the chart…'; msg.hidden = false;
    let j;
    try { j = await load(cur); } catch (e) { j = { points: [], reason: (e && e.message) || 'Couldn’t load the chart.' }; }
    if (n !== ask) return;                                  // a newer range was picked meanwhile
    const many = supply() || 1e9;
    data = j && Array.isArray(j.points) ? j.points.filter(p => p[1] > 0).map(([t, v]) => [t, v * many]) : [];
    if (data.length === 1) data = [[data[0][0] - 60, data[0][1]], data[0]];
    msg.hidden = data.length >= 2;
    msg.textContent = data.length >= 2 ? '' : (j && j.reason) || 'No trades yet.';
    draw();
  }

  function head(i) {
    if (!data || data.length < 2) { price.textContent = '—'; chg.textContent = ''; when.textContent = ''; return; }
    const first = data[0][1], at = i == null ? data[data.length - 1] : data[i];
    price.textContent = fmtMc(at[1]);
    const v = (at[1] / first - 1) * 100;
    chg.textContent = pct(v);
    chg.className = 'pc-chg ' + (v >= 0 ? 'up' : 'down');
    const span = data[data.length - 1][0] - data[0][0];
    when.textContent = i == null ? overSpan(span) : tipFmt(span).format(at[0] * 1000);
  }

  let geo = null;
  function draw() {
    plot.replaceChildren();
    head(null);
    if (!data || data.length < 2) { geo = null; return; }
    const W = Math.max(240, plot.clientWidth), H = Math.max(160, plot.clientHeight);
    const t0 = data[0][0], t1 = data[data.length - 1][0];
    let lo = Math.min(...data.map(p => p[1])), hi = Math.max(...data.map(p => p[1]));
    if (hi === lo) { hi *= 1.05; lo *= .95; }
    const padV = (hi - lo) * .1; lo = Math.max(0, lo - padV); hi += padV;
    // four prices on the right: the margin fits the longest, so tiny prices are never cut off
    const ticks = [0, 1, 2, 3].map(k => lo + (hi - lo) * (k + .5) / 4), labs = mcLabels(ticks);
    const R = Math.ceil(Math.max(...labs.map(l => l.length)) * CH) + 20;
    const x = t => PAD.left + (W - PAD.left - R) * (t1 === t0 ? 1 : (t - t0) / (t1 - t0));
    const y = v => PAD.top + (H - PAD.top - PAD.bottom) * (1 - (v - lo) / (hi - lo));
    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img',
      'aria-label': `Market cap ${overSpan(t1 - t0)}, a point every ${RANGES.find(r => r[0] === cur)[1]}: from ${fmtMc(data[0][1])} to ${fmtMc(data[data.length - 1][1])}` });
    const defs = svgEl('defs');
    const g = svgEl('linearGradient', { id: 'pcFill', x1: 0, y1: 0, x2: 0, y2: 1 });
    g.append(svgEl('stop', { offset: 0, 'stop-color': '#7FE0DA', 'stop-opacity': '.26' }), svgEl('stop', { offset: 1, 'stop-color': '#7FE0DA', 'stop-opacity': '0' }));
    defs.append(g); svg.append(defs);
    // the grid: four prices on the right, four times along the bottom
    ticks.forEach((v, k) => {
      const yy = y(v);
      svg.append(svgEl('line', { class: 'pc-grid', x1: PAD.left, x2: W - R + 6, y1: yy, y2: yy }));
      const t = svgEl('text', { class: 'pc-yl', x: W - R + 12, y: yy + 4 }); t.textContent = labs[k]; svg.append(t);
    });
    // times along the bottom: as many as fit without touching, and never the same time twice
    const tf = tickFmt(t1 - t0), wide = tf.format(t1 * 1000).length * CH + 28;
    const nx = Math.max(2, Math.min(4, Math.floor((W - R) / wide)));
    let prev = '';
    for (let k = 0; k < nx; k++) {
      const t = t0 + (t1 - t0) * (k + .5) / nx, xx = x(t), txt = tf.format(t * 1000);
      if (txt === prev) continue;
      prev = txt;
      const lab = svgEl('text', { class: 'pc-xl', x: xx, y: H - 8, 'text-anchor': 'middle' });
      lab.textContent = txt; svg.append(lab);
    }
    const pts = data.map(p => [x(p[0]), y(p[1])]);
    const line = 'M' + pts.map(p => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' L');
    svg.append(svgEl('path', { class: 'pc-area', d: `${line} L${pts[pts.length - 1][0].toFixed(1)} ${H - PAD.bottom} L${pts[0][0].toFixed(1)} ${H - PAD.bottom} Z`, fill: 'url(#pcFill)' }));
    svg.append(svgEl('path', { class: 'pc-line', d: line }));
    const last = pts[pts.length - 1];
    svg.append(svgEl('circle', { class: 'pc-last', cx: last[0], cy: last[1], r: 4 }));
    // the reading: a line and a dot that follow the pointer
    const cross = svgEl('line', { class: 'pc-cross', y1: PAD.top, y2: H - PAD.bottom, x1: -10, x2: -10 });
    const dot = svgEl('circle', { class: 'pc-dot', r: 4.5, cx: -10, cy: -10 });
    svg.append(cross, dot);
    plot.append(svg);
    geo = { pts, cross, dot, W, R };
  }

  function nearest(px) {
    const { pts } = geo;
    let lo = 0, hi = pts.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (pts[mid][0] < px) lo = mid; else hi = mid; }
    return px - pts[lo][0] < pts[hi][0] - px ? lo : hi;
  }
  function read(e) {
    if (!geo) return;
    const r = plot.getBoundingClientRect(), px = e.clientX - r.left;
    if (px < 0 || px > geo.W - geo.R + 6) return hide();
    const i = nearest(px), [cx, cy] = geo.pts[i];
    geo.cross.setAttribute('x1', cx); geo.cross.setAttribute('x2', cx);
    geo.dot.setAttribute('cx', cx); geo.dot.setAttribute('cy', cy);
    head(i);
    tip.hidden = false;
    tip.textContent = `${fmtMc(data[i][1])} MC · ${tipFmt(data[data.length - 1][0] - data[0][0]).format(data[i][0] * 1000)}`;
    const w = tip.offsetWidth;
    tip.style.left = `${Math.min(Math.max(0, cx - w / 2), geo.W - geo.R - w)}px`;
    tip.style.top = `${Math.max(0, cy - 44)}px`;
  }
  function hide() {
    tip.hidden = true;
    if (geo) { geo.cross.setAttribute('x1', -10); geo.cross.setAttribute('x2', -10); geo.dot.setAttribute('cx', -10); }
    head(null);
  }
  plot.addEventListener('pointermove', read);
  plot.addEventListener('pointerdown', read);
  plot.addEventListener('pointerleave', hide);

  if (window.ResizeObserver) {
    let w = 0;
    new ResizeObserver(() => { if (plot.clientWidth !== w) { w = plot.clientWidth; draw(); } }).observe(plot);
  }
  fetchRange();
  return { reload: fetchRange };
}

/* example data for the design preview: a made-up walk, the same every time for the same range */
export function exampleSeries(range, start = 0.0000314) {
  const n = { '1m': 180, '5m': 144, '1h': 168, '24h': 60, '7d': 30 }[range] || 144;
  const step = { '1m': 60, '5m': 300, '1h': 3600, '24h': 86400, '7d': 604800 }[range] || 300;
  let seed = { '1m': 3, '5m': 5, '1h': 7, '24h': 11, '7d': 13 }[range] || 5;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const now = Math.floor(Date.now() / 1000 / step) * step;
  let v = start * 0.62;
  const pts = [];
  for (let i = 0; i < n; i++) {
    v *= 1 + (rnd() - .46) * .07;
    pts.push([now - (n - 1 - i) * step, v]);
  }
  const k = start / pts[pts.length - 1][1];                // end on the coin's example price
  return { points: pts.map(([t, p]) => [t, p * k]) };
}

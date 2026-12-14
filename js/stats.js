/* Stats: where reset's trading fees go, from /api/stats (api/_lib/stats.js says where each number comes from).
   Amounts are in SOL, with dollars at today's SOL price under them. Daily fees are drawn as bars, from the day the
   first snapshot was taken. In the design preview everything is example data, and says so. */
import { $, PREVIEW, initPage, el, api, fmtUsd, fmtFees, stillHere, quietly } from './common.js';
import { renderBurn } from './burn.js';

initPage();
const here = stillHere();
const NS = 'http://www.w3.org/2000/svg';
const svgEl = (tag, attrs = {}) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
const sol = l => Number(l || 0) / 1e9;
let D = null, span = 7;

function usdOf(lamports) {
  return D && D.solUsd ? `≈ ${fmtUsd(sol(lamports) * D.solUsd)}` : '';
}
function card(title, lamports, sub) {
  const has = lamports != null;
  return el('div', { class: 'st-card' },
    el('div', { class: 'st-t', text: title }),
    el('div', { class: 'st-v', text: has ? fmtFees(sol(lamports)) : '—' }),
    el('div', { class: 'st-s', text: has && usdOf(lamports) ? `${usdOf(lamports)} · ${sub}` : sub }));
}

function render() {
  if (!here() || !$('#cards')) return;
  const f = D.fees, h = D.holders, b = D.buyback;
  $('#cards').replaceChildren(
    card('Lifetime revenue', D.revenue, D.revenue != null ? 'every fee $RESET has made' : 'once $RESET launches'),
    card('Paid to holders', h.paid, 'in wrapped SOL'),
    card('Earned by devs', f.dev, 'to their wallets'),
    card('Buyback & burn', f.burn, 'to buy and burn $RESET'),
  );
  $('#counts').replaceChildren(...[
    ['Coins launched', String(D.coins.launched)],
    ['Graduated', String(D.coins.graduated)],
    ['24h volume', D.vol24Usd != null ? fmtUsd(D.vol24Usd) : '—'],
  ].map(([l, v]) => el('div', {}, el('span', { text: l }), el('b', { text: v }))),
    el('div', { class: 'st-clock' }, el('span', { text: 'Next holder payout' }), el('b', { id: 'clock', text: '—' }), el('i', {}, el('em', { id: 'clockBar' }))));
  tick();
  renderBurn($('#burn'), b.house, { example: PREVIEW });
  bars();
}

/* ---------- the next holder payout, counting down every second ---------- */
const HOUR = 3600_000;
let clockOn = false;
function tick() {
  const c = $('#clock'), bar = $('#clockBar');
  if (!c || !here()) return;
  const h = D && D.holders;
  if (!h || !h.on || !h.next) { c.textContent = h && !h.on ? 'Paused' : '—'; if (bar) bar.style.transform = 'scaleX(0)'; return; }
  let next = Number(h.next);
  const now = Date.now();
  // once a payout time passes, give the round a minute and a half, then count to the hour after
  if (now > next + 90_000) next += Math.ceil((now - next - 90_000) / HOUR) * HOUR, h.next = next;
  const left = next - now;
  if (left <= 0) { c.textContent = 'Paying now'; if (bar) bar.style.transform = 'scaleX(1)'; }
  else {
    const m = Math.floor(left / 60_000), s = Math.floor(left / 1000) % 60;
    c.textContent = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    if (bar) bar.style.transform = `scaleX(${Math.min(1, Math.max(0, 1 - left / HOUR)).toFixed(4)})`;
  }
  if (!clockOn) { clockOn = true; setInterval(tick, 1000); }
}

/* ---------- daily fees ---------- */
const dayFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
const dayName = d => dayFmt.format(new Date(d + 'T00:00:00Z'));
/* every day in the range, oldest first, the ones with no fees as 0, so the days line up evenly: 7D and 30D end
   today; All runs from the first counted day */
const DAY = 86400_000;
const iso = ms => new Date(ms).toISOString().slice(0, 10);
function range(all) {
  const have = new Map(all);
  const today = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate());
  const first = all.length ? Date.parse(all[0][0] + 'T00:00:00Z') : today;
  const n = span ? span : Math.max(7, Math.round((today - first) / DAY) + 1);
  const out = [];
  for (let i = n - 1; i >= 0; i--) { const d = iso(today - i * DAY); out.push([d, have.get(d) || '0']); }
  return out;
}
/* a round top for the y axis: 1, 2 or 5 times a power of ten */
function niceMax(v) {
  if (!(v > 0)) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v))), f = v / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
}
const tickFmt = v => (v === 0 ? '0' : v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(0) : v >= 1 ? v.toFixed(1).replace(/\.0$/, '') : v.toPrecision(2).replace(/0+$/, '').replace(/\.$/, ''));
function bars() {
  const plot = $('#dPlot'), msg = $('#dMsg');
  const all = D.days || [];
  const list = all.length ? range(all) : [];
  const sum = list.reduce((a, [, v]) => a + sol(v), 0);
  $('#dTotal').textContent = list.length ? fmtFees(sum) : '—';
  $('#dWhen').textContent = list.length ? `${D.solUsd ? `≈ ${fmtUsd(sum * D.solUsd)} · ` : ''}${span ? `last ${span} days` : 'all days'}` : '';
  plot.replaceChildren();
  msg.textContent = !all.length ? (D.since ? `Counting started ${dayName(D.since)}. The first full day shows here the day after.` : 'Daily fees start counting once the first coin trades.')
    : D.since && !PREVIEW ? `Counted since ${dayName(D.since)}. Today is still counting.` : PREVIEW ? 'Example data.' : '';
  if (!list.length) return;
  const W = Math.max(280, plot.clientWidth), H = 240, top = 12, bottom = 28, left = 44;
  const n = list.length, hi = niceMax(Math.max(...list.map(([, v]) => sol(v))));
  const slot = (W - left) / n, bw = Math.max(2, Math.min(40, slot * .6));
  const y = v => H - bottom - (H - top - bottom) * v / hi;
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': `Daily fees: ${fmtFees(sum)} over ${n} days` });
  // three quiet grid lines with their values, the baseline a touch stronger
  for (const f of [0, .5, 1]) {
    const yy = y(hi * f);
    svg.append(svgEl('line', { class: f === 0 ? 'st-base' : 'st-grid', x1: left, x2: W, y1: yy.toFixed(1), y2: yy.toFixed(1) }));
    const t = svgEl('text', { class: 'pc-yl', x: left - 10, y: (yy + 4).toFixed(1), 'text-anchor': 'end' });
    t.textContent = tickFmt(hi * f); svg.append(t);
  }
  // day labels: every day for a week, about six across for longer ranges
  const every = n <= 7 ? 1 : Math.ceil(n / 6);
  const tip = el('div', { class: 'pc-tip', hidden: true });
  const todayIso = iso(Date.now());
  list.forEach(([d, v], i) => {
    const cx = left + slot * i + slot / 2, val = sol(v), h = val > 0 ? Math.max(3, H - bottom - y(val)) : 0;
    const x = cx - bw / 2, yTop = H - bottom - h;
    // a bar rounded only at its top, standing on the baseline
    const r = Math.min(4, bw / 2, h);
    if (h > 0) svg.append(svgEl('path', { class: `st-bar${d === todayIso ? ' today' : ''}`, d: `M${x.toFixed(1)} ${H - bottom}V${(yTop + r).toFixed(1)}Q${x.toFixed(1)} ${yTop.toFixed(1)} ${(x + r).toFixed(1)} ${yTop.toFixed(1)}H${(x + bw - r).toFixed(1)}Q${(x + bw).toFixed(1)} ${yTop.toFixed(1)} ${(x + bw).toFixed(1)} ${(yTop + r).toFixed(1)}V${H - bottom}Z` }));
    if ((n - 1 - i) % every === 0) {
      // the label sits under its day, nudged in at the edges so it never runs off the chart
      const t = svgEl('text', { class: 'pc-xl', x: Math.min(W - 2, cx + 26).toFixed(1), y: H - 8, 'text-anchor': 'end' });
      if (cx + 26 <= W - 2) { t.setAttribute('x', cx.toFixed(1)); t.setAttribute('text-anchor', 'middle'); }
      t.textContent = n <= 7 ? new Intl.DateTimeFormat(undefined, { weekday: 'short', timeZone: 'UTC' }).format(new Date(d + 'T00:00:00Z')) : dayName(d);
      svg.append(t);
    }
    // the hover area is the whole day's column, taller and wider than the bar
    const hit = svgEl('rect', { x: (left + slot * i).toFixed(1), y: top, width: slot.toFixed(1), height: H - top - bottom, fill: 'transparent' });
    const show = () => {
      for (const b of svg.querySelectorAll('.st-bar')) b.classList.remove('on');
      const mine = hit.previousElementSibling && hit.previousElementSibling.classList && hit.previousElementSibling.classList.contains('st-bar') ? hit.previousElementSibling : null;
      if (mine) mine.classList.add('on');
      tip.hidden = false;
      tip.textContent = `${dayName(d)}${d === todayIso ? ' (so far)' : ''} · ${fmtFees(val)}${D.solUsd ? ` · ≈ ${fmtUsd(val * D.solUsd)}` : ''}`;
      tip.style.left = `${Math.min(Math.max(0, cx - tip.offsetWidth / 2), W - tip.offsetWidth)}px`;
      tip.style.top = `${Math.max(0, yTop - 40)}px`;
    };
    hit.addEventListener('pointermove', show); hit.addEventListener('pointerdown', show);
    if (h > 0) svg.append(hit); else svg.append(hit);
  });
  svg.addEventListener('pointerleave', () => { tip.hidden = true; for (const b of svg.querySelectorAll('.st-bar')) b.classList.remove('on'); });
  plot.append(svg, tip);
}
for (const b of document.querySelectorAll('#dTabs button')) b.addEventListener('click', () => {
  span = Number(b.dataset.n);
  for (const x of document.querySelectorAll('#dTabs button')) x.setAttribute('aria-pressed', String(x === b));
  if (D) bars();
});
if (window.ResizeObserver) { let w = 0; new ResizeObserver(() => { const p = $('#dPlot'); if (p && D && p.clientWidth !== w) { w = p.clientWidth; bars(); } }).observe($('#dPlot')); }

/* example numbers for the design preview, labelled as such */
function example() {
  const L = n => String(Math.round(n * 1e9));
  const days = [];
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 44; i >= 1; i--) days.push([new Date(Date.now() - i * 86400e3).toISOString().slice(0, 10), L(4 + rnd() * 18 + (44 - i) * .4)]);
  return {
    example: true, solUsd: 80, revenue: L(96.3),
    coins: { launched: 128, graduated: 9, bonding: 119 },
    fees: { total: L(812.4), holders: L(324.96), dev: L(246.97), burn: L(77.99), meteora: L(162.48), block0: L(3.1), last30: L(402.7) },
    holders: { paid: L(301.2), waiting: L(23.76), on: true, next: Date.now() + 37 * 60_000 + 12_000 },
    buyback: { claimed: L(61.5), house: { symbol: 'RESET', burned: 41_250_000, left: 958_750_000, burnedPct: 4.125 } },
    vol24Usd: 184300, days, since: days[0][0],
  };
}

quietly(async () => {
  if (!here()) return;
  D = PREVIEW ? example() : await api('/api/stats');
  render();
}, { here });

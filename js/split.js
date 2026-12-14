/* "Where the 1% goes": a donut and a table of the trading fee, as shares of the whole fee: holders 40, dev 30,
   $RESET buyback & burn 10, Meteora 20. On-chain the dev's share is 38% of what's left after Meteora (whole percents
   only), so it's really 30.4% and the burn 9.6%: the note under the table says so. Same numbers as the server's RULES.
   Any element with data-split gets one. data-compact leaves out the notes and the per-trade column (the launch
   page's side column). */
export const FEE_PCT = 1;
export const METEORA_PCT = 20;
export const EXACT = { dev: 30.4, burn: 9.6 };
export const SPLIT = [
  { k: 'holders', pct: 40, color: '#D09000', name: 'Holders', note: 'Paid every hour to everyone who bought $20 or more and held it 3 minutes, by how much each holds', c: 'to holders' },
  { k: 'dev', pct: 30, color: '#6A80F5', name: 'Dev', note: 'Goes to the dev, claimable any time on Meteora or Axiom', c: 'to the dev' },
  { k: 'burn', pct: 10, color: '#E9506A', name: '$RESET buyback & burn', note: 'Buys $RESET on the market and burns it', c: 'burns $RESET' },
  { k: 'meteora', pct: METEORA_PCT, color: '#5E7A80', name: 'Meteora', note: 'Meteora’s own fee for running the pools', c: 'to Meteora' },
];
/* a share of the fee as a slice of each trade: 40% of a 1% fee = 0.40% */
export const perTrade = pct => (FEE_PCT * pct / 100).toFixed(2) + '%';

const NS = 'http://www.w3.org/2000/svg';
const svgEl = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
const h = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) if (k === 'text') e.textContent = v; else e.setAttribute(k, v);
  e.append(...kids);
  return e;
};

export function renderSplit(root) {
  const compact = root.hasAttribute('data-compact');
  const parts = SPLIT;

  /* the donut: one ring, a 2px gap between parts, starting at 12 o'clock */
  const R = 46, W = 18, C = 2 * Math.PI * R, GAP = 1.6;
  const svg = svgEl('svg', { viewBox: '0 0 120 120', 'aria-hidden': 'true', focusable: 'false' });
  let at = 0;
  for (const p of parts) {
    const len = C * p.pct / 100;
    const seg = svgEl('circle', {
      class: 'seg', 'data-k': p.k, cx: 60, cy: 60, r: R, fill: 'none', stroke: p.color, 'stroke-width': W,
      'stroke-dasharray': `${(len - GAP).toFixed(3)} ${(C - len + GAP).toFixed(3)}`, 'stroke-dashoffset': (-(at + GAP / 2)).toFixed(3),
      transform: 'rotate(-90 60 60)',
    });
    seg.append(svgEl('title', {}));
    seg.firstChild.textContent = `${p.name}: ${p.pct}%`;
    svg.append(seg);
    at += len;
  }
  const big = h('b', { text: `${parts[0].pct}%` }), small = h('span', { text: parts[0].c });
  const donut = h('div', { class: 'donut' }, svg, h('div', { class: 'donut-c', 'aria-hidden': 'true' }, big, small));

  /* the table: the same numbers in words, so nothing rides on color alone */
  const rows = parts.map(p => h('tr', { 'data-k': p.k, tabindex: '0', ...(p.k === 'meteora' ? { class: 'cut' } : {}) },
    h('td', {}, h('div', { class: 'part' },
      h('span', { class: 'nm' }, h('i', { class: 'sw', style: `background:${p.color}`, 'aria-hidden': 'true' }), p.name),
      ...(compact ? [] : [h('small', { text: p.note })]))),
    h('td', { class: 'sh', text: `${p.pct}%` }),
    ...(compact ? [] : [h('td', { class: 'pt', text: perTrade(p.pct) })])));
  const table = h('table', { class: 'split-t' },
    h('caption', { class: 'sr', text: `Where the ${FEE_PCT}% trading fee goes` }),
    h('thead', {}, h('tr', {}, h('th', { scope: 'col', text: 'Goes to' }), h('th', { scope: 'col', text: 'Of the fee' }),
      ...(compact ? [] : [h('th', { scope: 'col', text: 'Per trade' })]))),
    h('tbody', {}, ...rows));
  const foot = h('p', { class: 'split-note', text: compact
    ? `Of the ${FEE_PCT}% fee on every trade. Exactly, the dev gets ${EXACT.dev}% and the burn ${EXACT.burn}%.`
    : `Of the ${FEE_PCT}% fee on every trade after block0. Meteora sets its own ${METEORA_PCT}%, and only splits the rest in whole percents, so exactly, the dev gets ${EXACT.dev}% and the burn ${EXACT.burn}%.` });
  root.classList.add('split');
  root.classList.toggle('compact', compact);
  root.replaceChildren(donut, table, foot);

  /* point at a part (or focus its row) to light it up and read it in the middle */
  const on = k => {
    const p = parts.find(x => x.k === k);
    if (p) root.dataset.on = k; else delete root.dataset.on;
    for (const x of root.querySelectorAll('[data-k]')) x.classList.toggle('on', x.dataset.k === k);
    big.textContent = `${(p || parts[0]).pct}%`;
    small.textContent = (p || parts[0]).c;
  };
  root.addEventListener('pointerover', e => { const t = e.target.closest('[data-k]'); on(t ? t.dataset.k : null); });
  root.addEventListener('pointerleave', () => on(null));
  root.addEventListener('focusin', e => { const t = e.target.closest('[data-k]'); if (t) on(t.dataset.k); });
  root.addEventListener('focusout', () => on(null));
}

/* every [data-split] on the page that hasn't got its graph yet: on import, and again by a page swapped in later */
export function mountSplits() { for (const el of document.querySelectorAll('[data-split]:not([data-ready])')) { el.dataset.ready = ''; renderSplit(el); } }
mountSplits();

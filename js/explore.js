/* Explore: every coin launched here, as a board of cards with Trending / ATH / New / Final stretch / Graduated tabs.
   The list comes from /api/coins; names, pictures, curve and price are read live from Solana (a rename shows up as
   soon as it lands), 24h volume for Trending comes from DexScreener, and each coin's all-time high from /api/chart. */
import { $, $$, PREVIEW, initPage, el, bg, api, loadCoins, enrichCoins, fmtUsd, fmtAmt, ago, links, stillHere, quietly } from './common.js';

initPage();
const here = stillHere();
let all = [], tab = 'trending', pairPick = '', ready = false;
const FINAL = 60;                                           // "final stretch": 60% or more of the curve filled
const isGrad = c => !!c.migrated || (c.curvePct || 0) >= 100;
const pairOf = c => (c.quote && c.quote.symbol) || 'SOL';   // what the coin trades against
const athOf = c => Math.max(c.athUsd || 0, c.mcapUsd || 0);   // never below today's market cap
const size = c => c.mcapUsd || (!c.quote && c.mcapSol ? c.mcapSol * 1e-9 : 0);   // dollars; a SOL amount only breaks ties
const TABS = {
  trending: { pick: () => true, sort: (a, b) => (b.vol24Usd || 0) - (a.vol24Usd || 0) || size(b) - size(a) },
  ath: { pick: () => true, sort: (a, b) => athOf(b) - athOf(a) },
  new: { pick: () => true, sort: (a, b) => (b.createdAt || 0) - (a.createdAt || 0) },
  final: { pick: c => !isGrad(c) && (c.curvePct || 0) >= FINAL, sort: (a, b) => (b.curvePct || 0) - (a.curvePct || 0) },
  grad: { pick: isGrad, sort: (a, b) => size(b) - size(a) },
};
const EMPTY = {
  trending: ['No coins yet.', 'Launched coins show up here.'],
  ath: ['No coins yet.', 'Launched coins show up here.'],
  new: ['No coins yet.', 'Launched coins show up here.'],
  final: ['Nothing in the final stretch.', `Coins show up here once ${FINAL}% of their curve is filled.`],
  grad: ['Nothing has graduated yet.', 'A coin graduates when its curve fills and it moves to a Meteora pool.'],
};

function card(c) {
  const pct = Math.max(0, Math.min(100, c.curvePct || 0));
  const grad = isGrad(c);
  const sub = [athOf(c) > 0 ? `ATH ${fmtUsd(athOf(c))}` : null, PREVIEW ? 'example' : null].filter(Boolean).join(' · ');
  return el('a', { class: 'card', href: links.coin(c.mint), 'aria-label': `${c.name || 'Unnamed'}, $${c.symbol || '?'}` },
    el('span', { class: 'bleed', style: bg(c.image) }),
    grad ? el('span', { class: 'grad', text: 'Graduated' }) : null,
    el('span', { class: 'c-top' }, el('span', { class: 'img', style: bg(c.image) }), el('b', { text: c.name || 'Unnamed' })),
    el('span', { class: 'tile-row' }, el('span', { class: 'tk-sym', text: `$${c.symbol || '?'}` })),
    el('span', { class: 'mc', text: c.mcapUsd != null ? fmtUsd(c.mcapUsd) : c.mcapSol && !c.quote ? fmtAmt(c.mcapSol, 'SOL', 0) : '—' }),
    el('span', { class: 'meta' },
      el('span', { text: c.createdAt ? `Launched ${ago(c.createdAt)}` : 'Launched on reset' }),
      sub ? el('span', { text: sub }) : null),
    el('span', { class: 'cbar' }, el('span', { class: 'bar' }, el('i', { style: `width:${pct}%` })), el('span', { class: 'lbl', text: grad ? 'Curve filled' : `${pct.toFixed(0)}% of the curve` })),
  );
}

function render() {
  if (!here() || !$('#q')) return;
  const q = $('#q').value.trim().toLowerCase().replace(/^\$/, '');
  const T = TABS[tab];
  const pr = pairPick;
  const list = all.filter(c => T.pick(c) && (!pr || pairOf(c) === pr) && (!q || [c.name, c.symbol, c.mint].some(v => String(v || '').toLowerCase().includes(q)))).sort(T.sort);
  $('#coins').replaceChildren(...list.map(card));
  $('#count').textContent = all.length ? `${list.length} coin${list.length === 1 ? '' : 's'}` : '';
  const empty = $('#empty');
  empty.hidden = list.length > 0;
  const [b, s] = q ? ['Nothing matches that.', 'Try a name, a ticker or the full CA.'] : EMPTY[tab];
  empty.replaceChildren(el('b', { text: b }), el('span', { text: s }));
}

$('#q').addEventListener('input', render);
/* the pairing menu: SOL first, then every other pairing the coins use, with how many coins each */
const dd = { btn: $('#pairSel'), menu: $('#pairMenu') };
function openPairs(open) {
  dd.menu.hidden = !open; dd.btn.setAttribute('aria-expanded', String(open));
  if (open) (dd.menu.querySelector('[aria-selected="true"]') || dd.menu.querySelector('button'))?.focus();
}
dd.btn.addEventListener('click', () => openPairs(dd.menu.hidden));
document.addEventListener('pointerdown', e => { if (!dd.menu.hidden && !e.target.closest('#pairDd')) openPairs(false); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !dd.menu.hidden) { openPairs(false); dd.btn.focus(); } });
function pairMenu() {
  const n = new Map();
  for (const c of all) n.set(pairOf(c), (n.get(pairOf(c)) || 0) + 1);
  if (pairPick && !n.has(pairPick)) pairPick = '';
  const names = [...n.keys()].sort((a, b) => (b === 'SOL') - (a === 'SOL') || n.get(b) - n.get(a) || a.localeCompare(b));
  const item = (v, label, count) => {
    const b = el('button', { type: 'button', role: 'option', 'aria-selected': String(v === pairPick) }, el('span', { text: label }), el('small', { text: String(count) }));
    b.addEventListener('click', () => { pairPick = v; dd.btn.value = v; $('#pairSelT').textContent = v ? `${v} pairs` : 'All pairings'; pairMenu(); openPairs(false); render(); });
    return el('li', {}, b);
  };
  dd.menu.replaceChildren(item('', 'All pairings', all.length), ...names.map(k => item(k, k, n.get(k))));
}
for (const b of $$('.tabs [role=tab]')) b.addEventListener('click', () => {
  tab = b.dataset.tab;
  for (const x of $$('.tabs [role=tab]')) x.setAttribute('aria-selected', String(x === b));
  render();
});

/* each coin's all-time high (from its price history): at most 4 seconds, so a slow answer never holds the board */
async function loadAth(list) {
  const mints = list.map(c => c.mint);
  const got = await Promise.race([
    (async () => { const out = {}; for (let i = 0; i < mints.length; i += 60) Object.assign(out, (await api('/api/chart?ath=' + mints.slice(i, i + 60).join(','))).ath || {}); return out; })(),
    new Promise(r => setTimeout(() => r(null), 4000)),
  ]).catch(() => null);
  for (const c of list) if (got && got[c.mint] > 0) c.athUsd = got[c.mint];
}

/* the board shows once the coins are read (names, pictures, market caps): until then, empty cards, never half-filled ones */
function skeleton(n) {
  $('#coins').replaceChildren(...Array.from({ length: Math.min(9, Math.max(3, n)) }, () => el('div', { class: 'card sk', 'aria-hidden': 'true' })));
  $('#empty').hidden = true;
}
quietly(async () => {
  if (!here()) return;
  if (!ready) skeleton(6);
  const list = await loadCoins();
  if (!PREVIEW && list.length) { skeleton(list.length); await Promise.all([enrichCoins(list), loadAth(list)]); }
  if (!here()) return;
  all = list; ready = true;
  pairMenu(); render();
}, { here });
